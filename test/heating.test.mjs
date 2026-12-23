// npm test     The Heating screen's state (src/climate.js): zones from the config or every climate entity, what a row
// shows, the target's step on its grid within min / max, the modes OK steps through, and the optimistic value until
// Home Assistant reports it. Offline: a Map stands in for Home Assistant's states. The controller's climate actions
// and the HA provider's calls are checked with a recording sink.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createClimate, fmtTemp, OPT_MS } from '../src/climate.js';
import { haProvider } from '../src/providers/ha.js';
import { recorder } from '../src/providers/record.js';

const zone = (state, a = {}) => ({ state, attributes: { hvac_modes: ['off', 'heat'], min_temp: 5, max_temp: 35, supported_features: 401, current_temperature: 19.5, temperature: 20, ...a } });
const house = () => new Map([
  ['climate.lounge', zone('heat', { friendly_name: 'Lounge' })],
  ['climate.bedroom', zone('heat', { friendly_name: 'Bedroom', current_temperature: 21, temperature: 18 })],
  ['climate.controller', { state: 'heat', attributes: { hvac_modes: ['off', 'heat'], supported_features: 400, current_temperature: 19.8, friendly_name: 'Controller' } }],
  ['climate.ac', zone('off', { friendly_name: 'Air con', hvac_modes: ['off', 'heat', 'cool', 'auto'], hvac_action: 'off', target_temp_step: 1 })],
  ['light.lounge', { state: 'on', attributes: {} }]
]);
const CFG = { zones: null, step: null, modes: ['heat', 'auto', 'off'] };

test('zones: every climate entity by name, or the config\'s in its order with its names', () => {
  const c = createClimate({ states: house(), cfg: CFG });
  assert.deepEqual(c.zones().map((z) => z.name), ['Air con', 'Bedroom', 'Controller', 'Lounge']);
  const own = createClimate({ states: house(), cfg: { ...CFG, zones: [{ id: 'climate.lounge', name: 'Front room' }, { id: 'climate.bedroom' }] } });
  assert.deepEqual(own.zones(), [{ id: 'climate.lounge', name: 'Front room' }, { id: 'climate.bedroom', name: 'Bedroom' }]);
});

test('a row: target, room temperature, what it is doing (hvac_action, else inferred), and whether it can be set', () => {
  const c = createClimate({ states: house(), cfg: CFG }), v = (id) => c.view(c.zones().find((z) => z.id === id));
  assert.deepEqual([v('climate.lounge').target, v('climate.lounge').current, v('climate.lounge').line, v('climate.lounge').heating], [20, 19.5, 'Heating', true]);
  assert.deepEqual([v('climate.bedroom').line, v('climate.bedroom').heating], ['Idle', false]);
  assert.equal(v('climate.controller').canTarget, false); // no TARGET_TEMPERATURE feature: no - / +
  assert.deepEqual([v('climate.ac').line, v('climate.ac').heating, v('climate.ac').step], ['Off', false, 1]);
  assert.deepEqual(v('climate.ac').modes, ['heat', 'auto', 'off']); // of the config's modes, those it supports, in that order
  const s = house(); s.set('climate.lounge', { state: 'unavailable', attributes: {} });
  const u = createClimate({ states: s, cfg: CFG }).view({ id: 'climate.lounge', name: 'Lounge' });
  assert.deepEqual([u.ok, u.line, u.canTarget], [false, 'Unavailable', false]);
  assert.equal(fmtTemp(19), '19'); assert.equal(fmtTemp(19.25), '19.3'); assert.equal(fmtTemp(null), '--');
});

test('the target steps on its grid within min / max, from the value just asked for, shown until HA has it', () => {
  let t = 1000;
  const s = house(), c = createClimate({ states: s, cfg: CFG, now: () => t });
  const lounge = { id: 'climate.lounge', name: 'Lounge' };
  assert.equal(c.stepTarget('climate.lounge', 1), 20.5);
  assert.equal(c.stepTarget('climate.lounge', 1), 21); // a held arrow: from 20.5, not HA's 20
  assert.equal(c.view(lounge).target, 21);
  // off the grid (19.3): the next half degree up
  s.get('climate.bedroom').attributes.temperature = 19.3;
  assert.equal(c.stepTarget('climate.bedroom', 1), 20); // round(19.3 / 0.5) = 39 -> 40 * 0.5
  // the config's step wins over the entity's
  assert.equal(createClimate({ states: house(), cfg: { ...CFG, step: 1 } }).stepTarget('climate.lounge', -1), 19);
  // at the edge: nothing to send
  s.get('climate.lounge').attributes.temperature = 35; c.drop('climate.lounge');
  assert.equal(c.stepTarget('climate.lounge', 1), null);
  assert.equal(c.stepTarget('climate.controller', 1), null);
  // HA reports what was asked for: its own state again; or after OPT_MS
  s.get('climate.lounge').attributes.temperature = 20; c.drop('climate.lounge');
  c.stepTarget('climate.lounge', -1);
  assert.equal(c.view(lounge).target, 19.5);
  s.get('climate.lounge').attributes.temperature = 19.5;
  assert.equal(c.view(lounge).target, 19.5);
  s.get('climate.lounge').attributes.temperature = 22;
  assert.equal(c.view(lounge).target, 22, 'the optimistic value went when HA matched it');
  c.stepTarget('climate.lounge', 1);
  t += OPT_MS + 1;
  assert.equal(c.view(lounge).target, 22, 'and it goes after OPT_MS');
});

test('OK steps through the modes the zone supports; one with a single mode has none to step to', () => {
  const s = house(), c = createClimate({ states: s, cfg: CFG });
  assert.equal(c.nextMode('climate.lounge'), 'off');
  assert.equal(c.view({ id: 'climate.lounge', name: 'L' }).mode, 'off');
  assert.equal(c.view({ id: 'climate.lounge', name: 'L' }).line, 'Off');
  assert.equal(c.nextMode('climate.lounge'), 'heat');
  assert.equal(c.nextMode('climate.ac'), 'heat');
  assert.equal(c.nextMode('climate.ac'), 'auto');
  s.set('climate.fan', zone('heat', { hvac_modes: ['heat'] }));
  assert.equal(c.nextMode('climate.fan'), null);
  assert.equal(c.nextMode('climate.nowhere'), null);
});

test('the HA provider: climate.set_temperature and climate.set_hvac_mode on the zone', async () => {
  const sink = recorder(), p = haProvider(sink);
  await p.climate.temperature('climate.lounge', 20.5);
  await p.climate.mode('climate.lounge', 'off');
  assert.deepEqual(sink.calls, [
    { via: 'ha', service: 'climate.set_temperature', data: { temperature: 20.5 }, target: { entity_id: 'climate.lounge' } },
    { via: 'ha', service: 'climate.set_hvac_mode', data: { hvac_mode: 'off' }, target: { entity_id: 'climate.lounge' } }
  ]);
});
