// npm test     Review round 3: the relay's ReloadGUI is added only to a good answer, NEEO_BRAIN_IP= (empty) does not beat
// brain.ip, an unwritable data folder says who needs access, and the Status page drops null children.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { at, scratch } from './snapshot/scratch.mjs';

test('relay: ReloadGUI is added to a 200 answer ending in </update>, anything else is relayed unchanged (item 4)', async () => {
  const root = scratch({ config: { 'config.yaml': at('config.example.yaml') } });
  try {
    const script = `
      const { injectReload } = await import('./src/brain.js');
      const good = Buffer.from('<update><x/></update>\\n'), odd = Buffer.from('<html>oops</html>');
      const a = injectReload(good, 200, 7), b = injectReload(good, 500), c = injectReload(odd, 200);
      console.log(JSON.stringify({ a: a.toString(), same: [b === good, c === odd] })); process.exit(0);`;
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { env: { PATH: process.env.PATH, HOME: root, NEEO_CONFIG: path.join(root, 'data', 'config.yaml') }, cwd: root, encoding: 'utf8', timeout: 60_000 });
    const r = JSON.parse(out.trim().split('\n').pop());
    assert.equal(r.a, '<update><x/><pushAction actionID="7" callback="ReloadGUI()" /></update>');
    assert.deepEqual(r.same, [true, true], 'a non-200 answer and an unexpected body come back as they were');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an empty NEEO_BRAIN_IP does not override brain.ip (item 5)', () => {
  const root = scratch({ config: { 'config.yaml': at('config.example.yaml') } });
  try {
    const f = path.join(root, 'data', 'config.yaml');
    writeFileSync(f, 'room: { name: Lounge }\nbrain: { ip: 192.0.2.31 }\n');
    const run = (env) => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', "const c = await import('./src/config.js'); console.log(JSON.stringify(c.BRAIN.ip)); process.exit(0);"], { env: { PATH: process.env.PATH, HOME: root, NEEO_CONFIG: f, ...env }, cwd: root, encoding: 'utf8', timeout: 60_000 }).trim().split('\n').pop());
    assert.equal(run({ NEEO_BRAIN_IP: '' }), '192.0.2.31');
    assert.equal(run({ NEEO_BRAIN_IP: '192.0.2.40' }), '192.0.2.40', 'a set variable still wins');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an unwritable data folder: one line saying who needs access, then exit 1 (item 3)', async () => {
  const { ensureDataDir } = await import('../src/safefile.js');
  const lines = []; const orig = console.error; console.error = (l) => lines.push(l);
  let code = null;
  try { ensureDataDir('/nonexistent-ro/data', () => { throw Object.assign(new Error('read-only'), { code: 'EROFS' }); }, (c) => { code = c; }); }
  finally { console.error = orig; }
  assert.equal(code, 1);
  assert.match(lines[0], /must be writable by uid \d+/);
  assert.match(lines[0], /NEEO_UID:NEEO_GID/);
  ensureDataDir(path.join(at('data'), 'brain'), () => {}, () => assert.fail('a writable folder does not exit'));
});

test('Status leaves out null children, so no "null" card (item 1)', () => {
  const src = readFileSync(at('admin', 'admin.js'), 'utf8');
  assert.match(src, /body\.replaceChildren\(\.\.\.\[/);
  assert.match(src, /\]\.filter\(\(x\) => x != null && x !== false\)\)/);
});
