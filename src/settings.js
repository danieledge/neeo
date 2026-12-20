// The house's own settings: data/config.yaml (git-ignored), read once at start, checked against SCHEMA, defaults filled.
// config.js turns it into the constants the rest of the code imports (MUSIC, APPLE_TV, LIGHTS ...). The documented
// example is config.example.yaml in the repo root. Secrets never go in this file: HA_TOKEN, MA_TOKEN and the like stay
// in the environment.
//
// Where it is read from: NEEO_CONFIG (a path), else data/config.yaml, else data/config.json (the same, as JSON).
// A missing file or a bad value stops the server with a message that names the field.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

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
});
/** A Home Assistant entity id, optionally of the given domains. */
const entity = (doc, ...domains) => str(doc, {
  pattern: domains.length ? new RegExp(`^(${domains.join('|')})\\.[a-z0-9_]+$`) : /^[a-z_]+\.[a-z0-9_]+$/,
  hint: domains.length ? `an entity id of ${domains.map((d) => `${d}.`).join(' / ')}` : 'an entity id (domain.object_id)'
});
const url = (doc) => str(doc, { pattern: /^https?:\/\/[^\s/]+(\/\S*)?$/, hint: 'an http(s) URL' });
const num = (doc, { min = -Infinity, max = Infinity, int = false } = {}) => field(doc, (v, p, e) => {
  if (typeof v !== 'number' || !Number.isFinite(v) || (int && !Number.isInteger(v)) || v < min || v > max) e.push(`${where(p)}: expected ${int ? 'a whole number' : 'a number'}${min > -Infinity ? ` from ${min}` : ''}${max < Infinity ? ` to ${max}` : ''}, got ${show(v)}`);
  return v;
});
const bool = (doc) => field(doc, (v, p, e) => { if (typeof v !== 'boolean') e.push(`${where(p)}: expected true or false, got ${show(v)}`); return v; });
const list = (doc, of, { max } = {}) => field(doc, (v, p, e) => {
  if (!Array.isArray(v)) { e.push(`${where(p)}: expected a list, got ${show(v)}`); return v; }
  if (max != null && v.length > max) e.push(`${where(p)}: at most ${max} entries, got ${v.length}`);
  return v.map((x, i) => run(of, x, `${p}[${i}]`, e));
});
const obj = (doc, fields, { open = false, check } = {}) => field(doc, (v, p, e) => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) { e.push(`${where(p)}: expected a mapping (key: value), got ${show(v)}`); return v; }
  const out = {};
  for (const k of Object.keys(v)) if (!(k in fields) && !open) e.push(`${p ? `${p}.` : ''}${k}: unknown key (known: ${Object.keys(fields).join(', ')})`);
  if (open) Object.assign(out, v);
  for (const [k, node] of Object.entries(fields)) { const r = run(node, v[k], p ? `${p}.${k}` : k, e); if (r !== undefined) out[k] = r; }
  check?.(out, p, e);
  return out;
});
const any = (doc) => field(doc, (v) => v);
const oneOf = (doc, values) => field(doc, (v, p, e) => { if (!values.includes(v)) e.push(`${where(p)}: ${show(v)} is not one of ${values.join(', ')}`); return v; });
/** A mapping whose keys are names the user picks (IR devices, key overrides), each value checked by `of`. */
const dict = (doc, of, { keys, keyHint } = {}) => field(doc, (v, p, e) => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) { e.push(`${where(p)}: expected a mapping (key: value), got ${show(v)}`); return v; }
  const out = {};
  for (const [k, x] of Object.entries(v)) {
    if (keys && !keys.test(k)) e.push(`${p ? `${p}.` : ''}${k}: not ${keyHint ?? `a key in the form ${keys}`}`);
    out[k] = run(of, x, p ? `${p}.${k}` : k, e);
  }
  return out;
});
/** A value that is either of two kinds, told apart by `pick(v)` (true = the first). */
const either = (doc, pick, a, b) => field(doc, (v, p, e) => run(pick(v) ? a : b, v, p, e));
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
const STEP_DOS = ['lights', 'lights.off', 'ha', 'tv', 'atv.app', 'music.resume', 'music.pause.all', 'ir'];
// Phase 2: roles and providers (src/providers/). The remote's keys, by name (providers/keys.js has the same list).
const KEY_NAMES = ['up', 'down', 'left', 'right', 'ok', 'back', 'home', 'menu', 'cc', 'apps', 'info', 'guide', 'ch_up', 'ch_down',
  'play_pause', 'play', 'pause', 'fwd', 'rew', 'next', 'previous', 'vol_up', 'vol_down', 'mute', 'power', 'power_on', 'power_off'];
const KEY_STYLES = ['appletv', 'samsung', 'androidtv', 'custom'];
const IR_TEMPLATES = ['tv', 'amp', 'soundbar', 'projector'];
const SERVICE = /^[a-z_]+\.[a-z0-9_]+$/;
/** An HA target: an entity id, a list of them, or { entity_id / device_id / area_id }. */
const target = (doc) => field(doc, (v, p, e) => {
  const ok = (x) => typeof x === 'string' && /^[a-z_]+\.[a-z0-9_]+$/.test(x);
  if (typeof v === 'string' ? ok(v) : Array.isArray(v) ? v.length && v.every(ok) : v && typeof v === 'object' && Object.keys(v).length && Object.keys(v).every((k) => ['entity_id', 'device_id', 'area_id', 'label_id'].includes(k))) return v;
  e.push(`${where(p)}: expected an entity id, a list of them, or { entity_id / device_id / area_id }, got ${show(v)}`);
  return v;
});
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
    ip: optional(str('the remote\'s IP, for the Firmware screen\'s Wi-Fi ping before it has fetched firmware'), null)
  }), {}),
  providers: optional(obj('which service serves each role (src/providers/)', {
    music: optional(oneOf('the music role', ['music_assistant']), 'music_assistant'),
    apple_tv: optional(oneOf('the Apple TV: appletv = the pyatv bridge (HA while it is down), ha = Home Assistant only', ['appletv', 'ha']), null),
    lights: optional(oneOf('lights', ['ha']), 'ha'),
    scenes: optional(oneOf('scenes and scripts', ['ha']), 'ha'),
    cameras: optional(oneOf('camera stills', ['ha']), 'ha'),
    doorbell: optional(oneOf('the doorbell (ring event, LCD replies)', ['ha']), 'ha'),
    ir: optional(oneOf('the default provider of an IR device', ['ha', 'neeo_brain']), 'ha')
  }), {}),
  room: obj('the room the remote is in', {
    name: str('its name as a title ("Living Room")'),
    name_lower: optional(str('its name inside a sentence ("the living room"); default: name in lower case'), null),
    lights_group: optional(str('what "All off" switches, inside a sentence ("downstairs" lights off)'), 'all the')
  }),
  theme: optional(obj('day / night', {
    sun: optional(entity('the sun entity: below the horizon = night', 'sun'), 'sun.sun'),
    night_mode: optional(obj('used while the sun is unknown', { entity: entity('an entity whose state names the house mode'), night: str('its state at night') }), null)
  }), {}),
  music: obj('Music Assistant', {
    player: str('the room\'s Music Assistant player id (also its queue id)'),
    ha_entity: optional(entity('the same speaker in Home Assistant: AirPlay on it means TV sound', 'media_player'), null),
    volume_step: optional(num('volume step of VOL+ / VOL-', { min: 1, max: 20, int: true }), 3),
    rooms: optional(list('players on the Rooms screen, in order', obj('a player', { id: str('Music Assistant player id'), name: str('its name') })), []),
    rooms_from_ma: optional(bool('also list every other available Music Assistant player'), true),
    downstairs: optional(list('the speakers of the Speakers screen and of "pause everything", this room\'s first', str('a Music Assistant player id')), [])
  }),
  apple_tv: obj('the Apple TV', {
    media: entity('its media_player', 'media_player'),
    remote: entity('its remote entity', 'remote'),
    bridge_url: optional(url('the native pyatv bridge (env ATV_BRIDGE_URL wins); none = Home Assistant only'), null),
    favourite_apps: optional(list('apps shown first on the Apps screen, in order', str('an app name')), []),
    last_apps: optional(list('apps sorted behind everything else', str('an app name')), []),
    hidden_apps: optional(list('apps never shown', str('an app name')), []),
    quick_apps: optional(list('the Apple TV screen\'s two app buttons', app, { max: 2 }), []),
    volume_player: optional(str('the Music Assistant player the Apple TV screen\'s volume keys drive; default music.player'), null)
  }),
  tv: obj('the TV (on / art / off from a power sensor, or its own entity)', {
    power_sensor: optional(entity('a power sensor (W) on the TV\'s socket', 'sensor'), null),
    entity: optional(entity('the TV\'s own entity: on / off when there is no power sensor', 'media_player', 'remote', 'switch', 'binary_sensor'), null),
    keys: optional(obj('the TV\'s own remote in Home Assistant: how the remote\'s keys become its commands', {
      style: oneOf('the command names: appletv, samsung (KEY_UP ...), androidtv (DPAD_UP ...) or custom', KEY_STYLES),
      remote: entity('the TV\'s remote entity (remote.send_command)', 'remote'),
      map: optional(dict('per key: a command name or a full action (custom: every key it uses)', command('the key\'s command'), { keys: new RegExp(`^(${KEY_NAMES.join('|')})$`), keyHint: `a key (${KEY_NAMES.join(', ')})` }), {})
    }, { check: (k, p, e) => { if (k.style === 'custom' && !Object.keys(k.map ?? {}).length) e.push(`${p}.map: style custom needs a map of keys`); } }), null),
    routes: optional(obj('where each group of the remote\'s TV keys goes', {
      nav: optional(route('arrows, OK, BACK, MENU / Home', ['remote']), 'apple_tv'),
      transport: optional(route('play / pause, forward, rewind (CH+ / CH-)', ['remote', 'media_player']), 'apple_tv'),
      volume: optional(route('VOL+ / VOL- / MUTE while the TV is on', ['media_player', 'remote']), 'music'),
      power: optional(route('POWER', ['media_player', 'remote', 'switch']), 'apple_tv')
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
  }),
  lights: optional(list('the Lights screen\'s rows, in order', obj('a light', {
    id: entity('the light', 'light'), name: str('its label'), on_off: optional(bool('on / off only (no dimming)'), false)
  })), []),
  light_levels: optional(list('the dimming steps (0 = off)', num('a level', { min: 0, max: 100, int: true })), [0, 25, 50, 100]),
  scenes: optional(list('lighting scenes on the Lights screen', obj('a scene', { id: entity('the scene', 'scene'), name: str('its label'), icon: optional(str('a glyph name (tools/fw/glyphs.mjs)'), null) })), []),
  scene_light: optional(entity('a scene counts as on only while this light is on', 'light'), null),
  light_pause: obj('pause / resume the house\'s lighting automations (the Lights screen\'s third scene place)', {
    timer: entity('a timer that is active while they are paused', 'timer'),
    pause: entity('the script that pauses them', 'script'),
    resume: entity('the script that resumes them', 'script'),
    name: optional(str('its label'), 'Pause auto'), icon: optional(str('its glyph'), 'lbpause')
  }),
  all_off: optional(list('lights "All off" switches off (only those that are on)', entity('a light', 'light')), []),
  cameras: optional(list('the Cameras screen, in order', obj('a camera', { id: entity('the camera', 'camera'), name: str('its label') })), []),
  doorbell: obj('the doorbell', {
    ring: entity('an entity whose state is the time of the last ring', 'event', 'sensor', 'input_datetime'),
    person: optional(entity('a person-detected sensor', 'binary_sensor'), null),
    camera: entity('its camera', 'camera'),
    popup_seconds: optional(num('how long the ring popup stays up', { min: 5, int: true }), 60),
    fresh_ms: optional(num('a ring older than this when we hear of it is ignored (ms)', { min: 0, int: true }), 30_000),
    lcd_text: optional(entity('the doorbell LCD\'s custom message', 'text'), null),
    lcd_select: optional(entity('the doorbell LCD\'s preset messages', 'select'), null),
    reply_minutes: optional(num('a quick reply goes back to the message before after this long', { min: 1 }), 5),
    replies: optional(list('quick replies for the LCD', obj('a reply', { label: str('the button\'s label'), text: optional(str('a custom message (30 characters at most)'), undefined), option: optional(str('one of the LCD\'s presets'), undefined) }, {
      check: (r, p, e) => { if (!r.text === !r.option) e.push(`${p}: give either text or option`); }
    })), [])
  }),
  house_scenes: optional(list('one-press house scenes', obj('a house scene', {
    key: str('its id'), name: str('its label'), icon: optional(str('a glyph name'), null), screen: optional(str('where the remote goes after the press (atv, np, home)'), null),
    steps: list('the steps, in order', obj('a step', { do: str(`one of ${STEP_DOS.join(', ')}`) }, {
      open: true, check: (s, p, e) => { if (s.do && !STEP_DOS.includes(s.do)) e.push(`${p}.do: ${show(s.do)} is not one of ${STEP_DOS.join(', ')}`); }
    }))
  })), []),
  home_scene_row: optional(list('Home\'s scene row: house scene keys or lighting scene ids', str('a key or scene id'), { max: 4 }), []),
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
    for (const [g, r] of Object.entries(out.tv.routes)) if (r.startsWith('ir:') && !devs[r.slice(3)]) errs.push(`tv.routes.${g}: no IR device ${show(r.slice(3))} in ir.devices`);
    (out.house_scenes ?? []).forEach((sc, i) => sc.steps.forEach((st, j) => {
      if (st.do === 'ir' && !devs[st.device]) errs.push(`house_scenes[${i}].steps[${j}].device: ${show(st.device)} is not in ir.devices`);
      if (st.do === 'ir' && !st.command) errs.push(`house_scenes[${i}].steps[${j}].command: missing (the IR device's command, e.g. power_on)`);
    }));
    const known = new Set([...(out.house_scenes ?? []).map((s) => s.key), ...(out.scenes ?? []).map((s) => s.id)]);
    out.home_scene_row?.forEach((k, i) => { if (!known.has(k)) errs.push(`home_scene_row[${i}]: ${show(k)} is neither a house_scenes key nor a scenes id`); });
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

export function loadSettings(file = configPath()) {
  let text;
  try { text = readFileSync(file, 'utf8'); }
  catch (e) { throw new Error(`no config at ${file} (${e.code ?? e.message}): copy config.example.yaml to data/config.yaml and fill it in`); }
  let raw;
  try { raw = file.endsWith('.json') ? JSON.parse(text) : parseConfig(text); }
  catch (e) { throw new Error(`${file}: not valid ${file.endsWith('.json') ? 'JSON' : 'YAML'}: ${e.message}`); }
  return validate(raw ?? {}, file);
}

export const settings = loadSettings();
