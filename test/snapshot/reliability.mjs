// Reliability harness (child process of test/reliability.test.mjs): the crashes found in the 21 Dec review, replayed on
// a scratch copy of src/ in the fake house (offline, dry-run). Never run it on the real tree.
// env: SNAP_ROOT and the fake house's variables, REL_CASE = which case. Prints one JSON line: { ok, ... }.
import http from 'node:http';
import net from 'node:net';

const { mod, ui, ROOT } = await import('./fake-house.mjs');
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
out({ ok: false, error: `unknown case ${CASE}` });
