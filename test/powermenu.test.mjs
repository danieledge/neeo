// npm test     POWER held (option word `smartkeys`, config power_menu; 23 Dec, the owner: "replace the night button with
// two additional power buttons, Dashboard and Art Mode"): the config's checks (power_menu, the select_option step and
// its allow-list, frame.update), the popup for the default Night and for 1, 2 and 3 buttons, and a press of each button
// in a scratch tree: the right Home Assistant calls in the right order (the select before the TV goes off), and
// ha-dash's POST /api/frame reaching a fake ha-dash.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { at, scratch } from './snapshot/scratch.mjs';

process.env.NEEO_CONFIG = at('config.example.yaml'); // settings.js loads at import
const { validate, parseConfig, HA_STEP_SERVICES } = await import('../src/settings.js');
const M = await import('../admin/designer/map.js');

const example = () => parseConfig(readFileSync(at('config.example.yaml'), 'utf8'));
const problems = (raw) => { try { validate(raw); return []; } catch (e) { return e.problems ?? [e.message]; } };
const SEL = (option, entity = 'input_select.frame_mode') => ({ do: 'ha', service: 'input_select.select_option', entity, option });
/** The owner's two scenes and buttons, on the example house. */
function frameHouse(r = example()) {
  r.house_scenes.push(
    { key: 'dashboard', name: 'Dashboard', icon: 'apps', steps: [SEL('On'), { do: 'tv', on: false }, { do: 'frame.update', refresh: true }] },
    { key: 'art', name: 'Art mode', icon: 'scene', steps: [SEL('Off'), { do: 'tv', on: false }, { do: 'frame.update' }] });
  r.power_menu = [{ label: 'Dashboard', icon: 'apps', scene: 'dashboard' }, { label: 'Art mode', icon: 'scene', scene: 'art' }];
  return r;
}

test('power menu: the config: 1 to 3 buttons, each a house scene or steps of its own, checked by path', () => {
  assert.deepEqual(problems(frameHouse()), []);
  const r = frameHouse();
  r.power_menu.push({ label: 'Lights off', steps: [{ do: 'lights.off', ids: 'downstairs' }] });
  assert.deepEqual(problems(r), [], 'three, one with steps of its own');
  const bad = (f) => { const x = frameHouse(); f(x); return problems(x).join('\n'); };
  assert.match(bad((x) => x.power_menu.push({ label: 'A', scene: 'night' }, { label: 'B', scene: 'movie' })), /power_menu: at most 3 entries, got 4/);
  assert.match(bad((x) => { x.power_menu = []; }), /power_menu: at least 1 entry/);
  assert.match(bad((x) => { x.power_menu[0].steps = [{ do: 'tv', on: false }]; }), /power_menu\[0\]: give either scene \(a house_scenes key\) or steps/);
  assert.match(bad((x) => { delete x.power_menu[1].scene; }), /power_menu\[1\]: give either scene/);
  assert.match(bad((x) => { x.power_menu[1].scene = 'nope'; }), /power_menu\[1\]\.scene: "nope" is not a house_scenes key/);
  assert.match(bad((x) => { x.power_menu[0].label = 'A label far too long for the button'; }), /power_menu\[0\]\.label: .*at most 24 characters/);
  assert.match(bad((x) => { x.power_menu[0].icon = 'frame'; }), /power_menu\[0\]\.icon: "frame" is not a glyph/);
  assert.match(bad((x) => { x.power_menu[0].colour = 'red'; }), /power_menu\[0\]\.colour: unknown key/);
  // inline steps are checked as a scene's, needs included
  assert.match(bad((x) => { x.power_menu[0] = { label: 'X', steps: [{ do: 'ir', device: 'nope', command: 'power' }] }; }), /power_menu\[0\]\.steps\[0\]\.device: "nope" is not in ir\.devices/);
  // a house without music cannot pause it from a button either
  const nm = frameHouse(); delete nm.music; nm.house_scenes = nm.house_scenes.filter((s) => s.key === 'dashboard' || s.key === 'art'); nm.home_scene_row = []; delete nm.apple_tv;
  nm.power_menu.push({ label: 'Quiet', steps: [{ do: 'music.pause.all' }] });
  assert.match(problems(nm).join('\n'), /power_menu\[2\]\.steps\[0\]: "music\.pause\.all" needs a music section/);
});

test('power menu: select_option joins the allow-list with its option checked; nothing else is opened up', () => {
  assert.ok(HA_STEP_SERVICES.includes('input_select.select_option') && HA_STEP_SERVICES.includes('select.select_option'));
  for (const s of ['input_select.set_options', 'input_select.select_next', 'homeassistant.restart', 'shell_command.x', 'select.select_next']) assert.ok(!HA_STEP_SERVICES.includes(s), s);
  const step = (st) => { const x = frameHouse(); x.house_scenes[0].steps = [st]; return problems(x).join('\n'); };
  assert.equal(step(SEL('On')), '');
  assert.equal(step({ do: 'ha', service: 'select.select_option', entity: 'select.tv_picture_mode', option: 'Movie' }), '');
  assert.match(step({ do: 'ha', service: 'input_select.select_option', entity: 'input_select.frame_mode' }), /steps\[0\]\.option: input_select\.select_option needs the option to pick/);
  assert.match(step(SEL(false)), /steps\[0\]\.option: false read as true \/ false: quote it \(option: "Off"\)/);
  assert.match(step(SEL('On', 'select.frame_mode')), /steps\[0\]\.entity: input_select\.select_option takes one input_select\. entity/);
  assert.match(step({ ...SEL('On'), entity: ['input_select.a', 'input_select.b'] }), /takes one input_select\. entity/);
  assert.match(step({ do: 'ha', service: 'script.turn_on', entity: 'script.x', option: 'On' }), /steps\[0\]\.option: only for input_select\.select_option \/ select\.select_option/);
  assert.match(step({ do: 'ha', service: 'input_select.set_options', entity: 'input_select.frame_mode', option: 'On' }), /steps\[0\]\.service: "input_select\.set_options" is not one a scene may call/);
  // frame.update: refresh true / false only, and only there
  assert.equal(step({ do: 'frame.update', refresh: true }), '');
  assert.match(step({ do: 'frame.update', refresh: 'yes' }), /steps\[0\]\.refresh: expected true or false/);
  assert.match(step({ do: 'tv', on: false, refresh: true }), /steps\[0\]\.refresh: only for frame\.update/);
  // a key's action: the option goes in data
  const key = (a) => { const x = frameHouse(); x.keys = { home: { menu: { long: a } } }; return problems(x).join('\n'); };
  assert.equal(key({ action: 'input_select.select_option', entity: 'input_select.frame_mode', data: { option: 'Auto' } }), '');
  assert.match(key({ action: 'input_select.select_option', entity: 'input_select.frame_mode' }), /keys\.home\.menu\.long\.data\.option: input_select\.select_option needs the option/);
});

test('power menu: the designer\'s model: Night as usual until a change, scene renames and uses follow power_menu', () => {
  const r = example();
  assert.deepEqual(M.powerMenu(r), { buttons: [{ label: 'Night', icon: 'power', scene: 'night' }], implicit: true });
  assert.deepEqual(M.powerStart(r), [{ label: 'Night', icon: 'power', scene: 'night' }]);
  const f = frameHouse();
  assert.deepEqual(M.powerMenu(f).buttons.map((b) => b.scene), ['dashboard', 'art']);
  assert.deepEqual(M.sceneUses(f, 'art'), ['power_menu[1]']);
  M.renameSceneKey(f, 'art', 'artwork');
  assert.equal(f.power_menu[1].scene, 'artwork');
  assert.deepEqual(problems(f), []);
  M.setPowerMenu(f, []);
  assert.equal(f.power_menu, undefined, 'emptied: Night again');
  // the round trip writes nothing new
  const r2 = frameHouse();
  assert.deepEqual(M.writeModel(r2, M.readModel(r2, null), null), r2);
});

/** Run module code in a scratch tree with this config and the native + smartkeys words; resolves to its last JSON line.
 *  Asynchronous, so a fake ha-dash in this process can answer it. fetch reaches 127.0.0.1 only. */
function inScratch(config, code) {
  const dir = mkdtempSync(path.join(tmpdir(), 'neeo-power-cfg-'));
  const file = path.join(dir, 'config.yaml');
  writeFileSync(file, JSON.stringify(config));
  const root = scratch({ config: { 'config.yaml': file }, options: 'native scenes smartkeys doorbell icons shapes fwv2' });
  const prog = `
    const real = globalThis.fetch;
    globalThis.fetch = async (u, o) => { if (!/^http:\\/\\/127\\.0\\.0\\.1:/.test(String(u))) throw new Error('offline'); return real(u, o); };
    globalThis.WebSocket = class { constructor() { throw new Error('offline'); } };
    ${code}
    process.exit(0);`;
  return new Promise((resolve, reject) => {
    const ch = spawn(process.execPath, ['--input-type=module', '-e', prog], { cwd: root, env: { PATH: process.env.PATH, HOME: root, TZ: 'Europe/London' } });
    let out = '', err = '';
    ch.stdout.on('data', (d) => { out += d; });
    ch.stderr.on('data', (d) => { err += d; });
    const t = setTimeout(() => ch.kill(), 60_000);
    ch.on('close', () => {
      clearTimeout(t); rmSync(root, { recursive: true, force: true }); rmSync(dir, { recursive: true, force: true });
      const line = out.trim().split('\n').filter((l) => l.startsWith('{')).pop();
      if (!line) reject(new Error(`no answer: ${err.slice(-800)}`)); else resolve(JSON.parse(line));
    });
  });
}
const POPUP = `
  const ui = await import('./src/ui.js');
  ui.uiGuiXml({ keepTheme: true });
  const p = ui.uiPopups();
  const z = (p.match(/<popupStyle id="zNight"[\\s\\S]*?<\\/popupStyle>/) ?? [''])[0];
  const btns = [...z.matchAll(/<button [^>]*>/g)].map((m) => ({ y: +/ y="(\\d+)"/.exec(m[0])[1], h: +/ height="(\\d+)"/.exec(m[0])[1], text: / text="([^"]*)"/.exec(m[0])?.[1], click: / onClick="([^"]*)"/.exec(m[0])?.[1] }));
  const texts = [...z.matchAll(/<textView [^>]*text="([^"]*)"/g)].map((m) => m[1]);
  console.log(JSON.stringify({ z, btns, texts, power: (ui.uiGuiXml({ keepTheme: true }).match(/<key id="POWER"[^>]*>/) ?? [''])[0] }));`;

test('power menu: the popup: Night as before when unset; 1, 2 and 3 buttons above Turn off the remote and Cancel', async () => {
  const plain = await inScratch(example(), POPUP);
  assert.deepEqual(plain.texts.slice(0, 1), ['Good night?']);
  assert.deepEqual(plain.btns.map((b) => [b.text, b.y, b.h]), [['Night', 200, 132], ['Turn off the remote', 372, 104], ['Cancel', 516, 104]]);
  assert.match(plain.btns[0].click, /TriggerAction\(&#39;zzpw\.night&#39;\);HidePopup\(\)|TriggerAction\('zzpw\.night'\);HidePopup\(\)/);
  assert.match(plain.power, /onLongPress="[^"]*ShowPopup\('zNight'\)"/);
  const one = frameHouse(); one.power_menu = [one.power_menu[0]];
  const three = frameHouse(); three.power_menu.push({ label: 'Lights off', icon: 'light', steps: [{ do: 'lights.off', ids: 'downstairs' }] });
  const [p1, p2, p3] = await Promise.all([one, frameHouse(), three].map((c) => inScratch(c, POPUP)));
  for (const [p, labels] of [[p1, ['Dashboard']], [p2, ['Dashboard', 'Art mode']], [p3, ['Dashboard', 'Art mode', 'Lights off']]]) {
    assert.deepEqual(p.texts, ['Switch off?']);
    assert.deepEqual(p.btns.map((b) => b.text), [...labels, 'Turn off the remote', 'Cancel']);
    labels.forEach((l, i) => assert.ok(p.btns[i].click.includes(`zzpw.b.${i}`) && p.btns[i].click.endsWith('HidePopup()'), `${l}: its action, then the popup closes`));
    assert.equal(p.btns.at(-2).click, 'PowerOff(0)');
    assert.equal(p.btns.at(-1).click, 'HidePopup()');
    // in order, not overlapping, clear of the page dots (y 780)
    p.btns.forEach((b, i) => { if (i) assert.ok(b.y >= p.btns[i - 1].y + p.btns[i - 1].h, `${b.text} under ${p.btns[i - 1].text}`); });
    assert.ok(p.btns.at(-1).y + p.btns.at(-1).h <= 760, 'Cancel ends above the dots');
    assert.match(p.z, /locked="true"/);
  }
  // two: equal cards; one alone is the amber button Night was
  assert.equal(p2.btns[0].h, p2.btns[1].h);
  assert.deepEqual([p1.btns[0].y, p1.btns[0].h], [200, 132]);
});

const PRESS = (ids) => `
  const { ha } = await import('./src/ha.js');
  ha.connected = true;
  ha.states.set('sensor.lounge_tv_socket_power', { entity_id: 'sensor.lounge_tv_socket_power', state: globalThis.TVW ?? '150', attributes: {} });
  const t0 = Date.now(), calls = [];
  ha.call = async (d, s, data, target) => {
    calls.push({ at: Date.now() - t0, call: d + '.' + s, id: [target?.entity_id ?? data?.entity_id].flat().join(','), option: data?.option });
    if (s === 'select_option') await new Promise((r) => setTimeout(r, 250)); // a slow select: what follows must wait for it
  };
  const viaNet = globalThis.fetch;
  globalThis.fetch = async (u, o) => { calls.push({ at: Date.now() - t0, call: (o?.method ?? 'GET') + ' ' + String(u).replace(/^http:\\/\\/127\\.0\\.0\\.1:\\d+/, ''), body: o?.body }); return viaNet(u, o); };
  console.warn = () => {}; console.log = ((l) => (...a) => { if (String(a[0]).startsWith('{')) l(...a); })(console.log);
  const ui = await import('./src/ui.js');
  ui.uiGuiXml({ keepTheme: true });
  const out = {};
  for (const id of ${JSON.stringify(ids)}) { calls.length = 0; ui.uiAction(id); await new Promise((r) => setTimeout(r, 1200)); out[id] = calls.slice(); }
  console.log(JSON.stringify(out));`;

test('power menu: each button runs its scene: the select first, then the TV off, then ha-dash switches the Frame', async () => {
  const hits = [];
  const srv = http.createServer((req, res) => { let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => { hits.push({ method: req.method, url: req.url, body: b ? JSON.parse(b) : null }); res.setHeader('content-type', 'application/json'); res.end('{"ok":true}'); }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const c = frameHouse();
    c.tv.ha_dash_url = `http://127.0.0.1:${srv.address().port}`;
    const r = await inScratch(c, PRESS(['zzpw.b.0', 'zzpw.b.1']));
    const dash = r['zzpw.b.0'], art = r['zzpw.b.1'];
    assert.deepEqual(dash.map((x) => x.call), ['input_select.select_option', 'remote.turn_off', 'POST /api/frame'], JSON.stringify(dash));
    assert.equal(dash[0].option, 'On'); assert.equal(dash[0].id, 'input_select.frame_mode');
    assert.ok(dash[1].at - dash[0].at >= 240, `the TV waited for the select (${dash[1].at - dash[0].at} ms)`);
    assert.deepEqual(JSON.parse(dash[2].body), { refresh: true });
    assert.deepEqual(art.map((x) => [x.call, x.option ?? null]), [['input_select.select_option', 'Off'], ['remote.turn_off', null], ['POST /api/frame', null]]);
    assert.deepEqual(JSON.parse(art[2].body), {});
    assert.deepEqual(hits, [{ method: 'POST', url: '/api/frame', body: { refresh: true } }, { method: 'POST', url: '/api/frame', body: {} }], 'the fake ha-dash heard both');
  } finally { srv.close(); }
});

test('power menu: with the TV already off (art) the mode is still set; no ha-dash or a failing one stops nothing', async () => {
  // the Frame in art mode (40 W): no TV call, the select and the Frame update still go
  const c = frameHouse(); c.tv.ha_dash_url = 'http://127.0.0.1:9'; // nothing listens: the POST fails, logged only
  const r = await inScratch(c, `globalThis.TVW = '40';\n${PRESS(['zzpw.b.1'])}`);
  assert.deepEqual(r['zzpw.b.1'].map((x) => x.call), ['input_select.select_option', 'POST /api/frame']);
  // no ha-dash at all: the step is a no-op
  const n = frameHouse(); delete n.tv.ha_dash_url;
  const r2 = await inScratch(n, PRESS(['zzpw.b.0']));
  assert.deepEqual(r2['zzpw.b.0'].map((x) => x.call), ['input_select.select_option', 'remote.turn_off']);
  // inline steps, and the default Night is unchanged
  const s = frameHouse(); s.power_menu = [{ label: 'Bed', steps: [{ do: 'ha', service: 'script.turn_on', entity: 'script.bed' }, { do: 'tv', on: false }] }];
  const r3 = await inScratch(s, PRESS(['zzpw.b.0', 'zzpw.b.5']));
  assert.deepEqual(r3['zzpw.b.0'].map((x) => x.call).sort(), ['remote.turn_off', 'script.turn_on']);
  assert.deepEqual(r3['zzpw.b.5'], [], 'no such button: nothing');
  const r4 = await inScratch(example(), PRESS(['zzpw.night']));
  assert.ok(r4['zzpw.night'].some((x) => x.call === 'remote.turn_off'), 'Night still switches the TV off');
});

test('power menu: the dry run says what each button does', async () => {
  const r = await inScratch(frameHouse(), `
    const ui = await import('./src/ui.js');
    const { explain } = await import('./src/viewer/explain.js');
    console.log(JSON.stringify({ a: explain('pwbtn:0'), b: explain('pwbtn:1') }));`);
  assert.deepEqual(r.a, ['Dashboard (POWER held):', '  house scene Dashboard:', '    Home Assistant: input_select.select_option input_select.frame_mode "On"', '    TV off', '    ha-dash: the Frame switched now (POST /api/frame, the dashboard drawn again)']);
  assert.match(r.b.join('\n'), /"Off"/);
});
