// Firmware v18's docked screen (docs/FIRMWARE-V18.md): what the remote's gui_xml appConfig says about the dock.
//   dockLcdOff  "0" keeps the LCD on in DOCKED (config key 11, stock meaning: POWER_LCD_OFF_DOCK); "1" = stock (dark)
//   dockMin / dockMax  the brightness on the dock, 0..100: min in a dark room, max in a bright one (the remote's own
//               light sensors, eight steps); min = max = a fixed level; dockMax "0" = dark (night). dockMax "" = stock.
// The remote reads appConfig only with a gui_xml, so a change (the night starting or ending) asks for a reload.
import { existsSync, unlinkSync, writeFileSync } from 'node:fs';

const HM = (s) => { const [h, m] = String(s).split(':').map(Number); return h * 60 + m; };

/** Is `t` (a Date) inside the night [start, end), in time zone `tz` (undefined = the system's)? Spans midnight. */
export function inNight(t, start, end, tz) {
  const parts = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: tz }).formatToParts(t);
  const now = Number(parts.find((p) => p.type === 'hour').value) * 60 + Number(parts.find((p) => p.type === 'minute').value);
  const a = HM(start), b = HM(end);
  return a === b ? false : a < b ? now >= a && now < b : now >= a || now < b;
}

/** The appConfig attributes for firmware `fw` (a number) and settings `cfg` (remote.dock_screen), at `t`. */
export function dockAttrs(cfg, fw, { t = new Date(), tz } = {}) {
  if (fw < 18) return null;                        // older builds: nothing (they would ignore it; gui_xml stays as it was)
  if (!cfg?.enabled) return { dockLcdOff: '1', dockMin: '', dockMax: '' };
  const night = cfg.night_off && inNight(t, cfg.night_start, cfg.night_end, tz);
  const [lo, hi] = cfg.brightness === 'fixed' ? [cfg.level, cfg.level] : [cfg.min, cfg.max];
  return night ? { dockLcdOff: '0', dockMin: '0', dockMax: '0' } : { dockLcdOff: '0', dockMin: String(lo), dockMax: String(hi) };
}

/** <appConfig ...> with the attributes set (replaced where present, else added); unchanged for null. */
export function withDockAttrs(appConfigXml, attrs) {
  if (!attrs) return appConfigXml;
  let x = appConfigXml;
  for (const [k, v] of Object.entries(attrs)) {
    const re = new RegExp(`\\s${k}="[^"]*"`);
    x = re.test(x) ? x.replace(re, ` ${k}="${v}"`) : x.replace(/^<appConfig\b/, `<appConfig ${k}="${v}"`);
  }
  return x;
}

/** 23 Dec: <appConfig ...> as a dock mode wants it (src/remoteprefs.js): powerSaveTimeout odd in `awake` (firmware v8's
 *  dock wake), even otherwise; neeolink = the brain radio (v7); the v18 attributes from `cfg` lit only in `screen`. */
export function dockAppConfig(appConfigXml, { mode, radio, cfg, fw, tz, t = new Date() }) {
  let x = appConfigXml.replace(/\spowerSaveTimeout="(\d+)"/, (_, n) => ` powerSaveTimeout="${mode === 'awake' ? (+n | 1) : (+n & ~1)}"`);
  x = /\sneeolink="[^"]*"/.test(x) ? x.replace(/\sneeolink="[^"]*"/, ` neeolink="${radio}"`) : x.replace(/^<appConfig /, `<appConfig neeolink="${radio}" `);
  return withDockAttrs(x, dockAttrs({ ...(cfg ?? {}), enabled: mode === 'screen' }, fw, { t, tz }));
}

/** The screen on the dock is ours to keep lit: then firmware v8's dock wake (a ChangeScreen lights a dark docked
 *  remote, with odd powerSaveTimeout) must stay off, or each content change would wake it out of DOCKED. */
export const dockScreenOn = (cfg, fw) => fw >= 18 && !!cfg?.enabled;

/** Watch for the night starting or ending: `reload()` when the attributes change (once a minute at most). */
export function watchDock({ cfg, fw, tz, reload, log = () => {}, every = 60_000, now = () => new Date() }) {
  let last = JSON.stringify(dockAttrs(cfg(), fw(), { tz, t: now() }));
  const timer = setInterval(() => {
    const a = JSON.stringify(dockAttrs(cfg(), fw(), { tz, t: now() }));
    if (a !== last) { last = a; log(`dock screen: ${a} from now on; the remote reloads to take it`); reload(); }
  }, every);
  timer.unref?.();
  return () => clearInterval(timer);
}

// 23 Dec (20:07, the first wake from the lit dock): eleven seconds after the remote was woken from the docked screen
// its StateManager thread stopped (no guidata poll, no 30 s re-arm, no stats upload; keys and pictures still went), and
// ten minutes later it rebooted with "FATAL ERROR: SuspendThreads 548 ... [STATEMANAGER] not sleeping" (its exception
// upload, data/brain/guilogger.log). Until that is understood, a poll stall that follows a wake from the docked screen
// holds the docked screen off: data/brain/dock-screen-hold (its reason inside). The next gui_xml (Reload) then carries
// the stock dock (dockLcdOff="1", dark), and ui.js no longer sends the remote to the docked screen. Delete the file
// and Reload to have it back.
const DOCK_HOLD = new URL('../data/brain/dock-screen-hold', import.meta.url);
let holdSeen = { at: 0, held: false };
/** Is the docked screen held off? (read at most once a second: it is asked on every poll) */
export function dockHeld(file = DOCK_HOLD, now = Date.now()) {
  if (file !== DOCK_HOLD) return existsSync(file);
  if (now - holdSeen.at >= 1000) holdSeen = { at: now, held: existsSync(file) };
  return holdSeen.held;
}
/** Hold the docked screen off, saying why. */
export function dockHold(why, file = DOCK_HOLD) {
  writeFileSync(file, `${new Date().toISOString()} ${why}\n`);
  if (file === DOCK_HOLD) holdSeen = { at: Date.now(), held: true };
}
/** End the hold (Settings > Dock on the remote, or the setup page): the docked screen again at the next reload. */
export function dockRelease(file = DOCK_HOLD) {
  try { unlinkSync(file); } catch { /* not held */ }
  if (file === DOCK_HOLD) holdSeen = { at: Date.now(), held: false };
}
/** The dock settings as gui_xml should carry them: remote.dock_screen, or off while held. */
export const dockCfgNow = (cfg, held = dockHeld()) => (held && cfg ? { ...cfg, enabled: false } : cfg);
