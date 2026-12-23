// npm test     The docked screen (src/ui/docked.js, firmware v18): when the remote goes there, the weather line, and
// what the screen shows (clock / date / weather, or now playing). Made-up states; the drawing helpers are fakes that
// record their arguments.
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.NEEO_CONFIG = new URL('../config.example.yaml', import.meta.url).pathname; // config.js loads at import
const { dockDue, weatherLine, weatherNow, dockedScreen, DOCK_IDLE, q565 } = await import('../src/ui/docked.js');

test('docked: two dock-like gaps (25..45 s) and 90 s untouched; never over the doorbell, a jump, or there already', () => {
  const base = { on: true, cur: 'home', idle: DOCK_IDLE, gaps: [31_000, 30_500], door: false, busy: false };
  assert.equal(dockDue(base), true);
  assert.equal(dockDue({ ...base, idle: DOCK_IDLE - 1 }), false);
  assert.equal(dockDue({ ...base, gaps: [31_000] }), false);
  assert.equal(dockDue({ ...base, gaps: [2_000, 31_000] }), false, 'a quick poll: in use');
  assert.equal(dockDue({ ...base, gaps: [31_000, 60_000] }), false, 'asleep off the dock');
  for (const k of [{ cur: 'dock' }, { cur: 'door' }, { door: true }, { busy: true }, { on: false }]) assert.equal(dockDue({ ...base, ...k }), false, JSON.stringify(k));
});

test('docked: the weather from the first usable weather.* entity', () => {
  const st = new Map([['sensor.x', { state: '3' }], ['weather.down', { state: 'unavailable' }], ['weather.home', { state: 'partlycloudy', attributes: { temperature: 6.6, temperature_unit: '°C' } }]]);
  assert.equal(weatherLine(st), '7°, partly cloudy');
  assert.equal(weatherLine(new Map([['weather.a', { state: 'rainy', attributes: {} }]])), 'rainy');
  assert.equal(weatherLine(null), '');
  assert.deepEqual(weatherNow(st), { cond: 'partlycloudy', temp: '7°', word: 'Partly cloudy' });
  assert.deepEqual(weatherNow(new Map([['weather.a', { state: 'clear-night', attributes: { temperature: -0.4 } }]])), { cond: 'clear-night', temp: '0°', word: 'Clear' });
  assert.equal(weatherNow(null), null);
  assert.equal(q565('#304458'), '#304058');
});

function screen(np = {}, tv = {}, cfg) {
  const texts = [], pics = [];
  const k = {
    P: 16, T: () => ({ name: 'night', ink0: '#fff', ink1: '#ccc', ink2: '#999', surface: '#111', gradTop: '#081010', amber: '#f4b860' }), TA: (x) => `TA(${x})`, GO: (x, d) => `GO(${x},${d ?? 1})`,
    nt: (x, y, w, h, s) => { texts.push(s); return `nt:${s}`; }, tx: (x, y, w, h, s) => { texts.push(s); return `tx:${s}`; },
    ib: (x, y, w, h, ops, click, o) => { pics.push({ x, y, w, h, ops, click, o }); return `ib:${pics.length}`; }, hf: (f) => f, mix: (a) => a,
    withNative: () => true, npState: () => np, tvNow: () => tv, VOLKEYS: {}, cfg
  };
  const d = dockedScreen(k);
  d.screen.live(new Date('2026-12-23T21:07:00Z'));
  return { sc: d.screen, ahead: d.ahead, texts, pics };
}
const words = (pic) => pic.ops.filter((o) => o.o === 't').map((o) => o.s).join('');

test('docked: a bare screen (no header, no stops: no focus frame); OK and CH go Home', () => {
  const a = screen();
  assert.equal(a.sc.bare, true);
  assert.equal(a.sc.stops, undefined);
  for (const key of ['OK', 'CHUP', 'CHDOWN']) assert.equal(a.sc.keys[key].p, 'GO(zhome,-1)');
});

test('docked: the clock a large picture (page drawn in, flat), the date native; now playing with its cover; the Apple TV', () => {
  const a = screen();
  const clock = a.pics.find((p) => /^\d\d:\d\d$/.test(words(p)));
  assert.ok(clock, a.pics.map(words).join('|'));
  assert.equal(words(clock), '21:07');
  assert.ok(clock.ops.some((o) => o.o === 't' && o.z >= 140), 'large');
  assert.equal(clock.o.page, true); assert.equal(clock.ops[0].c, '#081010');
  assert.ok(a.texts.some((t) => /December/.test(t)));
  assert.ok(!a.texts.includes('OK: Home'), 'no foot');
  // the next minute's picture, sent ahead
  assert.equal(words(a.pics.at(-1)), '21:07'); a.ahead(new Date('2026-12-23T21:07:00Z')); assert.equal(words(a.pics.at(-1)), '21:08');
  const h12 = screen({}, {}, { clock: '12h' });
  assert.equal(words(h12.pics[0]), '9:07pm');
  const m = screen({ playing: true, title: 'Made-Up Song', artist: 'Someone', album: 'An Album', art: '/img/x/cover.png' });
  assert.ok(m.texts.includes('Made-Up Song') && m.texts.includes('Someone') && m.texts.includes('An Album'));
  const cover = m.pics.find((p) => p.ops.some((o) => o.o === 'im'));
  assert.equal(cover.ops[1].u, '/img/x/cover.png'); assert.equal(cover.click, 'GO(znp,1)'); assert.equal(cover.w, 384);
  assert.equal(words(m.pics.find((p) => p !== cover)), '21:07', 'the time small above');
  const v = screen({ playing: true, title: 'TV sound', tv: true }, { on: true, title: 'A Made-Up Film', app: 'Films', art: '/img/y.png' });
  assert.ok(v.texts.includes('A Made-Up Film') && v.texts.includes('Films') && !v.texts.includes('TV sound'));
  const p = screen({ playing: false, title: 'Paused Song' });
  assert.ok(!p.texts.includes('Paused Song'), 'paused music: the clock');
});
