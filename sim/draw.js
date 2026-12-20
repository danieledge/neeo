// Drawing a screen model (src/screens.js element list) into the page: the simulator's renderer, shared with the admin
// page's Home preview (Phase 4), so there is one renderer. Pressing, pictures and icons are the caller's (hooks).

// Type roles from the Car Thing style guide (src/theme.js TYPE): Bricolage Grotesque for hero and titles (28 px and up),
// Geist for UI text, Geist Mono for numbers that change, tracked-caps Geist 600 for eyebrows.
export const SIZES = { xl: 44, l: 28, m: 22, s: 18, xs: 15, label: 13 };
export const NUMERIC = /^[\d:.,%°+\-–\s]+$/;
export function typeStyle(el, size, bold, text) {
  const px = SIZES[size] ?? 18;
  el.style.fontSize = `${px}px`;
  if (size === 'label') { el.classList.add('eyebrow'); return; }
  if (px >= 28) { el.style.fontFamily = 'var(--f-display)'; el.style.fontWeight = size === 'xl' ? '500' : '600'; el.style.letterSpacing = '-0.02em'; }
  else el.style.fontWeight = bold ? '600' : px >= 18 ? '500' : '400';
  if (NUMERIC.test(text ?? '') && px < 28) el.classList.add('num');
}
/** An icon of `icons` (the server's /api/icons: Lucide, as ha-dash and the Car Thing) as SVG markup. */
export function iconSvg(icons, name, color, size) {
  const i = icons[name]; if (!i) return '';
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="${i.filled ? color : 'none'}" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${i.inner}</svg>`;
}
export const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const px = (v) => `${Math.round(v)}px`;
export function box(el, e) {
  el.style.left = px(e.x); el.style.top = px(e.y); el.style.width = px(e.w); el.style.height = px(e.h);
  if (e.r) el.style.borderRadius = px(e.r);
}

/** Draw `els` into `into`. hooks: svg(name, color, size), setImg(el, src, live), wirePress(el, e). */
export function renderEls(els, into, { svg, setImg, wirePress }) {
  for (const e of els) {
    let el;
    if (e.t === 'rect') {
      el = document.createElement('div'); el.className = 'el'; el.style.background = e.bg;
    } else if (e.t === 'text') {
      el = document.createElement('div');
      el.className = 'el text' + (e.lines > 1 ? ' wrap' : '');
      el.textContent = e.text ?? '';
      typeStyle(el, e.size, e.bold, e.text); el.style.color = e.color ?? 'var(--ink0)';
      el.style.textAlign = e.align ?? 'left';
      if (e.lines > 1) el.style.webkitLineClamp = e.lines;
      if (e.live === 'elapsed') el.dataset.live = 'elapsed';
    } else if (e.t === 'img') {
      el = document.createElement('div'); el.className = 'el img';
      if (e.src) setImg(el, e.src, e.live);
    } else if (e.t === 'bar') {
      el = document.createElement('div'); el.className = 'el bar'; el.style.background = e.bg ?? 'var(--track)'; el.style.borderRadius = px(e.h / 2);
      const fill = document.createElement('i'); fill.style.background = e.color ?? 'var(--amber)'; fill.style.width = `${(e.v ?? 0) * 100}%`;
      el.appendChild(fill);
      if (e.live) { el.dataset.live = JSON.stringify(e.live); }
    } else if (e.t === 'btn') {
      el = document.createElement('button');
      el.className = 'el btn' + (e.on ? ' on' : '') + (e.src ? ' has-img' : '');
      el.style.background = e.bg ?? 'var(--surface2)'; el.style.color = e.fg ?? 'var(--ink0)';
      if (e.src) setImg(el, e.src, e.live);
      const parts = [];
      // icon sizes (STYLE-GUIDE 7): 32 in primary and hero buttons, 24 in buttons, 20 in small ones and beside a label
      const m = Math.min(e.w, e.h), isz = m >= 72 && !e.text ? 32 : m < 52 || (e.text && m < 72) ? 20 : 24;
      if (e.icon) parts.push(svg(e.icon, e.fg ?? 'currentColor', isz));
      if (e.text) { const lp = SIZES[e.size] ?? 15; parts.push(`<span class="lbl${NUMERIC.test(e.text) ? ' num' : ''}" style="font-size:${lp}px${e.bold ? ';font-weight:600' : ''}">${esc(e.text)}</span>`); }
      if (e.sub) parts.push(`<span class="sub">${esc(e.sub)}</span>`);
      el.innerHTML = parts.join('');
      if (!e.a && !e.long) el.style.pointerEvents = 'none';
      wirePress(el, e);
    } else continue;
    box(el, e);
    e._el = el;
    into.appendChild(el);
  }
}
