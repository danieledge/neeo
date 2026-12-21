// Roles and providers (Phase 2 of the generic release). The controller asks a role (music, the Apple TV, the TV's
// keys, lights, scenes, the doorbell, IR) to do something; the provider config chose serves it, and every write leaves
// through the sink (sink.js), which tests and dry runs swap for a recorder.
//
//   role        providers                 config
//   music       music_assistant | ha      music, providers.music (ha: a media_player, now playing only; ha_music.js)
//   apple_tv    appletv (bridge) | ha     apple_tv, providers.apple_tv (default: appletv with a bridge_url, else ha)
//   tv keys     ha (style appletv / samsung / androidtv / custom)   tv.keys
//   key routes  where each key group goes: apple_tv | tv | music | none | ir:<device> | an entity   tv.routes
//   lights, scenes, cameras, doorbell   ha                         providers.*
//   ir          ha | neeo_brain (untested)                         ir, providers.ir
import { groupOf, keyOf } from './keys.js';
import { haProvider } from './ha.js';
import { musicAssistant } from './music_assistant.js';
import { haMusic } from './ha_music.js';

/** A house without music (Phase 3: no `music` in the config): every music call says so instead of reaching a player. */
function noMusic() {
  const no = () => Promise.reject(new Error('no music in the config'));
  return new Proxy({ player: null, recoverSpotify: () => Promise.resolve(false) }, { get: (o, k) => (k in o ? o[k] : k === 'then' ? undefined : no) });
}
import { appleTvProvider } from './appletv.js';
import { tvKeysProvider } from './tvkeys.js';
import { irProvider } from './ir.js';

const clamp = (n) => Math.max(0, Math.min(100, Math.round(n)));
// 21 Dec: a held volume key on a speaker (roles.volume here, room.vol+ / room.vol- in the controller) used to add the
// step to the level the speaker last reported. The speaker reports back slower than the 200 ms the UI lets a held key
// through, so two presses could send the same level and a step was lost. As lastStep for the lights: the level sent
// to each player is kept VOL_KEEP_MS and the next step starts from it. One map for the process, so the TV's VOL and
// the Speakers screen agree when they drive the same player; an absolute level sent (music.vol) is noted too.
const VOL_KEEP_MS = 3000;
const volSent = new Map(); // player id -> { v, at }
/** Note a level just sent to a player (0-100). */
export function volNote(id, v) { if (Number.isFinite(v)) volSent.set(id, { v, at: Date.now() }); return v; }
/** Forget the levels sent (tests: each action judged on its own, as the code before volStep did). */
export const volForget = () => volSent.clear();
/** The level one step from the last one sent (within VOL_KEEP_MS), else from the reported one; noted as sent. */
export function volStep(id, reported, step) {
  const s = volSent.get(id);
  return volNote(id, clamp((s && Date.now() - s.at < VOL_KEEP_MS ? s.v : reported ?? 0) + step));
}

/**
 * cfg: { music: { provider, player, volumeStep }, appleTv: { remote, media, volumePlayer, provider }, tvKeys, routes, ir:
 *        { devices, provider, brain } }
 * state (read at call time): { bridgeUsable(), apps(), playerVolume(id), playerMuted(id), haAttr(id, key) }
 */
export function createRoles({ cfg, sink, state }) {
  const haP = haProvider(sink);
  const music = cfg.music.provider === null ? noMusic() : (cfg.music.provider === 'ha' ? haMusic : musicAssistant)(sink, { player: cfg.music.player });
  const appleTv = appleTvProvider({ cfg: cfg.appleTv, haP, sink, state, useBridge: cfg.appleTv.provider !== 'ha' });
  const tv = cfg.tvKeys ? tvKeysProvider({ cfg: cfg.tvKeys, haP }) : null;
  const ir = irProvider({ devices: cfg.ir?.devices, defaultProvider: cfg.ir?.provider, brain: cfg.ir?.brain, haP, sink });
  const routes = cfg.routes;

  const needTv = () => { if (!tv) throw new Error('no tv.keys configured'); return tv; };
  /** A key on a route target. */
  function sendTo(target, key, hold) {
    if (target === 'none') return Promise.resolve({ ok: true, note: `${key}: not routed` });
    if (target === 'apple_tv') return appleTv.press(key, hold);
    if (target === 'tv') return needTv().press(key, hold);
    if (target.startsWith('ir:')) return ir.key(target.slice(3), key);
    const domain = target.split('.')[0];
    if (domain === 'remote') return haP.remote.send(target, key, hold ? { hold_secs: 1 } : {}); // the key's own name
    if (domain === 'media_player') {
      const go = { play_pause: haP.media.playPause, play: haP.media.playPause, pause: haP.media.pause, next: haP.media.next, fwd: haP.media.next, previous: haP.media.previous, rew: haP.media.previous }[key];
      if (go) return go(target);
    }
    throw new Error(`${target} cannot take the key ${key}`);
  }
  return {
    haP, music, appleTv, tv, ir, routes,
    /** A TV key (`atv:<arg>` of the controller) to where its group is routed. */
    async key(arg, hold = false) {
      const key = keyOf(arg);
      const g = groupOf(key);
      if (!g) throw new Error(`unknown key ${arg}`);
      if (g === 'volume') return this.volume(key === 'vol_up' ? 1 : key === 'vol_down' ? -1 : 0);
      if (g === 'power') throw new Error('power goes through power(on)');
      return sendTo(routes[g], key, hold);
    },
    /** The TV on or off, by routes.power. */
    async power(on) {
      const t = routes.power;
      if (t === 'none') return Promise.resolve({ ok: true, note: 'power: not routed' });
      if (t === 'apple_tv') return appleTv.power(on);
      if (t === 'tv') return needTv().power(on);
      if (t.startsWith('ir:')) return ir.power(t.slice(3), on);
      return haP.power(t, on);
    },
    /** Volume one step (dir 1 / -1) or mute (dir 0), by routes.volume. */
    async volume(dir) {
      const t = routes.volume;
      if (t === 'none') return Promise.resolve({ ok: true, note: 'volume: not routed' });
      if (t === 'music') {
        const p = cfg.appleTv.volumePlayer;
        if (!dir) return music.cmd('volume_mute', { muted: !state.playerMuted(p) }, p);
        return music.cmd('volume_set', { volume_level: volStep(p, state.playerVolume(p), dir * cfg.music.volumeStep) }, p);
      }
      const key = dir > 0 ? 'vol_up' : dir < 0 ? 'vol_down' : 'mute';
      if (t.startsWith('media_player.')) return dir ? haP.media.volume(t, dir) : haP.media.mute(t, !state.haAttr(t, 'is_volume_muted'));
      return sendTo(t, key, false);
    }
  };
}
