// The constants the code imports. Everything about the house comes from data/config.yaml (src/settings.js reads and
// checks it; config.example.yaml documents every field). What stays here are facts of the remote and its firmware,
// and general behaviour that is the same in every house.
import { networkInterfaces } from 'node:os';
import { settings as S } from './settings.js';

export const SCREEN = { w: 480, h: 800, header: 40 }; // 3" 480x800 291 ppi (NEEO datasheet); header height to confirm from the real gui_xml

/** Drop the keys whose value is null or undefined (optional fields left out keep the shape the code always had). */
const compact = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null));

/** The room the remote is in: its name as a title, inside a sentence, and the group "All off" switches. */
export const ROOM = { name: S.room.name, nameLower: S.room.name_lower ?? S.room.name.toLowerCase(), lightsGroup: S.room.lights_group };
/** First letter upper case ("living room" -> "Living room"). */
export const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

export const MUSIC = {
  player: S.music.player, // the room's Music Assistant player (also its queue id)
  name: S.room.name,
  volumeStep: S.music.volume_step,
  rooms: S.music.rooms, // the Rooms screen, in this order; unknown/unavailable ones are skipped
  roomsFromMa: S.music.rooms_from_ma, // also list every other available MA speaker after these
  downstairs: S.music.downstairs, // the Speakers screen and "pause everything", the room's own first
  haEntity: S.music.ha_entity // the same speaker in HA (AirPlay with the TV on = TV sound), or null
};

export const APPLE_TV = {
  media: S.apple_tv.media,
  remote: S.apple_tv.remote,
  favouriteApps: S.apple_tv.favourite_apps, // shown first on the Apps screen, in this order (names as in source_list)
  lastApps: S.apple_tv.last_apps, // sorted behind everything else
  hiddenApps: S.apple_tv.hidden_apps,
  // The Apple TV screen's own app buttons: launched as from the Apps screen (controller `atv.app:<bundle id>`).
  // key = the action id's last part (zza.app.<key>).
  quickApps: S.apple_tv.quick_apps,
  volumePlayer: S.apple_tv.volume_player ?? S.music.player, // the Apple TV screen's volume keys drive this MA player
  // Phase 2: provider `appletv` (the bridge, HA while it is down) or `ha` (Home Assistant only: the bridge is never
  // contacted, even with ATV_BRIDGE_URL set). Default: appletv when there is a bridge address, else ha.
  provider: S.providers.apple_tv ?? (process.env.ATV_BRIDGE_URL ?? S.apple_tv.bridge_url ? 'appletv' : 'ha'),
  bridgeUrl: S.providers.apple_tv === 'ha' ? '' : (process.env.ATV_BRIDGE_URL ?? S.apple_tv.bridge_url ?? '').replace(/\/$/, '') // '' = HA only
};

// A TV's own entities can't say whether anyone is watching (a Frame reads "on" while showing art, and HA's Apple TV
// state and the native bridge both go stale), so a power sensor on the TV's socket decides: three bands, off / art / on.
// Turning the TV on or off = waking or sleeping the Apple TV: HDMI-CEC switches the TV with it.
export const TV = {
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
  brain: { host: S.ir.neeo_brain.host ?? process.env.NEEO_BRAIN_IP ?? S.brain.ip ?? '', port: S.ir.neeo_brain.port }
};

// Apps that never push fresh Now Playing data: their title/artwork are stale leftovers (ha-dash $lib/tvApps.ts).
export const UNRELIABLE_NOW_PLAYING = ['com.netflix.Netflix'];
// A session left behind (round 10): an app that is closed or left while paused (Channels) keeps reporting its last
// programme for days. Not playing, and nothing about it (position, title) has changed for this long: it is not "now".
export const ATV_STALE_MS = 20 * 60_000;

export const LIGHTS = S.lights.map((l) => ({ id: l.id, name: l.name, ...(l.on_off ? { onOff: true } : {}) }));
export const LIGHT_LEVELS = S.light_levels;
export const SCENES = S.scenes.map(compact);
/** A lighting scene shows as on only while this light is on (null: whenever it was the last one switched on). */
export const SCENE_LIGHT = S.scene_light;
// The Lights screen's third scene place: pause / resume the house's lighting automations. The timer is active (with
// finishes_at) while they are paused.
export const LIGHT_PAUSE = S.light_pause;
// "All off": these lights, only those that are on, are switched off.
export const ALL_OFF = S.all_off;
export const CAMERAS = S.cameras;

const D = S.doorbell;
export const DOORBELL = {
  ring: D.ring, // state = ISO time of the last ring
  person: D.person ?? undefined,
  camera: D.camera,
  popupSeconds: D.popup_seconds, // how long the ring popup stays up
  freshMs: D.fresh_ms, // a ring older than this when we hear about it is ignored
  // Quick replies on the doorbell's own LCD: `text` is the custom-message entity (text.set_value, at most 30
  // characters), `select` its preset list (select.select_option). A reply is put back to the message that was there
  // before after `replyMinutes`.
  lcdText: D.lcd_text ?? undefined,
  lcdSelect: D.lcd_select ?? undefined,
  replyMinutes: D.reply_minutes,
  replies: D.replies.map(compact)
};

// One-press house scenes (Home's scene row, POWER held = Night with `smartkeys`). Steps run in order, each one a
// controller call (controller.js housePlan / runHouseScene); config.example.yaml lists the step kinds.
export const HOUSE_SCENES = S.house_scenes.map(compact);
// Home's scene row with `scenes`: house scenes by key, or a lighting scene of SCENES by its id.
export const HOME_SCENE_ROW = S.home_scene_row;

/** Day / night: the sun entity, and an optional house-mode entity for while the sun is unknown. */
export const THEME = { sun: S.theme.sun, nightMode: S.theme.night_mode };
export const TIMEZONE = S.server.timezone ?? undefined; // undefined = the system's
export const BRAIN = { ip: process.env.NEEO_BRAIN_IP ?? S.brain.ip ?? '', homeScreen: S.brain.home_screen ?? '' };
export const REMOTE = { ip: S.remote.ip ?? '' };

export const PORT = Number(process.env.NEEO_PORT ?? S.server.port);
/** This machine's first non-internal IPv4 address: the default for PUBLIC_HOST. */
function lanAddress() {
  for (const list of Object.values(networkInterfaces())) for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) return a.address;
  return '127.0.0.1';
}
// Address the remote/browser uses to reach this server (for image URLs).
export const PUBLIC_HOST = process.env.NEEO_PUBLIC_HOST ?? S.server.public_host ?? lanAddress();
