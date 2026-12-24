// Firmware that installs itself (21 Dec, the owner: "see if there is a way we could allow auto updates"; findings in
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
import { goodVersion, FW_VERSIONS } from './fwpatch.js';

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
// 21 Dec (v11 failed on the remote: "ReadResponse: Failed to append http chunk!", "Giving up: Out of memory", "Failed
// to download NEEO image", the 1 MB app fetched 10 times, three restarts):
//  - `busy(t)`: why the remote's memory is not at rest now (brain.js: a layout or a picture in the last minute), else
//    null. An install is offered only when nothing of that kind went for a minute. 24 Dec: only traffic from someone
//    using the remote counts (src/fwbusy.js): the docked screen's clock picture every minute kept it busy for ever.
//  - `fail(why)`: the install went wrong (the remote's log says it ran out of memory, or it fetched the app a second
//    time in one window: the first did not install). The window ends at once (the manifest says the running version
//    again) and that build is not offered by itself again for FAIL_HOLD; said loudly in the log.
//    What the download needs (decompile, stock 0.53.8): DownloadBinaries (0x080F6548) fetches app, recovery and
//    bootloader into response holders made with the split flag set (Upgrade, 0x080F6784: +4 = 1), so ReadResponse
//    (0x0810033C) asks GenericSlotFactory (0x080FF4E0) for a quarter of Content-Length + 0x13: the app (1 065 487 B)
//    starts in a Generic300k slot, and each 1460-byte chunk is appended (0x0811724E) to the holder chain; a full holder
//    takes one more slot of its class (grow, e.g. 0x080FC41C: up to 5 tries to evict LRU pictures, else NULL, and the
//    append comes back short: "Failed to append http chunk!" = Out of memory). No heap realloc: the slot pools are
//    fixed arrays made at boot. So the app needs 4 Generic300k slots free or evictable (16 in all; our heroes and
//    other 139-300 kB pictures live there, and a picture still on a built screen cannot be evicted), the recovery 3-4
//    of Generic139k and the bootloader 4 of Generic64k, all held at once until the restart.
//  - `hold()`: true while an install is under way or due (docked, versions differ): brain.js and ui.js then send no
//    gzip, no warm-up, predict or ahead pictures and layouts, so the remote's memory is as free as it can be.
export const FAIL_HOLD = 24 * 3600_000;
// 21 Dec (v12 failed like v11; review in docs/FIRMWARE-V12.md §7): the app download chains four Generic300k slots, and
// at 20:31 the remote could get only one or two of them after hours of use. At a genuine boot nothing of the interface
// is loaded yet, so an install is now also offered there (`bootStart`):
//  - A genuine boot is told by its order (remote.log, 21 Dec 09:29 and 16:47): a gui_xml WITHOUT a query (the connect
//    probe), checkAirkey and the manifest, then within seconds a gui_xml WITH ?serial=…&appversion=… and NO guidata
//    poll in between. A reconnect (wake, Wi-Fi back) has the probe and the manifest but no serial fetch; ReloadGUI and
//    Settings > Reload have the serial fetch but polls before it. So: serial fetch, a probe less than BOOT_SPAN before,
//    no poll since.
//  - At that boot brain.js serves a small gui_xml (no pictures, well under the 300 kB slot class) and the first guidata
//    carries the trigger (tr2version = offered); the manifest window works as before; no warm-up, layouts or pictures
//    while it is open (hold).
//  - Dock: the remote does not tell us whether it is charging (the boot's query has serial, versions and hwversion
//    only), and a boot ends any run of polls, so `docked()` cannot hold at a boot. Two ways in:
//      automatic: the remote was seen docked (docked() true) less than BOOT_DOCKED before the boot's probe, so it was
//        restarted where it sat (a crash or a power cut on the dock). All the usual limits apply (switch, retries,
//        3 a day, FAIL_HOLD after a failure).
//      armed by hand: data/brain/fw-boot holds the offered build's word (e.g. `v12`), written less than BOOT_ARM ago and
//        not used yet: the person restarts the remote on its dock. This lifts the retry limits and FAIL_HOLD for that
//        one boot (the switch, the versions and the file checks still apply). One boot per writing of the file.
//  - After a failure (`fail`) or a boot window that ended without an install, the remote is left on NEEO's own
//    startup interface ("Hi! Nice to meet you") or on the small one: `takeReload()` asks brain.js to push ReloadGUI()
//    once, so it fetches our full interface again.
export const BOOT_SPAN = 90_000;
export const BOOT_DOCKED = 5 * 60_000;
export const BOOT_ARM = 30 * 60_000;
export const LATE_LOG = 20 * 60_000;
// 21 Dec, 21:15 (the boot install never armed: the POWER-hold boot sent no serial fetch, and a manifest that said 0.54.10
// with v12's crc made the start-up integrity check download the app every 5 s): INSTALL MODE, armed by hand.
//  - data/brain/fw-install holds a build word with its own version (v10 on), written less than INSTALL_ARM ago and not
//    used yet; the switch fw-auto not off; the build's files pass the checks (servable).
//  - While armed, every gui_xml to the remote is the small install one (brain.js), with or without a query. Once one has
//    gone (`installGui`), the manifest and every guidata say the armed build's version, and brain.js serves that build's
//    crc. Before that (the remote still has our full interface and pictures) nothing is offered: a wake's manifest or a
//    poll must not start the download there. So: arm, then restart the remote on its dock.
//  - It survives the remote's restarts (kept in fw-auto.json). Success: a start that reports the armed version.
//    Failure: a second whole app download, or INSTALL_MAX armed without success: disarmed at once, the manifest and
//    guidata say the running build again, and the next guidata pushes ReloadGUI().
export const INSTALL_ARM = 30 * 60_000;
export const INSTALL_MAX = 10 * 60_000;   // the remote's error log arrives minutes after the window closed (2 to 5 seen)
// 21 Dec, 21:45 and 21:51 (install mode worked, the download did not: a v10 app keeps one Generic300k slot more than v8
// from boot, its start-up logo; FIRMWARE-V13.md): the RECOVERY OFFER, for an install through the bootloader menu's
// recovery mode (stock recovery 1.1.14, its own memory: it never asks for gui_xml or guidata, so install mode never
// offers it anything).
//  - data/brain/fw-recovery holds a build word with its own version (v10 on), written less than RECOVERY_ARM ago and not
//    used yet; the switch fw-auto not off; not the running version; the build's files pass the checks (servable).
//  - While armed, EVERY manifest gets that build's version and crc (the recovery has no serial to show). 22 Dec 19:49
//    (the v13 install): a guard that gave the running version to a manifest asked less than a minute after the app's
//    last poll gave the recovery's first manifest v10's crc (55 s after the POWER hold) while the image files were
//    v13's, and its first try failed its checks. There is no time window any more. What tells them apart is logged:
//    the recovery asks the manifest with no gui_xml probe before it (its pattern that night: neeo.xml twice, then the
//    three images; no checkAirkey, gui_xml or guidata), the app's start asks gui_xml, checkAirkey, then neeo.xml. An app
//    that gets the offer starts NEEO's own update path to the same build: from v13 on that is the normal route.
//  - The whole app image of that build went (the response finished): the manifest keeps offering it until the remote's
//    next start reports a version, so the new app's start-up integrity check sees its own version and crc (not the old
//    build's, which would start an update back). That start ends it: the offered version = installed (fw-running
//    follows, brain.js); another version = failed, the running build is served again.
//  - Ends by itself RECOVERY_MAX after arming without a download, or RECOVERY_MAX after the download without a start;
//    also after RECOVERY_GETS whole app downloads (the recovery's "try again", or an app looping).
//  - The recovery and bootloader files are the stock ones whatever is offered (fwpatch.js gate, pinned sha256).
export const RECOVERY_ARM = 30 * 60_000;
export const RECOVERY_MAX = 30 * 60_000;
export const RECOVERY_GETS = 4;
export const BOOT_STEP = 5_000;   // a manifest this soon after a gui_xml probe from the remote: the app's start
export function createFwAuto({ file = null, now = () => Date.now(), log = () => {}, enabled = () => true, servable = () => null, fallbackRunning = () => null, busy = () => null, bootWord = () => null, installWord = () => null, recoveryWord = () => null } = {}) {
  let st = { running: null, ip: null, serial: null, tries: [], armedAt: 0, armedFor: null, armedBuild: null, done: null, failed: [], appGets: 0, boot: false, bootTrigger: false, bootUsed: 0, reloadDue: false, inst: null, installUsed: 0, rec: null, recoveryUsed: 0 };
  if (file) try { st = { ...st, ...JSON.parse(readFileSync(file, 'utf8')) }; } catch { /* none yet */ }
  const polls = [];
  let lastAction = 0, probeAt = 0, pollsSinceProbe = 0, dockedSeen = 0;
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
  let instSaid = '';
  const instSay = (l) => { if (l !== instSaid) { instSaid = l; log(l); } };
  function instFail(why, t) {
    log(`INSTALL MODE FAILED: ${st.inst.build} (${st.inst.v}): ${why}. Disarmed: the manifest and guidata say the running ${running()} again (its crc), and the next guidata asks the remote to reload our interface.`);
    st.failed = [...(st.failed ?? []).filter((x) => t - x.at < FAIL_HOLD), { v: st.inst.v, build: st.inst.build, why: `install mode: ${why}`, at: t }];
    st.inst = null; st.reloadDue = true; save();
  }
  /** The armed install mode { build, v, at, gui, appGets }, or null; arms from data/brain/fw-install, ends on timeout. */
  function inst(t = now()) {
    if (rec(t)) return null;
    if (st.inst) {
      if (t - st.inst.at >= INSTALL_MAX) instFail(`${INSTALL_MAX / 60_000} minutes without the remote starting with ${st.inst.v}`, t);
      return st.inst;
    }
    const w = installWord();
    if (!w || !w.word || w.at === st.installUsed) return null;
    if (!Object.hasOwn(FW_VERSIONS, w.word)) { instSay(`INSTALL MODE: data/brain/fw-install says "${w.word}", not a build with its own version (${Object.keys(FW_VERSIONS).join(', ')}): ignored`); return null; }
    if (t - w.at >= INSTALL_ARM) { instSay(`INSTALL MODE: data/brain/fw-install (${w.word}) is older than ${INSTALL_ARM / 60_000} minutes: ignored (write it again)`); return null; }
    if (!enabled()) { instSay('INSTALL MODE: not armed: switched off (data/brain/fw-auto)'); return null; }
    const v = FW_VERSIONS[w.word];
    if (v === running()) { instSay(`INSTALL MODE: not armed: the remote already runs ${w.word} (${v})`); return null; }
    const no = servable(w.word); if (no) { instSay(`INSTALL MODE: not armed yet: ${no}`); return null; }
    st.inst = { build: w.word, v, at: t, gui: false, appGets: 0 }; st.installUsed = w.at; st.reloadDue = false;
    st.armedFor = null; st.armedBuild = null; st.armedAt = 0; st.boot = false; st.bootTrigger = false; // no other window meanwhile
    save();
    log(`INSTALL MODE: armed for ${w.word} (${v}); the remote runs ${running()}. Every gui_xml gets the small install one; once it has gone, the manifest and guidata offer ${v}. Restart the remote on its dock. Ends by itself after ${INSTALL_MAX / 60_000} minutes.`);
    return st.inst;
  }

  let recSaid = '';
  const recSay = (l) => { if (l !== recSaid) { recSaid = l; log(l); } };
  function recEnd(why, t, failed = true) {
    const r = st.rec;
    log(`RECOVERY OFFER ${failed ? 'FAILED' : 'ENDED'}: ${r.build} (${r.v}): ${why}. Disarmed: every manifest says the running ${running()} again (its crc).`);
    if (failed) st.failed = [...(st.failed ?? []).filter((x) => t - x.at < FAIL_HOLD), { v: r.v, build: r.build, why: `recovery offer: ${why}`, at: t }];
    st.rec = null; st.reloadDue = true; save();
  }
  /** The armed recovery offer { build, v, at, gets, fetched }, or null; arms from data/brain/fw-recovery (see RECOVERY_ARM). */
  function rec(t = now()) {
    if (st.rec) {
      const r = st.rec;
      if (!r.fetched && t - r.at >= RECOVERY_MAX) recEnd(`${RECOVERY_MAX / 60_000} minutes without a whole download of the app image`, t);
      else if (r.fetched && t - r.fetched >= RECOVERY_MAX) recEnd(`${RECOVERY_MAX / 60_000} minutes after the download without a start of the remote's app`, t);
      return st.rec;
    }
    const w = recoveryWord();
    if (!w || !w.word || w.at === st.recoveryUsed) return null;
    if (!Object.hasOwn(FW_VERSIONS, w.word)) { recSay(`RECOVERY OFFER: data/brain/fw-recovery says "${w.word}", not a build with its own version (${Object.keys(FW_VERSIONS).join(', ')}): ignored`); return null; }
    if (t - w.at >= RECOVERY_ARM) { recSay(`RECOVERY OFFER: data/brain/fw-recovery (${w.word}) is older than ${RECOVERY_ARM / 60_000} minutes: ignored (write it again)`); return null; }
    if (!enabled()) { recSay('RECOVERY OFFER: not armed: switched off (data/brain/fw-auto)'); return null; }
    const v = FW_VERSIONS[w.word];
    if (v === running()) { recSay(`RECOVERY OFFER: not armed: the remote already runs ${w.word} (${v})`); return null; }
    const no = servable(w.word); if (no) { recSay(`RECOVERY OFFER: not armed yet: ${no}`); return null; }
    if (st.inst) log(`INSTALL MODE: ended for ${st.inst.build}: the recovery offer replaces it`);
    st.rec = { build: w.word, v, at: t, gets: 0, fetched: 0 }; st.recoveryUsed = w.at; st.reloadDue = false; st.inst = null;
    st.armedFor = null; st.armedBuild = null; st.armedAt = 0; st.boot = false; st.bootTrigger = false; // no other window meanwhile
    save();
    log(`RECOVERY OFFER: armed for ${w.word} (${v}); the remote runs ${running()}. Every manifest now offers ${v} with its crc. Turn the remote off (POWER 15 s), then POWER + MUTE, then MENU (recovery mode). Ends by itself after ${RECOVERY_MAX / 60_000} minutes without a download.`);
    return st.rec;
  }
  /** Who asks this manifest, by the request pattern: the app's start (a gui_xml probe from the remote just before) or
   *  not (the recovery mode, or an app waking up). For the log only: every manifest gets the offer. */
  const recWho = (ip, t) => (isRemote(ip) && probeAt && t - probeAt < BOOT_STEP ? 'the app\'s start (gui_xml probe just before)' : 'no gui_xml probe before it: the recovery mode (or an app waking up)');

  function docked(t = now()) {
    const since = Math.max(lastAction, t - 10 * 60_000);
    const p = polls.filter((x) => x >= since);
    if (p.length < 3 || t - p[p.length - 1] > DOCK_GAP || t - lastAction < QUIET) return false;
    let first = 0;                                  // the latest unbroken run of polls (a restart leaves a gap)
    for (let i = 1; i < p.length; i++) if (p[i] - p[i - 1] > DOCK_GAP) first = i;
    return p.length - first >= 3 && p[p.length - 1] - p[first] >= DOCK_SPAN;
  }

  /** Why an install would not start now, or null when it would (the offered build `build`, version `want`). */
  function blocked(want, t = now(), build, { boot = false, byHand = false } = {}) {
    if (!enabled()) return 'switched off (data/brain/fw-auto)';
    if (!goodVersion(want)) return 'no offered version';
    if (want === running()) return 'the remote already runs this version';
    if (armed(t)) return 'an install is under way';
    if (rec(t)) return 'the recovery offer is armed (data/brain/fw-recovery)';
    if (byHand) { if (build !== undefined) { const no = servable(build); if (no) return no; } return null; }
    st.tries = st.tries.filter((x) => t - x.at < 86_400_000);
    const mine = st.tries.filter((x) => x.v === want);
    if (mine.length >= PER_DAY) return `tried ${PER_DAY} times today`;
    if (mine.length && t - mine[mine.length - 1].at < RETRY) return 'tried less than 30 minutes ago';
    const bad = (st.failed ?? []).find((x) => x.v === want && t - x.at < FAIL_HOLD);
    if (bad) return `its last install failed (${bad.why}): not offered by itself again before ${new Date(bad.at + FAIL_HOLD).toISOString()}`;
    if (boot) { if (!dockedSeen || t - dockedSeen > BOOT_DOCKED) return 'a boot not seen on the dock (write the build word to data/brain/fw-boot to install at the next boot)'; }
    else {
      if (!docked(t)) return 'waiting for the remote to sit on its dock';
      const b = busy(t); if (b) return b;
    }
    if (build !== undefined) { const no = servable(build); if (no) return no; }
    return null;
  }

  return {
    running,
    docked,
    armed,
    blocked,
    /** A guidata poll from the remote. */
    poll(ip, t = now()) {
      if (!isRemote(ip)) return;
      polls.push(t); pollsSinceProbe++;
      while (polls.length && t - polls[0] > 10 * 60_000) polls.shift();
      if (docked(t)) dockedSeen = t;
    },
    /** A gui_xml without a query from the remote's address: the connect probe of a boot or a reconnect. */
    probe(ip, t = now()) { if (!isRemote(ip)) return; probeAt = t; pollsSinceProbe = 0; },
    /** A gui_xml with ?serial (after `started`): when it is a genuine boot and an install is wanted, open the install
     *  window now (true: brain.js serves the small gui_xml and the first guidata carries the trigger). */
    bootStart(build, want, ip, t = now()) {
      if (!isRemote(ip) || rec(t) || inst(t)) return false;
      const genuine = probeAt && t - probeAt < BOOT_SPAN && pollsSinceProbe === 0;
      probeAt = 0;
      if (!genuine || !goodVersion(want) || want === running()) return false;
      const w = bootWord();
      const byHand = !!w && w.word === build && t - w.at < BOOT_ARM && w.at !== st.bootUsed;
      if (w && w.word && !byHand && w.at !== st.bootUsed) log(`firmware: a boot, but data/brain/fw-boot (${w.word}) ${w.word !== build ? `does not name the offered build ${build}` : t - w.at >= BOOT_ARM ? 'is older than 30 minutes' : 'was used'}`);
      const why = blocked(want, t, build, { boot: true, byHand });
      if (why) { log(`firmware: the remote booted (runs ${running()}); no install at this boot: ${why}`); return false; }
      if (byHand) st.bootUsed = w.at;
      st.armedAt = t; st.armedFor = want; st.armedBuild = build ?? 'stock'; st.appGets = 0; st.boot = true; st.bootTrigger = true; st.reloadDue = false;
      st.tries.push({ v: want, at: t, build: st.armedBuild, boot: true });
      save();
      log(`firmware: BOOT INSTALL: the remote booted (runs ${running()}, ${byHand ? 'armed by data/brain/fw-boot' : 'seen on its dock before the boot'}); offering ${st.armedBuild} (${want}) before its interface: a small gui_xml, the trigger in the first guidata, nothing else until it is done`);
      return true;
    },
    /** 24 Dec (Status): ms left while data/brain/fw-boot names `build` and arms the next boot, else 0. */
    bootArmed(build, t = now()) {
      const w = bootWord();
      if (!w?.word || w.word !== (build ?? 'stock') || w.at === st.bootUsed) return 0;
      return Math.max(0, w.at + BOOT_ARM - t);
    },
    /** True while a boot install's window is open: brain.js serves the small gui_xml. */
    bootInstall(t = now()) { return armed(t) && !!st.boot; },
    /** Once after a failed install or a boot window that ended without one: push ReloadGUI() (brain.js). */
    takeReload(t = now()) {
      if (st.armedFor && st.boot && !armed(t)) {
        log(`firmware: the boot install window for ${st.armedBuild} (${st.armedFor}) ended without an install (no download seen to its end): asking the remote to reload our interface`);
        st.armedFor = null; st.armedBuild = null; st.armedAt = 0; st.appGets = 0; st.boot = false; st.bootTrigger = false; st.reloadDue = true;
      }
      if (!st.reloadDue) return false;
      st.reloadDue = false; save();
      log('firmware: ReloadGUI() sent to the remote (it leaves NEEO\'s startup screens and fetches our interface)');
      return true;
    },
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
      if (st.rec) {
        const r = st.rec;
        if (v === r.v) {
          finished = r.build;
          log(`RECOVERY OFFER: ${r.build} installed (the remote starts with ${v}); back to normal service, the manifest names ${r.build}'s own crc`);
          st.done = { build: r.build, v, at: t, recovery: true }; st.rec = null;
        } else if (r.fetched) recEnd(`the remote started with ${v}, not ${r.v}, after the download`, t);
        else log(`RECOVERY OFFER: the remote's app started (runs ${v}); the offer waits for the recovery mode`);
      } else if (st.inst && v === st.inst.v) {
        finished = st.inst.build;
        log(`INSTALL MODE: ${st.inst.build} installed (the remote starts with ${v}); back to normal service`);
        st.done = { build: st.inst.build, v, at: t }; st.inst = null;
      } else if (st.armedFor && v === st.armedFor && t - st.armedAt < WINDOW + 20 * 60_000) {
        finished = st.armedBuild;
        log(`firmware: the remote started with ${v}: the install of ${st.armedBuild} is done`);
        st.done = { build: st.armedBuild, v, at: t }; st.armedFor = null; st.armedBuild = null; st.armedAt = 0; st.boot = false; st.bootTrigger = false;
      } else if (was !== v) log(`firmware: the remote reports app version ${v} (was ${was ?? 'not known'})`);
      save();
      return finished;
    },
    /** The tr2version for this guidata answer: the running version, or once, the offered one (the trigger). */
    tr2version(build, want, ip, t = now()) {
      if (rec(t)) return running();
      const m = inst(t);
      if (m) return isRemote(ip) && m.gui ? m.v : running();
      if (isRemote(ip) && st.bootTrigger && armed(t) && st.armedFor === want) {
        st.bootTrigger = false; save();
        log(`firmware: boot install: the first guidata carries tr2version ${want}`);
        return want;
      }
      if (!isRemote(ip) || blocked(want, t, build ?? null)) return running();
      st.armedAt = t; st.armedFor = want; st.armedBuild = build ?? 'stock'; st.appGets = 0; st.boot = false; st.bootTrigger = false;
      st.tries.push({ v: want, at: t, build: st.armedBuild });
      save();
      log(`firmware: the remote is on its dock and runs ${running()}; offering ${st.armedBuild} (${want}) for an install by itself`);
      return want;
    },
    /** The install went wrong: the window ends now, and this build waits FAIL_HOLD before it is offered again. */
    fail(why, t = now()) {
      if (!st.armedFor) return false;
      log(`FIRMWARE INSTALL FAILED: ${st.armedBuild} (${st.armedFor}): ${why}. The install window is closed (the manifest says ${running()} again) and ${st.armedBuild} is not offered by itself again for ${FAIL_HOLD / 3600_000} h. Delete "failed" in data/brain/fw-auto.json to try sooner.`);
      st.failed = [...(st.failed ?? []).filter((x) => t - x.at < FAIL_HOLD), { v: st.armedFor, build: st.armedBuild, why, at: t, ...(st.boot ? { boot: true } : {}) }];
      st.armedFor = null; st.armedBuild = null; st.armedAt = 0; st.appGets = 0; st.boot = false; st.bootTrigger = false;
      st.reloadDue = true; // the remote sits on NEEO's startup interface (Upgrade loads it): ReloadGUI on the next guidata
      save();
      return true;
    },
    /** The remote fetched the whole app image. A second fetch in one window means the first did not install. */
    appFetched(ip, t = now()) {
      const r = isRemote(ip) ? rec(t) : null;   // 22 Dec (security review): only the remote's own fetches count
      if (r) { r.gets++; save(); if (r.gets >= RECOVERY_GETS) recEnd(`the app image was fetched ${r.gets} times`, t); return; }
      const m = isRemote(ip) ? inst(t) : null;
      if (m) { m.appGets++; save(); if (m.appGets >= 2) instFail(`the remote fetched the app image ${m.appGets} times (the first download did not install)`, t); return; }
      if (!isRemote(ip) || !armed(t)) return;
      st.appGets = (st.appGets ?? 0) + 1; save();
      if (st.appGets >= 2) this.fail(`the remote fetched the app image ${st.appGets} times in one window (the first download did not install)`, t);
    },
    /** The whole app image of `build` went to `ip` (a full answer, no Range, finished: brain.js). Only the remote's address. */
    appDone(ip, build, t = now()) {
      const r = isRemote(ip) ? rec(t) : null;
      if (!r || build !== r.build || r.fetched) return;
      r.fetched = t; save();
      log(`RECOVERY OFFER: the whole ${r.build} app image went to ${norm(ip)}; every manifest keeps offering ${r.v} (its crc) until the remote's app starts and reports its version`);
    },
    /** The recovery offer, or null (see RECOVERY_ARM above). */
    recovery(t = now()) { return rec(t); },
    /** The remote's own log upload (guilogger), while a window is open: its download failures end the window. */
    remoteLog(text, ip, t = now()) {
      if (!isRemote(ip)) return;
      const m = /Giving up: Out of memory|Failed to append (gzip )?http chunk|Could not allocate memory for response|Failed to download (NEEO|recovery|bootloader) image|wifi_memoryErr=[1-9]\d*/.exec(String(text));
      if (!m) return;
      if (st.rec) { log(`RECOVERY OFFER: the remote's log says "${m[0]}"`); return; }
      if (st.inst) { log(`INSTALL MODE: the remote's log says "${m[0]}"`); return; }
      if (armed(t)) { this.fail(`the remote says "${m[0]}"`, t); return; }
      // 21 Dec: the remote uploads its log minutes after the window closed (19:12 for 19:09, 20:35 for 20:31): its
      // reason is kept with the failure, or makes one if the window ran out without a verdict
      const last = st.tries[st.tries.length - 1];
      if (!last || t - last.at > WINDOW + LATE_LOG) return;
      const f = [...(st.failed ?? [])].reverse().find((x) => x.v === last.v && x.at >= last.at);
      if (f) { if (!f.remote) { f.remote = m[0]; save(); log(`firmware: the remote's own log confirms the failed install of ${f.build} (${f.v}): "${m[0]}"`); } return; }
      st.failed = [...(st.failed ?? []).filter((x) => t - x.at < FAIL_HOLD), { v: last.v, build: last.build ?? last.v, why: `the remote says "${m[0]}" (its log came after the window)`, remote: m[0], at: t }];
      save();
      log(`FIRMWARE INSTALL FAILED: ${last.v}: the remote's log, uploaded after the window, says "${m[0]}". Not offered by itself again for ${FAIL_HOLD / 3600_000} h.`);
    },
    /** True while an install is under way or would start but for the remote's memory being busy (see hold above). */
    hold(want, t = now()) {
      if (rec(t) || inst(t)) return true;
      if (armed(t)) return true;
      return enabled() && goodVersion(want) && want !== running() && docked(t) && !(st.failed ?? []).some((x) => x.v === want && t - x.at < FAIL_HOLD);
    },
    /** The <v> for a manifest served now: the offered version inside an install window, else the running one. */
    manifestVersion(want, ip, t = now()) {
      const r = rec(t);
      if (r) { if (want === r.v) recSay(`RECOVERY OFFER: manifest ${r.v} to ${norm(ip)}: ${recWho(ip, t)}`); return want === r.v ? r.v : running(); }
      const m = inst(t);
      if (m) return isRemote(ip) && m.gui && want === m.v ? want : running();
      return isRemote(ip) && armed(t) && st.armedFor === want ? want : running();
    },
    /** Install mode, or null (see INSTALL_ARM above). */
    install(t = now()) { return inst(t); },
    /** The small install gui_xml went to the remote: from now on the armed build is offered. */
    installGui(t = now()) { const m = inst(t); if (m && !m.gui) { m.gui = true; save(); log(`INSTALL MODE: the small install gui_xml went; offering ${m.build} (${m.v}) in the manifest and guidata`); } },
    /** The build whose files (crc) a manifest may name now: install mode's (once its gui went), an auto window's, else
     *  undefined = the running build (brain.js); 'stock' = stock. Never fw-patch's outside a window: the start-up integrity check would see
     *  another crc than its own image and download the app at every start (21 Dec 21:15). */
    servedBuild({ ip, kind } = {}, t = now()) {
      const r = rec(t);
      if (r) return r.build;   // the manifest and the image files: always the offered build's (22 Dec: never one without the other)
      const m = inst(t); if (m) return m.gui ? m.build : undefined; return armed(t) ? st.armedBuild : undefined;
    },
    /** True while an install may be restarting the remote (the crash guard waits). */
    installing(t = now()) { return !!rec(t) || !!inst(t) || (!!st.armedFor && t - st.armedAt < WINDOW + 10 * 60_000); },
    state(t = now()) { return { running: running(), reported: st.running, ip: st.ip, docked: docked(t), armed: armed(t), boot: armed(t) && !!st.boot, install: st.inst ? { ...st.inst } : null, recovery: st.rec ? { ...st.rec } : null, armedBuild: st.armedBuild, armedAt: st.armedAt || null, done: st.done, tries: st.tries.length, failed: st.failed ?? [] }; }
  };
}

/** guidata with its <version tr2version="…"> set to `v` (nothing else touched). */
export function withTr2version(xml, v) {
  if (!goodVersion(v)) return xml;
  return xml.replace(/(<version\b[^>]*\btr2version=")[^"]*(")/, `$1${v}$2`);
}

/** 24 Dec: the install's step for the setup page's Status, in plain words: { step, text, next }.
 *  step: none (nothing to install) | done | manual (same version: by hand) | off | confirm | checking | waiting |
 *  installing | failed. `f`: { pending (word or null), running (word), possible, on, confirm, want, waiting (blocked's
 *  why), state (fwAuto.state()), bootLeft (ms, bootArmed), check (servable state: ok, why, checking) }. */
export function fwStep({ pending = null, running = null, possible = false, on = true, confirm = null, want = null, waiting = null, state: st = {}, bootLeft = 0, check = null }, t = Date.now()) {
  const SHOWS = 'The remote shows "Preparing firmware upgrade", then the NEEO logo, and restarts by itself: about 2 minutes. Leave it alone until then.';
  const OFFON = 'leave the remote on its stand, or turn it off and on (hold POWER, choose Turn off, then press POWER to start it)';
  if (st.armed || st.install || st.recovery) {
    const b = st.install?.build ?? st.recovery?.build ?? st.armedBuild ?? pending;
    return { step: 'installing', text: `Installing ${b}.`, next: SHOWS };
  }
  if (!pending) {
    const d = st.done;
    if (d && t - d.at < 24 * 3600_000 && (!running || d.build === running)) return { step: 'done', text: `Done: the remote runs ${d.build}.`, next: null };
    return { step: 'none', text: null, next: null };
  }
  if (!possible) return { step: 'manual', text: `${pending} is not installed yet.`, next: 'It reports the same version as the running build, so it cannot install by itself: install it by hand (see Recovery in the README).' };
  if (!on) return { step: 'off', text: `${pending} is not installed: installing firmware by itself is switched off.`, next: 'Switch "Install firmware by itself" on below.' };
  const bad = [...(st.failed ?? [])].reverse().find((x) => x.v === want && t - x.at < FAIL_HOLD);
  if (bad && !bootLeft) return { step: 'failed', text: `The install of ${bad.build ?? pending} failed: ${bad.why}.`, next: `Press Install ${pending} to try again, then turn the remote off and on on its stand. If it fails again, see Recovery in the README.` };
  if (confirm) return { step: 'confirm', text: `${pending} is ready to install.`, next: `Press Install ${pending}, then ${OFFON}.` };
  if (check && check.ok === false) return { step: 'failed', text: `${pending} cannot be served: ${check.why}.`, next: 'Nothing installs until this is fixed: check the build named in data/brain/fw-patch, or name the running build there.' };
  if (check && check.ok === null && check.checking) return { step: 'checking', text: `Checking the ${pending} firmware files (a few seconds).`, next: null };
  const armed = bootLeft ? ` The next boot installs it (armed for ${Math.ceil(bootLeft / 60_000)} more minutes).` : '';
  return { step: 'waiting', text: `Waiting for the remote to install ${pending}.${armed}`, next: `To start: ${OFFON}.${waiting ? ` Now: ${waiting}.` : ''}` };
}
