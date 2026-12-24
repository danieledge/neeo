// node --test test/     24 Dec: firmware upgrades that start when they should. (1) The docked screen's own refresh is
// not "the remote in use" (src/fwbusy.js), so an install on the stand starts; a key, a live camera or a user-driven
// screen still holds it. (2) The file check is done before the boot (src/fwservable.js), so the first boot after
// fw-boot installs; a check still under way at the boot is waited for, briefly. (3) Status's step (fwauto.js fwStep).
import test from 'node:test';
import assert from 'node:assert/strict';
import { heavyIsUse, createUseTracker, USE_MS } from '../src/fwbusy.js';
import { createServable, CHECKING } from '../src/fwservable.js';
import { createFwAuto, fwStep, BOOT_ARM, FAIL_HOLD } from '../src/fwauto.js';

const S = 1000, M = 60 * S, IP = '10.0.0.5', SER = 'made-up-serial', T0 = 1_000_000_000;

test('busy: the docked screen\'s minute refresh (layout, clock picture, camera still) is not use', () => {
  const u = createUseTracker();
  let t = T0; const lastUser = T0;
  u.heavy(t, { cur: 'home', lastUser });                         // the last key's pictures
  assert.equal(u.useAt(), T0);
  t += 90 * S; u.heavy(t, { layout: true, cur: 'dock', lastUser }); // the push to the docked screen, untouched 90 s
  for (let i = 0; i < 10; i++) { t += M; u.heavy(t, { cur: 'dock', lastUser }); } // a clock picture every minute
  assert.equal(u.heavyAt(), t, 'heavy traffic is still recorded');
  assert.equal(u.useAt(), T0, 'but none of it counts as use');
  assert.ok(t - u.useAt() >= USE_MS);
});

test('busy: a key, a live camera, a pick-up\'s screen and its pictures count as use', () => {
  const t = T0 + 10 * M;
  assert.equal(heavyIsUse({ t, cur: 'dock', lastUser: t - 5 * S }), true, 'a key 5 s ago, even on the docked screen');
  assert.equal(heavyIsUse({ t, cur: 'cam', lastUser: 0, live: true }), true, 'a live camera');
  assert.equal(heavyIsUse({ t, cur: 'home', layout: true, lastUser: 0 }), true, 'a screen loading (not the docked one)');
  assert.equal(heavyIsUse({ t, cur: 'home', lastUser: 0, useAt: t - 20 * S }), true, 'the pictures that layout fetches');
  assert.equal(heavyIsUse({ t, cur: 'home', lastUser: 0, useAt: t - 2 * M }), false, 'a lone picture long after any use');
  assert.equal(heavyIsUse({ t, cur: 'dock', layout: true, lastUser: 0 }), false, 'the docked screen\'s own layout');
});

test('busy: on the dock with the docked screen refreshing, the install starts; a real key holds it a minute', () => {
  let t = T0; const u = createUseTracker(); let lastUser = T0;
  const busy = (now) => (now - u.useAt() < USE_MS ? 'in use' : null);
  const a = createFwAuto({ now: () => t, busy, servable: () => null });
  a.started('0.54.19', IP, SER);
  u.heavy(t, { cur: 'home', lastUser });
  // asleep on the stand: a poll every 30 s, the docked clock picture every minute
  for (let s = 0; s < 4 * M; s += 30 * S) { t += 30 * S; a.poll(IP); if (s % M === 0) u.heavy(t, { cur: 'dock', lastUser }); }
  assert.equal(a.docked(), true);
  // before 24 Dec this was the uiHeavyAt of the last clock picture: busy for ever
  assert.ok(t - u.heavyAt() < USE_MS, 'a picture went less than a minute ago');
  assert.equal(a.tr2version('v20', '0.54.20', IP), '0.54.20', 'the install starts');
  // a remote in the hand: a key makes the next pictures count
  const b = createUseTracker(); lastUser = t; b.heavy(t, { cur: 'home', lastUser });
  assert.equal(t - b.useAt() < USE_MS, true, 'a key: busy');
});

test('servable: primed when a build is asked for, so the first boot after fw-boot installs (no "checking")', async () => {
  let t = T0, checks = 0; const lines = [];
  const sv = createServable({ check: async () => { checks++; }, now: () => t, log: (l) => lines.push(l) });
  let word = null;
  const a = createFwAuto({ now: () => t, servable: (b) => sv.get(b), bootWord: () => word });
  a.started('0.54.19', IP, SER);
  // fw-boot written (brain.js fwPrime runs within 5 s of it)
  word = { word: 'v20', at: t }; await sv.prime('v20', 'fw-boot written');
  assert.equal(checks, 1);
  assert.equal(sv.get('v20'), null, 'kept: can be served');
  // the remote turned off and on: probe, then the serial fetch
  t += 20 * S; a.probe(IP); t += 12 * S;
  assert.equal(a.bootStart('v20', '0.54.20', IP), true, 'the first boot installs');
  assert.ok(lines.some((l) => /v20 can be served/.test(l)), lines.join('\n'));
});

test('servable: lazy alone, the first boot was passed by (the 24 Dec failure); refreshed before the kept answer runs out', async () => {
  let t = T0, checks = 0;
  const sv = createServable({ check: async () => { checks++; }, now: () => t });
  assert.equal(sv.get('v20'), CHECKING, 'nothing primed: the boot would see "checking"');
  await new Promise((r) => setImmediate(r));
  assert.equal(sv.get('v20'), null);
  t += 8 * M + S; assert.equal(sv.get('v20'), null, 'old answer kept while it is checked again');
  await new Promise((r) => setImmediate(r));
  assert.equal(checks, 2, 'refreshed at 8 minutes');
  t += 9 * M; assert.equal(sv.get('v20'), null, 'the refreshed answer is still good after the first would have run out');
  assert.equal(sv.state('v20').ok, true);
  const bad = createServable({ check: async () => { throw new Error('crc mismatch'); } });
  await bad.prime('v99');
  assert.match(bad.get('v99'), /do not pass the checks \(crc mismatch\)/);
  assert.equal(sv.get('stock') === CHECKING && sv.state(null).build === 'stock', true, 'stock and null are one');
});

test('servable: at the boot a check still under way is waited for, at most the bound', async () => {
  let release; const slow = createServable({ check: () => new Promise((r) => { release = r; }) });
  const t0 = Date.now();
  const w = slow.wait('v20', 2000);
  setTimeout(() => release(), 50);
  assert.equal(await w, null, 'the answer came in time');
  assert.ok(Date.now() - t0 < 1500);
  const never = createServable({ check: () => new Promise(() => {}) });
  const t1 = Date.now();
  assert.equal(await never.wait('v20', 150), CHECKING, 'bounded: no answer, the boot goes on');
  const took = Date.now() - t1;
  assert.ok(took >= 140 && took < 1000, String(took));
});

test('status step: waiting, armed boot, checking, installing, done, failed, confirm, off', () => {
  const t = T0, base = { pending: 'v20', running: 'v19', possible: true, on: true, want: '0.54.20', state: { failed: [] }, check: { ok: true } };
  const w = fwStep({ ...base, waiting: 'waiting for the remote to sit on its dock' }, t);
  assert.equal(w.step, 'waiting'); assert.match(w.next, /on its stand, or turn it off and on \(hold POWER, choose Turn off, then press POWER to start it\)/);
  assert.match(w.next, /Now: waiting for the remote to sit on its dock/);
  assert.match(fwStep({ ...base, bootLeft: 25 * M }, t).text, /next boot installs it \(armed for 25 more minutes\)/);
  assert.equal(fwStep({ ...base, check: { ok: null, checking: true } }, t).step, 'checking');
  const i = fwStep({ ...base, state: { armed: true, armedBuild: 'v20' } }, t);
  assert.equal(i.step, 'installing'); assert.match(i.next, /Preparing firmware upgrade.*NEEO logo.*about 2 minutes/);
  assert.deepEqual(fwStep({ ...base, pending: null, running: 'v20', state: { done: { build: 'v20', at: t - M } } }, t), { step: 'done', text: 'Done: the remote runs v20.', next: null });
  const f = fwStep({ ...base, state: { failed: [{ v: '0.54.20', build: 'v20', why: 'the remote says "Giving up: Out of memory"', at: t - M }] } }, t);
  assert.equal(f.step, 'failed'); assert.match(f.text, /Out of memory/); assert.match(f.next, /Press Install v20 to try again/);
  assert.equal(fwStep({ ...base, bootLeft: M, state: f.step && { failed: [{ v: '0.54.20', why: 'x', at: t - M }] } }, t).step, 'waiting', 'pressed Install again: waiting for the boot');
  assert.equal(fwStep({ ...base, state: { failed: [{ v: '0.54.20', why: 'x', at: t - FAIL_HOLD - 1 }] } }, t).step, 'waiting', 'an old failure');
  assert.equal(fwStep({ ...base, check: { ok: false, why: 'its firmware files do not pass the checks (x)' } }, t).step, 'failed');
  assert.equal(fwStep({ ...base, confirm: 'v20' }, t).step, 'confirm');
  assert.equal(fwStep({ ...base, on: false }, t).step, 'off');
  assert.equal(fwStep({ ...base, possible: false }, t).step, 'manual');
  assert.equal(fwStep({ ...base, pending: null, state: {} }, t).step, 'none');
});

test('fwauto.bootArmed: the minutes left while fw-boot names the build and is not used', () => {
  let t = T0, word = null;
  const a = createFwAuto({ now: () => t, bootWord: () => word });
  assert.equal(a.bootArmed('v20'), 0);
  word = { word: 'v20', at: t }; t += 5 * M;
  assert.equal(a.bootArmed('v20'), BOOT_ARM - 5 * M);
  assert.equal(a.bootArmed('v19'), 0, 'another build');
  t += BOOT_ARM; assert.equal(a.bootArmed('v20'), 0, 'too old');
});
