// npm test     The setup page (Phase 4, src/admin/): login, CSRF, config save, entities, pairing, logs, the preview, and
// the room memory. Offline: the admin router runs on 127.0.0.1 with fakes for Home Assistant, the brain and the restart;
// the config is a temp copy of config.example.yaml (a made-up house). The pairing button's fetch is a fake: nothing is
// ever sent to a brain.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, chmodSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { at, scratch } from './snapshot/scratch.mjs';

process.env.NEEO_CONFIG = at('config.example.yaml'); // settings.js loads at import
const { createAdmin } = await import('../src/admin/index.js');
const { cleanLine, tailLog } = await import('../src/admin/logs.js');
const { overrideUrl } = await import('../src/admin/pair.js');
const { mergeYaml } = await import('../src/admin/configfile.js');
const { savedRoom, saveRoom } = await import('../src/roommem.js');

const TOKEN = 'made-up-admin-token-0123456789';
const HA_TOKEN = 'made-up-ha-token-abcdef123456';

/** An admin router on a free port with fakes; returns { base, dir, file, calls, req(), login(), close() }. */
async function start(over = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'neeo-admin-'));
  const file = path.join(dir, 'config.yaml'), brainDir = path.join(dir, 'brain');
  mkdirSync(brainDir);
  copyFileSync(at('config.example.yaml'), file); chmodSync(file, 0o644);
  const calls = { fetch: [], restart: 0, reload: 0, radio: [], log: [] };
  const deps = {
    token: TOKEN, configFile: file, brainDir,
    status: () => ({ brain: { standalone: true, mode: 'ours', seen: [] }, firmware: {}, ha: { connected: true }, ma: { used: false }, switches: { radio: false, dock: true }, room: { index: 0, rooms: ['Lounge'] } }),
    setRadio: (on) => calls.radio.push(on), setDock: () => {}, reloadRemote: () => { calls.reload++; },
    haStates: () => [
      { entity_id: 'light.kitchen', attributes: { friendly_name: 'Kitchen' } },
      { entity_id: 'light.hall', attributes: { friendly_name: 'Hall', entity_picture: `/api/x?token=${HA_TOKEN}` } },
      { entity_id: 'camera.door', attributes: { entity_picture: `/api/camera_proxy/camera.door?token=${HA_TOKEN}` } }
    ],
    haUrl: 'http://ha.example', haToken: HA_TOKEN, maPlayers: () => [{ id: 'p1', name: 'Speaker' }],
    fetch: async (u, o) => { calls.fetch.push({ url: String(u), o }); return new Response('WITH_GREAT_POWER_COMES_GREAT_RESPONSIBILITY', { status: 200 }); },
    log: (l) => calls.log.push(l), uiOptions: () => 'native scenes', publicHost: '192.0.2.20',
    supervised: false, restart: () => { calls.restart++; }, secrets: () => [HA_TOKEN, TOKEN],
    ...over
  };
  const admin = createAdmin(deps);
  const srv = http.createServer((q, s) => admin.handle(q, s, new URL(q.url, 'http://x')));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  let cookie = '';
  const req = async (p, { body, origin = base, headers = {}, raw } = {}) => {
    const o = { headers: { ...(cookie ? { Cookie: cookie } : {}), ...headers } };
    if (body !== undefined || raw !== undefined) { o.method = 'POST'; o.body = raw ?? JSON.stringify(body); o.headers['Content-Type'] ??= 'application/json'; if (origin) o.headers.Origin = origin; }
    const r = await fetch(base + p, o);
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: r.status, headers: r.headers, text, json };
  };
  const login = async () => { const r = await req('/admin/api/login', { body: { token: TOKEN } }); cookie = (r.headers.get('set-cookie') ?? '').split(';')[0]; return r; };
  return { base, dir, file, calls, req, login, setCookie: (c) => { cookie = c; }, close: () => { srv.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('admin: no token = disabled, and it says how to enable it; a short token too', async () => {
  for (const token of ['', 'short']) {
    const a = await start({ token });
    try {
      const s = await a.req('/admin/api/session');
      assert.equal(s.json.enabled, false);
      assert.match(s.json.how, /NEEO_ADMIN_TOKEN/);
      assert.equal((await a.req('/admin/api/status')).status, 403);
      assert.equal((await a.req('/admin/api/login', { body: { token } })).status, 403);
      assert.equal((await a.req('/admin/api/config')).status, 403);
    } finally { a.close(); }
  }
});

test('admin: wrong token = 401, the right one gives a strict cookie; no cookie or a forged one = 401', async () => {
  const a = await start();
  try {
    assert.equal((await a.req('/admin/api/status')).status, 401);
    assert.equal((await a.req('/admin/api/login', { body: { token: 'wrong-token-wrong-token' } })).status, 401);
    assert.equal((await a.req('/admin/api/login', { body: { token: TOKEN.slice(0, -1) } })).status, 401);
    const r = await a.login();
    assert.equal(r.status, 200);
    const sc = r.headers.get('set-cookie');
    assert.match(sc, /HttpOnly/); assert.match(sc, /SameSite=Strict/); assert.match(sc, /Path=\/admin/);
    assert.ok(!sc.includes(TOKEN), 'the cookie is not the token');
    assert.equal((await a.req('/admin/api/status')).status, 200);
    a.setCookie('neeo_admin=v1.9999999999999.' + '0'.repeat(64));
    assert.equal((await a.req('/admin/api/status')).status, 401);
  } finally { a.close(); }
});

test('admin: an expired session is refused', async () => {
  let t = Date.now();
  const a = await start({ now: () => t });
  try {
    await a.login();
    assert.equal((await a.req('/admin/api/status')).status, 200);
    t += 13 * 3600_000;
    assert.equal((await a.req('/admin/api/status')).status, 401);
  } finally { a.close(); }
});

test('admin: every POST needs this page\'s Origin (CSRF), JSON, and a small body; logins are rate limited', async () => {
  const a = await start();
  try {
    assert.equal((await a.req('/admin/api/login', { body: { token: TOKEN }, origin: null })).status, 403, 'no Origin');
    assert.equal((await a.req('/admin/api/login', { body: { token: TOKEN }, origin: 'http://evil.example' })).status, 403, 'another site');
    await a.login();
    assert.equal((await a.req('/admin/api/reload', { body: {}, origin: 'http://evil.example' })).status, 403);
    assert.equal(a.calls.reload, 0);
    assert.equal((await a.req('/admin/api/reload', { raw: '{}', headers: { 'Content-Type': 'text/plain' } })).status, 415);
    assert.equal((await a.req('/admin/api/check', { raw: JSON.stringify({ text: 'x'.repeat(300 * 1024) }) })).status, 413);
    assert.equal((await a.req('/admin/api/reload', { body: {} })).status, 200);
    assert.equal(a.calls.reload, 1);
  } finally { a.close(); }
  const b = await start();
  try {
    for (let i = 0; i < 5; i++) assert.equal((await b.req('/admin/api/login', { body: { token: 'nope-nope-nope-nope' } })).status, 401);
    assert.equal((await b.req('/admin/api/login', { body: { token: TOKEN } })).status, 429);
  } finally { b.close(); }
});

test('admin: a bad config is refused by path and nothing is written', async () => {
  const a = await start();
  try {
    await a.login();
    const before = readFileSync(a.file, 'utf8');
    const c = (await a.req('/admin/api/config')).json.config;
    c.lights[1].id = 'switch.lamp';
    c.tv.on_watts = 'lots';
    const r = await a.req('/admin/api/config', { body: { config: c } });
    assert.equal(r.status, 400);
    const paths = r.json.problems.map((p) => p.path);
    assert.ok(paths.includes('lights[1].id'), paths.join(', '));
    assert.ok(paths.includes('tv.on_watts'));
    assert.equal(readFileSync(a.file, 'utf8'), before);
    assert.deepEqual(readdirSync(a.dir).filter((f) => f.includes('.bak-')), []);
    const bad = await a.req('/admin/api/config', { body: { text: 'room: [unclosed' } });
    assert.equal(bad.status, 400);
  } finally { a.close(); }
});

test('admin: a good save keeps a backup, writes mode 600, keeps comments, and answers no secret', async () => {
  const a = await start();
  try {
    await a.login();
    const before = readFileSync(a.file, 'utf8');
    const got = await a.req('/admin/api/config');
    assert.ok(!got.text.includes(HA_TOKEN) && !got.text.includes(TOKEN));
    const c = got.json.config;
    c.tv.name = 'Telly';
    const r = await a.req('/admin/api/config', { body: { config: c } });
    assert.equal(r.status, 200, r.text);
    assert.ok(!r.text.includes(HA_TOKEN) && !r.text.includes(TOKEN));
    const baks = readdirSync(a.dir).filter((f) => f.startsWith('config.yaml.bak-'));
    assert.equal(baks.length, 1);
    assert.equal(r.json.backup, baks[0]);
    assert.equal(readFileSync(path.join(a.dir, baks[0]), 'utf8'), before);
    assert.equal(statSync(path.join(a.dir, baks[0])).mode & 0o777, 0o600);
    assert.equal(statSync(a.file).mode & 0o777, 0o600);
    const after = readFileSync(a.file, 'utf8');
    assert.match(after, /name: Telly/);
    // every comment stays (the yaml library may move a trailing comment onto its own line)
    const comments = (s) => s.split('\n').flatMap((l) => (l.includes('#') ? [l.slice(l.indexOf('#')).replace(/\s+/g, ' ').trim()] : []));
    assert.deepEqual(comments(after), comments(before), 'the file\'s comments stay');
    assert.equal(r.json.apply, 'by hand');
    // applying it: only with a supervisor
    assert.equal((await a.req('/admin/api/restart', { body: {} })).status, 409);
    assert.equal(a.calls.restart, 0);
    // the raw YAML tab
    const t = await a.req('/admin/api/config', { body: { text: after.replace('name: Telly', 'name: Box') } });
    assert.equal(t.status, 200);
    assert.match(readFileSync(a.file, 'utf8'), /name: Box/);
    assert.equal(statSync(a.file).mode & 0o777, 0o600);
  } finally { a.close(); }
});

test('admin: a secret that reaches an answer is refused, not sent', async () => {
  const a = await start();
  try {
    await a.login();
    writeFileSync(a.file, readFileSync(a.file, 'utf8').replace(/^room:\n {2}name: Lounge/m, `room:\n  name: ${HA_TOKEN}`));
    const r = await a.req('/admin/api/config');
    assert.equal(r.status, 500);
    assert.ok(!r.text.includes(HA_TOKEN));
  } finally { a.close(); }
});

test('admin: restart applies a config only under a supervisor', async () => {
  const a = await start({ supervised: true });
  try {
    await a.login();
    assert.equal((await a.req('/admin/api/restart', { body: {} })).status, 200);
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(a.calls.restart, 1);
  } finally { a.close(); }
});

test('admin: entities by domain, ids and names only (no attributes, no token)', async () => {
  const a = await start();
  try {
    await a.login();
    const r = await a.req('/admin/api/entities?domain=light');
    assert.deepEqual(r.json, { source: 'ha', entities: [{ id: 'light.hall', name: 'Hall' }, { id: 'light.kitchen', name: 'Kitchen' }] });
    assert.ok(!r.text.includes(HA_TOKEN));
    assert.equal((await a.req('/admin/api/entities?domain=../etc')).status, 400);
  } finally { a.close(); }
  // HA's websocket down: one read-only GET /api/states (a fake here)
  const b = await start({ haStates: () => null, fetch: async (u, o) => { b.calls.fetch.push({ url: String(u), o }); return new Response(JSON.stringify([{ entity_id: 'scene.relax', attributes: { friendly_name: 'Relax' } }]), { status: 200 }); } });
  try {
    await b.login();
    const r = await b.req('/admin/api/entities?domain=scene');
    assert.deepEqual(r.json.entities, [{ id: 'scene.relax', name: 'Relax' }]);
    assert.equal(r.json.source, 'ha-rest');
    assert.equal(b.calls.fetch.length, 1);
    assert.equal(b.calls.fetch[0].url, 'http://ha.example/api/states');
    assert.equal(b.calls.fetch[0].o.method ?? 'GET', 'GET');
  } finally { b.close(); }
});

test('admin: the pairing button builds the brain\'s overrideBrainHost URL (sent to a fake only)', async () => {
  assert.equal(overrideUrl('192.0.2.30', '192.0.2.20'), 'http://192.0.2.30:3000/projects/home/tr2/overrideBrainHost/192.0.2.20');
  for (const bad of ['brain.local', '192.0.2.30:80', '192.0.2.30/x', '999.0.0.1', '192.0.2.30@evil.example']) assert.throws(() => overrideUrl(bad, '192.0.2.20'));
  const a = await start();
  try {
    await a.login();
    assert.equal((await a.req('/admin/api/pair', { body: { brainIp: 'evil.example' } })).status, 400);
    assert.equal(a.calls.fetch.length, 0, 'nothing sent for a bad address');
    const r = await a.req('/admin/api/pair', { body: { brainIp: '192.0.2.30' } }); // this server's address: publicHost
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.deepEqual(a.calls.fetch.map((c) => c.url), ['http://192.0.2.30:3000/projects/home/tr2/overrideBrainHost/192.0.2.20']);
    assert.equal((await a.req('/admin/api/pair', { body: { brainIp: '192.0.2.30' } })).status, 429, 'one at a time');
  } finally { a.close(); }
});

test('admin: the pairing page saves the brain\'s address as brain.ip (round 2, item 5)', async () => {
  const a = await start();
  try {
    await a.login();
    assert.equal((await a.req('/admin/api/brain-ip', { body: { ip: 'brain.example' } })).status, 400);
    assert.equal((await a.req('/admin/api/brain-ip', { body: { ip: '127.0.0.1' } })).status, 400, 'this machine is no brain');
    const r = await a.req('/admin/api/brain-ip', { body: { ip: '192.0.2.31' } });
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.match(readFileSync(a.file, 'utf8'), /ip: ['"]?192\.0\.2\.31/);
    assert.equal((await a.req('/admin/api/status')).json.pendingApply, true, 'a restart applies it');
    assert.equal((await a.req('/admin/api/brain-ip', { body: { ip: '192.0.2.31' }, origin: 'http://evil.example' })).status, 403, 'the page\'s Origin is needed');
  } finally { a.close(); }
});

test('admin: warnings follow the words the process loaded, name a restart pending, and see a room\'s scene row (round 2, items 8, 9)', async () => {
  const mk = (loaded, words) => start({ uiOptions: () => words, uiLoaded: () => loaded });
  const body = { config: { room: { name: 'Lounge' }, house_scenes: [{ key: 'night', name: 'Night', icon: 'tv', event: 'night' }], home_scene_row: ['night'] } };
  let a = await mk({ native: true, scenes: false, doorbell: false, smartkeys: false }, 'native scenes');
  try {
    await a.login();
    const w = (await a.req('/admin/api/check', { body })).json.warnings;
    assert.ok(w.some((x) => /restart the server/.test(x) && /scenes/.test(x)), `restart pending: ${w}`);
  } finally { a.close(); }
  a = await mk({ native: false, scenes: false, doorbell: false, smartkeys: false }, '');
  try {
    await a.login();
    const w = (await a.req('/admin/api/check', { body: { config: { rooms: [{ name: 'Lounge', home_scene_row: ['night'] }], house_scenes: body.config.house_scenes } } })).json;
    assert.deepEqual(w.problems, []);
    assert.ok(w.warnings.some((x) => /native scenes/.test(x)), `a room's own scene row counts: ${JSON.stringify(w)}`);
  } finally { a.close(); }
});

test('admin: a doorbell entity Home Assistant does not have is warned about; the designer carries the MQTT state (round 2, items 7, 22)', async () => {
  const a = await start({ mqtt: () => ({ on: true, connected: false, error: 'not authorised' }) });
  try {
    await a.login();
    const cfg = { room: { name: 'Lounge' }, doorbell: { ring: 'sensor.nope_ring', camera: 'camera.door' } };
    const r = (await a.req('/admin/api/check', { body: { config: cfg } })).json;
    assert.deepEqual(r.problems, []);
    assert.ok(r.warnings.some((w) => /doorbell\.ring: sensor\.nope_ring is not an entity/.test(w)) && !r.warnings.some((w) => /doorbell\.camera/.test(w)), r.warnings);
    assert.equal((await a.req('/admin/api/designer')).json.mqtt.error, 'not authorised');
  } finally { a.close(); }
});

test('admin: the log hides airkeys, tokens and auth headers, and leaves XML lines out', async () => {
  assert.equal(cleanLine('GET /projects/checkAirkey?airkey=0123abcd -> 200'), 'GET /projects/checkAirkey?airkey=… -> 200');
  assert.equal(cleanLine('req {"host":"x","authorization":"Bearer abc"}'), 'req {"host":"x","authorization":"…"}');
  assert.equal(cleanLine('url ?token=abcdef&x=1'), 'url ?token=…&x=1');
  assert.equal(cleanLine('capture <guiConfig wifi="secret"/>'), null);
  assert.equal(cleanLine(`oops ${HA_TOKEN} here`, [HA_TOKEN]), 'oops … here');
  const a = await start();
  try {
    writeFileSync(path.join(a.dir, 'brain', 'remote.log'), ['2026-12-20T10:00:00.000Z one airkey=ffee', '2026-12-20T10:00:01.000Z <doc><wifi pass="x"/></doc>', `2026-12-20T10:00:02.000Z three ${HA_TOKEN}`].join('\n') + '\n');
    await a.login();
    const r = await a.req('/admin/api/logs?lines=50');
    assert.deepEqual(r.json.lines, ['2026-12-20T10:00:00.000Z one airkey=…', '2026-12-20T10:00:02.000Z three …']);
    assert.equal(r.json.left, 1);
    assert.deepEqual(tailLog(path.join(a.dir, 'nope.log')).lines, []);
  } finally { a.close(); }
});

test('admin: the preview draws Home\'s rows in the unsaved order, with no picture URLs', async () => {
  const a = await start();
  try {
    await a.login();
    const c = (await a.req('/admin/api/config')).json.config;
    c.home = { rows: ['lights', 'tv', { row: 'cameras', label: 'Door' }] };
    const r = await a.req('/admin/api/preview', { body: { config: c } });
    assert.equal(r.json.ok, true, r.text);
    assert.equal(r.json.model.plan.look, 'native');
    assert.deepEqual(r.json.model.plan.rows.map((x) => [x.kind, x.name]), [['lights', 'Lights'], ['tv', 'Apple TV'], ['cameras', 'Door']]);
    assert.equal(r.json.model.plan.scenes.length, 4);
    assert.ok(!r.text.includes('"src"') && !r.text.includes('bgImg'));
    assert.equal(readFileSync(a.file, 'utf8'), readFileSync(at('config.example.yaml'), 'utf8'), 'a preview writes nothing');
    c.home.rows.push('nonsense');
    const bad = await a.req('/admin/api/preview', { body: { config: c } });
    assert.equal(bad.json.ok, false);
    assert.ok(bad.json.problems.some((p) => p.path === 'home.rows[3]'));
  } finally { a.close(); }
});

test('admin: a form save keeps comments where the values did not change', () => {
  const y = '# top\nroom:\n  name: A   # the room\nlights:\n  - id: light.a\n    name: A\n';
  const out = mergeYaml(y, { room: { name: 'B' }, lights: [{ id: 'light.a', name: 'A' }] });
  assert.match(out, /# top/); assert.match(out, /name: B/); assert.match(out, /# the room/);
});

test('room memory: the room is kept by name, a missing or unknown name is the first room', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'neeo-room-'));
  try {
    const f = path.join(dir, 'brain', 'room');
    assert.equal(savedRoom(['Lounge', 'Kitchen'], f), 0);
    assert.equal(saveRoom('Kitchen', f), true);
    assert.equal(savedRoom(['Lounge', 'Kitchen'], f), 1);
    assert.equal(savedRoom(['Kitchen', 'Lounge'], f), 0, 'by name, not number');
    assert.equal(savedRoom(['Lounge', 'Study'], f), 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('room memory: the controller starts in the kept room and keeps a move (scratch tree, offline)', () => {
  const root = scratch({ config: { 'config.yaml': at('test', 'configs', 'two-rooms-ha-music.yaml') } });
  try {
    const names = execFileSync(process.execPath, ['--input-type=module', '-e', `
      globalThis.fetch = async () => { throw new Error('offline'); };
      const cfg = await import('./src/config.js');
      console.log(JSON.stringify(cfg.ROOMS.map((r) => r.name)));`], { cwd: root, env: { PATH: process.env.PATH, HOME: root }, encoding: 'utf8' });
    const rooms = JSON.parse(names.trim());
    writeFileSync(path.join(root, 'data', 'brain', 'room'), `${rooms[1]}\n`);
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', `
      globalThis.fetch = async () => { throw new Error('offline'); };
      globalThis.WebSocket = class { constructor() { throw new Error('offline'); } };
      const cfg = await import('./src/config.js');
      const ctl = await import('./src/controller.js');
      const first = cfg.ROOM_INDEX;
      ctl.setRoom(0);
      console.log(JSON.stringify({ first, name: cfg.ROOM.name }));
      process.exit(0);`], { cwd: root, env: { PATH: process.env.PATH, HOME: root, NEEO_DRYRUN: '1' }, encoding: 'utf8' });
    const r = JSON.parse(out.trim().split('\n').pop());
    assert.equal(r.first, 1, 'started in the kept room');
    assert.equal(r.name, rooms[0]);
    assert.equal(readFileSync(path.join(root, 'data', 'brain', 'room'), 'utf8').trim(), rooms[0], 'the move is kept');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('admin: "I\'ve installed it" records the downloaded firmware as running; nothing waiting = 409; needs login and Origin', async () => {
  let pending = 'v9'; const marked = [];
  const a = await start({ fwInstalled: () => { const b = pending; if (b) { marked.push(b); pending = null; } return b; } });
  try {
    assert.equal((await a.req('/admin/api/firmware-installed', { body: {} })).status, 401);
    await a.login();
    assert.equal((await a.req('/admin/api/firmware-installed', { body: {}, origin: 'http://evil.example' })).status, 403);
    const r = await a.req('/admin/api/firmware-installed', { body: {} });
    assert.equal(r.status, 200); assert.equal(r.json.running, 'v9'); assert.deepEqual(marked, ['v9']);
    assert.equal((await a.req('/admin/api/firmware-installed', { body: {} })).status, 409);
  } finally { a.close(); }
});

test('admin: "Install vN" confirms the offered build once (a new install asks first); nothing to confirm = 409; login and Origin', async () => {
  let waiting = 'v18'; const confirmed = [];
  const a = await start({ fwConfirm: () => { const b = waiting; if (b) { confirmed.push(b); waiting = null; } return b; } });
  try {
    assert.equal((await a.req('/admin/api/firmware-confirm', { body: {} })).status, 401);
    await a.login();
    assert.equal((await a.req('/admin/api/firmware-confirm', { body: {}, origin: 'http://evil.example' })).status, 403);
    const r = await a.req('/admin/api/firmware-confirm', { body: {} });
    assert.equal(r.status, 200); assert.equal(r.json.build, 'v18'); assert.deepEqual(confirmed, ['v18']);
    assert.equal((await a.req('/admin/api/firmware-confirm', { body: {} })).status, 409);
  } finally { a.close(); }
});

test('admin: Remote Wi-Fi (firmware v17): preview, then a confirmed move; the password never in an answer; login and Origin', async () => {
  const { createWifiMove } = await import('../src/wifimove.js');
  const TYPED = 'typed-made-up-pw-7';
  const wifi = createWifiMove({ networks: () => [{ name: 'Guest', ssid: 'Made-Up-Guest', open: false, address: '192.0.2.32' }], remote: () => '192.0.2.31', fw: () => 17, env: {} });
  const a = await start({ wifi, secrets: () => [HA_TOKEN, TOKEN, ...wifi.secrets()] });
  try {
    assert.equal((await a.req('/admin/api/wifi-preview', { body: { name: 'Guest' } })).status, 401);
    await a.login();
    assert.equal((await a.req('/admin/api/wifi-move', { body: { name: 'Guest', confirm: true, password: TYPED }, origin: 'http://evil.example' })).status, 403);
    const p = await a.req('/admin/api/wifi-preview', { body: { name: 'Guest' } });
    assert.equal(p.status, 200); assert.equal(p.json.network.ssid, 'Made-Up-Guest'); assert.equal(p.json.network.password, 'ask');
    assert.equal((await a.req('/admin/api/wifi-preview', { body: { name: 'Nope' } })).status, 400);
    assert.equal((await a.req('/admin/api/wifi-move', { body: { name: 'Guest', password: TYPED } })).status, 409, 'needs confirm');
    assert.equal((await a.req('/admin/api/wifi-move', { body: { name: 'Guest', confirm: true, password: 5 } })).status, 400);
    const m = await a.req('/admin/api/wifi-move', { body: { name: 'Guest', confirm: true, password: TYPED } });
    assert.equal(m.status, 200); assert.ok(!m.text.includes(TYPED));
    assert.equal((await a.req('/admin/api/wifi-move', { body: { name: 'Guest', confirm: true, password: TYPED } })).status, 409, 'one at a time');
    assert.equal((await a.req('/admin/api/wifi-cancel', { body: {} })).status, 200);
    assert.equal((await a.req('/admin/api/wifi-cancel', { body: {} })).status, 409);
    assert.ok(a.calls.log.every((l) => !l.includes(TYPED)));
  } finally { a.close(); }
});

test('admin: the viewer is behind the same login: its API needs the cookie, a POST the page\'s Origin; its page is static', async () => {
  const seen = [];
  const viewer = { handle: async (req, res, url, { send, readBody }) => { seen.push(`${req.method} ${url.pathname}`); if (req.method === 'POST') await readBody(req, 1024); return send(res, 200, { ok: true }); } };
  const a = await start({ viewer });
  try {
    for (const p of ['/admin/api/viewer/gui', '/admin/api/viewer/poll', '/admin/api/viewer/pic/0123456789abcdef', '/admin/api/viewer/font/normal']) assert.equal((await a.req(p)).status, 401, p);
    assert.equal((await a.req('/admin/api/viewer/action', { body: { id: 'zzh.ok', live: true } })).status, 401);
    assert.deepEqual(seen, [], 'nothing reached the viewer without a login');
    // the page itself holds no data: served to anyone, it asks for the login
    const page = await a.req('/admin/viewer/');
    assert.equal(page.status, 200); assert.match(page.text, /viewer\.js/);
    for (const f of ['viewer.js', 'model.js', 'paint.js', 'viewer.css']) assert.equal((await a.req(`/admin/viewer/${f}`)).status, 200, f);
    assert.equal((await a.req('/admin/viewer')).status, 200, 'redirected to the page');
    assert.equal((await a.req('/admin/sim/draw.js')).status, 200, 'the Home preview\'s drawing code, under /admin');
    assert.ok((await a.req('/admin/api/simicons')).json, 'the preview\'s icon set');
    await a.login();
    assert.equal((await a.req('/admin/api/viewer/gui')).status, 200);
    assert.equal((await a.req('/admin/api/viewer/action', { body: { id: 'zzh.ok' }, origin: null })).status, 403, 'a POST without Origin');
    assert.equal((await a.req('/admin/api/viewer/action', { body: { id: 'zzh.ok' }, origin: 'http://evil.example' })).status, 403, 'a POST from another page');
    assert.equal((await a.req('/admin/api/viewer/action', { body: { id: 'zzh.ok' } })).status, 200);
    assert.deepEqual(seen, ['GET /admin/api/viewer/gui', 'POST /admin/api/viewer/action']);
  } finally { a.close(); }
  const none = await start();
  try { await none.login(); assert.equal((await none.req('/admin/api/viewer/gui')).status, 404, 'no viewer in this server'); } finally { none.close(); }
});

test('brainguard: empty, loopback and own-interface addresses are no brain (round 1, item 1)', async () => {
  const { brainProblem } = await import('../src/brainguard.js');
  const ifaces = { eth0: [{ address: '192.0.2.20', family: 'IPv4', internal: false }] };
  for (const bad of ['', null, undefined, '127.0.0.1', '0.0.0.0', 'localhost', '192.0.2.20', '::ffff:192.0.2.20']) assert.ok(brainProblem(bad, ifaces), `${bad} refused`);
  assert.equal(brainProblem('192.0.2.30', ifaces), null);
});

test('admin: the mode control goes through the switch route; a refusal is a 409 with its reason', async () => {
  const modes = [];
  const a = await start({ setMode: (m) => { if (m === 'standalone') throw new Error('not captured yet'); modes.push(m); } });
  try {
    await a.login();
    assert.equal((await a.req('/admin/api/switch', { body: { mode: 'ours' } })).status, 200);
    const bad = await a.req('/admin/api/switch', { body: { mode: 'standalone' } });
    assert.equal(bad.status, 409); assert.match(bad.json.error, /not captured/);
    assert.deepEqual(modes, ['ours']);
  } finally { a.close(); }
});

test('admin: a save that does nothing here comes back with warnings (option words, events with MQTT off)', async () => {
  const a = await start({ uiOptions: () => '', mqtt: () => ({ on: false, why: 'no broker: set MQTT_HOST' }) });
  try {
    await a.login();
    const c = (await a.req('/admin/api/config')).json;
    const cfg = structuredClone(c.config);
    cfg.house_scenes = [{ key: 'movie', name: 'Movie', icon: 'tv', event: 'film_night' }];
    cfg.home_scene_row = ['movie'];
    const r = await a.req('/admin/api/check', { body: { config: cfg } });
    assert.ok(r.json.warnings.some((w) => /native scenes/.test(w)), r.text);
    assert.ok(r.json.warnings.some((w) => /film_night.*MQTT is off/.test(w)), r.text);
    assert.equal((await a.req('/admin/api/status')).json.mqtt.on, false);
  } finally { a.close(); }
});

test('admin: round 3 (items 5, 6, 8, 10, 13, 14): brain-ip, pair, switches', async () => {
  const a = await start({ fwRunning: () => 0 });
  try {
    await a.login();
    // 13: a string only
    assert.equal((await a.req('/admin/api/brain-ip', { body: { ip: ['192.0.2.31'] } })).status, 400, 'an array is not an address');
    assert.equal((await a.req('/admin/api/brain-ip', { body: { ip: 31 } })).status, 400);
    // 5: the environment wins over the file: say so
    process.env.NEEO_BRAIN_IP = '192.0.2.99';
    try {
      const r = await a.req('/admin/api/brain-ip', { body: { ip: '192.0.2.31' } });
      assert.equal(r.status, 200);
      assert.match(r.json.warning, /NEEO_BRAIN_IP is set/);
    } finally { delete process.env.NEEO_BRAIN_IP; }
    // 6: the status carries what the file says now
    assert.equal((await a.req('/admin/api/status')).json.savedBrainIp, '192.0.2.31');
    // 10: no loopback server address to the brain
    assert.equal((await a.req('/admin/api/pair', { body: { brainIp: '192.0.2.31', serverIp: '127.0.0.1' } })).status, 400);
    assert.equal(a.calls.fetch.length, 0, 'nothing was sent to the brain');
    // 8: on stock firmware a switch cannot be turned on (the page greys it), off is fine
    assert.equal((await a.req('/admin/api/switch', { body: { radio: true } })).status, 409);
    assert.equal((await a.req('/admin/api/switch', { body: { dock: true } })).status, 409);
    assert.equal((await a.req('/admin/api/switch', { body: { radio: false } })).status, 200);
    assert.deepEqual(a.calls.radio, [false]);
  } finally { a.close(); }
  const b = await start({ fwRunning: () => 18 });
  try { await b.login(); assert.equal((await b.req('/admin/api/switch', { body: { radio: true } })).status, 200, 'v18 has the switch'); } finally { b.close(); }
});

test('admin: the remote\'s Settings choices (dock mode, camera picture, theme) and clearing a problem go through the routes', async () => {
  const set = [];
  const a = await start({
    setDockMode: (m) => { if (m === 'screen') throw new Error('dock mode screen needs firmware v18'); set.push(['dock', m]); },
    setLivePreset: (p) => set.push(['live', p]), setTheme: (c) => set.push(['theme', c]),
    clearAlert: (k) => { set.push(['clear', k]); return 1; }
  });
  try {
    await a.login();
    for (const body of [{ dockMode: 'sleep' }, { livePreset: 'tiny' }, { livePreset: null }, { theme: 'day' }]) assert.equal((await a.req('/admin/api/switch', { body })).status, 200, JSON.stringify(body));
    const bad = await a.req('/admin/api/switch', { body: { dockMode: 'screen' } });
    assert.equal(bad.status, 409); assert.match(bad.json.error, /v18/);
    const c = await a.req('/admin/api/alert-clear', { body: { key: 'stall' } });
    assert.deepEqual([c.status, c.json.cleared], [200, 1]);
    assert.deepEqual(set, [['dock', 'sleep'], ['live', 'tiny'], ['live', null], ['theme', 'day'], ['clear', 'stall']]);
  } finally { a.close(); }
});
