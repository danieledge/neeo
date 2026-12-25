// The remote's controller server.
//   /                redirects to the viewer
//   /admin/viewer/   the viewer: draws what this server sends the remote, with its own session (src/viewer/), behind
//                    the setup page's login; actions are a dry run unless its live switch is on
//   /img/<key>/...   images for the remote (PNG)
//   :3000 + udp :3201  brain emulation for the real remote (src/brain.js; stage 1 relays to the real brain)
//   /admin/          the setup page (src/admin/): needs NEEO_ADMIN_TOKEN, disabled without it
// 23 Dec: the old simulator (/sim/, drawn from src/screens.js's early models) and its unauthenticated /api/action,
// /api/screen, /api/popup and /api/events are gone; the viewer replaces them.
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { flushAll, writeAtomic } from './safefile.js';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
// Round 1, item 11: global WebSocket (Home Assistant, Music Assistant) needs Node 22
if (Number(process.versions.node.split('.')[0]) < 22) { console.error(`[neeo] Node 22 or later is needed (this is ${process.version}): it uses the built-in WebSocket`); process.exit(1); }
import { spawnSync } from 'node:child_process';
import { PORT, PUBLIC_HOST, HAS, ROOMS, ROOM_INDEX, HA_SENSORS, CAMERAS, REMOTE, APPLE_TV } from './config.js';
import { liveMissing, fwRunning, livePrefs } from './live.js';
import { startMusic, startHa, music, changed } from './controller.js';
import { handleImage } from './images.js';
import { alerts, startBrain, brainStatus, setMode, fwAuto, fwAutoOn, fwAutoSet, fwAutoNeedsConfirm, fwAutoConfirm, fwServableState, viewerGui, wifi, log as brainLog } from './brain.js';
import { ha } from './ha.js';
import { radioOn, dockAwake, radioSet, dockSet, dockModeSet, uiOptions, uiLoaded, uiCurrent, uiTheme } from './ui.js';
import { dockMode, livePresetChosen, livePresetSet, themeChoice, themeChoiceSet, weatherOn, weatherStored, weatherSet } from './remoteprefs.js';
import { dockHeld, dockRelease } from './dock.js';
import { fwPatchOffer, buildVersion } from './fwpatch.js';
import { fwStep } from './fwauto.js';
import { configPath } from './settings.js';
import { createAdmin, touchReload } from './admin/index.js';
import { library as maLibrary, favourites as maFavourites } from './ma.js';
import { whatsOff } from './statusoff.js';
import { MINIMAL_CONFIG } from './settings.js';
import { startHaSensors, haSensorsStatus, haSensorsFailed, firmwareText } from './hasensors.js';
import { createViewerSession } from './viewer/session.js';
import { createViewerApi } from './viewer/api.js';

const json = (res, code, body) => res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(body));

// ── the setup page (Phase 4): src/admin/index.js, wired to the running server here ──
const DATA_URL = new URL('../data/', import.meta.url), DATA = fileURLToPath(DATA_URL), BRAIN_DIR = join(DATA, 'brain');
const readText = (f) => { try { return readFileSync(f, 'utf8').trim(); } catch { return null; } };
const readJson = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
/** Values that must never appear in an admin answer: the tokens in the environment, the picture key, and a Wi-Fi
 *  password typed on the setup page while it is in memory (src/wifimove.js). */
const SECRETS = () => [...Object.entries(process.env).filter(([k]) => /(TOKEN|PASSWORD|PASS|SECRET|_KEY|APIKEY|CREDENTIALS)$/i.test(k)).map(([, v]) => v), readText(join(DATA, 'img-key')), ...wifi.secrets()].filter((v) => v && v.length >= 8);
/** Firmware for the setup page: what is offered, what runs (data/brain/fw-running: from the version the remote
 *  reports for v10 on, else said by a person), the last download, and `pending`: the offered build when it is not the
 *  running one. `auto`: whether it installs by itself (its version differs from the running one), and if not yet, why. */
function fwStatus(served = readJson(join(BRAIN_DIR, 'fw-served.json'))) {
  const running = readText(join(BRAIN_DIR, 'fw-running'));
  // fw-patch naming no build and not `stock` (missing, off, a typo) offers nothing: shown as `none`, never installs
  const offer = fwPatchOffer(), offered = offer ? offer.build ?? 'stock' : 'none', want = offer ? buildVersion(offer.build) : null;
  const st = fwAuto.state();
  const canAuto = !!offer && want !== st.running;
  const pending = offer && offered !== running ? offered : null;
  const auto = { on: fwAutoOn(), confirm: canAuto ? fwAutoNeedsConfirm() : null, possible: canAuto, waiting: canAuto ? fwAuto.blocked(want, undefined, offer.build) : null, installing: st.armed || !!st.install || !!st.recovery, armedAt: st.armedAt, docked: st.docked, done: st.done,
    bootLeft: canAuto ? fwAuto.bootArmed(offered) : 0 };
  // 24 Dec: the install's step in plain words (fwauto.js fwStep): waiting for the remote / installing / done / failed
  const step = fwStep({ pending, running, possible: canAuto, on: auto.on, confirm: auto.confirm, want, waiting: auto.waiting, state: st, bootLeft: auto.bootLeft, check: canAuto ? fwServableState(offered) : null });
  return { offered, offeredVersion: want, running, runningVersion: st.running,
    served: served && { build: served.build ?? null, at: served.at ?? null, who: String(served.who ?? '').replace(/^::ffff:/, '') },
    pending, auto, step };
}
let ffmpegOk = null;
const hasFfmpeg = () => (ffmpegOk ??= spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0);
const admin = createAdmin({
  token: process.env.NEEO_ADMIN_TOKEN ?? '',
  extraOrigins: (process.env.NEEO_ADMIN_ORIGIN ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  configFile: configPath(), brainDir: BRAIN_DIR,
  status: () => {
    const served = readJson(join(BRAIN_DIR, 'fw-served.json'));
    return {
      brain: brainStatus(),
      alerts: alerts.list(), // 23 Dec: the remote stopped polling, or reported a crash (src/alerts.js)
      firmware: fwStatus(served),
      ha: { connected: ha.connected }, ma: { used: HAS.ma, connected: HAS.ma ? music.ok : null },
      switches: { radio: radioOn(), dock: dockAwake(), fwauto: fwAutoOn() },
      // 23 Dec: as the remote's Settings shows them (src/ui/settings.js, src/remoteprefs.js)
      remote: { dock: dockMode.state(), live: { chosen: livePresetChosen(), ...livePrefs() }, theme: { choice: themeChoice(), now: uiTheme().name }, weather: { on: weatherOn(), stored: weatherStored() } },
      room: { index: ROOM_INDEX, rooms: ROOMS.map((r) => r.name) },
      wifi: wifi.status(),
      live: { missing: liveMissing({ cameras: CAMERAS.filter((c) => c.live !== false).length, address: REMOTE.address, ffmpeg: hasFfmpeg() }) },
      config: basename(configPath()),
      configMinimal: readText(configPath()) === MINIMAL_CONFIG.trim(),
      off: whatsOff({ ha: { connected: ha.connected }, haConfigured: !!(process.env.HA_URL && process.env.HA_TOKEN), ma: { used: HAS.ma, connected: HAS.ma ? music.ok : null },
        atv: APPLE_TV.provider === 'none' ? 'none' : !!APPLE_TV.bridgeUrl, mqtt: haSensorsStatus(), live: liveMissing({ cameras: CAMERAS.filter((c) => c.live !== false).length, address: REMOTE.address, ffmpeg: hasFfmpeg() }),
        words: uiLoaded(), dock: { enabled: !!REMOTE.dockScreen?.enabled, mode: dockMode.mode() }, fw: fwRunning() })
    };
  },
  fwRunning, setRadio: radioSet, setDock: dockSet, setMode,
  setDockMode: (m) => dockModeSet(m), setLivePreset: (p) => livePresetSet(p ?? null), setTheme: (c) => { themeChoiceSet(c); touchReload(BRAIN_DIR); }, setWeather: (w) => { weatherSet(w === 'on' ? true : w === 'off' ? false : w === null ? null : (() => { throw new Error('weather: on, off or null'); })()); changed('home'); },
  clearAlert: (key) => { let n = 0; for (const a of alerts.list()) if (!key || a.key === key) { alerts.clear(a.key, 'cleared on the setup page'); if (a.key === 'stall' && dockHeld()) dockRelease(); n++; } return n; }, mqtt: haSensorsStatus, setFwAuto: fwAutoSet, fwConfirm: fwAutoConfirm, wifi, reloadRemote: () => touchReload(BRAIN_DIR),
  // "I've installed it": the downloaded build is now the running one
  fwInstalled: () => {
    const { pending } = fwStatus();
    if (!pending || !/^(stock|on|v\d+w?)$/.test(pending)) return null;
    writeAtomic(join(BRAIN_DIR, 'fw-running'), `${pending}\n`);
    return pending;
  },
  haStates: () => (ha.connected ? [...ha.states.values()] : null),
  haUrl: process.env.HA_URL ?? '', haToken: process.env.HA_TOKEN ?? '',
  maPlayers: () => [...music.players.values()].map((p) => ({ id: p.player_id, name: p.display_name ?? p.name ?? p.player_id })),
  // the designer's pickers (read only): radios, playlists, favourites as Music Assistant lists them
  maItems: HAS.ma ? (kind) => (kind === 'favourites' ? maFavourites(200) : maLibrary(kind, 200)) : null,
  fetch: (...a) => fetch(...a), log: brainLog, uiOptions: () => [...uiOptions()].join(' '), uiLoaded,
  publicHost: PUBLIC_HOST, secrets: SECRETS,
  // applying a saved config is a restart: only when something starts the server again (compose: restart unless-stopped)
  supervised: process.env.NEEO_SUPERVISED === '1',
  restart: () => { touchReload(BRAIN_DIR); console.log('[admin] restarting to apply the saved config'); process.exit(75); },
  // the viewer (src/viewer/): its own session of the remote's screens, started with the server
  viewer: createViewerApi({ dataDir: DATA_URL, session: () => createViewerSession({ gui: viewerGui, dataDir: DATA_URL, log: brainLog }) })
});

const server = http.createServer(async (req, res) => {
  // a request target new URL() can't read (`//[`) used to throw here, outside the try, and end the process
  let url;
  try { url = new URL(req.url, 'http://x'); } catch { return json(res, 400, { error: 'bad request' }); }
  try {
    if (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) return await admin.handle(req, res, url);
    if (await handleImage(req, res, url)) return;
    if (url.pathname === '/') { res.writeHead(302, { Location: '/admin/viewer/' }).end(); return; }
    json(res, 404, { error: 'not found' });
  } catch (e) {
    console.error('[http]', url.pathname, e);
    json(res, 500, { error: e.message });
  }
});

// 21 Dec (reliability review): a stray rejection (a background job's promise nobody waits for) is logged and the
// server goes on; Node 22 would otherwise end the process. An uncaught exception may have left state half-changed,
// so it ends the process after the log line, and the supervisor (compose restart) starts it again.
process.on('unhandledRejection', (e) => console.error('[neeo] unhandled rejection (kept running):', e));
process.on('uncaughtException', (e) => { console.error('[neeo] uncaught exception, exiting for a restart:', e); process.exit(1); });
// Stopping (docker stop, compose up, Ctrl-C): debounced saves are written first (card-specs.json), then a clean exit.
// Node as PID 1 ignored SIGTERM, so every stop waited 10 s for a SIGKILL that could cut a write in half.
process.on('exit', flushAll);
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { console.log(`[neeo] ${sig}: stopping`); process.exit(0); });

startHa();
startBrain();
// 23 Dec: the remote as a device in Home Assistant over MQTT (off without the broker login; src/hasensors.js)
startHaSensors({
  cfg: HA_SENSORS, idFile: join(BRAIN_DIR, 'ha-sensors.json'),
  state: () => { const f = fwAuto.state(); return { screen: uiCurrent(), dockAwake: dockAwake(), dockMode: dockMode.mode(), fwDocked: f.docked, firmware: firmwareText(readText(join(BRAIN_DIR, 'fw-running')), f.running), lastPoll: brainStatus().lastPoll }; }
}).catch((e) => { haSensorsFailed(e.message); console.warn('[ha-sensors] not started:', e.message); });
startMusic().catch((e) => console.warn('[ma] start', e.message));
server.listen(PORT, '0.0.0.0', () => console.log(`[neeo] listening on :${PORT}  setup: http://localhost:${PORT}/admin/  viewer: http://localhost:${PORT}/admin/viewer/${admin.auth.enabled ? '' : ' (both disabled: NEEO_ADMIN_TOKEN not set)'}`));
