// The setup guide's pictures: the remote, its keys, its brain, its dock and the house's services, drawn here as plain
// SVG (our own drawings, not photos). Only fixed markup and numbers go into these strings, never text from the server.
// The remote's screen is left as a hole: the guide lays a canvas over it, drawn by the viewer's renderer.

const INK0 = '#f5f1e8', INK2 = '#8a8780', INK3 = '#56544f', AMBER = '#f4b860', GOOD = '#92c884', BAD = '#e07a6b';

// the remote, in a 220 x 640 box (680 with its dock); the screen at 32, 40, 156 x 260 (480 x 800 scaled)
export const SCREEN = { x: 32, y: 40, w: 156, h: 260 };
const CROP = 372; // crop: the top of the remote only (its screen and the first keys), faded out below
const KEYS = {
  back: { x: 52, y: 352, w: 44, h: 22, label: 'BACK', pill: true },
  power: { cx: 110, cy: 352, r: 14, glyph: 'power' },
  menu: { x: 168, y: 352, w: 44, h: 22, label: 'MENU', pill: true },
  ok: { cx: 110, cy: 440, r: 22, label: 'OK' },
  vol: { x: 30, y: 512, w: 40, h: 96 }, ch: { x: 150, y: 512, w: 40, h: 96 },
  mute: { cx: 110, cy: 560, r: 16, glyph: 'mute' }
};
const hiFill = (on) => (on ? AMBER : '#34353b');
const hiInk = (on) => (on ? '#1d1509' : INK2);

/** The remote, front on. hi: the keys to light (back, power, menu, ok, up, down, left, right, vol, ch, mute); dock:
 *  standing in its dock; badge: { key, text } a note beside a key ("hold 15 s"). */
export function remoteSvg({ hi = [], dock = false, badge = null, crop = false } = {}) {
  const on = (k) => hi.includes(k);
  const keys = crop === 'keys', H = keys ? 300 : crop ? CROP : dock ? 690 : 640, Y0 = keys ? 322 : 0;
  const pill = (k) => { const b = KEYS[k]; return `<g class="${on(k) ? 'hk on' : 'hk'}"><rect x="${b.x - b.w / 2}" y="${b.y - b.h / 2}" width="${b.w}" height="${b.h}" rx="${b.h / 2}" fill="${hiFill(on(k))}"/><text x="${b.x}" y="${b.y + 3.5}" text-anchor="middle" font-size="9.5" font-weight="700" letter-spacing=".08em" fill="${hiInk(on(k))}">${b.label}</text>${on(k) ? `<rect class="ring" x="${b.x - b.w / 2 - 4}" y="${b.y - b.h / 2 - 4}" width="${b.w + 8}" height="${b.h + 8}" rx="${b.h / 2 + 4}" fill="none" stroke="${AMBER}" stroke-width="2"/>` : ''}</g>`; };
  const round = (k, inner) => { const b = KEYS[k]; return `<g class="${on(k) ? 'hk on' : 'hk'}"><circle cx="${b.cx}" cy="${b.cy}" r="${b.r}" fill="${hiFill(on(k))}"/>${inner(hiInk(on(k)), b)}${on(k) ? `<circle class="ring" cx="${b.cx}" cy="${b.cy}" r="${b.r + 5}" fill="none" stroke="${AMBER}" stroke-width="2"/>` : ''}</g>`; };
  const powerGlyph = (c, b) => `<path d="M${b.cx - 4.6} ${b.cy - 3.8}a6.2 6.2 0 1 0 9.2 0" fill="none" stroke="${c}" stroke-width="1.9" stroke-linecap="round"/><path d="M${b.cx} ${b.cy - 7}v6" stroke="${c}" stroke-width="1.9" stroke-linecap="round"/>`;
  const muteGlyph = (c, b) => `<path d="M${b.cx - 7} ${b.cy - 2.5}h3l4-3.5v12l-4-3.5h-3z" fill="${c}"/><path d="M${b.cx + 3} ${b.cy - 3}l5 6m0-6l-5 6" stroke="${c}" stroke-width="1.6" stroke-linecap="round"/>`;
  const okGlyph = (c, b) => `<text x="${b.cx}" y="${b.cy + 4}" text-anchor="middle" font-size="11" font-weight="700" letter-spacing=".06em" fill="${c}">OK</text>`;
  const rocker = (k, a, z) => { const b = KEYS[k]; return `<g class="${on(k) ? 'hk on' : 'hk'}"><rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="20" fill="${hiFill(on(k))}" stroke="#404147" stroke-width="${on(k) ? 0 : 1}"/><text x="${b.x + b.w / 2}" y="${b.y + 24}" text-anchor="middle" font-size="17" font-weight="600" fill="${hiInk(on(k))}">${a}</text><text x="${b.x + b.w / 2}" y="${b.y + b.h - 14}" text-anchor="middle" font-size="17" font-weight="600" fill="${hiInk(on(k))}">${z}</text><text x="${b.x + b.w / 2}" y="${b.y + b.h / 2 + 3.5}" text-anchor="middle" font-size="8.5" font-weight="700" letter-spacing=".1em" fill="${on(k) ? '#1d1509' : INK3}">${k.toUpperCase()}</text>${on(k) ? `<rect class="ring" x="${b.x - 4}" y="${b.y - 4}" width="${b.w + 8}" height="${b.h + 8}" rx="24" fill="none" stroke="${AMBER}" stroke-width="2"/>` : ''}</g>`; };
  // the ring of arrows around OK
  const arrows = ['up', 'right', 'down', 'left'].map((d, i) => {
    const a = (i * Math.PI) / 2, cx = 110 + Math.sin(a) * 40, cy = 440 - Math.cos(a) * 40;
    const rot = i * 90;
    return `<path d="M${cx - 5} ${cy + 2.5}l5 -5l5 5" transform="rotate(${rot} ${cx} ${cy})" fill="none" stroke="${on(d) ? AMBER : INK2}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`;
  }).join('');
  const b2 = badge ? (() => {
    const k = KEYS[badge.key] ?? KEYS.power, x = (k.cx ?? k.x) , y = (k.cy ?? k.y);
    const right = x < 110 || badge.key === 'power';
    const bx = right ? 196 : 24, w = Math.max(64, badge.text.length * 6.6 + 18);
    return `<g class="badge"><line x1="${x + (right ? 18 : -18)}" y1="${y}" x2="${right ? bx : bx}" y2="${y}" stroke="${AMBER}" stroke-width="1.5" stroke-dasharray="3 3"/><rect x="${right ? bx : bx - w}" y="${y - 13}" width="${w}" height="26" rx="13" fill="${AMBER}"/><text x="${right ? bx + w / 2 : bx - w / 2}" y="${y + 4.5}" text-anchor="middle" font-size="12" font-weight="700" fill="#1d1509">${badge.text}</text></g>`;
  })() : '';
  const base = dock ? `<g class="dock"><path d="M8 612 Q110 590 212 612 L220 664 Q110 690 0 664 Z" fill="url(#rdock)" stroke="#34353a"/><path d="M14 624 Q110 606 206 624" fill="none" stroke="#45464c" stroke-width="1.2"/><ellipse cx="110" cy="672" rx="96" ry="8" fill="#000" opacity=".35"/><circle cx="110" cy="650" r="3" fill="${GOOD}" class="led"/></g>` : '';
  return `<svg viewBox="${badge ? '-20' : '0'} ${Y0} ${badge ? 300 : 220} ${H}" xmlns="http://www.w3.org/2000/svg" role="img" aria-hidden="true" font-family="Geist, system-ui, sans-serif">
<defs>
 <linearGradient id="rbody" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stop-color="#1b1c20"/><stop offset=".12" stop-color="#2c2d32"/><stop offset=".5" stop-color="#25262b"/><stop offset=".88" stop-color="#2c2d32"/><stop offset="1" stop-color="#18191c"/></linearGradient>
 <linearGradient id="rdock" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#2a2b30"/><stop offset="1" stop-color="#121316"/></linearGradient>
 <linearGradient id="rfadekg" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#000"/><stop offset=".12" stop-color="#fff"/><stop offset=".86" stop-color="#fff"/><stop offset="1" stop-color="#000"/></linearGradient>
 <linearGradient id="rfadeg" x1="0" x2="0" y1="0" y2="1"><stop offset=".78" stop-color="#fff"/><stop offset="1" stop-color="#000"/></linearGradient>
 <radialGradient id="rpad" cx=".5" cy=".4" r=".6"><stop offset="0" stop-color="#36373d"/><stop offset="1" stop-color="#2a2b30"/></radialGradient>
</defs>
${crop && !keys ? '<mask id="rfade"><rect x="0" y="0" width="220" height="' + CROP + '" fill="url(#rfadeg)"/></mask>' : ''}
${keys ? '<mask id="rfadek"><rect x="-20" y="' + Y0 + '" width="300" height="' + H + '" fill="url(#rfadekg)"/></mask>' : ''}
<g${keys ? ' mask="url(#rfadek)"' : crop ? ' mask="url(#rfade)"' : ''}>
<rect x="10" y="8" width="200" height="${dock ? 612 : 624}" rx="36" fill="url(#rbody)" stroke="#3a3b41" stroke-width="1.2"/>
<rect x="14" y="12" width="192" height="${dock ? 604 : 616}" rx="33" fill="none" stroke="#ffffff" stroke-opacity=".05"/>
<rect x="${SCREEN.x - 6}" y="${SCREEN.y - 6}" width="${SCREEN.w + 12}" height="${SCREEN.h + 12}" rx="10" fill="#050506"/>
<rect x="${SCREEN.x}" y="${SCREEN.y}" width="${SCREEN.w}" height="${SCREEN.h}" fill="#000"/>
<circle cx="110" cy="320" r="1.8" fill="#3a3b40"/>
${pill('back')}${round('power', powerGlyph)}${pill('menu')}
<circle cx="110" cy="440" r="56" fill="url(#rpad)" stroke="#404147"/>
${arrows}
${round('ok', okGlyph)}
${rocker('vol', '+', '−')}${rocker('ch', '+', '−')}
${round('mute', muteGlyph)}
${base}
</g>
${b2}
</svg>`;
}
/** Where the screen hole is, as fractions of the remote picture (for the canvas laid over it). */
export function screenBox({ dock = false, badge = null, crop = false } = {}) {
  const W = badge ? 300 : 220, X0 = badge ? -20 : 0, H = crop ? CROP : dock ? 690 : 640;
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
<linearGradient id="wb" x1="0" x2="1"><stop offset="0" stop-color="#1b1c20"/><stop offset=".15" stop-color="#2d2e33"/><stop offset=".85" stop-color="#2d2e33"/><stop offset="1" stop-color="#18191c"/></linearGradient></defs>
<circle cx="220" cy="190" r="190" fill="url(#wg)"/>
<path d="M150 150 C210 150 230 92 292 92" fill="none" stroke="#4fb3ff" stroke-opacity=".7" stroke-width="2" stroke-dasharray="4 6" class="flow"/>
<path d="M150 230 C210 230 230 288 292 288" fill="none" stroke="${GOOD}" stroke-opacity=".8" stroke-width="2" stroke-dasharray="4 6" class="flow"/>
<g transform="translate(70 40)"><rect width="84" height="290" rx="24" fill="url(#wb)" stroke="#3d3e44"/><rect x="9" y="13" width="66" height="112" rx="3" fill="#000"/>
 <text x="18" y="34" font-size="9" fill="${INK0}" font-weight="600">Lounge</text><rect x="16" y="42" width="52" height="24" rx="5" fill="#2a2b30"/><circle cx="25" cy="54" r="5" fill="${AMBER}"/><rect x="34" y="50" width="28" height="4" rx="2" fill="${INK0}"/><rect x="34" y="57" width="18" height="3" rx="1.5" fill="${INK2}"/>
 <rect x="16" y="72" width="52" height="20" rx="5" fill="#1f2024"/><rect x="22" y="80" width="26" height="4" rx="2" fill="${INK2}"/><rect x="16" y="97" width="52" height="20" rx="5" fill="#1f2024"/><rect x="22" y="105" width="20" height="4" rx="2" fill="${INK2}"/>
 <circle cx="42" cy="182" r="27" fill="#34353b" stroke="#45464c"/><circle cx="42" cy="182" r="10" fill="#3d3e44"/><rect x="12" y="226" width="17" height="44" rx="8.5" fill="#34353b"/><rect x="55" y="226" width="17" height="44" rx="8.5" fill="#34353b"/><circle cx="42" cy="248" r="7" fill="#34353b"/></g>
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
<g transform="translate(44 70)"><rect width="44" height="160" rx="13" fill="#25262b" stroke="#3a3b41"/><rect x="6" y="8" width="32" height="62" rx="2" fill="#000"/><circle cx="22" cy="104" r="12" fill="#2f3035"/></g>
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
<g transform="translate(70 40)"><rect width="56" height="180" rx="15" fill="#25262b" stroke="#3a3b41"/><rect x="7" y="9" width="42" height="72" rx="2" fill="#000"/><circle cx="28" cy="118" r="15" fill="#2f3035"/></g>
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
