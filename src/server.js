// The remote's controller server.
//   /sim/            browser simulator of the NEEO remote (same screens the remote will get)
//   /api/screen?id=  screen model (JSON)       /api/popup?id=  popup model
//   POST /api/action { a }                     /api/events     server-sent events: change, popup, toast
//   /img/<key>/...   images for the remote (PNG)
//   :3000 + udp :3201  brain emulation for the real remote (src/brain.js; stage 1 relays to the real brain)
//   /admin/          the setup page (src/admin/): needs NEEO_ADMIN_TOKEN, disabled without it
import { ICONS } from './icons.js';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { flushAll, writeAtomic } from './safefile.js';
import { basename, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PORT, PUBLIC_HOST, HAS, ROOMS, ROOM_INDEX, HA_SENSORS } from './config.js';
import { bus, run, startMusic, startHa, door, music } from './controller.js';
import { build, popup } from './screens.js';
import { handleImage } from './images.js';
import { startBrain, brainStatus, fwAuto, fwAutoOn, fwAutoSet, wifi, log as brainLog } from './brain.js';
import { ha } from './ha.js';
import { radioOn, dockAwake, radioSet, dockSet, uiOptions, uiCurrent } from './ui.js';
import { fwPatchOffer, buildVersion } from './fwpatch.js';
import { configPath } from './settings.js';
import { createAdmin, touchReload } from './admin/index.js';
import { startHaSensors, firmwareText } from './hasensors.js';

const SIM = fileURLToPath(new URL('../sim/', import.meta.url));
const TYPES = { '.woff2': 'font/woff2', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };
const clients = new Set();

function sse(type, data) {
  const msg = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) res.write(msg);
}
bus.on('change', (tags) => sse('change', [...tags]));
bus.on('popup', (p) => sse('popup', p));
bus.on('toast', (t) => sse('toast', t));

const json = (res, code, body) => res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(body));
async function body(req) {
  let s = '';
  for await (const c of req) { s += c; if (s.length > 10_000) throw new Error('too big'); }
  return s ? JSON.parse(s) : {};
}

// ── the setup page (Phase 4): src/admin/index.js, wired to the running server here ──
const DATA = fileURLToPath(new URL('../data/', import.meta.url)), BRAIN_DIR = join(DATA, 'brain');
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
  return { offered, offeredVersion: want, running, runningVersion: st.running,
    served: served && { build: served.build ?? null, at: served.at ?? null, who: String(served.who ?? '').replace(/^::ffff:/, '') },
    pending: offer && offered !== running ? offered : null,
    auto: { on: fwAutoOn(), possible: canAuto, waiting: canAuto ? fwAuto.blocked(want, undefined, offer.build) : null, installing: st.armed, armedAt: st.armedAt, docked: st.docked, done: st.done } };
}
const admin = createAdmin({
  token: process.env.NEEO_ADMIN_TOKEN ?? '',
  extraOrigins: (process.env.NEEO_ADMIN_ORIGIN ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  configFile: configPath(), brainDir: BRAIN_DIR,
  status: () => {
    const served = readJson(join(BRAIN_DIR, 'fw-served.json'));
    return {
      brain: brainStatus(),
      firmware: fwStatus(served),
      ha: { connected: ha.connected }, ma: { used: HAS.ma, connected: HAS.ma ? music.ok : null },
      switches: { radio: radioOn(), dock: dockAwake(), fwauto: fwAutoOn() },
      room: { index: ROOM_INDEX, rooms: ROOMS.map((r) => r.name) },
      wifi: wifi.status(),
      config: basename(configPath())
    };
  },
  setRadio: radioSet, setDock: dockSet, setFwAuto: fwAutoSet, wifi, reloadRemote: () => touchReload(BRAIN_DIR),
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
  fetch: (...a) => fetch(...a), log: brainLog, uiOptions: () => [...uiOptions()].join(' '),
  publicHost: PUBLIC_HOST, secrets: SECRETS,
  // applying a saved config is a restart: only when something starts the server again (compose: restart unless-stopped)
  supervised: process.env.NEEO_SUPERVISED === '1',
  restart: () => { touchReload(BRAIN_DIR); console.log('[admin] restarting to apply the saved config'); process.exit(75); }
});

const server = http.createServer(async (req, res) => {
  // a request target new URL() can't read (`//[`) used to throw here, outside the try, and end the process
  let url;
  try { url = new URL(req.url, 'http://x'); } catch { return json(res, 400, { error: 'bad request' }); }
  try {
    if (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) return await admin.handle(req, res, url);
    if (await handleImage(req, res, url)) return;
    if (url.pathname === '/') { res.writeHead(302, { Location: '/sim/' }).end(); return; }
    if (url.pathname === '/api/icons') return json(res, 200, ICONS);
    if (url.pathname === '/api/screen') return json(res, 200, await build(url.searchParams.get('id') ?? 'home'));
    if (url.pathname === '/api/popup') {
      const id = url.searchParams.get('id');
      return json(res, 200, id === 'doorbell' && Date.now() > door.popupUntil ? null : popup(id));
    }
    if (url.pathname === '/api/action' && req.method === 'POST') {
      // 20 Dec (Daniel): a page from another site, open in a browser on the LAN, may not send actions. The simulator
      // (same origin) and scripts (no Origin header) still can
      const origin = req.headers.origin;
      if (origin) { let ok = false; try { ok = new URL(origin).host === req.headers.host; } catch { /* bad origin */ } if (!ok) return json(res, 403, { ok: false, error: 'foreign origin' }); }
      const { a } = await body(req);
      if (typeof a !== 'string' || a.length > 600) return json(res, 400, { ok: false, error: 'bad action' });
      try { await run(a); return json(res, 200, { ok: true }); }
      catch (e) { console.warn('[action]', a, e.message); return json(res, 200, { ok: false, error: e.message }); }
    }
    if (url.pathname === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(`event: hello\ndata: ${JSON.stringify({ popup: Date.now() < door.popupUntil ? 'doorbell' : null })}\n\n`);
      clients.add(res);
      const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
      req.on('close', () => { clearInterval(ping); clients.delete(res); });
      return;
    }
    if (url.pathname.startsWith('/sim/')) {
      const rel = normalize(url.pathname.slice(5) || 'index.html').replace(/^(\.\.[/\\])+/, '');
      const file = join(SIM, rel === '' || rel === '.' ? 'index.html' : rel);
      if (!file.startsWith(SIM)) return json(res, 404, {});
      const buf = await readFile(file).catch(() => null);
      if (!buf) return json(res, 404, {});
      res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' }).end(buf);
      return;
    }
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
  state: () => { const f = fwAuto.state(); return { screen: uiCurrent(), dockAwake: dockAwake(), fwDocked: f.docked, firmware: firmwareText(readText(join(BRAIN_DIR, 'fw-running')), f.running), lastPoll: brainStatus().lastPoll }; }
}).catch((e) => console.warn('[ha-sensors] not started:', e.message));
startMusic().catch((e) => console.warn('[ma] start', e.message));
server.listen(PORT, '0.0.0.0', () => console.log(`[neeo] listening on :${PORT}  simulator: http://localhost:${PORT}/sim/  setup: http://localhost:${PORT}/admin/${admin.auth.enabled ? '' : ' (disabled: NEEO_ADMIN_TOKEN not set)'}`));
