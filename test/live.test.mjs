// node --test test/     v15's live camera picture, the server side (src/live.js, docs/FIRMWARE-V15.md). A fake ffmpeg
// and a fake Protect: nothing here talks to a camera, a console or the remote.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fwLive, liveUrl, liveKeep, liveFrame, liveReset, liveState, liveReady, setLiveDeps, setLiveLog, matchCamera, compose, ffmpegArgs, LIVE_RE, LIVE_W, LIVE_H } from '../src/live.js';
import { jpegInfo } from '../src/fourzl.js';

const dir = mkdtempSync(path.join(tmpdir(), 'live-'));
const fw = path.join(dir, 'fw-running');
const REMOTE = '10.0.0.5', CAM = 'camera.made_up_drive', FRAME = LIVE_W * LIVE_H * 3;
const lines = [];
setLiveLog((l) => lines.push(l));
test.after(() => { liveReset(); setLiveDeps(); rmSync(dir, { recursive: true, force: true }); });

/** A fake ffmpeg: its stdout takes frames when we say so. */
function fakeFfmpeg() {
  const procs = [];
  const spawn = (cmd, args) => {
    const p = new EventEmitter();
    p.stdout = new PassThrough(); p.stderr = new PassThrough(); p.cmd = cmd; p.args = args; p.killed = false;
    p.kill = () => { p.killed = true; setImmediate(() => p.emit('close', null)); };
    p.frame = (v) => p.stdout.write(Buffer.alloc(FRAME, v));
    procs.push(p);
    return p;
  };
  return { spawn, procs };
}
const URL_STREAM = 'rtsps://console.example:7441/MadeUpAlias?enableSrtp';
function setup(build = 'v15') {
  liveReset();
  writeFileSync(fw, `${build}\n`);
  process.env.UNIFI_PROTECT_URL = 'https://console.example';
  process.env.UNIFI_PROTECT_USERNAME = 'made-up-user';
  process.env.UNIFI_PROTECT_PASSWORD = 'made-up-pass';
  const f = fakeFfmpeg();
  setLiveDeps({ spawn: f.spawn, resolve: async () => ({ url: URL_STREAM, label: 'Protect "Drive" Low' }), fw });
  lines.length = 0;
  return f;
}
const OV = { name: 'Drive', ops: [{ o: 'r', x: 0, y: 300, w: 448, h: 36, r: 14, c: '#000000', op: 0.55, bo: true }], r: 14, c0: '#102030', c1: '#102030' };
const tick = () => new Promise((r) => setImmediate(r));
const pathOf = (u) => `/${u}`;
const get = (u, from = REMOTE) => liveFrame(pathOf(u), { from, remote: REMOTE });

test('fwLive: v15 and later only (fw-running), never stock, v14 or other words', () => {
  for (const [w, ok] of [['v15', true], ['v16', true], ['v14', false], ['v10', false], ['stock', false], ['v3w', false], ['on', false], ['', false]]) {
    writeFileSync(fw, `${w}\n`); setLiveDeps({ fw });
    assert.equal(fwLive(), ok, w);
  }
});

test('the address: one per visit, not guessable (32 hex), ends in "live"', async () => {
  const f = setup();
  const u = liveUrl(CAM, OV);
  assert.match(pathOf(u), LIVE_RE);
  assert.ok(u.endsWith('.live'));
  assert.equal(liveUrl(CAM, OV), u, 'the same address while the visit lasts');
  await tick();
  assert.equal(f.procs.length, 1);
  assert.deepEqual(f.procs[0].args, ffmpegArgs(URL_STREAM));
  assert.ok(!lines.join('\n').includes('MadeUpAlias') && !lines.join('\n').includes('made-up-pass'), 'stream address and password never logged');
  assert.ok(!lines.join('\n').includes(u.split('/').pop()), 'the session id is not logged');
});

test('not v15, or Protect not configured: no live address (the stills stay)', () => {
  setup('v14');
  assert.equal(liveUrl(CAM, OV), null);
  setup('v15'); delete process.env.UNIFI_PROTECT_URL;
  assert.equal(liveUrl(CAM, OV), null);
  assert.equal(liveReady(), false);
});

test('frames: each request the newest frame as a baseline JPEG the remote decodes; another address gets 204', async () => {
  const f = setup();
  const u = liveUrl(CAM, OV);
  await tick();
  const first = get(u);
  f.procs[0].frame(40);
  const r1 = await first;
  assert.equal(r1.status, 200);
  const j = jpegInfo(r1.body);
  assert.ok(j.ok, j.why); assert.equal(j.w, LIVE_W); assert.equal(j.h, LIVE_H); assert.equal(j.progressive, false);
  const second = get(u);
  setTimeout(() => f.procs[0].frame(200), 30);
  const r2 = await second;
  assert.equal(r2.status, 200);
  assert.notDeepEqual(r2.body, r1.body, 'a newer frame');
  assert.equal((await get(u, '10.0.0.99')).status, 204, 'only the remote gets frames');
  assert.equal((await get(u.replace(/[0-9a-f]{32}/, 'f'.repeat(32)))).status, 204, 'a guessed id gets nothing');
});

test('the session ends with 204: left the screen; a new visit gets a new address', async () => {
  const f = setup();
  const u = liveUrl(CAM, OV);
  await tick();
  const p = get(u); f.procs[0].frame(10); assert.equal((await p).status, 200);
  liveKeep(null, Date.now());
  assert.equal((await get(u)).status, 204);
  const u2 = liveUrl(CAM, OV);
  assert.notEqual(u2, u);
  assert.equal(f.procs.length, 1, 'ffmpeg kept for a quick return');
});

test('no key for 2 minutes: 204, and no new session until a key (the last frame stays)', async () => {
  const f = setup();
  const u = liveUrl(CAM, OV);
  await tick();
  const p = get(u); f.procs[0].frame(10); assert.equal((await p).status, 200);
  liveKeep(CAM, Date.now() - 121_000);
  assert.equal((await get(u)).status, 204);
  assert.equal(liveUrl(CAM, OV, { awake: false }), u, 'the old address, no new session');
  assert.notEqual(liveUrl(CAM, OV, { awake: true }), u, 'a key: a new session');
});

test('the stream fails: 204, and stills for a while (no restart on every poll)', async () => {
  const f = setup();
  const u = liveUrl(CAM, OV);
  await tick();
  const p = get(u); f.procs[0].frame(10); assert.equal((await p).status, 200);
  f.procs[0].stderr.write(`Connection to ${URL_STREAM} failed\n`);
  f.procs[0].emit('close', 1);
  const r = await get(u);
  assert.equal(r.status, 204);
  assert.equal(liveUrl(CAM, OV), null);
  assert.equal(liveState().sess.over.includes('MadeUpAlias'), false, 'the stream address is cut out of ffmpeg\'s message');
  assert.ok(!lines.join('\n').includes('MadeUpAlias'));
});

test('matchCamera: by the entity\'s name (channel suffixes dropped), else by the label', () => {
  const list = [{ name: 'Front Door', low: 'a' }, { name: 'Back Garden', low: null }];
  assert.equal(matchCamera('camera.front_door_high_resolution_channel', 'x', list).name, 'Front Door');
  assert.equal(matchCamera('camera.front_door', 'x', list).name, 'Front Door');
  assert.equal(matchCamera('camera.cam3', 'Back garden', list).name, 'Back Garden');
  assert.equal(matchCamera('camera.cam9', 'Nope', list), null);
});

test('compose: the overlay blended over the frame, the corners in the page colour', () => {
  const frame = Buffer.alloc(FRAME, 200), px = Buffer.alloc(LIVE_W * LIVE_H * 4, 0);
  const at = (x, y) => (y * LIVE_W + x);
  px.writeUInt32BE(0x000000ff, at(100, 100) * 4);     // opaque black
  px.writeUInt32BE(0xffffff80, at(101, 100) * 4);     // half white
  const out = compose(frame, { px, r: 14, c0: [16, 32, 48], c1: [16, 32, 48] });
  const p = (x, y) => [...out.subarray(at(x, y) * 3, at(x, y) * 3 + 3)];
  assert.deepEqual(p(100, 100), [0, 0, 0]);
  assert.ok(p(101, 100)[0] > 200 && p(101, 100)[0] < 255);
  assert.deepEqual(p(0, 0), [16, 32, 48]); assert.deepEqual(p(LIVE_W - 1, LIVE_H - 1), [16, 32, 48]);
  assert.deepEqual(p(224, 168), [200, 200, 200]);
  assert.deepEqual(p(20, 0), [200, 200, 200], 'only the corners');
});
