// The remote's own fonts for the viewer (src/viewer/), read from a firmware image on this machine: the app image's
// eCos ROMFS (tools/fw/neeofw.py describes it) holds /fonts/<name>.font.gz, the bitmap faces the firmware draws with
// (docs/REMOTE-ASSETS.md §3; tools/fw/neeofont.py parses them the same way). Read only, nothing is ever written.
// The fonts go only to a logged-in viewer page; the firmware files themselves never leave the machine.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

/** Every file of the ROMFS inside an app image, by path ('/fonts/normal.font.gz'). Throws if the image is not one. */
export function romfsFiles(img) {
  const at = img.indexOf(Buffer.from('ROMFS v1.0')) - 16;
  if (at < 0 || img.toString('latin1', at, at + 4) !== '.moR') throw new Error('no ROMFS in the image');
  const b = img.subarray(at), n = b.readUInt32LE(4), size = b.readUInt32LE(8);
  if (size > b.length) throw new Error('ROMFS size beyond the image');
  const node = (i) => {
    if (i >= n) throw new Error(`ROMFS node ${i} does not exist`);
    const o = 32 + 32 * i;
    return { dir: !!(b.readUInt32LE(o) & 1), size: b.readUInt32LE(o + 12), off: b.readUInt32LE(o + 20) };
  };
  const files = {};
  const walk = (i, path, depth) => {
    if (depth > 8) throw new Error('ROMFS too deep');
    const d = node(i);
    for (let p = 0; p < d.size;) {
      const child = b.readUInt32LE(d.off + p), next = b.readUInt32LE(d.off + p + 4);
      const end = b.indexOf(0, d.off + p + 8);
      const name = b.toString('latin1', d.off + p + 8, end);
      if (name !== '.' && name !== '..') {
        const c = node(child);
        if (c.dir) walk(child, `${path}/${name}`, depth + 1);
        else files[`${path}/${name}`] = b.subarray(c.off, c.off + c.size);
      }
      if (next <= p) throw new Error('ROMFS directory loops');
      p = next;
    }
  };
  walk(0, '', 0);
  return files;
}

/** A .font file (big-endian, REMOTE-ASSETS §3) as the viewer draws it: rows, spacing unit, the glyphs (code point ->
 *  [width, offset into the coverage bytes]), the kerning pairs ('a,b' -> adjust) and the coverage bytes (8 bits a
 *  pixel, glyph after glyph, each width x rows). */
export function parseFont(d) {
  const n = d.readUInt16BE(0), h = d.readUInt16BE(2), size = d.readUInt16BE(4), sp = d.readUInt16BE(6), idx = d.readUInt16BE(8);
  const woff = d.readUInt32BE(10), koff = d.readUInt32BE(14), kn = d.readUInt16BE(18);
  if (idx + 6 * n > d.length || koff + 2 * n > d.length || woff + n + 3 * kn > d.length) throw new Error('font tables outside the file');
  const base = koff + 2 * n, glyphs = {}, order = [], parts = [];
  let at = 0;
  for (let i = 0; i < n; i++) {
    const cp = d.readUInt16BE(idx + 6 * i), off = d.readUInt32BE(idx + 6 * i + 2), w = d[woff + i];
    if (base + off + w * h > woff) throw new Error(`glyph ${cp.toString(16)} runs into the width table`);
    glyphs[cp] = [w, at];
    order.push(cp);
    parts.push(d.subarray(base + off, base + off + w * h));
    at += w * h;
  }
  // kerning: the firmware's walk, from each glyph's index entry while the triple's first byte is that glyph
  const kern = {}, tri = d.subarray(woff + n, woff + n + 3 * kn);
  for (let i = 0; i < n && kn; i++) {
    let p = d.readUInt16BE(koff + 2 * i);
    if (p === 0xffff) continue;
    for (; p + 3 <= tri.length && tri[p] === i; p += 3) if (tri[p + 1] < n) kern[`${order[i]},${order[tri[p + 1]]}`] ??= tri.readInt8(p + 2);
  }
  return { h, size, sp, glyphs, kern, bits: Buffer.concat(parts).toString('base64') };
}

/** The fonts of the firmware the remote runs (data/brain/fw-running names its build), else of the newest build on
 *  this machine that has the font, else stock. dataDir: the server's data/ folder (a URL or a path ending in /). */
export function createFontStore(dataDir) {
  const fw = new URL('firmware/', dataDir);
  const cache = new Map(); // build -> { at, files } (an image is read once; ~1 MB)
  const images = () => {
    let running = null;
    try { running = readFileSync(new URL('brain/fw-running', dataDir), 'utf8').trim(); } catch { /* not known */ }
    let builds = [];
    try { builds = readdirSync(fw).filter((b) => /^(v\d+w?|poc|stock)$/.test(b) && existsSync(new URL(`${b}/neeo_release.bin`, fw))); } catch { /* no firmware here */ }
    const num = (b) => (b === 'stock' ? -1 : b === 'poc' ? 0 : Number(/\d+/.exec(b)[0]));
    builds.sort((a, b) => num(b) - num(a));
    return [...new Set([running === 'stock' || !running ? null : running, ...builds].filter((b) => b && builds.includes(b)))];
  };
  const filesOf = (build) => {
    const f = new URL(`${build}/neeo_release.bin`, fw);
    const mt = statSync(f).mtimeMs, hit = cache.get(build);
    if (hit?.at === mt) return hit.files;
    const files = romfsFiles(readFileSync(f));
    cache.set(build, { at: mt, files });
    return files;
  };
  return {
    /** { build, font } or null when no image on this machine has it. */
    font(name) {
      if (!/^[a-z][a-z0-9]{1,15}$/.test(String(name))) return null;
      for (const build of images()) {
        let files;
        try { files = filesOf(build); } catch { continue; }
        const gz = files[`/fonts/${name}.font.gz`];
        if (gz) return { build, font: parseFont(gunzipSync(gz)) };
      }
      return null;
    },
    builds: images
  };
}
