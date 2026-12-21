// node --test test/     Firmware that installs itself on the dock (src/fwauto.js, docs/FIRMWARE-V10.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFwAuto, withTr2version, DOCK_SPAN, QUIET, WINDOW, RETRY, FAIL_HOLD } from '../src/fwauto.js';

const S = 1000, M = 60 * S, IP = '10.0.0.5', SER = 'made-up-serial';
/** A fresh state machine with a clock we move; `on` = the switch. */
function make(t0 = 1_000_000_000, { on = true, busy = () => null } = {}) {
  let t = t0; const lines = [];
  const a = createFwAuto({ now: () => t, log: (l) => lines.push(l), enabled: () => on, busy });
  a.started('0.53.8', IP, SER);
  return { a, lines, at: () => t, go: (ms) => { t += ms; }, set on(v) { on = v; } };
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
