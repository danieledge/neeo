// npm test     tools/deploy-nas (review round 1, item 16): its config guard and its syntax. Nothing is sent anywhere.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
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
    const base = createHash('sha256').update('room: { name: Old }\n').digest('hex');
    assert.equal(guard(f), 0, 'prod has none: copy');
    assert.equal(guard(f, same, '', String(t + 500)), 0, 'the same file: copy');
    assert.equal(guard(f, other, '', String(t - 500)), 0, 'no record, prod differs but is older: copy');
    assert.equal(guard(f, other, '', String(t + 500)), 3, 'no record, prod differs and is newer: keep it');
    assert.equal(guard(f, base, base, String(t - 5000)), 0, 'prod still is the last deployed: copy, even with a newer local clock');
    assert.equal(guard(f, other, base, String(t - 5000)), 3, 'both changed (prod saved, local edited): keep prod even when its file looks older');
    assert.equal(guard(f, other, same, String(t + 500)), 5, 'prod changed, local equals the old deploy: keep prod, nothing lost (round 3, item 7)');
    assert.equal(guard(f, other, base, String(t + 500)), 3, 'prod changed and local changed too: keep prod, say so');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// Round 3, item 7: the whole script against a fake NAS (ssh runs the command here, under a scratch ROOT; docker is a stub).
function fakeDeploy(t, { prodConfig, deployedHash, build = 'ok', args = [] }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'neeo-deploy-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'repo'), root = path.join(dir, 'nas'), bin = path.join(dir, 'bin');
  mkdirSync(repo); mkdirSync(bin); mkdirSync(path.join(root, 'data'), { recursive: true });
  for (const f of ['src', 'sim', 'admin', 'assets', 'tools', 'deploy', 'package.json', 'package-lock.json', '.dockerignore']) if (existsSync(at(f))) cpSync(at(f), path.join(repo, f), { recursive: true });
  symlinkSync(at('node_modules'), path.join(repo, 'node_modules'));
  mkdirSync(path.join(repo, 'data'));
  writeFileSync(path.join(repo, 'data', 'config.yaml'), 'room: { name: Lounge }\n');
  writeFileSync(path.join(repo, '.gitignore'), 'data/\nnode_modules/\n');
  const run = (cmd, a) => spawnSync(cmd, a, { cwd: repo, encoding: 'utf8' });
  run('git', ['init', '-q']); run('git', ['add', '-A']); run('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'x']);
  writeFileSync(path.join(bin, 'ssh'), '#!/bin/bash\nshift\nexec bash -c "$1"\n'); chmodSync(path.join(bin, 'ssh'), 0o755);
  writeFileSync(path.join(bin, 'docker'), `#!/bin/bash\n[ "$2" = build ] && [ "${build}" = fail ] && exit 1\nexit 0\n`); chmodSync(path.join(bin, 'docker'), 0o755);
  if (prodConfig) writeFileSync(path.join(root, 'data', 'config.yaml'), prodConfig);
  if (deployedHash) writeFileSync(path.join(root, 'data', 'config.yaml.deployed-sha256'), deployedHash);
  const r = spawnSync('bash', [path.join(repo, 'tools', 'deploy-nas'), ...args], { cwd: repo, encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}`, HOME: dir, HA_URL: 'http://ha.example.invalid:8123', HA_TOKEN: 'x', NEEO_PROD_SSH: 'nas', NEEO_PROD_ROOT: root, NEEO_PROD_DOCKER: path.join(bin, 'docker') } });
  return { r, root, out: r.stdout + r.stderr };
}
const sha = (x) => createHash('sha256').update(x).digest('hex');

test('deploy-nas: prod saved on its setup page, local config unchanged since the last deploy: exit 0 with a note', (t) => {
  const mine = 'room: { name: Lounge }\n';
  const { r, root, out } = fakeDeploy(t, { prodConfig: 'room: { name: Edited on prod }\n', deployedHash: sha(mine) });
  assert.equal(r.status, 0, out);
  assert.match(out, /nothing to copy, nothing lost/);
  assert.equal(readFileSync(path.join(root, 'data', 'config.yaml'), 'utf8'), 'room: { name: Edited on prod }\n', "prod's config is kept");
});

test('deploy-nas: both changed still stops the config copy with exit 4', (t) => {
  const { r, out } = fakeDeploy(t, { prodConfig: 'room: { name: Edited on prod }\n', deployedHash: sha('room: { name: Older }\n') });
  assert.equal(r.status, 4, out);
  assert.match(out, /force-config/);
});

test('deploy-nas: a failed compose build says what was already copied, and exits 1', (t) => {
  const { r, root, out } = fakeDeploy(t, { build: 'fail' });
  assert.equal(r.status, 1, out);
  assert.match(out, /Already copied: the new code \(app\/\), neeo\.env and deploy\/\.env, data\/config\.yaml and its recorded hash/);
  assert.equal(existsSync(path.join(root, 'app', 'src')), true);
});
