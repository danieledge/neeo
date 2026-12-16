// NEEO remote simulator: draws the server's screen models at 480x800 and behaves like the remote
// (navigation stack, hardware keys, swipes, long press, popups). Navigation is local, like ChangeScreen() on the remote.

const W = 480, H = 800;
const screenEl = document.getElementById('screen');
const wrap = document.getElementById('wrap');

// Type roles from the Car Thing style guide (src/theme.js TYPE): Bricolage Grotesque for hero and titles (28 px and up),
// Geist for UI text, Geist Mono for numbers that change, tracked-caps Geist 600 for eyebrows.
const SIZES = { xl: 44, l: 28, m: 22, s: 18, xs: 15, label: 13 };
const NUMERIC = /^[\d:.,%°+\-–\s]+$/;
function typeStyle(el, size, bold, text) {
  const px = SIZES[size] ?? 18;
  el.style.fontSize = `${px}px`;
  if (size === 'label') { el.classList.add('eyebrow'); return; }
  if (px >= 28) { el.style.fontFamily = 'var(--f-display)'; el.style.fontWeight = size === 'xl' ? '500' : '600'; el.style.letterSpacing = '-0.02em'; }
  else el.style.fontWeight = bold ? '600' : px >= 18 ? '500' : '400';
  if (NUMERIC.test(text ?? '') && px < 28) el.classList.add('num');
}
// Lucide icons from the server (/api/icons), the same set as ha-dash and the Car Thing
let ICONS = {};
const iconsReady = fetch('/api/icons').then((r) => r.json()).then((j) => { ICONS = j; }).catch(() => {});
const svg = (name, color, size) => {
  const i = ICONS[name]; if (!i) return '';
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="${i.filled ? color : 'none'}" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${i.inner}</svg>`;
};

let stack = JSON.parse(sessionStorage.getItem('neeo-stack') ?? '["home"]');
let current = null; // screen model
let popupModel = null;
let liveTimers = [];
let loadSeq = 0;

// ── layout: scale the 480x800 screen to fit ─────────────────────────
function fit() {
  const keysH = 330;
  const s = Math.min(1, (window.innerWidth - 48) / W, (window.innerHeight - keysH) / H);
  const scale = Math.max(0.42, s);
  screenEl.style.transform = `scale(${scale})`;
  wrap.style.width = `${W * scale}px`;
  wrap.style.height = `${H * scale}px`;
  wrap.dataset.scale = scale;
}
window.addEventListener('resize', fit);
fit();

// ── rendering ────────────────────────────────────────────────────────
const px = (v) => `${Math.round(v)}px`;
function box(el, e) {
  el.style.left = px(e.x); el.style.top = px(e.y); el.style.width = px(e.w); el.style.height = px(e.h);
  if (e.r) el.style.borderRadius = px(e.r);
}
function renderEls(els, into) {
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
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function setImg(el, src, live) {
  // preload so a refresh never flashes empty
  const load = (u) => { const i = new Image(); i.onload = () => { el.style.backgroundImage = `url("${u}")`; }; i.src = u; };
  load(src);
  if (live) {
    const t = setInterval(() => load(src.replace(/([?&]t=)[^&]*/, `$1${Date.now()}`) + (src.includes('t=') ? '' : `&t=${Date.now()}`)), live);
    liveTimers.push(t);
  }
}

function statusBar(into) {
  const d = document.createElement('div');
  d.className = 'status';
  const t = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  d.innerHTML = `<span><span class="dot${online ? '' : ' off'}"></span>${online ? 'Living Room' : 'Offline'}</span><b>NEEO</b><span>${t}</span>`;
  into.appendChild(d);
}

function render() {
  for (const t of liveTimers) clearInterval(t);
  liveTimers = [];
  screenEl.innerHTML = '';
  if (!current) return;
  screenEl.style.background = current.bgImg ? `url("${current.bgImg}") 0 0 / cover, ${current.bg}` : current.bg ?? '#000';
  screenEl.dataset.theme = current.theme ?? 'night';
  const layer = document.createElement('div'); layer.className = 'layer';
  renderEls(current.els, layer);
  screenEl.appendChild(layer);
  statusBar(screenEl);
  applyFocus();
  if (popupModel) {
    const pl = document.createElement('div'); pl.className = 'layer popup';
    renderEls(popupModel.els, pl);
    screenEl.appendChild(pl);
  }
  const sp = document.createElement('div'); sp.className = 'loading'; sp.id = 'spin'; screenEl.appendChild(sp);
  const tt = document.createElement('div'); tt.className = 'toast'; tt.id = 'toast'; screenEl.appendChild(tt);
  tickLive();
}

// progress bars move on their own between server updates
function tickLive() {
  for (const el of screenEl.querySelectorAll('[data-live]')) {
    if (el.dataset.live === 'elapsed') continue;
    const l = JSON.parse(el.dataset.live);
    const pos = Math.min(l.duration, l.elapsed + (l.playing ? (Date.now() - l.at) / 1000 : 0));
    el.firstChild.style.width = `${(pos / l.duration) * 100}%`;
    const lbl = screenEl.querySelector('[data-live="elapsed"]');
    if (lbl) lbl.textContent = `${Math.floor(pos / 60)}:${String(Math.floor(pos % 60)).padStart(2, '0')}`;
  }
}
setInterval(tickLive, 1000);
setInterval(() => { const s = screenEl.querySelector('.status span:last-child'); if (s) s.textContent = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }); }, 10_000);

// ── data ─────────────────────────────────────────────────────────────
const spin = (on) => document.getElementById('spin')?.classList.toggle('show', on);
async function load(id = stack.at(-1)) {
  const my = ++loadSeq;
  const slow = setTimeout(() => spin(true), 250);
  try {
    const r = await fetch(`/api/screen?id=${encodeURIComponent(id)}`);
    const m = await r.json();
    if (my !== loadSeq) return;
    if (m.error) throw new Error(m.error);
    current = m;
    placeFocus(id);
    render();
  } catch (e) {
    if (my === loadSeq) toast(`Couldn't load: ${e.message}`);
  } finally { clearTimeout(slow); spin(false); }
}
async function loadPopup(id) {
  if (!id) { popupModel = null; render(); return; }
  const r = await fetch(`/api/popup?id=${encodeURIComponent(id)}`).then((x) => x.json()).catch(() => null);
  popupModel = r;
  render();
}
let toastTimer;
function toast(text) {
  const t = document.getElementById('toast'); if (!t) return;
  t.textContent = text; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
}

// ── navigation and actions ───────────────────────────────────────────
// ── focus: the remote's physical arrows and OK (model from the server: current.focus) ──
// The ring shows after the first arrow or OK press (that press only shows it) and hides when the screen is touched.
let focusKey = null, focusShown = false, focusHint = null;
const focusMem = JSON.parse(sessionStorage.getItem('neeo-focus') ?? '{}');
const fItems = () => current?.focus?.items ?? [];
const fItem = (k) => fItems().find((x) => x.k === k);
function placeFocus(id) {
  const f = current?.focus;
  if (!f) { focusKey = null; focusHint = null; stackTopWas = id; return; }
  const items = f.items;
  // paging lands on the list's own first / last item (f.first / f.last), not on a header or scene button above it
  if (focusHint === 'first') focusKey = f.first ?? items[0]?.k;
  else if (focusHint === 'last') focusKey = f.last ?? items.at(-1)?.k;
  else if (fItem(focusKey) && stackTopWas === id) { /* same screen redrawn: keep it */ }
  else focusKey = fItem(focusMem[id]) ? focusMem[id] : f.start;
  focusHint = null; stackTopWas = id;
}
let stackTopWas = null;
function applyFocus() {
  for (const el of screenEl.querySelectorAll('.focused')) el.classList.remove('focused');
  if (!focusShown || popupModel || !current?.focus) return;
  const it = fItem(focusKey);
  const e = it && current.els[it.el];
  e?._el?.classList.add('focused');
}
// BACK returns to the item you left: remembered on every move and on OK (paging or the start item never moved it)
function remember() { focusMem[stack.at(-1)] = focusKey; sessionStorage.setItem('neeo-focus', JSON.stringify(focusMem)); }
function moveFocus(dir) {
  const it = fItem(focusKey);
  if (!it) return;
  const step = it[dir];
  if (!step) return;
  if (step.to) { focusKey = step.to; remember(); applyFocus(); }
  else if (step.a) act(step.a);
}
/** A physical key on a screen with a focus model. Returns true when focus handled it. */
function focusKeyPress(k, long) {
  if (popupModel || !current?.focus || !/^(UP|DOWN|LEFT|RIGHT|OK)$/.test(k)) return false;
  if (!focusShown) { focusShown = true; if (!fItem(focusKey)) focusKey = current.focus.start; applyFocus(); return true; }
  const it = fItem(focusKey);
  if (k === 'OK') { if (it) { const a = long ? it.long : it.ok; if (a) { remember(); if (long) toast('Long press'); act(a, long ? null : it.then); } } return true; }
  moveFocus(k.toLowerCase());
  return true;
}
screenEl.addEventListener('pointerdown', () => { if (focusShown) { focusShown = false; applyFocus(); } }, true);

function saveStack() { sessionStorage.setItem('neeo-stack', JSON.stringify(stack)); }
function nav(a) {
  if (!/^(back$|home$|go:)/.test(a)) return false;
  focusHint = null; // a hint only ever applies to the screen it came with (a failed load used to carry it to the next)
  if (a === 'back') { if (stack.length > 1) stack.pop(); }
  else if (a === 'home') stack = ['home'];
  else if (a.startsWith('go:')) {
    let id = a.slice(3);
    const hint = id.match(/#(first|last)$/);
    if (hint) { id = id.slice(0, -hint[0].length); focusHint = hint[1]; }
    // paging and stepping replace the current entry rather than piling up
    const same = (x) => x.split('/')[0] === id.split('/')[0];
    if (same(stack.at(-1)) && /^(list|item|albums|queue|rooms|apps|lights|cam)$/.test(id.split('/')[0]) && stack.at(-1).split('/').slice(0, -1).join('/') === id.split('/').slice(0, -1).join('/')) stack[stack.length - 1] = id;
    else if (same(stack.at(-1)) && id.startsWith('cam/')) stack[stack.length - 1] = id;
    else stack.push(id);
  } else return false;
  if (stack.length > 20) stack = ['home', ...stack.slice(-19)];
  saveStack();
  load();
  return true;
}
async function act(a, then) {
  if (!a || a === 'noop') { if (a === 'noop' && current?.id?.startsWith('cam/')) load(); return; }
  if (nav(a)) return;
  const r = await fetch('/api/action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ a }) }).then((x) => x.json()).catch((e) => ({ ok: false, error: e.message }));
  if (!r.ok) toast(r.error ?? 'Failed');
  if (then) nav(then);
}

function wirePress(el, e) {
  let timer = null, longDone = false, start = null;
  el.addEventListener('pointerdown', (ev) => {
    longDone = false; start = { x: ev.clientX, y: ev.clientY };
    if (e.long) timer = setTimeout(() => { longDone = true; el.classList.add('pressed'); toast('Long press'); act(e.long); }, 600);
  });
  const cancel = () => { clearTimeout(timer); el.classList.remove('pressed'); };
  el.addEventListener('pointerleave', cancel);
  el.addEventListener('pointerup', (ev) => {
    cancel();
    if (longDone || swiped) return;
    if (start && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) > 20) return;
    if (e.a) act(e.a, e.then);
  });
}

// swipes on the screen
let swiped = false, sx = null, sy = null;
screenEl.addEventListener('pointerdown', (ev) => { sx = ev.clientX; sy = ev.clientY; swiped = false; });
screenEl.addEventListener('pointerup', (ev) => {
  if (sx == null) return;
  const dx = ev.clientX - sx, dy = ev.clientY - sy;
  sx = null;
  if (Math.abs(dx) < 70 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
  swiped = true;
  setTimeout(() => (swiped = false), 50);
  const sw = (popupModel ? null : current?.swipe) ?? {};
  const a = dx < 0 ? sw.left : sw.right;
  if (a) act(a); else if (dx > 0 && !popupModel) act('back');
});

// hardware keys
function key(k, long = false) {
  if (focusKeyPress(k, long)) return;
  const m = popupModel ?? current ?? {};
  const a = long ? m.keysLong?.[k] : m.keys?.[k];
  if (a) { if (long) toast('Long press'); act(a); }
}
// How a held key behaves: OK on a focus screen, or any key the screen gives a long press -> long press after 600 ms
// (the short action fires on release instead); arrows on a focus screen, VOL and CH -> repeat.
function holdMode(k) {
  if (current?.focus && !popupModel && k === 'OK') return 'long';
  if ((popupModel ?? current)?.keysLong?.[k]) return 'long';
  if (/VOL|CH/.test(k) || (current?.focus && !popupModel && /UP|DOWN|LEFT|RIGHT/.test(k))) return 'repeat';
  return 'none';
}
const held = new Map(); // key -> { timer, long }
function keyDown(k) {
  if (held.has(k)) return;
  const mode = holdMode(k), h = { timer: null, long: false, mode };
  held.set(k, h);
  if (mode === 'long') h.timer = setTimeout(() => { h.long = true; key(k, true); }, 600);
  else {
    key(k);
    if (mode === 'repeat') h.timer = setTimeout(function again() { key(k); h.timer = setTimeout(again, 160); }, 450);
  }
}
function keyUp(k) {
  const h = held.get(k); if (!h) return;
  held.delete(k); clearTimeout(h.timer);
  if (h.mode === 'long' && !h.long) key(k);
}
for (const b of document.querySelectorAll('[data-key]')) {
  b.addEventListener('pointerdown', () => keyDown(b.dataset.key));
  b.addEventListener('pointerup', () => keyUp(b.dataset.key));
  b.addEventListener('pointerleave', () => keyUp(b.dataset.key));
}
const KB = { ArrowUp: 'UP', ArrowDown: 'DOWN', ArrowLeft: 'LEFT', ArrowRight: 'RIGHT', Enter: 'OK', Backspace: 'BACK', Escape: 'BACK', h: 'HOME', m: 'MENU', '+': 'VOLUP', '=': 'VOLUP', '-': 'VOLDOWN', '[': 'CHDOWN', ']': 'CHUP', '0': 'MUTE', p: 'POWER' };
window.addEventListener('keydown', (ev) => { const k = KB[ev.key]; if (k) { ev.preventDefault(); if (!ev.repeat) keyDown(k); } });
window.addEventListener('keyup', (ev) => { const k = KB[ev.key]; if (k) keyUp(k); });

// ── live updates ─────────────────────────────────────────────────────
let online = false;
let reloadTimer = null;
function connect() {
  const es = new EventSource('/api/events');
  es.addEventListener('hello', async (ev) => { online = true; const d = JSON.parse(ev.data); await iconsReady; load(); if (d.popup) loadPopup(d.popup); });
  es.addEventListener('change', (ev) => {
    const tags = JSON.parse(ev.data);
    const deps = [...(current?.deps ?? []), ...(popupModel?.deps ?? [])];
    if (!tags.includes('theme') && !tags.some((t) => deps.includes(t))) return;
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => { load(); if (popupModel) loadPopup(popupModel.id); }, 120);
  });
  es.addEventListener('popup', (ev) => loadPopup(JSON.parse(ev.data).id));
  es.addEventListener('toast', (ev) => toast(JSON.parse(ev.data)));
  es.onerror = () => { online = false; const s = screenEl.querySelector('.status .dot'); s?.classList.add('off'); };
}
connect();
