// Redraw glyphs of the stock icon fonts (symbol 58 px, smallsymbol 30 px) with Lucide, inside the stock glyph cells.
// Input: cells JSON from build_poc.py ({font: {z, cells: {cp: {w, h, ink: [x0, y0, x1, y1]}}}}). Output: bitmaps JSON.
// Stroke 2 on the 24 grid scaled by z/24 (one weight for the whole font); the Lucide ink box is centred on the stock
// ink box and only shrunk if it would not fit the cell, so widths, advance, kerning and baseline stay stock.
import sharp from 'sharp';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const dir = path.join(path.dirname(createRequire(import.meta.url).resolve('lucide-static/package.json')), 'icons');
// stock code point -> [Lucide name, filled]. Everything not listed stays stock (certification marks, MENU, etc.).
export const MAP = {
  e003: ['user'], e005: ['speaker'], e006: ['volume-1'], e008: ['volume-2'], e00d: ['tv'], e010: ['projector'], e012: ['router'],
  e014: ['armchair'], e016: ['bed'], e018: ['chevron-right'], e019: ['chevron-down'], e01a: ['chevron-up'], e01b: ['chevron-left'],
  e027: ['disc-3'], e028: ['power'], e02a: ['circle-x'], e02b: ['rotate-ccw'], e032: ['thermometer'], e033: ['chevron-right'], e034: ['chevron-left'],
  e036: ['play', 1], e037: ['pause', 1], e038: ['square', 1], e039: ['skip-forward', 1], e03a: ['fast-forward', 1], e03b: ['skip-back', 1],
  e03c: ['circle', 1], e03e: ['rewind', 1], e03f: ['triangle-alert'], e043: ['gamepad-2'], e049: ['arrow-left'], e04d: ['library-big'],
  e04e: ['sofa'], e04f: ['warehouse'], e051: ['folder'], e057: ['box'], e059: ['cooking-pot'], e05b: ['beer'], e05c: ['coffee'], e05d: ['pizza'],
  e05e: ['flower-2'], e069: ['refresh-cw'], e06b: ['ellipsis'], e06d: ['settings'], e071: ['lightbulb'], e072: ['shuffle'], e073: ['lamp'],
  e076: ['volume-2'], e077: ['volume-x'], e079: ['info'], e07a: ['clapperboard'], e085: ['repeat'], e086: ['list-music'], e088: ['house'],
  e089: ['chevron-down'], e08a: ['chevron-up'], e08b: ['play', 1], e08c: ['x'], e091: ['monitor-play'], e092: ['speaker'], e09a: ['power'], e09b: ['undo-2']
};
const [inp, out] = process.argv.slice(2);
const fonts = JSON.parse(readFileSync(inp, 'utf8'));
const inner = (n) => { const s = readFileSync(path.join(dir, `${n}.svg`), 'utf8'); return s.slice(s.indexOf('>', s.indexOf('<svg')) + 1, s.lastIndexOf('</svg>')).trim(); };
const g = (n, filled, tf) => `<g transform="${tf}" fill="${filled ? '#fff' : 'none'}" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${inner(n)}</g>`;
const alpha = async (svg) => sharp(Buffer.from(svg)).ensureAlpha().extractChannel('alpha').raw().toBuffer({ resolveWithObject: true });
const boxes = {};
async function inkBox(n, filled) { // Lucide ink box in 24-grid units, stroke included
  const k = `${n}/${filled}`;
  if (boxes[k]) return boxes[k];
  const S = 16, N = 28 * S; // 2 units of margin all round
  const { data } = await alpha(`<svg xmlns="http://www.w3.org/2000/svg" width="${N}" height="${N}">${g(n, filled, `scale(${S}) translate(2 2)`)}</svg>`);
  let x0 = N, y0 = N, x1 = -1, y1 = -1;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) if (data[y * N + x] > 8) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return (boxes[k] = [x0 / S - 2, y0 / S - 2, (x1 + 1) / S - 2, (y1 + 1) / S - 2]);
}
const res = {};
for (const [font, { z, cells }] of Object.entries(fonts)) {
  res[font] = {};
  for (const [cp, c] of Object.entries(cells)) {
    const m = MAP[cp];
    if (!m) continue;
    const [name, filled = 0] = m;
    if (!existsSync(path.join(dir, `${name}.svg`))) throw new Error(`no Lucide icon ${name}`);
    const [bx0, by0, bx1, by1] = await inkBox(name, filled);
    const bw = bx1 - bx0, bh = by1 - by0;
    const u0 = z / 24;
    const u = Math.min(u0, c.w / bw, c.h / bh);
    const cx = (c.ink[0] + c.ink[2] + 1) / 2, cy = (c.ink[1] + c.ink[3] + 1) / 2; // stock ink centre
    let tx = cx - (bx0 + bw / 2) * u, ty = cy - (by0 + bh / 2) * u;
    tx = Math.min(Math.max(tx, -bx0 * u), c.w - bx1 * u); // keep the ink inside the cell
    ty = Math.min(Math.max(ty, -by0 * u), c.h - by1 * u);
    const { data, info } = await alpha(`<svg xmlns="http://www.w3.org/2000/svg" width="${c.w}" height="${c.h}">${g(name, filled, `translate(${tx} ${ty}) scale(${u})`)}</svg>`);
    if (info.width !== c.w || info.height !== c.h) throw new Error('cell size');
    res[font][cp] = { lucide: name, filled, scale: +(u / u0).toFixed(3), b: data.toString('base64') };
  }
}
writeFileSync(out, JSON.stringify(res));
for (const f of Object.keys(res)) console.log(f, Object.keys(res[f]).length, 'glyphs redrawn; shrunk:', Object.entries(res[f]).filter(([, v]) => v.scale < 0.98).map(([k, v]) => `${k} ${v.lucide} ${v.scale}`).join(', '));
