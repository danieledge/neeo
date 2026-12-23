// The viewer's model of the remote (no DOM: the browser page and the tests both use it). It reads our gui_xml and the
// <screenContent> the server sends, and lays a screen out the way the firmware does as far as docs/KNOWLEDGE.md and
// docs/REMOTE-ASSETS.md record it, as a list of drawing operations (paint.js draws them on a canvas) and touch targets.
//
// Firmware facts used here (KNOWLEDGE §8e/8g, round 15b; REMOTE-ASSETS §3, §5):
//  - 480 x 800. The global <header> is the status bar (30 px). A screen's own <header height="70"> follows it, and the
//    screen's elements start under both (without a <header>, right under the status bar).
//  - Custom screens place children at x / y; a nested screen is a box of its own (a live area, filled by
//    <screenContent id=...>); a Clone shows its source's current children; Grid places them in cells.
//  - Colours are #AARRGGBB. A textView centres its text vertically; a button centres its label (alignment, default
//    Center, horizontalPadding 5); a button with a glyph and a label stacks glyph cell, verticalPadding (default 15),
//    label line, the block centred; an icon-only button centres its glyph. An element lower than its font's rows is not
//    drawn. progressBar: background, frame, then value % of the width in progressBarColor (the focus frames).
//  - [[name]] in an attribute is a variable (guidata <element key=...>), tr2.* the remote's own.
//  - Callbacks: ChangeScreen('id', dir), TriggerAction('id'), ShowPopup('id'), HidePopup(), ReloadGUI(),
//    PreviousScreen(), PowerOff(n), KeepAwake(n), ActivateScenario(...), separated by ';'.

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export const decode = (s) => String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => (e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENT[e] ?? m));

/** A small XML reader for the remote's files: { name, a: attributes, c: children, text }. */
export function parseXml(src) {
  const root = { name: '#root', a: {}, c: [], text: '' }, stack = [root], n = src.length;
  let i = 0;
  while (i < n) {
    const lt = src.indexOf('<', i);
    if (lt < 0) { stack[stack.length - 1].text += decode(src.slice(i)); break; }
    if (lt > i) stack[stack.length - 1].text += decode(src.slice(i, lt));
    if (src.startsWith('<!--', lt)) { const e = src.indexOf('-->', lt); i = e < 0 ? n : e + 3; continue; }
    if (src[lt + 1] === '?' || src[lt + 1] === '!') { const e = src.indexOf('>', lt); i = e < 0 ? n : e + 1; continue; }
    if (src[lt + 1] === '/') {
      const e = src.indexOf('>', lt), name = src.slice(lt + 2, e < 0 ? n : e).trim();
      for (let k = stack.length - 1; k > 0; k--) if (stack[k].name === name) { stack.length = k; break; }
      i = e < 0 ? n : e + 1; continue;
    }
    let j = lt + 1, q = null;
    for (; j < n; j++) { const ch = src[j]; if (q) { if (ch === q) q = null; } else if (ch === '"' || ch === "'") q = ch; else if (ch === '>') break; }
    let body = src.slice(lt + 1, j);
    const self = body.endsWith('/');
    if (self) body = body.slice(0, -1);
    const m = /^([A-Za-z_][\w:.-]*)/.exec(body);
    if (!m) { i = j + 1; continue; }
    const node = { name: m[1], a: {}, c: [], text: '' };
    for (const am of body.slice(m[1].length).matchAll(/([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) node.a[am[1]] = decode(am[2] ?? am[3]);
    stack[stack.length - 1].c.push(node);
    if (!self) stack.push(node);
    i = j + 1;
  }
  return root;
}

/** Our gui_xml as the viewer uses it. */
export function loadGui(xml) {
  const top = parseXml(xml), doc = top.c.find((x) => x.name === 'doc') ?? top;
  const g = { keypad: {}, header: null, config: {}, app: {}, fonts: [], popups: new Map(), screens: new Map(), parent: new Map() };
  const index = (s, parent) => {
    if (s.a.id) g.screens.set(s.a.id, s);
    if (parent) g.parent.set(s, parent);
    for (const c of s.c) if (c.name === 'screen') index(c, s);
  };
  for (const el of doc.c) {
    if (el.name === 'keypadMapping') for (const k of el.c) { if (k.name === 'key') g.keypad[k.a.id] = { longPressDelay: Number(k.a.longPressDelay) || null, repeat: Number(k.a.repeat) || null }; }
    else if (el.name === 'header') g.header = el;
    else if (el.name === 'guiConfig') g.config = el.a;
    else if (el.name === 'appConfig') g.app = el.a;
    else if (el.name === 'font-styles') g.fonts = el.c.filter((f) => f.name === 'font-style').map((f) => f.a.name);
    else if (el.name === 'popupStyle') g.popups.set(el.a.id, el);
    else if (el.name === 'screen') index(el, null);
  }
  g.start = g.config.startScreenId;
  g.statusBar = Number(g.header?.a.height) || 30;
  return g;
}

/** The <screenContent> parts of a guidata answer (or a peek) by area id. */
export function contentAreas(xml) {
  const out = new Map();
  for (const n of parseXml(xml).c) if (n.name === 'screenContent' && n.a.id) out.set(n.a.id, n);
  return out;
}

/** Callbacks of an onClick / onPress string, in order: [{ fn, args }]. */
export function callbacks(s) {
  const out = [];
  for (const m of String(s ?? '').matchAll(/([A-Za-z]+)\s*\(([^)]*)\)/g)) {
    const args = [...m[2].matchAll(/'([^']*)'|"([^"]*)"|(-?\d+)/g)].map((a) => (a[3] != null ? Number(a[3]) : a[1] ?? a[2]));
    out.push({ fn: m[1], args });
  }
  return out;
}

/** A screen's keys: { OK: { onPress, onRelease, onLongPress, onLongPressRepeat } ... } (its own <key> children). */
export function screenKeys(screen) {
  const out = {};
  for (const k of screen?.c ?? []) if (k.name === 'key' && k.a.id) out[k.a.id] = { onPress: k.a.onPress, onRelease: k.a.onRelease, onLongPress: k.a.onLongPress, onLongPressRepeat: k.a.onLongPressRepeat };
  return out;
}

/** #AARRGGBB (or #RRGGBB) -> { css, a }; null for none or fully transparent. */
export function colour(v) {
  const m = /^#([0-9a-f]{8}|[0-9a-f]{6})$/i.exec(String(v ?? '').trim());
  if (!m) return null;
  const h = m[1].length === 8 ? m[1] : `FF${m[1]}`, a = parseInt(h.slice(0, 2), 16);
  if (a === 0) return null;
  const [r, g, b] = [2, 4, 6].map((i) => parseInt(h.slice(i, i + 2), 16));
  return a === 255 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${(a / 255).toFixed(3)})`;
}

// rows of each face (STYLE.md, KNOWLEDGE round 15b): an element lower than this is not drawn
export const ROWS = { small: 18, normal: 25, normallight: 25, large: 34, largelight: 34, xlargelight: 57, symbol: 59, smallsymbol: 31,
  geist15: 17, geist18: 20, geist22: 24, brico28: 30, ico28: 29, ico40: 41, logo28: 29, logo58: 59, disc: 72, disc104: 104 };
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const isHidden = (v) => v === '1' || v === 'true';

/**
 * One frame of the remote: { ops, hits }.
 *   st: { screen (id), areas (Map id -> screenContent node), vars ({}), popup (id or null), pressed (element or null),
 *         now (Date), image(url) -> { w, h } | null (a picture the page has), rows(font) -> number }
 *   ops: { k: 'grad' | 'fill' | 'stroke' | 'text' | 'glyph' | 'img' | 'clip' | 'unclip' | 'battery' | 'wifi', ... }
 *   hits: { x, y, w, h, el, popup } in drawing order (the last one on top)
 */
export function frame(g, st) {
  const ops = [], hits = [], vars = st.vars ?? {};
  const rows = (f) => st.rows?.(f) ?? ROWS[f] ?? 25;
  const v = (s) => (s == null ? s : String(s).replace(/\[\[([^\]]+)\]\]/g, (m, k) => (vars[k] ?? '')));
  const attr = (el, k) => v(el.a[k]);
  const c = (el, k) => colour(attr(el, k));

  const gr = g.config;
  ops.push({ k: 'grad', x: 0, y: 0, w: 480, h: 800, top: colour(gr.backgroundGradientColorTop) ?? 'rgb(29,29,29)', bottom: colour(gr.backgroundGradientColorBottom) ?? 'rgb(0,0,0)' });
  const sc = g.screens.get(st.screen);
  if (sc) drawScreen(sc, 0, g.statusBar, null, false);
  // the status bar over everything but popups
  if (g.header) {
    const bg = c(g.header, 'backgroundColor');
    if (bg) ops.push({ k: 'fill', x: 0, y: 0, w: 480, h: g.statusBar, c: bg, r: 0 });
    for (const el of g.header.c) drawEl(el, 0, 0, null, false);
  }
  const pop = st.popup && g.popups.get(st.popup);
  if (pop) {
    const x = num(pop.a.x), y = num(pop.a.y), w = num(pop.a.width, 480), h = num(pop.a.height, 800);
    ops.push({ k: 'fill', x: 0, y: 0, w: 480, h: 800, c: 'rgba(0,0,0,0.35)', r: 0 });
    const bg = c(pop, 'backgroundColor');
    if (bg) ops.push({ k: 'fill', x, y, w, h, c: bg, r: num(pop.a.edgeRadius) });
    hits.push({ x: 0, y: 0, w: 480, h: 800, el: null, popup: true, outside: pop.a.locked !== 'true' });
    for (const el of pop.c) drawEl(el, x, y, { x, y, w, h }, true);
  }
  return { ops, hits };

  /** A screen's own parts: its header (status bar + header height) and its elements under it. */
  function drawScreen(s, ox, oy, clip, inPopup) {
    const head = s.c.find((x) => x.name === 'header');
    const hh = head ? num(head.a.height, 70) : 0;
    if (head) { const bg = c(head, 'backgroundColor'); if (bg) ops.push({ k: 'fill', x: ox, y: oy, w: 480, h: hh, c: bg, r: 0 }); for (const el of head.c) drawEl(el, ox, oy, clip, inPopup); }
    if (s.a.type === 'Grid') drawGrid(s, ox, oy + hh, clip, inPopup);
    else for (const el of s.c) if (el.name !== 'header' && el.name !== 'key') drawEl(el, ox, oy + hh, clip, inPopup);
    const col = /^(\d+)\/(\d+)$/.exec(s.a.collection ?? '');
    if (col) { // page dots (guiConfig)
      const n = +col[2], at = +col[1] - 1, d = num(gr.dotDistance, 20), r = num(gr.dotRadius, 6), y0 = num(gr.dotYPos, 780);
      for (let i = 0; i < n; i++) ops.push({ k: 'fill', x: 240 - ((n - 1) * d) / 2 + i * d - r, y: y0 - r, w: 2 * r, h: 2 * r, r, c: colour(i === at ? gr.dotActiveColor : gr.dotColor) ?? '#888' });
    }
  }
  /** Children of a nested screen: a live area's content when the server sent one, else its own. */
  function kids(s) { const a = s.a.id && st.areas?.get(s.a.id); return a ? a.c : s.c; }
  function drawNested(s, ox, oy, clip, inPopup) {
    if (isHidden(attr(s, 'hidden'))) return;
    const x = ox + num(s.a.x), y = oy + num(s.a.y), w = num(s.a.width, 480), h = num(s.a.height, 700);
    const src = s.a.type === 'Clone' ? g.screens.get(s.a.source) : s;
    if (!src) return;
    const box = { x, y, w, h };
    ops.push({ k: 'clip', ...box });
    const bg = c(s, 'backgroundColor');
    if (bg) ops.push({ k: 'fill', ...box, c: bg, r: 0 });
    if (src.a.type === 'Grid') drawGrid(src, x, y, box, inPopup, kids(src));
    else for (const el of kids(src)) if (el.name !== 'key') drawEl(el, x, y, box, inPopup);
    ops.push({ k: 'unclip' });
  }
  function drawGrid(s, ox, oy, clip, inPopup, list = s.c) {
    const ew = num(s.a.elementWidth, 155), eh = num(s.a.elementHeight, 155), vo = num(s.a.verticalOffset), w = num(s.a.width, 480);
    const per = Math.max(1, Math.floor(w / ew)), gap = (w - per * ew) / (per + 1);
    let i = 0;
    for (const el of list) {
      if (el.name === 'key' || el.name === 'header') continue;
      const cx = ox + gap + (i % per) * (ew + gap), cy = oy + vo + Math.floor(i / per) * (eh + vo);
      drawEl({ ...el, a: { ...el.a, x: 0, y: 0, width: el.a.width ?? ew, height: el.a.height ?? eh }, src: el }, cx, cy, clip, inPopup);
      i++;
    }
  }
  function hit(el, x, y, w, h, clip, inPopup) {
    if (!['onClick', 'onPress', 'onRelease', 'onLongPress'].some((k) => el.a[k])) return;
    let r = { x, y, w, h };
    if (clip) { const x0 = Math.max(x, clip.x), y0 = Math.max(y, clip.y), x1 = Math.min(x + w, clip.x + clip.w), y1 = Math.min(y + h, clip.y + clip.h); if (x1 <= x0 || y1 <= y0) return; r = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }; }
    hits.push({ ...r, el: el.src ?? el, popup: inPopup });
  }
  function text(s, font, col, x, y, w, h, align = 'Left', pad = 0) {
    if (!s || !col) return;
    if (h < rows(font)) { ops.push({ k: 'skip', why: `${font} needs ${rows(font)} rows, the box has ${h}`, s }); return; }
    ops.push({ k: 'text', s, font, c: col, x: x + pad, y, w: w - 2 * pad, h, align });
  }
  function drawEl(el, ox, oy, clip, inPopup) {
    if (el.name === 'screen') return el.a.id || el.a.type === 'Clone' || el.a.type === 'Custom' || el.a.type === 'Grid' ? drawNested(el, ox, oy, clip, inPopup) : undefined;
    if (isHidden(attr(el, 'hidden'))) return;
    const x = ox + num(el.a.x), y = oy + num(el.a.y), w = num(el.a.width), h = num(el.a.height);
    const pressed = st.pressed && st.pressed === (el.src ?? el);
    switch (el.name) {
      case 'button': {
        const bg = c(el, pressed && el.a.activeBackgroundColor ? 'activeBackgroundColor' : 'backgroundColor'), r = num(el.a.edgeRadius);
        if (bg) ops.push({ k: 'fill', x, y, w, h, c: bg, r });
        const fr = c(el, 'frameColor');
        if (fr) ops.push({ k: 'stroke', x, y, w, h, c: fr, r });
        const img = attr(el, 'image');
        if (img) {
          const have = st.image?.(img);
          if (have) {
            const ix = el.a.imageX ?? el.a.image_x, iy = el.a.imageY ?? el.a.image_y;
            ops.push({ k: 'img', url: img, x: x + (ix != null ? num(ix) : Math.round((w - have.w) / 2)), y: y + (iy != null ? num(iy) : Math.round((h - have.h) / 2)), w: have.w, h: have.h, clip: { x, y, w, h } });
          } else text(attr(el, 'placeholderText'), el.a.font ?? 'normal', c(el, 'placeholderTextColor') ?? 'rgb(138,135,128)', x, y, w, h, 'Center');
        }
        const ico = attr(el, 'icoChar'), label = attr(el, 'text');
        const icoFont = el.a.icoFont ?? 'symbol', font = el.a.font ?? 'normal';
        const icoCol = c(el, pressed && el.a.activeIcoColor ? 'activeIcoColor' : 'icoColor') ?? c(el, pressed && el.a.activeTextColor ? 'activeTextColor' : 'textColor') ?? 'rgb(255,255,255)';
        const txtCol = c(el, pressed && el.a.activeTextColor ? 'activeTextColor' : 'textColor') ?? 'rgb(255,255,255)';
        const cp = /^#?([0-9a-f]{3,5})$/i.exec(ico ?? '')?.[1];
        if (cp && label) {
          const gr2 = rows(icoFont), vp = num(el.a.verticalPadding, 15), lr = rows(font), lh = h - vp - gr2;
          const top = y + Math.round((h - (gr2 + vp + lr)) / 2);
          if (h >= gr2) ops.push({ k: 'glyph', font: icoFont, cp: parseInt(cp, 16), c: icoCol, x, y: top, w, h: gr2 });
          if (lh >= lr) text(label, font, txtCol, x, top + gr2 + vp, w, lr, el.a.alignment ?? 'Center', num(el.a.horizontalPadding, 5));
          else ops.push({ k: 'skip', why: `label box ${lh} under ${lr} rows`, s: label });
        } else if (cp) {
          if (h >= rows(icoFont)) ops.push({ k: 'glyph', font: icoFont, cp: parseInt(cp, 16), c: icoCol, x, y, w, h });
          else ops.push({ k: 'skip', why: `${icoFont} needs ${rows(icoFont)} rows`, s: ico });
        } else if (label) text(label, font, txtCol, x, y, w, h, el.a.alignment ?? 'Center', num(el.a.horizontalPadding, 5));
        hit(el, x, y, w, h, clip, inPopup);
        return;
      }
      case 'textView': case 'message': {
        const bg = c(el, 'backgroundColor');
        if (bg) ops.push({ k: 'fill', x, y, w, h, c: bg, r: 0 });
        text(attr(el, 'text'), el.a.font ?? 'normal', c(el, 'textColor') ?? 'rgb(255,255,255)', x, y, w, h, el.a.alignment ?? 'Left');
        return;
      }
      case 'progressBar': {
        const bg = c(el, 'backgroundColor'), fr = c(el, 'frameColor'), fg = c(el, 'progressBarColor'), val = Math.max(0, Math.min(100, num(attr(el, 'value'))));
        if (bg) ops.push({ k: 'fill', x, y, w, h, c: bg, r: 0 });
        if (fr) ops.push({ k: 'stroke', x, y, w, h, c: fr, r: 0 });
        if (fg && val > 0) ops.push({ k: 'fill', x, y, w: Math.round((w * val) / 100), h, c: fg, r: 0, bar: true });
        return;
      }
      case 'graphicElement': {
        const col = c(el, 'elementColor'); if (!col) return;
        const t = el.a.type;
        if (t === 'HLine') ops.push({ k: 'fill', x, y, w, h: Math.max(1, h || 1), c: col, r: 0 });
        else if (t === 'VLine') ops.push({ k: 'fill', x, y, w: Math.max(1, w || 1), h, c: col, r: 0 });
        else if (t === 'Circle') { const r = num(el.a.radius, Math.min(w, h) / 2); ops.push({ k: 'fill', x, y, w: w || 2 * r, h: h || 2 * r, c: col, r }); }
        else ops.push({ k: 'fill', x, y, w, h, c: col, r: num(el.a.edgeRadius) });
        return;
      }
      case 'icon': {
        const cp = /^#?([0-9a-f]{3,5})$/i.exec(attr(el, 'icoChar') ?? '')?.[1];
        const bg = c(el, 'backgroundColor'); if (bg) ops.push({ k: 'fill', x, y, w, h, c: bg, r: 0 });
        if (cp) ops.push({ k: 'glyph', font: el.a.icoFont ?? 'symbol', cp: parseInt(cp, 16), c: c(el, 'textColor') ?? 'rgb(255,255,255)', x, y, w, h });
        return;
      }
      case 'guiClock': {
        const d = st.now ?? new Date(), s = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
        const bg = c(el, 'backgroundColor'); if (bg) ops.push({ k: 'fill', x, y, w, h, c: bg, r: 0 });
        text(s, el.a.font ?? 'normal', c(el, 'foregroundColor') ?? 'rgb(255,255,255)', x, y, w, h, el.a.alignment ?? 'Left');
        hit(el, x, y, w, h, clip, inPopup);
        return;
      }
      case 'switch': {
        const on = attr(el, 'state') === '1' || attr(el, 'state') === 'true';
        ops.push({ k: 'fill', x, y, w, h, c: c(el, on ? 'activeSwitchColor' : 'switchColor') ?? (on ? 'rgb(244,184,96)' : 'rgb(80,80,80)'), r: Math.round(h / 2) });
        hit(el, x, y, w, h, clip, inPopup);
        return;
      }
      case 'image': {
        // the remote's built-in pictures (status bar): drawn as plain stand-ins
        const id = el.a.id ?? el.a.contentId ?? '';
        if (/battery/i.test(id)) ops.push({ k: 'battery', x, y, w: 40, h: 16 });
        else if (/wifi/i.test(id)) ops.push({ k: 'wifi', x, y, w: 30, h: 18 });
        return;
      }
      default: return; // loader, chargingIcon, overlay: not drawn
    }
  }
}

/** The values the remote itself fills in (tr2.*): placeholders, as the viewer has no battery or Wi-Fi. */
export const TR2_VARS = {
  'tr2.battery_percentage': '--%', 'tr2.battery_state': '4', 'tr2.not_charging': '1', 'tr2.fw_dl_hidden': '1',
  'tr2.6lowpan_icon_hidden': '1', 'tr2.6lowpan_rssi_state': '0', 'tr2.wifi_icon_hidden': '0', 'tr2.wifi_rssi_state': '3'
};

/** The hit (topmost) at x, y; with a popup up only the popup's (touches go to the popup). */
export function hitAt(hits, x, y) {
  const popup = hits.some((h) => h.popup);
  for (let i = hits.length - 1; i >= 0; i--) {
    const h = hits[i];
    if (popup && !h.popup) continue;
    if (x >= h.x && x < h.x + h.w && y >= h.y && y < h.y + h.h) return h;
  }
  return null;
}

/** The firmware's measure of a text in a bitmap font (REMOTE-ASSETS §3): each glyph its width, a space 2 x sp, sp
 *  (+ the pair's kerning) between two characters; a missing glyph as wide as '_' (or 3 x sp) and not drawn. */
export function layoutText(font, s) {
  const out = [];
  let x = 0;
  const under = font.glyphs[0x5f]?.[0] ?? 3 * font.sp;
  for (let i = 0; i < s.length; i++) {
    const cp = s.charCodeAt(i), g = font.glyphs[cp];
    if (cp === 32) x += 2 * font.sp;
    else { if (g) out.push({ cp, x, w: g[0] }); x += g ? g[0] : under; }
    if (i + 1 < s.length) x += font.sp + (font.kern[`${cp},${s.charCodeAt(i + 1)}`] ?? 0);
  }
  return { glyphs: out, w: x };
}
