// The fonts the patched firmware adds to /rom/fonts (docs/REMOTE-ASSETS.md §10), and a static test screen for them.
// Used only with the option word `fwfont` in data/brain/ui-options. On a remote WITHOUT the patched firmware an
// unknown font style falls back to `normal` (GetFont @0x081127d8) and the icon glyphs are simply not drawn (one
// "Requested char not available" log line each): ugly but harmless, by the disassembly; not tried.
import { GLYPHS, ICO_BASE, ICO40_COUNT, DISC_BASE, ICO28_V5_COUNT, ICO28_V20_COUNT } from '../tools/fw/glyphs.mjs';
import { ROOM } from './config.js';

// name, the TTF it was drawn from and its size: file and size are ignored by the firmware (only `name` is read)
export const FW_FONTS = [
  ['geist15', 'Geist-Medium.ttf', 15], ['geist18', 'Geist-SemiBold.ttf', 18], ['geist22', 'Geist-SemiBold.ttf', 22], ['brico28', 'BricolageGrotesque-Bold.ttf', 28],
  ['ico28', 'lucide.ttf', 28], ['ico40', 'lucide.ttf', 40], ['disc', 'disc.ttf', 104]
];
// v2 of the patched firmware (tools/fw/build_v2.py) adds these; in v2 the font `disc` holds only the 72 px disc
export const FW_FONTS_V2 = [['disc104', 'disc.ttf', 104], ['logo28', 'logos.ttf', 28], ['logo58', 'logos.ttf', 58]];
/** The <font-style> declarations: the seven of the first build (no argument: option word `fwfont`), all ten ('all':
 *  option word `fwfont2`), or only the named ones (option word `native`: every font declared is loaded for good and
 *  takes an image slot, so only those a screen uses are named). */
export const fwFontStyles = (only) => (only === undefined ? FW_FONTS : [...FW_FONTS, ...FW_FONTS_V2].filter(([n]) => only === 'all' || only.includes(n))).map(([n, f, z]) => `<font-style name="${n}" file="${f}" size="${z}"/>`).join('');

// Metrics of the four text faces, read from data/firmware/poc/fonts/*.font (tools/fw/neeofont.py parse): h = rows of
// the box, sp = the spacing unit between two glyphs, sk = the adjust after a space (its closed kerning list), w = the
// bitmap width of 0x20 to 0x7E. The firmware's own measure (0x08123a24, neeofont.layout): a glyph advances its width,
// a space 2 x sp, plus sp between two characters (plus sk after a space).
export const FW_METRICS = {
  geist15: { h: 17, sp: 1, sk: 1, w: [0, 3, 5, 9, 9, 12, 10, 3, 5, 4, 6, 8, 3, 6, 3, 7, 10, 5, 9, 9, 9, 9, 9, 8, 9, 9, 4, 4, 8, 8, 8, 8, 14, 10, 9, 11, 10, 8, 8, 10, 10, 3, 9, 9, 8, 12, 10, 11, 9, 11, 9, 9, 9, 9, 10, 14, 10, 10, 8, 5, 7, 5, 6, 8, 4, 9, 8, 8, 8, 9, 6, 8, 8, 3, 5, 8, 3, 12, 8, 9, 8, 8, 5, 8, 6, 8, 9, 13, 9, 8, 8, 6, 3, 6, 8] },
  geist18: { h: 20, sp: 1, sk: 1, w: [0, 4, 6, 10, 11, 14, 12, 3, 6, 5, 7, 10, 4, 7, 4, 9, 12, 7, 11, 11, 11, 11, 11, 10, 11, 11, 5, 5, 9, 10, 10, 10, 17, 13, 12, 13, 12, 10, 10, 13, 12, 4, 10, 11, 10, 15, 12, 13, 11, 13, 11, 12, 11, 12, 13, 18, 12, 13, 10, 6, 9, 6, 8, 10, 5, 11, 10, 10, 10, 10, 8, 10, 10, 4, 6, 10, 4, 15, 10, 11, 10, 10, 6, 10, 8, 10, 11, 15, 11, 10, 10, 7, 4, 7, 9] },
  geist22: { h: 24, sp: 1, sk: 2, w: [0, 4, 8, 13, 13, 18, 15, 4, 7, 6, 9, 12, 5, 9, 5, 10, 14, 8, 13, 13, 14, 13, 13, 12, 14, 13, 6, 6, 11, 12, 11, 12, 20, 16, 14, 16, 15, 13, 12, 15, 15, 5, 13, 14, 12, 19, 15, 16, 14, 16, 14, 14, 13, 14, 16, 21, 15, 15, 13, 7, 10, 7, 9, 12, 5, 13, 13, 13, 13, 13, 8, 13, 12, 5, 7, 13, 6, 19, 12, 13, 13, 13, 8, 12, 9, 12, 13, 18, 13, 13, 11, 9, 5, 8, 11] },
  brico28: { h: 30, sp: 1, sk: 3, w: [0, 7, 10, 17, 17, 27, 21, 5, 8, 8, 12, 14, 5, 10, 6, 12, 18, 9, 16, 16, 17, 16, 17, 14, 17, 17, 7, 6, 14, 14, 14, 12, 27, 20, 18, 18, 19, 16, 16, 19, 19, 7, 9, 18, 13, 25, 21, 19, 17, 19, 18, 17, 16, 19, 19, 27, 19, 18, 16, 8, 12, 8, 16, 16, 7, 15, 17, 15, 17, 15, 11, 17, 17, 7, 8, 16, 7, 25, 17, 16, 17, 17, 11, 15, 11, 16, 16, 24, 16, 16, 14, 10, 7, 9, 14] }
};
/** Width in pixels of an ASCII text in one of the new faces, as the firmware measures it. */
export function fwTextWidth(font, s) {
  const m = FW_METRICS[font]; if (!m) throw new Error(`no metrics for the font ${font}`);
  let x = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    x += ch === 32 ? 2 * m.sp : m.w[ch - 32] ?? m.w[0x5f - 32];
    if (i + 1 < s.length) x += m.sp + (ch === 32 ? m.sk : 0);
  }
  return x;
}
/** The text cut to w pixels, ending in "..." when it was cut (native text does not ellipsise by itself). */
export function fwCut(font, s, w) {
  s = String(s ?? '');
  if (fwTextWidth(font, s) <= w) return s;
  let n = s.length;
  while (n > 0 && fwTextWidth(font, s.slice(0, n).trimEnd() + '...') > w) n--;
  return n ? s.slice(0, n).trimEnd() + '...' : '';
}
/** The text on up to `lines` lines of w pixels, broken at spaces; the last line is cut with "...". Always returns
 *  `lines` strings (empty ones at the end), so the layout that shows them never depends on the text. */
export function fwWrap(font, s, w, lines = 2) {
  const words = String(s ?? '').split(' ').filter(Boolean), out = [];
  let cur = '';
  while (words.length && out.length < lines - 1) {
    const next = cur ? `${cur} ${words[0]}` : words[0];
    if (fwTextWidth(font, next) <= w) { cur = next; words.shift(); } else if (!cur) break; else { out.push(cur); cur = ''; }
  }
  const rest = [cur, ...words].filter(Boolean).join(' ');
  out.push(fwCut(font, rest, w));
  while (out.length < lines) out.push('');
  return out;
}

const NAMES = GLYPHS.map((g) => g[0]);
/** Code point of one of our icons in ico28 (all) / ico40 (the first 12), as icoChar wants it without the '#'. */
export function fwGlyph(name, font = 'ico28') {
  const i = NAMES.indexOf(name);
  if (i < 0 || (font === 'ico40' && i >= ICO40_COUNT)) throw new Error(`glyph ${name} is not in ${font}`);
  return (ICO_BASE + i).toString(16);
}
/** The first firmware build whose ico28 holds the glyph: 2 (the first 38, v2 to v5), 6 (sofa, lbpause, lbrestore) or
 *  21 (the 24 of firmware v21: docs/FIRMWARE-V21.md). Throws for a name that is not a glyph. */
export function glyphSince(name) {
  const i = NAMES.indexOf(name);
  if (i < 0) throw new Error(`glyph ${name} is not in ico28`);
  return i < ICO28_V5_COUNT ? 2 : i < ICO28_V20_COUNT ? 6 : 21;
}
// A glyph the running build lacks would draw nothing (one "Requested char not available" line each): until the remote
// runs the build that has it, the nearest of the older glyphs stands in. Every stand-in is one of the first 38.
export const GLYPH_STANDIN = Object.freeze({
  sofa: 'scene', lbpause: 'pause', lbrestore: 'refresh',
  moon: 'scene', door: 'home', lock: 'home', flame: 'sun', thermometer: 'sun', fan: 'refresh', blinds: 'sun', plug: 'power',
  search: 'library', heart: 'music', list: 'queue', cast: 'tv', mic: 'speaker', radio: 'music', podcast: 'speaker', film: 'tv',
  battery: 'power', wifi: 'cog', warning: 'bell', info: 'cog', clock: 'bell', calendar: 'apps', cloud: 'sun', rain: 'sun'
});
/** The glyph to draw for `name` on a remote running build `fw` (a number, 0 = stock or unknown; src/live.js
 *  fwRunning): the name itself when that build's ico28 has it (or it is not one of ours), else its stand-in. */
export function fwGlyphFor(name, fw) {
  if (!NAMES.includes(name) || glyphSince(name) <= 2 || (Number(fw) || 0) >= glyphSince(name)) return name;
  return GLYPH_STANDIN[name] ?? 'scene';
}
/** v2: the font that holds the disc of that diameter (rows = the diameter, so a d x d button draws it). In the first
 *  build both discs are in `disc`, whose 105 rows need a button at least 105 high (DrawIco @0x0811fdac). */
export const fwDiscFont = (d) => { if (d !== 72 && d !== 104) throw new Error('disc: 72 or 104'); return d === 104 ? 'disc104' : 'disc'; };
/** v2: the app logos of logo28 / logo58 (tools/fw/logos.py: the order there fixes the code points, U+E300 + index)
 *  and the colour each is meant to be drawn in (icoColor). An element must be at least 29 / 59 high. */
export const FW_LOGOS = { netflix: ['e300', '#E50914'], youtube: ['e301', '#FF0000'], disney: ['e302', '#3D9BFF'], iplayer: ['e303', '#FF4C98'],
  itvx: ['e304', '#DEEB52'], channel4: ['e305', '#FFFFFF'], channel5: ['e306', '#E6007E'], prime: ['e307', '#1A98FF'] };
export const fwLogo = (name) => { const l = FW_LOGOS[name]; if (!l) throw new Error(`no logo glyph for ${name}`); return { code: l[0], color: l[1] }; };
export const fwDisc = (d) => { if (d !== 72 && d !== 104) throw new Error('disc: 72 or 104'); return (DISC_BASE + (d === 104 ? 1 : 0)).toString(16); };

const A = (hex) => '#FF' + hex.replace('#', '').slice(0, 6).toUpperCase();
/** The test screen `zfwfont` (hold HOME on Home; BACK or HOME leaves). Static: textView and button only, with the
 *  attributes the brain's own screens use; no variables, no pictures, nothing sent to the house. */
export function fwTestScreen(c, v2 = false) {
  const tv = (y, h, font, text, col = c.ink0) => `<textView font="${font}" alignment="Left" x="16" y="${y}" width="448" height="${h}" backgroundColor="#00000000" textColor="${A(col)}" icoColor="${A(col)}" text="${text}"/>`;
  // a glyph: the brain's own icon-only button (its warning sign on the root screen), attribute for attribute
  const ic = (x, y, w, h, font, code, col) => `<button y="${y}" x="${x}" width="${w}" height="${h}" frameColor="#00000000" font="normal" text="" textColor="${A(col)}" activeTextColor="${A(col)}" icoFont="${font}" icoChar="#${code}" icoColor="${A(col)}" activeIcoColor="${A(col)}"/>`;
  let x = '';
  let y0 = 176;
  if (v2) y0 = 8;   // v2: the text faces are proven; the room goes to the discs and the logos
  else {
    x += tv(8, 36, 'brico28', `${ROOM.name} 28`);
    x += tv(48, 30, 'geist22', 'Heading 22: Now playing');
    x += tv(82, 26, 'geist18', 'Body 18: Kitchen lights On 70%');
    x += tv(110, 22, 'geist15', 'Small 15: Artist - Album (2011)', c.ink1);
    x += tv(136, 30, 'normal', 'Stock normal 23 for comparison', c.ink2);
  }
  // ico28: the first 41 glyphs of tools/fw/glyphs.mjs, 9 a row (38 in firmware v2 to v5, 41 from v6; v21's 24 more
  // would not fit above ico40's rows: Home and the designer show those)
  NAMES.slice(0, ICO28_V20_COUNT).forEach((n, i) => { x += ic(12 + (i % 9) * 51, y0 + Math.floor(i / 9) * 46, 48, 44, 'ico28', fwGlyph(n), c.ink0); });
  // ico40: the 12 transport and action glyphs, 6 a row
  NAMES.slice(0, ICO40_COUNT).forEach((n, i) => { x += ic(12 + (i % 6) * 76, y0 + 240 + Math.floor(i / 6) * 60, 72, 56, 'ico40', fwGlyph(n, 'ico40'), c.ink0); });
  if (v2) {
    // discs in buttons exactly as large as the disc (what v1 could not draw), one with a glyph on top
    x += ic(16, 386, 72, 72, 'disc', fwDisc(72), c.surface2) + ic(16, 386, 72, 72, 'ico28', fwGlyph('next'), c.ink0);
    x += ic(110, 370, 104, 104, 'disc104', fwDisc(104), c.amber) + ic(110, 370, 104, 104, 'ico40', fwGlyph('play', 'ico40'), c.amberInk);
    ['e005', 'e00d', 'e06d', 'e071'].forEach((g, i) => { x += ic(250 + i * 54, 400, 50, 46, 'smallsymbol', g, c.ink0); });
    // the app logos, each in its colour: 58 px (the Apps grid) and 28 px (pills)
    Object.values(FW_LOGOS).forEach(([code, col], i) => { x += ic(8 + i * 58, 486, 58, 62, 'logo58', code, col) + ic(8 + i * 58, 560, 58, 32, 'logo28', code, col); });
    x += tv(604, 22, 'geist15', 'Netflix YouTube Disney+ iPlayer ITVX 4 5 Prime', c.ink1);
  } else {
    // discs alone, then one with a glyph on top (whether two buttons may overlap like this is part of the test)
    x += ic(16, 548, 72, 110, 'disc', fwDisc(72), c.surface2);
    x += ic(110, 548, 104, 110, 'disc', fwDisc(104), c.amber);
    x += ic(250, 548, 104, 110, 'disc', fwDisc(104), c.amber) + ic(250, 548, 104, 110, 'ico40', fwGlyph('play', 'ico40'), c.amberInk);
    // the redrawn stock glyphs, as the stock interface uses them
    ['e005', 'e00d', 'e06d', 'e071'].forEach((g, i) => { x += ic(366 + (i % 2) * 54, 548 + Math.floor(i / 2) * 50, 50, 46, 'smallsymbol', g, c.ink0); });
  }
  return `<screen type="Custom" id="zfwfont"><key id="HOME" onPress="ChangeScreen('zhome',-1)" /><key id="BACK" onPress="ChangeScreen('zhome',-1)" /><key id="POWER" onLongPress="ShowPopup('PowerOffConfirm')" />`
    + `<header height="70"><textView x="100" y="0" height="70" width="280" alignment="Center" font="normal" textColor="${A(c.ink0)}" text="Firmware fonts"/>`
    + `<button x="0" y="0" height="70" width="100" onClick="ChangeScreen('zhome',-1)" frameColor="#00000000" icoFont="smallsymbol" icoChar="#e034" icoColor="${A(c.ink0)}" activeIcoColor="${A(c.ink2)}" /></header>`
    + `<screen id="zfwfont_grid" type="Custom" x="0" y="0" width="480" height="700">${x}</screen></screen>\n`;
}
