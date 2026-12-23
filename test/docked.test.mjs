// npm test     The docked screen (src/ui/docked.js, firmware v18): when the remote goes there, the weather line, and
// what the screen shows (clock / date / weather, or now playing). Made-up states; the drawing helpers are fakes that
// record their arguments.
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.NEEO_CONFIG = new URL('../config.example.yaml', import.meta.url).pathname; // config.js loads at import
const { dockDue, weatherLine, dockedScreen, DOCK_IDLE } = await import('../src/ui/docked.js');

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
});

function screen(np = {}, tv = {}) {
  const texts = [], pics = [];
  const k = {
    P: 16, T: () => ({ ink0: '#fff', ink1: '#ccc', ink2: '#999', surface: '#111' }), TA: (x) => `TA(${x})`, GO: (x, d) => `GO(${x},${d ?? 1})`,
    nt: (x, y, w, h, s) => { texts.push(s); return `nt:${s}`; }, tx: (x, y, w, h, s) => { texts.push(s); return `tx:${s}`; },
    ib: (x, y, w, h, ops, click) => { pics.push({ ops, click }); return 'ib'; }, hf: (f) => f, foot: (s) => { texts.push(s); return 'foot'; },
    withNative: () => true, npState: () => np, tvNow: () => tv, VOLKEYS: {}
  };
  const { screen: sc } = dockedScreen(k);
  sc.live(new Date('2026-12-23T21:07:00Z'));
  return { sc, texts, pics };
}

test('docked: the clock and date by default; now playing with its cover when music plays; the Apple TV when it plays', () => {
  const a = screen();
  assert.ok(a.texts.some((t) => /^\d\d:\d\d$/.test(t)), a.texts.join('|'));
  assert.ok(a.texts.some((t) => /December/.test(t)) && a.pics.length === 0);
  assert.equal(a.sc.stops[0].ok, 'GO(zhome,-1)');
  const m = screen({ playing: true, title: 'Made-Up Song', artist: 'Someone', album: 'An Album', art: '/img/x/cover.png' });
  assert.ok(m.texts.includes('Made-Up Song') && m.texts.includes('Someone · An Album'));
  assert.equal(m.pics.length, 1); assert.equal(m.pics[0].ops[1].u, '/img/x/cover.png'); assert.equal(m.pics[0].click, 'GO(znp,1)');
  const v = screen({ playing: true, title: 'TV sound', tv: true }, { on: true, title: 'A Made-Up Film', app: 'Films', art: '/img/y.png' });
  assert.ok(v.texts.includes('A Made-Up Film') && v.texts.includes('Films') && !v.texts.includes('TV sound'));
  const p = screen({ playing: false, title: 'Paused Song' });
  assert.ok(!p.texts.includes('Paused Song'), 'paused music: the clock');
});
