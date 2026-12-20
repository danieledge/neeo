// The remote's TV keys by name, the groups they are routed by (config tv.routes), and how each key style names them
// as Home Assistant remote commands (config tv.keys.style). Pure tables and functions: no I/O.
//
// The style idea (one key map per kind of TV remote in HA) is credited to CarolinaControl/neeo-revived-ha-addon,
// which builds on this project.

/** Every key name, grouped as tv.routes routes them. settings.js checks config keys against the same list. */
export const KEY_GROUPS = {
  nav: ['up', 'down', 'left', 'right', 'ok', 'back', 'home', 'menu', 'cc', 'apps', 'info', 'guide', 'ch_up', 'ch_down'],
  transport: ['play_pause', 'play', 'pause', 'fwd', 'rew', 'next', 'previous'],
  volume: ['vol_up', 'vol_down', 'mute'],
  power: ['power', 'power_on', 'power_off']
};
export const KEYS = Object.values(KEY_GROUPS).flat();
export const groupOf = (key) => Object.keys(KEY_GROUPS).find((g) => KEY_GROUPS[g].includes(key)) ?? null;

/**
 * The controller's `atv:<arg>` names (ui.js and the simulator send them) as key names. `menu` is the Apple TV's MENU
 * button, which is BACK; `select` its OK. Anything else is already a key name.
 */
const ARG_KEY = { menu: 'back', select: 'ok', 'vol+': 'vol_up', 'vol-': 'vol_down' };
export const keyOf = (arg) => ARG_KEY[arg] ?? arg;

/**
 * Per style: key -> remote.send_command command (a string, or a list sent in turn), or an object with extra data.
 * A key missing from a style has no command there (pressing it is an error the caller logs).
 *
 * appletv: HA's apple_tv integration (pyatv names). These reproduce exactly what the controller sent before Phase 2:
 *   OK = select, BACK = menu, forward / rewind = skip_forward / skip_backward, Control Centre = home_hold (a hold of
 *   its own: no hold_secs), the app switcher = home twice 0.15 s apart.
 * samsung: HA's samsungtv integration (KEY_* codes of the Samsung remote).
 * androidtv: HA's androidtv_remote integration (Android key codes without KEYCODE_).
 */
export const STYLES = {
  appletv: {
    up: 'up', down: 'down', left: 'left', right: 'right', ok: 'select', back: 'menu', home: 'home', menu: 'top_menu',
    cc: { command: 'home_hold', noHold: true }, apps: { command: ['home', 'home'], data: { delay_secs: 0.15 }, noHold: true },
    play_pause: 'play_pause', play: 'play', pause: 'pause', fwd: 'skip_forward', rew: 'skip_backward', next: 'next', previous: 'previous',
    vol_up: 'volume_up', vol_down: 'volume_down'
  },
  samsung: {
    up: 'KEY_UP', down: 'KEY_DOWN', left: 'KEY_LEFT', right: 'KEY_RIGHT', ok: 'KEY_ENTER', back: 'KEY_RETURN', home: 'KEY_HOME', menu: 'KEY_MENU',
    cc: 'KEY_TOOLS', apps: 'KEY_SOURCE', info: 'KEY_INFO', guide: 'KEY_GUIDE', ch_up: 'KEY_CHUP', ch_down: 'KEY_CHDOWN',
    play_pause: 'KEY_PLAY', play: 'KEY_PLAY', pause: 'KEY_PAUSE', fwd: 'KEY_FF', rew: 'KEY_REWIND', next: 'KEY_FF', previous: 'KEY_REWIND',
    vol_up: 'KEY_VOLUP', vol_down: 'KEY_VOLDOWN', mute: 'KEY_MUTE', power: 'KEY_POWER'
  },
  androidtv: {
    up: 'DPAD_UP', down: 'DPAD_DOWN', left: 'DPAD_LEFT', right: 'DPAD_RIGHT', ok: 'DPAD_CENTER', back: 'BACK', home: 'HOME', menu: 'MENU',
    cc: 'SETTINGS', apps: 'APP_SWITCH', info: 'INFO', guide: 'GUIDE', ch_up: 'CHANNEL_UP', ch_down: 'CHANNEL_DOWN',
    play_pause: 'MEDIA_PLAY_PAUSE', play: 'MEDIA_PLAY', pause: 'MEDIA_PAUSE', fwd: 'MEDIA_FAST_FORWARD', rew: 'MEDIA_REWIND', next: 'MEDIA_NEXT', previous: 'MEDIA_PREVIOUS',
    vol_up: 'VOLUME_UP', vol_down: 'VOLUME_DOWN', mute: 'VOLUME_MUTE', power: 'POWER'
  },
  custom: {}
};

/**
 * What a key sends on a remote entity of this style, with the config's own map on top: a string or list (a command),
 * an object { action, target, data } (a full HA action), or null (no such key in this style).
 * Returns { command, data } or { action } or null.
 */
export function keyCommand(style, key, map = {}, hold = false) {
  const own = map[key];
  if (own && typeof own === 'object' && !Array.isArray(own)) return { action: own };
  const c = own ?? STYLES[style]?.[key];
  if (c == null) return null;
  const spec = typeof c === 'object' && !Array.isArray(c) ? c : { command: c };
  const data = { ...(spec.data ?? {}) };
  if (hold && !spec.noHold) data.hold_secs = 1;
  return { command: spec.command, data };
}
