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
  delete raw.light_pause;
  raw.tv.art_watts = 200;
  raw.home_scene_row = ['movie', 'nope'];
  raw.house_scenes[0].steps.push({ do: 'explode' });
  const p = problems(raw);
  assert.ok(p.some((x) => x.startsWith('apple_tv.media: missing')), p.join('\n'));
  assert.ok(p.some((x) => x.startsWith('light_pause: missing')), p.join('\n'));
  assert.ok(p.some((x) => x.startsWith('tv.art_watts (200) must not be above on_watts')), p.join('\n'));
  assert.ok(p.some((x) => x.startsWith('house_scenes[0].steps[2].do: "explode" is not one of')), p.join('\n'));
  // the scene-row check runs only once the rest is valid
  const ok = example(); ok.home_scene_row = ['movie', 'nope'];
  assert.ok(problems(ok).some((x) => x.startsWith('home_scene_row[1]: "nope" is neither')));
});

test('a missing file says what to do', () => {
  assert.throws(() => loadSettings('/nonexistent/config.yaml'), /copy config\.example\.yaml to data\/config\.yaml/);
});
