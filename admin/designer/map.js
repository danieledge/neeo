// The designer's model of the config (docs/DESIGNER.md), plain code with no DOM: the page uses it and the tests check
// that reading and writing back an untouched config changes nothing. The config is edited in place (the same fields
// the server always read), so a save keeps every other field, the comments and the order (configfile.js mergeYaml).
//
// Screens of phase 1, each a list of widgets:
//   home        Home's rows (home.rows; left out = the house's default rows, written only once changed)
//   scenes      Home's scene row (home_scene_row, or rooms[i].home_scene_row): house scene keys or lighting scene ids
//   house       the house scenes (house_scenes): one press, steps in order (delays between), an event, a screen
//   keys        Home's own hardware keys (keys.home: short / long press actions), the TV's key map (tv.keys.map) and
//               where each group of TV keys goes (tv.routes)
//   power       POWER held (power_menu): 1 to 3 buttons above Turn off the remote and Cancel, each a house scene or
//               steps of its own; left out = Night (the house scene night)
// A press action is one of { builtin } { screen } { scene } { event } { action, entity, data } (settings.js pressAction).

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const isMap = (v) => v && typeof v === 'object' && !Array.isArray(v);
export const ROW_NAMES = { tv: 'TV', music: 'Music', library: 'Library', lights: 'Lights', cameras: 'Cameras', rooms: 'Rooms', heating: 'Heating' };
export const KEY_NAMES = { menu: 'MENU', mute: 'MUTE', ch_up: 'CH +', ch_down: 'CH -', vol_up: 'VOL +', vol_down: 'VOL -', back: 'BACK', power: 'POWER', ok: 'OK', up: 'Up', down: 'Down', left: 'Left', right: 'Right' };
export const STEP_NAMES = { lights: 'Set lights', 'lights.off': 'Lights off', ha: 'Home Assistant action', event: 'Home Assistant event', builtin: 'Built-in', tv: 'TV on / off',
  'atv.app': 'Apple TV app', 'music.resume': 'Music: play here', 'music.play': 'Music: play a radio or playlist', 'music.group': 'Music: group speakers', 'music.pause.all': 'Music: pause everything', ir: 'IR command', delay: 'Wait', 'frame.update': 'Frame: switch now (ha-dash)' };

// ── Home's rows ─────────────────────────────────────────────────────
/** [{ row, label, icon }] as Home shows them; implicit: the config names none (the house's defaults). */
export function homeRows(raw, effective) {
  const list = raw?.home?.rows;
  if (Array.isArray(list)) return { implicit: false, rows: list.map((r) => (typeof r === 'string' ? { row: r, label: null, icon: null } : { row: r.row, label: r.label ?? null, icon: r.icon ?? null })) };
  return { implicit: true, rows: (effective?.rows ?? []).map((r) => ({ row: r.row, label: r.label ?? null, icon: r.icon ?? null })) };
}
/** Write Home's rows: a plain name where there is no label or icon; nothing at all while they are the defaults. */
export function setHomeRows(raw, rows, effective) {
  const def = homeRows({}, effective).rows;
  const plain = rows.map((r) => (r.label || r.icon ? { row: r.row, ...(r.label ? { label: r.label } : {}), ...(r.icon ? { icon: r.icon } : {}) } : r.row));
  const same = !Array.isArray(raw.home?.rows) && plain.length === def.length && plain.every((p, i) => p === def[i].row);
  if (same) return raw;
  raw.home = isMap(raw.home) ? raw.home : {};
  raw.home.rows = plain;
  return raw;
}

// ── the scene row ───────────────────────────────────────────────────
/** Where room i's scene row lives: rooms[i].home_scene_row when that room has its own, else home_scene_row. */
export function sceneRowPath(raw, room = 0) {
  return Array.isArray(raw?.rooms) && Array.isArray(raw.rooms[room]?.home_scene_row) ? ['rooms', room, 'home_scene_row'] : ['home_scene_row'];
}
export const getPath = (o, p) => p.reduce((x, k) => (x == null ? undefined : x[k]), o);
export function setPath(o, p, v) {
  let x = o;
  for (let i = 0; i < p.length - 1; i++) { if (x[p[i]] == null) x[p[i]] = typeof p[i + 1] === 'number' ? [] : {}; x = x[p[i]]; }
  if (v === undefined) { if (Array.isArray(x)) x.splice(p.at(-1), 1); else delete x[p.at(-1)]; } else x[p.at(-1)] = v;
  return o;
}
/** The lighting scenes a room's row may name (its own, else the top-level ones). */
export const roomScenes = (raw, room = 0) => (Array.isArray(raw?.rooms) && Array.isArray(raw.rooms[room]?.scenes) ? raw.rooms[room].scenes : raw?.scenes ?? []);
/** The scene row's widgets: { ref, kind: house | light | missing, name, icon }. */
export function sceneRow(raw, room = 0) {
  return (getPath(raw, sceneRowPath(raw, room)) ?? []).map((ref) => {
    const h = (raw.house_scenes ?? []).find((s) => s.key === ref);
    if (h) return { ref, kind: 'house', name: h.name, icon: h.icon ?? null };
    const l = roomScenes(raw, room).find((s) => s.id === ref);
    return l ? { ref, kind: 'light', name: l.name, icon: l.icon ?? null } : { ref, kind: 'missing', name: ref, icon: null };
  });
}
export function setSceneRow(raw, room, refs) { return setPath(raw, sceneRowPath(raw, room), refs.slice()); }

// ── house scenes ────────────────────────────────────────────────────
/** A free key for a new house scene, from its name. */
export function newSceneKey(raw, name) {
  const base = String(name ?? 'button').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30) || 'button';
  const keys = new Set((raw.house_scenes ?? []).map((s) => s.key));
  for (let i = 1; ; i++) { const k = i === 1 ? base : `${base}_${i}`; if (!keys.has(k)) return k; }
}
/** A house scene that does one press action: how a new button of the scene row gets any action (the owner: every button
 *  stays fully flexible). */
export function sceneFor(raw, name, icon, a) {
  const sc = { key: newSceneKey(raw, name), name, ...(icon ? { icon } : {}) };
  if (a.event) sc.event = a.event;
  else if (a.screen) sc.screen = a.screen;
  else if (a.action) sc.steps = [{ do: 'ha', service: a.action, entity: a.entity, ...(a.data ? { data: a.data } : {}) }];
  else if (a.builtin) sc.steps = [{ do: 'builtin', name: a.builtin }];
  else if (a.scene) sc.steps = clone((raw.house_scenes ?? []).find((s) => s.key === a.scene)?.steps ?? []);
  return sc;
}
/** Scene keys a rename must follow (the scene row, rooms' rows, keys' { scene }). */
export function renameSceneKey(raw, from, to) {
  const fix = (arr) => (Array.isArray(arr) ? arr.map((k) => (k === from ? to : k)) : arr);
  if (Array.isArray(raw.home_scene_row)) raw.home_scene_row = fix(raw.home_scene_row);
  for (const r of raw.rooms ?? []) if (Array.isArray(r.home_scene_row)) r.home_scene_row = fix(r.home_scene_row);
  for (const k of Object.values(raw.keys?.home ?? {})) for (const p of ['short', 'long']) if (k?.[p]?.scene === from) k[p].scene = to;
  for (const b of Array.isArray(raw.power_menu) ? raw.power_menu : []) if (b?.scene === from) b.scene = to;
  const sc = (raw.house_scenes ?? []).find((s) => s.key === from);
  if (sc) sc.key = to;
  return raw;
}
/** Where a scene key is used (so removing it can say so). */
export function sceneUses(raw, key) {
  const out = [];
  if ((raw.home_scene_row ?? []).includes(key)) out.push('home_scene_row');
  (raw.rooms ?? []).forEach((r, i) => { if ((r.home_scene_row ?? []).includes(key)) out.push(`rooms[${i}].home_scene_row`); });
  for (const [k, v] of Object.entries(raw.keys?.home ?? {})) for (const p of ['short', 'long']) if (v?.[p]?.scene === key) out.push(`keys.home.${k}.${p}`);
  (Array.isArray(raw.power_menu) ? raw.power_menu : []).forEach((b, i) => { if (b?.scene === key) out.push(`power_menu[${i}]`); });
  return out;
}
/** The entities a house scene uses (Unfolded Circle's "entities used"): for the page's list and for a quick check. */
export function entitiesUsed(sc) {
  const out = new Set();
  for (const st of sc?.steps ?? []) {
    if (st.do === 'lights') for (const id of Object.keys(st.set ?? {})) out.add(id);
    if (st.do === 'lights.off' && Array.isArray(st.ids)) for (const id of st.ids) out.add(id);
    if (st.do === 'ha') for (const id of [].concat(st.entity ?? [])) out.add(id);
  }
  return [...out];
}

// ── POWER held ──────────────────────────────────────────────────────
/** POWER held's buttons as the remote shows them: { buttons: [{ label, icon, scene } | { label, icon, steps }],
 *  implicit } (implicit: the config has no power_menu, so the remote shows Night, the house scene night). */
export function powerMenu(raw) {
  if (Array.isArray(raw?.power_menu)) return { buttons: clone(raw.power_menu), implicit: false };
  const night = (raw?.house_scenes ?? []).some((s) => s.key === 'night');
  return { buttons: [{ label: 'Night', icon: 'power', ...(night ? { scene: 'night' } : {}) }], implicit: true };
}
/** The list the owner starts from when he first changes it: today's Night when its scene exists, else nothing. */
export const powerStart = (raw) => (powerMenu(raw).implicit ? powerMenu(raw).buttons.filter((b) => b.scene) : powerMenu(raw).buttons);
/** Write POWER held's buttons; an empty list takes power_menu out (Night again). */
export function setPowerMenu(raw, buttons) {
  if (!buttons?.length) delete raw.power_menu;
  else raw.power_menu = buttons.map((b) => Object.fromEntries(Object.entries(b).filter(([, v]) => v != null && v !== '')));
  return raw;
}

// ── keys ────────────────────────────────────────────────────────────
/** Home's own keys: { key: { short, long } } (null where the usual behaviour stays). */
export function homeKeys(raw) {
  const m = raw?.keys?.home ?? {};
  return Object.fromEntries(Object.keys(KEY_NAMES).map((k) => [k, { short: m[k]?.short ?? null, long: m[k]?.long ?? null }]));
}
/** Set (or clear, a = null) one press of one of Home's keys; an emptied key, keys.home and keys go away. */
export function setHomeKey(raw, key, press, a) {
  if (a) { raw.keys = isMap(raw.keys) ? raw.keys : {}; raw.keys.home = isMap(raw.keys.home) ? raw.keys.home : {}; raw.keys.home[key] = { ...(raw.keys.home[key] ?? {}), [press]: a }; return raw; }
  const k = raw.keys?.home?.[key];
  if (!k) return raw;
  delete k[press];
  if (!k.short && !k.long) delete raw.keys.home[key];
  if (!Object.keys(raw.keys.home).length) delete raw.keys.home;
  if (!Object.keys(raw.keys).length) delete raw.keys;
  return raw;
}
/** A press action in words (the page's lists; the dry run's own words come from the server). */
export function pressText(a, d = {}) {
  if (!a) return 'as usual';
  if (a.builtin) return d.builtins?.[a.builtin] ?? a.builtin;
  if (a.screen) return `open ${d.screens?.[a.screen] ?? a.screen}`;
  if (a.scene) return `scene ${a.scene}`;
  if (a.event) return `event ${a.event}`;
  if (a.action) return `${a.action} ${[].concat(a.entity ?? []).join(', ')}`;
  return '?';
}
/** The kind of a press action. */
export const pressKind = (a) => (!a ? 'none' : ['builtin', 'screen', 'scene', 'event', 'action'].find((k) => a[k] != null) ?? 'none');

/** The whole model of the config (what the page lists). */
export function readModel(raw, effective, room = 0) {
  return {
    home: homeRows(raw, effective), scenes: sceneRow(raw, room), house: clone(raw?.house_scenes ?? []), keys: homeKeys(raw),
    tvKeys: clone(raw?.tv?.keys ?? null), routes: clone(raw?.tv?.routes ?? {}), power: powerMenu(raw)
  };
}
/** Write a model back (each part only where it differs from what the config already says). */
export function writeModel(raw, model, effective, room = 0) {
  const out = clone(raw);
  setHomeRows(out, model.home.rows, effective);
  const refs = model.scenes.map((w) => w.ref), cur = getPath(out, sceneRowPath(out, room));
  if (!(cur === undefined && !refs.length) && JSON.stringify(cur ?? []) !== JSON.stringify(refs)) setSceneRow(out, room, refs);
  if (JSON.stringify(out.house_scenes ?? []) !== JSON.stringify(model.house)) { if (model.house.length || out.house_scenes) out.house_scenes = clone(model.house); }
  for (const [k, v] of Object.entries(model.keys)) for (const p of ['short', 'long']) {
    const was = out.keys?.home?.[k]?.[p] ?? null;
    if (JSON.stringify(was) !== JSON.stringify(v[p])) setHomeKey(out, k, p, v[p]);
  }
  if (model.power && !model.power.implicit && JSON.stringify(out.power_menu) !== JSON.stringify(model.power.buttons)) setPowerMenu(out, model.power.buttons);
  return out;
}
