// npm test     Reliability (21 Dec review): the crashes found then, replayed in a scratch copy of src/ in the fake house
// (test/snapshot/reliability.mjs: offline, dry-run), plus the firmware auto-install's fail-closed rules.
import test from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { at, scratch } from './snapshot/scratch.mjs';

/** Run one case of the harness in a fresh scratch tree; its JSON answer. */
export function relCase(name, { options = '', extra = {} } = {}) {
  const root = scratch({ config: { 'config.yaml': at('config.example.yaml') }, options });
  try {
    const env = { PATH: process.env.PATH, HOME: root, TZ: 'Europe/London', LANG: 'C.UTF-8', NEEO_DRYRUN: '1', NEEO_THEME: 'night',
      MA_URL: 'http://ma.example', MA_TOKEN: 'reliability', ATV_BRIDGE_URL: 'http://atv.example', SNAP_ROOT: root, SNAP_SCENARIO: 'music',
      SNAP_TIME: String(Date.parse('2026-12-20T20:30:00Z')), REL_CASE: name, ...extra };
    const s = execFileSync(process.execPath, [at('test', 'snapshot', 'reliability.mjs')], { env, cwd: root, encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] });
    return JSON.parse(s.trim().split('\n').pop());
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('a request target new URL() cannot read is answered 400, and the server lives on', () => {
  const r = relCase('bad-url');
  assert.equal(r.crashed, undefined, r.crashed);
  assert.ok(r.ok);
  for (const a of r.answers) assert.match(a, /^HTTP\/1\.1 400/);
});

test('UDP: a send that fails (upstream name does not resolve) is logged, not a crash', () => {
  const r = relCase('udp-send-error');
  assert.equal(r.crashed, undefined, r.crashed);
  assert.ok(r.ok);
});

test('UDP: an action that throws (switch file not writable) is logged, not a crash', () => {
  const r = relCase('udp-action-throws');
  assert.equal(r.crashed, undefined, r.crashed);
  assert.ok(r.ok);
});

test('action ids naming Object built-ins (zzon.constructor, zzbk.hasOwnProperty) are not taken for screens', () => {
  const r = relCase('proto-ids');
  assert.equal(r.crashed, undefined, r.crashed);
  assert.deepEqual(r.seen, r.seen.map(() => 'home'));
});
