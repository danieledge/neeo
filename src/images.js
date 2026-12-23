// Image service for the remote: cover art, camera snapshots, app tiles.
// Everything comes out as PNG at the exact size asked (the remote firmware has libpng; JPEG support is unknown).
// The remote cannot send auth headers, so URLs carry a random key (data/img-key, created on first run)
// instead: camera snapshots are never served to anyone who doesn't have it.
import sharp from 'sharp';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { ensureDataDir } from './safefile.js';
import { ha } from './ha.js';
import { cameraStill } from './providers/ha.js';
import { maUrl } from './ma.js';
import { artworkFor } from './atv.js';
import { themeByName } from './theme.js';
import { PORT, PUBLIC_HOST, CAMERAS, DOORBELL } from './config.js';

const DATA = new URL('../data/', import.meta.url);
ensureDataDir(DATA);
let key;
try { key = readFileSync(new URL('img-key', DATA), 'utf8').trim(); } catch { /* first run */ }
if (!key) { key = randomBytes(12).toString('hex'); try { writeFileSync(new URL('img-key', DATA), key, { mode: 0o600 }); } catch (e) { ensureDataDir(DATA, () => { throw e; }); } }

const base = `http://${PUBLIC_HOST}:${PORT}/img/${key}`;
const q = (o) => Object.entries(o).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');

/** URL builders used by the screens. */
export const img = {
  ma: (url, w, h = w) => (url ? `${base}/ma?${q({ u: url, w, h })}` : undefined),
  // Apple TV now-playing artwork from the native bridge; v = artwork hash so the cache turns over
  atv: (v, w, h = w) => `${base}/atv?${q({ v, w, h })}`,
  // the theme's page background (gradient + glow), as the remote can't draw gradients itself
  bg: (theme, w, h) => `${base}/bg?${q({ theme, w, h })}`,
  cam: (entity, w, h, t = Math.floor(Date.now() / 5000)) => `${base}/cam/${entity}?${q({ w, h, t })}`,
  // app tile in the theme: surface fill, ink name, the app's colour as a bar along the bottom (no brand-colour blocks)
  tile: (text, accent, w, h, bg = '#17181c', ink = '#f5f1e8') => `${base}/tile?${q({ text, accent, bg, ink, w, h })}`,
  // a media_player's own artwork (HA media_player proxy); v changes with the picture so caches turn over
  ent: (entity, w, h = w, v = '') => `${base}/ent/${entity}?${q({ w, h, v: String(v).slice(-16) })}`
};

const cache = new Map(); // url -> { at, buf }
const TTL = { ma: 6 * 3600_000, cam: 3000, tile: 24 * 3600_000, ent: 600_000 };
function cached(k, ttl, make) {
  const c = cache.get(k);
  if (c && Date.now() - c.at < ttl) return c.buf;
  const p = make().then((buf) => { cache.set(k, { at: Date.now(), buf: Promise.resolve(buf) }); return buf; });
  cache.set(k, { at: Date.now(), buf: p });
  p.catch(() => cache.delete(k));
  if (cache.size > 400) for (const [ck, cv] of cache) if (Date.now() - cv.at > 600_000) cache.delete(ck);
  return p;
}

const size = (v, d, max = 480) => Math.max(16, Math.min(max, Number(v) || d));
const toPng = (buf, w, h, fit = 'cover') => sharp(buf).resize(w, h, { fit, background: '#000000' }).png({ compressionLevel: 6, palette: false }).toBuffer();

function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]); }
function tileSvg(text, bg, w, h, accent, ink) {
  // name on the theme surface, accent bar at the bottom; wraps into up to two lines
  const words = String(text).split(/\s+/);
  const lines = [];
  for (const wd of words) { const l = lines.at(-1); if (l && (l + ' ' + wd).length <= 9) lines[lines.length - 1] = l + ' ' + wd; else lines.push(wd); }
  const longest = Math.max(...lines.slice(0, 2).map((l) => l.length), 1);
  // Geist 600 is narrower than bold DejaVu's 0.68em per character: keep the longest line inside 84% of the width
  const fs = Math.round(Math.min(h * (lines.length > 1 ? 0.2 : 0.24), (w * 0.84) / (longest * 0.68)));
  const y0 = h / 2 - ((lines.length - 1) * fs * 1.15) / 2 + fs * 0.35;
  const t = lines.slice(0, 2).map((l, i) => `<text x="${w / 2}" y="${y0 + i * fs * 1.15}" font-family="Geist, DejaVu Sans, sans-serif" font-weight="600" font-size="${fs}" fill="${esc(ink)}" text-anchor="middle">${esc(l)}</text>`).join('');
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="${esc(bg)}"/><rect x="${Math.round(w * 0.3)}" y="${h - 14}" width="${Math.round(w * 0.4)}" height="5" rx="2.5" fill="${esc(accent)}"/>${t}</svg>`);
}

/** 21 Dec: the original bytes behind one of our own /img URLs (kinds ma, atv, ent), for cards.js. A card used to fetch
 *  its picture from this very server over HTTP, which fetched the source, resized it and wrote a PNG (level 6, ~9 ms
 *  for 448 px), which the card decoded and resized again. Now the card gets the source bytes in-process and resizes
 *  once. The same checks as handleImage (key, allowed hosts, the bridge's artwork id). null = not one of these. */
export async function imageSource(u) {
  if (!String(u).startsWith(base + '/')) return null;
  const url = new URL(u), parts = url.pathname.split('/'), kind = parts[3], p = url.searchParams;
  if (parts[2] !== key) return null;
  if (kind === 'ma') {
    const src = p.get('u') ?? '';
    const okHost = (() => { try { const h = new URL(src); return h.protocol === 'https:' && /(^|\.)(mzstatic\.com|scdn\.co|spotifycdn\.com|nflxso\.net)$/.test(h.hostname); } catch { return false; } })();
    if (!(maUrl && src.startsWith(maUrl + '/')) && !okHost) throw new Error('bad source');
    return cached(`maraw|${src}`, TTL.ma, async () => {
      const r = await fetch(src, { signal: AbortSignal.timeout(8000) });
      if (!r.ok) throw new Error(`image ${r.status}`);
      return Buffer.from(await r.arrayBuffer());
    });
  }
  if (kind === 'atv') {
    const v = p.get('v');
    return cached(`atvraw|${v}`, TTL.ma, async () => { const raw = await artworkFor(v); if (!raw) throw new Error('artwork changed'); return raw; });
  }
  if (kind === 'ent') {
    const entity = parts[4] ?? '';
    if (!/^media_player\.[a-z0-9_]+$/.test(entity)) throw new Error('bad entity');
    const pic = ha.attr(entity, 'entity_picture');
    if (!pic) throw new Error('no picture');
    return cached(`entraw|${pic}`, TTL.ent, () => ha.fetchBuffer(pic));
  }
  return null;
}

/** Handle /img/<key>/... ; returns true when it answered. */
export async function handleImage(req, res, url) {
  const parts = url.pathname.split('/'); // ['', 'img', key, kind, ...]
  if (parts[1] !== 'img') return false;
  if (parts[2] !== key) { res.writeHead(404).end(); return true; }
  const kind = parts[3];
  const p = url.searchParams;
  try {
    let buf;
    if (kind === 'ma') {
      const u = p.get('u') ?? '';
      // MA's image proxy, or direct HTTPS from the artwork hosts MA and the App Store use, and Netflix's
      // (ha-dash's /api/netflix/now-playing art is the title page's og:image on *.nflxso.net)
      const okHost = (() => { try { const h = new URL(u); return h.protocol === 'https:' && /(^|\.)(mzstatic\.com|scdn\.co|spotifycdn\.com|nflxso\.net)$/.test(h.hostname); } catch { return false; } })();
      if (!(maUrl && u.startsWith(maUrl + '/')) && !okHost) throw new Error('bad source');
      const w = size(p.get('w'), 240), h = size(p.get('h'), w);
      buf = await cached(`ma|${u}|${w}|${h}`, TTL.ma, async () => {
        const r = await fetch(u, { signal: AbortSignal.timeout(8000) });
        if (!r.ok) throw new Error(`image ${r.status}`);
        return toPng(Buffer.from(await r.arrayBuffer()), w, h);
      });
    } else if (kind === 'cam') {
      const entity = parts[4] ?? '';
      // only the configured cameras, not every camera in HA
      if (!CAMERAS.some((c) => c.id === entity) && entity !== DOORBELL.camera) throw new Error('bad camera');
      const w = size(p.get('w'), 448), h = size(p.get('h'), 336, 800);
      buf = await cached(`cam|${entity}|${w}|${h}`, TTL.cam, async () => toPng(await cameraStill(entity), w, h));
    } else if (kind === 'bg') {
      const w = size(p.get('w'), 480), h = size(p.get('h'), 800, 800), t = themeByName(p.get('theme'));
      buf = await cached(`bg|${t.name}|${w}|${h}`, 24 * 3600_000, () =>
        sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><defs></defs>${t.bgSvg(w, h)}</svg>`)).png().toBuffer());
    } else if (kind === 'atv') {
      const w = size(p.get('w'), 240), h = size(p.get('h'), w);
      // only bytes the bridge confirms are artwork `v` (see artworkFor); a miss throws, so nothing wrong gets cached
      // fit=inside keeps the whole picture (within w x h) instead of cropping it to fill: the remote's TV art
      const fit = p.get('fit') === 'inside' ? 'inside' : 'cover';
      buf = await cached(`atv|${p.get('v')}|${w}|${h}|${fit}`, TTL.ma, async () => {
        const raw = await artworkFor(p.get('v'));
        if (!raw) throw new Error('artwork changed');
        return toPng(raw, w, h, fit);
      });
    } else if (kind === 'ent') {
      const entity = parts[4] ?? '';
      if (!/^media_player\.[a-z0-9_]+$/.test(entity)) throw new Error('bad entity');
      const w = size(p.get('w'), 240), h = size(p.get('h'), w);
      const pic = ha.attr(entity, 'entity_picture');
      if (!pic) throw new Error('no picture');
      const fit = p.get('fit') === 'inside' ? 'inside' : 'cover';
      buf = await cached(`ent|${pic}|${w}|${h}|${fit}`, TTL.ent, async () => toPng(await ha.fetchBuffer(pic), w, h, fit));
    } else if (kind === 'tile') {
      const w = size(p.get('w'), 140), h = size(p.get('h'), w);
      const text = (p.get('text') ?? '').slice(0, 40);
      const hex = (k, d) => (/^#[0-9a-f]{6}$/i.test(p.get(k) ?? '') ? p.get(k) : d);
      const bg = hex('bg', '#17181c'), accent = hex('accent', '#f4b860'), ink = hex('ink', '#f5f1e8');
      buf = await cached(`tile|${text}|${bg}|${accent}|${ink}|${w}|${h}`, TTL.tile, async () => sharp(tileSvg(text, bg, w, h, accent, ink)).png().toBuffer());
    } else throw new Error('unknown kind');
    res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': kind === 'cam' ? 'no-store' : 'max-age=3600' }).end(buf);
  } catch (e) {
    res.writeHead(502, { 'Content-Type': 'text/plain' }).end(String(e.message));
  }
  return true;
}
