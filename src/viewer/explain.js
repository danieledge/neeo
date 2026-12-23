// What a controller action (src/controller.js run()) would do, in words, for the viewer's dry run. Read only: nothing
// here calls a provider or changes any state, and a plan is described from the config, never built (housePlan clears a
// held-arrow memory as it builds).
import { ha } from '../ha.js';
import { b64, music, playerOf, pausePlan, doorReplyPlan } from '../controller.js';
import { MUSIC, HOUSE_SCENES, POWER_MENU, KEYS, LIGHT_PAUSE, ALL_OFF, ROOMS, TV_ROUTES } from '../config.js';
import { BUILTINS, GO_SCREENS } from '../settings.js';

const name = (id) => ha.states?.get?.(id)?.attributes?.friendly_name ?? id;
const player = (id) => playerOf?.(id)?.display_name ?? id;
const uri = (s) => { try { return b64.dec(s); } catch { return s; } };
const ma = (cmd, id = MUSIC.player) => `Music Assistant: ${cmd} on ${player(id)}`;

/** Lines saying what `a` would do (the first line is the call). Never throws. */
export function explain(a) {
  try { return explainOrThrow(String(a)); } catch (e) { return [`${a} (${e.message})`]; }
}
function explainOrThrow(a) {
  const [verb, ...rest] = a.split(':'), arg = rest.join(':');
  switch (verb) {
    case 'music.toggle': return [ma('play_pause')];
    case 'music.play': return [ma('play')];
    case 'music.pause': return [ma('pause')];
    case 'music.next': return [ma('next')];
    case 'music.prev': return [ma('previous')];
    case 'music.vol+': return [ma(`volume_set (+${MUSIC.volumeStep})`)];
    case 'music.vol-': return [ma(`volume_set (-${MUSIC.volumeStep})`)];
    case 'music.vol': return [ma(`volume_set ${Number(arg)}`)];
    case 'music.mute': return [ma('volume_mute (toggle)')];
    case 'music.shuffle': return [ma(`shuffle ${music.queue?.shuffle_enabled ? 'off' : 'on'}`)];
    case 'music.repeat': return [ma('repeat (next mode)')];
    case 'music.clear': return [ma('clear the queue')];
    case 'music.tvaudio': return [ma('select_source tv')];
    case 'spotify.fix': return ['Music Assistant: reload the Spotify provider if it is stuck'];
    case 'play': return [ma(`play_media ${uri(rest[1])} (${rest[0] === 'play' ? 'replace' : rest[0]})`)];
    case 'playfrom': return [ma(`play_media ${uri(rest[0])} from ${uri(rest[1])}`)];
    case 'queue.jump': return [ma(`play queue index ${Number(arg)}`)];
    case 'room.join': return [ma(`join ${player(arg)} to the group`)];
    case 'room.leave': return [ma(`${player(arg)} leaves the group`)];
    case 'room.send': return [`Music Assistant: move the queue to ${player(arg)}`];
    case 'room.take': return [`Music Assistant: move the queue from ${player(arg)} here`];
    case 'room.toggle': return [ma('play_pause', arg)];
    case 'room.mute': return [ma('volume_mute (toggle)', arg)];
    case 'room.vol+': case 'room.vol-': return [ma(`volume_set (${verb.endsWith('+') ? '+' : '-'}4)`, arg)];
    case 'atv': case 'atvh': return [`TV key ${arg}${verb === 'atvh' ? ' (held)' : ''} (route ${TV_ROUTES?.[/^(up|down|left|right|ok|select)$/.test(arg) ? 'arrows' : 'transport'] ?? 'default'})`];
    case 'atv.power': case 'tv.power': return [`TV power toggle (route ${TV_ROUTES?.power ?? 'default'})`];
    case 'atv.app': return [`Apple TV: launch ${arg}`];
    case 'atv.vol+': case 'tv.vol+': return ['TV volume up'];
    case 'atv.vol-': case 'tv.vol-': return ['TV volume down'];
    case 'atv.mute': case 'tv.mute': return ['TV mute'];
    case 'ir': return [`IR: ${rest[0]} ${rest[1]}`];
    case 'light': { const pct = Number(rest[1]); return [pct > 0 ? `Home Assistant: light.turn_on ${rest[0]} brightness_pct ${pct} (${name(rest[0])})` : `Home Assistant: light.turn_off ${rest[0]} (${name(rest[0])})`]; }
    case 'light.toggle': return [`Home Assistant: light.toggle ${arg} (${name(arg)})`];
    case 'light.step': return [`Home Assistant: light.turn_on/off ${rest[0]}, one level ${Number(rest[1]) > 0 ? 'up' : 'down'} (${name(rest[0])})`];
    case 'scene': return [`Home Assistant: scene.turn_on ${arg} (${name(arg)})`];
    case 'lights.pause': case 'lights.resume': return [`Home Assistant: script.turn_on ${verb === 'lights.pause' ? LIGHT_PAUSE?.pause : LIGHT_PAUSE?.resume}`];
    case 'lights.off': { const on = (ALL_OFF ?? []).filter((id) => ha.state?.(id) === 'on'); return [on.length ? `Home Assistant: light.turn_off ${on.join(', ')}` : 'nothing (no light is on)']; }
    case 'hscene': {
      const sc = HOUSE_SCENES.find((s) => s.key === arg);
      if (!sc) return [`house scene ${arg} (not in the config)`];
      return sceneWords(sc);
    }
    case 'kact': {
      const [scr, key, press] = arg.split('.');
      const p = KEYS[scr]?.[key]?.[press];
      return p ? [`${key} ${press} on ${scr}:`, ...pressWords(p).map((l) => `  ${l}`)] : [`key ${arg} (not in the config)`];
    }
    case 'pwbtn': {
      const b = POWER_MENU[Number(arg)];
      if (!b) return [`POWER held button ${arg} (not in the config)`];
      if (b.scene) { const sc = HOUSE_SCENES.find((s) => s.key === b.scene); return sc ? [`${b.label} (POWER held):`, ...sceneWords(sc).map((l) => `  ${l}`)] : [`house scene ${b.scene} (not in the config)`]; }
      return [`${b.label} (POWER held):`, ...(b.steps ?? []).map((st) => `  ${stepWords(st)}`)];
    }
    case 'all.pause': { const p = pausePlan(); return ['pause everything:', ...(p.length ? p.map((s) => `  ${s.what}`) : ['  (nothing plays)'])]; }
    case 'door.say': return ['doorbell reply:', ...doorReplyPlan(Number(arg)).map((s) => `  ${s.what}`)];
    case 'room': return [`the remote's room becomes ${ROOMS[Number(arg)]?.name ?? arg}`];
    case 'room.next': case 'room.prev': return [`the remote's room becomes the ${verb === 'room.next' ? 'next' : 'previous'} one`];
    case 'door.dismiss': return ['doorbell alert dismissed'];
    case 'door.test': return ['doorbell alert shown (test)'];
    case 'noop': return ['nothing'];
    default: return [a];
  }
}
/** A house scene in words: its event, steps (delays included) and failure policy. */
export function sceneWords(sc) {
  return [`house scene ${sc.name ?? sc.key}${sc.on_error === 'stop' ? ' (stops at a failed step)' : ''}:`,
    ...(sc.event ? [`  event ${sc.event} (Home Assistant device trigger)`] : []), ...(sc.steps ?? []).map((st) => `  ${stepWords(st)}`),
    ...(sc.screen && sc.screen !== 'home' ? [`  then the remote opens ${GO_SCREENS[sc.screen] ?? sc.screen}`] : [])];
}
/** One press action of the config (keys, the designer) in words. */
export function pressWords(a) {
  if (!a) return ['nothing'];
  if (a.builtin) return [`built-in: ${BUILTINS[a.builtin]?.[0] ?? a.builtin}`];
  if (a.screen) return [`opens ${GO_SCREENS[a.screen] ?? a.screen} (on the remote, no house call)`];
  if (a.event) return [`event ${a.event} (Home Assistant device trigger "NEEO Remote ${a.event} pressed")`];
  if (a.action) return [`Home Assistant: ${a.action} ${[].concat(a.entity).join(', ')}${a.data ? ` ${JSON.stringify(a.data)}` : ''}`];
  if (a.scene) { const sc = HOUSE_SCENES.find((s) => s.key === a.scene); return sc ? sceneWords(sc) : [`house scene ${a.scene} (not in the config)`]; }
  return ['nothing'];
}
export function stepWords(st) {
  switch (st.do) {
    case 'builtin': return `built-in: ${BUILTINS[st.name]?.[0] ?? st.name}`;
    case 'delay': return `wait ${(Number(st.ms) || 0) / 1000} s`;
    case 'event': return `event ${st.name} (Home Assistant device trigger)`;
    case 'lights': return `lights: ${Object.entries(st.set ?? {}).map(([id, pct]) => `${id} ${pct ? `${pct}%` : 'off'}`).join(', ')}`;
    case 'lights.off': return `lights off: ${st.ids === 'downstairs' ? 'downstairs' : (st.ids ?? []).join(', ')}`;
    case 'ha': return `Home Assistant: ${st.service} ${st.entity}${st.option != null ? ` "${st.option}"` : ''}`;
    case 'tv': return `TV ${st.on ? 'on' : 'off'}`;
    case 'atv.app': return `Apple TV: open ${st.id}`;
    case 'music.play': return `music: play ${st.name ?? st.uri} on ${player(st.player ?? MUSIC.player)}${st.shuffle ? ' (shuffled)' : ''}`;
    case 'music.group': { const g = MUSIC.groups?.find((x) => x.name === st.name); return `music: group ${st.name}${g ? ` (${g.players.map(player).join(', ')})` : ''}`; }
    case 'music.resume': return `music: resume ${player(st.player ?? MUSIC.player)}${st.join?.length ? ` with ${st.join.join(', ')}` : ''}`;
    case 'music.pause.all': return 'music: pause every speaker';
    case 'ir': return `IR: ${st.device} ${st.command}`;
    case 'frame.update': return `ha-dash: the Frame switched now (POST /api/frame${st.refresh ? ', the dashboard drawn again' : ''})`;
    default: return st.do;
  }
}
