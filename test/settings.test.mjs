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
  assert.throws(() => loadSettings('/nonexistent/config.yaml'), /copy config\.example\.yaml to data\/config\.yaml/);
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
