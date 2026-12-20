// The IR role (config ir.devices). The remote has no IR emitter: a key or button names an IR device and a command, and
// the device's provider sends it:
//   ha          any Home Assistant action; a named command is remote.send_command { device, command } on the
//               device's blaster (Broadlink, ESPHome ...), as learned under that name
//   neeo_brain  a macro (or recipe) of the stock brain, which still has the IR codes set up in the NEEO app (UNTESTED,
//               see neeo_brain.js)
// A device's template lists its usual commands, so `template: amp` alone gives power_on, volume_up ... without listing
// them; `commands` adds to or overrides them (a name, or a full action).
import { neeoBrain } from './neeo_brain.js';

/** Template -> command names. The names are what a key maps to (vol_up -> volume_up, see KEY_COMMAND). */
export const TEMPLATES = {
  tv: ['power', 'power_on', 'power_off', 'volume_up', 'volume_down', 'mute', 'up', 'down', 'left', 'right', 'ok', 'back', 'menu', 'home',
    'play_pause', 'play', 'pause', 'fast_forward', 'rewind', 'next', 'previous', 'channel_up', 'channel_down', 'info', 'guide', 'input'],
  amp: ['power', 'power_on', 'power_off', 'volume_up', 'volume_down', 'mute', 'input'],
  soundbar: ['power', 'power_on', 'power_off', 'volume_up', 'volume_down', 'mute', 'input'],
  projector: ['power', 'power_on', 'power_off', 'up', 'down', 'left', 'right', 'ok', 'back', 'menu', 'input']
};
/** A remote key (providers/keys.js) as an IR command name. */
export const KEY_COMMAND = { vol_up: 'volume_up', vol_down: 'volume_down', fwd: 'fast_forward', rew: 'rewind', ch_up: 'channel_up', ch_down: 'channel_down' };
/** Command name -> the stock brain's macro name (NEEO's standard button names). */
export const NEEO_MACROS = {
  power: 'POWER TOGGLE', power_on: 'POWER ON', power_off: 'POWER OFF', volume_up: 'VOLUME UP', volume_down: 'VOLUME DOWN', mute: 'MUTE TOGGLE',
  up: 'CURSOR UP', down: 'CURSOR DOWN', left: 'CURSOR LEFT', right: 'CURSOR RIGHT', ok: 'CURSOR ENTER', back: 'BACK', menu: 'MENU', home: 'HOME',
  play_pause: 'PLAY PAUSE TOGGLE', play: 'PLAY', pause: 'PAUSE', fast_forward: 'FORWARD', rewind: 'REVERSE', next: 'NEXT', previous: 'PREVIOUS',
  channel_up: 'CHANNEL UP', channel_down: 'CHANNEL DOWN', info: 'INFO', guide: 'GUIDE', input: 'INPUT'
};

/**
 * devices: config ir.devices; defaultProvider: providers.ir; brain: { host, port } for neeo_brain.
 * resolve(device, command) gives the action without sending it: { provider: 'ha', action, target, data } or
 * { provider: 'neeo_brain', room, device, macro } / { ..., recipe }.
 */
export function irProvider({ devices = {}, defaultProvider = 'ha', brain, haP, sink }) {
  let nb = null;
  const theBrain = () => (nb ??= neeoBrain({ sink, host: brain?.host, port: brain?.port }));
  function resolve(name, command) {
    const d = devices[name];
    if (!d) throw new Error(`no IR device ${name}`);
    const provider = d.provider ?? defaultProvider;
    const own = d.commands?.[command];
    if (own == null && !(d.template && TEMPLATES[d.template]?.includes(command))) throw new Error(`IR device ${name} has no command ${command}`);
    if (own != null && typeof own === 'object') {
      const p = own.provider ?? provider;
      return p === 'ha'
        ? { provider: 'ha', action: own.action ?? 'remote.send_command', target: own.target ?? d.target, data: own.data ?? {} }
        : { provider: 'neeo_brain', room: own.room ?? d.room, ...(own.recipe ? { recipe: own.recipe } : { device: own.device ?? d.device, macro: own.macro }) };
    }
    const named = own != null ? String(own) : command;
    return provider === 'ha'
      ? { provider: 'ha', action: 'remote.send_command', target: d.target, data: { ...(d.device ? { device: d.device } : {}), command: named } }
      : { provider: 'neeo_brain', room: d.room, device: d.device, macro: own != null ? named : NEEO_MACROS[command] ?? command.toUpperCase().replace(/_/g, ' ') };
  }
  function send(name, command) {
    const a = resolve(name, command);
    return a.provider === 'ha' ? haP.action(a.action, a.target, a.data) : theBrain().run(a);
  }
  const has = (name, command) => { try { resolve(name, command); return true; } catch { return false; } };
  return {
    resolve, send, has,
    devices: () => Object.keys(devices),
    /** A remote key on this device (vol_up -> volume_up ...). */
    key: (name, key) => send(name, KEY_COMMAND[key] ?? key),
    /** On or off: power_on / power_off where the device has them, else its power toggle. */
    power: (name, on) => send(name, has(name, on ? 'power_on' : 'power_off') ? (on ? 'power_on' : 'power_off') : 'power'),
    brain: theBrain
  };
}
