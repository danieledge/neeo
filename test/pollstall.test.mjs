// npm test     The poll stall (src/pollstall.js): keys arrive but the remote no longer polls (23 Dec, 20:07:26 to 20:17:27,
// firmware v18, after a wake from the docked screen). Times are the prod log's; the key names are ours.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPollStall, STALL_KEYS, STALL_MS } from '../src/pollstall.js';

const at = (s) => Date.parse(`2026-12-23T${s}Z`);
function feed(events) {
  const lines = [], stalls = [], backs = [];
  let t = 0;
  const ps = createPollStall({ now: () => t, log: (l) => lines.push(l), onStall: (s) => stalls.push(s), onBack: (s) => backs.push(s) });
  for (const [kind, s, id] of events) { t = at(s); if (kind === 'poll') ps.poll(t); else ps.action(id, t); }
  return { lines, stalls, backs, ps };
}

test('poll stall: 23 Dec 20:07, keys after the last poll and none since: one stall, and its end when polls return', () => {
  const r = feed([
    ['key', '20:07:26.775', 'zzon.cams.0'], ['poll', '20:07:26.800'],
    ['key', '20:07:34.947', 'zzon.cams.2'], ['key', '20:07:36.088', 'zzon.cams.0'],
    ['key', '20:08:46.239', 'zzcams.ok.0'], ['key', '20:08:46.579', 'zzon.cam.0'], ['key', '20:08:47.975', 'zzon.cams.0'],
    ['poll', '20:17:27.351']
  ]);
  assert.equal(r.stalls.length, 1);
  assert.equal(r.stalls[0].at, at('20:08:46.239'));
  assert.equal(r.stalls[0].lastPoll, at('20:07:26.800'));
  assert.match(r.lines[0], /^POLL STALL: 3 keys in 71 s and no guidata poll for 79 s/);
  assert.match(r.lines[0], /Settings > Reload/);
  assert.equal(r.backs.length, 1);
  assert.match(r.lines[1], /^poll stall over: the remote polls again, 601 s after its last poll \(5 keys meanwhile\)/);
  assert.equal(r.ps.state(), null);
});

test('poll stall: normal use (a poll after each key) and the poke are never a stall', () => {
  const ev = [['poll', '20:00:00.000']];
  for (let i = 0; i < 200; i++) { const s = 1 + i * 0.7; const f = (x) => `20:${String(Math.floor(x / 60)).padStart(2, '0')}:${(x % 60).toFixed(3).padStart(6, '0')}`; ev.push(['key', f(s), `zzon.home.${i % 6}`], ['poll', f(s + 0.25)]); }
  for (let i = 0; i < 20; i++) ev.push(['key', `20:05:${String(10 + i).padStart(2, '0')}.000`, 'zzpoke']);
  assert.equal(feed(ev).stalls.length, 0);
});

test('poll stall: needs STALL_KEYS keys over more than STALL_MS; nothing before the first poll', () => {
  assert.equal(STALL_KEYS, 3); assert.equal(STALL_MS, 20_000);
  // three keys over 15 s with no poll (one lost poll is not yet a stall): not yet; over 21 s: a stall
  assert.equal(feed([['poll', '20:00:00.000'], ['key', '20:00:01.000', 'a'], ['key', '20:00:08.000', 'b'], ['key', '20:00:16.000', 'c']]).stalls.length, 0);
  assert.equal(feed([['poll', '20:00:00.000'], ['key', '20:00:01.000', 'a'], ['key', '20:00:08.000', 'b'], ['key', '20:00:22.000', 'c']]).stalls.length, 1);
  // two keys long after the poll: not yet
  assert.equal(feed([['poll', '20:00:00.000'], ['key', '20:00:10.000', 'a'], ['key', '20:00:30.000', 'b']]).stalls.length, 0);
  // three quick keys (a poll may still be on its way): not yet
  assert.equal(feed([['poll', '20:00:00.000'], ['key', '20:00:01.000', 'a'], ['key', '20:00:01.300', 'b'], ['key', '20:00:01.600', 'c']]).stalls.length, 0);
  // no poll seen since this process started: not judged
  assert.equal(feed([['key', '20:00:00.000', 'a'], ['key', '20:00:10.000', 'b'], ['key', '20:00:20.000', 'c']]).stalls.length, 0);
  // a poll in between starts the count again
  assert.equal(feed([['poll', '20:00:00.000'], ['key', '20:00:01.000', 'a'], ['key', '20:00:02.000', 'b'], ['poll', '20:00:02.200'], ['key', '20:00:12.000', 'c']]).stalls.length, 0);
});
