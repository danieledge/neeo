// Music Assistant client: one persistent WebSocket, authed with MA_TOKEN (Vaultwarden "Music Assistant" -> sync-secrets).
// Same approach as ha-dash src/lib/server/ma.ts. MA image URLs are proxied through our own /img route,
// so the remote never needs to reach MA directly.

const MA_URL = (process.env.MA_URL ?? '').replace(/\/$/, '');
const MA_TOKEN = process.env.MA_TOKEN ?? '';

// ── connection ────────────────────────────────────────────────────────
// One socket, opened on demand and kept open:
//  - the handshake (server info -> auth -> auth reply) must finish within 10 s, or the attempt is dropped
//  - heartbeat: if nothing has arrived for 30 s, send `info` (375 bytes, ~70 ms); no answer within 10 s means the
//    socket is dead and is dropped. A half-open TCP connection (MA host rebooted, network blip) never fires `close`,
//    so waiting for close alone could leave every call timing out for minutes.
//  - after a drop: reconnect with backoff (1 s, doubling to 30 s) while anyone is listening, and tell onMaStatus
//    listeners on every up/down change, so the controller resyncs at once instead of at its next poll
let ws = null;
let ready = null;
let seq = 0;
let up = false;
let retryTimer = null;
let backoff = 1000;
const pending = new Map();
const listeners = new Set();
const statusListeners = new Set();

export const maUrl = MA_URL;

// ── Sonos ids (22 Dec) ────────────────────────────────────────────────
// The house config names Sonos rooms by their Sonos id (RINCON_...). Music Assistant 2.11 deletes the Living Room
// player each time the Amp joins the soundbar (Movie) and makes a new one with a random id (pl + 12 hex) when it
// leaves, so after the first Movie switch MA no longer knew RINCON_542A1BE8219A01400 and the remote said "Music is
// offline". The new player still lists the Sonos id among its `protocols`, so this client learns which player owns
// each Sonos id and translates at the boundary: Sonos id -> current player id going out (args), and back coming in
// (results and events). The rest of the server only ever sees the config's ids. A player whose own id is the Sonos
// id needs no entry. Optional (music.sonos_ids, off by default): most houses never see this.
const toMa = new Map(), fromMa = new Map();
let follow = false;
export function followSonosIds(on) { follow = !!on; if (!follow) { toMa.clear(); fromMa.clear(); } }
function forget(playerId) {
  const sonosId = fromMa.get(playerId);
  if (sonosId) { fromMa.delete(playerId); if (toMa.get(sonosId) === playerId) toMa.delete(sonosId); }
}
export function learn(p) {
  if (!follow || !p?.player_id) return;
  if (toMa.has(p.player_id)) { fromMa.delete(toMa.get(p.player_id)); toMa.delete(p.player_id); } // the Sonos id is a player again
  if (!Array.isArray(p.protocols)) return;
  for (const x of p.protocols) {
    if (x?.domain !== 'sonos' || !x.protocol_id || x.protocol_id === p.player_id) continue;
    const was = toMa.get(x.protocol_id);
    if (was && was !== p.player_id) fromMa.delete(was);
    toMa.set(x.protocol_id, p.player_id); fromMa.set(p.player_id, x.protocol_id);
  }
}
/** A copy of v with every string that is exactly a key of map replaced (ids are unique, so nothing else matches). */
export function swapIds(v, map) {
  if (!map.size || v == null) return v;
  if (typeof v === 'string') return map.get(v) ?? v;
  if (Array.isArray(v)) return v.map((x) => swapIds(x, map));
  if (typeof v === 'object') { const o = {}; for (const k in v) o[k] = swapIds(v[k], map); return o; }
  return v;
}
export const _sonosIds = { toMa, fromMa, forget }; // tests
const HANDSHAKE_MS = 10_000, IDLE_MS = 30_000, PING_MS = 10_000;

function setUp(v) {
  if (v === up) return;
  up = v;
  for (const l of statusListeners) { try { l(v); } catch (e) { console.warn('[ma] status listener', e.message); } }
}

function scheduleReconnect() {
  if (retryTimer || (!listeners.size && !statusListeners.size)) return;
  retryTimer = setTimeout(() => { retryTimer = null; connect().catch(() => { /* fail() schedules the next try */ }); }, backoff);
  backoff = Math.min(backoff * 2, 30_000);
}

function connect() {
  if (ready) return ready;
  if (!MA_URL || !MA_TOKEN) return Promise.reject(new Error('MA_URL / MA_TOKEN not set'));
  clearTimeout(retryTimer); retryTimer = null;
  ready = new Promise((resolve, reject) => {
    let sock;
    try { sock = new WebSocket(`${MA_URL.replace(/^http/, 'ws')}/ws`); } catch (e) { ready = null; reject(e); scheduleReconnect(); return; }
    let authed = false, done = false, lastRx = Date.now(), hb = null, pinging = false;
    const fail = (err) => {
      if (done) return;
      done = true;
      clearTimeout(handshake); clearInterval(hb);
      try { sock.close(); } catch { /* already closed */ }
      ws = null; ready = null;
      for (const p of pending.values()) { clearTimeout(p.timer); p.reject(err); }
      pending.clear();
      if (!authed) reject(err);
      else console.warn('[ma] connection lost:', err.message);
      setUp(false);
      scheduleReconnect();
    };
    const handshake = setTimeout(() => fail(new Error('MA handshake timed out')), HANDSHAKE_MS);
    const heartbeat = () => {
      if (pinging || Date.now() - lastRx < IDLE_MS) return;
      pinging = true;
      const id = `hb${++seq}`;
      const done_ = () => { pinging = false; };
      const timer = setTimeout(() => { pending.delete(id); fail(new Error('MA heartbeat timed out')); }, PING_MS);
      pending.set(id, { resolve: done_, reject: done_, timer });
      try { sock.send(JSON.stringify({ message_id: id, command: 'info', args: {} })); } catch (e) { fail(e); }
    };
    sock.onmessage = (ev) => {
      lastRx = Date.now();
      let msg;
      try { msg = JSON.parse(String(ev.data)); } catch { return; }
      if (msg.server_id && !authed) {
        sock.send(JSON.stringify({ message_id: 'auth', command: 'auth', args: { token: MA_TOKEN } }));
        return;
      }
      if (msg.message_id === 'auth') {
        if (msg.error_code) { fail(new Error(`MA auth failed: ${msg.details}`)); return; }
        authed = true; clearTimeout(handshake);
        ws = sock; backoff = 1000;
        hb = setInterval(heartbeat, PING_MS);
        if (!follow) { resolve(); setUp(true); return; }
        // Learn the Sonos ids before anyone calls (at most 5 s), so the first queue / player call already finds its room.
        const lid = `l${++seq}`, finish = () => { resolve(); setUp(true); };
        const lt = setTimeout(() => { pending.delete(lid); finish(); }, 5_000);
        pending.set(lid, { resolve: (r) => { clearTimeout(lt); if (Array.isArray(r)) r.forEach(learn); finish(); }, reject: () => { clearTimeout(lt); finish(); }, timer: lt });
        try { sock.send(JSON.stringify({ message_id: lid, command: 'players/all', args: {} })); } catch { clearTimeout(lt); pending.delete(lid); finish(); }
        return;
      }
      if (msg.event) {
        if (msg.event === 'player_added' || msg.event === 'player_updated') learn(msg.data);
        else if (msg.event === 'player_removed') forget(msg.object_id);
        const out = fromMa.size ? swapIds(msg, fromMa) : msg;
        for (const l of listeners) { try { l(out); } catch (e) { console.warn('[ma] event listener', e.message); } }
        return;
      }
      const p = msg.message_id ? pending.get(msg.message_id) : undefined;
      if (!p) return;
      if (msg.partial) { p.partial = [...(p.partial ?? []), ...(Array.isArray(msg.result) ? msg.result : [])]; return; }
      pending.delete(msg.message_id);
      clearTimeout(p.timer);
      if (msg.error_code) p.reject(new Error(msg.details ?? `MA error ${msg.error_code}`));
      else p.resolve(p.partial && Array.isArray(msg.result) ? [...p.partial, ...msg.result] : msg.result);
    };
    sock.onclose = () => fail(new Error('MA connection closed'));
    sock.onerror = () => { /* onclose follows */ };
  });
  ready.catch(() => { /* callers get the rejection; this only stops an unhandled-rejection warning for background tries */ });
  return ready;
}

// 21 Dec: a player command (players/cmd/*: play, pause, volume, members) waits 5 s, not 15: a player that has not
// answered by then is not going to, and the key's spinner and the next command should not wait on it
export const maTimeout = (command) => (String(command).startsWith('players/cmd/') ? 5_000 : 15_000);
export async function maCall(command, args = {}, timeoutMs = maTimeout(command)) {
  await connect();
  const sock = ws;
  if (!sock || sock.readyState !== WebSocket.OPEN) throw new Error('MA not connected');
  const id = `n${++seq}`;
  const done = (r) => {
    if (command === 'players/all' && Array.isArray(r)) r.forEach(learn);
    else if (command === 'players/get') learn(r);
    return swapIds(r, fromMa);
  };
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`MA ${command} timed out`)); }, timeoutMs);
    pending.set(id, { resolve: (r) => resolve(done(r)), reject, timer });
    try { sock.send(JSON.stringify({ message_id: id, command, args: swapIds(args, toMa) })); }
    catch (e) { clearTimeout(timer); pending.delete(id); reject(e); }
  });
}

/** MA push events (queue_updated, player_updated, ...). Registering keeps the connection up (it reconnects by itself). */
export function onMaEvent(fn) { listeners.add(fn); connect().catch(() => {}); return () => listeners.delete(fn); }
/** Connection up (true) or down (false), on every change. Resync on true: events missed while down are gone. */
export function onMaStatus(fn) { statusListeners.add(fn); return () => statusListeners.delete(fn); }
export const maConnected = () => up;

// ── normalising MA items ──────────────────────────────────────────────
function pickImage(i) {
  const imgs = i?.metadata?.images ?? [];
  return i?.image ?? imgs.find((m) => m.type === 'thumb') ?? imgs[0] ?? i?.album?.image ?? undefined;
}
/** Raw MA image URL (MA image proxy). Our /img route fetches and resizes it. */
export function maImage(i, size = 512) {
  const img = pickImage(i) ?? pickImage(i?.media_item);
  if (!img) return undefined;
  if (img.proxy_id) return `${MA_URL}/imageproxy/${img.proxy_id}?size=${size}`;
  if (img.path && /^https?:/.test(img.path) && !img.provider?.startsWith('file')) return img.path;
  return `${MA_URL}/imageproxy?path=${encodeURIComponent(img.path ?? '')}&provider=${encodeURIComponent(img.provider ?? '')}&size=${size}`;
}
export function toItem(i) {
  const sub = i.artists?.length ? i.artists.map((a) => a.name).join(', ')
    : i.media_type === 'playlist' ? i.owner
    : i.media_type === 'radio' ? 'Radio' : undefined;
  // album / albumUri / artistUri: only a full track (item_by_uri) has them; the item screen uses them for a single track
  return { uri: i.uri, name: i.name, sub, type: i.media_type, itemId: i.item_id, provider: i.provider, image: maImage(i), duration: i.duration,
    ...(i.album?.uri ? { album: i.album.name, albumUri: i.album.uri } : {}), ...(i.artists?.[0]?.uri ? { artistUri: i.artists[0].uri } : {}) };
}

// ── library ───────────────────────────────────────────────────────────
export async function recent(limit = 48) {
  const items = await maCall('music/recently_played_items', { limit, fully_played_only: false });
  return items.map(toItem);
}
export async function library(kind, limit = 120, order = 'last_played') {
  // kind: playlists | albums | artists | radios | tracks
  const items = await maCall(`music/${kind}/library_items`, { limit, order_by: order });
  return items.map(toItem);
}
export async function favourites(limit = 60) {
  const kinds = ['playlists', 'albums', 'radios', 'artists', 'tracks'];
  const all = await Promise.all(kinds.map((k) =>
    maCall(`music/${k}/library_items`, { favorite: true, limit: 30, order_by: 'last_played' }).catch(() => [])));
  return all.flat().slice(0, limit).map(toItem);
}
export async function children(item) {
  // tracks of an album/playlist, albums of an artist
  const args = { item_id: item.itemId, provider_instance_id_or_domain: item.provider };
  if (item.type === 'album') return (await maCall('music/albums/album_tracks', args)).map(toItem);
  if (item.type === 'playlist') return (await maCall('music/playlists/playlist_tracks', args, 30_000)).slice(0, 200).map(toItem);
  if (item.type === 'artist') return (await maCall('music/artists/artist_albums', args)).map(toItem);
  return [];
}
/** Music Assistant's own search (read-only), for the search screen: artists, albums, tracks, playlists and stations
 *  found beyond the library, each as toItem gives it plus `from` (the provider's name, "Spotify" for a Spotify item). */
// 20 Dec: without playlists (and radio) MA answers a 1-3 letter prefix in about 0.3 s, best known first ("bri":
// Britney Spears); with them about 4 s. So the live search asks for these three, and playlists only when filtered
export async function search(query, limit = 8, types = ['artist', 'album', 'track']) {
  const r = await maCall('music/search', { search_query: query, media_types: types, limit }, 8000);
  const from = (i) => { const p = String(i.provider ?? i.provider_mappings?.[0]?.provider_domain ?? ''); return /spotify/i.test(p) ? 'Spotify' : p === 'library' ? 'Library' : p ? p.replace(/--.*$/, '').replace(/^./, (c) => c.toUpperCase()) : ''; };
  return ['artists', 'albums', 'tracks', 'playlists', 'radio'].flatMap((k) => (r?.[k] ?? []).map((i) => ({ ...toItem(i), from: from(i) })));
}
export async function getItem(uri) {
  return toItem(await maCall('music/item_by_uri', { uri }));
}

// ── players and queues ────────────────────────────────────────────────
export async function players() {
  return maCall('players/all');
}
export async function activeQueue(playerId) {
  return maCall('player_queues/get_active_queue', { player_id: playerId });
}
export async function queueItems(queueId, offset = 0, limit = 50) {
  return maCall('player_queues/items', { queue_id: queueId, limit, offset });
}
// Commands (play_media, shuffle, repeat, transfer, set_members, the Spotify recovery ...) are the music role's:
// src/providers/music_assistant.js, through the sink.
