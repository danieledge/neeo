// npm test     The remote's Settings screen (src/ui/settings.js) and the choices behind it (src/remoteprefs.js): the dock
// mode's three modes, its default and the migration from the old dock-awake switch, firmware below v18, the stall hold,
// appConfig per mode (src/dock.js dockAppConfig), the camera picture and theme choices, the Firmware and Problems
// rows, the setup page's routes and Home Assistant's Dock mode sensor, and the Settings screen in our gui_xml.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createDockMode, dockModeDefault, dockModesFor, nextDockMode, dockModeText, nextLive, nextTheme, livePresetChosen, livePresetSet, themeChoice, themeChoiceSet } from '../src/remoteprefs.js';
import { dockAppConfig, dockHeld, dockHold, dockRelease } from '../src/dock.js';
import { livePrefs } from '../src/live.js';
import { settingsScreen, settingsState, setSettingsDeps, SETTINGS_ROWS, SETTINGS_START, FW_CONFIRM_MS } from '../src/ui/settings.js';
import { ENTITIES } from '../src/hasensors.js';
import { whatsOff } from '../src/statusoff.js';
import { execFileSync } from 'node:child_process';
import { at, scratch } from './snapshot/scratch.mjs';

/** One case of the reliability harness (test/snapshot/reliability.mjs) in a scratch tree: its JSON answer. */
function relCase(name) {
  const root = scratch({ config: { 'config.yaml': at('config.example.yaml') }, options: '' });
  try {
    const env = { PATH: process.env.PATH, HOME: root, TZ: 'Europe/London', LANG: 'C.UTF-8', NEEO_DRYRUN: '1', NEEO_THEME: 'night', MA_URL: 'http://ma.example', MA_TOKEN: 'settings',
      ATV_BRIDGE_URL: 'http://atv.example', SNAP_ROOT: root, SNAP_SCENARIO: 'music', SNAP_TIME: String(Date.parse('2026-12-20T20:30:00Z')), REL_CASE: name };
    return JSON.parse(execFileSync(process.execPath, [at('test', 'snapshot', 'reliability.mjs')], { env, cwd: root, encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] }).trim().split('\n').pop());
  } finally { rmSync(root, { recursive: true, force: true }); }
}

const tmp = () => mkdtempSync(path.join(tmpdir(), 'neeo-settings-'));
const CFG = { enabled: true, brightness: 'follow_room', min: 15, max: 70, level: 40, night_off: false, night_start: '23:00', night_end: '06:30' };
/** A dock mode on files of its own: { dm, dir, state: { fw, cfg, held } } */
function mk({ fw = 18, cfg = CFG, old } = {}) {
  const dir = tmp(), st = { fw, cfg, held: false }, lines = [];
  if (old !== undefined) writeFileSync(path.join(dir, 'dock-awake'), old);
  const dm = createDockMode({ file: path.join(dir, 'dock-mode'), oldFile: path.join(dir, 'dock-awake'), cfg: () => st.cfg, fw: () => st.fw,
    held: () => st.held, release: () => { st.held = false; }, log: (l) => lines.push(l) });
  return { dm, dir, st, lines, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('dock mode: the default from the config (Screen when set up and v18, else Awake, else Sleep by the old switch)', () => {
  assert.equal(dockModeDefault({ enabled: true, fw: 18 }), 'screen');
  assert.equal(dockModeDefault({ enabled: true, fw: 17 }), 'awake');
  assert.equal(dockModeDefault({ enabled: false, fw: 18 }), 'awake');
  assert.equal(dockModeDefault({ enabled: false, fw: 18, awake: false }), 'sleep');
  assert.equal(dockModeDefault({ enabled: true, fw: 18, awake: false }), 'screen', 'the docked screen set up wins over the old switch');
  assert.deepEqual(dockModesFor({ enabled: true, fw: 18 }), ['screen', 'awake', 'sleep']);
  assert.deepEqual(dockModesFor({ enabled: true, fw: 17 }), ['awake', 'sleep']);
  assert.deepEqual(dockModesFor({ enabled: false, fw: 19 }), ['awake', 'sleep']);
});

test('dock mode: migration reads the old dock-awake file once; nothing stored until a choice', () => {
  const m = mk({ cfg: null, old: 'off\n' });
  try {
    assert.equal(m.dm.chosen(), 'sleep');
    writeFileSync(path.join(m.dir, 'dock-awake'), 'on\n');
    assert.equal(m.dm.chosen(), 'sleep', 'read once');
    assert.equal(m.dm.stored(), null);
    assert.equal(existsSync(path.join(m.dir, 'dock-mode')), false, 'reading writes nothing');
    m.dm.set('awake');
    assert.equal(readFileSync(path.join(m.dir, 'dock-mode'), 'utf8'), 'awake\n');
    assert.equal(m.dm.chosen(), 'awake');
  } finally { m.done(); }
  const n = mk({ cfg: null }); // no old file: Awake
  try { assert.equal(n.dm.chosen(), 'awake'); } finally { n.done(); }
});

test('dock mode: a press cycles Screen -> Awake -> Sleep -> Screen; a bad word is refused', () => {
  const m = mk();
  try {
    assert.equal(m.dm.mode(), 'screen');
    assert.deepEqual([m.dm.cycle().mode, m.dm.cycle().mode, m.dm.cycle().mode, m.dm.cycle().mode], ['awake', 'sleep', 'screen', 'awake']);
    assert.throws(() => m.dm.set('dim'), /screen, awake or sleep/);
    assert.equal(nextDockMode('sleep', ['screen', 'awake', 'sleep']), 'screen');
    assert.equal(nextDockMode('screen', ['awake', 'sleep']), 'awake', 'a mode not offered: the first offered');
  } finally { m.done(); }
});

test('dock mode: below v18 Screen is not offered: Awake <-> Sleep, a stored Screen gives Awake, setting it is refused', () => {
  const m = mk({ fw: 17 });
  try {
    assert.equal(m.dm.mode(), 'awake');
    assert.deepEqual([m.dm.cycle().mode, m.dm.cycle().mode, m.dm.cycle().mode], ['sleep', 'awake', 'sleep']);
    assert.throws(() => m.dm.set('screen'), /needs firmware v18; the remote runs v17/);
    writeFileSync(path.join(m.dir, 'dock-mode'), 'screen\n'); // stored while it ran v18
    assert.deepEqual([m.dm.chosen(), m.dm.mode()], ['screen', 'awake']);
    assert.equal(m.dm.cycle().mode, 'sleep', 'the next of what it gets');
    m.st.fw = 18; m.st.cfg = { ...CFG, enabled: false };
    assert.throws(() => m.dm.set('screen'), /docked screen set up/);
  } finally { m.done(); }
});

test('dock mode: the stall hold forces Screen down to Awake; the row says so and a press clears the hold', () => {
  const m = mk();
  try {
    m.st.held = true;
    const st = m.dm.state();
    assert.deepEqual([st.chosen, st.mode, st.held], ['screen', 'awake', true]);
    assert.equal(dockModeText(st), 'Screen (held after a freeze)');
    const after = m.dm.cycle();
    assert.equal(m.st.held, false, 'the press cleared the hold');
    assert.deepEqual([after.chosen, after.mode, after.held], ['screen', 'screen', false], 'and did not move on');
    // Awake chosen: the hold does not show (it changes nothing)
    m.dm.set('awake'); m.st.held = true;
    assert.equal(m.dm.state().held, false);
    // Screen chosen on purpose (the setup page) also ends it
    m.dm.set('screen');
    assert.equal(m.st.held, false);
  } finally { m.done(); }
  // the real hold file: dockRelease deletes it
  const dir = tmp(), f = path.join(dir, 'hold');
  try { dockHold('test', f); assert.equal(dockHeld(f), true); dockRelease(f); assert.equal(dockHeld(f), false); dockRelease(f); } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('dock mode: a choice waits for the next gui_xml (pending), which marks it applied', () => {
  const m = mk();
  try {
    assert.equal(m.dm.state().pending, false, 'nothing built yet');
    m.dm.markApplied();
    assert.equal(m.dm.applied(), 'screen');
    m.dm.cycle();
    assert.deepEqual([m.dm.state().mode, m.dm.state().pending], ['awake', true]);
    assert.equal(dockModeText(m.dm.state()), 'Awake');
    m.dm.markApplied();
    assert.equal(m.dm.state().pending, false);
    assert.deepEqual(m.dm.cfgFor('screen'), { ...CFG, enabled: true });
    assert.deepEqual(m.dm.cfgFor('awake'), { ...CFG, enabled: false });
  } finally { m.done(); }
});

test('dock mode: appConfig per mode (dockLcdOff and the v18 attributes, powerSaveTimeout parity, neeolink)', () => {
  const app = '<appConfig powerSaveTimeout="30" neeolink="true" projectId="1"/>';
  const at = (mode, fw = 18, radio = false) => dockAppConfig(app, { mode, radio, cfg: CFG, fw, tz: 'UTC', t: new Date('2026-12-23T12:00:00Z') });
  const attr = (x, k) => new RegExp(`\\s${k}="([^"]*)"`).exec(x)?.[1];
  const screen = at('screen'), awake = at('awake'), sleep = at('sleep');
  assert.deepEqual([attr(screen, 'dockLcdOff'), attr(screen, 'dockMin'), attr(screen, 'dockMax'), attr(screen, 'powerSaveTimeout')], ['0', '15', '70', '30'], 'Screen: lit, v8 wake off');
  assert.deepEqual([attr(awake, 'dockLcdOff'), attr(awake, 'dockMax'), attr(awake, 'powerSaveTimeout')], ['1', '', '31'], 'Awake: stock dark, odd');
  assert.deepEqual([attr(sleep, 'dockLcdOff'), attr(sleep, 'dockMax'), attr(sleep, 'powerSaveTimeout')], ['1', '', '30'], 'Sleep: stock dark, even');
  assert.equal(attr(at('awake', 18, true), 'neeolink'), 'true');
  assert.equal(attr(sleep, 'neeolink'), 'false');
  // an odd value to start with: Sleep makes it even
  assert.equal(attr(dockAppConfig('<appConfig powerSaveTimeout="31"/>', { mode: 'sleep', radio: true, cfg: CFG, fw: 18 }), 'powerSaveTimeout'), '30');
  // below v18: nothing of v18's
  const v17 = at('awake', 17);
  assert.equal(attr(v17, 'dockLcdOff'), undefined);
  assert.equal(attr(v17, 'powerSaveTimeout'), '31');
  // Screen with no dock_screen section: the attributes' own defaults are not invented; lit with what the config has
  assert.equal(attr(dockAppConfig(app, { mode: 'awake', radio: true, cfg: null, fw: 18 }), 'dockLcdOff'), '1');
});

test('camera picture: a stored preset wins over the config, the option words over it; the cycle order', () => {
  assert.deepEqual([livePrefs([], { preset: 'sharp', fps: 2 }, 'tiny').name, livePrefs([], { preset: 'sharp', fps: 2 }, 'tiny').from, livePrefs([], { preset: 'sharp', fps: 2 }, 'tiny').fps], ['tiny', 'settings', 0.5]);
  assert.deepEqual([livePrefs(['livesharp'], null, 'tiny').name, livePrefs(['livesharp'], null, 'tiny').from], ['sharp', 'ui-options']);
  assert.equal(livePrefs(['livefps=1'], null, 'tiny').fps, 1, 'a knob word over the stored preset');
  assert.equal(livePrefs([], { preset: 'balanced' }, null).name, 'balanced', 'nothing stored: the config');
  assert.equal(livePrefs([], null, 'bogus').name, 'smooth', 'a bad file: the default');
  assert.deepEqual(['tiny', 'smooth', 'balanced', 'sharp'].map(nextLive), ['smooth', 'balanced', 'sharp', 'tiny']);
  const dir = tmp(), f = path.join(dir, 'live-preset');
  try {
    assert.equal(livePresetChosen(f), null);
    livePresetSet('balanced', f); assert.equal(livePresetChosen(f), 'balanced');
    assert.throws(() => livePresetSet('huge', f));
    livePresetSet(null, f); assert.equal(livePresetChosen(f), null, 'null: back to the config');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('theme: Auto -> Day -> Night, stored; a bad file is Auto', () => {
  assert.deepEqual(['auto', 'day', 'night'].map(nextTheme), ['day', 'night', 'auto']);
  const dir = tmp(), f = path.join(dir, 'theme-choice');
  try {
    assert.equal(themeChoice(f), 'auto');
    themeChoiceSet('night', f); assert.equal(themeChoice(f), 'night');
    writeFileSync(f, 'purple'); assert.equal(themeChoice(f), 'auto');
    assert.throws(() => themeChoiceSet('purple', f));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Settings: the Firmware row needs two OKs within 10 s; Problems shows the last alert and OK clears it', () => {
  const confirmed = [], cleared = [], lines = [];
  let alerts = [{ key: 'fatal', title: 'crashed', text: 'x', since: Date.parse('2026-12-23T18:00:00Z') }, { key: 'stall', title: 'stopped polling', text: 'y', since: Date.parse('2026-12-23T20:07:00Z') }];
  let fw = { running: 'v18', ready: 'v19', coming: null };
  setSettingsDeps({ fw: () => fw, fwConfirm: () => { confirmed.push(fw.ready); const w = fw.ready; fw = { running: 'v18', ready: null, coming: w }; return w; },
    alerts: () => alerts, clearAlert: (k) => { cleared.push(k); alerts = alerts.filter((a) => a.key !== k); } });
  const grid = (n, cols, x0, y0, w, h, gx, gy) => Array.from({ length: n }, (_, i) => ({ x: x0, y: y0 + i * (h + gy), w, h }));
  const S = { stack: [], theme: 'night' };
  const set = settingsScreen({ P: 16, TA: (id) => `TriggerAction('${id}')`, GO: (id, d = 1) => `ChangeScreen('${id}',${d})`, S, HOME: { homeRow: (y, w, g, name, state, on) => [`${name}|${state}|${on}`] },
    nb: () => '', foot: (t) => `foot:${t}`, withNative: () => true, VOLKEYS: {}, grid, logger: (l) => lines.push(l), radioOn: () => false, radioSet: () => {} });
  const st = () => settingsState({ radioOn: () => false, themeLocked: 'night', fwArmed: null });
  assert.equal(st().fw.state, 'v19 ready: Install');
  assert.equal(st().fw.on, true);
  assert.match(st().problems.state, /^Stopped polling \d\d:\d\d$/, 'the latest alert, with its time');
  const fwRow = SETTINGS_ROWS.indexOf('fw'), probRow = SETTINGS_ROWS.indexOf('problems');
  set.action(fwRow);
  assert.deepEqual(confirmed, [], 'one OK only arms it');
  assert.ok(set.screen.live().some((x) => x === 'Firmware|OK again: install v19|true'), 'the row asks for the second OK');
  set.action(fwRow);
  assert.deepEqual(confirmed, ['v19']);
  assert.equal(st().fw.state, 'v19 installs on the dock');
  // a second OK after the window: armed again, not confirmed
  fw = { running: 'v18', ready: 'v20', coming: null };
  const realNow = Date.now;
  try {
    set.action(fwRow);
    Date.now = () => realNow() + FW_CONFIRM_MS + 1;
    set.action(fwRow);
    assert.deepEqual(confirmed, ['v19'], 'too late: only armed again');
  } finally { Date.now = realNow; }
  set.action(probRow);
  assert.deepEqual(cleared.sort(), ['fatal', 'stall']);
  assert.equal(st().problems.state, 'None');
  fw = { running: 'v18', ready: null, coming: null };
  assert.equal(st().fw.state, 'v18, up to date');
  fw = { running: 'stock', ready: null, coming: null };
  assert.equal(st().fw.state, 'Stock, up to date');
  setSettingsDeps({ fw: () => ({ running: null, ready: null, coming: null }), fwConfirm: () => null, alerts: () => [], clearAlert: () => {} });
});

test('Settings: the screen: id settings, eight rows, starts on Dock, Reload and About act on the remote itself', () => {
  const grid = (n, cols, x0, y0, w, h, gx, gy) => Array.from({ length: n }, (_, i) => ({ x: x0, y: y0 + i * (h + gy), w, h }));
  const set = settingsScreen({ P: 16, TA: (id) => `TriggerAction('${id}')`, GO: (id, d = 1) => `ChangeScreen('${id}',${d})`, S: { stack: [{ name: 'settings', k: 2 }], theme: 'day' },
    HOME: { homeRow: (y, w, g, name, state) => [`${g}:${name}:${state}`] }, nb: () => '', foot: (t) => `foot:${t}`, withNative: () => true, VOLKEYS: {}, grid, logger: () => {}, radioOn: () => true, radioSet: () => {} });
  const d = set.screen;
  assert.deepEqual([d.title, d.sid, d.parent[0], d.start, d.stops.length], ['Settings', 'settings', 'home', SETTINGS_START, 8]);
  assert.equal(SETTINGS_ROWS[SETTINGS_START], 'dock', 'a stray OK on opening never reloads');
  assert.equal(d.stops[0].ok, 'ReloadGUI()');
  assert.equal(d.stops[7].ok, "ChangeScreen('systeminfo',1)");
  assert.equal(d.stops[1].ok, "TriggerAction('zzset.ok.1')");
  const last = set.rows[7];
  assert.ok(last.y + last.h <= 660, 'all eight rows fit above the foot');
  const els = d.live();
  assert.equal(els.length, 9);
  assert.ok(els.includes('playing:Brain radio:On'));
  assert.match(els[8], /^foot:The radio link to the old brain/, 'the foot explains the focused row');
});

test('Settings: the gui_xml has our Settings (header, focus copies, keys, no stock buttons)', () => {
  const xml = readFileSync(new URL('./snapshots/native-night-music/gui.xml', import.meta.url), 'utf8');
  const start = /<screen type="Custom" id="settings"[^>]*>[\s\S]*?<\/screen>/.exec(xml)?.[0];
  assert.ok(start, 'the start copy has the id settings');
  assert.match(start, /onLoad="TriggerAction\('zzon\.settings\.1'\)"/);
  assert.match(start, /text="Settings"/);
  assert.match(start, /<screen id="zsettings_live"/);
  assert.match(start, /<key id="HOME" onPress="[^"]*ChangeScreen\('zhome',-1\)"/);
  assert.match(start, /<key id="BACK" onPress="[^"]*ChangeScreen\('zhome',-1\)"/);
  assert.match(start, /<key id="POWER"/);
  for (let i = 0; i < 8; i++) if (i !== SETTINGS_START) assert.match(xml, new RegExp(`id="zsettings-${i}"`));
  assert.doesNotMatch(xml, /UPGRADE|BRAIN RADIO|DOCK AWAKE|zzfw\.dock/);
  assert.equal((xml.match(/id="settings"/g) ?? []).length, 1, 'one screen settings: the brain\'s is not kept');
});

test('Settings: Home Assistant\'s Dock mode sensor, and Status\'s "what is off" names the dock mode', () => {
  assert.equal(ENTITIES.dock_mode.fmt('screen'), 'Screen');
  assert.equal(ENTITIES.dock_mode.fmt(null), 'None');
  const off = (dock, fw = 18) => whatsOff({ ha: { connected: true }, haConfigured: true, ma: { used: false }, atv: 'none', mqtt: { on: true }, live: null, words: {}, dock, fw }).filter((o) => o.what === 'Docked screen');
  assert.equal(off({ enabled: true, mode: 'screen' }).length, 0);
  assert.match(off({ enabled: true, mode: 'sleep' })[0].why, /dock mode is Sleep/);
  assert.match(off({ enabled: false, mode: 'awake' })[0].why, /not enabled/);
});

test('Settings: buildOursGui drops the brain\'s Settings, About goes back to its row, appConfig follows the dock mode', () => {
  const r = relCase('settings-gui');
  assert.equal(r.crashed, undefined, r.crashed);
  assert.equal(r.settingsIds, 1);
  assert.equal(r.stock, false, 'no stock RELOAD / UPGRADE buttons');
  assert.deepEqual([...new Set(r.aboutBack)].sort(), ['zhome', 'zsettings-7'], 'HOME home, BACK and the arrow to the About row');
  assert.equal(r.aboutLoad, "TriggerAction('zzon.sys')");
  assert.match(r.sleepApp, /powerSaveTimeout="30"/); assert.match(r.sleepApp, /dockLcdOff="1"/);
  assert.match(r.awakeApp, /powerSaveTimeout="31"/); assert.match(r.awakeApp, /dockLcdOff="1"/);
  assert.deepEqual([r.pend0, r.pend1, r.pend2, r.applied], [false, true, false, 'awake'], 'a choice waits for the next gui_xml');
  assert.equal(r.fallbackAbout, true, 'a brain file without About: ours');
});
