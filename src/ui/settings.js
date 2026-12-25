// The Settings screen (23 Dec; the owner, of the stock one: "the UI is not great and it doesn't follow the other screens").
// Home's gear opens it. One of our list screens: the header with the back arrow and the title, one row a setting drawn
// as Home's and Rooms' rows are (src/ui/home.js homeRow: glyph, name, its state as words at the right, the amber bar
// while it needs you), the focus frame, arrows and OK, the foot line. Eight rows fit one page:
//   Reload          ReloadGUI() on the remote itself. Its state says how many changes wait for it.
//   Dock            Screen -> Awake -> Sleep (src/remoteprefs.js dockMode; Screen needs v18 and the docked screen set
//                   up). With the stall hold on: "Screen (held after a freeze)", and a press clears the hold.
//   Brain radio     On / Off (neeolink, firmware v7): the radio link to the old brain, needed only to pair again.
//   Camera picture  Tiny -> Smooth -> Balanced -> Sharp (src/live.js presets): applies at once. An option word in
//                   ui-options wins, and the row says so.
//   Theme           Auto -> Day -> Night.
//   Firmware        "v18, up to date", "v19 installs on the dock", or "v19 ready" with the foot saying to install it
//                   from the setup page. Status only (23 Dec security review): the remote's TriggerAction reaches us as
//                   a UDP datagram (remote.log: every action, none over HTTP), whose source anyone on the LAN can
//                   forge, so no action of the remote's may confirm a firmware install. Status's "Install vN" does,
//                   behind the setup page's login.
//   Problems        The last stall or crash alert (src/alerts.js) and when, or "None". OK clears it (and, for the stall,
//                   the docked screen's hold). Accepted over the same unauthenticated channel as every other action
//                   (lights, the TV, the old radio and dock switches): at worst a forged one hides a notice until the
//                   next stall, or lets the docked screen back after a freeze.
//   About           The brain's About screen as ui.js makes it (systeminfo).
// What the remote reads only with a gui_xml (the dock's appConfig, neeolink, the theme) is stored at once and shown as
// chosen, with "on reload": one Reload applies them all, rather than a reload a press (each one takes the remote out of
// Settings). Every row's words are native text in the live area, so a press changes them in the next answer.
// The setup page's Status sets the same things (src/admin), and Home Assistant's remote device shows the dock mode.
import { livePrefs, LIVE_PRESETS } from '../live.js';
import { theme } from '../theme.js';
import { ha } from '../ha.js';
import { TIMEZONE } from '../config.js';
import { dockHeld, dockRelease } from '../dock.js';
import { dockMode, dockModeText, livePresetChosen, livePresetSet, nextLive, themeChoice, themeChoiceSet, nextTheme, radioApplied, weatherOn, weatherSet } from '../remoteprefs.js';

export const SETTINGS_ROWS = ['reload', 'dock', 'radio', 'live', 'theme', 'weather', 'fw', 'problems', 'about'];
export const SETTINGS_START = 1;   // the Dock row: a stray OK on opening never reloads
const ROW_H = 64, GAP = 8; // 25 Dec: 64 (was 72) so nine rows fit above the foot
const cap1 = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

// What brain.js knows (the firmware on offer, the alerts): set once by brain.js, shared by the remote's ui.js and the
// viewer's copy. fw() -> { running: 'v18' | 'stock' | null, ready: word waiting for its Install on the setup page or
// null, coming: word that installs by itself or null }; alerts() -> the active alerts ({ key, title, text, since });
// clearAlert(key, why). Deliberately no way to confirm an install from here (see Firmware above).
let DEPS = { fw: () => ({ running: null, ready: null, coming: null }), alerts: () => [], clearAlert: () => {} };
export const setSettingsDeps = (d) => { DEPS = { ...DEPS, ...d }; };

/** The rows' words now: { key: { name, state, on, hint } } (state as the row shows it; on = the amber bar). */
export function settingsState({ radioOn, themeLocked = 'night' } = {}) {
  const dm = dockMode.state();
  const pend = (p) => (p ? ', on reload' : ''); // (a middle dot becomes a dash on the remote: asc)
  const radio = radioOn(), radioPend = radioApplied() != null && radioApplied() !== radio;
  const lp = livePrefs(), chosen = livePresetChosen(), byWord = lp.from === 'ui-options';
  const liveName = lp.name.replace(/\*$/, '');
  const tc = themeChoice(), want = tc === 'auto' ? (ha.connected ? theme().name : themeLocked) : tc, themePend = want !== themeLocked;
  const f = DEPS.fw();
  const al = [...DEPS.alerts()].sort((a, b) => b.since - a.since)[0];
  const at = (t) => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: TIMEZONE });
  const waiting = [dm.pending, radioPend, themePend].filter(Boolean).length;
  const rows = {
    reload: { name: 'Reload', state: waiting ? `${waiting} change${waiting > 1 ? 's' : ''} waiting` : '', on: waiting > 0, hint: 'OK: load the screens again' },
    dock: { name: 'Dock', state: dockModeText(dm) + pend(dm.pending), on: dm.held,
      hint: dm.held ? 'OK: the docked screen again (clears the hold)' : dm.available.includes('screen') ? 'Screen: clock and music. Awake: dark, wakes at once' : 'Awake: dark, wakes at once. Sleep: as stock' },
    radio: { name: 'Brain radio', state: (radio ? 'On' : 'Off') + pend(radioPend), on: false, hint: 'The radio link to the old brain: needed only to pair again' },
    live: { name: 'Camera picture', state: byWord ? `${cap1(liveName)} (option)` : cap1(liveName), on: false,
      hint: lp.capped ? 'Shown at 288 x 216: larger needs firmware v20' : byWord ? 'Set by an option word in ui-options: it wins' : chosen ? 'Live picture: smaller is steadier. Applies at once' : 'Live picture: smaller is steadier (from the config)' },
    theme: { name: 'Theme', state: (tc === 'auto' ? `Auto (${themeLocked === 'day' ? 'day' : 'night'})` : cap1(tc)) + pend(themePend), on: false, hint: 'Auto follows the sun' },
    weather: { name: 'Weather', state: weatherOn() ? 'On' : 'Off', on: false, hint: 'The banner shows the weather. Applies at once' },
    fw: { name: 'Firmware', state: f.ready ? `${f.ready} ready` : f.coming ? `${f.coming} installs on the dock` : `${f.running && f.running !== 'stock' ? f.running : 'Stock'}, up to date`,
      on: !!f.ready, hint: f.ready ? `Install it from the setup page: Status, Install ${f.ready}` : f.coming ? 'It installs while the remote sleeps on its dock' : '' },
    problems: { name: 'Problems', state: al ? `${cap1(al.title)} ${at(al.since)}` : 'None', on: !!al, hint: al ? 'OK: clear it' : '' },
    about: { name: 'About', state: '', on: false, hint: '' }
  };
  return rows;
}

export function settingsScreen(k) {
  const { P, TA, GO, S, HOME, nb, foot, withNative, VOLKEYS, grid, logger, radioOn, radioSet, homeChanged } = k;
  const ROWS = grid(SETTINGS_ROWS.length, 1, P, 8, 448, ROW_H, 0, GAP);
  const GLYPH = { reload: 'refresh', dock: 'home', radio: 'playing', live: 'camera', theme: 'sun', weather: 'cloud', fw: 'cog', problems: 'bellring', about: 'apps' };
  const click = (key) => (key === 'reload' ? 'ReloadGUI()' : key === 'about' ? GO('systeminfo', 1) : TA(`zzset.ok.${SETTINGS_ROWS.indexOf(key)}`));
  const now = () => settingsState({ radioOn, themeLocked: S.theme });

  const screen = {
    title: 'Settings', sid: 'settings', parent: ['home', 0], start: SETTINGS_START,
    stops: ROWS.map((r, i) => ({ ...r, ok: click(SETTINGS_ROWS[i]) })),
    keys: { ...VOLKEYS },
    live() {
      const st = now(), els = [];
      SETTINGS_ROWS.forEach((key, i) => {
        const r = ROWS[i], s = st[key];
        if (withNative()) els.push(...HOME.homeRow(r.y, r.w, GLYPH[key], s.name, s.state, s.on, click(key), undefined, ROW_H));
        else els.push(nb(r.x, r.y, r.w, r.h, s.state ? `${s.name}: ${s.state}` : s.name, click(key), { primary: s.on }));
      });
      // the foot explains the row the focus is on (the server knows it from the copy's onLoad)
      const top = S.stack[S.stack.length - 1], fk = top?.name === 'settings' ? top.k : SETTINGS_START;
      els.push(foot(st[SETTINGS_ROWS[fk]]?.hint ?? ''));
      return els;
    }
  };

  /** OK on a row (zzset.ok.<i>). Returns true when it was one. */
  function action(i) {
    const key = SETTINGS_ROWS[i];
    if (key === 'dock') { const st = dockMode.cycle(); logger(`settings: dock ${st.chosen}${st.pending ? ' (on reload)' : ''}`); return true; }
    if (key === 'radio') { radioSet(!radioOn(), { reload: false }); return true; }
    if (key === 'live') {
      const lp = livePrefs(), cur = livePresetChosen() ?? (lp.name.replace(/\*$/, '') in LIVE_PRESETS ? lp.name.replace(/\*$/, '') : 'smooth');
      const next = livePresetSet(nextLive(cur));
      logger(`settings: camera picture ${next}${lp.from === 'ui-options' ? ' (an option word in ui-options still wins)' : ''}`);
      return true;
    }
    if (key === 'theme') { const t = themeChoiceSet(nextTheme(themeChoice())); logger(`settings: theme ${t} (on reload)`); return true; }
    if (key === 'weather') { const on = weatherSet(!weatherOn()); logger(`settings: banner weather ${on ? 'on' : 'off'}`); homeChanged?.(); return true; }
    if (key === 'fw') { logger('settings: Firmware is status only on the remote (its actions come over UDP): install from the setup page'); return true; }
    if (key === 'problems') {
      for (const a of DEPS.alerts()) {
        DEPS.clearAlert(a.key, 'cleared on the remote (Settings)');
        if (a.key === 'stall' && dockHeld()) { dockRelease(); logger('settings: the docked screen\'s stall hold cleared with the alert'); }
      }
      return true;
    }
    return false;
  }
  return { screen, action, rows: ROWS };
}
