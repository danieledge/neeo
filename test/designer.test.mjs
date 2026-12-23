// npm test     The designer (docs/DESIGNER.md): its model of the config writes back exactly what it read (the example,
// the test houses, and this house when data/config.yaml is there); the new schema (keys, delay, on_error, the docked
// screen's parts, cameras, music) refuses by path; a scene's delay and on_error at run time; Home's key map in gui_xml;
// the designer's API behind the login and the Origin check, its "changed elsewhere" 409 and undo; and its preview
// makes no device call (a scratch tree with every network and process call stubbed, and the server's data untouched).
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse } from 'yaml';
import { at, scratch } from './snapshot/scratch.mjs';

process.env.NEEO_CONFIG = at('config.example.yaml'); // settings.js loads at import
const { validate, parseConfig } = await import('../src/settings.js');
const { compactConfig, effectiveOf, mergeYaml } = await import('../src/admin/configfile.js');
const { createAdmin } = await import('../src/admin/index.js');
const M = await import('../admin/designer/map.js');

const example = () => parseConfig(readFileSync(at('config.example.yaml'), 'utf8'));
const problems = (raw) => { try { validate(raw); return []; } catch (e) { return e.problems ?? [e.message]; } };
const HOUSES = [at('config.example.yaml'), ...readdirSync(at('test', 'configs')).map((f) => at('test', 'configs', f)), ...(existsSync(at('data', 'config.yaml')) ? [at('data', 'config.yaml')] : [])];

test('designer: the model of each house writes back the same config, and the same YAML text', () => {
  for (const f of HOUSES) {
    const text = readFileSync(f, 'utf8'), raw = parse(text), eff = effectiveOf(compactConfig(raw));
    assert.ok(eff, `${path.basename(f)} validates`);
    const rooms = Array.isArray(raw.rooms) ? raw.rooms.length : 1;
    for (let room = 0; room < rooms; room++) {
      const out = M.writeModel(raw, M.readModel(raw, eff, room), eff, room);
      assert.deepEqual(out, raw, `${path.basename(f)} room ${room}: the model changed nothing`);
    }
    assert.equal(mergeYaml(text, raw), text, `${path.basename(f)}: the text is kept as it is`);
    // and the schema reads it unchanged (every new field is optional)
    assert.deepEqual(problems(structuredClone(raw)), [], path.basename(f));
  }
});

test('designer: a change touches only its own field (rows reordered, a key mapped, a button added)', () => {
  const raw = example(), eff = effectiveOf(compactConfig(raw));
  const m = M.readModel(raw, eff);
  m.home.rows.reverse();
  m.keys.mute.short = { builtin: 'all.pause' };
  const out = M.writeModel(raw, m, eff);
  assert.deepEqual(out.home.rows, [...eff.rows].reverse().map((r) => r.row));
  assert.deepEqual(out.keys, { home: { mute: { short: { builtin: 'all.pause' } } } });
  const { home, keys, ...rest } = out, { home: h0, keys: k0, ...rest0 } = raw;
  assert.deepEqual(rest, rest0);
  assert.deepEqual(problems(out), []);
  // a new scene-row button with any action is a house scene of one step
  const sc = M.sceneFor(raw, 'Film night', 'tv', { action: 'script.turn_on', entity: 'script.film' });
  assert.deepEqual(sc, { key: 'film_night', name: 'Film night', icon: 'tv', steps: [{ do: 'ha', service: 'script.turn_on', entity: 'script.film' }] });
  // a key cleared goes away with its empty parents
  M.setHomeKey(out, 'mute', 'short', null);
  assert.equal(out.keys, undefined);
  // a scene renamed: the rows and keys that name it follow
  const r2 = example(); r2.keys = { home: { menu: { long: { scene: 'movie' } } } };
  M.renameSceneKey(r2, 'movie', 'film');
  assert.equal(r2.home_scene_row[0], 'film'); assert.equal(r2.keys.home.menu.long.scene, 'film'); assert.equal(r2.house_scenes[0].key, 'film');
});

test('designer: the schema of the new fields refuses by path', () => {
  const r = example();
  r.keys = { home: { up: { short: { builtin: 'tv.power' } }, menu: { short: { screen: 'nowhere' }, long: { scene: 'no_such' } }, power: { long: { builtin: 'none' } }, mute: { short: { builtin: 'all.pause', event: 'x' } } } };
  r.house_scenes.push({ key: 'w', name: 'W', steps: [{ do: 'delay', ms: 90_000 }, { do: 'music.play', uri: 'not a uri' }] });
  r.remote.dock_screen = { enabled: true, parts: ['clock', 'clock', 'camera'] };
  r.music.library = ['albums', 'albums'];
  const n = r.house_scenes.length - 1, has = (p, want) => assert.match(p, new RegExp(want.replace(/[.[\]]/g, '\\$&')), want);
  const p = problems(r).join('\n');
  for (const want of ['keys.home.menu.short.screen', 'keys.home.mute.short', `house_scenes[${n}].steps[0].ms`, `house_scenes[${n}].steps[1].uri`,
    'remote.dock_screen.parts', 'remote.dock_screen.camera', 'music.library']) has(p, want);
  // (the cross-checks run once the shape is right: a key's scene, a group's name)
  const r2 = example();
  r2.keys = { home: { up: { short: { builtin: 'tv.power' } }, menu: { long: { scene: 'no_such' } }, power: { long: { builtin: 'none' } } } };
  r2.house_scenes.push({ key: 'w', name: 'W', steps: [{ do: 'music.group', name: 'Nope' }] });
  const p2 = problems(r2).join('\n');
  for (const want of ['keys.home.up', 'keys.home.menu.long', 'keys.home.power', `house_scenes[${n}].steps[0].name`]) has(p2, want);
  const r3 = example();
  r3.house_scenes[0].on_error = 'maybe'; r3.music.now_playing = { buttons: ['queue', 'tv'] }; r3.cameras[0].live = 'yes';
  const p3 = problems(r3).join('\n');
  for (const want of ['house_scenes[0].on_error', 'music.now_playing.buttons[1]', 'cameras[0].live']) has(p3, want);
  // good ones pass, and the defaults are today's behaviour
  const g = example();
  g.keys = { home: { mute: { short: { builtin: 'all.pause' } }, ok: { long: { action: 'script.turn_on', entity: 'script.evening_lights' } }, menu: { short: { screen: 'lights' }, long: { event: 'menu_held' } } } };
  g.house_scenes.push({ key: 'radio', name: 'Radio', steps: [{ do: 'music.play', uri: 'library://radio/1' }, { do: 'delay', ms: 500 }, { do: 'music.group', name: 'Down' }], on_error: 'stop' });
  g.music.groups = [{ name: 'Down', players: ['lounge_speaker', 'kitchen_speaker'] }];
  g.remote.dock_screen = { enabled: true, parts: ['clock', 'camera'], camera: 'camera.drive', clock: '12h', date: 'short' };
  assert.deepEqual(problems(g), []);
  const s = validate(example());
  assert.deepEqual(s.music.library, ['recent', 'favourites', 'playlists', 'albums', 'artists', 'radios']);
  assert.deepEqual(s.music.search, ['artist', 'album', 'track'], 'no playlists in the search by default');
  assert.deepEqual(s.music.now_playing, { buttons: ['queue', 'library', 'speakers'], foot: 'next' });
  assert.equal(s.cameras[0].live, true); assert.equal(s.doorbell.popup, true);
});

/** Run code in a scratch tree (offline: fetch and WebSocket throw, ha.call recorded) and give back its last JSON line. */
function inScratch(config, code, env = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'neeo-designer-cfg-'));
  const file = path.join(dir, 'config.yaml');
  writeFileSync(file, typeof config === 'string' ? config : JSON.stringify(config));
  const root = scratch({ config: { 'config.yaml': file } });
  try {
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', `
      globalThis.fetch = async () => { throw new Error('offline'); };
      globalThis.WebSocket = class { constructor() { throw new Error('offline'); } };
      ${code}
      process.exit(0);`], { cwd: root, env: { PATH: process.env.PATH, HOME: root, TZ: 'Europe/London', ...env }, encoding: 'utf8', timeout: 60_000 });
    return JSON.parse(out.trim().split('\n').filter((l) => l.startsWith('{')).pop());
  } finally { rmSync(root, { recursive: true, force: true }); rmSync(dir, { recursive: true, force: true }); }
}

test('designer: a scene\'s delay waits between its phases; on_error stop skips what follows a failed step', () => {
  const r = example();
  r.house_scenes.push(
    { key: 'go', name: 'Go', steps: [{ do: 'ha', service: 'script.turn_on', entity: 'script.a' }, { do: 'delay', ms: 300 }, { do: 'ha', service: 'script.turn_on', entity: 'script.b' }] },
    { key: 'halt', name: 'Halt', on_error: 'stop', steps: [{ do: 'ha', service: 'script.turn_on', entity: 'script.bad' }, { do: 'delay', ms: 10 }, { do: 'ha', service: 'script.turn_on', entity: 'script.c' }] },
    { key: 'on', name: 'On', steps: [{ do: 'ha', service: 'script.turn_on', entity: 'script.bad' }, { do: 'delay', ms: 10 }, { do: 'ha', service: 'script.turn_on', entity: 'script.d' }] });
  const r2 = inScratch(r, `
    const { ha } = await import('./src/ha.js');
    const ctl = await import('./src/controller.js');
    const calls = [], t0 = Date.now();
    ha.connected = true;
    ha.call = async (d, s, data, target) => { const id = target?.entity_id ?? data?.entity_id; calls.push([id, Date.now() - t0]); if (String(id).includes('bad')) throw new Error('refused'); };
    console.warn = () => {};
    const res = {};
    await ctl.run('hscene:go'); res.go = calls.splice(0);
    try { await ctl.run('hscene:halt'); } catch (e) { res.haltErr = e.message; } res.halt = calls.splice(0).map((c) => c[0]);
    try { await ctl.run('hscene:on'); } catch (e) { res.onErr = e.message; } res.on = calls.splice(0).map((c) => c[0]);
    console.log(JSON.stringify(res));`);
  assert.deepEqual(r2.go.map((c) => [].concat(c[0])[0]), ['script.a', 'script.b']);
  assert.ok(r2.go[1][1] - r2.go[0][1] >= 280, `waited ${r2.go[1][1] - r2.go[0][1]} ms`);
  assert.deepEqual(r2.halt.map((x) => [].concat(x)[0]), ['script.bad'], 'stop: nothing after the failed step');
  assert.match(r2.haltErr, /1 of 2 steps failed/);
  assert.deepEqual(r2.on.map((x) => [].concat(x)[0]), ['script.bad', 'script.d'], 'continue (the default): the rest runs');
});

test('designer: Home\'s key map in gui_xml: short and long as configured, the focus keys keep their short, other screens untouched', () => {
  const r = example();
  r.keys = { home: { mute: { short: { builtin: 'all.pause' } }, menu: { short: { screen: 'lights' }, long: { event: 'menu_held' } }, ok: { long: { action: 'script.turn_on', entity: 'script.evening_lights' } } } };
  const plain = example();
  const code = `
    const ui = await import('./src/ui.js');
    const x = ui.uiGuiXml({ keepTheme: true });
    const scr = (id) => (x.match(new RegExp('<screen type="Custom" id="' + id + '"[\\\\s\\\\S]*?</screen>')) ?? [''])[0];
    const key = (s, k) => (s.match(new RegExp('<key id="' + k + '"[^>]*>')) ?? [''])[0];
    console.log(JSON.stringify({ mute: key(scr('zhome'), 'MUTE'), menu: key(scr('zhome'), 'MENU'), ok: key(scr('zhome'), 'OK'), up: key(scr('zhome'), 'UP'), np: scr('znp'), atv: scr('zatv') }));`;
  const a = inScratch(r, code, { NEEO_DRYRUN: '1' }), b = inScratch(plain, code, { NEEO_DRYRUN: '1' });
  assert.match(a.mute, /onPress="TriggerAction\('zzk\.home\.mute\.short'\)"/);
  assert.match(a.menu, /onRelease="TriggerAction\('zzk\.home\.menu\.short'\);ChangeScreen\('zlights',1\)"/);
  assert.match(a.menu, /onLongPress="TriggerAction\('zzk\.home\.menu\.long'\)"/);
  assert.match(a.ok, /onLongPress="TriggerAction\('zzk\.home\.ok\.long'\)"/);
  assert.equal(a.up, b.up, 'UP on Home is unchanged');
  assert.equal(a.np, b.np, 'Now playing is unchanged');
  assert.equal(a.atv, b.atv, 'the Apple TV screen keeps its keys');
});

// ── the API ─────────────────────────────────────────────────────────
const TOKEN = 'made-up-designer-token-0123456789';
async function start(over = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'neeo-designer-'));
  const file = path.join(dir, 'config.yaml'), brainDir = path.join(dir, 'brain');
  mkdirSync(brainDir);
  copyFileSync(at('config.example.yaml'), file); chmodSync(file, 0o644);
  const calls = { fetch: 0 };
  const admin = createAdmin({ token: TOKEN, configFile: file, brainDir, status: () => ({}), setRadio() {}, setDock() {}, reloadRemote() {},
    haStates: () => [{ entity_id: 'camera.drive', state: 'idle', attributes: { friendly_name: 'Drive', entity_picture: '/api/camera_proxy/camera.drive?token=made-up-ha-token-0123' } }],
    haUrl: 'http://ha.example', haToken: 'made-up-ha-token-0123', maPlayers: () => [], fetch: async () => { calls.fetch++; throw new Error('no'); }, log: () => {}, uiOptions: () => 'native scenes',
    publicHost: '192.0.2.20', supervised: false, restart() {}, secrets: () => [TOKEN, 'made-up-ha-token-0123'], ...over });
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
  return { dir, file, calls, req, login, close: () => { srv.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('designer API: behind the login and the Origin check', async () => {
  const a = await start();
  try {
    for (const p of ['/admin/api/designer', '/admin/api/music/items?kind=radios']) assert.equal((await a.req(p)).status, 401, p);
    for (const p of ['/admin/api/designer/preview', '/admin/api/config/undo']) assert.equal((await a.req(p, { body: {} })).status, 401, p);
    await a.login();
    for (const p of ['/admin/api/designer/preview', '/admin/api/config/undo', '/admin/api/config']) {
      assert.equal((await a.req(p, { body: {}, origin: 'http://evil.example' })).status, 403, `${p}: another Origin`);
      assert.equal((await a.req(p, { body: {}, origin: null })).status, 403, `${p}: no Origin`);
    }
    const dr = await a.req('/admin/api/designer'), d = dr.json;
    assert.equal(dr.status, 200);
    assert.match(d.hash, /^[0-9a-f]{16}$/);
    assert.ok(d.designer.glyphs.some((g) => g.name === 'tv') && d.designer.builtins['all.pause'] && d.designer.screens.lights);
    assert.ok(!JSON.stringify(d).includes('made-up-ha-token'));
  } finally { a.close(); }
});

test('designer API: a save from a stale page is a 409 (changed elsewhere); undo puts back the save before', async () => {
  const a = await start();
  try {
    await a.login();
    const d = (await a.req('/admin/api/designer')).json, orig = readFileSync(a.file, 'utf8');
    const c1 = structuredClone(d.config); c1.home = { rows: ['lights', 'tv'] };
    const s1 = await a.req('/admin/api/config', { body: { config: c1, base: d.hash } });
    assert.equal(s1.status, 200, s1.text);
    assert.match(readFileSync(a.file, 'utf8'), /rows:\n\s+- lights\n\s+- tv/);
    // the page still holds the old hash: refused, nothing written
    const after = readFileSync(a.file, 'utf8');
    const c2 = structuredClone(d.config); c2.home = { rows: ['tv'] };
    const s2 = await a.req('/admin/api/config', { body: { config: c2, base: d.hash } });
    assert.equal(s2.status, 409); assert.equal(s2.json.changed, true); assert.match(s2.json.error, /changed elsewhere/);
    assert.equal(readFileSync(a.file, 'utf8'), after);
    // undo with the new hash: the file before the save, the replaced one kept as a backup
    assert.equal((await a.req('/admin/api/config/undo', { body: { base: d.hash } })).status, 409, 'undo also checks the hash');
    const u = await a.req('/admin/api/config/undo', { body: { base: s1.json.hash } });
    assert.equal(u.status, 200, u.text);
    assert.equal(readFileSync(a.file, 'utf8'), orig);
    assert.ok(readdirSync(a.dir).filter((f) => f.startsWith('config.yaml.bak-')).length >= 2);
  } finally { a.close(); }
});

test('designer API: the preview is a dry run in a scratch tree: no device call, the server\'s files untouched, presses explained', async () => {
  const a = await start();
  try {
    await a.login();
    const c = (await a.req('/admin/api/designer')).json.config;
    c.keys = { home: { mute: { short: { builtin: 'all.pause' } }, menu: { long: { event: 'menu_held' } } } };
    c.remote.dock_screen = { enabled: true, parts: ['clock', 'weather', 'camera'], camera: 'camera.drive', clock: '12h' };
    const before = readFileSync(a.file, 'utf8'), brain = readdirSync(path.join(a.dir, 'brain'));
    const r = await a.req('/admin/api/designer/preview', { body: { config: c, screen: 'home' } });
    assert.equal(r.status, 200); assert.equal(r.json.ok, true, r.text);
    assert.match(r.json.gui, /<screen type="Custom" id="zhome"/);
    assert.deepEqual(r.json.acts['zzk.home.mute.short'].slice(1), ['  built-in: Pause everything (every downstairs speaker, the Apple TV)']);
    assert.match(r.json.acts['zzk.home.menu.long'].join(' '), /event menu_held/);
    assert.ok(!r.text.includes('made-up-ha-token'));
    const dk = await a.req('/admin/api/designer/preview', { body: { config: c, screen: 'dock' } });
    assert.equal(dk.json.screen, 'dock'); assert.match(dk.json.content, /zdock_live/); assert.match(dk.json.content, /image="neeo\/c\/[0-9a-f]{16}"[^>]*height="140"/, 'the clock: a picture'); assert.match(dk.json.content, /text="\w+day \d{1,2} \w+"/);
    assert.equal(a.calls.fetch, 0, 'the server made no call');
    assert.equal(readFileSync(a.file, 'utf8'), before, 'the config is untouched');
    assert.deepEqual(readdirSync(path.join(a.dir, 'brain')), brain, 'the brain folder is untouched');
    // a bad config: problems by path, no preview
    c.keys.home.up = { short: { builtin: 'none' } };
    const bad = await a.req('/admin/api/designer/preview', { body: { config: c } });
    assert.equal(bad.json.ok, false); assert.ok(bad.json.problems.some((p) => p.path.startsWith('keys.home.up')));
  } finally { a.close(); }
});

test('designer preview child: every network and process call is stubbed (it cannot reach a device)', () => {
  const src = readFileSync(at('src', 'admin', 'designer-child.mjs'), 'utf8'), run = readFileSync(at('src', 'admin', 'designer-preview.js'), 'utf8');
  assert.match(src, /globalThis\.fetch = async \(\) => \{ throw/);
  assert.match(src, /globalThis\.WebSocket = class \{ constructor\(\) \{ throw/);
  assert.match(src, /for \(const f of \['execFile', 'exec', 'spawn', 'execFileSync', 'execSync', 'spawnSync'\]\) cp\[f\] = \(\) => \{ throw/);
  assert.match(src, /setDryHook/);
  // a clean environment: no token reaches the child
  assert.match(run, /const env = \{ PATH: process\.env\.PATH \?\? '', HOME: dir,/);
  assert.ok(!/process\.env\.(HA_TOKEN|MA_TOKEN|NEEO_ADMIN_TOKEN)/.test(run));
});
