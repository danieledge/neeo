// node --test test/     Firmware that installs itself on the dock (src/fwauto.js, docs/FIRMWARE-V10.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFwAuto, withTr2version, DOCK_SPAN, QUIET, WINDOW, RETRY, FAIL_HOLD, BOOT_ARM, BOOT_DOCKED, LATE_LOG, INSTALL_ARM, INSTALL_MAX, RECOVERY_ARM, RECOVERY_MAX, RECOVERY_GETS, BOOT_STEP } from '../src/fwauto.js';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const S = 1000, M = 60 * S, IP = '10.0.0.5', SER = 'made-up-serial';
/** A fresh state machine with a clock we move; `on` = the switch. */
function make(t0 = 1_000_000_000, { on = true, busy = () => null, start = '0.53.8', file = null, servable = () => null } = {}) {
  let t = t0, word = null, iword = null, rword = null; const lines = [];
  const a = createFwAuto({ file, now: () => t, log: (l) => lines.push(l), enabled: () => on, busy, servable, bootWord: () => word, installWord: () => iword, recoveryWord: () => rword });
  a.started(start, IP, SER);
  return { a, lines, at: () => t, go: (ms) => { t += ms; }, set on(v) { on = v; }, arm: (w) => { word = w ? { word: w, at: t } : null; }, install: (w, at = t) => { iword = w ? { word: w, at } : null; }, recovery: (w, at = t) => { rword = w ? { word: w, at } : null; } };
}
/** A genuine boot as the remote does it (21 Dec 09:29): probe gui_xml, checkAirkey + manifest, then the serial fetch
 *  with no poll in between. Returns bootStart's answer. */
function boot(x, build, want, runs = '0.54.10') {
  x.go(20 * S); x.a.probe(IP); x.go(12 * S);
  x.a.started(runs, IP, SER);
  return x.a.bootStart(build, want, IP);
}
/** The remote polls every `gap` ms for `ms` (asleep on the dock: 30 s). */
function polls(x, ms, gap = 30 * S) { for (let s = 0; s < ms; s += gap) { x.go(gap); x.a.poll(IP); } }

test('fwauto: docked = polls going on for 2 minutes, no gap over 45 s, no key or poke for 150 s', () => {
  const x = make();
  assert.equal(x.a.docked(), false);
  polls(x, DOCK_SPAN + 60 * S);
  assert.equal(x.a.docked(), true);
  x.a.action(); polls(x, 60 * S);
  assert.equal(x.a.docked(), false, 'a key press: in the hand');
  polls(x, QUIET + 30 * S);
  assert.equal(x.a.docked(), true);
  x.go(50 * S);
  assert.equal(x.a.docked(), false, 'polls stopped (asleep off the dock)');
  const y = make(); polls(y, 4 * M, 60 * S);
  assert.equal(y.a.docked(), false, 'gaps of a minute are not the dock');
});

test('fwauto: guidata says the running version; once, docked and different, the offered one; the manifest follows', () => {
  const x = make();
  assert.equal(x.a.running(), '0.53.8', 'before any report: 0.53.8 (every build before v10)');
  assert.equal(x.a.tr2version('v10', '0.54.10', IP), '0.53.8', 'not docked: no trigger');
  assert.equal(x.a.manifestVersion('0.54.10', IP), '0.53.8');
  polls(x, 3 * M);
  assert.equal(x.a.tr2version('v10', '0.54.10', IP), '0.54.10', 'docked: the trigger');
  assert.equal(x.a.armed(), true);
  assert.equal(x.a.tr2version('v10', '0.54.10', IP), '0.53.8', 'only once');
  assert.equal(x.a.manifestVersion('0.54.10', IP), '0.54.10', 'inside the window the manifest offers it');
  assert.equal(x.a.manifestVersion('0.54.11', IP), '0.53.8', 'not another version');
  assert.equal(x.a.installing(), true);
  x.go(WINDOW + S);
  assert.equal(x.a.manifestVersion('0.54.10', IP), '0.53.8', 'after the window: the running version again');
  assert.equal(x.a.installing(), true, 'the crash guard still waits a little longer');
  x.go(10 * M);
  assert.equal(x.a.installing(), false);
});

test('fwauto: a start with the offered version ends the install; then nothing more is offered', () => {
  const x = make(); polls(x, 3 * M);
  x.a.tr2version('v10', '0.54.10', IP);
  x.go(2 * M);
  assert.equal(x.a.started("0.54.10", IP, SER), "v10");
  assert.equal(x.a.running(), '0.54.10'); assert.equal(x.a.armed(), false); assert.equal(x.a.installing(), false);
  polls(x, 5 * M);
  assert.equal(x.a.tr2version('v10', '0.54.10', IP), '0.54.10', 'the running version (no update: equal)');
  assert.equal(x.a.armed(), false);
  assert.equal(x.a.manifestVersion('0.54.10', IP), '0.54.10');
  assert.equal(x.a.blocked('0.54.10'), 'the remote already runs this version');
  // going back: stock (0.53.8) offered again installs the same way
  assert.equal(x.a.tr2version('stock', '0.53.8', IP), '0.53.8');
  assert.equal(x.a.armed(), true, 'stock is offered back as 0.53.8');
  assert.equal(x.a.started('0.53.8', IP, SER), 'stock');
});

test('fwauto: retries at most every 30 minutes and 3 times a day; the switch stops it; bad versions ignored', () => {
  const x = make(); polls(x, 3 * M);
  assert.equal(x.a.tr2version('v10', '0.54.10', IP), '0.54.10');
  x.go(WINDOW); polls(x, 3 * M);
  assert.equal(x.a.tr2version('v10', '0.54.10', IP), '0.53.8');
  assert.match(x.a.blocked('0.54.10'), /30 minutes/);
  x.go(RETRY); polls(x, 3 * M);
  assert.equal(x.a.tr2version('v10', '0.54.10', IP), '0.54.10', 'second try');
  x.go(RETRY + WINDOW); polls(x, 3 * M);
  assert.equal(x.a.tr2version('v10', '0.54.10', IP), '0.54.10', 'third try');
  x.go(RETRY + WINDOW); polls(x, 3 * M);
  assert.equal(x.a.tr2version('v10', '0.54.10', IP), '0.53.8');
  assert.match(x.a.blocked('0.54.10'), /3 times today/);
  const y = make(); y.on = false; polls(y, 3 * M);
  assert.equal(y.a.tr2version('v10', '0.54.10', IP), '0.53.8');
  assert.match(y.a.blocked('0.54.10'), /switched off/);
  assert.equal(y.a.started('nonsense', IP, SER), null); assert.equal(y.a.running(), '0.53.8');
  assert.equal(y.a.tr2version('v10', 'bad', IP), '0.53.8');
});

// v11 (docs/FIRMWARE-V11.md): going back is fw-patch v10, which a remote running 0.54.11 installs by itself on its dock
test('fwauto: a remote on v11 (0.54.11) offered v10 (0.54.10) installs it on the dock, and only there', () => {
  const x = make(); polls(x, 3 * M);
  assert.equal(x.a.tr2version('v11', '0.54.11', IP), '0.54.11', 'v11 offered: the trigger');
  x.go(2 * M); assert.equal(x.a.started('0.54.11', IP, SER), 'v11');
  polls(x, 3 * M);
  assert.equal(x.a.tr2version('v11', '0.54.11', IP), '0.54.11'); assert.equal(x.a.armed(), false, 'runs what is offered: nothing to do');
  x.go(RETRY);
  x.a.action(); polls(x, 60 * S);
  assert.equal(x.a.tr2version('v10', '0.54.10', IP), '0.54.11', 'in the hand: v10 is not offered yet');
  assert.equal(x.a.manifestVersion('0.54.10', IP), '0.54.11');
  polls(x, QUIET + 30 * S);
  assert.equal(x.a.tr2version('v10', '0.54.10', IP), '0.54.10', 'on the dock: the trigger for v10');
  assert.equal(x.a.manifestVersion('0.54.10', IP), '0.54.10');
  assert.equal(x.a.started('0.54.10', IP, SER), 'v10');
  assert.equal(x.a.running(), '0.54.10');
});

// v12 (docs/FIRMWARE-V12.md): going back is fw-patch v11, which a remote running 0.54.12 installs by itself on its dock
test('fwauto: a remote on v12 (0.54.12) offered v11 (0.54.11) installs it on the dock, and only there', () => {
  const x = make(); polls(x, 3 * M);
  assert.equal(x.a.tr2version('v12', '0.54.12', IP), '0.54.12', 'v12 offered: the trigger');
  x.go(2 * M); assert.equal(x.a.started('0.54.12', IP, SER), 'v12');
  polls(x, 3 * M);
  assert.equal(x.a.tr2version('v12', '0.54.12', IP), '0.54.12'); assert.equal(x.a.armed(), false, 'runs what is offered: nothing to do');
  x.go(RETRY);
  x.a.action(); polls(x, 60 * S);
  assert.equal(x.a.tr2version('v11', '0.54.11', IP), '0.54.12', 'in the hand: v11 is not offered yet');
  assert.equal(x.a.manifestVersion('0.54.11', IP), '0.54.12');
  polls(x, QUIET + 30 * S);
  assert.equal(x.a.tr2version('v11', '0.54.11', IP), '0.54.11', 'on the dock: the trigger for v11');
  assert.equal(x.a.manifestVersion('0.54.11', IP), '0.54.11');
  assert.equal(x.a.started('0.54.11', IP, SER), 'v11');
  assert.equal(x.a.running(), '0.54.11');
});

test('withTr2version: only the tr2version attribute changes', () => {
  const g = '<update><version tr2version="0.53.8" projectId="p" brainHostname="h"></version><screenContent id="active"/></update>';
  assert.equal(withTr2version(g, '0.54.10'), g.replace('0.53.8', '0.54.10'));
  assert.equal(withTr2version(g, 'x"y'), g);
  assert.equal(withTr2version('<update/>', '0.54.10'), '<update/>');
});

test('fwauto: only the remote counts: its address and serial; other hosts never arm, and fail closed', () => {
  const x = make();
  for (let s = 0; s < 4 * M; s += 30 * S) { x.go(30 * S); x.a.poll('10.0.0.9'); }
  assert.equal(x.a.docked(), false, 'polls from another host do not make the remote docked');
  for (let s = 0; s < 4 * M; s += 30 * S) { x.go(30 * S); x.a.poll('::ffff:10.0.0.5'); }
  assert.equal(x.a.docked(), true);
  assert.equal(x.a.tr2version('v10', '0.54.10', '10.0.0.9'), '0.53.8', 'another host never arms');
  assert.equal(x.a.tr2version('v10', '0.54.10', undefined), '0.53.8', 'no address: not the remote');
  assert.equal(x.a.armed(), false);
  assert.equal(x.a.started('0.53.8', '10.0.0.9', 'another-serial'), null, 'a start with another serial is ignored');
  assert.equal(x.a.state().ip, IP);
  assert.equal(x.a.tr2version('v10', '0.54.10', '10.0.0.5'), '0.54.10');
  assert.equal(x.a.manifestVersion('0.54.10', '10.0.0.9'), '0.53.8', 'the window is for the remote only');
  assert.equal(x.a.manifestVersion('0.54.10', '::ffff:10.0.0.5'), '0.54.10');
  assert.equal(x.a.started('0.54.10', '10.0.0.6', SER), 'v10', 'the same serial from a new address: still the remote');
  assert.equal(x.a.state().ip, '10.0.0.6');
  const y = createFwAuto({ now: () => 0 });
  y.poll('10.0.0.5');
  assert.equal(y.tr2version('v10', '0.54.10', '10.0.0.5'), '0.53.8', 'no start seen yet: no address, nothing counts');
  assert.equal(y.started('0.53.8', '10.0.0.5', null), null, 'a start without a serial is not taken');
});

// 21 Dec: v11's install ran out of memory on the remote and the 1 MB app was fetched 10 times
test('fwauto: the remote\'s "Out of memory" ends the window at once, loudly, and the build waits FAIL_HOLD', () => {
  const x = make(); polls(x, 3 * M);
  assert.equal(x.a.tr2version('v11', '0.54.11', IP), '0.54.11');
  x.a.remoteLog('Upgrade: New Firmware available', '10.9.9.9');
  x.a.remoteLog('ReadResponse: Failed to append http chunk!\nLogHttpResult: Giving up: Out of memory', '10.9.9.9');
  assert.equal(x.a.armed(), true, 'a log from another host counts for nothing');
  x.a.remoteLog('ReadResponse: Failed to append http chunk!\nLogHttpResult: Giving up: Out of memory\nDownloadBinaries: Failed to download NEEO image', IP);
  assert.equal(x.a.armed(), false);
  assert.equal(x.a.manifestVersion('0.54.11', IP), '0.53.8', 'the manifest says the running version again');
  assert.ok(x.lines.some((l) => /^FIRMWARE INSTALL FAILED: v11 .*Failed to append http chunk/.test(l)), x.lines.join('\n'));
  x.go(RETRY + M); polls(x, 3 * M);
  assert.match(x.a.blocked('0.54.11'), /its last install failed/);
  assert.equal(x.a.hold('0.54.11'), false, 'no hold for a build that waits');
  x.go(FAIL_HOLD); polls(x, 3 * M);
  assert.equal(x.a.blocked('0.54.11'), null, 'after FAIL_HOLD it may be offered again');
});

test('fwauto: a second whole fetch of the app in one window ends it (the first did not install)', () => {
  const x = make(); polls(x, 3 * M);
  x.a.tr2version('v11', '0.54.11', IP);
  x.a.appFetched(IP);
  assert.equal(x.a.armed(), true);
  x.a.appFetched(IP);
  assert.equal(x.a.armed(), false);
  assert.equal(x.a.state().failed.length, 1);
});

test('fwauto: an install waits for the remote\'s memory to be at rest (busy) and holds the extras meanwhile', () => {
  let busy = 'a picture went 10 s ago';
  const x = make(1_000_000_000, { busy: () => busy }); polls(x, 3 * M);
  assert.equal(x.a.hold('0.54.11'), true, 'docked and due: hold');
  assert.equal(x.a.tr2version('v11', '0.54.11', IP), '0.53.8', 'busy: not yet');
  busy = null;
  assert.equal(x.a.tr2version('v11', '0.54.11', IP), '0.54.11');
  assert.equal(x.a.hold('0.54.11'), true, 'armed: hold');
  assert.equal(x.a.hold('0.53.8'), true, 'armed: hold whatever is asked');
  const y = make(); assert.equal(y.a.hold('0.54.11'), false, 'not docked: no hold');
});

// 21 Dec, after v12's failure: an install offered at a genuine boot, before the interface is loaded
test('fwauto: a boot after being docked opens the window at once; the first guidata carries the trigger, once', () => {
  const x = make(1_000_000_000, { start: '0.54.10' }); polls(x, 4 * M);
  assert.equal(x.a.docked(), true);
  assert.equal(boot(x, 'v12', '0.54.12'), true);
  assert.equal(x.a.bootInstall(), true); assert.equal(x.a.hold('0.54.12'), true);
  assert.equal(x.a.manifestVersion('0.54.12', IP), '0.54.12', 'the manifest offers it in the window');
  assert.equal(x.a.tr2version('v12', '0.54.12', IP), '0.54.12', 'the first guidata: the trigger');
  assert.equal(x.a.tr2version('v12', '0.54.12', IP), '0.54.10', 'then the running version');
  assert.ok(x.lines.some((l) => /^firmware: BOOT INSTALL: .*seen on its dock/.test(l)), x.lines.join('\n'));
  x.go(3 * M);
  assert.equal(x.a.started('0.54.12', IP, SER), 'v12', 'the new build starts: done');
  assert.equal(x.a.bootInstall(), false); assert.equal(x.a.takeReload(), false, 'no reload after a good install (it fetches our gui_xml itself)');
});

test('fwauto: not a boot: a reload (polls before the serial fetch), a reconnect (no serial fetch), a late serial fetch', () => {
  const x = make(1_000_000_000, { start: '0.54.10' }); polls(x, 4 * M);
  x.a.probe(IP); x.go(5 * S); x.a.poll(IP); x.go(5 * S);
  assert.equal(x.a.bootStart('v12', '0.54.12', IP), false, 'a poll between: the interface was there (reload)');
  x.go(S);
  assert.equal(x.a.bootStart('v12', '0.54.12', IP), false, 'a serial fetch with no probe before (ReloadGUI)');
  x.a.probe(IP); x.go(2 * M);
  assert.equal(x.a.bootStart('v12', '0.54.12', IP), false, 'the probe too long ago');
  assert.equal(x.a.armed(), false);
  x.a.probe('10.9.9.9'); x.go(S);
  assert.equal(x.a.bootStart('v12', '0.54.12', '10.9.9.9'), false, 'another host never');
});

test('fwauto: a boot not seen on the dock installs nothing unless data/brain/fw-boot names the build (one boot per writing)', () => {
  const x = make(1_000_000_000, { start: '0.54.10' });
  assert.equal(boot(x, 'v12', '0.54.12'), false);
  assert.ok(x.lines.some((l) => /no install at this boot: a boot not seen on the dock/.test(l)), x.lines.join('\n'));
  x.arm('v11'); assert.equal(boot(x, 'v12', '0.54.12'), false, 'the word names another build');
  x.arm('v12'); x.go(BOOT_ARM + S); assert.equal(boot(x, 'v12', '0.54.12'), false, 'written too long ago');
  x.arm('v12');
  assert.equal(boot(x, 'v12', '0.54.12'), true, 'armed by hand');
  assert.ok(x.lines.some((l) => /BOOT INSTALL: .*armed by data\/brain\/fw-boot/.test(l)));
  x.a.appFetched(IP); x.a.appFetched(IP);
  assert.equal(x.a.armed(), false, 'a second app fetch: failed');
  assert.equal(x.a.takeReload(), true, 'ReloadGUI once after the failure'); assert.equal(x.a.takeReload(), false);
  assert.equal(boot(x, 'v12', '0.54.12'), false, 'the same writing of fw-boot is used up');
  x.arm('v12');
  assert.equal(boot(x, 'v12', '0.54.12'), true, 'written again: one more boot, despite the failure and the retry limit');
  x.on = false; x.a.fail('test'); x.arm('v12');
  assert.equal(boot(x, 'v12', '0.54.12'), false, 'the switch still stops it');
});

test('fwauto: after a failure the automatic boot install waits FAIL_HOLD; a boot window with no download ends with a reload', () => {
  const x = make(1_000_000_000, { start: '0.54.10' }); polls(x, 4 * M);
  assert.equal(boot(x, 'v12', '0.54.12'), true);
  x.a.fail('the remote says "Out of memory"');
  x.go(RETRY + M); polls(x, 4 * M);
  assert.equal(boot(x, 'v12', '0.54.12'), false);
  assert.ok(x.lines.some((l) => /no install at this boot: its last install failed/.test(l)));
  x.go(FAIL_HOLD); polls(x, 4 * M);
  assert.equal(boot(x, 'v12', '0.54.12'), true);
  x.go(WINDOW + S);
  assert.equal(x.a.takeReload(), true, 'the window ran out: back to our interface');
  assert.equal(x.a.armed(), false); assert.equal(x.a.takeReload(), false);
  assert.ok(x.lines.some((l) => /boot install window for v12 .*ended without an install/.test(l)));
});

test('fwauto: the remote\'s error log after the window closed is kept with the failure, or makes one', () => {
  const x = make(); polls(x, 3 * M);
  x.a.tr2version('v12', '0.54.12', IP);
  x.a.appFetched(IP); x.a.appFetched(IP);
  assert.equal(x.a.takeReload(), true, 'a failure asks for ReloadGUI');
  x.go(4 * M);
  x.a.remoteLog('ReadResponse: Failed to append http chunk!', IP);
  assert.equal(x.a.state().failed.length, 1);
  assert.equal(x.a.state().failed[0].remote, 'Failed to append http chunk');
  const y = make(); polls(y, 3 * M);
  y.a.tr2version('v12', '0.54.12', IP);
  y.go(WINDOW + 4 * M);
  y.a.remoteLog('LogHttpResult: Giving up: Out of memory', IP);
  assert.equal(y.a.state().failed.length, 1, 'no verdict in the window: the late log makes the failure');
  y.go(RETRY); polls(y, 3 * M);
  assert.match(y.a.blocked('0.54.12'), /its last install failed/);
  const z = make(); polls(z, 3 * M);
  z.a.tr2version('v12', '0.54.12', IP);
  z.go(WINDOW + LATE_LOG + M);
  z.a.remoteLog('LogHttpResult: Giving up: Out of memory', IP);
  assert.equal(z.a.state().failed.length, 0, 'too late to belong to that try');
});

// 21 Dec 21:15: INSTALL MODE (data/brain/fw-install), after the boot install never armed
test('install mode: armed by the word; nothing offered until the small gui_xml went; then the build, its crc, every poll', () => {
  const x = make(1_000_000_000, { start: '0.54.10' });
  assert.equal(x.a.servedBuild(), undefined, 'no mode, no window: the running build (brain.js reads fw-running)');
  x.install('v12');
  const m = x.a.install();
  assert.equal(m.build, 'v12'); assert.equal(m.v, '0.54.12');
  assert.ok(x.lines.some((l) => /^INSTALL MODE: armed for v12 \(0\.54\.12\)/.test(l)));
  assert.equal(x.a.hold('0.54.10'), true, 'no warm-up, layouts, pictures or gzip');
  assert.equal(x.a.installing(), true, 'the crash guard waits');
  assert.equal(x.a.tr2version('v10', '0.54.10', IP), '0.54.10', 'our full interface is still loaded: no trigger yet');
  assert.equal(x.a.manifestVersion('0.54.12', IP), '0.54.10');
  assert.equal(x.a.servedBuild(), undefined, 'and the running crc');
  x.a.installGui();
  assert.equal(x.a.manifestVersion('0.54.12', IP), '0.54.12');
  assert.equal(x.a.servedBuild(), 'v12');
  assert.equal(x.a.tr2version('v10', '0.54.10', IP), '0.54.12'); assert.equal(x.a.tr2version('v10', '0.54.10', IP), '0.54.12', 'every poll');
  assert.equal(x.a.tr2version('v10', '0.54.10', '10.9.9.9'), '0.54.10', 'another host: never');
  assert.equal(x.a.bootStart('v12', '0.54.12', IP), false, 'no boot install meanwhile');
  x.go(2 * M);
  assert.equal(x.a.started('0.54.12', IP, SER), 'v12', 'the remote starts with the armed version: installed');
  assert.ok(x.lines.some((l) => /^INSTALL MODE: v12 installed/.test(l)));
  assert.equal(x.a.install(), null); assert.equal(x.a.servedBuild(), undefined);
  assert.equal(x.a.manifestVersion('0.54.12', IP), '0.54.12', 'it runs it now');
  assert.equal(x.a.install(), null, 'the same writing of fw-install does not arm again');
});

test('install mode fails on a second app download or after 10 minutes: running version and crc again, ReloadGUI once', () => {
  const x = make(1_000_000_000, { start: '0.54.10' });
  x.install('v12'); x.a.install(); x.a.installGui();
  x.a.appFetched(IP);
  assert.ok(x.a.install(), 'one download: still on');
  x.a.appFetched(IP);
  assert.equal(x.a.install(), null);
  assert.ok(x.lines.some((l) => /^INSTALL MODE FAILED: v12 \(0\.54\.12\): the remote fetched the app image 2 times/.test(l)), x.lines.join('\n'));
  assert.equal(x.a.servedBuild(), undefined, 'the running build\'s crc');
  assert.equal(x.a.manifestVersion('0.54.12', IP), '0.54.10');
  assert.equal(x.a.tr2version('v12', '0.54.12', IP), '0.54.10');
  assert.equal(x.a.takeReload(), true); assert.equal(x.a.takeReload(), false);
  const y = make(1_000_000_000, { start: '0.54.10' });
  y.install('v12'); y.a.install(); y.a.installGui();
  y.go(INSTALL_MAX - S); assert.ok(y.a.install());
  y.go(2 * S); assert.equal(y.a.install(), null, '10 minutes without the new version');
  assert.ok(y.lines.some((l) => /^INSTALL MODE FAILED: .*10 minutes/.test(l)));
  assert.equal(y.a.servedBuild(), undefined); assert.equal(y.a.takeReload(), true);
});

test('install mode: not armed for an old word, a build without its own version, the running build, the switch off, files not servable', () => {
  const x = make(1_000_000_000, { start: '0.54.10' });
  x.install('v12', x.at() - INSTALL_ARM - S); assert.equal(x.a.install(), null);
  x.install('v9'); assert.equal(x.a.install(), null);
  x.install('v10'); assert.equal(x.a.install(), null, 'it runs v10 already');
  x.on = false; x.install('v12'); assert.equal(x.a.install(), null); x.on = true;
  let no = 'checking the firmware files';
  const y = make(1_000_000_000, { start: '0.54.10', servable: () => no });
  y.install('v12'); assert.equal(y.a.install(), null);
  no = null; assert.ok(y.a.install(), 'armed once the files pass');
});

test('install mode survives the remote\'s restarts and this server\'s (kept in fw-auto.json)', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'neeo-inst-'));
  try {
    const file = path.join(dir, 'fw-auto.json');
    const x = make(1_000_000_000, { start: '0.54.10', file });
    x.install('v12'); x.a.install(); x.a.installGui(); x.a.appFetched(IP);
    x.a.started('0.54.10', IP, SER); // a restart on the old build (the bootloader has not run yet): still on
    assert.ok(x.a.install());
    const y = make(1_000_000_000 + M, { start: '0.54.10', file }); // the server restarted
    assert.equal(y.a.install()?.build, 'v12'); assert.equal(y.a.servedBuild(), 'v12');
    assert.equal(y.a.started('0.54.12', IP, SER), 'v12');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// 21 Dec 21:51: the RECOVERY OFFER (data/brain/fw-recovery), for the bootloader menu's recovery mode
const REC_IP = '10.0.0.77'; // a manifest from another address still gets the offer; downloads count from the remote's only
test('recovery offer: armed by the word; every manifest offers the build and its files, whoever asks; guidata never', () => {
  const x = make(1_000_000_000, { start: '0.54.10' });
  x.go(5 * M); // the remote is off: nothing from it for minutes
  x.recovery('v13');
  const r = x.a.recovery();
  assert.equal(r.build, 'v13'); assert.equal(r.v, '0.54.13');
  assert.ok(x.lines.some((l) => /^RECOVERY OFFER: armed for v13 \(0\.54\.13\); the remote runs 0\.54\.10/.test(l)));
  assert.equal(x.a.servedBuild({ ip: REC_IP, kind: 'neeo.xml' }), 'v13');
  assert.equal(x.a.manifestVersion('0.54.13', REC_IP), '0.54.13');
  assert.equal(x.a.manifestVersion('0.54.13', IP), '0.54.13');
  assert.equal(x.a.servedBuild({ ip: REC_IP, kind: 'neeo_release.bin' }), 'v13');
  assert.equal(x.a.tr2version('v10', '0.54.10', IP), '0.54.10', 'guidata never triggers the app');
  assert.equal(x.a.install(), null); assert.equal(x.a.bootStart('v13', '0.54.13', IP), false, 'no other window meanwhile');
  assert.equal(x.a.installing(), true); assert.equal(x.a.hold('0.54.10'), true);
  x.a.appFetched(IP); x.a.appDone(IP, 'v13');
  assert.ok(x.lines.some((l) => /^RECOVERY OFFER: the whole v13 app image went to 10\.0\.0\.5/.test(l)));
  // the new app's first start: probe, then its start-up integrity check asks the manifest BEFORE the serial fetch
  x.go(90 * S); x.a.probe(IP);
  assert.equal(x.a.servedBuild({ ip: IP, kind: 'neeo.xml' }), 'v13', 'after the download: v13\'s crc even with the app awake');
  assert.equal(x.a.manifestVersion('0.54.13', IP), '0.54.13', 'so v13\'s integrity check sees its own version');
  assert.equal(x.a.started('0.54.13', IP, SER), 'v13', 'installed');
  assert.ok(x.lines.some((l) => /^RECOVERY OFFER: v13 installed/.test(l)));
  assert.equal(x.a.recovery(), null); assert.equal(x.a.servedBuild({ ip: IP, kind: 'neeo.xml' }), undefined, 'the running build (fw-running = v13)');
  assert.equal(x.a.running(), '0.54.13'); assert.equal(x.a.manifestVersion('0.54.13', IP), '0.54.13');
  assert.equal(x.a.recovery(), null, 'the same writing of fw-recovery does not arm again');
});

test('recovery offer: no time window (22 Dec 19:49): the manifest right after the app\'s last poll is offered too; the log tells the app\'s start from the recovery\'s pattern', () => {
  const x = make(1_000_000_000, { start: '0.54.10' });
  x.recovery('v13'); x.a.recovery();
  x.a.poll(IP); x.go(55 * S);
  assert.equal(x.a.servedBuild({ ip: IP, kind: 'neeo.xml' }), 'v13', 'the manifest and the image files: one build');
  assert.equal(x.a.manifestVersion('0.54.13', IP), '0.54.13');
  assert.ok(x.lines.some((l) => /^RECOVERY OFFER: manifest 0\.54\.13 to 10\.0\.0\.5: no gui_xml probe before it: the recovery mode/.test(l)), x.lines.join('\n'));
  x.go(M); x.a.probe(IP); x.go(BOOT_STEP - S);
  assert.equal(x.a.manifestVersion('0.54.13', IP), '0.54.13');
  assert.ok(x.lines.some((l) => /^RECOVERY OFFER: manifest 0\.54\.13 to 10\.0\.0\.5: the app's start/.test(l)));
  x.a.started('0.54.10', IP, SER);
  assert.ok(x.a.recovery(), 'the app booted: the offer waits for the recovery mode');
  x.a.appFetched(REC_IP); x.a.appDone(REC_IP, 'v13');
  assert.equal(x.a.recovery().gets, 0, 'a fetch from another address does not count (security review)');
  assert.equal(x.a.recovery().fetched, 0);
});

test('recovery offer ends: a start with another version after the download, 30 minutes, 4 downloads, an old or unknown word', () => {
  const x = make(1_000_000_000, { start: '0.54.10' });
  x.recovery('v13'); x.a.recovery(); x.a.appFetched(IP); x.a.appDone(IP, 'v13');
  assert.equal(x.a.started('0.54.10', IP, SER), null);
  assert.equal(x.a.recovery(), null);
  assert.ok(x.lines.some((l) => /^RECOVERY OFFER FAILED: v13 \(0\.54\.13\): the remote started with 0\.54\.10/.test(l)));
  assert.equal(x.a.manifestVersion('0.54.13', REC_IP), '0.54.10'); assert.equal(x.a.servedBuild({ ip: REC_IP, kind: 'neeo.xml' }), undefined);
  // the fallback: the word written again, then the bootloader menu's OK installs /flash/image (v13, written by the
  // recovery): the new app boots (probe, then its manifest) and must see its own version, not the old build's
  x.go(2 * M); x.recovery('v13'); assert.ok(x.a.recovery());
  x.a.probe(IP);
  assert.equal(x.a.manifestVersion('0.54.13', IP), '0.54.13', 'a booting app is not held back');
  assert.equal(x.a.started('0.54.13', IP, SER), 'v13');
  const y = make(1_000_000_000, { start: '0.54.10' });
  y.recovery('v13'); y.a.recovery(); y.go(RECOVERY_MAX - S); assert.ok(y.a.recovery());
  y.go(2 * S); assert.equal(y.a.recovery(), null, '30 minutes without a download');
  const z = make(1_000_000_000, { start: '0.54.10' });
  z.recovery('v13'); z.a.recovery(); z.a.appDone(IP, 'v13');
  z.go(RECOVERY_MAX - S); assert.ok(z.a.recovery(), 'after the download, until a start');
  z.go(2 * S); assert.equal(z.a.recovery(), null, '30 minutes after the download without a start');
  const w = make(1_000_000_000, { start: '0.54.10' });
  w.recovery('v13'); w.a.recovery();
  for (let i = 1; i < RECOVERY_GETS; i++) w.a.appFetched(IP);
  assert.ok(w.a.recovery(), 'the recovery may try again');
  w.a.appFetched(IP); assert.equal(w.a.recovery(), null);
  const v = make(1_000_000_000, { start: '0.54.10' });
  v.recovery('v13', v.at() - RECOVERY_ARM - S); assert.equal(v.a.recovery(), null);
  v.recovery('v9'); assert.equal(v.a.recovery(), null);
  v.recovery('v10'); assert.equal(v.a.recovery(), null, 'it runs v10 already');
  v.on = false; v.recovery('v13'); assert.equal(v.a.recovery(), null); v.on = true;
  v.recovery('v13'); v.a.appDone(IP, 'v12'); assert.equal(v.a.recovery().fetched, 0, 'another build\'s image is not the download');
});

test('recovery offer replaces install mode, and survives this server\'s restart (kept in fw-auto.json)', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'neeo-rec-'));
  try {
    const file = path.join(dir, 'fw-auto.json');
    const x = make(1_000_000_000, { start: '0.54.10', file });
    x.install('v12'); assert.ok(x.a.install());
    x.recovery('v13'); assert.equal(x.a.install(), null, 'install mode ended');
    assert.equal(x.a.recovery().build, 'v13'); x.a.appDone(IP, 'v13');
    const kept = JSON.parse(readFileSync(file, 'utf8')).rec;
    assert.equal(kept.build, 'v13'); assert.ok(kept.fetched);
    const y = make(1_000_000_000 + M, { start: '0.54.13', file }); // the server restarted; then the remote starts with v13
    assert.ok(y.lines.some((l) => /^RECOVERY OFFER: v13 installed/.test(l)));
    assert.equal(y.a.recovery(), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
