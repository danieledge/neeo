// node --test test/     Item 7: answer out -> socket closed, per kind, summarised (src/closelag.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { createCloseLag } from '../src/closelag.js';

test('closelag: time from the answer out to the client closing, per kind, with sizes; a reused socket is counted apart', async () => {
  const lines = [];
  const lag = createCloseLag({ log: (l) => lines.push(l) });
  const srv = http.createServer((req, res) => {
    const kind = req.url.startsWith('/pic') ? 'picture' : 'guidata', body = Buffer.alloc(kind === 'picture' ? 3000 : 500, 65);
    lag.track(kind, res, body.length);
    res.writeHead(200, { 'Content-Length': body.length }); res.end(body);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  // a client that reads the whole answer, waits `wait` ms and closes; or sends a second request on the same socket
  const get = (paths, wait) => new Promise((ok) => {
    const s = net.connect(port, '127.0.0.1');
    let got = '', i = 0;
    const next = () => s.write(`GET ${paths[i]} HTTP/1.1\r\nHost: x\r\n\r\n`);
    s.on('data', (d) => {
      got += d.toString('latin1');
      const len = paths[i].startsWith('/pic') ? 3000 : 500;
      const end = got.indexOf('\r\n\r\n');
      if (end >= 0 && got.length - end - 4 >= len) { got = ''; i++; if (i < paths.length) next(); else setTimeout(() => s.end(), wait); }
    });
    s.on('close', ok);
    next();
  });
  await get(['/pic'], 120);
  await get(['/guidata'], 20);
  await get(['/guidata', '/pic'], 60);
  await new Promise((r) => setTimeout(r, 50));
  lag.flush();
  srv.close();
  assert.equal(lines.length, 1);
  const l = lines[0];
  const pic = /picture n=2 p50=(\d+) p90=(\d+) max=(\d+)ms avg 3000B/.exec(l), gd = /guidata n=2 p50=(\d+) p90=\d+ max=\d+ms avg 500B reused=1/.exec(l);
  assert.ok(pic && gd, l);
  assert.ok(+pic[3] >= 100, `the 120 ms wait shows: ${l}`);
  assert.ok(+gd[1] < 100, l);
});
