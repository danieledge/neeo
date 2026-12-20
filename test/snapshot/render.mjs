// Snapshot renderer (child process of test/snapshot.test.mjs). Never run it on the real tree: the test copies src/ into
// a scratch folder with its own data/ (config, ui-options, a fake img-key) and runs this there, so nothing the dev
// server reads or writes is touched.
//
// Offline and dry-run by construction:
//  - fetch is stubbed (every call rejects), and child_process.execFile / spawn / exec throw;
//  - WebSocket is a fake Music Assistant that answers read-only commands from made-up data and fails anything else;
//  - Home Assistant is never started: its state map is filled directly and ha.call() has no socket;
//  - NEEO_DRYRUN=1, and the clock is frozen (SNAP_TIME, ms since 1970) with TZ given by the parent.
//
// Writes into SNAP_OUT: gui.xml (gui_xml screens, popups, fonts, layout number), screens/<name>.xml (each screen's
// guidata content, peeked) and sim/<id>.json (the simulator's screens). Prints a JSON summary on stdout.
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const ROOT = process.env.SNAP_ROOT, OUT = process.env.SNAP_OUT, SCENARIO = process.env.SNAP_SCENARIO ?? 'tv';
if (!ROOT || !OUT) { console.error('SNAP_ROOT and SNAP_OUT must be set'); process.exit(2); }
const violations = [];

// ── frozen clock ─────────────────────────────────────────────────────
const T0 = Number(process.env.SNAP_TIME);
const RealDate = Date;
class FrozenDate extends RealDate {
  constructor(...a) { if (a.length) super(...a); else super(T0); }
  static now() { return T0; }
}
globalThis.Date = FrozenDate;

// ── no network, no processes ─────────────────────────────────────────
globalThis.fetch = async (u) => { throw new Error(`offline (snapshot): ${String(u).split('?')[0]}`); };
const require = createRequire(import.meta.url);
const cp = require('node:child_process');
for (const f of ['execFile', 'exec', 'spawn', 'execFileSync', 'execSync', 'spawnSync']) cp[f] = () => { violations.push(`child_process.${f}`); throw new Error('no processes in snapshot tests'); };
syncBuiltinESMExports();

// ── fake Music Assistant (read-only) ────────────────────────────────
const art = (n) => ({ metadata: { images: [{ type: 'thumb', path: `https://img.example/cover-${n}.jpg`, provider: 'example' }] } });
const track = (n, name, artist, album) => ({ uri: `example://track/${n}`, item_id: String(n), provider: 'example', media_type: 'track', name, duration: 180 + n, artists: [{ name: artist, uri: `example://artist/${n}` }], album: { name: album, uri: `example://album/${n}` }, ...art(n) });
const TRACKS = [
  track(1, 'Harbour Lights', 'The Paper Kites Example', 'Quiet Rooms'), track(2, 'Lantern Song', 'Mira Holt', 'North Facing'),
  track(3, 'Slow River', 'Ada Vance', 'Field Notes'), track(4, 'Copper Sky', 'Mira Holt', 'North Facing'),
  track(5, 'Long Weekend', 'The Example Trio', 'Saturdays'), track(6, 'Paper Moon Waltz', 'Ada Vance', 'Field Notes')
];
const LIB = {
  playlists: [{ uri: 'example://playlist/1', item_id: 'p1', provider: 'example', media_type: 'playlist', name: 'Sunday Morning', owner: 'Example', ...art(11) }, { uri: 'example://playlist/2', item_id: 'p2', provider: 'example', media_type: 'playlist', name: 'Dinner Jazz', owner: 'Example', ...art(12) }],
  albums: [{ uri: 'example://album/1', item_id: 'a1', provider: 'example', media_type: 'album', name: 'Quiet Rooms', artists: [{ name: 'The Paper Kites Example' }], ...art(21) }, { uri: 'example://album/2', item_id: 'a2', provider: 'example', media_type: 'album', name: 'North Facing', artists: [{ name: 'Mira Holt' }], ...art(22) }],
  artists: [{ uri: 'example://artist/1', item_id: 'r1', provider: 'example', media_type: 'artist', name: 'Ada Vance', ...art(31) }, { uri: 'example://artist/2', item_id: 'r2', provider: 'example', media_type: 'artist', name: 'Mira Holt', ...art(32) }],
  radios: [{ uri: 'example://radio/1', item_id: 'd1', provider: 'example', media_type: 'radio', name: 'Example FM', ...art(41) }, { uri: 'example://radio/2', item_id: 'd2', provider: 'example', media_type: 'radio', name: 'Test Signal Radio', ...art(42) }],
  tracks: TRACKS
};
const ALL = [...Object.values(LIB).flat()];
const MA_READ = {
  'music/recently_played_items': () => TRACKS.slice(0, 5),
  'music/item_by_uri': (a) => ALL.find((x) => x.uri === a.uri) ?? TRACKS[0],
  'music/albums/album_tracks': () => TRACKS.slice(0, 4),
  'music/playlists/playlist_tracks': () => TRACKS,
  'music/artists/artist_albums': () => LIB.albums,
  'music/artists/artist_tracks': () => TRACKS.slice(2, 5),
  'music/search': () => ({ artists: [], albums: [], tracks: [], playlists: [], radio: [] }),
  info: () => ({})
};
class FakeWebSocket {
  static OPEN = 1;
  readyState = 0;
  constructor(url) {
    if (!/^ws:\/\/ma\.example/.test(String(url))) { violations.push(`websocket ${url}`); throw new Error('no network'); }
    setTimeout(() => { this.readyState = 1; this.onmessage?.({ data: JSON.stringify({ server_id: 'snapshot' }) }); }, 0);
  }
  send(raw) {
    const m = JSON.parse(raw);
    const reply = (o) => setTimeout(() => this.onmessage?.({ data: JSON.stringify(o) }), 0);
    if (m.command === 'auth') return reply({ message_id: 'auth', result: {} });
    const lib = /^music\/(\w+)\/library_items$/.exec(m.command);
    const fn = lib ? () => (m.args?.favorite ? (LIB[lib[1]] ?? []).slice(0, 1) : LIB[lib[1]] ?? []) : MA_READ[m.command];
    if (!fn) { violations.push(`MA ${m.command}`); return reply({ message_id: m.message_id, error_code: 99, details: 'not allowed in snapshot tests' }); }
    reply({ message_id: m.message_id, result: fn(m.args ?? {}) });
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
const screens = await mod('screens.js');

// ── a fake house state, built from the config (no entity id is written here) ──
const iso = (ms) => new RealDate(T0 + ms).toISOString();
const st = (id, state, attributes = {}, changedMs = -600_000) => ha.states.set(id, { entity_id: id, state: String(state), attributes, last_changed: iso(changedMs), last_updated: iso(changedMs) });
const { MUSIC, APPLE_TV, TV, LIGHTS, SCENES, LIGHT_PAUSE, ALL_OFF, CAMERAS, DOORBELL, HAS, ROOMS, ALL_LIGHTS, ALL_SPEAKERS } = cfg;
// Phase 3: SNAP_ROOM = the room the remote is on (a house with several rooms); 0 by default
if (process.env.SNAP_ROOM) cfg.useRoom(Number(process.env.SNAP_ROOM));
const sc = {
  tv: { watts: 130, music: 'paused', lights: 1, ringAgo: 26 * 3600_000, bridge: true, door: false },
  music: { watts: 40, music: 'playing', lights: 2, ringAgo: 3 * 3600_000, bridge: false, door: false },
  door: { watts: 10, music: 'idle', lights: 0, ringAgo: 5000, bridge: false, door: true }
}[SCENARIO];
if (!sc) { console.error(`unknown scenario ${SCENARIO}`); process.exit(2); }

ha.connected = true;
if (TV.watts) st(TV.watts, sc.watts, { unit_of_measurement: 'W' });
if (TV.entity) st(TV.entity, sc.watts > 95 ? 'on' : 'off'); // a TV with no power sensor: its own entity
if (TV.frameScreen) st(TV.frameScreen, 'Auto', { options: ['Auto', 'On', 'Off'] });
if (APPLE_TV.remote) st(APPLE_TV.remote, sc.watts > 95 ? 'on' : 'off');
if (APPLE_TV.media) st(APPLE_TV.media, sc.watts > 95 ? 'playing' : 'standby', sc.watts > 95
  ? { app_name: 'Example TV', app_id: 'example.tv', media_title: 'The Example Hour', media_series_title: 'Example Series', media_season: 2, media_episode: 5, media_duration: 3600, media_position: 1200, media_position_updated_at: iso(-60_000) }
  : {});
LIGHTS.forEach((l, i) => st(l.id, i < sc.lights ? 'on' : 'off', i < sc.lights ? { brightness: 128 + i * 40, friendly_name: l.name } : { friendly_name: l.name }));
for (const id of ALL_LIGHTS) if (!ha.states.has(id)) st(id, 'off'); // the other rooms' lights (Phase 3)
for (const id of ALL_OFF ?? []) if (!ha.states.has(id)) st(id, 'off');
SCENES.forEach((s, i) => st(s.id, i === 0 && sc.lights ? iso(-3600_000) : iso(-3 * 86_400_000)));
if (LIGHT_PAUSE?.timer) st(LIGHT_PAUSE.timer, sc.door ? 'active' : 'idle', sc.door ? { finishes_at: iso(45 * 60_000) } : {});
if (DOORBELL.ring) st(DOORBELL.ring, iso(-sc.ringAgo));
if (DOORBELL.person) st(DOORBELL.person, sc.door ? 'on' : 'off');
if (DOORBELL.lcdText) st(DOORBELL.lcdText, 'WELCOME');
if (DOORBELL.lcdSelect) st(DOORBELL.lcdSelect, 'WELCOME', { options: ['WELCOME', 'LEAVE PACKAGE AT DOOR'] });
for (const c of CAMERAS) st(c.id, 'idle', { friendly_name: c.name, entity_picture: `/api/camera_proxy/${c.id}?token=example` });
if (HAS.doorbell) ctl.door.ringAt = T0 - sc.ringAgo;
if (sc.door && HAS.doorbell) ctl.door.popupUntil = T0 + 60_000;

// music players: the configured ones (their own names), plus one made-up speaker for "every other MA speaker"
const ids = [...new Set([MUSIC.player, ...(MUSIC.rooms ?? []).map((r) => r.id), ...(MUSIC.downstairs ?? [])])].filter(Boolean);
const nameOf = (id) => (MUSIC.rooms ?? []).find((r) => r.id === id)?.name ?? (id === MUSIC.player ? MUSIC.name : `Speaker ${ids.indexOf(id) + 1}`);
const cur = TRACKS[0];
const media = (t) => ({ queue_item_id: `q${t.item_id}`, title: t.name, artist: t.artists[0].name, album: t.album.name, image_url: `http://ma.example/imageproxy/0a1b2c3d?size=512`, duration: t.duration, elapsed_time: 64, elapsed_time_last_updated: (T0 - 4000) / 1000, uri: t.uri });
const players = [...ids, 'example_speaker'].map((id, i) => ({
  player_id: id, display_name: id === 'example_speaker' ? 'Example Speaker' : nameOf(id), available: true, powered: true, type: 'player',
  playback_state: i === 0 ? sc.music : i === 1 && sc.music === 'playing' ? 'playing' : 'idle', state: i === 0 ? sc.music : 'idle',
  volume_level: 30 + i * 7, volume_muted: false, active_source: id,
  group_members: i === 0 && sc.music === 'playing' && ids[1] ? [id, ids[1]] : [],
  current_media: i === 0 && sc.music !== 'idle' ? media(cur) : i === 1 ? media(TRACKS[4]) : null,
  elapsed_time: 64, elapsed_time_last_updated: (T0 - 4000) / 1000
}));
ctl.music.players = new Map(players.map((p) => [p.player_id, p]));
ctl.music.ok = true;
ctl.music.queue = { queue_id: MUSIC.player, current_index: 0, shuffle_enabled: false, repeat_mode: 'off', items: TRACKS.length, current_item: { queue_item_id: 'q1', name: cur.name, media_item: cur } };
ctl.music.queueItems = TRACKS.map((t) => ({ queue_item_id: `q${t.item_id}`, name: `${t.artists[0].name} - ${t.name}`, duration: t.duration, media_item: t }));
ctl.music.queueStart = 0; ctl.music.queueAt = T0;
// providers.music ha (Phase 3): each room's media_player in Home Assistant, the remote's room playing or paused
if (MUSIC.provider === 'ha') {
  ctl.music.players = new Map(); ctl.music.queue = null; ctl.music.queueItems = [];
  ALL_SPEAKERS.forEach((id, i) => st(id, i === 0 || id === MUSIC.player ? (sc.music === 'idle' ? 'idle' : sc.music) : 'off', sc.music !== 'idle' && (i === 0 || id === MUSIC.player)
    ? { friendly_name: `Speaker ${i + 1}`, volume_level: 0.3, is_volume_muted: false, media_title: cur.name, media_artist: cur.artists[0].name, media_album_name: cur.album.name, media_duration: cur.duration, media_position: 64, media_position_updated_at: iso(-4000), entity_picture: '/api/media_player_proxy/example?token=example' }
    : { friendly_name: `Speaker ${i + 1}`, volume_level: 0.2 }));
}

// Apple TV: the app list from the config's own app names (made-up bundle ids where the config has none)
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
const quick = new Map((APPLE_TV.quickApps ?? []).map((q) => [q.name, q.id]));
const appList = [...new Set([...(APPLE_TV.favouriteApps ?? []), 'Example Player', 'Sample Sports', ...(APPLE_TV.lastApps ?? []), ...(APPLE_TV.hiddenApps ?? [])])]
  .map((name) => ({ name, id: quick.get(name) ?? `example.app.${slug(name)}` }));
// with a bridge its app list; Home Assistant only: the media_player's source list (names, no bundle ids)
if (APPLE_TV.bridgeUrl) atvb.atv.apps = appList;
else if (APPLE_TV.media) ha.states.get(APPLE_TV.media).attributes.source_list = appList.map((a) => a.name);
atvb.atv.icons = {};
if (sc.bridge && APPLE_TV.bridgeUrl) {
  atvb.atv.ok = true;
  const app = atvb.atv.apps[0];
  atvb.atv.state = { paired: true, connected: true, power: 'on', app, keyboard: false, volume: null,
    playing: { state: 'playing', title: 'The Example Hour', sub: 'Example Series - S2 E5', duration: 3600, position: 1200, at: (T0 - 30_000) / 1000, art: 'abc123' } };
}

// ── render ───────────────────────────────────────────────────────────
const pretty = (xml) => xml.replace(/></g, '>\n<');
const write = (rel, s) => { const f = path.join(OUT, rel); mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, s); };
const gui = ui.uiGuiXml();
const pop = ui.uiPopups();
write('gui.xml', `<!-- layout ${ui.GUI_LAYOUT} fonts ${ui.nativeFonts().join(',')} -->\n${pretty(gui)}\n<!-- popups -->\n${pretty(pop)}\n`);
const names = ui.screenNames().filter((n) => n !== 'fw'); // the Firmware screen pings the remote: never here
// (Phase 3: only the simulator's screens of parts the house has)
const SIM = ['home', HAS.music && 'music', HAS.ma && 'lib', HAS.ma && 'list/recent/0', HAS.ma && 'list/albums/0', HAS.ma && 'queue/0', HAS.ma && 'rooms/0', HAS.tv && 'atv', HAS.appleTv && 'apps/0', LIGHTS.length && 'lights/0', HAS.cameras && 'cams', CAMERAS[0] ? `cam/${CAMERAS[0].id}` : null].filter(Boolean);
const pass = async () => {
  const out = {};
  for (const n of names) out[n] = ui.uiGuidata({ peek: n });
  const sim = {};
  for (const id of SIM) sim[id] = await screens.build(id).catch((e) => ({ error: e.message }));
  if (HAS.doorbell) sim['popup/doorbell'] = screens.popup('doorbell');
  return { out, sim };
};
await pass(); // starts the background loads (library lists, items)
await new Promise((r) => setTimeout(r, 600));
await pass();
await new Promise((r) => setTimeout(r, 300));
const { out, sim } = await pass();
for (const [n, x] of Object.entries(out)) write(`screens/${n}.xml`, pretty(x) + '\n');
// the search screen with keys typed (4 8 3, "gue…"): only its variables may differ from the empty screen's layout
if (out.search) {
  for (const d of '483') ui.uiAction(`zzs.k.${d}`);
  const typed = ui.uiGuidata({ peek: 'search' });
  const shape = (x) => x.replace(/<element [^>]*>[^<]*<\/element>/g, '').replace(/ (image|text|value|placeholderText)="[^"]*"/g, '');
  if (shape(typed) !== shape(out.search)) violations.push('search: a key changed the layout');
  write('screens/search-typed.xml', pretty(typed) + '\n');
}
for (const [id, s] of Object.entries(sim)) write(`sim/${id.replace(/\//g, '_')}.json`, JSON.stringify(s, null, 1) + '\n');
console.log(JSON.stringify({ scenario: SCENARIO, screens: names.length, sim: Object.keys(sim).length, violations }));
process.exit(violations.length ? 3 : 0);
