// npm test     tools/deploy-nas (review round 1, item 16): its config guard and its syntax. Nothing is sent anywhere.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { at } from './snapshot/scratch.mjs';

const guard = (...a) => spawnSync(at('tools', 'deploy-nas-guard'), a, { encoding: 'utf8' }).status;

test('deploy-nas parses, and its config guard keeps a newer, different prod config', () => {
  assert.equal(spawnSync('bash', ['-n', at('tools', 'deploy-nas')]).status, 0);
  const dir = mkdtempSync(path.join(tmpdir(), 'neeo-guard-'));
  try {
    const f = path.join(dir, 'config.yaml');
    writeFileSync(f, 'room: { name: Lounge }\n');
    const t = Math.floor(Date.now() / 1000) - 1000;
    utimesSync(f, t, t);
    const same = createHash('sha256').update('room: { name: Lounge }\n').digest('hex');
    const other = createHash('sha256').update('room: { name: Changed on prod }\n').digest('hex');
    assert.equal(guard(f), 0, 'prod has none: copy');
    assert.equal(guard(f, same, String(t + 500)), 0, 'the same file: copy');
    assert.equal(guard(f, other, String(t - 500)), 0, 'prod differs but is older: copy');
    assert.equal(guard(f, other, String(t + 500)), 3, 'prod differs and is newer: keep it');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
