// The pixel work of a 4ZL picture with no native code (21 Dec, split out of fourzl.js): colour order, dither, the cut
// to 5/6/5 bits and LZ4. Pure functions, so pixel-worker.js runs them off the event loop.
// stride (bytes in a row of pixels): the same place in the row above is tried as a second match candidate, and the
// longer of the two wins. Rows that repeat (flat areas, pixel-doubled quick pictures) then cost a few bytes each;
// the output is ordinary LZ4 either way.
export function lz4Block(src, stride = 0) {
  // 21 Dec: the output goes into one buffer sized for the worst case (all literals) instead of a JS array a byte at a
  // time, and the 4-byte reads are inlined: 43 -> 15 ms on a noisy 448 x 392 photo, byte for byte the same output
  // (test/perf.test.mjs keeps the old encoder to compare with). It runs on the event loop, so this is also how long a
  // poll can wait behind a picture.
  const n = src.length, out = Buffer.allocUnsafe(n + Math.ceil(n / 255) + 16), table = new Int32Array(1 << 16).fill(-1);
  const LAST_LITERALS = 5, MF_LIMIT = 12;
  const r32 = (i) => (src[i] | (src[i + 1] << 8) | (src[i + 2] << 16) | (src[i + 3] << 24)) >>> 0;
  let o = 0;
  const putLen = (len) => { while (len >= 255) { out[o++] = 255; len -= 255; } out[o++] = len; };
  const mlen = (r, i, cur) => { if (r32(r) !== cur) return 0; let l = 4; while (i + l < n - LAST_LITERALS && src[r + l] === src[i + l]) l++; return l; };
  let anchor = 0, i = 0;
  while (i + MF_LIMIT < n) {
    const cur = r32(i), h = (Math.imul(cur, 2654435761) >>> 16) & 0xffff;
    let ref = table[h];
    table[h] = i;
    let len = ref >= 0 && i - ref <= 65535 ? mlen(ref, i, cur) : 0;
    if (stride && stride <= 65535 && i >= stride) { const l2 = mlen(i - stride, i, cur); if (l2 > len) { len = l2; ref = i - stride; } }
    if (len < 4) { i++; continue; }
    const lit = i - anchor, m = len - 4;
    out[o++] = ((lit >= 15 ? 15 : lit) << 4) | (m >= 15 ? 15 : m);
    if (lit >= 15) putLen(lit - 15);
    src.copy(out, o, anchor, i); o += lit;
    const off = i - ref;
    out[o++] = off & 255; out[o++] = off >> 8;
    if (m >= 15) putLen(m - 15);
    i += len; anchor = i;
  }
  const lit = n - anchor;
  out[o++] = (lit >= 15 ? 15 : lit) << 4;
  if (lit >= 15) putLen(lit - 15);
  src.copy(out, o, anchor, n); o += lit;
  return Buffer.from(out.subarray(0, o));
}

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
/** In place: ordered dither of 8-bit channels toward 5/6/5 (channel order does not matter: R and B both have 5 bits). */
export function dither565(data, w, h, bpp) {
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const t = BAYER[(x & 3) + ((y & 3) << 2)] / 16, i = (y * w + x) * bpp;
    data[i] = Math.min(255, data[i] + t * 8) & 0xf8; data[i + 1] = Math.min(255, data[i + 1] + t * 8) & 0xf8; /* 17 Dec: green on R/B's 5-bit steps too: its finer 6-bit steps fell out of step with them and tinted dark gradients green and magenta on the device */ data[i + 2] = Math.min(255, data[i + 2] + t * 8) & 0xf8;
  }
}

/** Item 3 (21 Dec): RGB pixels (3 a pixel, changed in place) -> 2-byte RGB565 little-endian, the firmware's format 2 (the
 *  remote's own screen format). Each value is the 8-bit one cut to 5/6/5 bits, as the remote cuts a 3- or 4-byte
 *  picture when it draws it (0x081200DA: r >> 3, g >> 2, b >> 3), so the screen shows the same pixels. */
export function to565(data, w, h, { dither = false } = {}) {
  if (dither) dither565(data, w, h, 3);
  const out = Buffer.alloc(w * h * 2);
  for (let i = 0, o = 0; o < out.length; i += 3, o += 2) out.writeUInt16LE(((data[i] >> 3) << 11) | ((data[i + 1] >> 2) << 5) | (data[i + 2] >> 3), o);
  return out;
}
/** Raw RGB(A) pixels (changed in place) -> a whole 4ZL file. bpp 2: RGB in (3 a pixel), RGB565 out (format 2). */
export function pack4zl(data, w, h, bpp, { dither = false, rgb565 = false } = {}) {
  if (bpp === 2) {
    const px = to565(data, w, h, { dither });
    const head = Buffer.alloc(16);
    head.write('4ZL\0', 0, 'latin1'); head.writeUInt16LE(w, 4); head.writeUInt16LE(h, 6); head.writeUInt32LE(px.length, 8);
    head[12] = 1; head[13] = 2;
    return Buffer.concat([head, lz4Block(px, w * 2)]);
  }
  for (let i = 0; i < data.length; i += bpp) { const r = data[i]; data[i] = data[i + 2]; data[i + 2] = r; } // RGB(A) -> BGR(A)
  if (dither) dither565(data, w, h, bpp);
  else if (rgb565) for (let i = 0; i < data.length; i += bpp) { data[i] &= 0xf8; data[i + 1] &= 0xfc; data[i + 2] &= 0xf8; }
  const head = Buffer.alloc(16);
  head.write('4ZL\0', 0, 'latin1'); head.writeUInt16LE(w, 4); head.writeUInt16LE(h, 6); head.writeUInt32LE(data.length, 8);
  head[12] = 1; head[13] = bpp === 3 ? 1 : 0;
  return Buffer.concat([head, lz4Block(data, w * bpp)]);
}
