// The setup guide (admin/wizard/): ten steps from a fresh install to a remote on our screens. Its API, behind the
// same login, Origin and JSON checks as the rest of /admin/api/ (src/admin/index.js mounts these routes):
//   GET  /admin/api/wizard           each step's live check (done / not yet, and why), the progress, whether the guide
//                                    opens by itself (a fresh install: the minimal config, or no remote seen yet)
//   POST /admin/api/wizard/progress  { at?, mark?: { step, as: done | skipped | todo }, dismissed?, finished? }: where the
//                                    guide is, kept in data/brain/wizard.json (never the config, never the remote)
//   POST /admin/api/wizard/test      { what: ha | ma | atv | protect | mqtt } a connection, in words. Read only: Home
//                                    Assistant's GET /api/ when its live link is down, the status data for the rest
//   GET  /admin/api/wizard/areas     Home Assistant's areas and their lights (read only, HA's template API)
//   GET  /admin/api/wizard/starter?area=   a starter Home: rows from what is connected, each with the config it adds
//   POST /admin/api/wizard/save      { step: room | layout | dock, patch, base, confirm: true } -> the config, through the
//                                    same checks, backup and stale-page guard as POST /admin/api/config. Without
//                                    confirm: true nothing is written (the page asks first, every time)
// The brain's address, pairing, the mode and the switches use their own routes (brain-ip, pair, switch).
import { existsSync, readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readConfig, compactConfig, effectiveOf } from './configfile.js';
import { FW_BUILDS } from '../fwpatch.js';

export const STEPS = ['welcome', 'connections', 'room', 'brain', 'screens', 'firmware', 'wifi', 'layout', 'dock', 'done'];
const MARKS = ['done', 'skipped', 'todo'];
const DOCK_KEYS = ['enabled', 'brightness', 'min', 'max', 'level', 'night_off', 'night_start', 'night_end', 'parts', 'weather', 'clock', 'date', 'camera', 'camera_as', 'camera_refresh_s'];
const LAYOUT_KEYS = ['apple_tv', 'tv', 'music', 'lights', 'cameras', 'heating'];
const ROW_WORDS = { tv: 'TV', music: 'Music', library: 'Library', lights: 'Lights', cameras: 'Cameras', rooms: 'Rooms', heating: 'Heating' };
const ROOM_NAME = /^[\p{L}\p{N} .'&()-]{1,30}$/u;

/**
 * ctx: { deps, HttpError, baseOk(b), saveRaw(raw) (checks, backs up, writes; throws HttpError), savedBrainIp() }
 */
export function wizardRoutes({ deps, HttpError, baseOk, saveRaw, savedBrainIp }) {
  const file = () => join(deps.brainDir, 'wizard.json');
  const dataDir = () => dirname(deps.brainDir);
  let lastTest = 0, areaCache = { at: 0, areas: null };

  function progress() {
    try {
      const p = JSON.parse(readFileSync(file(), 'utf8'));
      return { at: STEPS.includes(p.at) ? p.at : 'welcome', marks: Object.fromEntries(Object.entries(p.marks ?? {}).filter(([k, v]) => STEPS.includes(k) && MARKS.includes(v))), dismissed: p.dismissed === true, finished: p.finished === true };
    } catch { return { at: 'welcome', marks: {}, dismissed: false, finished: false }; }
  }
  function keep(p) {
    const tmp = `${file()}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ ...p, updated: new Date().toISOString() }, null, 1)}\n`, { mode: 0o600 });
    renameSync(tmp, file());
  }
  const readRaw = () => { try { const c = readConfig(deps.configFile); return { raw: c.raw, text: c.text, parseError: c.parseError }; } catch (e) { return { raw: null, parseError: e.message }; } };
  const states = () => deps.haStates?.() ?? [];
  const nameOf = (id) => String(states().find((s) => s.entity_id === id)?.attributes?.friendly_name ?? id.split('.')[1].replace(/_/g, ' ')).slice(0, 40);
  const fwNum = (f) => Number(/^v(\d+)/.exec(f?.running ?? '')?.[1] ?? 0);
  const envSet = (...names) => names.every((n) => !!process.env[n]);

  /** What each step needs, as the server sees it now. state: done | todo | optional | blocked. */
  function checks() {
    const s = deps.status?.() ?? {}, b = s.brain ?? {}, f = s.firmware ?? {}, p = progress();
    const { raw, parseError } = readRaw();
    let eff = null; try { eff = raw ? effectiveOf(compactConfig(raw)) : null; } catch { eff = null; }
    const fw = fwNum(f);
    const seen = (b.seen ?? []).find((x) => x.what === 'gui_xml' || x.what === 'guidata');
    const remoteSeen = !!(b.lastPoll || seen);
    const mark = (id) => p.marks[id];
    const haSet = !!(deps.haUrl && deps.haToken);
    const mq = deps.mqtt?.() ?? s.mqtt ?? null;
    const atvBridge = !!(raw?.apple_tv?.bridge_url || process.env.ATV_BRIDGE_URL);
    const protect = envSet('UNIFI_PROTECT_URL', 'UNIFI_PROTECT_USERNAME', 'UNIFI_PROTECT_PASSWORD');
    const roomName = raw?.rooms?.[0]?.name ?? raw?.room?.name ?? null;
    const captured = existsSync(join(deps.brainDir, 'last-brain-gui.xml'));
    const mode = b.standalone ? 'standalone' : b.mode === 'ours' ? 'ours' : b.mode === 'test' ? 'test' : 'relay';
    const builds = Object.keys(FW_BUILDS).filter((w) => /^v\d+w?$/.test(w) && existsSync(join(dataDir(), 'firmware', FW_BUILDS[w], 'neeo_release.bin')))
      .sort((x, y) => parseInt(x.slice(1), 10) - parseInt(y.slice(1), 10));
    const rows = eff?.rows?.map((r) => r.row) ?? [];
    const dock = raw?.remote?.dock_screen ?? null;
    const wifi = s.wifi ?? null;
    const step = (id, state, why, extra = {}) => ({ id, state: mark(id) === 'done' && state !== 'blocked' ? 'done' : mark(id) === 'skipped' && state !== 'done' ? 'skipped' : state, why, mark: mark(id) ?? null, ...extra });
    const services = {
      ha: { set: haSet, connected: !!s.ha?.connected, state: s.ha?.connected ? 'good' : haSet ? 'bad' : 'off', why: s.ha?.connected ? 'Home Assistant is connected.' : haSet ? 'HA_URL and HA_TOKEN are set, but the server is not connected. Test it below.' : 'HA_URL and HA_TOKEN are not set in the server\'s environment.' },
      ma: { set: envSet('MA_URL'), used: !!s.ma?.used, connected: !!s.ma?.connected, state: s.ma?.used ? (s.ma.connected ? 'good' : 'bad') : 'off', why: s.ma?.used ? (s.ma.connected ? 'Connected.' : 'Set up, but not connected.') : 'Not used. Set MA_URL and MA_TOKEN, then add a music section (the starter Home in step 8 does it).' },
      atv: { section: !!raw?.apple_tv, bridge: atvBridge, state: raw?.apple_tv ? (atvBridge ? 'good' : 'part') : 'off', why: raw?.apple_tv ? (atvBridge ? 'Apple TV set up, with the fast bridge.' : 'Apple TV set up through Home Assistant only. The bridge (ATV_BRIDGE_URL) makes it quicker.') : 'No Apple TV in the config. The starter Home in step 8 can add one.' },
      protect: { set: protect, state: protect ? 'good' : 'off', why: protect ? 'UniFi Protect is set: the live camera can use it (firmware v15).' : 'Not set. Only needed for the live camera picture (UNIFI_PROTECT_URL, _USERNAME, _PASSWORD, _FINGERPRINT).' },
      mqtt: { on: !!mq?.on, connected: !!mq?.connected, state: mq?.on ? (mq.connected ? 'good' : 'bad') : 'off', why: mq ? (mq.on ? (mq.connected ? 'Publishing the remote to Home Assistant.' : `Not connected to the broker${mq.error ? `: ${String(mq.error).slice(0, 120)}` : ''}.`) : String(mq.why ?? 'off')) : 'Not available in this server.' }
    };
    const steps = [
      step('welcome', 'todo', 'Read what you need, then start.'),
      step('connections', s.ha?.connected ? 'done' : 'todo', services.ha.why, { services }),
      step('room', parseError ? 'blocked' : roomName && !s.configMinimal ? 'done' : 'todo', parseError ? `The config does not parse: ${String(parseError).slice(0, 160)}` : roomName ? (s.configMinimal ? `Called "${roomName}" for now. Give it your own name.` : `Called "${roomName}".`) : 'The room has no name yet.', { name: roomName, rooms: Array.isArray(raw?.rooms) ? raw.rooms.length : roomName ? 1 : 0 }),
      step('brain', b.standalone ? 'done' : remoteSeen && b.brainIp && !b.brainProblem ? 'done' : 'todo',
        b.standalone ? 'Standalone: the brain is not needed now.' : !b.brainIp ? (savedBrainIp?.() ? 'The brain\'s address is saved. Restart the server to use it.' : 'The server does not know the brain\'s address yet.') : b.brainProblem ? `The brain's address has a problem: ${b.brainProblem}.` : remoteSeen ? 'The remote talks to this server.' : 'The brain is known. The remote has not paired to this server yet.',
        { brainIp: b.brainIp ?? null, savedBrainIp: savedBrainIp?.() ?? null, brainProblem: b.brainProblem ?? null, remoteSeen, seenAt: seen?.at ?? b.lastPoll ?? null, seenFrom: seen?.ip ?? b.lastPollIp ?? null, publicHost: deps.publicHost ?? null }),
      step('screens', mode === 'ours' || mode === 'standalone' ? 'done' : remoteSeen ? 'todo' : 'blocked',
        mode === 'standalone' ? 'Standalone: our screens, no brain.' : mode === 'ours' ? (captured ? 'Our screens are on. The brain\'s files are kept.' : 'Our screens are on. The brain\'s files are kept at the next poll.') : remoteSeen ? 'The remote shows the brain\'s screens. Switch to ours.' : 'Pair the remote first (step 4).',
        { mode, captured, oursLoaded: !!b.oursLoaded, standaloneProblem: b.standaloneProblem ?? null }),
      step('firmware', fw > 0 ? 'done' : 'optional', fw > 0 ? `The remote runs ${f.running}.` : 'The remote runs the stock firmware. That works; the patched builds add more.',
        { running: f.running ?? null, fw, offered: f.offered ?? 'none', pending: f.pending ?? null, auto: !!f.auto?.on, confirm: f.auto?.confirm ?? null, builds }),
      step('wifi', fw < 17 ? 'blocked' : (wifi?.networks?.length ? 'done' : 'optional'), fw < 17 ? `Needs firmware v17. The remote runs ${f.running ?? 'stock'}.` : wifi?.networks?.length ? `${wifi.networks.length} network${wifi.networks.length > 1 ? 's' : ''} ready to move to.` : 'No other networks set up. Most homes can skip this.',
        { networks: (wifi?.networks ?? []).length }),
      step('layout', rows.length ? 'done' : 'todo', rows.length ? `Home shows: ${rows.map((r) => ROW_WORDS[r] ?? r).join(', ')}.` : 'Home has no rows yet: nothing to control.', { rows }),
      step('dock', fw < 18 ? 'blocked' : dock?.enabled ? 'done' : 'optional', fw < 18 ? `Needs firmware v18. The remote runs ${f.running ?? 'stock'}.` : dock?.enabled ? 'The docked screen is on.' : 'Off. The screen goes dark on the dock.', { enabled: !!dock?.enabled, dock }),
      step('done', 'todo', 'A summary of what is set and what is off.', { off: s.off ?? [] })
    ];
    const open = !p.dismissed && !p.finished && (!!s.configMinimal || !remoteSeen);
    return { open, fresh: !!s.configMinimal, progress: p, steps, supervised: !!deps.supervised, pendingApply: null };
  }

  /** A starter Home from what Home Assistant and Music Assistant have; each row says what it would add. */
  function starter(area) {
    const { raw } = readRaw();
    const st = states(), ids = (d) => st.map((s) => s.entity_id).filter((id) => typeof id === 'string' && id.startsWith(`${d}.`)).sort();
    const rows = [];
    // TV: an Apple TV (a media_player and a remote of the same name), else a TV media_player
    if (raw?.apple_tv || raw?.tv) rows.push({ row: 'tv', state: 'have', label: raw.apple_tv ? 'Apple TV' : 'TV', why: 'Already in the config.' });
    else {
      const atv = ids('media_player').find((id) => /apple_?tv/i.test(id) && ids('remote').includes(`remote.${id.slice(13)}`));
      const tv = ids('media_player').find((id) => /(^|_)tv($|_)|television/i.test(id.slice(13)));
      if (atv) rows.push({ row: 'tv', state: 'new', label: 'Apple TV', why: `${nameOf(atv)} (${atv})`, patch: { apple_tv: { media: atv, remote: `remote.${atv.slice(13)}` } } });
      else if (tv) rows.push({ row: 'tv', state: 'new', label: 'TV', why: `${nameOf(tv)} (${tv}): on and off only`, patch: { tv: { entity: tv } } });
      else rows.push({ row: 'tv', state: 'none', label: 'TV', why: st.length ? 'No Apple TV or TV found in Home Assistant.' : 'Connect Home Assistant first.' });
    }
    // music: a Music Assistant player
    if (raw?.music) rows.push({ row: 'music', state: 'have', label: 'Music', why: 'Already in the config.' });
    else {
      const pl = (deps.maPlayers?.() ?? []).filter((x) => x?.id);
      if (pl.length) rows.push({ row: 'music', state: 'new', label: 'Music', why: `Music Assistant, playing on ${pl[0].name}`, patch: { music: { player: pl[0].id } }, choices: pl.slice(0, 40).map((x) => ({ id: x.id, name: String(x.name).slice(0, 40) })) });
      else rows.push({ row: 'music', state: 'none', label: 'Music', why: 'Music Assistant is not connected (MA_URL, MA_TOKEN).' });
    }
    // lights: the area's, else the first few
    const roomLights = raw?.rooms?.[0]?.lights ?? raw?.lights;
    if (roomLights?.length) rows.push({ row: 'lights', state: 'have', label: 'Lights', why: `${roomLights.length} already in the config.` });
    else {
      const inArea = area && areaCache.areas?.find((a) => a.id === area)?.lights;
      const list = (inArea?.length ? inArea : ids('light')).slice(0, 8);
      if (list.length) rows.push({ row: 'lights', state: 'new', label: 'Lights', why: `${list.length} light${list.length > 1 ? 's' : ''}${inArea?.length ? ' in this area' : ''}: ${list.slice(0, 3).map(nameOf).join(', ')}${list.length > 3 ? ', ...' : ''}`, patch: { lights: list.map((id) => ({ id, name: nameOf(id) })) } });
      else rows.push({ row: 'lights', state: 'none', label: 'Lights', why: st.length ? 'No lights in Home Assistant.' : 'Connect Home Assistant first.' });
    }
    if (raw?.cameras?.length) rows.push({ row: 'cameras', state: 'have', label: 'Cameras', why: `${raw.cameras.length} already in the config.` });
    else {
      const cams = ids('camera').slice(0, 4);
      if (cams.length) rows.push({ row: 'cameras', state: 'new', label: 'Cameras', why: cams.map(nameOf).join(', '), patch: { cameras: cams.map((id) => ({ id, name: nameOf(id) })) } });
      else rows.push({ row: 'cameras', state: 'none', label: 'Cameras', why: st.length ? 'No cameras in Home Assistant.' : 'Connect Home Assistant first.' });
    }
    if (raw?.heating) rows.push({ row: 'heating', state: 'have', label: 'Heating', why: 'Already in the config.' });
    else {
      const cl = ids('climate');
      if (cl.length) rows.push({ row: 'heating', state: 'new', label: 'Heating', why: `${cl.length} thermostat${cl.length > 1 ? 's' : ''}: ${cl.slice(0, 3).map(nameOf).join(', ')}`, patch: { heating: { zones: cl.slice(0, 6).map((id) => ({ id })) } } });
      else rows.push({ row: 'heating', state: 'none', label: 'Heating', why: st.length ? 'No thermostats in Home Assistant.' : 'Connect Home Assistant first.' });
    }
    return { rows, ha: st.length > 0 };
  }

  /** The config after a step's patch; only the fields that step may set. */
  function patched(raw, step, patch) {
    const next = structuredClone(raw);
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new HttpError(400, 'patch: an object');
    const many = Array.isArray(next.rooms);
    if (step === 'room') {
      const name = typeof patch.name === 'string' ? patch.name.trim() : '';
      if (!ROOM_NAME.test(name)) throw new HttpError(400, 'name: 1 to 30 letters, digits and spaces');
      if (many) next.rooms[0] = { ...next.rooms[0], name };
      else next.room = { ...(next.room ?? {}), name };
      if (patch.lights !== undefined) {
        if (!Array.isArray(patch.lights) || patch.lights.length > 30) throw new HttpError(400, 'lights: a list (at most 30)');
        const lights = patch.lights.map((l) => ({ id: String(l?.id ?? ''), name: String(l?.name ?? '').slice(0, 40) }));
        if (many) next.rooms[0].lights = lights; else next.lights = lights;
      }
      return next;
    }
    if (step === 'layout') {
      const extra = Object.keys(patch).filter((k) => !LAYOUT_KEYS.includes(k));
      if (extra.length) throw new HttpError(400, `the starter Home sets only ${LAYOUT_KEYS.join(', ')} (not ${extra.join(', ')})`);
      for (const [k, v] of Object.entries(patch)) {
        if (k === 'lights' && many) next.rooms[0].lights = v; else next[k] = v;
      }
      return next;
    }
    if (step === 'dock') {
      const d = patch.dock_screen;
      if (!d || typeof d !== 'object' || Array.isArray(d)) throw new HttpError(400, 'patch.dock_screen: an object');
      const extra = Object.keys(d).filter((k) => !DOCK_KEYS.includes(k));
      if (extra.length) throw new HttpError(400, `dock_screen: unknown ${extra.join(', ')}`);
      next.remote = { ...(next.remote ?? {}), dock_screen: { ...(next.remote?.dock_screen ?? {}), ...d } };
      return next;
    }
    throw new HttpError(400, 'step: room, layout or dock');
  }

  async function haTest() {
    if (!deps.haUrl || !deps.haToken) return { ok: false, said: 'HA_URL and HA_TOKEN are not set in the server\'s environment. Set them, then restart the server.' };
    if (deps.status?.()?.ha?.connected) return { ok: true, said: 'Home Assistant is connected.' };
    try {
      const r = await deps.fetch(`${deps.haUrl.replace(/\/$/, '')}/api/`, { headers: { Authorization: `Bearer ${deps.haToken}` }, signal: AbortSignal.timeout(6000) });
      if (r.status === 401 || r.status === 403) return { ok: false, said: 'Home Assistant answered, but refused the token. Make a new long-lived token (your HA profile, Security) and set HA_TOKEN.' };
      if (!r.ok) return { ok: false, said: `Home Assistant answered ${r.status}. Check HA_URL (e.g. http://homeassistant.local:8123).` };
      return { ok: true, said: 'Home Assistant answers and takes the token. The live link is not up yet: restart the server.' };
    } catch (e) { return { ok: false, said: `No answer from HA_URL (${String(e.message).slice(0, 80)}). Check the address and that this machine can reach it.` }; }
  }

  return {
    'GET /admin/api/wizard': () => checks(),
    'POST /admin/api/wizard/progress': (b) => {
      const p = progress();
      if (b.at !== undefined) { if (!STEPS.includes(b.at)) throw new HttpError(400, `at: one of ${STEPS.join(', ')}`); p.at = b.at; }
      if (b.mark !== undefined) {
        if (!STEPS.includes(b.mark?.step) || !MARKS.includes(b.mark?.as)) throw new HttpError(400, 'mark: { step, as: done | skipped | todo }');
        if (b.mark.as === 'todo') delete p.marks[b.mark.step]; else p.marks[b.mark.step] = b.mark.as;
      }
      if (b.dismissed !== undefined) p.dismissed = b.dismissed === true;
      if (b.finished !== undefined) p.finished = b.finished === true;
      keep(p);
      return { ok: true, progress: p };
    },
    'POST /admin/api/wizard/test': async (b) => {
      const what = b.what;
      if (!['ha', 'ma', 'atv', 'protect', 'mqtt'].includes(what)) throw new HttpError(400, 'what: ha, ma, atv, protect or mqtt');
      if (Date.now() - lastTest < 1000) throw new HttpError(429, 'one test a second');
      lastTest = Date.now();
      if (what === 'ha') return { what, ...(await haTest()) };
      const sv = checks().steps.find((x) => x.id === 'connections').services[what];
      return { what, ok: sv.state === 'good', said: sv.why };
    },
    'GET /admin/api/wizard/areas': async () => {
      if (!deps.haUrl || !deps.haToken) return { source: 'none', areas: [] };
      if (Date.now() - areaCache.at > 30_000 || !areaCache.areas) {
        const template = "{% set ns = namespace(o=[]) %}{% for a in areas() %}{% set ns.o = ns.o + [{'id': a, 'name': area_name(a), 'lights': area_entities(a) | select('match', 'light\\.') | list}] %}{% endfor %}{{ ns.o | tojson }}";
        try {
          const r = await deps.fetch(`${deps.haUrl.replace(/\/$/, '')}/api/template`, { method: 'POST', headers: { Authorization: `Bearer ${deps.haToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ template }), signal: AbortSignal.timeout(8000) });
          const list = r.ok ? JSON.parse(await r.text()) : null;
          areaCache = { at: Date.now(), areas: Array.isArray(list) ? list.slice(0, 100).map((a) => ({ id: String(a.id).slice(0, 60), name: String(a.name ?? a.id).slice(0, 60), lights: (Array.isArray(a.lights) ? a.lights : []).filter((x) => /^light\.[a-z0-9_]+$/.test(x)).slice(0, 30) })) : null };
        } catch { areaCache = { at: Date.now(), areas: null }; }
      }
      return { source: areaCache.areas ? 'ha' : 'none', areas: (areaCache.areas ?? []).map((a) => ({ ...a, lights: a.lights.map((id) => ({ id, name: nameOf(id) })) })) };
    },
    'GET /admin/api/wizard/starter': (b, url) => starter(url.searchParams.get('area')),
    'POST /admin/api/wizard/save': async (b) => {
      // the guide's one rule: the page asks first; without the user's yes nothing is written
      if (b.confirm !== true) throw new HttpError(400, 'nothing was saved: the setup guide saves only with confirm: true (the page asks you first)');
      if (typeof b.base !== 'string') throw new HttpError(400, 'base: the hash of the config the page loaded');
      baseOk(b);
      const { raw } = readRaw();
      if (!raw) throw new HttpError(409, 'the config does not parse: fix it in the Config page first');
      const next = compactConfig(patched(raw, b.step, b.patch));
      const r = await saveRaw(next);
      deps.log?.(`admin: setup guide saved the ${b.step} step`);
      // 23 Dec: the docked screen switched on or off here: the dock mode goes back to the config's default (Screen when
      // it is on and the remote runs v18), rather than a choice made before (src/remoteprefs.js, data/brain/dock-mode)
      if (b.step === 'dock' && typeof b.patch?.dock_screen?.enabled === 'boolean') rmSync(join(deps.brainDir, 'dock-mode'), { force: true });
      return { ...r, step: b.step };
    }
  };
}
