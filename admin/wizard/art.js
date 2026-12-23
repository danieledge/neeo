// The setup guide's pictures: the remote, its keys, its brain, its dock and the house's services, drawn here as plain
// SVG (our own drawings, not photos). Only fixed markup and numbers go into these strings, never text from the server.
// The remote's screen is left as a hole: the guide lays a canvas over it, drawn by the viewer's renderer.

const INK0 = '#f5f1e8', INK2 = '#8a8780', INK3 = '#56544f', AMBER = '#f4b860', GOOD = '#92c884', BAD = '#e07a6b';

// The remote (a TR2), in a 220 x 640 box (690 with its dock): a brushed light-grey aluminium slab with nearly square
// corners; the black glass across the top holds the 480 x 800 picture at 24, 28, 172 x 287; below it a strip of three
// black keys (MUTE, HOME, POWER), then a black block: BACK across the top with VOL+ and CH+ in its corners, the round
// d-pad with OK in the middle, MENU across the bottom with VOL- and CH- in its corners. Labels in small condensed caps.
export const SCREEN = { x: 24, y: 28, w: 172, h: 287 };
const CROP = 380; // crop: the top of the remote only (its screen and the first keys), faded out below
/** crop 'keys': the keys only, this part of the picture */
export const KEYS_BOX = { x: 18, y: 334, w: 184, h: 254 };
const L = 28, R = 192, MID = 110; // the keys' left and right edges, the middle
const STRIP = { y: 344, h: 27 }, BLOCK = { y: 388, h: 192 }, ROW = 31; // the strip; the black block and its rows
const DPAD = { cx: MID, cy: BLOCK.y + BLOCK.h / 2, r: 58, ok: 25 };
const SIDE = 41; // a corner key's width (MUTE, POWER, VOL, CH)
// each key's box (for its light and a badge beside it)
const KEYS = {
  mute: { x: L, y: STRIP.y, w: SIDE, h: STRIP.h }, home: { x: L + SIDE + 2, y: STRIP.y, w: R - L - 2 * SIDE - 4, h: STRIP.h }, power: { x: R - SIDE, y: STRIP.y, w: SIDE, h: STRIP.h },
  volup: { x: L, y: BLOCK.y, w: SIDE, h: ROW }, back: { x: L + SIDE + 2, y: BLOCK.y, w: R - L - 2 * SIDE - 4, h: ROW }, chup: { x: R - SIDE, y: BLOCK.y, w: SIDE, h: ROW },
  voldown: { x: L, y: BLOCK.y + BLOCK.h - ROW, w: SIDE, h: ROW }, menu: { x: L + SIDE + 2, y: BLOCK.y + BLOCK.h - ROW, w: R - L - 2 * SIDE - 4, h: ROW }, chdown: { x: R - SIDE, y: BLOCK.y + BLOCK.h - ROW, w: SIDE, h: ROW },
  ok: { x: MID - DPAD.ok, y: DPAD.cy - DPAD.ok, w: DPAD.ok * 2, h: DPAD.ok * 2 }
};
const KEY = '#141517', KEYON = '#3a2b12', LABEL = '#e9e7e2', COND = "'Barlow Condensed','Roboto Condensed','Arial Narrow','Helvetica Neue',sans-serif";

/** The remote, front on. hi: the keys to light (mute, home, power, back, menu, ok, up, down, left, right, vol, ch, or
 *  volup / voldown / chup / chdown alone); dock: standing in its dock; badge: { key, text } a note beside a key
 *  ("hold 15 s"); crop: true = the top only, 'keys' = the keys only. */
export function remoteSvg({ hi = [], dock = false, badge = null, crop = false } = {}) {
  const on = (k) => hi.includes(k) || (/^vol/.test(k) && hi.includes('vol')) || (/^ch/.test(k) && hi.includes('ch'));
  const keys = crop === 'keys', H = keys ? KEYS_BOX.h : crop ? CROP : dock ? 690 : 640, Y0 = keys ? KEYS_BOX.y : 0;
  const bodyH = dock ? 612 : 624;
  const ink = (k) => (on(k) ? AMBER : LABEL);
  const ring = (b, rx = 3) => `<rect class="ring" x="${b.x - 3.5}" y="${b.y - 3.5}" width="${b.w + 7}" height="${b.h + 7}" rx="${rx + 3}" fill="none" stroke="${AMBER}" stroke-width="2"/>`;
  const word = (b, text, c, size = 9) => `<text x="${b.x + b.w / 2}" y="${b.y + b.h / 2 + size * 0.36}" text-anchor="middle" font-family="${COND}" font-stretch="condensed" font-size="${size}" font-weight="600" letter-spacing=".06em" fill="${c}">${text}</text>`;
  // a key of the strip or of the block: corners r (4 values: tl tr br bl)
  const keyRect = (b, r, fill) => { const [a, c, d, e] = r; return `<path d="M${b.x + a} ${b.y}H${b.x + b.w - c}Q${b.x + b.w} ${b.y} ${b.x + b.w} ${b.y + c}V${b.y + b.h - d}Q${b.x + b.w} ${b.y + b.h} ${b.x + b.w - d} ${b.y + b.h}H${b.x + e}Q${b.x} ${b.y + b.h} ${b.x} ${b.y + b.h - e}V${b.y + a}Q${b.x} ${b.y} ${b.x + a} ${b.y}Z" fill="${fill}"/>`; };
  const key = (k, r, inner) => { const b = KEYS[k]; return `<g class="${on(k) ? 'hk on' : 'hk'}">${keyRect(b, r, on(k) ? KEYON : KEY)}<path d="M${b.x + 2} ${b.y + 0.8}H${b.x + b.w - 2}" stroke="#fff" stroke-opacity=".07"/>${inner(ink(k), b)}${on(k) ? ring(b) : ''}</g>`; };
  const muteGlyph = (c, b) => { const x = b.x + b.w / 2 - 1, y = b.y + b.h / 2; return `<path d="M${x - 6} ${y - 2.4}h2.6l3.8-3.4v11.6l-3.8-3.4h-2.6z" fill="none" stroke="${c}" stroke-width="1.2" stroke-linejoin="round"/><path d="M${x - 7} ${y + 6.5}L${x + 7} ${y - 6.5}" stroke="${c}" stroke-width="1.3" stroke-linecap="round"/>`; };
  const powerGlyph = (c, b) => { const x = b.x + b.w / 2, y = b.y + b.h / 2 + 0.6; return `<path d="M${x - 4} ${y - 3.6}a5.6 5.6 0 1 0 8 0" fill="none" stroke="${c}" stroke-width="1.4" stroke-linecap="round"/><path d="M${x} ${y - 7}v5.4" stroke="${c}" stroke-width="1.4" stroke-linecap="round"/>`; };
  const sign = (t) => (c, b) => `<text x="${b.x + b.w / 2}" y="${b.y + b.h / 2 + 4.6}" text-anchor="middle" font-family="${COND}" font-size="15" font-weight="500" fill="${c}">${t}</text>`;
  const sideWord = (t, x) => `<text x="${x}" y="${DPAD.cy + 3}" text-anchor="middle" font-family="${COND}" font-stretch="condensed" font-size="8" font-weight="600" letter-spacing=".08em" fill="${on(t.toLowerCase() + 'up') || on(t.toLowerCase() + 'down') ? AMBER : '#9b9993'}">${t}</text>`;
  // the d-pad: a ring of four arrows around OK
  const arrows = ['up', 'right', 'down', 'left'].map((d, i) => {
    const a = (i * Math.PI) / 2, cx = MID + Math.sin(a) * 42, cy = DPAD.cy - Math.cos(a) * 42;
    return `<path d="M${cx - 4.5} ${cy + 2.2}l4.5 -4.5l4.5 4.5" transform="rotate(${i * 90} ${cx} ${cy})" fill="none" stroke="${on(d) ? AMBER : '#b9b7b1'}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`;
  }).join('');
  const lit = ['up', 'right', 'down', 'left'].filter(on);
  const okOn = on('ok');
  const b2 = badge ? (() => {
    const k = KEYS[badge.key] ?? KEYS.power, x = k.x + k.w / 2, y = k.y + k.h / 2;
    const right = x >= MID || badge.key === 'home', w = Math.max(64, badge.text.length * 6.6 + 18);
    const x1 = right ? k.x + k.w + 5 : k.x - 5, bx = right ? 214 : 6;
    return `<g class="badge"><line x1="${x1}" y1="${y}" x2="${bx}" y2="${y}" stroke="${AMBER}" stroke-width="1.5" stroke-dasharray="3 3"/><rect x="${right ? bx : bx - w}" y="${y - 13}" width="${w}" height="26" rx="13" fill="${AMBER}"/><text x="${right ? bx + w / 2 : bx - w / 2}" y="${y + 4.5}" text-anchor="middle" font-size="12" font-weight="700" fill="#1d1509">${badge.text}</text></g>`;
  })() : '';
  const base = dock ? `<g class="dock"><path d="M6 606 L214 606 L220 664 Q110 690 0 664 Z" fill="url(#rdock)" stroke="#34353a"/><path d="M12 618 H208" fill="none" stroke="#45464c" stroke-width="1.2"/><ellipse cx="110" cy="672" rx="96" ry="8" fill="#000" opacity=".35"/><circle cx="110" cy="650" r="3" fill="${GOOD}" class="led"/></g>` : '';
  const BY = BLOCK.y, BH = BLOCK.h;
  return `<svg viewBox="${keys ? KEYS_BOX.x : badge ? -40 : 0} ${Y0} ${keys ? KEYS_BOX.w : badge ? 300 : 220} ${H}" xmlns="http://www.w3.org/2000/svg" role="img" aria-hidden="true" font-family="Geist, system-ui, sans-serif">
<defs>
 <linearGradient id="rbody" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stop-color="#8e9195"/><stop offset=".035" stop-color="#c3c6ca"/><stop offset=".3" stop-color="#d4d6d9"/><stop offset=".62" stop-color="#c9cbce"/><stop offset=".965" stop-color="#b8bbbf"/><stop offset="1" stop-color="#7f8286"/></linearGradient>
 <linearGradient id="rsheen" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".22"/><stop offset=".35" stop-color="#fff" stop-opacity="0"/><stop offset=".8" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".12"/></linearGradient>
 <pattern id="rbrush" width="220" height="3" patternUnits="userSpaceOnUse"><path d="M0 .5H220" stroke="#fff" stroke-opacity=".07" stroke-width=".6"/><path d="M0 2H220" stroke="#000" stroke-opacity=".035" stroke-width=".5"/></pattern>
 <linearGradient id="rglass" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stop-color="#1a1b1e"/><stop offset=".5" stop-color="#060607"/><stop offset="1" stop-color="#101113"/></linearGradient>
 <linearGradient id="rdock" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#2a2b30"/><stop offset="1" stop-color="#121316"/></linearGradient>
 <radialGradient id="rpad" cx=".5" cy=".38" r=".62"><stop offset="0" stop-color="#202124"/><stop offset="1" stop-color="#111214"/></radialGradient>
 <linearGradient id="rfadekg" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#000"/><stop offset=".05" stop-color="#fff"/><stop offset=".93" stop-color="#fff"/><stop offset="1" stop-color="#000"/></linearGradient>
 <linearGradient id="rfadeg" x1="0" x2="0" y1="0" y2="1"><stop offset=".82" stop-color="#fff"/><stop offset="1" stop-color="#000"/></linearGradient>
</defs>
${crop && !keys ? `<mask id="rfade"><rect x="0" y="0" width="220" height="${CROP}" fill="url(#rfadeg)"/></mask>` : ''}
${keys ? `<mask id="rfadek"><rect x="${KEYS_BOX.x}" y="${Y0}" width="${KEYS_BOX.w}" height="${H}" fill="url(#rfadekg)"/></mask>` : ''}
<g${keys ? ' mask="url(#rfadek)"' : crop ? ' mask="url(#rfade)"' : ''}>
<rect x="10" y="8" width="200" height="${bodyH}" rx="7" fill="url(#rbody)"/>
<rect x="10" y="8" width="200" height="${bodyH}" rx="7" fill="url(#rbrush)"/>
<rect x="10" y="8" width="200" height="${bodyH}" rx="7" fill="url(#rsheen)"/>
<rect x="10.5" y="8.5" width="199" height="${bodyH - 1}" rx="6.5" fill="none" stroke="#e9ebed" stroke-opacity=".55"/>
<rect x="14" y="12" width="192" height="318" rx="4" fill="url(#rglass)" stroke="#000" stroke-width="1"/>
<path d="M18 13 H202" stroke="#fff" stroke-opacity=".08"/>
<rect x="${SCREEN.x}" y="${SCREEN.y}" width="${SCREEN.w}" height="${SCREEN.h}" fill="#000"/>
<rect x="${L - 1.5}" y="${STRIP.y - 1.5}" width="${R - L + 3}" height="${STRIP.h + 3}" rx="4" fill="#0a0a0b"/>
${key('mute', [3, 1, 1, 3], muteGlyph)}${key('home', [1, 1, 1, 1], (c, b) => word(b, 'HOME', c))}${key('power', [1, 3, 3, 1], powerGlyph)}
<rect x="${L - 1.5}" y="${BY - 1.5}" width="${R - L + 3}" height="${BH + 3}" rx="5" fill="#0a0a0b"/>
<rect x="${L + SIDE + 2}" y="${BY + ROW + 2}" width="${R - L - 2 * SIDE - 4}" height="${BH - 2 * ROW - 4}" fill="${KEY}"/>
<rect x="${L}" y="${BY + ROW + 2}" width="${SIDE}" height="${BH - 2 * ROW - 4}" fill="${KEY}"/>
<rect x="${R - SIDE}" y="${BY + ROW + 2}" width="${SIDE}" height="${BH - 2 * ROW - 4}" fill="${KEY}"/>
${key('volup', [4, 1, 1, 1], sign('+'))}${key('back', [1, 1, 1, 1], (c, b) => word(b, 'BACK', c))}${key('chup', [1, 4, 1, 1], sign('+'))}
${sideWord('VOL', L + SIDE / 2)}${sideWord('CH', R - SIDE / 2)}
<circle cx="${MID}" cy="${DPAD.cy}" r="${DPAD.r + 2}" fill="#0a0a0b"/>
<circle cx="${MID}" cy="${DPAD.cy}" r="${DPAD.r}" fill="url(#rpad)"/>
${lit.map((d) => { const i = ['up', 'right', 'down', 'left'].indexOf(d), a0 = (i * 90 - 135) * Math.PI / 180, a1 = (i * 90 - 45) * Math.PI / 180, ro = DPAD.r - 2, ri = DPAD.ok + 6;
    const P = (r, a) => `${(MID + Math.cos(a) * r).toFixed(1)} ${(DPAD.cy + Math.sin(a) * r).toFixed(1)}`;
    return `<path class="hk on" d="M${P(ri, a0)}L${P(ro, a0)}A${ro} ${ro} 0 0 1 ${P(ro, a1)}L${P(ri, a1)}A${ri} ${ri} 0 0 0 ${P(ri, a0)}Z" fill="${KEYON}" stroke="${AMBER}" stroke-width="1.6"/>`; }).join('')}
${arrows}
<g class="${okOn ? 'hk on' : 'hk'}"><circle cx="${MID}" cy="${DPAD.cy}" r="${DPAD.ok + 2}" fill="#0a0a0b"/><circle cx="${MID}" cy="${DPAD.cy}" r="${DPAD.ok}" fill="${okOn ? KEYON : '#18191b'}"/>${word(KEYS.ok, 'OK', ink('ok'), 10)}${okOn ? `<circle class="ring" cx="${MID}" cy="${DPAD.cy}" r="${DPAD.ok + 5}" fill="none" stroke="${AMBER}" stroke-width="2"/>` : ''}</g>
${key('voldown', [1, 1, 1, 4], sign('−'))}${key('menu', [1, 1, 1, 1], (c, b) => word(b, 'MENU', c))}${key('chdown', [1, 1, 4, 1], sign('−'))}
${base}
</g>
${b2}
</svg>`;
}
/** Where the screen hole is, as fractions of the remote picture (for the canvas laid over it). */
export function screenBox({ dock = false, badge = null, crop = false } = {}) {
  const W = badge ? 300 : 220, X0 = badge ? -40 : 0, H = crop ? CROP : dock ? 690 : 640;
  return { left: (SCREEN.x - X0) / W, top: SCREEN.y / H, width: SCREEN.w / W, height: SCREEN.h / H, ratio: W / H };
}

/** The NEEO brain: a dark puck with a light ring; press: a finger's touch on its top, the ring blinking. */
export function brainSvg({ press = true, blink = true } = {}) {
  return `<svg viewBox="0 0 320 230" xmlns="http://www.w3.org/2000/svg" role="img" aria-hidden="true" font-family="Geist, system-ui, sans-serif">
<defs>
 <linearGradient id="bside" x1="0" x2="1"><stop offset="0" stop-color="#141518"/><stop offset=".35" stop-color="#2a2b30"/><stop offset=".7" stop-color="#1f2024"/><stop offset="1" stop-color="#101113"/></linearGradient>
 <radialGradient id="btop" cx=".45" cy=".35" r=".8"><stop offset="0" stop-color="#34353b"/><stop offset="1" stop-color="#1c1d21"/></radialGradient>
</defs>
<ellipse cx="160" cy="196" rx="120" ry="18" fill="#000" opacity=".45"/>
<path d="M44 112 L44 160 Q160 214 276 160 L276 112 Z" fill="url(#bside)"/>
<ellipse cx="160" cy="112" rx="116" ry="42" fill="url(#btop)" stroke="#3b3c42"/>
<ellipse cx="160" cy="112" rx="96" ry="34" fill="none" stroke="#2d2e33"/>
<ellipse class="${blink ? 'bring blink' : 'bring'}" cx="160" cy="112" rx="104" ry="37.5" fill="none" stroke="#4fb3ff" stroke-width="2.2" stroke-opacity=".9"/>
${press ? `<g class="tap"><ellipse cx="160" cy="110" rx="26" ry="9" fill="${AMBER}" opacity=".22"/><ellipse class="ripple" cx="160" cy="110" rx="26" ry="9" fill="none" stroke="${AMBER}" stroke-width="2"/>
<path d="M160 22 v52" stroke="${AMBER}" stroke-width="3" stroke-linecap="round"/><path d="M148 64 l12 14 l12 -14" fill="none" stroke="${AMBER}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
<rect x="182" y="24" width="96" height="28" rx="14" fill="${AMBER}"/><text x="230" y="43" text-anchor="middle" font-size="13" font-weight="700" fill="#1d1509">press 1 s</text></g>` : ''}
</svg>`;
}

/** Remote, brain and Home Assistant, joined by this server: the welcome picture. */
export function welcomeSvg() {
  return `<svg viewBox="0 0 440 400" xmlns="http://www.w3.org/2000/svg" role="img" aria-hidden="true" font-family="Geist, system-ui, sans-serif">
<defs><radialGradient id="wg" cx=".5" cy=".45" r=".55"><stop offset="0" stop-color="${AMBER}" stop-opacity=".13"/><stop offset="1" stop-color="${AMBER}" stop-opacity="0"/></radialGradient>
<linearGradient id="wb" x1="0" x2="1"><stop offset="0" stop-color="#8e9195"/><stop offset=".06" stop-color="#c3c6ca"/><stop offset=".4" stop-color="#d4d6d9"/><stop offset=".94" stop-color="#b8bbbf"/><stop offset="1" stop-color="#7f8286"/></linearGradient></defs>
<circle cx="220" cy="190" r="190" fill="url(#wg)"/>
<path d="M150 150 C210 150 230 92 292 92" fill="none" stroke="#4fb3ff" stroke-opacity=".7" stroke-width="2" stroke-dasharray="4 6" class="flow"/>
<path d="M150 230 C210 230 230 288 292 288" fill="none" stroke="${GOOD}" stroke-opacity=".8" stroke-width="2" stroke-dasharray="4 6" class="flow"/>
<g transform="translate(70 40)"><rect width="84" height="290" rx="4" fill="url(#wb)"/><rect x="0.5" y="0.5" width="83" height="289" rx="3.5" fill="none" stroke="#eceef0" stroke-opacity=".5"/><rect x="3" y="3" width="78" height="126" rx="2" fill="#09090a"/><rect x="8" y="9" width="68" height="114" fill="#000"/>
 <text x="15" y="28" font-size="9" fill="${INK0}" font-weight="600">Lounge</text><rect x="14" y="36" width="56" height="24" rx="5" fill="#2a2b30"/><circle cx="23" cy="48" r="5" fill="${AMBER}"/><rect x="32" y="44" width="30" height="4" rx="2" fill="${INK0}"/><rect x="32" y="51" width="18" height="3" rx="1.5" fill="${INK2}"/>
 <rect x="14" y="66" width="56" height="20" rx="5" fill="#1f2024"/><rect x="20" y="74" width="26" height="4" rx="2" fill="${INK2}"/><rect x="14" y="91" width="56" height="20" rx="5" fill="#1f2024"/><rect x="20" y="99" width="20" height="4" rx="2" fill="${INK2}"/>
 <rect x="10" y="138" width="64" height="12" rx="1.5" fill="#141517"/><path d="M27 138v12M57 138v12" stroke="#c9cbce" stroke-width="1"/>
 <rect x="10" y="156" width="64" height="78" rx="2" fill="#141517"/><path d="M10 168H74M10 222H74M27 156v12M57 156v12M27 222v12M57 222v12" stroke="#c9cbce" stroke-width="1"/><circle cx="42" cy="195" r="22" fill="#1c1d20" stroke="#0a0a0b" stroke-width="1.5"/><circle cx="42" cy="195" r="9" fill="#141517" stroke="#0a0a0b"/></g>
<text x="112" y="362" text-anchor="middle" font-size="15" fill="${INK0}" font-weight="600">Your remote</text>
<g transform="translate(292 48)"><ellipse cx="54" cy="66" rx="56" ry="9" fill="#000" opacity=".45"/><path d="M2 34 V54 Q54 78 106 54 V34 Z" fill="#1f2024"/><ellipse cx="54" cy="34" rx="52" ry="19" fill="#2c2d32" stroke="#3d3e44"/><ellipse cx="54" cy="34" rx="45" ry="16" fill="none" stroke="#4fb3ff" stroke-opacity=".85" stroke-width="1.8"/></g>
<text x="346" y="152" text-anchor="middle" font-size="15" fill="${INK0}" font-weight="600">Its brain</text>
<text x="346" y="171" text-anchor="middle" font-size="12.5" fill="${INK2}">only for pairing</text>
<g transform="translate(304 236)"><rect width="84" height="84" rx="22" fill="#1b2a22" stroke="#2f4a3b"/><path d="M42 20 L64 38 V64 H20 V38 Z" fill="none" stroke="${GOOD}" stroke-width="3.2" stroke-linejoin="round"/><rect x="36" y="47" width="12" height="17" rx="2" fill="${GOOD}"/></g>
<text x="346" y="344" text-anchor="middle" font-size="15" fill="${INK0}" font-weight="600">Home Assistant</text>
<text x="346" y="363" text-anchor="middle" font-size="12.5" fill="${INK2}">your home</text>
</svg>`;
}

const tone = (s) => (s === 'good' ? GOOD : s === 'bad' ? BAD : s === 'part' ? AMBER : INK3);
/** This server in the middle, the remote on its left, the services on its right, each line coloured by its state.
 *  st: { ha, ma, atv, protect, mqtt } each 'good' | 'bad' | 'part' | 'off'. */
export function servicesSvg(st) {
  const items = [['ha', 'Home Assistant', true], ['ma', 'Music Assistant'], ['atv', 'Apple TV'], ['protect', 'Cameras (Protect)'], ['mqtt', 'MQTT broker']];
  const y0 = 46, dy = 52;
  const lines = items.map(([k, name, need], i) => {
    const y = y0 + i * dy, c = tone(st[k]);
    return `<path d="M232 150 C292 150 292 ${y} 352 ${y}" fill="none" stroke="${c}" stroke-width="${st[k] === 'off' ? 1.4 : 2.2}" ${st[k] === 'off' ? 'stroke-dasharray="3 5"' : ''} class="${st[k] === 'good' ? 'flow' : ''}"/>
<circle cx="360" cy="${y}" r="7" fill="${c}"${st[k] === 'off' ? ` fill-opacity=".25" stroke="${INK3}"` : ''}/>
<text x="374" y="${y + 5}" font-size="15" font-weight="${need ? 700 : 500}" fill="${st[k] === 'off' ? INK2 : INK0}">${name}</text>`;
  }).join('');
  return `<svg viewBox="30 10 490 280" xmlns="http://www.w3.org/2000/svg" role="img" aria-hidden="true" font-family="Geist, system-ui, sans-serif">
<path d="M92 150 H168" stroke="${AMBER}" stroke-width="2" stroke-dasharray="4 6" class="flow"/>
<g transform="translate(44 70)"><rect width="44" height="160" rx="2.5" fill="#c6c8cb"/><rect x="2" y="2" width="40" height="70" rx="1.5" fill="#050506"/><rect x="5" y="6" width="34" height="62" fill="#000"/><rect x="5" y="77" width="34" height="7" rx="1" fill="#141517"/><rect x="5" y="88" width="34" height="44" rx="1.5" fill="#141517"/><circle cx="22" cy="110" r="11" fill="#1c1d20" stroke="#0a0a0b"/></g>
<text x="66" y="258" text-anchor="middle" font-size="13" fill="${INK2}">remote</text>
<g transform="translate(168 112)"><rect width="64" height="76" rx="12" fill="#212226" stroke="#3a3b41"/><rect x="12" y="16" width="40" height="8" rx="4" fill="#2e2f34"/><rect x="12" y="32" width="40" height="8" rx="4" fill="#2e2f34"/><circle cx="18" cy="56" r="3" fill="${AMBER}"/><circle cx="28" cy="56" r="3" fill="${GOOD}"/></g>
<text x="200" y="210" text-anchor="middle" font-size="13" fill="${INK2}">this server</text>
${lines}
</svg>`;
}

/** Wi-Fi: the remote with waves, moving from one network to another. */
export function wifiSvg(off = false) {
  const c = off ? INK3 : AMBER;
  return `<svg viewBox="0 0 520 260" xmlns="http://www.w3.org/2000/svg" role="img" aria-hidden="true" font-family="Geist, system-ui, sans-serif">
<g transform="translate(70 40)"><rect width="56" height="180" rx="3" fill="#c6c8cb"/><rect x="2.5" y="2.5" width="51" height="80" rx="2" fill="#050506"/><rect x="6" y="7" width="44" height="72" fill="#000"/><rect x="7" y="88" width="42" height="8" rx="1" fill="#141517"/><rect x="7" y="101" width="42" height="52" rx="1.5" fill="#141517"/><circle cx="28" cy="127" r="13" fill="#1c1d20" stroke="#0a0a0b"/></g>
${[0, 1, 2].map((i) => `<path d="M${170 + i * 16} ${86 - i * 16} a${40 + i * 22} ${40 + i * 22} 0 0 1 0 ${88 + i * 32}" fill="none" stroke="${c}" stroke-opacity="${0.9 - i * 0.25}" stroke-width="3" stroke-linecap="round" class="${off ? '' : `wave w${i}`}"/>`).join('')}
<g transform="translate(330 64)"><rect width="140" height="44" rx="22" fill="#212226" stroke="#3a3b41"/><text x="70" y="27" text-anchor="middle" font-size="13" fill="${INK2}">Home Wi-Fi</text></g>
<g transform="translate(330 132)"><rect width="140" height="44" rx="22" fill="${off ? '#212226' : '#3a3227'}" stroke="${off ? '#3a3b41' : '#6b5534'}"/><text x="70" y="27" text-anchor="middle" font-size="13" font-weight="600" fill="${off ? INK2 : AMBER}">IoT Wi-Fi</text></g>
</svg>`;
}

/** The finish: a check in a ring. */
export function doneSvg() {
  return `<svg viewBox="0 0 220 220" xmlns="http://www.w3.org/2000/svg" role="img" aria-hidden="true">
<circle cx="110" cy="110" r="84" fill="#1b2a22" stroke="#2f4a3b" stroke-width="2"/>
<circle cx="110" cy="110" r="98" fill="none" stroke="${GOOD}" stroke-opacity=".25" stroke-width="2" class="ripple2"/>
<path d="M72 112 l26 26 l52 -58" fill="none" stroke="${GOOD}" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" class="draw"/>
</svg>`;
}
