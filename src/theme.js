// One look across the house: the NEEO remote uses the same "Moonlit" theme as ha-dash (phone + wall tablet) and the
// Car Thing (office-control). Sources, keep in step with them:
//   ha-dash  src/app.css (night palette), src/routes/+layout.svelte (.day tokens, day/night rule)
//   ha-dash  src/routes/carthing/+page.svelte (.root --ct-* and its :global(.day) block)
//   carthing-dash docs/STYLE-GUIDE.md + docs/style-tokens.css (type scale, radii, component states, icons)
//
// The real remote draws flat colours (gui_xml), so every translucent token here is pre-mixed onto its background
// into a solid hex. The page background (gradient + glow) is a PNG from /img/<key>/bg.
import { ha } from './ha.js';
import { THEME } from './config.js';

const NIGHT = {
  name: 'night',
  bg: '#0c0d11', // --color-bg-0
  // Car Thing: radial amber glow 0.07 top right over bg-0
  bgSvg: (w, h) => `<radialGradient id="g1" cx="1" cy="0" r="0.8"><stop offset="0" stop-color="#f4b860" stop-opacity="0.07"/><stop offset="0.7" stop-color="#f4b860" stop-opacity="0"/></radialGradient>
    <rect width="${w}" height="${h}" fill="#0c0d11"/><rect width="${w}" height="${h}" fill="url(#g1)"/>`,
  // 20 Dec (the owner: "the background would be better fixed"): one solid page colour, exact on the remote's 16-bit
  // screen (red and blue multiples of 8, green of 4). A gradient there is dithered, and the page the server paints
  // under a picture's rounded corners never matched it (a faint square round the Apple TV's app icon)
  gradTop: '#081010', gradBottom: '#081010',
  // 16 Dec: one step lighter than ha-dash's --ct-surface (#17181c) / --ct-surface-2 (#212226). The remote's LCD crushes
  // the darkest greys, so cards at the web values all but vanished on the device (Library photo)
  surface: '#1f2127',
  surface2: '#2a2c33',
  line: '#1f2024', // --ct-line      rgba(255,255,255,.08)
  track: '#24252a', // --ct-track     rgba(255,255,255,.10)
  ink0: '#f5f1e8', ink1: '#c9c5bc', ink2: '#8a8780', ink3: '#56544f', // warm ivory ramp
  amber: '#f4b860', amberInk: '#1d1509',
  lit: '#3a3227', litLine: '#6b5534', // lit tile: amber fill ~0.16 + amber border 0.35, flattened
  good: '#92c884', bad: '#e07a6b', sky: '#7fb3ff', violet: '#a78bfa',
  // Home's greeting banner (ui.js heroState): a radial amber dusk, centre (top right, behind the moon) to edge. One hue
  // family, so it stays clean on the RGB565 panel (the owner liked it on the device, 17 Dec)
  hero: { c0: '#6e421a', c1: '#2e1c0e', at: 'radial' },
  scrim: '#000000'
};

const DAY = {
  name: 'day',
  bg: '#33465f',
  // Car Thing day (wall tablet "slate sky"): slate gradient, faint warm glow top right, cool glow bottom left
  bgSvg: (w, h) => `<linearGradient id="l" x1="0" y1="0" x2="0.18" y2="1"><stop offset="0" stop-color="#3a4e68"/><stop offset="0.45" stop-color="#33465f"/><stop offset="1" stop-color="#2b3a50"/></linearGradient>
    <radialGradient id="g1" cx="1" cy="0" r="0.5"><stop offset="0" stop-color="#ffd696" stop-opacity="0.06"/><stop offset="0.7" stop-color="#ffd696" stop-opacity="0"/></radialGradient>
    <radialGradient id="g2" cx="0.08" cy="1" r="0.6"><stop offset="0" stop-color="#96beeb" stop-opacity="0.12"/><stop offset="0.7" stop-color="#96beeb" stop-opacity="0"/></radialGradient>
    <rect width="${w}" height="${h}" fill="url(#l)"/><rect width="${w}" height="${h}" fill="url(#g1)"/><rect width="${w}" height="${h}" fill="url(#g2)"/>`,
  gradTop: '#304458', gradBottom: '#304458', // 20 Dec: solid and 16-bit exact, as night (was #3a4e68 to #2b3a50)
  surface: '#28384e', // rgba(16,24,38,.30) on the slate
  surface2: '#233145', // rgba(16,24,38,.46)
  line: '#506075', // rgba(255,255,255,.14)
  track: '#5c6b7f', // rgba(255,255,255,.20)
  ink0: '#f8f9fa', ink1: '#dee1e5', ink2: '#bec4cc', ink3: '#959fac', // white at .97 / .84 / .68 / .48
  amber: '#ffbf5e', amberInk: '#1d1509',
  lit: '#5a5246', litLine: '#a08458',
  good: '#8fdc95', bad: '#ff9a8a', sky: '#a8ccff', violet: '#c4b0ff',
  // Home's greeting banner: the wall tablet's slate sky (ha-dash +layout.svelte, data-bg="slate": #4c6585 -> #3a4f6b),
  // a vertical fade top to bottom, a step lighter than the page so it reads as a window of sky, with the amber sun.
  // Slate to slate only: warm-to-slate fades banded green and pink on the panel, and the orange card clashed (17 Dec)
  hero: { c0: '#506a8c', c1: '#465d7e', at: 'linear' }, // 19 Dec: bottom lifted, so the rounded corners show against the page (it matched the page there and looked square)
  scrim: '#000000'
};

/** ha-dash's rule: sun below the horizon = night, above = day; no sun reading -> the hub mode. NEEO_THEME forces one. */
export function isNight() {
  const f = process.env.NEEO_THEME;
  if (f === 'night') return true;
  if (f === 'day') return false;
  const sun = ha.state(THEME.sun);
  if (sun === 'below_horizon') return true;
  if (sun === 'above_horizon') return false;
  const hub = THEME.nightMode ? ha.state(THEME.nightMode.entity) : undefined;
  return hub ? hub === THEME.nightMode.night : true; // nothing known yet: night, like ha-dash
}
export const theme = () => (isNight() ? NIGHT : DAY);
export const themeByName = (n) => (n === 'day' ? DAY : NIGHT);

// Type: the Car Thing's three families and roles (STYLE-GUIDE 2.1). The remote is 291 ppi held at ~35 cm, so a pixel
// there is ~1.4x the visual angle of the Car Thing's: the same roles at these sizes read at least as large.
//   xl hero (Bricolage 500)  l title (Bricolage 600)  m heading/lead (Geist 600)  s body (Geist 500)  xs small (Geist 400)
export const TYPE = { xl: 44, l: 28, m: 22, s: 18, xs: 15, label: 13 };
// Radii (STYLE-GUIDE 4): pill 99, tile 18, button 14, cover art 10
export const R = { pill: 99, tile: 18, btn: 14, art: 10 };
