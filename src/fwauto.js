// Firmware that installs itself (21 Dec, Daniel: "see if there is a way we could allow auto updates"; findings in
// docs/FIRMWARE-V10.md). The remote takes NEEO's own update path when the version it is offered differs from the one
// compiled into its app (download, backup-SRAM flag, restart, the bootloader installs the app; nothing else is written
// with the stock recovery / bootloader files and an empty <rec> and <git>). This module decides WHEN that happens:
//
//  - The remote's running version is the `appversion` of its last gui_xml request with a serial (every start).
//  - The offered build's version (fwpatch.js buildVersion: v10 = 0.54.10, earlier builds and stock = 0.53.8).
//  - guidata <version tr2version> repeats the RUNNING version, so the remote never starts an update by itself...
//  - ...except in one guidata answer, when an install is due: the remote is docked (it keeps polling, ~30 s apart or
//    faster, with no key pressed for minutes: off the dock it sleeps and stops polling), the versions differ, and the
//    switch data/brain/fw-auto is not "off". That answer carries the offered version; the remote then fetches the
//    manifest, which says the offered version for the next 10 minutes (the install window), and the running version
//    at every other time, so a remote that reconnects off the dock is never sent into an update.
//  - At most one try per 30 minutes and 3 a day per version; a start reporting the offered version ends the window.
//  - While a window is open the two restarts of an install are not a crash loop (brain.js crash guard).
import { readFileSync } from 'node:fs';
import { writeAtomic } from './safefile.js';
import { createHash } from 'node:crypto';
import { goodVersion } from './fwpatch.js';

export const DOCK_SPAN = 120_000;     // polls going on for this long with no key pressed = on the dock
export const DOCK_GAP = 45_000;       // no gap between polls longer than this (the docked re-arm is 30 s)
export const QUIET = 150_000;         // and no action for this long (in the hand the screen sleeps after 30 s)
export const WINDOW = 10 * 60_000;    // the manifest says the offered version this long after the trigger
export const RETRY = 30 * 60_000;     // one try per this long
export const PER_DAY = 3;

// 21 Dec (reliability review):
//  - `servable(build)`: null when this server can serve that build now (its files pass the checks), else why not. Asked
//    only when everything else would start an install, so an install is never started for files that would then be
//    refused (a 404 manifest in the middle of an update).
//  - `fallbackRunning()`: the version the remote runs when fw-auto.json does not know it (lost, torn, restored from an
//    older copy): brain.js reads it from data/brain/fw-running. Assuming 0.53.8 there told a v10 remote 0.53.8 in every
//    guidata answer, which starts NEEO's update path at every poll, on the dock or not.
export function createFwAuto({ file = null, now = () => Date.now(), log = () => {}, enabled = () => true, servable = () => null, fallbackRunning = () => null } = {}) {
  let st = { running: null, ip: null, serial: null, tries: [], armedAt: 0, armedFor: null, armedBuild: null, done: null };
  if (file) try { st = { ...st, ...JSON.parse(readFileSync(file, 'utf8')) }; } catch { /* none yet */ }
  const polls = [];
  let lastAction = 0;
  const save = () => { if (file) try { writeAtomic(file, JSON.stringify(st)); } catch { /* read-only */ } };
  // Only the remote counts: the address of its last start (gui_xml with serial and appversion), and only a start with
  // the serial first seen (kept as a sha256) may move it. Polls, triggers and the manifest window from any other host
  // are ignored (fails closed: no address, no remote), so nothing else on the network can start an install window.
  // Key presses from anywhere still count: they can only hold an install back.
  const norm = (ip) => String(ip ?? '').replace(/^::ffff:/, '') || null;
  const isRemote = (ip) => !!st.ip && norm(ip) === st.ip;
  const hash = (s) => createHash('sha256').update(String(s)).digest('hex');

  const running = () => {
    if (goodVersion(st.running)) return st.running;
    const f = fallbackRunning();
    return goodVersion(f) ? f : '0.53.8';                                    // every build before v10 says 0.53.8
  };
  const armed = (t = now()) => !!st.armedFor && t - st.armedAt < WINDOW;

  function docked(t = now()) {
    const since = Math.max(lastAction, t - 10 * 60_000);
    const p = polls.filter((x) => x >= since);
    if (p.length < 3 || t - p[p.length - 1] > DOCK_GAP || t - lastAction < QUIET) return false;
    let first = 0;                                  // the latest unbroken run of polls (a restart leaves a gap)
    for (let i = 1; i < p.length; i++) if (p[i] - p[i - 1] > DOCK_GAP) first = i;
    return p.length - first >= 3 && p[p.length - 1] - p[first] >= DOCK_SPAN;
  }

  /** Why an install would not start now, or null when it would (the offered build `build`, version `want`). */
  function blocked(want, t = now(), build) {
    if (!enabled()) return 'switched off (data/brain/fw-auto)';
    if (!goodVersion(want)) return 'no offered version';
    if (want === running()) return 'the remote already runs this version';
    if (armed(t)) return 'an install is under way';
    st.tries = st.tries.filter((x) => t - x.at < 86_400_000);
    const mine = st.tries.filter((x) => x.v === want);
    if (mine.length >= PER_DAY) return `tried ${PER_DAY} times today`;
    if (mine.length && t - mine[mine.length - 1].at < RETRY) return 'tried less than 30 minutes ago';
    if (!docked(t)) return 'waiting for the remote to sit on its dock';
    if (build !== undefined) { const no = servable(build); if (no) return no; }
    return null;
  }

  return {
    running,
    docked,
    armed,
    blocked,
    /** A guidata poll from the remote. */
    poll(ip, t = now()) { if (!isRemote(ip)) return; polls.push(t); while (polls.length && t - polls[0] > 10 * 60_000) polls.shift(); },
    /** A key press or touch on the remote (any action it sends). */
    action(t = now()) { lastAction = t; },
    /** The remote started its app and says which version it runs. Returns the build it now runs, when it finished
     *  an install we started, else null. */
    started(v, ip, serial, t = now()) {
      if (!goodVersion(v) || !norm(ip) || !serial) return null;
      if (st.serial && hash(serial) !== st.serial) { log(`firmware: a start from ${norm(ip)} with another serial than the paired remote's: ignored`); return null; }
      st.serial ??= hash(serial);
      if (norm(ip) !== st.ip) { if (st.ip) log(`firmware: the remote now starts from ${norm(ip)} (was ${st.ip})`); st.ip = norm(ip); polls.length = 0; }
      const was = st.running; st.running = v;
      let finished = null;
      if (st.armedFor && v === st.armedFor && t - st.armedAt < WINDOW + 20 * 60_000) {
        finished = st.armedBuild;
        log(`firmware: the remote started with ${v}: the install of ${st.armedBuild} is done`);
        st.done = { build: st.armedBuild, v, at: t }; st.armedFor = null; st.armedBuild = null; st.armedAt = 0;
      } else if (was !== v) log(`firmware: the remote reports app version ${v} (was ${was ?? 'not known'})`);
      save();
      return finished;
    },
    /** The tr2version for this guidata answer: the running version, or once, the offered one (the trigger). */
    tr2version(build, want, ip, t = now()) {
      if (!isRemote(ip) || blocked(want, t, build ?? null)) return running();
      st.armedAt = t; st.armedFor = want; st.armedBuild = build ?? 'stock';
      st.tries.push({ v: want, at: t });
      save();
      log(`firmware: the remote is on its dock and runs ${running()}; offering ${st.armedBuild} (${want}) for an install by itself`);
      return want;
    },
    /** The <v> for a manifest served now: the offered version inside an install window, else the running one. */
    manifestVersion(want, ip, t = now()) { return isRemote(ip) && armed(t) && st.armedFor === want ? want : running(); },
    /** True while an install may be restarting the remote (the crash guard waits). */
    installing(t = now()) { return !!st.armedFor && t - st.armedAt < WINDOW + 10 * 60_000; },
    state(t = now()) { return { running: running(), reported: st.running, ip: st.ip, docked: docked(t), armed: armed(t), armedBuild: st.armedBuild, armedAt: st.armedAt || null, done: st.done, tries: st.tries.length }; }
  };
}

/** guidata with its <version tr2version="…"> set to `v` (nothing else touched). */
export function withTr2version(xml, v) {
  if (!goodVersion(v)) return xml;
  return xml.replace(/(<version\b[^>]*\btr2version=")[^"]*(")/, `$1${v}$2`);
}
