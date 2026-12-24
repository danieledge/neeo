// Our own interface on the real remote (brain mode "ours"): every screen as native gui_xml, its live content for
// guidata_xml, and the zz… actions. docs/KNOWLEDGE.md section 8g describes the design; the short version:
//
//  - A screen is static in gui_xml: key bindings, a 70 px header, and one empty Custom area z<name>_live (480x700).
//    The remote tells us which screen it is on (onLoad -> zzon.<name>), and guidata then carries that area's content
//    as <screenContent>, only when it has changed.
//  - Content is mostly image buttons: a native rounded button (background, pressed colour) with a transparent
//    pre-rendered card on top (src/cards.js: our type, icons, art). Fast-changing bits are native text and bars.
//  - Arrow keys: each focus stop is its own copy of the screen ("variant", z<name>-<k>) holding a Clone of the live
//    area and a frame around that stop; arrows ChangeScreen(…,0) between variants on the remote itself, OK and the
//    row arrows TriggerAction. Stops are fixed places (slots); the server maps a slot to what it shows now.
//  - Nothing here acts on the house except through exec(): with the word `dryrun` in data/brain/ui-options (or
//    NEEO_DRYRUN=1) actions are only logged.
import { lf } from './timefmt.js';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { writeAtomic } from './safefile.js';
import { execFile } from 'node:child_process';
import { networkInterfaces } from 'node:os';
import { ha } from './ha.js';
import { music, lrPlayer, libList, itemInfo, itemFull, itemChildren, door, b64, tvAwake, tvExtra, run, bus, setRoom } from './controller.js';
import { maImage, search as maSearch } from './ma.js';
import { build as searchBuild, createSearch } from './search.js';
import { atv as atvb, usable as atvUsable, iconFor } from './atv.js';
import { img } from './images.js';
import { atvNow } from './screens.js';
import { npState, npAction, clean, setRunner, npPending, npNext, canonArt, npDropOpt } from './nowplaying.js';
import { theme, themeByName, TYPE, isNight } from './theme.js';
import { card, prewarm, textWidth, camShot, cardBytes, cardSpec, specBytes, withPriority } from './cards.js';
import { liveUrl, liveKeep, fwRunning, liveShape, livePrefs, setLiveConfig, setLiveWords, setLiveStored } from './live.js';
import { uiWordsWhenMissing, radioWhenMissing } from './defaults.js';
import { applyKeyMap } from './ui/keymap.js';
import { MUSIC, APPLE_TV, LIGHTS, LIGHT_LEVELS, SCENES, SCENE_LIGHT, LIGHT_PAUSE, CAMERAS, DOORBELL, HOUSE_SCENES, POWER_MENU, HOME_SCENE_ROW, KEYS, ROOM, ROOMS, HOME as HOME_CFG, HAS, TV_NAME, ROOM_INDEX, LIGHTS_MAX, SCENES_MAX, REMOTE, TIMEZONE, TV_ROUTES, cap } from './config.js';
import { fwGlyph, fwDisc, fwCut, fwWrap, fwTextWidth, fwDiscFont, fwLogo, FW_LOGOS } from './fwfont.js';
import { homeLayout, SCREENS_ON } from './ui/layout.js';
import { homeScreen } from './ui/home.js';
import { heatingScreen, HEAT_PER, HEAT_CARDS, THERMO } from './ui/heating.js';
import { dockedScreen, dockDue, WOKE_GAP, q565 } from './ui/docked.js';
import { inNight } from './dock.js';
import { createUseTracker } from './fwbusy.js';
import { settingsScreen, SETTINGS_ROWS } from './ui/settings.js';
import { dockMode, livePresetChosen, themeChoice } from './remoteprefs.js';

const W = 480, H = 700, P = 16, G = 12;
// Bumped whenever focus stops, slots or screen ids change: a remote that still has an older gui_xml is then told to
// reload (brain.js keeps which one it fetched).
export let GUI_LAYOUT = HAS.ma ? 10 : 9; // 9: round 8 (camera stills: Refresh stops on Camera and Doorbell, BACK on the camera screens native); 10: the Search screen (20 Dec; only a house with Music Assistant has it)
// Touch targets: nothing tappable in the live areas is under 72 px high or wide, with 8 px or more between targets.
const TOUCH = 72;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const A = (hex) => '#FF' + hex.replace('#', '').slice(0, 6).toUpperCase();
const mix = (hex, to, f) => '#' + [0, 2, 4].map((i) => Math.round(parseInt(hex.slice(1 + i, 3 + i), 16) * (1 - f) + parseInt(to.slice(1 + i, 3 + i), 16) * f).toString(16).padStart(2, '0')).join('');
const press = (hex) => mix(hex, '#ffffff', 0.12);
const fmtTime = (s) => (isFinite(s) && s >= 0 ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '');
// The doorbell screen has a numeric id: the brain's radio push (testpushaction) only accepts ChangeScreen('<digits>',1)
export const DOOR_SCREEN = '9001';
const TA = (id) => `TriggerAction('${id}')`;
const GO = (id, dir = 1) => `ChangeScreen('${id}',${dir})`;
const ago = (t) => {
  if (!isFinite(t)) return 'never';
  const d = new Date(t), now = new Date();
  const hm = lf(d, { hour: '2-digit', minute: '2-digit', timeZone: TIMEZONE });
  const days = Math.round((new Date(now.toDateString()) - new Date(d.toDateString())) / 86_400_000);
  return days <= 0 ? `Today ${hm}` : days === 1 ? `Yesterday ${hm}` : `${lf(d, { weekday: 'long', timeZone: TIMEZONE })} ${hm}`;
};

// ── options, log, dry run ─────────────────────────────────────────────
// data/brain/ui-options, read when used (no restart): dryrun, focusmem (focus memory, see focusMemory), noquick (no half-detail first pictures, see quickPic), livecam (round 8: the old near-live camera instead of stills, see liveOn), flat (cards carry their own background), nofocus (no
// arrow-key variants), nodoorpush (no Wi-Fi jump to the doorbell screen), noradio (no radio jump either),
// dmagap=<0..255> (firmware v19's DMA2D gap, src/live.js dmaGap; a change reloads the remote);
// livesmooth / livebalanced / livesharp / livetiny and livefps= / livedetail= / livesize= / livepoke= (the v15+ live
// picture's preset and knobs, src/live.js livePrefs; docs/FIRMWARE-V16.md section 7). data/brain/np-options: nopoke (and the Now Playing words of test mode).
// Round 12, each off unless written there, none changes gui_xml (no Reload): icons (the firmware's own icon font
// instead of icon pictures, see "native icons"), shapes (the amber play circle and the - / + circles drawn by the
// firmware), jpeg (camera stills, covers and programme art as baseline JPEG), rgb3 (other cards that hold a picture as
// 4ZL with 3 bytes a pixel), and gfx (with shapes: the amber disc as a graphicElement under its button; unproven).
// 21 Dec: kept for a second (OPT_TTL_MS). A poll asked for ui-options 70 to 150 times, each a file read: about 60 % of
// a poll's time (Home 3.1 -> 1.2 ms). A word written to the file still counts within a second. The time is the
// monotonic clock, not Date.now (the tests freeze Date). Callers only read the set; do not change it.
const OPT_TTL_MS = 1000;
const optCache = new Map(); // name -> { at, set }
// 23 Dec (new installs): no data/brain/ui-options file at all, and the remote runs a patched build (v2 or later): the
// newer layout's words (src/defaults.js DEFAULT_UI_WORDS). An install that has the file keeps exactly its words (an
// empty file = none).
const optFile = (name) => {
  const now = performance.now(), hit = optCache.get(name);
  if (hit && now - hit.at < OPT_TTL_MS) return hit.set;
  let set;
  try { set = new Set(readFileSync(new URL(`../data/brain/${name}`, import.meta.url), 'utf8').split(/\s+/).filter(Boolean)); }
  catch (e) { set = new Set(name === 'ui-options' && e.code === 'ENOENT' ? uiWordsWhenMissing(fwRunning()) : []); }
  // NEEO_UI_OPTIONS adds words for one process (the local checks), without touching the file the running server reads
  if (name === 'ui-options') for (const w of (process.env.NEEO_UI_OPTIONS ?? '').split(/\s+/).filter(Boolean)) set.add(w);
  optCache.set(name, { at: now, set });
  return set;
};
export const uiOptions = () => optFile('ui-options');
// 23 Dec: the live picture's presets and knobs (src/live.js livePrefs): remote.live in the config, the option words win
setLiveConfig(REMOTE.live); setLiveWords(uiOptions); setLiveStored(() => livePresetChosen()); // and Settings > Camera picture (src/remoteprefs.js)
// Round 15, option word `native` (needs the patched firmware, REMOTE-ASSETS 10): gui_xml then declares the new fonts and
// its headers use them, so it is another layout: a remote that still has the other one is asked to Reload (Home's
// foot). Read once, when the server starts: switch the word, then restart the server, then Reload on the remote.
// with `native` gui_xml names our fonts (and which ones depends on the sub-words), so each set has its own number:
// 11 = round 15b (the header's date and values in Geist 18), +1 with `applogos`, +2 with `overdisc fwv2`
// Round 16 (each read only with `native`, each another gui_xml): +32 `doorbell` (the alert's buttons), +64 `scenes`
// (the Lights screen's scene row), +128 `smartkeys` (MUTE held, POWER held -> our Night question). `adaptive` and
// `pickup` change no gui_xml.
if (uiOptions().has('native')) GUI_LAYOUT = 4096 + 11 + (uiOptions().has('overtest') ? 16 : 0) + (uiOptions().has('fwinfo') ? 64 : 0) + (uiOptions().has('applogos') ? 1 : 0) + (uiOptions().has('overdisc') && uiOptions().has('fwv2') ? 2 : 0)
  + (uiOptions().has('doorbell') ? 32 : 0) + (uiOptions().has('scenes') ? 64 : 0) + (uiOptions().has('smartkeys') ? 128 : 0)
  // Round 17 (each read only with `native`, each another gui_xml): +256 `instant` (twin screens and the parent copies
  // of Library / Queue / Speakers), +512 `volbar` (the volume popup and HidePopup before every jump key).
  // +1024 `neutral` (the night page gradient and the header colours in gui_xml change with it)
  + (uiOptions().has('instant') ? 256 : 0) + (uiOptions().has('volbar') ? 512 : 0) + (uiOptions().has('neutral') ? 1024 : 0)
  // 20 Dec: +8192, the Search screen and Library's Search stop (a remote with the older gui_xml has no zsearch)
  + (HAS.ma ? 8192 : 0);
// 23 Dec: +16384, the Heating screen (a house with a heating section; a remote with the older gui_xml has no zheat)
if (HAS.heating) GUI_LAYOUT += 16384;
// 24 Dec: +32768, the Heating screen as room cards (1 to 3 configured zones: one large focus stop a room instead of the
// list's five rows; src/ui/heating.js HEAT_CARDS), so a remote with the list's stops is asked to Reload
if (HAS.heating && HEAT_CARDS) GUI_LAYOUT += 32768;
let logger = (l) => console.log('[ui]', l);
export const setUiLog = (f) => { logger = f; };
let dryHook = null; // tests: collects what would have run
export const setDryHook = (f) => { dryHook = f; };
const isDry = () => !!dryHook || process.env.NEEO_DRYRUN === '1' || uiOptions().has('dryrun');
/** Run a controller action (the only way this file changes anything in the house). */
const lastRun = new Map();
function exec(a) {
  // the same "play this" within 5 s is one press too many (each would start the queue again)
  if (/^(play:(play|shuffle):|playfrom:)/.test(a)) {
    if (Date.now() - (lastRun.get(a) ?? 0) < 5000) { logger(`ignored (same play within 5 s) ${a}`); return Promise.resolve(); }
    lastRun.clear(); lastRun.set(a, Date.now());
  }
  if (isDry()) { logger(`dry-run ${a}`); return settle(Promise.resolve(dryHook?.(a))); }
  logger(`run ${a}`);
  // 21 Dec (the owner: an artist did not play): when Spotify rate-limits Music Assistant, a play or a room change waits
  // 15-40 s with nothing on the remote. A music action still running after 4 s now says so, until it ends.
  const slow = MUSIC_ACT.test(a) ? setTimeout(() => say(SLOW_MUSIC, 60_000), 4000) : null;
  const done = () => { clearTimeout(slow); if (S.toast?.text === SLOW_MUSIC) S.toast = null; };
  return settle(run(a)).then(done, (e) => { done(); logger(`run ${a} failed: ${e.message}`); if (INSTANT) dropOptimistic(a); say(failedText(a)); });
}
// 21 Dec: with firmware v11+ the first poll after a key comes ~0.1 s after it, before Home Assistant or Music Assistant
// has reported the change, and only Now playing's optimistic state (npPending) kept the remote polling fast. Now every
// action counts: while one is under way, and for ACT_SETTLE_MS after the last one ends, guidata asks the remote back at
// once (uiGuidata's `waiting`), so Speakers' join / leave / volume, a light, a scene's levels or a queue jump show
// within a poll of HA / MA reporting them. An action still running after ACT_MAX_MS no longer counts (a stuck call
// must not keep the remote awake).
const ACT_SETTLE_MS = 1000, ACT_MAX_MS = 15_000;
const ACT = { busy: new Map(), seq: 0, endAt: 0 }; // id -> when it started; when the last one ended
function settle(p) {
  const id = ++ACT.seq;
  ACT.busy.set(id, Date.now());
  const end = () => { ACT.busy.delete(id); ACT.endAt = Date.now(); };
  p.then(end, end);
  return p;
}
/** An action is under way, or one ended less than ACT_SETTLE_MS ago: its result is still to show on the remote. */
export function uiActing(t = Date.now()) {
  for (const [id, at] of ACT.busy) if (t - at >= ACT_MAX_MS) ACT.busy.delete(id);
  return ACT.busy.size > 0 || t - ACT.endAt < ACT_SETTLE_MS;
}
const MUSIC_ACT = /^(music|play|playfrom|queue|room\.|spotify|all\.pause)/, SLOW_MUSIC = 'Music is slow - Spotify may be busy';
/** 21 Dec (reliability review): a failed action used to show nothing on the remote; now a short line says so. */
function failedText(a) {
  if (MUSIC_ACT.test(a)) return 'Music did not respond';
  if (/^(atv|tv\.)/.test(a)) return 'The TV did not respond';
  if (/^(light|lights|scene|hscene)/.test(a)) return 'The lights did not respond';
  if (/^door/.test(a)) return 'The doorbell did not respond';
  if (/^climate/.test(a)) return 'The heating did not respond';
  return 'That did not work';
}
setRunner(exec); // Now Playing's transport and volume go the same way
/** Round 17, `instant`: an action failed, so no optimistic state may stand (the twin's overlay and the live area then
 *  show the real state in the next answer, and the server's push back puts the remote on the plain copy). */
function dropOptimistic(a) {
  if (/^light/.test(a)) S.optLight.clear();
  if (/^(scene|house|lights\.off)/.test(a)) S.scene = null;
  if (/^(play|pause|toggle|next|prev|vol|mute|music)/.test(a) || !/^(light|scene|house)/.test(a)) npDropOpt();
  logger(`instant: optimistic state dropped after the failure of ${a}`);
}
const lastAt = new Map();
/** false when the same thing was let through less than ms ago (held keys repeat every 80 ms). */
const throttle = (k, ms) => { const now = Date.now(); if (now - (lastAt.get(k) ?? 0) < ms) return false; lastAt.set(k, now); return true; };

// ── state ─────────────────────────────────────────────────────────────
// 21 Dec: a picture offered (preloaded) and not asked for within NEVER_ASKED_MS was on the remote already. Was 1.5 s;
// the remote's request follows the offer within 0.86 s at p99 (1.24 s at most) in the house's log
const NEVER_ASKED_MS = 900;
const S = {
  theme: (() => { try { return readFileSync(new URL('../data/brain/theme-last', import.meta.url), 'utf8').trim() === 'day' ? 'day' : 'night'; } catch { return 'night'; } })(), // locked when gui_xml is built: the native parts can't change until the next reload. 19 Dec: kept across restarts (data/brain/theme-last), so the pictures match the layout the remote already has
  cur: 'home', lastUser: 0, sent: new Map(), pokeId: 0, pokeAt: 0, doorPushed: 0,
  listKind: 'recent', page: { list: 0, item: 0, queue: 0, apps: 0 }, item: null, cam: 0,
  optLight: new Map(), power: null,
  toast: null, starting: null, scene: null, stack: [{ name: 'home', k: 0 }], backPush: null, stale: false, offered: new Map(),
  vars: new Map(), // var name -> { v: value the remote has, at, pend: { url, at, got } } (in-place updates, see uiGuidata)
  at: { cams: 0, list: 0, np: 0 }, mem: { lib: null, lights: null }, // focus memory: the stop to return to (option word focusmem)
  warm: new Map(), // card URL -> when the remote last fetched it
  live: { seq: 0, at: 0, flips: [], sc: 1, trial: null, choice: null, got: [] }, // near-live camera (option livecam): frame counter, flip times, detail
  // round 9: entering = the remote has just opened S.cur (its content is set, not rebuilt); trackAt / npKey = when the
  // track last changed; nearAt / nearPend = the screens one press away, kept current while the remote is idle
  entering: false, trackAt: 0, npKey: '', nearAt: new Map(), nearPend: false, loop: new Map(), loopSaid: 0,
  pics: new Map(), visitAt: 0, manual: null, lastGot: 0, // camera stills: what each picture place shows, when this screen was entered, a Refresh press, the last picture delivered
  // round 11 (warm-up): has = the pictures the remote has fetched since its last reload (our guess at its cache, by
  // slot class); flying = fetches under way; wu = the warm-up run; wake = the check after a sleep; off = the layouts
  // of screens the remote is not on that went out in the last answer (taken back if that answer was lost)
  has: new Map(), flying: new Map(), fetchEnd: 0, wu: null, wuWhy: 'server start', pollAt: 0, wake: null, off: []
};
const lib = new Map(); // kind -> items (loaded in the background; guidata never waits)
const itemData = new Map(); // uri -> { it, tracks }
const loading = new Set();
// Round 17, `neutral` (17 Dec, the owner: "the cards look teal/green on the device"). The remote's screen is RGB565: red
// and blue keep 5 bits, green 6, so a dark grey loses more red than green. The night surface #1f2127 (31,33,39) lands
// on (25,32,33) and the page #0f1014 on (8,16,16): both visibly teal. These greys sit exactly on RGB565 steps with red,
// green and blue equal (#212021 -> 33,32,33), so they stay neutral; the amber lit colour is unchanged.
const NEUTRAL_NIGHT = { bg: '#080808', gradTop: '#101010', gradBottom: '#101010', // 20 Dec: solid, 16-bit exact (theme.js)
   surface: '#212021', surface2: '#292829', line: '#212021', track: '#292829' };
const T = () => { const t = themeByName(S.theme); return withNative() && uiOptions().has('neutral') && t.name === 'night' ? { ...t, ...NEUTRAL_NIGHT } : t; };
const forget = (name) => { S.sent.delete(`z${name}_live`); S.sent.delete(`z${name}_live2`); S.sent.delete(`z${name}_liveh`); }; // send that screen's content again
// The remote opens a screen (round 9). Its content from the last visit is still there (a screen keeps its live area:
// that is how the focus copies work), so it is not built again: the next answer only sets what changed since
// (syncVars `direct`). Before, every visit resent the layout: 3 to 5 kB, a blank flash and every picture drawn again.
// The camera screens are still rebuilt (their first layout waits for the snapshots, planStills). `reenter` in
// ui-options: the old way everywhere.
// 21 Dec: 'cams' is no longer rebuilt on every visit (only when its layout really changed, as other screens): its
// pictures are variables, set in place
const REBUILT = new Set(['cam', 'door']);
function enter(name) {
  // 20 Dec (the owner): a new search starts on All, whatever the filter was last time (kept when coming back to one)
  if (name === 'search' && SR.empty()) SR.all();
  // 21 Dec: no more "a layout older than 15 minutes is sent again". It hit the first visit after every nap (a full
  // rebuild, a blink and every picture drawn again, ~10 kB on Home) and never found a lost layout: a reload or boot
  // clears what we think the remote has (uiReset), a lost answer is sent again (uiLost), and a wake that lost the
  // pictures drops the layouts too (sleepCheck).
  if (REBUILT.has(name) || uiOptions().has('reenter')) forget(name); else S.entering = true;
}
/** A guidata answer did not reach the remote (brain.js: the connection broke before it was written out): whatever it
 *  carried for the open screen is sent again, layout included. */
export function uiLost() {
  forget(S.cur); for (const [k, st] of S.vars) if (k.startsWith(`k.z${S.cur}_live`)) { st.v = null; st.pend = null; }
  // round 11: a layout sent ahead for another screen was in that answer too
  for (const id of S.off) { S.sent.delete(id); S.wu?.triedL.delete(id); for (const [k, st] of S.vars) if (k.startsWith(`k.${id}.`)) { st.v = null; st.pend = null; } }
  logger(`a guidata answer was lost: ${[S.cur, ...S.off].join(', ')} is sent again`); S.off = [];
}
function ensure(key, load, store) {
  if (loading.has(key)) return;
  loading.add(key);
  load().then(store).catch((e) => logger(`load ${key} failed: ${e.message}`)).finally(() => setTimeout(() => loading.delete(key), 30_000));
}
/** Covers for a Library tile: distinct pictures, small (the tile shows them at 42 px; 256 is the smallest size Music Assistant's proxy gives), without any picture that three
 *  or more items of the list share (a provider's logo standing in for a cover). */
function libCovers(items) {
  const n = new Map();
  for (const it of items ?? []) if (it.image) n.set(it.image, (n.get(it.image) ?? 0) + 1);
  return [...n].filter(([, k]) => k < 3).map(([u]) => u.replace(/([?&]size=)\d+/, (m, a) => a + '256')).slice(0, 4);
}
const ALL_KINDS = [['recent', 'Recently played'], ['favourites', 'Favourites'], ['playlists', 'Playlists'], ['albums', 'Albums'], ['artists', 'Artists'], ['radios', 'Radio']];
// 23 Dec (the designer): the Library's tiles and their order (music.library; default all six, as before)
const KINDS = MUSIC.library.map((k) => ALL_KINDS.find(([x]) => x === k)).filter(Boolean);
const listItems = (kind) => { ensure('lib|' + kind, () => libList(kind), (items) => lib.set(kind, items)); return lib.get(kind); };
/** A single track or station (not a list of tracks): the item screen shows it with its facts and, in the rows, its
 *  album's tracks, the artist's top tracks or the other stations. */
const isSingle = (it) => !['album', 'playlist', 'artist'].includes(it?.type);
/** The item screen's data: { it, tracks } for an album, playlist or artist. For a single track or station (18 Dec):
 *  it = the list's entry filled in from the full item (artists, album, length: the lists' entries lack them), tracks =
 *  what the rows show, from = 'album' | 'artist' | 'radios' | null, at = this track's place in its album, startPage =
 *  the rows' page that holds it. Read-only Music Assistant calls only. */
async function loadItem(uri) {
  const it0 = await itemInfo(uri);
  if (!isSingle(it0)) return { it: it0, tracks: (await itemChildren(uri)).tracks };
  const full = await itemFull(uri).catch(() => null);
  const it = { ...it0, ...Object.fromEntries(Object.entries(full ?? {}).filter(([, v]) => v != null && v !== '')) };
  const kids = (u) => itemChildren(u).then((k) => k.tracks).catch(() => []);
  let tracks = [], from = null;
  if (it.type === 'radio') { tracks = (await libList('radios').catch(() => [])).filter((x) => x.uri !== uri).slice(0, 30); from = 'radios'; }
  else if (it.albumUri) { tracks = await kids(it.albumUri); from = 'album'; }
  if (from === 'album' && tracks.length < 2) tracks = []; // a single's album is only this track: the artist's instead
  if (!tracks.length && it.type !== 'radio' && it.artistUri) { tracks = (await kids(it.artistUri)).filter((x) => x.uri !== uri); from = 'artist'; }
  if (!tracks.length) from = null;
  const at = from === 'album' ? tracks.findIndex((x) => x.uri === uri || x.name === it.name) : -1;
  return { it, tracks, from, at, startPage: at > 0 ? Math.floor(at / ITEM_PER) : 0 };
}
function itemNow() {
  const uri = S.item;
  if (!uri) return null;
  ensure('item|' + uri, () => loadItem(uri), (d) => {
    itemData.set(uri, d); while (itemData.size > 30) itemData.delete(itemData.keys().next().value);
    if (S.item === uri && !S.page.item && d.startPage) S.page.item = d.startPage; // the album's page with this track
  });
  return itemData.get(uri) ?? null;
}
/** A single item's second button (in Shuffle's place): play its album from this track, or the artist; null = none
 *  (then Play is drawn twice as wide over both places, and both stops play). */
/** 20 Dec (the owner: "needs proper icons"): the item screen's four buttons as glyph over name (Geist 18), as Home's
 *  scene buttons; Play keeps the one amber fill. Without `native`, the plain pill as before. */
const ITEM_GLYPH = { Play: 'play', Shuffle: 'shuffle', 'Up next': 'queue', Add: 'plus', Album: 'library', Artist: 'music' };
function itemPill(x, y, w, h, label, click, primary = false) {
  if (!withNative()) return nb(x, y, w, h, label, click, { primary });
  const c = T();
  return gb(x, y, w, h, ITEM_GLYPH[label] ?? 'music', click, { fg: primary ? c.amberInk : c.ink0, afg: primary ? c.amberInk : c.ink0, bg: primary ? c.amber : c.surface2, abg: primary ? mix(c.amber, '#000000', 0.15) : c.lit, r: 14, text: label, tfont: 'geist18', tfg: primary ? c.amberInk : c.ink0, vp: 6 });
}
const itemSecond = (d) => (!d || !isSingle(d.it) ? 'Shuffle' : d.from === 'album' && d.it.albumUri ? 'Album' : d.from === 'artist' && d.it.artistUri ? 'Artist' : null);

// ── music search (20 Dec, docs/MUSIC-SEARCH-PLAN.md; the T9 index and the screen's state are src/search.js) ─────
// The index is built from the library lists this file already caches (lib), again whenever one of them is loaded anew
// (about every five minutes while they are in use); a build takes a few milliseconds. Beyond the library, Music
// Assistant's own search (read-only) runs once the keys pause.
const SEARCH_LISTS = ['recent', 'favourites', 'playlists', 'albums', 'artists', 'radios', 'tracks'];
let searchIdx = null;
function searchIndex() {
  const lists = Object.fromEntries(SEARCH_LISTS.map((k) => [k, listItems(k)]));
  if (!searchIdx || SEARCH_LISTS.some((k) => searchIdx.lists[k] !== lists[k])) searchIdx = { lists, idx: searchBuild(Object.fromEntries(Object.entries(lists).map(([k, v]) => [k, v ?? []]))) };
  return searchIdx.idx;
}
const searchReady = () => SEARCH_LISTS.every((k) => lib.has(k));
// 20 Dec (the owner chose it over T9: a name outside the library had nothing to match): exact letters by multi-tap (2 =
// a, b, c, 2; 1 = a space), Music Assistant's search 300 ms after each letter, from the first one. Answers are kept
// per query for ten minutes, so DELETE and typing the same again are instant
const SEARCH_CACHE = new Map();
function searchRemote(q) {
  const types = SR.filterName() === 'Playlists' ? ['playlist'] : MUSIC.search, key = `${types}|${q.toLowerCase()}`;
  const hit = SEARCH_CACHE.get(key);
  if (hit && Date.now() - hit.at < 600_000) return hit.p;
  // 21 Dec (the owner): All no longer asks for playlists too. Music Assistant sends a playlist search through its shared
  // Spotify client (even with his own Client ID), which Spotify rate-limits; with one per letter it stalled plays for
  // up to 40 s. Playlists are searched only with the Playlists filter.
  const p = maSearch(q, 8, types);
  SEARCH_CACHE.set(key, { at: Date.now(), p }); p.catch(() => SEARCH_CACHE.delete(key));
  if (SEARCH_CACHE.size > 300) SEARCH_CACHE.delete(SEARCH_CACHE.keys().next().value);
  return p;
}
// 20 Dec: what the rows show before a key: the last things picked from a search (data/brain/search-recent.json),
// then what was played lately
const RECENT_FILE = new URL('../data/brain/search-recent.json', import.meta.url);
let searchRecent = (() => { try { return JSON.parse(readFileSync(RECENT_FILE, 'utf8')); } catch { return []; } })();
function searchPicked(it) {
  const keep = { uri: it.uri, name: it.name, sub: it.sub, type: it.type, image: it.image, from: it.from };
  searchRecent = [keep, ...searchRecent.filter((x) => x.uri !== it.uri)].slice(0, 12);
  try { writeAtomic(RECENT_FILE, JSON.stringify(searchRecent)); } catch { /* read-only: kept in memory */ }
}
function searchIdle() {
  const seen = new Set(), out = [];
  for (const it of [...searchRecent, ...(listItems('recent') ?? [])]) if (it?.uri && !seen.has(it.uri)) { seen.add(it.uri); out.push(it); }
  return out.slice(0, 12);
}
const SR = createSearch({ index: searchIndex, remote: HAS.ma ? searchRemote : null, spell: true, smart: true, idle: searchIdle, per: 3, /* SEARCH_ROWS (defined further down) */ pause: 300, min: 1, tap: 1600 }); // tap: 1.6 s to press the same key again (0.9 was too quick, the owner)
const SEARCH_KIND = { artist: 'Artist', album: 'Album', track: 'Track', playlist: 'Playlist', radio: 'Radio' };

// ── feedback ──────────────────────────────────────────────────────────
// A line at the foot of every screen: the screen's hint, or for a few seconds what an action just did ("Added to
// queue"). It is one text variable, so it changes without the screen being rebuilt.
function say(text, ms = 3500) { S.toast = { text, until: Date.now() + ms }; }
const toastNow = () => (S.toast && Date.now() < S.toast.until ? S.toast.text : null);
// 21 Dec: a ring or someone at the door: the doorbell camera's snapshot is asked for now, before the alert's first poll
bus.on('popup', (p) => { if (p?.id === 'doorbell' && DOORBELL.camera) shoot(DOORBELL.camera); });
bus.on('doorPerson', () => { if (DOORBELL.camera && throttle('door.person', 10_000)) shoot(DOORBELL.camera); });
bus.on('toast', (t) => say(String(t))); // the controller's own messages ("Music moved", "Playing next")
export const uiStale = (v) => { S.stale = !!v; };

// ── the way back ──────────────────────────────────────────────────────
// Every screen (and focus stop) the remote loads is reported by its onLoad. From that the server keeps a stack:
// a screen that is the one below the top means the remote went back; Home empties it; anything else goes on top.
function stackOn(name, k) {
  const st = S.stack, top = st[st.length - 1];
  if (name === 'home') { S.stack = [{ name, k: Number.isInteger(k) ? k : top?.name === 'home' ? top.k : 0 }]; return; }
  if (top?.name === name) { if (Number.isInteger(k)) top.k = k; return; }
  if (st.length >= 2 && st[st.length - 2].name === name) { st.pop(); if (Number.isInteger(k)) st[st.length - 1].k = k; return; }
  st.push({ name, k: Number.isInteger(k) ? k : SCREENS[name]?.start ?? 0 });
  if (st.length > 16) st.splice(1, 1);
}
/** Round 15c: how long BACK took, in the log: from the key (zzback / zzbl / zzbk) to the onLoad of the screen it led to. */
function backSeen(name, k) {
  const b = S.back;
  if (!b || Date.now() - b.at > 15_000) { S.back = null; return; }
  if (name === b.from) return;
  if (name === b.to) { logger(`back${b.local ? ' (local)' : ''}: ${b.from} -> ${name}.${k ?? 0} on the remote ${Date.now() - b.at} ms after the key`); S.back = null; if (S.backPush?.back && S.backPush.to === name && S.backPush.k == null) S.backPush = null; }
  else if (b.local) logger(`back (local): ${b.from} -> ${name} first, ${Date.now() - b.at} ms after the key; the way back is ${b.to}`);
}
// Focus memory (option word `focusmem`, off until it is proven on the device): Library comes up on the category last
// opened, Lights on the light last focused. A screen is always entered at its start stop (the tiles' ChangeScreen is
// fixed in gui_xml), so the server follows with one ChangeScreen(<that stop's copy>,0) in the next poll: the same
// jump the BACK route uses, without a slide. It is dropped if the focus has moved meanwhile or 2.5 s have passed.
function focusMemory(name, k, entering) {
  if (!(name in S.mem)) return;
  const d = SCREENS[name], start = d.start ?? 0, want = S.mem[name];
  if (entering && k === start) {
    if (want != null && want !== start && d.stops?.[want] && uiOptions().has('focusmem') && !uiOptions().has('nofocus')) S.backPush = { id: vid(name, want), at: Date.now(), dir: 0, ms: 2500, only: name, k: start };
  } else if (name === 'lights' && Number.isInteger(k)) S.mem.lights = k;
}
export const uiStack = () => S.stack.map((x) => x.name);

// ── XML pieces ────────────────────────────────────────────────────────
const DIRECT = new Set(); // card URLs to show at once (ib option `now`)
/** Image button: a pre-rendered card over a native rounded background (which gives the pressed state). */
// cut (24 Dec): the card is a part of a larger drawing of the same ops (cards.js `drawn`), { x, y, w, h } of that drawing
function ib(x, y, w, h, ops, click, { bg, abg, r = 18, p = false, ph, st, now = false, edge = true, page = false, cut } = {}) {
  const c = T(), flat = uiOptions().has('flat');
  // st = a card whose colour shows a state (a light that is on, the track that is playing): the native background
  // stays the plain surface and the state's colour is drawn in the card, so a change of state is only a new picture,
  // not a new layout (which would rebuild the screen)
  if (st && bg && bg !== st) { ops = [{ o: 'r', x: 0, y: 0, w, h, r, c: bg }, ...ops]; abg = undefined; }
  if (st) bg = st;
  // a hairline inside every surface card, so it has an edge on the dark page; pressed = the lit colour
  const plain = bg === c.surface || bg === c.surface2;
  if (edge && (plain || (st && bg))) ops = [...ops, { o: 'b', x: 0, y: 0, w, h, r, c: mix(c.surface2, '#ffffff', 0.06) }];
  if (plain && !abg) abg = c.lit;
  if (flat && bg) ops = [{ o: 'r', x: 0, y: 0, w, h, r, c: bg }, ...ops];
  // Round 12 (`jpeg`, `rgb3`): a card sent without transparency. The page behind it (the remote's two-colour gradient
  // at this height, as mark() mixes it) and the card's own background are drawn into the picture, so its rounded
  // corners look as before. The native background stays in the layout (it shows until the picture is there), but the
  // pressed colour no longer shows through, as with `flat`.
  const q = picFormat(ops, w, h, p);
  // page (17 Dec, black corners): a 4-byte card on a screen with see-through widgets (v4) showed black where it is
  // transparent (the rounded corners of Home's greeting banner, on the device). Every redraw of such a screen is a full
  // one, and transparent pixels came out black there; the round buttons and the Apple TV frame, on screens without
  // see-through widgets, never did. So such a card carries the page behind it, as the opaque ones below do.
  if (page && !q) ops = [{ o: 'g', x: 0, y: 0, w, h, c0: mix(c.gradTop, c.gradBottom, (100 + y) / 800), c1: mix(c.gradTop, c.gradBottom, (100 + y + h) / 800) }, ...ops];
  if (q) ops = [{ o: 'g', x: 0, y: 0, w, h, c0: mix(c.gradTop, c.gradBottom, (100 + y) / 800), c1: mix(c.gradTop, c.gradBottom, (100 + y + h) / 800) }, ...(bg && !flat ? [{ o: 'r', x: 0, y: 0, w, h, r, c: bg }] : []), ...ops];
  // 21 Dec: a page card is opaque (the page is drawn in under it), so with `rgb3` it goes at 3 bytes a pixel like the
  // photo cards: Home's hero (448 x 132) 236 544 -> 177 408 B decoded, and fewer to send. Same pixels (nothing in it
  // is see-through); its own ops, not the photo cards' (no rounded background added)
  // Item 3 (21 Dec): a page card with no photo (Home's hero) at 2 bytes a pixel, RGB565, the remote's own screen format:
  // its pixels are opaque, and the remote cuts every picture to 5/6/5 bits when it draws it, so the screen shows the
  // same (test/perf.test.mjs). Hero 448 x 132: 177 408 -> 118 272 B decoded, the 139 000 slot class instead of 300 000;
  // also the Library and list grids with no cover in them, and About's logo. `no565` in ui-options: as before. Cards
  // with a photo (p) and JPEGs are as they were.
  const fmt = q ?? (page && !p && !uiOptions().has('no565') ? '2' : page && uiOptions().has('rgb3') ? '3' : undefined);
  const url = card({ w, h, ops, ...(p ? { p: true } : {}), ...(fmt ? { q: fmt } : {}), ...(cut ? { cut } : {}) });
  prewarm(url);
  // now = shown at once, without the preload-then-switch of an in-place update (see syncVars): the place shows its
  // placeholder until the picture is there. For a picture whose old content would be wrong meanwhile (the cover of the
  // track before).
  if (now) { DIRECT.add(url); if (DIRECT.size > 300) DIRECT.delete(DIRECT.values().next().value); }
  // the firmware needs a non-empty placeholder (KNOWLEDGE 8e); in the background's own colour it never shows
  return `<button image="${url}" placeholderText="${esc(asc(ph ?? '.') || '.')}" placeholderTextColor="${A(ph ? c.ink2 : bg ?? c.bg)}" onClick="${esc(click)}" x="${x}" y="${y}" width="${w}" height="${h}"`
    + (bg && !flat ? ` backgroundColor="${A(bg)}" activeBackgroundColor="${A(abg ?? press(bg))}" edgeRadius="${r}"/>` : ' frameColor="#00000000"/>');
}
/** Native text is ASCII only (round 12; REMOTE-ASSETS 3): every text font of the remote holds 0x20 to 0x7E and nothing
 *  else. Any other character draws nothing, takes the width of "_" and posts an error to the brain's guilogger (the
 *  log had 20 x U+00B7 and 10 x U+2026 of ours). So every native text value goes through this, whatever the options:
 *  middle dot and dashes to "-", the ellipsis to "...", curly quotes straight, accents folded, the rest dropped.
 *  Text drawn into pictures (cards.js) is not touched. */
export const asc = (s) => clean(s);
/** How a card that holds a picture (p) is sent (round 12). 'j': baseline JPEG, with `jpeg`, when photographs cover
 *  most of it (a camera still, a cover, programme art: 60 % or more; an App Store icon does not count, it is flat
 *  artwork). '3': 4ZL with 3 bytes a pixel, with `rgb3`, for the other cards with a picture in them (rows, tiles, hero
 *  cards). undefined: 4ZL with 4 bytes and transparency, as always; cards without a picture stay that way (small, and
 *  they keep their pressed colour). */
const JPEG_SHARE = 0.6;
function picFormat(ops, w, h, p) {
  if (!p) return undefined;
  const o = uiOptions();
  if (o.has('jpeg') && ops.reduce((n, op) => n + (op.o === 'im' && !op.ic ? Math.min(op.w, w) * Math.min(op.h, h) : 0), 0) >= JPEG_SHARE * w * h) return 'j';
  return o.has('rgb3') ? '3' : undefined;
}
/** Is this card URL sent as a JPEG? Then it needs no coarse first picture: sharp, it is smaller than the coarse 4ZL. */
const isJpeg = (url) => cardSpec(String(url ?? '').split('/').pop())?.q === 'j';
const tx = (x, y, w, h, text, font, color, align = 'Left') => `<textView x="${x}" y="${y}" height="${h}" width="${w}" alignment="${align}" font="${font}" textColor="${A(color)}" text="${esc(asc(text))}"/>`;
const bar = (x, y, w, h, pct, c) => `<progressBar progressBarColor="${A(c.amber)}" backgroundColor="${A(c.track)}" frameColor="${A(c.track)}" x="${x}" y="${y}" height="${h}" width="${w}" value="${Math.max(0, Math.min(100, Math.round(pct)))}"/>`;
// our icon names (src/icons.js) -> the glyph names of ico28 (tools/fw/glyphs.mjs), for a pill with `native`
const NATIVE_ICON = { queue: 'queue', library: 'library', rooms: 'speaker', apps: 'apps', scene: 'scene' };
/** A button with an icon and a label, the label left of centre like the Car Thing's pills. */
function pill(x, y, w, h, icon, label, click, { on = false, bg, fg, st = false } = {}) {
  const c = T();
  // round 12, `icons`: a button that is only an icon and a word becomes a native text button (no picture). At 72 px
  // high the firmware's icon-over-label does not fit (a 58 px glyph), and the small font has no library or apps glyph,
  // so the word stands alone, as on the scene buttons.
  // round 15, `native`: the glyph of ours over the word (28 + 4 + 17 px fits 72), no picture; a button whose icon is
  // not in the font (the camera screen's arrows) is the word alone
  if (withNative() && !bg && !fg && !st) return NATIVE_ICON[icon] && !on ? gb(x, y, w, h, NATIVE_ICON[icon], click, { bg: c.surface2, r: 14, text: label, tfont: 'geist18' }) : nb(x, y, w, h, label, click, { primary: on });
  if (withIcons() && !bg && !fg && !st) return nb(x, y, w, h, label, click, { primary: on });
  bg ??= on ? c.amber : c.surface2; fg ??= on ? c.amberInk : c.ink0;
  // the label is body 18 with a 24 px icon; the four-up buttons (103 wide) have room only for small 15 and a 20 px icon
  const z = w >= 140 ? TYPE.s : TYPE.xs, iz = w >= 140 ? 24 : 20, gap = iz + 8, wt = on ? 600 : 500;
  const tw = Math.min(w - (icon ? gap + 12 : 12), textWidth(label, z, wt));
  const x0 = Math.max(6, Math.round((w - tw - (icon ? gap : 0)) / 2));
  const ops = [];
  if (icon) ops.push({ o: 'i', n: icon, x: x0, y: (h - iz) / 2, z: iz, c: fg });
  ops.push({ o: 't', x: icon ? x0 + gap : w / 2, y: h / 2 + z * 0.36, w: w - (icon ? x0 + gap + 4 : 12), s: label, z, wt, c: fg, a: icon ? 'start' : 'middle' });
  return ib(x, y, w, h, ops, click, { bg, r: 14, ...(st ? { st: T().surface2 } : {}) });
}
/** A four-up button that starts an Apple TV app (round 10): the app's App Store icon (24 px, trimmed and rounded as on
 *  the Apps screen) and a short name in the four-up label size. One picture of the 65 536 B slot class (103 x 72).
 *  Without an icon yet (the lookup is still out): the name alone, same place and size. */
function appPill(x, y, w, h, app, click) {
  const c = T(), icon = iconFor(app.id), logo = appLogo(app);
  // `applogos`: the logo is a glyph of logo28 in its own colour over the name: a native button, no picture
  if (logo) return gb(x, y, w, h, null, click, { font: 'logo28', code: logo.code, fg: logo.color, afg: logo.color, bg: c.surface2, r: 14, text: app.label, tfont: 'geist15', vp: 4 });
  if (!icon) return pill(x, y, w, h, null, app.label, click);
  const z = TYPE.xs, iz = 24, gap = iz + 8, tw = Math.min(w - gap - 12, textWidth(app.label, z, 500));
  const x0 = Math.max(6, Math.round((w - tw - gap) / 2));
  return ib(x, y, w, h, [{ o: 'im', u: icon, x: x0, y: (h - iz) / 2, w: iz, h: iz, r: 6, ic: true }, { o: 't', x: x0 + gap, y: h / 2 + z * 0.36, w: w - x0 - gap - 4, s: app.label, z, wt: 500, c: c.ink0 }], click, { bg: c.surface2, r: 14, p: true });
}
// ── native icons (round 12, option word `icons`) ─────────────────────
// The remote has two icon fonts of its own (REMOTE-ASSETS 4): `symbol` (58 px, 83 glyphs) and `smallsymbol` (30 px,
// 21 glyphs). A button draws one with icoFont / icoChar / icoColor / activeIcoColor, exactly as the brain's own
// screens do (its root screen, Settings, the power-off question), so an icon costs no picture. With a `text` as well
// the firmware puts the label under the icon (the brain's "LIVING ROOM" button). Both are fixed when the element is
// built: a different glyph or colour is a new layout (the area is built again), unlike a picture or a text.
// A code point missing from the chosen font draws nothing and posts an error, so ico() refuses one that is not there.
const SYMBOL = new Set('e003 e005 e006 e007 e008 e00a e00b e00c e00d e010 e011 e012 e014 e016 e018 e019 e01a e01b e01d e027 e028 e02a e02b e032 e033 e034 e035 e036 e037 e038 e039 e03a e03b e03c e03e e03f e040 e043 e046 e047 e048 e049 e04d e04e e04f e051 e056 e057 e059 e05b e05c e05d e05e e05f e064 e069 e06a e06b e06d e06f e071 e072 e073 e074 e076 e077 e079 e07a e084 e085 e088 e089 e08a e08b e08d e08e e091 e092 e093 e096 e099 e09a e09b'.split(' '));
const SMALLSYMBOL = new Set('e005 e00d e010 e011 e012 e018 e01b e027 e032 e033 e034 e043 e05f e06d e071 e07a e086 e08c e08e e091 e092'.split(' '));
export const GLYPHS = { symbol: SYMBOL, smallsymbol: SMALLSYMBOL };
// our icon names -> code points (STYLE 6). ringed: the glyph carries its own circle (58 px), so it gets no disc.
const GLYPH = {
  play: 'e036', pause: 'e037', prev: 'e03b', next: 'e039', rew: 'e03e', fwd: 'e03a', // transport, each in a ring
  power: 'e028', powerbig: 'e09a', shuffle: 'e072', repeat: 'e085', light: 'e071', rooms: 'e005', tv: 'e00d'
};
const RINGED = new Set(['play', 'pause', 'prev', 'next', 'rew', 'fwd']);
/** A native button that shows a glyph of the icon font, and under it a label if `text` is given. With `bg` it has a
 *  background, radius and pressed colour; without, only the glyph (pressed: the glyph's colour changes). */
function ico(x, y, w, h, name, click, { font = 'symbol', fg, afg, bg, abg, r = 18, text, tfont = 'small', tfg } = {}) {
  const c = T(), code = GLYPH[name] ?? name;
  if (!GLYPHS[font]?.has(code)) throw new Error(`glyph ${name} (#${code}) is not in the font ${font}`);
  fg ??= c.ink0;
  return `<button x="${x}" y="${y}" height="${h}" width="${w}" onClick="${esc(click)}"`
    + (bg ? ` frameColor="#00000000" backgroundColor="${A(bg)}" activeBackgroundColor="${A(abg ?? c.lit)}" edgeRadius="${r}"` : ' frameColor="#00000000"')
    + ` icoFont="${font}" icoChar="#${code}" icoColor="${A(fg)}" activeIcoColor="${A(afg ?? (bg ? fg : c.ink2))}"`
    + (text != null ? ` alignment="Center" font="${tfont}" text="${esc(clean(text, 24))}" textColor="${A(tfg ?? c.ink0)}" activeTextColor="${A(tfg ?? c.ink0)}"` : '') + '/>';
}
const withIcons = () => uiOptions().has('icons'), withShapes = () => uiOptions().has('shapes');

// ── native text and icons in our own faces (round 15, option word `native`) ──────────────────────────────────────
// The patched firmware has Geist 15 / 18 / 22, Bricolage 28 and our Lucide icons as fonts (src/fwfont.js), so a card
// that held only words, icons and flat shapes needs no picture: its parts are textViews and glyph buttons, and its
// words are variables, set in place. Pictures stay for real artwork only (covers, collages, app logos, programme
// art, camera stills), each cut down to the artwork itself so it lands in a small slot class.
// Nothing is drawn on top of anything (STYLE 9.3): text sits beside or under buttons. Two sub-words, both off and
// both unproven on the device, add layering:
//   `overtext`  a native surface button under the text of the hero, the TV row and the list rows (as the cards were);
//   `overdisc`  round buttons as the `disc` glyph with an `ico40` / `ico28` glyph button on top of it (no picture).
// Without `overdisc` the round buttons stay the pictures of round 13: the installed fonts have no single glyph that
// is a disc with the sign cut out, and edgeRadius = half the size does not draw a circle.
const withNative = () => uiOptions().has('native');
const overText = () => withNative() && uiOptions().has('overtext');
// The firmware draws a glyph only in an element at least as high as its font has rows (DrawIco, "Icon ... is not
// high enough"; device, 15 Dec). In the first patched firmware both discs live in one font of 105 rows, so neither
// can be drawn at its own size: `overdisc` is read only together with `fwv2`, the word for the second build
// (disc = 72 rows, disc104 = 104 rows; src/fwfont.js fwDiscFont).
const overDisc = () => withNative() && uiOptions().has('overdisc') && uiOptions().has('fwv2');
// `applogos` (needs the second firmware build as well): an app whose logo is a glyph of logo58 / logo28 is drawn as a
// native glyph button in the logo's colour: no picture, nothing to download. The Apps screen's first page then never
// asks for a picture (an app without a glyph shows its first two letters there).
const appLogos = () => withNative() && uiOptions().has('applogos');
const APP_LOGO = { 'com.netflix.Netflix': 'netflix', 'com.google.ios.youtube': 'youtube', 'com.disney.disneyplus': 'disney', 'uk.co.bbc.iplayer': 'iplayer', 'com.itv.itvplayer': 'itvx', 'uk.co.channel4.ios.4od': 'channel4', 'com.channel5.demand5': 'channel5', 'com.amazon.aiv.AIVApp': 'prime',
  Netflix: 'netflix', YouTube: 'youtube', 'Disney+': 'disney', 'BBC iPlayer': 'iplayer', ITVX: 'itvx', 'Channel 4': 'channel4', 'Channel 5': 'channel5', 'Prime Video': 'prime' };
const appLogo = (app) => { const n = appLogos() ? APP_LOGO[app.id] ?? APP_LOGO[app.name] : null; return n && FW_LOGOS[n] ? fwLogo(n) : null; };
// ── round 16: four option words, each off unless written in data/brain/ui-options, each read only with `native` ──────
//   `adaptive`   Home's hero follows the room (see homeContext): TV, music, evening lights, else as always. No gui_xml change.
//   `pickup`     picked up after 2 minutes or more untouched: the remote lands on what matters now (pickupJump). No gui_xml change.
//   `doorbell`   the doorbell alert has quick replies for the doorbell's LCD and Dismiss (another gui_xml: its stops).
//   `scenes`     Home's scene row is Movie / Music / Relax / Night (house scenes, config HOUSE_SCENES) and the Lights
//                screen gets the three lounge scenes (another gui_xml: the Lights stops).
//   `smartkeys`  VOL / MUTE go to whatever is playing, MUTE held pauses everything, POWER held asks Night / turn off the
//                remote / cancel instead of the remote's own power-off question (another gui_xml: keys and a popup).
// adaptive and pickup are read on every use; the other three change gui_xml and are read once, at the start (as `native`).
const adaptiveOn = () => withNative() && uiOptions().has('adaptive');
const pickupOn = () => withNative() && uiOptions().has('pickup');
const DOOR_NEW = withNative() && uiOptions().has('doorbell');
const SCENES_ON = withNative() && uiOptions().has('scenes');
const SMART_KEYS = withNative() && uiOptions().has('smartkeys');
/** Round 2, item 8: the option words this process built its screens with (they are read once, at start). */
export const uiLoaded = () => ({ native: withNative(), scenes: SCENES_ON, doorbell: DOOR_NEW, smartkeys: SMART_KEYS });
// Round 17 (17 Dec), each off by default and read only with `native`. `instant` and `volbar` change gui_xml (read once,
// at the start); `upnext`, `predict`, `onepic` and `npart` change only what the server sends.
//   `instant`  play / pause, light toggles and steps, scenes and speaker on / off change on the remote the moment the
//              key is pressed (twin screens, see INSTANT below); BACK from Library / Queue / Speakers goes straight to
//              the screen they were opened from (parent copies, VIA below)
//   `volbar`   VOL and MUTE show a large volume popup for two seconds (zVol)
//   `upnext`   Now playing: an "Up next" line and the elapsed time kept moving
//   `predict`  focus resting on a row or tile for 400 ms fetches the pictures of the screen behind it
//   `onepic`   Library, list, album and camera pages as one picture with see-through native buttons over it (v4+)
//   `npart`    Now playing with the cover as a large backdrop and the title and controls over it (v4+)
const INSTANT = withNative() && uiOptions().has('instant');
const VOLBAR = withNative() && uiOptions().has('volbar');
const UPNEXT = () => withNative() && uiOptions().has('upnext');
const PREDICT = () => withNative() && uiOptions().has('predict');
const ONEPIC = () => withNative() && uiOptions().has('onepic');
const NPART = () => withNative() && uiOptions().has('npart');
/** v4 see-through (confirmed on the device 17 Dec with v5): alpha 0 with a non-zero colour paints no background. */
const SEE = '#00000001';
//   `heroart`  Home's hero as one picture (a backdrop per state) with see-through native text and its round button on
//              it, two lines at most; the Frame TV drawn (walnut frame, mat, artwork) when it is off or showing art, on
//              Home and the Apple TV screen; the TV row says "Art mode". Needs v4 or later (see-through).
//   `neutral`  the night cards and page in greys the remote's 16-bit screen shows as grey (see NEUTRAL_NIGHT)
const HERO2 = () => withNative() && uiOptions().has('heroart');
/** The <font-style> names gui_xml must declare with `native`: only the faces the screens use (each one loaded stays
 *  in the remote's memory for good). */
export const nativeFonts = () => (withNative() ? ['geist15', 'geist18', 'geist22', 'brico28', 'ico28', ...(appLogos() ? ['logo28', 'logo58'] : []), ...(overDisc() ? ['ico40', 'disc', 'disc104'] : [])] : []);
/** A stock face, or with `native` the face of ours that takes its role (STYLE 3.3). */
const NATIVE_FACE = { small: 'geist15', normal: 'geist22', normallight: 'geist22', large: 'brico28' };
const hf = (font) => (withNative() ? NATIVE_FACE[font] ?? font : font);
/** The header's date, value and small button: stock `small`, with `native` Geist 18 (Geist 15 read too small there). */
const hv = () => (withNative() ? 'geist18' : 'small');
/** Native text in one of our faces, folded to ASCII and cut to its element's width with "..." (font-file widths). */
const nt = (x, y, w, h, text, font, color, align = 'Left') => tx(x, y, w, h, fwCut(font, asc(text), w), font, color, align);
/** A native button with one of our icons (ico28, or ico40 for the first twelve) and, with `text`, a label under it
 *  (the firmware's icon-over-label button, as the brain's own Power off button). bg: background, radius and pressed
 *  colour; without it only the glyph. No onClick when click is null.
 *  The firmware's layout (0x08125934, read from the code and measured on the device, 15 Dec): glyph cell, then
 *  `verticalPadding` (its default is 15), then the label's line; the three as one block, centred in the button. The
 *  label's own box is the button's height less the padding and the glyph's cell, and a label lower than its font's
 *  cell is not drawn at all: height - vp - 29 must be at least the label face's cell (17 / 20 / 24). */
// 17 Dec: glyphs only firmware v6 has (sofa, lbpause, lbrestore) draw as a stand-in until the remote has fetched v6
// (data/brain/fw-running), so a v5 remote never shows a blank button
const V6_STANDIN = { sofa: 'scene', lbpause: 'pause', lbrestore: 'refresh' };
let fwSeen = { at: 0, v6: false };
function remoteHasV6() {
  if (Date.now() - fwSeen.at > 10_000) {
    // data/brain/fw-running: the build the remote RUNS (written by hand once an install is confirmed; fw-served.json
    // only says it downloaded one, and on 17 Dec the icons went blank between the download and the bootloader step)
    let b = ''; try { b = readFileSync(new URL('../data/brain/fw-running', import.meta.url), 'utf8').trim(); } catch { /* none yet */ }
    fwSeen = { at: Date.now(), v6: /^v(\d+)/.test(b) && Number(/^v(\d+)/.exec(b)[1]) >= 6 };
  }
  return fwSeen.v6;
}
function gb(x, y, w, h, name, click, { font = 'ico28', code, fg, afg, bg, abg, r = 18, text, tfont = 'geist15', tfg, vp = 4 } = {}) {
  const c = T();
  if (V6_STANDIN[name] && !remoteHasV6()) name = V6_STANDIN[name];
  // 24 Dec: the thermometer (heating) is the stock small icon font's #e032: ico28 has none
  if (name === 'thermometer' && !code) { font = THERMO.font; code = THERMO.code; }
  code ??= fwGlyph(name, font); fg ??= c.ink0;
  return `<button x="${x}" y="${y}" height="${h}" width="${w}"` + (click ? ` onClick="${esc(click)}"` : '')
    + (bg ? ` frameColor="#00000000" backgroundColor="${A(bg)}" activeBackgroundColor="${A(abg ?? c.lit)}" edgeRadius="${r}"` : ' frameColor="#00000000"')
    + ` icoFont="${font}" icoChar="#${code}" icoColor="${A(fg)}" activeIcoColor="${A(afg ?? (bg ? fg : c.ink2))}"`
    + (text != null ? ` alignment="Center" verticalPadding="${vp}" font="${tfont}" text="${esc(fwCut(tfont, asc(text), w - 12))}" textColor="${A(tfg ?? c.ink0)}" activeTextColor="${A(tfg ?? c.ink0)}"` : '') + '/>';
}
/** `overtext`: the surface under a group of native texts, a button of its own (so the whole card can be touched). */
const under = (x, y, w, h, click, r = 14, abg = T().lit) => (overText() ? [`<button x="${x}" y="${y}" height="${h}" width="${w}" onClick="${esc(click)}" backgroundColor="${A(T().surface)}" activeBackgroundColor="${A(abg)}" edgeRadius="${r}"/>`] : []);
/** A round button without a picture (`overdisc`): the solid disc glyph (72 or 104 px) and the sign as a second glyph
 *  button on top of it, exactly the same place and size; the upper one is the touch target. */
// 16 Dec (photo IMG_2588, v3 firmware): an element without a background of its own is not see-through on top of
// another element: the sign button, as large as the disc, covered it with a dark square. So the sign is a small button
// well inside the disc (56 px on the 104 px disc, 44 on the 72 px one; the inscribed squares are 73 and 50) with the
// disc's own colour as its background, and both carry the onClick.
// (round 16: a sign that ico40 does not hold, the first twelve only, is drawn from ico28: the Relax button's bulb)
const has40 = (name) => { try { fwGlyph(name, 'ico40'); return true; } catch { return false; } };
// 21 Dec: play / pause as two sign buttons in the same place, the one not shown hidden="1" (a variable, see template),
// so pressing PLAY/PAUSE sets two values instead of changing the layout (a glyph is read when the element is built:
// a new one meant a rebuilt area, a blink and every picture of it redrawn)
const PP = new Set(['play', 'pause']);
// 24 Dec (the owner's photo of Heating: a darker square round each - / +): the disc glyph's button had no background, and
// such a button fills its box with the plain screen colour, not with what lies under it (16 Dec, KNOWLEDGE overlay
// test A). On the page that is hardly seen; on a card it is a dark square. `behind` = the colour under the disc (the
// card's): the button's background and pressed background, square (r 0), so the box is the card and only the disc
// (and its darker pressed colour) shows.
const discBtn = (x, y, d, icon, click, fill, ink, behind) => {
  // (pressed: the disc darker on the page; on a card lighter, since the night card is the darker disc's own colour)
  const big = d >= 104, z = big ? 56 : 44, o = Math.round((d - z) / 2), down = behind ? press(fill) : mix(fill, '#000000', 0.2);
  const sign = (name) => gb(x + o, y + o, z, z, name, click, { font: has40(name) ? 'ico40' : 'ico28', fg: ink, afg: ink, bg: fill, abg: down, r: 0 });
  return gb(x, y, d, d, null, click, { font: fwDiscFont(big ? 104 : 72), code: fwDisc(big ? 104 : 72), fg: fill, afg: down, ...(behind ? { bg: behind, abg: behind, r: 0 } : {}) })
    + (PP.has(icon) ? ['play', 'pause'].map((n) => sign(n).replace('<button ', `<button hidden="${n === icon ? 0 : 1}" `)).join('') : sign(icon));
};
/** A thin amber bar beside a list row that marks it as the one playing, set in place (as mark()). */
function vmark(x, y, h, on, behind) {
  const c = T(), under = behind ?? mix(c.gradTop, c.gradBottom, (100 + y + h / 2) / 800);
  return `<progressBar progressBarColor="${A(c.amber)}" backgroundColor="${A(under)}" frameColor="${A(under)}" x="${x}" y="${y}" height="${h}" width="4" value="${on ? 100 : 0}"/>`;
}

/** A native text button (round 6, STYLE 5 "Native button"): the firmware draws background, radius, pressed colour and
 *  the label in its own bold face, so it costs no picture. The same element and attributes as the brain's own
 *  REGULATORY and popup buttons. The label is static in the template: changing it rebuilds the area (so use it for
 *  labels that change rarely). primary = the screen's one amber fill. */
function nb(x, y, w, h, label, click, { primary = false, on = false, font = hf('normal'), r = 14 } = {}) {
  const c = T(), bg = primary ? c.amber : on ? c.lit : c.surface2, fg = primary ? c.amberInk : on ? c.amber : c.ink0;
  // 20 Dec: no frameColor meant the firmware's own frame, drawn as pale chipped corners round the amber Play (Artist screen)
  return `<button x="${x}" y="${y}" height="${h}" width="${w}" alignment="Center" edgeRadius="${r}" onClick="${esc(click)}" frameColor="#00000000" backgroundColor="${A(bg)}" activeBackgroundColor="${A(primary ? mix(c.amber, '#000000', 0.15) : c.lit)}" font="${font}" text="${esc(clean(label, 24))}" textColor="${A(fg)}" activeTextColor="${A(fg)}"/>`;
}
/** Q4 (21 Dec): nb()'s label as a textView of its own, on the button (the button's colour as its box), so the label
 *  is a variable; the firmware centres a button's text in its height, as this box does (font cell 28 for geist22). */
function nbLabel(x, y, w, h, label, { font = hf('normal') } = {}) {
  const c = T(), ch = font === 'geist22' ? 28 : font === 'geist18' ? 24 : 24;
  return `<textView x="${x + 8}" y="${y + Math.round((h - ch) / 2)}" height="${ch}" width="${w - 16}" alignment="Center" font="${font}" backgroundColor="${A(c.surface2)}" textColor="${A(c.ink0)}" text="${esc(clean(label, 24))}"/>`;
}
/** A short amber bar under a native button that marks it as on, set in place (its value is a variable: 100 shows it,
 *  0 draws only the page colour behind it). Outside the button, so nothing is layered. */
function mark(cx, y, on, behind) {
  const c = T(), under = behind ?? mix(c.gradTop, c.gradBottom, (100 + y) / 800);
  return `<progressBar progressBarColor="${A(c.amber)}" backgroundColor="${A(under)}" frameColor="${A(under)}" x="${Math.round(cx - 16)}" y="${y}" height="4" width="32" value="${on ? 100 : 0}"/>`;
}
/** A value row's live number (round 7, STYLE 5 "Live value"): the light's level or the speaker's volume as native
 *  text with a native level bar under it, in their own column between the row's card and its − / + circles (nothing
 *  over the card). Both are template variables (text, value), so a step sends two <element>s and no picture. Colours
 *  are fixed, so the layout never changes with the state: the text is ink0 ("50%", "Off", "36", "Mute"); the bar is
 *  amber on an invisible track (the page colour behind it, as mark()), and its value is 0 when the thing is off or not
 *  playing, so nothing shows then. */
const VALUE_X = 200, VALUE_W = 88;
function liveValue(ry, rh, text, pct) {
  const c = T(), ty = ry + Math.round(rh / 2) - 28, by = ry + Math.round(rh / 2) + 16, under = mix(c.gradTop, c.gradBottom, (100 + by) / 800);
  return tx(VALUE_X, ty, VALUE_W, 36, clean(text, 6), hf('normal'), c.ink0, 'Center')
    + `<progressBar progressBarColor="${A(c.amber)}" backgroundColor="${A(under)}" frameColor="${A(under)}" x="${VALUE_X + 8}" y="${by}" height="6" width="${VALUE_W - 16}" value="${Math.max(0, Math.min(100, Math.round(pct)))}"/>`;
}
/** TV programme art (our image server's Apple TV / HA pictures) uncropped, for a card that shows the whole picture. */
const wholeArt = (u) => (u && /\/img\/[^/]+\/(atv\?|ent\/)/.test(u) ? { u: `${u}&fit=inside`, ct: 1 } : {});
const art = (u, x, y, z, r, fallbackIcon, c, opt = {}) => [
  { o: 'r', x, y, w: z, h: z, r: u && opt.ic && opt.r ? opt.r : r, c: c.surface2 }, /* 19 Dec: an app icon's rounder corners showed the square tile behind as dark corners */ { o: 'i', n: fallbackIcon, x: x + z / 2 - z * 0.19, y: y + z / 2 - z * 0.19, z: z * 0.38, c: c.ink2 },
  ...(u ? [{ o: 'im', u, x, y, w: z, h: z, r, ...opt }] : [])
];

/** The one empty / offline / loading block of a screen (STYLE 5): an icon, what is wrong, and the way out. It sits in
 *  the first focus stop's rectangle, so the ring never frames nothing. Tall blocks are stacked, row-high ones run
 *  left to right. */
function block(x, y, w, h, icon, line, sub, click, { r = 18 } = {}) {
  const c = T(), ops = [];
  if (h >= 120) {
    // a narrow, tall block (a cover's place) may wrap its line once
    const two = w < 200 && h >= 160, top = Math.round(h / 2) - (two ? 68 : 50);
    ops.push({ o: 'i', n: icon, x: w / 2 - 16, y: top, z: 32, c: c.ink2 },
      { o: 't', x: w / 2, y: top + 60, w: w - 16, s: line, z: TYPE.s, wt: 600, c: c.ink0, a: 'middle', ...(two ? { l: 2, lh: 22 } : {}) },
      { o: 't', x: w / 2, y: top + (two ? 110 : 84), w: w - 16, s: sub, z: TYPE.xs, c: c.ink2, a: 'middle' });
  } else {
    ops.push({ o: 'i', n: icon, x: 20, y: h / 2 - 16, z: 32, c: c.ink2 },
      { o: 't', x: 68, y: h / 2 - 3, w: w - 84, s: line, z: TYPE.s, wt: 600, c: c.ink0 }, { o: 't', x: 68, y: h / 2 + 19, w: w - 84, s: sub, z: TYPE.xs, c: c.ink2 });
  }
  return ib(x, y, w, h, ops, click, { bg: c.surface, r });
}
// A quick first picture (STYLE 9.2, the byte budget of a first paint): for QUICK_MS after a screen is opened its
// large photos are drawn at half detail (about a third of the bytes), then the sharp ones are preloaded and swapped
// in place. Not when the remote fetched the sharp picture in the last ten minutes: then that is shown at once.
// make(extra) returns the image button, with `extra` spread into its picture op. `noquick` in ui-options: off.
const QUICK_MS = 2500;
function quickPic(since, make) {
  const full = make({});
  if (Date.now() - since >= QUICK_MS || uiOptions().has('noquick')) return full;
  const u = / image="([^"]+)"/.exec(full)?.[1];
  if (isJpeg(u)) return full;
  return u && Date.now() - (S.warm.get(u) ?? 0) < 600_000 ? full : make({ sc: 2 });
}
const MUSIC_OFF = ['offline', 'Music is offline', 'Reconnecting…'], HA_OFF = ['offline', 'Home Assistant is offline', 'Reconnecting…'];
const NUM = { f: 'm' }; // numbers inside cards: Geist Mono (times, volume, %)
const clock = (t, sec) => lf(t, sec ? { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: TIMEZONE } : { hour: '2-digit', minute: '2-digit', timeZone: TIMEZONE });
/** A camera picture with the camera's own burned-in date and time cut off (the top 5 %: measured on the UniFi
 *  snapshots, where it ends 3.1 to 3.5 % down), and our name band at its foot: name left, our time right. */
const CAM_CROP = 0.05;
const camPic = (src, w, h, r, name, time) => [
  { o: 'im', ...src, x: 0, y: 0, w, h, r, cr: CAM_CROP },
  { o: 'r', x: 0, y: h - 36, w, h: 36, r, c: '#000000', op: 0.55, bo: true },
  { o: 't', x: 14, y: h - 13, w: w - 130, s: name, z: TYPE.xs, wt: 600, c: '#f5f1e8' }, { o: 't', x: w - 14, y: h - 13, w: 100, s: time, z: TYPE.xs, c: '#c9c5bc', a: 'end', ...NUM }
];
const LIVE_BADGE = (c) => [{ o: 'r', x: 12, y: 12, w: 64, h: 26, r: 13, c: '#000000', op: 0.6 }, { o: 'c', x: 26, y: 25, r: 4.5, c: c.bad ?? c.amber }, { o: 't', x: 36, y: 30, w: 40, s: 'LIVE', z: TYPE.label, wt: 600, c: '#f5f1e8' }];
// ── camera stills (round 8) ──────────────────────────────────────────
// The camera screens show still pictures, not a stream (STYLE 7.3, 9.3). Measured 2026-12-14 09:31–09:32: the near-live
// view and the Cameras grid's 4 s refresh kept the remote's Wi-Fi busy with 130 kB frames that took 2–4 s each, and
// BACK and MENU went unanswered for 25 s. Now:
//  - a snapshot is fetched from HA first (shoot) and shown only once it is here, so a failed refresh keeps the old
//    picture and says so ("Couldn't refresh · updated 2 min ago"); never a blank picture;
//  - each picture place (slot) shows one snapshot (key s<ms>): half detail first, full detail once it has arrived;
//  - auto refresh (planStills, once a poll): never while any picture is on its way to the remote, never within 5 s of a
//    key or touch or while a jump is waiting (S.backPush), only while the remote is in use (90 s, as the poke), and only
//    after the radio has been quiet for a while. Viewers every 5 s at half detail; the grid one picture at a time, each
//    about every 30 s; Home's doorbell hero every 15 s;
//  - OK / Refresh (zzcam.refresh, zzdoor.refresh): a new snapshot now, at full detail, still never on top of one in flight;
//  - how old the picture is: native text under it ("Updated 15 s ago"), a variable, never in the picture.
// `livecam` in ui-options brings back the near-live view on Camera and Doorbell (liveOn).
const STILL = {
  view: { every: 5000, quiet: 3000, reuse: 5000, autoSc: 2 }, // Camera, Doorbell alert (448 x 336: ~65 kB half, ~130 kB full)
  grid0: { every: 30_000, quiet: 5000, reuse: 30_000, autoSc: 2 }, // the Cameras grid's large picture (448 x 252)
  grid: { every: 30_000, quiet: 5000, reuse: 30_000, autoSc: 1 }, // its thumbnails (141 x 104, 12–30 kB)
  hero: { every: 15_000, quiet: 5000, reuse: 15_000, autoSc: 2 }, // Home's doorbell hero for a minute after a ring
  dock: { every: 120_000, quiet: 3000, reuse: 120_000, autoSc: 1 } // the docked screen's camera (remote.dock_screen.camera_refresh_s)
};
// 23 Dec (the designer): a camera's own refresh (cameras[].refresh_s) and the docked screen's; its live picture allowed
const DOCK_CFG = REMOTE.dockScreen;
const DOCK_CAM = DOCK_CFG?.enabled && (DOCK_CFG.parts?.includes('camera') || DOCK_CFG.camera_as === 'background') ? DOCK_CFG.camera : null;
const camCfg = (ent) => CAMERAS.find((x) => x.id === ent);
const stillK = (kind, ent) => {
  if (kind === 'dock') { const ms = (DOCK_CFG?.camera_refresh_s ?? 120) * 1000; return { ...STILL.dock, every: ms, reuse: ms }; }
  const own = camCfg(ent)?.refresh_s;
  return own ? { ...STILL[kind], every: own * 1000, reuse: own * 1000 } : STILL[kind];
};
const camLive = (ent) => camCfg(ent)?.live !== false;
const KEY_QUIET = 5000, STILL_AWAKE = 90_000, SHARP_AFTER_KEY = 1500, STILL_STALE = 180_000;
// Round 12, `jpeg`: a camera picture is a JPEG of 15 to 35 kB at full detail, less than the half-detail 4ZL (50 to
// 65 kB), so there is no half-detail step: every still is sent sharp, once.
const camHalf = () => !uiOptions().has('jpeg');
// full detail only while a camera's full picture stays under STYLE 9.2's hard limit (the renderer blurs a noisy one
// until it fits; if it still does not, half detail)
const FULL_MAX = 200_000;
const fullBytes = new Map(); // slot|camera -> 4ZL bytes of its last full-detail picture
const fullOk = (slot, ent) => !((fullBytes.get(`${slot}|${ent}`) ?? 0) > FULL_MAX);
const fullKnown = (slot, ent) => fullBytes.has(`${slot}|${ent}`);
const shots = new Map(); // entity -> { key: newest snapshot we have, busy, failAt }
const shotAt = (key) => Number(String(key ?? '').slice(1)) || 0;
let shotFn = camShot; // tests: a stand-in that fails or succeeds on demand
export const setShotFn = (f) => { shotFn = f ?? camShot; };
/** Fetch a new snapshot of a camera from HA (in the background; it is used from the next poll on). */
function shoot(ent) {
  let s = shots.get(ent);
  if (!s) shots.set(ent, (s = { key: null, busy: false, failAt: 0 }));
  if (s.busy) return;
  s.busy = true;
  const key = `s${Date.now()}`;
  shotFn(ent, key).then(() => { if (shotAt(key) > shotAt(s.key)) s.key = key; s.failAt = 0; },
    (e) => { s.failAt = Date.now(); logger(`snapshot ${ent} failed: ${e.message}`); }).finally(() => { s.busy = false; });
}
/** OK / Refresh on a camera: a new snapshot now (shown at full detail once nothing else is on its way, planStills). */
function refreshNow(slot, ent) {
  if (liveOn() || !throttle('refresh', 1000)) return;
  S.manual = { slot, at: Date.now() };
  shoot(ent);
}
/** Tests: a snapshot is being fetched from HA. */
export const uiStillBusy = () => [...shots.values()].some((s) => s.busy);
const urlOf = (xml) => / image="([^"]+)"/.exec(xml)?.[1] ?? null;
/** The picture places of the screen the remote is on: [slot, camera, kind]. */
function stillSlots() {
  if (S.cur === 'cams') return CAMERAS.slice(0, 6).map((c, i) => [`cams.${i}`, c.id, i ? 'grid' : 'grid0']);
  if (liveOn() || S.liveCam === S.cur) return [];
  if (S.cur === 'cam') return [['cam', CAMERAS[S.cam].id, 'view']];
  if (S.cur === 'door') return [['door', DOORBELL.camera, 'view']];
  if (S.cur === 'home' && doorActive()) return [['home.door', DOORBELL.camera, 'hero']];
  if (S.cur === 'dock' && DOCK_CAM) return [['dock', DOCK_CAM, 'dock']];
  return [];
}
/** A picture is on its way to the remote (preloaded, not yet fetched): the radio is busy, nothing else is queued. */
const inFlight = (t) => [...S.vars.values()].some((st) => st.pend && !st.pend.got && t - st.pend.at < 10_000 && (st.pend.started || t - st.pend.at < 1500));
/** The remote has (or shows) the slot's current picture. */
const delivered = (p) => !!p.url && (S.warm.has(p.url) || [...S.vars.values()].some((st) => st.v === p.url));
/** Once a poll, before the content is built: which snapshot each picture place shows, and whether to take a new one. */
function planStills(t) {
  const slots = stillSlots();
  if (!slots.length) return false;
  let busy = inFlight(t);
  const jump = S.backPush && t - S.backPush.at < (S.backPush.ms ?? 10_000) && (!S.backPush.from || S.backPush.from === S.cur);
  const keyQuiet = t - S.lastUser >= KEY_QUIET && !jump, awake = t - S.lastUser < STILL_AWAKE;
  let due = null, near = null;
  for (const [slot, ent, kind] of slots) {
    const K = stillK(kind, ent), s = shots.get(ent);
    let p = S.pics.get(slot);
    // a new visit starts afresh unless its picture is recent (back from a camera to the grid: the grid as it was)
    if (!p || p.ent !== ent || (p.visit !== S.visitAt && (!p.key || t - shotAt(p.key) > K.reuse))) S.pics.set(slot, (p = { ent, visit: S.visitAt, since: t, key: null, sc: 1, sharp: false, url: null }));
    else p.visit = S.visitAt;
    if (!p.key) {
      // the first picture of this visit: a recent one, or a new one; if that fails, the last we have
      if (s?.key && (t - shotAt(s.key) < K.reuse || s.failAt >= p.since)) { p.key = s.key; p.sc = uiOptions().has('noquick') || !camHalf() ? 1 : 2; p.sharp = p.sc === 1; }
      else {
        // 21 Dec: a snapshot under STILL_STALE old is shown at once (the place says how old it is), and a new one is
        // asked for, which takes its place as soon as it is here (below). Was: the layout held back up to 1.5 s for a
        // snapshot that was only asked for at that first poll, so the screen opened empty for 1.2-2.3 s.
        if (s?.key && t - shotAt(s.key) < STILL_STALE) { p.key = s.key; p.sc = 1; p.sharp = true; p.stale = true; }
        if (!(s?.failAt >= p.since)) shoot(ent);
      }
      continue;
    }
    // the old snapshot shown at once: the new one in its place as soon as it is here
    if (p.stale) {
      if (s?.key && shotAt(s.key) > shotAt(p.key)) { p.key = s.key; p.sc = 1; p.sharp = true; p.stale = false; }
      else if (!s?.busy) p.stale = false;
      continue;
    }
    const m = S.manual?.slot === slot ? S.manual : null;
    if (m) {
      if (t - m.at > 15_000 || (s?.failAt >= m.at && !s.busy)) S.manual = null; // gave up: the line says "Couldn't refresh"
      else if (s?.key && shotAt(s.key) >= m.at) { if (!busy) { p.key = s.key; p.sc = !camHalf() || (fullKnown(slot, ent) && fullOk(slot, ent)) ? 1 : 2; p.sharp = true; S.manual = null; busy = true; } }
      else shoot(ent);
      continue;
    }
    // full detail once, after the quick picture has arrived
    if (!p.sharp && p.sc > 1) {
      // (its size is known once the full card has been rendered, in the background; not known after 6 s: stay at half)
      if (!fullOk(slot, ent) || (!fullKnown(slot, ent) && t - p.since > 6000)) p.sharp = true;
      else if (!busy && delivered(p) && t - S.lastUser >= SHARP_AFTER_KEY && fullKnown(slot, ent)) { p.sc = 1; p.sharp = true; busy = true; }
      continue;
    }
    // auto refresh: the oldest picture first, one a poll
    // (the docked screen: nobody touches it, and the dock polls are slow: its camera refreshes all the same)
    if ((kind !== 'dock' && (!awake || !keyQuiet)) || busy || !delivered(p)) continue;
    // the radio must have been quiet for K.quiet, and on a slow link for three times as long as the last camera picture
    // took, so it stays idle about three quarters of the time whatever the Wi-Fi does
    const age = t - shotAt(p.key), quiet = t - S.lastGot, need = Math.max(K.quiet, 3 * (S.stillMs ?? 0));
    if (age >= K.every && quiet >= need) { if (!due || shotAt(p.key) < shotAt(due.p.key)) due = { p, ent, K, s }; }
    else if (age >= K.every - 800 && quiet >= need - 800) { if (!near || shotAt(p.key) < shotAt(near.p.key)) near = { p, ent, K, s }; }
  }
  if (due) {
    const { p, ent, K, s } = due;
    // a snapshot taken after the one shown (usually fetched just ahead, below): show it, else fetch one
    if (s?.key && shotAt(s.key) > shotAt(p.key)) { p.key = s.key; p.sc = camHalf() ? K.autoSc : 1; p.sharp = true; }
    else if (!(t - (s?.failAt ?? 0) < K.every)) shoot(ent);
  } else if (near && !(near.s?.key && shotAt(near.s.key) > shotAt(near.p.key)) && !(t - (near.s?.failAt ?? 0) < near.K.every)) shoot(near.ent); // ahead, so the picture is ready when due
  // 21 Dec: no longer held back: the layout goes at once (a recent snapshot, or the placeholder), see above
  return false;
}
/** What a picture place shows now: { op: picture op fields, at } or null while its first picture is being fetched. */
function stillSrc(slot, ent) {
  const p = S.pics.get(slot);
  let key, sc = 1;
  if (p && p.ent === ent) { if (!p.key) return null; key = p.key; sc = p.sc; } else {
    // not planned (a peek, or Home's warm-up): the newest snapshot we have
    const s = shots.get(ent);
    if (!s?.key) { shoot(ent); return null; }
    key = s.key; sc = !camHalf() || fullOk(slot, ent) ? 1 : 2;
  }
  return { op: { u: `cam:${ent}|${key}`, ...(sc > 1 ? { sc } : {}) }, at: shotAt(key) };
}
/** The image button of a picture place; make(src) builds it (src null: still loading). Keeps the URL for planStills,
 *  and shows full detail at once when the remote already has it. */
function stillPic(slot, ent, make) {
  const src = stillSrc(slot, ent), p = S.pics.get(slot);
  let xml = make(src);
  // the full-detail card is made (and rendered in the background) either way: its size says whether full detail is
  // worth sending for this camera (fullOk)
  const full = src?.op.sc > 1 ? make({ ...src, op: { u: src.op.u } }) : xml, fb = src && cardBytes(urlOf(full));
  if (fb) fullBytes.set(`${slot}|${ent}`, fb);
  if (src?.op.sc > 1 && p && S.warm.has(urlOf(full))) { p.sc = 1; p.sharp = true; xml = full; }
  if (p && p.ent === ent) p.url = urlOf(xml);
  return xml;
}
/** "Updated 15 s ago": 5 s steps under a minute, minutes under an hour, then the time. */
function updatedLine(at, failed, refreshing) {
  if (refreshing) return 'Refreshing…';
  if (!at) return failed ? 'Couldn\'t get a picture' : 'Getting a picture…';
  const d = Math.max(0, Date.now() - at);
  const when = d < 5000 ? 'just now' : d < 60_000 ? `${Math.floor(d / 5000) * 5} s ago` : d < 3600_000 ? `${Math.floor(d / 60_000)} min ago` : ago(at).replace('Today ', '').replace('Yesterday', 'yesterday');
  return failed ? `Couldn't refresh · updated ${when}` : `Updated ${when}`;
}
/** The line for a picture place: its age, and whether the last try failed or HA is away. */
function stillLine(slot, ent, src) {
  const s = shots.get(ent), at = src?.at ?? 0;
  const failed = !ha.connected || s?.failAt > at;
  return updatedLine(at, failed, S.manual?.slot === slot);
}
/** A fact said once: "TV off" needs no "Screen off" under it. What the Frame shows instead is a second fact. */
const tvOffSub = (tv) => (/^(Screen off|Off)$/.test(tv.sub ?? '') ? '' : tv.sub ?? '');

// ── what is on ────────────────────────────────────────────────────────
const lightPct = (l) => {
  const o = S.optLight.get(l.id);
  if (o && Date.now() < o.until) return o.pct;
  if (ha.state(l.id) !== 'on') return 0;
  const b = ha.attr(l.id, 'brightness');
  return b == null ? 100 : Math.round((b / 255) * 100);
};
// 20 Dec (the owner): an app opened from the remote shows at once. The bridge's app often stays on the old one (pyatv
// learns the app from now-playing, and nothing plays yet), so the app we opened is shown until the bridge says anything
// new (another app or another title: then it is the truth), the TV goes off, or 30 min pass.
function launchStart(id, name) {
  const t = atvNow();
  S.launch = { id, name, at: Date.now(), base: { appId: t.appId, app: t.app, title: t.title } };
}
function launched(t) {
  const L = S.launch;
  if (!L) return t;
  const moved = t.appId !== L.base.appId || t.app !== L.base.app || t.title !== L.base.title;
  if (!t.on || moved || Date.now() - L.at > 30 * 60_000) { S.launch = null; return t; }
  const icon = L.id ? iconFor(L.id) : undefined, artFor = (n) => (icon ? img.ma(icon, n) : undefined);
  return { ...t, app: L.name, appId: L.id, title: L.name, sub: Date.now() - L.at < 8000 ? 'Opening...' : 'Nothing playing', state: 'on', playing: false, paused: false, idle: true, progress: null, artSrc: artFor(84), artSrcBig: artFor(288), artAt: artFor };
}
function tvNow() {
  const t = launched(atvNow());
  // a power press shows at once ("Turning on…"), until the socket's watts agree or 20 s pass
  if (S.power && (Date.now() > S.power.until || t.on === S.power.on)) S.power = null;
  const icon = t.appId ? iconFor(t.appId) : undefined;
  const a = t.artAt(512);
  return { ...t, pending: S.power, art: a, isIcon: !!icon && !!a && a.includes(encodeURIComponent(icon)) };
}
function rooms() {
  // only the downstairs speakers (config MUSIC.downstairs), the living room first; four big rows fit
  if (MUSIC.downstairs?.length) return [MUSIC.player, ...MUSIC.downstairs.filter((id) => id !== MUSIC.player)].map((id) => music.players.get(id)).filter((p) => p?.available).slice(0, ROOM_ROWS.length);
  const ids = MUSIC.rooms.map((r) => r.id);
  if (MUSIC.roomsFromMa) for (const p of music.players.values()) if (!ids.includes(p.player_id) && p.available && p.enabled !== false && !p.hide_in_ui && p.provider === 'sonos') ids.push(p.player_id);
  return ids.map((id) => music.players.get(id)).filter((p) => p?.available).slice(0, 6);
}
function apps() {
  const all = (atvb.apps.length ? atvb.apps : (ha.attr(APPLE_TV.media, 'source_list') ?? []).map((n) => ({ name: n, id: null }))).filter((x) => !APPLE_TV.hiddenApps.includes(x.name));
  const rank = (x) => { const i = APPLE_TV.favouriteApps.indexOf(x.name); return (APPLE_TV.lastApps ?? []).includes(x.name) ? 9999 : i < 0 ? 999 : i; };
  return [...all].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}
const pageOf = (name, n, per) => { const total = Math.max(1, Math.ceil(n / per)); S.page[name] = Math.max(0, Math.min(S.page[name] ?? 0, total - 1)); return { pg: S.page[name], total }; };
/** 20 Dec (the owner): on a short last page the empty places are still focus stops (they are fixed in gui_xml). When the
 *  focus lands on one, the stop to send it to instead: the last filled place (the first stop when nothing is there). */
function emptyStop(name, k) {
  if (k == null || !Number.isFinite(k)) return null;
  // the search screen: its four result places come first; with nothing there, the key under them (2 abc)
  // the search screen: its result places, then its suggested words; an empty one sends the focus to the nearest
  // filled place above it, or to the key under them all (ABC)
  if (name === 'search') {
    const R = SEARCH_ROWS.length, W = SEARCH_WORDS.length, abc = R + W + 1;
    if (k >= R + W) return null;
    const n = SR.page().rows.length;
    if (k < R) return k < n ? null : n ? n - 1 : abc;
    const w = SR.completions().length;
    return k - R < w ? null : w ? R + w - 1 : abc;
  }
  const rows = { list: [0, LIST_PER, () => listItems(S.listKind)?.length], apps: [0, APPS_PER, () => apps().length],
    item: [ITEM_PILLS.length, ITEM_PER, () => itemNow()?.tracks.length], queue: [3, 7, () => (music.queueItems ?? []).length],
    heat: [0, HEAT_PER, () => HEAT.count()] }[name];
  if (!rows) return null;
  const [from, per, len] = rows, n = len();
  if (n == null || k < from) return null;
  const pg = Math.max(0, Math.min(S.page[name] ?? 0, Math.ceil(n / per) - 1)); // as pageOf clamps it when drawing
  const filled = Math.max(0, Math.min(per, n - pg * per));
  if (k - from < filled) return null;
  return filled ? from + filled - 1 : from > 0 ? from - 1 : null;
}
const doorActive = () => HAS.doorbell && Date.now() < door.popupUntil;
const camBucket = (ms) => Math.floor(Date.now() / ms);

// ── screens ───────────────────────────────────────────────────────────
// stops: fixed focus places { x, y, w, h, ok, long, left, right } (callbacks); live(): the area's elements.
const grid = (n, cols, x0, y0, w, h, gx = G, gy = G) => Array.from({ length: n }, (_, i) => ({ x: x0 + (i % cols) * (w + gx), y: y0 + Math.floor(i / cols) * (h + gy), w, h }));
// Apps: eight a page, 2 x 4 (round 6: one picture an app, so a page is 8 pictures)
const APPS_PER = 8;
const APP_CELLS = grid(APPS_PER, 2, P, 8, 218, 148);
const LIB_CELLS = grid(KINDS.length, 2, P, 8, 218, 150);
// the Now playing buttons (music.now_playing.buttons): [what, glyph, label, screen]; their stops follow prev / play / next
const NP_BTN = { queue: ['queue', 'Queue', 'zqueue'], library: ['library', 'Library', 'zlib'], speakers: ['rooms', 'Speakers', 'zrooms'] };
const NP_BUTTONS = MUSIC.npButtons.filter((b) => NP_BTN[b]);
const npStop = (b, or = 1) => (NP_BUTTONS.includes(b) ? 3 + NP_BUTTONS.indexOf(b) : or);
// List: seven rows a page, each one picture (cover 56 + title + second line); round 6, was nine covers 3 x 3
const LIST_PER = 7;
const LIST_CELLS = grid(LIST_PER, 1, P, 8, 448, 80, 0, 8);
const LIST_ROW_H = 76; // the row's picture: 448 x 76 x 4 = 136 192 B, inside a 139 000 B slot (forty of them; see the list screen)
const ITEM_PILLS = grid(4, 4, P, 152, 103, TOUCH);
// Search (20 Dec): four result rows over a 3 x 4 keypad of 144 x 72 keys (8 apart; the keypad ends at 644, the foot at 668)
// 20 Dec: three result rows, then a line of three suggested words (to finish the word being typed), then the keys
const SEARCH_ROWS = grid(3, 1, P, 8, 448, TOUCH, 0, 8);
const SEARCH_WORDS = grid(3, 3, P, 248, 144, TOUCH, 8, 0);
const SEARCH_KEYS = grid(12, 3, P, 332, 144, TOUCH, 8, 8);
// [action, label]: a digit's action is zzs.k.<digit>
// 20 Dec (the owner): letters only, no numbers on the keys or in the cycle; 1 is the space, 0's place cycles the filter
const KEYPAD = [['1', 'Space'], ['2', 'ABC'], ['3', 'DEF'], ['4', 'GHI'], ['5', 'JKL'], ['6', 'MNO'], ['7', 'PQRS'], ['8', 'TUV'], ['9', 'WXYZ'], ['del', 'Delete'], ['filter', 'Filter'], ['clr', 'Clear']];
const keyAct = (a) => TA(/^\d$/.test(a) ? `zzs.k.${a}` : `zzs.${a}`);
const ITEM_PER = 5;
const ITEM_ROWS = grid(ITEM_PER, 1, P, 236, 448, TOUCH, 0, 8);
const QUEUE_PILLS = grid(3, 3, P, 8, 141, TOUCH, 12.5);
// Now playing's buttons: three as the Queue's pills; one or two share the width the same way
const npPills = () => (NP_BUTTONS.length === 3 ? QUEUE_PILLS.map(round) : grid(NP_BUTTONS.length, NP_BUTTONS.length, P, 8, NP_BUTTONS.length === 2 ? 218 : 448, TOUCH, 12).map(round));
const QUEUE_ROWS = grid(7, 1, P, 92, 448, TOUCH, 0, 8);
const ROOM_ROWS = grid(Math.max(1, Math.min(4, MUSIC.downstairs.length)), 1, P, 8, 448, MUSIC.downstairs.length <= 2 ? 148 : 104, 0, 16);
// (Phase 3: sized by the room with the most, so moving between rooms never changes the layout)
const LIGHT_ROWS = grid(Math.min(5, LIGHTS_MAX), 1, P, 8, 448, 104, 0, 12);
// round 16, `scenes`: Bright / Focus / Relax under the five rows (5 x 104 + 4 x 12 ends at 576), their marks at 662
const LIGHT_SCENES = grid(Math.min(3, SCENES_MAX + (LIGHT_PAUSE ? 1 : 0)), 3, P, 588, 144, 72, 8); // the last place: pause automations (when the house has light_pause)
/** 17 Dec: lighting automations paused? { on, left } (minutes left, from the HA timer's finishes_at) */
function lightPause() {
  if (!LIGHT_PAUSE) return { on: false, left: 0 };
  if (ha.state(LIGHT_PAUSE.timer) !== 'active') return { on: false, left: 0 };
  const end = Date.parse(ha.attr(LIGHT_PAUSE.timer, 'finishes_at') ?? '');
  return { on: true, left: end ? Math.max(1, Math.ceil((end - Date.now()) / 60_000)) : 0 };
}
const pauseLabel = (lp) => (lp.on ? 'Paused' : LIGHT_PAUSE.name); // 17 Dec: just "Paused" (the time left did not fit)
const CAM_THUMBS = grid(5, 3, P, 272, 141, 104, 12.5);
// round 16, `doorbell`: the alert's buttons under the still (its line ends at 474): two replies, then three
const DOOR_REPLIES = grid(2, 2, P, 488, 218, TOUCH);
const DOOR_ROW2 = grid(3, 3, P, 576, 144, TOUCH, 8);
const round = (r) => ({ ...r, x: Math.round(r.x), y: Math.round(r.y) });
/** The foot line: what an action just did, else the screen's hint. */
const foot = (hint = '', y = 668) => (withNative() ? nt(P, y, 448, 28, toastNow() ?? hint, 'geist15', T().ink1, 'Center') : tx(P, y, 448, 28, toastNow() ?? hint, 'small', T().ink1, 'Center'));
const pagerHint = (pg, total, other = '') => (total > 1 ? `${pg + 1} / ${total}` : other);
/** Round 15b, `native`: the foot also names the key that matters most on the screen (short); without the word as before. */
const keyHint = (line, key) => (withNative() ? [line, key].filter(Boolean).join(' - ') : line);
/** A row's volume or level step: an icon-only button, the size of a touch target, the same picture everywhere. */
// behind (24 Dec): the colour under the button when it stands on a card (Heating's `overtext` cards), so its box is the
// card's colour on the remote and not the plain screen colour of a button without a background; on the page, unset
const stepBtn = (x, y, h, kind, click, behind) => {
  const c = T(), cx = 40, cy = h / 2;
  // round 12, `shapes`: the circle is the button's own background (edgeRadius = half its size) and the sign is its
  // label in the firmware's large face ("+" and "-" are ASCII; the icon font has no plain plus or minus). No picture.
  // Round 13: off. The firmware does not draw edgeRadius = half the size as a circle but as a barrel (photo, 15 Dec),
  // so the step is the drawn circle picture again: one picture per sign, reused on every row and kept by warmup.
  if (false && withShapes()) return `<button x="${x + 4}" y="${y + Math.round((h - 72) / 2)}" height="72" width="72" alignment="Center" edgeRadius="36" onClick="${esc(click)}" backgroundColor="${A(c.surface2)}" activeBackgroundColor="${A(c.lit)}" font="large" text="${kind === 'minus' ? '-' : '+'}" textColor="${A(c.ink0)}" activeTextColor="${A(c.ink0)}"/>`;
  if (overDisc()) return discBtn(x + 4, y + Math.round((h - 72) / 2), 72, kind, click, c.surface2, c.ink0, behind);
  const ops = kind === 'minus' ? [{ o: 'r', x: cx - 9, y: cy - 1, w: 18, h: 2, r: 1, c: c.ink0 }] : [{ o: 'i', n: kind, x: cx - 12, y: cy - 12, z: 24, c: c.ink0 }];
  // round = action: a 72 px circle, centred in the row (the row is the focus stop)
  // Round 13: the disc is drawn in the picture (transparent corners) and the button has no native background: the
  // firmware draws edgeRadius = half the size as a barrel or a square (photos, 15 Dec).
  // On a card (`behind`): the card's colour is the native background (pressed too: only the disc's picture shows the
  // press then, as on the page), so the see-through corners show the card, not the plain screen colour
  return ib(x + 4, y + Math.round((h - 72) / 2), 72, 72, [{ o: 'r', x: 0, y: 0, w: 72, h: 72, r: 36, c: c.surface2 }, ...ops.map((o) => ({ ...o, x: o.x - 4, y: o.y - (h - 72) / 2 }))], click, behind ? { bg: behind, abg: behind, r: 0, edge: false } : undefined);
};
/** Round buttons are for transport only: the main one amber and 104 px on every screen, the side ones 80 px. */
const roundBtn = (x, y, d, icon, click, main, can = true) => {
  const c = T(), z = 32;
  // Round 12. `shapes`: the main (amber) circle is a native button, its background the disc (edgeRadius = half its
  // size, the way every round button's background already is) and its glyph the firmware's ringed play / pause, or
  // the large power sign: one element, nothing on top of anything, no picture. With `gfx` beside it (unproven, see
  // KNOWLEDGE 8g round 12) the disc is a graphicElement under a button without a background instead: exactly the
  // same place and size, the button is the touch target.
  // Round 13: play / pause / previous / next stay pictures (the standard solid glyphs): the font's own transport
  // glyphs carry a thin ring, which looked wrong inside the amber disc (the owner, 15 Dec). Only power uses the glyph.
  // Round 13: the native disc (edgeRadius = d / 2) draws as a barrel, not a circle, so power is a picture as well.
  if (false && main && withShapes() && !RINGED.has(icon)) {
    const fill = can ? c.amber : c.surface2, ink = can ? c.amberInk : c.ink3, g = icon === 'power' ? 'powerbig' : icon;
    if (uiOptions().has('gfx')) return `<graphicElement type="Rectangle" x="${x}" y="${y}" width="${d}" height="${d}" edgeRadius="${d / 2}" elementColor="${A(fill)}"/>` + ico(x, y, d, d, g, click, { fg: ink, afg: can ? mix(c.amber, '#000000', 0.45) : ink });
    return ico(x, y, d, d, g, click, { fg: ink, bg: fill, abg: can ? mix(c.amber, '#000000', 0.15) : c.lit, r: d / 2 });
  }
  // `icons`: the side buttons. Previous / next / skip are ringed glyphs, so the 58 px ring is the round button and
  // there is no disc behind it; power keeps its disc.
  if (false && !main && withIcons() && GLYPH[icon] && !RINGED.has(icon)) return ico(x, y, d, d, icon, click, { bg: c.surface2, r: d / 2 });
  // Round 13: the disc is in the picture, no native background (edgeRadius = d / 2 draws as a square on the remote).
  if (overDisc()) return discBtn(x, y, d, icon, click, main && can ? c.amber : c.surface2, main ? (can ? c.amberInk : c.ink3) : c.ink0);
  return ib(x, y, d, d, [{ o: 'r', x: 0, y: 0, w: d, h: d, r: d / 2, c: main && can ? c.amber : c.surface2 }, { o: 'i', n: icon, x: (d - z) / 2, y: (d - z) / 2, z, c: main ? (can ? c.amberInk : c.ink3) : c.ink0 }], click);
};
/** The title card under a hero picture: the title in Bricolage 28, one quieter line under it (alone, the title is centred). */
const heroTitle = (title, sub, c) => [
  { o: 't', x: 224, y: sub ? 36 : 50, w: 432, s: title, z: TYPE.l, wt: 600, f: 'b', c: c.ink0, a: 'middle' },
  ...(sub ? [{ o: 't', x: 224, y: 64, w: 432, s: sub, z: TYPE.xs, c: c.ink1, a: 'middle' }] : [])
];
/** Now playing's cover (300 x 300), for the state `s`. One function, so the cover of the track that comes next can be
 *  named and sent to the remote ahead of a skip (aheadPics). */
function npArtBtn(s, since) {
  const c = T();
  if (!s.title) return ib(90, 6, 300, 300, art(null, 0, 0, 300, 14, s.ok ? 'music' : 'offline', c), GO('zlib'), {});
  return quickPic(since, (q) => ib(90, 6, 300, 300, art(s.art?.replace(/#appicon$/, ''), 0, 0, 300, 14, s.tv ? 'tv' : 'music', c, { ...(s.art?.endsWith('#appicon') ? { ic: true, r: 60 } : s.tv ? wholeArt(s.art) : {}), ...q }), TA('zzplay'), { p: true, now: !!q.sc }));
}
// ── round 17, `heroart`: Home's hero as one picture ────────────────────────────────────────────────────────────────
// One cached picture a state (448 x 132: the 300 000 B class), the text laid over it in see-through native textViews
// (v4: backgroundColor #00000001 paints no box), and the state's one action as a round native button on the picture
// with a small label under it (Relax / Pause / Play / Turn on / Look), the same place in every state. Two lines at most:
// a large headline and one quiet line. The pictures: music = the cover beside a soft backdrop of its own colours;
// TV on = the programme the same way; the Frame off or showing art = the Frame drawn (walnut frame, mat, artwork) on a
// dusk wall; evening lights = a warm amber glow; the doorbell = its camera still. A see-through text that changes costs
// the remote a full redraw (FIRMWARE-V4 1.4), so only the headline and the line under it are see-through, and they
// change with the track or the state, rarely. The progress bar elsewhere stays opaque.
/** The Samsung Frame, drawn: a walnut frame with a slim dark gap, a pale mat and a quiet landscape in Moonlit colours.
 *  Static SVG (no outside picture), so a card that holds it is fetched once. w wide, 16:9, top left at x, y. */
function frameSvg(x, y, w, id = 'f') {
  const h = Math.round(w * 9 / 16), b = Math.max(2, Math.round(w * 0.028)) /* 17 Dec: thinner walnut frame */, gap = Math.max(1, Math.round(w * 0.012)), mat = Math.max(4, Math.round(w * 0.075));
  const ax = x + b + gap + mat, ay = y + b + gap + mat, aw = w - 2 * (b + gap + mat), ah = h - 2 * (b + gap + mat);
  const P2 = (pts) => pts.map(([u, v]) => `${(ax + u * aw).toFixed(1)},${(ay + v * ah).toFixed(1)}`).join(' ');
  return `<defs><linearGradient id="${id}w" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8a5a34"/><stop offset="0.45" stop-color="#6b4226"/><stop offset="1" stop-color="#4a2c18"/></linearGradient>`
    + `<linearGradient id="${id}s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#26304a"/><stop offset="0.6" stop-color="#4b4a66"/><stop offset="1" stop-color="#8a6a66"/></linearGradient>`
    + `<clipPath id="${id}c"><rect x="${ax}" y="${ay}" width="${aw}" height="${ah}"/></clipPath></defs>`
    + `<rect x="${x + 3}" y="${y + 5}" width="${w}" height="${h}" rx="2" fill="#000000" opacity="0.45"/>`
    + `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="2" fill="url(#${id}w)"/>`
    + [0.22, 0.48, 0.71].map((v) => `<path d="M${x} ${(y + v * h).toFixed(1)} C${x + w * 0.3} ${(y + v * h - 2).toFixed(1)} ${x + w * 0.6} ${(y + v * h + 2).toFixed(1)} ${x + w} ${(y + v * h).toFixed(1)}" stroke="#3a2212" stroke-width="0.8" opacity="0.35" fill="none"/>`).join('')
    + `<rect x="${x + b}" y="${y + b}" width="${w - 2 * b}" height="${h - 2 * b}" fill="#1a110a"/>`
    + `<rect x="${x + b + gap}" y="${y + b + gap}" width="${w - 2 * (b + gap)}" height="${h - 2 * (b + gap)}" fill="#ece4d4"/>`
    + `<g clip-path="url(#${id}c)"><rect x="${ax}" y="${ay}" width="${aw}" height="${ah}" fill="url(#${id}s)"/>`
    + `<circle cx="${(ax + aw * 0.7).toFixed(1)}" cy="${(ay + ah * 0.3).toFixed(1)}" r="${(ah * 0.13).toFixed(1)}" fill="#f4b860" opacity="0.9"/>`
    + `<polygon points="${P2([[0, 0.72], [0.2, 0.5], [0.38, 0.66], [0.58, 0.44], [0.82, 0.64], [1, 0.52], [1, 1], [0, 1]])}" fill="#3c4562"/>`
    + `<polygon points="${P2([[0, 0.86], [0.26, 0.7], [0.5, 0.82], [0.74, 0.68], [1, 0.8], [1, 1], [0, 1]])}" fill="#262c40"/>`
    + `<rect x="${ax}" y="${(ay + ah * 0.9).toFixed(1)}" width="${aw}" height="${(ah * 0.1).toFixed(1)}" fill="#c9a36a" opacity="0.35"/></g>`;
}
/** A wall for the Frame: a dusk gradient with a faint warm glow (night) or a cool slate (day). */
const wallSvg = (w, h, id = 'wl', r = 0) => { const day = T().name === 'day'; return `<defs><radialGradient id="${id}" cx="0.3" cy="0.35" r="0.9"><stop offset="0" stop-color="${day ? '#4a5c74' : '#2a2420'}"/><stop offset="1" stop-color="${day ? '#2b3a50' : '#0c0b0a'}"/></radialGradient></defs><rect width="${w}" height="${h}" rx="${r}" fill="url(#${id})"/>`; };
/** A see-through native text (v4). */
const ntSee = (...a) => nt(...a).replace('<textView ', `<textView backgroundColor="${SEE}" `);
// ── round 17, `onepic`: one picture a page, see-through native buttons and labels on it ─────────────────────────────
// A page's pictures cost the remote one fetch each (~0.15 s and a slot each, KNOWLEDGE 8e). With v4 see-through
// (backgroundColor #00000001 paints nothing, confirmed on the device 17 Dec) the page can be one picture with native
// buttons over it that only take the touch, and the focus frame drawn by the copies as always:
//   Library: the six tiles (cards and collages) are one 448 x 474 picture (the 720 000 B class, 16 slots; it was six
//            92 px collages of the 32 768 B class); the names and counts are see-through native text on it.
//   List:    the column of up to seven covers is one 72 px wide picture (the 139 000 B class; it was seven 72 x 72
//            pictures of the 32 768 B class); titles stay native text on their own cards, beside it.
// Not done: the album page is one picture already (the cover); the camera grid refreshes each still on its own every
// ~30 s, so one picture would be fetched again whole for each refresh (five times the bytes).
// A see-through element that changes costs the remote a full redraw, so only texts that change rarely lie on the
// picture (the counts change once, when a list loads); the touch buttons never change.
const hit = (x, y, w, h, click, r = 14) => `<button x="${x}" y="${y}" height="${h}" width="${w}" onClick="${esc(click)}" backgroundColor="${SEE}" activeBackgroundColor="${SEE}" frameColor="#00000000" edgeRadius="${r}"/>`;
function libOnePic(c) {
  const f = LIB_CELLS[0], l = LIB_CELLS[LIB_CELLS.length - 1], gy = f.y, gh = l.y + l.h - f.y, ops = [], els = [];
  let any = false;
  LIB_CELLS.forEach((r, i) => {
    const [kind, name] = KINDS[i], items = listItems(kind), covers = libCovers(items), ox = r.x - P, oy = r.y - gy, cx = ox + Math.round((r.w - 92) / 2), click = `${TA(`zzlib.ok.${i}`)};${GO('zlist')}`;
    ops.push({ o: 'r', x: ox, y: oy, w: r.w, h: r.h, r: 18, c: c.surface }, { o: 'b', x: ox, y: oy, w: r.w, h: r.h, r: 18, c: mix(c.surface2, '#ffffff', 0.06) });
    const pics = covers.length >= 4 ? covers.slice(0, 4).map((u, j) => art(u, cx + (j % 2) * 48, oy + 10 + Math.floor(j / 2) * 48, 44, 8, 'music', c)).flat() : art(covers[0] ?? null, cx, oy + 10, 92, 10, 'music', c);
    if (covers.length) any = true;
    ops.push(...pics);
    els.push(hit(r.x, r.y, r.w, r.h, click, 18),
      ntSee(r.x + 10, r.y + 104, r.w - 20, 22, name, 'geist18', c.ink0, 'Center'), ntSee(r.x + 10, r.y + 126, r.w - 20, 22, !items ? 'Loading' : items.length ? `${items.length}${items.length >= 240 ? '+' : ''} items` : 'Empty', 'geist15', c.ink2, 'Center'));
  });
  return [ib(P, gy, 448, gh, ops, `${TA('zzlib.ok.0')};${GO('zlist')}`, { p: any, page: true }), ...els];
}
function listOnePic(rows, c) {
  const cells = rows.map((_, i) => round(LIST_CELLS[i])), y0 = cells[0].y + 4, h = cells[cells.length - 1].y + 4 + 72 - y0, ops = [], els = [];
  rows.forEach((it, i) => {
    const r = cells[i], kind = it.type ? it.type.charAt(0).toUpperCase() + it.type.slice(1) : '', click = `${TA(`zzl.ok.${i}`)};${GO('zitem')}`;
    ops.push(...art(it.image, 0, r.y + 4 - y0, 72, it.type === 'artist' ? 36 : 10, it.type === 'radio' ? 'radio' : 'music', c));
    els.push(hit(r.x, r.y + 4, 72, 72, click, 10), ...under(r.x + 80, r.y + 4, 368, 72, click), ...rowText(r.x + 96, r.y + 4, 340, it.name, it.sub ?? kind, c));
  });
  return [ib(cells[0].x, y0, 72, h, ops, `${TA('zzl.ok.0')};${GO('zitem')}`, { p: rows.some((it) => it.image), page: true }), ...els];
}
/** With `overtext`, artwork that lies on a surface card: its picture is opaque, so the corners outside its rounding
 *  are filled with the card's colour instead of the page's. */
const onCard = (ops) => (overText() ? [{ o: 'r', x: 0, y: 0, w: 480, h: 480, r: 0, c: T().surface }, ...ops] : ops);
/** A list row's words with `native`: title (Geist 18) and one line under it (Geist 15), beside the row's button. */
const rowText = (x, y, w, title, sub, c) => [nt(x, y + 10, w, 26, title, 'geist18', c.ink0), nt(x, y + 38, w, 22, sub, 'geist15', c.ink2)];
// round 16, `smartkeys`: MUTE acts on release, and held it pauses everything (zzmutelong)
const VOLKEYS = { VOLUP: { p: TA('zzvolup'), lr: TA('zzvolup') }, VOLDOWN: { p: TA('zzvoldn'), lr: TA('zzvoldn') }, MUTE: SMART_KEYS ? { r: TA('zzmute'), lp: TA('zzmutelong') } : { p: TA('zzmute') } };
const pageKeys = (s) => ({ CHUP: { p: TA(`zz${s}.pgn`) }, CHDOWN: { p: TA(`zz${s}.pgp`) } });
// arrows only ever move the focus; past the last row of a paged list, DOWN (and UP at the top) scrolls to the next page
const pageEdges = (s) => ({ down: TA(`zz${s}.pgn`), up: TA(`zz${s}.pgp`) });

/** The lighting scene that is on (the last one switched on, while SCENE_LIGHT is on and within 12 hours), or the scene
 *  (lighting or house) pressed here in the last 6 s: { id, name } or null. */
function activeScene() {
  if (S.scene && Date.now() < S.scene.until) return { id: S.scene.id, name: S.scene.name ?? SCENES.find((x) => x.id === S.scene.id)?.name ?? '' };
  const lounge = !SCENE_LIGHT || ha.state(SCENE_LIGHT) === 'on';
  const latest = SCENES.map((x) => [x.id, Date.parse(ha.state(x.id)) || 0]).sort((a, b) => b[1] - a[1])[0];
  return lounge && latest?.[1] && Date.now() - latest[1] < 12 * 3600_000 ? { id: latest[0], name: SCENES.find((x) => x.id === latest[0])?.name ?? '' } : null;
}
// Home (src/ui/home.js): its rows and scene places come from the config (Phase 3, src/ui/layout.js); the parts of
// ui.js it draws with are handed to it here
const HL = homeLayout({ native: withNative(), scenesOn: SCENES_ON });
const HERO_H = HL.heroH, HOME_SCENES = HL.scenes, SCENE_MARK_Y = HL.sceneMarkY;
const HOME = homeScreen({ HL, P, A, mix, DOOR_SCREEN, TA, GO, ago, S, T, ib, asc, ico, withIcons, withNative, overText, adaptiveOn, SCENES_ON, SEE, HERO2, hf, hv, nt, gb, under, has40, vmark, nb, mark, wholeArt, art, stillPic, tvOffSub, lightPct, tvNow, doorActive, foot, roundBtn, frameSvg, wallSvg, ntSee, VOLKEYS, activeScene });
const { evening, homeContext, homeSceneAt, upNextNow, musicTile, tileBtn, musicHero, heroArt, heroState, HERO_BTN } = HOME;
// 23 Dec: the Heating screen (src/ui/heating.js), built only in a house with a heating section (SCREENS_ON)
const HEAT = heatingScreen({ HL, P, A, T, TA, GO, S, mix, gb, ib, ico, nt, tx, hf, mark, stepBtn, under, vmark, withIcons, foot, block, HA_OFF, withNative, overText, pageOf, pagerHint, keyHint, VOLKEYS, pageKeys, pageEdges, grid, exec, throttle, say, logger: (l) => logger(l) });
const SCREENS = {
  home: HOME.home,

  np: {
    // Arrows move the focus like everywhere: previous / play / next, and under them Queue / Library / Speakers.
    // OK presses the focused one. CH+ / CH- are next / previous track from any focus.
    title: 'Now playing', parent: ['home', HL.stopOf('music')], backVia: 'server', poke: true, start: 1,
    stops: [
      { x: 84, y: 460, w: 80, h: 80, ok: TA('zzprev') }, { x: 188, y: 448, w: 104, h: 104, ok: TA('zzplay') }, { x: 316, y: 460, w: 80, h: 80, ok: TA('zznext') },
      // Queue / Library / Speakers are Music Assistant's (Phase 3: providers.music ha has none of them)
      ...(HAS.ma ? npPills().map((r, i) => ({ x: r.x, y: 572, w: r.w, h: TOUCH, ok: GO(NP_BTN[NP_BUTTONS[i]][2]) })) : [])
    ],
    // BACK key: the Apple TV's back while this shows the TV, else back a screen (zzbk.np); the header arrow always leaves
    // 16 Dec, `native` (the owner, option A): the BACK key is always screen back here, on the remote itself (localBack);
    // the Apple TV's back stays on Home and on the Apple TV screen. MENU is unchanged.
    keys: { ...VOLKEYS, CHUP: { p: TA('zznext') }, CHDOWN: { p: TA('zzprev') }, ...(withNative() ? {} : { BACK: { p: TA('zzbk.np') } }), MENU: { p: TA('zzmn.np') } },
    header: (c) => `<textView x="370" y="0" height="70" width="100" alignment="Right" font="${hv()}" textColor="${A(c.ink2)}" text="[[kvol]]"/>`,
    live() {
      const c = T(), s0 = npState(), els = [];
      // just after Play on an item: say so at once, until Music Assistant reports the new track (or 8 s pass)
      let st = S.starting && Date.now() < S.starting.until ? S.starting : null;
      if (st && s0.title && s0.title !== st.was && s0.playing) st = S.starting = null;
      const s = st ? { ...s0, title: st.name, artist: 'Starting…', album: '', art: st.art, duration: 0, playing: true, tv: false } : s0;
      // Round 9. The layout is the same for every track (the cover's placeholder used to be the track's title, so each
      // new track rebuilt the whole area: a blank flash and every picture drawn again). The cover: the quick one first
      // when the screen is opened or the track changes (trackAt), shown at once (`now`), then the sharp one in place.
      const key = `${s.title}|${s.art}`;
      if (key !== S.npKey) { S.npKey = key; S.trackAt = Date.now(); }
      // (after a track change the sharp cover follows 1.5 s later, a second sooner than after opening the screen)
      const title = s.title || (s.ok ? 'Nothing playing' : MUSIC_OFF[1]);
      const sub = s.title ? [s.artist, s.album].filter(Boolean).join(' · ') : s.ok ? (HAS.ma ? 'OK carries on, or pick from the library' : 'OK carries on') : MUSIC_OFF[2];
      // round 17, `npart` (v4+): music with a cover: the cover is the backdrop, 448 x 392 (the 720 000 B class, one
      // picture as before), darkened towards its foot inside the picture, and the title and the line under it lie on it
      // as see-through native text (a full redraw on the remote once a track, with the new cover anyway). The bar, the
      // times and the buttons stay below it, opaque.
      const artBack = NPART() && !s.tv && !!s.art;
      if (artBack) els.push(ib(P, 8, 448, 392, [{ o: 'r', x: 0, y: 0, w: 448, h: 392, r: 18, c: c.surface }, { o: 'im', u: s.art, x: 0, y: 0, w: 448, h: 392, r: 18 }, { o: 'sc', x: 0, y: 220, w: 448, h: 172, r: 18, c: '#000000', a0: 0, a1: 0.82 }], TA('zzplay'), { bg: c.surface, p: true }),
        ntSee(P + 16, 316, 416, 34, title, 'brico28', '#f5f1e8', 'Center'), ntSee(P + 16, 356, 416, 22, sub, 'geist15', '#d8d2c6', 'Center'));
      else els.push(npArtBtn(s, S.cur === 'np' ? Math.max(S.at.np, S.trackAt - 1000) : 0));
      // The title and the line under it are native text (STYLE 9.3: text that changes is native): a new track's name is
      // on the screen with the first answer after the key, no picture to render, fetch and switch. Folded to ASCII like
      // every native text. `pictitle` in ui-options brings the picture title (Bricolage 28) back.
      // round 15, `native`: the title in Bricolage 28 (the face the title card had) and the line under it in Geist 15
      if (artBack) { /* on the cover, above */ }
      else if (withNative()) els.push(nt(P, 316, 448, 40, title, 'brico28', c.ink0, 'Center'), nt(P, 358, 448, 26, sub, 'geist15', c.ink1, 'Center'));
      else if (uiOptions().has('pictitle')) els.push(ib(P, 314, 448, LIST_ROW_H, heroTitle(title, sub, c).map((o) => ({ ...o, y: o.y - 2 })), TA('zzplay'), {}));
      else els.push(tx(P, 318, 448, 40, clean(title, 34), 'normal', c.ink0, 'Center'), tx(P, 360, 448, 28, clean(sub, 52), 'small', c.ink1, 'Center'));
      // the bar and its times are always there (empty without a length), so a new track never rebuilds the screen
      const has = !!s.title && s.duration > 0;
      els.push(bar(40, 406, 400, 4, has ? (s.elapsed / s.duration) * 100 : 0, c));
      els.push(tx(40, 416, 150, 24, has ? fmtTime(s.elapsed) : s.title && s.playing && !s.tv && !st ? 'LIVE' : '', hf('small'), c.ink2, 'Left'), tx(290, 416, 150, 24, has ? fmtTime(s.duration) : '', hf('small'), c.ink2, 'Right'));
      els.push(roundBtn(84, 460, 80, 'prev', TA('zzprev')), roundBtn(188, 448, 104, s.playing ? 'pause' : 'play', TA('zzplay'), true, s.ok !== false), roundBtn(316, 460, 80, 'next', TA('zznext')));
      if (HAS.ma) npPills().forEach((r, i) => { const [g, label, to] = NP_BTN[NP_BUTTONS[i]]; els.push(pill(r.x, 572, r.w, TOUCH, g, label, GO(to))); });
      const nx = (music.queueItems ?? [])[(music.queue?.current_index ?? 0) + 1 - (music.queueStart ?? 0)];
      // round 17, `upnext`: the line at the foot names the next track and its artist (npNext: after a waiting skip, the
      // one after that), native text set in place. The bar and times above already move with every answer (npState
      // counts the elapsed time on from Music Assistant's last report), so they advance with each poll while the
      // remote is in use (the poke, every 2 s for 90 s after a key); no poll is added.
      const un = UPNEXT() && !s.tv && MUSIC.npFoot === 'next' ? npNext() : null;
      if (MUSIC.npFoot === 'none') els.push(foot(''));
      else if (un) els.push(foot(`Up next: ${clean([un.title, un.artist].filter(Boolean).join(' - '), 60)}`));
      else els.push(foot(s.tv ? (withNative() ? `Menu: ${TV_NAME} home` : `Back = ${TV_NAME} back`) : MUSIC.npFoot === 'next' && (nx?.name || nx?.title) ? `Next: ${clean(nx.title ?? nx.name, 40)}` : withNative() && s.title ? (HAS.ma ? 'CH: next track - Menu: queue' : 'CH: next track') : ''));
      return els;
    }
  },

  atv: {
    // The one screen where the arrows do not move a focus: they are the Apple TV's own arrows, which is what this
    // screen is for. The BACK key is the Apple TV's back here (and on Home / Now Playing while the TV is what is on);
    // the header's back arrow and HOME leave the screen.
    title: TV_NAME, parent: ['home', HL.stopOf('tv')], poke: true, direct: true,
    keys: {
      ...VOLKEYS,
      UP: { p: TA('zza.up'), lr: TA('zza.up') }, DOWN: { p: TA('zza.down'), lr: TA('zza.down') }, LEFT: { p: TA('zza.left'), lr: TA('zza.left') }, RIGHT: { p: TA('zza.right'), lr: TA('zza.right') },
      OK: { r: TA('zza.ok'), lp: TA('zzah.ok') }, BACK: { r: TA('zza.back'), lp: TA('zzah.back') }, MENU: { r: TA('zza.home'), lp: TA('zza.cc') },
      CHUP: { p: TA('zza.fwd') }, CHDOWN: { p: TA('zza.rew') }
    },
    // 23 Dec, the owner: no power icon in the header ("we don't need the two power buttons, just keep the big one"):
    // the screen's own big button turns the TV on, the POWER key turns it on or off
    live() {
      const c = T(), tv = tvNow(), els = [], pend = tv.pending;
      // 20 Dec (the owner: "looks like it's floating"): TV power moved into the header, where Home has its gear
      // round 17, `heroart`: off (or showing art), the Frame itself, drawn (one static picture, fetched once)
      if (HERO2() && !tv.on && ha.connected) els.push(ib(116, 6, 248, 248, [{ o: 'svg', s: frameSvg(14, 62, 220, 'af') }], TA('zzpower'), { ph: 'TV', p: true, page: true })); // 19 Dec: opaque (a smaller picture class): the 300 kB see-through one was never fetched after a reload // 17 Dec: no wall square behind it (it showed as a box above the Frame)
      else els.push(ib(116, 6, 248, 248, art(tv.art, 0, 0, 248, 14, ha.connected ? 'tv' : 'offline', c, tv.isIcon ? { ic: true, r: 50 } : wholeArt(tv.art)), TA(tv.on ? 'zza.play' : 'zzpower'), { p: true, ph: 'TV', page: true })); // page: 20 Dec, black corners round an app icon
      const sub = !ha.connected ? HA_OFF[2] : pend ? 'One moment' : tv.on ? [tv.app !== tv.title ? tv.app : null, tv.sub].filter(Boolean).join(' · ') : tvOffSub(tv);
      const head = pend ? (pend.on ? 'Turning on the TV' : 'Turning off the TV') : !ha.connected ? HA_OFF[1] : tv.on ? tv.title || tv.app || TV_NAME : 'Turn on the TV';
      // round 15, `native`: the title card (a picture of two lines of text) is two native lines, set in place
      if (withNative()) els.push(nt(P, 266, 448, 40, head, 'brico28', c.ink0, 'Center'), nt(P, 308, 448, 26, sub, 'geist15', c.ink1, 'Center'));
      else els.push(ib(P, 262, 448, 80, heroTitle(head, sub, c), TA(tv.on ? 'zza.play' : 'zzpower'), {}));
      // always there while something is on, empty when the app reports no position: so it coming and going never
      // rebuilds the screen. Round 10: with nothing playing (tv.idle: a session left behind, dropped by atvNow) the bar,
      // its times and the two skip buttons are not drawn at all; that is a new layout, once, when the state turns.
      const has = tv.progress?.duration > 0, live = tv.on && !tv.idle;
      const el = has ? Math.min(tv.progress.duration, tv.progress.elapsed + (tv.progress.playing ? Math.max(0, (Date.now() - tv.progress.at) / 1000) : 0)) : 0;
      if (live) els.push(bar(40, 354, 400, 4, has ? (el / tv.progress.duration) * 100 : 0, c));
      if (live) els.push(tx(40, 364, 150, 24, has ? fmtTime(el) : '', hf('small'), c.ink2, 'Left'), tx(290, 364, 150, 24, has ? fmtTime(tv.progress.duration) : '', hf('small'), c.ink2, 'Right'));
      if (live) els.push(roundBtn(84, 412, 80, 'rew', TA('zza.rew')), roundBtn(316, 412, 80, 'fwd', TA('zza.fwd')));
      els.push(roundBtn(188, 400, 104, tv.on ? (tv.playing ? 'pause' : 'play') : 'power', TA(tv.on ? 'zza.play' : 'zzpower'), true));
      // Round 10: iPlayer, Netflix, Apps, Control. The Apple TV's Menu and Home are the BACK and MENU keys, so their
      // two buttons are gone; the two apps start as they do from the Apps screen (zza.app.<key>).
      // (Phase 3: a TV without an Apple TV has no apps: power and its keys only)
      if (tv.on && HAS.appleTv) {
        APPLE_TV.quickApps.forEach((app, i) => els.push(appPill(ITEM_PILLS[i].x, 524, ITEM_PILLS[i].w, TOUCH, app, TA(`zza.app.${app.key}`))));
        els.push(pill(ITEM_PILLS[2].x, 524, ITEM_PILLS[2].w, TOUCH, 'apps', 'Apps', GO('zapps')), pill(ITEM_PILLS[3].x, 524, ITEM_PILLS[3].w, TOUCH, 'scene', 'Control', TA('zza.cc')));
      }
      els.push(foot(tv.on ? `Arrows, OK and Back: ${TV_NAME}. Menu: its Home` : '', 624));
      return els;
    }
  },

  apps: {
    title: 'Apps', parent: ['atv', 0], start: 0,
    stops: APP_CELLS.map((r, i) => ({ ...round(r), ok: `${TA(`zzapps.ok.${i}`)};${GO('zatv', -1)}` })),
    keys: { ...VOLKEYS, ...pageKeys('apps') }, edges: pageEdges('apps'),
    live() {
      const c = T(), list = apps(), { pg, total } = pageOf('apps', list.length, APPS_PER), els = [];
      const cur = atvUsable() ? atvb.state.app?.name : ha.attr(APPLE_TV.media, 'app_name');
      list.slice(pg * APPS_PER, pg * APPS_PER + APPS_PER).forEach((app, i) => {
        // one picture a cell: the App Store icon (88, radius 24 %) and the name under it; without an icon the name and
        // the app's colour bar (STYLE 7.2), never a block of brand colour
        const r = round(APP_CELLS[i]), icon = app.id ? iconFor(app.id) : undefined, now = app.name === cur;
        if (withNative()) {
          // round 15: the logo alone is the picture (88 x 88: 23 232 B at 3 bytes a pixel, the 500-slot class; the tile
          // was 218 x 148 of the 139 000 B class), the name is native text under it and the app that is open has an
          // amber on-bar, set in place. Without a logo: a native button with the app's first two letters.
          // Round 15b. With `overtext` the tile is a card again (a surface button; logo, name and bar on it). With
          // `applogos` the logo is a glyph of logo58 in its own colour and the whole tile is one native button: no
          // picture, and on the first page never one (an app without a glyph shows two letters there).
          const click = `${TA(`zzapps.ok.${i}`)};${GO('zatv', -1)}`, logo = appLogo(app), card = overText(), noPic = appLogos() && pg === 0;
          if (logo) els.push(gb(r.x, r.y, r.w, r.h - (card ? 0 : 16), null, click, { font: 'logo58', code: logo.code, fg: logo.color, afg: logo.color, ...(card ? { bg: c.surface, abg: c.lit } : {}), text: app.name, tfont: 'geist18', vp: 10 }));
          else els.push(...(card ? under(r.x, r.y, r.w, r.h, click, 18) : []),
            icon && !noPic ? ib(r.x + 65, r.y + 10, 88, 88, [...(card ? [{ o: 'r', x: 0, y: 0, w: 88, h: 88, r: 0, c: c.surface }] : []), { o: 'im', u: icon, x: 0, y: 0, w: 88, h: 88, r: 21, ic: true }], click, { p: true })
              : nb(r.x + 65, r.y + 10, 88, 88, asc(app.name).slice(0, 2), click, { font: 'brico28', r: 21 }),
            nt(r.x + 8, r.y + 102, r.w - 16, 26, app.name, 'geist18', c.ink0, 'Center'));
          els.push(mark(r.x + r.w / 2, r.y + 134, now, card ? c.surface : undefined));
          return;
        }
        const ops = icon ? [{ o: 'im', u: icon, x: 65, y: 14, w: 88, h: 88, r: 21, ic: true }] : [{ o: 'r', x: 65, y: 14, w: 88, h: 88, r: 21, c: c.surface2 }, { o: 't', x: 109, y: 68, w: 80, s: app.name.slice(0, 2), z: TYPE.l, wt: 600, f: 'b', c: c.ink1, a: 'middle' }];
        ops.push({ o: 't', x: 109, y: 130, w: 194, s: app.name, z: TYPE.s, wt: now ? 600 : 500, c: now ? c.amber : c.ink0, a: 'middle' });
        els.push(ib(r.x, r.y, r.w, r.h, ops, `${TA(`zzapps.ok.${i}`)};${GO('zatv', -1)}`, { bg: now ? c.lit : c.surface, st: c.surface, p: !!icon }));
      });
      if (!list.length) { const r = round(APP_CELLS[0]); els.push(block(r.x, r.y, r.w, r.h, 'apps', 'No apps yet', 'TV is asleep', TA('zzapps.ok.0'), { r: 14 })); }
      return [...els, foot(keyHint(pagerHint(pg, total, ''), total > 1 ? 'CH: page' : ''))];
    }
  },

  lib: {
    title: 'Library', parent: ['home', HL.stopOf('library')], backVia: 'server', start: 0,
    // 20 Dec: Search, a full-width row under Queue and Speakers (stop 8: the stops before it keep their numbers)
    stops: [...LIB_CELLS.map((r, i) => ({ ...r, ok: `${TA(`zzlib.ok.${i}`)};${GO('zlist')}` })), { x: P, y: 500, w: 218, h: TOUCH, ok: GO('zqueue') }, { x: 246, y: 500, w: 218, h: TOUCH, ok: GO('zrooms') }, { x: P, y: 584, w: 448, h: TOUCH, ok: GO('zsearch') }],
    keys: { ...VOLKEYS },
    live() {
      const c = T(), els = [], off = !npState().ok;
      if (ONEPIC() && !off) return [...libOnePic(c), foot()];
      LIB_CELLS.forEach((r, i) => {
        const [kind, name] = KINDS[i], items = listItems(kind), click = `${TA(`zzlib.ok.${i}`)};${GO('zlist')}`;
        // offline is said once, in the first tile's place; the others keep only their names
        if (off && i === 0) return els.push(block(r.x, r.y, r.w, r.h, ...MUSIC_OFF, click));
        const covers = off ? [] : libCovers(items);
        if (withNative()) {
          // round 15: the collage alone is the picture (92 x 92: 25 392 B at 3 bytes a pixel, the 500-slot class; the
          // tile was 218 x 150 of the 139 000 B class); the name and the count are native text under it, set in place
          const pics = covers.length >= 4 ? covers.slice(0, 4).map((u, j) => art(u, (j % 2) * 48, Math.floor(j / 2) * 48, 44, 8, 'music', c)).flat() : art(covers[0] ?? null, 0, 0, 92, 10, 'music', c);
          // round 15b, `overtext`: the tile is a card again (a surface button; collage, name and count on it)
          // 16 Dec (device photo, "layout looks a little off"): collage and both lines centred on the card; left-aligned
          // they looked stranded, as the card itself barely shows on the LCD
          const cx = r.x + Math.round((r.w - 92) / 2);
          els.push(...under(r.x, r.y, r.w, r.h, click, 18), ib(cx, r.y + 10, 92, 92, onCard(pics), click, { p: covers.length > 0 }),
            nt(r.x + 10, r.y + 104, r.w - 20, 22, name, 'geist18', c.ink0, 'Center'), nt(r.x + 10, r.y + 126, r.w - 20, 22, off ? '' : !items ? 'Loading' : items.length ? `${items.length}${items.length >= 240 ? '+' : ''} items` : 'Empty', 'geist15', c.ink2, 'Center'));
          return;
        }
        // real covers only, whole and square: four as a 2 x 2 mosaic, fewer as one cover, none as the plain icon. Never
        // a wide crop of one cover, never a picture many items share (Music Assistant's own logo on its built-in lists)
        const pics = covers.length >= 4 ? covers.slice(0, 4).map((u, j) => art(u, 14 + (j % 2) * 46, 12 + Math.floor(j / 2) * 46, 42, 8, 'music', c)).flat()
          : covers.length ? art(covers[0], 14, 12, 88, 10, 'music', c) : [{ o: 'i', n: 'music', x: 16, y: 16, z: 28, c: c.ink2 }];
        els.push(ib(r.x, r.y, r.w, r.h, [
          ...pics,
          { o: 't', x: 14, y: r.h - 28, w: 190, s: name, z: TYPE.s, wt: 600, c: off || (items && !items.length) ? c.ink1 : c.ink0 },
          { o: 't', x: 14, y: r.h - 8, w: 190, s: off ? '' : !items ? 'Loading' : items.length ? `${items.length}${items.length >= 240 ? '+' : ''} items` : 'Empty', z: TYPE.xs, c: c.ink2 }
        ], click, { bg: c.surface, p: covers.length > 0 }));
      });
      els.push(pill(P, 500, 218, TOUCH, 'queue', 'Queue', GO('zqueue')), pill(246, 500, 218, TOUCH, 'rooms', 'Speakers', GO('zrooms')), pill(P, 584, 448, TOUCH, null, 'Search', GO('zsearch')), foot(withNative() && !off ? 'CH: next track - Menu: queue' : ''));
      return els;
    }
  },

  list: {
    titleVar: 'klt', parent: ['lib', 0], start: 0,
    stops: LIST_CELLS.map((r, i) => ({ ...round(r), ok: `${TA(`zzl.ok.${i}`)};${GO('zitem')}`, long: TA(`zzl.add.${i}`) })),
    keys: { ...VOLKEYS, ...pageKeys('l') }, edges: pageEdges('l'), slide: 'l',
    live() {
      const c = T(), items = listItems(S.listKind), els = [];
      const first = round(LIST_CELLS[0]), blk = (icon, line, sub) => [block(first.x, first.y + 2, first.w, LIST_ROW_H, icon, line, sub, GO('zlib', -1), { r: 14 }), foot()];
      if (!items) return npState().ok ? blk('music', 'Loading', 'One moment') : blk(...MUSIC_OFF);
      if (!items.length) return blk('music', 'Nothing here yet', 'OK goes back');
      const { pg, total } = pageOf('list', items.length, LIST_PER);
      if (ONEPIC()) return [...listOnePic(items.slice(pg * LIST_PER, pg * LIST_PER + LIST_PER), c), foot(keyHint(pagerHint(pg, total, ''), 'Hold OK: add to queue'))];
      items.slice(pg * LIST_PER, pg * LIST_PER + LIST_PER).forEach((it, i) => {
        const r = round(LIST_CELLS[i]), kind = it.type ? it.type.charAt(0).toUpperCase() + it.type.slice(1) : '';
        // a row: the cover (56, round for an artist), the name, and what it is under it. One picture a row, the quick
        // one first when the page opens (quickPic)
        // Round 9: the picture is 448 x 76 (LIST_ROW_H), centred in the 80 px stop. At 448 x 80 it decoded to 143 360 B,
        // over the firmware's 139 000 B image slots, so every row took one of only sixteen 300 000 B slots: with seven
        // rows on screen the remote ran out, dropped a row to load the next and fetched the same pictures in a loop
        // (remote.log 2026-12-14 18:45:13-34, "Artists keeps jumping around").
        const dy = (r.h - LIST_ROW_H) / 2;
        if (withNative()) {
          // round 15: the cover alone is the picture (72 x 72: 15 552 B at 3 bytes a pixel, the 500-slot class; the row
          // was 448 x 76 of the 139 000 B class, forty slots) and the touch target; name and kind are native text
          const click = `${TA(`zzl.ok.${i}`)};${GO('zitem')}`;
          els.push(ib(r.x, r.y + 4, 72, 72, art(it.image, 0, 0, 72, it.type === 'artist' ? 36 : 10, it.type === 'radio' ? 'radio' : 'music', c), click, { p: !!it.image }),
            ...under(r.x + 80, r.y + 4, 368, 72, click), ...rowText(r.x + 96, r.y + 4, 340, it.name, it.sub ?? kind, c));
          return;
        }
        // No quick first picture here any more: a row is 7 to 13 kB either way, and the coarse rows doubled the fetches
        // and the image slots in use (14 pictures for 7 rows).
        els.push(((q) => ib(r.x, r.y + dy, r.w, LIST_ROW_H, [
          ...art(it.image, 12, 10, 56, it.type === 'artist' ? 28 : 10, it.type === 'radio' ? 'radio' : 'music', c, q),
          { o: 't', x: 84, y: 34, w: 348, s: it.name, z: TYPE.s, wt: 600, c: c.ink0 }, { o: 't', x: 84, y: 58, w: 348, s: it.sub ?? kind, z: TYPE.xs, c: c.ink2 }
        ], `${TA(`zzl.ok.${i}`)};${GO('zitem')}`, { bg: c.surface, r: 14, p: !!it.image }))({}));
      });
      return [...els, foot(keyHint(pagerHint(pg, total, ''), 'Hold OK: add to queue'))];
    }
  },

  item: {
    // 20 Dec: opened from a list or from Search, so BACK asks the server (with `native`: to the list at once, and the
    // server follows with a jump to Search when it came from there)
    titleVar: 'kit', parent: ['list', 0], backVia: 'server', start: 0,
    // Play, Shuffle and a track go straight on to Now Playing, which says "Starting…" until the music has changed
    stops: [...ITEM_PILLS.map((r, i) => ({ ...r, ok: i < 2 ? `${TA(`zzi.${['play', 'shuffle'][i]}`)};${GO('znp')}` : TA(`zzi.${['play', 'shuffle', 'next', 'add'][i]}`) })), ...ITEM_ROWS.map((r, i) => ({ ...r, ok: `${TA(`zzi.ok.${i}`)};${GO('znp')}`, long: TA(`zzi.add.${i}`) }))],
    keys: { ...VOLKEYS, ...pageKeys('i') }, edges: { down: TA('zzi.pgn'), up: null },
    live() {
      const c = T(), d = itemNow(), els = [];
      if (!d) return [block(P, 8, 448, 132, ...(!S.item ? ['music', 'Nothing chosen', 'Back returns to the list'] : npState().ok ? ['music', 'Loading', 'One moment'] : MUSIC_OFF), GO('zlist', -1)), foot()];
      const { it, tracks } = d, single = isSingle(it);
      const what = single ? (it.type === 'radio' ? 'Radio station' : 'Track') : it.type === 'artist' ? `${tracks.length} top tracks` : `${tracks.length} tracks`;
      const go = `${TA('zzi.play')};${GO('znp')}`, sec = itemSecond(d);
      if (withNative() && single) {
        // 18 Dec: a single track or station. The cover (132 px, the 65 536 B class) straight on the page, no grey card;
        // beside it the title (Bricolage 28, two lines at most), the artist and "Album - 4:57" (a station: "Live radio"),
        // the block centred on the cover. No "Track" line: the header says it.
        const radio = it.type === 'radio', tx0 = 164, tw0 = 300;
        els.push(ib(P, 8, 132, 132, art(it.image, 0, 0, 132, 12, radio ? 'radio' : 'music', c), go, { p: !!it.image }));
        const [l1, l2] = fwWrap('brico28', asc(it.name), tw0, 2);
        const a = radio ? 'Live radio' : it.sub ?? '', b = radio ? '' : [it.album && (clean(it.album) === clean(it.name) ? 'Single' : it.album), fmtTime(it.duration)].filter(Boolean).join(' - ');
        let y = 8 + Math.round((132 - (l2 ? 66 : 34) - (a ? 28 : 0) - (b ? 24 : 0)) / 2);
        els.push(nt(tx0, y, tw0, 34, l1, 'brico28', c.ink0)); y += l2 ? 32 : 34;
        if (l2) { els.push(nt(tx0, y, tw0, 34, l2, 'brico28', c.ink0)); y += 34; }
        if (a) { els.push(nt(tx0, y + 2, tw0, 26, a, 'geist18', c.ink1)); y += 28; }
        if (b) els.push(nt(tx0, y + 2, tw0, 22, b, 'geist15', c.ink2));
        // the buttons keep the four places (the focus stops are fixed): Play, then in Shuffle's place Album (the album
        // from this track) or Artist (when the rows are the artist's); with neither, Play spans both places
        const pl = ITEM_PILLS;
        if (sec) els.push(itemPill(pl[0].x, pl[0].y, pl[0].w, pl[0].h, 'Play', go, true), itemPill(pl[1].x, pl[1].y, pl[1].w, pl[1].h, sec, `${TA('zzi.shuffle')};${GO('znp')}`));
        else els.push(itemPill(pl[0].x, pl[0].y, pl[1].x + pl[1].w - pl[0].x, pl[0].h, 'Play', go, true));
        els.push(itemPill(pl[2].x, pl[2].y, pl[2].w, pl[2].h, 'Up next', TA('zzi.next')), itemPill(pl[3].x, pl[3].y, pl[3].w, pl[3].h, 'Add', TA('zzi.add')));
        // nothing for the rows (no album, artist or other station known): the first row says where it will play
        if (!tracks.length) {
          const r = ITEM_ROWS[0];
          els.push(gb(r.x, r.y, 72, 72, 'speaker', go, { fg: c.ink0, bg: c.surface2, r: 14 }), ...under(r.x + 80, r.y, 368, 72, go), ...rowText(r.x + 96, r.y, 336, `Plays on ${npState().name}`, 'OK: play here', c));
        }
      } else if (withNative()) {
        // round 15: the cover alone is the picture (104 x 104, the 500-slot class at 3 bytes a pixel); the title in
        // Bricolage 28 on two lines (wrapped here by the font's widths) and the two lines under it are native text
        const tx0 = overText() ? 150 : 136, tw0 = overText() ? 298 : 316; // on the card: cover at 30, 16 px, the words, 16 px to the card's edge
        const [l1, l2] = fwWrap('brico28', asc(it.name), tw0, 2);
        // round 15b: with `overtext` the head is a card again; a title of one line is centred with its two lines
        const hy = l2 ? 0 : 16;
        els.push(...under(P, 8, 448, 132, `${TA('zzi.play')};${GO('znp')}`, 18), ib(P + (overText() ? 14 : 0), 22, 104, 104, onCard(art(it.image, 0, 0, 104, it.type === 'artist' ? 52 : 10, 'music', c)), `${TA('zzi.play')};${GO('znp')}`, { p: !!it.image }),
          nt(tx0, 18 + hy, tw0, 34, l1, 'brico28', c.ink0), ...(l2 ? [nt(tx0, 50, tw0, 34, l2, 'brico28', c.ink0)] : []), nt(tx0, 88 - hy, tw0, 22, it.sub ?? '', 'geist15', c.ink1), nt(tx0, 110 - hy, tw0, 22, what, 'geist15', c.ink2));
      } else
      els.push(ib(P, 8, 448, 132, [
        ...art(it.image, 12, 12, 108, it.type === 'artist' ? 54 : 10, 'music', c),
        { o: 't', x: 136, y: 38, w: 298, s: it.name, z: TYPE.l, wt: 600, f: 'b', c: c.ink0, l: 2, lh: 32 }, { o: 't', x: 136, y: 98, w: 298, s: it.sub ?? '', z: TYPE.xs, c: c.ink1 },
        { o: 't', x: 136, y: 119, w: 298, s: single ? (it.type === 'radio' ? 'Radio station' : 'Track') : it.type === 'artist' ? `${tracks.length} top tracks` : `${tracks.length} tracks`, z: TYPE.xs, c: c.ink2 }
      ], `${TA('zzi.play')};${GO('znp')}`, { bg: c.surface, p: !!it.image }));
      // native buttons (round 6): Play is the screen's one amber fill. "Up next" because "Play next" does not fit 103 px
      // in the firmware's bold 23
      const acts = ['Play', sec ?? 'Play', 'Up next', 'Add'];
      if (!(withNative() && single)) ITEM_PILLS.forEach((r, i) => els.push(itemPill(r.x, r.y, r.w, r.h, acts[i], i < 2 ? `${TA(`zzi.${['play', 'shuffle'][i]}`)};${GO('znp')}` : TA(`zzi.${['play', 'shuffle', 'next', 'add'][i]}`), i === 0)));
      const { pg, total } = pageOf('item', tracks.length, ITEM_PER);
      tracks.slice(pg * ITEM_PER, pg * ITEM_PER + ITEM_PER).forEach((tr, i) => {
        const r = ITEM_ROWS[i];
        // round 15, `native`: a track row was a picture of words. Now a play glyph button (the touch target; the same
        // element on every row and page), the track's number, name, second line and length as native text
        if (withNative()) {
          const click = `${TA(`zzi.ok.${i}`)};${GO('znp')}`;
          els.push(gb(r.x, r.y, 72, 72, 'play', click, { fg: c.ink0, bg: c.surface2, r: 14 }), ...under(r.x + 80, r.y, 368, 72, click),
            nt(r.x + 88, r.y + 25, 30, 22, d.from === 'radios' ? '' : String(pg * ITEM_PER + i + 1), 'geist15', c.ink2, 'Right'), ...rowText(r.x + 130, r.y, 246, tr.name, single && pg * ITEM_PER + i === d.at ? 'This track' : tr.sub ?? '', c),
            nt(r.x + 380, r.y + 25, 56, 22, fmtTime(tr.duration), 'geist15', c.ink2, 'Right'));
          return;
        }
        els.push(ib(r.x, r.y, r.w, r.h, [
          { o: 't', x: 28, y: 41, w: 36, s: String(pg * ITEM_PER + i + 1), z: TYPE.xs, c: c.ink2, a: 'middle', ...NUM },
          { o: 't', x: 56, y: 31, w: 314, s: tr.name, z: TYPE.s, wt: 600, c: c.ink0 }, { o: 't', x: 56, y: 53, w: 314, s: tr.sub ?? '', z: TYPE.xs, c: c.ink2 },
          { o: 't', x: 432, y: 41, w: 56, s: fmtTime(tr.duration), z: TYPE.xs, c: c.ink2, a: 'end', ...NUM }
        ], `${TA(`zzi.ok.${i}`)};${GO('znp')}`, { bg: c.surface, r: 14 }));
      });
      if (withNative() && single) return [...els, foot([tracks.length ? `Plays on ${npState().name}` : '', total > 1 ? `${pg + 1} / ${total}` : '', total > 1 ? 'CH: page' : ''].filter(Boolean).join(' - '))];
      return [...els, foot(keyHint(pagerHint(pg, total, ''), total > 1 ? 'CH: page' : ''))];
    }
  },

  // Music search (20 Dec, docs/MUSIC-SEARCH-PLAN.md): T9 over the library on a phone keypad, Music Assistant's search
  // after a pause. The layout never changes with the keys: the typed line and the filter are header variables, the
  // four rows are a cover picture and two texts each (an empty place: a see-through picture and empty texts), the
  // keypad is native buttons. A key changes variables only.
  search: {
    titleVar: 'ksq', parent: ['lib', KINDS.length + 2], start: SEARCH_ROWS.length + SEARCH_WORDS.length + 4, poke: true,
    stops: [...SEARCH_ROWS.map((r, i) => ({ ...r, ok: TA(`zzs.ok.${i}`), long: TA(`zzs.add.${i}`) })),
      ...SEARCH_WORDS.map((r, i) => ({ ...r, ok: TA(`zzs.w.${i}`) })),
      ...SEARCH_KEYS.map((r, i) => ({ ...r, ok: keyAct(KEYPAD[i][0]), ...(KEYPAD[i][0] === 'del' ? { long: TA('zzs.clr') } : {}) }))],
    // BACK deletes a key, and leaves once the line is empty (the header arrow always leaves); MENU cycles the filter,
    // as a tap on the chip does; CH+ / CH- page the results
    keys: { ...VOLKEYS, ...pageKeys('s'), BACK: { p: TA('zzs.back') }, MENU: { p: TA('zzs.filter') } }, edges: { up: TA('zzs.pgp') },
    // the filter chip: a button and its name as a variable on it (the text's box in the button's colour)
    header: (c) => `<button x="364" y="11" height="48" width="104" onClick="${esc(TA('zzs.filter'))}" frameColor="#00000000" backgroundColor="${A(c.surface2)}" activeBackgroundColor="${A(c.lit)}" edgeRadius="14"/>`
      + `<textView x="374" y="23" height="24" width="84" alignment="Center" font="${hv()}" backgroundColor="${A(c.surface2)}" textColor="${A(c.ink1)}" text="[[ksf]]"/>`,
    live() {
      const c = T(), off = !npState().ok, ready = searchReady(), p = SR.page(), els = [];
      // what the first row says when there is nothing to show
      // 20 Dec (the owner: the instructions started after the cover's place): what the screen says when it shows no
      // results goes in the centred line at its foot; the rows stay empty
      const say = off ? MUSIC_OFF.slice(1).join(' - ') : SR.empty() ? (p.rows.length ? 'Recent - or type: ABC twice for B' : 'Press ABC twice for B - Space for a space')
        : SR.pending() ? 'Searching your library and Spotify...' : !p.rows.length ? 'Nothing found - check the spelling' : null;
      SEARCH_ROWS.forEach((r, i) => {
        const row = off ? null : p.rows[i], it = row?.item, click = TA(`zzs.ok.${i}`);
        const title = it ? it.name : '', sub = it ? [SEARCH_KIND[it.type], it.sub, row.lib ? '' : it.from || 'Spotify'].filter(Boolean).join(' - ') : '';
        const pic = it ? art(it.image, 0, 0, 72, it.type === 'artist' ? 36 : 10, it.type === 'radio' ? 'radio' : 'music', c) : [];
        // as a list row: the cover is the picture and the touch target, the words native text beside it
        // 20 Dec (the owner: the blank boxes don't look great): no grey cards, and no colour of ours at all. A page-coloured
        // box still showed (photo, 20 Dec): the remote's page is not exactly the colour we send it. Elements without a
        // backgroundColor are painted with the remote's own screen colour (KNOWLEDGE round 15d: texts on the page show no
        // box), and the cover is a 4-byte picture whose empty place and rounded corners are transparent (no see-through
        // widgets on this screen, so transparent pixels show the page). An empty row is the page itself.
        if (withNative()) {
          els.push(ib(r.x, r.y, 72, 72, it ? pic : [], click, { edge: false }),
            `<button x="${r.x + 80}" y="${r.y}" height="72" width="368" onClick="${esc(click)}" frameColor="#00000000"/>`,
            ...rowText(r.x + 96, r.y, 340, title, sub, c));
          return;
        }
        els.push(ib(r.x, r.y, r.w, r.h, [...(it ? art(it.image, 8, 8, 56, it.type === 'artist' ? 28 : 10, it.type === 'radio' ? 'radio' : 'music', c) : []),
          { o: 't', x: 80, y: 32, w: 352, s: title, z: TYPE.s, wt: 600, c: c.ink0 }, { o: 't', x: 80, y: 54, w: 352, s: sub, z: TYPE.xs, c: c.ink2 }], click, { bg: c.surface, r: 14, p: !!it?.image }));
      });
      // the suggested words: amber text on the page (no box, so an empty place shows nothing)
      const words = off ? [] : SR.completions();
      // Q4 (21 Dec): the word is a textView (a variable, see template) over a frameless button, so a keypress sets words
      // instead of rebuilding the screen (~7 kB); a button's text= is read when it is built
      SEARCH_WORDS.forEach((r, i) => els.push(`<button x="${r.x}" y="${r.y}" height="${r.h}" width="${r.w}" onClick="${esc(TA(`zzs.w.${i}`))}" frameColor="#00000000"/>`,
        tx(r.x, r.y + Math.round((r.h - 24) / 2), r.w, 24, clean((words[i] ?? '').toUpperCase(), 16), 'geist18', c.amber, 'Center')));
      SEARCH_KEYS.forEach((r, i) => {
        const [a, plain] = KEYPAD[i], label = /^[2-9]$/.test(a) ? SR.label(a) : plain; // the likely letters in capitals
        if (withNative() && (a === 'del' || a === 'clr')) els.push(gb(r.x, r.y, r.w, r.h, a === 'del' ? 'back' : 'x', keyAct(a), { bg: c.surface2, r: 14, text: label, tfont: 'geist18' }));
        // Q4: a letter key's likely letters change as you type: its label is a textView on the key (in the key's colour,
        // as the filter chip's name), not the button's text
        else if (/^[2-9]$/.test(a)) els.push(nb(r.x, r.y, r.w, r.h, '', keyAct(a)), nbLabel(r.x, r.y, r.w, r.h, label));
        else els.push(nb(r.x, r.y, r.w, r.h, label, keyAct(a)));
      });
      const line = SR.open() ? 'Same key again: next letter' : say && !(SR.pending() && p.rows.length) ? say : keyHint(pagerHint(p.pg, p.total, ''), p.total > 1 ? 'CH: page' : 'Hold OK: add to queue');
      return [...els, foot(line)];
    }
  },

  queue: {
    title: 'Queue', parent: ['np', npStop('queue')], backVia: 'server', start: 3, poke: true,
    stops: [...QUEUE_PILLS.map((r, i) => ({ ...round(r), ok: TA(`zzq.${['shuffle', 'repeat', 'clear'][i]}`) })), ...QUEUE_ROWS.map((r, i) => ({ ...r, ok: TA(`zzq.ok.${i}`) }))],
    keys: { ...VOLKEYS, ...pageKeys('q') }, edges: { down: TA('zzq.pgn'), up: null },
    live() {
      const c = T(), q = music.queue, items = music.queueItems ?? [], cur = q?.current_index ?? 0, els = [];
      // native buttons (round 6): on = lit with amber ink and the word says so ("Shuffle on"); a toggle rebuilds this
      // area once, which is rare and its row pictures are cached by then
      const rep = q?.repeat_mode ?? 'off';
      const ctl = [[q?.shuffle_enabled ? 'Shuffle on' : 'Shuffle', !!q?.shuffle_enabled], [rep === 'one' ? 'Repeat one' : rep === 'all' ? 'Repeat all' : 'Repeat', rep !== 'off'], ['Clear', false]];
      // round 12, `icons`: Shuffle and Repeat are the firmware's glyphs (amber on lit when on); what is on is said in
      // words in the foot ("Shuffle on - Repeat one"), because an icon never carries a state alone. Clear stays a word.
      const icons = withIcons(), said = icons ? ctl.filter((x) => x[1]).map((x) => x[0]) : [];
      // round 15, `native`: all three are a glyph of ours over the word (amber on lit when on)
      if (withNative()) QUEUE_PILLS.map(round).forEach((r, i) => els.push(gb(r.x, r.y, r.w, r.h, ['shuffle', 'repeat', 'clear'][i], TA(`zzq.${['shuffle', 'repeat', 'clear'][i]}`), { fg: ctl[i][1] ? c.amber : c.ink0, bg: ctl[i][1] ? c.lit : c.surface2, r: 14, text: ctl[i][0], tfont: 'geist15', tfg: ctl[i][1] ? c.amber : c.ink0 })));
      else
      QUEUE_PILLS.map(round).forEach((r, i) => els.push(icons && i < 2
        ? ico(r.x, r.y, r.w, r.h, ['shuffle', 'repeat'][i], TA(`zzq.${['shuffle', 'repeat'][i]}`), { fg: ctl[i][1] ? c.amber : c.ink0, bg: ctl[i][1] ? c.lit : c.surface2, r: 14 })
        : nb(r.x, r.y, r.w, r.h, ctl[i][0], TA(`zzq.${['shuffle', 'repeat', 'clear'][i]}`), { on: ctl[i][1] })));
      if (!items.length) { const r = QUEUE_ROWS[0]; return [...els, block(r.x, r.y, r.w, r.h, ...(npState().ok ? ['queue', 'The queue is empty', 'OK opens the library'] : MUSIC_OFF), TA('zzq.ok.0'), { r: 14 }), foot(said.join(' - '))]; }
      const { pg, total } = pageOf('queue', items.length, 7);
      items.slice(pg * 7, pg * 7 + 7).forEach((qi, i) => {
        const r = QUEUE_ROWS[i], m = qi.media_item ?? qi, now = (music.queueStart ?? 0) + pg * 7 + i === cur, img = maImage(qi, 256);
        const ink = now ? c.amber : c.ink0, ink2 = now ? c.ink1 : c.ink2;
        if (withNative()) {
          // round 15: the cover alone is the picture (72 x 72, the 500-slot class) and the touch target; name, artist
          // and length are native text; the playing row is marked by an amber bar beside its cover and the words "Now
          // playing", both set in place, so a new track builds nothing and fetches nothing
          els.push(ib(r.x, r.y, 72, 72, art(img, 0, 0, 72, 10, 'music', c), TA(`zzq.ok.${i}`), { p: !!img }), ...under(r.x + 80, r.y, 368, 72, TA(`zzq.ok.${i}`)), vmark(overText() ? r.x + 88 : r.x + 78, r.y + 16, 40, now, overText() ? c.surface : undefined),
            ...rowText(r.x + 102, r.y, 270, m.name ?? qi.name ?? '', now ? 'Now playing' : (m.artists ?? []).map((a) => a.name).join(', '), c),
            nt(r.x + 380, r.y + 25, 56, 22, fmtTime(qi.duration), 'geist15', c.ink2, 'Right'));
          return;
        }
        els.push(ib(r.x, r.y, r.w, r.h, [
          ...art(img, 12, 12, 48, 10, 'music', c),
          { o: 't', x: 72, y: 31, w: now ? 270 : 298, s: m.name ?? qi.name ?? '', z: TYPE.s, wt: 600, c: ink }, { o: 't', x: 72, y: 53, w: now ? 270 : 298, s: now ? 'Now playing' : (m.artists ?? []).map((a) => a.name).join(', '), z: TYPE.xs, c: ink2 },
          ...(now ? [{ o: 'i', n: 'playing', x: 354, y: 26, z: 20, c: c.amber }] : []),
          { o: 't', x: 432, y: 41, w: 56, s: fmtTime(qi.duration), z: TYPE.xs, c: ink2, a: 'end', ...NUM }
        ], TA(`zzq.ok.${i}`), { bg: now ? c.lit : c.surface, st: c.surface, r: 14, p: !!img }));
      });
      return [...els, foot([...said, pagerHint(pg, total, '')].filter(Boolean).join(' - '))];
    }
  },

  rooms: {
    // One big row a speaker, one focus stop a row: OK joins or leaves the room's group (play/pause on the
    // living room itself), LEFT/RIGHT is that speaker's volume, holding OK moves the music there (or brings it here).
    title: 'Speakers', parent: ['np', npStop('speakers')], backVia: 'server', start: 0, poke: true,
    stops: ROOM_ROWS.map((r, i) => ({ ...r, ok: TA(`zzr.ok.${i}`), long: TA(`zzr.move.${i}`), left: TA(`zzr.vd.${i}`), right: TA(`zzr.vu.${i}`), repeat: true })),
    keys: { ...VOLKEYS },
    live() {
      const c = T(), lr = lrPlayer(), members = new Set(lr?.group_members ?? []), els = [];
      const list = rooms().slice(0, ROOM_ROWS.length);
      if (!list.length) { const r = ROOM_ROWS[0]; return [block(r.x, r.y, r.w, r.h, ...(npState().ok ? ['rooms', 'No speakers found', 'They show here once they are on'] : MUSIC_OFF), TA('zzr.ok.0')), foot()]; }
      list.forEach((p, i) => {
        const r = ROOM_ROWS[i], isLr = p.player_id === MUSIC.player, inGroup = members.has(p.player_id) && !isLr;
        const playing = p.playback_state === 'playing' || p.state === 'playing';
        // round 7: the card holds only what changes rarely (name, state word, lit or not); the volume is native text and
        // a native bar beside it (liveValue), so a volume step costs no picture. No track title in the card either: it
        // would make a new picture on every track (Now playing shows it).
        const active = (isLr && playing) || inGroup, big = r.h > 120 ? 1 : 0;
        const status = isLr ? (playing ? 'Playing' : 'Paused') : inGroup ? `With ${ROOM.name}` : playing ? 'Own music' : 'Not playing';
        const vol = Math.round(p.volume_level ?? 0);
        // round 12, `icons`: the card is a native button, the firmware's speaker glyph over the name (no picture). The
        // state word is native text under the card in a tall row (a variable, so "Playing" / "Paused" is set in place);
        // a 104 px row has no room for it: the lit card and the amber glyph say it there.
        if (withNative()) {
          // round 15: the speaker glyph of ours over the name (Geist 18), colours fixed. What changes is set in place:
          // the state word under a tall card, or the amber on-bar under a short one; never a picture, never a rebuild
          // round 15b, `overtext`: the card is the whole row high and the state word or the on-bar lies in it
          const card = overText();
          els.push(gb(r.x, r.y, 176, card ? r.h : big ? 116 : 92, 'speaker', TA(`zzr.ok.${i}`), { fg: c.ink1, bg: c.surface, text: p.display_name ?? p.name, tfont: 'geist18', vp: 6 }));
          els.push(big ? nt(r.x + 8, r.y + (card ? r.h - 34 : 120), 160, 22, status, 'geist15', c.ink1, 'Center') : mark(r.x + 88, r.y + (card ? r.h - 14 : 96), active, card ? c.surface : undefined));
        } else if (withIcons()) {
          els.push(ico(r.x, r.y, 176, big ? 116 : r.h, 'rooms', TA(`zzr.ok.${i}`), { fg: active ? c.amber : c.ink2, bg: active ? c.lit : c.surface, text: p.display_name ?? p.name }));
          if (big) els.push(tx(r.x, r.y + 120, 176, 24, status, 'small', active ? c.amber : c.ink2, 'Center'));
        } else
        els.push(ib(r.x, r.y, 176, r.h, [
          { o: 'i', n: 'rooms', x: 16, y: 18, z: 28, c: active ? c.amber : c.ink2 },
          { o: 't', x: 16, y: big ? 82 : 72, w: 148, s: p.display_name ?? p.name, z: big ? TYPE.m : TYPE.s, wt: 600, c: c.ink0 },
          { o: 't', x: 16, y: big ? 108 : 92, w: 148, s: status, z: TYPE.xs, c: active ? c.amber : c.ink2 }
        ], TA(`zzr.ok.${i}`), { bg: active ? c.lit : c.surface, st: c.surface }));
        els.push(liveValue(r.y, r.h, p.volume_muted ? 'Mute' : String(vol), active && !p.volume_muted ? vol : 0));
        els.push(stepBtn(296, r.y, r.h, 'minus', TA(`zzr.vd.${i}`)), stepBtn(384, r.y, r.h, 'plus', TA(`zzr.vu.${i}`)));
      });
      els.push(foot(keyHint('Left and right: volume', 'Hold OK: music here')));
      return els;
    }
  },

  lights: {
    // One row a light: the card toggles it, minus and plus step its level (Off, 25, 50, 100). Scenes are on Home.
    title: 'Lights', parent: ['home', HL.stopOf('lights')], start: 0,
    stops: [...LIGHT_ROWS.map((r, i) => ({ ...r, ok: TA(`zzlt.ok.${i}`), left: TA(`zzlt.sd.${i}`), right: TA(`zzlt.su.${i}`), repeat: true })),
      ...(SCENES_ON ? LIGHT_SCENES.map((r, i) => ({ ...r, ok: TA(`zzlt.sc.${i}`) })) : [])],
    keys: { ...VOLKEYS },
    header: (c) => `<button x="364" y="11" height="48" width="104" onClick="TriggerAction('zzlt.off')" backgroundColor="${A(c.surface2)}" activeBackgroundColor="${A(c.lit)}" edgeRadius="14" font="${hv()}" text="All off" textColor="${A(c.ink1)}" activeTextColor="${A(c.ink0)}"/>`,
    live() {
      const c = T(), els = [], off = !ha.connected;
      LIGHTS.slice(0, LIGHT_ROWS.length).forEach((l, i) => {
        const r = LIGHT_ROWS[i], pct = lightPct(l), avail = !off && ha.state(l.id) != null && ha.state(l.id) !== 'unavailable', on = avail && pct > 0;
        // Home Assistant away: said once, in the first row's place; the other rows keep only their names
        if (off && i === 0) return els.push(block(r.x, r.y, r.w, r.h, ...HA_OFF, TA('zzlt.ok.0')));
        // round 7: the card is the icon and the name only, lit when on; its picture changes only with on/off and
        // availability. The level is native text and a native bar beside it (liveValue): a step is two variables.
        if (withNative()) {
          // round 15: the bulb glyph of ours over the name (Geist 18), colours fixed, and an amber on-bar under the
          // card, set in place: switching a light on or off sends three variables, no picture and no new layout
          // round 15b, `overtext`: the card is the whole row high and the on-bar lies in it, under the name
          els.push(gb(r.x, r.y, 176, overText() ? r.h : 92, 'light', TA(`zzlt.ok.${i}`), { fg: avail ? c.ink1 : c.ink2, bg: c.surface, text: l.name, tfont: 'geist18', vp: 6 }), mark(r.x + 88, r.y + (overText() ? r.h - 16 : 96), on, overText() ? c.surface : undefined));
          if (avail) els.push(liveValue(r.y, r.h, on ? (l.onOff ? 'On' : `${pct}%`) : 'Off', on ? (l.onOff ? 100 : pct) : 0), stepBtn(296, r.y, r.h, 'minus', TA(`zzlt.sd.${i}`)), stepBtn(384, r.y, r.h, 'plus', TA(`zzlt.su.${i}`)));
          else els.push(nt(VALUE_X, r.y + 40, 248, 24, off ? '' : 'Unavailable', 'geist15', c.ink2));
          return;
        }
        if (avail) {
          // round 12, `icons`: the card is a native button, the firmware's bulb glyph over the name in its small face
          // (no picture). On / off changes its colours, which is a new layout: the area is built again, with nothing
          // to fetch.
          if (withIcons()) els.push(ico(r.x, r.y, 176, r.h, 'light', TA(`zzlt.ok.${i}`), { fg: on ? c.amber : c.ink2, bg: on ? c.lit : c.surface, text: l.name }));
          else
          els.push(ib(r.x, r.y, 176, r.h, [
            { o: 'i', n: 'light', x: 16, y: 18, z: 28, c: on ? c.amber : c.ink2 },
            { o: 't', x: 16, y: 80, w: 148, s: l.name, z: TYPE.s, wt: 600, c: c.ink0 }
          ], TA(`zzlt.ok.${i}`), { bg: on ? c.lit : c.surface, st: c.surface, r: 18 }));
          els.push(liveValue(r.y, r.h, on ? (l.onOff ? 'On' : `${pct}%`) : 'Off', on ? (l.onOff ? 100 : pct) : 0));
          els.push(stepBtn(296, r.y, r.h, 'minus', TA(`zzlt.sd.${i}`)), stepBtn(384, r.y, r.h, 'plus', TA(`zzlt.su.${i}`)));
        } else {
          // a light that cannot be reached: one full-width card, no value, no - / + (the row stays a focus stop, so
          // the ring does not jump). With Home Assistant away the other rows keep only their names.
          els.push(ib(r.x, r.y, r.w, r.h, [
            { o: 'i', n: 'light', x: 16, y: 24, z: 28, c: c.ink2 },
            { o: 't', x: 58, y: 44, w: 230, s: l.name, z: TYPE.s, wt: 600, c: c.ink1 },
            ...(off ? [] : [{ o: 't', x: r.w - 16, y: 44, w: 100, s: 'Unavailable', z: TYPE.xs, wt: 500, c: c.ink2, a: 'end' }])
          ], TA(`zzlt.ok.${i}`), { bg: c.surface, st: c.surface, r: 18 }));
        }
      });
      // round 16, `scenes`: the three lounge scenes (Home's row holds the house scenes then), the active one marked
      if (SCENES_ON) { const act = activeScene()?.id; LIGHT_SCENES.forEach((r, i) => { const sc = SCENES[i];
        if (i === SCENES.length && LIGHT_PAUSE) { const lp = lightPause(); els.push(gb(r.x, r.y, r.w, r.h, LIGHT_PAUSE.icon, TA(`zzlt.sc.${i}`), { fg: lp.on ? c.bad : c.ink1, bg: c.surface2, r: 14, text: pauseLabel(lp), tfont: 'geist18', tfg: lp.on ? c.bad : undefined, vp: 6 })); return; }
        if (sc) els.push(gb(r.x, r.y, r.w, r.h, sc.icon ?? ['sun', 'light', 'scene'][i] ?? 'scene', TA(`zzlt.sc.${i}`), { fg: c.ink1, bg: c.surface2, r: 14, text: sc.name, tfont: 'geist18', vp: 6 }), mark(r.x + r.w / 2, r.y + r.h + 2, sc.id === act)); }); }
      els.push(foot(off ? '' : 'Left and right: level'));
      return els;
    }
  },

  cams: {
    // round 8: stills. Each picture loads once on opening (half detail, then sharp one at a time) and is refreshed one at
    // a time, each about every 30 s, never within 5 s of a key (planStills). One native line says how old they are.
    // BACK is native (Home's Cameras tile): it used to ask the server, whose jump got lost while the remote was busy.
    title: 'Cameras', parent: ['home', HL.stopOf('cameras')], backNote: true, start: 0, poke: true,
    stops: [{ x: P, y: 8, w: 448, h: 252, ok: `${TA('zzcams.ok.0')};${GO('zcam')}` }, ...CAM_THUMBS.map((r, i) => ({ ...round(r), ok: `${TA(`zzcams.ok.${i + 1}`)};${GO('zcam')}` }))],
    keys: { ...VOLKEYS },
    live() {
      const c = T(), els = [], main = CAMERAS[0], off = !ha.connected, click0 = `${TA('zzcams.ok.0')};${GO('zcam')}`;
      let oldest = Infinity, failed = false;
      const seen = (slot, ent, src) => { oldest = Math.min(oldest, src?.at || 0); if (/^Couldn/.test(stillLine(slot, ent, src))) failed = true; };
      // HA away with no picture yet: said once, where the large picture would be; the small ones keep only their names.
      // A picture we have stays up (the line under the grid says it could not be refreshed).
      els.push(stillPic('cams.0', main.id, (src) => {
        seen('cams.0', main.id, src);
        return src ? ib(P, 8, 448, 252, camPic(src.op, 448, 252, 14, main.name, clock(src.at)), click0, { bg: c.surface, r: 14, p: true })
          : block(P, 8, 448, 252, ...(off ? HA_OFF : ['camera', 'Getting the pictures', 'One moment']), click0, { r: 14 });
      }));
      CAMERAS.slice(1, 6).forEach((cam, i) => {
        const r = round(CAM_THUMBS[i]), slot = `cams.${i + 1}`;
        if (withNative()) {
          // round 15: the still alone is the picture (136 x 80: 32 640 B at 3 bytes a pixel, the 500-slot class; it
          // was 141 x 104 with the name drawn in it, the 65 536 B class); the name is native text under it
          els.push(stillPic(slot, cam.id, (src) => {
            seen(slot, cam.id, src);
            return ib(r.x + 2, r.y, 136, 80, src ? [{ o: 'im', ...src.op, x: 0, y: 0, w: 136, h: 80, r: 10, cr: CAM_CROP }] : [], `${TA(`zzcams.ok.${i + 1}`)};${GO('zcam')}`, { bg: c.surface, r: 10, p: !!src });
          }), nt(r.x, r.y + 82, r.w, 22, cam.name, 'geist15', c.ink1, 'Center'));
          return;
        }
        els.push(stillPic(slot, cam.id, (src) => {
          seen(slot, cam.id, src);
          return ib(r.x, r.y, r.w, r.h, [...(src ? [{ o: 'im', ...src.op, x: 4, y: 4, w: 133, h: 75, r: 10, cr: CAM_CROP }] : []), { o: 't', x: 70.5, y: 96, w: 130, s: cam.name, z: TYPE.xs, c: c.ink1, a: 'middle' }], `${TA(`zzcams.ok.${i + 1}`)};${GO('zcam')}`, { bg: c.surface, r: 14, p: !!src });
        }));
      });
      // one line for the grid: the oldest picture's age
      els.push(tx(P, 504, 448, 26, updatedLine(isFinite(oldest) ? oldest : 0, failed || off), hf('small'), c.ink2, 'Center'));
      return [...els, foot(!off && isFinite(door.ringAt) ? `Doorbell rang ${ago(door.ringAt).replace('Today', 'today')}` : '')];
    }
  },

  cam: {
    // round 8: a still. Refresh (the start stop, so OK) takes a new picture; LEFT / RIGHT on it and CH± change camera;
    // DOWN reaches the two camera buttons. It refreshes by itself every 5 s at half detail while the remote is in use.
    titleVar: 'kct', parent: ['cams', 0], backNote: true, poke: true, start: 0,
    stops: [
      { x: P, y: 448, w: 448, h: TOUCH, ok: TA('zzcam.refresh'), left: TA('zzcam.prev'), right: TA('zzcam.next') },
      { x: P, y: 532, w: 218, h: TOUCH, ok: TA('zzcam.prev') }, { x: 246, y: 532, w: 218, h: TOUCH, ok: TA('zzcam.next') }
    ],
    header: (c) => `<textView x="370" y="0" height="70" width="100" alignment="Right" font="${hv()}" textColor="${A(c.ink2)}" text="[[kfps]]"/>`,
    keys: { ...VOLKEYS, CHUP: { p: TA('zzcam.next') }, CHDOWN: { p: TA('zzcam.prev') } },
    live() {
      const c = T(), i = S.cam, cam = CAMERAS[i], els = [];
      const prev = CAMERAS[(i - 1 + CAMERAS.length) % CAMERAS.length], next = CAMERAS[(i + 1) % CAMERAS.length];
      els.push(...viewer('cam', cam.id, cam.name, 8, TA('zzcam.refresh')));
      if (cam.id === DOORBELL.camera && ha.connected) els.push(tx(P, 384, 448, 24, (isFinite(door.ringAt) ? `Last ring ${ago(door.ringAt).replace('Today', 'today')}` : 'No rings yet'), hf('small'), c.ink2, 'Center'), tx(P, 410, 448, 24, ha.state(DOORBELL.person) === 'on' ? 'Person at the door now' : '', hf('small'), c.amber, 'Center'));
      els.push(nb(P, 448, 448, TOUCH, 'Refresh', TA('zzcam.refresh')));
      // (`icons`: these become native text buttons with the camera's name alone. No "<" or ">" in native text: they
      // would need XML entities, which the remote's parser is not known to resolve. Place and the foot say the rest.)
      els.push(pill(P, 532, 218, TOUCH, 'left', prev.name, TA('zzcam.prev')), pill(246, 532, 218, TOUCH, 'right', next.name, TA('zzcam.next')));
      return [...els, foot('Left and right: camera')];
    }
  },

  door: {
    // The alert when the bell rings: amber banner, the still, Refresh and the camera view. BACK goes Home, on the
    // remote itself (round 8; it used to go back to wherever the remote was, through the server).
    title: 'Doorbell', parent: ['home', 0], backNote: true, poke: true, sid: DOOR_SCREEN, onLoad: 'zzdoorbell', start: 0,
    // round 16, `doorbell`: two quick replies, then Dismiss / Refresh / Camera; Refresh stays the start stop (a stray
    // OK never sends a message to the door)
    ...(DOOR_NEW ? { start: 3, stops: [
      ...DOOR_REPLIES.map((r, i) => ({ ...r, ok: TA(`zzdoor.say.${i}`) })),
      { ...DOOR_ROW2[0], ok: `${TA('zzleave.door')};${GO('zhome', -1)}` }, { ...DOOR_ROW2[1], ok: TA('zzdoor.refresh') }, { ...DOOR_ROW2[2], ok: `${TA('zzdoor.live')};${GO('zcam')}` }
    ] } : { stops: [{ x: P, y: 488, w: 218, h: TOUCH, ok: TA('zzdoor.refresh') }, { x: 246, y: 488, w: 218, h: TOUCH, ok: `${TA('zzdoor.live')};${GO('zcam')}` }] }),
    header: (c) => `<textView x="370" y="0" height="70" width="100" alignment="Right" font="${hv()}" textColor="${A(c.ink2)}" text="[[kfps]]"/>`,
    keys: { ...VOLKEYS },
    live() {
      const c = T(), rang = isFinite(door.ringAt) ? `Rang ${ago(door.ringAt).replace('Today', 'today')}` : '';
      // round 15, `native`: the amber banner is a native button, the bell glyph of ours over the headline (Geist 22);
      // when it rang is said in the foot
      // round 16, `doorbell`: the still, two quick replies for the doorbell's LCD (marked while showing), and Dismiss /
      // Refresh / Camera as glyph buttons. All native: the still is the one picture.
      if (DOOR_NEW) {
        const rep = S.doorReply && Date.now() < S.doorReply.until ? S.doorReply.i : -1;
        return [
          gb(P, 8, 448, 84, 'bellring', TA('zzdoorbell'), { fg: c.amberInk, bg: c.amber, abg: mix(c.amber, '#000000', 0.15), text: 'Someone\'s at the door', tfont: 'geist22', tfg: c.amberInk }),
          ...viewer('door', DOORBELL.camera, 'Doorbell', 104, TA('zzdoor.refresh')),
          ...DOOR_REPLIES.flatMap((r, i) => { const rp = DOORBELL.replies[i]; return rp ? [nb(r.x, r.y, r.w, r.h, rp.label, TA(`zzdoor.say.${i}`), { font: 'geist18' }), mark(r.x + r.w / 2, r.y + r.h + 2, rep === i)] : []; }),
          ...[['x', 'Dismiss', `${TA('zzleave.door')};${GO('zhome', -1)}`], ['refresh', 'Refresh', TA('zzdoor.refresh')], ['camera', 'Camera', `${TA('zzdoor.live')};${GO('zcam')}`]].map(([g, label, click], i) => gb(DOOR_ROW2[i].x, DOOR_ROW2[i].y, DOOR_ROW2[i].w, DOOR_ROW2[i].h, g, click, { fg: c.ink1, bg: c.surface2, r: 14, text: label, tfont: 'geist15', vp: 4 })),
          foot([rep >= 0 ? `Doorbell shows: ${DOORBELL.replies[rep].label}` : rang, 'Back goes home'].filter(Boolean).join(' - '))
        ];
      }
      if (withNative()) return [
        gb(P, 8, 448, 84, 'bellring', TA('zzdoorbell'), { fg: c.amberInk, bg: c.amber, abg: mix(c.amber, '#000000', 0.15), text: 'Someone\'s at the door', tfont: 'geist22', tfg: c.amberInk }),
        ...viewer('door', DOORBELL.camera, 'Doorbell', 104, TA('zzdoor.refresh')),
        nb(P, 488, 218, TOUCH, 'Refresh', TA('zzdoor.refresh')), nb(246, 488, 218, TOUCH, 'Camera view', `${TA('zzdoor.live')};${GO('zcam')}`),
        foot([rang, 'Back goes home'].filter(Boolean).join(' - '))
      ];
      return [
        ib(P, 8, 448, 84, [
          { o: 'i', n: 'bellring', x: 20, y: 26, z: 32, c: c.amberInk },
          { o: 't', x: 68, y: 40, w: 360, s: 'Someone\'s at the door', z: TYPE.m, wt: 700, c: c.amberInk },
          { o: 't', x: 68, y: 64, w: 360, s: (isFinite(door.ringAt) ? `Rang ${ago(door.ringAt).replace('Today', 'today')}` : ''), z: TYPE.xs, wt: 500, c: c.amberInk }
        ], TA('zzdoorbell'), { bg: c.amber, r: 18 }),
        ...viewer('door', DOORBELL.camera, 'Doorbell', 104, TA('zzdoor.refresh')),
        nb(P, 488, 218, TOUCH, 'Refresh', TA('zzdoor.refresh')), nb(246, 488, 218, TOUCH, 'Camera view', `${TA('zzdoor.live')};${GO('zcam')}`),
        foot('Back goes home')
      ];
    }
  }
};
// 21 Dec (reliability review): no prototype, so an action naming `constructor` or `toString` (anyone on the LAN can
// send one over UDP) is not taken for a screen; SCREENS[verb] is the only check the actions make
Object.setPrototypeOf(SCREENS, null);
// Phase 3: the Rooms screen, for a house with several rooms (config `rooms`). A row a room; OK makes it the remote's
// room and goes back to Home. Home's row `rooms` opens it; with `home.ch: rooms` CH+ / CH- move between rooms on Home.
const HOUSE_ROWS = grid(ROOMS.length, 1, P, 8, 448, ROOMS.length <= 6 ? 72 : 60, 0, 8);
if (HAS.heating) SCREENS.heat = HEAT.screen;
// 23 Dec, firmware v18 (config remote.dock_screen): the docked screen (src/ui/docked.js, dockCheck below)
// the docked screen's camera: a still (planStills refreshes it at the dock polls), drawn as the camera screens draw theirs
// (fade: the docked screen's camera as its backdrop: square corners, and its foot fading into the page)
const dockStill = (x, y, w, h, click, { fade = false } = {}) => {
  const r = fade ? 0 : 18, bg = fade ? q565(T().gradTop) : T().surface;
  const scrim = fade ? [{ o: 'sc', x: 0, y: Math.round(h * 0.45), w, h: h - Math.round(h * 0.45), r: 0, c: bg, a0: 0, a1: 1 }] : [];
  return stillPic('dock', DOCK_CAM, (src) => (src ? ib(x, y, w, h, [{ o: 'r', x: 0, y: 0, w, h, r, c: bg }, { o: 'im', ...src.op, x: 0, y: 0, w, h, r, cr: CAM_CROP }, ...scrim], click, { bg, r, p: true, edge: !fade })
    : block(x, y, w, h, 'camera', ha.connected ? 'Getting a picture' : 'Home Assistant is offline', '', click, { r: 18 })));
};
const DOCKED = REMOTE.dockScreen?.enabled ? dockedScreen({ P, T, TA, GO, nt, tx, ib, hf, mix, withNative, npState, tvNow, VOLKEYS, still: DOCK_CAM ? dockStill : null }) : null;
if (DOCKED) SCREENS.dock = DOCKED.screen;
// 23 Dec: Settings (src/ui/settings.js), one of our list screens; Home's gear opens it (screen id `settings`)
const SET = settingsScreen({ P, TA, GO, S, HOME, nb, foot, withNative, VOLKEYS, grid, logger: (l) => logger(l), radioOn: () => radioOn(), radioSet: (on, o) => radioSet(on, o) });
SCREENS.settings = SET.screen;
if (HAS.rooms) SCREENS.house = {
  title: 'Rooms', parent: ['home', HL.stopOf('rooms')], start: 0,
  stops: HOUSE_ROWS.map((r, i) => ({ ...r, ok: `${TA(`zzrm.ok.${i}`)};${GO('zhome', -1)}` })),
  keys: { ...VOLKEYS },
  live() {
    const c = T(), els = [];
    ROOMS.forEach((rm, i) => {
      const r = HOUSE_ROWS[i], here = i === ROOM_INDEX, click = `${TA(`zzrm.ok.${i}`)};${GO('zhome', -1)}`;
      if (withNative()) els.push(...HOME.homeRow(r.y, r.w, 'home', rm.name, here ? 'Here' : '', here, click));
      else els.push(nb(r.x, r.y, r.w, r.h, rm.name, click, { primary: here }));
    });
    els.push(foot('OK: this room'));
    return els;
  }
};
// Phase 3: the screens of parts the house does not have are not built at all (src/ui/layout.js SCREENS_ON)
for (const [name, on] of Object.entries(SCREENS_ON)) if (!on) delete SCREENS[name];
/** Camera / Doorbell: the 448 x 336 picture at y and the native line under it (how old it is). With `livecam`, the old
 *  near-live frames and their LIVE badge. */
function viewer(slot, ent, name, y, click) {
  const c = T();
  // v15 (src/live.js): the live picture, one address for the visit that the remote keeps fetching; else the stills
  // `nolive` in ui-options (read when used, no restart): stills, and a running live session ends (liveKeep below)
  const lv = !liveOn() && !uiOptions().has('nolive') && camLive(ent) && liveView(ent, name, y, click, c);
  S.liveCam = lv ? S.cur : null;
  if (lv) return lv;
  if (liveOn()) {
    const f = camFrame(ent);
    return [ib(P, y, 448, 336, [...camPic(f, 448, 336, 14, name, camTime()), ...LIVE_BADGE(c)], click, { bg: c.surface, r: 14, p: true }),
      tx(P, y + 344, 448, 26, updatedLine(S.live.at, !ha.connected), hf('small'), c.ink2, 'Center')];
  }
  let line = '';
  const pic = stillPic(slot, ent, (src) => {
    line = stillLine(slot, ent, src);
    return src ? ib(P, y, 448, 336, camPic(src.op, 448, 336, 14, name, clock(src.at, true)), click, { bg: c.surface, r: 14, p: true })
      : block(P, y, 448, 336, ...(!ha.connected ? HA_OFF : /^Couldn/.test(line) ? ['camera', 'No picture from this camera', 'OK tries again'] : ['camera', 'Getting a picture', 'One moment']), click, { r: 14 });
  });
  return [pic, tx(P, y + 344, 448, 26, line, hf('small'), c.ink2, 'Center')];
}
/** v15's live picture (src/live.js): a plain picture button on the live address (no card: each frame carries its name
 *  band and badge, drawn by live.js from these ops over the picture, and the page's colour in the corners). */
function liveView(ent, name, y, click, c) {
  // 23 Dec (the wobble): the picture may be smaller than its place (live.js LIVE_SIZES, the presets): centred in it
  const { w, h } = liveShape(ent), x0 = P + (448 - w) / 2, y0 = y + (336 - h) / 2;
  const r = 14, edge = { o: 'b', x: 0, y: 0, w, h, r, c: mix(c.surface2, '#ffffff', 0.06) };
  const ops = [...camPic({ u: '' }, w, h, r, name, '').slice(1, 3), ...LIVE_BADGE(c), edge];
  const url = liveUrl(ent, { name, ops, r, c0: mix(c.gradTop, c.gradBottom, (100 + y0) / 800), c1: mix(c.gradTop, c.gradBottom, (100 + y0 + h) / 800) }, { awake: Date.now() - S.lastUser < 120_000 });
  if (!url) return null;
  // 24 Dec (the owner: "this LIVE text appears before the camera shows, replace with a nice loading"): the firmware draws
  // placeholderText at the left, mid-height, in its own font. It must not be empty (the crash, KNOWLEDGE), so it is a
  // "." in no colour on a clear button, and a centred "Loading..." drawn first shows through until the first frame covers it.
  return [tx(x0, y0 + h / 2 - 13, w, 26, 'Loading...', hf('small'), c.ink2, 'Center'),
    `<button image="${url}" placeholderText="." placeholderTextColor="#00000000" onClick="${esc(click)}" x="${x0}" y="${y0}" width="${w}" height="${h}" backgroundColor="#00000000" activeBackgroundColor="${A(c.lit)}" edgeRadius="${r}"/>`,
    tx(P, y + 344, 448, 26, 'Live', hf('small'), c.ink2, 'Center')];
}
export const screenNames = () => Object.keys(SCREENS);

// ── focus: neighbours from the layout (as the simulator's computeFocus) ─
function neighbours(stops, edges = {}) {
  const box = (s) => ({ x: s.x + s.w / 2, y: s.y + s.h / 2, x0: s.x, x1: s.x + s.w, y0: s.y, y1: s.y + s.h });
  const pick = (from, dir) => {
    const a = box(from);
    let best = -1, score = Infinity;
    stops.forEach((s, i) => {
      if (s === from) return;
      const b = box(s), vert = dir === 'up' || dir === 'down';
      const ahead = dir === 'down' ? b.y0 >= a.y1 - 4 : dir === 'up' ? b.y1 <= a.y0 + 4 : dir === 'right' ? b.x0 >= a.x1 - 4 : b.x1 <= a.x0 + 4;
      if (!ahead) return;
      const overlap = vert ? Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) : Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      if (!vert && overlap <= 0) return; // sideways stays in the row
      const along = dir === 'down' ? b.y0 - a.y1 : dir === 'up' ? a.y0 - b.y1 : dir === 'right' ? b.x0 - a.x1 : a.x0 - b.x1;
      const sc = Math.max(0, along) + (overlap > 0 ? 0 : Math.abs(b.x - a.x) * 3) + (vert ? Math.abs(b.x - a.x) * 0.05 : 0);
      if (sc < score) { score = sc; best = i; }
    });
    return best;
  };
  return stops.map((s, i) => Object.fromEntries(['up', 'down', 'left', 'right'].map((d) => {
    if (s[d]) return [d, { cb: s[d], repeat: s.repeat }];
    const n = pick(s, d);
    const edgeOk = d === 'right' ? i === stops.length - 1 : d === 'left' ? i === 0 : true;
    return [d, n >= 0 ? { to: n } : edges[d] && edgeOk ? { cb: edges[d] } : null];
  })));
}
export const focusMap = (name) => { const d = SCREENS[name]; return d.stops ? neighbours(d.stops, d.edges) : null; };

// ── gui_xml: our screens ──────────────────────────────────────────────
const vid = (name, k) => { const d = SCREENS[name]; return !d.stops || k === (d.start ?? 0) ? d.sid ?? `z${name}` : `z${name}-${k}`; };
function keyXml(id, k) {
  const a = [['onPress', k.p], ['onRelease', k.r], ['onLongPress', k.lp], ['onLongPressRepeat', k.lr]].filter(([, v]) => v != null).map(([n, v]) => ` ${n}="${esc(v)}"`).join('');
  return `<key id="${id}"${a} />`;
}
const TRACK_KEYS = { CHUP: { p: TA('zznext') }, CHDOWN: { p: TA('zzprev') } };
const NATIVE_KEYS = { lib: { MENU: { p: GO('zqueue') }, ...TRACK_KEYS }, list: { MENU: { p: GO('zqueue') } }, item: { MENU: { p: GO('zqueue') } }, rooms: { MENU: { p: GO('zqueue') }, ...TRACK_KEYS }, queue: { MENU: { p: GO('zrooms') } } };
// Option word `overtest` (16 Dec, off; a device test for "one picture a page behind see-through buttons"): a screen
// opened by holding HOME on Home. A: one picture of six lettered tiles with six native buttons on it that have no
// background, glyph or text. B: the same picture, the buttons with backgroundColor #00000000 and a frame colour.
// C: a text with backgroundColor #00000000 on a coloured picture. A tap sends zzot.tap.<id>, OK on the focused stop
// zzot.ok.<id>; the server only logs them ("overtest tap a3"). Nothing else reads the word.
// Since v4 (docs/FIRMWARE-V4.md) B and C use #00000001: alpha 0 but not 0, the value v4 treats as see-through
// (#00000000 keeps its stock meaning, "no colour" = black fill).
if (uiOptions().has('overtest')) {
  const cells = (y0) => grid(6, 3, P, y0, 148, 114, 2, 4), A = cells(8), B = cells(252);
  const tiles = (L) => [{ o: 'r', x: 0, y: 0, w: 448, h: 232, r: 0, c: '#101114' }, ...cells(0).flatMap((r, i) => [
    { o: 'r', x: r.x - P, y: r.y, w: r.w, h: r.h, r: 8, c: ['#b3402e', '#2e7d4f', '#2f5fb3', '#8a4fb0', '#b0882e', '#2e9aa6'][i] },
    { o: 't', x: r.x - P + r.w / 2, y: r.y + 74, w: r.w, a: 'middle', s: `${L}${i + 1}`, z: 48, wt: 700, c: '#ffffff' }])];
  SCREENS.ot = {
    title: 'Overlay test', parent: ['home', 0], start: 0, poke: true,
    stops: [...A.map((r, i) => ({ ...r, ok: TA(`zzot.ok.a${i + 1}`) })), ...B.map((r, i) => ({ ...r, ok: TA(`zzot.ok.b${i + 1}`) }))],
    keys: { ...VOLKEYS },
    live() {
      const pic = (y, h, ops) => ib(P, y, 448, h, ops, null, { r: 0 }).replace(' onClick="null"', ''); // the picture itself takes no tap
      const hit = (r, id, extra) => `<button x="${r.x}" y="${r.y}" height="${r.h}" width="${r.w}" onClick="${esc(TA(`zzot.tap.${id}`))}"${extra}/>`;
      return [
        pic(8, 232, tiles('A')), ...A.map((r, i) => hit(r, `a${i + 1}`, '')),
        pic(252, 232, tiles('B')), ...B.map((r, i) => hit(r, `b${i + 1}`, ' backgroundColor="#00000001" activeBackgroundColor="#00000001" frameColor="#FFF4B860"')),
        pic(496, 120, [{ o: 'r', x: 0, y: 0, w: 448, h: 120, r: 0, c: '#2e7d4f' }, { o: 'r', x: 224, y: 0, w: 224, h: 120, r: 0, c: '#b3402e' }, { o: 't', x: 12, y: 108, w: 300, s: 'picture under C', z: 15, c: '#ffffff' }]),
        `<textView x="140" y="516" height="60" width="200" alignment="Center" font="${hf('large')}" textColor="#FFFFFFFF" backgroundColor="#00000001" text="C"/>`,
        foot('Tap and OK each tile; say what A, B and C look like')
      ];
    }
  };
}
// Option word `fwinfo` (17 Dec, the owner: "the firmware version instead of the test screen when holding HOME"): every
// build says 0.53.8, so the screen shows which server answers, what it offers, what the remote last downloaded and
//   Wi-Fi (v5, v3w): the median ping to the remote, measured while the screen is open; the low-latency policy answers
//     in a few ms, the stock power save in ~60-150 ms
// Held HOME on Home opens it (instead of the overlay test). The server reads data/brain/fw-served.json (brain.js).
// 19 Dec, the owner: a switch for the remote's brain radio (JN5168) on this screen. data/brain/radio = on | off (no
// file: on, or off when standalone). brain.js writes it into gui_xml's appConfig as neeolink="true|false"; firmware v7
// (docs/FIRMWARE-V7.md) skips the 10 s "Keepalive timeout, resetting JN" while it is false. Pairing turns the radio
// flag back on inside the remote by itself. Changing it asks the remote to reload (data/brain/reload-now).
const RADIO = new URL('../data/brain/radio', import.meta.url);
// 20 Dec: firmware v8 (docs/FIRMWARE-V8.md) keeps a docked remote polling about once a second and lights the screen
// for a pushed ChangeScreen (the doorbell) while powerSaveTimeout is odd. data/brain/dock-awake = on | off (default
// on: on v7 and older an odd value only means 31 s instead of 30 s before sleep). brain.js makes the value odd or even.
// 23 Dec: the switch became the dock mode (src/remoteprefs.js: screen | awake | sleep, data/brain/dock-mode; the old
// file is read once). Awake on the dock = any mode but sleep (the docked screen keeps it awake too).
export const dockAwake = () => dockMode.mode() !== 'sleep';
/** The dock mode from the setup page or the Firmware screen; `reload` asks the remote to reload (as the switch did). */
export function dockModeSet(m, { reload = true } = {}) {
  dockMode.set(m, reload ? 'setup page' : 'Settings');
  if (reload) writeFileSync(new URL('../data/brain/reload-now', import.meta.url), '');
}
export const dockSet = (on) => dockModeSet(on ? 'awake' : 'sleep');
// 23 Dec (new installs): no radio file: on, unless the server runs standalone (no brain to talk to). An install with the
// file keeps its setting.
const standaloneNow = () => { if (process.env.NEEO_STANDALONE === '1') return true; try { return readFileSync(new URL('../data/brain/standalone', import.meta.url), 'utf8').trim() === 'on'; } catch { return false; } };
export const radioOn = () => { try { return readFileSync(RADIO, 'utf8').trim() === 'on'; } catch (e) { return e.code === 'ENOENT' ? radioWhenMissing(standaloneNow()) : false; } };
export function radioSet(on, { reload = true } = {}) {
  writeAtomic(RADIO, on ? 'on\n' : 'off\n');
  if (reload) writeFileSync(new URL('../data/brain/reload-now', import.meta.url), '');
  logger(`radio ${on ? 'on' : 'off'} (neeolink), ${reload ? 'remote asked to reload' : 'applies at the next reload'}`);
}
// ── About (20 Dec, the owner) ───────────────────────────────────────────────────────────────────────────────────────
// The brain's own About screen (systeminfo) listed the brain's version, hostname and IP: wrong once a server stands in
// for it. brain.js swaps it for this one: the remote's facts (live variables the firmware fills in: [[tr2.*]], the
// guiClock), the firmware build last served, and the server's version, address, mode and start time. Generic: nothing
// about where the server runs. The <key> elements, the Wi-Fi region and the uptime clock come from the brain's screen.
const STARTED_AT = new Date();
let BUILD = process.env.NEEO_BUILD ?? '';
if (!BUILD) {
  // a dev checkout: the commit from .git itself (no process: the tests forbid them)
  try {
    const g = (f) => readFileSync(new URL(`../.git/${f}`, import.meta.url), 'utf8').trim();
    const head = g('HEAD'), ref = /^ref: (.+)$/.exec(head)?.[1];
    let id = ref ? (() => { try { return g(ref); } catch { return /^([0-9a-f]{40}) (.+)$/m.exec(g('packed-refs').split('\n').find((l) => l.endsWith(' ' + ref)) ?? '')?.[1] ?? ''; } })() : head;
    BUILD = id.slice(0, 7);
  } catch { /* no git */ }
}
const PKG_VERSION = (() => { try { return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version; } catch { return ''; } })();
function lanAddress() {
  for (const list of Object.values(networkInterfaces())) for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) return a.address;
  return '';
}
export function uiAboutXml(orig, { mode = '' } = {}) {
  const c = T(), nat = withNative(), f = nat ? 'geist18' : 'normal', fs = nat ? 'geist15' : 'small';
  const open = /^<screen[^>]*>/.exec(orig)?.[0] ?? '<screen type="Custom" id="systeminfo">';
  const keys = (orig.match(/<key\b[^>]*\/>/g) ?? []).join('');
  const region = /text="WIFI REGION: "[^>]*\/>\s*<textView[^>]*text="([^"]*)"/.exec(orig)?.[1] ?? '';
  // 21 Dec (the owner: About said "Patched v12" while the remote ran v10): the build the remote RUNS (data/brain/fw-running,
  // kept by fwauto from its reported version), not the last one served (fw-served.json, which a failed install changes)
  let fw = 'Stock'; try { const b = readFileSync(new URL('../data/brain/fw-running', import.meta.url), 'utf8').trim(); if (b && b !== 'stock') fw = `Patched ${b}`; } catch { /* not known yet */ }
  const when = lf(STARTED_AT, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: TIMEZONE });
  const page = A(c.gradTop);
  const lab = (y, t) => tx(P, y, 448, 22, t.toUpperCase(), fs, c.ink2).replace('<textView ', `<textView backgroundColor="${page}" `);
  const RH = 34; // row height: the logo and both sections fit one screen
  const row = (y, k, v) => tx(P, y, 190, RH, k, f, c.ink1).replace('<textView ', `<textView backgroundColor="${page}" `)
    + tx(P + 190, y, 258, RH, v, f, c.ink0, 'Right').replace('<textView ', `<textView backgroundColor="${page}" `);
  const varRow = (y, k, v) => row(y, k, '').replace(/text=""\/>$/, `text="${v}"/>`);
  // the NEEO Reborn logo (assets/logo.png, 20 Dec), the page colour behind it so its edges match the page
  let out = ib(160, 0, 160, 152, [{ o: 'im', u: 'asset:logo', x: 0, y: 0, w: 160, h: 152 }], '', { page: true, edge: false }), y = 164;
  out += lab(y, 'Remote'); y += 26;
  out += varRow(y, 'Version', '[[tr2.appversion]]'); y += RH;
  out += row(y, 'Firmware', fw); y += RH;
  out += varRow(y, 'Serial', '[[tr2.deviceserial]]'); y += RH;
  out += varRow(y, 'Radio firmware', '[[tr2.jn5168version]]'); y += RH;
  // 21 Dec: no Wi-Fi signal row: firmware v12 no longer sets tr2.wifi_rssi (it forced a full redraw every 5 s)
  out += tx(P, y, 190, RH, 'Uptime', f, c.ink1).replace('<textView ', `<textView backgroundColor="${page}" `)
    + `<guiClock x="${P + 190}" y="${y}" height="${RH}" width="258" font="${f}" alignment="Right" textColor="${A(c.ink0)}" backgroundColor="${page}" text=""/>`; y += 44;
  out += lab(y, 'Server'); y += 26;
  out += row(y, 'Version', [PKG_VERSION, BUILD].filter(Boolean).join(' - ') || 'unknown'); y += RH;
  const ip = lanAddress(); if (ip) { out += row(y, 'Address', ip); y += RH; }
  if (mode) { out += row(y, 'Mode', mode); y += RH; }
  out += row(y, 'Running since', when);
  const head = `<header height="70"><textView x="100" y="0" height="70" width="280" alignment="Center" font="${hf('normal')}" textColor="${A(c.ink0)}" text="About"/>`
    + `<button x="0" y="0" height="70" width="100" onClick="ChangeScreen('settings',-1)" frameColor="#00000000" icoFont="smallsymbol" icoChar="#e034" icoColor="${A(c.ink0)}" activeIcoColor="${A(c.ink2)}" /></header>`;
  // 23 Dec: back to Settings' About row (the stock key and arrow named the brain's own Settings screen)
  const back = SCREENS.settings ? vid('settings', SETTINGS_ROWS.indexOf('about')) : 'settings';
  return `${open}${keys}${head}${out}</screen>`.split("ChangeScreen('settings'").join(`ChangeScreen('${back}'`);
}
const FWI = { ping: null, pingAt: 0, busy: false };
function fwPing() {
  if (FWI.busy || Date.now() - FWI.pingAt < 15_000) return;
  let ip = REMOTE.ip; // config remote.ip, until fw-served.json names the remote
  try { ip = JSON.parse(readFileSync(new URL('../data/brain/fw-served.json', import.meta.url), 'utf8')).who?.replace(/^::ffff:/, '') || ip; } catch {}
  if (!ip) return; // not known yet: no ping
  FWI.busy = true;
  execFile('ping', ['-c', '9', '-i', '0.3', '-W', '1', ip], { timeout: 10_000 }, (err, out) => {
    FWI.busy = false; FWI.pingAt = Date.now();
    const t = [...String(out ?? '').matchAll(/time=([0-9.]+) ms/g)].map((m) => Number(m[1])).sort((a, b) => a - b);
    FWI.ping = t.length ? { med: t[Math.floor(t.length / 2)], n: t.length } : { med: null, n: 0 };
  });
}
if (uiOptions().has('fwinfo')) {
  SCREENS.fw = {
    title: 'Firmware', parent: ['home', 0], start: 0, poke: true,
    stops: [{ x: P, y: 290, w: 448, h: TOUCH, ok: TA('zzfw.ping') }, { x: P, y: 470, w: 218, h: TOUCH, ok: TA('zzfw.radio') }, { x: P + 230, y: 470, w: 218, h: TOUCH, ok: TA('zzfw.dock') }],
    keys: { ...VOLKEYS },
    live() {
      const c = T();
      // 21 Dec: only while the remote shows this screen. uiWarm builds every screen every 20 s, so this pinged the
      // remote (9 echoes) every 20 s whatever screen it was on
      if (S.cur === 'fw') fwPing();
      let served = null, offered = null;
      try { served = JSON.parse(readFileSync(new URL('../data/brain/fw-served.json', import.meta.url), 'utf8')); } catch {}
      try { const w = readFileSync(new URL('../data/brain/fw-patch', import.meta.url), 'utf8').trim(); offered = w; } catch {}
      let crc = '';
      try { crc = JSON.parse(readFileSync(new URL(`../data/firmware/${offered}/build.json`, import.meta.url), 'utf8')).crc ?? ''; } catch {}
      const when = (t) => { const d = new Date(t), today = new Date().toDateString() === d.toDateString(); return `${today ? 'today' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} ${d.toTimeString().slice(0, 5)}`; };
      const p = FWI.ping, wifi = !p ? 'Measuring...' : p.med == null ? 'No reply from the remote' : `${Math.round(p.med)} ms median`;
      // 17 Dec, first v5 reading on the device: median 31-76 ms (v3: ~105 ms average), not the few ms hoped for
      const where = existsSync('/.dockerenv') ? 'NAS (prod)' : 'Dev box';
      const row = (y, k, v, col = c.ink0) => [nt(P, y, 448, 22, k, 'geist15', c.ink2), nt(P, y + 22, 448, 30, v, 'geist22', col)];
      // 19 Dec, the owner: the see-through picture and the "every build says 0.53.8" line taken off this screen
      return [
        ...row(8, 'Server', where),
        ...row(76, 'Firmware offered', offered ? `${offered}${crc ? `  crc ${crc}` : ''}` : 'stock (patching off)'),
        ...row(144, 'Remote last downloaded', served ? `${served.build}  ${when(served.at)}` : 'not recorded yet'),
        ...row(212, 'Wi-Fi reply time', wifi, c.ink0),
        `<button x="${P}" y="290" height="${TOUCH}" width="448" onClick="${esc(TA('zzfw.ping'))}" backgroundColor="${A(c.surface)}" activeBackgroundColor="${A(c.lit)}" edgeRadius="14"/>`,
        nt(P + 16, 290 + (TOUCH - 30) / 2, 416, 30, 'Measure Wi-Fi again', 'geist18', c.ink0, 'Center'),
        ...row(392, 'Brain radio  /  on the dock (v8)', `${radioOn() ? 'Radio on' : 'Radio off'}  /  ${dockAwake() ? 'stays awake' : 'sleeps'}`, radioOn() ? c.amber : c.ink0),
        `<button x="${P}" y="470" height="${TOUCH}" width="218" onClick="${esc(TA('zzfw.radio'))}" backgroundColor="${A(c.surface)}" activeBackgroundColor="${A(c.lit)}" edgeRadius="14"/>`,
        nt(P + 8, 470 + (TOUCH - 30) / 2, 202, 30, radioOn() ? 'Radio off' : 'Radio on', 'geist18', c.ink0, 'Center'),
        `<button x="${P + 230}" y="470" height="${TOUCH}" width="218" onClick="${esc(TA('zzfw.dock'))}" backgroundColor="${A(c.surface)}" activeBackgroundColor="${A(c.lit)}" edgeRadius="14"/>`,
        nt(P + 238, 470 + (TOUCH - 30) / 2, 202, 30, dockAwake() ? 'Dock: let sleep' : 'Dock: stay awake', 'geist18', c.ink0, 'Center'),
        foot('Hold HOME on Home to open this screen')
      ];
    }
  };
}
// ── round 17, `instant`: on-remote feedback and the way back ──────────
// Twin screens. The remote can do nothing by itself but switch screens, so a control whose state a key changes gets a
// twin of its focus copy (`<copy>_x<tag>`): the same keys, header and Clone of the live area, plus an overlay drawn
// after the Clone (as the focus frame's bars are, the one thing proven to draw over the live area) that shows the
// state the key leads to, and a focus frame in amber. The copy's key sends its TriggerAction and then
// ChangeScreen(twin, 0): both on the remote, in the same press, before the server has heard of it. The overlay's values
// are variables the server keeps at "what this key would give" (instantVars, for the screen the remote is on). Once
// the remote is on a twin the server shows the state as it is (the optimistic one, then the real one), pushes the
// remote back to the plain copy (which by then shows the same) and, if the action failed, the plain copy shows the old
// state: corrected within a poll or two (exec() drops every optimistic state on a failure).
// A toggle's twin goes back to the plain copy on a second press of the same key (the second toggle shows the old state,
// which is what the plain copy still shows). A step's twin stays (held keys repeat, the overlay follows the server).
// The overlays never carry a picture except the round play / pause face (104 px, the 500-slot class, two of them).
// The face is the square sign inside the round button (as discBtn draws it: 56 px in the 104 px disc, 44 in the 72),
// so the picture has no corners to show over whatever is behind the disc.
const ppFace = (x, y, d, icon, click, can = true) => {
  const c = T(), z = d >= 104 ? 56 : 44, o = Math.round((d - z) / 2), zi = d >= 104 ? 40 : 28;
  return ib(x + o, y + o, z, z, [{ o: 'r', x: 0, y: 0, w: z, h: z, r: 0, c: can ? c.amber : c.surface2 }, { o: 'i', n: icon, x: (z - zi) / 2, y: (z - zi) / 2, z: zi, c: can ? c.amberInk : c.ink3 }], click);
};
const lightNext = (l, verb) => {
  const cur = lightPct(l);
  if (verb === 'o') return cur > 0 ? 0 : (l.onOff ? 100 : Math.round(((ha.attr(l.id, 'brightness') ?? 255) / 255) * 100) || 100);
  const levels = l.onOff ? [0, 100] : LIGHT_LEVELS;
  // the ends are always reachable: 99% goes up to 100, 1% down to Off (the owner 24 Dec)
  return (verb === 'u' ? levels.find((v) => v > cur + 2) ?? (cur < levels.at(-1) ? levels.at(-1) : undefined) : levels.findLast((v) => v < cur - 2) ?? (cur > levels[0] ? levels[0] : undefined)) ?? cur;
};
const lightOv = (i, pct) => {
  const c = T(), l = LIGHTS[i], r = LIGHT_ROWS[i], avail = ha.connected && ha.state(l.id) != null && ha.state(l.id) !== 'unavailable', on = avail && pct > 0;
  // the value's text gets the page colour as its box, so it covers the old value whole (a text's box is filled)
  const v = liveValue(r.y, r.h, !avail ? '' : on ? (l.onOff ? 'On' : `${pct}%`) : 'Off', on ? (l.onOff ? 100 : pct) : 0), ty = Number(/<textView x="\d+" y="(\d+)"/.exec(v)?.[1] ?? r.y);
  return [mark(r.x + 88, r.y + (overText() ? r.h - 16 : 96), on, overText() ? c.surface : undefined), v.replace('<textView ', `<textView backgroundColor="${A(mix(c.gradTop, c.gradBottom, (100 + ty) / 800))}" `)];
};
const roomOv = (i, now) => {
  const c = T(), r = ROOM_ROWS[i], p = rooms()[i], big = r.h > 120, card = overText();
  let active = false, status = '';
  if (p) {
    const isLr = p.player_id === MUSIC.player, inGroup = (lrPlayer()?.group_members ?? []).includes(p.player_id) && !isLr;
    let playing = p.playback_state === 'playing' || p.state === 'playing', grp = inGroup;
    if (!now) { if (isLr) playing = !playing; else grp = !inGroup; }
    active = (isLr && playing) || grp;
    status = isLr ? (playing ? 'Playing' : 'Paused') : grp ? `With ${ROOM.name}` : playing ? 'Own music' : 'Not playing';
  }
  if (!big) return [mark(r.x + 88, r.y + (card ? r.h - 14 : 96), active, card ? c.surface : undefined)];
  const t = nt(r.x + 8, r.y + (card ? r.h - 34 : 120), 160, 22, status, 'geist15', c.ink1, 'Center');
  return [card ? t.replace('<textView ', `<textView backgroundColor="${A(c.surface)}" `) : t];
};
const sceneOn = (j) => { const a = activeScene()?.id ?? null; if (SCENES_ON) { const sc = homeSceneAt(j); return !!sc && sc.key === a; } return !!SCENES[j] && SCENES[j].id === a; };
/** The twins of one focus stop: [{ key, tag, toggle, els(now) }]. els(true) = the state now, els(false) = after the key. */
function instantOf(name, k) {
  if (!INSTANT) return [];
  if (name === 'np' && k === 1) return [{ key: 'OK', tag: 'o', toggle: true, els: (now) => { const s = npState(), pl = now ? s.playing : !s.playing; return [ppFace(188, 448, 104, pl ? 'pause' : 'play', TA('zzplay'), s.ok !== false)]; } }];
  if (name === 'home' && k === 0) return [{ key: 'OK', tag: 'o', toggle: true, els: (now) => {
    const np = npState(), tv = tvNow(), tvHero = tv.on && (np.tv || !np.playing), y = 8 + (HERO_H - 104) / 2;
    if (HERO2()) { const h = heroState(np, tv), music = h.kind === 'music' && np.ok; return [ppFace(HERO_BTN.x, HERO_BTN.y, HERO_BTN.d, music && !now ? (np.playing ? 'play' : 'pause') : (h.btn?.[0] ?? "play"), h.btn[2], h.btn[3])]; }
    if (homeContext(tv, np) === 'evening') return [ppFace(360, y, 104, 'light', TA('zzh.relax'), ha.connected)];
    const live = tvHero ? tv.playing : np.playing, show = now || tvHero ? live : !live; // the TV hero's OK opens its remote: no change
    return [ppFace(360, y, 104, show ? 'pause' : 'play', TA('zzh.play'), tvHero || np.ok)];
  } }];
  if (name === 'home' && k >= HL.sceneStop0 && k < HL.sceneStop0 + HOME_SCENES.length) {
    const i = k - HL.sceneStop0;
    return [{ key: 'OK', tag: 's', els: (now) => HOME_SCENES.map((r, j) => mark(r.x + r.w / 2, SCENE_MARK_Y, now ? sceneOn(j) : j === i && (SCENES_ON ? !!homeSceneAt(i) : !!SCENES[i]))) }];
  }
  if (name === 'lights' && k < Math.min(LIGHTS.length, LIGHT_ROWS.length)) {
    const l = LIGHTS[k];
    return [['OK', 'o', true], ['LEFT', 'd', false], ['RIGHT', 'u', false]].map(([key, tag, toggle]) => ({ key, tag, toggle, els: (now) => lightOv(k, now ? lightPct(l) : lightNext(l, tag)) }));
  }
  if (name === 'lights' && SCENES_ON && k >= LIGHT_ROWS.length && k < LIGHT_ROWS.length + LIGHT_SCENES.length) {
    const i = k - LIGHT_ROWS.length;
    return [{ key: 'OK', tag: 's', els: (now) => LIGHT_SCENES.map((r, j) => mark(r.x + r.w / 2, r.y + r.h + 2, now ? !!SCENES[j] && SCENES[j].id === activeScene()?.id : j === i && !!SCENES[i])) }];
  }
  if (name === 'rooms' && k < ROOM_ROWS.length) return [{ key: 'OK', tag: 'o', toggle: true, els: (now) => roomOv(k, now) }];
  return [];
}
const ovId = (name, k, tag) => `zx${name}${k}${tag}`; // the overlay's variables: k.zx<name><k><tag>.<i|t|v>N (they sort before "tr2")
/** The actions a twin's key sends, so the server knows the remote is on that twin before its onLoad report. */
const INSTANT_ACTS = new Map(); // action id -> { name, k, tag }
// The parent copies (also `instant`). BACK on Library / Queue / Speakers goes to their usual parent on the remote at
// once (round 15c), and the server corrected it ~0.8 s later when they were opened from elsewhere (a visible jump home
// and back). Now each other parent opens its own full copy of the screen (`z<name>_<parent>`, every focus copy), whose
// BACK goes to that parent's row. The copies Clone the same live area, so they look the same and cost no content.
// A copy that does not match the way back the server keeps (a chain: Queue from a Library opened from Now playing,
// list and album back to Library) is put right by a quiet jump to the same stop of the right copy (viaFix).
const VIA = [{ name: 'lib', via: 'np', k: 4 }, { name: 'queue', via: 'lib', k: 6 }, { name: 'rooms', via: 'lib', k: 7 }].filter((v) => SCREENS[v.name] && SCREENS[v.via]);
const vidV = (name, k, via) => { const b = vid(name, k); return via ? b.replace(/^(z[a-z0-9]+)/i, `$1_${via}`) : b; };
/** Inside screen `name`, the ways into a screen that has a copy for it lead to that copy. */
const viaRw = (name, s) => (!INSTANT || s == null ? s : VIA.filter((v) => v.via === name).reduce((a, v) => a.replace(new RegExp(`ChangeScreen\\('z${v.name}'(?=[,)])`, 'g'), `ChangeScreen('z${v.name}_${name}'`), s));
/** Which copy of `name` the way back wants (from the stack): the parent's name, or null for the usual one. */
function viaWanted(name) {
  const st = S.stack, i = st.map((x) => x.name).lastIndexOf(name);
  const parent = i > 0 ? st[i - 1].name : null;
  return VIA.some((v) => v.name === name && v.via === parent) ? parent : null;
}
/** The remote reports a copy of a screen with parent copies: if the way back wants another copy, a quiet jump to the
 *  same stop of that one (the same live area, so nothing on the screen changes; only BACK's target does). */
function viaFix(name, k) {
  if (!VIA.some((v) => v.name === name) || !Number.isInteger(k) || S.backPush) return;
  const want = viaWanted(name), have = S.viaCur?.name === name ? S.viaCur.via : null;
  if (want === have) return;
  S.backPush = { id: vidV(name, k, want), at: Date.now(), dir: 0, ms: 2500, only: name, k, via: true };
  logger(`via: ${name}.${k} is the ${have ?? 'usual'} copy, the way back wants the ${want ?? 'usual'} one: quiet jump`);
}
/** Round 17, `instant`: the overlays' variables for the screen the remote is on (see instantOf), and the push back from
 *  a twin to its plain copy once the live area shows the same (one answer after the key, and the key let go). */
function instantSync(t, parts) {
  const d = SCREENS[S.cur];
  let waiting = false;
  if (!d?.stops) return false;
  for (let k = 0; k < d.stops.length; k++) for (const e of instantOf(S.cur, k)) {
    const now = !!S.ix && S.ix.name === S.cur && S.ix.k === k && S.ix.tag === e.tag;
    const id = ovId(S.cur, k, e.tag), r = syncVars(id, template(id, e.els(now).join('')).vars, t, {});
    parts.push(...r.out); if (r.waiting && now) waiting = true;
  }
  return waiting;
}
function instantBack(t) {
  const x = S.ix;
  if (!x || S.backPush) return null;
  if (S.cur !== x.name || t - x.at > 15_000) { S.ix = null; return null; }
  x.answers++;
  if (x.answers < 2 || t - x.at < 700 || t - S.lastUser < 700 || (x.pushedAt && t - x.pushedAt < 2500) || (x.tries ?? 0) >= 3) return null;
  x.pushedAt = t; x.tries = (x.tries ?? 0) + 1;
  return vidV(x.name, x.k, x.via);
}
// ── 21 Dec: the header's changing values in a live area ───────────────────────────────────────────────────────────
// A <header>'s [[k…]] text is resolved when the remote builds that copy of the screen (0x08117484), and every focus
// stop is a copy with a header of its own: Home's clock and date came up empty on each copy until the next value
// was sent (the blink of dc1f18c). In a live area there is one of them, built by a screenContent after the values
// it carries, and Cloned by every copy. Same places, fonts and colours as in the header.
const HD_H = 70, HD_VAR = /\[\[k/;
/** The changing part of screen d's header, with [[k…]] where its values go: a variable title, and the screen's own
 *  header elements when any of them holds a value. '' when the header is all static (it stays a <header>). */
function hdTemplate(d, c) {
  const extra = d.header ? d.header(c) : '';
  return (d.titleVar ? `<textView x="100" y="0" height="70" width="280" alignment="Center" font="${hf('normal')}" textColor="${A(d.alert ? c.amber : c.ink0)}" text="[[${d.titleVar}]]"/>` : '')
    + (HD_VAR.test(extra) ? extra : '');
}
/** The values a header shows, by name (they were the header's <element>s until 21 Dec). */
function hdValues(name) {
  const now = new Date(), np = npState(), it = S.item ? itemData.get(S.item)?.it : null, l = name === 'search' ? SR.line() : null;
  return {
    kclock: lf(now, { hour: '2-digit', minute: '2-digit', timeZone: TIMEZONE }),
    // (Phase 3: with several rooms Home's header names the room the remote is on instead of the date)
    kdate: HAS.rooms ? ROOM.name : lf(now, { weekday: 'long', day: 'numeric', month: 'short', timeZone: TIMEZONE }),
    kvol: !np.ok ? '' : np.muted ? 'MUTED' : `VOL ${np.vol}`,
    klt: KINDS.find(([k]) => k === S.listKind)?.[1] ?? 'Library',
    kit: ((t0) => t0.charAt(0).toUpperCase() + t0.slice(1))(it?.type ?? 'music'),
    kct: CAMERAS[S.cur === 'cam' ? S.cam : 0]?.name ?? 'Camera',
    ksq: name === 'search' ? (l ? `${l}_` : 'Search') : '',
    ksf: name === 'search' ? SR.filterName() : '',
    kfps: name === S.cur && liveOn() && fps() ? `${fps().toFixed(1)} fps` : ''
  };
}
/** Screen `name`'s header area as [id, screenContent], or null when its header has no values. */
function hdPart(name) {
  const tpl = hdTemplate(SCREENS[name], T());
  if (!tpl) return null;
  const v = hdValues(name), id = `z${name}_liveh`;
  return [id, `<screenContent id="${id}">${tpl.replace(/\[\[(k\w+)\]\]/g, (m, k) => esc(asc(v[k] ?? '')))}</screenContent>`];
}
/** The values of every built header area but the open screen's (whose area goes with its content). */
function hdSync(t, parts) {
  for (const name of Object.keys(SCREENS)) {
    if (name === S.cur) continue;
    const hp = hdPart(name);
    if (!hp) continue;
    const { tpl, vars } = template(hp[0], hp[1]);
    if (S.sent.get(hp[0])?.h === hash(tpl)) parts.push(...syncVars(hp[0], vars, t).out);
  }
}
/** An overlay drawn in content coordinates, moved down by dy (a screen whose header is a live area starts 70 px higher). */
const lower = (xml, dy) => (dy ? xml.replace(/(<\w+\b[^>]*?\sy=")(-?\d+)"/g, (m, a, y) => `${a}${+y + dy}"`) : xml);
/** Lock the theme and return every screen of ours for gui_xml. */
export function uiGuiXml({ keepTheme = false } = {}) {
  // 19 Dec: before HA is connected there is no sun reading, and theme() said night in daylight: keep the last theme then
  // 20 Dec: also on a reconnect (brain.js): the remote keeps the page it has, so the pictures keep matching it
  // 23 Dec: Settings > Theme (src/remoteprefs.js themeChoice): day or night fixed, auto as before
  const tc = themeChoice();
  if (!keepTheme && (ha.connected || tc !== 'auto')) { S.theme = tc === 'auto' ? theme().name : tc; try { writeAtomic(new URL('../data/brain/theme-last', import.meta.url), S.theme); } catch { /* read-only */ } }
  const c = T(), noFocus = uiOptions().has('nofocus'), out = [];
  INSTANT_ACTS.clear();
  for (const [name, d] of Object.entries(SCREENS)) {
    const stops = noFocus ? null : d.stops;
    const nav = stops ? neighbours(stops, d.edges) : null;
    // BACK (the key and the header arrow, always the same): back to where the remote came from. A screen that is only
    // ever opened from one place goes there by itself, at once; one that can be opened from several asks the server,
    // which keeps the way back (S.stack) and answers with a jump in the next poll, about half a second later.
    // backNote (round 8, the camera screens): the jump is on the remote, and a TriggerAction before it tells the server
    // at once, so it stops the camera pictures even if the parent's onLoad report is late or lost.
    // Round 15c, `native` (BACK felt dead: the server's jump waits for the next poll, up to a second, and on 15 Dec
    // 20:19 three served jumps in a row were not acted on by a remote busy with pictures): local first. The screens
    // that can be opened from several places go to their usual parent on the remote itself, at once, and tell the
    // server (zzbl.<screen>) with the same press; the server follows with a jump only when the real way back is
    // another screen or another row (uiAction). Now playing's BACK key is local too since 16 Dec (option A: always screen back;
    // the Apple TV's back stays on Home and the Apple TV screen).
    // Round 17, `instant`: a screen with parent copies (VIA) is built once more per copy, whose BACK goes to that parent.
    const sets = [null, ...(INSTANT && stops ? VIA.filter((v) => v.name === name && SCREENS[v.via]) : [])];
    for (const via of sets) {
      const localBack = via ? `${TA(`zzbl.${name}.${via.via}`)};${GO(vid(via.via, via.k), -1)}`
        : d.parent && d.backVia === 'server' && withNative() ? `${TA(`zzbl.${name}`)};${GO(vid(d.parent[0], noFocus ? SCREENS[d.parent[0]].start ?? 0 : d.parent[1]), -1)}` : null;
      const back = !d.parent ? null : localBack ? localBack : d.backVia === 'server' ? TA('zzback') : (d.backNote ? `${TA(`zzleave.${name}`)};` : '') + GO(vid(d.parent[0], noFocus ? SCREENS[d.parent[0]].start ?? 0 : d.parent[1]), -1);
      // 21 Dec: a header whose values change (hdTemplate) is no longer a <header>: its static parts (back, a fixed title)
      // are plain elements of the screen at the same places, and the changing parts are in a live area of their own
      // (z<name>_liveh, 480 x 70 at the top), which the other copies Clone like the content. The screen then starts
      // under the status bar instead of under a 70 px header (the firmware: content top = status bar + header height,
      // 0x08117f14), so the content areas, the focus frames and the twins' overlays sit 70 px lower in the screen: the
      // same place on the display.
      const hdT = d.bare ? null : hdTemplate(d, c), top = hdT ? HD_H : 0, extra = d.header ? d.header(c) : '';
      const headIn = (d.title && !d.titleVar ? `<textView x="100" y="0" height="70" width="280" alignment="Center" font="${hf('normal')}" textColor="${A(d.alert ? c.amber : c.ink0)}" text="${esc(asc(d.title))}"/>` : '')
        + (back ? `<button x="0" y="0" height="70" width="100" onClick="${esc(back)}" frameColor="#00000000" icoFont="smallsymbol" icoChar="#e034" icoColor="${A(c.ink0)}" activeIcoColor="${A(c.ink2)}" />` : '')
        + (hdT && HD_VAR.test(extra) ? '' : extra);
      // 23 Dec, `bare` (the docked screen): no header at all, no title and no back arrow; its one live area starts under
      // the status bar and runs to the foot (H + 70 high)
      const head = d.bare ? '' : hdT ? headIn : `<header height="70">${headIn}</header>`;
      const variants = stops ? stops.map((_, k) => k) : [null];
      // the start stop first: it holds the live area, which the Clones of the other variants need to exist already
      variants.sort((a, b) => (b === (d.start ?? 0)) - (a === (d.start ?? 0)));
      for (const k of variants) {
        // option word `fwfont`: holding HOME on Home opens the firmware-font test screen (src/fwfont.js)
        const keys = { HOME: { p: GO('zhome', name === 'home' ? 0 : -1), ...(name === 'home' && uiOptions().has('overtest') ? { lp: GO('zot', 1) } : name === 'home' && uiOptions().has('fwfont') ? { lp: GO('zfwfont', 1) } : {}) }, POWER: { r: TA('zzpower'), lp: `TriggerAction('zzpwlong');ShowPopup('${SMART_KEYS ? NIGHT_POPUP : 'PowerOffConfirm'}')` }, ...(back && !d.keys?.BACK ? { BACK: { p: back } } : {}), ...d.keys };
        // round 15b, `native` (gui_xml is another one with the word anyway): the keys that did nothing on the music
        // screens. MENU = the queue (on the queue: the speakers); CH+ / CH- on Library and Speakers = next / previous
        // track, as on Home and Now playing. Without the word the keys are exactly as before.
        if (withNative()) for (const [id, kk] of Object.entries(NATIVE_KEYS[name] ?? {})) keys[id] ??= kk;
        if (k != null) {
          const s = stops[k];
          for (const dir of ['up', 'down', 'left', 'right']) {
            const n = nav[k][dir];
            if (n) keys[dir.toUpperCase()] = n.to != null ? { p: GO(vidV(name, n.to, via?.via), 0) } : { p: n.cb, ...(n.repeat ? { lr: n.cb } : {}) };
          }
          keys.OK = s.long ? { r: s.ok, lp: s.long } : { p: s.ok };
        }
        // 23 Dec (the designer): the config's own keys of this screen (src/ui/keymap.js; Home only for now)
        if (KEYS[name]) applyKeyMap(name, KEYS[name], keys, { TA, GO });
        if (INSTANT) for (const [i, kk] of Object.entries(keys)) keys[i] = Object.fromEntries(Object.entries(kk).map(([f, v]) => [f, viaRw(name, v)]));
        const first = !via && (k == null || k === (d.start ?? 0));
        const id = vidV(name, k ?? 0, via?.via);
        const load = d.onLoad && !via ? d.onLoad : `zzon.${name}.${k ?? 0}${via ? `.v${via.via}` : ''}`;
        const slide = d.slide ? ` onSlideToLeft="${TA(`zz${d.slide}.pgn`)}" onSlideToRight="${TA(`zz${d.slide}.pgp`)}"` : '';
        // round 17, `instant`: this copy's keys lead into its twins (see instantOf)
        const twins = k != null ? instantOf(name, k) : [];
        const keysFor = (tw) => {
          const kk = Object.fromEntries(Object.entries(keys).map(([i, v]) => [i, { ...v }]));
          for (const e of twins) for (const f of ['p', 'r', 'lr']) {
            if (keys[e.key]?.[f] == null) continue;
            kk[e.key][f] = tw !== e ? `${keys[e.key][f]};${GO(`${id}_x${e.tag}`, 0)}` : e.toggle ? `${keys[e.key][f]};${GO(id, 0)}` : keys[e.key][f];
          }
          return kk;
        };
        for (const e of twins) for (const f of ['p', 'r']) for (const m of (keys[e.key]?.[f] ?? '').matchAll(/TriggerAction\('([^']+)'\)/g)) INSTANT_ACTS.set(m[1], { name, k, tag: e.tag, toggle: !!e.toggle });
        // the live area(s): the real ones in the first variant, Clones of them in the others. A long screen is split in
        // two areas (def.split), so a change in one half only resends that half.
        // 23 Dec trial (option word `live0`, docs/FIRMWARE-V19.md section 6): the camera screens' live areas on layer 0, drawn
        // only when they change (the top layer is cleared and redrawn every frame), against the whole-screen wobble
        const areas = (real) => [...(hdT ? [['h', -HD_H, HD_H]] : []), ...(d.bare ? [['', 0, H + HD_H]] : d.split ? [['', 0, d.split], ['2', d.split, H - d.split]] : [['', 0, H]])].map(([suffix, ay, ah]) => real ? `<screen id="z${name}_live${suffix}" type="Custom" x="0" y="${ay + top}" width="${W}" height="${ah}" layer="${uiOptions().has('live0') && LIVE_SCREENS.has(name) ? 0 : 1}"></screen>` : `<screen type="Clone" x="0" y="${ay + top}" width="${W}" height="${ah}" source="z${name}_live${suffix}"></screen>`).join('');
        // focus frame: four 3 px bars in the gutter around the stop, 3 px clear of it (progress bars: drawn, never touched).
        // Item 4 (21 Dec): progressBarColor only. The draw (0x0812886C) fills the box in backgroundColor, outlines it in
        // frameColor (inside the box, 0x08120C36), then fills value% of the width in progressBarColor; every fill is a
        // plain write (0x081207F8), so at value 100 the last fill covers every pixel of the first two.
        const roundFocus = uiOptions().has('roundfocus') && fwRunning() >= 4;
        const frame = (col) => {
          const s = stops[k], x0 = Math.max(0, Math.round(s.x) - 6), y0 = Math.max(0, Math.round(s.y) - 6), x1 = Math.min(W, Math.round(s.x + s.w) + 6), y1 = Math.min(H, Math.round(s.y + s.h) + 6);
          const pb = (bx, by, bw, bh) => `<progressBar progressBarColor="${A(col)}" x="${bx}" y="${by + top}" height="${bh}" width="${bw}" value="100"/>`;
          // 24 Dec trial (option word roundfocus, the owner: "give the white selection box rounded corners"). First try was
          // nested see-through buttons with 1 px rounded frames: the firmware antialiases them and the rings never merged
          // (grey, not solid). Now the same solid bars as the square frame: the straight sides shortened by the radius, and
          // each corner a stack of short bars, one per pixel row, following a 3 px thick quarter ring (rows with the same
          // span merged). Solid colour, no blending, and nothing that takes a touch.
          if (roundFocus) {
            // R 22: the frame is 6 px outside the card, so it follows a card of radius 14 to 18 at an even distance (12 left a
            // wider gap at the banner's rounder corners, the owner 24 Dec); small places get a smaller one
            const w = x1 - x0, h = y1 - y0, R = Math.min(22, Math.floor(Math.min(w, h) / 2) - 1), T = 3, rows = [];
            for (let dy = 0; dy < R; dy++) {
              const yc = R - dy - 0.5, xo = Math.round(R - Math.sqrt(Math.max(0, R * R - yc * yc)));
              const xi = dy < T ? R : Math.round(R - Math.sqrt(Math.max(0, (R - T) * (R - T) - yc * yc)));
              const last = rows[rows.length - 1];
              if (last && last.xo === xo && last.xi === xi) last.n++; else rows.push({ dy, n: 1, xo, xi: Math.max(xi, xo + 1) });
            }
            let out = pb(x0 + R, y0, w - 2 * R, T) + pb(x0 + R, y1 - T, w - 2 * R, T) + pb(x0, y0 + R, T, h - 2 * R) + pb(x1 - T, y0 + R, T, h - 2 * R);
            for (const r of rows) {
              const bw = r.xi - r.xo;
              out += pb(x0 + r.xo, y0 + r.dy, bw, r.n) + pb(x1 - r.xi, y0 + r.dy, bw, r.n) + pb(x0 + r.xo, y1 - r.dy - r.n, bw, r.n) + pb(x1 - r.xi, y1 - r.dy - r.n, bw, r.n);
            }
            return out;
          }
          return pb(x0, y0, x1 - x0, 3) + pb(x0, y1 - 3, x1 - x0, 3) + pb(x0, y0 + 3, 3, y1 - y0 - 6) + pb(x1 - 3, y0 + 3, 3, y1 - y0 - 6);
        };
        const kx = (kk) => Object.entries(VOLBAR ? volbarKeys(kk) : kk).map(([i, v]) => keyXml(i, v)).join('\n');
        out.push(`<screen type="Custom" id="${id}" onLoad="${TA(load)}"${slide}>\n${kx(twins.length ? keysFor(null) : keys)}\n${head}${areas(first)}${k != null ? frame(c.ink0) : ''}</screen>\n`);
        // the twins: the same copy, its overlay after the Clone, the frame in amber
        for (const e of twins) {
          out.push(`<screen type="Custom" id="${id}_x${e.tag}" onLoad="${TA(`${load}.x${e.tag}`)}"${slide}>\n${kx(keysFor(e))}\n${head}${areas(false)}${lower(template(ovId(name, k, e.tag), e.els(false).join('')).tpl, top)}${frame(c.amber)}</screen>\n`);
        }
      }
    }
  }
  return out.join('');
}
/** Round 16, `smartkeys`: POWER held asks this instead of the remote's own power-off question. Built as the brain's
 *  PowerOffConfirm is (a full-screen popupStyle, locked, touch buttons, HidePopup to close), in our faces: Night
 *  (the house scene: music paused, TV off, downstairs lights off), Turn off remote (the stock PowerOff(0), so the
 *  remote can still be switched off) and Cancel. Touch only, like the stock one.
 *  23 Dec (the owner: Dashboard and Art mode instead of Night): the buttons above Turn off the remote and Cancel are
 *  config power_menu (1 to 3; config.js POWER_MENU); left out, Night as before, drawn the same to the byte. */
const NIGHT_POPUP = 'zNight';
/** Our popupStyles for gui_xml (brain.js puts them right after the brain's own, as its file orders them). Call after
 *  uiGuiXml (the theme is locked there). */
export const uiPopups = () => (SMART_KEYS ? nightPopup(T()) : '') + (VOLBAR ? volPopup(T()) : '');
// ── round 17, `volbar`: the volume popup ───────────────────────────────
// VOL+ / VOL- / MUTE show it on the remote itself (ShowPopup, the same press), so it is up at once; the server keeps its
// three variables current (kvbn the target's name, kvbv the number, kvbp the bar) in every answer and sends HidePopup()
// two seconds after the last volume key. The target follows the smartkeys rule (volTarget), else the living room (the
// TV's sound is the living room Sonos too: "TV" while the TV is on). Native only: no picture.
// Two firmware facts (decompile, 17 Dec): while a popup is up ChangeScreen does nothing (0x0811f81c returns at once) and
// touches go to the popup; keys still work. So every key that changes screen first hides it (volbarKeys), the server
// hides it before a jump of its own, and the whole popup is one button that hides it when touched.
const VOL_POPUP = 'zVol';
function volPopup(c) {
  // 17 Dec redesign (the owner: "make this look nicer"): a dark card with a thin edge, the speaker's name and its state on
  // one line, the number large on the left, and a clear track with the quieter/louder glyphs at its ends
  const bg = mix(c.bg, '#000000', 0.35), edge = mix(c.ink0, bg, 0.82), trough = mix(c.ink0, bg, 0.84), W = 440, H = 200;
  const tv = (x, y, w, h, font, col, text, al = 'Left') => `<textView x="${x}" y="${y}" height="${h}" width="${w}" alignment="${al}" font="${font}" backgroundColor="${A(bg)}" textColor="${A(col)}" text="${text}"/>`;
  return `<popupStyle id="${VOL_POPUP}" x="20" y="300" height="${H}" width="${W}" backgroundColor="${A(edge)}" edgeRadius="24">`
    + `<button x="0" y="0" height="${H}" width="${W}" onClick="HidePopup()" backgroundColor="${A(edge)}" activeBackgroundColor="${A(edge)}" edgeRadius="24"/>`
    + `<button x="2" y="2" height="${H - 4}" width="${W - 4}" onClick="HidePopup()" backgroundColor="${A(bg)}" activeBackgroundColor="${A(bg)}" edgeRadius="22"/>`
    + `<button x="24" y="22" height="28" width="28" icoChar="#${fwGlyph('speaker')}" font="ico28" textColor="${A(c.amber)}" activeTextColor="${A(c.amber)}" backgroundColor="${A(bg)}" activeBackgroundColor="${A(bg)}"/>`
    + tv(62, 24, 230, 26, 'geist18', c.ink0, '[[kvbn]]')
    + tv(296, 26, 120, 22, 'geist15', c.ink2, '[[kvbs]]', 'Right')
    + tv(24, 62, 392, 72, 'xlargelight', c.ink0, '[[kvbv]]', 'Center')
    + `<button x="20" y="140" height="36" width="36" icoChar="#${fwGlyph('vol-')}" font="ico28" textColor="${A(c.ink2)}" activeTextColor="${A(c.ink2)}" backgroundColor="${A(bg)}" activeBackgroundColor="${A(bg)}"/>`
    + `<progressBar progressBarColor="${A(c.amber)}" backgroundColor="${A(trough)}" frameColor="${A(trough)}" x="66" y="152" height="12" width="308" value="[[kvbp]]"/>`
    + `<button x="384" y="140" height="36" width="36" icoChar="#${fwGlyph('vol+')}" font="ico28" textColor="${A(c.ink2)}" activeTextColor="${A(c.ink2)}" backgroundColor="${A(bg)}" activeBackgroundColor="${A(bg)}"/>`
    + '</popupStyle>\n';
}
/** The keys of one screen copy with `volbar`: VOL and MUTE also show the popup, every key that changes screen hides it first. */
function volbarKeys(keys) {
  return Object.fromEntries(Object.entries(keys).map(([id, kk]) => [id, Object.fromEntries(Object.entries(kk).map(([f, v]) => {
    if (v == null) return [f, v];
    if (['VOLUP', 'VOLDOWN', 'MUTE'].includes(id)) return [f, (f === 'p' || f === 'r') ? `${v};ShowPopup('${VOL_POPUP}')` : v];
    return [f, /ChangeScreen\(|ShowPopup\(/.test(v) ? `HidePopup();${v}` : v]; // POWER held: its question must not be refused
  }))]));
}
const VB = { at: 0, hidden: true };
/** The volume popup's values: [name, number, bar, line under]. */
function volNow() {
  const p = SMART_KEYS ? volTarget() : null;
  if (p) { const v = Math.round(p.volume_level ?? 0); return [p.display_name ?? p.name ?? 'Speaker', p.volume_muted ? 'MUTE' : String(v), p.volume_muted ? 0 : v, 'Playing on its own']; }
  const np = npState();
  if (!np.ok) return [ROOM.name, '--', 0, 'Music is offline'];
  return [tvNow().on ? 'TV' : np.name || ROOM.name, np.muted ? 'MUTE' : String(np.vol), np.muted ? 0 : np.vol, tvNow().on ? `${ROOM.name} speaker` : np.playing ? 'Playing' : 'Paused'];
}
function nightPopup(c) {
  const btn = (y, h, glyph, label, click, { fg = c.ink0, bg = c.surface2, tfg = c.ink0, font = 'geist22' } = {}) => gb(60, y, 360, h, glyph, click, { fg, afg: fg, bg, abg: mix(bg, '#000000', 0.15), r: 18, text: label, tfont: font, tfg, vp: 8 });
  const close = (y1, y2, h) => btn(y1, h, 'x', 'Turn off the remote', 'PowerOff(0)', { font: 'geist18' }) + btn(y2, h, 'back', 'Cancel', 'HidePopup()', { font: 'geist18' });
  const open = `<popupStyle id="${NIGHT_POPUP}" x="0" y="0" height="800" width="480" backgroundColor="${A(c.bg)}" locked="true">`;
  if (POWER_MENU.length === 1 && POWER_MENU[0].night) {
    return open
      + `<textView x="40" y="90" height="40" width="400" alignment="Center" font="brico28" textColor="${A(c.ink0)}" text="Good night?"/>`
      + `<textView x="40" y="134" height="24" width="400" alignment="Center" font="geist15" textColor="${A(c.ink1)}" text="${esc(asc(`Music paused, TV off, ${ROOM.lightsGroup} lights off`))}"/>`
      + btn(200, 132, 'power', 'Night', `${TA('zzpw.night')};HidePopup()`, { fg: c.amberInk, bg: c.amber, tfg: c.amberInk })
      + close(372, 516, 104) + '</popupStyle>\n';
  }
  // the owner's own buttons (power_menu), each the amber button Night was (the choices; Turn off the remote and Cancel
  // stay on surface2, the way out). One sits where Night did; two or three share the space above the two that always
  // stay. Heights keep every label clear of the dots (y 780). (A tint of amber went grey on the day page's navy.)
  const L = { 1: { top: 200, h: 132, gap: 0, close: [372, 516, 104] }, 2: { top: 186, h: 120, gap: 14, close: [474, 584, 96] }, 3: { top: 176, h: 100, gap: 12, close: [532, 632, 88] } }[POWER_MENU.length];
  return open
    + `<textView x="40" y="${L.top - 84}" height="40" width="400" alignment="Center" font="brico28" textColor="${A(c.ink0)}" text="Switch off?"/>`
    + POWER_MENU.map((b, i) => btn(L.top + i * (L.h + L.gap), L.h, b.icon ?? 'power', b.label, `${TA(`zzpw.b.${i}`)};HidePopup()`,
      { fg: c.amberInk, bg: c.amber, tfg: c.amberInk })).join('')
    + close(...L.close) + '</popupStyle>\n';
}
export const uiTheme = () => T();

// ── guidata: variables, the visible screen's content, the poke ────────
const hash = (s) => createHash('sha1').update(s).digest('hex').slice(0, 12);
export const splitOf = (name) => SCREENS[name].split ?? 0;
/** The screen's live area(s) as [id, xml]. */
function liveParts(name) {
  const r = SCREENS[name].live();
  const wrap = (id, els) => [id, `<screenContent id="${id}">${onCards(els.join(''))}</screenContent>`];
  // the header's area first: small, so it always fits the answer that carries the screen's first layout
  const hd = hdPart(name);
  return [...(hd ? [hd] : []), ...(Array.isArray(r) ? [wrap(`z${name}_live`, r)] : [wrap(`z${name}_live`, r.top), wrap(`z${name}_live2`, r.bottom)])];
}
/** 16 Dec (photo IMG_2588, v3 firmware): a textView on a card showed as a dark box, because a text's own box is filled
 *  (the brain's own textViews all carry a backgroundColor). So with `overtext` every text that lies wholly on a native
 *  button with a background gets that button's colour as its backgroundColor (the innermost such button). */
function onCards(xml) {
  if (!overText()) return xml;
  const num = (t, k) => Number(new RegExp(` ${k}="(-?[\\d.]+)"`).exec(t)?.[1]), cards = [];
  return xml.replace(/<(button|textView) [^>]*>/g, (t, kind) => {
    const r = { x: num(t, 'x'), y: num(t, 'y'), w: num(t, 'width'), h: num(t, 'height') };
    if (kind === 'button') { const bg = / backgroundColor="([^"]+)"/.exec(t)?.[1]; if (bg && !/ image=/.test(t)) cards.push({ ...r, bg }); return t; }
    if (/ backgroundColor=/.test(t)) return t;
    let on = null;
    for (const c of cards) if (r.x >= c.x && r.y >= c.y && r.x + r.w <= c.x + c.w && r.y + r.h <= c.y + c.h) on = c;
    return on ? t.replace('<textView ', `<textView backgroundColor="${on.bg}" `) : t; // in front: the text stays the tag's last attribute (template())
  });
}
/** gui_xml was fetched: the remote starts on Home with empty live areas. */
// 21 Dec: what the remote holds (S.has, S.warm) is kept over a gui_xml fetch: the remote keeps its pictures then (a
// third review found 69 % of the warm-up's offers and 45 % of predict's never fetched, as the remote had them). The
// sleep check's test picture checks it (S.wake below) instead of taking the remote to be empty.
export function uiReset(why = 'reload') { S.flying.clear(); S.wu = null; S.wuWhy = why; S.wake = S.has.size ? { at: Date.now(), gap: 0, re: 0, held: S.has.size, said: false, probeAt: 0, why } : null; S.off = []; S.stack = [{ name: 'home', k: 0 }]; S.backPush = null; S.back = null; S.backFix = null; S.pics.clear(); S.manual = null; S.sent.clear(); S.vars.clear(); S.offered.clear(); S.nearAt.clear(); S.nearPend = false; S.entering = false; S.cur = 'home'; S.lastUser = Date.now(); S.dockPushes = 0; }

// ── in-place updates ──────────────────────────────────────────────────
// A <screenContent> empties its screen and builds it again, which shows as a blank flash, and every picture loads
// FIRMWARE BUG (found 2026-12-13, it crashed the remote on Settings > Reload): on a reload the remote clears every
// variable that is not "[[tr2…" (Scope::Clear @0x0811a5ec) by erasing from a sorted list while walking it, and steps
// past the end when the LAST entry is one it erases ("FATAL ERROR: erase 120"). The list is sorted by name, so EVERY
// variable name of ours must sort before "tr2": they all start with "k". Never a name starting with t..z.
// anew. So an area's content is sent as a template: each card picture, text and bar value is a [[variable]], and only
// the variables are sent while the layout stays the same. The firmware reads an image's URL through the variable
// scope on every draw (Image @ 0x08124ef8), and <element type="image"> asks its image cache to fetch a URL
// (0x0811f242 -> GetImageContent). So a new picture is first fetched ("preload"), and its variable is switched only
// once the remote has downloaded it: the old picture stays up until the new one is there.
function template(id, xml) {
  const vars = [];
  let n = 0;
  const tpl = xml
    .replace(/ image="(neeo\/c\/[0-9a-f]{16})"/g, (m, u) => { const k = `k.${id}.i${n++}`; vars.push([k, u, 'i']); return ` image="[[${k}]]"`; })
    .replace(/(<textView [^>]*? text=")([^"]*)("\/>)/g, (m, a, v, b) => { const k = `k.${id}.t${n++}`; vars.push([k, v, 't']); return `${a}[[${k}]]${b}`; })
    .replace(/(<progressBar [^>]*? value=")(\d+)("\/>)/g, (m, a, v, b) => { const k = `k.${id}.v${n++}`; vars.push([k, v, 't']); return `${a}[[${k}]]${b}`; })
    // 21 Dec: which of play / pause shows (discBtn)
    .replace(/<button hidden="([01])"/g, (m, v) => { const k = `k.${id}.h${n++}`; vars.push([k, v, 't']); return `<button hidden="[[${k}]]"`; });
  return { tpl, vars };
}
/** Build every screen's content now, so its cards are rendered before the remote asks (brain.js calls this every
 *  20 s while the remote is about). Not the single-camera screens: they would fetch a snapshot each time. */
export function uiWarm() {
  // 21 Dec: their cards wait behind any the remote needs sooner (cards.js withPriority)
  withPriority(2, () => { for (const name of Object.keys(SCENES_WARM())) { try { liveParts(name); } catch { /* shown when the screen is opened */ } } });
}
const SCENES_WARM = () => Object.fromEntries(Object.entries(SCREENS).filter(([n]) => !['cam', 'door'].includes(n) && (n !== 'cams' || S.cur === 'cams')));
// Screens one press away: their pictures are fetched by the remote ahead of time (a few per poll, while it is idle),
// so that opening them shows them at once. The remote's image cache is shared by all screens and drops unused
// pictures by itself when it needs room (ContentManager::MakeSpace).
const NEAR = Object.fromEntries(Object.entries({ home: ['np', 'atv', 'lights', 'lib'], np: ['queue', 'rooms', 'lib'], atv: ['apps'], lib: ['list', 'queue', 'rooms'], list: ['item'], lights: [], cams: [], queue: [], rooms: [], item: ['np'], apps: [], house: [] })
  .filter(([n]) => SCREENS[n]).map(([n, l]) => [n, l.filter((x) => SCREENS[x])])); // (Phase 3: only the screens the house has)
/** The remote has asked for a card. */
export function uiFetchStart(url) {
  const now = Date.now();
  heavy(now, false);
  for (const st of S.vars.values()) if (st.pend?.url === url) st.pend.started = now;
  // round 11: what the remote is fetching, and whether it asks again for a picture it had
  if (S.has.has(url)) refetched(url, now);
  S.flying.set(url, now);
  if (S.flying.size > 40) for (const [u, at] of S.flying) if (now - at > 10_000) S.flying.delete(u); // a request that was never answered
  const w = S.wu;
  if (w && !w.done) { const c = w.curs?.find((x) => x.url === url); if (c) c.started = now; else if (w.lastLayout && now - w.lastLayout.at < 5000 && w.lastLayout.urls.has(url)) w.self++; }
}
/** The remote has a card (brain.js tells us, with how long the answer took to go out). */
export function uiFetched(url, ms = 0) {
  const now = Date.now();
  // Round 9: the same picture fetched again and again means the remote cannot keep it (2026-12-14 18:45: seven list
  // rows of the sixteen-slot 300 000 B class, each fetched every second for 20 s). Said once a minute in the log.
  const lp = S.loop.get(url) ?? { n: 0, at: now };
  if (now - lp.at > 10_000) { lp.n = 0; lp.at = now; }
  lp.n++; S.loop.set(url, lp);
  if (S.loop.size > 400) for (const [k, v] of S.loop) if (now - v.at > 60_000) S.loop.delete(k);
  if (lp.n === 4 && now - S.loopSaid > 60_000) { S.loopSaid = now; const sp = cardSpec(url.split('/').pop()); logger(`REFETCH LOOP on ${S.cur}: ${url} (${sp ? `${sp.w}x${sp.h}, ${specBytes(sp)} B decoded` : '?'}) fetched 4 times in 10 s: the remote cannot keep this picture`); }
  S.warm.set(url, now);
  S.flying.delete(url); S.fetchEnd = now; hasNote(url, now);
  const wc = S.wu?.curs?.find((x) => x.url === url); if (wc) wc.got = now;
  if (lp.n === 4 && S.wu && !S.wu.done) { S.wu.done = true; S.wu.curs = []; logger('warmup stopped: a picture is being fetched in a loop (see REFETCH LOOP)'); }
  if (S.warm.size > 600) for (const [k, t] of S.warm) { if (now - t > 600_000) S.warm.delete(k); }
  S.lastGot = now;
  for (const p of S.pics.values()) if (p.url === url) S.stillMs = ms; // how long the last camera picture took to arrive
  for (const st of S.vars.values()) if (st.pend?.url === url) { st.pend.got = now; S.live.got.push({ at: now, ms, wait: now - st.pend.at }); }
  if (S.live.got.length > 12) S.live.got.splice(0, S.live.got.length - 12);
}
/** A live frame went up. Keeps the times for the fps figure, and on the first frames tries full detail against half
 *  detail (five frames each): half is kept only if it is a quarter faster. The choice holds for ten minutes. */
function liveFlip(t) {
  const L = S.live;
  if (L.flips.length && t - L.flips[L.flips.length - 1] > 4000) { L.flips = []; if (L.trial) L.trial.flips = []; }
  L.flips.push(t); if (L.flips.length > 6) L.flips.shift();
  if (L.choice && t - L.choice.at < 600_000) return;
  const tr = (L.trial ??= { sc: 1, flips: [], res: {} });
  L.sc = tr.sc;
  tr.flips.push(t);
  if (tr.flips.length < 6) return;
  tr.res[tr.sc] = (tr.flips[5] - tr.flips[0]) / 5;
  if (tr.sc === 1) { tr.sc = 2; tr.flips = []; L.sc = 2; return; }
  L.sc = tr.res[2] < tr.res[1] * 0.75 ? 2 : 1;
  L.choice = { at: t, sc: L.sc };
  L.trial = null;
  const f = (ms) => (1000 / ms).toFixed(2);
  logger(`live camera: full detail ${f(tr.res[1])} fps, half detail ${f(tr.res[2])} fps -> ${L.sc === 1 ? 'full' : 'half'} detail for 10 min; last downloads ${L.got.slice(-6).map((g) => `${g.wait}ms`).join(' ')}`);
}
const LIVE_SCREENS = new Set(['cam', 'door']);
// round 8: off unless `livecam` is in ui-options (stills instead, see "camera stills")
const liveOn = () => LIVE_SCREENS.has(S.cur) && uiOptions().has('livecam') && !uiOptions().has('nolive') && Date.now() - S.lastUser < 120_000;
/** The camera picture's source for the cam/door screens: a new frame each time the last one has arrived, else every 3 s. */
const camFrame = (entity) => (liveOn() ? { u: `cam:${entity}|f${S.live.seq}`, ...(S.live.sc > 1 || S.live.flips.length < 1 ? { sc: Math.max(2, S.live.sc) } : {}) } : { u: `cam:${entity}|${camBucket(3000)}` });
/** Our own time for the name band of that picture: when the frame was asked for (a fixed value per frame, so the card
 *  keeps one URL until the next frame). */
const camTime = () => (liveOn() ? clock(S.live.at || camBucket(3000) * 3000, true) : clock(camBucket(3000) * 3000, true));
const fps = () => { const f = S.live.flips; return f.length > 1 && Date.now() - f[f.length - 1] < 4000 ? (f.length - 1) * 1000 / (f[f.length - 1] - f[0]) : 0; };
export const uiCurrent = () => S.cur;
/** When the remote was last woken from the docked screen (ms), or 0. */
export const uiDockWokeAt = () => S.dockWokeAt ?? 0;

/** One area's variables against what the remote has: the <element>s to send, and whether a picture is on its way.
 *   - fresh: the layout goes out in this answer, so everything is set at once.
 *   - text and bar values are simply set when they change (and again every 30 s on the screen that is open).
 *   - a picture is first fetched by the remote ("preload", kp.<var>) and its variable switched once it has arrived, so
 *     the old picture stays up meanwhile; at once when the remote has it already (S.warm).
 *   - direct (round 9): the remote has just opened this screen. Its layout is still on the remote from the last visit,
 *     so nothing is rebuilt; what changed since is set at once, pictures too (a place shows its placeholder until its
 *     picture is there, exactly as after a rebuild). The same for one picture marked `now` (DIRECT).
 *   - budget (round 9, a screen the remote is NOT on, see nearSync): at most budget.max new preloads an answer.
 *   21 Dec: a value is sent when it changes, no longer again every 30 s (Home's 23 values were ~1.1 kB every 30 s). A
 *   lost answer clears what we think the remote has (uiLost), so its values go again. */
function syncVars(id, vars, t, { fresh = false, direct = false, live = false, budget = null } = {}) {
  const out = [];
  let waiting = false;
  for (const [k, v, kind] of vars) {
    let st = S.vars.get(k);
    if (!st) S.vars.set(k, (st = { v: null, at: 0, pend: null }));
    if (fresh || kind === 't') {
      // with a new layout everything is set at once; text and bar values are simply set when they change
      if (fresh) st.pend = null;
      if (fresh || st.v !== v) { st.v = v; st.at = t; out.push(`<element key="${k}">${v}</element>`); } // 21 Dec: on change only (was: again every 30 s)
      continue;
    }
    if (direct || (v !== st.v && DIRECT.has(v))) {
      st.pend = null;
      if (st.v !== v) { st.v = v; st.at = t; out.push(`<element key="${k}">${v}</element>`); }
      continue;
    }
    let flipped = false;
    if (st.pend && (st.pend.got || (!st.pend.started && t - st.pend.at > NEVER_ASKED_MS) || t - st.pend.at > 5000)) {
      // the preloaded picture has arrived (or the remote never asked for it: it has it already): show it
      st.v = st.pend.url; st.at = t; st.pend = null; flipped = true;
      out.push(`<element key="${k}">${st.v}</element>`);
      if (live && k === `${id}.i0`) liveFlip(t);
    }
    if (!st.pend && v !== st.v) {
      if (!flipped && (S.has.has(v) || t - (S.warm.get(v) ?? 0) < 600_000)) { st.v = v; st.at = t; out.push(`<element key="${k}">${v}</element>`); } // the remote has it already
      else if (budget && budget.n >= budget.max) continue; // a screen one press away: the next answer
      else { if (budget) budget.n++; st.pend = { url: v, at: t, got: 0, started: 0 }; waiting = true; out.push(`<element key="kp.${k}" type="image">${v}</element>`); }
    } else if (st.pend) waiting = true;
  }
  return { out, waiting };
}
const urlIn = (xml) => (xml ? / image="(neeo\/c\/[0-9a-f]{16})"/.exec(xml)?.[1] ?? null : null);
/** May this picture be sent ahead of need? Not one the remote has or was offered in the last ten minutes. */
const offer = (u, t) => { if (!u || S.has.has(u) || t - (S.warm.get(u) ?? 0) < 600_000 || t - (S.offered.get(u) ?? 0) < 600_000) return false; S.offered.set(u, t); if (S.offered.size > 600) pruneOffered(t); return true; };
// 21 Dec (reliability review): S.offered was emptied only by a reload, and a remote can go weeks without one; an entry
// older than 10 minutes no longer holds anything back, so those go once there are many
function pruneOffered(t) { for (const [u, at] of S.offered) if (t - at >= 600_000) S.offered.delete(u); }
/** The pictures the next press of PLAY/PAUSE or NEXT will show, most wanted first (three go out an answer):
 *  the other face of the amber circle; on Home the hero card in the other play state, and for the next queue item the
 *  hero card and the Music tile ("N up next"); Now playing's cover of the next item (sharp: the radio is idle now).
 *  With them on the remote, the key's result is complete in the first answer after it: nothing left to fetch. */
// Home's Music tile (without `native`), when Home has one as a tile
const MUSIC_TILE = HL.row('music')?.wide ? null : HL.row('music');
function aheadPics() {
  // 24 Dec: the Heating cards' dials one step up and down (src/ui/heating.js)
  if (S.cur === 'heat') return HEAT.ahead().map(urlIn).filter(Boolean);
  // 23 Dec: the docked screen's clock one minute on (src/ui/docked.js)
  if (S.cur === 'dock') return (DOCKED?.ahead() ?? []).map(urlIn).filter(Boolean);
  // Home's music cards only while music is Home's hero (not the TV)
  const nx = npNext(), np = npState(), c = T(), home = S.cur === 'home' && !tvNow().on;
  if (!np.ok || np.tv || !['np', 'home', 'queue'].includes(S.cur)) return [];
  const out = [urlIn(roundBtn(0, 0, 104, np.playing ? 'play' : 'pause', TA('zzplay'), true, true))];
  // (round 15, `native`: Home has no hero card and no tile picture; the one picture a skip needs there is the next cover)
  if (home && np.title && !withNative()) out.push(urlIn(musicHero({ ...np, playing: !np.playing })), urlIn(MUSIC_TILE && tileBtn(MUSIC_TILE, musicTile({ ...np, playing: !np.playing }, upNextNow(), c), c)));
  if (nx) {
    const s = { ...np, ...nx, tv: false };
    if (home && withNative()) out.push(urlIn(heroArt(s.art, 'music', {}, 'znp')));
    else if (home) out.push(urlIn(musicHero(s)), urlIn(MUSIC_TILE && tileBtn(MUSIC_TILE, musicTile(s, Math.max(0, upNextNow() - 1), c), c)));
    out.push(urlIn(npArtBtn(s, 0)));
  }
  return out.filter(Boolean);
}
/** Round 9: work ahead of the next key. Appends to `parts`; true when the remote should come back soon.
 *  Words in ui-options. On by default (mechanisms in daily use: variables, picture preloads), with a way out:
 *    `noahead`  the pictures of the next track are not sent ahead;
 *    `nonear`   the neighbouring screens the remote has already built are not kept current.
 *  Off by default (not proven on the device):
 *    `prefetch` a neighbouring screen the remote has NOT built yet gets its cards fetched ahead (only pictures that
 *               decode into the 139 000 B slots or smaller, three an answer). It only helps a first visit after a
 *               reload, and it fills the remote's image slots with pictures that may never be shown;
 *    `prebuild` such a screen gets its layout ahead too (a layout for a screen the remote is not on has never been
 *               tried). */
/** 21 Dec: the values (and up to budget.max pictures, preloaded) of one screen whose layout the remote already has,
 *  so it is current when it opens. For the pick-up's target (in the jump's own answer) and, docked, ahead of a
 *  pick-up. Returns true when a picture is on its way. */
function syncBuilt(name, t, parts, budget, max = 3000) { return withPriority(1, () => syncBuiltNow(name, t, parts, budget, max)); }
function syncBuiltNow(name, t, parts, budget, max) {
  let waiting = false, size = 0;
  for (const [id, xml] of liveParts(name)) {
    const { tpl, vars } = template(id, xml);
    if (S.sent.get(id)?.h !== hash(tpl) || size > max) continue; // not built there (or changed since): its visit builds it
    const r = syncVars(id, vars, t, { budget });
    size += r.out.join('').length; parts.push(...r.out);
    if (r.waiting) waiting = true;
  }
  return waiting;
}
/** Q5 (21 Dec): what differs between an area's last layout and its new one, in one short line: the first element
 *  that is not the same (its tag and id or position) and the two versions of it, cut short. */
function areaDiff(a, b) {
  const els = (x) => x.match(/<[^>]+>/g) ?? [];
  const ea = els(a), eb = els(b);
  let i = 0; while (i < ea.length && i < eb.length && ea[i] === eb[i]) i++;
  if (i === ea.length && i === eb.length) return 'same elements';
  const cut = (x) => (x == null ? '(none)' : x.length > 160 ? `${x.slice(0, 157)}...` : x);
  const name = (x) => (x ? `${/^<(\/?\w+)/.exec(x)?.[1] ?? '?'}${/\sid="([^"]*)"/.exec(x)?.[1] ? `#${/\sid="([^"]*)"/.exec(x)[1]}` : ''}` : '-');
  // the attributes that differ, when the same kind of element changed
  let attrs = '';
  if (ea[i] && eb[i] && name(ea[i]) === name(eb[i])) {
    const at = (x) => new Map([...x.matchAll(/\s([\w-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
    const ma = at(ea[i]), mb = at(eb[i]);
    attrs = ` [${[...new Set([...ma.keys(), ...mb.keys()])].filter((k) => ma.get(k) !== mb.get(k)).map((k) => `${k}: ${ma.get(k) ?? '-'} -> ${mb.get(k) ?? '-'}`).join(', ').slice(0, 200)}]`;
  }
  return `element ${i + 1} of ${ea.length}/${eb.length} ${name(ea[i])} -> ${name(eb[i])}${attrs} was ${cut(ea[i])} now ${cut(eb[i])}`;
}
export const uiAreaDiff = (a, b) => areaDiff(a, b); // tests
/** Item 5 (21 Dec): a picture of the open screen is still to come (set or preloaded within the last 8 s, not on the
 *  remote yet per uiFetched). Layouts for other screens (warm-up, prebuild) wait for it: a layout's build takes the
 *  remote's time and its fetches would queue behind or in front of the open screen's. Pictures alone may still go. */
function openPending(t) {
  const pre = `k.z${S.cur}_live`;
  for (const [k, st] of S.vars) {
    if (!k.startsWith(pre)) continue;
    if (st.pend) return true;
    if (typeof st.v === 'string' && /^https?:.*\/neeo\/c\/|^neeo\/c\//.test(st.v) && !S.has.has(st.v) && t - st.at < 8000) return true;
  }
  return false;
}
function ahead(t, parts) { return withPriority(1, () => aheadNow(t, parts)); }
function aheadNow(t, parts) {
  const o = uiOptions(), budget = { n: 0, max: 3 };
  let waiting = false, size = 0, kn = 0;
  const pre = (u) => { if (budget.n < budget.max && offer(u, t)) { budget.n++; parts.push(`<element key="kn${kn++}" type="image">${u}</element>`); } };
  if (!o.has('noahead')) for (const u of aheadPics()) pre(u);
  for (const name of o.has('nonear') ? [] : NEAR[S.cur] ?? []) {
    // each neighbour at most every 3 s, unless one of its pictures is on its way
    if (!S.nearPend && t - (S.nearAt.get(name) ?? 0) < 3000) continue;
    S.nearAt.set(name, t);
    for (const [id, xml] of liveParts(name)) {
      const { tpl, vars } = template(id, xml), h = hash(tpl);
      if (S.sent.get(id)?.h === h) {
        // the remote has this layout from an earlier visit: set what changed, so the screen is current when it opens
        if (size > 3000) continue;
        const r = syncVars(id, vars, t, { budget });
        size += r.out.join('').length; parts.push(...r.out);
        if (r.waiting) waiting = true;
      } else if (o.has('warmup')) {
        // round 11: with `warmup` the layouts and pictures of unbuilt screens are warmStep's (one at a time, inside the
        // slot limits); `prebuild` and `prefetch` are not read
      } else if (o.has('prebuild') && !size && tpl.length + vars.length * 70 < 8000 && !openPending(t)) {
        S.sent.set(id, { h, at: t, tpl });
        const r = syncVars(id, vars, t, { fresh: true });
        size += tpl.length + r.out.join('').length; parts.push(...r.out, tpl);
      } else if (o.has('prefetch')) {
        // not built on the remote yet: its pictures are fetched ahead (cards and small photos; a cover or a hero only
        // through aheadPics), so its first visit has little left to fetch
        for (const [, u, kind] of vars) { if (kind !== 'i') continue; const sp = cardSpec(u.split('/').pop()); if (sp && specBytes(sp) <= 139_000) pre(u); }
      }
    }
  }
  S.nearPend = waiting || budget.n >= budget.max; // more to do: the next answer goes on without the 3 s wait
  if (S.offered.size > 800) for (const [k, at] of S.offered) if (t - at > 600_000) S.offered.delete(k);
  return waiting || budget.n > 0;
}

// ── warm-up after a reload (round 11; option word `warmup`, off by default) ──────────────────────────────────────
// After a reload the remote has no layouts and (as far as we know) no pictures of ours: every first visit builds its
// screen and fetches 5 to 10 pictures (1.3 to 2.5 s). With `warmup` in data/brain/ui-options the server uses the
// remote's idle time after a reload to send, in the order the screens are used:
//   1. the layout of every screen but the cameras (as round 9's `prebuild`, but one area an answer; the Speakers
//      screen first, as a test of what the remote does with a layout it is not showing, see layoutStep);
//   2. their pictures: Home, Now playing (with the other face of play/pause and the next track's cover), Apple TV,
//      Lights, Library, Speakers, Queue, then List and Item as last used.
// Rules, all of them here:
//   - one thing an answer and one picture at a time: the next is offered only when the last has arrived (or the
//     remote never asked for it: it has it), nothing else is being fetched, and the last step is 0.8 s old;
//   - only when no key, touch or screen change came in the last 5 s (WARM_IDLE); a picture already on its way cannot
//     be taken back, but nothing new is offered;
//   - never a camera picture, never a camera screen's layout;
//   - S.has is our guess at the remote's picture cache since its reload, by slot class (KNOWLEDGE 8e). Nothing is
//     warmed into a class that holds WARM_CAP or more: 30 of the forty 139 000 B slots (75 %), 8 of the sixteen
//     300 000 B and 8 of the sixteen 720 000 B slots (50 %: heroes, covers and camera stills come and go there);
//   - every picture is offered once a run, at most WARM_OFFERS in all; a picture the remote asks for again although
//     it had it closes that class for the run, and a REFETCH LOOP ends the run;
//   - `warmup` takes the place of `prefetch` and `prebuild` (they are not read while it is set). `nowarmlayout` beside
//     it: pictures only.
// A run starts when gui_xml is fetched (reload, boot, reconnect: uiReset), or when the word is first seen.
// WARM_AREA_MAX: 21 Dec, 9000 -> 12 000. At 9000 the Lights layout (zlights_live, 11 665 B in the house) and the
// Queue's (9.5 kB) were never warmed and their first visits carried them; the remote already takes that answer
// (11.7 kB) on a first visit. Measured in the fake house with the house config: the largest warm-up answer is then
// 11.3 kB (Lights; Home's, sent before as well, is 11.1 kB), no larger than the first visits the remote handled.
const WARM_IDLE = 5000, WARM_AWAKE = 120_000, WARM_OFFERS = 60, WARM_AREA_MAX = 12_000;
const SLOT_COUNT = { 32768: 500, 65536: 160, 139000: 40, 300000: 16, 720000: 16, 1200000: 3 };
const WARM_CAP = { 32768: 120, 65536: 60, 139000: 30, 300000: 8, 720000: 8, 1200000: 0 };
const SLOT_CLASSES = Object.keys(SLOT_COUNT).map(Number);
const WARM_SCREENS = ['home', 'np', 'atv', 'lights', 'lib', 'rooms', 'queue', 'list', 'item'].filter((n) => SCREENS[n]);
const picClass = (u) => { const sp = cardSpec(String(u).split('/').pop()); return sp ? SLOT_CLASSES.find((c) => specBytes(sp) <= c) ?? null : null; };
const isCamPic = (u) => JSON.stringify(cardSpec(String(u).split('/').pop())?.ops ?? '').includes('"u":"cam:');
const hasCount = (c) => { let n = 0; for (const v of S.has.values()) if (v.c === c) n++; return n; };
/** The remote has this picture now. When a class holds more than it has slots, the remote must have dropped one: we
 *  guess the one it got longest ago. */
function hasNote(u, t) {
  const c = picClass(u); if (!c) return;
  S.has.delete(u); S.has.set(u, { c, at: t });
  if (hasCount(c) > SLOT_COUNT[c]) for (const [k, v] of S.has) if (v.c === c) { S.has.delete(k); break; }
  heldSave();
}
// 21 Dec: the record of what the remote holds is kept in a file beside card-specs.json (card URLs are hashes of their
// content, so a URL means the same picture after a restart); checked by the sleep check after the next gui_xml fetch
const HELD_FILE = new URL('../data/brain/held-pictures.json', import.meta.url);
let heldTimer = null;
function heldSave() {
  heldTimer ??= setTimeout(() => { heldTimer = null; try { writeFileSync(HELD_FILE, JSON.stringify([...S.has]), { mode: 0o600 }); } catch { /* only a record */ } }, 5000);
  heldTimer.unref?.();
}
function heldLoad() {
  try { for (const [u, v] of JSON.parse(readFileSync(HELD_FILE, 'utf8'))) if (cardSpec(u.split('/').pop()) && v?.c) S.has.set(u, v); } catch { /* none yet */ }
}
heldLoad();
if (S.has.size) S.wake = { at: Date.now(), gap: 0, re: 0, held: S.has.size, said: false, probeAt: 0, why: 'server start' };
/** The remote asks for a picture we believe it has. Just after a sleep that is the sleep check's answer; during a
 *  warm-up run it means the class is fuller than we think. */
function refetched(u, now) {
  const c = S.has.get(u).c;
  if (S.wake && !S.wake.said) { S.wake.re++; if (u === S.wake.probe) S.wake.probeRe = true; S.wake.reUrls = [...(S.wake.reUrls ?? []), u]; return; }
  S.has.delete(u); // 21 Dec: only this one is known to be gone
  heldSave();
  const w = S.wu;
  if (w && !w.done && !w.full.has(c)) { w.full.add(c); logger(`warmup: the remote asked again for a picture it had (${u}, ${c} B class): that class is taken as full, no more of it is warmed`); }
}
export const uiSlots = () => Object.fromEntries(SLOT_CLASSES.map((c) => [c, hasCount(c)]));
const slotsText = () => SLOT_CLASSES.filter((c) => c >= 139000 && SLOT_COUNT[c] > 3).map((c) => `${hasCount(c)}/${SLOT_COUNT[c]} of ${c}`).join(', ');
/** Sleep (round 11). The remote's sleep is STM32 STOP mode, which should keep its memory, so its pictures should
 *  survive; this says in the log whether they do. A poll after more than 50 s without one (idle polls come every
 *  31 s) is a wake-up; any picture the remote had and asks for again in the next 15 s is counted. With `warmup` one
 *  picture it had is offered as a test, so the answer does not depend on what the open screen shows. Pictures lost:
 *  the guess is emptied and, with `warmup`, the pictures are warmed again. */
function sleepCheck(t) {
  const gap = S.pollAt ? t - S.pollAt : 0; S.pollAt = t; S.lastGap = gap;
  const k = S.wake, on = uiOptions().has('warmup');
  if (k && !k.said && t - k.at >= 15_000 && (!on || k.re > 0 || (k.probeAt && t - k.probeAt >= 3000) || t - k.at >= 60_000)) {
    k.said = true;
    // 21 Dec: the cache is taken as lost when the test picture was asked for again, or three or more were; one or two
    // asked again (a class that was fuller than we thought) are dropped alone
    const lost = k.probeRe || k.re >= 3;
    logger(`sleep check: ${k.why ? `after a gui_xml fetch (${k.why})` : `${Math.round(k.gap / 1000)} s without a poll`}, then the remote asked again for ${k.re} of the ${k.held} pictures it had${k.probeAt ? ` (one offered as a test${k.probeRe ? ', asked for' : ', not asked for'})` : ''}: ${lost ? 'its picture cache did NOT survive' : k.re ? 'only those dropped, the rest kept' : 'no refetch, its picture cache survived'}`);
    if (!lost && k.re) { for (const u of k.reUrls ?? []) S.has.delete(u); heldSave(); }
    if (lost) {
      for (const [u, v] of S.has) if (v.at < k.at) S.has.delete(u);
      heldSave();
      // 21 Dec: if the pictures did not survive, the layouts are not trusted either (this replaced the 15-minute resend)
      for (const [id, v] of S.sent) if (v.at < k.at) S.sent.delete(id);
      if (on) { for (const [u, at] of S.warm) if (at < k.at) S.warm.delete(u); S.offered.clear(); S.wu = null; S.wuWhy = 'pictures lost in sleep'; }
    }
  }
  if (gap > 50_000) {
    if (k && !k.said) logger(`sleep check: not finished before the remote went quiet again (${k.re} of ${k.held} asked again)`);
    S.wake = { at: t, gap, re: 0, held: S.has.size, said: S.has.size === 0, probeAt: 0 };
    logger(`remote back after ${Math.round(gap / 1000)} s without a poll (asleep or out of reach); it had ${S.has.size} pictures${S.has.size ? ': sleep check in 15 s' : ''}`);
    try { pickupJump(t); } catch (e) { logger(`pickup failed: ${e.message}`); }
  }
  try { dockCheck(t, gap); } catch (e) { logger(`dock screen failed: ${e.message}`); }
}
/** 23 Dec, firmware v18: on the dock with the screen kept on (remote.dock_screen), two dock polls (~31 s apart) with
 *  nobody touching it move it to the docked screen; a quicker poll there (a key or a lift wakes it: it polls at once)
 *  moves it back, to what matters now (as a pick-up). The jump goes as the pick-up's does (S.backPush). */
// 23 Dec (11:02 to 19:46, 475 pushes every 30 s, none answered): after a server restart the remote sat on the docked
// screen while the server thought Home, and a ChangeScreen to the screen it already shows brings no onLoad. A push to
// the docked screen now goes only while the remote has the current layout (S.stale: an older one may have no `dock`),
// and after DOCK_PUSH_MAX pushes without its onLoad no more go until it reports the docked screen, is used again or
// fetches gui_xml.
export const DOCK_PUSH_MAX = 2;
function dockCheck(t, gap) {
  // (held off after a poll stall that followed a wake from it: src/dock.js dockHeld; a remote already there is still
  // let back on its next quick poll)
  // 23 Dec: and only in the dock mode Screen (src/remoteprefs.js: Awake or Sleep chosen, or the hold, which gives Awake)
  if (!SCREENS.dock || fwRunning() < 18 || (dockMode.mode() !== 'screen' && S.cur !== 'dock')) return;
  S.dockGaps = [...(S.dockGaps ?? []), gap].slice(-2);
  if (S.cur === 'dock' || (S.lastUser ?? 0) > (S.dockPushAt ?? 0)) S.dockPushes = 0; // there, or used since the last push
  if (S.cur === 'dock') {
    // (the jump's own onLoad makes the remote poll a few times in the first seconds: not a wake)
    if (gap > 0 && gap < WOKE_GAP && t - (S.dockAt ?? 0) > 20_000 && !S.backPush) {
      const to = pickupTarget();
      S.stack = [{ name: 'home', k: 0 }];
      S.backPush = { id: vid(to, SCREENS[to].start ?? 0), at: t, dir: -1, from: 'dock', pickup: to };
      S.dockGaps = []; S.dockWokeAt = t;
      logger(`dock screen: a poll ${Math.round(gap / 1000)} s after the last (woken): back to ${to}`);
    }
    return;
  }
  const ds = REMOTE.dockScreen, night = ds.night_off && inNight(new Date(t), ds.night_start, ds.night_end, TIMEZONE);
  if (dockDue({ on: !night, cur: S.cur, idle: S.lastUser ? t - S.lastUser : 0, gaps: S.dockGaps, door: doorActive(), busy: !!S.backPush || !SCREENS[S.cur] })) {
    if (S.stale) { if (!S.dockSaidStale) { S.dockSaidStale = true; logger('dock screen: not sent: the remote has an older layout (Reload it)'); } return; }
    if ((S.dockPushes ?? 0) >= DOCK_PUSH_MAX) { if (S.dockPushes === DOCK_PUSH_MAX) { S.dockPushes++; logger(`dock screen: ${DOCK_PUSH_MAX} pushes and no onLoad from it: no more until the remote reports it or reloads`); } return; }
    S.dockSaidStale = false; S.dockPushes = (S.dockPushes ?? 0) + 1; S.dockPushAt = t;
    S.backPush = { id: vid('dock', 0), at: t, dir: 1, from: S.cur, pickup: 'dock' };
    S.dockAt = t;
    logger(`dock screen: on the dock and untouched for ${Math.round((t - S.lastUser) / 1000)} s: to the docked screen`);
  }
}
// Round 16, option word `pickup`. The remote wakes when it is lifted (accelerometer) and then polls again after a gap
// (sleepCheck). Left alone for PICKUP_IDLE or longer, it is sent to what matters now, in the first answer after the
// wake: music playing on the living room -> Now playing; the TV on -> the Apple TV screen; else Home. Not when it is
// there already, not on the doorbell alert or Settings, not while a doorbell minute or another jump is on (they have
// their own push), and not after a shorter break (picked up again mid-use: it stays where it was).
const PICKUP_IDLE = 120_000;
/** Where a pick-up goes: music playing on the living room -> Now playing; the TV on -> Apple TV; else Home. */
function pickupTarget() {
  const np = npState(), tv = tvNow();
  return np.playing && !np.tv && SCREENS.np ? 'np' : tv.on && SCREENS.atv ? 'atv' : 'home';
}
/** 21 Dec: a remote that polls with short gaps although nobody has touched it for 2 minutes is awake on its dock
 *  (firmware v8 polls about once a second there; off the dock it would be asleep). */
const dockedNow = (t) => t - S.lastUser >= 120_000 && S.lastGap > 0 && S.lastGap < 5000;
export function pickupJump(t = Date.now()) {
  if (!pickupOn()) return null;
  // 21 Dec (20:31:34, "idle 1797885095 s ... jump to atv" during a failed firmware install): no key, touch or gui_xml
  // since this server started means the idle time is not known, not endless: no jump
  if (!S.lastUser) { logger(`pickup: no key or touch seen since this server started: stays on ${S.cur}`); return null; }
  const idle = t - S.lastUser;
  if (idle < PICKUP_IDLE) { logger(`pickup: idle ${Math.round(idle / 1000)} s, under ${PICKUP_IDLE / 1000} s: stays on ${S.cur}`); return null; }
  if (!SCREENS[S.cur] || S.cur === 'door' || doorActive() || S.backPush) return null;
  const to = pickupTarget();
  if (S.cur === to) return null;
  S.stack = [{ name: 'home', k: 0 }];
  // 21 Dec: `pickup` marks the jump, so this answer leaves out the screen being left (it carried that screen's layout
  // and pictures, then the target's came a poll later) and brings the target's changed values instead (wakeNear)
  S.backPush = { id: vid(to, SCREENS[to].start ?? 0), at: t, dir: to === 'home' ? -1 : 1, from: S.cur, pickup: to };
  logger(`pickup: idle ${Math.round(idle / 1000)} s on ${S.cur}: jump to ${to}`);
  return to;
}
/** The run to work on now, or null. */
function warmRun(t) {
  const o = uiOptions();
  if (!o.has('warmup') || !SCREENS[S.cur] || REBUILT.has(S.cur)) return null;
  if (!S.wu) {
    S.wu = { why: S.wuWhy, at: t, layouts: 0, pics: 0, bytes: 0, had: 0, failed: 0, capped: 0, self: 0, offers: 0, tried: new Set(), triedL: new Set(), full: new Set(), curs: [], stepAt: 0, lastLayout: null, eager: false, layoutsSaid: S.wuWhy === 'pictures lost in sleep', pictureOnly: S.wuWhy === 'pictures lost in sleep', pausedAt: 0, paused: 0, started: false, done: false };
    S.wuWhy = 'option turned on';
  }
  const w = S.wu;
  if (w.done) return null;
  // said once a pause: a key, touch or screen change stops the run until the remote has been left alone for 5 s
  if (w.started && !w.pausedAt && t - S.lastUser < WARM_IDLE) { w.pausedAt = S.lastUser; logger(`warmup paused (key, touch or screen change) at ${w.layouts} layouts, ${w.pics} pictures`); }
  return w;
}
/** A screen's pictures as it is now, plus what Now playing's next key needs. */
function warmPics(name, areas = liveParts(name)) {
  const out = [];
  for (const [id, xml] of areas) for (const [, u, kind] of template(id, xml).vars) if (kind === 'i') out.push(u);
  if (name === 'np') {
    const np = npState(), nx = npNext();
    if (np.ok && !np.tv) { out.push(urlIn(roundBtn(0, 0, 104, np.playing ? 'play' : 'pause', TA('zzplay'), true, true))); if (nx) out.push(urlIn(npArtBtn({ ...np, ...nx, tv: false }, 0))); }
  }
  return out.filter(Boolean);
}
// ── round 17, `predict`: the screen behind the focus ────────────────────────────────────────────────────────────
// The remote reports every focus move (zzon.<screen>.<stop>). When the focus has rested on a row or tile that opens a
// screen for PREDICT_MS, with no key since, that screen's pictures are fetched ahead, under warmup's rules: one picture
// at a time and only when nothing else is being fetched, never a camera picture, never into a slot class at its warmup
// cap (WARM_CAP), each picture offered once a rest. A key or another focus move stops it at once (the picture on its way
// cannot be taken back; nothing new is offered). Home's Cameras row is left out on purpose (stills are made on demand).
const PREDICT_MS = 400;
const PF = { name: null, k: null, at: 0, curs: [], tried: new Set(), offers: 0, had: 0, got: 0, bytes: 0 };
// (Phase 3: Home's stops from its layout; a screen the house does not have is left out)
const PREDICT_TO = Object.fromEntries(Object.entries({
  home: Object.fromEntries([['tv', 'atv'], ['music', 'np'], ['library', 'lib'], ['lights', 'lights']].filter(([kind]) => HL.row(kind)).map(([kind, to]) => [HL.stopOf(kind), to])),
  np: Object.fromEntries(NP_BUTTONS.map((b, i) => [3 + i, { queue: 'queue', library: 'lib', speakers: 'rooms' }[b]])), lib: { [KINDS.length]: 'queue', [KINDS.length + 1]: 'rooms' }, atv: {}, queue: {}
}).map(([n, m]) => [n, Object.fromEntries(Object.entries(m).filter(([, to]) => SCREENS[to]))]));
function predictFocus(name, k) { if (PF.name !== name || PF.k !== k) { PF.name = name; PF.k = k; PF.at = Date.now(); PF.tried.clear(); } }
/** The pictures the screen behind a stop will show. Library tiles and list rows set what the next screen shows only
 *  when pressed, so the server builds it as it would then be and puts its own state back. */
function predictPics(name, k) {
  if (name === 'lib' && k < KINDS.length) {
    const was = [S.listKind, S.page.list]; S.listKind = KINDS[k][0]; S.page.list = 0;
    try { return warmPics('list'); } finally { [S.listKind, S.page.list] = was; }
  }
  if (name === 'list') {
    const it = (listItems(S.listKind) ?? [])[(S.page.list ?? 0) * LIST_PER + k];
    if (!it) return [];
    const was = [S.item, S.page.item]; S.item = it.uri; S.page.item = 0;
    try { return itemNow() ? warmPics('item') : []; } finally { [S.item, S.page.item] = was; }
  }
  const to = PREDICT_TO[name]?.[k];
  return to ? warmPics(to) : [];
}
/** One step: at most one picture offered. True while one is on its way (the remote is then asked back soon). */
function predictStep(t, parts) {
  if (!PF.name || S.cur !== PF.name || S.stack[S.stack.length - 1]?.k !== PF.k || t - PF.at < PREDICT_MS || t - S.lastUser < PREDICT_MS) return false;
  if (PF.curs.length) {
    PF.curs = PF.curs.filter((c) => {
      if (S.warm.get(c.url) >= c.at) { PF.got++; PF.bytes += cardBytes(c.url) ?? 0; return false; }
      if (!S.flying.has(c.url) && t - c.at > NEVER_ASKED_MS) { PF.had++; hasNote(c.url, t); S.warm.set(c.url, t); logger(`predict: had it already ${c.url} (${t - c.at} ms, never asked for)`); return false; } // never asked for: it had it
      return t - c.at <= 8000;
    });
    if (PF.curs.length) return true;
  }
  if (S.flying.size) return true;
  let urls = []; try { urls = predictPics(PF.name, PF.k); } catch { return false; }
  const adding = {};
  for (const u of urls) {
    if (PF.curs.length >= PICS_AT_ONCE) break;
    if (PF.tried.has(u)) continue;
    PF.tried.add(u);
    if (S.has.has(u) || t - (S.warm.get(u) ?? 0) < 600_000 || isCamPic(u)) continue;
    const c = picClass(u);
    if (!c || hasCount(c) + (adding[c] ?? 0) >= WARM_CAP[c] || S.wu?.full?.has(c)) continue;
    adding[c] = (adding[c] ?? 0) + 1;
    PF.curs.push({ url: u, at: t }); PF.offers++; S.offered.set(u, t); if (S.offered.size > 600) pruneOffered(t);
    parts.push(`<element key="kn${PF.curs.length - 1}" type="image">${u}</element>`);
    logger(`predict: ${PF.name}.${PF.k} rested ${t - PF.at} ms: picture ${u} (${c} B class, ${hasCount(c)}/${SLOT_COUNT[c]} held)`);
  }
  if (PF.curs.length) return true;
  return false;
}
export const uiPredictStats = () => ({ offers: PF.offers, got: PF.got, had: PF.had, bytes: PF.bytes });
// 21 Dec: the remote fetches pictures on three threads (CCollector_0/1/2 in its own log, guilogger.log), not one: the
// warm-up and the screen behind the focus offer up to PICS_AT_ONCE pictures an answer (keys kn0..kn2), each still within
// its slot class's warm-up cap.
const PICS_AT_ONCE = 3;
// 21 Dec: a warm-up step built every warm-up screen again to find one untried layout or picture (~46 ms an answer on
// the house, against ~7 ms for a plain poll). Now each screen's areas and picture list are built once and kept for
// RUN_PARTS_MS within the run, then built again (so a change of track or page is still seen).
const RUN_PARTS_MS = 10_000;
function runParts(w, name, t) {
  w.lp ??= new Map();
  let e = w.lp.get(name);
  if (!e || t - e.at > RUN_PARTS_MS) { e = { at: t, areas: liveParts(name), pics: null }; w.lp.set(name, e); }
  return e.areas;
}
function runPics(w, name, t) {
  const areas = runParts(w, name, t), e = w.lp.get(name);
  return (e.pics ??= warmPics(name, areas));
}
/** One step of the run: appends at most one layout or one picture to `parts`. True while there is more to do. */
function warmStep(w, t, parts) {
  for (const [u, at] of S.flying) if (t - at > 10_000) S.flying.delete(u);
  if (w.curs.length) {
    w.curs = w.curs.filter((c) => {
      if (c.got) { w.pics++; w.bytes += cardBytes(c.url) ?? 0; logger(`warmup: fetched ${c.url} ${c.started - c.at} ms after it was offered`); return false; }
      if (!c.started && t - c.at > NEVER_ASKED_MS) { w.had++; hasNote(c.url, t); S.warm.set(c.url, t); logger(`warmup: had it already ${c.url} (never asked for)`); return false; } // the remote has it
      if (t - c.at > 8000) { w.failed++; return false; }
      return true;
    });
    if (w.curs.length) return true; // on their way: nothing else until they are there
  }
  if (S.flying.size || t - S.fetchEnd < 400 || t - w.stepAt < 800) return true; // the radio is busy, or the last step is too fresh to judge
  if (!w.started) { w.started = true; logger(`warmup started (${w.why}): the remote has ${S.has.size} pictures (${slotsText()})`); }
  if (w.pausedAt) { w.paused += t - w.pausedAt; logger(`warmup resumed after ${Math.round((t - w.pausedAt) / 1000)} s`); w.pausedAt = 0; }
  const o = uiOptions();
  // One area of a screen's layout, if the remote has not built it. The one thing not known about the firmware here:
  // does it fetch a layout's pictures when it BUILDS it, or when it first DRAWS it? So the first layout sent is the
  // Speakers screen's (four small pictures) and the server watches (uiFetchStart, w.self): if the remote fetches them
  // by itself, a layout is from then on sent only after its pictures have been warmed one by one (w.eager), so that
  // pictures never come three at a time. Either way a layout whose missing pictures would pass a slot limit waits
  // for its first visit.
  const layoutStep = (name) => {
    if (w.pictureOnly || o.has('nowarmlayout') || name === S.cur || (name === 'item' && !S.item) || openPending(t)) return false;
    let areas = []; try { areas = runParts(w, name, t); } catch { return false; }
    for (const [id, xml] of areas) {
      if (w.triedL.has(id) || id.endsWith('_liveh')) continue; // the header's area goes with the screen's first one
      const { tpl, vars } = template(id, xml), h = hash(tpl);
      if (S.sent.get(id)?.h === h) continue; // the remote has built it
      w.triedL.add(id);
      const len = tpl.length + vars.length * 70;
      const need = {}; let missing = 0; for (const [, u, kind] of vars) if (kind === 'i' && !S.has.has(u)) { const c = picClass(u); if (c) { need[c] = (need[c] ?? 0) + 1; missing++; } }
      const over = Object.entries(need).find(([c, n]) => hasCount(+c) + n > WARM_CAP[c] || w.full.has(+c));
      const why = len > WARM_AREA_MAX ? `${len} B` : over ? `its pictures would pass the limit of the ${over[0]} B class` : w.eager && missing ? `${missing} of its pictures are not on the remote` : null;
      if (why) { logger(`warmup: layout ${id} left for its first visit (${why})`); continue; }
      S.sent.set(id, { h, at: t, tpl });
      parts.push(...syncVars(id, vars, t, { fresh: true }).out, tpl);
      const hd = areas.find(([x]) => x.endsWith('_liveh'));
      if (hd) { const ht = template(hd[0], hd[1]), hh = hash(ht.tpl); if (S.sent.get(hd[0])?.h !== hh) { S.sent.set(hd[0], { h: hh, at: t }); parts.push(...syncVars(hd[0], ht.vars, t, { fresh: true }).out, ht.tpl); S.off.push(hd[0]); } }
      S.off.push(id); w.layouts++; w.stepAt = t; w.lastLayout = { at: t, urls: new Set(vars.filter((v) => v[2] === 'i' && !S.has.has(v[1])).map((v) => v[1])) };
      logger(`warmup layout ${id} (${len} B)`);
      return true;
    }
    return false;
  };
  // One picture of a screen: each once a run, inside the slot limits, never a camera's
  const adding = {};
  const pictureStep = (name) => {
    if (w.offers >= WARM_OFFERS || w.curs.length >= PICS_AT_ONCE || (name === 'item' && !S.item)) return false;
    let urls = []; try { urls = runPics(w, name, t); } catch { return false; }
    for (const u of urls) {
      if (w.tried.has(u)) continue;
      w.tried.add(u);
      if (S.has.has(u) || isCamPic(u)) continue;
      const c = picClass(u);
      if (!c) continue;
      if (w.full.has(c) || hasCount(c) + (adding[c] ?? 0) >= WARM_CAP[c]) { w.capped++; continue; }
      adding[c] = (adding[c] ?? 0) + 1;
      w.curs.push({ url: u, at: t, started: 0, got: 0 }); w.stepAt = t; w.offers++; S.offered.set(u, t); if (S.offered.size > 600) pruneOffered(t);
      parts.push(`<element key="kn${w.curs.length - 1}" type="image">${u}</element>`);
      logger(`warmup picture ${name} ${u} (${c} B class, ${hasCount(c)}/${SLOT_COUNT[c]} held)`);
      if (w.curs.length >= PICS_AT_ONCE || w.offers >= WARM_OFFERS) return true;
    }
    return w.curs.length > 0;
  };
  if (!w.eager && w.self > 0) { w.eager = true; logger(`warmup: the remote fetched ${w.self} pictures by itself when it was sent a layout: from here each screen's pictures go first, one at a time, then its layout`); }
  if (!w.eager) {
    // 1. layouts, one area an answer: Speakers first (the test above), then in the order the screens are used; Apps last
    for (const name of ['rooms', ...WARM_SCREENS, 'apps']) if (layoutStep(name)) return true;
    if (!w.layoutsSaid) { w.layoutsSaid = true; logger(`warmup: ${w.layouts} layouts sent in ${Math.round((t - w.at) / 1000)} s; the remote fetched none of their pictures by itself`); }
    // 2. pictures, up to PICS_AT_ONCE an answer, in the order the screens are used
    for (const name of WARM_SCREENS) pictureStep(name);
    if (w.curs.length) return true;
  } else {
    for (const name of [...WARM_SCREENS, 'apps']) { if (name !== 'apps' && pictureStep(name)) return true; if (layoutStep(name)) return true; }
  }
  w.done = true;
  logger(`warmup: ${w.layouts} layouts, ${w.pics} pictures, ${(w.bytes / 1000).toFixed(0)} kB in ${Math.round((t - w.at) / 1000)} s (${w.why}; ${w.had} more were on the remote already, ${w.capped} left out by the slot limits, ${w.failed} not delivered, ${w.self} fetched by the remote with a layout, paused ${Math.round(w.paused / 1000)} s; slots held now: ${slotsText()})`);
  return false;
}
/** Tests: the state of the run. */
export const uiWarmup = () => (S.wu ? { ...S.wu, tried: S.wu.tried.size, triedL: S.wu.triedL.size, full: [...S.wu.full], cur: S.wu.curs[0]?.url ?? null, curs: S.wu.curs.map((c) => c.url) } : null);

// 21 Dec (v11's install ran out of memory on the remote): brain.js says when a firmware install is due or under way
// (setUiHold); then no warm-up, predict, ahead or dock-ahead pictures and layouts, and no other screens' header
// values: only the open screen. uiHeavyAt: when a layout or a picture last went to the remote (fwauto waits a minute).
let holdFn = () => false;
export const setUiHold = (f) => { holdFn = f; };
const holding = () => { try { return !!holdFn(); } catch { return false; } };
// 24 Dec: uiBusyAt: when such traffic that comes from someone using the remote last went (src/fwbusy.js): the docked
// screen's own clock picture every minute kept uiHeavyAt fresh for ever, and the install on the dock never started.
const USE = createUseTracker();
const camOn = () => liveOn() || (!!S.liveCam && S.liveCam === S.cur) || S.cur === 'cam' || S.cur === 'door';
function heavy(t, layout) { USE.heavy(t, { layout, cur: S.cur, lastUser: S.lastUser, live: camOn() }); }
export const uiHeavyAt = () => USE.heavyAt();
export const uiBusyAt = () => USE.useAt();
export function uiGuidata({ peek } = {}) {
  const now = new Date(), np = npState(), parts = [];
  // 21 Dec: the header values are in each screen's header area (hdPart), sent like any other area's values; only the
  // volume popup's values are <element>s of their own (el)
  const el = (k, v) => parts.push(`<element key="${k}">${esc(asc(v))}</element>`);
  if (peek) return parts.join('') + liveParts(peek).map(([, x]) => x).join(''); // local previews and checks: no state touched
  // Near-live camera: a new frame is made only when the last one has reached the remote (or 5 s passed), and at
  // most every 450 ms, so HA is asked for about two snapshots a second at the very most.
  const live = liveOn(), L = S.live, t = Date.now();
  liveKeep(uiOptions().has('nolive') ? null : S.cur === 'cam' ? CAMERAS[S.cam]?.id : S.cur === 'door' ? DOORBELL.camera : null, S.lastUser, t); // v15 live picture: still wanted?
  S.off = [];
  try { sleepCheck(t); } catch (e) { logger(`sleep check failed: ${e.message}`); }
  let hold = false;
  try { hold = planStills(t); } catch (e) { logger(`camera stills failed: ${e.message}`); }
  let waiting = hold; // a picture is on its way to the remote: ask it to come back soon for the switch
  if (live) {
    const st = S.vars.get(`k.z${S.cur}_live.i0`);
    if ((!st?.pend || st.pend.got || (!st.pend.started && t - st.pend.at > 1500) || t - st.pend.at > 5000) && t - L.at >= 450) { L.seq++; L.at = t; }
  }
  // Only the screen the remote is on. An area's layout is sent when it changes (the screen blinks then); otherwise
  // only the variables that changed, pictures after a preload (see template()). Variables are sent again every 30 s.
  // An answer stays under ~12 kB (the firmware's radio path takes 15 000; the Wi-Fi limit is not known): an area that
  // does not fit goes in the next poll.
  // 21 Dec: the pick-up jump's answer: not the screen being left, but the values of the one the remote is sent to
  const pick = S.backPush?.pickup && S.backPush.from === S.cur ? S.backPush.pickup : null;
  if (pick) { try { if (syncBuilt(pick, t, parts, { n: 0, max: 2 })) waiting = true; } catch (e) { logger(`pickup values failed: ${e.message}`); } }
  // Q3 (21 Dec): the remote is passing through the usual parent on its way to a corrective BACK jump: nothing of the
  // parent's (layout, values, pictures) goes, nor anything for other screens; the jump comes in this answer or the next
  const transit = !!(S.backPush?.okOn && S.backPush.via === S.cur && S.backPush.to !== S.cur);
  if (SCREENS[S.cur] && !pick && !transit) {
    let areas = [], size = 0;
    const flat = uiOptions().has('noinplace'); // the old way: the whole content on every change
    try { areas = liveParts(S.cur); } catch (e) { logger(`content ${S.cur} failed: ${e.message}`); }
    for (const [id, xml] of areas) {
      const { tpl, vars } = flat ? { tpl: xml, vars: [] } : template(id, xml);
      const h = hash(tpl), was = S.sent.get(id);
      let fresh = false;
      if (was?.h !== h) {
        if (hold) continue; // camera stills: the first snapshots are a moment away (planStills)
        const len = tpl.length + vars.length * 70;
        if (size && size + len > 12_000) continue;
        size += len;
        if (was?.tpl) try { logger(`rebuild ${id}${t - S.lastUser > 3000 ? ' (no key)' : ''}: ${areaDiff(was.tpl, tpl)}`); } catch { /* only a note */ }
        S.sent.set(id, { h, at: t, tpl });
        fresh = true;
      }
      const r = syncVars(id, vars, t, { fresh, direct: S.entering, live });
      if (r.waiting) waiting = true;
      const out = r.out;
      parts.push(...out);
      if (fresh) parts.push(tpl);
    }
    if (areas.length) S.entering = false;
    // (not in an answer that carries a layout: the overlays' values follow in the next one, so an answer stays small)
    if (INSTANT && !hold && !live) { if (parts.some((x) => x.startsWith('<screenContent'))) waiting = true; else try { if (instantSync(t, parts)) waiting = true; } catch (e) { logger(`instant failed: ${e.message}`); } }
  }
  // 21 Dec: the header areas of the other screens the remote has built are kept current (Home's clock while Now playing
  // shows), so going back shows them right at once
  const held = holding();
  if (!held) try { hdSync(t, parts); } catch (e) { logger(`header values failed: ${e.message}`); }
  // round 17, `volbar`: the popup's values (sent when they change, or every 30 s), and while it is up the remote is
  // asked back at once, so a held key's new number shows within a poll
  if (VOLBAR) {
    const v = volNow(), key = v.join('|');
    if (key !== VB.sent || t - (VB.sentAt ?? 0) > 30_000) { VB.sent = key; VB.sentAt = t; el('kvbn', v[0]); el('kvbv', v[1]); el('kvbp', String(Math.max(0, Math.min(100, v[2])))); el('kvbs', v[3]); }
    if (!VB.hidden) waiting = true;
  }
  // an optimistic play/pause, skip or volume is waiting for Music Assistant: ask the remote back soon for the real state
  if (npPending() && (S.cur === 'np' || S.cur === 'home')) waiting = true;
  // any action under way or just ended (exec / settle): ask the remote back soon, whatever screen it is on
  if (uiActing(t)) waiting = true;
  // the search's pause or Music Assistant's answer is under way: come back soon for its results
  if (S.cur === 'search' && SR.pending()) waiting = true;
  // Ahead of the next key (round 9), only while nothing is on its way for the screen the remote is on, the remote is
  // idle (1.5 s after the last key or touch) and in use (2 minutes), and no layout goes out in this answer:
  //  1. the pictures a press of NEXT will need (aheadPics);
  //  2. the screens one press away (NEAR) are kept current (nearSync), so that opening one shows it as it is now.
  // Round 11, `warmup` in ui-options: after a reload every main screen's layout and pictures are sent ahead (warmStep),
  // one thing an answer, only once the remote has been left alone for 5 s. While a run is on and the remote idle it
  // takes the place of ahead(); within 5 s of a key ahead() works as before, unless a warm-up picture is on its way.
  const quiet = !held && !transit && !waiting && !hold && !live && !doorActive() && !parts.some((x) => x.startsWith('<screenContent'));
  const w = warmRun(t), checking = S.wake && !S.wake.said;
  let pdid = false;
  if (PREDICT() && quiet && !checking && !w?.curs?.length) { try { pdid = predictStep(t, parts); } catch (e) { logger(`predict failed: ${e.message}`); } }
  if (pdid) waiting = true;
  else if (checking && quiet && !S.wake.probeAt && uiOptions().has('warmup') && t - S.lastUser >= WARM_IDLE && !S.flying.size) {
    // the sleep check's test: one small picture the remote had and is not showing. Cached: no request follows.
    const shown = new Set(); for (const [k, st] of S.vars) if (k.startsWith(`k.z${S.cur}_live`)) shown.add(st.v);
    const u = [...S.has].reverse().find(([x, v]) => v.c <= 139000 && v.at < S.wake.at && !shown.has(x))?.[0];
    S.wake.probeAt = t;
    S.wake.probe = u;
    if (u) { parts.push(`<element key="kn0" type="image">${u}</element>`); waiting = true; } else S.wake.probeAt = t - 3000;
  } else if (w && !checking && quiet && t - S.lastUser >= WARM_IDLE) {
    try { if (warmStep(w, t, parts) && t - S.lastUser < WARM_AWAKE) waiting = true; } catch (e) { w.done = true; logger(`warmup failed and stopped: ${e.message}`); }
  } else if (quiet && !w?.curs?.length && t - S.lastUser > 1500 && t - S.lastUser < 120_000) {
    try { if (ahead(t, parts)) waiting = true; } catch (e) { logger(`ahead failed: ${e.message}`); }
  } else if (quiet && S.cur === 'dock' && DOCKED && !uiOptions().has('noahead')) {
    // 23 Dec: on the docked screen (a poll every ~31 s) the clock's picture for the next minute goes ahead, so at the
    // minute it is set at once (the remote has it) instead of a preload and a switch one poll later. One small
    // picture a minute; offer() sends each one once.
    let kn = 0;
    for (const u of aheadPics()) if (offer(u, t)) parts.push(`<element key="kn${kn++}" type="image">${u}</element>`);
  } else if (quiet && !w?.curs?.length && pickupOn() && dockedNow(t) && !uiOptions().has('nodockahead')) {
    // 21 Dec: on the dock (v8 polls about once a second) the screen a pick-up will open is kept current, at most every
    // 3 s and one picture at a time, so lifting the remote shows it as it is (no picture to fetch then)
    const to = pickupTarget();
    if (to !== S.cur && t - (S.nearAt.get(`dock:${to}`) ?? 0) >= 3000) {
      S.nearAt.set(`dock:${to}`, t);
      try { syncBuilt(to, t, parts, { n: 0, max: 1 }); } catch (e) { logger(`dock ahead failed: ${e.message}`); }
    }
  }
  // one pushAction per answer (KNOWLEDGE 8f): the doorbell's jump to its screen, else the poke that keeps an awake
  // remote polling every ~2 s. No poke 90 s after the last real key or touch, so it can't keep the remote from sleeping.
  const o = optFile('np-options');
  const bp = S.backPush;
  const v15 = !!S.liveCam && S.liveCam === S.cur, livePoke = v15 ? livePrefs().poke : 2; // v15's live picture on screen
  // a focus-memory jump only while the remote is still on the stop it entered at; any other jump only while the remote
  // is still on the screen it was asked from (so a late one is never a stale jump). Round 8: kept 10 s (was 4), because
  // a remote busy with pictures can be slow to poll; camera refreshes wait meanwhile (planStills).
  if (bp?.only && (S.cur !== bp.only || S.stack[S.stack.length - 1]?.k !== bp.k)) S.backPush = null;
  // Round 15c: no BACK is dropped without a line in the log, and a BACK jump is offered again (at most three times,
  // 2.5 s apart) until the remote reports the screen it leads to: on 15 Dec 20:19 three jumps were served to a remote
  // busy with pictures and none was acted on.
  if (bp?.from && S.cur !== bp.from) { if (bp.back) logger(`back: jump to ${bp.id} not needed or dropped, the remote reports ${S.cur} (asked on ${bp.from} ${Date.now() - (bp.first ?? bp.at)} ms ago, served ${bp.tries}x)`); S.backPush = null; }
  if (bp?.okOn && !bp.okOn.includes(S.cur)) { logger(`back: corrective jump to ${bp.id} dropped, the remote reports ${S.cur}`); S.backPush = null; S.backFix = null; }
  if (S.backPush && bp.back && bp.tries && S.cur === bp.to && (bp.k == null || S.stack[S.stack.length - 1]?.k === bp.k)) S.backPush = null; // arrived
  if (S.backPush && Date.now() - bp.at >= (bp.ms ?? 10_000)) { if (bp.back) logger(`back: jump to ${bp.id} given up after ${Date.now() - (bp.first ?? bp.at)} ms (served ${bp.tries ?? 0}x, never confirmed)`); S.backPush = null; }
  // round 17: the push back from a twin (instant), and the volume popup's end (volbar); a jump hides the popup first
  // (ChangeScreen does nothing while a popup is up), unless POWER was held meanwhile (its own question is up then)
  const ixTo = INSTANT ? instantBack(t) : null;
  const vbUp = VOLBAR && !VB.hidden && t - (lastAt.get('pwlong') ?? 0) > 5000;
  const hp = vbUp ? 'HidePopup();' : '';
  if (VOLBAR && !VB.hidden && !vbUp) VB.hidden = true;
  // Q2 (21 Dec): a corrective jump served within ~135 ms of the key was lost: the remote was still sliding to the usual
  // parent, whose onLoad came after. It now waits for that onLoad (S.cur === via) or 250 ms; one served before the
  // parent's onLoad is served again in the first answer after it, not 2.5 s later.
  const early = !!(S.backPush && bp.okOn && !bp.tries && S.cur !== bp.via && Date.now() - bp.at < 250);
  const reParent = !!(S.backPush && bp.okOn && bp.tries && bp.tries < 3 && !bp.reParent && bp.servedOn !== bp.via && S.cur === bp.via);
  if (S.backPush && bp.back && (early || (bp.tries && !reParent && (bp.tries >= 3 || Date.now() - bp.servedAt < 2500)))) {
    // served and not yet confirmed: wait (the poke below keeps the remote polling)
    if (!o.has('nopoke')) { if (Date.now() - S.pokeAt >= 2000) { S.pokeAt = Date.now(); S.pokeN = ++S.pokeId + Math.floor(Date.now() / 1000); } parts.push(`<pushAction actionID="${S.pokeN}" callback="TriggerAction('zzpoke')"/>`); }
  } else if (S.backPush) {
    parts.push(`<pushAction actionID="${++S.pokeId + Math.floor(Date.now() / 1000)}" callback="${hp}ChangeScreen('${bp.id}',${bp.dir ?? (bp.fwd ? 1 : -1)})"/>`);
    if (hp) VB.hidden = true;
    if (bp.back) { bp.tries++; bp.servedAt = Date.now(); if (reParent) bp.reParent = true; bp.servedOn = S.cur; logger(`back: ${bp.okOn ? 'corrective ' : ''}jump to ${bp.id} served ${Date.now() - (bp.first ?? bp.at)} ms after the key${bp.okOn ? ` on ${S.cur}` : ''}${bp.tries > 1 ? ` (again, ${bp.tries}x${reParent ? `: the first went before ${bp.via}'s onLoad` : ''})` : ''}`); }
    else S.backPush = null;
  } else if (ixTo) {
    parts.push(`<pushAction actionID="${++S.pokeId + Math.floor(Date.now() / 1000)}" callback="${hp}ChangeScreen('${ixTo}',0)"/>`);
    if (hp) VB.hidden = true;
    logger(`instant: back to ${ixTo} ${t - S.ix.at} ms after the key`);
  } else if (vbUp && t - VB.at >= 2000) {
    parts.push(`<pushAction actionID="${++S.pokeId + Math.floor(Date.now() / 1000)}" callback="HidePopup()"/>`);
    VB.hidden = true;
  } else if (doorActive() && S.doorPushed !== door.popupUntil && !uiOptions().has('nodoorpush')) {
    S.doorPushed = door.popupUntil;
    if (S.cur !== 'door') { parts.push(`<pushAction actionID="${++S.pokeId + Math.floor(Date.now() / 1000)}" callback="${hp}ChangeScreen('${DOOR_SCREEN}',1)"/>`); if (hp) VB.hidden = true; logger('doorbell push'); }
  } else if (!o.has('nopoke') && (waiting || (SCREENS[S.cur]?.poke && Date.now() - S.lastUser < (live || v15 ? 120_000 : 90_000))) && !(v15 && !waiting && !livePoke)) {
    // a new id at most every 2 s; on a live camera every answer, so the remote comes back in about half a second.
    // 23 Dec: while v15's live picture runs, every livePrefs().poke s (0: none): the frames need no poll (their
    // requests keep the session, live.js tick), and fewer polls are less work on the remote while it draws them
    const every = live || waiting ? 0 : v15 ? livePoke * 1000 : 2000;
    if (Date.now() - S.pokeAt >= every) { S.pokeAt = Date.now(); S.pokeN = ++S.pokeId + Math.floor(Date.now() / 1000); }
    parts.push(`<pushAction actionID="${S.pokeN}" callback="TriggerAction('zzpoke')"/>`);
  }
  if (parts.some((x) => x.startsWith('<screenContent'))) heavy(t, true);
  else if (parts.some((x) => x.includes('type="image"'))) heavy(t, false);
  return parts.join('');
}

// ── actions ───────────────────────────────────────────────────────────
// Round 16, `smartkeys`. VOL and MUTE: the TV's sound and the living room's music are the living room Sonos (as
// always); with neither, the first downstairs speaker that plays on its own (not grouped with the living room).
function volTarget() {
  if (tvNow().on || npState().playing) return null;
  const grouped = new Set(lrPlayer()?.group_members ?? []);
  for (const id of MUSIC.downstairs ?? []) {
    const p = music.players.get(id);
    if (id !== MUSIC.player && !grouped.has(id) && p?.available !== false && (p?.playback_state === 'playing' || p?.state === 'playing')) return p;
  }
  return null;
}
function smartVol(id) {
  if (id === 'zzmute' && Date.now() - (lastAt.get('mutelong') ?? 0) < 4000) { logger('mute release after the long press: ignored'); return; }
  const p = volTarget();
  if (!p) { npAction(id); return; }
  const nm = p.display_name ?? p.name ?? p.player_id;
  if (id === 'zzmute') { if (throttle('rmute', 350)) { exec(`room.mute:${p.player_id}`); say(p.volume_muted ? `${nm}: sound on` : `${nm}: muted`); } return; }
  if (!throttle(`rv.${p.player_id}`, 200)) return; // the Speakers screen's own pace
  exec(`room.vol${id === 'zzvolup' ? '+' : '-'}:${p.player_id}`);
  say(`${nm} volume ${Math.max(0, Math.min(100, Math.round((p.volume_level ?? 0) + (id === 'zzvolup' ? 4 : -4))))}`, 2000);
}
// Phase 2: with tv.routes.volume set to the TV's remote, IR or an entity (not `music`), VOL and MUTE drive that while
// the TV is on; the music's volume as always otherwise. The default (`music`) never comes here.
const TV_VOL = TV_ROUTES.volume !== 'music';
function tvVol(id) {
  if (id === 'zzmute' && Date.now() - (lastAt.get('mutelong') ?? 0) < 4000) { logger('mute release after the long press: ignored'); return; }
  if (!throttle(id === 'zzmute' ? 'tvmute' : 'tvvol', id === 'zzmute' ? 350 : 150)) return; // held VOL repeats every 80 ms
  exec(id === 'zzvolup' ? 'tv.vol+' : id === 'zzvoldn' ? 'tv.vol-' : 'tv.mute');
}
const enc = (uri) => b64.enc(uri);
function setLight(l, pct) { S.optLight.set(l.id, { pct, until: Date.now() + 4000 }); }
/** Move the remote to another room (Phase 3: controller setRoom): what Home, Lights and the music show follows. */
// Not a house action (nothing in the house changes), so it runs in a dry run too.
function goRoom(i) {
  if (!throttle('room', 400) || !ROOMS[i]) return;
  setRoom(i);
  S.scene = null; S.optLight.clear();
  logger(`room: ${ROOM.name}`);
  say(ROOM.name, 1500);
}
/** A TriggerAction id from the remote (UDP :3201 or /shorturl). True when it is one of ours. */
// 23 Dec (20:11:15 zza.ok 2 ms BEFORE zzon.atv.0; 20:11:38 zzon.rooms.0 and zzr.ok.0 1 ms apart, which ran room.toggle:
// play_pause on the TV-audio Sonos, so Now playing said Paused): OK on a place that opens a screen natively reaches
// that screen's own OK in the same press, on either side of its onLoad report. One rule for every screen whose OK acts:
// an OK for screen X within OPEN_PRESS_MS of zzon.X opening it is the opening press and is not run. An OK for a screen
// the remote has not reported yet waits OPEN_HOLD_MS for that report first. (Was: zza.ok after zzon.atv only, 22 Dec.)
export const OPEN_PRESS_MS = 150, OPEN_HOLD_MS = 40;
const OK_SCREEN = { zza: 'atv', zzapps: 'apps', zzcams: 'cams', zzht: 'heat', zzi: 'item', zzlib: 'lib', zzl: 'list', zzlt: 'lights', zzq: 'queue', zzrm: 'house', zzr: 'rooms', zzs: 'search', zzset: 'settings' };
/** The screen whose OK this action is, or null. */
export const okScreen = (id) => { const [h, v] = String(id).split('.'); return v === 'ok' ? OK_SCREEN[h] ?? null : null; };
export function uiAction(id, { held = false } = {}) {
  if (!/^zz[a-z0-9.]*$/i.test(id)) return false;
  if (id === 'zzpoke') return true; // only there to make the remote poll again
  const okOf = held ? null : okScreen(id);
  if (okOf && SCREENS[okOf]) {
    const o = S.openedAt, t0 = Date.now();
    if (o?.name === okOf && t0 - o.at < OPEN_PRESS_MS) { logger(`${id} ${t0 - o.at} ms after opening ${okOf}: the opening press, not run`); return true; }
    if (S.cur !== okOf) {
      const tm = setTimeout(() => {
        const o2 = S.openedAt;
        if (o2?.name === okOf && Math.abs(o2.at - t0) < OPEN_PRESS_MS) { logger(`${id} ${o2.at - t0} ms before opening ${okOf}: the opening press, not run`); return; }
        try { uiAction(id, { held: true }); } catch (e) { logger(`${id} failed: ${e.message}`); }
      }, OPEN_HOLD_MS);
      tm.unref?.();
      return true;
    }
  }
  const [head, verb, a1, a2] = id.split('.');
  const n = Number(a1);
  S.lastUser = Date.now();
  // round 17, `instant`: a twin's key (the remote is switching to that twin in the same press)
  if (INSTANT_ACTS.has(id)) { const w = INSTANT_ACTS.get(id); if (S.cur === w.name && S.stack[S.stack.length - 1]?.k === w.k && !(S.ix && S.ix.name === w.name && S.ix.k === w.k && S.ix.tag === w.tag)) S.ix = { ...w, via: S.viaCur?.name === w.name ? S.viaCur.via : null, at: Date.now(), answers: 0 }; else if (S.ix && S.ix.name === w.name && S.ix.k === w.k && S.ix.tag === w.tag && w.toggle) S.ix = null; }
  if (VOLBAR && /^zz(volup|voldn|mute)$/.test(id)) { VB.at = Date.now(); VB.hidden = false; }
  // the remote is on this screen (covers an onLoad report that was lost or late; round 8)
  const here = (name) => { if (S.cur !== name) { S.cur = name; S.visitAt = Date.now(); enter(name); stackOn(name); } };
  if (id === 'zzdoorbell') { if (S.cur !== 'door') { forget('door'); S.visitAt = Date.now(); } S.cur = 'door'; stackOn('door', 0); return true; }
  if (head === 'zzleave') {
    // BACK on a camera screen (round 8): the jump is native, this only tells us at once. Leaving the alert ends it.
    if (verb === 'door') door.popupUntil = 0;
    const d = SCREENS[verb];
    if (d?.parent && S.cur === verb) here(d.parent[0]);
    return true;
  }
  if (head === 'zzon') {
    // 21 Dec: the header's values are one live area that every copy Clones (hdPart), so a focus move needs nothing.
    // On a change of screen its values go once more in the next answer, in case the remote did not apply the ones
    // sent while it showed another screen (hdSync)
    if (SCREENS[verb] && verb !== S.cur) for (const [k, st] of S.vars) if (k.startsWith(`k.z${verb}_liveh.`)) st.v = null;
    if (verb === 'sys') S.cur = 'sys'; // the brain's own settings screens: nothing of ours showing
    if (SCREENS[verb] && INSTANT) {
      // round 17: which parent copy (.v<parent>) and which twin (.x<tag>) the remote is on
      const extra = id.split('.').slice(3), via = extra.find((x) => /^v[a-z]+$/.test(x))?.slice(1) ?? null, tw = extra.find((x) => /^x[a-z]$/.test(x))?.slice(1) ?? null;
      if (tw) { if (!(S.ix && S.ix.name === verb && S.ix.k === n && S.ix.tag === tw)) S.ix = { name: verb, k: n, tag: tw, via, at: Date.now(), answers: 0 }; S.ix.seen = Date.now(); }
      else S.ix = null;
      S.viaCur = { name: verb, via };
    }
    if (SCREENS[verb]) {
      const entering = S.cur !== verb, k = a1 == null ? undefined : Number(a1);
      if (entering) { enter(verb); S.visitAt = Date.now(); S.openedAt = { name: verb, at: Date.now() }; }
      if (entering && verb in S.at) S.at[verb] = Date.now();
      const fix = S.backFix && Date.now() < S.backFix.until ? S.backFix : (S.backFix = null);
      S.cur = verb;
      if (fix && verb === fix.via && verb !== fix.to) { /* passing through on the way back: the stack stays */ }
      else { if (fix) S.backFix = null; stackOn(verb, k); focusMemory(verb, k, entering); }
      const to = uiOptions().has('nofocus') ? null : emptyStop(verb, k);
      if (to != null && to !== k && SCREENS[verb].stops?.[to] && !S.backPush) { S.backPush = { id: vid(verb, to), at: Date.now(), dir: 0, ms: 2500, only: verb, k }; logger(`focus on an empty place ${verb}.${k}: moved to ${to}`); }
      backSeen(verb, k);
      if (INSTANT) viaFix(verb, k);
      if (PREDICT()) predictFocus(verb, k);
      // 21 Dec: the focus on Home's Cameras row: their snapshots are asked for now, so the screen opens with them
      if (verb === 'home' && SCREENS.cams && k === HL.stopOf('cameras') && throttle('cams.ahead', 20_000)) for (const c of CAMERAS.slice(0, 4)) shoot(c.id);
    }
    return true;
  }
  // (22 Dec, the owner: "on Home ... it was controlling the Apple TV": the opening press now has one rule for every
  // screen, OPEN_PRESS_MS at the top of uiAction)
  if (id === 'zzpwlong') { lastAt.set('pwlong', Date.now()); globalThis.__neeoPwLong = Date.now(); return true; } // POWER held: the remote's own power-off question
  if (head === 'zzmn') {
    // MENU: the Apple TV's Home button in the same TV contexts as BACK; nothing anywhere else
    if (SCREENS[verb]) here(verb);
    const tvCtx = verb === 'np' ? !!npState().tv : false; // 23 Dec, the owner: Home's keys stay on the remote (never the Apple TV)
    if (tvCtx) { if (throttle('atv.home', 300)) exec('atv:home'); }
    else if (verb === 'home' && SCREENS.atv) S.backPush = { id: 'zatv', at: Date.now(), fwd: true, from: S.cur }; // 19 Dec, the owner: MENU on Home opens the TV, not Lights
    else if (verb === 'np' && withNative() && SCREENS.queue) S.backPush = { id: 'zqueue', at: Date.now(), fwd: true, from: S.cur }; // round 15b: MENU on the music = its queue
    return true;
  }
  // Keys repeat every 80 ms while held (keypadMapping): one track, page or camera a press, however long it is held
  if (/^zz(next|prev|play)$|^zzh\.(chu|chd|play)$/.test(id) && !throttle(`t.${id}`, id === 'zzplay' || id === 'zzh.play' ? 350 : 600)) return true;
  if ((verb === 'pgn' || verb === 'pgp') && !throttle('page', 300)) return true;
  if (head === 'zzcam' && !throttle('cam', 350)) return true;
  if (head === 'zzbk') {
    // the BACK key on Home and Now Playing: the Apple TV's back when the TV is what is on there, else screen back
    if (SCREENS[verb]) here(verb);
    const tvCtx = verb === 'np' ? !!npState().tv : false; // 23 Dec, the owner: Home's keys stay on the remote (never the Apple TV)
    if (tvCtx) { if (throttle('atv.back', 140)) exec('atv:menu'); return true; }
    if (verb === 'home') return true; // Home: BACK does nothing
    id = 'zzback';
  }
  if (head === 'zzfw' && verb === 'radio') { radioSet(!radioOn()); return true; } // Firmware screen: the radio switch
  if (head === 'zzfw' && verb === 'dock') { dockSet(!dockAwake()); return true; } // Firmware screen: awake on the dock (v8)
  if (head === 'zzset' && verb === 'ok') { here('settings'); SET.action(n); return true; } // Settings (src/ui/settings.js)
  if (head === 'zzfw') { FWI.pingAt = 0; fwPing(); return true; } // Firmware screen: measure the Wi-Fi again
  if (head === 'zzot') { logger(`overtest ${verb === 'ok' ? 'ok' : 'tap'} ${a1 ?? ''}`); return true; } // the overlay test screen: only a log line
  if (head === 'zzbl') {
    // Round 15c: BACK went to the usual parent on the remote itself (gui_xml, localBack). Follow only if the real way
    // back differs: another screen (a jump back to it; the hop over the usual parent leaves the stack alone), or the
    // same screen at another row (a jump to that row's copy, as an arrow key does).
    const d0 = SCREENS[verb];
    if (!d0?.parent) return true;
    if (S.cur !== verb && S.cur !== d0.parent[0]) here(verb);
    const st = S.stack, top = st[st.length - 1], usual = INSTANT && a1 && SCREENS[a1] ? a1 : d0.parent[0], t0 = Date.now();
    if (top?.name !== verb) { S.back = { at: t0, from: verb, to: usual, local: true }; return true; } // its onLoad came first: nothing to do
    const to = st.length >= 2 ? st[st.length - 2] : { name: 'home', k: 0 }, d = SCREENS[to.name];
    const k = d.stops && !uiOptions().has('nofocus') && d.stops[to.k] ? to.k : d.start ?? 0;
    S.back = { at: t0, from: verb, to: to.name, local: true };
    if (to.name !== usual) {
      st.pop(); S.backFix = { via: usual, to: to.name, until: t0 + 10_000 };
      // Q3 (21 Dec): direction 0 (the slide from the usual parent to the real way back is not a step back); `via`: the
      // usual parent the remote passes through on its own (Q2: the jump waits for its onLoad, see below)
      S.backPush = { id: vidV(to.name, k, INSTANT ? viaWanted(to.name) : null), at: t0, back: true, okOn: [verb, usual], via: usual, dir: 0, to: to.name, tries: 0 };
    }
    // 16 Dec: no same-screen row correction any more. The stack's row for Home is often stale (k 0), so it pulled
    // focus from the Library row back up to the hero, twice (the retry), and BACK felt like it needed more taps.
    // The usual parent row is the right landing anyway.
    return true;
  }
  // the search screen's BACK: one key off the line, and once it is empty, back as on any other screen
  if (head === 'zzs' && verb === 'back') { here('search'); if (SR.del()) return true; id = 'zzback'; }
  // 23 Dec (20:10:25-37, the owner pressed BACK 13 times on "Turn on the TV"): BACK on the Apple TV screen is the
  // Apple TV's Menu only while the TV is on. Off, there is nothing to go back in, and each Menu woke the Apple TV while
  // the remote stayed put: BACK leaves the screen instead, as on any other screen. (Whether the Apple TV is already at
  // its own home screen is not known here: the bridge reports the app in front, not tvOS's home screen.) While a power
  // press is under way ("Turning on…") BACK is the Apple TV's again. The arrows do nothing there with the TV off.
  const tvOff = head === 'zza' && (() => { const tv = tvNow(); return !tv.on && !tv.pending; })();
  if (tvOff && verb === 'back') { here('atv'); id = 'zzback'; }
  if (tvOff && ['up', 'down', 'left', 'right'].includes(verb)) { here('atv'); return true; }
  if (id === 'zzback') {
    // BACK on a screen that can be reached from several places: jump to the one below it on the stack
    const st = S.stack, to = st.length >= 2 ? st[st.length - 2] : { name: 'home', k: 0 };
    if (S.cur === 'door') door.popupUntil = 0;
    const d = SCREENS[to.name];
    // a second press while the first jump is still waiting keeps the first one's time (the log then shows the real wait)
    const same = S.backPush?.back && S.backPush.from === S.cur ? S.backPush : null;
    S.backPush = { id: vidV(to.name, d.stops && !uiOptions().has('nofocus') && d.stops[to.k] ? to.k : d.start ?? 0, INSTANT ? viaWanted(to.name) : null), at: Date.now(), from: S.cur, back: true, to: to.name, tries: 0, first: same?.first ?? Date.now() };
    S.back = { at: S.backPush.first, from: S.cur, to: to.name };
    return true;
  }
  switch (head) {
    case 'zzpower': {
      // TV power as ha-dash does it: wake or sleep the Apple TV, and HDMI-CEC switches the Frame with it. On or off is
      // judged by the AV socket (controller tvAwake). A second press within 8 s is ignored: the socket takes a few
      // seconds to show the change, and a double press would toggle straight back.
      // letting go of POWER after the long press must not also switch the TV
      if (Date.now() - (lastAt.get('pwlong') ?? 0) < 4000) { logger('power release after the long press: ignored'); return true; }
      if (!throttle('power', 8000)) { logger('power ignored (pressed again within 8 s)'); return true; }
      S.power = { on: !tvAwake(), until: Date.now() + 20_000 };
      if (S.power.on && SCREENS.atv && (S.cur === 'home' || S.cur === 'np')) S.backPush = { id: 'zatv', at: Date.now(), fwd: true, from: S.cur }; // switching on: straight to its remote
      exec('tv.power'); return true;
    }
    case 'zzvolup': case 'zzvoldn': case 'zzmute':
      if (TV_VOL && tvAwake()) { tvVol(id); return true; }
      if (!HAS.music) return true; // (Phase 3: no music and the TV off or without volume: nothing to turn up)
      // round 16, `smartkeys`: VOL and MUTE go to the speaker that plays (volTarget); the living room as always otherwise
      if (SMART_KEYS) { smartVol(id); return true; }
      npAction(id); return true;
    case 'zzplay': case 'zznext': case 'zzprev': if (HAS.music) npAction(id); return true; // (Phase 3: a house without music: nothing)
    case 'zzmutelong':
      // round 16, `smartkeys`: MUTE held = pause everything (the release that may follow is ignored, as POWER's)
      lastAt.set('mutelong', Date.now());
      if (throttle('pauseall', 2000)) { exec('all.pause'); say('Everything paused'); }
      return true;
    case 'zzpw':
      // round 16, `smartkeys`: our question after POWER held (popup zNight): Night = the house scene `night`
      // 23 Dec: zzpw.b.<i> = button i of config power_menu (a house scene or steps of its own: controller pwbtn)
      if (verb === 'b' && POWER_MENU[n] && !POWER_MENU[n].night && throttle(`pw.b.${n}`, 5000)) {
        const b = POWER_MENU[n];
        exec(`pwbtn:${n}`);
        S.scene = { id: b.scene ?? `pw${n}`, name: b.label, until: Date.now() + 6000 }; say(`${b.label}`);
        if (S.cur !== 'home' && SCREENS[S.cur]) S.backPush = { id: 'zhome', at: Date.now(), dir: -1, from: S.cur };
        return true;
      }
      if (verb === 'night' && throttle('pw.night', 5000)) {
        if (HOUSE_SCENES.some((x) => x.key === 'night')) exec('hscene:night'); else { LIGHTS.forEach((l) => setLight(l, 0)); exec('lights.off'); }
        S.scene = { id: 'night', name: 'Night', until: Date.now() + 6000 }; say('Night: everything off');
        if (S.cur !== 'home' && SCREENS[S.cur]) S.backPush = { id: 'zhome', at: Date.now(), dir: -1, from: S.cur };
      }
      return true;
    case 'zzh':
      here('home');
      if (verb === 'relax') { const r = SCENES.find((x) => /relax/i.test(x.name)) ?? SCENES[0]; if (r && throttle('h.relax', 1500)) { S.scene = { id: r.id, until: Date.now() + 6000 }; exec(`scene:${r.id}`); say(`${r.name} scene on`); } return true; }
      if (verb === 'play') {
        const tv = atvNow(), np = npState(), go = (to) => { if (SCREENS[to]) S.backPush = { id: `z${to}`, at: Date.now(), fwd: true, from: S.cur }; };
        if (tv.on && (np.tv || !np.playing)) go('atv'); /* the TV is the hero: OK opens its remote (19 Dec, the owner: open only, no play / pause) */
        else if (heroState(np, tv).kind === 'greet' || (!HAS.music && !tv.on)) go('lights'); /* round 16, adaptive: the lights hero opens Lights (Phase 3: and in a house without music) */
        else if (HERO2() && !tv.on && tv.display === 'art' && !np.playing) go('atv'); /* round 17, heroart: the Frame hero opens the TV screen */
        else go('np'); /* 19 Dec (the owner): music opens Now Playing, no play / pause */
      }
      else if (verb === 'chu' || verb === 'chd') {
        // CH+ / CH-: the TV's fast forward / rewind while it is the hero; else (home.ch) the next / previous track, or
        // with `ch: rooms` the next / previous room (Phase 3)
        const tv = atvNow(), np = npState();
        if (tv.on && (np.tv || !np.playing)) exec(verb === 'chu' ? 'atv:fwd' : 'atv:rew');
        else if (HOME_CFG.ch === 'rooms' || !HAS.music) { if (ROOMS.length > 1) goRoom((ROOM_INDEX + (verb === 'chu' ? 1 : ROOMS.length - 1)) % ROOMS.length); }
        else npAction(verb === 'chu' ? 'zznext' : 'zzprev');
      }
      else if (verb === 'sc' && SCENES_ON) {
        // round 16, `scenes`: a house scene (its plan in controller.js) and the remote follows it (Movie: Apple TV,
        // Music: Now playing); the fourth place may be a lighting scene
        const sc = homeSceneAt(n);
        if (!sc || !throttle(`hs.${sc.key}`, 3000)) return true;
        S.scene = { id: sc.key, name: sc.name, until: Date.now() + 6000 };
        if (sc.light) { exec(`scene:${sc.light.id}`); say(`${sc.name} scene on`); return true; }
        exec(`hscene:${sc.key}`); say(`${sc.name} scene on`);
        // 23 Dec (the designer): any screen of the house (settings.js GO_SCREENS), not only the Apple TV and Now playing
        const to = sc.house.screen && sc.house.screen !== 'home' ? `z${sc.house.screen}` : null;
        if (to && SCREENS[to.slice(1)]) S.backPush = { id: to, at: Date.now(), fwd: true, from: S.cur };
      }
      else if (verb === 'sc') {
        // 20 Dec: every place past the scenes shows All off, so every one of them is All off
        if (n >= SCENES.length) { LIGHTS.forEach((l) => setLight(l, 0)); S.scene = null; exec('lights.off'); say(`${cap(ROOM.lightsGroup)} lights off`); }
        else if (SCENES[n]) { S.scene = { id: SCENES[n].id, until: Date.now() + 6000 }; exec(`scene:${SCENES[n].id}`); say(`${SCENES[n].name} scene on`); }
      }
      return true;
    case 'zzk': {
      // 23 Dec (the designer): a key of the config's own (keys.<screen>.<key>.<short|long>); a screen it opens has
      // opened on the remote already, the rest goes to the house as kact (controller.js actionPlan)
      const a = KEYS[verb]?.[a1]?.[a2];
      if (!a || !['short', 'long'].includes(a2)) return true;
      if (!a.screen && throttle(`k.${verb}.${a1}.${a2}`, 400)) exec(`kact:${verb}.${a1}.${a2}`);
      return true;
    }
    case 'zzrm':
      // the Rooms screen (Phase 3): OK makes that room the remote's; the screen's button then goes back to Home
      here('house');
      if (verb === 'ok') goRoom(n);
      return true;
    case 'zza': case 'zzah': {
      here('atv');
      const hold = head === 'zzah';
      if (verb === 'app') {
        // round 10: the Apple TV screen's own app buttons, started exactly as from the Apps screen
        const app = hold ? null : APPLE_TV.quickApps.find((x) => x.key === a1);
        if (app && throttle(`atv.app.${app.key}`, 1500)) { launchStart(app.id, app.name); exec(`atv.app:${app.id}`); say(`Opening ${app.name}`); }
        return true;
      }
      if (!['up', 'down', 'left', 'right', 'ok', 'back', 'home', 'play', 'fwd', 'rew', 'cc'].includes(verb)) return true;
      if (!throttle(`atv.${verb}`, 140)) return true;
      exec(`${hold ? 'atvh' : 'atv'}:${verb === 'play' ? 'play_pause' : verb === 'back' ? 'menu' : verb}`); return true;
    }
    case 'zzapps': {
      if (verb === 'pgn' || verb === 'pgp') { here('apps'); S.page.apps += verb === 'pgn' ? 1 : -1; return true; }
      const app = apps()[(S.page.apps ?? 0) * APPS_PER + n];
      if (app) { launchStart(app.id, app.name); exec(`atv.app:${app.id ?? app.name}`); say(`Opening ${app.name}`); }
      return true;
    }
    case 'zzlib': if (KINDS[n]) { S.listKind = KINDS[n][0]; S.page.list = 0; S.mem.lib = n; } return true;
    case 'zzl': {
      if (verb === 'pgn' || verb === 'pgp') { here('list'); S.page.list += verb === 'pgn' ? 1 : -1; S.at.list = Date.now(); return true; }
      const it = (lib.get(S.listKind) ?? [])[(S.page.list ?? 0) * LIST_PER + n];
      if (!it) { if (verb === 'ok') S.item = null; return true; }
      if (verb === 'ok') { S.item = it.uri; S.page.item = itemData.get(it.uri)?.startPage ?? 0; } else if (verb === 'add') { exec(`play:add:${enc(it.uri)}`); say(`Added to queue: ${it.name}`); }
      return true;
    }
    case 'zzi': {
      here('item');
      if (verb === 'pgn' || verb === 'pgp') { S.page.item += verb === 'pgn' ? 1 : -1; return true; }
      const d = S.item ? itemData.get(S.item) : null;
      if (!d) return true;
      const starting = (name, image) => { S.starting = { name, art: canonArt(image), was: npState().title, until: Date.now() + 8000 }; };
      // 18 Dec, a single track or station: Shuffle's place is Album (its album from this track), Artist, or a second Play
      if (verb === 'shuffle' && a1 == null && isSingle(d.it)) {
        const sec = itemSecond(d);
        starting(d.it.name, d.it.image);
        if (sec === 'Album') exec(`playfrom:${enc(d.it.albumUri)}:${enc(d.tracks[d.at]?.uri ?? S.item)}`);
        else if (sec === 'Artist') exec(`play:play:${enc(d.it.artistUri)}`);
        else exec(`play:play:${enc(S.item)}`);
        return true;
      }
      if (['play', 'shuffle', 'next', 'add'].includes(verb) && a1 == null) {
        if (verb === 'play' || verb === 'shuffle') starting(d.it.name, d.it.image); else say(verb === 'next' ? 'Playing next' : 'Added to queue');
        exec(`play:${verb}:${enc(S.item)}`); return true;
      }
      const tr = d.tracks[(S.page.item ?? 0) * ITEM_PER + n], single = isSingle(d.it);
      // a single item with nothing in its rows: the first row ("Plays on ...") plays it
      if (!tr && single && !d.tracks.length && n === 0) {
        if (verb === 'add') { exec(`play:add:${enc(S.item)}`); say(`Added to queue: ${d.it.name}`); }
        else if (verb === 'ok') { starting(d.it.name, d.it.image); exec(`play:play:${enc(S.item)}`); }
        return true;
      }
      if (!tr) return true;
      // the rows of a single track are its album's (played from that track), the artist's or other stations (alone)
      const from = single ? (d.from === 'album' ? d.it.albumUri : null) : d.it.type === 'artist' ? null : S.item;
      if (verb === 'add') { exec(`play:add:${enc(tr.uri)}`); say(`Added to queue: ${tr.name}`); }
      else if (verb === 'ok') { starting(tr.name, tr.image ?? d.it.image); exec(from ? `playfrom:${enc(from)}:${enc(tr.uri)}` : `play:play:${enc(tr.uri)}`); }
      return true;
    }
    case 'zzs': {
      // the search screen (20 Dec): keys change its state only; OK opens or plays a result, held OK queues it
      here('search');
      if (verb === 'k') SR.key(a1);
      else if (verb === 'del') SR.del();
      else if (verb === 'clr') SR.clear();
      else if (verb === 'spell') say(SR.spell() ? 'Spell: press a key again for its next letter' : 'Quick typing again', 2500);
      else if (verb === 'filter') SR.cycleFilter();
      else if (verb === 'w') SR.complete(n);
      else if (verb === 'pgn' || verb === 'pgp') SR.turn(verb === 'pgn' ? 1 : -1);
      else if (verb === 'ok' || verb === 'add') {
        const it = SR.page().rows[n]?.item;
        if (!it) return true;
        searchPicked(it);
        if (verb === 'add') { exec(`play:add:${enc(it.uri)}`); say(`Added to queue: ${it.name}`); return true; }
        // an artist, album or playlist: its screen; a track or a station plays, and Now playing follows
        if (!isSingle(it)) { S.item = it.uri; S.page.item = itemData.get(it.uri)?.startPage ?? 0; if (SCREENS.item) S.backPush = { id: 'zitem', at: Date.now(), fwd: true, from: S.cur }; return true; }
        S.starting = { name: it.name, art: canonArt(it.image), was: npState().title, until: Date.now() + 8000 };
        exec(`play:play:${enc(it.uri)}`);
        if (SCREENS.np) S.backPush = { id: 'znp', at: Date.now(), fwd: true, from: S.cur };
      }
      return true;
    }
    case 'zzq': {
      here('queue');
      if (verb === 'pgn' || verb === 'pgp') { S.page.queue += verb === 'pgn' ? 1 : -1; return true; }
      if (['shuffle', 'repeat', 'clear'].includes(verb)) { exec(`music.${verb}`); if (verb === 'clear') say('Queue cleared'); return true; }
      const i = (S.page.queue ?? 0) * 7 + n;
      if (verb === 'ok' && (music.queueItems ?? [])[i]) exec(`queue.jump:${(music.queueStart ?? 0) + i}`);
      else if (verb === 'ok' && !(music.queueItems ?? []).length && npState().ok) S.backPush = { id: 'zlib', at: Date.now(), fwd: true, from: S.cur }; // empty queue: OK opens the library
      return true;
    }
    case 'zzr': {
      here('rooms');
      const p = rooms()[n];
      if (!p) return true;
      const isLr = p.player_id === MUSIC.player, inGroup = (lrPlayer()?.group_members ?? []).includes(p.player_id) && !isLr;
      const playing = p.playback_state === 'playing' || p.state === 'playing';
      const nm = p.display_name ?? p.name;
      if (verb === 'ok') { exec(isLr ? `room.toggle:${p.player_id}` : inGroup ? `room.leave:${p.player_id}` : `room.join:${p.player_id}`); if (!isLr) say(inGroup ? `${nm} leaves the group` : `${nm} joins the ${ROOM.nameLower}`); }
      else if (verb === 'move' && !isLr) { say(playing ? `Bringing the music from ${nm}` : `Moving the music to ${nm}`); exec(playing ? `room.take:${p.player_id}` : `room.send:${p.player_id}`); }
      else if ((verb === 'vu' || verb === 'vd') && throttle(`rv.${p.player_id}`, 200)) exec(`room.vol${verb === 'vu' ? '+' : '-'}:${p.player_id}`);
      return true;
    }
    case 'zzlt': {
      here('lights');
      if (verb === 'off') { LIGHTS.forEach((l) => setLight(l, 0)); exec('lights.off'); say(`${cap(ROOM.lightsGroup)} lights off`); return true; }
      if (verb === 'sc' && n === SCENES.length && SCENES_ON && LIGHT_PAUSE) { if (throttle('lt.pause', 2000)) { const on = lightPause().on; exec(on ? 'lights.resume' : 'lights.pause'); say(on ? 'Lighting automations back on' : 'Lighting automations paused'); } return true; }
      if (verb === 'sc') { if (SCENES[n]) { exec(`scene:${SCENES[n].id}`); if (SCENES_ON) { S.scene = { id: SCENES[n].id, until: Date.now() + 6000 }; say(`${SCENES[n].name} scene on`); } } return true; }
      const l = LIGHTS[n];
      if (!l) return true;
      if (verb === 'ok') { setLight(l, lightPct(l) > 0 ? 0 : (l.onOff ? 100 : Math.round(((ha.attr(l.id, 'brightness') ?? 255) / 255) * 100) || 100)); exec(`light.toggle:${l.id}`); }
      else if (verb === 'set' && (l.onOff ? [0, 100] : LIGHT_LEVELS).includes(Number(a2))) { setLight(l, Number(a2)); exec(`light:${l.id}:${Number(a2)}`); }
      else if ((verb === 'su' || verb === 'sd') && throttle(`ls.${l.id}`, 350)) {
        const levels = l.onOff ? [0, 100] : LIGHT_LEVELS, cur = lightPct(l);
        // the ends are always reachable: 99% goes up to 100, 1% down to Off (the owner 24 Dec, the dining table at 99)
        const next = verb === 'su' ? levels.find((v) => v > cur + 2) ?? (cur < levels.at(-1) ? levels.at(-1) : null) : levels.findLast((v) => v < cur - 2) ?? (cur > levels[0] ? levels[0] : null);
        if (next != null) { setLight(l, next); exec(`light:${l.id}:${next}`); }
      }
      return true;
    }
    case 'zzht': if (!SCREENS.heat) return true; here('heat'); return HEAT.action(verb, n); // 23 Dec, the Heating screen (src/ui/heating.js)
    // a camera opened from the grid: its snapshot is fetched now, so it is ready when the screen asks (about a poll later)
    case 'zzcams': if (CAMERAS[n]) { S.cam = n; if (!uiOptions().has('livecam')) shoot(CAMERAS[n].id); } return true;
    case 'zzcam':
      here('cam');
      if (verb === 'next' || verb === 'prev') { S.cam = (S.cam + (verb === 'next' ? 1 : CAMERAS.length - 1)) % CAMERAS.length; if (!liveOn()) shoot(CAMERAS[S.cam].id); }
      else if (verb === 'refresh') refreshNow('cam', CAMERAS[S.cam].id);
      return true;
    case 'zzdoor':
      if (verb === 'refresh') { here('door'); refreshNow('door', DOORBELL.camera); return true; }
      // round 16, `doorbell`: a quick reply on the doorbell's LCD (controller doorReplyPlan), marked for its minutes
      if (verb === 'say') {
        here('door');
        const r = DOORBELL.replies?.[n];
        if (r && DOOR_NEW && throttle(`door.say.${n}`, 3000)) { exec(`door.say:${n}`); S.doorReply = { i: n, until: Date.now() + (DOORBELL.replyMinutes ?? 5) * 60_000 }; say(`Doorbell shows: ${r.label}`); }
        return true;
      }
      if (verb === 'close' || verb === 'live') { door.popupUntil = 0; }
      if (verb === 'live') S.cam = Math.max(0, CAMERAS.findIndex((x) => x.id === DOORBELL.camera));
      return true;
  }
  logger(`unknown action ${id}`);
  return true;
}
