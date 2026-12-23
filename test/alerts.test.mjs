// npm test     23 Dec: the remote's problems (src/alerts.js): the poll stall and its own crash reports go to the log, to
// Pushover (from the environment, never in the code), to the Status page and to the HA device; the good-build proof
// (brain.js goodBuildProven) needs a gui_xml?serial load of the current layout.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { createAlerts, remoteFatal, REPEAT_MS, PUSHOVER_URL } from '../src/alerts.js';
import { at, scratch } from './snapshot/scratch.mjs';

// the remote's own upload at 20:18:21 on 23 Dec (shortened)
const UPLOAD = `Exception
SuspendThreads: Timed out while entering sleep: [STATEMANAGER] not sleeping
FATAL ERROR: SuspendThreads 548
Backtrace: 0x080f1050 0x080f0f2a`;

test('remoteFatal reads the FATAL ERROR line and the thread that would not sleep', () => {
  assert.deepEqual(remoteFatal(UPLOAD), { fatal: 'SuspendThreads 548', stuck: ['STATEMANAGER'] });
  assert.equal(remoteFatal('DMA_TransferBuffers: Background is smaller than the surface!'), null, 'an error line that is not fatal');
  assert.equal(remoteFatal(''), null);
  const evil = remoteFatal('FATAL ERROR: <b>pay</b> https://x.example/?a=1&b=2 ' + 'A'.repeat(300));
  assert.ok(evil.fatal.length <= 80 && !/[<>&/?=]/.test(evil.fatal), 'a spoofed or odd line is cut short and plain');
});

function rig(env = { PUSHOVER_APP_TOKEN: 'app-test', PUSHOVER_USER_KEY: 'user-test' }) {
  let t = 1_000_000;
  const logs = [], posts = [], changes = [], timers = [];
  const a = createAlerts({
    env, now: () => t, log: (l) => logs.push(l), onChange: (l) => changes.push(l),
    fetchFn: async (url, o) => { posts.push({ url, body: Object.fromEntries(new URLSearchParams(o.body)) }); return { ok: true, status: 200 }; },
    setTimer: (fn, ms) => { const x = { fn, ms }; timers.push(x); return x; }, clearTimer: (x) => { x.fn = null; }
  });
  return { a, logs, posts, changes, timers, step: (ms) => { t += ms; } };
}

test('a problem: one log line, one Pushover, listed until cleared; raised again while on, nothing more is sent', async () => {
  const r = rig();
  await r.a.raise('stall', 'stopped polling', '5 keys in 21 s');
  await r.a.raise('stall', 'stopped polling', '9 keys in 40 s');
  assert.equal(r.posts.length, 1);
  assert.equal(r.posts[0].url, PUSHOVER_URL);
  assert.deepEqual(r.posts[0].body, { token: 'app-test', user: 'user-test', title: 'NEEO remote: stopped polling', message: '5 keys in 21 s' });
  assert.equal(r.logs.filter((l) => l.startsWith('ALERT')).length, 1);
  assert.deepEqual(r.a.list().map((x) => [x.key, x.text]), [['stall', '9 keys in 40 s']]);
  assert.deepEqual(r.changes.at(-1).map((x) => x.key), ['stall']);
  r.a.clear('stall', 'the remote polls again');
  assert.deepEqual(r.a.list(), []);
  assert.deepEqual(r.changes.at(-1), []);
  // back within REPEAT_MS: listed and logged, not sent again; after it, sent
  r.step(60_000); await r.a.raise('stall', 'stopped polling', 'again');
  assert.equal(r.posts.length, 1);
  r.a.clear('stall'); r.step(REPEAT_MS); await r.a.raise('stall', 'stopped polling', 'later');
  assert.equal(r.posts.length, 2);
});

test('a crash ends by itself after forMs; without the Pushover keys: one line, nothing sent, still listed', async () => {
  const r = rig({});
  await r.a.raise('fatal', 'crashed', 'SuspendThreads 548', { forMs: 1000 });
  await r.a.raise('stall', 'stopped polling', 'x');
  assert.equal(r.posts.length, 0);
  assert.equal(r.logs.filter((l) => /Pushover is off/.test(l)).length, 1);
  assert.deepEqual(r.a.list().map((x) => x.key), ['fatal', 'stall']);
  r.timers.find((x) => x.ms === 1000).fn();
  assert.deepEqual(r.a.list().map((x) => x.key), ['stall']);
});

test('the good-build proof needs a start or Reload (gui_xml?serial) of the current layout, 3 minutes on it, and a recent poll', () => {
  const root = scratch({ config: { 'config.yaml': at('config.example.yaml') } });
  try {
    const script = `
      const { goodBuildProven } = await import('./src/brain.js');
      const now = 10_000_000, ok = { mode: 'ours', oursLoaded: true, stale: false, loadedByStart: true, loadedAt: now - 200_000, lastPoll: now - 5000, now };
      console.log(JSON.stringify([goodBuildProven(ok), goodBuildProven({ ...ok, loadedByStart: false }), goodBuildProven({ ...ok, stale: true }),
        goodBuildProven({ ...ok, loadedAt: now - 60_000 }), goodBuildProven({ ...ok, lastPoll: now - 60_000 })])); process.exit(0);`;
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { env: { PATH: process.env.PATH, HOME: root, NEEO_CONFIG: path.join(root, 'data', 'config.yaml') }, cwd: root, encoding: 'utf8', timeout: 60_000 });
    assert.deepEqual(JSON.parse(out.trim().split('\n').pop()), [true, false, false, false, false]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
