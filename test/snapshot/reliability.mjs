// Reliability harness (child process of test/reliability.test.mjs): the crashes found in the 21 Dec review, replayed on
// a scratch copy of src/ in the fake house (offline, dry-run). Never run it on the real tree.
// env: SNAP_ROOT and the fake house's variables, REL_CASE = which case. Prints one JSON line: { ok, ... }.
import http from 'node:http';
import net from 'node:net';

const { mod, ui, ROOT, advance } = await import('./fake-house.mjs');
import dgram from 'node:dgram';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const brainFile = (name) => path.join(ROOT, 'data', 'brain', name);
const out = (o) => { process.stdout.write(`${JSON.stringify(o)}\n`); process.exit(0); };
// a crash must show as a failed case, not as a dead child with no answer
process.on('uncaughtException', (e) => out({ ok: false, crashed: `uncaughtException: ${e.message}` }));
process.on('unhandledRejection', (e) => out({ ok: false, crashed: `unhandledRejection: ${e?.message ?? e}` }));

/** Raw request bytes to a server on `port`; resolves with the answer's status line. */
const raw = (port, text) => new Promise((resolve) => {
  const s = net.connect(port, '127.0.0.1', () => s.write(text));
  let got = '';
  s.on('data', (d) => { got += d; if (got.includes('\r\n')) { s.destroy(); resolve(got.split('\r\n')[0]); } });
  s.on('error', () => resolve(null)); s.on('close', () => resolve(got.split('\r\n')[0] || null));
});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const CASE = process.env.REL_CASE;
if (CASE === 'bad-url') {
  const brain = await mod('brain.js');
  const srv = http.createServer(brain.handle);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const answers = [];
  for (const target of ['//[', '//', '//x:99999', '//a b']) answers.push(await raw(srv.address().port, `GET ${target} HTTP/1.1\r\nHost: a\r\n\r\n`));
  answers.push(await raw(srv.address().port, 'GET /healthz HTTP/1.1\r\nHost: a\r\n\r\n'));
  await wait(100);
  out({ ok: true, answers });
}
if (CASE === 'udp-send-error') {
  // prod passing the remote on to a host whose name does not resolve: the send fails asynchronously
  writeFileSync(brainFile('upstream'), 'no-such-host.invalid\n');
  const brain = await mod('brain.js');
  const sock = dgram.createSocket('udp4'); // like the server's own: no 'error' listener of its own here
  brain.onUdp(Buffer.from('/shorturl/zzon.home.0'), { address: '192.0.2.10', port: 5000 }, sock);
  await wait(1500);
  sock.close();
  out({ ok: true });
}
if (CASE === 'udp-action-throws') {
  // an action whose switch file cannot be written (here: a folder where the file should be)
  writeFileSync(brainFile('mode'), 'ours\n');
  mkdirSync(brainFile('radio'));
  const brain = await mod('brain.js');
  const sock = dgram.createSocket('udp4');
  brain.onUdp(Buffer.from('/shorturl/zzfw.radio'), { address: '192.0.2.10', port: 5000 }, sock);
  await wait(100);
  sock.close();
  out({ ok: true });
}
if (CASE === 'proto-ids') {
  // action ids naming Object's own properties are not screens: the remote's screen stays the one it reported
  ui.uiAction('zzon.home.0');
  const seen = [];
  for (const id of ['zzon.constructor.0', 'zzon.toString', 'zzbl.constructor', 'zzleave.constructor', 'zzmn.valueOf', 'zzbk.hasOwnProperty']) {
    ui.uiAction(id); ui.uiGuidata(); seen.push(ui.uiCurrent());
  }
  out({ ok: true, seen });
}
if (CASE === 'fw-no-files') {
  // standalone, fw-patch names v10, but this server has no firmware files: the docked remote is never sent into an update
  writeFileSync(brainFile('standalone'), 'on\n');
  writeFileSync(brainFile('fw-patch'), 'v10\n');
  const brain = await mod('brain.js');
  brain.fwAuto.started('0.53.8', '192.0.2.50', 'SERIAL');
  for (let i = 0; i < 8; i++) { advance(30_000); brain.fwAuto.poll('192.0.2.50'); }
  advance(1000);
  const first = brain.fwAuto.tr2version('v10', '0.54.10', '192.0.2.50');
  await wait(300);
  const second = brain.fwAuto.tr2version('v10', '0.54.10', '192.0.2.50');
  out({ ok: true, first, second, armed: brain.fwAuto.state().armed, why: brain.fwAuto.blocked('0.54.10', undefined, 'v10') });
}
if (CASE === 'fallbacks') {
  // a made-up brain gui_xml with just what buildOursGui needs (never the real one: it holds the Wi-Fi password)
  const BRAIN = '<doc><keypadMapping></keypadMapping><header height="70"></header><guiConfig startScreenId="100" backgroundGradientColorTop="#FF000000" backgroundGradientColorBottom="#FF000000"/>'
    + '<appConfig powerSaveTimeout="30"/><font-styles></font-styles>'
    + '<popupStyle id="PowerOffConfirm"></popupStyle><popupStyle id="charging_screen"></popupStyle>'
    + '<screen id="loading"></screen><screen id="0"></screen><screen id="settings"></screen></doc>';
  const brain = await mod('brain.js');
  const good = brain.buildGuiOrLast(BRAIN, {});
  const again = brain.buildGuiOrLast(BRAIN.replace('<keypadMapping></keypadMapping>', ''), {}); // broken: the last good one
  let threw = null;
  const base = '<update><screenContent id="active"></screenContent><version tr2version="0.53.8"/></update>';
  const bad = brain.guidataBody(base, '', '<button image="neeo/c/0123456789abcdef" x="0"/>'); // our part breaks the checks
  try { brain.guidataBody(base.replace('</update>', '<button image="x"/></update>'), '', ''); } catch (e) { threw = e.message; }
  out({ ok: true, built: good.length > 1000, same: again === good, badBody: bad.body.toString(), badOurs: bad.ours, threw });
}
if (CASE === 'upstream-down') {
  // prod passing the remote on to a dev box that is away (here: a name that does not resolve): answered here, not 502
  const { networkInterfaces } = await import('node:os');
  const lan = Object.values(networkInterfaces()).flat().find((a) => a?.family === 'IPv4' && !a.internal)?.address;
  if (!lan) out({ ok: true, skipped: 'no LAN address to send from' });
  writeFileSync(brainFile('standalone'), 'on\n');
  writeFileSync(brainFile('upstream'), 'no-such-host.invalid\n');
  const brain = await mod('brain.js');
  const srv = http.createServer(brain.handle);
  await new Promise((r) => srv.listen(0, lan, r)); // only on this test's own port; a non-local sender, as the remote is
  const ask = () => new Promise((resolve) => http.get({ host: lan, port: srv.address().port, path: '/projects/checkAirkey' }, (r) => {
    let b = ''; r.on('data', (d) => { b += d; }); r.on('end', () => resolve(`${r.statusCode} ${b}`));
  }).on('error', (e) => resolve(`error ${e.message}`)));
  const first = await ask(), down = brain.upstreamDown(), second = await ask();
  srv.close();
  out({ ok: true, first, second, down });
}
if (CASE === 'action-fails') {
  // not dry: the action reaches the fake Music Assistant, which refuses every command; the remote's footer says so
  ui.uiAction('zzon.np.0');
  ui.uiAction('zznext');
  await wait(300);
  out({ ok: true, np: ui.uiGuidata({ peek: 'np' }) });
}
if (CASE === 'boot-install') {
  // 21 Dec: a boot install's window open (fw-auto.json as fwauto writes it): the remote's serial gui_xml gets the small
  // install gui_xml, plain; after a failure (reloadDue) the next guidata carries ReloadGUI(), once
  const { networkInterfaces } = await import('node:os');
  const lan = Object.values(networkInterfaces()).flat().find((a) => a?.family === 'IPv4' && !a.internal)?.address;
  if (!lan) out({ ok: true, skipped: 'no LAN address to send from' });
  const BRAIN = '<doc><keypadMapping></keypadMapping><header height="70"></header><guiConfig startScreenId="100" backgroundGradientColorTop="#FF000000" backgroundGradientColorBottom="#FF000000"/>'
    + '<appConfig powerSaveTimeout="30"/><font-styles></font-styles>'
    + '<popupStyle id="PowerOffConfirm"><button onClick="ChangeScreen(\'100\',1)"/></popupStyle><popupStyle id="charging_screen"></popupStyle>'
    + '<screen id="loading"></screen><screen id="0"></screen><screen id="settings"></screen><screen id="100"><button image="neeo/c/0123456789abcdef" placeholderText="x" placeholderTextColor="#FF000000"/></screen></doc>';
  writeFileSync(brainFile('standalone'), 'on\n');
  writeFileSync(brainFile('mode'), 'ours\n');
  writeFileSync(brainFile('upstream'), 'no-such-host.invalid\n');
  writeFileSync(brainFile('last-brain-gui.xml'), BRAIN);
  writeFileSync(brainFile('last-brain-guidata.xml'), '<update><screenContent id="active"></screenContent><version tr2version="0.54.10"/></update>');
  const st = { running: '0.54.10', ip: lan, serial: null, tries: [{ v: '0.54.12', at: Date.now(), build: 'v12', boot: true }], armedAt: Date.now(), armedFor: '0.54.12', armedBuild: 'v12', done: null, failed: [], appGets: 0, boot: true, bootTrigger: false, bootUsed: 0, reloadDue: false };
  writeFileSync(brainFile('fw-auto.json'), JSON.stringify(st));
  const brain = await mod('brain.js');
  const direct = brain.buildInstallGui(BRAIN);
  const srv = http.createServer(brain.handle);
  await new Promise((r) => srv.listen(0, lan, r));
  const get = (p) => new Promise((resolve) => http.get({ host: lan, port: srv.address().port, path: p, headers: { 'accept-encoding': 'gzip' } }, (r) => {
    const parts = []; r.on('data', (d) => parts.push(d)); r.on('end', () => resolve({ status: r.statusCode, enc: r.headers['content-encoding'] ?? null, body: Buffer.concat(parts).toString('utf8') }));
  }).on('error', (e) => resolve({ status: 0, body: e.message })));
  const gui = await get('/projects/home/tr2/gui_xml?serial=SERIAL&appversion=0.54.10&recversion=1.1.14&blversion=0.0.1&hwversion=1');
  brain.fwAuto.fail('test failure');
  const g1 = await get('/projects/home/tr2/guidata_xml');
  const g2 = await get('/projects/home/tr2/guidata_xml');
  const full = await get('/projects/home/tr2/gui_xml?serial=SERIAL&appversion=0.54.10&recversion=1.1.14&blversion=0.0.1&hwversion=1');
  srv.close();
  out({ ok: true, direct, gui, reload1: /ReloadGUI\(\)/.test(g1.body), reload2: /ReloadGUI\(\)/.test(g2.body), fullEnc: full.enc, fullStatus: full.status });
}
if (CASE === 'pickup-unknown-idle') {
  // 21 Dec: after a server start nothing says how long the remote was left alone: a wake jumps nowhere
  const lines = []; ui.setUiLog((l) => lines.push(l));
  const first = ui.pickupJump(Date.now());
  ui.uiAction('zzon.home.0'); ui.uiGuidata();
  advance(3 * 60_000);
  ui.pickupJump(Date.now());
  out({ ok: true, first, lines });
}
if (CASE === 'install-mode') {
  // 21 Dec 21:15: install mode armed (fw-auto.json as fwauto keeps it); fw-patch says v12, the remote runs v10
  const { networkInterfaces } = await import('node:os');
  const lan = Object.values(networkInterfaces()).flat().find((a) => a?.family === 'IPv4' && !a.internal)?.address;
  if (!lan) out({ ok: true, skipped: 'no LAN address to send from' });
  const BRAIN = '<doc><keypadMapping></keypadMapping><header height="70"></header><guiConfig startScreenId="100" backgroundGradientColorTop="#FF000000" backgroundGradientColorBottom="#FF000000"/>'
    + '<appConfig powerSaveTimeout="30"/><font-styles></font-styles>'
    + '<popupStyle id="PowerOffConfirm"></popupStyle><popupStyle id="charging_screen"></popupStyle>'
    + '<screen id="loading"></screen><screen id="0"></screen><screen id="settings"></screen></doc>';
  for (const [f, v] of [['standalone', 'on\n'], ['mode', 'ours\n'], ['upstream', 'no-such-host.invalid\n'], ['fw-patch', 'v12\n'], ['fw-running', 'v10\n'], ['last-brain-gui.xml', BRAIN],
    ['last-brain-guidata.xml', '<update><screenContent id="active"></screenContent><version tr2version="0.54.10"/></update>']]) writeFileSync(brainFile(f), v);
  const st = { running: '0.54.10', ip: lan, serial: null, tries: [], armedAt: 0, armedFor: null, armedBuild: null, done: null, failed: [], appGets: 0, inst: { build: 'v12', v: '0.54.12', at: Date.now(), gui: false, appGets: 0 }, installUsed: 1 };
  writeFileSync(brainFile('fw-auto.json'), JSON.stringify(st));
  const brain = await mod('brain.js');
  const srv = http.createServer(brain.handle);
  await new Promise((r) => srv.listen(0, lan, r));
  const get = (p) => new Promise((resolve) => http.get({ host: lan, port: srv.address().port, path: p, headers: { 'accept-encoding': 'gzip' } }, (r) => {
    const parts = []; r.on('data', (d) => parts.push(d)); r.on('end', () => resolve({ status: r.statusCode, enc: r.headers['content-encoding'] ?? null, body: Buffer.concat(parts).toString('utf8') }));
  }).on('error', (e) => resolve({ status: 0, body: e.message })));
  const tr2 = (b) => /tr2version="([^"]+)"/.exec(b)?.[1];
  const before = brain.fwServedBuild();
  const tBefore = tr2((await get('/projects/home/tr2/guidata_xml')).body);
  globalThis.__neeoPwLong = Date.now(); // the POWER hold just before (21:15): the query-less fetch is "not counted as a boot"
  const probe = await get('/projects/home/tr2/gui_xml');
  await wait(50);
  const after = brain.fwServedBuild();
  const g = await get('/projects/home/tr2/guidata_xml');
  const serial = await get('/projects/home/tr2/gui_xml?serial=SERIAL&appversion=0.54.10&recversion=1.1.14&blversion=0.0.1&hwversion=1');
  brain.fwAuto.appFetched(lan); brain.fwAuto.appFetched(lan);
  const failed = brain.fwServedBuild();
  const g2 = await get('/projects/home/tr2/guidata_xml');
  const full = await get('/projects/home/tr2/gui_xml?serial=SERIAL&appversion=0.54.10&recversion=1.1.14&blversion=0.0.1&hwversion=1');
  srv.close();
  out({ ok: true, before, tBefore, probe: { enc: probe.enc, small: /Installing firmware/.test(probe.body), len: probe.body.length }, after, tAfter: tr2(g.body), gEnc: g.enc,
    serialSmall: /Installing firmware/.test(serial.body), failed, tFailed: tr2(g2.body), reload: /ReloadGUI\(\)/.test(g2.body), fullEnc: full.enc });
}
if (CASE === 'served-default') {
  // no install on: the manifest's crc is the running build's (fw-running), not fw-patch's
  writeFileSync(brainFile('fw-patch'), 'v12\n'); writeFileSync(brainFile('fw-running'), 'v10\n');
  const brain = await mod('brain.js');
  const running = brain.fwServedBuild();
  writeFileSync(brainFile('fw-running'), 'stock\n');
  const stock = brain.fwServedBuild();
  writeFileSync(brainFile('fw-running'), 'nonsense\n');
  const unknown = brain.fwServedBuild();
  out({ ok: true, running, stock, unknown });
}
out({ ok: false, error: `unknown case ${CASE}` });
