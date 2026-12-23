// npm test     The remote as a device in Home Assistant (src/hasensors.js), with a fake MQTT client and a fake clock:
// no broker, no network. Discovery (retained, stable ids, availability), states on change and rate-limited, picked up
// not retained, the device id from the serial (the old entities removed), reconnect backoff, off without the login,
// the feed's awake / docked / wake rules, the backlight from a log upload, and v18's fields appearing when they come.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRemoteSensors, createRemoteFeed, createEventSink, startHaSensors, haSensorsStatus, haSensorsFailed, lastBrightness, serialId, firmwareText, ENTITIES, AWAKE_GAP_MS } from '../src/hasensors.js';

/** A fake mqtt.js client: records publishes; the test fires connect / close. */
function fakeBroker() {
  const clients = [];
  const connect = (opts) => {
    const c = Object.assign(new EventEmitter(), { opts, options: { reconnectPeriod: opts.reconnectPeriod }, sent: [], ended: false,
      publish(topic, payload, o, cb) { this.sent.push({ topic, payload: String(payload), retain: !!o?.retain }); cb?.(); },
      subs: [], subscribe(t) { this.subs.push(t); }, unsubscribe(t) { this.subs = this.subs.filter((x) => x !== t); },
      end() { this.ended = true; } });
    clients.push(c);
    return c;
  };
  return { connect, clients };
}
/** A clock and timers the test moves by hand. */
function fakeTime(t0 = Date.parse('2026-12-23T12:00:00Z')) {
  let t = t0;
  const timers = new Set();
  return {
    now: () => t,
    setTimer: (f, ms) => { const x = { f, at: t + ms }; timers.add(x); return x; },
    clearTimer: (x) => timers.delete(x),
    advance(ms) { const end = t + ms; for (;;) { const due = [...timers].filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0]; if (!due) break; timers.delete(due); t = Math.max(t, due.at); due.f(); } t = end; }
  };
}
const last = (c, topic) => c.sent.filter((m) => m.topic === topic).at(-1);

test('on connect: bridge online, retained discovery for the base entities with stable ids, then the states', () => {
  const b = fakeBroker(), clk = fakeTime();
  const s = createRemoteSensors({ connect: b.connect, now: clk.now, setTimer: clk.setTimer, clearTimer: clk.clearTimer }).start();
  const c = b.clients[0];
  assert.deepEqual(c.opts.will, { topic: 'neeo/remote/bridge', payload: 'offline', retain: true, qos: 0 });
  assert.equal(c.opts.queueQoSZero, false, 'nothing is queued while the broker is away');
  s.feed({ awake: true, screen: 'Home', last_seen: clk.now(), firmware: 'v16 (0.54.16)' });
  assert.equal(c.sent.length, 0, 'nothing before the broker answers');
  c.emit('connect');
  assert.deepEqual(c.sent[0], { topic: 'neeo/remote/bridge', payload: 'online', retain: true });
  const configs = c.sent.filter((m) => m.topic.endsWith('/config'));
  const base = Object.keys(ENTITIES).filter((k) => !ENTITIES[k].later);
  assert.deepEqual(configs.map((m) => m.topic).sort(), base.map((k) => `homeassistant/${ENTITIES[k].c}/neeo_remote/${k}/config`).sort());
  assert.ok(configs.every((m) => m.retain));
  const screen = JSON.parse(last(c, 'homeassistant/sensor/neeo_remote/screen/config').payload);
  assert.equal(screen.unique_id, 'neeo_remote_screen');
  assert.equal(screen.default_entity_id, 'sensor.neeo_remote_screen');
  assert.deepEqual(screen.availability, [{ topic: 'neeo/remote/bridge' }, { topic: 'neeo/remote/availability' }]);
  assert.equal(screen.availability_mode, 'all');
  assert.deepEqual(screen.device, { identifiers: ['neeo_remote'], name: 'NEEO Remote', manufacturer: 'NEEO', model: 'Remote (TR2)', sw_version: 'v16 (0.54.16)' });
  const seen = JSON.parse(last(c, 'homeassistant/sensor/neeo_remote/last_seen/config').payload);
  assert.equal(seen.device_class, 'timestamp');
  assert.deepEqual(seen.availability, [{ topic: 'neeo/remote/bridge' }], 'last seen stays readable while the remote sleeps');
  assert.equal(JSON.parse(last(c, 'homeassistant/binary_sensor/neeo_remote/picked_up/config').payload).off_delay, 30);
  assert.deepEqual(last(c, 'neeo/remote/awake'), { topic: 'neeo/remote/awake', payload: 'ON', retain: true });
  assert.equal(last(c, 'neeo/remote/availability').payload, 'online');
  assert.equal(last(c, 'neeo/remote/screen').payload, 'Home');
  assert.equal(last(c, 'neeo/remote/last_seen').payload, '2026-12-23T12:00:00.000Z');
});

test('on change only, at most a round a second, last seen once a minute; picked up is not retained', () => {
  const b = fakeBroker(), clk = fakeTime();
  const s = createRemoteSensors({ connect: b.connect, now: clk.now, setTimer: clk.setTimer, clearTimer: clk.clearTimer }).start();
  const c = b.clients[0];
  c.emit('connect');
  s.feed({ awake: true, last_seen: clk.now(), screen: 'Home' });
  clk.advance(1000);
  const n = c.sent.length;
  s.feed({ awake: true, screen: 'Home' }); clk.advance(1000);
  assert.equal(c.sent.length, n, 'the same values: nothing sent');
  for (let i = 0; i < 5; i++) { s.feed({ screen: `S${i}` }); clk.advance(200); }
  clk.advance(1000);
  const screens = c.sent.filter((m) => m.topic === 'neeo/remote/screen').map((m) => m.payload);
  assert.ok(screens.length <= 3, `rate-limited (${screens})`);
  assert.equal(screens.at(-1), 'S4', 'the last value always goes');
  const seen0 = c.sent.filter((m) => m.topic === 'neeo/remote/last_seen').length;
  for (let i = 0; i < 30; i++) { s.feed({ last_seen: clk.now() }); clk.advance(1000); }
  assert.equal(c.sent.filter((m) => m.topic === 'neeo/remote/last_seen').length, seen0, 'last seen: not again within a minute');
  clk.advance(31_000);
  assert.equal(c.sent.filter((m) => m.topic === 'neeo/remote/last_seen').length, seen0 + 1, '...then the newest one');
  s.feed({ picked_up: true }); clk.advance(1000);
  assert.deepEqual(last(c, 'neeo/remote/picked_up'), { topic: 'neeo/remote/picked_up', payload: 'ON', retain: false });
  s.feed({ awake: false }); clk.advance(1000);
  assert.equal(last(c, 'neeo/remote/availability').payload, 'offline');
  assert.equal(last(c, 'neeo/remote/awake').payload, 'OFF');
});

test('v18 fields: their entities appear when a value first comes; a new firmware re-announces with its version', () => {
  const b = fakeBroker(), clk = fakeTime();
  const s = createRemoteSensors({ connect: b.connect, now: clk.now, setTimer: clk.setTimer, clearTimer: clk.clearTimer }).start();
  const c = b.clients[0];
  c.emit('connect');
  assert.equal(c.sent.some((m) => /battery/.test(m.topic)), false);
  s.feed({ battery: 87, charging: true, rssi: -61, light_1: 12, light_2: 40, backlight: 70 }); clk.advance(1000);
  const bat = JSON.parse(last(c, 'homeassistant/sensor/neeo_remote/battery/config').payload);
  assert.deepEqual([bat.device_class, bat.unit_of_measurement, bat.state_class], ['battery', '%', 'measurement']);
  assert.equal(JSON.parse(last(c, 'homeassistant/binary_sensor/neeo_remote/charging/config').payload).device_class, 'battery_charging');
  assert.equal(JSON.parse(last(c, 'homeassistant/sensor/neeo_remote/rssi/config').payload).unit_of_measurement, 'dBm');
  assert.deepEqual(['battery', 'charging', 'rssi', 'light_1', 'light_2', 'backlight'].map((k) => last(c, `neeo/remote/${k}`).payload), ['87', 'ON', '-61', '12', '40', '70']);
  s.feed({ firmware: 'v18 (0.54.18)' }); clk.advance(1000);
  assert.equal(JSON.parse(last(c, 'homeassistant/sensor/neeo_remote/firmware/config').payload).device.sw_version, 'v18 (0.54.18)');
  assert.equal(last(c, 'neeo/remote/firmware').payload, 'v18 (0.54.18)');
});

test('the serial gives the device id; the fixed id\'s entities are removed; reconnect: backoff, everything again', () => {
  const b = fakeBroker(), clk = fakeTime();
  const s = createRemoteSensors({ connect: b.connect, prefix: 'house/neeo', discoveryPrefix: 'ha', now: clk.now, setTimer: clk.setTimer, clearTimer: clk.clearTimer }).start();
  const c = b.clients[0];
  c.emit('connect');
  s.feed({ awake: true }); clk.advance(1000);
  const id = serialId('ABC123');
  assert.match(id, /^[0-9a-f]{10}$/);
  assert.notEqual(id, 'ABC123');
  assert.equal(s.setId(id), true);
  assert.equal(s.setId(id), false);
  clk.advance(1000);
  assert.equal(last(c, 'ha/binary_sensor/neeo_remote/awake/config').payload, '', 'the old entity removed');
  const cfg = JSON.parse(last(c, `ha/binary_sensor/neeo_${id}/awake/config`).payload);
  assert.equal(cfg.unique_id, `neeo_${id}_awake`);
  assert.equal(cfg.state_topic, 'house/neeo/remote/awake');
  // the broker goes away: the reconnect wait doubles (5 s, 10 s ... 5 min); back: 5 s, and every state again
  c.emit('close'); assert.equal(c.options.reconnectPeriod, 10_000);
  c.emit('close'); c.emit('close'); assert.equal(c.options.reconnectPeriod, 40_000);
  for (let i = 0; i < 10; i++) c.emit('close');
  assert.equal(c.options.reconnectPeriod, 300_000);
  s.feed({ screen: 'Lights' }); clk.advance(5000);
  const before = c.sent.length;
  c.emit('connect');
  assert.equal(c.options.reconnectPeriod, 5000);
  assert.ok(c.sent.slice(before).some((m) => m.topic === 'house/neeo/remote/awake' && m.payload === 'ON'));
  assert.ok(c.sent.slice(before).some((m) => m.topic === 'house/neeo/remote/screen' && m.payload === 'Lights'));
  s.stop();
  assert.equal(last(c, 'house/neeo/remote/bridge').payload, 'offline');
  assert.equal(c.ended, true);
});

test('the feed: awake while polls come, picked up after a gap, docked when polls come fast and nobody touches it', () => {
  let t = Date.parse('2026-12-23T12:00:00Z');
  const fed = [], ids = [];
  const st = { screen: 'home', dockAwake: true, fwDocked: false, firmware: 'v16 (0.54.16)' };
  const f = createRemoteFeed({ now: () => t });
  const out = () => Object.assign({}, ...fed);
  f.poll(); f.action('zzpoke');
  assert.equal(fed.length, 0, 'not attached: only noted');
  f.attach({ feed: (v) => fed.push(v) }, (id) => ids.push(id), () => st);
  assert.deepEqual([out().awake, out().screen, out().firmware, out().docked], [true, 'Home', 'v16 (0.54.16)', false]);
  f.action('zzlt.su.1'); f.action('zzon.lights.1');
  assert.equal(out().last_action, 'zzlt.su.1', 'a screen report is not an action...');
  assert.equal(out().last_key, t, '...but it is a key');
  // on the dock: a poll a second, untouched for 2 minutes
  for (let i = 0; i < 125; i++) { t += 1000; f.poll(); }
  f.tick();
  assert.equal(out().docked, true);
  // lifted and away: no polls for a minute, asleep
  t += AWAKE_GAP_MS + 1; f.tick();
  assert.deepEqual([out().awake, out().docked], [false, false]);
  st.dockAwake = false; f.tick();
  assert.equal(out().docked, null, 'asleep with dock-awake off: nobody knows');
  st.dockMode = 'sleep'; f.tick();
  assert.equal(out().dock_mode, 'sleep', 'the dock mode (Settings > Dock) goes to Home Assistant');
  fed.length = 0; f.poll();
  assert.equal(out().picked_up, true, 'a poll after the gap: picked up');
  assert.equal(out().awake, true);
  f.boot('SERIAL1'); assert.deepEqual(ids, [serialId('SERIAL1')]);
  f.values({ battery: 50 }); assert.equal(out().battery, 50);
  f.values({ docked: false }); f.tick(); assert.equal(out().docked, false, 'v18 says so: no inference');
  // nothing the feed is given can throw into the remote's request
  const bad = createRemoteFeed({ now: () => t });
  bad.attach({ feed: () => { throw new Error('broken'); } }, null, () => { throw new Error('broken'); });
  assert.doesNotThrow(() => { bad.poll(); bad.action('zzok'); bad.brightness(5); bad.tick(); });
});

test('the backlight from a log upload, and the firmware text', () => {
  assert.equal(lastBrightness('SetBrightness: Setting Brightness from 85 to 77 in 400 ms\nx\nSetBrightness: Setting Brightness from 77 to 70 in 350 ms'), 70);
  assert.equal(lastBrightness('nothing here'), null);
  assert.equal(firmwareText('v16', '0.54.16'), 'v16 (0.54.16)');
  assert.equal(firmwareText(null, '0.53.8'), '0.53.8');
  assert.equal(firmwareText(null, null), null);
});

test('off without the login, when switched off, and on the dev box unless asked; on with a fake broker', async () => {
  const logs = [], log = (l) => logs.push(l), cfg = { enabled: true, prefix: 'neeo', discoveryPrefix: 'homeassistant' };
  const b = fakeBroker(), mqttConnect = (url, opts) => Object.assign(b.connect(opts), { url, login: [opts.username, opts.password] });
  const feed = createRemoteFeed();
  assert.equal(await startHaSensors({ cfg, env: { NODE_ENV: 'production' }, log, feed, mqttConnect }), null);
  assert.match(logs.at(-1), /no broker: set MQTT_HOST/);
  assert.equal(await startHaSensors({ cfg: { ...cfg, enabled: false }, env: { NODE_ENV: 'production', Z2M_USERNAME: 'u', Z2M_PASSWORD: 'p' }, log, feed, mqttConnect }), null);
  assert.equal(await startHaSensors({ cfg, env: { Z2M_USERNAME: 'u', Z2M_PASSWORD: 'p' }, log, feed, mqttConnect }), null);
  assert.match(logs.at(-1), /set MQTT_HOST to the broker/);
  assert.equal(await startHaSensors({ cfg, env: { NODE_ENV: 'production', NEEO_HA_SENSORS: '0', Z2M_USERNAME: 'u', Z2M_PASSWORD: 'p' }, log, feed, mqttConnect }), null);
  assert.equal(b.clients.length, 0, 'no connection was tried');
  const pub = await startHaSensors({ cfg, env: { NEEO_HA_SENSORS: '1', Z2M_USERNAME: 'u', Z2M_PASSWORD: 'pw-example-31415', MQTT_HOST: 'broker.example', MQTT_PORT: '1884' }, log, feed, mqttConnect, state: () => ({ screen: 'np' }) });
  assert.ok(pub);
  assert.equal(b.clients[0].url, 'mqtt://broker.example:1884');
  assert.deepEqual(b.clients[0].login, ['u', 'pw-example-31415']);
  b.clients[0].emit('connect'); b.clients[0].emit('error', new Error('Connection refused: Not authorized'));
  assert.ok(logs.every((l) => !l.includes('pw-example-31415')), 'the password is never logged');
  assert.ok(b.clients[0].sent.every((m) => !m.payload.includes('pw-example-31415')), 'nor published');
  pub.stop();
});

test('MQTT: MQTT_USERNAME / MQTT_PASSWORD, Z2M_* as the fallback, anonymous allowed, MQTT_HOST required, on by itself with a host (round 1, item 6)', async () => {
  const logs = [], log = (l) => logs.push(l), cfg = { enabled: true, prefix: 'neeo', discoveryPrefix: 'homeassistant' };
  const b = fakeBroker(), mqttConnect = (url, opts) => Object.assign(b.connect(opts), { url, login: [opts.username, opts.password] });
  const run = (env) => startHaSensors({ cfg, env, log, feed: createRemoteFeed(), mqttConnect });
  // no host: off, whatever else is set, with no default address
  assert.equal(await run({ NODE_ENV: 'production', Z2M_USERNAME: 'u', Z2M_PASSWORD: 'p' }), null);
  assert.equal(await run({ NEEO_HA_SENSORS: '1', MQTT_USERNAME: 'u', MQTT_PASSWORD: 'p' }), null);
  assert.match(logs.at(-1), /MQTT_HOST/);
  assert.equal(b.clients.length, 0);
  // a host on a plain machine switches it on; the MQTT_* login beats Z2M_*
  let p = await run({ MQTT_HOST: 'broker.example', MQTT_USERNAME: 'm', MQTT_PASSWORD: 'mp', Z2M_USERNAME: 'z', Z2M_PASSWORD: 'zp' });
  assert.ok(p); assert.deepEqual(b.clients[0].login, ['m', 'mp']); p.stop();
  p = await run({ NODE_ENV: 'production', MQTT_HOST: 'broker.example', Z2M_USERNAME: 'z', Z2M_PASSWORD: 'zp' });
  assert.deepEqual(b.clients[1].login, ['z', 'zp']); p.stop();
  // an anonymous broker
  p = await run({ MQTT_HOST: 'broker.example' });
  assert.ok(p); assert.deepEqual(b.clients[2].login, [undefined, undefined]); p.stop();
  // half a login is refused, NEEO_HA_SENSORS=0 wins over a host
  assert.equal(await run({ MQTT_HOST: 'broker.example', MQTT_USERNAME: 'only' }), null);
  assert.match(logs.at(-1), /half there/);
  assert.equal(await run({ MQTT_HOST: 'broker.example', NEEO_HA_SENSORS: '0' }), null);
  assert.equal(haSensorsStatus().on, false);
});

test('MQTT status: publishing is not connected until the broker answers; its last error is kept; a failed start says so (round 2, item 6)', async () => {
  const b = fakeBroker(), logs = [];
  const p = await startHaSensors({ cfg: { enabled: true, prefix: 'neeo', discoveryPrefix: 'homeassistant' }, env: { MQTT_HOST: 'broker.example' }, log: (l) => logs.push(l), feed: createRemoteFeed(), mqttConnect: (u, o) => b.connect(o) });
  assert.equal(haSensorsStatus().on, true);
  assert.equal(haSensorsStatus().connected, false, 'not connected yet');
  b.clients.at(-1).emit('error', new Error('Connection refused: Not authorized'));
  assert.match(haSensorsStatus().error, /Not authorized/);
  b.clients.at(-1).emit('connect');
  assert.equal(haSensorsStatus().connected, true);
  assert.equal(haSensorsStatus().error, null);
  p.stop();
  haSensorsFailed('Cannot find package mqtt');
  assert.deepEqual([haSensorsStatus().on, haSensorsStatus().why], [false, 'did not start: Cannot find package mqtt']);
});

test('events: one retained device trigger per name on the NEEO Remote device; a press is not retained; dropped names removed', () => {
  const b = fakeBroker(), clk = fakeTime(), logs = [];
  const s = createRemoteSensors({ connect: b.connect, events: ['film_night', 'bell', 'Bad Name'], now: clk.now, setTimer: clk.setTimer, clearTimer: clk.clearTimer, log: (l) => logs.push(l) }).start();
  const c = b.clients[0];
  assert.equal(s.fire('bell'), false, 'not before the broker answers');
  c.emit('connect');
  assert.deepEqual(c.subs, ['homeassistant/device_automation/neeo_remote/+/config']);
  const trig = c.sent.filter((m) => m.topic.includes('/device_automation/'));
  assert.deepEqual(trig.map((m) => m.topic).sort(), ['homeassistant/device_automation/neeo_remote/bell/config', 'homeassistant/device_automation/neeo_remote/film_night/config']);
  assert.ok(trig.every((m) => m.retain));
  const cfg = JSON.parse(last(c, 'homeassistant/device_automation/neeo_remote/film_night/config').payload);
  assert.deepEqual({ ...cfg, device: undefined }, { automation_type: 'trigger', type: 'button_short_press', subtype: 'film_night', topic: 'neeo/remote/event/film_night', payload: 'press', device: undefined });
  assert.equal(cfg.device.name, 'NEEO Remote'); assert.deepEqual(cfg.device.identifiers, ['neeo_remote']);
  // a press
  assert.equal(s.fire('film_night'), true);
  assert.deepEqual(c.sent.at(-1), { topic: 'neeo/remote/event/film_night', payload: 'press', retain: false });
  assert.equal(s.fire('../x'), false);
  // the config changes: bell goes, a new one comes
  s.setEvents(['film_night', 'lights_out']); clk.advance(2000);
  assert.equal(last(c, 'homeassistant/device_automation/neeo_remote/bell/config').payload, '');
  assert.ok(last(c, 'homeassistant/device_automation/neeo_remote/lights_out/config').payload.includes('"subtype":"lights_out"'));
  // a trigger left retained by an older config is removed when the broker hands it back; the current ones stay
  const n = c.sent.length;
  c.emit('message', 'homeassistant/device_automation/neeo_remote/old_one/config', Buffer.from('{"x":1}'));
  c.emit('message', 'homeassistant/device_automation/neeo_remote/film_night/config', Buffer.from('{"x":1}'));
  c.emit('message', 'homeassistant/device_automation/neeo_remote/gone/config', Buffer.from(''));
  assert.deepEqual(c.sent.slice(n), [{ topic: 'homeassistant/device_automation/neeo_remote/old_one/config', payload: '', retain: true }]);
  // the device's id changes: the triggers move with it
  s.setId('abc123'); clk.advance(2000);
  assert.equal(last(c, 'homeassistant/device_automation/neeo_remote/film_night/config').payload, '');
  assert.ok(last(c, 'homeassistant/device_automation/neeo_abc123/film_night/config').payload.length > 0);
  assert.deepEqual(c.subs, ['homeassistant/device_automation/neeo_abc123/+/config']);
  c.emit('close');
  assert.equal(s.fire('film_night'), false, 'broker away: not sent');
});

test('events: the sink logs once that a press went nowhere while MQTT is off, then each press it sends or cannot', () => {
  const logs = [], sink = createEventSink({ log: (l) => logs.push(l) });
  assert.equal(sink.fire('a'), false); assert.equal(sink.fire('b'), false);
  assert.equal(logs.length, 1); assert.match(logs[0], /event a went nowhere: MQTT is off/);
  let up = true;
  sink.attach({ fire: () => up });
  assert.equal(sink.fire('c'), true); up = false; assert.equal(sink.fire('c'), false);
  assert.match(logs[1], /event c pressed/); assert.match(logs[2], /not connected/);
  sink.attach({ fire: () => { throw new Error('boom'); } });
  assert.equal(sink.fire('d'), false, 'never throws');
});

test('23 Dec: the remote\'s problems (src/alerts.js) as a Problem binary sensor and its detail', () => {
  const sent = [], out = () => Object.assign({}, ...sent);
  const feed = createRemoteFeed();
  feed.problems([{ title: 'stopped polling', text: '5 keys in 21 s' }]);
  feed.attach({ feed: (v) => sent.push(v) }, null, () => ({}));
  assert.deepEqual([out().problem, out().problem_detail], [true, 'stopped polling: 5 keys in 21 s'], 'raised before the broker: sent on attach');
  feed.problems([]);
  assert.deepEqual([out().problem, out().problem_detail], [false, null]);
  assert.equal(ENTITIES.problem.c, 'binary_sensor');
  assert.equal(ENTITIES.problem.dc, 'problem');
});
