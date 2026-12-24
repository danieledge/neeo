// node --test test/     v15's live camera picture, the server side (src/live.js, docs/FIRMWARE-V15.md). A fake ffmpeg
// and a fake Protect: nothing here talks to a camera, a console or the remote.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Duplex } from 'node:stream';
import net from 'node:net';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { dmaGap, gapAttrs, varLocalOn, LIVE_SIZES, liveMissing, fwLive, fwRunning, fwLivez, halfDetail, blockDetail, livePrefs, liveShape, setLiveWords, setLiveConfig, frameDue, LIVE_PRESETS, liveUrl as liveUrlAny, liveKeep as liveKeepAny, liveFrame, liveAs, setLiveRemote, pinnedTunnel, liveReset, liveState, liveReady, setLiveDeps, setLiveLog, matchCamera, compose, ffmpegArgs, LIVE_RE, LIVE_W, LIVE_H } from '../src/live.js';
import { jpegInfo, from4zl, picKind } from '../src/fourzl.js';

const dir = mkdtempSync(path.join(tmpdir(), 'live-'));
const fw = path.join(dir, 'fw-running');
const REMOTE = '10.0.0.5', CAM = 'camera.made_up_drive', FRAME = LIVE_W * LIVE_H * 3;
const lines = [];
// as brain.js builds an answer: for the poll's address (the verified remote unless said otherwise)
const liveUrl = (...a) => liveAs(REMOTE, () => liveUrlAny(...a));
const liveKeep = (...a) => liveAs(REMOTE, () => liveKeepAny(...a));
const FP = 'AB'.repeat(32);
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
// the tests before 23 Dec describe the `sharp` preset (448 x 336, half detail, no frame-rate hold): 22 Dec's behaviour
// (24 Dec: on v15..v19 a size above 288 x 216 needs the option word livebig, given here; see the v20 tests below)
function setup(build = 'v15', words = ['livesharp'], cfg = null) {
  liveReset();
  setLiveWords(() => new Set([...words, 'livebig'])); setLiveConfig(cfg);
  writeFileSync(fw, `${build}\n`);
  process.env.UNIFI_PROTECT_URL = 'https://console.example';
  process.env.UNIFI_PROTECT_USERNAME = 'made-up-user';
  process.env.UNIFI_PROTECT_PASSWORD = 'made-up-pass';
  process.env.UNIFI_PROTECT_FINGERPRINT = FP;
  setLiveRemote(() => REMOTE);
  const f = fakeFfmpeg();
  setLiveDeps({ spawn: f.spawn, resolve: async () => ({ url: URL_STREAM, label: 'Protect "Drive" Low' }), fw });
  lines.length = 0;
  return f;
}
const OV = { name: 'Drive', ops: [{ o: 'r', x: 0, y: 300, w: 448, h: 36, r: 14, c: '#000000', op: 0.55, bo: true }], r: 14, c0: '#102030', c1: '#102030' };
const tick = () => new Promise((r) => setImmediate(r));
const pathOf = (u) => `/${u}`;
const get = (u, from = REMOTE) => liveFrame(pathOf(u), { from });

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

test('not v15, Protect not configured or no certificate pin: no live address (the stills stay)', () => {
  setup('v14');
  assert.equal(liveUrl(CAM, OV), null);
  setup('v15'); delete process.env.UNIFI_PROTECT_URL;
  assert.equal(liveUrl(CAM, OV), null);
  assert.equal(liveReady(), false);
  setup('v15'); delete process.env.UNIFI_PROTECT_FINGERPRINT;
  assert.equal(liveUrl(CAM, OV), null, 'no pin: no login, no stream');
});

test('only the verified remote: no address for another caller or with no verified address; its polls alone keep it', async () => {
  const f = setup();
  assert.equal(liveAs('10.0.0.66', () => liveUrlAny(CAM, OV)), null, 'another address');
  assert.equal(liveUrlAny(CAM, OV), null, 'built outside a request (no caller)');
  const u = liveUrl(CAM, OV);
  assert.ok(u);
  await tick();
  liveAs('10.0.0.66', () => liveKeepAny(null, Date.now()));
  assert.equal(liveState().sess.over, null, 'a poll from elsewhere does not end it');
  const p = get(u); f.procs[0].frame(9); assert.equal((await p).status, 200);
  setLiveRemote(() => null);
  assert.equal((await get(u)).status, 204, 'no verified remote address: 204');
  assert.equal(liveAs(REMOTE, () => liveUrlAny(CAM, OV)), null, 'and no live address');
});

/** A fake TLS socket to the console: what it was sent, and a certificate. */
function fakeTls(fp) {
  const sent = [];
  const d = new Duplex({ read() {}, write(c, e, cb) { sent.push(Buffer.from(c)); cb(); } });
  d.getPeerCertificate = () => ({ fingerprint256: fp.match(/../g).join(':') });
  setImmediate(() => d.emit('secureConnect'));
  return { d, sent };
}
test('pinnedTunnel: another certificate is refused before a byte goes; the pinned one is offered on 127.0.0.1 for one connection', async () => {
  const bad = fakeTls('CD'.repeat(32));
  await assert.rejects(pinnedTunnel('console.example', 7441, FP, { connect: () => bad.d }), /not the pinned certificate/);
  assert.equal(bad.sent.length, 0);
  await assert.rejects(pinnedTunnel('console.example', 7441, '', { connect: () => fakeTls(FP).d }), /no certificate pin/);
  const good = fakeTls(FP);
  const t = await pinnedTunnel('console.example', 7441, FP, { connect: () => good.d });
  const c = net.connect(t.port, '127.0.0.1');
  const got = [];
  c.on('data', (b) => got.push(b));
  await new Promise((r) => c.once('connect', r));
  c.write('OPTIONS rtsp://x RTSP/1.0\r\n\r\n');
  good.d.push('RTSP/1.0 200 OK\r\n\r\n');
  await new Promise((r) => setTimeout(r, 50));
  assert.match(Buffer.concat(good.sent).toString(), /^OPTIONS/);
  assert.match(Buffer.concat(got).toString(), /^RTSP\/1.0 200/);
  await assert.rejects(new Promise((res, rej) => { const c2 = net.connect(t.port, '127.0.0.1'); c2.on('error', rej); c2.on('connect', () => { c2.on('close', () => rej(new Error('closed'))); }); }), /ECONNREFUSED|closed/);
  t.close(); c.destroy();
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

// v16 (docs/FIRMWARE-V16.md): livez frames, a 2-byte 4ZL of half the camera's detail, every frame of the session
const noisy = (seed) => { const b = Buffer.alloc(FRAME); let x = seed; for (let i = 0; i < FRAME; i++) { x = (x * 1103515245 + 12345) >>> 0; b[i] = x >>> 24; } return b; };
test('fwRunning / fwLivez: the build number; livez only from v16 on', () => {
  for (const [w, n] of [['v15', 15], ['v16', 16], ['v17', 17], ['v14', 14], ['stock', 0], ['v3w', 0], ['', 0]]) {
    writeFileSync(fw, `${w}\n`); setLiveDeps({ fw });
    assert.equal(fwRunning(), n, w); assert.equal(fwLivez(), n >= 16, w); assert.equal(fwLive(), n >= 15, w);
  }
});

test('halfDetail: each 2 x 2 block one colour, the rounded average of its four pixels', () => {
  const W = 4, H = 2, f = Buffer.from([0, 0, 0, 4, 4, 4, 10, 20, 30, 10, 20, 30, 1, 1, 1, 2, 2, 2, 10, 20, 30, 11, 21, 31]);
  assert.deepEqual([...halfDetail(f, W, H)], [2, 2, 2, 2, 2, 2, 10, 20, 30, 10, 20, 30, 2, 2, 2, 2, 2, 2, 10, 20, 30, 10, 20, 30]);
});

test('v16: every frame, the first too, a livez 4ZL (format 2, 448 x 336 x 2 = the bytes the remote copies); the camera at half detail, the band at full; v15 stays on JPEG', async () => {
  const f = setup('v16');
  const u = liveUrl(CAM, OV);
  assert.match(lines.join('\n'), /session started \(livez/);
  await tick();
  const bodies = [];
  for (let i = 0; i < 3; i++) {
    const p = get(u);
    setTimeout(() => f.procs[0].stdout.write(noisy(i + 1)), 10);
    const r = await p;
    assert.equal(r.status, 200);
    bodies.push(r.body);
  }
  for (const b of bodies) {
    assert.equal(picKind(b), '4zl');
    assert.equal(b[13], 2, 'format 2: RGB565');
    const d = from4zl(b);
    assert.equal(d.w, LIVE_W); assert.equal(d.h, LIVE_H); assert.equal(d.raw, LIVE_W * LIVE_H * 2);
    // the camera's part (left of the corners, above the band at y 300): every 2 x 2 block one colour
    let blocks = 0;
    for (let y = 20; y < 290; y += 2) for (let x = 20; x < 420; x += 2) {
      const at = (yy, xx) => d.data.readUInt32BE((yy * LIVE_W + xx) * 4);
      assert.ok(at(y, x) === at(y, x + 1) && at(y, x) === at(y + 1, x) && at(y, x) === at(y + 1, x + 1), `block ${x},${y}`);
      blocks++;
    }
    assert.ok(blocks > 20000);
    assert.ok(b.length < LIVE_W * LIVE_H * 2 * 0.75, `${b.length} B: LZ4 takes the doubled rows`);
  }
  // fw-running changing in the middle of a session does not change its form (the remote's sizes must match)
  writeFileSync(fw, 'v15\n'); setLiveDeps({ spawn: f.spawn, resolve: async () => ({ url: URL_STREAM, label: 'x' }), fw });
  const p = get(u); setTimeout(() => f.procs[0].stdout.write(noisy(9)), 10);
  assert.equal(picKind((await p).body), '4zl');
  // v15: JPEG as before
  const g = setup('v15');
  const u15 = liveUrl(CAM, OV);
  await tick();
  const q = get(u15); g.procs[0].frame(40);
  assert.equal(picKind((await q).body), 'jpeg');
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

test('liveMissing names what the live picture lacks (round 1, item 10)', () => {
  const keep = { ...process.env };
  try {
    for (const k of ['UNIFI_PROTECT_URL', 'UNIFI_PROTECT_USERNAME', 'UNIFI_PROTECT_PASSWORD', 'UNIFI_PROTECT_FINGERPRINT']) delete process.env[k];
    assert.equal(liveMissing({ cameras: 0 }), null, 'no camera asks for it');
    writeFileSync(fw, 'stock\n'); setLiveDeps({ fw });
    assert.equal(liveMissing({ cameras: 1, address: '', ffmpeg: false }), 'needs firmware v15 (the remote runs stock)', 'stock firmware: that alone (round 2, item 12)');
    writeFileSync(fw, 'v15\n'); setLiveDeps({ fw });
    const why = liveMissing({ cameras: 1, address: '', ffmpeg: false });
    assert.match(why, /UNIFI_PROTECT_FINGERPRINT/); assert.match(why, /remote\.address/); assert.match(why, /ffmpeg/);
    Object.assign(process.env, { UNIFI_PROTECT_URL: 'https://console.example', UNIFI_PROTECT_USERNAME: 'u', UNIFI_PROTECT_PASSWORD: 'p', UNIFI_PROTECT_FINGERPRINT: FP });
    assert.doesNotMatch(liveMissing({ cameras: 1, address: REMOTE, ffmpeg: true }) ?? '', /not set|remote\.address|ffmpeg/);
  } finally { for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k]; Object.assign(process.env, keep); }
});

// ── 23 Dec: the wobble (docs/FIRMWARE-V16.md section 7): presets, cadence, size ─────────────────────────────────────
test('livePrefs: smooth by default; the config picks a preset and changes knobs; option words win (a preset whole, or one knob); bad values ignored', () => {
  const W = (...w) => new Set(w);
  assert.deepEqual(livePrefs(W(), null, null, 19), { name: 'smooth', ...LIVE_PRESETS.smooth, size: 's288', w: 288, h: 216, n: 1, from: 'default', mode: 'copy', capped: 'full' }); // 24 Dec: full, cut before v20
  assert.deepEqual(livePrefs(W(), null, null, 20), { name: 'smooth', ...LIVE_PRESETS.smooth, w: 448, h: 336, n: 1, from: 'default', mode: 'swap' }); // v20: full size, swapped
  assert.equal(livePrefs(W(), { preset: 'balanced' }).name, 'balanced');
  const c = livePrefs(W(), { preset: 'balanced', fps: 2, size: 'tiny', detail: 'half', poke_s: 0 });
  assert.deepEqual([c.name, c.fps, c.w, c.h, c.n, c.poke, c.from], ['balanced*', 2, 224, 168, 2, 0, 'config']);
  // a preset word takes that preset whole (the config's knobs do not apply), single-knob words go over it
  const o = livePrefs(W('livesharp'), { preset: 'balanced', fps: 2 }, null, 20);
  assert.deepEqual([o.name, o.fps, o.w, o.n, o.from], ['sharp', 0, 448, 2, 'ui-options']);
  const k = livePrefs(W('livetiny', 'livefps=1', 'livesize=medium', 'livedetail=full', 'livepoke=0'), null, null, 20);
  assert.deepEqual([k.name, k.fps, k.w, k.h, k.n, k.poke], ['tiny*', 1, 384, 288, 1, 0]);
  const bad = livePrefs(W('livefps=99', 'livesize=huge', 'livedetail=x', 'livepoke=-1', 'livewhat'), { preset: 'nope' });
  assert.deepEqual([bad.name, bad.fps, bad.size, bad.detail, bad.poke], ['smooth', 3, 's288', 'full', 10]);
  // the last preset word wins; every size is a multiple of every block side
  assert.equal(livePrefs(W('livesmooth', 'livesharp')).name, 'sharp');
  for (const p of Object.keys(LIVE_PRESETS)) for (const fwn of [19, 20]) { const x = livePrefs(W(`live${p}`), null, null, fwn); assert.equal(x.w % 4 + x.h % 4, 0); assert.equal(x.w * 3, x.h * 4); }
  for (const [w, h] of Object.values(LIVE_SIZES)) assert.equal(w % 4 + h % 4, 0, `${w} x ${h}: a multiple of every block side`);
});

// 24 Dec, firmware v20 (docs/FIRMWARE-V20.md): frames swapped in, not copied; sizes above 288 x 216 only where swapped
test('livePrefs on v15..v19: a size above 288 x 216 is cut to s288 (capped names it), livebig lets it through; v20 swaps and takes any size; livecopy keeps v20 on the copy (and the cut)', () => {
  const W = (...w) => new Set(w);
  for (const fwn of [15, 16, 19]) {
    const p = livePrefs(W('livebalanced'), null, null, fwn);
    assert.deepEqual([p.name, p.size, p.w, p.h, p.detail, p.fps, p.mode, p.capped], ['balanced', 's288', 288, 216, 'quarter', 1, 'copy', 'full'], `v${fwn}`);
    assert.equal(livePrefs(W('livesharp', 'livebig'), null, null, fwn).w, 448, 'livebig: a test on v19');
    for (const s of ['s304', 's312', 'small', 'medium']) assert.equal(livePrefs(W(`livesize=${s}`), null, null, fwn).capped, s);
    for (const s of ['s288', 's256', 'tiny']) assert.equal(livePrefs(W(`livesize=${s}`), null, null, fwn).capped, undefined);
  }
  const v = livePrefs(W('livesharp'), null, null, 20);
  assert.deepEqual([v.w, v.h, v.mode, v.capped], [448, 336, 'swap', undefined]);
  assert.equal(livePrefs(W(), null, null, 21).mode, 'swap');
  const c = livePrefs(W('livesharp', 'livecopy'), null, null, 20);
  assert.deepEqual([c.w, c.mode, c.capped], [288, 'copy', 'full']);
  assert.deepEqual([livePrefs(W('livesharp', 'livecopy', 'livebig'), null, null, 20).w], [448]);
  assert.deepEqual([LIVE_SIZES.s304, LIVE_SIZES.s312], [[304, 228], [312, 232]]);
  assert.ok(LIVE_SIZES.s304[0] * LIVE_SIZES.s304[1] * 2 + 0x13 <= 139000 && LIVE_SIZES.s312[0] * LIVE_SIZES.s312[1] * 2 + 0x13 > 139000, 'the two sides of the Generic128k step');
});

test('v20: a session\'s address ends in .swap (livecopy: .live), LIVE_RE takes both, frames are served on it as on v16; a change of mode starts a new session', async () => {
  const f = setup('v20', ['livesharp']);
  const u = liveUrl(CAM, OV);
  assert.match(u, /^neeo\/live\/\d+\/[0-9a-f]{32}\.swap$/);
  assert.ok(LIVE_RE.test(`/${u}`) && LIVE_RE.test(`/${u.replace(/swap$/, 'live')}`) && !LIVE_RE.test(`/${u.replace(/swap$/, 'swa')}`));
  assert.ok(lines.some((l) => /session started \(livez: half detail, 4ZL RGB565; swapped in, no copy: firmware v20\), preset sharp \(448x336, swap,/.test(l)), lines.join('\n'));
  const r = get(u); await tick(); f.procs[0].frame(9);
  const a = await r;
  assert.equal(a.status, 200);
  assert.equal(a.body.readUInt16LE(4) * a.body.readUInt16LE(6), 448 * 336, '448 x 336 on v20');
  setLiveWords(() => new Set(['livesharp', 'livecopy']));
  const u2 = liveUrl(CAM, OV);
  assert.notEqual(u2, u); assert.match(u2, /\.live$/);
  assert.equal(livePrefs().w, 288, 'livecopy on v20: the copy, so the cut');
  assert.equal((await get(u)).status, 204, 'the old session is over');
  liveReset();
});

test('frameDue: 1 / fps after the last answer; fps 0 or the first frame: at once', () => {
  assert.equal(frameDue(10_000, 0.5), 12_000);
  assert.equal(frameDue(10_000, 1), 11_000);
  assert.equal(frameDue(10_000, 0), 0);
  assert.equal(frameDue(0, 1), 0);
});

test('blockDetail: each n x n block one colour, the rounded average; n 1 is the frame, n 2 is halfDetail', () => {
  const W = 8, H = 4, f = Buffer.alloc(W * H * 3);
  for (let i = 0; i < f.length; i++) f[i] = (i * 37) & 255;
  assert.equal(blockDetail(f, 1, W, H), f);
  assert.deepEqual(blockDetail(f, 2, W, H), halfDetail(f, W, H));
  const q = blockDetail(f, 4, W, H);
  for (const bx of [0, 4]) for (let k = 0; k < 3; k++) {
    let sum = 0; for (let y = 0; y < 4; y++) for (let x = bx; x < bx + 4; x++) sum += f[(y * W + x) * 3 + k];
    for (let y = 0; y < 4; y++) for (let x = bx; x < bx + 4; x++) assert.equal(q[(y * W + x) * 3 + k], Math.floor((sum + 8) / 16));
  }
});

test('smooth (the default) on v16: every frame 288 x 216 at full detail, 3 fps at most; liveShape says so', async () => {
  const f = setup('v16', []); setLiveWords(() => new Set()); // no livebig: the default (full) is cut to s288 before v20
  const u = liveUrl(CAM, OV);
  assert.deepEqual(liveShape(CAM), { w: 288, h: 216 });
  assert.match(lines.join('\n'), /session started \(livez: full detail, 4ZL RGB565; copied over the stored picture\), preset smooth \(288x216 \(full cut to s288: firmware v20 for more\), copy, full detail, 3 fps at most, poke every 10 s; from default\)/);
  await tick();
  const p = get(u); setTimeout(() => f.procs[0].stdout.write(noisy(3)), 10);
  const r = await p;
  const d = from4zl(r.body);
  assert.equal(r.body[13], 2); assert.equal(d.w, 288); assert.equal(d.h, 216); assert.equal(d.raw, 288 * 216 * 2);
});

test('quarter detail (livedetail=quarter) on v16: every frame in 4 x 4 blocks, far fewer bytes', async () => {
  const f = setup('v16', ['livedetail=quarter']); setLiveWords(() => new Set(['livedetail=quarter'])); // no livebig
  const u = liveUrl(CAM, OV);
  assert.deepEqual(liveShape(CAM), { w: 288, h: 216 });
  assert.match(lines.join('\n'), /session started \(livez: quarter detail, 4ZL RGB565; copied over the stored picture\), preset smooth\* \(288x216 \(full cut to s288: firmware v20 for more\), copy, quarter detail/);
  await tick();
  const p = get(u); setTimeout(() => f.procs[0].stdout.write(noisy(3)), 10);
  const r = await p;
  const d = from4zl(r.body);
  assert.equal(r.body[13], 2); assert.equal(d.w, 288); assert.equal(d.h, 216); assert.equal(d.raw, 288 * 216 * 2);
  for (let y = 20; y < 160; y += 4) for (let x = 20; x < 260; x += 4) {
    const at = (yy, xx) => d.data.readUInt32BE((yy * 288 + xx) * 4);
    for (let dy = 0; dy < 4; dy++) for (let dx = 0; dx < 4; dx++) assert.equal(at(y + dy, x + dx), at(y, x), `block ${x},${y}`);
  }
  assert.ok(r.body.length < 288 * 216 * 2 * 0.4, `${r.body.length} B`);
});

test('the frame rate: a request is held until 1 / fps after the last answer; a change of fps applies at once', async () => {
  let words = ['livesharp', 'livefps=5'];
  const f = setup('v16');
  setLiveWords(() => new Set(words));
  const u = liveUrl(CAM, OV);
  await tick();
  const feed = setInterval(() => f.procs[0].stdout.write(noisy(Date.now() & 255)), 20);
  try {
    assert.equal((await get(u)).status, 200);
    const t1 = Date.now(); assert.equal((await get(u)).status, 200); const d1 = Date.now() - t1;
    assert.ok(d1 >= 180, `held ${d1} ms at 5 fps`);
    words = ['livesharp']; // fps 0: no hold
    await get(u);
    const t2 = Date.now(); assert.equal((await get(u)).status, 200); const d2 = Date.now() - t2;
    assert.ok(d2 < 150, `${d2} ms with no limit`);
    // the session's end cuts a held request short (204)
    words = ['livesharp', 'livefps=0.2'];
    const held = get(u);
    setTimeout(() => liveKeep(null, Date.now()), 50);
    const t3 = Date.now(); assert.equal((await held).status, 204); assert.ok(Date.now() - t3 < 1000);
  } finally { clearInterval(feed); }
});

test('a change of size or detail starts a new session (a new address: the remote\'s loop stops at another byte size); fps does not', async () => {
  let words = ['livesharp'];
  setup('v16');
  setLiveWords(() => new Set(words));
  const u = liveUrl(CAM, OV);
  words = ['livesharp', 'livefps=1'];
  assert.equal(liveUrl(CAM, OV), u, 'fps: the same session');
  words = ['livesmooth'];
  assert.deepEqual(liveShape(CAM), { w: 288, h: 216 });
  const u2 = liveUrl(CAM, OV);
  assert.notEqual(u2, u);
  assert.match(lines.join('\n'), /over \(live preset changed to smooth\)/);
  assert.equal((await get(u)).status, 204);
  words = ['livesmooth', 'livedetail=quarter'];
  assert.notEqual(liveUrl(CAM, OV), u2, 'detail: a new session');
});

test('the log: each session\'s end says its preset, bytes a frame, fps and the remote\'s time from an answer to its next request', async () => {
  const f = setup('v16', ['livetiny', 'livefps=0', 'livedetail=quarter']);
  const u = liveUrl(CAM, OV);
  await tick();
  const feed = setInterval(() => f.procs[0].stdout.write(noisy(Date.now() & 255)), 15);
  try { for (let i = 0; i < 3; i++) { assert.equal((await get(u)).status, 200); await new Promise((r) => setTimeout(r, 30)); } } finally { clearInterval(feed); }
  liveKeep(null, Date.now());
  const end = lines.find((l) => /over \(left the screen\)/.test(l));
  assert.match(end, /after 3 frames in [\d.]+ s; preset tiny\* 224x168 quarter copy, \d+ B a frame \(livez\), [\d.]+ fps, remote \d+ ms average \/ \d+ ms most from an answer to its next request, held \d+ ms a request for the rate/);
});

test('frame requests keep the session as polls do (the poke may be off): no "no poll" end while frames are fetched', async () => {
  const f = setup('v16');
  const u = liveUrl(CAM, OV);
  await tick();
  const st0 = liveState();
  assert.equal(st0.sess.over, null);
  const p = get(u); f.procs[0].stdout.write(noisy(1));
  assert.equal((await p).status, 200);
  assert.equal(liveState().sess.over, null);
});

test('dmaGap / gapAttrs (firmware v19): 0 by default; remote.live.dma2d_gap; the option word dmagap= wins; bad values ignored; sent only to v19+', () => {
  const W = (...w) => new Set(w);
  assert.equal(dmaGap(W(), null), 0);
  assert.equal(dmaGap(W(), { dma2d_gap: 8 }), 8);
  assert.equal(dmaGap(W('dmagap=16'), { dma2d_gap: 8 }), 16);
  assert.equal(dmaGap(W('dmagap=0'), { dma2d_gap: 8 }), 0);
  for (const bad of ['dmagap=256', 'dmagap=-1', 'dmagap=x', 'dmagap=', 'dmagap=1.5', 'DMAGAP=4']) assert.equal(dmaGap(W(bad), { dma2d_gap: 4 }), 4, bad);
  for (const bad of [300, -1, 2.5, '8', null]) assert.equal(dmaGap(W(), { dma2d_gap: bad }), 0, String(bad));
  assert.equal(gapAttrs(18, 8), null);
  assert.equal(gapAttrs(0, 8), null);
  assert.deepEqual(gapAttrs(19, 8), { dma2dGap: '8' });
  assert.deepEqual(gapAttrs(20, 0, false), { dma2dGap: '0', varLocal: '0' }, 'always sent on v19+, so 0 turns a gap off again; varLocal from v20');
  assert.deepEqual(gapAttrs(20, 8, true), { dma2dGap: '8', varLocal: '1' });
  assert.deepEqual(gapAttrs(19, 8, true), { dma2dGap: '8' }, 'no varLocal before v20');
});

test('varLocalOn (firmware v20): only with the option word varlocal, and never with live0', () => {
  const W = (...w) => new Set(w);
  assert.equal(varLocalOn(W()), false);
  assert.equal(varLocalOn(W('varlocal')), true);
  assert.equal(varLocalOn(W('varlocal', 'live0')), false);
  assert.equal(varLocalOn(W('VARLOCAL')), false);
});
