// Home's layout from the config (Phase 3 of the generic release): which rows there are, in which order, where each one
// is drawn and which focus stop it is. Pure: no state, no drawing (src/ui/home.js draws it). The firmware rules this
// keeps: the stops are fixed places, laid out once (gui_xml), so the layout depends only on the config and the option
// words read at start, never on the state; a row the house does not have is left out, not drawn empty.
//
// Two looks, as before Phase 3:
//  - `native` (Mix 1): the hero (132 high), then up to five full-width rows of 72 px, 8 px apart, from y 152, then the
//    four scene buttons at y 556. The rows keep the config's order.
//  - without it: the hero (164 high), one wide row (344 x 76, with the TV's power button beside it when it is the TV),
//    then up to four tiles (2 x 2, 218 x 112), then the scene buttons at y 520. The wide row is the TV when there is
//    one, else the first row; the tiles are the others in the config's order.
// The focus stops: the hero (0), the rows (the native order; without `native` the wide row first), the scene places.
import { HOME, HAS } from '../config.js';
import { settings } from '../settings.js';

export const P = 16;
const grid = (n, cols, x0, y0, w, h, gx = 12, gy = 12) => Array.from({ length: n }, (_, i) => ({ x: x0 + (i % cols) * (w + gx), y: y0 + Math.floor(i / cols) * (h + gy), w, h }));

/** Each row: its glyph, its name (null: the row says it itself, as the TV's does) and the screen it opens. */
export const ROW_KINDS = {
  tv: { icon: 'tv', label: null, to: 'atv' },
  music: { icon: 'music', label: 'Music', to: 'np' },
  library: { icon: 'library', label: 'Library', to: 'lib' },
  lights: { icon: 'light', label: 'Lights', to: 'lights' },
  cameras: { icon: 'camera', label: 'Cameras', to: 'cams' },
  rooms: { icon: 'home', label: 'Rooms', to: 'house' },
  // 24 Dec: a thermometer (natively the stock smallsymbol #e032, ico28 has none: src/ui/heating.js THERMO)
  heating: { icon: 'thermometer', label: 'Heating', to: 'heat' }
};

/** Does Home have a scene row: with `scenes` a house scene row in some room, else a lighting scene or a light (All off)
 *  in some room. */
export function hasSceneRow(scenesOn) {
  return settings.rooms.some((r) => (scenesOn ? r.home_scene_row.length > 0 : r.scenes.length > 0 || r.lights.length > 0));
}

/**
 * Home's layout. native: the option word `native` (Mix 1); scenesOn: the option word `scenes`.
 * Returns { heroH, rows: [{ kind, icon, label, to, x, y, w, h, wide }], power (the TV's power button without native, or
 * null), scenes: [{ x, y, w, h }] (four places, or none), sceneMarkY, stops: [{ x, y, w, h, kind }], stopOf(kind),
 * sceneStop0 (the first scene place's stop), row(kind) }.
 */
export function homeLayout({ native, scenesOn }) {
  const heroH = native ? 132 : 164;
  const rows = HOME.rows.map((r) => ({ kind: r.row, icon: r.icon ?? ROW_KINDS[r.row].icon, label: r.label ?? ROW_KINDS[r.row].label, to: ROW_KINDS[r.row].to, own: !!r.label }));
  let order = rows, power = null;
  if (native) rows.forEach((r, i) => Object.assign(r, { x: P, y: 152 + i * 80, w: 448, h: 72 }));
  else if (rows.length) {
    const wide = rows.find((r) => r.kind === 'tv') ?? rows[0];
    Object.assign(wide, { x: P, y: 184, w: 344, h: 76, wide: true });
    if (wide.kind === 'tv') power = { x: 368, y: 184, w: 96, h: 76 };
    const tiles = grid(4, 2, P, 272, 218, 112);
    order = [wide, ...rows.filter((r) => r !== wide)];
    order.slice(1).forEach((r, i) => Object.assign(r, tiles[i]));
  }
  const scenes = hasSceneRow(scenesOn) ? (native ? grid(4, 4, P, 556, 103, 72) : grid(4, 4, P, 520, 103, 80)) : [];
  const stops = [{ x: P, y: 8, w: 448, h: heroH, kind: 'hero' }, ...order.map((r) => ({ x: r.x, y: r.y, w: r.w, h: r.h, kind: r.kind })), ...scenes.map((r) => ({ ...r, kind: 'scene' }))];
  const stopOf = (kind) => Math.max(0, stops.findIndex((s) => s.kind === kind));
  return { heroH, rows: order, power, scenes, sceneMarkY: native ? 634 : 610, stops, stopOf, sceneStop0: 1 + order.length, row: (kind) => order.find((r) => r.kind === kind) ?? null };
}

/** The screens the house has (Phase 3): a screen of a part the config leaves out is not built at all. */
export const SCREENS_ON = {
  atv: HAS.tv, apps: HAS.appleTv,
  np: HAS.music, lib: HAS.ma, list: HAS.ma, item: HAS.ma, queue: HAS.ma, rooms: HAS.ma, search: HAS.ma,
  lights: settings.rooms.some((r) => r.lights.length > 0),
  cams: HAS.cameras, cam: HAS.cameras || HAS.doorbell, door: HAS.doorbell,
  house: HAS.rooms,
  heat: HAS.heating
};
