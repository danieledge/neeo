// The TV's own remote in Home Assistant (config tv.keys): each key becomes remote.send_command with the command its
// style names (providers/keys.js STYLES: appletv, samsung, androidtv, or custom from tv.keys.map), or the full action
// the map gives for it. Power: power_on / power_off from the map if it has them, else the remote entity's own
// turn_on / turn_off (samsungtv and androidtv_remote both support it). A key mapped to { event: name } presses that
// event (a device trigger in Home Assistant) instead.
import { keyCommand } from './keys.js';
import { haEvents } from '../hasensors.js';

export function tvKeysProvider({ cfg, haP, events = haEvents }) {
  const { style, remote, map = {} } = cfg;
  function send(key, hold = false) {
    const k = keyCommand(style, key, map, hold);
    if (!k) throw new Error(`the TV's remote (${style}) has no key ${key}`);
    // 23 Dec: { event: name }: a Home Assistant device trigger of the remote (src/hasensors.js), no HA call of ours
    if (k.action?.event) return Promise.resolve(events.fire(k.action.event));
    if (k.action) return haP.action(k.action.action, k.action.target ?? remote, k.action.data);
    return haP.remote.send(remote, k.command, k.data);
  }
  return {
    style,
    press: send,
    has: (key) => !!keyCommand(style, key, map),
    power(on) {
      const own = on ? 'power_on' : 'power_off';
      if (map[own] != null) return send(own);
      return haP.remote.power(remote, on);
    }
  };
}
