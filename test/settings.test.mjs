// npm test     The config loader (src/settings.js): the example config loads, defaults are filled, and bad
// values stop it with a message that names the field.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

process.env.NEEO_CONFIG = new URL('../config.example.yaml', import.meta.url).pathname; // settings.js loads at import
const { validate, parseConfig, loadSettings } = await import('../src/settings.js');
const example = () => parseConfig(readFileSync(new URL('../config.example.yaml', import.meta.url), 'utf8'));
const problems = (raw) => { try { validate(raw); return []; } catch (e) { return e.problems ?? [e.message]; } };

test('the example config loads', () => {
  const s = loadSettings(process.env.NEEO_CONFIG);
  assert.equal(s.room.name, 'Lounge');
  assert.equal(s.music.player, 'lounge_speaker');
  assert.equal(s.lights.length, 4);
});

test('defaults are filled for what is left out', () => {
  const raw = example();
  for (const k of ['server', 'brain', 'remote', 'theme', 'lights', 'light_levels', 'scenes', 'all_off', 'cameras', 'house_scenes', 'home_scene_row', 'ir', 'scene_light']) delete raw[k];
  delete raw.tv.on_watts; delete raw.music.volume_step; delete raw.doorbell.replies; delete raw.room.lights_group;
  const s = validate(raw);
  assert.equal(s.server.port, 3210);
  assert.equal(s.server.public_host, null);
  assert.equal(s.theme.sun, 'sun.sun');
  assert.equal(s.tv.on_watts, 95);
  assert.equal(s.music.volume_step, 3);
  assert.deepEqual(s.light_levels, [0, 25, 50, 100]);
  assert.deepEqual(s.lights, []);
  assert.deepEqual(s.doorbell.replies, []);
  assert.equal(s.room.lights_group, 'all the');
});

test('bad values are named by their path', () => {
  const raw = example();
  raw.music.player = '';
  raw.lights[1].id = 'switch.lamp';
  raw.tv.on_watts = 'lots';
  raw.apple_tv.quick_apps.push({ key: 'x', label: 'X', name: 'X', id: 'x' });
  raw.doorbell.replies[0] = { label: 'Both', text: 'A', option: 'B' };
  raw.room.colour = 'blue';
  const p = problems(raw);
  assert.ok(p.some((x) => x.startsWith('music.player: expected')), p.join('\n'));
  assert.ok(p.some((x) => x.startsWith('lights[1].id: "switch.lamp" is not an entity id of light.')), p.join('\n'));
  assert.ok(p.some((x) => x.startsWith('tv.on_watts: expected a number')), p.join('\n'));
  assert.ok(p.some((x) => x.startsWith('apple_tv.quick_apps: at most 2 entries')), p.join('\n'));
  assert.ok(p.some((x) => x.startsWith('doorbell.replies[0]: give either text or option')), p.join('\n'));
  assert.ok(p.some((x) => x.startsWith('room.colour: unknown key')), p.join('\n'));
});

test('missing required parts and cross-checks', () => {
  const raw = example();
  delete raw.apple_tv.media;
  delete raw.doorbell.camera; // (light_pause and the doorbell are optional since Phase 3; a part that is there is checked)
  raw.tv.art_watts = 200;
  raw.home_scene_row = ['movie', 'nope'];
  const bad = raw.house_scenes[0].steps.push({ do: 'explode' }) - 1;
  const p = problems(raw);
  assert.ok(p.some((x) => x.startsWith('apple_tv.media: missing')), p.join('\n'));
  assert.ok(p.some((x) => x.startsWith('doorbell.camera: missing')), p.join('\n'));
  assert.ok(p.some((x) => x.startsWith('tv.art_watts (200) must not be above on_watts')), p.join('\n'));
  assert.ok(p.some((x) => x.startsWith(`house_scenes[0].steps[${bad}].do: "explode" is not one of`)), p.join('\n'));
  // the scene-row check runs only once the rest is valid
  const ok = example(); ok.home_scene_row = ['movie', 'nope'];
  assert.ok(problems(ok).some((x) => x.startsWith('home_scene_row[1]: "nope" is neither')));
});

test('a missing file says what to do', () => {
  assert.throws(() => loadSettings('/nonexistent/config.json'), /copy config\.example\.yaml to data\/config\.yaml/); // a missing .yaml starts the minimal config (round 2, item 21)
});

test('Phase 2: providers and routes default to what the server always did', () => {
  const raw = example();
  delete raw.providers; delete raw.tv.keys; delete raw.tv.routes; delete raw.ir;
  raw.house_scenes = raw.house_scenes.map((s) => ({ ...s, steps: s.steps.filter((x) => x.do !== 'ir') }));
  const s = validate(raw);
  assert.deepEqual(s.tv.routes, { nav: 'apple_tv', transport: 'apple_tv', volume: 'music', power: 'apple_tv' });
  assert.equal(s.tv.keys, null);
  assert.equal(s.providers.music, 'music_assistant');
  assert.equal(s.providers.apple_tv, null); // config.js: appletv with a bridge_url, else ha
  assert.deepEqual(s.ir.devices, {});
  // the Phase 2 house: no power sensor, a Samsung for power and volume, IR
  const sam = loadSettings(new URL('./configs/samsung-ha-only.yaml', import.meta.url).pathname);
  assert.equal(sam.tv.power_sensor, null);
  assert.equal(sam.tv.keys.style, 'samsung');
  assert.equal(sam.ir.devices.projector.provider, 'neeo_brain');
});

test('Phase 2: bad keys, routes and IR devices are named by their path', () => {
  const raw = example();
  raw.tv.keys = { style: 'sony', remote: 'media_player.tv', map: { jump: 'X' } };
  raw.tv.routes = { nav: 'kitchen', volume: 'ir:nothing', power: 'light.tv' };
  raw.ir.devices.amp.target = null;
  raw.ir.devices.projector.room = null;
  raw.ir.devices.Bad = {};
  raw.ir.devices.amp.commands.both = { action: 'remote.send_command', macro: 'POWER ON' };
  const p = problems(raw);
  for (const want of ['tv.keys.style: "sony" is not one of', 'tv.keys.remote: "media_player.tv" is not an entity id of remote.', 'tv.keys.map.jump: not a key',
    'tv.routes.nav: "kitchen" is not apple_tv, tv, music', 'tv.routes.power: "light.tv" is not', 'ir.devices.Bad: not a device name',
    'ir.devices.amp.commands.both: give either action (ha) or macro / recipe']) assert.ok(p.some((x) => x.startsWith(want)), `${want}\n${p.join('\n')}`);
  // cross-checks run once the rest is valid
  const r1 = example();
  r1.tv.routes = { nav: 'tv', transport: 'music' };
  delete r1.tv.keys;
  const p1 = problems(r1);
  for (const want of ['tv.routes.nav: "tv" needs tv.keys', 'tv.routes.transport: "music" is only for volume']) assert.ok(p1.some((x) => x.startsWith(want)), `${want}\n${p1.join('\n')}`);
  const r2 = example();
  r2.tv.routes = { volume: 'ir:nothing' };
  r2.ir.devices.amp.target = null;
  r2.ir.devices.projector.room = null;
  const bad = r2.house_scenes[0].steps.push({ do: 'ir', device: 'toaster', command: 'on' }) - 1;
  const p2 = problems(r2);
  for (const want of ['ir.devices.amp.target: missing', 'ir.devices.projector: provider neeo_brain needs room and device', 'tv.routes.volume: no IR device "nothing"',
    `house_scenes[0].steps[${bad}].device: "toaster" is not in ir.devices`])
    assert.ok(p2.some((x) => x.startsWith(want)), `${want}\n${p2.join('\n')}`);
  const r3 = example(); r3.tv.keys = { style: 'custom', remote: 'remote.x' };
  assert.ok(problems(r3).some((x) => x.startsWith('tv.keys.map: style custom needs a map')));
});

// ── Phase 3: rooms, Home's rows, optional parts, providers.music ha ──
const yaml = (f) => parseConfig(readFileSync(new URL(`./configs/${f}`, import.meta.url), 'utf8'));

test('Phase 3: one room behaves as before; Home lists every row the house has', () => {
  const s = validate(example());
  assert.deepEqual(s.rooms.map((r) => r.name), ['Lounge']);
  assert.deepEqual(s.home.rows.map((r) => r.row), ['tv', 'music', 'library', 'lights', 'cameras']);
  assert.equal(s.home.ch, 'tracks');
  assert.equal(s.apple_tv.name, 'Apple TV');
});

test('Phase 3: the made-up houses load, with rows and routes from what they have', () => {
  const two = validate(yaml('two-rooms-ha-music.yaml'));
  assert.deepEqual(two.rooms.map((r) => [r.name, r.music.entity, r.lights.length]), [['Lounge', 'media_player.lounge_speaker', 2], ['Kitchen', 'media_player.kitchen_speaker', 3]]);
  assert.deepEqual(two.home.rows.map((r) => r.row), ['tv', 'music', 'lights', 'rooms']);
  assert.deepEqual(two.tv.routes, { nav: 'tv', transport: 'tv', volume: 'music', power: 'tv' });
  assert.equal(two.apple_tv, null);
  const min = validate(yaml('minimal-lights.yaml'));
  assert.deepEqual(min.home.rows.map((r) => r.row), ['lights']);
  assert.deepEqual(min.tv.routes, { nav: 'none', transport: 'none', volume: 'none', power: 'none' });
  assert.equal(min.music, null);
  assert.equal(min.doorbell, null);
  assert.equal(min.light_pause, null);
});

test('Phase 3: bad rooms, rows and music are named by their path', () => {
  const both = example(); both.rooms = [{ name: 'Den' }];
  assert.ok(problems(both).some((p) => /^rooms: give either room/.test(p)));
  const none = example(); delete none.room;
  assert.ok(problems(none).some((p) => /^room: missing/.test(p)));
  const dup = yaml('two-rooms-ha-music.yaml'); dup.rooms[1].name = 'Lounge';
  assert.ok(problems(dup).some((p) => /^rooms\[1\]\.name: "Lounge" is the name of another room/.test(p)));
  const noEnt = yaml('two-rooms-ha-music.yaml'); delete noEnt.rooms[1].music;
  assert.ok(problems(noEnt).some((p) => /^rooms\[1\]\.music\.entity: missing/.test(p)));
  const maPlayer = yaml('two-rooms-ha-music.yaml'); maPlayer.rooms[0].music = { player: 'lounge' };
  assert.ok(problems(maPlayer).some((p) => /^music\.player: a Music Assistant id/.test(p)));
  const lib = yaml('two-rooms-ha-music.yaml'); lib.home.rows.push('library');
  assert.ok(problems(lib).some((p) => /^home\.rows\[4\]: "library" needs/.test(p)));
  const twice = yaml('two-rooms-ha-music.yaml'); twice.home.rows.push('tv');
  assert.ok(problems(twice).some((p) => /^home\.rows\[4\]: "tv" is listed twice/.test(p)));
  const cams = yaml('minimal-lights.yaml'); cams.home = { rows: ['lights', 'cameras'] };
  assert.ok(problems(cams).some((p) => /^home\.rows\[1\]: "cameras" needs/.test(p)));
  const ch = yaml('minimal-lights.yaml'); ch.home = { ch: 'rooms' };
  assert.ok(problems(ch).some((p) => /^home\.ch: "rooms" needs two rooms/.test(p)));
  const icon = yaml('minimal-lights.yaml'); icon.scenes[0].icon = 'rocket';
  assert.ok(problems(icon).some((p) => /^scenes\[0\]\.icon: .*glyph/.test(p)));
  const route = yaml('minimal-lights.yaml'); route.tv = { routes: { nav: 'apple_tv' } };
  assert.ok(problems(route).some((p) => /^tv\.routes\.nav: "apple_tv" needs an apple_tv section/.test(p)));
  const step = yaml('minimal-lights.yaml');
  step.house_scenes = [{ key: 'film', name: 'Film', steps: [{ do: 'music.resume' }] }];
  assert.ok(problems(step).some((p) => /^house_scenes\[0\]\.steps\[0\]: "music\.resume" needs/.test(p)));
});

test('remote.wifi (firmware v17): a name and ssid or ssid_env; passwords only by a WIFI_ variable, never a value', () => {
  const ok = example();
  ok.remote.wifi = [{ name: 'IoT', ssid_env: 'WIFI_TEST_SSID', password_env: 'WIFI_TEST_PASSWORD', address: '192.0.2.31' }, { name: 'Open', ssid: 'Made-Up-Open', open: true, address: '192.0.2.32' }];
  const s = validate(ok);
  assert.equal(s.remote.wifi[0].ssid, null); assert.equal(s.remote.wifi[1].open, true); assert.equal(s.remote.wifi[1].password_env, null);
  assert.equal(validate(example()).remote.wifi, null);
  const bad = (w) => { const r = example(); r.remote.wifi = [w]; return problems(r).join('\n'); };
  assert.match(bad({ name: 'X', address: '192.0.2.31' }), /give ssid or ssid_env/);
  assert.match(bad({ name: 'X', ssid: 'a' }), /remote.wifi\[0\].address: missing/);
  assert.match(bad({ name: 'X', ssid_env: 'WIFI_IOT', address: '192.0.2.31' }), /WIFI_\.\.\._SSID/);
  assert.match(bad({ name: 'X', ssid: 'a', password_env: 'WIFI_IOT_PASS', address: '192.0.2.31' }), /WIFI_\.\.\._PASSWORD/);
  assert.equal(problems((() => { const r = example(); r.remote.wifi = [{ name: 'X', ssid_env: 'WIFI_SSID', password_env: 'WIFI_PASSWORD', address: '192.0.2.31' }]; return r; })()).length, 0);
  assert.match(bad({ name: 'X', ssid: 'a', ssid_env: 'WIFI_A' }), /give ssid or ssid_env/);
  assert.match(bad({ name: 'X', ssid: 'a', password: 'made-up-pw-123' }), /password: unknown key/);
  assert.match(bad({ name: 'X', ssid: 'a', password_env: 'HA_TOKEN' }), /WIFI_\.\.\._PASSWORD/);
  assert.match(bad({ name: 'X', ssid: 'a', open: true, password_env: 'WIFI_A' }), /open network has no password_env/);
  assert.match(bad({ name: 'X', ssid: 'S'.repeat(33) }), /1 to 32/);
  assert.match(bad({ name: 'X', ssid: 'a', address: '300.1.1.1' }), /IPv4/);
});

test('remote.dock_screen (firmware v18): defaults, ranges, times, min not above max', () => {
  const ok = example();
  ok.remote.dock_screen = { enabled: true };
  const d = validate(ok).remote.dock_screen;
  assert.deepEqual(d, { enabled: true, brightness: 'follow_room', min: 15, max: 70, level: 40, night_off: false, night_start: '23:00', night_end: '06:30',
    parts: ['music', 'atv', 'clock', 'weather'], weather: null, clock: '24h', date: 'long', camera: null, camera_as: 'part', camera_refresh_s: 120 });
  const bad = (x) => { const r = example(); r.remote.dock_screen = x; return problems(r).join('\n'); };
  assert.match(bad({ min: 80, max: 20 }), /min is above max/);
  assert.match(bad({ max: 101 }), /0 to 100|to 100/);
  assert.match(bad({ night_start: '24:00' }), /a time like 23:00/);
  assert.match(bad({ brightness: 'auto' }), /not one of follow_room, fixed/);
});

test('remote.live (the live picture\'s presets, 23 Dec): left out = null (live.js: smooth); a preset and knobs; bad values by path', () => {
  assert.equal(validate(example()).remote.live, null);
  const ok = example();
  ok.remote.live = { preset: 'balanced', fps: 0.5, size: 'small' };
  assert.deepEqual(validate(ok).remote.live, { preset: 'balanced', fps: 0.5, detail: null, size: 'small', poke_s: null, dma2d_gap: null });
  ok.remote.live = { dma2d_gap: 8 };
  assert.equal(validate(ok).remote.live.dma2d_gap, 8);
  const bad = (x) => { const r = example(); r.remote.live = x; return problems(r).join('\n'); };
  assert.match(bad({ preset: 'fast' }), /remote\.live\.preset.*not one of smooth, balanced, sharp, tiny/);
  assert.match(bad({ fps: 30 }), /remote\.live\.fps/);
  assert.match(bad({ size: 'huge' }), /remote\.live\.size/);
  assert.match(bad({ detail: 'eighth' }), /remote\.live\.detail/);
  assert.match(bad({ poke_s: -1 }), /remote\.live\.poke_s/);
  assert.match(bad({ dma2d_gap: 256 }), /remote\.live\.dma2d_gap/);
  assert.match(bad({ dma2d_gap: 2.5 }), /remote\.live\.dma2d_gap/);
  assert.match(bad({ quality: 3 }), /quality: unknown key/);
});

test('23 Dec: heating and ha_sensors: defaults, the Home row, and bad values by path', () => {
  const s = validate(example());
  assert.equal(s.heating.zones.length, 3);
  assert.equal(s.heating.step, null);
  assert.deepEqual(s.ha_sensors, { enabled: true, prefix: 'neeo', discovery_prefix: 'homeassistant' });
  // the example has five rows already: heating is left out of the default, as rooms is
  assert.deepEqual(s.home.rows.map((r) => r.row), ['tv', 'music', 'library', 'lights', 'cameras']);
  const few = example(); delete few.cameras; delete few.doorbell;
  assert.deepEqual(validate(few).home.rows.map((r) => r.row), ['tv', 'music', 'library', 'lights', 'heating']);
  // `heating: {}`: every climate entity Home Assistant has
  const all = example(); all.heating = {};
  assert.equal(validate(all).heating.zones, null);
  const none = example(); delete none.heating; delete none.ha_sensors;
  assert.equal(validate(none).heating, null);
  assert.equal(validate(none).ha_sensors.enabled, true);
  const bad = example();
  bad.heating = { zones: [{ id: 'light.lounge' }, { id: 'climate.a' }, { id: 'climate.a' }], step: 9, modes: ['warm'] };
  bad.ha_sensors = { enabled: 'yes', prefix: 'neeo/#' };
  const p = problems(bad).join('\n');
  for (const want of ['heating.zones[0].id', 'heating.step', 'heating.modes[0]', 'ha_sensors.enabled', 'ha_sensors.prefix']) assert.match(p, new RegExp(want.replace(/[.[\]]/g, '\\$&')), want);
  const twice = example(); twice.heating = { zones: [{ id: 'climate.a' }, { id: 'climate.a' }] };
  assert.match(problems(twice).join('\n'), /heating\.zones\[1\]\.id: "climate\.a" is listed twice/);
  const row = example(); delete row.heating; row.home = { rows: ['tv', 'heating'] };
  assert.match(problems(row).join('\n'), /home\.rows\[1\]: "heating" needs a heating section/);
});

test('scene steps: do ha only from the allow-list (with automation.trigger, button.press, input_button.press); events by name', async () => {
  const { eventNames } = await import('../src/config.js');
  const r = example();
  r.house_scenes.push({ key: 'flow', name: 'Flow', steps: [
    { do: 'ha', service: 'automation.trigger', entity: 'automation.made_up' }, { do: 'ha', service: 'button.press', entity: 'button.made_up' },
    { do: 'ha', service: 'input_button.press', entity: ['input_button.a', 'input_button.b'] }, { do: 'event', name: 'film_night' }] },
  { key: 'bell', name: 'Bell', event: 'bell_pressed' });
  r.tv.keys.map.info = { event: 'info_key' };
  assert.deepEqual(problems(r), []);
  assert.deepEqual(eventNames(validate(r)).sort(), ['bell_pressed', 'film_night', 'info_key']);
  const bad = example();
  bad.house_scenes.push({ key: 'x', name: 'X', steps: [{ do: 'ha', service: 'shell_command.run', entity: 'shell_command.x' }, { do: 'ha', service: 'scene.turn_on' }, { do: 'event', name: 'Bad Name' }] },
    { key: 'y', name: 'Y' });
  bad.tv.keys.map.info = { event: 'ok_name', action: 'script.turn_on' };
  const p = problems(bad), n = bad.house_scenes.length - 2;
  assert.ok(p.some((x) => x.startsWith(`house_scenes[${n}].steps[0].service: "shell_command.run" is not one a scene may call`)), p.join('\n'));
  assert.ok(p.some((x) => x.startsWith(`house_scenes[${n}].steps[1].entity: expected an entity id`)), p.join('\n'));
  assert.ok(p.some((x) => x.startsWith(`house_scenes[${n}].steps[2].name: expected an event name`)), p.join('\n'));
  assert.ok(p.some((x) => x === `house_scenes[${n + 1}]: give steps, an event or a screen`), p.join('\n'));
  assert.ok(p.some((x) => /^tv\.keys\.map\.info\.action: unknown key/.test(x)), p.join('\n'));
});
