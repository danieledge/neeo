// The viewer page: the remote drawn from what the server sends it (model.js lays a screen out, paint.js draws it),
// driven like the firmware: hardware keys and touches run the screen's callbacks, ChangeScreen happens here, each
// TriggerAction goes to the server's viewer session, which polls like the remote and may ask for a jump.
// Actions are a dry run unless the Live switch is on; it is off every time the page loads.
import { loadGui, contentAreas, callbacks, screenKeys, frame, hitAt, TR2_VARS } from './model.js';
import { paint, loadFonts, fontReady, fontState } from './paint.js';

const $ = (s) => document.querySelector(s);
const V = {
  gui: null, screen: null, areas: new Map(), vars: { ...TR2_VARS }, popup: null, pressed: null, history: [],
  images: new Map(), sizes: new Map(), loading: new Set(), live: false, cur: null, hits: [], pollAt: 0, busy: false, ops: []
};
const canvas = $('#screen'), ctx = canvas.getContext('2d');

async function api(path, body) {
  const r = await fetch(path, body === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) { gate(); throw new Error('log in first'); }
  if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
  return j;
}

// ── login (the setup page's own: same token, same cookie) ──────────
async function gate() {
  const s = await fetch('/admin/api/session', { cache: 'no-store' }).then((r) => r.json()).catch(() => ({}));
  if (s.authed) { $('#login').hidden = true; $('#app').hidden = false; return true; }
  $('#app').hidden = true; $('#login').hidden = false;
  $('#login-why').textContent = s.enabled ? '' : `The viewer is off: ${s.why ?? ''}. ${s.how ?? ''}`;
  $('#login-form').hidden = !s.enabled;
  return false;
}
$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const r = await fetch('/admin/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: $('#token').value }) });
  if (r.ok) { $('#token').value = ''; start(); } else $('#login-why').textContent = (await r.json().catch(() => ({}))).error ?? 'wrong token';
});

// ── the log panel ───────────────────────────────────────────────────
function say(kind, text) {
  const li = document.createElement('li');
  li.className = kind;
  const t = new Date();
  li.innerHTML = '';
  li.append(Object.assign(document.createElement('time'), { textContent: t.toTimeString().slice(0, 8) }), document.createTextNode(` ${text}`));
  const ol = $('#log');
  ol.prepend(li);
  while (ol.children.length > 200) ol.lastChild.remove();
}

// ── pictures ────────────────────────────────────────────────────────
function image(url) {
  const m = /^neeo\/c\/([0-9a-f]{16})$/.exec(url);
  if (!m) return null; // a live camera picture or anything else: its placeholder
  if (V.sizes.has(url)) return V.sizes.get(url);
  if (!V.loading.has(url)) {
    V.loading.add(url);
    const im = new Image();
    im.onload = () => { V.images.set(url, im); V.sizes.set(url, { w: im.naturalWidth, h: im.naturalHeight }); draw(); };
    im.onerror = () => setTimeout(() => V.loading.delete(url), 5000);
    im.src = `/admin/api/viewer/pic/${m[1]}`;
  }
  return null;
}

// ── drawing ─────────────────────────────────────────────────────────
let drawQueued = false;
function draw() {
  if (drawQueued) return;
  drawQueued = true;
  requestAnimationFrame(() => {
    drawQueued = false;
    if (!V.gui) return;
    const f = frame(V.gui, { screen: V.screen, areas: V.areas, vars: V.vars, popup: V.popup, pressed: V.pressed, now: new Date(), image, rows: (n) => fontReady(n)?.font.h });
    V.hits = f.hits; V.ops = f.ops;
    paint(ctx, f.ops, V.images);
    $('#where').textContent = `${V.screen}${V.popup ? ` + popup ${V.popup}` : ''}`;
    const skipped = f.ops.filter((o) => o.k === 'skip');
    $('#skips').textContent = skipped.length ? `${skipped.length} element(s) not drawn (lower than their font, as on the remote)` : '';
  });
}
setInterval(draw, 1000); // the clock

// ── callbacks, as the firmware runs them ───────────────────────────
async function run(cb, why = '') {
  for (const { fn, args } of callbacks(cb)) {
    switch (fn) {
      case 'ChangeScreen': changeScreen(String(args[0]), args[1]); break;
      case 'TriggerAction': trigger(String(args[0]), why); break;
      case 'ShowPopup': if (V.gui.popups.has(args[0])) { V.popup = args[0]; draw(); } else say('note', `ShowPopup('${args[0]}'): no such popup`); break;
      case 'HidePopup': V.popup = null; draw(); break;
      case 'PreviousScreen': { const p = V.history.pop(); if (p) changeScreen(p, -1, true); break; }
      case 'ReloadGUI': say('note', 'ReloadGUI(): the layout is fetched again'); await reload(); break;
      case 'PowerOff': say('dry', 'PowerOff(): the remote would switch itself off (the viewer stays)'); V.popup = null; draw(); break;
      case 'KeepAwake': case 'ResetLoader': break;
      case 'ActivateScenario': say('dry', `ActivateScenario(${args.join(', ')}): a brain recipe (not ours), not sent`); break;
      default: say('note', `${fn}(): not known to the viewer`);
    }
  }
}
function changeScreen(id, dir = 1, back = false) {
  // while a popup is up ChangeScreen does nothing (firmware 0x0811f81c)
  if (V.popup) { say('note', `ChangeScreen('${id}') ignored: a popup is up (as on the remote)`); return; }
  const to = V.gui.screens.get(id);
  if (!to) { say('note', `ChangeScreen('${id}'): no such screen`); return; }
  const from = V.gui.screens.get(V.screen);
  if (from?.a.onUnload) run(from.a.onUnload, 'unload');
  if (!back && V.screen && V.screen !== id) { V.history.push(V.screen); if (V.history.length > 50) V.history.shift(); }
  V.screen = id; V.pressed = null;
  draw();
  if (to.a.onLoad) run(to.a.onLoad, 'load');
}
async function trigger(id, why) {
  const quiet = /^zz(on|poke)\b/.test(id);
  try {
    const r = await api('/admin/api/viewer/action', { id, live: V.live });
    if (r.refused) say(V.live ? 'live' : 'dry', `${id}: not sent: ${r.note}`);
    else if (r.sent?.length) for (const s of r.sent) say(V.live ? 'live' : 'dry', V.live ? `${id}: sent ${s.a}` : `${id}: would ${s.explain.join(' / ')}`);
    else if (!quiet) say('note', `${id}: ${r.note ?? 'no house call'}${why ? ` (${why})` : ''}`);
    if (r.error) say('note', `${id}: ${r.error}`);
  } catch (e) { say('note', `${id}: ${e.message}`); }
  pollSoon();
}

// ── keys: press, hold (long press after its delay, then repeats), release ─
const HELD = new Map(); // key id -> { t, long, rep }
function keyDown(id) {
  if (HELD.has(id) || !V.gui) return;
  const k = screenKeys(V.gui.screens.get(V.screen))[id] ?? {}, map = V.gui.keypad[id] ?? {};
  const st = { long: false, t: null, rep: null };
  HELD.set(id, st);
  document.querySelector(`[data-key="${id}"]`)?.classList.add('held');
  if (k.onPress) run(k.onPress, `${id} pressed`);
  const delay = map.longPressDelay ?? 800;
  if (k.onLongPress || k.onLongPressRepeat) st.t = setTimeout(() => {
    st.long = true;
    if (k.onLongPress) run(k.onLongPress, `${id} held`);
    if (k.onLongPressRepeat) st.rep = setInterval(() => run(k.onLongPressRepeat, `${id} repeat`), map.repeat ?? 80);
  }, delay);
  else if (map.repeat && k.onPress) st.t = setTimeout(() => { st.rep = setInterval(() => run(k.onPress, `${id} repeat`), Math.max(map.repeat, 120)); }, 400);
}
function keyUp(id) {
  const st = HELD.get(id);
  if (!st) return;
  HELD.delete(id);
  clearTimeout(st.t); clearInterval(st.rep);
  document.querySelector(`[data-key="${id}"]`)?.classList.remove('held');
  const k = screenKeys(V.gui.screens.get(V.screen))[id] ?? {};
  if (k.onRelease && !st.long) run(k.onRelease, `${id} released`);
}
for (const b of document.querySelectorAll('[data-key]')) {
  b.addEventListener('pointerdown', (e) => { e.preventDefault(); b.setPointerCapture(e.pointerId); keyDown(b.dataset.key); });
  b.addEventListener('pointerup', () => keyUp(b.dataset.key));
  b.addEventListener('pointercancel', () => keyUp(b.dataset.key));
}
const KB = { ArrowUp: 'UP', ArrowDown: 'DOWN', ArrowLeft: 'LEFT', ArrowRight: 'RIGHT', Enter: 'OK', ' ': 'OK', Backspace: 'BACK', Escape: 'BACK',
  h: 'HOME', m: 'MENU', p: 'POWER', '+': 'VOLUP', '=': 'VOLUP', '-': 'VOLDOWN', '0': 'MUTE', ']': 'CHUP', '[': 'CHDOWN', PageUp: 'CHUP', PageDown: 'CHDOWN' };
addEventListener('keydown', (e) => {
  if (e.target.closest?.('input, textarea') || e.ctrlKey || e.metaKey || e.altKey) return;
  const id = KB[e.key]; if (!id) return;
  e.preventDefault(); if (!e.repeat) keyDown(id);
});
addEventListener('keyup', (e) => { const id = KB[e.key]; if (id) keyUp(id); });
addEventListener('blur', () => { for (const id of [...HELD.keys()]) keyUp(id); });

// ── touch: press shows the active colours; a tap is onClick; a hold onLongPress; a sideways drag a slide ─
let touch = null;
const at = (e) => { const r = canvas.getBoundingClientRect(); return { x: ((e.clientX - r.left) / r.width) * 480, y: ((e.clientY - r.top) / r.height) * 800 }; };
canvas.addEventListener('pointerdown', (e) => {
  if (!V.gui) return;
  canvas.setPointerCapture(e.pointerId);
  const p = at(e), h = hitAt(V.hits, p.x, p.y);
  touch = { p, h, long: false, t: null };
  if (h?.el) {
    V.pressed = h.el; draw();
    if (h.el.a.onPress) run(h.el.a.onPress, 'touch');
    if (h.el.a.onLongPress) touch.t = setTimeout(() => { touch.long = true; run(h.el.a.onLongPress, 'touch held'); }, 800);
  }
});
canvas.addEventListener('pointerup', (e) => {
  if (!touch) return;
  const t = touch; touch = null; clearTimeout(t.t);
  const p = at(e), dx = p.x - t.p.x;
  V.pressed = null; draw();
  if (Math.abs(dx) > 60 && Math.abs(p.y - t.p.y) < 80 && !V.popup) {
    const s = V.gui.screens.get(V.screen), cb = dx < 0 ? s?.a.onSlideToLeft : s?.a.onSlideToRight;
    if (cb) run(cb, dx < 0 ? 'slide left' : 'slide right');
    return;
  }
  if (!t.h) return;
  if (t.h.popup && !t.h.el) { if (t.h.outside) { V.popup = null; draw(); } return; }
  if (t.long) return;
  const still = hitAt(V.hits, p.x, p.y);
  if (still?.el !== t.h.el) return;
  if (t.h.el.a.onRelease) run(t.h.el.a.onRelease, 'touch released');
  if (t.h.el.a.onClick) run(t.h.el.a.onClick, 'tap');
});
canvas.addEventListener('wheel', (e) => {
  // a sideways scroll is a slide (the pages of a screen); up and down do nothing on the remote
  if (Math.abs(e.deltaX) < 30 || Math.abs(e.deltaX) < Math.abs(e.deltaY)) return;
  e.preventDefault();
  const s = V.gui?.screens.get(V.screen), cb = e.deltaX > 0 ? s?.a.onSlideToLeft : s?.a.onSlideToRight;
  if (cb && Date.now() - (V.wheelAt ?? 0) > 500) { V.wheelAt = Date.now(); run(cb, 'scroll'); }
}, { passive: false });

// ── the poll (as the remote's guidata) ─────────────────────────────
let pollTimer = null;
function pollSoon(ms = 250) { clearTimeout(pollTimer); pollTimer = setTimeout(poll, ms); }
async function poll() {
  clearTimeout(pollTimer);
  if (V.busy) { pollSoon(300); return; }
  V.busy = true;
  try {
    const r = await api('/admin/api/viewer/poll');
    V.cur = r.cur;
    for (const [id, n] of contentAreas(r.content)) V.areas.set(id, n);
    Object.assign(V.vars, r.els);
    // the page has said these itself (trigger()); ui.js's own "dry-run <action>" line says it once more
    for (const l of r.log ?? []) if (!(['dry', 'live'].includes(l.kind) && /^zz/.test(l.text)) && !(l.kind === 'ui' && /^dry-run /.test(l.text))) say(l.kind, l.text);
    $('#session').textContent = `session: ${r.cur} (way back: ${r.stack.join(' > ')}) · theme ${r.theme}`;
    if (r.error) say('note', `content failed: ${r.error}`);
    draw();
    for (const cb of r.push ?? []) { say('note', `the server asks: ${cb}`); await run(cb, 'pushAction'); }
  } catch (e) { $('#session').textContent = `poll failed: ${e.message}`; }
  finally { V.busy = false; }
  pollSoon(document.hidden ? 5000 : 1000);
}

// 23 Dec: a problem with the real remote (it stopped polling, or reported a crash: src/alerts.js), from the Status API
async function problems() {
  try {
    const s = await api('/admin/api/status');
    const a = s?.alerts ?? [];
    $('#problem').hidden = !a.length;
    $('#problem').textContent = a.map((x) => `The remote ${x.title}: ${x.text}`).join(' ');
  } catch { /* the viewer goes on */ }
  setTimeout(problems, 10_000);
}

// ── start, reload ───────────────────────────────────────────────────
async function reload() {
  const g = await api('/admin/api/viewer/gui');
  V.gui = loadGui(g.xml);
  V.areas.clear(); V.popup = null; V.history = []; V.screen = null;
  loadFonts(V.gui.fonts, () => { draw(); $('#fonts').textContent = fontsLine(); });
  await api('/admin/api/viewer/reset', {});
  changeScreen(V.gui.start);
  $('#fonts').textContent = fontsLine();
  say('note', `layout loaded: ${V.gui.screens.size} screens, start ${V.gui.start}, theme ${g.theme}`);
  pollSoon(50);
}
function fontsLine() {
  const st = fontState(), miss = Object.entries(st).filter(([, s]) => s === 'missing').map(([n]) => n);
  return miss.length ? `fonts: ${miss.join(', ')} not on this machine (stand-in fonts)` : 'fonts: the remote\'s own (from the firmware image)';
}
$('#live').addEventListener('change', (e) => {
  V.live = e.target.checked;
  document.body.classList.toggle('is-live', V.live);
  say(V.live ? 'live' : 'note', V.live ? 'LIVE: actions now reach the house' : 'dry run: actions are only shown');
});
$('#reload').addEventListener('click', () => reload().catch((e) => say('note', e.message)));
$('#logout').addEventListener('click', async () => { await fetch('/admin/api/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }); gate(); });

async function start() {
  $('#live').checked = false; V.live = false; // off on every page load
  if (!(await gate())) return;
  try { await reload(); } catch (e) { say('note', `could not load the layout: ${e.message}`); }
  problems();
}
document.fonts?.load?.('600 23px Geist').then(draw, () => {}); // the stand-in face, when there is no firmware font
start();
// tests and the console: the frame's operations; go(id) opens a screen as a ChangeScreen would (the docked screen,
// which only the server's jump opens: neeoViewer.go('zdock'))
window.neeoViewer = { V, frame: () => V.ops, go: (id) => run(`ChangeScreen('${String(id).replace(/'/g, '')}',1)`, 'console') };
