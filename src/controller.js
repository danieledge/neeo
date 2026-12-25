// The room's controller: live state (Music Assistant + Home Assistant) and every action the remote can trigger.
// Phase 2: actions go to roles (src/providers/: music, the Apple TV, the TV's keys, lights, scenes, the doorbell, IR),
// never to a service by name; each role's provider comes from the config, and every write leaves through the sink.
import { EventEmitter } from 'node:events';
import { ha } from './ha.js';
import * as ma from './ma.js';
import * as atvb from './atv.js';
import { isNight } from './theme.js';
import { createRoles, volStep, volNote } from './providers/index.js';
import { sink } from './providers/sink.js';
import { MUSIC, APPLE_TV, TV, TV_KEYS, TV_ROUTES, IR, LIGHTS, LIGHT_LEVELS, SCENES, LIGHT_PAUSE, ALL_OFF, DOORBELL, UNRELIABLE_NOW_PLAYING, HOUSE_SCENES, POWER_MENU, KEYS, THEME, HAS, ALL_LIGHTS, ALL_SPEAKERS, ALL_SCENES, lightById, ROOMS, ROOM_INDEX, useRoom, HEATING, HOME } from './config.js';
import { weatherOn } from './remoteprefs.js';
import { haPlayer } from './providers/ha_music.js';
import { HA_STEP_SERVICES as STEP_SERVICES, SELECT_SERVICES, BUILTINS } from './settings.js';
import { haEvents } from './hasensors.js';
import { savedRoom, saveRoom } from './roommem.js';

// Phase 4: the room the remote was on before a restart (data/brain/room, by name); none kept = the first room
{ const r0 = savedRoom(ROOMS.map((r) => r.name)); if (r0 > 0) useRoom(r0); }

export const bus = new EventEmitter(); // 'change' (Set of tags), 'popup' ({ id, until }), 'toast' (text)
bus.setMaxListeners(50);

// ── change notifications (batched) ───────────────────────────────────
let pendingTags = new Set();
let flushTimer = null;
export function changed(...tags) {
  for (const t of tags) pendingTags.add(t);
  if (flushTimer) return;
  flushTimer = setTimeout(() => { const t = pendingTags; pendingTags = new Set(); flushTimer = null; bus.emit('change', t); }, 150);
}
ma.followSonosIds(MUSIC.sonosIds); // music.sonos_ids (src/ma.js "Sonos ids")
const toast = (text) => bus.emit('toast', text);

// ── Music Assistant state ────────────────────────────────────────────
export const music = {
  players: new Map(), // player_id -> MA player
  queue: null, // the living room's active queue (MA PlayerQueue)
  queueItems: [], // upcoming items from the current index
  queueAt: 0
};
/** A speaker by id: a Music Assistant player, or with providers.music ha a media_player read from Home Assistant. */
export const playerOf = (id) => (MUSIC.provider === 'ha' ? haPlayer(id, id === MUSIC.player ? MUSIC.name : undefined) : music.players.get(id));
/** The room's speaker (the room the remote is on now). */
export const lrPlayer = () => (MUSIC.player ? playerOf(MUSIC.player) : null);

// ── roles (src/providers/) ───────────────────────────────────────────
export const roles = createRoles({
  cfg: {
    music: { provider: MUSIC.provider, player: MUSIC.player, volumeStep: MUSIC.volumeStep },
    appleTv: { remote: APPLE_TV.remote, media: APPLE_TV.media, quickApps: APPLE_TV.quickApps, get volumePlayer() { return APPLE_TV.volumePlayer ?? MUSIC.player; }, provider: APPLE_TV.provider }, // (the room's speaker at call time: Phase 3 rooms)
    tvKeys: TV_KEYS, routes: TV_ROUTES, ir: IR
  },
  sink,
  state: {
    bridgeUsable: () => atvb.usable(),
    apps: () => atvb.atv.apps,
    playerVolume: (id) => playerOf(id)?.volume_level,
    playerMuted: (id) => !!playerOf(id)?.volume_muted,
    haAttr: (id, k) => ha.attr(id, k)
  }
});
const { haP, music: mp } = roles;

async function refreshPlayers() {
  const all = await ma.players();
  music.players = new Map(all.map((p) => [p.player_id, p]));
  changed('music', 'rooms');
}
// 21 Dec: the queue's items are asked for at once, beside the queue itself, from the player's own queue (its id is the
// player's id, as seen on the house), starting at the index the last queue event gave; they are asked again only if
// the queue turns out to be another one or to have moved. Was: a 400 ms wait, then the queue, then the items.
export async function refreshQueue() {
  try {
    const guess = Math.max(0, music.queue?.current_index ?? 0);
    const [q, first] = await Promise.all([ma.activeQueue(MUSIC.player), ma.queueItems(MUSIC.player, guess, 60).catch(() => null)]);
    music.queue = q;
    const start = Math.max(0, q?.current_index ?? 0);
    music.queueItems = !q ? [] : first && q.queue_id === MUSIC.player && start === guess ? first : await ma.queueItems(q.queue_id, start, 60);
    music.queueStart = start;
    music.queueAt = Date.now();
    changed('queue', 'music');
  } catch (e) { console.warn('[ma] queue', e.message); }
}
let queueTimer = null;
const queueSoon = () => { clearTimeout(queueTimer); queueTimer = setTimeout(refreshQueue, 100); };

function onMa(msg) {
  const d = msg.data;
  switch (msg.event) {
    case 'player_updated':
    case 'player_added':
      if (d?.player_id) { music.players.set(d.player_id, d); changed(d.player_id === MUSIC.player ? 'music' : 'rooms', 'rooms'); }
      if (d?.player_id === MUSIC.player && d.current_media?.queue_item_id !== music.lastItem) { music.lastItem = d.current_media?.queue_item_id; queueSoon(); }
      break;
    case 'player_removed':
      music.players.delete(msg.object_id); changed('rooms');
      break;
    case 'queue_updated':
      if (d?.queue_id === MUSIC.player || msg.object_id === MUSIC.player) { music.queue = d; changed('music', 'queue'); }
      break;
    case 'queue_items_updated':
      if (msg.object_id === MUSIC.player) queueSoon();
      break;
  }
}

// Players and queue: MA events keep them live. A full resync runs when the connection comes (back) up, since events
// missed while it was down are gone, and every 60 s to cover anything missed (10 s while failing). One timer, and a
// resync already in flight is joined rather than started twice.
let musicTimer = null, musicSync = null;
function resyncMusic() {
  if (musicSync) return musicSync;
  clearTimeout(musicTimer);
  musicSync = (async () => {
    try { await refreshPlayers(); await refreshQueue(); music.ok = true; changed('music'); musicTimer = setTimeout(resyncMusic, 60_000); }
    catch (e) { music.ok = false; console.warn('[ma]', e.message); changed('music'); musicTimer = setTimeout(resyncMusic, 10_000); }
    finally { musicSync = null; }
  })();
  return musicSync;
}
export async function startMusic() {
  // Music Assistant only when it plays the music (Phase 3): provider ha reads the media_player from Home Assistant
  if (!HAS.ma) { music.ok = true; return; }
  ma.onMaEvent(onMa);
  ma.onMaStatus((up) => {
    if (up) { console.log('[ma] connected'); resyncMusic(); }
    else { music.ok = false; changed('music', 'queue', 'rooms'); }
  });
  await resyncMusic();
}

// ── library cache (lists are browsed page by page) ───────────────────
const libCache = new Map(); // key -> { at, items }
const itemIndex = new Map(); // uri -> item (from any list we've shown)
// 21 Dec (reliability review): both grew for as long as the server ran (an entry per album or artist ever opened, every
// item of every list): kept to the newest; a dropped one is asked of Music Assistant again when it is needed
const LIB_MAX = 80, INDEX_MAX = 4000;
const cap = (map, max) => { while (map.size > max) map.delete(map.keys().next().value); };
export async function libList(kind) {
  const c = libCache.get(kind);
  if (c && Date.now() - c.at < 5 * 60_000) return c.items;
  let items;
  if (kind === 'recent') items = dedupe(await ma.recent(60));
  else if (kind === 'favourites') items = await ma.favourites(60);
  else items = await ma.library(kind, 240, kind === 'artists' || kind === 'albums' ? 'sort_name' : 'last_played');
  for (const i of items) itemIndex.set(i.uri, i);
  libCache.delete(kind); libCache.set(kind, { at: Date.now(), items });
  cap(libCache, LIB_MAX); cap(itemIndex, INDEX_MAX);
  return items;
}
function dedupe(items) { const s = new Set(); return items.filter((i) => (s.has(i.uri) ? false : s.add(i.uri))); }
export async function itemInfo(uri) {
  if (itemIndex.has(uri)) return itemIndex.get(uri);
  const i = await ma.getItem(uri);
  itemIndex.set(uri, i); cap(itemIndex, INDEX_MAX);
  return i;
}
/** A single track or station in full (item_by_uri, read-only): its artists, album and length, which the lists' thin
 *  entries (Recently played) lack. Cached; the item screen asks once per item. */
const fullCache = new Map();
export async function itemFull(uri) {
  if (fullCache.has(uri)) return fullCache.get(uri);
  const i = await ma.getItem(uri);
  fullCache.set(uri, i);
  if (fullCache.size > 60) fullCache.delete(fullCache.keys().next().value);
  return i;
}
export async function itemChildren(uri) {
  const k = 'children|' + uri;
  const c = libCache.get(k);
  if (c && Date.now() - c.at < 10 * 60_000) return c.items;
  const item = await itemInfo(uri);
  let items;
  if (item.type === 'artist') {
    const get = (args) => Promise.all([
      ma.maCall('music/artists/artist_tracks', args).catch(() => []),
      ma.maCall('music/artists/artist_albums', args).catch(() => [])
    ]);
    let [tracks, albums] = await get({ item_id: item.itemId, provider_instance_id_or_domain: item.provider, in_library_only: false });
    if (!tracks.length) {
      // a library artist often only has its tracks (and albums) through its streaming-provider mapping (Spotify).
      // 20 Dec: also when the library has albums but no tracks (David Guetta showed "0 top tracks")
      const raw = await ma.maCall('music/item_by_uri', { uri }).catch(() => null);
      for (const m of raw?.provider_mappings ?? []) {
        const [t, a] = await get({ item_id: m.item_id, provider_instance_id_or_domain: m.provider_instance });
        if (t.length) { tracks = t; if (!albums.length) albums = a; break; }
        if (!albums.length && a.length) albums = a;
      }
    }
    if (!tracks.length && item.name) {
      // 20 Dec: Spotify gives no artist top tracks now (0 for David Guetta), but a search by name finds them: the
      // tracks credited to this artist, in the search's order (popularity)
      const s = await ma.maCall('music/search', { search_query: item.name, media_types: ['track'], limit: 40 }).catch(() => null);
      const name = item.name.toLowerCase();
      tracks = (s?.tracks ?? []).filter((t) => (t.artists ?? []).some((x) => x.name?.toLowerCase() === name));
    }
    items = { tracks: tracks.slice(0, 30).map(ma.toItem), albums: albums.map(ma.toItem) };
    for (const i of [...items.tracks, ...items.albums]) itemIndex.set(i.uri, i);
  } else {
    items = { tracks: await ma.children(item), albums: [] };
    for (const i of items.tracks) itemIndex.set(i.uri, i);
  }
  libCache.delete(k); libCache.set(k, { at: Date.now(), items });
  cap(libCache, LIB_MAX); cap(itemIndex, INDEX_MAX);
  return items;
}

// ── TV: is anyone watching? (see TV in config.js) ───────────────────
/** 'on' | 'art' | 'off' | 'unknown', from the AV socket's watts. */
// Hold-off (2026-12-15): a dark scene pulls the stack below onWatts for 5-25 s (seen down to 73 W), which flashed
// "Frame showing art" while watching. Once on, it stays on until the watts fall below TV.dipFloor (art is 30-70 W,
// off under 25 W, so a real switch-off or art mode is still immediate) or stay under onWatts for TV.dipHoldMs.
let tvOnAt = 0, tvDipFrom = 0;
export function tvDisplay() {
  if (!TV.watts) return { state: 'unknown' }; // no power sensor: tvAwake asks the TV's entity or the Apple TV
  const w = parseFloat(ha.state(TV.watts, ''));
  if (!Number.isFinite(w)) return { state: 'unknown' };
  const now = Date.now();
  if (w >= TV.onWatts) { tvOnAt = now; tvDipFrom = 0; return { state: 'on', watts: w }; }
  if (tvOnAt && w >= TV.dipFloor) {
    if (!tvDipFrom) tvDipFrom = now;
    if (now - tvDipFrom < TV.dipHoldMs) return { state: 'on', watts: w, dip: true };
  }
  tvOnAt = 0; tvDipFrom = 0;
  return { state: w >= TV.artWatts ? 'art' : 'off', watts: w };
}
/** The TV is really on. The socket decides; else the TV's own entity (tv.entity); else the Apple TV's own state. */
export function tvAwake() {
  const d = tvDisplay();
  if (d.state !== 'unknown') return d.state === 'on';
  const own = TV.entity ? ha.state(TV.entity) : undefined;
  if (own != null && !['unavailable', 'unknown'].includes(own)) return !['off', 'standby'].includes(own);
  if (atvb.usable()) return atvb.atv.state.power === 'on';
  return !['off', 'standby', 'unavailable', 'unknown', undefined].includes(ha.state(APPLE_TV.media));
}
export const unreliableApp = (bundle) => !!bundle && UNRELIABLE_NOW_PLAYING.includes(bundle);

// From ha-dash: the painting on the Frame now, and Netflix's real title (its watch-history scraper).
export const tvExtra = { painting: null, netflix: null };
const NETFLIX_GUESS = false;
let paintingAt = 0, netflixAt = 0;
export async function refreshTvExtra() {
  if (!TV.haDash) return; // no ha-dash configured: no painting, no Netflix title
  const d = tvDisplay().state;
  if (d === 'art' && Date.now() - paintingAt > 5 * 60_000) {
    paintingAt = Date.now();
    try { const j = await (await fetch(`${TV.haDash}/api/frame`, { signal: AbortSignal.timeout(5000) })).json(); tvExtra.painting = j.now ?? null; changed('atv', 'home'); }
    catch { /* ha-dash down: no caption */ }
  }
  const app = atvb.usable() ? atvb.atv.state.app?.id : ha.attr(APPLE_TV.media, 'app_id');
  if (app !== 'com.netflix.Netflix' && tvExtra.netflix) { tvExtra.netflix = null; netflixAt = 0; changed('atv', 'home'); }
  // 20 Dec (the owner): off. The scraper takes the first profile with anything watched today (dates only), so another
  // profile's programme showed while the owner watched something else; the app alone (icon, "Netflix") is never wrong
  if (NETFLIX_GUESS && tvAwake() && app === 'com.netflix.Netflix' && Date.now() - netflixAt > 2 * 60_000) {
    netflixAt = Date.now();
    try { const j = await (await fetch(`${TV.haDash}/api/netflix/now-playing`, { signal: AbortSignal.timeout(30_000) })).json(); tvExtra.netflix = j.title ? j : null; changed('atv', 'home'); }
    catch { /* no scraper result */ }
  }
}
setInterval(refreshTvExtra, 60_000);

// ── Apple TV / lights / doorbell state from HA ───────────────────────
export const door = { ringAt: NaN, popupUntil: 0 };
const HA_TAGS = new Map([
  [APPLE_TV.media, 'atv'], [APPLE_TV.remote, 'atv'], [TV.watts, 'tv'], [TV.frameScreen, 'atv'], ...(TV.entity ? [[TV.entity, 'tvent']] : []),
  ...ALL_LIGHTS.map((id) => [id, 'lights']), // every room's (Phase 3)
  ...(MUSIC.provider === 'ha' ? ALL_SPEAKERS.map((id) => [id, 'music']) : []), // the music's media_players (provider ha)
  [DOORBELL.ring, 'door'], [DOORBELL.person, 'door'],
  [THEME.sun, 'theme'], ...(THEME.nightMode ? [[THEME.nightMode.entity, 'theme']] : [])
]);
let lastBand = null, lastNight = null;
const lastStep = new Map();
export function startHa() {
  ha.on('state', (id, ns, os) => {
    const tag = HA_TAGS.get(id);
    // 25 Dec: the banner's weather (home.weather) follows the condition (a picture only: no temperature)
    if (weatherOn() && id.startsWith('weather.') && (!HOME.weatherEntity || id === HOME.weatherEntity) && ns?.state !== os?.state) changed('home');
    if (tag === 'tv') {
      // watts change all the time; only a change of band (off / art / on) matters
      const band = tvDisplay().state;
      if (band !== lastBand) { lastBand = band; changed('atv', 'music', 'home'); refreshTvExtra(); }
    } else if (tag === 'tvent') {
      // the TV's own entity (no power sensor): only its on / off matters
      if (ns?.state !== os?.state) changed('atv', 'music', 'home');
    } else if (tag === 'theme') {
      // sun.sun changes every few minutes (elevation); only a flip between day and night matters
      const n = isNight();
      if (n !== lastNight) { lastNight = n; changed('theme', 'home'); } // 'home': the banner's sky follows the sun (24 Dec)
    } else if (tag) changed(tag, 'home');
    if (DOORBELL.ring && id === DOORBELL.ring && ns && ns.state !== os?.state) onRing(ns.state);
    // 21 Dec: someone at the door: ui.js asks for the doorbell camera's snapshot ahead of a ring
    if (DOORBELL.person && id === DOORBELL.person && ns?.state === 'on' && os?.state !== 'on') bus.emit('doorPerson');
  });
  ha.on('ready', () => { door.ringAt = DOORBELL.ring ? Date.parse(ha.state(DOORBELL.ring, '')) || NaN : NaN; lastNight = isNight(); lastBand = tvDisplay().state; changed('atv', 'lights', 'door', 'home', 'theme'); });
  ha.on('status', () => changed('home'));
  ha.start();
  atvb.startAtv(() => changed('atv', 'home'));
}
function onRing(iso) {
  const t = Date.parse(iso);
  if (!isFinite(t)) return;
  door.ringAt = t;
  changed('door', 'home');
  if (Date.now() - t > DOORBELL.freshMs || !DOORBELL.popup) return;
  door.popupUntil = Date.now() + DOORBELL.popupSeconds * 1000;
  bus.emit('popup', { id: 'doorbell', until: door.popupUntil });
}

// ── actions ──────────────────────────────────────────────────────────
const b64 = { enc: (s) => Buffer.from(s).toString('base64url'), dec: (s) => Buffer.from(s, 'base64url').toString() };
export { b64 };
// the room's speaker, read at call time: the remote can move between rooms (Phase 3, setRoom)
const lr = () => MUSIC.player;
const pcmd = (cmd, args = {}, player = lr()) => mp.cmd(cmd, args, player);
/** A speaker id from an action: only one we know (the live player list, the configured rooms' speakers). 20 Dec
 *  (security review): the id comes from the action, which anyone on the LAN can send (UDP 3201, /api/action). */
function speaker(id) {
  if (id && (music.players.has(id) || id === MUSIC.player || ALL_SPEAKERS.includes(id) || (MUSIC.rooms ?? []).some((r) => r.id === id) || (MUSIC.downstairs ?? []).includes(id))) return id;
  throw new Error(`unknown speaker ${String(id).slice(0, 60)}`);
}
const clamp = (n) => Math.max(0, Math.min(100, Math.round(n)));

async function playWithRecovery(fn) {
  try { await fn(); }
  catch (e) {
    if (!/simultaneous|stream/i.test(e.message)) throw e;
    toast('Freeing Spotify…');
    if (await mp.recoverSpotify()) await fn(); else throw e;
  }
}

/** Run an action string. Throws on failure; the caller shows a toast. */
export async function run(a) {
  const [verb, ...rest] = a.split(':');
  const arg = rest.join(':');
  const p = lrPlayer();
  switch (verb) {
    // music transport
    case 'music.toggle': return pcmd('play_pause');
    case 'music.play': return pcmd('play');
    case 'music.pause': return pcmd('pause');
    case 'music.next': return pcmd('next');
    case 'music.prev': return pcmd('previous');
    // (each level sent is noted, so a VOL or Speakers step on the same player within 3 s starts from it: volStep)
    case 'music.vol+': return pcmd('volume_set', { volume_level: volNote(lr(), clamp((p?.volume_level ?? 0) + MUSIC.volumeStep)) });
    case 'music.vol-': return pcmd('volume_set', { volume_level: volNote(lr(), clamp((p?.volume_level ?? 0) - MUSIC.volumeStep)) });
    case 'music.vol': return pcmd('volume_set', { volume_level: volNote(lr(), clamp(Number(arg))) });
    case 'music.mute': return pcmd('volume_mute', { muted: !p?.volume_muted });
    case 'music.shuffle': return mp.setShuffle(lr(), !music.queue?.shuffle_enabled);
    case 'music.repeat': {
      const next = { off: 'all', all: 'one', one: 'off' }[music.queue?.repeat_mode ?? 'off'] ?? 'off';
      return mp.setRepeat(lr(), next);
    }
    case 'music.clear': return mp.clearQueue(lr());
    case 'music.tvaudio': return pcmd('select_source', { source: 'tv' });
    case 'spotify.fix': return mp.recoverSpotify().then((did) => toast(did ? 'Spotify reloaded' : 'Nothing to fix'));

    // library: play:<option>:<b64 uri>  option = play | next | add | shuffle
    case 'play': {
      const [opt, enc] = [rest[0], rest[1]];
      const uri = b64.dec(enc);
      // 21 Dec: shuffle is asked for only when it is off (it stays on in MA's queue), saving that round trip before
      // the music starts. The two are not sent together: MA may run WebSocket commands side by side, and shuffle
      // after play would leave the first track in place.
      if (opt === 'shuffle') { if (!music.queue?.shuffle_enabled) await mp.setShuffle(lr(), true); return playWithRecovery(() => mp.playMedia(lr(), uri, 'replace')); }
      await playWithRecovery(() => mp.playMedia(lr(), uri, opt === 'play' ? 'replace' : opt));
      if (opt === 'next' || opt === 'add') toast(opt === 'next' ? 'Playing next' : 'Added to queue');
      return;
    }
    // playfrom:<b64 container uri>:<b64 track uri> - play an album/playlist starting at a track
    case 'playfrom': {
      const [c, t] = [b64.dec(rest[0]), b64.dec(rest[1])];
      const item = await itemInfo(t);
      return playWithRecovery(() => mp.playMedia(lr(), c, 'replace', item.itemId));
    }
    case 'queue.jump': return mp.playIndex(lr(), Number(arg));

    // rooms
    case 'room.join': return mp.join(lr(), [speaker(arg)]);
    case 'room.leave': return mp.leave(lr(), [speaker(arg)]);
    case 'room.send': return mp.transferQueue(lr(), speaker(arg)).then(() => toast('Music moved'));
    case 'room.take': return mp.transferQueue(speaker(arg), lr()).then(() => toast('Music moved here'));
    case 'room.toggle': return pcmd('play_pause', {}, speaker(arg));
    case 'room.mute': return pcmd('volume_mute', { muted: !playerOf(arg)?.volume_muted }, speaker(arg)); // round 16, smartkeys
    // 21 Dec: a held key steps from the level sent last (kept 3 s), not the last reported one (volStep)
    case 'room.vol+': case 'room.vol-': {
      const id = speaker(arg);
      return pcmd('volume_set', { volume_level: volStep(id, playerOf(id)?.volume_level, verb.endsWith('+') ? 4 : -4) }, id);
    }

    // The TV's keys: atv:<key>  atvh:<key> (hold)  key = up down left right ok back home play_pause fwd rew next
    // previous cc apps (and menu = BACK, as the Apple TV names it). tv.routes sends each group (arrows, transport) to
    // the Apple TV (bridge first, HA's apple_tv integration as fallback), the TV's own remote (tv.keys), IR or an entity.
    case 'atv': case 'atvh': return roles.key(arg, verb === 'atvh');
    // POWER (tv.routes.power; default: the Apple TV, whose waking wakes the TV over HDMI-CEC). On or off is judged by
    // tvAwake (the AV socket, else the TV's entity), since HA's Apple TV state and the bridge both go stale.
    case 'atv.power': case 'tv.power': return roles.power(!tvAwake());
    // atv.app:<bundle id or app name>
    case 'atv.app': return roles.appleTv.launch(arg);
    // VOL / MUTE with the TV on (tv.routes.volume; default: the Music Assistant speaker the TV plays through)
    case 'atv.vol+': case 'tv.vol+': return roles.volume(1);
    case 'atv.vol-': case 'tv.vol-': return roles.volume(-1);
    case 'atv.mute': case 'tv.mute': return roles.volume(0);
    // ir:<device>:<command>  one IR command (config ir.devices), from any button
    case 'ir': {
      const [dev, cmd] = [rest[0], rest[1]];
      if (!dev || !cmd) throw new Error('ir needs <device>:<command>');
      return roles.ir.send(dev, cmd);
    }
    // lights: light:<entity>:<pct>  (0 = off)
    case 'light': {
      const [id, pct] = [rest[0], Number(rest[1])];
      if (!ALL_LIGHTS.includes(id)) throw new Error('unknown light'); // any room's (Phase 3)
      if (!(pct >= 0 && pct <= 100)) throw new Error('bad level'); // NaN used to fall through to turn_off
      lastStep.delete(id); // a tap overrides what a held arrow last sent
      return haP.light.set(id, pct);
    }
    case 'light.toggle':
      if (!ALL_LIGHTS.includes(arg)) throw new Error('unknown light');
      lastStep.delete(arg); // otherwise an arrow within 3 s would step from the level sent before the toggle
      return haP.light.toggle(arg);
    // light.step:<entity>:<-1|1>  arrow keys on a focused light row: one level down or up (Off / 25 / 50 / 100, or Off / On).
    // A held arrow repeats faster than HA reports back, so the next step starts from the level just sent (for 3 s).
    case 'light.step': {
      const [id, dir] = [rest[0], Math.sign(Number(rest[1]))];
      const l = lightById(id);
      if (!l || !dir) throw new Error('unknown light');
      const levels = l.onOff ? [0, 100] : LIGHT_LEVELS;
      const sent = lastStep.get(id);
      const cur = sent && Date.now() - sent.at < 3000 ? sent.pct : ha.state(id) !== 'on' ? 0 : Math.round(((ha.attr(id, 'brightness') ?? 255) / 255) * 100);
      // nearest level at or beyond the current one in the direction of travel
      // (a level within 2 of the current one counts as reached, except the ends: 99% still goes up to 100, 1% down to Off;
      // the owner 24 Dec could not take a light from 99 to 100)
      let i = dir > 0 ? levels.findIndex((v) => v > cur + 2) : levels.findLastIndex((v) => v < cur - 2);
      if (i < 0 && (dir > 0 ? cur < levels.at(-1) : cur > levels[0])) i = dir > 0 ? levels.length - 1 : 0;
      if (i < 0) return { ok: true, note: dir > 0 ? 'already full' : 'already off' };
      const pct = levels[i];
      lastStep.set(id, { pct, at: Date.now() });
      return haP.light.set(id, pct);
    }
    // 23 Dec, the Heating screen: climate.temp:<entity>:<degrees>  climate.mode:<entity>:<hvac mode>. Only a zone of
    // the screen's (heating.zones, else any climate entity HA has), a target within its min / max, a mode it supports.
    case 'climate.temp': case 'climate.mode': {
      const [id, v] = [rest[0], rest[1]];
      if (!HAS.heating || !/^climate\.[a-z0-9_]+$/.test(id ?? '') || !(HEATING.zones ? HEATING.zones.some((z) => z.id === id) : ha.states.has(id))) throw new Error('unknown zone');
      const at = ha.states.get(id)?.attributes ?? {};
      if (verb === 'climate.mode') {
        if (!(at.hvac_modes ?? []).includes(v)) throw new Error('mode not supported');
        return haP.climate.mode(id, v);
      }
      const t = Number(v);
      if (!Number.isFinite(t) || t < (at.min_temp ?? 5) || t > (at.max_temp ?? 35)) throw new Error('bad temperature');
      return haP.climate.temperature(id, t);
    }
    case 'scene': {
      if (!ALL_SCENES.includes(arg)) throw new Error('unknown scene');
      lastStep.clear();
      return haP.scene(arg);
    }
    // lights.pause / lights.resume: the house's lighting automations (config LIGHT_PAUSE; fixed scripts only)
    case 'lights.pause': case 'lights.resume':
      if (!LIGHT_PAUSE) throw new Error('no light_pause in the config');
      return haP.script(verb === 'lights.pause' ? LIGHT_PAUSE.pause : LIGHT_PAUSE.resume);
    case 'lights.off': {
      // as the wall tablet's All off: the downstairs lights that are on, in one call; nothing if none is
      lastStep.clear();
      const on = ALL_OFF.filter((id) => ha.state(id) === 'on');
      return on.length ? haP.light.off(on) : undefined;
    }

    // round 16 (option words `scenes`, `smartkeys`, `doorbell`): see housePlan, pausePlan, doorReplyPlan below
    case 'hscene': return runPlan(`scene ${arg}`, housePlan(arg));
    // 23 Dec (the designer): kact:<screen>.<key>.<short|long>  a screen's own key (config keys), one press action
    case 'kact': { const [scr, key, press] = arg.split('.'); return runPlan(`key ${arg}`, actionPlan(KEYS[scr]?.[key]?.[press], `key ${arg}`)); }
    // 23 Dec: pwbtn:<i>  button i of the POWER-held question (config power_menu: a house scene or steps of its own)
    case 'pwbtn': return runPlan(`power ${POWER_MENU[Number(arg)]?.label ?? arg}`, powerPlan(Number(arg)));
    case 'all.pause': return runPlan('pause everything', pausePlan());
    case 'door.say': return runPlan('doorbell reply', doorReplyPlan(Number(arg)));

    // room:<index> | room.next | room.prev  the room the remote is on (Phase 3; config `rooms`)
    case 'room': return setRoom(Number(arg));
    case 'room.next': case 'room.prev': return setRoom((ROOM_INDEX + (verb === 'room.next' ? 1 : ROOMS.length - 1)) % ROOMS.length);

    case 'door.dismiss': door.popupUntil = 0; bus.emit('popup', { id: null }); return;
    case 'door.test': door.popupUntil = Date.now() + DOORBELL.popupSeconds * 1000; bus.emit('popup', { id: 'doorbell', until: door.popupUntil }); return;
    case 'noop': return;
  }
  throw new Error(`unknown action ${a}`);
}

// ── rooms (Phase 3) ──────────────────────────────────────────────────
/** Make room i the one the remote is on (config `rooms`): its lights, scenes, All off, scene row and speaker. The
 *  screens follow on their next answer; Music Assistant's queue is read again for the room's player. */
export function setRoom(i) {
  if (!Number.isInteger(i) || !useRoom(i)) throw new Error(`no room ${i}`);
  saveRoom(ROOMS[i].name); // kept over a restart (Phase 4)
  lastStep.clear();
  if (HAS.ma) { music.lastItem = undefined; queueSoon(); }
  bus.emit('room', i);
  changed('music', 'lights', 'home', 'queue', 'rooms', 'room');
}

// ── round 16: house scenes, pause everything, doorbell replies ───────
// Each is a plan: a list of { what, call } worked out from the state now. `what` says in words what the step does
// (the checks print plans without running a single call); runPlan runs the calls in order, one failure does not stop
// the rest. ui.js only ever reaches these through run() (exec, so `dryrun` / NEEO_DRYRUN log them instead).
const HA_STEP_SERVICES = new Set(STEP_SERVICES); // (src/settings.js: the allow-list, checked there too)
const atvPlaying = () => HAS.appleTv && (atvb.usable() ? atvb.atv.state.playing?.state === 'playing' : ha.state(APPLE_TV.media) === 'playing');
const playingNow = (p) => p?.playback_state === 'playing' || p?.state === 'playing';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** The TV to `on` the way the POWER key switches it (tv.power), only if it is not that already. */
function tvStep(on) {
  if (tvAwake() === on) return [];
  const how = TV_ROUTES.power === 'apple_tv' ? `the Apple TV ${on ? 'wakes' : 'sleeps'}, CEC switches the Frame` : `through ${TV_ROUTES.power}`;
  return [{ what: `TV ${on ? 'on' : 'off'} (${how})`, call: () => roles.power(on) }];
}
/** Every downstairs speaker that plays, paused; the Apple TV paused while the TV is on and it plays. */
export function pausePlan() {
  // (Phase 3: with providers.music ha every room's media_player, as the house has no Speakers list)
  const ids = [...new Set([MUSIC.player, ...(MUSIC.downstairs ?? []), ...(MUSIC.provider === 'ha' ? ALL_SPEAKERS : [])])];
  const out = ids.filter((id) => id && playingNow(playerOf(id))).map((id) => ({ what: `pause ${playerOf(id)?.display_name ?? id}`, call: () => pcmd('pause', {}, id) }));
  if (tvAwake() && atvPlaying()) out.push({ what: 'pause the Apple TV', call: () => roles.appleTv.pause() });
  return out;
}
/** A house scene of HOUSE_SCENES (config.js / data/config.yaml house_scenes) as calls. Throws on an unknown key or step. */
export function housePlan(key) {
  const sc = HOUSE_SCENES.find((s) => s.key === key);
  if (!sc) throw new Error(`unknown house scene ${key}`);
  // 23 Dec: a scene's own event (a Home Assistant device trigger of the remote), first: HA's flow starts at once
  const out = stepsPlan([...(sc.event ? [{ do: 'event', name: sc.event }] : []), ...(sc.steps ?? [])]);
  if (sc.on_error === 'stop') out.stop = true;
  return out;
}
/** 23 Dec: button i of the POWER-held question (POWER_MENU) as calls: its house scene, or its own steps. */
export function powerPlan(i) {
  const b = POWER_MENU[i];
  if (!b) throw new Error(`no power menu button ${i}`);
  if (b.scene) return housePlan(b.scene);
  if (b.steps) return stepsPlan(b.steps);
  throw new Error(`power menu button ${i}: nothing to run`);
}
/** 23 Dec (the designer): one press action of the config (keys: { builtin } / { screen } / { scene } / { event } /
 *  { action, entity, data }) as a plan. A screen is the remote's own (ui.js opens it): no call here. */
export function actionPlan(a, name = 'press') {
  if (!a) throw new Error(`${name}: nothing mapped`);
  if (a.scene) return housePlan(a.scene);
  if (a.event) return stepsPlan([{ do: 'event', name: a.event }]);
  if (a.action) return stepsPlan([{ do: 'ha', service: a.action, entity: a.entity, data: a.data, ...(SELECT_SERVICES.includes(a.action) ? { option: a.data?.option } : {}) }]);
  if (a.builtin) {
    const b = BUILTINS[a.builtin];
    if (!b) throw new Error(`unknown built-in ${a.builtin}`);
    return b[1] === 'noop' ? [] : [{ what: b[0], call: () => run(b[1]) }];
  }
  if (a.screen) return [];
  throw new Error(`${name}: not an action`);
}
/** 23 Dec: POST ha-dash's /api/frame (TV.haDash): it starts its Frame uploader at once, so the dashboard or art set by
 *  input_select.frame_home_screen is on the TV straight away; { refresh: true } draws the dashboard again first. A missing
 *  ha-dash or a failure is logged, never fatal: the uploader's own timer still switches it within about 2 minutes. */
export async function frameUpdate(refresh = false) {
  if (!TV.haDash) { console.log('[frame] no ha-dash (tv.ha_dash_url / HA_DASH_URL): the Frame switches at its next timer run'); return false; }
  try { await sink.http('POST', `${TV.haDash}/api/frame`, { timeoutMs: 5000, body: refresh ? { refresh: true } : {} }); return true; }
  catch (e) { console.warn(`[frame] ha-dash /api/frame: ${e.message}`); return false; }
}
/** Scene steps (config house_scenes[].steps) as calls; { do: delay, ms } becomes a pause between what comes before
 *  and after it (runPlan). */
function stepsPlan(steps) {
  const out = [];
  const evStep = (name) => ({ what: `event ${name} (Home Assistant device trigger)`, call: async () => { haEvents.fire(name); } });
  for (const st of steps) {
    switch (st.do) {
      case 'builtin': { const b = BUILTINS[st.name]; if (!b) throw new Error(`unknown built-in ${st.name}`); if (b[1] !== 'noop') out.push({ what: b[0], chain: `builtin:${st.name}`, call: () => run(b[1]) }); break; }
      case 'delay': out.push({ what: `wait ${st.ms / 1000} s`, delay: Math.max(0, Math.min(60_000, Number(st.ms) || 0)) }); break;
      case 'event': out.push(evStep(st.name)); break;
      case 'lights': {
        // 21 Dec: the lights set to 0 % go out in one light.turn_off; each light is its own chain (see runPlan)
        // (the one call goes where the first of them was; a single one is sent as before)
        const offs = [], ents = Object.entries(st.set ?? {});
        for (const [id, pct] of ents) if (!/^light\./.test(id) || !(pct >= 0 && pct <= 100)) throw new Error(`bad light step ${id}`);
        for (const [id, pct] of ents) {
          if (pct) { out.push({ what: `${id} ${pct}%`, chain: `light:${id}`, call: () => haP.light.set(id, pct) }); continue; }
          if (!offs.length) out.push({ what: `${id} off`, chain: `light:${id}`, call: () => (offs.length > 1 ? haP.light.off(offs) : haP.light.set(id, 0)) });
          offs.push(id);
        }
        if (offs.length > 1) { const x = out.find((o) => o.chain === `light:${offs[0]}`); x.what = `off: ${offs.join(', ')}`; x.chain = `light:${offs.join(',')}`; }
        break;
      }
      case 'lights.off': {
        const on = (st.ids === 'downstairs' ? ALL_OFF : st.ids ?? []).filter((id) => ha.state(id) === 'on');
        if (on.length) out.push({ what: `off: ${on.join(', ')}`, chain: `light:${on.join(',')}`, call: () => haP.light.off(on) });
        break;
      }
      case 'ha': {
        if (!HA_STEP_SERVICES.has(st.service)) throw new Error(`service ${st.service} not allowed in a scene`);
        // 23 Dec: input_select / select.select_option: the option chosen first, and what follows waits for it (the
        // Frame's dashboard or art set before the TV goes off: a `delay` of 0 ends the phase, see runPlan)
        const pick = SELECT_SERVICES.includes(st.service);
        out.push({ what: `${st.service} ${st.entity}${pick ? ` "${st.option}"` : ''}`, chain: 'ha', call: () => haP.action(st.service, st.entity, pick ? { ...(st.data ?? {}), option: String(st.option) } : st.data ?? {}) });
        if (pick) out.push({ what: 'then the rest (once the option is set)', delay: 0 });
        break;
      }
      case 'tv': out.push(...tvStep(!!st.on).map((x) => ({ ...x, chain: 'tv' }))); break;
      // 23 Dec: ha-dash switches the Frame now (its frame-art.service, else every 2 min); after the TV steps before it
      case 'frame.update': out.push({ what: `ha-dash: the Frame switched now${st.refresh ? ' (the dashboard drawn again)' : ''}`, chain: 'tv', call: () => frameUpdate(!!st.refresh) }); break;
      case 'atv.app': {
        const late = !tvAwake();
        out.push({ what: `open ${st.id} on the Apple TV${late ? ' (8 s after the TV wakes)' : ''}`, chain: 'tv', call: async () => { if (late) await wait(8000); return roles.appleTv.launch(st.id); } });
        break;
      }
      case 'music.resume': {
        const pl = st.player ?? MUSIC.player, p = music.players.get(pl), add = (st.join ?? []).filter((id) => id !== pl && !(p?.group_members ?? []).includes(id));
        if (add.length) out.push({ what: `group ${add.join(', ')} with ${pl}`, chain: `music:${pl}`, call: () => mp.join(pl, add) });
        if (!playingNow(p)) out.push({ what: `play ${p?.display_name ?? pl}`, chain: `music:${pl}`, call: () => playWithRecovery(() => pcmd('play', {}, pl)) });
        break;
      }
      case 'music.pause.all': out.push(...pausePlan()); break;
      // 23 Dec (the designer): play one item (a radio, a playlist, a favourite) on a speaker; group a preset of speakers
      case 'music.play': {
        const pl = st.player ?? MUSIC.player;
        if (st.shuffle) out.push({ what: `shuffle on ${pl}`, chain: `music:${pl}`, call: () => mp.setShuffle(pl, true) });
        out.push({ what: `play ${st.name ?? st.uri} on ${music.players.get(pl)?.display_name ?? pl}`, chain: `music:${pl}`, call: () => playWithRecovery(() => mp.playMedia(pl, st.uri, 'replace')) });
        break;
      }
      case 'music.group': {
        const g = MUSIC.groups.find((x) => x.name === st.name);
        if (!g) throw new Error(`no speaker group ${st.name}`);
        const [lead, ...rest] = g.players, p = music.players.get(lead), add = rest.filter((id) => !(p?.group_members ?? []).includes(id));
        if (add.length) out.push({ what: `group ${g.name}: ${add.join(', ')} with ${lead}`, chain: `music:${lead}`, call: () => mp.join(lead, add) });
        break;
      }
      // an IR command (ir.devices): { do: ir, device: amp, command: power_on }
      case 'ir': {
        const a = roles.ir.resolve(st.device, st.command); // throws on an unknown device or command
        out.push({ what: `IR ${st.device} ${st.command} (${a.provider === 'ha' ? `${a.action}` : `brain ${a.recipe ? `recipe ${a.recipe}` : `${a.device} / ${a.macro}`}`})`, call: () => roles.ir.send(st.device, st.command) });
        break;
      }
      default: throw new Error(`unknown scene step ${st.do}`);
    }
  }
  if (out.some((s) => /light/.test(s.what ?? ''))) lastStep.clear();
  // a scene's own HA services (a scene, a script, a light) may touch the same lights: then all of them stay in order
  if (out.some((x) => x.chain === 'ha')) for (const x of out) if (x.chain?.startsWith('light:')) x.chain = 'ha';
  return out;
}
/** Quick reply i of DOORBELL.replies on the doorbell's LCD; the message before it comes back after replyMinutes. */
let doorMsg = null; // { was, timer }
export function doorReplyPlan(i) {
  const r = DOORBELL.replies?.[i];
  if (!r) throw new Error(`no doorbell reply ${i}`);
  const was = doorMsg?.was ?? ha.state(DOORBELL.lcdText);
  const out = [r.option
    ? { what: `doorbell LCD: preset "${r.option}"`, chain: 'door', call: () => haP.doorbell.select(DOORBELL.lcdSelect, r.option) }
    : { what: `doorbell LCD: "${r.text}"`, chain: 'door', call: () => haP.doorbell.text(DOORBELL.lcdText, String(r.text).slice(0, 30)) }];
  if (was && !['unknown', 'unavailable'].includes(was)) out.push({ what: `in ${DOORBELL.replyMinutes} min back to "${was}"`, chain: 'door', call: () => {
    clearTimeout(doorMsg?.timer);
    doorMsg = { was, timer: setTimeout(() => { doorMsg = null; haP.doorbell.text(DOORBELL.lcdText, was).catch((e) => console.warn('[door] reset', e.message)); }, DOORBELL.replyMinutes * 60_000) };
    doorMsg.timer.unref?.();
  } });
  return out;
}
// 21 Dec: steps of different chains run side by side; the steps of one chain in order (the TV on before the app opens
// on it; speakers grouped before the play; IR commands all in order, one chain, as one blaster sends them). A step
// without a chain is its own. Was: every step after the one before (a scene waited for each light in turn).
// 23 Dec (the designer): a delay step splits the plan in phases, run one after the other with the pause between;
// plan.stop (a scene's on_error: stop): a phase with a failure ends the scene there.
export async function runPlan(name, plan) {
  let failed = 0;
  const phases = [[]];
  for (const s of plan) { if (s.delay != null) phases.push(s, []); else phases.at(-1).push(s); }
  const steps = plan.filter((s) => s.delay == null).length;
  for (const ph of phases) {
    if (!Array.isArray(ph)) { await wait(ph.delay); continue; }
    const before = failed;
    const chains = new Map();
    ph.forEach((s, i) => { const k = s.chain ?? (/^IR /.test(s.what) ? 'ir' : `#${i}`); if (!chains.has(k)) chains.set(k, []); chains.get(k).push(s); });
    await Promise.all([...chains.values()].map(async (list) => {
      for (const s of list) { try { await s.call(); } catch (e) { failed++; console.warn(`[${name}] ${s.what}: ${e.message}`); } }
    }));
    if (plan.stop && failed > before) { console.warn(`[${name}] stopped after a failed step (on_error: stop)`); break; }
  }
  if (failed) throw new Error(`${failed} of ${steps} steps failed`);
}
