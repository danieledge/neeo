// npm test     The setup guide (src/admin/wizard.js, admin/wizard/): its API is behind the login and the Origin check;
// on a fresh data dir (the minimal config, no remote seen) it opens by itself and each step's check says what is
// missing, and reading it writes nothing; no step writes the config without confirm: true (and the page's hash); a
// starter Home from made-up Home Assistant states saves and passes the server's own checks; progress lives in
// data/brain/wizard.json; the connection test never shows the token.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse } from 'yaml';
import { at } from './snapshot/scratch.mjs';

process.env.NEEO_CONFIG = at('config.example.yaml'); // settings.js loads at import
const { createAdmin } = await import('../src/admin/index.js');
const { MINIMAL_CONFIG } = await import('../src/settings.js');

const TOKEN = 'made-up-wizard-token-0123456789';
const HA_TOKEN = 'made-up-ha-token-wizard-0123';
const st = (id, state, a = {}) => ({ entity_id: id, state, attributes: a });
const STATES = [st('media_player.apple_tv', 'idle', { friendly_name: 'Apple TV' }), st('remote.apple_tv', 'on', { friendly_name: 'Apple TV' }),
  st('light.sofa', 'on', { friendly_name: 'Sofa lamp' }), st('light.ceiling', 'off', { friendly_name: 'Ceiling' }),
  st('camera.drive', 'idle', { friendly_name: 'Drive', entity_picture: `/api/camera_proxy/camera.drive?token=${HA_TOKEN}` }), st('climate.hall', 'heat', { friendly_name: 'Hall' })];

async function start({ status = {}, over = {} } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'neeo-wizard-'));
  const file = path.join(dir, 'config.yaml'), brainDir = path.join(dir, 'brain');
  mkdirSync(brainDir);
  writeFileSync(file, MINIMAL_CONFIG, { mode: 0o600 });
  const calls = { fetch: [], mode: [] };
  const fresh = { brain: { mode: 'relay', standalone: false, brainIp: null, brainProblem: 'brain.ip is not set', lastPoll: null, seen: [] }, firmware: { running: null, offered: 'none' }, ha: { connected: false }, ma: { used: false }, wifi: { available: false, networks: [] }, configMinimal: true, off: [{ what: 'Home Assistant', why: 'not connected' }] };
  const admin = createAdmin({ token: TOKEN, configFile: file, brainDir, status: () => ({ ...fresh, ...status, configMinimal: readFileSync(file, 'utf8') === MINIMAL_CONFIG }), setRadio() {}, setDock() {}, reloadRemote() {},
    setMode: (m) => calls.mode.push(m), haStates: () => STATES, haUrl: 'http://ha.example', haToken: HA_TOKEN, maPlayers: () => [],
    fetch: async (u, o) => { calls.fetch.push([String(u), o?.method ?? 'GET']); return new Response('{"message":"no"}', { status: 401 }); },
    log: () => {}, uiOptions: () => '', publicHost: '192.0.2.20', supervised: false, restart() {}, secrets: () => [TOKEN, HA_TOKEN], ...over });
  const srv = http.createServer((q, s) => admin.handle(q, s, new URL(q.url, 'http://x')));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  let cookie = '';
  const req = async (p, { body, origin = base } = {}) => {
    const o = { headers: cookie ? { Cookie: cookie } : {} };
    if (body !== undefined) { o.method = 'POST'; o.body = JSON.stringify(body); o.headers['Content-Type'] = 'application/json'; if (origin) o.headers.Origin = origin; }
    const r = await fetch(base + p, o), text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch { /* */ }
    return { status: r.status, text, json };
  };
  const login = async () => { const r = await fetch(`${base}/admin/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ token: TOKEN }) }); cookie = (r.headers.get('set-cookie') ?? '').split(';')[0]; };
  const files = () => [...readdirSync(dir), ...readdirSync(brainDir).map((f) => `brain/${f}`)].sort();
  return { dir, file, brainDir, calls, req, login, files, close: () => { srv.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('wizard API: behind the login and the Origin check', async () => {
  const a = await start();
  try {
    for (const p of ['/admin/api/wizard', '/admin/api/wizard/areas', '/admin/api/wizard/starter']) assert.equal((await a.req(p)).status, 401, p);
    for (const p of ['/admin/api/wizard/progress', '/admin/api/wizard/test', '/admin/api/wizard/save']) assert.equal((await a.req(p, { body: {} })).status, 401, p);
    await a.login();
    for (const p of ['/admin/api/wizard/progress', '/admin/api/wizard/test', '/admin/api/wizard/save']) {
      assert.equal((await a.req(p, { body: { at: 'room', what: 'ha', confirm: true }, origin: 'http://evil.example' })).status, 403, `${p}: another Origin`);
      assert.equal((await a.req(p, { body: { at: 'room', what: 'ha', confirm: true }, origin: null })).status, 403, `${p}: no Origin`);
    }
    assert.ok(!existsSync(path.join(a.brainDir, 'wizard.json')), 'nothing written by the refused requests');
  } finally { a.close(); }
});

test('wizard: on a fresh data dir it opens by itself, each step says what is missing, and reading writes nothing', async () => {
  const a = await start();
  try {
    await a.login();
    const before = a.files(), text = readFileSync(a.file, 'utf8');
    const r = await a.req('/admin/api/wizard'), d = r.json;
    assert.equal(r.status, 200);
    assert.equal(d.open, true, 'opens by itself on the minimal config');
    assert.equal(d.fresh, true);
    assert.equal(d.progress.at, 'welcome');
    assert.match(d.hash, /^[0-9a-f]{16}$/);
    const s = Object.fromEntries(d.steps.map((x) => [x.id, x]));
    assert.deepEqual(d.steps.map((x) => x.id), ['welcome', 'connections', 'room', 'brain', 'screens', 'firmware', 'wifi', 'layout', 'dock', 'done']);
    assert.equal(s.connections.state, 'todo'); assert.match(s.connections.why, /not connected/);
    assert.equal(s.connections.services.ha.state, 'bad');
    assert.equal(s.room.state, 'todo'); assert.match(s.room.why, /Lounge/);
    assert.equal(s.brain.state, 'todo'); assert.match(s.brain.why, /does not know the brain's address/);
    assert.equal(s.screens.state, 'blocked'); assert.match(s.screens.why, /Pair the remote first/);
    assert.equal(s.firmware.state, 'optional');
    assert.equal(s.wifi.state, 'blocked'); assert.match(s.wifi.why, /v17/);
    assert.equal(s.layout.state, 'todo'); assert.deepEqual(s.layout.rows, []);
    assert.equal(s.dock.state, 'blocked'); assert.match(s.dock.why, /v18/);
    assert.deepEqual(s.done.off, [{ what: 'Home Assistant', why: 'not connected' }]);
    // the starter Home and the areas are read only too
    const sr = (await a.req('/admin/api/wizard/starter')).json;
    assert.deepEqual(sr.rows.map((x) => [x.row, x.state]), [['tv', 'new'], ['music', 'none'], ['lights', 'new'], ['cameras', 'new'], ['heating', 'new']]);
    assert.deepEqual(sr.rows[0].patch, { apple_tv: { media: 'media_player.apple_tv', remote: 'remote.apple_tv' } });
    await a.req('/admin/api/wizard/areas');
    assert.deepEqual(a.files(), before, 'no file added');
    assert.equal(readFileSync(a.file, 'utf8'), text, 'the config untouched');
    assert.ok(!JSON.stringify(sr).includes(HA_TOKEN) && !JSON.stringify(d).includes(HA_TOKEN));
  } finally { a.close(); }
});

test('wizard: a remote seen and our screens on: pairing and screens are done, the guide no longer opens by itself', async () => {
  const a = await start({ status: { brain: { mode: 'ours', standalone: false, brainIp: '192.0.2.30', brainProblem: null, lastPoll: Date.now(), lastPollIp: '192.0.2.31', seen: [{ ip: '192.0.2.31', what: 'gui_xml', at: Date.now() }] }, ha: { connected: true }, firmware: { running: 'v18' }, wifi: { available: true, networks: [] } } });
  try {
    await a.login();
    writeFileSync(a.file, 'room: { name: Den }\n');
    const d = (await a.req('/admin/api/wizard')).json, s = Object.fromEntries(d.steps.map((x) => [x.id, x]));
    assert.equal(d.open, false);
    for (const k of ['connections', 'room', 'brain', 'screens', 'firmware']) assert.equal(s[k].state, 'done', k);
    assert.equal(s.wifi.state, 'optional');
    assert.equal(s.dock.state, 'optional');
  } finally { a.close(); }
});

test('wizard: no step writes the config without confirm: true and the page\'s hash', async () => {
  const a = await start();
  try {
    await a.login();
    const before = a.files(), text = readFileSync(a.file, 'utf8');
    const hash = (await a.req('/admin/api/wizard')).json.hash;
    const tries = [
      [{ step: 'room', patch: { name: 'Den' }, base: hash }, 400, /confirm/],
      [{ step: 'room', patch: { name: 'Den' }, base: hash, confirm: 'yes' }, 400, /confirm/],
      [{ step: 'room', patch: { name: 'Den' }, confirm: true }, 400, /base/],
      [{ step: 'room', patch: { name: 'Den' }, base: '0123456789abcdef', confirm: true }, 409, /changed elsewhere/],
      [{ step: 'layout', patch: { brain: { ip: '192.0.2.30' } }, base: hash, confirm: true }, 400, /sets only/],
      [{ step: 'dock', patch: { dock_screen: { enabled: true, shell: 'x' } }, base: hash, confirm: true }, 400, /unknown shell/],
      [{ step: 'brain', patch: {}, base: hash, confirm: true }, 400, /room, layout or dock/],
      [{ step: 'room', patch: { name: '<b>' }, base: hash, confirm: true }, 400, /name/]
    ];
    for (const [body, status, why] of tries) {
      const r = await a.req('/admin/api/wizard/save', { body });
      assert.equal(r.status, status, JSON.stringify(body));
      assert.match(r.json.error, why);
    }
    assert.deepEqual(a.files(), before, 'no file added (no backup either)');
    assert.equal(readFileSync(a.file, 'utf8'), text, 'the config untouched');
    // with the yes: written, through the same checks and backup as the Config page
    const ok = await a.req('/admin/api/wizard/save', { body: { step: 'room', patch: { name: 'Den', lights: [{ id: 'light.sofa', name: 'Sofa lamp' }] }, base: hash, confirm: true } });
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.json.ok, true);
    assert.match(ok.json.hash, /^[0-9a-f]{16}$/);
    const raw = parse(readFileSync(a.file, 'utf8'));
    assert.equal(raw.room.name, 'Den');
    assert.deepEqual(raw.lights, [{ id: 'light.sofa', name: 'Sofa lamp' }]);
    assert.ok(readdirSync(a.dir).some((f) => f.startsWith('config.yaml.bak-')), 'the old config kept');
    // a patch the schema refuses: nothing written
    const after = readFileSync(a.file, 'utf8');
    const bad = await a.req('/admin/api/wizard/save', { body: { step: 'dock', patch: { dock_screen: { enabled: true, clock: '25h' } }, base: ok.json.hash, confirm: true } });
    assert.equal(bad.status, 400);
    assert.ok(bad.json.problems.length);
    assert.equal(readFileSync(a.file, 'utf8'), after);
  } finally { a.close(); }
});

test('wizard: the starter Home saves and passes the server\'s own checks', async () => {
  const a = await start();
  try {
    await a.login();
    const { hash } = (await a.req('/admin/api/wizard')).json;
    const rows = (await a.req('/admin/api/wizard/starter')).json.rows.filter((r) => r.state === 'new');
    const patch = Object.assign({}, ...rows.map((r) => r.patch));
    const r = await a.req('/admin/api/wizard/save', { body: { step: 'layout', patch, base: hash, confirm: true } });
    assert.equal(r.status, 200, r.text);
    const d = (await a.req('/admin/api/wizard')).json, layout = d.steps.find((x) => x.id === 'layout');
    assert.equal(layout.state, 'done');
    assert.deepEqual(layout.rows, ['tv', 'lights', 'cameras', 'heating']);
    // a second pass finds them already there
    const again = (await a.req('/admin/api/wizard/starter')).json.rows;
    assert.deepEqual(again.filter((x) => x.state === 'have').map((x) => x.row), ['tv', 'lights', 'cameras', 'heating']);
  } finally { a.close(); }
});

test('wizard: progress is kept in data/brain/wizard.json; leaving it stops it opening by itself', async () => {
  const a = await start();
  try {
    await a.login();
    assert.equal((await a.req('/admin/api/wizard/progress', { body: { at: 'nowhere' } })).status, 400);
    assert.equal((await a.req('/admin/api/wizard/progress', { body: { mark: { step: 'room', as: 'great' } } })).status, 400);
    assert.equal((await a.req('/admin/api/wizard/progress', { body: { at: 'brain', mark: { step: 'firmware', as: 'skipped' } } })).status, 200);
    const kept = JSON.parse(readFileSync(path.join(a.brainDir, 'wizard.json'), 'utf8'));
    assert.equal(kept.at, 'brain');
    assert.deepEqual(kept.marks, { firmware: 'skipped' });
    let d = (await a.req('/admin/api/wizard')).json;
    assert.equal(d.progress.at, 'brain');
    assert.equal(d.steps.find((x) => x.id === 'firmware').state, 'skipped');
    assert.equal(d.open, true);
    await a.req('/admin/api/wizard/progress', { body: { dismissed: true } });
    d = (await a.req('/admin/api/wizard')).json;
    assert.equal(d.open, false);
    assert.equal(readFileSync(a.file, 'utf8'), MINIMAL_CONFIG, 'progress never touches the config');
  } finally { a.close(); }
});

test('wizard: the Home Assistant test reads only, and never shows the token', async () => {
  const a = await start();
  try {
    await a.login();
    const r = await a.req('/admin/api/wizard/test', { body: { what: 'ha' } });
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, false);
    assert.match(r.json.said, /refused the token/);
    assert.deepEqual(a.calls.fetch, [['http://ha.example/api/', 'GET']]);
    assert.ok(!r.text.includes(HA_TOKEN));
    assert.equal((await a.req('/admin/api/wizard/test', { body: { what: 'ha' } })).status, 429, 'one test a second');
    assert.equal((await a.req('/admin/api/wizard/test', { body: { what: 'shell' } })).status, 400);
    assert.deepEqual(a.calls.mode, [], 'no mode change');
  } finally { a.close(); }
});

test('wizard: the page files are served, and admin.js opens the guide only on a fresh install', async () => {
  const src = readFileSync(at('admin', 'admin.js'), 'utf8');
  assert.match(src, /api\('\/admin\/api\/wizard'\)\.then\(\(w\) => go\(w\.ok && w\.open \? 'wizard' : S\.view\)\)/);
  const wz = readFileSync(at('admin', 'wizard', 'wizard.js'), 'utf8');
  // every config write of the page goes through a dialog first, and sends confirm: true
  assert.equal((wz.match(/\/admin\/api\/wizard\/save'/g) ?? []).length, 1);
  assert.match(wz, /if \(!\(await confirmBox\(\{ title, lines, yes: 'Save' \}\)\)\) return false;\n  const r = await X\.api\('\/admin\/api\/wizard\/save', \{ step, patch, base: W\.hash, confirm: true \}\);/);
  for (const route of ['/admin/api/brain-ip', '/admin/api/pair', '/admin/api/switch']) {
    const i = wz.indexOf(`'${route}'`);
    assert.ok(i > 0, route);
    assert.match(wz.slice(Math.max(0, i - 900), i), /await confirmBox\(/, `${route} is asked first`);
  }
  const a = await start();
  try {
    for (const f of ['/admin/wizard/wizard.js', '/admin/wizard/art.js', '/admin/wizard/screens.js']) {
      const r = await a.req(f);
      assert.equal(r.status, 200, f);
    }
  } finally { a.close(); }
});
