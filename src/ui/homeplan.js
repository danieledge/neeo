// Home's plan for the admin page's preview (Phase 4): the remote's Home as the config lays it out, in the simulator's
// element model (rect / text / btn, src/screens.js), so the simulator's own drawing code (sim/draw.js) shows it.
//
// Why not the simulator's Home: that screen (screens.js `home`) is the browser's own design and does not follow
// home.rows. The remote's Home (src/ui/home.js) does, through src/ui/layout.js; this plan takes its places, rows,
// labels, icons and scene places from that same homeLayout(), so a row moved in the editor moves here exactly where it
// will move on the remote. What it leaves out: the live content (the hero's cover and words, the rows' state lines),
// which needs the house; the hero says what it shows instead. Pure: no state, no house, no network.
import { homeLayout, ROW_KINDS } from './layout.js';
import { HOME_SCENE_ROW, HOUSE_SCENES, SCENES, CAMERAS, ROOM, ROOMS, TV_NAME, HAS, SCREEN } from '../config.js';
import { themeByName } from '../theme.js';

const Y0 = 100; // the live area starts below the status bar (30) and the header (70): docs/STYLE.md 4.1
/** The simulator's icon for a glyph (the picture set is smaller than the firmware's glyph font). */
const SIM_ICONS = new Set(['tv', 'music', 'library', 'light', 'camera', 'home', 'power', 'scene', 'sun', 'thermometer', 'bell', 'rooms', 'apps', 'radio', 'play', 'pause']);
const simIcon = (name, dflt) => (SIM_ICONS.has(name) ? name : dflt);

/** What each row says on Home when nothing is known about the house's state. */
function rowWords(r) {
  if (r.kind === 'tv') return [r.own ? r.label : TV_NAME, 'On / off and what it plays'];
  if (r.kind === 'music') return [r.label, HAS.ma ? 'Player and queue' : 'Speaker'];
  if (r.kind === 'library') return [r.label, 'Playlists, albums'];
  if (r.kind === 'lights') return [r.label, 'How many are on'];
  if (r.kind === 'cameras') return [r.label, `${CAMERAS.length} camera${CAMERAS.length === 1 ? '' : 's'}`];
  return [r.label, ROOM.name];
}

/**
 * The plan. native / scenesOn: the option words `native` and `scenes` (as the running server has them); theme: night |
 * day. Returns a simulator screen model plus `plan` (the rows and scene places in words, for the page and the tests).
 */
export function homePlan({ native = false, scenesOn = false, theme = 'night' } = {}) {
  const c = themeByName(theme), HL = homeLayout({ native, scenesOn: native && scenesOn });
  const els = [];
  const at = (r) => ({ x: r.x, y: Y0 + r.y, w: r.w, h: r.h });
  // header: the clock, and the date or (several rooms) the room's name
  els.push({ t: 'text', x: 16, y: 30 + 14, w: 150, h: 44, text: '21:05', size: 'l', bold: true, color: c.ink0 });
  els.push({ t: 'text', x: 166, y: 30 + 24, w: 210, h: 26, text: ROOMS.length > 1 ? ROOM.name : 'Sunday 20 Dec', size: 's', color: native ? c.ink1 : c.ink2 });

  // the hero: what the room is doing now (its content needs the house, so it says what it shows)
  const hero = { x: 16, y: Y0 + 8, w: 448, h: HL.heroH };
  els.push({ t: 'btn', ...hero, bg: c.surface, r: 18, a: 'noop' });
  els.push({ t: 'btn', x: 16 + 16, y: hero.y + (HL.heroH - 100) / 2, w: 100, h: 100, icon: HAS.music ? 'music' : HAS.tv ? 'tv' : 'light', bg: c.surface2, fg: c.ink2, r: 10 });
  const top = hero.y + (HL.heroH - 92) / 2;
  els.push({ t: 'text', x: 148, y: top, w: 200, h: 18, text: 'Now', size: 'label', bold: true, color: c.amber });
  els.push({ t: 'text', x: 148, y: top + 22, w: 200, h: 28, text: HAS.music || HAS.tv ? "What's on now" : 'The lights', size: 'm', bold: true, color: c.ink0 });
  els.push({ t: 'text', x: 148, y: top + 54, w: 200, h: 40, text: [HAS.tv && 'The TV', HAS.music && 'the music', 'the lights after dark'].filter(Boolean).join(', '), size: 'xs', color: c.ink1, lines: 2 });
  els.push({ t: 'btn', x: 360, y: hero.y + (HL.heroH - 104) / 2, w: 104, h: 104, icon: 'play', bg: c.amber, fg: c.amberInk, r: 52 });

  // the rows, where layout.js puts them
  const rows = HL.rows.map((r) => {
    const [name, sub] = rowWords(r), icon = simIcon(r.icon, ROW_KINDS[r.kind].icon), p = at(r);
    if (native) {
      els.push({ t: 'btn', ...p, bg: c.surface, r: 14, a: 'noop' });
      els.push({ t: 'btn', x: p.x + 12, y: p.y + 10, w: 52, h: 52, icon, bg: 'transparent', fg: c.ink1 });
      els.push({ t: 'text', x: p.x + 76, y: p.y + 12, w: 340, h: 26, text: name, size: 's', bold: true, color: c.ink0 });
      els.push({ t: 'text', x: p.x + 76, y: p.y + 40, w: 340, h: 20, text: sub, size: 'xs', color: c.ink2 });
    } else if (r.wide) {
      els.push({ t: 'btn', ...p, bg: c.surface, r: 18, a: 'noop' });
      els.push({ t: 'btn', x: p.x + 12, y: p.y + 12, w: 52, h: 52, icon, bg: c.surface2, fg: c.ink1, r: 10 });
      els.push({ t: 'text', x: p.x + 78, y: p.y + 14, w: 254, h: 24, text: name, size: 's', bold: true, color: c.ink0 });
      els.push({ t: 'text', x: p.x + 78, y: p.y + 42, w: 254, h: 20, text: sub, size: 'xs', color: c.ink2 });
    } else {
      els.push({ t: 'btn', ...p, bg: c.surface, r: 18, a: 'noop' });
      els.push({ t: 'btn', x: p.x + 10, y: p.y + 10, w: 48, h: 48, icon, bg: 'transparent', fg: c.ink1 });
      els.push({ t: 'text', x: p.x + 16, y: p.y + 62, w: p.w - 28, h: 24, text: name, size: 's', bold: true, color: c.ink0 });
      els.push({ t: 'text', x: p.x + 16, y: p.y + 86, w: p.w - 28, h: 20, text: sub, size: 'xs', color: c.ink2 });
    }
    return { kind: r.kind, name, ...p };
  });
  if (HL.power) els.push({ t: 'btn', ...at(HL.power), icon: 'power', bg: c.surface, fg: c.ink1, r: 18 });

  // the scene places: with `scenes` the configured scene row (house scenes or lighting scenes), else the lighting
  // scenes and "All off" in the places left (as home.js draws them)
  const sceneAt = (i) => {
    if (native && scenesOn) {
      const k = HOME_SCENE_ROW[i], h = HOUSE_SCENES.find((x) => x.key === k), l = SCENES.find((x) => x.id === k);
      return h ? { name: h.name, icon: simIcon(h.icon, 'scene') } : l ? { name: l.name, icon: simIcon(l.icon, 'light') } : { name: '', icon: null };
    }
    const s = SCENES[i];
    return { name: s ? s.name : 'All off', icon: native ? ['sun', 'light', 'scene', 'power'][i] : null };
  };
  const scenes = HL.scenes.map((r, i) => {
    const s = sceneAt(i), p = at(r);
    els.push({ t: 'btn', ...p, text: s.name || ' ', icon: s.icon ?? undefined, bg: c.surface2, fg: c.ink1, r: 14, size: 'xs', a: 'noop' });
    return { name: s.name, ...p };
  });
  return {
    id: 'homeplan', bg: c.bg, theme: c.name, w: SCREEN.w, h: SCREEN.h, top: 30, title: 'Home', els,
    plan: { look: native ? 'native' : 'tiles', heroH: HL.heroH, rows, scenes, room: ROOM.name }
  };
}
