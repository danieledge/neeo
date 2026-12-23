// Pre-rendered pieces of the remote's screens ("cards"): everything the firmware's two fonts and flat buttons can't
// draw (our type in Geist, Lucide icons, rounded art, scrims) is drawn here as an SVG, rasterised by sharp and served
// in the remote's 4ZL format at neeo/c/<hash>. The hash is of the whole description, so a card whose content changes
// gets a new URL and the remote's by-URL image cache turns over by itself.
//
// A card is { w, h, ops: [...], p?: true (photo: 5/6/5 colour, compresses better) }. Ops, drawn in order:
//   { o:'r', x,y,w,h, r, c, op, bo }                  rounded rectangle (bo: only the bottom corners rounded)
//   { o:'c', x,y, r, c }                              circle (centre x,y)
//   { o:'t', x,y, w, s, z, wt, c, a, ls, l, lh, f }   text: baseline y, width w, size z, weight wt, anchor a
//                                                     (start|middle|end), letter-spacing ls, up to l lines;
//                                                     f: 'b' Bricolage Grotesque (titles, 28 px and up), 'm' Geist
//                                                     Mono (numbers: times, volume, %), else Geist
//   { o:'i', n, x,y, z, c }                           Lucide icon n at x,y, size z
//   { o:'im', u, x,y,w,h, r, ic, op, ct, sc, cr }  (ct: whole picture on a blurred copy; sc: camera detail divisor;
//                                                     cr: fraction cut off the top of a camera picture first: the
//                                                     camera's own burned-in date and time)
//   { o:'im', u, x,y,w,h, r, ic, op }                 picture from source u (cover fit), corner radius r; ic = App
//                                                     Store icon (trim its grey rim)
//   { o:'sc', x,y,w,h, r, c, a0, a1 }                 vertical scrim from opacity a0 (top) to a1 (bottom)
//   { o:'g', x,y,w,h, c0, c1 }                        opaque vertical gradient c0 (top) to c1 (bottom): the page
//                                                     behind a card that is sent without transparency (q)
// q (round 12): how the card is sent. Absent: 4ZL, 4 bytes a pixel (B G R A), transparent where nothing is drawn.
//   'j' baseline JPEG, '3' 4ZL with 3 bytes a pixel: both opaque, so ui.js draws the page and the card's background
//   into such a card first (ib()). Either way the remote holds it at 3 bytes a pixel.
// Decoded size (w x h x 4, or x 3 with q) must fit the remote's image slots (KNOWLEDGE 8e): 32 k, 64 k, 139 k, 300 k,
// 720 k, 1.2 M bytes.
import sharp from 'sharp';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { onExitFlush, writeAtomic, writeAtomicAsync } from './safefile.js';
import { ICONS } from './icons.js';
import { cameraStill } from './providers/ha.js';
import { maUrl } from './ma.js';
import { imageSource } from './images.js';
import { to4zl, toJpeg, ditherOn } from './fourzl.js';
import { CAMERAS, DOORBELL, PORT, PUBLIC_HOST } from './config.js';

const PHOTO_BYTES = 120_000;
const SLOTS = [16, 512, 4096, 32768, 65536, 139000, 300000, 720000, 1200000];
export const slotFor = (w, h, bpp = 4) => SLOTS.find((s) => w * h * bpp <= s) ?? null;
/** Bytes a pixel of a card once the remote has decoded it: 3 for a JPEG (uJPEG's output) and for a 3-byte 4ZL. */
export const specBpp = (c) => (c?.q === '2' ? 2 : c?.q ? 3 : 4); // item 3: q '2' = RGB565
/** The decoded size of a card on the remote, which decides its image slot class. */
export const specBytes = (c) => c.w * c.h * specBpp(c);
let clog = () => {};
/** Where the bytes saved by `jpeg` and `rgb3` are logged (brain.js: data/brain/remote.log). */
export const setCardLog = (f) => { clog = f; };
const saved = new Map(); // hash -> { fmt, bytes }
/** { fmt: 'jpeg' | '4zl3', bytes } for a rendered card that was sent as JPEG or 3-byte 4ZL, else undefined. */
export const cardSaved = (url) => saved.get(String(url).split('/').pop());

const specs = new Map(); // hash -> card (insertion order = least recently offered first)
// The registry is kept in a file: the remote goes on asking for the pictures of screens it built before a restart of
// this server (again and again, if the answer is 404), so the hashes we handed out must stay good.
const SPECS_FILE = new URL('../data/brain/card-specs.json', import.meta.url);
try { for (const [h, c] of JSON.parse(readFileSync(SPECS_FILE, 'utf8'))) specs.set(h, c); } catch { /* none yet */ }
let saveTimer = null;
function saveSoon() {
  saveTimer ??= setTimeout(() => { saveTimer = null; writeAtomicAsync(SPECS_FILE, JSON.stringify([...specs]), { mode: 0o600 }).catch(() => {}); }, 3000).unref();
}
// a save still waiting at exit is written then (a restart used to lose the hashes handed out in its last 3 s)
onExitFlush(() => { if (!saveTimer) return; clearTimeout(saveTimer); saveTimer = null; writeAtomic(SPECS_FILE, JSON.stringify([...specs]), { mode: 0o600 }); });
const out = new Map(); // hash -> Promise<{ png, z }>
const sizes = new Map(); // hash -> bytes held in `out`
const sources = new Map(); // source -> { at, buf: Promise<Buffer> }
const touch = (map, k, v, max) => { map.delete(k); map.set(k, v); while (map.size > max) map.delete(map.keys().next().value); };

/** Register a card and return its URL path (relative to the brain root, as the remote wants it). */
export function card(c) {
  if (!slotFor(c.w, c.h, specBpp(c))) throw new Error(`card ${c.w}x${c.h} is larger than any image slot`);
  const hash = createHash('sha1').update(JSON.stringify(c) + (ditherOn() ? '|d3' : '')).digest('hex').slice(0, 16);
  const isNew = !specs.has(hash);
  touch(specs, hash, c, 900);
  if (isNew) saveSoon();
  return `neeo/c/${hash}`;
}
export const cardSpec = (hash) => specs.get(hash);
const zbytes = new Map(); // hash -> 4ZL bytes of a rendered card (kept after the picture itself is dropped)
/** The 4ZL size of a card URL once it has been rendered, else undefined. */
export const cardBytes = (url) => zbytes.get(String(url).split('/').pop());
export const cardStats = () => ({ specs: specs.size, rendered: out.size, sources: sources.size });

/** Render in the background so the picture is ready when the remote asks for it. */
// 21 Dec: renders by priority. A card the remote asks for (brain.js) and a card of the screen being built for it are
// drawn at once. Cards of the screens one press away (priority 1) and of the 20 s warm-up (priority 2) wait in a queue,
// at most BG_MAX drawn at a time, the nearer first: a burst of warm-up renders had held a real fetch from 18 to 163 ms.
const BG_MAX = 2, bgQueue = [[], [], []];
let bgPri = 0, bgRunning = 0;
/** Run fn with the cards it prewarms at background priority p (1 = next screens, 2 = warm-up). */
export function withPriority(p, fn) { const o = bgPri; bgPri = p; try { return fn(); } finally { bgPri = o; } }
function bgNext() {
  while (bgRunning < BG_MAX) {
    const h = bgQueue[1].shift() ?? bgQueue[2].shift();
    if (h == null) return;
    if (out.has(h) || !specs.has(h)) continue;
    bgRunning++;
    render(h).catch(() => {}).finally(() => { bgRunning--; bgNext(); });
  }
}
export function prewarm(url) {
  const h = url.split('/').pop();
  if (!specs.has(h) || out.has(h)) return;
  if (!bgPri) { render(h).catch(() => {}); return; }
  if (bgQueue[1].includes(h) || bgQueue[2].includes(h)) return;
  bgQueue[bgPri].push(h);
  if (bgQueue[bgPri].length > 300) bgQueue[bgPri].shift();
  bgNext();
}
export const bgPending = () => bgQueue[1].length + bgQueue[2].length + bgRunning;

/** { png, z } for a hash we offered, or null. png = RGBA PNG (previews), z = 4ZL (the remote). */
const BLUR_GAIN = { 0.6: 0.85, 1.1: 0.75, 1.8: 0.55, 2.6: 0.48 };
export function render(hash) {
  const c = specs.get(hash);
  if (!c) return Promise.resolve(null);
  let p = out.get(hash);
  if (!p) {
    p = (async () => {
      const { svg, missing } = await svgFor(c);
      // 21 Dec: the card is drawn to raw pixels, not to a PNG that to4zl / toJpeg decoded again straight away (and
      // that was kept in memory beside the picture the remote gets). Same pixels; a PNG only on request (cardPng).
      const { data: px, info } = await drawn(c, svg).raw().toBuffer({ resolveWithObject: true });
      const raw = { width: info.width, height: info.height, channels: info.channels };
      // a picture that could not be fetched: serve the card without it, but try again soon instead of keeping it
      if (missing) setTimeout(() => out.delete(hash), 5000);
      // Round 12. q 'j': a baseline JPEG (camera stills, covers, programme art: a quarter to a tenth of the 4ZL).
      // q '3': 4ZL with 3 bytes a pixel. Both are opaque (ui.js drew the page and the background into the card).
      // 21 Dec: the same picture is no longer encoded as 4-byte 4ZL as well just to log what was saved (that cost ~30 ms
      // a cover and stalled the event loop ~18 ms, before the remote got its picture): the log keeps format and size.
      const note = (fmt, z) => {
        saved.set(hash, { fmt, bytes: z.length }); if (saved.size > 2000) saved.delete(saved.keys().next().value);
        clog(`${hash} ${c.w}x${c.h} ${fmt} ${z.length} B, decoded ${specBytes(c)} B instead of ${c.w * c.h * 4}`);
      };
      if (c.q === 'j') {
        // big pictures (hero, album backdrop): fewer block artefacts. 21 Dec (the owner): 80, was 90: about a third fewer bytes,
        // ~30 ms less on the remote's Wi-Fi a big picture
        const j = await toJpeg(px, c.w, c.h, { quality: c.w * c.h >= 90_000 ? 80 : 76, raw });
        note('jpeg', j);
        return { z: j };
      }
      const bpp = c.q === '2' ? 2 : c.q === '3' ? 3 : 4;
      let z = await to4zl(px, c.w, c.h, { rgb565: !!c.p, bpp, raw });
      // a busy photo can pass the budget (STYLE 9.2: 120 kB a photo, 200 kB at most): soften it a little (LZ4 gains a
      // lot from that) rather than send a slow picture
      // (0.6 is hardly seen on this panel and is tried from 120 kB; the stronger 1.1 only above the 200 kB limit.
      // Measured on a grainy 300 px cover: 185 kB sharp, 167 at 0.6, 155 at 1.1; fewer colours band badly.)
      // (round 8: 1.8 and 2.6 added for other cards, and the size checked after the last step too. Not for camera
      // pictures: a noisy 448 x 336 one was still 310 kB after 1.1, and blurred further it is mush; ui.js sends a
      // camera's full-detail card only when it is under 200 kB, else half detail, see fullOk)
      // A half-detail camera picture (sc 2, each pixel doubled) is never blurred: blurring undoes the doubling that makes
      // it small (the Front camera's went from ~150 to 290 kB)
      const camCard = c.ops.some((o) => o.o === 'im' && String(o.u).startsWith('cam:'));
      const halfCam = c.ops.some((o) => o.o === 'im' && String(o.u).startsWith('cam:') && o.sc > 1);
      // 21 Dec: a level that cannot bring the picture under the next limit is not encoded at all (each try is a full
      // blur and 4ZL encode, ~20-40 ms): BLUR_GAIN is the most each level saved on test photos (448 x 392, from
      // smooth to grainy), so the level chosen is the one the old loop chose, with the hopeless rounds left out
      const levels = halfCam ? [0] : camCard ? [0.6, 1.1, 0] : [0.6, 1.1, 1.8, 2.6, 0], z0 = z.length;
      for (let i = 0; i < levels.length; i++) {
        const b = levels[i];
        if (z.length <= (c.p && b > 0 && b < 1 ? PHOTO_BYTES : 200_000) || !b) break;
        const next = levels[i + 1];
        if (next && z0 * BLUR_GAIN[b] > (c.p && next < 1 ? PHOTO_BYTES : 200_000)) continue;
        z = await to4zl(await sharp(px, { raw }).blur(b).png(P0).toBuffer(), c.w, c.h, { rgb565: !!c.p, bpp });
      }
      if (bpp === 3) note('4zl3', z); else if (bpp === 2) note('4zl2', z);
      return { z };
    })();
    p.catch(() => out.delete(hash));
  }
  touch(out, hash, p, 260);
  p.then((r) => {
    zbytes.set(hash, r.z.length);
    if (zbytes.size > 2000) zbytes.delete(zbytes.keys().next().value);
    // bounded by bytes as well as by count: camera snapshots are ~400 KB each (PNG + 4ZL) and a new one every few seconds
    sizes.set(hash, r.z.length);
    let total = 0;
    for (const [h, n] of sizes) { if (out.has(h)) total += n; else sizes.delete(h); }
    for (const h of out.keys()) { if (total <= 48e6 || h === hash) break; total -= sizes.get(h) ?? 0; out.delete(h); sizes.delete(h); }
  }, () => {});
  return p;
}

/** A card's raw RGBA pixels ({ data, width, height }, transparent where nothing is drawn): live.js lays one over each
 *  live camera frame (the name band, the LIVE badge, the edge). Drawn each call, not kept. */
export async function cardRaw(c) {
  const { data, info } = await drawn(c, (await svgFor(c)).svg).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}
/** A card as a PNG (this machine's ?png, to look at one): drawn again, not kept. */
export async function cardPng(hash) {
  const c = specs.get(hash);
  return c ? drawn(c, (await svgFor(c)).svg).png().toBuffer() : null;
}
/** A card's drawing. `cut` (24 Dec, Heating's number over its dial): the ops are drawn at the size cut.w x cut.h and the
 *  card is the part of it at (cut.x, cut.y), w x h: so its pixels are exactly that part of the picture drawn from the
 *  same ops (a gradient drawn moved by a few pixels came out a level apart here and there, which the cut to 16 bits can
 *  turn into a whole step). */
const drawn = (c, svg) => (c.cut ? sharp(Buffer.from(svg)).extract({ left: c.cut.x, top: c.cut.y, width: c.w, height: c.h }) : sharp(Buffer.from(svg)));

// ── picture sources ───────────────────────────────────────────────────
function allowed(u) {
  if (maUrl && u.startsWith(maUrl + '/')) return true; // Music Assistant's image proxy
  if (u.startsWith(`http://${PUBLIC_HOST}:${PORT}/img/`)) return true; // our own image server (Apple TV artwork), already keyed
  try {
    const h = new URL(u);
    // Sonos speakers serve the current track's art themselves: http://<LAN IP>:1400/getaa?…
    if (h.protocol === 'http:' && h.port === '1400' && h.pathname === '/getaa' && /^172\.24\.\d+\.\d+$/.test(h.hostname)) return true;
    return h.protocol === 'https:' && /(^|\.)(mzstatic\.com|scdn\.co|spotifycdn\.com|nflxso\.net)$/.test(h.hostname);
  } catch { return false; }
}
// Camera stills (round 8, ui.js "camera stills"): ui.js asks for a snapshot first and only shows it once it is here, so a
// failed refresh never becomes a blank picture. The last three of each camera are kept for the cards made from them.
const shotBufs = new Map(); // 'cam:<entity>|s<ms>' -> Promise<Buffer>
export function camShot(entity, key) {
  if (!CAMERAS.some((c) => c.id === entity) && entity !== DOORBELL.camera) return Promise.reject(new Error('bad camera'));
  const u = `cam:${entity}|${key}`;
  const p = cameraStill(entity).then((buf) => { if (buf.length < 1000) throw new Error('empty snapshot'); return buf; });
  shotBufs.set(u, p);
  p.catch(() => shotBufs.delete(u));
  const mine = [...shotBufs.keys()].filter((k) => k.startsWith(`cam:${entity}|`));
  while (mine.length > 3) shotBufs.delete(mine.shift());
  return p.then(() => true);
}
function source(u) {
  const shot = shotBufs.get(u);
  if (shot) return shot;
  const hit = sources.get(u);
  if (hit) { touch(sources, u, hit, 90); return hit.buf; }
  const buf = (async () => {
    if (u.startsWith('cam:')) {
      // cam:<entity>|<time bucket>: a snapshot through HA; the bucket makes a new card (and URL) when it should refresh
      const entity = u.slice(4).split('|')[0];
      if (!CAMERAS.some((c) => c.id === entity) && entity !== DOORBELL.camera) throw new Error('bad camera');
      return cameraStill(entity);
    }
    // asset:<name>: a picture shipped with the server (assets/<name>.png, e.g. the NEEO Reborn logo)
    if (u.startsWith('asset:')) {
      const name = u.slice(6);
      if (!/^[a-z0-9-]{1,40}$/.test(name)) throw new Error('bad asset');
      return readFileSync(new URL(`../assets/${name}.png`, import.meta.url));
    }
    if (!allowed(u)) throw new Error('source not allowed');
    // 21 Dec: our own /img pictures (Apple TV art, a media player's art, app icons) in-process, not over HTTP
    const own = await imageSource(u);
    if (own) return own;
    const r = await fetch(u, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`source ${r.status}`);
    return Buffer.from(await r.arrayBuffer());
  })();
  buf.catch(() => sources.delete(u));
  touch(sources, u, { buf }, 90);
  if (u.startsWith('cam:')) setTimeout(() => sources.delete(u), 10_000).unref(); // snapshots are big and never asked for twice
  return buf;
}

// ── SVG ───────────────────────────────────────────────────────────────
const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);
// Geist's advance widths, near enough to cut text with an ellipsis before it reaches the edge (a clip path catches the rest)
export function textWidth(s, z, wt = 500, f) {
  if (f === 'm') return String(s).length * 0.6 * z; // Geist Mono: every character 0.6 em
  let n = 0;
  for (const ch of String(s)) {
    n += /[iljI.,:;'|!]/.test(ch) ? 0.27 : /[ft()\[\]r\- ]/.test(ch) ? 0.36 : /[mwMW@%]/.test(ch) ? 0.88 : /[A-Z&]/.test(ch) ? 0.68 : /[0-9]/.test(ch) ? 0.6 : 0.55;
  }
  return n * z * (f === 'b' ? 1.04 : wt >= 600 ? 1.04 : 1); // Bricolage Bold at -0.02 em runs about as wide as Geist 600
}
export function fit(s, w, z, wt, f) {
  s = String(s ?? '');
  if (textWidth(s, z, wt, f) <= w) return s;
  while (s.length > 1 && textWidth(s + '…', z, wt, f) > w) s = s.slice(0, -1);
  return s.trimEnd() + '…';
}
function lines(s, w, z, wt, max, f) {
  const tw = (t) => textWidth(t, z, wt, f);
  if (max <= 1 || tw(s) <= w) return [fit(s, w, z, wt, f)];
  const words = String(s).split(/\s+/), res = [''];
  for (let i = 0; i < words.length; i++) {
    const cur = res.at(-1), next = cur ? cur + ' ' + words[i] : words[i];
    if (tw(next) <= w || !cur) res[res.length - 1] = next;
    else if (res.length < max) res.push(words[i]);
    else { res[res.length - 1] = fit(cur + ' ' + words.slice(i).join(' '), w, z, wt, f); return res; }
  }
  res[res.length - 1] = fit(res.at(-1), w, z, wt, f);
  return res;
}

// The three families of the house style. Installed in ~/.local/share/fonts/neeo: Geist 400/500/600, Bricolage
// Grotesque Regular/Bold (a 600 asks for Bold: there is no SemiBold file), Geist Mono Regular/Bold (500 gives Regular).
const FONTS = { g: 'Geist, DejaVu Sans, sans-serif', b: 'Bricolage Grotesque, Geist, DejaVu Sans, sans-serif', m: 'Geist Mono, DejaVu Sans Mono, monospace' };

// 21 Dec: pictures inside a card go to librsvg as PNG without compression (lossless either way, so the same pixels):
// deflate at the default level 6 cost ~9 ms for a 448 px picture, and librsvg only inflates it again
const P0 = { compressionLevel: 0 };
async function svgFor(c) {
  const defs = [], body = [];
  let n = 0, missing = false;
  for (const op of c.ops) {
    if (op.o === 'r' && op.bo) body.push(`<path d="M${op.x} ${op.y}H${op.x + op.w}V${op.y + op.h - op.r}a${op.r} ${op.r} 0 0 1 ${-op.r} ${op.r}H${op.x + op.r}a${op.r} ${op.r} 0 0 1 ${-op.r} ${-op.r}Z" fill="${op.c}"${op.op != null ? ` opacity="${op.op}"` : ''}/>`); // only the bottom corners rounded (a band at the foot of a picture)
    else if (op.o === 'r') body.push(`<rect x="${op.x}" y="${op.y}" width="${op.w}" height="${op.h}" rx="${op.r ?? 0}" fill="${op.c}"${op.op != null ? ` opacity="${op.op}"` : ''}/>`);
    else if (op.o === 'b') body.push(`<rect x="${op.x + 0.5}" y="${op.y + 0.5}" width="${op.w - 1}" height="${op.h - 1}" rx="${Math.max(0, (op.r ?? 0) - 0.5)}" fill="none" stroke="${op.c}" stroke-width="1"/>`); // 1 px inner border
    else if (op.o === 'c') body.push(`<circle cx="${op.x}" cy="${op.y}" r="${op.r}" fill="${op.c}"/>`);
    else if (op.o === 'svg') body.push(String(op.s)); // round 17: a drawn illustration (static SVG, our own; no outside pictures)
    else if (op.o === 't') {
      const a = op.a ?? 'start', wt = op.wt ?? 500, id = `k${n++}`;
      const x0 = a === 'middle' ? op.x - op.w / 2 : a === 'end' ? op.x - op.w : op.x;
      // Bricolage carries -0.02 em by itself (STYLE 3.2)
      const sp = op.ls ?? (op.f === 'b' ? -0.02 * op.z : 0);
      const ls = lines(op.up ? String(op.s).toUpperCase() : op.s, op.w - Math.max(0, sp) * 4, op.z, wt, op.l ?? 1, op.f);
      defs.push(`<clipPath id="${id}"><rect x="${x0}" y="${op.y - op.z * 1.2}" width="${op.w}" height="${op.z * 1.6 + (ls.length - 1) * (op.lh ?? op.z * 1.25)}"/></clipPath>`);
      ls.forEach((l, i) => body.push(`<text clip-path="url(#${id})" x="${op.x}" y="${op.y + i * (op.lh ?? op.z * 1.25)}" font-family="${FONTS[op.f] ?? FONTS.g}" font-weight="${wt}" font-size="${op.z}" fill="${op.c}" text-anchor="${a}"${sp ? ` letter-spacing="${sp}"` : ''}>${esc(l)}</text>`));
    } else if (op.o === 'i') {
      const ic = ICONS[op.n];
      if (ic) body.push(`<g transform="translate(${op.x} ${op.y}) scale(${op.z / 24})" fill="${ic.filled ? op.c : 'none'}" stroke="${op.c}" stroke-width="${op.sw ?? 2}" stroke-linecap="round" stroke-linejoin="round">${ic.inner}</g>`);
    } else if (op.o === 'g') {
      const id = `k${n++}`;
      defs.push(`<linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${op.c0}"/><stop offset="1" stop-color="${op.c1}"/></linearGradient>`);
      body.push(`<rect x="${op.x}" y="${op.y}" width="${op.w}" height="${op.h}" fill="url(#${id})"/>`);
    } else if (op.o === 'sc') {
      const id = `k${n++}`;
      defs.push(`<linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${op.c}" stop-opacity="${op.a0}"/><stop offset="1" stop-color="${op.c}" stop-opacity="${op.a1}"/></linearGradient>`);
      body.push(`<rect x="${op.x}" y="${op.y}" width="${op.w}" height="${op.h}" rx="${op.r ?? 0}" fill="url(#${id})"/>`);
    } else if (op.o === 'im') {
      // a picture that can't be fetched leaves its place empty (whatever was drawn before it shows): never fails the card
      const raw = await source(op.u).catch(() => null);
      if (!raw) { missing = true; continue; }
      let png;
      try {
        if (op.ic) {
          // App Store icons carry a light grey rim: cut 3% off each side before rounding
          const big = Math.round(op.w / 0.94), inset = Math.round((big - op.w) / 2);
          png = await sharp(raw).resize(big, big, { fit: 'cover' }).extract({ left: inset, top: inset, width: op.w, height: op.h }).png(P0).toBuffer();
        } else if (op.u.startsWith('cam:')) {
          // sensor noise costs LZ4 dearly, so a light blur. sc 2 = half the detail, each pixel doubled: about half the
          // bytes for the same place on the screen (live view on a slow link)
          const cam = async () => {
            if (!(op.cr > 0)) return sharp(raw);
            const m = await sharp(raw).metadata(), top = Math.round(m.height * op.cr);
            return sharp(raw).extract({ left: 0, top, width: m.width, height: m.height - top });
          };
          if (op.sc > 1) png = await sharp(await (await cam()).resize(Math.round(op.w / op.sc), Math.round(op.h / op.sc), { fit: 'cover' }).png(P0).toBuffer()).resize(op.w, op.h, { kernel: 'nearest' }).png(P0).toBuffer();
          else png = await (await cam()).resize(op.w, op.h, { fit: 'cover' }).blur(0.5).png(P0).toBuffer();
        } else if (op.ct) {
          // the whole picture, not a crop: a landscape TV still sits centred on a plain dark frame (21 Dec, the owner:
          // "plain dark background"; was a blurred, darkened copy of itself). A picture that is nearly the frame's
          // shape is simply cropped to fill.
          const m = await sharp(raw).metadata(), ar = m.width / m.height, far = op.w / op.h;
          if (Math.abs(ar / far - 1) < 0.12) png = await sharp(raw).resize(op.w, op.h, { fit: 'cover' }).png(P0).toBuffer();
          else {
            const back = await sharp({ create: { width: op.w, height: op.h, channels: 3, background: '#0c0d11' } }).png(P0).toBuffer();
            const front = await sharp(raw).resize(op.w, op.h, { fit: 'inside' }).png(P0).toBuffer();
            png = await sharp(back).composite([{ input: front, gravity: 'centre' }]).png(P0).toBuffer();
          }
        } else if (op.bl) {
          // round 17 (`heroart`): a soft backdrop from a picture's own colours (blurred, darkened), for text laid over it
          // (sharp applies one resize a pipeline: shrink first, then grow the small copy again and blur it)
          // 17 Dec: the blurred cover showed as hard green and magenta patches on the device. Now a calm wash: the
          // cover's average colour, darkened, fading left to right into near black (smooth, so `dither` keeps it clean)
          const { dominant } = await sharp(raw).stats(), k = op.br ?? 0.5;
          const [r, g, b] = [dominant.r, dominant.g, dominant.b].map((v) => Math.round(v * k));
          const col = `rgb(${r},${g},${b})`, end = `rgb(${Math.round(r * 0.25)},${Math.round(g * 0.25)},${Math.round(b * 0.25)})`;
          png = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${op.w}" height="${op.h}"><defs><linearGradient id="w" x1="0" y1="0" x2="1" y2="0.3"><stop offset="0" stop-color="${col}"/><stop offset="1" stop-color="${end}"/></linearGradient></defs><rect width="${op.w}" height="${op.h}" fill="url(#w)"/></svg>`)).png(P0).toBuffer();
        } else png = await sharp(raw).resize(op.w, op.h, { fit: 'cover' }).png(P0).toBuffer();
        // sc on any other picture: half the detail, each pixel doubled (a quick first picture, see ui.js quickPic)
        // and 4 bits a colour: it bands, but it is on screen for two seconds and LZ4 finds far more to repeat
        if (op.sc > 1 && !op.u.startsWith('cam:')) {
          const { data, info } = await sharp(png).resize(Math.round(op.w / op.sc), Math.round(op.h / op.sc), { fit: 'fill' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
          for (let i = 0; i < data.length; i++) data[i] = (data[i] & 0xf0) | 0x08;
          png = await sharp(data, { raw: info }).resize(op.w, op.h, { kernel: 'nearest', fit: 'fill' }).png(P0).toBuffer();
        }
      } catch { continue; }
      const id = `k${n++}`;
      defs.push(`<clipPath id="${id}"><rect x="${op.x}" y="${op.y}" width="${op.w}" height="${op.h}" rx="${op.r ?? 0}"/></clipPath>`);
      body.push(`<image clip-path="url(#${id})" x="${op.x}" y="${op.y}" width="${op.w}" height="${op.h}"${op.op != null ? ` opacity="${op.op}"` : ''} href="data:image/png;base64,${png.toString('base64')}"/>`);
    }
  }
  const W = c.cut?.w ?? c.w, H = c.cut?.h ?? c.h;
  return { svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><defs>${defs.join('')}</defs>${body.join('')}</svg>`, missing };
}
