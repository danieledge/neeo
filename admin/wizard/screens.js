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

/** Draw one of the built-in screens (s_ohno, s_pair, s_pairing, s_fwprep, s_fwapply) into a 480 x 800 canvas; the
 *  button whose onClick is Pick() is lit as if pressed (the one to choose). */
export function drawBuiltin(cv, id, y0 = 0) {
  const g = gui();
  const draw = () => {
    const ctx = cv.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, -y0); // a part of the screen only: the canvas is that part's height
    const pick = [...(g.screens.get(id)?.c ?? [])].find((el) => el.name === 'button' && el.a.onClick === 'Pick()');
    const f = frame(g, { screen: id, vars: TR2_VARS, rows: (n) => fontReady(n)?.font.h, now: new Date() });
    paint(ctx, f.ops, new Map());
    if (pick) { // a ring round the one to press, as the guide's pictures mark keys
      const c = ctx, x = Number(pick.a.x), y = Number(pick.a.y) + g.statusBar, w = Number(pick.a.width), h = Number(pick.a.height);
      c.save(); c.strokeStyle = '#f4b860'; c.lineWidth = 6; c.beginPath(); c.roundRect(x - 10, y - 10, w + 20, h + 20, 16); c.stroke(); c.restore();
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  };
  loadFonts(g.fonts, draw);
  draw();
}

/** Draw a designer preview answer ({ gui, content, els, pics, screen }) into a 480 x 800 canvas. */
export async function drawPreview(cv, r) {
  const g = loadGui(r.gui), images = new Map();
  await Promise.all(Object.entries(r.pics ?? {}).map(([hsh, url]) => new Promise((res) => { const im = new Image(); im.onload = () => { images.set(`neeo/c/${hsh}`, im); res(); }; im.onerror = res; im.src = url; })));
  const areas = contentAreas(r.content), vars = { ...TR2_VARS, ...r.els }, screen = `z${r.screen ?? 'home'}`;
  const draw = () => {
    const f = frame(g, { screen, areas, vars, image: (u) => { const im = images.get(u); return im ? { w: im.naturalWidth, h: im.naturalHeight } : null; }, rows: (n) => fontReady(n)?.font.h, now: new Date() });
    paint(cv.getContext('2d'), f.ops, images);
  };
  loadFonts(g.fonts, draw);
  draw();
}
