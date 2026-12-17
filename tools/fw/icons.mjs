// Render the Lucide icons our interface uses to 8-bit coverage bitmaps for the firmware icon fonts (offline tool).
// Same drawing as src/cards.js: 24-unit viewBox, stroke 2, round caps; transport glyphs filled. Output: one JSON.
// A glyph is a Lucide name, or 'custom:<name>' = our own drawing in tools/fw/custom-icons/<name>.svg.
import sharp from 'sharp';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const dir = path.join(path.dirname(createRequire(import.meta.url).resolve('lucide-static/package.json')), 'icons');
const CUSTOM = path.join(path.dirname(new URL(import.meta.url).pathname), 'custom-icons');
/** The SVG file of a glyph: a Lucide name, or 'custom:<name>' = tools/fw/custom-icons/<name>.svg. */
const svgPath = (name) => (name.startsWith('custom:') ? path.join(CUSTOM, `${name.slice(7)}.svg`) : path.join(dir, `${name}.svg`));
import { GLYPHS, ICO_BASE } from './glyphs.mjs';
const [out, ...sizes] = process.argv.slice(2);
const res = { base: ICO_BASE, names: GLYPHS.map((g) => g[0]), sizes: {} };
for (const z of sizes.map(Number)) {
  res.sizes[z] = [];
  for (const [, lucide, filled] of GLYPHS) {
    const svg = readFileSync(svgPath(lucide), 'utf8');
    const inner = svg.slice(svg.indexOf('>', svg.indexOf('<svg')) + 1, svg.lastIndexOf('</svg>')).trim();
    const doc = `<svg xmlns="http://www.w3.org/2000/svg" width="${z}" height="${z}" viewBox="0 0 24 24"><g fill="${filled ? '#fff' : 'none'}" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${inner}</g></svg>`;
    const { data, info } = await sharp(Buffer.from(doc)).ensureAlpha().extractChannel('alpha').raw().toBuffer({ resolveWithObject: true });
    if (info.width !== z || info.height !== z) throw new Error('size');
    res.sizes[z].push(data.toString('base64'));
  }
}
mkdirSync(path.dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(res));
console.log('icons', GLYPHS.length, 'sizes', sizes.join(','), '->', out);
