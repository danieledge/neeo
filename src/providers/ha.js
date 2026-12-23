// Provider `ha`: Home Assistant serves lights, scenes and scripts, media players, remotes (TV keys), the doorbell's
// LCD, camera stills and any action a config names (IR blasters included). Every write goes through the sink.
import { ha as client } from '../ha.js';

/** An HA target from config: an entity id, a list of them, or { entity_id / device_id / area_id } as is. */
export const toTarget = (t) => (t == null ? undefined : typeof t === 'string' || Array.isArray(t) ? { entity_id: t } : t);

export function haProvider(sink) {
  const call = (service, data = {}, target) => {
    const [domain, name] = service.split('.');
    return sink.ha(domain, name, data, toTarget(target));
  };
  const on = (id, yes) => call(`${id.split('.')[0]}.${yes ? 'turn_on' : 'turn_off'}`, {}, id);
  return {
    /** Any action, as a config names it: action 'remote.send_command', target, data. */
    action: (service, target, data) => call(service, data ?? {}, target),
    /** An entity's own on / off (switch, remote, media_player, script ...). */
    power: on,
    light: {
      /** 0 = off, else that brightness. */
      set: (id, pct) => (pct > 0 ? call('light.turn_on', { brightness_pct: pct }, id) : call('light.turn_off', {}, id)),
      toggle: (id) => call('light.toggle', {}, id),
      /** Several lights off in one call (entity ids). */
      off: (ids) => call('light.turn_off', {}, ids)
    },
    scene: (id) => call('scene.turn_on', {}, id),
    // 23 Dec, the Heating screen
    climate: {
      temperature: (id, t) => call('climate.set_temperature', { temperature: t }, id),
      mode: (id, m) => call('climate.set_hvac_mode', { hvac_mode: m }, id)
    },
    script: (id) => call('script.turn_on', {}, id),
    media: {
      selectSource: (id, source) => call('media_player.select_source', { source }, id),
      pause: (id) => call('media_player.media_pause', {}, id),
      playPause: (id) => call('media_player.media_play_pause', {}, id),
      next: (id) => call('media_player.media_next_track', {}, id),
      previous: (id) => call('media_player.media_previous_track', {}, id),
      volume: (id, dir) => call(`media_player.${dir > 0 ? 'volume_up' : 'volume_down'}`, {}, id),
      mute: (id, muted) => call('media_player.volume_mute', { is_volume_muted: muted }, id)
    },
    remote: {
      /** remote.send_command: `command` a string or a list; extra data (hold_secs, delay_secs, device). */
      send: (id, command, data = {}) => call('remote.send_command', { command, ...data }, id),
      power: (id, yes) => call(`remote.${yes ? 'turn_on' : 'turn_off'}`, {}, id)
    },
    doorbell: {
      text: (id, value) => call('text.set_value', { value }, id),
      select: (id, option) => call('select.select_option', { option }, id)
    }
  };
}

/** A camera's still (a read: straight from HA, not through the sink).
 *  21 Dec: asked at CAM_STILL_WIDTH px wide (twice the widest place the remote shows one, 448 px). HA passes the width
 *  on to cameras that can make a small snapshot themselves (UniFi Protect can) and scales the others itself, so a still
 *  is ~20 kB instead of ~450 kB (a 2688 x 1512 test picture) and decodes here in 9 ms instead of 32. */
export const CAM_STILL_WIDTH = 896;
export const cameraStill = (id) => client.fetchBuffer(`/api/camera_proxy/${id}?width=${CAM_STILL_WIDTH}`);
