// npm test     Review round 2: a mode switch asks the remote to reload (and clears the crash guard's recovery), the relay
// path honours reload-now, fetchBrain carries the hop header, MUTE's mapped short press with a long press of its own,
// and the pairing page's brain.ip. The brain code runs in a scratch tree (its data/ is the scratch's); nothing is sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { at, scratch } from './snapshot/scratch.mjs';
import { applyKeyMap } from '../src/ui/keymap.js';

test('keymap: a short press on a key that keeps its long press goes on release (one action per press)', () => {
  const TA = (x) => `TA(${x})`, GO = (s) => `GO(${s})`;
  const keys = { MUTE: { p: 'zzmute', lp: 'zzmutelong' }, MENU: { p: 'old' } };
  applyKeyMap('home', { mute: { short: { builtin: 'x' } }, menu: { short: { builtin: 'y' } } }, keys, { TA, GO });
  assert.equal(keys.MUTE.p, undefined, 'no press action next to the long one');
  assert.equal(keys.MUTE.r, 'TA(zzk.home.mute.short)');
  assert.equal(keys.MUTE.lp, 'zzmutelong');
  assert.equal(keys.MENU.p, 'TA(zzk.home.menu.short)', 'a key with no long press keeps its press action');
});

test('brain: setMode writes reload-now and the mode, clears the guard; relay answers get the reload; fetchBrain has the hop header', () => {
  const root = scratch({ config: { 'config.yaml': at('config.example.yaml') } });
  try {
    const script = `
      const b = await import('./src/brain.js');
      const fs = await import('node:fs');
      b.setMode('relay');
      const out = { relayReload: fs.existsSync('data/brain/reload-now'), mode: fs.readFileSync('data/brain/mode', 'utf8') };
      console.log(JSON.stringify(out)); process.exit(0);`;
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      env: { PATH: process.env.PATH, HOME: root, NEEO_CONFIG: path.join(root, 'data', 'config.yaml') }, cwd: root, encoding: 'utf8', timeout: 60_000
    });
    const r = JSON.parse(out.trim().split('\n').pop());
    assert.equal(r.relayReload, true);
    assert.equal(r.mode.trim(), 'relay');
    const src = readFileSync(at('src', 'brain.js'), 'utf8');
    assert.match(src, /headers: \{ 'accept-encoding': 'gzip', \[HOP_HEADER\]: '1' \}/, 'fetchBrain says it came from this server');
    assert.match(src, /async function serveOurs\(req, res, url\) \{\n  \/\/[^\n]*\n  if \(req\.headers\[HOP_HEADER\]\) throw/, 'our screens refuse a request from this server');
    assert.match(src, /guardTrip = 0;\n  log\(`admin: mode/, 'setMode resets the crash guard');
    assert.match(src, /m !== 'ours' && m !== 'test' && !standalone\(\)[^\n]*guidata_xml' && existsSync\(RELOAD_NOW\)/, 'the relay path honours reload-now');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('Status lists what is off and why (round 2, item 21)', async () => {
  const { whatsOff } = await import('../src/statusoff.js');
  const off = whatsOff({ ha: { connected: false }, ma: { used: false }, atv: false, mqtt: { on: false, why: 'no broker: set MQTT_HOST' }, live: 'needs firmware v15 (the remote runs stock)', words: { native: false }, dock: { enabled: false }, fw: 0 });
  assert.deepEqual(off.map((o) => o.what), ['Home Assistant', 'Music Assistant', 'Apple TV bridge', 'MQTT / Home Assistant device', 'Live camera', 'Option words', 'Docked screen', 'Firmware']);
  assert.deepEqual(whatsOff({ ha: { connected: true }, ma: { used: true, connected: true }, atv: true, mqtt: { on: true, connected: true }, live: null, words: { native: true, scenes: true, doorbell: true, smartkeys: true }, dock: { enabled: true }, fw: 18 }), []);
});

test('a missing config starts with the smallest one and writes it (round 2, item 21)', async () => {
  const { loadSettings, MINIMAL_CONFIG } = await import('../src/settings.js');
  const dir = (await import('node:fs')).mkdtempSync(path.join((await import('node:os')).tmpdir(), 'neeo-nocfg-'));
  try {
    const f = path.join(dir, 'data', 'config.yaml');
    const s = loadSettings(f);
    assert.equal((s.room ?? s.rooms[0]).name, 'Lounge');
    assert.equal(readFileSync(f, 'utf8'), MINIMAL_CONFIG);
    assert.throws(() => loadSettings(path.join(dir, 'x.json')), /no config at/, 'a missing .json is still an error');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
