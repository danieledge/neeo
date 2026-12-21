// Now Playing on the real remote (brain test mode): the static 'neeonp' screen for gui_xml, its live content for
// guidata_xml (screenContent id="neeonp_live"), the zz… actions and the album art in the remote's 4ZL format.
// State comes from the controller (one MA connection, kept live by MA events); nothing here talks to the brain.
//
// Firmware 0.53.8 facts this relies on (docs/KNOWLEDGE.md 8e):
//  - screenContent rebuilds a Custom screen from the given elements on every poll; decoded images stay in the
//    remote's cache by URL (reference-counted, only dropped when space is needed), so the art is fetched once per URL
//  - a <button image=…> without a non-empty placeholderText crashes the remote
//  - progressBar takes a literal value="0..100"
//  - a screen's onLoad/onUnload run callbacks like any button, so the remote tells us when the screen is open
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { lrPlayer, music, run, tvAwake } from './controller.js';
import { maImage, maUrl } from './ma.js';
import { theme } from './theme.js';
import { MUSIC, PORT, PUBLIC_HOST, TV_NAME } from './config.js';
import { atvNow } from './screens.js';
import { iconFor } from './atv.js';
import { img } from './images.js';
import sharp from 'sharp';
import { ditherOn } from './fourzl.js';

const argb = (hex) => '#FF' + hex.replace('#', '').slice(0, 6).toUpperCase();
const esc = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const fmtTime = (s) => (isFinite(s) && s >= 0 ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '');
const ART = 300; // decoded 300x300x4 = 360 000 bytes: one of the remote's sixteen 720 000-byte image slots

// data/brain/np-options: words that switch parts off without a restart, to isolate a crash on the remote:
//   nobar (progress as text only)   noart (no image button)   noicons (text-only transport buttons)
const OPTIONS = new URL('../data/brain/np-options', import.meta.url);
const options = () => { try { return new Set(readFileSync(OPTIONS, 'utf8').split(/\s+/).filter(Boolean)); } catch { return new Set(); } };

// The remote's two fonts are only known to hold ASCII: fold accents, map typographic punctuation, drop the rest.
// '[[' would start a variable binding in the remote's label code.
const FOLD = { ß: 'ss', ø: 'o', Ø: 'O', æ: 'ae', Æ: 'AE', œ: 'oe', Œ: 'OE', đ: 'd', Đ: 'D', ł: 'l', Ł: 'L', '‘': "'", '’': "'", '‚': "'", '′': "'", '“': '"', '”': '"', '„': '"', '–': '-', '—': '-', '‐': '-', '‑': '-', '…': '...', '·': '-', '•': '-', '×': 'x' };
export function clean(s, max) {
  let out = '';
  s = String(s ?? '');
  // 21 Dec: most titles are plain printable ASCII already: skip the per-character fold (a normalize() and two regular
  // expressions a character), same result
  if (/^[\x20-\x7e]*$/.test(s)) out = s;
  else for (const ch of s) {
    const f = FOLD[ch] ?? ch.normalize('NFKD').replace(/[̀-ͯ]/g, '');
    out += /^[\x20-\x7e]*$/.test(f) ? f : ch === '\n' || ch === '\t' || ch === ' ' ? ' ' : '';
  }
  out = out.replace(/\[\[/g, '[ [').replace(/\s+/g, ' ').trim();
  return out.length > max ? out.slice(0, max - 3).trimEnd() + '...' : out;
}

// ── state ─────────────────────────────────────────────────────────────
// Optimistic values cover the gap between a key press and MA's own event, so the poll ~1 s later already shows it.
const opt = { playing: null, vol: null, muted: null, skip: null };
/** One URL per picture (round 9). Music Assistant names the same cover two ways: a queue item gives
 *  …/imageproxy/<id>?size=512, the player's current_media the same with &fmt=jpg. Each was a card of its own, so after a
 *  skip the remote fetched the cover twice (the optimistic one, then the confirmed one: 100 to 195 kB each time). */
export const canonArt = (u) => (typeof u === 'string' && /\/imageproxy\/[0-9a-f]+\?/.test(u) ? u.replace(/&fmt=[a-z]+/, '') : u);
/** An optimistic play/pause, skip, volume or mute is waiting for Music Assistant to confirm it. */
/** Round 17 (`instant`): an action failed, so no optimistic value may stand. */
export function npDropOpt() { opt.playing = null; opt.vol = null; opt.muted = null; opt.skip = null; }
export const npPending = () => !!(live(opt.playing) || live(opt.skip) || live(opt.vol) || live(opt.muted));
/** The queue item after the one playing (after the one a waiting skip is heading for), or null: what a press of NEXT
 *  will show. Used for the optimistic title and to send the remote its cover ahead of the skip. */
export function npNext() {
  const q = music.queueItems ?? [], base = live(opt.skip)?.to ?? lrPlayer()?.current_media?.queue_item_id;
  const i = base ? q.findIndex((x) => x.queue_item_id === base) : -1;
  const nx = i >= 0 ? q[i + 1] : null;
  if (!nx) return null;
  const info = queueItemInfo(nx);
  return info.title ? { id: nx.queue_item_id, ...info } : null;
}
const live = (o) => (o && Date.now() < o.until ? o : null);
let visible = false; // the remote says so with zznpon / zznpoff (screen onLoad / onUnload)

function queueItemInfo(qi) {
  const m = qi?.media_item ?? {};
  return {
    title: m.name ?? qi?.name, artist: (m.artists ?? []).map((a) => a.name).join(', '), album: m.album?.name,
    art: canonArt(maImage(qi, 512)), duration: qi?.duration ?? m.duration ?? 0
  };
}

/** What the room's player is doing, with optimistic values applied. */
export function npState() {
  const p = lrPlayer();
  const cm = p?.current_media;
  // as the simulator's nowPlaying(): AirPlay with the TV on is TV sound, AirPlay with the TV off is a stale session
  const airplay = p?.active_source === 'airplay';
  const tv = p?.active_source === 'tv' || (airplay && tvAwake());
  const ghost = airplay && !tv;
  const realPlaying = !ghost && (p?.playback_state === 'playing' || p?.state === 'playing');
  if (opt.playing && opt.playing.v === realPlaying) opt.playing = null;
  if (opt.vol && Math.round(p?.volume_level ?? -1) === opt.vol.v) opt.vol = null;
  if (opt.muted && !!p?.volume_muted === opt.muted.v) opt.muted = null;
  // a skip is confirmed when the player reports the item it was heading for; a report of any other item ends it too,
  // unless another NEXT was pressed in the last 1.5 s (a run of presses passes through the tracks in between)
  if (opt.skip) {
    const id = cm?.queue_item_id;
    if (opt.skip.to ? id === opt.skip.to || (id !== opt.skip.from && Date.now() - opt.skip.at > 1500) : id !== opt.skip.from) opt.skip = null;
  }
  const playing = live(opt.playing)?.v ?? realPlaying;
  const skip = live(opt.skip);
  const s = {
    ok: !!p && music.ok !== false, name: clean(p?.display_name ?? MUSIC.name, 24), playing, tv,
    vol: live(opt.vol)?.v ?? Math.round(p?.volume_level ?? 0), muted: live(opt.muted)?.v ?? !!p?.volume_muted,
    title: '', artist: '', album: '', art: undefined, duration: 0, elapsed: 0
  };
  if (!p) return s;
  if (tv) {
    // TV sound: what the Apple TV is showing, by the same rules as the simulator's TV screen (ported from ha-dash
    // RoomTv): native bridge or HA, AirPlay title from the Sonos, Netflix via ha-dash, else the app's icon
    const t = atvNow();
    // round 10: playing or not as the TV screens say it (atvNow asks the bridge, HA and the Sonos), so the glyph here
    // never disagrees with Home's; the Sonos's own state still counts unless the Apple TV has just reported a pause
    if (!live(opt.playing)) s.playing = t.playing || (realPlaying && !t.paused);
    s.title = t.title || 'TV sound'; s.artist = t.sub || t.app || 'From the TV'; s.album = t.app && t.sub && t.app !== t.title ? t.app : '';
    if (s.artist === s.title) s.artist = TV_NAME;
    s.art = t.artAt(512);
    // the app's App Store icon (no programme artwork): marked so npArt trims its grey rim and re-rounds the corners
    const icon = t.appId && iconFor(t.appId);
    if (icon && s.art === img.ma(icon, 512)) s.art += '#appicon';
    if (t.progress?.duration > 0) {
      s.duration = t.progress.duration;
      s.elapsed = Math.min(t.progress.duration, t.progress.elapsed + (t.progress.playing ? Math.max(0, (Date.now() - t.progress.at) / 1000) : 0));
    }
    return s;
  }
  if (ghost || !cm?.title) return s;
  if (skip?.item) Object.assign(s, skip.item, { elapsed: playing ? (Date.now() - skip.at) / 1000 : 0 });
  else {
    const at = (p.elapsed_time_last_updated ?? cm.elapsed_time_last_updated ?? Date.now() / 1000) * 1000;
    const base = p.elapsed_time ?? cm.elapsed_time ?? 0;
    Object.assign(s, {
      title: cm.title, artist: cm.artist, album: cm.album, art: canonArt(cm.image_url ?? maImage(music.queue?.current_item, 512)), duration: cm.duration ?? 0,
      elapsed: skip ? (playing ? (Date.now() - skip.at) / 1000 : 0) : base + (realPlaying ? Math.max(0, (Date.now() - at) / 1000) : 0)
    });
  }
  if (s.duration > 0) s.elapsed = Math.min(s.elapsed, s.duration);
  return s;
}

// ── actions (TriggerAction ids, over UDP :3201 or /shorturl) ─────────
let volTarget = null, volTimer = null, volSent = 0;
function setVolume(v) {
  opt.vol = { v, until: Date.now() + 3000 };
  volTarget = v;
  if (volTimer) return; // a held key repeats every 80 ms: MA gets the latest level at most every 150 ms
  volTimer = setTimeout(() => {
    volTimer = null; volSent = Date.now();
    runner(`music.vol:${volTarget}`).catch((e) => console.warn('[np] volume', e.message));
  }, Math.max(0, 150 - (Date.now() - volSent)));
}
// every house-changing call goes through `runner`, so the remote UI can log instead of act (dry run)
let runner = run;
export const setRunner = (f) => { runner = f; };
const send = (a) => runner(a).catch((e) => console.warn('[np]', a, e.message));

/** Returns true when the id is one of ours. */
export function npAction(id) {
  const s = npState();
  switch (id) {
    case 'zznpon': visible = true; return true;
    case 'zznpoff': visible = false; return true;
    case 'zzplay':
      opt.playing = { v: !s.playing, until: Date.now() + 4000 };
      send('music.toggle'); break;
    case 'zznext': case 'zzprev': {
      // Round 9: the next item is looked up by id (the queue window is refreshed 400 ms after a track change, so the
      // playing item is not always its first entry), and a second NEXT before the first is confirmed goes on from the
      // item the first one is heading for.
      const cur = lrPlayer()?.current_media?.queue_item_id;
      const next = id === 'zznext' ? npNext() : null;
      const { id: to, ...item } = next ?? {};
      opt.skip = { from: live(opt.skip)?.from ?? cur, to: to ?? null, item: next ? item : null, at: Date.now(), until: Date.now() + 5000 };
      send(id === 'zznext' ? 'music.next' : 'music.prev'); break;
    }
    case 'zzvolup': case 'zzvoldn':
      if (!lrPlayer()) break;
      setVolume(Math.max(0, Math.min(100, s.vol + (id === 'zzvolup' ? MUSIC.volumeStep : -MUSIC.volumeStep)))); break;
    case 'zzmute':
      opt.muted = { v: !s.muted, until: Date.now() + 4000 };
      send('music.mute'); break;
    default: return false;
  }
  visible = true; // these only come from the Now Playing screen: covers a lost zznpon datagram
  return true;
}
/** gui_xml was fetched (start-up or reload): the remote's live area is empty and it is not on our screen. */
export function npReset() { visible = false; }
export const npVisible = () => visible;

// ── album art ─────────────────────────────────────────────────────────
const artSource = new Map(); // hash -> source URL (the remote only ever sees the hash)
const artCache = new Map(); // `${hash}/${size}` -> Promise<Buffer> (4ZL)
const remember = (map, k, v, max) => { map.delete(k); map.set(k, v); while (map.size > max) map.delete(map.keys().next().value); };
function artHash(url) {
  const h = createHash('sha1').update(url + (ditherOn() ? '|d3' : '')).digest('hex').slice(0, 12);
  remember(artSource, h, url, 64);
  return h;
}
// MA's image proxy, or HTTPS straight from the artwork hosts MA uses (as images.js)
function allowed(u) {
  if (maUrl && u.startsWith(maUrl + '/')) return true;
  // our own image server (images.js: Apple TV artwork, HA entity pictures, app icons), already keyed
  if (u.startsWith(`http://${PUBLIC_HOST}:${PORT}/img/`)) return true;
  try {
    const h = new URL(u);
    // Sonos speakers serve the current track's art themselves: http://<LAN IP>:1400/getaa?…
    if (h.protocol === 'http:' && h.port === '1400' && h.pathname === '/getaa' && /^172\.24\.\d+\.\d+$/.test(h.hostname)) return true;
    return h.protocol === 'https:' && /(^|\.)(mzstatic\.com|scdn\.co|spotifycdn\.com)$/.test(h.hostname);
  } catch { return false; }
}
/** App Store icons come with a light grey rim and light rounded corners baked in: cut 3% off each side, then
 *  re-round the corners with transparency so the remote's background shows through. */
async function cleanIcon(input, size) {
  const big = Math.round(size / 0.94), inset = Math.round((big - size) / 2), r = Math.round(size * 0.2);
  const mask = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="${size}" height="${size}" rx="${r}" ry="${r}" fill="#fff"/></svg>`);
  return sharp(input).resize(big, big, { fit: 'cover' }).extract({ left: inset, top: inset, width: size, height: size })
    .ensureAlpha().composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer();
}
/** 4ZL image for /neeo/art/<hash>/<size>, or null. Converted once, kept for the last 12 pictures. */
export async function npArt(hash, size, to4zl) {
  const src = artSource.get(hash);
  if (!src || !allowed(src) || !(size >= 16 && size <= 480)) return null;
  const k = `${hash}/${size}`;
  let p = artCache.get(k);
  if (!p) {
    p = (async () => {
      const r = await fetch(src.replace(/#appicon$/, ''), { signal: AbortSignal.timeout(8000) });
      if (!r.ok) throw new Error(`art ${r.status}`);
      let buf = Buffer.from(await r.arrayBuffer());
      if (src.endsWith('#appicon')) buf = await cleanIcon(buf, size);
      return to4zl(buf, size, size, { rgb565: true });
    })();
    p.catch(() => artCache.delete(k));
  }
  remember(artCache, k, p, 12);
  return p;
}

// ── XML ───────────────────────────────────────────────────────────────
/** Button for the brain's room screen (in its 480x350 inner screen, next to TEST). */
export const NP_BUTTON = `<button y="235" x="210" width="220" height="100" onClick="ChangeScreen('neeonp',1)"  frameColor="#00000000" font="normal" text="NOW PLAYING" textColor="#FFFFFFFF" activeTextColor="#FF404040" icoFont="symbol" icoChar="#e036" icoColor="#FFFFFFFF" activeIcoColor="#FF404040"/>`;

/** The static screen: keys, header, and one empty Custom area that guidata fills. */
export function npScreen(home) {
  const amber = argb(theme().amber);
  const key = (id, a, repeat) => `<key id="${id}" onPress="TriggerAction('${a}')"${repeat ? ` onLongPressRepeat="TriggerAction('${a}')"` : ''} />`;
  return `
<screen type="Custom" id="neeonp" onLoad="TriggerAction('zznpon')" onUnload="TriggerAction('zznpoff')">
<key id="HOME" onPress="ChangeScreen('${home}',-1)" />
<key id="BACK" onPress="ChangeScreen('${home}',-1)" />
${key('OK', 'zzplay')}
${key('LEFT', 'zzprev')}
${key('RIGHT', 'zznext')}
${key('VOLUP', 'zzvolup', true)}
${key('VOLDOWN', 'zzvoldn', true)}
${key('MUTE', 'zzmute')}
<header height="70">
<textView x="100" y="0" height="70" width="280" alignment="Center" font="normal" textColor="${amber}" text="NOW PLAYING"/>
<button x="0" y="0" height="70" width="100" onClick="ChangeScreen('${home}',-1)" frameColor="#00000000" icoFont="smallsymbol" icoChar="#e034" icoColor="#FFFFFFFF" activeIcoColor="#FF404040" />
</header>
<screen id="neeonp_live" type="Custom" x="0" y="0" width="480" height="700" layer="1"></screen>
</screen>
`;
}

/** guidata's <screenContent id="neeonp_live">, or '' while the remote is not on the screen. */
export function npContent() {
  if (!visible) return '';
  const t = theme(), o = options(), s = npState();
  const ink = argb(t.ink0), ink1 = argb(t.ink1), ink2 = argb(t.ink2), amber = argb(t.amber), track = argb(t.track);
  const text = (x, y, w, h, font, color, str, align = 'Center') => `<textView x="${x}" y="${y}" height="${h}" width="${w}" alignment="${align}" font="${font}" textColor="${color}" text="${esc(str)}"/>`;
  // transport: icon over a word, like the brain's own TV / APPLE TV buttons, so a wrong glyph still reads right.
  // Glyphs as the brain's recipe screens use them: e036 play, e037 pause, e03e reverse, e03a forward.
  const btn = (x, a, word, ico) => `<button onClick="TriggerAction('${a}')" x="${x}" y="545" width="130" height="100" frameColor="#00000000" font="normal" text="${word}" textColor="${ink}" activeTextColor="#FF404040"${o.has('noicons') ? '' : ` icoFont="symbol" icoChar="${ico}" icoColor="${ink}" activeIcoColor="#FF404040"`}/>`;
  const els = [text(20, 6, 440, 28, 'small', ink2, `${s.name}   ${s.muted ? 'MUTED' : `VOL ${s.vol}`}`)];
  const title = clean(s.title, 24), artist = clean(s.artist, 34), album = clean(s.album, 46);
  if (!title) {
    // idle: no picture, no bar
    els.push(text(20, 230, 440, 44, 'largelight', ink1, !s.ok ? 'Music Assistant offline' : 'Nothing playing'));
    els.push(text(20, 284, 440, 30, 'small', ink2, s.ok ? 'Press play to carry on' : 'It reconnects by itself'));
  } else {
    if (s.art && !o.has('noart')) els.push(`<button image="neeo/art/${artHash(s.art)}/${ART}" placeholderText="${esc(clean(s.title, 16) || 'MUSIC')}" placeholderTextColor="${ink2}" onClick="TriggerAction('zzplay')" x="${(480 - ART) / 2}" y="40" width="${ART}" height="${ART}" frameColor="#00000000"/>`);
    else els.push(text(20, 170, 440, 44, 'largelight', ink2, s.tv ? 'TV' : 'No artwork'));
    els.push(text(20, 352, 440, 40, 'large', ink, title));
    if (artist) els.push(text(20, 396, 440, 32, 'normallight', ink1, artist));
    if (album) els.push(text(20, 432, 440, 26, 'small', ink2, album));
    if (s.duration > 0) {
      if (!o.has('nobar')) els.push(`<progressBar id="neeonp_bar" progressBarColor="${amber}" backgroundColor="${track}" frameColor="${track}" x="40" y="474" height="10" width="400" value="${Math.round((s.elapsed / s.duration) * 100)}"/>`);
      els.push(text(40, 492, 150, 26, 'small', ink2, fmtTime(s.elapsed), 'Left'));
      els.push(text(290, 492, 150, 26, 'small', ink2, fmtTime(s.duration), 'Right'));
    } else if (s.playing && !s.tv) els.push(text(40, 482, 400, 26, 'small', ink2, 'LIVE'));
  }
  els.push(btn(35, 'zzprev', 'PREV', '#e03e'), btn(175, 'zzplay', s.playing ? 'PAUSE' : 'PLAY', s.playing ? '#e037' : '#e036'), btn(315, 'zznext', 'NEXT', '#e03a'));
  return `<screenContent id="neeonp_live">${els.join('')}</screenContent>`;
}
