// The remote's controller server.
//   /sim/            browser simulator of the NEEO remote (same screens the remote will get)
//   /api/screen?id=  screen model (JSON)       /api/popup?id=  popup model
//   POST /api/action { a }                     /api/events     server-sent events: change, popup, toast
//   /img/<key>/...   images for the remote (PNG)
//   :3000 + udp :3201  brain emulation for the real remote (src/brain.js; stage 1 relays to the real brain)
import { ICONS } from './icons.js';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PORT } from './config.js';
import { bus, run, startMusic, startHa, door } from './controller.js';
import { build, popup } from './screens.js';
import { handleImage } from './images.js';
import { startBrain } from './brain.js';

const SIM = fileURLToPath(new URL('../sim/', import.meta.url));
const TYPES = { '.woff2': 'font/woff2', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };
const clients = new Set();

function sse(type, data) {
  const msg = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) res.write(msg);
}
bus.on('change', (tags) => sse('change', [...tags]));
bus.on('popup', (p) => sse('popup', p));
bus.on('toast', (t) => sse('toast', t));

const json = (res, code, body) => res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(body));
async function body(req) {
  let s = '';
  for await (const c of req) { s += c; if (s.length > 10_000) throw new Error('too big'); }
  return s ? JSON.parse(s) : {};
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (await handleImage(req, res, url)) return;
    if (url.pathname === '/') { res.writeHead(302, { Location: '/sim/' }).end(); return; }
    if (url.pathname === '/api/icons') return json(res, 200, ICONS);
    if (url.pathname === '/api/screen') return json(res, 200, await build(url.searchParams.get('id') ?? 'home'));
    if (url.pathname === '/api/popup') {
      const id = url.searchParams.get('id');
      return json(res, 200, id === 'doorbell' && Date.now() > door.popupUntil ? null : popup(id));
    }
    if (url.pathname === '/api/action' && req.method === 'POST') {
      const { a } = await body(req);
      if (typeof a !== 'string' || a.length > 600) return json(res, 400, { ok: false, error: 'bad action' });
      try { await run(a); return json(res, 200, { ok: true }); }
      catch (e) { console.warn('[action]', a, e.message); return json(res, 200, { ok: false, error: e.message }); }
    }
    if (url.pathname === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(`event: hello\ndata: ${JSON.stringify({ popup: Date.now() < door.popupUntil ? 'doorbell' : null })}\n\n`);
      clients.add(res);
      const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
      req.on('close', () => { clearInterval(ping); clients.delete(res); });
      return;
    }
    if (url.pathname.startsWith('/sim/')) {
      const rel = normalize(url.pathname.slice(5) || 'index.html').replace(/^(\.\.[/\\])+/, '');
      const file = join(SIM, rel === '' || rel === '.' ? 'index.html' : rel);
      if (!file.startsWith(SIM)) return json(res, 404, {});
      const buf = await readFile(file).catch(() => null);
      if (!buf) return json(res, 404, {});
      res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' }).end(buf);
      return;
    }
    json(res, 404, { error: 'not found' });
  } catch (e) {
    console.error('[http]', url.pathname, e);
    json(res, 500, { error: e.message });
  }
});

startHa();
startBrain();
startMusic().catch((e) => console.warn('[ma] start', e.message));
server.listen(PORT, '0.0.0.0', () => console.log(`[neeo] listening on :${PORT}  simulator: http://localhost:${PORT}/sim/`));
