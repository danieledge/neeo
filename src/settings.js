// The house's own settings: data/config.yaml (git-ignored), read once at start, checked against SCHEMA, defaults filled.
// config.js turns it into the constants the rest of the code imports (MUSIC, APPLE_TV, LIGHTS ...). The documented
// example is config.example.yaml in the repo root. Secrets never go in this file: HA_TOKEN, MA_TOKEN and the like stay
// in the environment.
//
// Where it is read from: NEEO_CONFIG (a path), else data/config.yaml, else data/config.json (the same, as JSON).
// A missing file or a bad value stops the server with a message that names the field.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { GLYPHS } from '../tools/fw/glyphs.mjs';

// ── a small schema language: each node checks a value at a path and returns it with its defaults filled ──
class ConfigError extends Error {
  constructor(problems, file) {
    super(`${file ? `${file}: ` : ''}${problems.length} problem${problems.length > 1 ? 's' : ''} in the config:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.problems = problems;
  }
}
const show = (v) => (v === undefined ? 'nothing' : JSON.stringify(v)?.slice(0, 60));
const where = (p) => p || '(top level)';
/** A field: `check(v, path, errs)` returns the cleaned value; `def` is used when the value is missing. */
const field = (doc, check, opts = {}) => ({ doc, check, ...opts });
const optional = (node, def) => ({ ...node, optional: true, def });

const str = (doc, { pattern, hint } = {}) => field(doc, (v, p, e) => {
  if (typeof v === 'number') v = String(v); // an id that YAML read as a number
  if (typeof v !== 'string' || !v.trim()) { e.push(`${where(p)}: expected ${hint ?? 'a non-empty string'}, got ${show(v)}`); return v; }
  if (pattern && !pattern.test(v)) e.push(`${where(p)}: ${show(v)} is not ${hint ?? `in the form ${pattern}`}`);
  return v;
}, { kind: 'str', hint });
/** A Home Assistant entity id, optionally of the given domains. */
const entity = (doc, ...domains) => ({ ...str(doc, {
  pattern: domains.length ? new RegExp(`^(${domains.join('|')})\\.[a-z0-9_]+$`) : /^[a-z_]+\.[a-z0-9_]+$/,
  hint: domains.length ? `an entity id of ${domains.map((d) => `${d}.`).join(' / ')}` : 'an entity id (domain.object_id)'
}), kind: 'entity', domains });
const url = (doc) => ({ ...str(doc, { pattern: /^https?:\/\/[^\s/]+(\/\S*)?$/, hint: 'an http(s) URL' }), kind: 'url' });
const num = (doc, { min = -Infinity, max = Infinity, int = false } = {}) => field(doc, (v, p, e) => {
  if (typeof v !== 'number' || !Number.isFinite(v) || (int && !Number.isInteger(v)) || v < min || v > max) e.push(`${where(p)}: expected ${int ? 'a whole number' : 'a number'}${min > -Infinity ? ` from ${min}` : ''}${max < Infinity ? ` to ${max}` : ''}, got ${show(v)}`);
  return v;
}, { kind: 'num', min, max, int });
const bool = (doc) => field(doc, (v, p, e) => { if (typeof v !== 'boolean') e.push(`${where(p)}: expected true or false, got ${show(v)}`); return v; }, { kind: 'bool' });
const list = (doc, of, { max, min } = {}) => field(doc, (v, p, e) => {
  if (!Array.isArray(v)) { e.push(`${where(p)}: expected a list, got ${show(v)}`); return v; }
  if (max != null && v.length > max) e.push(`${where(p)}: at most ${max} entries, got ${v.length}`);
  if (min != null && v.length < min) e.push(`${where(p)}: at least ${min} ${min === 1 ? 'entry' : 'entries'}, got ${v.length}`);
  return v.map((x, i) => run(of, x, `${p}[${i}]`, e));
}, { kind: 'list', of, max, ...(min != null ? { min } : {}) });
const obj = (doc, fields, { open = false, check } = {}) => field(doc, (v, p, e) => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) { e.push(`${where(p)}: expected a mapping (key: value), got ${show(v)}`); return v; }
  const out = {};
  for (const k of Object.keys(v)) if (!(k in fields) && !open) e.push(`${p ? `${p}.` : ''}${k}: unknown key (known: ${Object.keys(fields).join(', ')})`);
  if (open) Object.assign(out, v);
  for (const [k, node] of Object.entries(fields)) { const r = run(node, v[k], p ? `${p}.${k}` : k, e); if (r !== undefined) out[k] = r; }
  check?.(out, p, e);
  return out;
}, { kind: 'obj', fields, open });
const any = (doc) => field(doc, (v) => v, { kind: 'any' });
const oneOf = (doc, values) => field(doc, (v, p, e) => { if (!values.includes(v)) e.push(`${where(p)}: ${show(v)} is not one of ${values.join(', ')}`); return v; }, { kind: 'enum', values });
/** A mapping whose keys are names the user picks (IR devices, key overrides), each value checked by `of`. */
const dict = (doc, of, { keys, keyHint } = {}) => field(doc, (v, p, e) => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) { e.push(`${where(p)}: expected a mapping (key: value), got ${show(v)}`); return v; }
  const out = {};
  for (const [k, x] of Object.entries(v)) {
    if (keys && !keys.test(k)) e.push(`${p ? `${p}.` : ''}${k}: not ${keyHint ?? `a key in the form ${keys}`}`);
    out[k] = run(of, x, p ? `${p}.${k}` : k, e);
  }
  return out;
}, { kind: 'dict', of, keyHint });
/** A value that is either of two kinds, told apart by `pick(v)` (true = the first). */
const either = (doc, pick, a, b) => field(doc, (v, p, e) => run(pick(v) ? a : b, v, p, e), { kind: 'either', a, b });
function run(node, v, p, e) {
  if (v === undefined || v === null) {
    if (node.optional) {
      const d = structuredClone(node.def);
      // a section left out entirely still gets its own fields' defaults
      return d && typeof d === 'object' && !Array.isArray(d) ? node.check(d, p, e) : d;
    }
    e.push(`${where(p)}: missing (${node.doc})`);
    return v;
  }
  return node.check(v, p, e);
}

// ── the schema ───────────────────────────────────────────────────────
const STEP_DOS = ['lights', 'lights.off', 'ha', 'tv', 'atv.app', 'music.resume', 'music.pause.all', 'music.play', 'music.group', 'ir', 'event', 'delay', 'builtin', 'frame.update'];
// 23 Dec (the designer): the Library's tiles, the Now playing buttons, the docked screen's parts, Music Assistant's search
export const LIB_KINDS = ['recent', 'favourites', 'playlists', 'albums', 'artists', 'radios'];
export const NP_BUTTONS = ['queue', 'library', 'speakers'];
export const DOCK_PARTS = ['music', 'atv', 'clock', 'weather', 'camera'];
export const SEARCH_TYPES = ['artist', 'album', 'track', 'playlist', 'radio'];
/** 23 Dec (the designer, docs/DESIGNER.md): the screens a button or key may open, and what each needs in the house. */
export const GO_SCREENS = { home: 'Home', np: 'Now playing', atv: 'TV / Apple TV', apps: 'Apple TV apps', lib: 'Library', queue: 'Queue', rooms: 'Speakers',
  lights: 'Lights', cams: 'Cameras', door: 'Doorbell', house: 'Rooms', heat: 'Heating' };
/** The built-in behaviours a key or button may do (src/controller.js actionPlan): name -> [words, the controller action]. */
export const BUILTINS = {
  'tv.power': ['TV power (on / off, as the POWER key)', 'tv.power'],
  'lights.off': ['All off (the room\'s all_off lights that are on)', 'lights.off'],
  'all.pause': ['Pause everything (every downstairs speaker, the Apple TV)', 'all.pause'],
  'music.toggle': ['Music: play / pause', 'music.toggle'], 'music.next': ['Music: next track', 'music.next'], 'music.prev': ['Music: previous track', 'music.prev'],
  'music.vol_up': ['Music: volume up', 'music.vol+'], 'music.vol_down': ['Music: volume down', 'music.vol-'], 'music.mute': ['Music: mute', 'music.mute'],
  'tv.vol_up': ['TV: volume up (tv.routes.volume)', 'tv.vol+'], 'tv.vol_down': ['TV: volume down', 'tv.vol-'], 'tv.mute': ['TV: mute', 'tv.mute'],
  'atv.play_pause': ['Apple TV / TV: play / pause (tv.routes.transport)', 'atv:play_pause'], 'atv.home': ['Apple TV / TV: Home', 'atv:home'],
  'atv.menu': ['Apple TV / TV: Menu (back)', 'atv:menu'], 'atv.fwd': ['Apple TV / TV: skip forward', 'atv:fwd'], 'atv.rew': ['Apple TV / TV: skip back', 'atv:rew'],
  'room.next': ['Next room', 'room.next'], 'room.prev': ['Previous room', 'room.prev'], 'none': ['Nothing (the key does nothing here)', 'noop']
};
/** The remote's hardware keys a screen's key map may name (config `keys`), and which presses each allows on Home:
 *  arrows and OK move the focus there, so only their long press is free; POWER's long press is the power-off question. */
export const HW_KEYS = { menu: 'sl', mute: 'sl', ch_up: 'sl', ch_down: 'sl', vol_up: 's', vol_down: 's', back: 'sl', power: 's', ok: 'l', up: 'l', down: 'l', left: 'l', right: 'l' };
/** The Home Assistant actions a scene step ({ do: ha }) may call: an allow-list, never any service (controller.js runs
 *  only these). 23 Dec: automation.trigger, button.press and input_button.press, so a scene can start HA's own flows. */
export const HA_STEP_SERVICES = ['scene.turn_on', 'script.turn_on', 'automation.trigger', 'button.press', 'input_button.press',
  'light.turn_on', 'light.turn_off', 'switch.turn_on', 'switch.turn_off', 'media_player.media_pause',
  'input_select.select_option', 'select.select_option'];
/** 23 Dec (POWER held, the owner's Frame): the two select actions take one entity of their own domain and an `option`
 *  (a step's `option:`, a key action's `data: { option }`), nothing else. Returns the problems in words. */
export const SELECT_SERVICES = ['input_select.select_option', 'select.select_option'];
export function selectProblems(service, entity, option) {
  const out = [], dom = service.split('.')[0];
  if (!(typeof entity === 'string' && new RegExp(`^${dom}\\.[a-z0-9_]+$`).test(entity))) out.push(['entity', `${service} takes one ${dom}. entity, got ${show(entity)}`]);
  if (typeof option === 'boolean') out.push(['option', `${show(option)} read as true / false: quote it (option: "${option ? 'On' : 'Off'}")`]);
  else if (!(typeof option === 'string' && option.trim()) && typeof option !== 'number') out.push(['option', `${service} needs the option to pick (one of the entity's options, e.g. "On"), got ${show(option)}`]);
  return out;
}
/** An event's name (a Home Assistant device trigger of the remote, src/hasensors.js): lower case, digits, _. */
const EVENT_RE = /^[a-z0-9_]{1,40}$/;
const eventName = (doc) => str(doc, { pattern: EVENT_RE, hint: 'a name in lower case (letters, digits, _), at most 40' });
/** One step of a house scene or a POWER-held button (controller.js stepsPlan runs it; config.example.yaml lists them). */
const STEP = obj('a step', { do: str(`one of ${STEP_DOS.join(', ')}`) }, {
  open: true, check: (s, p, e) => {
    if (s.do && !STEP_DOS.includes(s.do)) e.push(`${p}.do: ${show(s.do)} is not one of ${STEP_DOS.join(', ')}`);
    if (s.do === 'ha' && !HA_STEP_SERVICES.includes(s.service)) e.push(`${p}.service: ${show(s.service)} is not one a scene may call (${HA_STEP_SERVICES.join(', ')})`);
    const ent = (x) => typeof x === 'string' && /^[a-z_]+\.[a-z0-9_]+$/.test(x);
    if (s.do === 'ha' && !(ent(s.entity) || (Array.isArray(s.entity) && s.entity.length && s.entity.every(ent)))) e.push(`${p}.entity: expected an entity id or a list of them, got ${show(s.entity)}`);
    // 23 Dec: input_select / select.select_option with its option (the Frame's dashboard or art); option goes with those only
    if (s.do === 'ha' && SELECT_SERVICES.includes(s.service)) for (const [k, m] of selectProblems(s.service, s.entity, s.option)) e.push(`${p}.${k}: ${m}`);
    if (s.option != null && !(s.do === 'ha' && SELECT_SERVICES.includes(s.service))) e.push(`${p}.option: only for ${SELECT_SERVICES.join(' / ')}`);
    if (s.do === 'event' && !(typeof s.name === 'string' && EVENT_RE.test(s.name))) e.push(`${p}.name: expected an event name in lower case (letters, digits, _), got ${show(s.name)}`);
    if (s.do === 'builtin' && !(s.name in BUILTINS)) e.push(`${p}.name: ${show(s.name)} is not one of ${Object.keys(BUILTINS).join(', ')}`);
    if (s.do === 'music.play' && !(typeof s.uri === 'string' && /^[a-z_]+:\/\/\S+$/.test(s.uri))) e.push(`${p}.uri: expected a Music Assistant item uri (library://..., spotify://...), got ${show(s.uri)}`);
    if (s.do === 'music.play' && s.shuffle != null && typeof s.shuffle !== 'boolean') e.push(`${p}.shuffle: expected true or false`);
    if (s.do === 'music.group' && !(typeof s.name === 'string' && s.name)) e.push(`${p}.name: the group's name (music.groups)`);
    // 23 Dec: frame.update asks ha-dash (tv.ha_dash_url) to put the Frame's dashboard or art up now; refresh: re-render it
    if (s.refresh != null && !(s.do === 'frame.update' && typeof s.refresh === 'boolean')) e.push(`${p}.refresh: ${s.do === 'frame.update' ? 'expected true or false' : 'only for frame.update'}`);
    if (s.do === 'delay' && !(Number.isInteger(s.ms) && s.ms >= 0 && s.ms <= 60_000)) e.push(`${p}.ms: expected a whole number of milliseconds from 0 to 60000, got ${show(s.ms)}`);
  }
});
/** 23 Dec (the designer): what one press does. One of: { builtin }, { screen }, { scene } (a house scene's key),
 *  { event } (a Home Assistant device trigger of the remote), { action, entity, data } (an HA action of the allow-list). */
const pressAction = (doc) => obj(doc, {
  builtin: optional(str('a built-in behaviour'), null), screen: optional(str('a screen to open'), null), scene: optional(str('a house scene\'s key'), null),
  event: optional(eventName('a Home Assistant device trigger (NEEO Remote <name> pressed)'), null),
  action: optional(str('a Home Assistant action of the allow-list'), null), entity: optional(any('the entity (one id or a list)'), null), data: optional(any('the action\'s data'), null)
}, { check: (a, p, e) => {
  const kinds = ['builtin', 'screen', 'scene', 'event', 'action'].filter((k) => a[k] != null);
  if (kinds.length !== 1) { e.push(`${p}: give exactly one of builtin, screen, scene, event, action (got ${kinds.join(', ') || 'none'})`); return; }
  if (a.builtin != null && !(a.builtin in BUILTINS)) e.push(`${p}.builtin: ${show(a.builtin)} is not one of ${Object.keys(BUILTINS).join(', ')}`);
  if (a.screen != null && !(a.screen in GO_SCREENS)) e.push(`${p}.screen: ${show(a.screen)} is not one of ${Object.keys(GO_SCREENS).join(', ')}`);
  if (a.action != null) {
    if (!HA_STEP_SERVICES.includes(a.action)) e.push(`${p}.action: ${show(a.action)} is not one a button may call (${HA_STEP_SERVICES.join(', ')})`);
    const ent = (x) => typeof x === 'string' && /^[a-z_]+\.[a-z0-9_]+$/.test(x);
    if (!(ent(a.entity) || (Array.isArray(a.entity) && a.entity.length && a.entity.every(ent)))) e.push(`${p}.entity: expected an entity id or a list of them, got ${show(a.entity)}`);
    else if ((Array.isArray(a.entity) ? a.entity : [a.entity]).some((x) => x.split('.')[0] !== a.action.split('.')[0])) e.push(`${p}.entity: ${a.action} acts on ${a.action.split('.')[0]}. entities`);
    if (SELECT_SERVICES.includes(a.action)) for (const [k, m] of selectProblems(a.action, a.entity, a.data?.option)) e.push(`${p}.${k === 'option' ? 'data.option' : k}: ${m}`);
  } else if (a.entity != null || a.data != null) e.push(`${p}: entity and data go with action`);
} });
// Phase 2: roles and providers (src/providers/). The remote's keys, by name (providers/keys.js has the same list).
const KEY_NAMES = ['up', 'down', 'left', 'right', 'ok', 'back', 'home', 'menu', 'cc', 'apps', 'info', 'guide', 'ch_up', 'ch_down',
  'play_pause', 'play', 'pause', 'fwd', 'rew', 'next', 'previous', 'vol_up', 'vol_down', 'mute', 'power', 'power_on', 'power_off'];
const KEY_STYLES = ['appletv', 'samsung', 'androidtv', 'custom'];
// Phase 3: Home's rows (src/ui/layout.js) and the glyphs a config may name (tools/fw/glyphs.mjs, the patched firmware's
// icon font ico28; sofa, lbpause and lbrestore need firmware v6, moon ... rain firmware v21: each shows a stand-in
// before it, src/fwfont.js fwGlyphFor)
const HOME_ROWS = ['tv', 'music', 'library', 'lights', 'cameras', 'rooms', 'heating'];
const GLYPH_NAMES = GLYPHS.map(([n]) => n);
const glyph = (doc) => ({ ...str(doc, { pattern: new RegExp(`^(${GLYPH_NAMES.map((n) => n.replace(/[+-]/g, '\\$&')).join('|')})$`), hint: `a glyph of tools/fw/glyphs.mjs (${GLYPH_NAMES.join(', ')})` }), kind: 'enum', values: GLYPH_NAMES });
const IR_TEMPLATES = ['tv', 'amp', 'soundbar', 'projector'];
const CLIMATE_MODES = ['heat', 'auto', 'off', 'cool', 'heat_cool', 'dry', 'fan_only'];
const SERVICE = /^[a-z_]+\.[a-z0-9_]+$/;
/** An HA target: an entity id, a list of them, or { entity_id / device_id / area_id }. */
const target = (doc) => field(doc, (v, p, e) => {
  const ok = (x) => typeof x === 'string' && /^[a-z_]+\.[a-z0-9_]+$/.test(x);
  if (typeof v === 'string' ? ok(v) : Array.isArray(v) ? v.length && v.every(ok) : v && typeof v === 'object' && Object.keys(v).length && Object.keys(v).every((k) => ['entity_id', 'device_id', 'area_id', 'label_id'].includes(k))) return v;
  e.push(`${where(p)}: expected an entity id, a list of them, or { entity_id / device_id / area_id }, got ${show(v)}`);
  return v;
}, { kind: 'target' });
/** One action a key or an IR command sends: a Home Assistant action, or a macro / recipe on the stock NEEO brain. */
const action = obj('an action', {
  provider: optional(oneOf('ha or neeo_brain (default: the device\'s)', ['ha', 'neeo_brain']), null),
  action: optional(str('ha: the action (service), e.g. remote.send_command', { pattern: SERVICE, hint: 'an action in the form domain.service' }), null),
  target: optional(target('ha: what it acts on'), null),
  data: optional(any('ha: the action\'s data'), null),
  room: optional(str('neeo_brain: the brain\'s room (name or key)'), null),
  device: optional(str('neeo_brain: the brain\'s device (name or key)'), null),
  macro: optional(str('neeo_brain: the device\'s macro (name, e.g. POWER ON, or key)'), null),
  recipe: optional(str('neeo_brain: a recipe of the room (name or key) instead of a macro'), null)
}, {
  check: (a, p, e) => {
    if (a.action && (a.macro || a.recipe)) e.push(`${p}: give either action (ha) or macro / recipe (neeo_brain), not both`);
    if (a.provider === 'ha' && (a.macro || a.recipe)) e.push(`${p}: macro and recipe are for provider neeo_brain`);
    if (a.provider === 'neeo_brain' && a.action) e.push(`${p}: action is for provider ha`);
    if (a.macro && a.recipe) e.push(`${p}: give either macro or recipe`);
  }
});
/** A key's own: a command name, a full action, or { event: name } (a Home Assistant device trigger of the remote). */
const keyEvent = obj('a key\'s event', { event: eventName('the event: Home Assistant shows "NEEO Remote <name> pressed" as a device trigger') });
const keyCmd = (doc) => either(doc, (v) => typeof v === 'string' || typeof v === 'number', str(doc), either(doc, (v) => v && typeof v === 'object' && 'event' in v, keyEvent, action));
/** A command name (the blaster's learned name, or the brain's macro name), or a full action. */
const command = (doc) => either(doc, (v) => typeof v === 'string' || typeof v === 'number', str(doc), action);
/** Where a group of the remote's keys goes: apple_tv, tv (tv.keys), music, none, ir:<device>, or an entity. */
const route = (doc, entityDomains) => str(doc, {
  pattern: new RegExp(`^(apple_tv|tv|music|none|ir:[a-z0-9_]+|(${entityDomains.join('|')})\\.[a-z0-9_]+)$`),
  hint: `apple_tv, tv, music, none, ir:<device> or an entity of ${entityDomains.join(' / ')}`
});
const app = obj('an Apple TV app for a quick button', {
  key: str('the action id\'s last part (zza.app.<key>)', { pattern: /^[a-z0-9]+$/, hint: 'lower-case letters and digits' }),
  label: str('the button\'s label'),
  name: str('the app\'s name as in the Apple TV source list'),
  id: str('the app\'s bundle id')
});
// The parts of a room (Phase 3): the top-level ones are the one room (`room`), or what every room of `rooms` that
// leaves them out shares
const LIGHTS = list('the Lights screen\'s rows, in order', obj('a light', {
  id: entity('the light', 'light'), name: str('its label'), on_off: optional(bool('on / off only (no dimming)'), false)
}));
const SCENES = list('lighting scenes on the Lights screen', obj('a scene', { id: entity('the scene', 'scene'), name: str('its label'), icon: optional(glyph('a glyph name (tools/fw/glyphs.mjs)'), null) }));
const SCENE_LIGHT = entity('a scene counts as on only while this light is on', 'light');
const ALL_OFF = list('lights "All off" switches off (only those that are on)', entity('a light', 'light'));
const HOME_SCENE_ROW = list('Home\'s scene row: house scene keys or lighting scene ids', str('a key or scene id'), { max: 4 });
const ROOM_NAME = {
  name: str('its name as a title ("Living Room")'),
  name_lower: optional(str('its name inside a sentence ("the living room"); default: name in lower case'), null),
  lights_group: optional(str('what "All off" switches, inside a sentence ("downstairs" lights off)'), 'all the')
};
const ROOM = obj('a room', {
  ...ROOM_NAME,
  music: optional(obj('its speaker (the rest of `music` is shared)', {
    player: optional(str('its Music Assistant player id'), null),
    entity: optional(entity('providers.music ha: its media_player', 'media_player'), null)
  }), null),
  lights: optional(LIGHTS, null), scenes: optional(SCENES, null), scene_light: optional(SCENE_LIGHT, null),
  all_off: optional(ALL_OFF, null), home_scene_row: optional(HOME_SCENE_ROW, null)
});
const IPV4_RE = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const WIFI_SSID_ENV = /^WIFI_([A-Z0-9_]{0,40}_)?SSID$/, WIFI_PASS_ENV = /^WIFI_([A-Z0-9_]{0,40}_)?PASSWORD$/;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
export const SCHEMA = obj('the config', {
  server: optional(obj('this server', {
    public_host: optional(str('the address the remote uses to reach this server (env NEEO_PUBLIC_HOST wins)'), null),
    port: optional(num('the HTTP port (env NEEO_PORT wins)', { min: 1, max: 65535, int: true }), 3210),
    timezone: optional(str('IANA time zone for clocks and "today" (e.g. Europe/London)'), null)
  }), {}),
  brain: optional(obj('the NEEO brain', {
    ip: optional(str('the brain\'s IP address (env NEEO_BRAIN_IP wins); only needed while it is still used'), null),
    home_screen: optional(str('test mode: the id of the brain\'s room screen that HOME and BACK return to'), null)
  }), {}),
  remote: optional(obj('the remote itself', {
    ip: optional(str('the remote\'s IP, for the Firmware screen\'s Wi-Fi ping before it has fetched firmware'), null),
    address: optional(str('the remote\'s fixed address (a DHCP reservation): the only address the live camera picture (firmware v15) goes to; left out: no live picture, stills (env NEEO_REMOTE_IP wins)', { pattern: IPV4_RE, hint: 'an IPv4 address' }), null),
    // firmware v17 (docs/FIRMWARE-V17.md): the networks the setup page may move the remote to. The password is never
    // in this file: an environment variable names it (WIFI_...), or the setup page asks for it once (memory only)
    wifi: optional(list('Wi-Fi networks the setup page may move the remote to (firmware v17)', obj('a network', {
      name: str('its name on the setup page', { pattern: /^[\w .()-]{1,40}$/, hint: 'up to 40 letters, digits, spaces and . ( ) - _' }),
      ssid: optional(str('the network name (SSID), 1 to 32 bytes; or ssid_env', { pattern: /^[^\0]{1,32}$/, hint: 'a network name of 1 to 32 characters' }), null),
      ssid_env: optional(str('the environment variable that holds the network name (e.g. WIFI_IOT_SSID)', { pattern: WIFI_SSID_ENV, hint: 'an environment variable name WIFI_..._SSID' }), null),
      password_env: optional(str('the environment variable that holds its password (e.g. WIFI_IOT_PASSWORD); left out: the setup page asks for it once and keeps it in memory only', { pattern: WIFI_PASS_ENV, hint: 'an environment variable name WIFI_..._PASSWORD' }), null),
      open: optional(bool('an open network (no password)'), false),
      address: str('the remote\'s fixed address on that network (its DHCP reservation there): the move counts as done only when the remote comes from it; afterwards remote.address must name it', { pattern: IPV4_RE, hint: 'an IPv4 address' })
    }, { check: (v, p, e) => {
      if (!v.ssid === !v.ssid_env) e.push(`${p}: give ssid or ssid_env (one of them)`);
      if (v.open && v.password_env) e.push(`${p}: an open network has no password_env`);
    } }), { max: 8 }), null),
    // 23 Dec (docs/FIRMWARE-V16.md section 7, the wobble): the live camera picture's cadence and size. The option words
    // in data/brain/ui-options (livesmooth, livebalanced, livesharp, livetiny, livefps=, livedetail=, livesize=,
    // livepoke=) win over these, read when used (no restart)
    live: optional(obj('the live camera picture (firmware v15 and later): how often and how big; option words in data/brain/ui-options switch it without a restart', {
      preset: optional(oneOf('smooth (320 x 240, quarter detail, a frame every 2 s), balanced (448 x 336, quarter, 1 a second), sharp (448 x 336, half detail, as fast as the remote asks: 22 Dec\'s) or tiny (224 x 168, quarter, every 2 s)', ['smooth', 'balanced', 'sharp', 'tiny']), 'smooth'),
      fps: optional(num('frames a second at most, over the preset (0: as fast as the remote asks)', { min: 0, max: 10 }), null),
      detail: optional(oneOf('the camera\'s detail, over the preset: full, half (2 x 2 blocks) or quarter (4 x 4)', ['full', 'half', 'quarter']), null),
      size: optional(oneOf('the picture\'s size, over the preset: full 448 x 336, medium 384 x 288, small 320 x 240, tiny 224 x 168 (centred in its place)', ['full', 'medium', 'small', 'tiny']), null),
      poke_s: optional(num('seconds between pokes (polls) while the picture runs, over the preset (0: none; 2: as other screens)', { min: 0, max: 10 }), null),
      // firmware v19 (docs/FIRMWARE-V19.md): option word dmagap=<n> wins
      dma2d_gap: optional(num('firmware v19: AHB cycles the DMA2D waits between its memory accesses, so the panel\'s scan-out gets the SDRAM it needs (0: off, as stock; try 4 to 16 if the screen jolts)', { min: 0, max: 255, int: true }), null)
    }), null),
    // firmware v18 (docs/FIRMWARE-V18.md): on the dock the screen stays on, its brightness from the room light
    dock_screen: optional(obj('the docked screen (firmware v18): the LCD stays on while the remote sits on its dock', {
      enabled: optional(bool('on: the docked screen is set up: the dock mode Screen can be chosen (the remote\'s Settings > Dock, or Status), and it is the default until another is chosen (off: Awake or Sleep only, dark on the dock)'), false),
      brightness: optional(oneOf('follow_room: from the remote\'s light sensors, between min and max; fixed: always level', ['follow_room', 'fixed']), 'follow_room'),
      min: optional(num('the brightness in a dark room, 0 to 100 (percent)', { min: 0, max: 100, int: true }), 15),
      max: optional(num('the brightness in a bright room, 0 to 100', { min: 0, max: 100, int: true }), 70),
      level: optional(num('the fixed brightness, 0 to 100', { min: 0, max: 100, int: true }), 40),
      night_off: optional(bool('dark between night_start and night_end'), false),
      night_start: optional(str('when the night begins (HH:MM, server time zone)', { pattern: HHMM, hint: 'a time like 23:00' }), '23:00'),
      night_end: optional(str('when the night ends (HH:MM)', { pattern: HHMM, hint: 'a time like 06:30' }), '06:30'),
      // 23 Dec (the designer): what it shows. music and atv (now playing) take the whole screen while they play, the
      // first of them in this order that plays; otherwise the others, top to bottom in this order
      parts: optional(list('what it shows, by priority: music, atv (now playing: the first that plays takes the screen), else clock, weather, camera top to bottom', oneOf('a part', DOCK_PARTS), { max: 5 }), ['music', 'atv', 'clock', 'weather']),
      weather: optional(entity('the weather entity (default: the first weather.* of Home Assistant)', 'weather'), null),
      clock: optional(oneOf('the clock: 24h (18:05) or 12h (6:05 pm)', ['24h', '12h']), '24h'),
      date: optional(oneOf('the date under the clock: long (Tuesday 23 December), short (Tue 23 Dec) or none', ['long', 'short', 'none']), 'long'),
      camera: optional(entity('a camera whose still it shows (the part camera, or the background)', 'camera'), null),
      camera_as: optional(oneOf('the camera as a part among the others, or as the background behind them', ['part', 'background']), 'part'),
      camera_refresh_s: optional(num('a new still every this many seconds, taken at a dock poll (about every 31 s)', { min: 30, max: 3600, int: true }), 120)
    }, { check: (v, p, e) => {
      if (v.min > v.max) e.push(`${p}: min is above max`);
      if (new Set(v.parts).size !== v.parts.length) e.push(`${p}.parts: a part is named twice`);
      if ((v.parts.includes('camera') || v.camera_as === 'background') && !v.camera) e.push(`${p}.camera: missing (the parts or camera_as name a camera)`);
    } }), null)
  }), {}),
  providers: optional(obj('which service serves each role (src/providers/)', {
    music: optional(oneOf('the music role: music_assistant (library, queue, speakers) or ha (a media_player: now playing only)', ['music_assistant', 'ha']), 'music_assistant'),
    apple_tv: optional(oneOf('the Apple TV: appletv = the pyatv bridge (HA while it is down), ha = Home Assistant only', ['appletv', 'ha']), null),
    lights: optional(oneOf('lights', ['ha']), 'ha'),
    scenes: optional(oneOf('scenes and scripts', ['ha']), 'ha'),
    cameras: optional(oneOf('camera stills', ['ha']), 'ha'),
    doorbell: optional(oneOf('the doorbell (ring event, LCD replies)', ['ha']), 'ha'),
    ir: optional(oneOf('the default provider of an IR device', ['ha', 'neeo_brain']), 'ha')
  }), {}),
  // one room: `room` (and the top-level lights, scenes, music ...); several: `rooms` (Phase 3), not both
  room: optional(obj('the room the remote is in', ROOM_NAME), null),
  rooms: optional(list('the rooms the remote moves between (CH+ / CH- or the Rooms screen), the first one at start', ROOM, { max: 8 }), null),
  home: optional(obj('Home: its rows and keys (Phase 3)', {
    rows: optional(list('Home\'s rows, in order, below the hero (default: every one the config has, tv music library lights cameras rooms heating; at most five, rooms and then heating left out first)',
      either('a row', (v) => typeof v === 'string', oneOf('a row', HOME_ROWS), obj('a row', { row: oneOf('which row', HOME_ROWS), label: optional(str('its name on Home'), null), icon: optional(glyph('its glyph'), null) })), { max: 5 }), null),
    ch: optional(oneOf('CH+ / CH- on Home: tracks (next / previous track, or the TV\'s skip while it is on) or rooms (the next / previous room)', ['tracks', 'rooms']), 'tracks'),
    // 25 Dec (the owner)
    weather: optional(bool('the banner shows the weather now (drawn only: clouds, rain, snow, fog, thunder or wind in the sun\'s corner, no text), from remote.dock_screen.weather, else the first weather.* of Home Assistant'), false)
  }), {}),
  theme: optional(obj('day / night', {
    sun: optional(entity('the sun entity: below the horizon = night', 'sun'), 'sun.sun'),
    night_mode: optional(obj('used while the sun is unknown', { entity: entity('an entity whose state names the house mode'), night: str('its state at night') }), null)
  }), {}),
  music: optional(obj('the music (Music Assistant, or a Home Assistant media_player with providers.music: ha)', {
    player: optional(str('the room\'s Music Assistant player id (also its queue id)'), null),
    entity: optional(entity('providers.music ha: the room\'s media_player in Home Assistant', 'media_player'), null),
    ha_entity: optional(entity('the same speaker in Home Assistant: AirPlay on it means TV sound', 'media_player'), null),
    volume_step: optional(num('volume step of VOL+ / VOL-', { min: 1, max: 20, int: true }), 3),
    rooms: optional(list('players on the Rooms screen, in order', obj('a player', { id: str('Music Assistant player id'), name: str('its name') })), []),
    rooms_from_ma: optional(bool('also list every other available Music Assistant player'), true),
    sonos_ids: optional(bool('name Sonos rooms by their Sonos id (RINCON_...) even when Music Assistant gives the room another player id'), false),
    downstairs: optional(list('the speakers of the Speakers screen and of "pause everything", this room\'s first', str('a Music Assistant player id')), []),
    // 23 Dec (the designer)
    groups: optional(list('speaker groups: a scene step music.group joins its players to the first', obj('a group', {
      name: str('its name', { pattern: /^[\w .'()-]{1,30}$/, hint: 'up to 30 letters, digits, spaces and . \' ( ) - _' }),
      players: list('its Music Assistant players, the leader first', str('a Music Assistant player id'), { min: 2, max: 8 }),
      icon: optional(glyph('its glyph'), null)
    }), { max: 8 }), []),
    library: optional(list('the Library screen\'s tiles, in order', oneOf('a tile', LIB_KINDS), { min: 1, max: 6 }), LIB_KINDS.slice()),
    search: optional(list('what the search\'s All filter asks Music Assistant for (playlists go through Spotify\'s shared client, rate-limited: left out by default)', oneOf('a kind', SEARCH_TYPES), { min: 1, max: 5 }), ['artist', 'album', 'track']),
    now_playing: optional(obj('the Now playing screen', {
      buttons: optional(list('the buttons under the transport, in order', oneOf('a button', NP_BUTTONS), { max: 3 }), NP_BUTTONS.slice()),
      foot: optional(oneOf('the line at the foot: next (the next track), hints (the keys) or none', ['next', 'hints', 'none']), 'next')
    }), {})
  }, { check: (m, p, e) => {
    for (const k of ['library', 'search']) if (new Set(m[k]).size !== m[k].length) e.push(`${p}.${k}: an entry is named twice`);
    if (new Set(m.now_playing.buttons).size !== m.now_playing.buttons.length) e.push(`${p}.now_playing.buttons: a button is named twice`);
    if (new Set(m.groups.map((g) => g.name)).size !== m.groups.length) e.push(`${p}.groups: two groups have the same name`);
  } }), null),
  apple_tv: optional(obj('the Apple TV (optional: without it the TV screen is the TV alone)', {
    name: optional(str('its name on the remote ("Apple TV")'), 'Apple TV'),
    media: entity('its media_player', 'media_player'),
    remote: entity('its remote entity', 'remote'),
    bridge_url: optional(url('the native pyatv bridge (env ATV_BRIDGE_URL wins); none = Home Assistant only'), null),
    favourite_apps: optional(list('apps shown first on the Apps screen, in order', str('an app name')), []),
    last_apps: optional(list('apps sorted behind everything else', str('an app name')), []),
    hidden_apps: optional(list('apps never shown', str('an app name')), []),
    quick_apps: optional(list('the Apple TV screen\'s two app buttons', app, { max: 2 }), []),
    volume_player: optional(str('the Music Assistant player the Apple TV screen\'s volume keys drive; default music.player'), null)
  }), null),
  tv: optional(obj('the TV (on / art / off from a power sensor, or its own entity)', {
    name: optional(str('its name on the remote when there is no Apple TV ("TV")'), 'TV'),
    power_sensor: optional(entity('a power sensor (W) on the TV\'s socket', 'sensor'), null),
    entity: optional(entity('the TV\'s own entity: on / off when there is no power sensor', 'media_player', 'remote', 'switch', 'binary_sensor'), null),
    keys: optional(obj('the TV\'s own remote in Home Assistant: how the remote\'s keys become its commands', {
      style: oneOf('the command names: appletv, samsung (KEY_UP ...), androidtv (DPAD_UP ...) or custom', KEY_STYLES),
      remote: entity('the TV\'s remote entity (remote.send_command)', 'remote'),
      map: optional(dict('per key: a command name, a full action, or { event: name } (custom: every key it uses)', keyCmd('the key\'s command'), { keys: new RegExp(`^(${KEY_NAMES.join('|')})$`), keyHint: `a key (${KEY_NAMES.join(', ')})` }), {})
    }, { check: (k, p, e) => { if (k.style === 'custom' && !Object.keys(k.map ?? {}).length) e.push(`${p}.map: style custom needs a map of keys`); } }), null),
    routes: optional(obj('where each group of the remote\'s TV keys goes', {
      nav: optional(route('arrows, OK, BACK, MENU / Home', ['remote']), null),
      transport: optional(route('play / pause, forward, rewind (CH+ / CH-)', ['remote', 'media_player']), null),
      volume: optional(route('VOL+ / VOL- / MUTE while the TV is on', ['media_player', 'remote']), null),
      power: optional(route('POWER', ['media_player', 'remote', 'switch']), null)
    }), {}),
    on_watts: optional(num('at or above: the TV is on', { min: 0 }), 95),
    art_watts: optional(num('at or above (below on_watts): art mode', { min: 0 }), 25),
    dip_floor: optional(num('while on, a dip that stays at or above this is a dark scene', { min: 0 }), 60),
    dip_hold_ms: optional(num('...for at most this long (ms)', { min: 0, int: true }), 60_000),
    frame_screen: optional(entity('Samsung Frame: Auto / On / Off select for dashboard vs artwork', 'input_select', 'select'), null),
    ha_dash_url: optional(url('ha-dash (Frame painting, Netflix title) (env HA_DASH_URL wins)'), null)
  }, {
    check: (t, p, e) => {
      if (t.art_watts > t.on_watts) e.push(`${p}.art_watts (${t.art_watts}) must not be above on_watts (${t.on_watts})`);
      for (const [g, r] of Object.entries(t.routes ?? {})) {
        if (r === 'tv' && !t.keys) e.push(`${p}.routes.${g}: "tv" needs tv.keys (the TV's remote entity and its key style)`);
        if (r === 'music' && g !== 'volume') e.push(`${p}.routes.${g}: "music" is only for volume`);
        if (/^remote\./.test(r) && g === 'volume') e.push(`${p}.routes.${g}: a remote entity cannot take volume keys; use tv with tv.keys`);
      }
    }
  }), {}),
  lights: optional(LIGHTS, []),
  light_levels: optional(list('the dimming steps (0 = off)', num('a level', { min: 0, max: 100, int: true })), [0, 25, 50, 100]),
  scenes: optional(SCENES, []),
  scene_light: optional(SCENE_LIGHT, null),
  light_pause: optional(obj('pause / resume the house\'s lighting automations (the Lights screen\'s last scene place)', {
    timer: entity('a timer that is active while they are paused', 'timer'),
    pause: entity('the script that pauses them', 'script'),
    resume: entity('the script that resumes them', 'script'),
    name: optional(str('its label'), 'Pause auto'), icon: optional(glyph('its glyph'), 'lbpause')
  }), null),
  all_off: optional(ALL_OFF, []),
  cameras: optional(list('the Cameras screen, in order', obj('a camera', {
    id: entity('the camera', 'camera'), name: str('its label'),
    // 23 Dec (the designer)
    home: optional(bool('named on Home\'s Cameras row'), true),
    live: optional(bool('the live picture (firmware v15) may show it; off: stills only'), true),
    refresh_s: optional(num('a new still every this many seconds while it is on screen (default: 5 on its own screen, 30 in the grid)', { min: 5, max: 600, int: true }), null)
  })), []),
  doorbell: optional(obj('the doorbell', {
    ring: entity('an entity whose state is the time of the last ring', 'event', 'sensor', 'input_datetime'),
    person: optional(entity('a person-detected sensor', 'binary_sensor'), null),
    camera: entity('its camera', 'camera'),
    popup: optional(bool('a ring brings up the doorbell screen (off: the ring is noted on Home\'s Cameras row and sent as the event only)'), true),
    popup_seconds: optional(num('how long the ring popup stays up', { min: 5, int: true }), 60),
    fresh_ms: optional(num('a ring older than this when we hear of it is ignored (ms)', { min: 0, int: true }), 30_000),
    lcd_text: optional(entity('the doorbell LCD\'s custom message', 'text'), null),
    lcd_select: optional(entity('the doorbell LCD\'s preset messages', 'select'), null),
    reply_minutes: optional(num('a quick reply goes back to the message before after this long', { min: 1 }), 5),
    replies: optional(list('quick replies for the LCD', obj('a reply', { label: str('the button\'s label'), text: optional(str('a custom message (30 characters at most)'), undefined), option: optional(str('one of the LCD\'s presets'), undefined) }, {
      check: (r, p, e) => { if (!r.text === !r.option) e.push(`${p}: give either text or option`); }
    })), [])
  }), null),
  house_scenes: optional(list('one-press house scenes', obj('a house scene', {
    key: str('its id'), name: str('its label'), icon: optional(glyph('a glyph name'), null), screen: optional(oneOf('where the remote goes after the press', Object.keys(GO_SCREENS)), null),
    // 23 Dec (the designer): stop = a failed step skips what comes after the next delay step; continue = the rest runs
    on_error: optional(oneOf('when a step fails: continue (the rest runs) or stop (nothing after the next delay runs)', ['continue', 'stop']), null),
    // 23 Dec: event: a name pressed as a Home Assistant device trigger (with no steps, that is all the scene does)
    event: optional(eventName('a Home Assistant device trigger pressed with the scene (NEEO Remote <name> pressed)'), null),
    steps: optional(list('the steps, in order', STEP), [])
  }, { check: (sc, p, e) => { if (!sc.steps?.length && !sc.event && !sc.screen) e.push(`${p}: give steps, an event or a screen`); } })), []),
  // 23 Dec (the owner: "replace the night button with two power buttons, Dashboard and Art Mode"): POWER held (option
  // word `smartkeys`) shows these 1 to 3 buttons above Turn off the remote and Cancel, which always stay. Each runs a
  // house scene (scene: its key) or steps of its own (the house scenes' steps). Left out: Night (house scene `night`).
  power_menu: optional(list('POWER held (option word smartkeys): 1 to 3 buttons above Turn off the remote and Cancel', obj('a button', {
    label: str('its label', { pattern: /^.{1,24}$/, hint: 'a label of at most 24 characters' }), icon: optional(glyph('its glyph (default power)'), null),
    scene: optional(str('a house_scenes key it runs'), null), steps: optional(list('steps of its own, as a house scene\'s', STEP), null)
  }, { check: (b, p, e) => { if ((b.scene == null) === (b.steps == null)) e.push(`${p}: give either scene (a house_scenes key) or steps`); else if (b.steps && !b.steps.length) e.push(`${p}.steps: at least one step`); } }), { min: 1, max: 3 }), null),
  // 23 Dec (the designer, docs/DESIGNER.md): a screen's own hardware keys. Phase 1: Home only. Per key short and / or
  // long, each one press action (pressAction). Keys left out keep what the server always did there.
  keys: optional(obj('the hardware keys of a screen (Home only for now): per key short and long', {
    home: optional(dict('Home\'s keys', obj('a key', { short: optional(pressAction('a short press'), null), long: optional(pressAction('a long press (held)'), null) }),
      { keys: new RegExp(`^(${Object.keys(HW_KEYS).join('|')})$`), keyHint: `a key (${Object.keys(HW_KEYS).join(', ')})` }), {})
  }), {}),
  home_scene_row: optional(HOME_SCENE_ROW, []),
  // 23 Dec: the Heating screen (Home's row `heating`): Home Assistant climate entities, target up / down and their mode
  heating: optional(obj('the Heating screen: Home Assistant climate entities (Home\'s row heating)', {
    zones: optional(list('the zones, in order (left out: every climate entity Home Assistant has, by name)', obj('a zone', {
      id: entity('its climate entity', 'climate'), name: optional(str('its label (default: its name in Home Assistant)'), null)
    })), null),
    step: optional(num('the target\'s step in degrees (default: the entity\'s own target_temp_step, else 0.5)', { min: 0.1, max: 5 }), null),
    modes: optional(list('the modes OK steps through, of those an entity supports (default heat, auto, off)', oneOf('a mode', CLIMATE_MODES)), null)
  }), null),
  // 23 Dec: the remote as a device in Home Assistant (src/hasensors.js): MQTT discovery on the broker of MQTT_HOST /
  // MQTT_PORT; MQTT_HOST is required (no default), the login is MQTT_USERNAME / MQTT_PASSWORD (or Z2M_*), an anonymous broker is allowed
  ha_sensors: optional(obj('the remote as a device in Home Assistant, over MQTT (needs MQTT_HOST in the environment; the login is MQTT_USERNAME / MQTT_PASSWORD, or Z2M_*, and an anonymous broker is allowed)', {
    enabled: optional(bool('publish the remote\'s sensors (only when MQTT_HOST is set in the environment; false turns it off)'), true),
    prefix: optional(str('the topic prefix of its state topics', { pattern: /^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/, hint: 'letters, digits, _ and -, parts split by /' }), 'neeo'),
    discovery_prefix: optional(str('Home Assistant\'s discovery prefix', { pattern: /^[A-Za-z0-9_-]+$/, hint: 'letters, digits, _ and -' }), 'homeassistant')
  }), {}),
  ir: optional(obj('IR: devices whose commands go out through an HA blaster or the stock brain', {
    neeo_brain: optional(obj('the stock NEEO brain\'s REST API (provider neeo_brain; untested)', {
      host: optional(str('its address; default brain.ip'), null),
      port: optional(num('its API port', { min: 1, max: 65535, int: true }), 3000)
    }), {}),
    devices: optional(dict('IR devices by name (lower case): tv, amp ...', obj('an IR device', {
      provider: optional(oneOf('ha or neeo_brain (default providers.ir)', ['ha', 'neeo_brain']), null),
      template: optional(oneOf(`its usual keys: ${IR_TEMPLATES.join(', ')}`, IR_TEMPLATES), null),
      target: optional(entity('ha: the blaster\'s remote entity', 'remote'), null),
      device: optional(str('ha: the device name its codes were learned under; neeo_brain: the brain\'s device (name or key)'), null),
      room: optional(str('neeo_brain: the brain\'s room (name or key)'), null),
      commands: optional(dict('per command: its name on the blaster / brain, or a full action', command('the command'), { keys: /^[a-z0-9_]+$/, keyHint: 'a command name in lower case' }), {})
    }), { keys: /^[a-z0-9_]+$/, keyHint: 'a device name in lower case (letters, digits, _)' }), {})
  }), {})
});

/** The schema as plain data, for the admin page's forms (Phase 4): each node's kind, doc, default and what it allows.
 *  The checks themselves stay here; the page sends the whole config back and validate() decides. */
export function describeSchema(node = SCHEMA) {
  const d = { kind: node.kind ?? 'any', doc: node.doc };
  if (node.optional) { d.optional = true; if (node.def !== undefined && node.def !== null && typeof node.def !== 'object') d.def = node.def; }
  if (node.hint) d.hint = node.hint;
  if (node.domains?.length) d.domains = node.domains;
  if (node.values) d.values = node.values;
  if (node.kind === 'num') Object.assign(d, { min: Number.isFinite(node.min) ? node.min : null, max: Number.isFinite(node.max) ? node.max : null, int: !!node.int });
  if (node.kind === 'list') { d.of = describeSchema(node.of); if (node.max != null) d.max = node.max; }
  if (node.kind === 'dict') { d.of = describeSchema(node.of); if (node.keyHint) d.keyHint = node.keyHint; }
  if (node.kind === 'obj') d.fields = Object.fromEntries(Object.entries(node.fields).map(([k, v]) => [k, describeSchema(v)]));
  if (node.kind === 'either') { d.a = describeSchema(node.a); d.b = describeSchema(node.b); }
  return d;
}

/** Check a parsed config; returns it with defaults filled, or throws a ConfigError listing every problem. */
export function validate(raw, file) {
  const errs = [];
  const out = run(SCHEMA, raw, '', errs);
  if (out && !errs.length) {
    // IR devices: what each provider needs, and routes / scene steps that name one
    const devs = out.ir?.devices ?? {};
    for (const [name, d] of Object.entries(devs)) {
      const prov = d.provider ?? out.providers.ir;
      const strings = d.template || Object.values(d.commands).some((c) => typeof c === 'string');
      if (prov === 'ha' && strings && !d.target) errs.push(`ir.devices.${name}.target: missing (the blaster's remote entity, for its named commands)`);
      if (prov === 'neeo_brain' && strings && !(d.room && d.device)) errs.push(`ir.devices.${name}: provider neeo_brain needs room and device for its named commands`);
      if (prov === 'neeo_brain' && !out.ir.neeo_brain.host && !out.brain.ip) errs.push(`ir.neeo_brain.host: missing (or brain.ip): where the brain is`);
    }
    // Phase 3: the parts a house may leave out (apple_tv, music, the TV, the doorbell ...), and what needs them
    const atv = !!out.apple_tv, tvKeys = !!out.tv.keys, ma = !!out.music && out.providers.music === 'music_assistant';
    const hasTv = atv || !!(out.tv.power_sensor || out.tv.entity || tvKeys);
    // where each key group goes when the config does not say: as the server always did with an Apple TV, else the TV's
    // own remote (tv.keys), else nowhere; POWER without either: the TV's own entity when it can be switched
    const R = out.tv.routes, own = out.tv.entity && !/^binary_sensor\./.test(out.tv.entity) ? out.tv.entity : null;
    R.nav ??= atv ? 'apple_tv' : tvKeys ? 'tv' : 'none';
    R.transport ??= atv ? 'apple_tv' : tvKeys ? 'tv' : 'none';
    R.volume ??= out.music ? 'music' : tvKeys ? 'tv' : 'none';
    R.power ??= atv ? 'apple_tv' : tvKeys ? 'tv' : own ?? 'none';
    for (const [g, r] of Object.entries(R)) {
      if (r.startsWith('ir:') && !devs[r.slice(3)]) errs.push(`tv.routes.${g}: no IR device ${show(r.slice(3))} in ir.devices`);
      if (r === 'apple_tv' && !atv) errs.push(`tv.routes.${g}: "apple_tv" needs an apple_tv section (this house has none: tv, none, ir:<device> or an entity)`);
      if (r === 'music' && !out.music) errs.push(`tv.routes.${g}: "music" needs a music section`);
    }
    // the rooms: `room` (one) or `rooms` (several); every room gets its own lights, scenes, All off, scene row and
    // speaker, or the top-level ones
    if (out.room && out.rooms) errs.push('rooms: give either room (one room) or rooms (several), not both');
    if (!out.room && !out.rooms) errs.push('room: missing (the room the remote is in: { name }), or rooms: a list of them');
    if (out.rooms && !out.rooms.length) errs.push('rooms: at least one room');
    const many = !!out.rooms;
    const rooms = (out.rooms ?? (out.room ? [out.room] : [])).map((r) => ({
      name: r.name, name_lower: r.name_lower ?? null, lights_group: r.lights_group,
      music: { player: r.music?.player ?? out.music?.player ?? null, entity: r.music?.entity ?? out.music?.entity ?? null },
      lights: r.lights ?? out.lights, scenes: r.scenes ?? out.scenes, scene_light: r.scene_light ?? out.scene_light,
      all_off: r.all_off ?? out.all_off, home_scene_row: r.home_scene_row ?? out.home_scene_row
    }));
    const at = (i, f) => (many ? `rooms[${i}].${f}` : f);
    const names = rooms.map((r) => r.name);
    names.forEach((n, i) => { if (names.indexOf(n) !== i) errs.push(`rooms[${i}].name: ${show(n)} is the name of another room`); });
    if (out.music) {
      if (out.providers.music === 'ha') {
        rooms.forEach((r, i) => { if (!r.music.entity) errs.push(`${at(i, 'music.entity')}: missing (providers.music ha: the room's media_player)`); });
        if (out.music.player || out.rooms?.some((r) => r.music?.player)) errs.push('music.player: a Music Assistant id; with providers.music ha give music.entity (a media_player)');
        for (const f of ['rooms', 'downstairs']) if (out.music[f].length) errs.push(`music.${f}: the Speakers screen needs Music Assistant (providers.music ha has none)`);
      } else {
        rooms.forEach((r, i) => { if (!r.music.player) errs.push(`${at(i, 'music.player')}: missing (the room's Music Assistant player id)`); });
        if (out.music.entity || out.rooms?.some((r) => r.music?.entity)) errs.push('music.entity: for providers.music ha; Music Assistant names its player in music.player');
      }
    } else if (out.rooms?.some((r) => r.music)) errs.push('music: missing (a room names a speaker; the music section says how music is played)');
    // house scenes: each step needs what it acts on
    const steps = { 'atv.app': [atv, 'an apple_tv section'], 'music.resume': [ma, 'Music Assistant (providers.music music_assistant)'], 'music.pause.all': [!!out.music, 'a music section'], 'music.play': [ma, 'Music Assistant (providers.music music_assistant)'], 'music.group': [ma, 'Music Assistant (providers.music music_assistant)'], tv: [hasTv, 'a TV (apple_tv, or tv with power_sensor, entity or keys)'] };
    const stepsNeed = (list, at) => list.forEach((st, j) => {
      if (st.do === 'ir' && !devs[st.device]) errs.push(`${at}[${j}].device: ${show(st.device)} is not in ir.devices`);
      if (st.do === 'ir' && !st.command) errs.push(`${at}[${j}].command: missing (the IR device's command, e.g. power_on)`);
      if (st.do === 'music.group' && ma && !out.music.groups.some((g) => g.name === st.name)) errs.push(`${at}[${j}].name: ${show(st.name)} is not in music.groups`);
      if (steps[st.do] && !steps[st.do][0]) errs.push(`${at}[${j}]: "${st.do}" needs ${steps[st.do][1]}`);
    });
    (out.house_scenes ?? []).forEach((sc, i) => {
      if (['atv', 'np', 'home'].includes(sc.screen) && !{ atv: hasTv, np: !!out.music, home: true }[sc.screen]) errs.push(`house_scenes[${i}].screen: ${show(sc.screen)} is a screen this house does not have`);
      stepsNeed(sc.steps, `house_scenes[${i}].steps`);
    });
    // POWER held: a button's scene must exist; its own steps need what they act on, as a scene's
    (out.power_menu ?? []).forEach((b, i) => {
      if (b.scene != null && !(out.house_scenes ?? []).some((s) => s.key === b.scene)) errs.push(`power_menu[${i}].scene: ${show(b.scene)} is not a house_scenes key (${(out.house_scenes ?? []).map((s) => s.key).join(', ') || 'there are none'})`);
      if (b.steps) stepsNeed(b.steps, `power_menu[${i}].steps`);
    });
    // 23 Dec (the designer): the screens a house scene or a key opens must be this house's; a key's scene must exist;
    // a key's short / long only where Home leaves that press free (HW_KEYS)
    const screenHas = { home: true, np: !!out.music, atv: hasTv, apps: atv, lib: ma, queue: ma, rooms: ma, lights: rooms.some((r) => r.lights.length), cams: out.cameras.length > 0, door: !!out.doorbell, house: rooms.length > 1, heat: !!out.heating };
    (out.house_scenes ?? []).forEach((sc, i) => { if (sc.screen && sc.screen !== 'atv' && sc.screen !== 'np' && !screenHas[sc.screen]) errs.push(`house_scenes[${i}].screen: ${show(sc.screen)} is a screen this house does not have`); });
    for (const [k, v] of Object.entries(out.keys.home ?? {})) for (const press of ['short', 'long']) {
      const a = v[press];
      if (!a) continue;
      if (!HW_KEYS[k].includes(press[0])) errs.push(`keys.home.${k}.${press}: Home keeps the ${press} press of ${k} (${press === 'short' ? 'it moves the focus' : 'it is the power-off question'})`);
      if (a.screen && !screenHas[a.screen]) errs.push(`keys.home.${k}.${press}.screen: ${show(a.screen)} is a screen this house does not have`);
      if (a.scene && !(out.house_scenes ?? []).some((s) => s.key === a.scene)) errs.push(`keys.home.${k}.${press}.scene: ${show(a.scene)} is not a house_scenes key`);
    }
    rooms.forEach((r, ri) => {
      const known = new Set([...(out.house_scenes ?? []).map((s) => s.key), ...r.scenes.map((s) => s.id)]);
      const own = many && out.rooms[ri].home_scene_row ? `rooms[${ri}].home_scene_row` : 'home_scene_row';
      r.home_scene_row.forEach((k, i) => { if (!known.has(k)) errs.push(`${own}[${i}]: ${show(k)} is neither a house_scenes key nor a scenes id${many ? ` of ${r.name}` : ''}`); });
    });
    // Home's rows: as listed, or every one this house has, in the usual order (at most five fit)
    const has = { tv: hasTv, music: !!out.music, library: ma, lights: rooms.some((r) => r.lights.length), cameras: out.cameras.length > 0, rooms: rooms.length > 1, heating: !!out.heating };
    const need = { tv: 'a TV (apple_tv, or tv with power_sensor, entity or keys)', music: 'a music section', library: 'Music Assistant (providers.music music_assistant): the library is its', lights: 'lights', cameras: 'cameras', rooms: 'two rooms or more (rooms)', heating: 'a heating section' };
    let rows = (out.home.rows ?? HOME_ROWS.filter((k) => has[k])).map((x) => (typeof x === 'string' ? { row: x, label: null, icon: null } : x));
    // at most five fit: rooms, then heating (23 Dec) are left out of the default first
    if (!out.home.rows) for (const k of ['rooms', 'heating']) if (rows.length > 5) rows = rows.filter((x) => x.row !== k);
    if (out.home.rows) rows.forEach((x, i) => {
      if (!has[x.row]) errs.push(`home.rows[${i}]: ${show(x.row)} needs ${need[x.row]}`);
      if (rows.findIndex((y) => y.row === x.row) !== i) errs.push(`home.rows[${i}]: ${show(x.row)} is listed twice`);
    });
    if (out.home.ch === 'rooms' && rooms.length < 2) errs.push('home.ch: "rooms" needs two rooms or more (rooms)');
    const zones = out.heating?.zones ?? [];
    zones.forEach((z, i) => { if (zones.findIndex((y) => y.id === z.id) !== i) errs.push(`heating.zones[${i}].id: ${show(z.id)} is listed twice`); });
    out.home.rows = rows;
    out.rooms = rooms;
    out.room = rooms[0] ? { name: rooms[0].name, name_lower: rooms[0].name_lower, lights_group: rooms[0].lights_group } : null;
  }
  if (errs.length) throw new ConfigError(errs, file);
  return out;
}

/** Parse config text (YAML, which also reads JSON). */
export const parseConfig = (text) => parseYaml(text);

/** Which file: NEEO_CONFIG, else data/config.yaml, else data/config.json. */
export function configPath() {
  if (process.env.NEEO_CONFIG) return process.env.NEEO_CONFIG;
  const y = fileURLToPath(new URL('../data/config.yaml', import.meta.url));
  if (existsSync(y)) return y;
  const j = fileURLToPath(new URL('../data/config.json', import.meta.url));
  return existsSync(j) ? j : y;
}

/** Round 2, item 21: a missing config is not a restart loop: the server starts with this one-room config (written to the
 *  config file when it can be, so the setup page has a file to edit) and the Status page says so. */
export const MINIMAL_CONFIG = '# Started without a config: this is the smallest one that works. Edit it on the setup page (Config or Designer).\nroom: { name: Lounge }\n';
export function loadSettings(file = configPath()) {
  let text;
  try { text = readFileSync(file, 'utf8'); }
  catch (e) {
    if (e.code === 'ENOENT' && /\.ya?ml$/.test(file)) {
      console.error(`[neeo] no config at ${file}: starting with a minimal one (room Lounge); change it on the setup page`);
      try { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, MINIMAL_CONFIG, { mode: 0o600, flag: 'wx' }); } catch { /* not writable: the data folder check at start says who needs access */ }
      return validate(parseConfig(MINIMAL_CONFIG), file);
    }
    throw new Error(`no config at ${file} (${e.code ?? e.message}): copy config.example.yaml to data/config.yaml and fill it in`); }
  let raw;
  try { raw = file.endsWith('.json') ? JSON.parse(text) : parseConfig(text); }
  catch (e) { throw new Error(`${file}: not valid ${file.endsWith('.json') ? 'JSON' : 'YAML'}: ${e.message}`); }
  return validate(raw ?? {}, file);
}

export const settings = loadSettings();
