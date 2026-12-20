// The Apple TV role. Two providers:
//   appletv  the pyatv bridge (apple_tv.bridge_url): live state with artwork, holds, launch by bundle id. While the
//            bridge is down (or not yet connected) every action falls back to Home Assistant, as before Phase 2.
//   ha       Home Assistant's apple_tv integration only: the remote entity for keys and power, the media_player for
//            state and apps. What is lost without the bridge: docs/KNOWLEDGE.md §12 ("Providers").
import { keyCommand } from './keys.js';

/** Bridge button names (atv_bridge.py /command). */
const BRIDGE = { ok: 'select', back: 'menu', fwd: 'skip_forward', rew: 'skip_backward' };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * cfg: { remote, media, quickApps } (entity ids; quick_apps give a bundle id's name); haP: haProvider; sink: the
 * doors; state: { bridgeUsable(), apps() }, apps = the bridge's app list [{ name, id }] (empty without it).
 */
export function appleTvProvider({ cfg, haP, sink, state, useBridge }) {
  const bridge = () => useBridge && state.bridgeUsable();
  /** The key through HA, appletv style. */
  function haKey(key, hold) {
    const k = keyCommand('appletv', key, {}, hold);
    if (!k) throw new Error(`the Apple TV has no key ${key}`);
    return haP.remote.send(cfg.remote, k.command, k.data);
  }
  return {
    usesBridge: bridge,
    async press(key, hold = false) {
      if (!bridge()) return haKey(key, hold);
      if (key === 'apps') { await sink.bridge('/command', { name: 'home', hold: false }); await wait(120); return sink.bridge('/command', { name: 'home', hold: false }); } // app switcher
      if (key === 'cc') return sink.bridge('/command', { name: 'home', hold: true });
      if (['vol_up', 'vol_down'].includes(key)) return haKey(key, hold); // the bridge has no volume
      return sink.bridge('/command', { name: BRIDGE[key] ?? key, hold });
    },
    /** Wake or sleep it (HDMI-CEC switches the TV with it). */
    power: (on) => (bridge() ? sink.bridge('/power', { on }) : haP.remote.power(cfg.remote, on)),
    /** An app by bundle id or name: by id through the bridge when it knows it, else by name through HA's source list. */
    launch(arg) {
      const byId = state.apps().find((x) => x.id === arg);
      if (byId && bridge()) return sink.bridge('/launch', { id: byId.id });
      // HA's source list knows names only: a bundle id the bridge's list lacks is looked up in quick_apps
      return haP.media.selectSource(cfg.media, byId?.name ?? (cfg.quickApps ?? []).find((q) => q.id === arg)?.name ?? arg);
    },
    pause: () => (bridge() ? sink.bridge('/command', { name: 'play_pause', hold: false }) : haP.media.pause(cfg.media))
  };
}
