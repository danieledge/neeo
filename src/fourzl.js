import { readFileSync } from 'node:fs';
// The remote's image format (KNOWLEDGE 8e): 16-byte header '4ZL\0', w u16, h u16, raw size u32, then byte 12 = frame
// count (1), byte 13 = pixel format (0 = BGRA with straight alpha, 4 bytes; 1 = BGR, 3 bytes, opaque), two zero bytes;
// then one LZ4 block of the pixels. Compressed like the brain's own (its 100x80 icons are ~2 KB).
// The remote also decodes baseline JPEG (toJpeg) and PNG; it tells them apart by their first bytes.
import sharp from 'sharp';
import { Worker } from 'node:worker_threads';
import { availableParallelism } from 'node:os';
import { dither565, lz4Block, pack4zl } from './pixels.js';
export { dither565, lz4Block };

// rgb565: keep only the 5/6/5 bits a 16-bit panel can show; photos then compress a good deal better.
// bpp 3 (option word `rgb3`, round 12): header byte 13 = 1, the firmware's opaque 3-bytes-a-pixel format, B G R
// (the order uJPEG's output has in this firmware: its converter @ 0x0812c018 stores blue first; REMOTE-ASSETS 6). The
// picture must be opaque: any transparency is flattened onto black. Header byte 12 is the frame count (1).
// The 2-byte formats (2 to 8) are not written: their layout is not known.
// 17 Dec (option word `dither`): the panel is RGB565, so a smooth dark gradient (the Home hero art, the Now playing
// backdrop) shows bands. A 4x4 ordered (Bayer) dither before the cut to 5/6/5 bits spreads each step over a fine
// pattern instead. 4ZL only: dithering before JPEG made dark areas blotchy. The flag is part of every picture's URL hash (cards.js,
// nowplaying.js), so the remote fetches the dithered pictures instead of keeping its cached ones.
let dith = { at: 0, on: false };
export function ditherOn() {
  if (Date.now() - dith.at > 5000) {
    let on = false;
    try { on = /(^|\s)dither(\s|$)/.test(readFileSync(new URL('../data/brain/ui-options', import.meta.url), 'utf8')) || /(^|\s)dither(\s|$)/.test(process.env.NEEO_UI_OPTIONS ?? ''); } catch { /* no options */ }
    dith = { at: Date.now(), on };
  }
  return dith.on;
}
// 21 Dec: `raw` ({ width, height, channels }) when input is raw pixels (cards.js no longer makes a PNG of a card)
export async function to4zl(input, w, h, { rgb565 = false, bpp = 4, raw } = {}) {
  if (bpp !== 2 && bpp !== 3 && bpp !== 4) throw new Error(`4ZL: ${bpp} bytes a pixel is not supported`);
  let img = sharp(input, raw ? { raw } : undefined).resize(w, h, { fit: 'cover' }).toColourspace('srgb');
  const ch = bpp === 4 ? 4 : 3; // bpp 2 (RGB565, item 3): made from RGB in pack4zl
  img = ch === 3 ? img.flatten({ background: '#000000' }).removeAlpha() : img.ensureAlpha();
  const { data, info } = await img.raw().toBuffer({ resolveWithObject: true });
  if (info.channels !== ch || data.length !== w * h * ch) throw new Error(`4ZL: got ${info.channels} channels, ${data.length} B for ${w}x${h}x${bpp}`);
  return packOff(data, w, h, bpp, { dither: ditherOn(), rgb565 });
}

// 21 Dec: the pixel work (colour order, dither, LZ4: ~20 ms of plain JavaScript for a busy 448 x 392 photo) runs in a
// small pool of worker threads, so a picture no longer stalls the polls and keys behind it. Small pictures (under
// INLINE_PX pixels: the hand-off would cost more than the work) and a pool that fails stay on the event loop.
const INLINE_PX = 20_000, POOL = Math.max(1, Math.min(2, availableParallelism() - 1));
const pool = [];
let poolBroken = !!process.env.NEEO_NO_PIXEL_WORKERS, jobs = 0;
function worker() {
  if (pool.length < POOL) {
    const wk = new Worker(new URL('./pixel-worker.js', import.meta.url));
    wk.busy = 0; wk.waiting = new Map();
    wk.on('message', ({ id, out, error }) => { const p = wk.waiting.get(id); wk.waiting.delete(id); wk.busy--; if (!wk.busy) wk.unref(); error ? p.reject(new Error(error)) : p.resolve(Buffer.from(out.buffer, out.byteOffset, out.byteLength)); });
    wk.on('error', (e) => { poolBroken = true; for (const p of wk.waiting.values()) p.reject(e); wk.waiting.clear(); });
    wk.unref(); // after the listeners: adding a 'message' listener refs the port again, and a worker made but never
    // used (the second of the pool) then kept a test or a tool from exiting
    pool.push(wk);
  }
  return pool.reduce((a, b) => (b.busy < a.busy ? b : a));
}
export function packOff(data, w, h, bpp, opt) {
  if (poolBroken || w * h < INLINE_PX) return Promise.resolve(pack4zl(data, w, h, bpp, opt));
  const wk = worker(), id = ++jobs;
  return new Promise((resolve, reject) => {
    wk.waiting.set(id, { resolve, reject }); if (!wk.busy++) wk.ref();
    // a copy of only these pixels is moved (sharp's buffer may share a bigger pool)
    const ab = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
    wk.postMessage({ id, ab, w, h, bpp, opt }, [ab]);
  }).catch((e) => { poolBroken = true; throw e; });
}

/** Baseline JPEG for the remote (option word `jpeg`, round 12; REMOTE-ASSETS 6). Its decoder is uJPEG (KeyJ's small
 *  baseline decoder): sequential DCT with Huffman coding only, no progressive, no arithmetic coding. Written like the
 *  JPEGs in the firmware's own ROM: 8 bit, three components, 4:2:0, the standard Huffman tables (not optimised ones),
 *  JFIF header only. No restart markers (the ROM's files have them; uJPEG takes both). A JPEG has no transparency:
 *  whatever is not opaque is flattened onto `background`. Decoded on the remote it is 3 bytes a pixel (B G R). */
const JFIF = Buffer.from('ffe000104a46494600010100000100010000', 'hex'); // APP0 "JFIF" 1.1, no density, no thumbnail
export async function toJpeg(input, w, h, { quality = 76, background = '#000000', raw } = {}) {
  let src = sharp(input, raw ? { raw } : undefined).resize(w, h, { fit: 'cover' }).toColourspace('srgb').flatten({ background });
  // no dither before JPEG: its 8x8 blocks turn the fine pattern into blotches in dark areas (17 Dec, album backdrop)
  const j = await src
    .jpeg({ quality, progressive: false, chromaSubsampling: '4:2:0', optimiseCoding: false, mozjpeg: false, trellisQuantisation: false, overshootDeringing: false, optimiseScans: false })
    .toBuffer();
  // sharp leaves the JFIF header out; every JPEG in the firmware's ROM has one, so ours do too (18 bytes)
  return j[2] === 0xff && j[3] === 0xe0 ? j : Buffer.concat([j.subarray(0, 2), JFIF, j.subarray(2)]);
}
/** 'jpeg', '4zl' or null, from the first bytes (as the firmware's IdentifyAndCreateImageContent does). */
export const picKind = (buf) => (buf?.[0] === 0xff && buf[1] === 0xd8 ? 'jpeg' : buf?.toString('latin1', 0, 4) === '4ZL\0' ? '4zl' : null);
/** What makes a JPEG one the remote can decode: { ok, why, w, h, sof, sampling, restart, progressive }. */
export function jpegInfo(buf) {
  const r = { ok: false, why: '', w: 0, h: 0, sof: null, sampling: '', restart: 0, progressive: false, comps: 0, app: [] };
  if (picKind(buf) !== 'jpeg') { r.why = 'no SOI'; return r; }
  let i = 2, scans = 0;
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xff) { r.why = `no marker at ${i}`; return r; }
    const m = buf[i + 1];
    if (m === 0xd9) break;
    const len = buf.readUInt16BE(i + 2);
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      r.sof = m - 0xc0; r.progressive = m !== 0xc0; r.prec = buf[i + 4]; r.h = buf.readUInt16BE(i + 5); r.w = buf.readUInt16BE(i + 7); r.comps = buf[i + 9];
      r.sampling = Array.from({ length: r.comps }, (_, k) => `${buf[i + 11 + 3 * k] >> 4}x${buf[i + 11 + 3 * k] & 15}`).join(' ');
    } else if (m === 0xdd) r.restart = buf.readUInt16BE(i + 4);
    else if (m >= 0xe0 && m <= 0xef) r.app.push(m - 0xe0);
    if (m === 0xda) {
      scans++;
      let j = i + 2 + len;
      for (;;) { j = buf.indexOf(0xff, j); if (j < 0) { r.why = 'no EOI'; return r; } const n = buf[j + 1]; if (n === 0 || (n >= 0xd0 && n <= 0xd7)) { j += 2; continue; } break; }
      i = j; continue;
    }
    i += 2 + len;
  }
  r.scans = scans;
  r.why = r.sof !== 0 ? `SOF${r.sof} (not baseline)` : r.prec !== 8 ? `${r.prec} bit` : r.comps !== 3 ? `${r.comps} components` : r.sampling !== '2x2 1x1 1x1' ? `sampling ${r.sampling}` : scans !== 1 ? `${scans} scans` : r.app.some((a) => a !== 0) ? `APP${r.app.find((a) => a !== 0)} segment` : '';
  r.ok = !r.why;
  return r;
}

/** Decode a 4ZL image back to raw RGBA (for previews and checks). bpp = bytes a pixel in the file (4, or 3 for format 1). */
export function from4zl(buf) {
  if (buf.toString('latin1', 0, 4) !== '4ZL\0') throw new Error('not 4ZL');
  const w = buf.readUInt16LE(4), h = buf.readUInt16LE(6), n = buf.readUInt32LE(8), frames = buf[12], fmt = buf[13];
  const bpp = fmt === 0 ? 4 : fmt === 1 ? 3 : fmt === 2 ? 2 : 0;
  if (!bpp) throw new Error(`4ZL format ${fmt} not supported`);
  if (frames !== 1) throw new Error(`4ZL with ${frames} frames not supported`);
  if (n !== w * h * bpp) throw new Error(`4ZL raw size ${n} != ${w}x${h}x${bpp}`);
  const out = Buffer.alloc(n);
  let i = 16, o = 0;
  while (i < buf.length) {
    const tok = buf[i++];
    let lit = tok >> 4;
    if (lit === 15) { let b; do { b = buf[i++]; lit += b; } while (b === 255); }
    buf.copy(out, o, i, i + lit); i += lit; o += lit;
    if (i >= buf.length) break;
    const off = buf[i] | (buf[i + 1] << 8); i += 2;
    let m = (tok & 15) + 4;
    if ((tok & 15) === 15) { let b; do { b = buf[i++]; m += b; } while (b === 255); }
    for (let k = 0; k < m; k++, o++) out[o] = out[o - off];
  }
  if (o !== n) throw new Error(`4ZL size ${o} != ${n}`);
  if (bpp === 4) { for (let k = 0; k < n; k += 4) { const b = out[k]; out[k] = out[k + 2]; out[k + 2] = b; } return { w, h, data: out, bpp, raw: n }; }
  if (bpp === 2) { // RGB565 back to 8 bits a channel by bit replication (the firmware's 0x081200DA case 2 -> 0 does the same)
    const rgba = Buffer.alloc(w * h * 4);
    for (let k = 0, q = 0; k < n; k += 2, q += 4) { const v = out.readUInt16LE(k), r = v >> 11, g = (v >> 5) & 63, b = v & 31; rgba[q] = (r << 3) | (r >> 2); rgba[q + 1] = (g << 2) | (g >> 4); rgba[q + 2] = (b << 3) | (b >> 2); rgba[q + 3] = 255; }
    return { w, h, data: rgba, bpp, raw: n };
  }
  const rgba = Buffer.alloc(w * h * 4);
  for (let k = 0, q = 0; k < n; k += 3, q += 4) { rgba[q] = out[k + 2]; rgba[q + 1] = out[k + 1]; rgba[q + 2] = out[k]; rgba[q + 3] = 255; }
  return { w, h, data: rgba, bpp, raw: n };
}
/** Any picture we serve, decoded to raw RGBA: { w, h, data, kind, bpp (bytes a pixel once decoded on the remote), raw }. */
export async function decodePic(buf) {
  if (picKind(buf) === 'jpeg') {
    const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    return { w: info.width, h: info.height, data, kind: 'jpeg', bpp: 3, raw: info.width * info.height * 3 };
  }
  return { ...from4zl(buf), kind: '4zl' };
}
