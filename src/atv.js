// Apple TV through ha-dash's native bridge (ha-dash/tools/appletv/atv_bridge.py: pyatv, Companion + AirPlay,
// its address is apple_tv.bridge_url in the config, or ATV_BRIDGE_URL). Faster and richer than HA's apple_tv integration:
// live now playing with artwork, hold (long press), app launch by bundle id, seek.
// If the bridge is down, the Apple TV provider (providers/appletv.js) falls back to HA's remote.send_command /
// select_source; with providers.apple_tv: ha (or no bridge_url) this file never connects at all.
import { readFileSync } from 'node:fs';
import { writeAtomic } from './safefile.js';
import { APPLE_TV } from './config.js';

const BRIDGE = APPLE_TV.bridgeUrl; // '' = no bridge: Home Assistant only
const APPS_FILE = new URL('../data/atv-apps.json', import.meta.url);
const ICONS_FILE = new URL('../data/atv-icons.json', import.meta.url);

export const atv = {
  state: null, // { paired, connected, power, app: {name,id}, playing: {state,title,sub,duration,position,at,art}, keyboard, volume }
  apps: BRIDGE ? load(APPS_FILE, []) : [], // [{ name, id }] last good list (the bridge's; HA only: none, HA's source_list is used)
  icons: load(ICONS_FILE, {}), // bundle id -> App Store icon URL (or null)
  ok: false
};
function load(f, d) { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return d; } }

let onChange = () => {};
export function startAtv(changed) {
  onChange = changed;
  if (!BRIDGE) return;
  const loop = async () => {
    // The bridge re-sends its state every 15 s as a keepalive: nothing for 45 s means a dead stream (a half-open
    // socket never ends on its own), so abort and reconnect.
    const ac = new AbortController();
    let watchdog = setTimeout(() => ac.abort(), 45_000);
    let last = null;
    try {
      const r = await fetch(`${BRIDGE}/events`, { signal: ac.signal });
      if (!r.ok) throw new Error(`bridge ${r.status}`);
      atv.ok = true;
      const dec = new TextDecoder();
      let buf = '';
      for await (const chunk of r.body) {
        clearTimeout(watchdog); watchdog = setTimeout(() => ac.abort(), 45_000);
        buf += dec.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          const line = block.split('\n').find((l) => l.startsWith('data: '));
          // keepalives repeat the same state: only a real change redraws the screens
          if (!line || line === last) continue;
          last = line;
          const prev = atv.state?.app?.id;
          atv.state = JSON.parse(line.slice(6));
          onChange();
          if (atv.state.connected && (!atv.apps.length || atv.state.app?.id !== prev)) refreshApps();
        }
      }
      throw new Error('bridge stream ended');
    } catch (e) {
      if (atv.ok) console.warn('[atv]', e.message);
      const had = atv.state !== null;
      atv.ok = false; atv.state = null;
      if (had) onChange(); // not on every 5 s retry while the bridge stays down
      setTimeout(loop, 5000);
    } finally { clearTimeout(watchdog); }
  };
  loop();
}

let appsAt = 0;
export async function refreshApps() {
  if (!BRIDGE) return atv.apps;
  if (Date.now() - appsAt < 60_000) return atv.apps;
  appsAt = Date.now();
  try {
    const r = await fetch(`${BRIDGE}/apps`, { signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new Error(await r.text());
    const list = await r.json();
    if (Array.isArray(list) && list.length) {
      atv.apps = list;
      writeAtomic(APPS_FILE, JSON.stringify(list));
      onChange();
    }
  } catch (e) { console.warn('[atv] app list:', e.message); }
  return atv.apps;
}

/** POST to the bridge. Only the sink (providers/sink.js) calls it: the Apple TV provider's press / power / launch. */
export async function bridgePost(path, body) {
  if (!BRIDGE) throw new Error('no Apple TV bridge configured');
  const r = await fetch(`${BRIDGE}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error((await r.text()) || `bridge ${r.status}`);
}
// The bridge's commands (/command { name, hold }, /power { on }, /launch { id }, /seek { position }) are sent by the
// Apple TV provider, src/providers/appletv.js. name: up down left right select menu home play_pause skip_forward
// skip_backward next previous.

/**
 * The artwork with id `key` (the bridge's `playing.art`), or null if that isn't what the bridge holds.
 * The bridge's /artwork only ever serves whatever is playing now, with no id on the response. If the programme changes
 * between our request and its answer, we'd get the new programme's picture under the old id and cache it there. So read
 * the bridge's state before and after the download: the bridge swaps id and bytes together (one tuple), so if both
 * reads name `key`, the bytes in between are that artwork. Otherwise give up and let the next screen ask again.
 */
export async function artworkFor(key) {
  const artNow = async () => {
    const r = await fetch(`${BRIDGE}/state`, { signal: AbortSignal.timeout(3000) });
    if (!r.ok) throw new Error(`bridge state ${r.status}`);
    return (await r.json())?.playing?.art ?? null;
  };
  if (!BRIDGE || !key || (await artNow()) !== key) return null;
  const r = await fetch(`${BRIDGE}/artwork`, { signal: AbortSignal.timeout(5000) });
  if (!r.ok) return null;
  const buf = Buffer.from(await r.arrayBuffer());
  return (await artNow()) === key ? buf : null;
}
export const usable = () => atv.ok && atv.state?.connected;

/** App Store icon for a bundle id (iTunes lookup, as ha-dash /api/appicon does). Cached on disk. */
const pendingIcons = new Set();
const iconFailedAt = new Map(); // bundle -> time of a failed lookup (network), retried after 10 min
export function iconFor(bundle) {
  if (!bundle || !/^[\w.-]+$/.test(bundle)) return undefined;
  if (bundle in atv.icons) return atv.icons[bundle] ?? undefined;
  if (!pendingIcons.has(bundle) && !(Date.now() - (iconFailedAt.get(bundle) ?? 0) < 600_000)) {
    pendingIcons.add(bundle);
    // only an answer from the App Store is cached on disk (null = no such app there); a timeout or network error
    // is not, or one bad moment would leave that app on a generated tile for good
    fetch(`https://itunes.apple.com/lookup?bundleId=${encodeURIComponent(bundle)}&country=gb`, { signal: AbortSignal.timeout(6000) })
      .then((r) => { if (!r.ok) throw new Error(`itunes ${r.status}`); return r.json(); })
      .then((d) => {
        const x = d.results?.[0]; atv.icons[bundle] = x?.artworkUrl512 ?? x?.artworkUrl100 ?? null;
        try { writeAtomic(ICONS_FILE, JSON.stringify(atv.icons)); } catch (e) { console.warn('[atv] icons:', e.message); }
        onChange();
      })
      .catch(() => { iconFailedAt.set(bundle, Date.now()); })
      .finally(() => { pendingIcons.delete(bundle); });
  }
  return undefined;
}
