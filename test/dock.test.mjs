// npm test     Firmware v18's docked screen, the server side (src/dock.js): the appConfig attributes for each setting,
// the night (also across midnight), and what is sent to builds before v18 (nothing).
import test from 'node:test';
import assert from 'node:assert/strict';
import { dockAttrs, withDockAttrs, inNight, dockScreenOn, watchDock, dockHeld, dockHold, dockCfgNow } from '../src/dock.js';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const CFG = { enabled: true, brightness: 'follow_room', min: 15, max: 70, level: 40, night_off: true, night_start: '23:00', night_end: '06:30' };
const at = (hm) => new Date(`2026-12-23T${hm}:00Z`);

test('dock: nothing before v18; disabled = stock (LCD off on the dock, dockMax empty)', () => {
  assert.equal(dockAttrs(CFG, 17), null);
  assert.equal(dockAttrs(null, 0), null);
  assert.deepEqual(dockAttrs(null, 18), { dockLcdOff: '1', dockMin: '', dockMax: '' });
  assert.deepEqual(dockAttrs({ ...CFG, enabled: false }, 18), { dockLcdOff: '1', dockMin: '', dockMax: '' });
  assert.equal(dockScreenOn(CFG, 17), false); assert.equal(dockScreenOn(CFG, 18), true); assert.equal(dockScreenOn({ ...CFG, enabled: false }, 19), false);
});

test('dock: follow the room between min and max, or a fixed level; dark at night (also across midnight)', () => {
  const tz = 'UTC';
  assert.deepEqual(dockAttrs(CFG, 18, { t: at('12:00'), tz }), { dockLcdOff: '0', dockMin: '15', dockMax: '70' });
  assert.deepEqual(dockAttrs({ ...CFG, brightness: 'fixed' }, 18, { t: at('12:00'), tz }), { dockLcdOff: '0', dockMin: '40', dockMax: '40' });
  for (const hm of ['23:00', '23:59', '00:00', '03:10', '06:29']) assert.deepEqual(dockAttrs(CFG, 18, { t: at(hm), tz }), { dockLcdOff: '0', dockMin: '0', dockMax: '0' }, hm);
  for (const hm of ['06:30', '22:59']) assert.equal(dockAttrs(CFG, 18, { t: at(hm), tz }).dockMax, '70', hm);
  assert.equal(dockAttrs({ ...CFG, night_off: false }, 18, { t: at('02:00'), tz }).dockMax, '70');
  assert.equal(inNight(at('13:00'), '12:00', '14:00', tz), true);
  assert.equal(inNight(at('14:00'), '12:00', '14:00', tz), false);
  assert.equal(inNight(at('14:00'), '12:00', '12:00', tz), false);
  assert.equal(inNight(at('23:30'), '23:00', '06:30', 'Europe/London'), true); // winter: London = UTC
});

test('dock: the attributes go into <appConfig>, replacing any there; null leaves it alone', () => {
  const x = '<appConfig cp6Ipv4="192.0.2.10" dockMax="99" powerSaveTimeout="30"/>';
  const y = withDockAttrs(x, { dockLcdOff: '0', dockMin: '15', dockMax: '70' });
  assert.equal(y, '<appConfig dockMin="15" dockLcdOff="0" cp6Ipv4="192.0.2.10" dockMax="70" powerSaveTimeout="30"/>');
  assert.equal(withDockAttrs(x, null), x);
});

test('dock: the night starting asks for one reload, and only one', async () => {
  let t = at('22:58'), reloads = 0;
  const stop = watchDock({ cfg: () => CFG, fw: () => 18, tz: 'UTC', reload: () => reloads++, every: 5, now: () => t });
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(reloads, 0);
  t = at('23:01');
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(reloads, 1);
  t = at('06:31');
  await new Promise((r) => setTimeout(r, 25));
  stop();
  assert.equal(reloads, 2);
});

test('dock: the hold (after a poll stall that followed a wake from the docked screen) gives the stock dark dock', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'neeo-dock-')), file = new URL(`file://${path.join(dir, 'dock-screen-hold')}`);
  try {
    assert.equal(dockHeld(file), false);
    dockHold('poll stall 11 s after a wake from the docked screen (firmware 18)', file);
    assert.equal(dockHeld(file), true);
    assert.match(readFileSync(file, 'utf8'), /poll stall 11 s after a wake/);
    assert.deepEqual(dockAttrs(dockCfgNow(CFG, true), 18, { t: at('20:00'), tz: 'UTC' }), { dockLcdOff: '1', dockMin: '', dockMax: '' });
    assert.equal(dockScreenOn(dockCfgNow(CFG, true), 18), false);
    assert.deepEqual(dockCfgNow(CFG, false), CFG);
    assert.equal(dockCfgNow(null, true), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
