// Reliability harness (child process of test/reliability.test.mjs): the crashes found in the 21 Dec review, replayed on
// a scratch copy of src/ in the fake house (offline, dry-run). Never run it on the real tree.
// env: SNAP_ROOT and the fake house's variables, REL_CASE = which case. Prints one JSON line: { ok, ... }.
import http from 'node:http';
import net from 'node:net';

const { mod, ui } = await import('./fake-house.mjs');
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
  await wait(100);
  out({ ok: true, answers });
}
out({ ok: false, error: `unknown case ${CASE}` });
