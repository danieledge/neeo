import { readFileSync } from 'node:fs';
// Living room config: every entity and id the remote uses lives here.

export const SCREEN = { w: 480, h: 800, header: 40 }; // 3" 480x800 291 ppi (NEEO datasheet); header height to confirm from the real gui_xml

export const MUSIC = {
  // Music Assistant player for the living room Sonos (also its queue id).
  player: 'RINCON_542A1BE8219A01400',
  name: 'Living Room',
  volumeStep: 3,
  // Rooms shown on the Rooms screen (MA player ids), in this order. Unknown/unavailable ones are skipped.
  rooms: [
    { id: 'RINCON_542A1BE8219A01400', name: 'Living Room' },
    { id: 'RINCON_542A1B51264001400', name: 'Family Room' }
  ],
  roomsFromMa: true, // also list every other available Sonos/MA speaker after these
  // The remote's Speakers screen shows only these (MA player ids), living room first: Living Room and Family Room.
  // Home Assistant has no floors set up; the Office is upstairs (ha-dash's wall page lists it under upstairsGroups).
  downstairs: ['RINCON_542A1BE8219A01400', 'RINCON_542A1B51264001400']
};

export const APPLE_TV = {
  media: 'media_player.living_room_appletv',
  remote: 'remote.living_room_appletv',
  // Apps shown first on the Apps screen, in this order (names as in the Apple TV source_list).
  // 15 Dec (Daniel): the Apps screen's first page is the big streamers, then the UK broadcasters in channel order,
  // then Disney+ and Prime Video; Plex is not wanted there (lastApps: sorted behind everything else).
  favouriteApps: ['Netflix', 'YouTube', 'BBC iPlayer', 'ITVX', 'Channel 4', 'Channel 5', 'Disney+', 'Prime Video', 'TV', 'Spotify', 'NOW', 'Sky Go'],
  lastApps: ['Plex'],
  hiddenApps: ['Developer', 'Computers', 'Roomstyler', 'Total Connect 2.0', 'Apple Events', 'Speedtest', 'NordVPN'],
  // The Apple TV screen's own two app buttons (round 10): bundle ids as in data/atv-apps.json, launched the same way
  // as from the Apps screen (controller `atv.app:<bundle id>`). key = the action id's last part (zza.app.<key>).
  quickApps: [
    { key: 'iplayer', label: 'iPlayer', name: 'BBC iPlayer', id: 'uk.co.bbc.iplayer' },
    { key: 'netflix', label: 'Netflix', name: 'Netflix', id: 'com.netflix.Netflix' }
  ],
  // Volume keys on the Apple TV screen drive the Sonos (TV audio comes through it).
  volumePlayer: 'RINCON_542A1BE8219A01400'
};

// The Frame's own entities can't say whether anyone is watching (it reads "on" while showing art, and HA's Apple TV
// state and the native bridge both go stale). The living room AV socket meters the whole stack (Frame + Apple TV + Sonos
// + Hue hub), and a week of readings (2026-12-06..13) has three clear bands: under ~25 W everything off, 30-70 W the
// Frame showing art, 110-170 W the TV really on. Turning the TV on or off = waking or sleeping the Apple TV:
// HDMI-CEC switches the Frame with it (same as ha-dash's RoomTv "Turn off TV").
export const TV = {
  watts: 'sensor.living_room_av_power_power',
  onWatts: 95, // at or above: the TV is on
  artWatts: 25, // at or above (and below onWatts): the Frame is showing art
  dipFloor: 60, // while on: a dip that stays at or above this is a dark scene, not art (art measured at or below 48 W; dips seen to 66.5 W)
  dipHoldMs: 60_000, // ...for at most this long
  frameScreen: 'input_select.frame_home_screen', // Auto / On / Off: dashboard vs artwork (ha-dash package_frame_tv.yaml)
  haDash: process.env.HA_DASH_URL ?? 'http://127.0.0.1:5179' // /api/frame (current painting), /api/netflix/now-playing
};

// Apps that never push fresh Now Playing data: their title/artwork are stale leftovers (ha-dash $lib/tvApps.ts).
export const UNRELIABLE_NOW_PLAYING = ['com.netflix.Netflix'];
// A session left behind (round 10): an app that is closed or left while paused (Channels) keeps reporting its last
// programme for days. Not playing, and nothing about it (position, title) has changed for this long: it is not "now".
export const ATV_STALE_MS = 20 * 60_000;

export const LIGHTS = [
  { id: 'light.living_room_ceiling', name: 'Lounge' },
  { id: 'light.living_room_lamps', name: 'Lamps' },
  { id: 'light.living_room_dinning_table', name: 'Dining table' },
  { id: 'light.living_room_cove_light', name: 'Cove', onOff: true },
  { id: 'light.living_room_christmas_tree', name: 'Christmas tree' }
];
export const LIGHT_LEVELS = [0, 25, 50, 100];

// The scenes the wall tablet has (ha-dash src/routes/wall/+page.svelte), in its order.
export const SCENES = [
  { id: 'scene.lounge_bright', name: 'Bright', icon: 'sun' },
  { id: 'scene.lounge_relax', name: 'Relax', icon: 'sofa' } // 17 Dec: Focus (lounge_concentrate) dropped
];
// The Lights screen's third scene place (17 Dec): pause / resume the house's lighting automations, as ha-dash's
// LightAutomationPause. The timer is active (with finishes_at) while they are paused.
export const LIGHT_PAUSE = { timer: 'timer.light_automation_disable_timer', pause: 'script.disable_lights_with_timer', resume: 'script.cancel_light_disable_timer', name: 'Pause auto', icon: 'lbpause' };
// "All off" as on the wall tablet: its downstairs lights plus the ones with no tile of their own; only those that
// are on are switched off.
export const ALL_OFF = [
  'light.kitchen', 'light.lamps_and_ambience', 'light.living_room_dinning_table', 'light.living_room_ceiling', 'light.main_skylight',
  'light.family_room', 'light.family_room_display_lights', 'light.athom_toilet_lights_light',
  'light.downstairs_glass_cabinet', 'light.breakfast_bar', 'light.living_room_cove_light', 'light.hallway', 'light.kitchen_counter_lights', 'light.living_room_christmas_tree'
];

// The house's own list lives in data/cameras.json (git-ignored: camera names are personal), same shape as below;
// without it the example list here is used.
const CAMERAS_FILE = new URL('../data/cameras.json', import.meta.url);
const CAMERAS_EXAMPLE = [
  { id: 'camera.g4_doorbell_pro_high_resolution_channel', name: 'Doorbell' },
  { id: 'camera.porch_medium', name: 'Porch' },
  { id: 'camera.front_medium', name: 'Front' },
  { id: 'camera.garden_medium', name: 'Garden' },
  { id: 'camera.garage_medium', name: 'Garage' },
  { id: 'camera.bedroom_cam', name: 'Bedroom' }
];
export const CAMERAS = (() => { try { return JSON.parse(readFileSync(CAMERAS_FILE, 'utf8')); } catch { return CAMERAS_EXAMPLE; } })();

export const DOORBELL = {
  ring: 'event.g4_doorbell_pro_doorbell', // state = ISO time of the last ring
  person: 'binary_sensor.g4_doorbell_pro_person_detected',
  camera: 'camera.g4_doorbell_pro_high_resolution_channel',
  popupSeconds: 60, // how long the ring popup stays up
  freshMs: 30_000, // a ring older than this when we hear about it is ignored
  // Round 16, option word `doorbell`: quick replies on the doorbell's own LCD (UniFi Protect through HA, read-only
  // checked 16 Dec). `text` is the Protect integration's custom-message entity (text.set_value, at most 30 characters),
  // `select` its preset list (select.select_option; the presets are the select's own options). A reply is put back to
  // the message that was there before after `replyMinutes`. The doorbell has no microphone path to the remote (the TR2
  // has none), and HA offers no two-way audio to a phone, so there is no "Talk" button.
  lcdText: 'text.g4_doorbell_pro_doorbell',
  lcdSelect: 'select.g4_doorbell_pro_doorbell_text',
  replyMinutes: 5,
  replies: [
    { label: 'Be right back', text: 'BE RIGHT BACK' },
    { label: 'Leave package', option: 'LEAVE PACKAGE AT DOOR' }
  ]
};

// Round 16, option word `scenes`: one-press house scenes (Home's scene row, POWER held = Night with `smartkeys`).
// The house's own list lives in data/scenes.json (git-ignored, same shape); without it this example is used. Steps run
// in order, each one a controller call (controller.js housePlan / runHouseScene):
//   { do: 'lights', set: { '<light>': pct, ... } }    level per light (0 = off)
//   { do: 'lights.off', ids: 'downstairs' | [...] }   off, only those that are on ('downstairs' = ALL_OFF below)
//   { do: 'ha', service: 'scene.turn_on', entity: 'scene.x' }   one HA service (scene / script / light / switch only)
//   { do: 'tv', on: true | false }                    the TV as the POWER key switches it (only if it is not already)
//   { do: 'atv.app', id: '<bundle id>' }              start an Apple TV app (only once the TV is on)
//   { do: 'music.resume', player: '<MA id>', join: [] }   group the speakers with it and play its queue
//   { do: 'music.pause.all' }                          pause every downstairs speaker that plays, and the Apple TV
// `screen`: where the remote goes after the press (atv, np, home). `icon`: a glyph name of ico28 (tools/fw/glyphs.mjs).
const HOUSE_SCENES_FILE = new URL('../data/scenes.json', import.meta.url);
const HOUSE_SCENES_EXAMPLE = [
  { key: 'movie', name: 'Movie', icon: 'tv', screen: 'atv', steps: [
    { do: 'lights', set: { 'light.living_room_ceiling': 0, 'light.living_room_dinning_table': 0, 'light.living_room_lamps': 20 } },
    { do: 'tv', on: true }
  ] },
  { key: 'music', name: 'Music', icon: 'music', screen: 'np', steps: [
    { do: 'music.resume', player: 'RINCON_542A1BE8219A01400', join: [] }
  ] },
  { key: 'night', name: 'Night', icon: 'power', screen: 'home', steps: [
    { do: 'music.pause.all' },
    { do: 'tv', on: false },
    { do: 'lights.off', ids: 'downstairs' }
  ] },
  // 17 Dec (Daniel): Home's fourth scene button puts the lights back to what the time of day calls for, through the
  // house's own mode scene script, instead of turning everything off (Night stays for the POWER-held question)
  { key: 'restore', name: 'Restore', icon: 'lbrestore', screen: 'home', steps: [
    { do: 'ha', service: 'script.turn_on', entity: 'script.apply_downstairs_scene' }
  ] }
];
export const HOUSE_SCENES = (() => { try { return JSON.parse(readFileSync(HOUSE_SCENES_FILE, 'utf8')); } catch { return HOUSE_SCENES_EXAMPLE; } })();
// Home's scene row with `scenes`: house scenes by key, or a lighting scene of SCENES by its id (the fourth place).
export const HOME_SCENE_ROW = ['movie', 'scene.lounge_bright', 'scene.lounge_relax', 'restore']; // 17 Dec: Bright replaces Music (it repeated the Music row)

export const PORT = Number(process.env.NEEO_PORT ?? 3210);
// Address the remote/browser uses to reach this server (for image URLs).
export const PUBLIC_HOST = process.env.NEEO_PUBLIC_HOST ?? '172.24.1.62';
