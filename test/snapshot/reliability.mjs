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
out({ ok: false, error: `unknown case ${CASE}` });
