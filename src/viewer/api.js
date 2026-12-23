// The viewer's API, under the setup page's login (src/admin/index.js hands every /admin/api/viewer/ request here only
// after the session cookie, and for a POST the page's own Origin and a JSON body, have been checked):
//   GET  /admin/api/viewer/gui            { xml, theme }: our gui_xml as the remote would get it now
//   POST /admin/api/viewer/reset          a fresh viewer session (Home, nothing pressed; live is the page's own switch)
//   GET  /admin/api/viewer/poll           { cur, content, els, push, log }: the viewer session's poll (session.js)
//   POST /admin/api/viewer/action         { id, live } -> what was (or would be) sent
//   GET  /admin/api/viewer/log            the whole viewer log
//   GET  /admin/api/viewer/pic/<16 hex>   a card as the remote gets it (4ZL or JPEG), decoded to PNG
//   GET  /admin/api/viewer/font/<name>    one of the remote's bitmap fonts, from a firmware image on this machine
import sharp from 'sharp';
import { render } from '../cards.js';
import { decodePic } from '../fourzl.js';
import { createFontStore } from './romfs.js';

/** deps: session() -> a promise of createViewerSession's object (asked for at the first request, so a server whose
 *  viewer is never opened loads no second ui.js), dataDir (URL of data/). */
export function createViewerApi({ session, dataDir }) {
  const fonts = createFontStore(dataDir);
  let failed = null, started = null;
  const ready = () => (started ??= Promise.resolve().then(session).catch((e) => { failed = e; return null; }));

  async function pic(res, hash) {
    const out = await render(hash).catch(() => null);
    if (!out) return false;
    const d = await decodePic(out.z);
    const png = await sharp(d.data, { raw: { width: d.w, height: d.h, channels: 4 } }).png().toBuffer();
    res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff', 'X-Neeo-Picture': `${d.kind} ${out.z.length}` }).end(png);
    return true;
  }

  /** Answers one request; `send(res, status, body)` is the admin page's JSON answer (with its secret check). */
  async function handle(req, res, url, { send, readBody }) {
    const p = url.pathname.slice('/admin/api/viewer/'.length);
    const m = req.method;
    const pm = /^pic\/([0-9a-f]{16})$/.exec(p);
    if (m === 'GET' && pm) { if (!(await pic(res, pm[1]))) send(res, 404, { error: 'no such picture' }); return; }
    const fm = /^font\/([a-z][a-z0-9]{1,15})$/.exec(p);
    if (m === 'GET' && fm) { const f = fonts.font(fm[1]); return f ? send(res, 200, { name: fm[1], ...f }) : send(res, 404, { error: `no firmware on this machine has the font ${fm[1]}` }); }
    const s = await ready();
    if (!s) return send(res, 503, { error: `the viewer could not start: ${failed?.message}` });
    if (m === 'GET' && p === 'gui') { let g; try { g = s.gui(); } catch (e) { return send(res, 503, { error: e.message }); } return send(res, 200, g); }
    if (m === 'GET' && p === 'poll') return send(res, 200, s.poll());
    if (m === 'GET' && p === 'log') return send(res, 200, { log: s.log() });
    if (m === 'POST' && p === 'reset') { await readBody(req, 1024); return send(res, 200, await s.reset()); }
    if (m === 'POST' && p === 'action') {
      const b = await readBody(req, 2048);
      return send(res, 200, s.action(b.id, b.live === true));
    }
    return send(res, m === 'GET' || m === 'POST' ? 404 : 405, { error: 'not found' });
  }
  return { handle, fonts };
}
