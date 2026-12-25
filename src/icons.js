// Icons: Lucide, as in ha-dash and the Car Thing (stroke 2; STYLE-GUIDE section 7). Our names -> Lucide names.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const MAP = {
  play: 'play', pause: 'pause', next: 'skip-forward', prev: 'skip-back', fwd: 'fast-forward', rew: 'rewind',
  shuffle: 'shuffle', repeat: 'repeat', repeat1: 'repeat-1', 'vol-': 'volume-1', 'vol+': 'volume-2', mute: 'volume-x',
  queue: 'list-music', library: 'library-big', rooms: 'speaker', music: 'music', tv: 'tv', power: 'power',
  back: 'chevron-left', plus: 'plus', light: 'lightbulb', scene: 'sparkles', camera: 'video', clear: 'list-x',
  up: 'chevron-up', down: 'chevron-down', left: 'chevron-left', right: 'chevron-right', apps: 'layout-grid',
  refresh: 'refresh-cw', bell: 'bell', home: 'house',
  sun: 'sun', thermometer: 'thermometer', flame: 'flame', focus: 'focus', x: 'x', offline: 'cloud-off', bellring: 'bell-ring', playing: 'audio-lines', radio: 'radio',
  // the glyphs firmware v21 adds to ico28 (tools/fw/glyphs.mjs), so a config's icon draws in pictures too
  moon: 'moon', door: 'door-open', lock: 'lock', fan: 'fan', blinds: 'blinds', plug: 'plug', search: 'search', heart: 'heart', list: 'list',
  cast: 'cast', mic: 'mic', podcast: 'podcast', film: 'film', battery: 'battery', wifi: 'wifi', warning: 'triangle-alert', info: 'info',
  clock: 'clock', calendar: 'calendar', cloud: 'cloud', rain: 'cloud-rain',
  // the weather (the docked screen): Home Assistant's conditions
  'wx-sunny': 'sun', 'wx-clear-night': 'moon', 'wx-partlycloudy': 'cloud-sun', 'wx-partlycloudy-night': 'cloud-moon', 'wx-cloudy': 'cloudy',
  'wx-fog': 'cloud-fog', 'wx-hail': 'cloud-hail', 'wx-lightning': 'cloud-lightning', 'wx-lightning-rainy': 'cloud-lightning', 'wx-pouring': 'cloud-rain-wind',
  'wx-rainy': 'cloud-rain', 'wx-snowy': 'cloud-snow', 'wx-snowy-rainy': 'cloud-snow', 'wx-windy': 'wind', 'wx-windy-variant': 'wind', 'wx-exceptional': 'cloud-alert'
};
// Filled shapes for the transport glyphs (as the Car Thing draws play/pause), outline for the rest
const FILLED = new Set(['play', 'pause', 'next', 'prev', 'fwd', 'rew']);

const dir = path.join(path.dirname(createRequire(import.meta.url).resolve('lucide-static/package.json')), 'icons');
export const ICONS = {};
for (const [ours, lucide] of Object.entries(MAP)) {
  const svg = readFileSync(path.join(dir, `${lucide}.svg`), 'utf8');
  const inner = svg.slice(svg.indexOf('>', svg.indexOf('<svg')) + 1, svg.lastIndexOf('</svg>')).trim();
  ICONS[ours] = { inner, filled: FILLED.has(ours) };
}

/** Lucide icons by their own names (the admin page's chrome, Phase 4): { name: { inner, filled: false } }. Only names
 *  given here in code are read, never a name from a request. */
export function lucideSet(names) {
  const out = {};
  for (const n of names) {
    const svg = readFileSync(path.join(dir, `${n}.svg`), 'utf8');
    out[n] = { inner: svg.slice(svg.indexOf('>', svg.indexOf('<svg')) + 1, svg.lastIndexOf('</svg>')).trim(), filled: false };
  }
  return out;
}
