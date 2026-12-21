// Routing harness (child process of test/routing.test.mjs): presses the remote's keys and runs the controller's actions
// in a scratch copy of src/, and records every call they would make. Never run it on the real tree.
//
// Offline by construction, and recorded at the transport, below the providers, so the same harness also runs the code
// from before Phase 2 (the house's routes must not change):
//  - Home Assistant: never started; ha.call is replaced by a recorder;
//  - Music Assistant: a fake WebSocket that records every command and answers reads from made-up data;
//  - fetch: POSTs to the bridge (atv.example) and anything to the brain (192.0.2.x, RFC 5737) are recorded and answered;
//    everything else fails; child processes throw;
//  - ui.js runs dry (its dry hook): a key gives the action strings it would run, and the harness runs those itself.
//
// env: ROUTE_ROOT (scratch tree), ROUTE_SCENARIO (tv-on-bridge | tv-off-ha), ROUTE_EXTRA=1 (also the Phase 2 actions:
// tv.vol+, ir:...). Prints one JSON line: { rows: [{ input, actions, calls, error }], violations }.
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const ROOT = process.env.ROUTE_ROOT, SCENARIO = process.env.ROUTE_SCENARIO ?? 'tv-on-bridge', EXTRA = process.env.ROUTE_EXTRA === '1';
if (!ROOT) { console.error('ROUTE_ROOT must be set'); process.exit(2); }
const violations = [];
let calls = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── no processes; fetch recorded for the bridge and the brain only ──
const require = createRequire(import.meta.url);
const cp = require('node:child_process');
for (const f of ['execFile', 'exec', 'spawn', 'execFileSync', 'execSync', 'spawnSync']) cp[f] = () => { violations.push(`child_process.${f}`); throw new Error('no processes in routing tests'); };
syncBuiltinESMExports();
// The stock brain's project, as its API is documented (rooms / devices / macros / recipes by key). Made up.
const PROJECT = { name: 'home', rooms: { 1001: { key: '1001', name: 'Den',
  devices: { 2002: { key: '2002', name: 'Projector', macros: { 3001: { key: '3001', name: 'POWER ON' }, 3002: { key: '3002', name: 'POWER OFF' }, 3003: { key: '3003', name: 'CURSOR UP' }, 3009: { key: '3009', name: 'LENS MEMORY 1' } } } },
  recipes: { 4001: { key: '4001', name: 'Watch a film' } } } } };
globalThis.fetch = async (u, o = {}) => {
  const url = String(u), method = o.method ?? 'GET';
  if ((/^http:\/\/atv\.example\//.test(url) && method === 'POST') || /^http:\/\/192\.0\.2\.\d+[:/]/.test(url)) {
    calls.push({ via: 'http', method, url, ...(o.body ? { body: JSON.parse(o.body) } : {}) });
    return new Response(/\/v1\/projects\/home$/.test(url) ? JSON.stringify(PROJECT) : '', { status: 200 });
  }
  throw new Error(`offline (routing): ${url.split('?')[0]}`);
};

// ── fake Music Assistant: reads answered, commands recorded ─────────
const ITEM = { uri: 'example://track/1', item_id: '1', provider: 'example', media_type: 'track', name: 'Harbour Lights', artists: [{ name: 'Mira Holt' }] };
const MA_READ = { info: () => ({}), 'music/item_by_uri': () => ITEM, 'player_queues/all': () => [], 'config/providers': () => [], 'players/all': () => [], 'player_queues/get_active_queue': () => null, 'player_queues/items': () => [] };
class FakeWebSocket {
  static OPEN = 1;
  readyState = 0;
  constructor(url) {
    if (!/^ws:\/\/ma\.example/.test(String(url))) { violations.push(`websocket ${url}`); throw new Error('no network'); }
    setTimeout(() => { this.readyState = 1; this.onmessage?.({ data: JSON.stringify({ server_id: 'routing' }) }); }, 0);
  }
  send(raw) {
    const m = JSON.parse(raw);
    const reply = (o) => setTimeout(() => this.onmessage?.({ data: JSON.stringify(o) }), 0);
    if (m.command === 'auth') return reply({ message_id: 'auth', result: {} });
    const read = MA_READ[m.command];
    if (!read) calls.push({ via: 'ma', command: m.command, args: m.args ?? {} });
    reply({ message_id: m.message_id, result: read ? read(m.args ?? {}) : {} });
  }
  close() { this.readyState = 3; }
}
globalThis.WebSocket = FakeWebSocket;

// ── the code under test (the scratch copy) ──────────────────────────
const mod = (f) => import(pathToFileURL(path.join(ROOT, 'src', f)).href);
const cfg = await mod('config.js');
const { ha } = await mod('ha.js');
const ctl = await mod('controller.js');
const atvb = await mod('atv.js');
const ui = await mod('ui.js');
ha.call = (domain, service, data = {}, target) => { calls.push({ via: 'ha', service: `${domain}.${service}`, data, ...(target ? { target } : {}) }); return Promise.resolve(); };

// ── a fake house state from the config ──────────────────────────────
const { MUSIC, APPLE_TV, TV, LIGHTS, SCENES, ALL_OFF, DOORBELL, HOUSE_SCENES } = cfg;
const on = SCENARIO.startsWith('tv-on'), bridge = SCENARIO.endsWith('bridge') && !!APPLE_TV.bridgeUrl;
const now = new Date().toISOString();
const st = (id, state, attributes = {}) => { if (id) ha.states.set(id, { entity_id: id, state: String(state), attributes, last_changed: now, last_updated: now }); };
ha.connected = true;
st(TV.watts, on ? 130 : 10);
st(TV.entity, on ? 'on' : 'off');
st(APPLE_TV.remote, on ? 'on' : 'off');
const apps = [...new Set([...(APPLE_TV.quickApps ?? []).map((q) => q.name), ...(APPLE_TV.favouriteApps ?? [])])];
st(APPLE_TV.media, on ? 'playing' : 'standby', { app_name: 'Example TV', source_list: apps });
LIGHTS.forEach((l, i) => st(l.id, i === 0 ? 'on' : 'off', i === 0 ? { brightness: 128 } : {}));
(ALL_OFF ?? []).forEach((id, i) => { if (!ha.states.has(id)) st(id, i < 2 ? 'on' : 'off'); });
st(DOORBELL.lcdText, 'WELCOME');
const ids = [...new Set([MUSIC.player, ...(MUSIC.rooms ?? []).map((r) => r.id), ...(MUSIC.downstairs ?? [])])].filter(Boolean);
ctl.music.players = new Map(ids.map((id, i) => [id, { player_id: id, display_name: `Speaker ${i + 1}`, available: true, playback_state: i === 0 && !on ? 'playing' : 'idle', state: 'idle', volume_level: 30 + i * 7, volume_muted: false, group_members: [] }]));
ctl.music.queue = { queue_id: MUSIC.player, current_index: 0, shuffle_enabled: false, repeat_mode: 'off' };
ctl.music.ok = true;
// providers.music ha (Phase 3): the speakers are media_players in Home Assistant, the room's own playing with the TV off
if (MUSIC.provider === 'ha') { ctl.music.players = new Map(); (cfg.ALL_SPEAKERS ?? []).forEach((id, i) => st(id, i === 0 && !on ? 'playing' : 'idle', { volume_level: 0.3, is_volume_muted: false, media_title: 'Harbour Lights' })); }
(cfg.ALL_LIGHTS ?? []).forEach((id) => { if (!ha.states.has(id)) st(id, cfg.lightById(id) && !LIGHTS.length ? 'off' : 'on'); }); // the other rooms' lights (Phase 3): on, so All off has work
// a configured bridge keeps its last app list on disk (data/atv-apps.json) even while it is down; HA only: none
const quick = new Map((APPLE_TV.quickApps ?? []).map((q) => [q.name, q.id]));
atvb.atv.apps = APPLE_TV.bridgeUrl ? apps.map((name) => ({ name, id: quick.get(name) ?? `example.app.${name.toLowerCase().replace(/[^a-z0-9]+/g, '')}` })) : [];
if (bridge) {
  atvb.atv.ok = true;
  atvb.atv.state = { paired: true, connected: true, power: on ? 'on' : 'off', app: atvb.atv.apps[0], playing: { state: on ? 'playing' : 'idle' } };
} else { atvb.atv.ok = false; atvb.atv.state = null; }

// ── keys and actions ─────────────────────────────────────────────────
const actions = [];
ui.setUiLog(() => {});
ui.setDryHook((a) => actions.push(a));
const KEYS = ['zza.up', 'zza.down', 'zza.left', 'zza.right', 'zza.ok', 'zza.back', 'zza.home', 'zza.play', 'zza.fwd', 'zza.rew', 'zza.cc',
  'zzah.up', 'zzah.ok', 'zzah.back', ...(APPLE_TV.quickApps ?? []).map((q) => `zza.app.${q.key}`),
  'zzmn.home', 'zzbk.home', 'zzh.chu', 'zzh.chd', 'zzpower', 'zzvolup', 'zzvoldn', 'zzmute', 'zzplay', 'zznext', 'zzprev'];
const b64 = (s) => Buffer.from(s).toString('base64url');
const other = ids[1] ?? 'example_speaker';
const L = LIGHTS[0]?.id;
const ACTIONS = [
  ...(L ? [`light:${L}:50`, `light:${L}:0`, `light.toggle:${L}`, `light.step:${L}:1`, `light.step:${L}:-1`] : []),
  ...SCENES.map((s) => `scene:${s.id}`), 'lights.off', 'lights.pause', 'lights.resume',
  ...HOUSE_SCENES.filter((s) => on || !s.steps.some((x) => x.do === 'atv.app')).map((s) => `hscene:${s.key}`), 'all.pause',
  ...(DOORBELL.replies ?? []).map((_, i) => `door.say:${i}`),
  'music.toggle', 'music.play', 'music.pause', 'music.next', 'music.prev', 'music.vol+', 'music.vol-', 'music.vol:40', 'music.mute',
  'music.shuffle', 'music.repeat', 'music.clear', 'music.tvaudio', 'spotify.fix',
  `play:play:${b64(ITEM.uri)}`, `play:next:${b64(ITEM.uri)}`, `play:add:${b64(ITEM.uri)}`, `play:shuffle:${b64(ITEM.uri)}`, `playfrom:${b64('example://album/1')}:${b64(ITEM.uri)}`, 'queue.jump:2',
  `room.join:${other}`, `room.leave:${other}`, `room.send:${other}`, `room.take:${other}`, `room.toggle:${other}`, `room.mute:${other}`, `room.vol+:${other}`, `room.vol-:${other}`,
  'atv:up', 'atv:ok', 'atv:menu', 'atv:home', 'atv:apps', 'atv:cc', 'atv:play_pause', 'atv:next', 'atv:previous', 'atvh:right',
  'atv.power', 'tv.power', 'atv.vol+', 'atv.vol-', 'atv.mute', ...(APPLE_TV.quickApps ?? []).flatMap((q) => [`atv.app:${q.id}`, `atv.app:${q.name}`]),
  ...(EXTRA ? ['tv.vol+', 'tv.vol-', 'tv.mute', ...Object.entries(cfg.IR?.devices ?? {}).flatMap(([d, x]) => ['power_on', 'power_off', 'volume_up', ...Object.keys(x.commands ?? {})].map((c) => `ir:${d}:${c}`))] : [])
];
const clean = (c) => JSON.parse(JSON.stringify(c)); // undefined fields out: old and new code compare equal
// 21 Dec: a volume step now starts from the level sent last (3 s, providers volStep); each key and action here is judged
// on its own, as the old code knows no such thing, so the levels sent are forgotten before each one (absent before)
const { volForget = () => {} } = await mod('providers/index.js').catch(() => ({}));
const rows = [];
for (const key of KEYS) {
  actions.length = 0; calls = []; volForget();
  let error = null;
  try { ui.uiAction(key); } catch (e) { error = e.message; }
  await sleep(/vol|mute/.test(key) ? 260 : 160); // held-key throttles (140 ms) and the volume's 150 ms batching
  const acts = [...actions];
  for (const a of acts) { try { await ctl.run(a); } catch (e) { error = e.message; } }
  await sleep(/atv:apps|zza\.cc/.test(acts.join()) ? 200 : 5);
  rows.push({ input: key, actions: acts, calls: calls.map(clean), error });
}
for (const a of ACTIONS) {
  calls = []; volForget();
  let error = null;
  try { await ctl.run(a); } catch (e) { error = e.message; }
  await sleep(a === 'atv:apps' ? 200 : 5);
  rows.push({ input: a, actions: [a], calls: calls.map(clean), error });
}
// Phase 3, several rooms: each room in turn from the Rooms screen (zzrm.ok.<i>), then the keys and actions that follow
// the room (the music, the lights, Home's CH), recorded as "<room>/<input>"
if ((cfg.ROOMS?.length ?? 1) > 1) {
  const press = async (input, key) => {
    actions.length = 0; calls = []; volForget();
    let error = null;
    try { if (key) ui.uiAction(input); else await ctl.run(input); } catch (e) { error = e.message; }
    await sleep(160);
    const acts = key ? [...actions] : [input];
    if (key) for (const a of acts) { try { await ctl.run(a); } catch (e) { error = e.message; } }
    await sleep(5);
    rows.push({ input: `${cfg.ROOM.name}/${input}`, actions: acts, calls: calls.map(clean), error });
  };
  for (let i = 0; i < cfg.ROOMS.length; i++) {
    await sleep(450); // the room key's own throttle
    await press(`zzrm.ok.${i}`, true);
    for (const a of ['music.toggle', 'music.next', 'music.vol:40', 'lights.off', ...cfg.SCENES.map((x) => `scene:${x.id}`)]) await press(a, false);
    for (const k of ['zzplay', 'zzh.sc.0']) await press(k, true);
  }
  await sleep(450);
  await press('zzh.chu', true); // with the TV off and home.ch rooms: the next room (the first again, from the last)
  rows.push({ input: 'room-after-chu', actions: [], calls: [], error: null, room: cfg.ROOM.name });
}
console.log(JSON.stringify({ scenario: SCENARIO, rows, violations }));
process.exit(0);
