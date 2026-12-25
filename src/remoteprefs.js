// 23 Dec (the owner: Settings on the remote, in our style): the remote's own choices, kept by this server in
// data/brain, set from the remote's Settings screen (src/ui/settings.js) and from the setup page's Status (admin).
//
// The dock mode: what the remote does while it sits on its dock. One stored word in data/brain/dock-mode:
//   screen  firmware v18's docked screen (clock, weather, music, camera; remote.dock_screen's brightness and night).
//           Needs v18 and the docked screen set up (remote.dock_screen.enabled): otherwise it is not offered.
//   awake   the screen dark, but the remote stays awake on the dock with Wi-Fi up (firmware v8's dock wake:
//           powerSaveTimeout odd), so it wakes at once and a pushed screen (the doorbell) lights it.
//   sleep   the screen dark and the remote asleep on its dock, as the stock NEEO.
// Nothing stored: the default, from the config: Screen when remote.dock_screen.enabled and the remote runs v18 or later,
// else Awake unless the old switch (data/brain/dock-awake, 20 Dec to 23 Dec) says off, else Sleep. The old file is
// read once (migration); a choice writes dock-mode and the old file is no longer read.
// The stall hold (src/dock.js dockHold, data/brain/dock-screen-hold) forces Screen down to Awake while it is there.
// The remote reads appConfig only with a gui_xml: a change applies at its next reload (brain.js builds appConfig from
// mode()); `applied` is the mode of the last gui_xml built, so the Settings row can say a change is waiting.
//
// The camera picture (src/live.js presets): data/brain/live-preset = smooth | balanced | sharp | tiny, over the config's
// remote.live; the option words in data/brain/ui-options (livesmooth ...) still win. No file: the config's.
// The theme: data/brain/theme-choice = auto | day | night. Auto follows the sun (src/theme.js); day or night is fixed.
// ui.js locks the theme when gui_xml is built, so it applies at the next reload.
import { readFileSync, unlinkSync } from 'node:fs';
import { writeAtomic } from './safefile.js';
import { REMOTE, HOME } from './config.js';
import { fwRunning } from './live.js';
import { dockHeld, dockRelease } from './dock.js';

const BRAIN = new URL('../data/brain/', import.meta.url);
const readWord = (file) => { try { return readFileSync(file, 'utf8').trim(); } catch { return null; } };

// ── the dock mode ─────────────────────────────────────────────────────────────────────────────────────────────────────
export const DOCK_MODES = ['screen', 'awake', 'sleep'];
export const DOCK_MODE_WORD = { screen: 'Screen', awake: 'Awake', sleep: 'Sleep' };
/** The modes the remote can have now: Screen only with firmware v18 and the docked screen set up. */
export const dockModesFor = ({ enabled, fw }) => (enabled && fw >= 18 ? DOCK_MODES : ['awake', 'sleep']);
/** The default when nothing was chosen: Screen (set up, v18), else Awake unless the old switch said off, else Sleep. */
export const dockModeDefault = ({ enabled, fw, awake = true }) => (enabled && fw >= 18 ? 'screen' : awake !== false ? 'awake' : 'sleep');
/** The next mode of a press: Screen -> Awake -> Sleep -> Screen (Awake <-> Sleep when Screen is not offered). */
export const nextDockMode = (mode, avail) => avail[(Math.max(0, avail.indexOf(mode)) + (avail.includes(mode) ? 1 : 0)) % avail.length];

/**
 * deps: file, oldFile (URLs or paths), cfg() -> remote.dock_screen (or null), fw() -> the running build (a number),
 * held() -> the stall hold is on, release() -> deletes it, log(line).
 */
export function createDockMode({ file, oldFile, cfg, fw, held = () => false, release = () => {}, log = () => {} }) {
  let old; // the old switch, read once: true (on or missing), false (off)
  const oldAwake = () => (old ??= readWord(oldFile) !== 'off');
  const stored = () => { const w = readWord(file); return DOCK_MODES.includes(w) ? w : null; };
  const enabled = () => !!cfg()?.enabled;
  let applied = null;
  const api = {
    stored,
    /** The modes offered now. */
    available: () => dockModesFor({ enabled: enabled(), fw: fw() }),
    /** What was chosen (or the default). */
    chosen: () => stored() ?? dockModeDefault({ enabled: enabled(), fw: fw(), awake: oldAwake() }),
    /** What the remote gets: the choice, Screen down to Awake while it is not offered or the stall hold is on. */
    mode() { const c = api.chosen(); return c === 'screen' && (!api.available().includes('screen') || held()) ? 'awake' : c; },
    /** The docked screen's settings as appConfig needs them for a mode: remote.dock_screen, lit only in Screen. */
    cfgFor: (m = api.mode()) => ({ ...(cfg() ?? {}), enabled: m === 'screen' }),
    set(m, why = 'set') {
      if (!DOCK_MODES.includes(m)) throw new Error(`dock mode: screen, awake or sleep, not ${m}`);
      if (m === 'screen' && !api.available().includes('screen')) throw new Error(fw() < 18 ? `dock mode screen needs firmware v18; the remote runs ${fw() ? `v${fw()}` : 'stock or an unknown build'}` : 'dock mode screen needs the docked screen set up (remote.dock_screen.enabled)');
      writeAtomic(file, `${m}\n`);
      // Screen chosen again on purpose: the stall hold ends with it
      if (m === 'screen' && held()) { release(); log('dock mode: the stall hold cleared'); }
      log(`dock mode ${m} (${why}): applies at the remote's next reload`);
      return api.state();
    },
    /** A press of the Settings row: the next mode; with the stall hold on, the press clears the hold instead. */
    cycle() {
      if (held() && api.chosen() === 'screen') { release(); log('dock mode: the stall hold cleared on the remote: Screen again at the next reload'); return api.state(); }
      return api.set(nextDockMode(api.mode(), api.available()), 'Settings');
    },
    /** brain.js: the mode a gui_xml was just built with. */
    markApplied: (m = api.mode()) => { applied = m; },
    applied: () => applied,
    state() {
      const chosen = api.chosen(), mode = api.mode();
      return { chosen, mode, stored: stored(), available: api.available(), held: chosen === 'screen' && held(), applied, pending: applied != null && applied !== mode };
    }
  };
  return api;
}

/** The Settings row's words for a dock state: "Screen", "Screen (held after a freeze)", "Awake". */
export function dockModeText(st) {
  if (st.held) return 'Screen (held after a freeze)';
  return DOCK_MODE_WORD[st.mode] ?? st.mode;
}

// The brain radio (neeolink, ui.js radioOn) as the last gui_xml carried it (brain.js), so Settings can say "on reload"
let radioWas = null;
export const markRadioApplied = (on) => { radioWas = !!on; };
export const radioApplied = () => radioWas;

// ── the camera picture ────────────────────────────────────────────────────────────────────────────────────────────────
export const LIVE_CHOICES = ['tiny', 'smooth', 'balanced', 'sharp']; // the Settings row's order
const LIVE_FILE = new URL('live-preset', BRAIN);
export const livePresetChosen = (file = LIVE_FILE) => { const w = readWord(file); return LIVE_CHOICES.includes(w) ? w : null; };
export function livePresetSet(p, file = LIVE_FILE) {
  if (p == null) { try { unlinkSync(file); } catch { /* none */ } return null; }
  if (!LIVE_CHOICES.includes(p)) throw new Error(`camera picture: tiny, smooth, balanced or sharp, not ${p}`);
  writeAtomic(file, `${p}\n`);
  return p;
}
/** The preset after `p` (Tiny -> Smooth -> Balanced -> Sharp -> Tiny). */
export const nextLive = (p) => LIVE_CHOICES[(LIVE_CHOICES.indexOf(p) + 1) % LIVE_CHOICES.length];

// ── the theme ─────────────────────────────────────────────────────────────────────────────────────────────────────────
export const THEME_CHOICES = ['auto', 'day', 'night'];
const THEME_FILE = new URL('theme-choice', BRAIN);
export const themeChoice = (file = THEME_FILE) => { const w = readWord(file); return THEME_CHOICES.includes(w) ? w : 'auto'; };
export function themeChoiceSet(c, file = THEME_FILE) {
  if (!THEME_CHOICES.includes(c)) throw new Error(`theme: auto, day or night, not ${c}`);
  writeAtomic(file, `${c}\n`);
  return c;
}
export const nextTheme = (c) => THEME_CHOICES[(THEME_CHOICES.indexOf(c) + 1) % THEME_CHOICES.length];

// ── the banner's weather (25 Dec, the owner: "make sure it's in Settings") ───────────────────────────────────────────
// data/brain/banner-weather = on | off, over the config's home.weather. A picture only: it applies at once.
const WEATHER_FILE = new URL('banner-weather', BRAIN);
export const weatherStored = (file = WEATHER_FILE) => { const w = readWord(file); return w === 'on' || w === 'off' ? w : null; };
export const weatherOn = (file = WEATHER_FILE) => { const w = weatherStored(file); return w ? w === 'on' : HOME.weather; };
export function weatherSet(on, file = WEATHER_FILE) {
  if (on === null) { try { unlinkSync(file); } catch {} return weatherOn(file); }
  writeAtomic(file, `${on ? 'on' : 'off'}\n`);
  return !!on;
}

// ── this server's instance (data/brain, the config, the running build, the stall hold) ─────────────────────────────
let dmLog = () => {};
export const setDockModeLog = (f) => { dmLog = f ?? (() => {}); };
export const dockMode = createDockMode({
  file: new URL('dock-mode', BRAIN), oldFile: new URL('dock-awake', BRAIN),
  cfg: () => REMOTE.dockScreen, fw: () => fwRunning(), held: () => dockHeld(), release: () => dockRelease(), log: (l) => dmLog(l)
});
