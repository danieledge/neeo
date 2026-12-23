// Draws model.js's operations on a canvas, with the remote's own bitmap fonts when the server has a firmware image
// to read them from (/admin/api/viewer/font/<name>), else with the page's fonts as a stand-in.
import { layoutText } from './model.js';

const fonts = new Map(); // name -> { font, atlas (canvas, white with coverage as alpha), x (cp -> atlas x) } | 'missing' | Promise
const tinted = new Map(); // `${name}|${colour}` -> canvas
let onFont = () => {};

/** Fetch the bitmap fonts gui_xml declares; `changed` is called as each arrives (the page redraws). */
export function loadFonts(names, changed) {
  onFont = changed;
  for (const n of names) {
    if (fonts.has(n)) continue;
    fonts.set(n, fetch(`/admin/api/viewer/font/${encodeURIComponent(n)}`, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).then((j) => {
      if (!j?.font) { fonts.set(n, 'missing'); return; }
      fonts.set(n, atlasOf(j.font));
      for (const k of [...tinted.keys()]) if (k.startsWith(`${n}|`)) tinted.delete(k);
      onFont();
    }).catch(() => fonts.set(n, 'missing')));
  }
}
export const fontReady = (n) => { const f = fonts.get(n); return f && typeof f === 'object' && f.atlas ? f : null; };
export const fontState = () => Object.fromEntries([...fonts].map(([n, f]) => [n, f === 'missing' ? 'missing' : f?.atlas ? 'firmware' : 'loading']));

function atlasOf(font) {
  const bits = Uint8Array.from(atob(font.bits), (ch) => ch.charCodeAt(0));
  const cps = Object.keys(font.glyphs).map(Number);
  const total = cps.reduce((s, cp) => s + font.glyphs[cp][0] + 1, 0) || 1;
  const cv = document.createElement('canvas');
  cv.width = total; cv.height = font.h;
  const ctx = cv.getContext('2d'), img = ctx.createImageData(total, font.h), x = {};
  let ax = 0;
  for (const cp of cps) {
    const [w, off] = font.glyphs[cp];
    x[cp] = ax;
    for (let r = 0; r < font.h; r++) for (let q = 0; q < w; q++) {
      const p = ((r * total) + ax + q) * 4;
      img.data[p] = img.data[p + 1] = img.data[p + 2] = 255; img.data[p + 3] = bits[off + r * w + q];
    }
    ax += w + 1;
  }
  ctx.putImageData(img, 0, 0);
  return { font, atlas: cv, x };
}
function tint(name, f, colour) {
  const key = `${name}|${colour}`;
  let cv = tinted.get(key);
  if (!cv) {
    cv = document.createElement('canvas'); cv.width = f.atlas.width; cv.height = f.atlas.height;
    const ctx = cv.getContext('2d');
    ctx.drawImage(f.atlas, 0, 0);
    ctx.globalCompositeOperation = 'source-in';
    ctx.fillStyle = colour; ctx.fillRect(0, 0, cv.width, cv.height);
    tinted.set(key, cv);
    if (tinted.size > 400) tinted.delete(tinted.keys().next().value);
  }
  return cv;
}

// stand-ins when no firmware image is on the server: the page's fonts at the faces' sizes
const CSS = { small: '500 16px Geist', normal: '600 23px Geist', normallight: '600 23px Geist', large: '600 32px Geist', largelight: '600 32px Geist',
  xlargelight: '400 54px Geist', geist15: '500 15px Geist', geist18: '600 18px Geist', geist22: '600 22px Geist', brico28: '700 28px "Bricolage Grotesque"' };

function roundRect(ctx, x, y, w, h, r) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, y, w, h, r); else ctx.rect(x, y, w, h);
}

/** Draw a frame's operations. images: url -> HTMLImageElement (loaded). */
export function paint(ctx, ops, images) {
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  const clips = [];
  for (const o of ops) {
    switch (o.k) {
      case 'grad': { const g = ctx.createLinearGradient(0, o.y, 0, o.y + o.h); g.addColorStop(0, o.top); g.addColorStop(1, o.bottom); ctx.fillStyle = g; ctx.fillRect(o.x, o.y, o.w, o.h); break; }
      case 'fill': ctx.fillStyle = o.c; if (o.r) { roundRect(ctx, o.x, o.y, o.w, o.h, o.r); ctx.fill(); } else ctx.fillRect(o.x, o.y, o.w, o.h); break;
      case 'stroke': ctx.strokeStyle = o.c; ctx.lineWidth = 1; roundRect(ctx, o.x + 0.5, o.y + 0.5, o.w - 1, o.h - 1, o.r); ctx.stroke(); break;
      case 'clip': ctx.save(); clips.push(1); ctx.beginPath(); ctx.rect(o.x, o.y, o.w, o.h); ctx.clip(); break;
      case 'unclip': if (clips.pop()) ctx.restore(); break;
      case 'img': {
        const im = images.get(o.url);
        if (!im) break;
        ctx.save(); ctx.beginPath(); ctx.rect(o.clip.x, o.clip.y, o.clip.w, o.clip.h); ctx.clip();
        ctx.drawImage(im, o.x, o.y, o.w, o.h); ctx.restore();
        break;
      }
      case 'text': drawText(ctx, o); break;
      case 'glyph': drawGlyph(ctx, o); break;
      case 'battery': ctx.strokeStyle = 'rgba(255,255,255,0.8)'; ctx.lineWidth = 1; ctx.strokeRect(o.x + 0.5, o.y + 0.5, 36, 15); ctx.fillStyle = 'rgba(255,255,255,0.8)'; ctx.fillRect(o.x + 37, o.y + 5, 3, 6); ctx.fillRect(o.x + 3, o.y + 3, 26, 10); break;
      case 'wifi': ctx.fillStyle = 'rgba(255,255,255,0.8)'; for (let i = 0; i < 4; i++) ctx.fillRect(o.x + i * 7, o.y + 14 - i * 4, 5, 4 + i * 4); break;
      default: break;
    }
  }
  while (clips.pop()) ctx.restore();
  ctx.restore();
}

function drawText(ctx, o) {
  const f = fontReady(o.font);
  if (f) {
    const lay = layoutText(f.font, o.s), h = f.font.h;
    const x0 = o.align === 'Center' ? o.x + Math.round((o.w - lay.w) / 2) : o.align === 'Right' ? o.x + o.w - lay.w : o.x;
    const y0 = o.y + Math.round((o.h - h) / 2);
    const cv = tint(o.font, f, o.c);
    ctx.save(); ctx.beginPath(); ctx.rect(o.x, o.y, o.w, o.h); ctx.clip();
    for (const gl of lay.glyphs) if (gl.w) ctx.drawImage(cv, f.x[gl.cp], 0, gl.w, h, x0 + gl.x, y0, gl.w, h);
    ctx.restore();
    return;
  }
  ctx.save();
  ctx.beginPath(); ctx.rect(o.x, o.y, o.w, o.h); ctx.clip();
  ctx.font = CSS[o.font] ?? '600 23px Geist';
  ctx.fillStyle = o.c; ctx.textBaseline = 'middle';
  ctx.textAlign = o.align === 'Center' ? 'center' : o.align === 'Right' ? 'right' : 'left';
  ctx.fillText(o.s, o.align === 'Center' ? o.x + o.w / 2 : o.align === 'Right' ? o.x + o.w : o.x, o.y + o.h / 2);
  ctx.restore();
}
function drawGlyph(ctx, o) {
  const f = fontReady(o.font), g = f?.font.glyphs[o.cp];
  if (f && g) {
    const [w] = g, h = f.font.h;
    ctx.drawImage(tint(o.font, f, o.c), f.x[o.cp], 0, w, h, o.x + Math.round((o.w - w) / 2), o.y + Math.round((o.h - h) / 2), w, h);
    return;
  }
  // no font (or no such glyph): a small marked box where the glyph goes
  const s = Math.min(o.w, o.h, 28);
  ctx.strokeStyle = o.c; ctx.lineWidth = 1;
  ctx.strokeRect(o.x + (o.w - s) / 2 + 0.5, o.y + (o.h - s) / 2 + 0.5, s - 1, s - 1);
}
