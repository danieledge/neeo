// The remote's own screens for the setup guide, drawn by the viewer's renderer (admin/viewer/model.js + paint.js) with
// the remote's bitmap fonts when a firmware image is on this machine. The start-up and firmware screens are the
// remote's built-in ones (it shows them before any server answers), written out here with their main lines and buttons
// where the remote puts them (the lines it fills in at run time, such as the error's details, are left out);
// Home and the docked screen come from the designer's preview of a config (POST /admin/api/designer/preview).
import { loadGui, contentAreas, frame, TR2_VARS } from '/admin/viewer/model.js';
import { paint, loadFonts, fontReady } from '/admin/viewer/paint.js';

const T = (y, text, font = 'normal', extra = '') => `<textView font="${font}" alignment="Center" x="0" y="${y}" width="480" height="${font === 'normal' ? 25 : 40}" textColor="#FFFFFFFF" ${extra} text="${text}"/>`;
const B = (y, text, cb = 'X()') => `<button font="large" x="77" y="${y}" height="70" width="330" edgeRadius="7" onClick="${cb}" backgroundColor="#FF00B4FF" textColor="#FFFFFFFF" text="${text}"/>`;
const BRAIN = (y) => `<graphicElement type="Circle" x="190" y="${y}" width="100" height="100" radius="50" elementColor="#FF2A2B30"/><graphicElement type="Circle" x="202" y="${y + 12}" width="76" height="76" radius="38" elementColor="#FF4FB3FF"/><graphicElement type="Circle" x="206" y="${y + 16}" width="68" height="68" radius="34" elementColor="#FF1C1D21"/>`;
const XML = `<doc><guiConfig startScreenId="s_ohno" backgroundGradientColorTop="#FF000000" backgroundGradientColorBottom="#FF000000"/>
<font-styles><font-style name="normal"/><font-style name="large"/><font-style name="largelight"/></font-styles>
<screen type="Custom" id="s_ohno" backgroundColor="#FF000000">
 ${T(80, 'Oh no!', 'largelight')}
 ${T(250, 'Something went wrong!')}
 ${B(480, 'TRY AGAIN')}
 ${B(570, 'CHANGE BRAIN', 'Pick()')}
</screen>
<screen type="Custom" id="s_pair" backgroundColor="#FF000000">
 ${T(85, 'Pair NEEO', 'largelight')}
 ${T(197, 'When you\'re done setting up your')}
 ${T(227, 'NEEO Brain, press the top')}
 ${T(257, 'for 1 second.')}
 ${BRAIN(320)}
 ${T(477, 'Tap PAIR while the LED is blinking.')}
 ${B(590, 'PAIR', 'Pick()')}
</screen>
<screen type="Custom" id="s_pairing" backgroundColor="#FF000000">
 ${T(150, 'Pairing', 'largelight')}
 ${BRAIN(330)}
 ${T(609, 'Connecting...')}
</screen>
<screen type="Custom" id="s_fwprep" backgroundColor="#FF000000">
 ${T(270, 'Preparing Remote firmware upgrade...')}
</screen>
<screen type="Custom" id="s_fwapply" backgroundColor="#FF000000">
 ${T(270, 'Please wait, applying updates...')}
</screen>
</doc>`;
let G = null;
const gui = () => (G ??= loadGui(XML));

// ── canvases drawn at the device's pixels ────────────────────────────
// Each canvas keeps its painter, (ctx) => void, drawing in the remote's own 480-wide pixels. The canvas's backing store
// is a whole multiple k of that, picked from its size on the page times devicePixelRatio, so the remote's bitmap fonts
// are drawn crisp (k = 2 on a phone) and never stretched up by the browser. A resize redraws at the new k.
const live = new Map(); // canvas -> { paint, h, y0, k }
const seen = new ResizeObserver((es) => { for (const e of es) fit(e.target); });
function fit(cv) {
  const c = live.get(cv);
  if (!c) return;
  if (!cv.isConnected) return; // not on the page yet: drawn when it is laid out (the observer)
  const k = Math.max(1, Math.min(4, Math.ceil(((cv.clientWidth || 240) * (globalThis.devicePixelRatio || 1)) / 480)));
  if (k !== c.k || cv.width !== 480 * k) { c.k = k; cv.width = 480 * k; cv.height = c.h * k; }
  const ctx = cv.getContext('2d');
  ctx.setTransform(k, 0, 0, k, 0, -c.y0 * k);
  ctx.imageSmoothingEnabled = false;
  c.paint(ctx);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}
const redrawAll = () => { for (const cv of [...live.keys()]) fit(cv); };
/** Give a canvas its painter (h: the height drawn, y0: the first row of the screen it shows) and draw it. */
export function mount(cv, paint, { h = 800, y0 = 0 } = {}) {
  for (const [c, v] of live) if (v.k && !c.isConnected) { live.delete(c); seen.unobserve(c); } // pictures of a step left behind
  const had = live.get(cv);
  live.set(cv, { paint, h, y0, k: had?.k ?? 0 });
  if (!had) seen.observe(cv);
  fit(cv);
}

/** A painter for one of the built-in screens (s_ohno, s_pair, s_pairing, s_fwprep, s_fwapply); the button whose onClick
 *  is Pick() gets a ring (the one to choose). */
export function builtin(id) {
  const g = gui();
  loadFonts(g.fonts, redrawAll);
  return (ctx) => {
    const pick = [...(g.screens.get(id)?.c ?? [])].find((el) => el.name === 'button' && el.a.onClick === 'Pick()');
    const f = frame(g, { screen: id, vars: TR2_VARS, rows: (n) => fontReady(n)?.font.h, now: new Date() });
    paint(ctx, f.ops, new Map());
    if (pick) {
      const x = Number(pick.a.x), y = Number(pick.a.y) + g.statusBar, w = Number(pick.a.width), h = Number(pick.a.height);
      ctx.save(); ctx.strokeStyle = '#f4b860'; ctx.lineWidth = 6; ctx.beginPath(); ctx.roundRect(x - 10, y - 10, w + 20, h + 20, 16); ctx.stroke(); ctx.restore();
    }
  };
}

/** A painter for a designer preview answer ({ gui, content, els, pics, screen }), its pictures loaded first. */
export async function preview(r) {
  const g = loadGui(r.gui), images = new Map();
  await Promise.all(Object.entries(r.pics ?? {}).map(([hsh, url]) => new Promise((res) => { const im = new Image(); im.onload = () => { images.set(`neeo/c/${hsh}`, im); res(); }; im.onerror = res; im.src = url; })));
  const areas = contentAreas(r.content), vars = { ...TR2_VARS, ...r.els }, screen = `z${r.screen ?? 'home'}`;
  loadFonts(g.fonts, redrawAll);
  return (ctx) => {
    const f = frame(g, { screen, areas, vars, image: (u) => { const im = images.get(u); return im ? { w: im.naturalWidth, h: im.naturalHeight } : null; }, rows: (n) => fontReady(n)?.font.h, now: new Date() });
    paint(ctx, f.ops, images);
  };
}

/** A painter for a plain black screen with a line or two of text (no preview yet, drawing...). */
export function message(text) {
  return (ctx) => {
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, 480, 800);
    if (!text) return;
    ctx.fillStyle = '#8a8780'; ctx.font = '600 26px Geist, system-ui, sans-serif'; ctx.textAlign = 'center';
    text.split('\n').forEach((l, i) => ctx.fillText(l, 240, 380 + i * 36));
  };
}
/** The painter a canvas has now (to copy it into the enlarged view). */
export const painterOf = (cv) => live.get(cv) ?? null;
