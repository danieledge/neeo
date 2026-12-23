// npm test     Reliability (21 Dec review): the crashes found then, replayed in a scratch copy of src/ in the fake house
// (test/snapshot/reliability.mjs: offline, dry-run), plus the firmware auto-install's fail-closed rules.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { writeAtomic, writeAtomicAsync, onExitFlush, flushAll } from '../src/safefile.js';
import { execFileSync } from 'node:child_process';
import { at, scratch } from './snapshot/scratch.mjs';

/** Run one case of the harness in a fresh scratch tree; its JSON answer. */
export function relCase(name, { options = '', extra = {}, configText } = {}) {
  const root = scratch({ config: { 'config.yaml': at('config.example.yaml') }, options });
  try {
    if (configText) writeFileSync(path.join(root, 'data', 'config.yaml'), configText);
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
  const health = r.answers.pop();
  for (const a of r.answers) assert.match(a, /^HTTP\/1\.1 400/);
  assert.match(health, /^HTTP\/1\.1 200/, 'the health check answers on :3000');
});

test('no usable brain address: gui_xml is answered 503 at once, never relayed to itself (round 1, item 1)', () => {
  for (const ip of ['', '127.0.0.1']) {
    // the config names no brain: an empty NEEO_BRAIN_IP no longer beats a brain.ip the file has (round 3, item 5)
    const r = relCase('no-brain-loop', { extra: { NEEO_BRAIN_IP: ip }, configText: 'room: { name: Lounge }\n' });
    assert.equal(r.crashed, undefined, r.crashed);
    assert.ok(r.unusable, `brain.ip "${ip}" is refused`);
    assert.match(r.first, /^HTTP\/1\.1 503/);
    assert.match(r.second, /^HTTP\/1\.1 503/);
  }
});

test('a request that carries the brain-hop header is refused, not relayed again', () => {
  const r = relCase('no-brain-loop', { extra: { NEEO_BRAIN_IP: '192.0.2.77' } });
  assert.equal(r.crashed, undefined, r.crashed);
  assert.equal(r.unusable, null);
  assert.match(r.hop, /^HTTP\/1\.1 503/);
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

test('writeAtomic / writeAtomicAsync replace a file whole and leave no temp file; flushers run once', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'neeo-atomic-'));
  try {
    const f = path.join(dir, 'state.json');
    writeFileSync(f, 'old');
    writeAtomic(f, '{"a":1}', { mode: 0o600 });
    assert.equal(readFileSync(f, 'utf8'), '{"a":1}');
    await writeAtomicAsync(new URL(`file://${f}`), '{"a":2}');
    assert.equal(readFileSync(f, 'utf8'), '{"a":2}');
    assert.throws(() => writeAtomic(path.join(dir, 'no', 'such', 'dir'), 'x'));
    assert.deepEqual(readdirSync(dir), ['state.json']);
    let n = 0; onExitFlush(() => { n++; }); flushAll(); flushAll();
    assert.equal(n, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ── firmware auto-install: fail closed (findings 2 and 3) ──
import { createFwAuto } from '../src/fwauto.js';
import { fwPatchOffer, fwPatchWhich } from '../src/fwpatch.js';

test('fw-patch: only a build word or `stock` offers an install; missing, off, empty or a typo offer nothing', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'neeo-fwp-'));
  try {
    const f = path.join(dir, 'fw-patch');
    assert.equal(fwPatchOffer(f), null, 'no file');
    for (const [txt, want] of [['off', null], ['', null], ['v1O', null], ['V10', null], ['stock\n', { build: null }], ['v10\n', { build: 'v10' }], ['on', { build: 'poc' }]]) {
      writeFileSync(f, txt);
      assert.deepEqual(fwPatchOffer(f), want, JSON.stringify(txt));
    }
    writeFileSync(f, 'off');
    assert.equal(fwPatchWhich(f), null, 'what is SERVED when asked is still stock');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

/** A remote that started with version v from IP and then sat on its dock polling every 30 s for 4 minutes. */
function dockedRemote(v, opts = {}) {
  let t = 1e12;
  const a = createFwAuto({ now: () => t, ...opts });
  a.started(v, '192.0.2.50', 'SERIAL', t);
  for (let i = 0; i < 8; i++) { t += 30_000; a.poll('192.0.2.50', t); }
  t += 1000;
  return { a, t: () => t };
}

test('fwauto: nothing offered (want null) never starts an install, even on the dock', () => {
  const { a } = dockedRemote('0.54.10');
  assert.equal(a.tr2version('stock', null, '192.0.2.50'), '0.54.10');
  assert.equal(a.state().armed, false);
  assert.equal(a.manifestVersion(null, '192.0.2.50'), '0.54.10');
});

test('fwauto: an install starts only once the offered build can be served', () => {
  let why = 'checking the firmware files';
  const { a } = dockedRemote('0.53.8', { servable: () => why });
  assert.equal(a.tr2version('v10', '0.54.10', '192.0.2.50'), '0.53.8', 'files not checked yet: no trigger');
  assert.equal(a.state().armed, false);
  assert.match(a.blocked('0.54.10', undefined, 'v10'), /checking/);
  why = null;
  assert.equal(a.tr2version('v10', '0.54.10', '192.0.2.50'), '0.54.10', 'files pass: the trigger');
  assert.equal(a.state().armed, true);
});

test('fwauto: state lost (fw-auto.json gone) takes the running version from fw-running, not 0.53.8', () => {
  const lost = createFwAuto({ fallbackRunning: () => '0.54.10' });
  assert.equal(lost.tr2version('v10', '0.54.10', '192.0.2.50'), '0.54.10');
  assert.equal(lost.manifestVersion('0.54.10', '192.0.2.50'), '0.54.10');
  assert.equal(createFwAuto({ fallbackRunning: () => 'nonsense' }).running(), '0.53.8');
  // a version the remote reports wins over the fallback
  const known = createFwAuto({ fallbackRunning: () => '0.54.10' });
  known.started('0.53.8', '192.0.2.50', 'S');
  assert.equal(known.running(), '0.53.8');
});

test('fwauto: its state file is written whole (no temp file left)', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'neeo-fwa-'));
  try {
    const file = path.join(dir, 'fw-auto.json');
    createFwAuto({ file }).started('0.54.10', '192.0.2.50', 'S');
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).running, '0.54.10');
    assert.deepEqual(readdirSync(dir), ['fw-auto.json']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('fwauto in the server: a build whose files are missing is never offered (standalone)', () => {
  const r = relCase('fw-no-files');
  assert.equal(r.crashed, undefined, r.crashed);
  assert.equal(r.first, '0.53.8');
  assert.equal(r.second, '0.53.8');
  assert.equal(r.armed, false);
  assert.match(r.why, /do not pass the checks/);
});

test('boot install: the small install gui_xml (no pictures, plain, root screen 0) while its window is open; ReloadGUI once after a failure', () => {
  const r = relCase('boot-install');
  assert.equal(r.crashed, undefined, r.crashed);
  if (r.skipped) return;
  assert.ok(r.direct.length < 139_000 - 19, 'out of the Generic300k slot class');
  assert.doesNotMatch(r.direct, /neeo\/c\//, 'no pictures');
  assert.match(r.direct, /startScreenId="0"/);
  assert.match(r.direct, /ChangeScreen\('0',1\)/, 'what pointed at the brain\'s start screen goes to 0');
  assert.match(r.direct, /popupStyle id="PowerOffConfirm"/);
  assert.match(r.direct, /Installing firmware/);
  assert.equal(r.gui.status, 200);
  assert.equal(r.gui.enc, null, 'not gzipped');
  assert.equal(r.gui.body, r.direct, 'the remote got the small one');
  assert.ok(r.reload1, 'the first guidata after the failure: ReloadGUI()');
  assert.ok(!r.reload2, 'only once');
  assert.equal(r.fullStatus, 200); assert.equal(r.fullEnc, 'gzip', 'after the window: our gui_xml again');
});

test('pickup: with no key or touch since the server started the idle time is unknown: no jump (was "idle 1797885095 s")', () => {
  const r = relCase('pickup-unknown-idle', { options: 'native pickup' });
  assert.equal(r.crashed, undefined, r.crashed);
  assert.equal(r.first, null);
  assert.ok(r.lines.some((l) => /^pickup: no key or touch seen since this server started/.test(l)), r.lines.join('\n'));
  assert.ok(r.lines.some((l) => /^pickup: idle 180 s/.test(l)), 'once a key is seen, the idle time counts again');
});

test('install mode: every gui_xml (the query-less one after a POWER hold too) is the small one; then the build and its crc; a failure goes back to the running crc and reloads', () => {
  const r = relCase('install-mode');
  assert.equal(r.crashed, undefined, r.crashed);
  if (r.skipped) return;
  assert.equal(r.before, 'v10', 'armed, but before the small gui_xml went: the running build');
  assert.equal(r.tBefore, '0.54.10');
  assert.ok(r.probe.small, 'the query-less fetch after a POWER hold got the small gui_xml'); assert.equal(r.probe.enc, null);
  assert.ok(r.probe.len < 139_000 - 19);
  assert.equal(r.after, 'v12', 'then the armed build\'s crc');
  assert.equal(r.tAfter, '0.54.12'); assert.equal(r.gEnc, null, 'no gzip');
  assert.ok(r.serialSmall, 'a fetch with a query too');
  assert.equal(r.failed, 'v10', 'a failure: the running build\'s crc again');
  assert.equal(r.tFailed, '0.54.10'); assert.ok(r.reload, 'ReloadGUI on the next guidata');
  assert.equal(r.fullEnc, 'gzip', 'our gui_xml again');
});

test('manifest crc: by default the running build (fw-running), never fw-patch\'s', () => {
  const r = relCase('served-default');
  assert.equal(r.crashed, undefined, r.crashed);
  assert.equal(r.running, 'v10'); assert.equal(r.stock, null, 'stock'); assert.equal(r.unknown, 'v12', 'not known: fw-patch, as before');
});

test('recovery offer (data/brain/fw-recovery = v13): any manifest offers v13 and its crc, stock recovery and bootloader; after the download the new app\'s check sees v13; its start ends it', () => {
  const r = relCase('recovery-offer', { extra: { REL_FW: at('data', 'firmware') } });
  assert.equal(r.crashed, undefined, r.crashed);
  if (r.skipped) return;
  assert.equal(r.armed, 'v13', 'armed once its files passed the checks');
  assert.equal(r.airkey, 'OK', 'the recovery\'s "is the brain alive" check: checkAirkey answered');
  assert.equal(r.zeroconf, 404, 'zero_conf_xml (only after an mDNS discovery, which this server does not announce)');
  assert.deepEqual(r.m1, { v: '0.54.13', crc: r.crc13 });
  assert.ok(r.app, 'the v13 image'); assert.ok(r.rec && r.bl, 'the stock recovery and bootloader bytes');
  assert.ok(r.fetched, 'the whole image went');
  assert.deepEqual(r.m2, { v: '0.54.13', crc: r.crc13 }, 'the new app\'s start-up check, before it reports its version: v13\'s own');
  assert.equal(r.running, 'v13', 'fw-running follows the start');
  assert.equal(r.about, 'v13', 'and the About screen in that start\'s own gui_xml already says it (22 Dec: it said v10)');
  assert.deepEqual(r.m3, { v: '0.54.13', crc: r.crc13 }, 'normal service: the running build');
  assert.equal(r.after, null);
});

test('standalone fallbacks: a gui_xml that does not build serves the last good one; a guidata part the checks refuse is left out', () => {
  const r = relCase('fallbacks');
  assert.equal(r.crashed, undefined, r.crashed);
  assert.ok(r.built, 'the made-up brain file builds');
  assert.ok(r.same, 'a build that throws serves the last good gui_xml');
  assert.equal(r.badOurs, '');
  assert.doesNotMatch(r.badBody, /neeo\/c\//);
  assert.match(r.badBody, /tr2version/);
  assert.match(r.threw ?? '', /placeholderText/, 'a refused answer without our part still throws (the brain part is wrong)');
});

test('dev/prod switch: with the upstream away the remote is answered here (not 502), and for a minute after', () => {
  const r = relCase('upstream-down');
  assert.equal(r.crashed, undefined, r.crashed);
  if (r.skipped) return;
  assert.equal(r.first, '200 OK');
  assert.equal(r.down, true);
  assert.equal(r.second, '200 OK');
});

test('a failed action says so on the remote (footer), not only in the log', () => {
  const r = relCase('action-fails', { extra: { NEEO_DRYRUN: '' } });
  assert.equal(r.crashed, undefined, r.crashed);
  assert.match(r.np, /Music did not respond/);
});

test('caches stay bounded: libCache, itemIndex, S.offered and seenHeaders have their caps in the code', () => {
  // guards against a cap being dropped in a merge (the caches themselves need Music Assistant and a remote to fill)
  const src = (f) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
  assert.match(src('controller.js'), /cap\(libCache, LIB_MAX\); cap\(itemIndex, INDEX_MAX\)/);
  assert.equal((src('ui.js').match(/if \(S\.offered\.size > 600\) pruneOffered\(t\)/g) ?? []).length, 3);
  assert.match(src('brain.js'), /if \(seenHeaders\.size >= 200\) seenHeaders\.clear\(\)/);
});

test('HA: a socket past auth_ok waiting on a slow get_states is not dropped as stuck', async () => {
  const { stuckBeforeReady } = await import('../src/ha.js');
  assert.equal(stuckBeforeReady({ connected: false, openedAt: 0, authedAt: 0, now: 31_000 }), true, 'no auth_ok after 30 s: stuck');
  assert.equal(stuckBeforeReady({ connected: false, openedAt: 0, authedAt: 0, now: 29_000 }), false);
  assert.equal(stuckBeforeReady({ connected: false, openedAt: 1, authedAt: 2_000, now: 45_000 }), false, 'authed: get_states has its own limit');
  assert.equal(stuckBeforeReady({ connected: true, openedAt: 0, authedAt: 0, now: 99_000 }), false);
});
