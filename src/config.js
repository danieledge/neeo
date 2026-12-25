// The constants the code imports. Everything about the house comes from data/config.yaml (src/settings.js reads and
// checks it; config.example.yaml documents every field). What stays here are facts of the remote and its firmware,
// and general behaviour that is the same in every house.
import { networkInterfaces } from 'node:os';
import { settings as S } from './settings.js';

export const SCREEN = { w: 480, h: 800, header: 40 }; // 3" 480x800 291 ppi (NEEO datasheet); header height to confirm from the real gui_xml

/** Drop the keys whose value is null or undefined (optional fields left out keep the shape the code always had). */
const compact = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null));

// Phase 3: one room or several (`rooms`). The exports below that belong to a room (ROOM, MUSIC's speaker, LIGHTS,
// SCENES, SCENE_LIGHT, ALL_OFF, HOME_SCENE_ROW) are the room the remote is on now: useRoom() changes them in place, so
// every module that imported them sees the new room. The first room is the one at start. The TV, the Apple TV, the
// cameras and the doorbell belong to the house (the first room's TV), not to a room.
const SR = S.rooms;
const roomName = (r) => ({ name: r.name, nameLower: r.name_lower ?? r.name.toLowerCase(), lightsGroup: r.lights_group });
/** Every room: { name, nameLower, lightsGroup }, in order. */
export const ROOMS = SR.map(roomName);
/** The room the remote is in: its name as a title, inside a sentence, and the group "All off" switches. */
export const ROOM = { ...ROOMS[0] };
/** First letter upper case ("living room" -> "Living room"). */
export const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** What this house has (Phase 3: the screens and Home's rows follow it). */
export const HAS = {
  appleTv: !!S.apple_tv,
  tv: !!S.apple_tv || !!(S.tv.power_sensor || S.tv.entity || S.tv.keys), // a TV screen: the Apple TV, or the TV alone
  music: !!S.music,
  ma: !!S.music && S.providers.music === 'music_assistant', // the library, queue and speakers are Music Assistant's
  cameras: S.cameras.length > 0,
  doorbell: !!S.doorbell,
  lightPause: !!S.light_pause,
  rooms: SR.length > 1,
  heating: !!S.heating // 23 Dec: the Heating screen (a heating section, even an empty one: heating: {})
};
/** Home's rows in order ({ row, label, icon }; tv music library lights cameras rooms) and what CH+ / CH- do there. */
export const HOME = { rows: S.home.rows, ch: S.home.ch, weather: S.home.weather === true, weatherEntity: S.remote?.dock_screen?.weather ?? null };

const speaker = (r) => (S.providers.music === 'ha' ? r.music.entity : r.music.player);
export const MUSIC = {
  provider: S.music ? S.providers.music : null, // music_assistant | ha | null (no music)
  // the room's speaker: its Music Assistant player (also its queue id), or with provider ha its media_player
  player: S.music ? speaker(SR[0]) : null,
  name: ROOM.name,
  volumeStep: S.music?.volume_step ?? 3,
  rooms: S.music?.rooms ?? [], // the Rooms screen, in this order; unknown/unavailable ones are skipped
  roomsFromMa: S.providers.music === 'music_assistant' && (S.music?.rooms_from_ma ?? false), // also list every other available MA speaker after these
  downstairs: S.music?.downstairs ?? [], // the Speakers screen and "pause everything", the room's own first
  haEntity: S.music?.ha_entity ?? null, // the same speaker in HA (AirPlay with the TV on = TV sound), or null
  sonosIds: S.providers.music === 'music_assistant' && (S.music?.sonos_ids ?? false), // src/ma.js "Sonos ids"
  // 23 Dec (the designer): the Library's tiles, the search's All filter, speaker groups, the Now playing screen
  library: S.music?.library ?? ['recent', 'favourites', 'playlists', 'albums', 'artists', 'radios'],
  search: S.music?.search ?? ['artist', 'album', 'track'],
  groups: S.music?.groups ?? [],
  npButtons: S.music?.now_playing?.buttons ?? ['queue', 'library', 'speakers'],
  npFoot: S.music?.now_playing?.foot ?? 'next'
};

const A = S.apple_tv;
export const APPLE_TV = {
  name: A?.name ?? 'Apple TV',
  media: A?.media ?? null,
  remote: A?.remote ?? null,
  favouriteApps: A?.favourite_apps ?? [], // shown first on the Apps screen, in this order (names as in source_list)
  lastApps: A?.last_apps ?? [], // sorted behind everything else
  hiddenApps: A?.hidden_apps ?? [],
  // The Apple TV screen's own app buttons: launched as from the Apps screen (controller `atv.app:<bundle id>`).
  // key = the action id's last part (zza.app.<key>).
  quickApps: A?.quick_apps ?? [],
  volumePlayer: A?.volume_player ?? null, // the Apple TV screen's volume keys drive this MA player (null: the room's speaker, MUSIC.player)
  // Phase 2: provider `appletv` (the bridge, HA while it is down) or `ha` (Home Assistant only: the bridge is never
  // contacted, even with ATV_BRIDGE_URL set). Default: appletv when there is a bridge address, else ha. Phase 3: none
  // without an apple_tv section (the bridge is then never contacted either).
  provider: !A ? 'none' : S.providers.apple_tv ?? (process.env.ATV_BRIDGE_URL ?? A.bridge_url ? 'appletv' : 'ha'),
  bridgeUrl: !A || S.providers.apple_tv === 'ha' ? '' : (process.env.ATV_BRIDGE_URL ?? A.bridge_url ?? '').replace(/\/$/, '') // '' = HA only
};

// A TV's own entities can't say whether anyone is watching (a Frame reads "on" while showing art, and HA's Apple TV
// state and the native bridge both go stale), so a power sensor on the TV's socket decides: three bands, off / art / on.
// Turning the TV on or off = waking or sleeping the Apple TV: HDMI-CEC switches the TV with it.
export const TV = {
  name: S.tv.name, // the TV's name on the remote when there is no Apple TV
  watts: S.tv.power_sensor ?? undefined, // none: on / off from `entity`, else from the Apple TV
  entity: S.tv.entity ?? undefined, // the TV's own entity (media_player / remote / switch): on / off without a power sensor
  onWatts: S.tv.on_watts, // at or above: the TV is on
  artWatts: S.tv.art_watts, // at or above (and below onWatts): art mode
  dipFloor: S.tv.dip_floor, // while on: a dip that stays at or above this is a dark scene, not art
  dipHoldMs: S.tv.dip_hold_ms, // ...for at most this long
  frameScreen: S.tv.frame_screen ?? undefined, // Auto / On / Off: dashboard vs artwork (optional)
  haDash: (process.env.HA_DASH_URL ?? S.tv.ha_dash_url ?? '').replace(/\/$/, '') // /api/frame, /api/netflix/now-playing; '' = none
};

// Phase 2 (src/providers/): which service serves each role, the TV's own remote and its key style, and where each
// group of the remote's TV keys goes (apple_tv, tv, music, none, ir:<device> or an entity). Defaults = before Phase 2:
// arrows, transport and power to the Apple TV, volume to the Music Assistant speaker (apple_tv.volume_player).
export const PROVIDERS = { ...S.providers, apple_tv: APPLE_TV.provider };
export const TV_KEYS = S.tv.keys ? { style: S.tv.keys.style, remote: S.tv.keys.remote, map: S.tv.keys.map ?? {} } : null;
export const TV_ROUTES = S.tv.routes;
// IR devices (ir.devices) and the stock brain for provider neeo_brain (its address: ir.neeo_brain.host, else brain.ip).
export const IR = {
  devices: S.ir.devices,
  provider: S.providers.ir,
  brain: { host: S.ir.neeo_brain.host || process.env.NEEO_BRAIN_IP || S.brain.ip || '', port: S.ir.neeo_brain.port }
};

// Apps that never push fresh Now Playing data: their title/artwork are stale leftovers (ha-dash $lib/tvApps.ts).
export const UNRELIABLE_NOW_PLAYING = ['com.netflix.Netflix'];
// A session left behind (round 10): an app that is closed or left while paused (Channels) keeps reporting its last
// programme for days. Not playing, and nothing about it (position, title) has changed for this long: it is not "now".
export const ATV_STALE_MS = 20 * 60_000;

const lightsOf = (r) => r.lights.map((l) => ({ id: l.id, name: l.name, ...(l.on_off ? { onOff: true } : {}) }));
export const LIGHTS = lightsOf(SR[0]);
export const LIGHT_LEVELS = S.light_levels;
export const SCENES = SR[0].scenes.map(compact);
/** A lighting scene shows as on only while this light is on (null: whenever it was the last one switched on). */
export let SCENE_LIGHT = SR[0].scene_light;
// The Lights screen's last scene place: pause / resume the house's lighting automations. The timer is active (with
// finishes_at) while they are paused. null: no such place.
export const LIGHT_PAUSE = S.light_pause;
// "All off": these lights, only those that are on, are switched off.
export const ALL_OFF = [...SR[0].all_off];
/** The most lights and lighting scenes any room has: the Lights screen's rows are laid out once, for all rooms. */
export const LIGHTS_MAX = Math.max(...SR.map((r) => r.lights.length));
export const SCENES_MAX = Math.max(...SR.map((r) => r.scenes.length));
/** Every room's lights (Home Assistant state changes of any of them redraw the screens). */
export const ALL_LIGHTS = [...new Set(SR.flatMap((r) => r.lights.map((l) => l.id)))];
/** A light of any room by id ({ id, name, onOff }), and every room's lighting scene ids (actions may name either). */
export const lightById = (id) => SR.flatMap(lightsOf).find((l) => l.id === id) ?? null;
export const ALL_SCENES = [...new Set(SR.flatMap((r) => r.scenes.map((s) => s.id)))];
/** Every room's speaker (provider ha: their media_players). */
export const ALL_SPEAKERS = S.music ? [...new Set(SR.map(speaker))] : [];
export const CAMERAS = S.cameras;

const D = S.doorbell;
// Without a doorbell (Phase 3) the same shape with nothing in it: no entity matches, no screen, no replies.
export const DOORBELL = {
  ring: D?.ring ?? null, // state = ISO time of the last ring
  person: D?.person ?? undefined,
  camera: D?.camera ?? null,
  popup: D?.popup ?? true, // false: a ring is noted (Home's row, the event), no doorbell screen
  popupSeconds: D?.popup_seconds ?? 60, // how long the ring popup stays up
  freshMs: D?.fresh_ms ?? 30_000, // a ring older than this when we hear about it is ignored
  // Quick replies on the doorbell's own LCD: `text` is the custom-message entity (text.set_value, at most 30
  // characters), `select` its preset list (select.select_option). A reply is put back to the message that was there
  // before after `replyMinutes`.
  lcdText: D?.lcd_text ?? undefined,
  lcdSelect: D?.lcd_select ?? undefined,
  replyMinutes: D?.reply_minutes ?? 5,
  replies: (D?.replies ?? []).map(compact)
};

// One-press house scenes (Home's scene row, POWER held = Night with `smartkeys`). Steps run in order, each one a
// controller call (controller.js housePlan / runHouseScene); config.example.yaml lists the step kinds.
export const HOUSE_SCENES = S.house_scenes.map(compact);
// 23 Dec: POWER held with `smartkeys` (ui.js powerPopup): 1 to 3 buttons above Turn off the remote and Cancel, each
// { label, icon, scene } or { label, icon, steps }. Left out: today's Night ({ night: true }: the house scene `night`,
// else the room's lights off), drawn as it always was.
export const POWER_MENU = S.power_menu
  ? S.power_menu.map((b) => compact({ label: b.label, icon: b.icon ?? 'power', scene: b.scene ?? undefined, steps: b.steps ?? undefined }))
  : [{ label: 'Night', icon: 'power', night: true, ...(S.house_scenes.some((x) => x.key === 'night') ? { scene: 'night' } : {}) }];
// Home's scene row with `scenes`: house scenes by key, or a lighting scene of SCENES by its id.
export const HOME_SCENE_ROW = [...SR[0].home_scene_row];
// 23 Dec (the designer, docs/DESIGNER.md): Home's own hardware keys, { <key>: { short, long } }, each one press action
// ({ builtin } / { screen } / { scene } / { event } / { action, entity, data }); keys left out keep the usual behaviour.
export const KEYS = { home: Object.fromEntries(Object.entries(S.keys?.home ?? {}).map(([k, v]) => [k, { short: v.short ? compact(v.short) : null, long: v.long ? compact(v.long) : null }])) };

/** The TV's name on the remote: the Apple TV's ("Apple TV"), or without one the TV's ("TV"). */
export const TV_NAME = HAS.appleTv ? APPLE_TV.name : TV.name;

/** Which room the remote is on now (an index into ROOMS). */
export let ROOM_INDEX = 0;
const put = (arr, items) => { arr.splice(0, arr.length, ...items); };
/** Make room i the one the remote is on: the room's exports above change in place. Returns false for no such room. */
export function useRoom(i) {
  const r = SR[i];
  if (!r) return false;
  ROOM_INDEX = i;
  Object.assign(ROOM, ROOMS[i]);
  MUSIC.name = ROOM.name;
  if (S.music) MUSIC.player = speaker(r);
  put(LIGHTS, lightsOf(r));
  put(SCENES, r.scenes.map(compact));
  SCENE_LIGHT = r.scene_light;
  put(ALL_OFF, r.all_off);
  put(HOME_SCENE_ROW, r.home_scene_row);
  return true;
}

// 23 Dec: the Heating screen. zones: [{ id, name }] in order, or null = every climate entity Home Assistant has (by
// name, read when the screen is drawn); step: the target's step (null: the entity's target_temp_step, else 0.5); modes:
// the hvac modes OK steps through, of those an entity supports.
export const HEATING = {
  zones: S.heating?.zones ? S.heating.zones.map((z) => compact({ id: z.id, name: z.name })) : null,
  step: S.heating?.step ?? null,
  modes: S.heating?.modes ?? ['heat', 'auto', 'off']
};
// 23 Dec: the remote as a device in Home Assistant over MQTT (src/hasensors.js). The broker and its login come from the
// environment only (MQTT_HOST, MQTT_PORT, Z2M_USERNAME, Z2M_PASSWORD); without the login the feature stays off.
/** 23 Dec: every event name the config gives (scene steps, house scenes, tv.keys.map): the remote's device triggers. */
export function eventNames(cfg = S) {
  const out = new Set();
  for (const sc of cfg.house_scenes ?? []) {
    if (sc.event) out.add(sc.event);
    for (const st of sc.steps ?? []) if (st.do === 'event' && st.name) out.add(st.name);
  }
  for (const v of Object.values(cfg.tv?.keys?.map ?? {})) if (v && typeof v === 'object' && v.event) out.add(v.event);
  for (const k of Object.values(cfg.keys?.home ?? {})) for (const a of [k?.short, k?.long]) if (a?.event) out.add(a.event);
  return [...out];
}
export const HA_SENSORS = { enabled: S.ha_sensors.enabled, prefix: S.ha_sensors.prefix, discoveryPrefix: S.ha_sensors.discovery_prefix, events: eventNames() };

/** Day / night: the sun entity, and an optional house-mode entity for while the sun is unknown. */
export const THEME = { sun: S.theme.sun, nightMode: S.theme.night_mode };
export const TIMEZONE = S.server.timezone ?? undefined; // undefined = the system's
export const BRAIN = { ip: process.env.NEEO_BRAIN_IP || S.brain.ip || '', homeScreen: S.brain.home_screen ?? '' };
export const REMOTE = { ip: S.remote.ip ?? '', address: process.env.NEEO_REMOTE_IP ?? S.remote.address ?? '', wifi: S.remote.wifi ?? [], dockScreen: S.remote.dock_screen ?? null, live: S.remote.live ?? null };

export const PORT = Number(process.env.NEEO_PORT ?? S.server.port);
/** This machine's first non-internal IPv4 address: the default for PUBLIC_HOST. */
function lanAddress() {
  for (const list of Object.values(networkInterfaces())) for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) return a.address;
  return '127.0.0.1';
}
// Address the remote/browser uses to reach this server (for image URLs).
export const PUBLIC_HOST = process.env.NEEO_PUBLIC_HOST || S.server.public_host || lanAddress();
