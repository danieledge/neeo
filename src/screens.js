// Screen builder. Every screen is a flat list of positioned elements the NEEO remote's native GUI can draw
// (gui_xml: absolute-positioned buttons with text/icon/image, textViews, images, lines), plus hardware-key
// bindings and swipe actions. The browser simulator renders the same model; a gui_xml writer comes next.
//
// Element types:
//   rect  { x,y,w,h, bg, r }
//   text  { x,y,w,h, text, size, color, align, bold, lines }
//   img   { x,y,w,h, src, r, live (ms refresh) }
//   btn   { x,y,w,h, a, long, text, sub, icon, src, bg, fg, on, r, size, align }
//   bar   { x,y,w,h, v (0..1), color, bg, live? { elapsed, duration, at, playing } }
// Actions: 'go:<screen>', 'back', 'home', any controller action (see controller.run).
// Sizes: xl 40, l 28, m 22, s 18, xs 15 (mapped to the remote's fonts later).

import { ha } from './ha.js';
import { music, lrPlayer, libList, itemInfo, itemChildren, door, b64, tvDisplay, tvAwake, tvExtra, unreliableApp } from './controller.js';
import { SCREEN, MUSIC, APPLE_TV, ATV_STALE_MS, TV, LIGHTS, LIGHT_LEVELS, SCENES, CAMERAS, DOORBELL, ROOM, TIMEZONE, TV_NAME, HAS, cap } from './config.js';
import { img } from './images.js';
import { theme } from './theme.js';
import { atv as atvb, usable as atvUsable, iconFor } from './atv.js';

const W = SCREEN.w, H = SCREEN.h, TOP = SCREEN.header;
const PAD = 16;
// Colours come from the shared Moonlit theme (src/theme.js: ha-dash, wall tablet, Car Thing), refreshed on every
// build so the remote follows day and night with the rest of the house. Roles, as in the Car Thing style guide:
// ink = ink-0 (values, titles), ink2 = ink-1 (body, labels), ink3 = ink-2 (secondary information; ink-3 never carries
// text), accent/on = amber (playing, lights on, selected) with amberInk text on amber fills.
const C = {};
function applyTheme() {
  const t = theme();
  Object.assign(C, {
    theme: t.name, bg: t.bg, card: t.surface, card2: t.surface2, line: t.line, track: t.track,
    ink: t.ink0, ink2: t.ink1, ink3: t.ink2, deco: t.ink3,
    accent: t.amber, on: t.amber, amberInk: t.amberInk, lit: t.lit, litLine: t.litLine,
    blue: t.sky, red: t.bad, green: t.good, violet: t.violet
  });
}
applyTheme();

// ── helpers ──────────────────────────────────────────────────────────
const rgb = (a, f = 1) => (Array.isArray(a) ? '#' + a.map((v) => Math.max(0, Math.min(255, Math.round(v * f))).toString(16).padStart(2, '0')).join('') : undefined);
const fmtTime = (s) => (isFinite(s) && s > 0 ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '');
const ago = (t) => {
  if (!isFinite(t)) return 'never';
  const d = new Date(t), now = new Date();
  const hm = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: TIMEZONE });
  const days = Math.round((new Date(now.toDateString()) - new Date(d.toDateString())) / 86_400_000);
  return days <= 0 ? `Today ${hm}` : days === 1 ? `Yesterday ${hm}` : `${d.toLocaleDateString('en-GB', { weekday: 'long', timeZone: TIMEZONE })} ${hm}`;
};
const pages = (n, per) => Math.max(1, Math.ceil(n / per));
// page number from the screen id, clamped to 0..total-1 (a negative one would slice from the end of the list)
const pageOf = (page, total) => Math.max(0, Math.min(Math.floor(Number(page)) || 0, total - 1));
const COLOURS = ['#e50914', '#ff0000', '#113ccf', '#c9006b', '#00a8e1', '#2ba6de', '#7fbc41', '#e5a00d', '#5e5ce6', '#1db954', '#00a2a2', '#bf5af2'];
const colourFor = (s) => COLOURS[[...s].reduce((a, c) => a + c.charCodeAt(0), 0) % COLOURS.length];

function header(title, { back = 'back', right } = {}) {
  const els = [{ t: 'btn', x: 0, y: TOP, w: 64, h: 56, a: back, icon: 'back', bg: 'transparent', fg: C.ink2, nf: true }];
  els.push({ t: 'text', x: 64, y: TOP + 8, w: W - 128 - (right ? 60 : 0), h: 40, text: title, size: 'l', bold: true, color: C.ink });
  if (right) els.push({ ...right, t: 'btn', x: W - 64 - 8, y: TOP + 4, w: 64, h: 48 });
  return els;
}
function pager(page, total, base, y = H - 72) {
  if (total <= 1) return [];
  return [
    { t: 'btn', x: PAD, y, w: 120, h: 56, a: page > 0 ? `go:${base}/${page - 1}` : 'noop', icon: 'prev', text: '', bg: page > 0 ? C.card2 : C.card, fg: page > 0 ? C.ink : C.ink3, nf: true },
    { t: 'text', x: 140, y: y + 14, w: W - 280, h: 30, text: `${page + 1} of ${total}`, size: 's', align: 'center', color: C.ink3 },
    { t: 'btn', x: W - PAD - 120, y, w: 120, h: 56, a: page < total - 1 ? `go:${base}/${page + 1}` : 'noop', icon: 'next', bg: page < total - 1 ? C.card2 : C.card, fg: page < total - 1 ? C.ink : C.ink3, nf: true }
  ];
}
const pageKeys = (page, total, base) => ({
  // CH+ forward (next page), CH- back: the same direction as next track on Music and +10 s on the Apple TV
  CHUP: page < total - 1 ? `go:${base}/${page + 1}` : 'noop',
  CHDOWN: page > 0 ? `go:${base}/${page - 1}` : 'noop'
});
const pageSwipe = (page, total, base) => ({
  left: page < total - 1 ? `go:${base}/${page + 1}` : undefined,
  right: page > 0 ? `go:${base}/${page - 1}` : 'back'
});

// what the room is playing (MA player)
function nowPlaying() {
  const p = lrPlayer();
  const cm = p?.current_media;
  const src = p?.active_source && p.active_source !== MUSIC.player ? (p.source_list ?? []).find((s) => s.id === p.active_source)?.name ?? p.active_source : null;
  const awake = tvAwake();
  // The Apple TV's sound reaches the Sonos over AirPlay. While the TV is on that is "TV sound"; while it's off an
  // AirPlay session is a ghost (the Sonos keeps the last programme and reads "playing"), as in ha-dash $lib/ha/playing.ts.
  const airplay = p?.active_source === 'airplay';
  const tv = p?.active_source === 'tv' || (airplay && awake);
  const ghost = airplay && !awake;
  const playing = !ghost && (p?.playback_state === 'playing' || p?.state === 'playing');
  const t = tv ? atvNow() : null;
  return {
    p, cm, playing, tv,
    title: tv ? (t.title && t.title !== TV_NAME ? t.title : 'TV sound') : ghost ? 'Nothing playing' : cm?.title ?? (p ? 'Nothing playing' : HAS.ma ? 'Music Assistant offline' : 'Music is offline'),
    // MA down: the last state stays on screen, but say it isn't live (it reconnects by itself)
    sub: p && !music.ok ? (HAS.ma ? 'Music Assistant reconnecting…' : 'Reconnecting…') : tv ? ['From the TV', t.app].filter(Boolean).join(' · ') : ghost ? '' : [cm?.artist, cm?.album].filter(Boolean).join(' · '),
    art: tv || ghost ? undefined : cm?.image_url,
    tvArt: tv ? t.artSrcBig : undefined,
    source: ghost ? null : src,
    vol: Math.round(p?.volume_level ?? 0),
    muted: !!p?.volume_muted,
    elapsed: p?.elapsed_time ?? cm?.elapsed_time ?? 0,
    at: (p?.elapsed_time_last_updated ?? cm?.elapsed_time_last_updated ?? Date.now() / 1000) * 1000,
    duration: tv || ghost ? 0 : cm?.duration ?? 0,
    palette: tv || ghost ? undefined : cm?.palette,
    group: (p?.group_members ?? []).filter((id) => id !== MUSIC.player).map((id) => music.players.get(id)?.display_name ?? id)
  };
}

/** When Home Assistant's Apple TV last heard anything about what is playing (ms), or null: the position's own time
 *  stamp, else the entity's last update. */
function haPlayAt() {
  const t = Date.parse(ha.attr(APPLE_TV.media, 'media_position_updated_at') ?? '') || Date.parse(ha.states.get(APPLE_TV.media)?.last_updated ?? '');
  return Number.isFinite(t) && t > 0 ? t : null;
}
/** What the TV is doing. On/off comes from the AV socket (tvAwake); the details from the native bridge when it's
 *  connected, else HA. Apps that never report Now Playing (Netflix) show the app, or Netflix's title from ha-dash.
 *  Round 10, two rules that go together:
 *   - Playing or not is asked of every source. The bridge only knows the item an app last gave it, and some apps give
 *     none while they play (BBC iPlayer: `playing: null`), so the TV is playing when the bridge's item is, or HA's
 *     Apple TV says `playing`, or the Sonos is playing the TV's sound over AirPlay and the Apple TV has not reported a
 *     pause in the last 20 minutes. An item of the bridge's that is not the one playing (HA names another title, or
 *     none) is a leftover of another app and is not shown.
 *   - A session left behind is not "now": when nothing is playing and the Apple TV has reported no change to its item
 *     for ATV_STALE_MS (20 minutes), the title, second line, artwork and position are dropped, and what is left is the
 *     app (its icon and name) with "Nothing playing" (`idle`). A programme paused less than that ago still shows. */
// the Sonos's AirPlay title and the Apple TV's app, and when each last changed (ms); at start both unknown (0 / now),
// so a title the Sonos already held is not trusted until it changes
const sonosSeen = { title: undefined, at: 0, app: undefined, appAt: 0 };
export function atvNow() {
  const on = tvAwake();
  const disp = tvDisplay();
  const now = Date.now(), fresh = (t) => t != null && now - t <= ATV_STALE_MS;
  const haState = ha.state(APPLE_TV.media), haTitle = ha.attr(APPLE_TV.media, 'media_title'), haAt = haPlayAt();
  const haPlaying = haState === 'playing';
  // the TV's sound on the Sonos (AirPlay). On its own it is the weakest sign: the Sonos can keep a session
  const sonosTv = on && ha.attr(MUSIC.haEntity, 'source') === 'AirPlay' && ha.state(MUSIC.haEntity) === 'playing';
  let app, appId, title, sub, art, progress = null;
  let own = false; // the item shown is itself playing
  let paused = haState === 'paused' && fresh(haAt); // the Apple TV reported a pause, and not long ago
  let at = null; // when the source last said anything about this item (ms); null = not known, so never stale
  if (atvUsable()) {
    const st = atvb.state, pl = st.playing;
    app = st.app?.name; appId = st.app?.id;
    if (pl) {
      title = pl.title; sub = pl.sub ?? ''; own = pl.state === 'playing';
      // the bridge's `at` = its last playstatus push (pyatv pushes only on a change). It starts again when the bridge
      // reconnects, so when HA shows the same programme, also not playing, the older of the two times counts.
      at = pl.at > 0 ? pl.at * 1000 : null;
      if (at != null && haAt != null && haTitle === pl.title && !haPlaying) at = Math.min(at, haAt);
      if (!own && fresh(at)) paused = true;
      if (pl.art) art = (n) => img.atv(pl.art, n);
      if (pl.duration > 0) progress = { elapsed: pl.position ?? 0, duration: pl.duration, at: (pl.at ?? Date.now() / 1000) * 1000, playing: own };
    }
  } else {
    const a = (k) => ha.attr(APPLE_TV.media, k);
    const series = a('media_series_title');
    app = a('app_name') ?? a('source'); appId = a('app_id');
    title = haTitle;
    sub = [series, series && a('media_season') ? `S${a('media_season')} E${a('media_episode')}` : null, !series ? a('media_artist') : null].filter(Boolean).join(' · ');
    own = haPlaying;
    if (a('entity_picture')) art = (n) => img.ent(APPLE_TV.media, n, n, a('entity_picture'));
    if (title || art) at = haAt;
  }
  const playing = own || haPlaying || (sonosTv && !paused);
  // Something plays, but not the item we hold (another app plays and reported nothing, or only the Sonos says so):
  // the item is a leftover and is not shown, unless HA says that very title is the one playing
  if (playing && !own && (title || art) && !(haPlaying && haTitle === title)) { title = (haPlaying && haTitle) || undefined; sub = ''; art = undefined; progress = null; at = null; }
  // a session left behind: none of it is shown (the app's icon and name stand in below)
  const stale = !playing && at != null && !fresh(at);
  if (stale) { title = undefined; sub = ''; art = undefined; progress = null; }
  // No title from the Apple TV: the Sonos gets the programme over AirPlay (ha-dash RoomTv does the same).
  // 17 Dec (device: BBC iPlayer's icon with a YouTube video's title): the Sonos keeps the last title it was given, so
  // an app that reports nothing (iPlayer) inherited the previous app's. Its title counts only once it has changed
  // since the app now in front came up.
  const sTitle = ha.attr(MUSIC.haEntity, 'media_title');
  if (sTitle !== sonosSeen.title) { sonosSeen.title = sTitle; sonosSeen.at = now; }
  if (appId !== sonosSeen.app) { sonosSeen.app = appId; sonosSeen.appAt = now; }
  if (!title && sonosTv && sTitle && sonosSeen.at > sonosSeen.appAt) {
    title = sTitle;
    sub = ha.attr(MUSIC.haEntity, 'media_artist') ?? sub;
  }
  if (unreliableApp(appId)) {
    // stale leftovers from the previous app: never show them. Netflix: ha-dash's watch-history title, if any.
    title = appId === 'com.netflix.Netflix' ? tvExtra.netflix?.title : undefined;
    sub = title ? 'Netflix' : '';
    art = appId === 'com.netflix.Netflix' && tvExtra.netflix?.art ? (n) => img.ma(tvExtra.netflix.art, n) : undefined;
    progress = null;
  }
  // nothing playing: the stale session was dropped and nothing else (the Sonos, Netflix's history) named a programme
  const idle = stale && !title;
  const icon = appId ? iconFor(appId) : undefined;
  const artFor = (n) => (art ? art(n) : icon ? img.ma(icon, n) : undefined);
  // Off: say what the Frame shows instead (ha-dash MoonlitRoomPage frameCaption)
  let offCaption = 'Screen off';
  if (disp.state === 'art') {
    const mode = ha.state(TV.frameScreen);
    const h = new Date().toLocaleString('en-GB', { hour: 'numeric', hour12: false, timeZone: TIMEZONE }) | 0;
    const dash = mode === 'On' || (mode === 'Auto' && h >= 5 && h < 10);
    offCaption = dash ? 'Frame showing the dashboard' : `Frame showing art${tvExtra.painting ? ` · ${tvExtra.painting.title}` : ''}`;
  } else if (disp.state === 'unknown') offCaption = 'Off';
  return {
    on, display: disp.state, watts: disp.watts,
    state: on ? (playing ? 'playing' : 'on') : 'off',
    app, appId,
    title: on ? title || app || TV_NAME : 'TV off',
    sub: on ? sub || (idle ? 'Nothing playing' : '') : offCaption,
    // paused = the Apple TV itself reported a pause in the last 20 minutes (Now playing's TV mode: then the Sonos's
    // own "playing" does not count); idle = nothing playing, the app stands in for a session left behind
    playing: on && playing, paused: on && !playing && paused, idle: on && idle,
    artSrc: on ? artFor(84) : undefined,
    artSrcBig: on ? artFor(288) : undefined,
    artAt: (n) => (on ? artFor(n) : undefined),
    progress: on ? progress : null
  };
}
function lightPct(id) {
  if (ha.state(id) !== 'on') return 0;
  const b = ha.attr(id, 'brightness');
  return b == null ? 100 : Math.round((b / 255) * 100);
}

// Global keys: volume goes to the room's speaker, HOME to the home screen, BACK one screen back.
const KEYS = { VOLUP: 'music.vol+', VOLDOWN: 'music.vol-', MUTE: 'music.mute', HOME: 'home', BACK: 'back' };

// ── focus: the remote's physical arrows and OK ───────────────────────
// One model for every list-like screen (see docs/KNOWLEDGE.md "Arrow keys and focus"):
//  - every button with an action is a focus stop, except those marked nf (header back, pager arrows, the parts of a row)
//  - a row can be ONE stop instead (fo: { ok, left, right, long }): lights (left/right step the level, OK toggles),
//    rooms (left/right volume, OK joins or leaves the group)
//  - each stop's neighbour in each direction is worked out from the layout: the nearest stop that way, preferring
//    ones in line (overlapping rows or columns). Nothing that way: the screen's edge action (turn the page).
//  - fs marks where focus starts; otherwise the first stop in reading order.
// The simulator draws it; for the real remote each stop becomes a variant of the screen with that button framed,
// the arrows ChangeScreen() between variants (local, instant) and OK triggers the stop's action.
function computeFocus(els, edges = {}) {
  const items = [];
  els.forEach((e, i) => {
    if (e.nf) return;
    if (e.fo) items.push({ i, k: e.fo.k ?? e.fo.ok ?? `row${i}`, ok: e.fo.ok, long: e.fo.long, left: e.fo.left, right: e.fo.right, e });
    else if (e.t === 'btn' && e.a && e.a !== 'noop' && e.a !== 'back') items.push({ i, k: e.a + (items.some((x) => x.k === e.a) ? `#${i}` : ''), ok: e.a, long: e.long, then: e.then, e });
  });
  if (!items.length) return null;
  const c = (it) => ({ x: it.e.x + it.e.w / 2, y: it.e.y + it.e.h / 2, x0: it.e.x, x1: it.e.x + it.e.w, y0: it.e.y, y1: it.e.y + it.e.h });
  const pick = (from, dir) => {
    const a = c(from);
    let best = null, bestScore = Infinity;
    for (const it of items) {
      if (it === from) continue;
      const b = c(it);
      // must lie beyond the current box in that direction
      const along = dir === 'down' ? b.y0 - a.y1 + (b.y - a.y) * 0.01 : dir === 'up' ? a.y0 - b.y1 + (a.y - b.y) * 0.01
        : dir === 'right' ? b.x0 - a.x1 + (b.x - a.x) * 0.01 : a.x0 - b.x1 + (a.x - b.x) * 0.01;
      let ahead = dir === 'down' ? b.y > a.y + 4 && b.y0 >= a.y0 + 4 : dir === 'up' ? b.y < a.y - 4 && b.y1 <= a.y1 - 4
        : dir === 'right' ? b.x > a.x + 4 && b.x0 >= a.x0 + 4 : b.x < a.x - 4 && b.x1 <= a.x1 - 4;
      // a stop inside a bigger one (Home's play button on the now-playing card) can move out to it: the rules above
      // only reach a contained box from its container, so LEFT from the play button went nowhere
      if (!ahead && b.x0 <= a.x0 && b.x1 >= a.x1 && b.y0 <= a.y0 && b.y1 >= a.y1) {
        ahead = dir === 'down' ? b.y > a.y + 4 : dir === 'up' ? b.y < a.y - 4 : dir === 'right' ? b.x > a.x + 4 : b.x < a.x - 4;
      }
      if (!ahead) continue;
      // sideways offset; zero while the boxes overlap on the other axis (same row or column)
      const vert = dir === 'up' || dir === 'down';
      const overlap = vert ? Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) : Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      const side = overlap > 0 ? 0 : vert ? Math.abs(b.x - a.x) : Math.abs(b.y - a.y);
      // moving across a row only stays in that row
      if (!vert && overlap <= 0) continue;
      const score = Math.max(0, along) + side * 3 + (vert ? Math.abs(b.x - a.x) * 0.05 : 0);
      if (score < bestScore) { bestScore = score; best = it; }
    }
    return best;
  };
  // the paged list's own items (pl), as opposed to fixed controls above it (header buttons, scenes, play options):
  // paging lands on these, and only the last / first of them turns the page sideways (rule 5: "past the last item").
  // Without this, RIGHT on a grid's top-right cover skipped the rest of the page, and "#first" on Lights page 2
  // focused the header's All-off button.
  const paged = items.filter((it) => it.e.pl);
  const first = paged[0] ?? items[0], last = paged.at(-1) ?? items.at(-1);
  const out = items.map((it) => {
    const nav = {};
    for (const d of ['up', 'down', 'left', 'right']) {
      if (it[d]) { nav[d] = { a: it[d] }; continue; } // row adjusts instead of moving
      const n = pick(it, d);
      const edgeOk = d === 'right' ? it === last : d === 'left' ? it === first : true;
      nav[d] = n ? { to: n.k } : edges[d] && edgeOk ? { a: edges[d] } : null;
    }
    return { k: it.k, el: it.i, ok: it.ok, long: it.long ?? null, then: it.then ?? null, ...nav };
  });
  const start = items.find((it) => it.e.fs) ?? items.find((it) => it.e.y > TOP + 56) ?? items[0];
  return { items: out, start: start.k, first: first.k, last: last.k };
}
/** Paged lists: past the last stop -> next page (focus its first stop); back past the first -> previous page (its last). */
function pageEdges(page, total, base) {
  return {
    down: page < total - 1 ? `go:${base}/${page + 1}#first` : null, right: page < total - 1 ? `go:${base}/${page + 1}#first` : null,
    up: page > 0 ? `go:${base}/${page - 1}#last` : null, left: page > 0 ? `go:${base}/${page - 1}#last` : null
  };
}

// ── screens ──────────────────────────────────────────────────────────
const builders = {
  async home() {
    const np = nowPlaying();
    const tv = atvNow();
    const els = [];
    // clock line
    const now = new Date();
    els.push({ t: 'text', x: PAD, y: TOP + 6, w: 300, h: 44, text: now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: TIMEZONE }), size: 'xl', bold: true, color: C.ink });
    els.push({ t: 'text', x: W - 220 - PAD, y: TOP + 18, w: 220, h: 24, text: now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short', timeZone: TIMEZONE }), size: 's', align: 'right', color: C.ink3 });

    // now playing card
    let y = TOP + 64;
    els.push({ t: 'btn', x: PAD, y, w: W - 2 * PAD, h: 144, a: 'go:music', fs: true, bg: rgb(np.palette?.background_dark) ?? C.card, r: 18 });
    els.push(np.art ? { t: 'img', x: PAD + 12, y: y + 12, w: 120, h: 120, src: img.ma(np.art, 120), r: 10 } : { t: 'btn', x: PAD + 12, y: y + 12, w: 120, h: 120, icon: np.tv ? 'tv' : 'music', bg: C.card2, fg: C.ink3, r: 10 });
    els.push({ t: 'text', x: PAD + 148, y: y + 18, w: 210, h: 18, text: np.playing ? `Playing · ${cap(ROOM.nameLower)}` : cap(ROOM.nameLower), size: 'label', bold: true, color: np.playing ? C.accent : C.ink3 });
    els.push({ t: 'text', x: PAD + 148, y: y + 42, w: 210, h: 60, text: np.title, size: 'm', bold: true, color: C.ink, lines: 2 });
    els.push({ t: 'text', x: PAD + 148, y: y + 102, w: 210, h: 24, text: np.sub, size: 's', color: C.ink2 });
    els.push({ t: 'btn', x: W - PAD - 84, y: y + 36, w: 72, h: 72, a: 'music.toggle', icon: np.playing ? 'pause' : 'play', bg: C.accent, fg: C.amberInk, r: 36 });

    // Apple TV strip
    y += 160;
    els.push({ t: 'btn', x: PAD, y, w: W - 2 * PAD, h: 84, a: 'go:atv', bg: C.card, r: 18 });
    els.push({ t: 'btn', x: PAD + 12, y: y + 12, w: 60, h: 60, icon: 'tv', bg: C.card2, fg: tv.on ? C.blue : C.ink3, r: 14 });
    els.push({ t: 'text', x: PAD + 86, y: y + 14, w: 280, h: 28, text: tv.on ? tv.title : 'TV off', size: 'm', bold: true, color: C.ink });
    els.push({ t: 'text', x: PAD + 86, y: y + 44, w: 280, h: 24, text: tv.on ? [tv.app !== tv.title ? tv.app : null, tv.playing ? 'playing' : 'paused'].filter(Boolean).join(' · ') : tv.sub, size: 's', color: C.ink3 });
    els.push({ t: 'btn', x: W - PAD - 72, y: y + 12, w: 60, h: 60, a: 'atv.power', icon: 'power', bg: C.card2, fg: tv.on ? C.green : C.ink3, r: 30 });

    // tiles
    y += 100;
    const lightsOn = LIGHTS.filter((l) => ha.state(l.id) === 'on').length;
    const tiles = [
      { name: 'Library', sub: 'Playlists, albums', icon: 'library', a: 'go:lib', colour: C.card, tint: C.accent },
      { name: 'Queue', sub: `${Math.max(0, (music.queue?.items ?? 0) - (music.queue?.current_index ?? 0) - 1)} up next`, icon: 'queue', a: 'go:queue/0', colour: C.card, tint: C.blue },
      { name: 'Lights', sub: lightsOn ? `${lightsOn} on` : 'All off', icon: 'light', a: 'go:lights/0', colour: lightsOn ? C.lit : C.card, tint: C.accent },
      { name: 'Cameras', sub: `Door ${ago(door.ringAt).replace('Today ', '')}`, icon: 'camera', a: 'go:cams', colour: C.card, tint: C.green }
    ];
    const tw = (W - 2 * PAD - 12) / 2, th = 116;
    tiles.forEach((t, i) => {
      const x = PAD + (i % 2) * (tw + 12), ty = y + Math.floor(i / 2) * (th + 12);
      els.push({ t: 'btn', x, y: ty, w: tw, h: th, a: t.a, bg: t.colour, r: 18 });
      els.push({ t: 'btn', x: x + 10, y: ty + 10, w: 52, h: 52, icon: t.icon, bg: 'transparent', fg: t.tint ?? C.ink });
      els.push({ t: 'text', x: x + 16, y: ty + 62, w: tw - 28, h: 26, text: t.name, size: 'm', bold: true, color: C.ink });
      els.push({ t: 'text', x: x + 16, y: ty + 88, w: tw - 28, h: 20, text: t.sub, size: 'xs', color: C.ink2 });
    });

    // scenes
    y += 2 * (th + 12) + 4;
    const sc = [...SCENES.slice(0, 5), { id: 'off', name: 'All off' }];
    const sw = (W - 2 * PAD - 16) / 3;
    sc.forEach((s, i) => els.push({ t: 'btn', x: PAD + (i % 3) * (sw + 8), y: y + Math.floor(i / 3) * 72, w: sw, h: 64, a: s.id === 'off' ? 'lights.off' : `scene:${s.id}`, text: s.name, icon: s.id === 'off' ? 'power' : 'scene', bg: C.card, fg: C.ink, r: 14, size: 's' }));

    return {
      title: 'Home', deps: ['home', 'music', 'atv', 'lights', 'door', 'queue'], els,
      keys: { ...KEYS, CHUP: 'music.next', CHDOWN: 'music.prev', MENU: 'go:lights/0' },
      swipe: { left: 'go:music' }
    };
  },

  async music() {
    const np = nowPlaying();
    const bg = rgb(np.palette?.background_dark, 0.8) ?? C.bg;
    const els = [{ t: 'rect', x: 0, y: TOP, w: W, h: H - TOP, bg }];
    els.push(...header(np.group.length ? `${ROOM.name} + ${np.group.join(', ')}` : ROOM.name, { right: { a: 'go:rooms/0', icon: 'rooms', bg: 'transparent', fg: C.ink2 } }));
    const A = 288, ax = (W - A) / 2, ay = TOP + 60;
    els.push(np.art || np.tvArt ? { t: 'img', x: ax, y: ay, w: A, h: A, src: np.art ? img.ma(np.art, A) : np.tvArt, r: 14 } : { t: 'btn', x: ax, y: ay, w: A, h: A, icon: np.tv ? 'tv' : 'music', bg: C.card2, fg: C.ink3, r: 10, a: np.tv ? 'noop' : 'go:lib' });
    let y = ay + A + 14;
    els.push({ t: 'text', x: PAD + 8, y, w: W - 2 * PAD - 16, h: 34, text: np.title, size: 'l', bold: true, color: C.ink, align: 'center' });
    els.push({ t: 'text', x: PAD + 8, y: y + 38, w: W - 2 * PAD - 16, h: 26, text: np.sub || np.source || '', size: 's', color: C.ink2, align: 'center' });
    y += 72;
    if (np.duration > 0) {
      els.push({ t: 'bar', x: PAD + 16, y, w: W - 2 * PAD - 32, h: 6, v: Math.min(1, np.elapsed / np.duration), color: C.accent, bg: C.track, live: { elapsed: np.elapsed, duration: np.duration, at: np.at, playing: np.playing } });
      els.push({ t: 'text', x: PAD + 16, y: y + 10, w: 100, h: 20, text: fmtTime(np.elapsed), size: 'xs', color: C.ink3, live: 'elapsed' });
      els.push({ t: 'text', x: W - PAD - 116, y: y + 10, w: 100, h: 20, text: fmtTime(np.duration), size: 'xs', color: C.ink3, align: 'right' });
    }
    y += 36;
    els.push({ t: 'btn', x: 64, y: y + 8, w: 80, h: 80, a: 'music.prev', icon: 'prev', bg: 'transparent', fg: C.ink });
    els.push({ t: 'btn', x: (W - 104) / 2, y, w: 104, h: 104, a: 'music.toggle', icon: np.playing ? 'pause' : 'play', bg: C.accent, fg: C.amberInk, r: 52 });
    els.push({ t: 'btn', x: W - 144, y: y + 8, w: 80, h: 80, a: 'music.next', icon: 'next', bg: 'transparent', fg: C.ink });
    y += 114;
    const q = music.queue;
    const row = [
      { a: 'music.shuffle', icon: 'shuffle', on: !!q?.shuffle_enabled },
      { a: 'music.repeat', icon: q?.repeat_mode === 'one' ? 'repeat1' : 'repeat', on: !!q?.repeat_mode && q.repeat_mode !== 'off' },
      { a: 'music.vol-', icon: 'vol-' },
      { a: 'music.mute', text: np.muted ? 'Muted' : `${np.vol}`, on: np.muted, size: 'm' },
      { a: 'music.vol+', icon: 'vol+' }
    ];
    const bw = (W - 2 * PAD - 4 * 8) / 5;
    row.forEach((b, i) => els.push({ t: 'btn', x: PAD + i * (bw + 8), y, w: bw, h: 60, bg: b.on ? C.accent : C.card2, fg: b.on ? C.amberInk : C.ink, r: 14, ...b }));
    y = H - 72;
    const nav = [
      { text: 'Library', icon: 'library', a: 'go:lib' },
      { text: 'Queue', icon: 'queue', a: 'go:queue/0' },
      { text: 'Rooms', icon: 'rooms', a: 'go:rooms/0' },
      { text: 'TV sound', icon: 'tv', a: 'music.tvaudio', on: np.tv }
    ];
    const nw = (W - 2 * PAD - 3 * 8) / 4;
    nav.forEach((b, i) => els.push({ t: 'btn', x: PAD + i * (nw + 8), y, w: nw, h: 60, bg: b.on ? C.accent : C.card2, fg: b.on ? C.amberInk : C.ink, r: 14, size: 'xs', ...b }));
    return {
      // with TV sound the title and artwork come from the Apple TV, so its changes redraw this screen too
      title: 'Music', bg, deps: np.tv ? ['music', 'atv'] : ['music'], els,
      direct: true,
      keys: { ...KEYS, OK: 'music.toggle', CHUP: 'music.next', CHDOWN: 'music.prev', LEFT: 'music.prev', RIGHT: 'music.next', UP: 'go:queue/0', DOWN: 'go:lib', MENU: 'go:rooms/0' },
      swipe: { left: 'go:queue/0', right: 'back' }
    };
  },

  async lib() {
    const kinds = [
      { k: 'recent', name: 'Recently played' }, { k: 'favourites', name: 'Favourites' },
      { k: 'playlists', name: 'Playlists' }, { k: 'albums', name: 'Albums' },
      { k: 'artists', name: 'Artists' }, { k: 'radios', name: 'Radio' }
    ];
    const lists = await Promise.all(kinds.map((x) => libList(x.k).catch(() => [])));
    const shown = kinds.map((x, i) => ({ ...x, items: lists[i] })).filter((x) => x.items.length);
    const els = [...header('Library')];
    const tw = (W - 2 * PAD - 12) / 2, th = 200;
    shown.forEach((x, i) => {
      const cx = PAD + (i % 2) * (tw + 12), cy = TOP + 68 + Math.floor(i / 2) * (th + 12);
      const cover = x.items.find((it) => it.image)?.image;
      els.push({ t: 'btn', x: cx, y: cy, w: tw, h: th, a: `go:list/${x.k}/0`, src: cover ? img.ma(cover, Math.round(tw), th) : undefined, bg: C.card, r: 18 });
      els.push({ t: 'rect', x: cx, y: cy + th - 58, w: tw, h: 58, bg: 'rgba(0,0,0,0.72)', r: 18 });
      els.push({ t: 'text', x: cx + 14, y: cy + th - 52, w: tw - 28, h: 26, text: x.name, size: 'm', bold: true, color: C.ink });
      els.push({ t: 'text', x: cx + 14, y: cy + th - 26, w: tw - 28, h: 20, text: `${x.items.length}${x.items.length >= 240 ? '+' : ''} items`, size: 'xs', color: C.ink2 });
    });
    if (!shown.length) els.push({ t: 'text', x: PAD, y: TOP + 120, w: W - 2 * PAD, h: 60, text: 'Music Assistant is not answering', size: 'm', align: 'center', color: C.ink3 });
    return { title: 'Library', deps: [], els, keys: { ...KEYS }, swipe: { right: 'back' } };
  },

  // list/<kind>/<page>: a grid of covers, 6 per page
  async list(kind, page = '0') {
    const names = { recent: 'Recently played', favourites: 'Favourites', playlists: 'Playlists', albums: 'Albums', artists: 'Artists', radios: 'Radio' };
    if (!Object.hasOwn(names, kind)) throw new Error('unknown list'); // not passed on to MA as music/<kind>/library_items
    const items = await libList(kind);
    const PER = 6, pg = pageOf(page, pages(items.length, PER)), total = pages(items.length, PER);
    const els = [...header(names[kind] ?? kind)];
    const tw = (W - 2 * PAD - 12) / 2, iw = tw, ih = 148, th = ih + 50;
    items.slice(pg * PER, pg * PER + PER).forEach((it, i) => {
      const cx = PAD + (i % 2) * (tw + 12), cy = TOP + 64 + Math.floor(i / 2) * (th + 8);
      const container = ['album', 'playlist', 'artist'].includes(it.type);
      const a = container ? `go:item/${b64.enc(it.uri)}/0` : `play:play:${b64.enc(it.uri)}`;
      els.push({ t: 'btn', x: cx, y: cy, w: iw, h: ih, a, pl: true, long: `play:add:${b64.enc(it.uri)}`, src: it.image ? img.ma(it.image, Math.round(iw), ih) : undefined, icon: it.image ? undefined : 'music', bg: C.card, fg: C.ink3, r: it.type === 'artist' ? 80 : 12 });
      els.push({ t: 'text', x: cx + 2, y: cy + ih + 6, w: iw - 4, h: 22, text: it.name, size: 's', bold: true, color: C.ink });
      els.push({ t: 'text', x: cx + 2, y: cy + ih + 28, w: iw - 4, h: 18, text: it.sub ?? '', size: 'xs', color: C.ink3 });
    });
    els.push(...pager(pg, total, `list/${kind}`));
    return { title: names[kind], deps: [], els, keys: { ...KEYS, ...pageKeys(pg, total, `list/${kind}`) }, edges: pageEdges(pg, total, `list/${kind}`), swipe: pageSwipe(pg, total, `list/${kind}`) };
  },

  // item/<b64 uri>/<page>: album, playlist or artist: play options and its tracks
  async item(enc, page = '0') {
    const uri = b64.dec(enc);
    const it = await itemInfo(uri);
    const kids = await itemChildren(uri);
    const tracks = kids.tracks;
    const els = [...header(it.type === 'artist' ? 'Artist' : it.type === 'album' ? 'Album' : 'Playlist')];
    let y = TOP + 64;
    els.push(it.image ? { t: 'img', x: PAD, y, w: 140, h: 140, src: img.ma(it.image, 140), r: it.type === 'artist' ? 70 : 12 } : { t: 'btn', x: PAD, y, w: 140, h: 140, icon: 'music', bg: C.card, fg: C.ink3, r: 14 });
    els.push({ t: 'text', x: PAD + 156, y: y + 6, w: W - 2 * PAD - 156, h: 64, text: it.name, size: 'm', bold: true, color: C.ink, lines: 2 });
    els.push({ t: 'text', x: PAD + 156, y: y + 72, w: W - 2 * PAD - 156, h: 22, text: it.sub ?? '', size: 's', color: C.ink2 });
    els.push({ t: 'text', x: PAD + 156, y: y + 100, w: W - 2 * PAD - 156, h: 22, text: it.type === 'artist' ? `${tracks.length} top tracks` : `${tracks.length} tracks`, size: 'xs', color: C.ink3 });
    y += 156;
    const acts = [
      { text: 'Play', icon: 'play', a: `play:play:${enc}`, on: true },
      { text: 'Shuffle', icon: 'shuffle', a: `play:shuffle:${enc}` },
      { text: 'Next', icon: 'queue', a: `play:next:${enc}` },
      { text: 'Add', icon: 'plus', a: `play:add:${enc}` }
    ];
    const bw = (W - 2 * PAD - 3 * 8) / 4;
    acts.forEach((b, i) => els.push({ t: 'btn', x: PAD + i * (bw + 8), y, w: bw, h: 60, bg: b.on ? C.accent : C.card2, fg: b.on ? C.amberInk : C.ink, r: 14, size: 'xs', ...b }));
    y += 76;
    if (it.type === 'artist' && kids.albums.length) {
      els.push({ t: 'btn', x: PAD, y, w: W - 2 * PAD, h: 52, a: `go:albums/${enc}/0`, text: `Albums (${kids.albums.length})`, icon: 'library', bg: C.card, fg: C.ink, r: 14, size: 's' });
      y += 64;
    }
    const RH = 64, PER = Math.floor((H - 80 - y) / RH), total = pages(tracks.length, PER), pg = pageOf(page, total);
    const container = it.type === 'artist' ? null : enc;
    tracks.slice(pg * PER, pg * PER + PER).forEach((tr, i) => {
      const ry = y + i * RH, n = pg * PER + i + 1;
      const a = container ? `playfrom:${container}:${b64.enc(tr.uri)}` : `play:play:${b64.enc(tr.uri)}`;
      els.push({ t: 'btn', x: PAD, y: ry, w: W - 2 * PAD, h: RH - 6, a, pl: true, long: `play:add:${b64.enc(tr.uri)}`, bg: C.card, r: 10 });
      els.push({ t: 'text', x: PAD + 8, y: ry + 16, w: 36, h: 24, text: String(n), size: 's', color: C.ink3, align: 'center' });
      els.push({ t: 'text', x: PAD + 52, y: ry + 6, w: W - 2 * PAD - 120, h: 24, text: tr.name, size: 's', bold: true, color: C.ink });
      els.push({ t: 'text', x: PAD + 52, y: ry + 32, w: W - 2 * PAD - 120, h: 20, text: tr.sub ?? '', size: 'xs', color: C.ink3 });
      els.push({ t: 'text', x: W - PAD - 64, y: ry + 18, w: 56, h: 20, text: fmtTime(tr.duration), size: 'xs', color: C.ink3, align: 'right' });
    });
    els.push(...pager(pg, total, `item/${enc}`));
    return { title: it.name, deps: [], els, keys: { ...KEYS, ...pageKeys(pg, total, `item/${enc}`) }, edges: pageEdges(pg, total, `item/${enc}`), swipe: pageSwipe(pg, total, `item/${enc}`) };
  },

  // albums/<b64 artist uri>/<page>
  async albums(enc, page = '0') {
    const kids = await itemChildren(b64.dec(enc));
    const items = kids.albums;
    const PER = 6, total = pages(items.length, PER), pg = pageOf(page, total);
    const els = [...header('Albums')];
    const tw = (W - 2 * PAD - 12) / 2, ih = 148, th = ih + 50;
    items.slice(pg * PER, pg * PER + PER).forEach((it, i) => {
      const cx = PAD + (i % 2) * (tw + 12), cy = TOP + 64 + Math.floor(i / 2) * (th + 8);
      els.push({ t: 'btn', x: cx, y: cy, w: tw, h: ih, a: `go:item/${b64.enc(it.uri)}/0`, pl: true, long: `play:add:${b64.enc(it.uri)}`, src: it.image ? img.ma(it.image, Math.round(tw), ih) : undefined, icon: it.image ? undefined : 'music', bg: C.card, fg: C.ink3, r: 14 });
      els.push({ t: 'text', x: cx + 2, y: cy + ih + 6, w: tw - 4, h: 22, text: it.name, size: 's', bold: true, color: C.ink });
      els.push({ t: 'text', x: cx + 2, y: cy + ih + 28, w: tw - 4, h: 18, text: it.sub ?? '', size: 'xs', color: C.ink3 });
    });
    els.push(...pager(pg, total, `albums/${enc}`));
    return { title: 'Albums', deps: [], els, keys: { ...KEYS, ...pageKeys(pg, total, `albums/${enc}`) }, edges: pageEdges(pg, total, `albums/${enc}`), swipe: pageSwipe(pg, total, `albums/${enc}`) };
  },

  // queue/<page>
  async queue(page = '0') {
    const q = music.queue;
    const items = music.queueItems ?? [];
    const cur = q?.current_index ?? 0;
    const RH = 76, top = TOP + 132, PER = Math.floor((H - 84 - top) / RH), total = pages(items.length, PER), pg = pageOf(page, total);
    const els = [...header('Queue', { right: { a: 'go:music', icon: 'music', bg: 'transparent', fg: C.ink2 } })];
    const ctl = [
      { text: 'Shuffle', icon: 'shuffle', a: 'music.shuffle', on: !!q?.shuffle_enabled },
      { text: q?.repeat_mode === 'one' ? 'Repeat 1' : 'Repeat', icon: 'repeat', a: 'music.repeat', on: !!q?.repeat_mode && q.repeat_mode !== 'off' },
      { text: 'Clear', icon: 'clear', a: 'music.clear' }
    ];
    const bw = (W - 2 * PAD - 16) / 3;
    ctl.forEach((b, i) => els.push({ t: 'btn', x: PAD + i * (bw + 8), y: TOP + 60, w: bw, h: 56, bg: b.on ? C.accent : C.card2, fg: b.on ? C.amberInk : C.ink, r: 14, size: 'xs', ...b }));
    if (!items.length) els.push({ t: 'text', x: PAD, y: top + 40, w: W - 2 * PAD, h: 40, text: 'The queue is empty', size: 'm', align: 'center', color: C.ink3 });
    items.slice(pg * PER, pg * PER + PER).forEach((qi, i) => {
      const idx = (music.queueStart ?? 0) + pg * PER + i;
      const m = qi.media_item ?? qi;
      const now = idx === cur;
      const ry = top + i * RH;
      const src = img.ma(pickMaImage(qi), 60);
      els.push({ t: 'btn', x: PAD, y: ry, w: W - 2 * PAD, h: RH - 8, a: `queue.jump:${idx}`, pl: true, fs: now, bg: now ? C.accent : C.card, r: 14 });
      els.push(src ? { t: 'img', x: PAD + 6, y: ry + 6, w: 56, h: 56, src, r: 8 } : { t: 'btn', x: PAD + 6, y: ry + 6, w: 56, h: 56, icon: 'music', bg: C.card2, fg: C.ink3, r: 8 });
      els.push({ t: 'text', x: PAD + 74, y: ry + 8, w: W - 2 * PAD - 140, h: 26, text: m.name ?? qi.name, size: 's', bold: true, color: now ? C.amberInk : C.ink });
      els.push({ t: 'text', x: PAD + 74, y: ry + 36, w: W - 2 * PAD - 140, h: 22, text: now ? 'Now playing' : (m.artists ?? []).map((a) => a.name).join(', '), size: 'xs', color: now ? C.amberInk : C.ink3 });
      els.push({ t: 'text', x: W - PAD - 64, y: ry + 24, w: 56, h: 20, text: fmtTime(qi.duration), size: 'xs', color: now ? C.amberInk : C.ink3, align: 'right' });
    });
    els.push(...pager(pg, total, 'queue'));
    return { title: 'Queue', deps: ['queue'], els, keys: { ...KEYS, ...pageKeys(pg, total, 'queue') }, edges: pageEdges(pg, total, 'queue'), swipe: { ...pageSwipe(pg, total, 'queue'), right: pg > 0 ? `go:queue/${pg - 1}` : 'go:music' } };
  },

  // rooms/<page>: every speaker; join/leave the room's group, move music, per-room volume
  async rooms(page = '0') {
    const lr = lrPlayer();
    const members = new Set(lr?.group_members ?? []);
    const ids = MUSIC.rooms.map((r) => r.id);
    if (MUSIC.roomsFromMa) {
      for (const p of music.players.values()) {
        if (!ids.includes(p.player_id) && p.available && p.enabled !== false && !p.hide_in_ui && p.provider === 'sonos') ids.push(p.player_id);
      }
    }
    const rooms = ids.map((id) => music.players.get(id)).filter((p) => p?.available);
    const RH = 132, top = TOP + 64, PER = Math.floor((H - 84 - top) / RH), total = pages(rooms.length, PER), pg = pageOf(page, total);
    const els = [...header('Rooms')];
    rooms.slice(pg * PER, pg * PER + PER).forEach((p, i) => {
      const ry = top + i * RH, isLr = p.player_id === MUSIC.player;
      const inGroup = members.has(p.player_id) && !isLr;
      const playing = p.playback_state === 'playing' || p.state === 'playing';
      const cm = p.current_media;
      els.push({ t: 'rect', x: PAD, y: ry, w: W - 2 * PAD, h: RH - 10, bg: isLr ? C.lit : C.card, r: 18, fs: i === 0, pl: true,
        fo: { k: p.player_id, ok: isLr ? `room.toggle:${p.player_id}` : inGroup ? `room.leave:${p.player_id}` : `room.join:${p.player_id}`,
          long: isLr ? null : playing ? `room.take:${p.player_id}` : `room.send:${p.player_id}`, left: `room.vol-:${p.player_id}`, right: `room.vol+:${p.player_id}` } });
      els.push({ t: 'text', x: PAD + 14, y: ry + 10, w: 260, h: 28, text: p.display_name ?? p.name, size: 'm', bold: true, color: C.ink });
      els.push({ t: 'text', x: PAD + 14, y: ry + 40, w: 270, h: 22, text: playing ? `${cm?.title ?? 'Playing'}${cm?.artist ? ' · ' + cm.artist : ''}` : inGroup ? `With the ${ROOM.nameLower}` : p.synced_to ? 'Grouped' : 'Idle', size: 'xs', color: playing ? C.accent : C.ink3 });
      els.push({ t: 'btn', x: W - PAD - 64, y: ry + 10, w: 52, h: 52, a: `room.toggle:${p.player_id}`, nf: true, icon: playing ? 'pause' : 'play', bg: C.card2, fg: C.ink, r: 26 });
      const by = ry + 70;
      if (!isLr) {
        els.push({ t: 'btn', x: PAD + 10, y: by, w: 116, h: 46, a: inGroup ? `room.leave:${p.player_id}` : `room.join:${p.player_id}`, text: inGroup ? 'Leave' : 'Join', nf: true, bg: inGroup ? C.accent : C.card2, fg: inGroup ? C.amberInk : C.ink, r: 14, size: 's' });
        els.push({ t: 'btn', x: PAD + 134, y: by, w: 116, h: 46, a: playing ? `room.take:${p.player_id}` : `room.send:${p.player_id}`, text: playing ? 'Bring here' : 'Send here', nf: true, bg: C.card2, fg: C.ink, r: 14, size: 's' });
      }
      els.push({ t: 'btn', x: W - PAD - 196, y: by, w: 56, h: 46, a: `room.vol-:${p.player_id}`, nf: true, icon: 'vol-', bg: C.card2, fg: C.ink, r: 14 });
      els.push({ t: 'text', x: W - PAD - 136, y: by + 10, w: 60, h: 26, text: p.volume_muted ? 'Muted' : String(Math.round(p.volume_level ?? 0)), size: 's', align: 'center', color: C.ink });
      els.push({ t: 'btn', x: W - PAD - 70, y: by, w: 56, h: 46, a: `room.vol+:${p.player_id}`, nf: true, icon: 'vol+', bg: C.card2, fg: C.ink, r: 14 });
    });
    els.push(...pager(pg, total, 'rooms'));
    return { title: 'Rooms', deps: ['rooms', 'music'], els, keys: { ...KEYS, ...pageKeys(pg, total, 'rooms') }, edges: { up: pageEdges(pg, total, 'rooms').up, down: pageEdges(pg, total, 'rooms').down }, swipe: pageSwipe(pg, total, 'rooms') };
  },

  // atv: "remote mode". The remote's own d-pad and OK go straight to the Apple TV (hold = long press), BACK is Menu,
  // MENU is the Apple TV's Home (hold: Control Centre). The screen shows what's on and the buttons with no physical key.
  async atv() {
    const tv = atvNow();
    const els = [...header(TV_NAME, { right: { a: 'atv.power', icon: 'power', bg: 'transparent', fg: tv.on ? C.green : C.ink3 } })];
    let y = TOP + 64;
    const A = 248, art = tv.artAt(A);
    els.push(art ? { t: 'img', x: (W - A) / 2, y, w: A, h: A, src: art, r: 18 } : { t: 'btn', x: (W - A) / 2, y, w: A, h: A, icon: 'tv', bg: C.card, fg: tv.on ? C.blue : C.ink3, r: 18 });
    y += A + 14;
    els.push({ t: 'text', x: PAD, y, w: W - 2 * PAD, h: 64, text: tv.title, size: 'l', bold: true, color: C.ink, align: 'center', lines: 2 });
    y += 68;
    els.push({ t: 'text', x: PAD, y, w: W - 2 * PAD, h: 24, text: tv.on ? [tv.app !== tv.title ? tv.app : null, tv.sub].filter(Boolean).join(' · ') : tv.sub, size: 's', color: C.ink2, align: 'center' });
    y += 34;
    if (tv.progress) {
      els.push({ t: 'bar', x: PAD + 16, y, w: W - 2 * PAD - 32, h: 6, v: Math.min(1, tv.progress.elapsed / tv.progress.duration), color: C.accent, bg: C.track, live: tv.progress });
      els.push({ t: 'text', x: PAD + 16, y: y + 12, w: 100, h: 20, text: fmtTime(tv.progress.elapsed), size: 'xs', color: C.ink3, live: 'elapsed' });
      els.push({ t: 'text', x: W - PAD - 116, y: y + 12, w: 100, h: 20, text: fmtTime(tv.progress.duration), size: 'xs', color: C.ink3, align: 'right' });
    }
    y += 44;
    // transport: the remote has no play key, so play/pause is the hero here
    if (!tv.idle) els.push({ t: 'btn', x: (W - 88) / 2 - 112, y: y + 8, w: 72, h: 72, a: 'atv:rew', icon: 'rew', bg: C.card2, fg: C.ink, r: 36 });
    els.push(tv.on
      ? { t: 'btn', x: (W - 88) / 2, y, w: 88, h: 88, a: 'atv:play_pause', icon: tv.playing ? 'pause' : 'play', bg: C.accent, fg: C.amberInk, r: 44 }
      : { t: 'btn', x: (W - 88) / 2, y, w: 88, h: 88, a: 'atv.power', icon: 'power', bg: C.accent, fg: C.amberInk, r: 44 });
    if (!tv.idle) els.push({ t: 'btn', x: (W + 88) / 2 + 40, y: y + 8, w: 72, h: 72, a: 'atv:fwd', icon: 'fwd', bg: C.card2, fg: C.ink, r: 36 });
    y += 104;
    const row = [
      { icon: 'home', text: 'Home', a: 'atv:home' },
      { icon: 'apps', text: 'Apps', a: 'go:apps/0' },
      { icon: 'scene', text: 'Control Centre', a: 'atv:cc' }
    ];
    const bw = (W - 2 * PAD - 16) / 3;
    row.forEach((b, i) => els.push({ t: 'btn', x: PAD + i * (bw + 8), y, w: bw, h: 64, bg: C.card2, fg: C.ink, r: 14, size: 'xs', ...b }));
    els.push({ t: 'text', x: PAD, y: H - 40, w: W - 2 * PAD, h: 20, text: 'Arrows · OK · hold for long press · Back = Menu', size: 'label', align: 'center', color: C.ink3 });
    return {
      title: TV_NAME, deps: ['atv'], els, direct: true,
      keys: {
        ...KEYS, VOLUP: 'atv.vol+', VOLDOWN: 'atv.vol-', MUTE: 'atv.mute',
        UP: 'atv:up', DOWN: 'atv:down', LEFT: 'atv:left', RIGHT: 'atv:right', OK: 'atv:ok',
        BACK: 'atv:menu', MENU: 'atv:home', CHUP: 'atv:fwd', CHDOWN: 'atv:rew', POWER: 'atv.power'
      },
      // held physical keys: a long press on the Apple TV
      keysLong: { UP: 'atvh:up', DOWN: 'atvh:down', LEFT: 'atvh:left', RIGHT: 'atvh:right', OK: 'atvh:ok', BACK: 'atvh:menu', MENU: 'atv:cc' },
      swipe: { left: 'go:apps/0' }
    };
  },

  // apps/<page>: app launcher, favourites first
  async apps(page = '0') {
    // the bridge's real app list (bundle ids, App Store icons); HA's source names when the bridge has none
    const fromBridge = atvb.apps.length > 0;
    const all = (fromBridge ? atvb.apps : (ha.attr(APPLE_TV.media, 'source_list') ?? []).map((n) => ({ name: n, id: null })))
      .filter((x) => !APPLE_TV.hiddenApps.includes(x.name));
    const rank = (x) => { const i = APPLE_TV.favouriteApps.indexOf(x.name); return i < 0 ? 999 : i; };
    const list = all.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
    const cur = atvUsable() ? atvb.state.app?.name : ha.attr(APPLE_TV.media, 'app_name');
    const PER = 12, total = pages(list.length, PER), pg = pageOf(page, total);
    const els = [...header('Apps')];
    const tw = (W - 2 * PAD - 2 * 10) / 3, th = 128, icon = 96;
    list.slice(pg * PER, pg * PER + PER).forEach((app, i) => {
      const x = PAD + (i % 3) * (tw + 10), y = TOP + 64 + Math.floor(i / 3) * (th + 12);
      const a = `atv.app:${app.id ?? app.name}`;
      const ic = app.id ? iconFor(app.id) : undefined;
      if (ic) {
        els.push({ t: 'btn', x, y, w: tw, h: th, a, then: 'go:atv', pl: true, fs: app.name === cur, bg: app.name === cur ? C.card2 : 'transparent', r: 14, on: app.name === cur });
        els.push({ t: 'img', x: x + (tw - icon) / 2, y: y + 4, w: icon, h: icon, src: img.ma(ic, icon), r: 18 });
        els.push({ t: 'text', x: x + 2, y: y + icon + 8, w: tw - 4, h: 20, text: app.name, size: 'xs', align: 'center', color: C.ink2 });
      } else {
        els.push({ t: 'btn', x, y, w: tw, h: th, a, then: 'go:atv', pl: true, src: img.tile(app.name, colourFor(app.name), Math.round(tw), th, C.card, C.ink), bg: C.card, r: 18, on: app.name === cur, fs: app.name === cur });
      }
    });
    els.push(...pager(pg, total, 'apps'));
    return { title: 'Apps', deps: ['atv'], els, keys: { ...KEYS, VOLUP: 'atv.vol+', VOLDOWN: 'atv.vol-', ...pageKeys(pg, total, 'apps') }, edges: pageEdges(pg, total, 'apps'), swipe: pageSwipe(pg, total, 'apps') };
  },

  // lights/<page>: scenes, then each light with Off / 25 / 50 / 100 (discrete steps, no dragging)
  async lights(page = '0') {
    const els = [...header('Lights', { right: { a: 'lights.off', icon: 'power', bg: 'transparent', fg: C.ink2 } })];
    let y = TOP + 60;
    const sw = (W - 2 * PAD - 4 * 8) / 5;
    SCENES.forEach((s, i) => els.push({ t: 'btn', x: PAD + i * (sw + 8), y, w: sw, h: 64, a: `scene:${s.id}`, text: s.name, icon: 'scene', bg: C.card2, fg: C.ink, r: 14, size: 'xs' }));
    y += 80;
    const RH = 104, PER = Math.floor((H - 84 - y) / RH), total = pages(LIGHTS.length, PER), pg = pageOf(page, total);
    LIGHTS.slice(pg * PER, pg * PER + PER).forEach((l, i) => {
      const ry = y + i * RH, pct = lightPct(l.id), on = pct > 0, avail = ha.state(l.id) !== 'unavailable';
      els.push({ t: 'rect', x: PAD, y: ry, w: W - 2 * PAD, h: RH - 10, bg: on ? C.lit : C.card, r: 18, fs: i === 0, pl: true,
        fo: { k: l.id, ok: `light.toggle:${l.id}`, left: `light.step:${l.id}:-1`, right: `light.step:${l.id}:1` } });
      els.push({ t: 'btn', x: PAD + 8, y: ry + 8, w: 150, h: RH - 26, a: `light.toggle:${l.id}`, bg: 'transparent', fg: C.ink, r: 10, nf: true });
      els.push({ t: 'btn', x: PAD + 12, y: ry + 22, w: 40, h: 40, icon: 'light', bg: 'transparent', fg: on ? C.on : C.ink3 });
      els.push({ t: 'text', x: PAD + 58, y: ry + 18, w: 110, h: 26, text: l.name, size: 's', bold: true, color: C.ink });
      els.push({ t: 'text', x: PAD + 58, y: ry + 46, w: 110, h: 20, text: !avail ? 'Unavailable' : on ? (l.onOff ? 'On' : `${pct}%`) : 'Off', size: 'xs', color: on ? C.on : C.ink3 });
      const levels = l.onOff ? [0, 100] : LIGHT_LEVELS;
      const lw = l.onOff ? 120 : 62, gap = 6, lx0 = W - PAD - 8 - levels.length * lw - (levels.length - 1) * gap;
      const nearest = levels.reduce((b, v) => (Math.abs(v - pct) < Math.abs(b - pct) ? v : b), levels[0]);
      levels.forEach((v, j) => {
        const sel = avail && v === nearest && Math.abs(v - pct) <= 12;
        els.push({ t: 'btn', x: lx0 + j * (lw + gap), y: ry + 16, w: lw, h: RH - 42, a: `light:${l.id}:${v}`, nf: true, text: v === 0 ? 'Off' : l.onOff ? 'On' : `${v}`, bg: sel && v > 0 ? C.accent : sel ? C.track : C.card2, fg: sel && v > 0 ? C.amberInk : sel ? C.ink : C.ink2, bold: sel, r: 14, size: 's' });
      });
    });
    els.push(...pager(pg, total, 'lights'));
    return { title: 'Lights', deps: ['lights'], els, keys: { ...KEYS, ...pageKeys(pg, total, 'lights') }, edges: { up: pageEdges(pg, total, 'lights').up, down: pageEdges(pg, total, 'lights').down }, swipe: pageSwipe(pg, total, 'lights') };
  },

  // cams: the doorbell big, the rest as tiles
  async cams() {
    const els = [...header('Cameras')];
    let y = TOP + 60;
    const main = CAMERAS[0];
    els.push({ t: 'btn', x: PAD, y, w: W - 2 * PAD, h: 336, a: `go:cam/${main.id}`, src: img.cam(main.id, W - 2 * PAD, 336), live: 3000, bg: C.card, r: 14 });
    els.push({ t: 'rect', x: PAD, y: y + 336 - 40, w: W - 2 * PAD, h: 40, bg: 'rgba(0,0,0,0.6)', r: 14 });
    els.push({ t: 'text', x: PAD + 12, y: y + 336 - 34, w: 200, h: 26, text: main.name, size: 's', bold: true, color: C.ink });
    els.push({ t: 'text', x: W - PAD - 252, y: y + 336 - 32, w: 240, h: 24, text: `Rang ${ago(door.ringAt)}`, size: 'xs', color: C.ink2, align: 'right' });
    y += 348;
    const rest = CAMERAS.slice(1);
    const cols = rest.length > 4 ? 3 : 2;
    const tw = (W - 2 * PAD - (cols - 1) * 10) / cols, th = Math.round(tw * 0.5625);
    rest.forEach((c, i) => {
      const x = PAD + (i % cols) * (tw + 10), ty = y + Math.floor(i / cols) * (th + 34);
      els.push({ t: 'btn', x, y: ty, w: tw, h: th, a: `go:cam/${c.id}`, src: img.cam(c.id, Math.round(tw), th), live: 10_000, bg: C.card, r: 10 });
      els.push({ t: 'text', x: x + 2, y: ty + th + 4, w: tw, h: 22, text: c.name, size: 'xs', color: C.ink2 });
    });
    return { title: 'Cameras', deps: ['door'], els, keys: { ...KEYS }, swipe: { right: 'back' } };
  },

  // cam/<entity>: one camera, as big as the screen allows; LEFT/RIGHT step through cameras
  async cam(...idParts) {
    const id = idParts.join('/');
    const i = Math.max(0, CAMERAS.findIndex((c) => c.id === id));
    const c = CAMERAS[i];
    const prev = CAMERAS[(i - 1 + CAMERAS.length) % CAMERAS.length], next = CAMERAS[(i + 1) % CAMERAS.length];
    const els = [...header(c.name)];
    const ih = Math.round(W * 0.75);
    els.push({ t: 'img', x: 0, y: TOP + 64, w: W, h: ih, src: img.cam(c.id, W, ih), live: 2000 });
    let y = TOP + 64 + ih + 16;
    if (c.id === DOORBELL.camera) {
      els.push({ t: 'text', x: PAD, y, w: W - 2 * PAD, h: 26, text: `Last ring: ${ago(door.ringAt)}`, size: 's', color: C.ink2 });
      els.push({ t: 'text', x: PAD, y: y + 28, w: W - 2 * PAD, h: 22, text: ha.state(DOORBELL.person) === 'on' ? 'Person at the door now' : '', size: 's', color: C.accent });
      y += 64;
    }
    const bw = (W - 2 * PAD - 16) / 3;
    [{ icon: 'prev', text: prev.name, a: `go:cam/${prev.id}` }, { icon: 'refresh', text: 'Refresh', a: 'noop' }, { icon: 'next', text: next.name, a: `go:cam/${next.id}` }]
      .forEach((b, j) => els.push({ t: 'btn', x: PAD + j * (bw + 8), y, w: bw, h: 64, bg: C.card2, fg: C.ink, r: 14, size: 'xs', ...b }));
    return {
      title: c.name, deps: ['door'], els,
      direct: true, keys: { ...KEYS, LEFT: `go:cam/${prev.id}`, RIGHT: `go:cam/${next.id}`, CHUP: `go:cam/${next.id}`, CHDOWN: `go:cam/${prev.id}`, OK: 'noop' },
      swipe: { left: `go:cam/${next.id}`, right: `go:cam/${prev.id}` }
    };
  }
};

function pickMaImage(qi) {
  const m = qi.media_item ?? {};
  const imgs = m.metadata?.images ?? [];
  const i = qi.image ?? m.image ?? imgs.find((x) => x.type === 'thumb') ?? imgs[0] ?? m.album?.image;
  if (!i) return undefined;
  if (i.proxy_id) return `${process.env.MA_URL?.replace(/\/$/, '')}/imageproxy/${i.proxy_id}?size=256`;
  return /^https:/.test(i.path ?? '') ? i.path : undefined;
}

/** Popups drawn over any screen. */
export function popup(id) {
  if (id !== 'doorbell') return null;
  applyTheme();
  const w = W - 32, ih = Math.round(w * 0.75);
  const y0 = TOP + 60;
  return {
    id, deps: ['door'],
    els: [
      { t: 'rect', x: 0, y: 0, w: W, h: H, bg: C.bg },
      { t: 'rect', x: 8, y: y0 - 12, w: W - 16, h: ih + 176, bg: C.card, r: 18 },
      { t: 'text', x: 24, y: y0, w: W - 48, h: 34, text: 'Someone is at the door', size: 'l', bold: true, color: C.ink },
      { t: 'text', x: 24, y: y0 + 36, w: W - 48, h: 22, text: `Rang ${ago(door.ringAt)}`, size: 's', color: C.ink3 },
      { t: 'img', x: 16, y: y0 + 72, w, h: ih, src: img.cam(DOORBELL.camera, w, ih), live: 2000, r: 14 },
      { t: 'btn', x: 16, y: y0 + 88 + ih, w, h: 64, a: 'door.dismiss', then: `go:cam/${DOORBELL.camera}`, text: 'All cameras', icon: 'camera', bg: C.card2, fg: C.ink, r: 14, size: 's' },
      { t: 'text', x: 16, y: y0 + 160 + ih, w, h: 20, text: 'BACK closes', size: 'label', align: 'center', color: C.ink3 }
    ],
    keys: { BACK: 'door.dismiss', OK: 'door.dismiss', HOME: 'door.dismiss' }
  };
}

/** Build a screen by id ("music", "list/albums/2", "item/<b64>/0", "cam/camera.x"). */
export async function build(id) {
  applyTheme();
  const [name, ...args] = String(id || 'home').split('/');
  const fn = Object.hasOwn(builders, name) ? builders[name] : builders.home;
  const s = await fn(...args);
  const focus = s.direct ? null : computeFocus(s.els, s.edges ?? {});
  return { id, bg: C.bg, bgImg: img.bg(C.theme, W, H), theme: C.theme, w: W, h: H, top: TOP, ...s, focus };
}
