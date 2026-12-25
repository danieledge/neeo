// Brain emulation for the real NEEO remote. The remote is pointed here with the real brain's overrideBrainHost.
// Every request it makes on :3000 (HTTP) and every datagram on :3201 (UDP, TriggerAction short URLs) is logged to
// data/brain/remote.log. data/brain/mode (read on every request, no restart needed) decides what it gets:
//   relay  everything passed through to the real brain, byte for byte (the default)
//   test   the brain's own screens plus a NOW PLAYING button and screen (src/nowplaying.js)
//   ours   our own interface (src/ui.js): gui_xml, guidata_xml, images and zz… actions answered here; anything else
//          (firmware manifest, checkAirkey, the remote's log uploads) still relayed
// Standalone (data/brain/standalone = `on`, or NEEO_STANDALONE=1): no hardware brain at all. Mode is always ours; the
// brain's last gui_xml/guidata (data/brain/last-brain-*.xml) are the base; checkAirkey, log uploads and /systeminfo are
// answered here; firmware comes from data/firmware/stock (+ the patched build), through the same pinned checks.
import http from 'node:http';
import dgram from 'node:dgram';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { ensureDataDir } from './safefile.js';
import { gzipSync, gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { writeAtomic, writeAtomicAsync } from './safefile.js';
import { NP_BUTTON, npScreen, npContent, npAction, npReset, npArt, npVisible } from './nowplaying.js';
import { to4zl, picKind } from './fourzl.js';
import { cardPng, render, setCardLog } from './cards.js';
import { liveFrame, LIVE_RE, setLiveLog, setLiveRemote, liveAs, gapAttrs } from './live.js';
import { uiDockWokeAt, nativeFonts, uiAboutXml, uiPopups, uiGuiXml, uiGuidata, uiAction, uiReset, uiTheme, uiThemeDue, uiCurrent, uiOptions, radioOn, setUiLog, uiFetchStart, uiFetched, uiWarm, uiStale, uiLost, uiBusyAt, setUiHold, GUI_LAYOUT, DOOR_SCREEN } from './ui.js';
import { bus, door, music } from './controller.js';
import { ha } from './ha.js';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { DOORBELL, BRAIN, REMOTE, TIMEZONE } from './config.js';
import { fwPatchWhich, fwPatchOffer, parseManifest, fwGate, fwBody, checkStockFile, loadPatched, FW_PATH, FW_BUILDS, FW_VERSIONS, buildVersion, manifestWithVersion, FwRefused } from './fwpatch.js';
import { createFwAuto, withTr2version, BOOT_ARM, INSTALL_ARM, RECOVERY_ARM } from './fwauto.js';
import { createServable } from './fwservable.js';
import { fwAutoModeOf, markFreshFwAuto } from './defaults.js';
import { createWifiMove, WIFI_PATH } from './wifimove.js';
import { dockAppConfig, watchDock, dockHold, withDockAttrs } from './dock.js';
import { dockMode, setDockModeLog, markRadioApplied } from './remoteprefs.js';
import { setSettingsDeps } from './ui/settings.js';
import { createPollStall } from './pollstall.js';
import { createAlerts, remoteFatal } from './alerts.js';
import { fwRunning } from './live.js';
import { brainProblem, BRAIN_FIX, HOP_HEADER, warnOncePerMinute } from './brainguard.js';
import { setSinkLog } from './providers/sink.js';
import { createCloseLag } from './closelag.js';
import { fwFontStyles, fwTestScreen, fwGlyph } from './fwfont.js';
import { remoteFeed, lastBrightness } from './hasensors.js';
export { lz4Block, to4zl } from './fourzl.js';

export const REAL_BRAIN = BRAIN.ip; // config brain.ip, or NEEO_BRAIN_IP
/** Why the hardware brain cannot be relayed to (empty, this machine): null when it can. Round 1: it looped on itself. */
export const brainUnusable = () => brainProblem(REAL_BRAIN);
const LOG = new URL('../data/brain/remote.log', import.meta.url);
ensureDataDir(new URL('../data/brain/', import.meta.url));

// the airkey proves the remote belongs to this brain: keep it out of the log
const redact = (s) => s.replace(/(airkey=)[0-9a-fA-F]+/g, '$1…');
// 21 Dec: size-based rotation. With firmware v8 a docked remote polls about once a second, all day: ~86 000 lines
// (~9 MB) a day with nothing to stop it. A file over LOG_MAX_BYTES becomes <name>.1 (the one before that is dropped).
const LOG_MAX_BYTES = 20 * 1024 * 1024;
const logSizes = new Map(); // href -> bytes, as far as we know
export function appendRotating(file, text, max = LOG_MAX_BYTES) {
  let size = logSizes.get(file.href);
  if (size == null) { try { size = statSync(file).size; } catch { size = 0; } }
  if (size + text.length > max && size > 0) {
    try { renameSync(file, new URL(file.href + '.1')); } catch { /* not there */ }
    size = 0;
  }
  appendFileSync(file, text);
  logSizes.set(file.href, size + Buffer.byteLength(text));
}
const CONSOLE_ALL = process.env.NEEO_LOG_CONSOLE === 'all', TRAFFIC_RE = /^(ours|udp|card|http|req) /;
export function log(line) {
  const l = `${new Date().toISOString()} ${redact(line)}`;
  // 21 Dec: the console (Docker's json-file log, 2 x 5 MB) gets no per-request traffic (polls, keys, pictures): with
  // the remote polling about once a second it rotated within hours. remote.log has it all; failures still go to both.
  if (CONSOLE_ALL || !TRAFFIC_RE.test(line) || /fail|error|refused|timed? ?out/i.test(line)) console.log('[brain]', l.slice(25));
  try { appendRotating(LOG, l + '\n'); } catch { /* logging must never break the relay */ }
}

// 21 Dec: the switch files (standalone, mode, upstream) are read at most once a second (they were read several times
// a request and on every datagram). A write here forgets the copy at once (switchWrite).
const SWITCH_TTL_MS = 1000;
const switchCache = new Map(); // href -> { at, text }
function switchText(file) {
  const now = performance.now(), hit = switchCache.get(file.href);
  if (hit && now - hit.at < SWITCH_TTL_MS) return hit.text;
  let text = null;
  try { text = readFileSync(file, 'utf8'); } catch { /* none */ }
  switchCache.set(file.href, { at: now, text });
  return text;
}
function switchWrite(file, text) { switchCache.delete(file.href); writeAtomic(file, text); }
const STANDALONE = new URL('../data/brain/standalone', import.meta.url);
export const standalone = () => {
  if (process.env.NEEO_STANDALONE === '1') return true;
  return switchText(STANDALONE)?.trim() === 'on';
};

const GUILOG = new URL('../data/brain/guilogger.log', import.meta.url);
// keep a copy of the remote's own log uploads (POST /guilogger/...): they explain crashes and reboots
function keepGuilog(req) {
  if (req.method !== 'POST' || !req.url.startsWith('/guilogger/')) return;
  const parts = [];
  req.on('data', (c) => parts.push(c));
  req.on('end', () => {
    const text = Buffer.concat(parts).toString('utf8');
    try { appendRotating(GUILOG, `--- ${new Date().toISOString()} ${req.url}\n${text}\n`, 5 * 1024 * 1024); } catch {}
    try { fwAuto.remoteLog(text, req.socket.remoteAddress); } catch { /* only a check */ } // 21 Dec: a failed download ends the install window
    remoteFeed.brightness(lastBrightness(text)); // 23 Dec: the backlight it set last, for Home Assistant (src/hasensors.js)
    // 23 Dec, firmware v19 uploads each LTDC FIFO underrun (the panel's scan-out starved of SDRAM: the jolt) as an error
    const under = (text.match(/LTDC FIFO Underrun Interrupt/g) ?? []).length;
    if (under) log(`remote: ${under} LTDC FIFO underrun${under > 1 ? 's' : ''} in this upload (the screen jolted; docs/FIRMWARE-V19.md)`);
    // 23 Dec (20:18:21, "FATAL ERROR: SuspendThreads 548 ... [STATEMANAGER] not sleeping"): a crash the remote reports
    // Only from the configured remote (a spoofed upload must not raise a notification), and only a short, plain detail
    const fromRemote = !!REMOTE.address && req.socket.remoteAddress?.replace(/^::ffff:/, '') === REMOTE.address;
    if (fromRemote && /^\/guilogger\/[^/]+\/exception/.test(req.url)) try {
      const f = remoteFatal(text);
      if (f) alerts.raise('fatal', 'crashed', `it reported "FATAL ERROR: ${f.fatal}"${f.stuck.length ? ` (${f.stuck.join(', ')} not sleeping)` : ''} and restarted. Its upload is in data/brain/guilogger.log.`, { forMs: 6 * 3600_000 });
    } catch { /* only an alert */ }
  });
}

/** Round 3, item 4: the brain's guidata answer with one ReloadGUI() added, or the same buffer (object) when the brain
 *  answered other than 200 or the body does not end in </update>: that answer goes to the remote unchanged. */
export function injectReload(buf, status, now = Date.now()) {
  if (status !== 200) return buf;
  const x = buf.toString('utf8');
  if (!/<\/update>\s*$/.test(x)) return buf;
  return Buffer.from(x.replace(/<\/update>\s*$/, `<pushAction actionID="${now}" callback="ReloadGUI()" /></update>`));
}
// The remote's HTTP client is minimal: each reply is buffered and sent with the brain's own headers and framing.
const seenHeaders = new Set();
function relayHttp(req, res, transform, host = REAL_BRAIN, extra = {}, fallback = null) {
  const t0 = Date.now();
  if (host === REAL_BRAIN) {
    // never to an empty or own address, and never a request this server sent itself: both are a loop (round 1, item 1)
    const bad = brainUnusable() ?? (req.headers[HOP_HEADER] ? 'the request came from this server itself' : null);
    if (bad) {
      if (warnOncePerMinute()) log(`http ${req.socket.remoteAddress} ${req.method} ${req.url} -> 503, not relayed: ${bad}; ${BRAIN_FIX}`);
      if (!res.headersSent) res.writeHead(503, 'Service Unavailable', ['Content-Length', '0', 'Retry-After', '60']).end();
      req.resume();
      return;
    }
    extra = { ...extra, [HOP_HEADER]: '1' };
  }
  if (host === REAL_BRAIN) keepGuilog(req);
  const sig = `${req.httpVersion} ${JSON.stringify(req.headers)}`;
  // (capped: a Range or a Content-Length makes each request's set of headers a new one)
  if (!seenHeaders.has(sig)) { if (seenHeaders.size >= 200) seenHeaders.clear(); seenHeaders.add(sig); log(`req headers ${req.socket.remoteAddress} HTTP/${sig}`); }
  const up = http.request({ host, port: 3000, method: req.method, path: req.url, headers: { ...req.headers, host: `${host}:3000`, ...extra }, timeout: fallback ? 8000 : 20_000 }, (r) => {
    const parts = [];
    r.on('data', (c) => parts.push(c));
    r.on('end', () => {
      let buf = Buffer.concat(parts);
      // firmware patch only (transform is never set otherwise): the body may be swapped for one of the same length,
      // or the answer refused; the brain's headers are sent as they came
      if (transform) {
        try { buf = transform(buf, r); }
        catch (e) { log(`FW-PATCH REFUSED ${req.url}: ${e.message}. Answering 502, nothing was sent.`); if (!res.headersSent) res.writeHead(502).end(); else res.destroy(); return; }
      }
      // Repeat the brain's headers verbatim: same case, same order, same framing (chunked stays chunked, sent as one
      // chunk like nginx does). Node lowercases r.headers, and the remote's eCos HTTP parser appears to match header
      // names case-sensitively (it looped on gui_xml when it got "content-encoding: gzip").
      const raw = [];
      let chunked = false;
      for (let i = 0; i < r.rawHeaders.length; i += 2) {
        const k = r.rawHeaders[i], v = r.rawHeaders[i + 1], lk = k.toLowerCase();
        if (lk === 'keep-alive') continue;
        if (lk === 'transfer-encoding') { chunked = /chunked/i.test(v); }
        if (lk === 'content-length' && transform) { raw.push(k, String(buf.length)); continue; } // 21 Dec: a manifest's <v> may change its length
        raw.push(k, v);
      }
      if (!chunked && !r.rawHeaders.some((k) => k.toLowerCase() === 'content-length')) raw.push('Content-Length', String(buf.length));
      res.writeHead(r.statusCode, r.statusMessage, raw);
      res.end(buf);
      if (host !== REAL_BRAIN) return; // upstream (dev) answers are logged there
      log(`http ${req.socket.remoteAddress} ${req.method} ${req.url} -> ${r.statusCode} ${r.headers['content-type'] ?? ''} ${r.headers['content-encoding'] ?? ''} ${r.headers['transfer-encoding'] ?? ''} ${buf.length}B ${Date.now() - t0}ms`);
    });
  });
  up.on('timeout', () => up.destroy(new Error('timeout')));
  up.on('error', (e) => {
    log(`http ${req.socket.remoteAddress} ${req.method} ${req.url} -> relay error ${e.message}`);
    if (res.headersSent) { res.destroy(); return; }
    if (fallback && req.method === 'GET') { fallback(e); return; } // the dev box is away: answered here (handle)
    // the brain is away: the boot steps we can answer ourselves are answered (not firmware: that has its own path)
    if (!transform && host === REAL_BRAIN && localAnswer(req, res, new URL(req.url, 'http://x'))) { log(`  answered locally instead`); return; }
    res.writeHead(502).end();
  });
  req.pipe(up);
}

// ── our own screens ─────────────────────────────────────────────────────────────────────────────────────────
const MODE = new URL('../data/brain/mode', import.meta.url);
const mode = () => { if (standalone()) return 'ours'; const t = switchText(MODE); return t == null ? 'relay' : t.trim(); };
/** The setup page's mode control (round 1, item 3): relay (the brain's screens), ours (our screens through the brain),
 *  standalone (our screens, no brain). The same files as by hand: data/brain/mode and data/brain/standalone.
 *  NEEO_STANDALONE=1 in the environment cannot be switched off from here. */
export function setMode(m) {
  if (!['relay', 'ours', 'standalone'].includes(m)) throw new Error('mode is relay, ours or standalone');
  if (m === 'standalone') {
    const miss = (lastBrainGui ?? readLast(LAST_GUI)) && (brainData ?? readLast(LAST_DATA)) ? null : 'the brain\'s interface has not been captured yet (data/brain/last-brain-*.xml): run once in mode ours with brain.ip set, then switch standalone on';
    if (miss) throw new Error(miss);
    switchWrite(STANDALONE, 'on\n'); switchWrite(MODE, 'ours\n');
  } else {
    if (process.env.NEEO_STANDALONE === '1') throw new Error('NEEO_STANDALONE=1 is set in the environment: unset it first');
    if (m === 'ours' && brainUnusable()) throw new Error(`${brainUnusable()}: set it first, our screens are built from the brain's`);
    switchWrite(STANDALONE, 'off\n'); switchWrite(MODE, `${m}\n`);
  }
  // round 2, item 4: the remote has the other mode's interface loaded: ask it to reload (served by the next guidata answer,
  // in relay mode as in ours), and a crash-guard recovery that was waiting must not put our screens back over this choice
  try { writeFileSync(RELOAD_NOW, ''); } catch (e) { log(`admin: reload-now not written (${e.message})`); }
  reloadPending = true; guardTrip = 0;
  log(`admin: mode ${m}`);
}
const local = (req) => /^(::ffff:)?127\.|^::1$/.test(req.socket.remoteAddress ?? '');
setUiLog((l) => log(`ui ${l}`));
setCardLog((l) => log(`card ${l}`)); // round 12: the bytes `jpeg` and `rgb3` save, per picture
setLiveLog((l) => log(`ui ${l}`));

// Headers spelled exactly like the brain's nginx (the remote matches names case-sensitively)
const REMOTE_HEADERS = ['Server', 'nginx', 'Connection', 'keep-alive'];
const BASE_HEADERS = [...REMOTE_HEADERS, 'Access-Control-Allow-Methods', 'POST, GET, PUT, DELETE, OPTIONS', 'Access-Control-Allow-Headers', 'Content-Type,Accept,X-Requested-With,Origin', 'Access-Control-Allow-Credentials', 'true'];
function send(res, type, body, extra = [], base = BASE_HEADERS) {
  res.writeHead(200, 'OK', ['Date', new Date().toUTCString(), 'Content-Type', type, 'Content-Length', String(body.length), ...extra, ...base]);
  res.end(body);
}
// 21 Dec: our answers to the remote's own requests (gui_xml, guidata, pictures, shorturl in serveOurs / serveTest) go
// without the three Access-Control-* headers, ~170 B an answer: the firmware reads only Content-Length and
// Content-Encoding, and no browser reads this port (the simulator and the setup page are served by server.js on their
// own port, same-origin; and with no Allow-Origin these headers never allowed a cross-origin read anyway). The
// firmware files, the boot steps answered locally and 404s keep the brain's full set.
const sendRemote = (res, type, body, extra = []) => send(res, type, body, extra, REMOTE_HEADERS);
const notFound = (res) => res.writeHead(404, 'Not Found', ['Date', new Date().toUTCString(), 'Content-Type', 'text/html; charset=utf-8', 'Content-Length', '0', ...BASE_HEADERS]).end();

function fetchBrain(path, timeout = 20_000) {
  if (standalone()) return Promise.reject(new Error('standalone: no brain'));
  { const bad = brainUnusable(); if (bad) return Promise.reject(new Error(`no brain to ask: ${bad}`)); }
  return new Promise((ok, fail) => {
    const r = http.get({ host: REAL_BRAIN, port: 3000, path, headers: { 'accept-encoding': 'gzip', [HOP_HEADER]: '1' }, timeout }, (u) => {
      const parts = [];
      u.on('data', (c) => parts.push(c));
      u.on('end', () => {
        const b = Buffer.concat(parts);
        if (u.statusCode !== 200) return fail(new Error(`brain ${u.statusCode}`));
        try { ok(/gzip/i.test(u.headers['content-encoding'] ?? '') ? gunzipSync(b) : b); } catch (e) { fail(e); }
      });
    });
    r.on('timeout', () => r.destroy(new Error('timeout')));
    r.on('error', fail);
  });
}

const argb = (hex) => '#FF' + hex.replace('#', '').slice(0, 6).toUpperCase();
const HOME_SCREEN = BRAIN.homeScreen; // the brain's room screen (test mode's HOME and BACK), config brain.home_screen

// ── gui_xml in mode "ours" ───────────────────────────────────────────
/** The children of <doc>, as { name, id, xml }, without parsing anything inside them. */
export function topLevel(xml) {
  const open = xml.indexOf('<doc>');
  const close = xml.lastIndexOf('</doc>');
  if (open < 0 || close < 0) throw new Error('no <doc>');
  const items = [];
  let i = open + 5;
  while (i < close) {
    if (/\s/.test(xml[i])) { i++; continue; }
    if (xml.startsWith('<!--', i)) { i = xml.indexOf('-->', i) + 3; if (i < 3) throw new Error('open comment'); continue; }
    if (xml[i] !== '<') throw new Error(`text at top level (${i})`);
    const start = i, name = /^<([A-Za-z][\w-]*)/.exec(xml.slice(i, i + 40))?.[1];
    if (!name) throw new Error(`bad tag at ${i}`);
    let depth = 0;
    for (;;) {
      // one tag: skip to its '>' outside quotes
      if (xml.startsWith('<!--', i)) { i = xml.indexOf('-->', i) + 3; continue; }
      const closing = xml[i + 1] === '/';
      let j = i + 1, q = null;
      for (; j < close; j++) { const ch = xml[j]; if (q) { if (ch === q) q = null; } else if (ch === '"' || ch === "'") q = ch; else if (ch === '>') break; }
      if (j >= close) throw new Error(`unclosed <${name}>`);
      const selfClosing = xml[j - 1] === '/';
      if (closing) depth--; else if (!selfClosing) depth++;
      i = j + 1;
      if (depth === 0) break;
      const next = xml.indexOf('<', i);
      if (next < 0 || next >= close) throw new Error(`unclosed <${name}>`);
      i = next;
    }
    const el = xml.slice(start, i);
    items.push({ name, id: /^<[\w-]+[^>]*?\sid=["']([^"']*)["']/.exec(el.slice(0, el.indexOf('>') + 1))?.[1], xml: el });
  }
  return items;
}

// 21 Dec: 'regulatory' no longer kept: nothing has led to it since About lost its Regulatory button (2eb6ee6), and it
// was 3 482 B of gui_xml (with its nested grid0) that the remote parsed and held on every reload.
// 23 Dec: nor the brain's 'settings': ours (src/ui/settings.js) has its id. The firmware never names a screen but
// 'loading' (the only screen id among its strings; 'settings' there is only Wi-Fi text), so the id is free to reuse:
// Home's gear and About's back still say ChangeScreen('settings').
const KEEP_SCREENS = ['loading', '0', 'systeminfo'];
/** guiConfig scrollingDuration: how long a slide between screens takes, in ms (firmware default 350). */
export const SCROLLING_MS = 150;
/** Our gui_xml: what the firmware needs from the brain's file, verbatim, plus our screens. Throws if anything is off. */
/** <appConfig ...> with what the remote should have now (buildOursGui, buildInstallGui): the dock mode (src/remoteprefs.js)
 *  as powerSaveTimeout's parity (odd = Awake: firmware v8's dock wake) and firmware v18's dock attributes (Screen: lit,
 *  src/dock.js), and the brain radio as neeolink (firmware v7). */
export const withDockApp = (x, m = dockMode.mode()) => dockAppConfig(x, { mode: m, radio: radioOn(), cfg: REMOTE.dockScreen, fw: fwRunning(), tz: TIMEZONE });
// ui: the ui.js instance whose screens are built (the viewer passes its own copy, src/viewer/session.js; default this one)
const UI_FNS = { uiGuiXml, uiTheme, uiAboutXml, uiPopups, nativeFonts };
export const GUI_MAX = 600_000;
export function buildOursGui(brainXml, { keepTheme = false, ui = UI_FNS } = {}) {
  const { uiGuiXml, uiTheme, uiAboutXml, uiPopups, nativeFonts } = ui;
  const items = topLevel(brainXml);
  const one = (name) => { const x = items.filter((it) => it.name === name); if (x.length !== 1) throw new Error(`brain gui_xml: ${x.length} <${name}>`); return x[0]; };
  for (const n of ['keypadMapping', 'header', 'guiConfig', 'appConfig', 'font-styles']) one(n);
  for (const id of ['loading', '0']) if (!items.some((it) => it.name === 'screen' && it.id === id)) throw new Error(`brain gui_xml: no screen ${id}`);
  for (const p of ['PowerOffConfirm', 'charging_screen']) if (!items.some((it) => it.name === 'popupStyle' && it.id === p)) throw new Error(`brain gui_xml: no popup ${p}`);
  const startId = /startScreenId="([^"]+)"/.exec(one('guiConfig').xml)?.[1];
  if (!startId || !/^\d+$/.test(startId)) throw new Error('brain gui_xml: no startScreenId');
  const ours = uiGuiXml({ keepTheme }); // locks the theme (not on a reconnect)
  const t = uiTheme();
  const kept = items.filter((it) => it.name !== 'screen' || KEEP_SCREENS.includes(it.id)).map((it) => {
    // the brain's rooms and recipes are gone: whatever pointed at its start screen (HOME on the settings screens,
    // LIVING ROOM on the root screen) goes to our Home instead
    let x = it.xml.split(`'${startId}'`).join(`'zhome'`);
    if (it.name === 'guiConfig') {
      x = x.replace(/startScreenId="[^"]*"/, 'startScreenId="zhome"')
        .replace(/backgroundGradientColorTop="[^"]*"/, `backgroundGradientColorTop="${argb(t.gradTop)}"`)
        .replace(/backgroundGradientColorBottom="[^"]*"/, `backgroundGradientColorBottom="${argb(t.gradBottom)}"`);
      // 21 Dec: a shorter slide between screens. The firmware reads scrollingDuration (ms, default 350 when absent:
      // 0x08112434) and keeps each slide within 4/7 to 10/7 of it (0x08116518); 0 would mean no slide at all
      x = /\sscrollingDuration="[^"]*"/.test(x) ? x.replace(/\sscrollingDuration="[^"]*"/, ` scrollingDuration="${SCROLLING_MS}"`)
        : x.replace(/^<guiConfig\b/, `<guiConfig scrollingDuration="${SCROLLING_MS}"`);
    }
    // 19 Dec: the brain radio switch (ui.js radioOn, the Firmware screen); firmware v7 stops the JN resets while false
    // 20 Dec: firmware v8's dock switch rides on powerSaveTimeout's parity (odd = stay awake on the dock; src/remoteprefs.js dockMode, withDockApp)
    // 23 Dec: both from the dock mode (src/remoteprefs.js): Awake = odd powerSaveTimeout, Screen = the v18 attributes
    if (it.name === 'appConfig') x = withDockApp(x);
    if (it.name === 'appConfig') x = withDockAttrs(x, gapAttrs(fwRunning())); // firmware v19: the DMA2D gap (src/live.js dmaGap)
    if (it.name === 'header') x = x.replace(/^<header ([^>]*?)backgroundColor="[^"]*"/, `<header $1backgroundColor="${argb(t.gradTop)}"`);
    // 20 Dec: the brain's About screen named the brain (version, hostname, IP): ours names the remote and this server
    // 23 Dec: and it tells us when it opens (zzon.sys: nothing of ours showing), as the brain's Settings did
    if (it.name === 'screen' && it.id === 'systeminfo') x = uiAboutXml(x, { mode: standalone() ? 'Standalone' : 'With brain' }).replace(/^(<screen\b[^>]*?)\sonLoad="[^"]*"/, '$1').replace(/^<screen /, `<screen onLoad="TriggerAction('zzon.sys')" `);
    return x;
  });
  // 23 Dec: Settings' About row needs the About screen: a brain file without one (never seen) gets ours on its own
  if (!items.some((it) => it.name === 'screen' && it.id === 'systeminfo')) kept.push(uiAboutXml('', { mode: standalone() ? 'Standalone' : 'With brain' }).replace(/^<screen /, `<screen onLoad="TriggerAction('zzon.sys')" `));
  // option word `fwfont` (patched firmware only, REMOTE-ASSETS §10): declare the added fonts and add the test screen
  // option word `native` (round 15, patched firmware only): our screens use those fonts, so the ones they use are
  // declared (nativeFonts: only those, each font loaded stays in the remote's memory); `fwfont` declares all seven
  const fw2 = uiOptions().has('fwfont2'), fw = fw2 || uiOptions().has('fwfont'), nat = nativeFonts();   // fwfont2: the v2 firmware's fonts and test screen
  const keptX = fw || nat.length ? kept.map((x) => (x.startsWith('<font-styles>') ? x.replace('</font-styles>', `${fwFontStyles(fw ? (fw2 ? 'all' : undefined) : nat)}</font-styles>`) : x)) : kept;
  if ((fw || nat.length) && !keptX.some((x) => x.includes('name="geist22"'))) throw new Error('fwfont: could not add the font styles');
  // round 16 (`smartkeys`): our own popup goes right after the brain's last popupStyle, where the firmware is used to them
  const pops = uiPopups();
  if (pops) { const i = keptX.findLastIndex((x) => x.startsWith('<popupStyle')); if (i < 0) throw new Error('no popupStyle to put ours after'); keptX.splice(i + 1, 0, pops); }
  const xml = `<doc>${keptX.join('')}\n${ours}${fw ? fwTestScreen(t, fw2) : ''}</doc>`;
  // the firmware's rules, checked on what we are about to send (KNOWLEDGE 8e)
  const ids = [...xml.matchAll(/<screen\b[^>]*?\sid="([^"]+)"/g)].map((m) => m[1]);
  const dup = ids.find((id, i) => ids.indexOf(id) !== i);
  if (dup) throw new Error(`duplicate screen id ${dup}`);
  for (const m of xml.matchAll(/<button\b[^>]*\simage=[^>]*>/g)) if (!/\splaceholderText="[^"]+"/.test(m[0]) || !/\splaceholderTextColor="/.test(m[0])) throw new Error('image button without placeholderText');
  for (const m of xml.matchAll(/ChangeScreen\('([^']+)'/g)) if (!ids.includes(m[1])) throw new Error(`ChangeScreen to unknown screen ${m[1]}`);
  for (const m of xml.matchAll(/source="([^"]+)"/g)) if (!ids.includes(m[1]) || xml.indexOf(`id="${m[1]}"`) > m.index) throw new Error(`Clone before its source ${m[1]}`);
  // 25 Dec: the size the remote can build. 988 kB (the roundfocus trial: 8 512 progressBars) crashed it while building
  // its screens, a black screen and then a boot loop; 236 kB is the normal size. Above GUI_MAX nothing is sent but the
  // last one that passed (buildGuiOrLast), with an alert.
  if (xml.length > GUI_MAX) throw new Error(`gui_xml is ${xml.length} bytes, over the ${GUI_MAX} the remote can safely build (a crash and boot loop at 988 kB, 25 Dec)`);
  // the remote's own build (not the viewer's): what it now carries, so Settings can say what waits for a Reload
  if (ui === UI_FNS) { dockMode.markApplied(); markRadioApplied(radioOn()); }
  return xml;
}
// 21 Dec (boot install, src/fwauto.js bootStart): while a boot install's window is open the remote gets this small
// gui_xml instead of ours: the brain's own top-level parts (keys, header, config, fonts, popups: what the firmware
// needs), its loading screen and a root screen "0" that says what is going on. No pictures, no layouts, and well under
// the Generic300k slot class (a plain response needs Content-Length + 19 B in one slot; 139 000 B is the class below),
// so the app image's four Generic300k slots stay free. Throws if anything is off (brain.js then serves ours).
export const INSTALL_GUI_MAX = 139_000 - 19 - 1;
export function buildInstallGui(brainXml) {
  const items = topLevel(brainXml);
  const startId = /startScreenId="([^"]+)"/.exec(items.find((it) => it.name === 'guiConfig')?.xml ?? '')?.[1];
  if (!startId) throw new Error('brain gui_xml: no startScreenId');
  for (const n of ['keypadMapping', 'header', 'guiConfig', 'appConfig', 'font-styles']) if (items.filter((it) => it.name === n).length !== 1) throw new Error(`brain gui_xml: no single <${n}>`);
  const kept = items.filter((it) => it.name !== 'screen' || it.id === 'loading').map((it) => {
    let x = it.xml.split(`'${startId}'`).join(`'0'`);
    if (it.name === 'guiConfig') x = x.replace(/startScreenId="[^"]*"/, 'startScreenId="0"');
    // the same radio and dock settings as our interface (buildOursGui), so the install changes neither
    if (it.name === 'appConfig') x = withDockApp(x);
    if (it.name === 'appConfig') x = withDockAttrs(x, gapAttrs(fwRunning())); // firmware v19: the DMA2D gap (src/live.js dmaGap)
    return x;
  });
  const root = '<screen type="Custom" id="0"><key id="HOME" onLongPress="" /><key id="POWER" onLongPress="ShowPopup(\'PowerOffConfirm\')" />'
    + '<textView x="0" y="300" width="480" height="40" font="normallight" alignment="Center" textColor="#FFFFFFFF" text="Installing firmware"/>'
    + '<textView x="0" y="350" width="480" height="30" font="normal" alignment="Center" textColor="#FF8A8780" text="Leave the remote on its dock"/>'
    + '<screen id="active" type="Custom" x="0" y="0" width="480" height="250" layer="1"></screen></screen>';
  const xml = `<doc>${kept.join('')}\n${root}</doc>`;
  const ids = [...xml.matchAll(/<screen\b[^>]*?\sid="([^"]+)"/g)].map((m) => m[1]);
  for (const m of xml.matchAll(/ChangeScreen\('([^']+)'/g)) if (!ids.includes(m[1])) throw new Error(`install gui_xml: ChangeScreen to unknown screen ${m[1]}`);
  if (/\simage="neeo\//.test(xml)) throw new Error('install gui_xml: a picture');
  if (Buffer.byteLength(xml) > INSTALL_GUI_MAX) throw new Error(`install gui_xml: ${Buffer.byteLength(xml)} B, over ${INSTALL_GUI_MAX}`);
  return xml;
}
/** The same rules for a guidata answer. */
function checkGuidata(xml) {
  for (const m of xml.matchAll(/<button\b[^>]*\simage=[^>]*>/g)) if (!/\splaceholderText="[^"]+"/.test(m[0]) || !/\splaceholderTextColor="/.test(m[0])) throw new Error('image button without placeholderText');
  return xml;
}

// 21 Dec: firmware that installs itself on the dock (src/fwauto.js, docs/FIRMWARE-V10.md). data/brain/fw-auto = "off"
// stops it; data/brain/fw-auto.json keeps the running version and the tries.
// 23 Dec (new installs): data/brain/fw-auto = "ask": each new build in fw-patch waits for one confirmation on the setup
// page's Status ("Install vN", written to data/brain/fw-auto-confirmed) before it is offered. startBrain writes "ask" on
// a fresh data dir (no fw-auto, fw-auto.json or fw-running); an install that has any of them and no fw-auto file goes
// on as before (on).
const FW_AUTO_SWITCH = new URL('../data/brain/fw-auto', import.meta.url);
/** data/brain/<name> (fw-boot, fw-install, fw-recovery): the build word in it and when it was written, or null. */
function fwWord(name) { try { const f = new URL(`../data/brain/${name}`, import.meta.url); return { word: readFileSync(f, 'utf8').trim(), at: statSync(f).mtimeMs }; } catch { return null; } }
const FW_AUTO_CONFIRMED = new URL('../data/brain/fw-auto-confirmed', import.meta.url);
/** on | off | ask (see above). */
export const fwAutoMode = () => { let t = null; try { t = readFileSync(FW_AUTO_SWITCH, 'utf8'); } catch { /* missing: on */ } return fwAutoModeOf(t); };
const offeredWord = () => { const o = fwPatchOffer(); return o ? o.build ?? 'stock' : null; };
const fwConfirmed = () => { try { return readFileSync(FW_AUTO_CONFIRMED, 'utf8').trim(); } catch { return null; } };
/** "ask" mode and the build fw-patch offers has not been confirmed yet: that build (its word), else null. */
export const fwAutoNeedsConfirm = () => { const w = offeredWord(); return fwAutoMode() === 'ask' && w && fwConfirmed() !== w ? w : null; };
/** Status's "Install vN": the offered build may now install by itself. Returns its word, or null (nothing to confirm). */
// 24 Dec: Status's "Install vN" also arms the boot route (data/brain/fw-boot = the word, BOOT_ARM): the person may leave
// the remote on its stand or turn it off and on, and the next genuine boot installs it. It is shown whenever the offered
// build is not the running one (not only in "ask"), and starts the file check at once (fwPrime) so the boot finds it done.
export function fwAutoConfirm() {
  const w = offeredWord(), o = offered();
  if (!w || fwAutoMode() === 'off' || !o.want || o.want === fwAuto.running()) return null;
  if (fwAutoNeedsConfirm()) { writeAtomic(FW_AUTO_CONFIRMED, `${w}\n`); log(`firmware: ${w} confirmed on the setup page, it may install by itself`); }
  writeAtomic(FW_BOOT, `${w}\n`);
  log(`firmware: ${w} armed for the remote's next boot (data/brain/fw-boot, ${BOOT_ARM / 60_000} minutes): leave it on its stand, or turn it off and on`);
  fwPrime('Install on the setup page');
  return w;
}
const FW_BOOT = new URL('../data/brain/fw-boot', import.meta.url);
export const fwAuto = createFwAuto({
  file: new URL('../data/brain/fw-auto.json', import.meta.url), log: (l) => log(l),
  enabled: () => { const m = fwAutoMode(); return m === 'on' || (m === 'ask' && !fwAutoNeedsConfirm()); },
  servable: (build) => fwServable(build),
  // fw-auto.json lost: the build data/brain/fw-running names (v10 -> 0.54.10), never a guess of 0.53.8 for a v10 remote
  fallbackRunning: () => { try { const b = readFileSync(new URL('../data/brain/fw-running', import.meta.url), 'utf8').trim(); return Object.hasOwn(FW_VERSIONS, b) ? FW_VERSIONS[b] : null; } catch { return null; } },
  // 21 Dec (v11 ran out of memory): an install starts only after a minute with no layout and no picture to the remote.
  // 24 Dec: only those that come from someone using it (src/fwbusy.js): the docked screen's clock picture every minute
  // kept the install from ever starting on the dock
  busy: (t) => (t - uiBusyAt() < 60_000 ? 'waiting for a minute without the remote in use (keys, a live camera, a screen loading)' : null),
  // 21 Dec: data/brain/fw-boot = a build word (e.g. v12): install it at the remote's next genuine boot (fwauto bootStart)
  bootWord: () => fwWord('fw-boot'),
  // 21 Dec 21:15: data/brain/fw-install = a build word (e.g. v12): INSTALL MODE for 30 minutes from its writing (fwauto)
  installWord: () => fwWord('fw-install'),
  // 21 Dec, 21:51: data/brain/fw-recovery = a build word (e.g. v13): the RECOVERY OFFER for 30 minutes from its writing
  // (fwauto): every manifest offers that build, for the bootloader menu's recovery mode
  recoveryWord: () => fwWord('fw-recovery')
});
/** The build whose manifest and files the remote is served (21 Dec 21:15): the recovery offer's, install mode's or an
 *  auto window's, else the build it runs (data/brain/fw-running), never fw-patch's: a manifest with the running version
 *  but another build's crc made the start-up integrity check download the app every 5 s. null = stock. fw-running
 *  unknown: fw-patch's, as before. `ip` and `kind` (neeo.xml or an image file) are the request's (the recovery offer). */
export function fwServedBuild(ip, kind) {
  const b = fwAuto.servedBuild({ ip, kind });
  if (b !== undefined) return b === 'stock' ? null : b;
  try { const w = readFileSync(new URL('../data/brain/fw-running', import.meta.url), 'utf8').trim(); if (w === 'stock') return null; if (Object.hasOwn(FW_BUILDS, w)) return FW_BUILDS[w]; } catch { /* not known */ }
  return fwPatchWhich();
}
// 21 Dec: data/brain/fw-recovery is looked at every 5 s, so the offer is armed (its files checked, which takes a moment)
// before the recovery mode asks: that asks the manifest once, with nothing from the remote before it
setInterval(() => { try { fwAuto.recovery(); } catch (e) { log(`recovery offer check failed: ${e.message}`); } }, 5000).unref();
// while an install is due or under way: no warm-up, predict or ahead pictures and layouts (ui.js), no gzip (below)
setUiHold(() => fwAuto.hold(offered().want));
// v15 live picture (src/live.js): only the remote's configured fixed address (remote.address, env NEEO_REMOTE_IP wins).
// Not the address of its last start: the serial that start shows travels in plain HTTP, so anyone who has seen it could
// claim to be the remote (22 Dec security review). None configured: stills and 204.
setLiveRemote(() => REMOTE.address || null);
// firmware v17's Wi-Fi move (src/wifimove.js): offered only to the remote's fixed address, and only while this process
// builds the remote's gui_xml itself (our screens, no upstream), so the mark and the network come from the same place
export const wifi = createWifiMove({
  networks: () => REMOTE.wifi, remote: () => REMOTE.address, fw: () => fwRunning(), log: (l) => log(l),
  ready: () => (mode() !== 'ours' ? `the server is in ${mode()} mode: the move needs our screens (mode ours)` : upstream() ? `the remote is passed on to ${upstream()}: arm the move there` : null),
  reload: () => { try { writeFileSync(RELOAD_NOW, ''); } catch (e) { log(`wifi: reload-now not written (${e.message})`); } }
});
// firmware v18's docked screen (src/dock.js): v8's dock wake stays off while the screen is kept lit on the dock, and
// the night starting or ending reloads the remote (appConfig is read only with a gui_xml)
// 23 Dec: the dock mode (src/remoteprefs.js, Settings > Dock): Awake keeps v8's dock wake on, Screen the v18 attributes.
// The watch compares with the mode of the last gui_xml, so a choice made in Settings waits for its Reload (the row
// says "on reload") instead of reloading the remote under the person's finger.
setDockModeLog((l) => log(l));
watchDock({ cfg: () => dockMode.cfgFor(dockMode.applied() ?? dockMode.mode()), fw: () => fwRunning(), tz: TIMEZONE, log: (l) => log(l),
  reload: () => { try { writeFileSync(RELOAD_NOW, ''); } catch (e) { log(`dock screen: reload-now not written (${e.message})`); } } });
// 23 Dec, firmware v19: the DMA2D gap (option word dmagap=, remote.live.dma2d_gap) rides in appConfig, which the remote
// reads only with a gui_xml: a change asks it to reload (checked every 5 s; nothing on older builds). 24 Dec, v20:
// varLocal (option word varlocal, src/live.js varLocalOn) too
{
  let last = JSON.stringify(gapAttrs(fwRunning()));
  const t = setInterval(() => {
    const a = JSON.stringify(gapAttrs(fwRunning()));
    if (a === last) return;
    const was = last; last = a;
    if (a === 'null' || was === 'null') return; // the build changed, not the gap: the install reloads anyway
    log(`appConfig dma2dGap / varLocal: ${a} from now on; the remote reloads to take it`);
    try { writeFileSync(RELOAD_NOW, ''); } catch (e) { log(`dma2d gap: reload-now not written (${e.message})`); }
  }, 5000);
  t.unref?.();
}
// 23 Dec: keys without polls = the remote's poll loop has stopped (src/pollstall.js). After a wake from the docked
// screen (within 10 minutes) that holds the docked screen off (src/dock.js dockHold) until someone deletes the hold.
export const DOCK_STALL_WINDOW_MS = 10 * 60_000;
// src/alerts.js: the stall and the remote's own crash reports go to the log, Pushover, the Status page and HA
export const alerts = createAlerts({ log: (l) => log(l), onChange: (list) => remoteFeed.problems(list) });
// 23 Dec: the remote's Settings screen (src/ui/settings.js): its Firmware row (status only: the remote's actions come
// over UDP, so none may confirm an install; Status's "Install vN" does) and its Problems row (these alerts)
setSettingsDeps({
  fw: () => {
    let running = null; try { running = readFileSync(new URL('../data/brain/fw-running', import.meta.url), 'utf8').trim() || null; } catch { /* not known */ }
    const o = offered(), word = o.want ? offeredWord() : null, ready = fwAutoNeedsConfirm();
    // an offered build other than the running one that installs without asking: "vN installs on the dock"
    const coming = !ready && word && word !== running && o.want !== fwAuto.state().running && fwAutoMode() !== 'off' ? word : null;
    return { running, ready, coming };
  },
  alerts: () => alerts.list(),
  clearAlert: (key, why) => alerts.clear(key, why)
});
const pollStall = createPollStall({
  log: (l) => { log(l); if (!/^POLL STALL|^poll stall/.test(l)) return; console.warn('[brain]', l); },
  onBack: () => alerts.clear('stall', 'the remote polls again'),
  onStall: (s) => {
    alerts.raise('stall', 'stopped polling', `${s.keys} keys in ${Math.round((s.at - s.first) / 1000)} s but no poll since ${new Date(s.lastPoll).toLocaleTimeString('en-GB', { timeZone: TIMEZONE })}: its screens cannot change. On the remote: Settings > Reload, or hold POWER to restart it.`);
    const woke = uiDockWokeAt();
    if (!woke || s.lastPoll < woke || s.lastPoll - woke > DOCK_STALL_WINDOW_MS || dockMode.mode() !== 'screen') return;
    try { dockHold(`poll stall ${Math.round((s.lastPoll - woke) / 1000)} s after a wake from the docked screen (firmware ${fwRunning()})`); } catch (e) { log(`dock screen: hold not written (${e.message})`); return; }
    log('dock screen: HELD OFF after that stall: the next gui_xml (Reload) carries the stock dark dock and the remote is no longer sent to the docked screen. To have it back: delete data/brain/dock-screen-hold and Reload');
    console.warn('[brain] dock screen held off (data/brain/dock-screen-hold) after a poll stall that followed a wake from it');
  }
});
export const pollStallState = () => pollStall.state();
setSinkLog((l) => log(l));
export const fwAutoOn = () => fwAutoMode() !== 'off';
export function fwAutoSet(on) { writeAtomic(FW_AUTO_SWITCH, on ? 'on\n' : 'off\n'); }
/** The build offered for an install by itself (data/brain/fw-patch: a build word, or `stock` = build null) and the version
 *  it carries; want null when fw-patch names neither (missing, `off`, a typo): nothing is offered (fwpatch.js fwPatchOffer). */
const offered = () => { const o = fwPatchOffer(); return o ? { build: o.build, want: buildVersion(o.build) } : { build: null, want: null }; };
// 21 Dec (reliability review): an install is started only for a build whose files pass the same checks the firmware
// paths make, so the remote is never sent into an update that then gets a refused (404) manifest. Checked in the
// background when an install would otherwise start (the remote asleep on its dock), kept 10 minutes.
// 24 Dec: checked as soon as a build is wanted and kept fresh while it is (src/fwservable.js, fwPrime below), so a
// boot never finds the answer still to come.
const servable = createServable({ check: (build) => fwCheckServable(build), log: (l) => log(l) });
function fwServable(build) { return servable.get(build); }
/** The builds an install may be asked for now: the offered one when it is not the running version, and the words in
 *  fw-boot, fw-install and fw-recovery while they are armed. None while the switch is off. */
function fwWanted(t = Date.now()) {
  if (fwAutoMode() === 'off') return [];
  const o = offered(), out = new Set();
  if (o.want && o.want !== fwAuto.running()) out.add(o.build ?? 'stock');
  for (const [name, arm] of [['fw-boot', BOOT_ARM], ['fw-install', INSTALL_ARM], ['fw-recovery', RECOVERY_ARM]]) {
    const w = fwWord(name);
    if (w?.word && t - w.at < arm && (w.word === 'stock' || Object.hasOwn(FW_BUILDS, w.word))) out.add(w.word);
  }
  return [...out];
}
/** Start (or refresh) the file check of every build wanted now; the answers are kept for the boot. */
export function fwPrime(why = '') {
  for (const b of fwWanted()) servable.prime(b, why).catch(() => { /* kept as not servable */ });
}
/** Status: the file check of the offered build ({ ok, why, at, checking }). */
export const fwServableState = (build) => servable.state(build);
// every 5 s: a build written to fw-patch / fw-boot / fw-install / fw-recovery is checked within seconds, and a kept
// answer is refreshed before it runs out
setInterval(() => { try { fwPrime('a build is wanted'); } catch (e) { log(`firmware check failed: ${e.message}`); } }, 5000).unref();
async function fwCheckServable(build) {
  if (!standalone()) {
    // with a brain, its files are checked when the remote asks (serveFw); here only that the build is ours and verified
    if (build && loadPatched(build).verify?.passed !== true) throw new Error('the offline verification has not passed');
    return;
  }
  const stock = readFileSync(new URL('neeo.xml', STOCK_DIR), 'latin1');
  const folder = /<f>\/([0-9a-f]{40})\//.exec(stock)?.[1];
  if (!folder) throw new Error('no stock manifest');
  if (build) { await fwGate({ get: localFw, manifestPath: `/${folder}/neeo.xml`, ...loadPatched(build) }); return; }
  parseManifest(stock);
  for (const [f, kind] of [['neeo_release.bin', 'app'], ['recovery_release.bin', 'recovery'], ['bootloader_release.bin', 'bootloader']]) checkStockFile(kind, await localFw(`/${folder}/${f}`));
}
/** A manifest (Buffer) with the <v> the remote should see now (fwauto: the offered one only in an install window). */
function manifestNow(buf, want, ip) {
  const v = fwAuto.manifestVersion(want, ip);
  const out = Buffer.from(manifestWithVersion(buf.toString('latin1'), v), 'latin1');
  const r = fwAuto.recovery();
  if (v !== '0.53.8' || !out.equals(buf)) log(`firmware manifest: <v>${v}</v>${r && v === r.v ? ` (RECOVERY OFFER, asked by ${String(ip ?? '').replace(/^::ffff:/, '')})` : fwAuto.install()?.gui ? ' (INSTALL MODE)' : fwAuto.armed() ? ' (install window)' : ' (the version the remote runs)'}`);
  return out;
}
const FW_BY_VERSION = Object.fromEntries(Object.entries(FW_VERSIONS).map(([b, v]) => [v, b]));

// Crash guard: the remote fetches gui_xml without a query only when it boots (Settings > Reload adds ?serial=…).
// Two boots within two minutes while our interface is being served means it is probably crashing on it: switch the
// mode file to relay, so the next boot gets the brain's own interface, and say so in the log.
const boots = [];
/** Note a boot; true when it is the second within two minutes. */
let lastBoot = 0;
export function bootLoop(now = Date.now()) {
  boots.push(now); lastBoot = now;
  while (boots.length && now - boots[0] > 120_000) boots.shift();
  if (boots.length < 2) return false;
  boots.length = 0;
  return true;
}
const STARTED = Date.now();
// Auto-recovery (17 Dec, the owner: "can we have it auto recover"): after the guard has switched to relay, a remote that
// then stays up for 3 minutes (no further boot) was not crash-looping. The server goes back to ours and, in the next
// guidata answer, sends a pushAction ReloadGUI() so the remote fetches our interface by itself (a reload carries
// ?serial, so it is not counted as a boot). At most 3 recoveries an hour; after that relay stays until a person looks.
let guardTrip = 0, reloadPending = false;
const recoveries = [];
setInterval(() => {
  if (!guardTrip || Date.now() - Math.max(guardTrip, lastBoot) < 180_000) return; // 3 quiet minutes since the trip or the last boot
  if (mode() !== 'relay') { guardTrip = 0; return; } // a person already set the mode
  while (recoveries.length && Date.now() - recoveries[0] > 3_600_000) recoveries.shift();
  if (recoveries.length >= 3) { log('CRASH GUARD: 3 recoveries in the last hour; staying on relay until data/brain/mode is set by hand'); guardTrip = 0; return; }
  recoveries.push(Date.now()); guardTrip = 0;
  try { switchWrite(MODE, 'ours\n'); reloadPending = true; log('CRASH GUARD recovery: no boot for 3 minutes, back to ours; asking the remote to reload our interface'); }
  catch (e) { log(`CRASH GUARD recovery could not write the mode file: ${e.message}`); }
}, 30_000).unref();
function crashGuard(req, url) {
  if (local(req) || url.search) return;
  // 21 Dec: an install restarts the remote twice in a few minutes (fwauto window): not a crash loop
  if (fwAuto.installing()) { log('gui_xml without a query during a firmware install: not counted as a boot'); return; }
  // After a restart of THIS server the remote's open connections break and it checks in again with the same
  // query-less fetch without having booted (seen 2026-12-13 22:43:10): that one is not a boot.
  // 17 Dec: 45 s was too short (a reconnect came 46 s after a restart and counted), now 120 s
  if (Date.now() - STARTED < 120_000) { log('gui_xml without a query just after our own restart: a reconnect, not counted as a boot'); return 'reconnect'; }
  // 17 Dec 20:48: POWER held, Cancel in our question, and 2.6 s after the hold the remote fetched gui_xml without a
  // query (no boot: it kept reporting focus at once). A fetch within 30 s of a POWER hold is not counted as a boot.
  if (Date.now() - (globalThis.__neeoPwLong ?? 0) < 30_000) { log('gui_xml without a query just after POWER was held: not counted as a boot'); return 'reconnect'; }
  if (bootLoop()) {
    // standalone: there is no brain interface to fall back on, so the guard only says so
    if (standalone()) { log('CRASH GUARD: the remote booted twice within 2 minutes on our interface (standalone: no brain to fall back on, nothing changed)'); return; }
    try { switchWrite(MODE, 'relay\n'); } catch (e) { log(`CRASH GUARD could not write the mode file: ${e.message}`); }
    guardTrip = Date.now();
    log('CRASH GUARD: the remote booted twice within 2 minutes on our interface. data/brain/mode is now "relay"; set it back to "ours" once the cause is fixed.');
    throw new Error('crash guard');
  }
}

// Is our interface the one the remote has loaded? Our screenContent and pushActions name screens only our gui_xml
// has, so they are only sent once the remote has fetched it (or sends an action only our screens have). Kept in a
// file, so a server restart does not leave a remote that is on our screens without content.
const LOADED = new URL('../data/brain/ours-loaded', import.meta.url);
const RELOAD_NOW = new URL('../data/brain/reload-now', import.meta.url);
// 23 Dec: the good-build proof needs the current layout loaded by a start or a Reload (gui_xml?serial=...) since this
// process started, not only a query-less reconnect (after our own restart), which keeps whatever layout the remote had
let loadedByStart = false;
/** Has this build run on the remote long enough to keep its source as good (data/brain/good-src)? */
export function goodBuildProven({ mode, oursLoaded, stale, loadedByStart: byStart, loadedAt, lastPoll, now = Date.now() }) {
  return mode === 'ours' && !!oursLoaded && !stale && !!byStart && now - loadedAt >= 180_000 && now - lastPoll <= 30_000;
}
let oursLoaded = existsSync(LOADED), lastPoll = 0, loadedAt = 0, lastPollIp = null, remoteStart = 0, lastStartIp = null;
// 20 Dec (the owner: the setup page said "not seen" and the wrong firmware): the last poll and the last boot are kept in
// data/brain/remote-seen.json, so a restart of this server does not forget them (the remote may be asleep)
const SEEN_FILE = new URL('../data/brain/remote-seen.json', import.meta.url);
try { ({ poll: lastPoll = 0, ip: lastPollIp = null, boot: remoteStart = 0 } = JSON.parse(readFileSync(SEEN_FILE, 'utf8'))); } catch { /* none yet */ }
let seenWritten = 0;
function seenSave(force = false) {
  if (!force && Date.now() - seenWritten < 60_000) return;
  seenWritten = Date.now();
  try { writeAtomic(SEEN_FILE, JSON.stringify({ poll: lastPoll, ip: lastPollIp, boot: remoteStart })); } catch { /* read-only */ }
}
/** The remote started its app (a gui_xml with its serial and versions): kept for the setup page.
 *  21 Dec: a start after a download does NOT mean the download runs. A same-version image only lands in /flash; the
 *  bootloader menu (POWER 15 s, POWER + MUTE, OK) installs it, and every build reports 0.53.8. So data/brain/fw-running
 *  changes only when someone says the install is done (setup page, "I've installed it"). */
function remoteBooted(url) {
  remoteStart = Date.now(); seenSave(true);
  // 21 Dec: builds from v10 on report their own version (appversion); fwauto keeps it, and fw-running follows it
  const v = url?.searchParams.get('appversion');
  const finished = fwAuto.started(v, lastStartIp, url?.searchParams.get('serial'));
  const accepted = fwAuto.state().ip === String(lastStartIp ?? '').replace(/^::ffff:/, '') && fwAuto.state().reported === v;
  const build = accepted ? finished ?? FW_BY_VERSION[v] ?? null : null;
  if (build) try {
    const file = new URL('../data/brain/fw-running', import.meta.url);
    let was = ''; try { was = readFileSync(file, 'utf8').trim(); } catch { /* none */ }
    if (was !== build) { writeAtomic(file, `${build}\n`); log(`firmware: the remote runs ${build} (app version ${v}; was ${was || 'not known'})`); }
  } catch { /* read-only */ }
}
const uiStaleNow = () => loadedLayout !== GUI_LAYOUT || !loadedAt;
// which layout of our screens the remote has (ui.js GUI_LAYOUT): after a restart with a newer one, its focus stops
// are the old ones until Settings > Reload, and Home says so
let loadedLayout = (() => { try { return Number(/layout (\d+)/.exec(readFileSync(LOADED, 'utf8'))?.[1] ?? 1); } catch { return 0; } })();
uiStale(oursLoaded && loadedLayout !== GUI_LAYOUT);
function setLoaded(v, why) {
  if (v && why === 'fetched gui_xml') {
    loadedLayout = GUI_LAYOUT; uiStale(false); loadedAt = Date.now();
    try { writeFileSync(LOADED, `${new Date().toISOString()} layout ${GUI_LAYOUT}\n`); } catch { /* only a hint */ }
  }
  if (v === oursLoaded) return;
  oursLoaded = v;
  try { if (!v) rmSync(LOADED, { force: true }); else if (why !== 'fetched gui_xml') writeFileSync(LOADED, `${new Date().toISOString()} layout ${loadedLayout}\n`); } catch { /* only a hint */ }
  log(`remote ${v ? 'has' : 'no longer has'} our interface (${why})`);
}
const TEST_IDS = /^zz(npon|npoff|play|prev|next|volup|voldn|mute|press|ok|menu|img)$/; // ids the test screens also send
function oursAction(id) {
  pollStall.action(id);
  fwAuto.action(); // a key, a touch or the awake poke (~2 s): the remote is in use, not asleep on its dock
  if (!TEST_IDS.test(id)) setLoaded(true, `action ${id}`);
  return uiAction(id);
}

// The brain's guidata (its <version> must be passed on live: a wrong projectId makes the remote reload). Kept for
// 3 s so a remote polling every second costs the brain little; if the brain is slow or away, the last good answer.
// The brain's last good answers are also kept in files, so that we can still serve the remote after a restart of this
// server while the brain is away. (Not the captured stock files: their projectId may be an older one.)
const LAST_GUI = new URL('../data/brain/last-brain-gui.xml', import.meta.url), LAST_DATA = new URL('../data/brain/last-brain-guidata.xml', import.meta.url);
const readLast = (f) => { try { return readFileSync(f, 'utf8') || null; } catch { return null; } };
const writeLast = (f, x) => { try { writeAtomic(f, x, { mode: 0o600 }); } catch { /* only a fallback */ } };
let brainData = readLast(LAST_DATA), brainDataAt = 0, brainDataPending = null;
async function brainGuidata(path) {
  if (standalone()) { if (!brainData) throw new Error('standalone, but no data/brain/last-brain-guidata.xml'); return brainData; }
  if (brainData && Date.now() - brainDataAt < 3000) return brainData;
  // Round 9: an answer under a minute old is served at once and renewed behind it (the remote's poll no longer waits
  // ~30 ms, sometimes 100, for the brain every third second). Only the brain's <version> matters in it, and a change
  // there is passed on one poll later.
  const stale = brainData && Date.now() - brainDataAt < 60_000 ? brainData : null;
  brainDataPending ??= fetchBrain(path, 1500).then((b) => {
    const x = b.toString('utf8'), first = x.indexOf('<screenContent');
    if (!/^<update>[\s\S]*<\/update>\s*$/.test(x) || first < 0 || !x.startsWith('<screenContent id="active"', first)) throw new Error('brain guidata_xml not as expected');
    if (x !== brainData) writeLast(LAST_DATA, x);
    brainData = x; brainDataAt = Date.now();
    return x;
  }).finally(() => { brainDataPending = null; });
  if (!brainData) return brainDataPending;
  if (stale) { brainDataPending?.catch(() => {}); return stale; }
  // the brain is away: its last answer, and it is not asked again for 15 s, so the remote's polls stay fast
  return brainDataPending.catch((e) => { log(`brain guidata failed (${e.message}); using its last answer for 15 s`); brainDataAt = Date.now() + 12_000; return brainData; });
}

// The brain keeps its last pushAction in every guidata answer for good (after a doorbell radio jump, testpushaction:
// ChangeScreen('9001',1)). The remote runs a pushAction once per new actionID, but a freshly booted remote has seen
// none, so it took that old one as new and opened the Doorbell screen by itself a second after landing on Home
// (2026-12-15 20:07 and 20:17). The brain's pushAction is passed on only for 90 s after it first appears; the one
// already there when this server starts counts as old.
const PUSH_RE = /<pushAction\b[^>]*\/>/g;
let brainPush = (brainData ?? '').match(PUSH_RE)?.join('') ?? '', brainPushAt = 0;
export function dropStalePush(x, now = Date.now()) {
  const cur = x.match(PUSH_RE)?.join('') ?? '';
  if (cur !== brainPush) { brainPush = cur; brainPushAt = now; }
  return cur && now - brainPushAt >= 90_000 ? x.replace(PUSH_RE, '') : x;
}

let lastBrainGui = readLast(LAST_GUI), pokes = 0;
/** Round 1, item 4: standalone with none of the brain's captured screens can only answer 404. Why, or null. */
export function standaloneProblem() {
  if (!standalone()) return null;
  const miss = [lastBrainGui ?? readLast(LAST_GUI) ? null : 'last-brain-gui.xml', brainData ?? readLast(LAST_DATA) ? null : 'last-brain-guidata.xml'].filter(Boolean);
  return miss.length ? `data/brain/${miss.join(' and data/brain/')} ${miss.length > 1 ? 'are' : 'is'} missing, so the remote gets 404. Run once with the brain (mode ours, brain.ip set) to capture its interface, then switch standalone on` : null;
}
// 21 Dec (firmware review): a gzipped answer costs the remote a 102 419-byte buffer plus the unpacked copy and the
// inflate time, for a few ms of air at most for answers under ~16 kB: only bigger ones go gzipped (gui_xml always)
export const GZIP_MIN = 16_000;
// Q8 (21 Dec): our gui_xml gzipped once per text (a restart, a reload and the next start send the same bytes): the
// last two by sha1, so a boot answer costs no 250 kB gzip on the event loop
const gzCache = new Map();
export function gzipOnce(xml) {
  const key = createHash('sha1').update(xml).digest('hex');
  let gz = gzCache.get(key);
  if (!gz) { gz = gzipSync(Buffer.from(xml)); gzCache.set(key, gz); while (gzCache.size > 2) gzCache.delete(gzCache.keys().next().value); }
  return gz;
}
// Q8: the first guidata answer after each key (a UDP action) is always written, with how long after the key it went
const afterKey = { id: null, at: 0 };
// item 7: answer out -> the remote closes the socket, for pictures and guidata, summarised once a minute (closelag.js)
const closeLag = createCloseLag({ log: (l) => log(l) });
/** The gzipped answer, or null when it goes plain (small, not asked for, or no smaller). */
export function guidataGzip(body, acceptEncoding) {
  if (body.length <= GZIP_MIN || !/\bgzip\b/i.test(acceptEncoding ?? '')) return null;
  const gz = gzipSync(body, { level: 6 });
  return gz.length < body.length ? gz : null;
}
const IDLE_LOG_EVERY = 60, idleLog = { skipped: 0, cur: null };
// 21 Dec: how long the event loop was held up since the last poll line (perf_hooks): p99 and the worst, in ms.
// monitorEventLoopDelay samples with a timer every LOOP_RES ms and records how late it fired PLUS that resolution (an
// idle loop reads about 10 ms), so the resolution is taken off (floor 0): the numbers are the real delay.
const LOOP_RES = 10;
const loopDelay = monitorEventLoopDelay({ resolution: LOOP_RES }); loopDelay.enable();
const loopMs = (ns) => Math.max(0, Math.round(ns / 1e6) - LOOP_RES);
const loopNote = () => { const r = ` loop p99 ${loopMs(loopDelay.percentile(99))} max ${loopMs(loopDelay.max)}ms`; loopDelay.reset(); return r; };
// 21 Dec (reliability review): in standalone there is no brain interface to fall back on, so a failure while building
// our answer used to be a 404: at a boot the remote had no interface, and a guidata whose content failed left layouts
// counted as sent that never left. Now: the last gui_xml that built is served again (kept in
// data/brain/last-good-gui.xml, mode 600: it holds the brain's file), and a guidata answer goes out without our part
// (which is then sent again: uiLost), with a log line at most once a minute.
const LAST_GOOD_GUI = new URL('../data/brain/last-good-gui.xml', import.meta.url);
let lastGoodGui = readLast(LAST_GOOD_GUI), oursFailedAt = 0;
if (lastGoodGui && lastGoodGui.length > GUI_MAX) lastGoodGui = null; // 25 Dec: never fall back to one too large
export function buildGuiOrLast(brainXml, opts) {
  try {
    const xml = buildOursGui(brainXml, opts);
    if (xml !== lastGoodGui) { lastGoodGui = xml; writeAtomicAsync(LAST_GOOD_GUI, xml, { mode: 0o600 }).catch(() => {}); }
    return xml;
  } catch (e) {
    if (!lastGoodGui) throw e;
    log(`OUR GUI_XML DID NOT BUILD (${e.message}): serving the last one that did (data/brain/last-good-gui.xml). Fix the cause.`);
    if (/over the \d+ the remote/.test(e.message)) alerts.raise('guisize', 'screens too large', `the server built screens too large for the remote (${e.message.match(/is (\d+) bytes/)?.[1]} bytes) and sent the last good ones instead. An option word or a config change made them grow.`, { forMs: 6 * 3600_000 });
    return lastGoodGui;
  }
}
/** The setup page's viewer (src/viewer/): our gui_xml as the remote would get it at its next reload, built from the
 *  brain's last gui_xml with the theme the remote has (keepTheme: nothing is written, the remote's state is not moved).
 *  null when there is no brain gui_xml on this machine yet (or it does not build). */
export function viewerGui(ui) {
  const brainXml = lastBrainGui ?? readLast(LAST_GUI);
  if (!brainXml) return ui ? null : lastGoodGui;
  // built by the viewer's own ui.js instance (ui), so the real remote's tables (INSTANT_ACTS) are not rebuilt; the
  // last one served only when no instance is given
  try { return buildOursGui(brainXml, { keepTheme: true, ...(ui ? { ui } : {}) }); } catch (e) { log(`viewer: our gui_xml did not build (${e.message})`); return ui ? null : lastGoodGui; }
}
function oursFailed(e) {
  if (Date.now() - oursFailedAt > 60_000) { oursFailedAt = Date.now(); log(`OUR GUIDATA FAILED (${e.message}): answered without our content, which is sent again`); }
  try { uiLost(); } catch { /* only a resend */ }
  return '';
}
/** The guidata answer: the brain's, our part after its screenContent; if the checks refuse our part, without it. */
export function guidataBody(brain, reload, ours) {
  const at = (o) => Buffer.from(checkGuidata(brain.replace(PUSH_RE, reload ? '' : '$&').replace(/<\/update>\s*$/, reload + o + '</update>')));
  try { return { body: at(ours), ours }; } catch (e) { if (!ours) throw e; oursFailed(e); return { body: at(''), ours: '' }; }
}

async function serveOurs(req, res, url) {
  // round 2, item 17: a request this server sent itself (fetchBrain carries the header) is never answered with our screens
  if (req.headers[HOP_HEADER]) throw new Error('the request came from this server itself');
  const t0 = Date.now(), who = req.socket.remoteAddress;
  if (url.pathname === '/projects/home/tr2/gui_xml') {
    // the brain's file is fetched live (its projectId changes when it re-pairs); if the brain is away, its last one
    let away = false;
    const brainXml = await fetchBrain(url.pathname + url.search, 8000).then((b) => {
      const x = b.toString('utf8');
      if (x !== lastBrainGui) writeLast(LAST_GUI, x);
      return (lastBrainGui = x);
    }, (e) => {
      if (!lastBrainGui) throw e;
      if (!standalone()) { log(`brain gui_xml failed (${e.message}); building from its last one`); away = true; }
      return lastBrainGui;
    });
    // Not counted while the brain is away: the remote's next boot step (checkAirkey, relayed to the brain) then fails
    // and it asks for gui_xml again every few seconds, which is not a crash (seen 2026-12-13 22:06).
    // 20 Dec (black corners round the Home banner at dusk): a reconnect does not make the remote apply a new layout,
    // so the theme stays the one its page already has; choosing again there painted night corners on a day page
    const reconnect = !away && crashGuard(req, url) === 'reconnect';
    // 22 Dec (About said "Patched v10" on v13's first start): the start's version is recorded (fw-running) BEFORE the
    // answer is built, so the About screen in it names the build the remote runs now
    const start = !local(req) && url.searchParams.has('serial');
    if (start) { lastStartIp = req.socket.remoteAddress; remoteBooted(url); }
    let xml = liveAs(req.socket.remoteAddress, () => buildGuiOrLast(brainXml, { keepTheme: reconnect })), what = 'our gui_xml', plain = false;
    // 21 Dec: a query-less fetch is the connect probe of a boot or a reconnect (fwauto tells a genuine boot by what follows)
    if (!local(req) && !url.search) fwAuto.probe(who);
    // 24 Dec: a start that may become a boot install waits (at most BOOT_WAIT) for a file check still under way, so the
    // boot is not passed by for want of the answer
    if (start && !local(req)) { const o = offered(); if (o.want && o.want !== fwAuto.running() && !fwAuto.install()) await servable.wait(o.build ?? 'stock', BOOT_WAIT); }
    if (!local(req)) { uiReset(url.search ? 'reload' : 'boot or reconnect'); setLoaded(true, 'fetched gui_xml'); if (start) loadedByStart = true; if (start) { const o = offered(); if (!fwAuto.install()) fwAuto.bootStart(o.build ?? 'stock', o.want, who); } } // the remote's fresh GUI starts on Home with empty live areas
    // 21 Dec (boot install): while its window is open, the small gui_xml (no pictures, out of the 300 kB slot class)
    // 21 Dec 21:15: INSTALL MODE: every gui_xml, with a query or not, after a POWER hold or not
    const instMode = !local(req) && !!fwAuto.install();
    if (!local(req) && (instMode || fwAuto.bootInstall())) {
      try { xml = buildInstallGui(brainXml); what = `the small install gui_xml (${instMode ? 'INSTALL MODE' : 'boot install'}, not gzipped: no 100 kB inflate buffer)`; plain = true; }
      catch (e) { log(`firmware: the small install gui_xml did not build (${e.message}); serving ours${instMode ? ' (install mode offers nothing until it builds)' : ''}`); }
    }
    if (instMode && plain) res.once('finish', () => fwAuto.installGui());
    if (!plain && !local(req)) xml = wifi.guiXml(xml, who);
    if (plain) sendRemote(res, 'text/xml; charset=utf-8', Buffer.from(xml));
    else sendRemote(res, 'text/xml; charset=utf-8', gzipOnce(xml), ['Vary', 'Accept-Encoding', 'Content-Encoding', 'gzip']);
    log(`ours ${who} ${req.method} ${req.url} -> ${what} ${xml.length}B ${Date.now() - t0}ms`);
    return true;
  }
  if (url.pathname === '/projects/home/tr2/guidata_xml') {
    // with Content-Length, as the brain does (gzipped when big, below); ours goes after its screenContent id="active"
    if (!local(req)) { pollStall.poll(); lastPoll = Date.now(); lastPollIp = req.socket.remoteAddress?.replace(/^::ffff:/, '') ?? null; seenSave(); fwAuto.poll(req.socket.remoteAddress); }
    // 21 Dec: tr2version = the version the remote runs, or once, when an install is due on the dock, the offered one
    let brain = dropStalePush(await brainGuidata(url.pathname));
    if (!local(req)) { const o = offered(); brain = withTr2version(brain, fwAuto.tr2version(o.build ?? 'stock', o.want, req.socket.remoteAddress)); }
    // from this machine: a look at one screen's content (?zzpeek=<name>) that leaves the remote's state alone
    let ours;
    // 21 Dec: while an install window is open nothing of ours goes (the remote shows its own update screen and needs
    // every byte of memory for the 1 MB app image)
    try { ours = local(req) ? uiGuidata({ peek: url.searchParams.get('zzpeek') ?? (uiCurrent() === 'sys' ? 'home' : uiCurrent()) }) : oursLoaded && !fwAuto.armed() && !fwAuto.install() ? liveAs(req.socket.remoteAddress, () => uiGuidata()) : ''; }
    catch (e) { ours = oursFailed(e); }
    // auto-recovery: once, a reload of the whole interface (the remote then fetches our gui_xml)
    // 19 Dec: data/brain/reload-now (made by hand or a tool) = ask the remote to reload once, as Settings > Reload does
    const asked = !local(req) && existsSync(RELOAD_NOW);
    if (asked) { try { unlinkSync(RELOAD_NOW); } catch { /* gone */ } log('reload-now: ReloadGUI() sent to the remote'); }
    // 21 Dec: after a failed firmware install (or a boot install that ended without one) the remote sits on NEEO's
    // startup interface or the small install one: once, a ReloadGUI() brings ours back (fwauto takeReload)
    const fwReload = !local(req) && fwAuto.takeReload();
    // 25 Dec: day turned to night (or back) on Auto: the whole interface reloads in the new colours once the remote is left alone
    const themeReload = !local(req) && !asked && !fwReload && oursLoaded && !fwAuto.armed() && !fwAuto.install() && uiThemeDue();
    if (themeReload) log(`theme: ReloadGUI() sent to the remote (the sun says ${uiTheme().name === 'day' ? 'night' : 'day'}; idle)`);
    const reload = asked || fwReload || themeReload || (!local(req) && reloadPending && !oursLoaded) ? `<pushAction actionID="${Date.now()}" callback="ReloadGUI()" />` : '';
    if (reload) { reloadPending = false; if (!fwReload && !asked && !themeReload) log('CRASH GUARD recovery: ReloadGUI() sent to the remote'); }
    let body; ({ body, ours } = guidataBody(brain, reload, ours));
    // round 9: a screen's layout is sent once, so an answer that never left must not count as sent
    if (!local(req) && ours) res.once('close', () => { if (!res.writableFinished) { try { uiLost(); } catch { /* only a resend */ } } });
    // 21 Dec: an answer over GZIP_MIN bytes (16 kB) goes gzipped when the request says it takes gzip (the remote's HTTP layer
    // sends Accept-Encoding: gzip on every request, and takes our gzipped gui_xml), with the header names in the case
    // gui_xml has always had. The ~12 kB budget (ui.js) still counts the bytes before compression.
    const gz = !local(req) && fwAuto.hold(offered().want) ? null : guidataGzip(body, req.headers['accept-encoding']); // 21 Dec: none while an install is due or under way (a 102 419 B buffer on the remote each)
    if (!local(req)) closeLag.track('guidata', res, (gz ?? body).length);
    if (gz) sendRemote(res, 'text/xml; charset=utf-8', gz, ['Vary', 'Accept-Encoding', 'Content-Encoding', 'gzip']);
    else sendRemote(res, 'text/xml; charset=utf-8', body);
    // 21 Dec: an idle poll (nothing but values and the poke, quick, small) is no longer a line of its own: one line
    // every IDLE_LOG_EVERY of them says how many there were. Layouts, pushes other than the poke, slow or big answers,
    // a screen change and anything from this machine are always written.
    const ms = Date.now() - t0, content = /<screenContent id="z/.test(ours), cur = uiCurrent();
    const push = /<pushAction\b(?![^>]*zzpoke)/.test(ours) || !!reload;
    const key = !local(req) && afterKey.id ? ` (first after key ${afterKey.id} +${Date.now() - afterKey.at}ms)` : '';
    if (key) afterKey.id = null;
    const quiet = !key && !local(req) && !content && !push && ms < 50 && body.length <= 2000 && cur === idleLog.cur;
    if (!quiet || ++idleLog.skipped >= IDLE_LOG_EVERY) {
      const was = quiet ? idleLog.skipped - 1 : idleLog.skipped;
      log(`ours ${who} ${req.method} ${req.url} -> guidata ${body.length}B [${cur}]${content ? ' +content' : ''}${push ? ' +push' : ''} ${ms}ms${gz ? ` (gzip ${gz.length}B)` : ''}${key}${was ? ` (after ${was} quiet polls not written)` : ''}${local(req) ? '' : loopNote()}`);
      if (!local(req)) { idleLog.skipped = 0; idleLog.cur = cur; }
    }
    return true;
  }
  // v15's live picture (src/live.js, docs/FIRMWARE-V15.md): each request the newest camera frame as a JPEG, or 204 to
  // end the remote's loop (its last frame stays on the screen). Each frame is a line only every 10 (live.js logs those).
  if (LIVE_RE.test(url.pathname)) {
    const r = await liveFrame(url.pathname, { from: req.socket.remoteAddress }).catch((e) => ({ status: 204, why: `failed: ${e.message}` }));
    if (r.status === 200) sendRemote(res, 'application/x-lzip', r.body);
    else res.writeHead(204, 'No Content', ['Date', new Date().toUTCString(), 'Content-Length', '0', ...REMOTE_HEADERS]).end();
    if (r.status !== 200) log(`ours ${who} ${req.method} ${req.url} -> 204 (${r.why}) ${Date.now() - t0}ms`);
    return true;
  }
  const c = url.pathname.match(/^\/neeo\/c\/([0-9a-f]{16})$/);
  if (c) {
    const cardUrl = `neeo/c/${c[1]}`;
    if (!local(req)) uiFetchStart(cardUrl);
    const out = await render(c[1]).catch((e) => { log(`ours card ${c[1]} failed ${e.message}`); return null; });
    if (out && !local(req)) {
      // When does the remote have the picture? When it closes the connection, or, if it keeps it open, an estimate
      // from the size (the kernel takes the bytes at once). ui.js switches a picture in only after this.
      let done = false;
      const fin = (why) => { if (done) return; done = true; uiFetched(cardUrl, Date.now() - t0); if (out.z.length > 40_000) log(`ours card ${c[1]} ${out.z.length}B delivered after ${Date.now() - t0}ms (${why})`); };
      res.once('finish', () => {
        if (req.socket.destroyed) return fin('closed');
        const sock = req.socket, onClose = () => { clearTimeout(tm); fin('closed'); };
        const tm = setTimeout(() => { sock.off('close', onClose); fin('estimate'); }, 100 + out.z.length / 400);
        sock.once('close', onClose);
      });
    }
    if (!out) notFound(res);
    else if (local(req) && url.searchParams.has('png')) res.writeHead(200, { 'Content-Type': 'image/png' }).end(await cardPng(c[1]));
    // Round 12: with `jpeg` in ui-options a card may be a baseline JPEG. The remote tells JPEG, PNG and 4ZL apart by
    // their first bytes (IdentifyAndCreateImageContent), so the Content-Type stays the one it has always had from the
    // brain and from us.
    else { if (!local(req)) closeLag.track('picture', res, out.z.length); sendRemote(res, 'application/x-lzip', out.z); }
    // c<port>#<n>: which connection, and its how-manyeth request (shows whether the remote reuses connections)
    const sk = req.socket; sk.zzn = (sk.zzn ?? 0) + 1;
    log(`ours ${who} ${req.method} ${req.url} -> ${out ? `${picKind(out.z) === 'jpeg' ? 'jpeg' : out.z[13] === 1 ? '4zl3' : out.z[13] === 2 ? '4zl2' : '4zl'} ${out.z.length}B` : '404'} ${Date.now() - t0}ms c${sk.remotePort}#${sk.zzn}`);
    return true;
  }
  const su = url.pathname.match(/^\/shorturl\/(zz.*)$/);
  if (su) {
    oursAction(su[1]);
    sendRemote(res, 'text/html; charset=utf-8', Buffer.from('OK'));
    log(`ours ${who} action ${su[1]} via http`);
    return true;
  }
  return false;
}

// ── test mode: the brain's screens plus Now Playing ──────────────────
async function serveTest(req, res, url) {
  const t0 = Date.now(), who = req.socket.remoteAddress;
  if (url.pathname === '/projects/home/tr2/gui_xml') {
    let xml = (await fetchBrain(url.pathname + url.search)).toString('utf8');
    const appleTv = /(<button [^>]*ActivateScenario\('6751179528971747328'[^>]*\/>)/;
    if (!appleTv.test(xml) || !/<\/doc>\s*$/.test(xml)) throw new Error('brain gui_xml not as expected');
    xml = xml.replace(appleTv, `$1\n${NP_BUTTON}`).replace(/<\/doc>\s*$/, npScreen(HOME_SCREEN) + '</doc>');
    if (!local(req)) { npReset(); setLoaded(false, 'gui_xml in mode test'); } // the remote's fresh GUI starts on the brain's screens with an empty live area
    sendRemote(res, 'text/xml; charset=utf-8', gzipOnce(xml), ['Vary', 'Accept-Encoding', 'Content-Encoding', 'gzip']);
    log(`ours ${who} ${req.method} ${req.url} -> test gui_xml ${xml.length}B ${Date.now() - t0}ms`);
    return true;
  }
  if (url.pathname === '/projects/home/tr2/guidata_xml') {
    // Live data (KNOWLEDGE 8e): ours goes after the brain's own screenContent id="active", never before it
    const brainXml = (await fetchBrain(url.pathname + url.search)).toString('utf8');
    const first = brainXml.indexOf('<screenContent');
    if (!/^<update>[\s\S]*<\/update>\s*$/.test(brainXml) || first < 0 || !brainXml.startsWith('<screenContent id="active"', first)) throw new Error('brain guidata_xml not as expected');
    const body = Buffer.from(brainXml.replace(/<\/update>\s*$/, npContent() + '</update>'));
    sendRemote(res, 'text/xml; charset=utf-8', body);
    log(`ours ${who} ${req.method} ${req.url} -> test guidata ${body.length}B${npVisible() ? ' np' : ''} ${Date.now() - t0}ms`);
    return true;
  }
  const art = url.pathname.match(/^\/neeo\/art\/([0-9a-f]{12})\/(\d+)$/);
  if (art) {
    // album art for the Now Playing screen; the hash names a picture we offered in guidata
    const body = await npArt(art[1], +art[2], to4zl).catch((e) => { log(`ours art ${art[1]} failed ${e.message}`); return null; });
    if (body) sendRemote(res, 'application/x-lzip', body); else notFound(res);
    log(`ours ${who} ${req.method} ${req.url} -> ${body ? `4zl ${body.length}B` : '404'} ${Date.now() - t0}ms`);
    return true;
  }
  const su = url.pathname.match(/^\/shorturl\/(zz.*)$/);
  if (su) {
    npAction(su[1]);
    sendRemote(res, 'text/html; charset=utf-8', Buffer.from('OK'));
    log(`ours ${who} action ${su[1]} via http`);
    return true;
  }
  return false;
}

// ── firmware patch (docs/REMOTE-ASSETS.md §10): OFF unless data/brain/fw-patch holds the word `on` ─────────
// With the switch off nothing below runs and the four firmware paths are relayed as always. With it on, the remote is
// offered the brain's manifest with only <crc> changed and the patched app image, but only after src/fwpatch.js has
// checked, against the brain, right now: version, rcrc, bcrc, both paths, the recovery and bootloader bytes (stock,
// by size, cksum and sha256) and the patched image (stock outside its ROMFS bar the code patches pinned in fwpatch.js, verified offline). Any doubt: the
// brain's own manifest and files, untouched, and a loud line in the log. Recovery and bootloader are never read from
// our disk: they are relayed from the brain and compared with the bytes just checked.
// From this machine only, ?zzfwpatch=1 on one of the four paths shows what the remote would get with the switch on.
let fwCache = null;
async function fwState(folder, build) {
  if (fwCache && fwCache.folder === folder && fwCache.build === build && Date.now() - fwCache.at < 30_000) return fwCache.gate;
  fwCache = null;
  const gate = await fwGate({ get: (p) => fetchBrain(p), manifestPath: `${folder}/neeo.xml`, ...loadPatched(build) });
  fwCache = { folder, build, at: Date.now(), gate };
  return gate;
}
async function serveFw(req, res, url, build) {
  const kind = FW_PATH.exec(url.pathname)[1], who = req.socket.remoteAddress;
  let gate;
  try { gate = await fwState(url.pathname.slice(0, 41), build); }
  catch (e) {
    log(`FW-PATCH REFUSED (${kind}, asked by ${who}): ${e instanceof FwRefused ? e.message : `check failed: ${e.message}`}. RELAYING THE BRAIN'S STOCK FIRMWARE UNTOUCHED. Until this is understood, empty data/brain/fw-patch (the remote then keeps the build it runs; the word stock would install stock) or set data/brain/fw-auto to off.`);
    return false;
  }
  log(`FW-PATCH ${kind} for ${who} [build ${build}]: checks passed (version ${gate.paths.v}, rcrc ${gate.paths.rcrc} and bcrc ${gate.paths.bcrc} stock, recovery and bootloader bytes stock) -> ${kind === 'neeo.xml' ? `manifest with crc ${gate.crc} (the brain's has ${gate.paths.crc})` : kind === 'neeo_release.bin' ? `PATCHED app image, crc ${gate.crc}` : 'the brain\'s stock file, compared byte for byte'}`);
  // 17 Dec, the Firmware screen (ui.js `fwinfo`): which build the remote last fetched the app image of, and when
  if (kind === 'neeo_release.bin') try { writeFileSync(new URL('../data/brain/fw-served.json', import.meta.url), JSON.stringify({ build, crc: gate.crc, who, at: Date.now() })); } catch {}
  if (kind === 'neeo_release.bin' && !local(req)) fwAuto.appFetched(who);
  if (kind === 'neeo_release.bin' && !local(req) && !req.headers.range) res.once('finish', () => fwAuto.appDone(who, build)); // the whole image went
  const g = kind === 'neeo.xml' ? { ...gate, manifest: manifestNow(gate.manifest, buildVersion(build), who) } : gate;
  relayHttp(req, res, (buf, r) => {
    if (r.headers['content-encoding']) throw new FwRefused(`${kind}: the brain sent it ${r.headers['content-encoding']}-encoded`);
    return fwBody(kind, g, r.statusCode, r.headers['content-range'], buf);
  });
  return true;
}

// ── answers the brain would give, for running without it ────────────────────────────────────────────────────
// checkAirkey: the brain answers `OK` (2 bytes) to its own remote; log uploads: 200, empty; /systeminfo: its last copy.
const SYSINFO = new URL('../data/brain/systeminfo.json', import.meta.url);
function localAnswer(req, res, url) {
  const who = req.socket.remoteAddress;
  let what;
  if (url.pathname === '/projects/checkAirkey') { send(res, 'text/html; charset=utf-8', Buffer.from('OK')); what = 'OK'; }
  else if (req.method === 'POST' && url.pathname.startsWith('/guilogger/')) { req.resume(); send(res, 'text/html; charset=utf-8', Buffer.alloc(0)); what = 'kept'; }
  else if (url.pathname === '/systeminfo' && existsSync(SYSINFO)) { send(res, 'application/json; charset=utf-8', readFileSync(SYSINFO)); what = 'last copy'; }
  else if (url.pathname.startsWith('/shorturl/')) { send(res, 'text/html; charset=utf-8', Buffer.from('OK')); what = 'ignored (no brain)'; }
  else return false;
  log(`local ${who} ${req.method} ${url.pathname} -> ${what}`);
  return true;
}

// Firmware from disk: the stock manifest and files the brain served (data/firmware/stock), checked against the pinned
// sha256 by the same fwGate as always, plus the patched app image when data/brain/fw-patch names a build.
const STOCK_DIR = new URL('../data/firmware/stock/', import.meta.url);
function localFw(path) {
  const m = /^\/([0-9a-f]{40})\/(neeo\.xml|neeo_release\.bin|recovery_release\.bin|bootloader_release\.bin)$/.exec(path);
  if (!m) return Promise.reject(new Error(`not a firmware path: ${path}`));
  const folder = /<f>\/([0-9a-f]{40})\//.exec(readFileSync(new URL('neeo.xml', STOCK_DIR), 'latin1'))?.[1];
  if (m[1] !== folder) return Promise.reject(new Error(`firmware folder ${m[1]} is not the stock one`));
  return Promise.resolve(readFileSync(new URL(m[2], STOCK_DIR)));
}
// 21 Dec: the remote asks for the manifest on every wake, just before its first poll, and each request ran the whole
// gate (reading ~3 MB, a cksum of the 1 MB image in JS, sha256s): 15 to 20 ms on the dev box, on the event loop. The
// gate's answer is now kept while none of the files it read has changed (size and mtime of each, checked on every
// request: a few stat calls). A refused gate is never kept, so a refusal is checked again every time.
let fwLocalCache = null; // { key, gate }
function fwLocalKey(folder, build) {
  const sig = (u) => { try { const st = statSync(u); return `${st.size}:${st.mtimeMs}`; } catch { return '-'; } };
  const dir = new URL(`../data/firmware/${build}/`, import.meta.url);
  return [folder, build, ...['neeo.xml', 'neeo_release.bin', 'recovery_release.bin', 'bootloader_release.bin'].map((f) => sig(new URL(f, STOCK_DIR))),
    sig(new URL('neeo_release.bin', dir)), sig(new URL('verify.json', dir))].join('|');
}
async function fwLocalGate(folder, build) {
  const key = fwLocalKey(folder, build);
  if (fwLocalCache?.key === key) return fwLocalCache.gate;
  const gate = await fwGate({ get: localFw, manifestPath: `${folder}/neeo.xml`, ...loadPatched(build) });
  fwLocalCache = { key, gate };
  return gate;
}
/** A request's header names in order, with the values of the harmless ones (never a query, a cookie or a token). */
const reqShape = (req) => {
  const keep = new Set(['host', 'user-agent', 'accept', 'accept-encoding', 'connection', 'range', 'content-length']);
  const r = req.rawHeaders ?? [], out = [];
  for (let i = 0; i + 1 < r.length; i += 2) out.push(keep.has(r[i].toLowerCase()) ? `${r[i]}: ${String(r[i + 1]).slice(0, 60)}` : r[i]);
  return `[${out.join(' | ')}] HTTP/${req.httpVersion}`;
};
async function serveFwLocal(req, res, url, build) {
  const kind = FW_PATH.exec(url.pathname)[1], who = req.socket.remoteAddress, folder = url.pathname.slice(0, 41);
  let want, crc = null;
  try {
    if (build) {
      const gate = await fwLocalGate(folder, build);
      want = kind === 'neeo.xml' ? gate.manifest : kind === 'neeo_release.bin' ? gate.image : kind === 'recovery_release.bin' ? gate.recovery : gate.bootloader;
      crc = gate.crc;
    } else {
      want = await localFw(url.pathname);
      if (kind !== 'neeo.xml') checkStockFile(kind === 'neeo_release.bin' ? 'app' : kind === 'recovery_release.bin' ? 'recovery' : 'bootloader', want);
    }
    if (kind === 'neeo.xml' && !local(req)) want = manifestNow(want, buildVersion(build), who);
  } catch (e) {
    log(`FW local ${kind} for ${who} REFUSED: ${e.message}. Answering 404.`);
    notFound(res); return;
  }
  const type = kind === 'neeo.xml' ? 'text/xml' : 'application/octet-stream';
  const r = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
  // 21 Dec: the whole app image (or the part that ends it) went: the recovery offer keeps its manifest until the next start
  // 22 Dec (security review): only a full answer (no Range asked) counts as the whole image; fwauto also checks the address
  if (kind === 'neeo_release.bin' && !local(req) && !req.headers.range) res.once('finish', () => fwAuto.appDone(who, build ?? 'stock'));
  // 22 Dec: what the recovery mode's requests look like (header names and the harmless values), to tell it from the app
  if (!local(req) && fwAuto.recovery()) log(`RECOVERY OFFER: ${kind} asked by ${String(who ?? '').replace(/^::ffff:/, '')} with headers ${reqShape(req)}`);
  if (r && +r[1] < want.length) {
    const a = +r[1], b = Math.min(r[2] ? +r[2] : want.length - 1, want.length - 1);
    res.writeHead(206, 'Partial Content', ['Date', new Date().toUTCString(), 'Content-Type', type, 'Content-Length', String(b - a + 1), 'Content-Range', `bytes ${a}-${b}/${want.length}`, ...BASE_HEADERS]);
    res.end(want.subarray(a, b + 1));
  } else send(res, type, want);
  log(`FW local ${kind} for ${who} [${build ?? 'stock'}] -> ${want.length}B${r ? ` range ${req.headers.range}` : ''}`);
  // 19 Dec: the Firmware screen's "Remote last downloaded" in standalone too (as serveFw does)
  if (kind === 'neeo_release.bin' && !r) try { writeFileSync(new URL('../data/brain/fw-served.json', import.meta.url), JSON.stringify({ build: build ?? 'stock', crc, who, at: Date.now() })); } catch {}
  if (kind === 'neeo_release.bin' && !r && !local(req)) fwAuto.appFetched(who); // a second whole fetch in one window: the first failed
}

// ── what the admin page shows (Phase 4) ──────────────────────────────────────────────────────────────────────
// The last requests from anything but this machine: when and from where, and what kind (the path's kind only, never
// its query: checkAirkey carries the airkey). The pairing wizard shows "remote seen at 10:42 from 1.2.3.4" from it.
const SEEN = [];
const seenKind = (p) => (p === 'udp' ? 'action (udp)' : /checkAirkey/.test(p) ? 'checkAirkey' : /\/gui_xml$/.test(p) ? 'gui_xml' : /\/guidata_xml$/.test(p) ? 'guidata'
  : FW_PATH.test(p) ? 'firmware' : /^\/shorturl\//.test(p) ? 'action' : /^\/neeo\/c\//.test(p) ? 'picture' : /^\/guilogger\//.test(p) ? 'log upload' : 'other');
function noteSeen(ip, path) {
  const what = seenKind(path), at = Date.now(), who = String(ip ?? '').replace(/^::ffff:/, '');
  const last = SEEN[0];
  if (last && last.ip === who && last.what === what) { last.at = at; last.n++; return; }
  SEEN.unshift({ at, ip: who, what, n: 1 });
  SEEN.length = Math.min(SEEN.length, 12);
}
/** The brain side's state for the admin page: no secrets, no file contents. */
export function brainStatus() {
  return {
    standalone: standalone(), mode: mode(), upstream: upstream(), brainIp: REAL_BRAIN ?? null,
    brainProblem: standalone() ? null : brainUnusable(), standaloneProblem: standaloneProblem(),
    lastPoll: lastPoll || null, lastPollIp, oursLoaded, layoutStale: oursLoaded && uiStaleNow(),
    seen: SEEN.map((x) => ({ ...x }))
  };
}

// ── dev/prod switch (19 Dec) ──────────────────────────────────────────────────────────────────────────────────
// The remote keeps one server address (it changes only on a radio re-pair), so prod is its fixed address and, while
// data/brain/upstream names a host (the dev box), prod passes every request and datagram on to that host's :3000 and
// :3201 untouched. tools/brain-switch flips it. A request that already came through a switch is never sent on again.
const UPSTREAM = new URL('../data/brain/upstream', import.meta.url);
export const upstream = () => switchText(UPSTREAM)?.trim().split(/\s/)[0] || null;
let upLogged = null, upDownAt = 0;
/** The upstream (dev box) failed less than a minute ago: serve the remote here meanwhile. */
export const upstreamDown = () => Date.now() - upDownAt < 60_000;

// 21 Dec (reliability review): a request target such as `//[` made new URL() throw outside any try, an unhandled
// rejection that took the whole server down. Such a request is answered 400 and nothing else happens.
export async function handle(req, res, noUpstream = false) {
  let url;
  try { url = new URL(req.url, 'http://x'); } catch { res.writeHead(400, 'Bad Request', ['Content-Length', '0']).end(); return; }
  // the container's health check (deploy/compose.yml): this process answers on the remote's port
  if (url.pathname === '/healthz') { res.writeHead(200, 'OK', ['Content-Type', 'text/plain', 'Content-Length', '2']).end('ok'); return; }
  if (!local(req)) { noteSeen(req.socket.remoteAddress, url.pathname); wifi.seen(req.socket.remoteAddress); }
  // firmware v17: the Wi-Fi move's network, once, to the remote's fixed address while a move is armed (never logged)
  if (req.method === 'GET' && url.pathname === WIFI_PATH) {
    const b = wifi.take(req.socket.remoteAddress, url.search.slice(1)); // v17 sends the mark's token as the query
    if (b) sendRemote(res, 'application/octet-stream', b); else notFound(res);
    return;
  }
  // 23 Dec: what Home Assistant hears of the remote (src/hasensors.js), here before any pass-on, so prod sees it all;
  // the feed only notes it and returns (not again for a request answered here after a failed pass-on)
  if (!local(req) && !noUpstream) {
    if (url.pathname === '/projects/home/tr2/guidata_xml') remoteFeed.poll();
    else if (url.pathname.startsWith('/shorturl/zz')) remoteFeed.action(url.pathname.slice(10));
    else if (url.pathname === '/projects/home/tr2/gui_xml' && url.searchParams.has('serial')) { // the serial is taken only from the remote's fixed address (anyone else could name one)
      if (REMOTE.address && req.socket.remoteAddress.replace(/^::ffff:/, '') === REMOTE.address) remoteFeed.boot(url.searchParams.get('serial'));
    }
  }
  const up = upstream();
  if (up !== upLogged) { upLogged = up; log(up ? `upstream: passing the remote on to ${up}` : 'upstream: none, serving the remote here'); }
  // 21 Dec (reliability review): with the dev box away (stopped, rebooting) every answer was a 502 and the remote was
  // dead until someone ran brain-switch prod. A failed pass-on is answered here instead, and for a minute after one
  // everything is served here (no wait on a host that is down); the remote's actions over UDP too.
  if (up && !noUpstream && !upstreamDown() && !local(req) && !req.headers['x-neeo-via']) {
    relayHttp(req, res, undefined, up, { 'x-neeo-via': '1' }, (e) => {
      upDownAt = Date.now();
      log(`upstream ${up} failed (${e.message}): served here, and everything for the next minute`);
      handle(req, res, true).catch((err) => { log(`local answer after upstream failure: ${err.message}`); if (!res.headersSent) res.writeHead(502).end(); });
    });
    return;
  }
  if (req.method === 'GET' && FW_PATH.test(url.pathname)) {
    // from this machine only: ?zzfwpatch=1 previews the first build (poc), ?zzfwpatch=v2 the v2 build, whatever the switch says
    const pv = local(req) ? url.searchParams.get('zzfwpatch') : null;
    const preview = pv === '1' ? 'poc' : pv && Object.hasOwn(FW_BUILDS, pv) ? FW_BUILDS[pv] : null;
    if (preview) { url.searchParams.delete('zzfwpatch'); req.url = url.pathname + url.search; }
    const build = preview ?? fwServedBuild(req.socket.remoteAddress, FW_PATH.exec(url.pathname)[1]); // 21 Dec 21:15: the running build's crc unless an install is on
    if (standalone()) return serveFwLocal(req, res, url, build);
    if (build && await serveFw(req, res, url, build)) return;
    // the brain's own manifest (stock offered, or the patch refused): its <v> too is the one fwauto says
    if (!preview && url.pathname.endsWith('/neeo.xml') && !local(req)) { relayHttp(req, res, (buf, r) => { if (r.statusCode !== 200) throw new FwRefused(`manifest: brain answered ${r.statusCode}`); return manifestNow(buf, '0.53.8', req.socket.remoteAddress); }); return; }
  }
  let m = mode();
  // round 2, item 4: reload-now (a mode switch on the setup page, the Status button) also works while relaying: one
  // ReloadGUI() goes into the brain's own guidata answer (asked for uncompressed, so it can be changed)
  if (m !== 'ours' && m !== 'test' && !standalone() && !local(req) && req.method === 'GET' && url.pathname === '/projects/home/tr2/guidata_xml' && existsSync(RELOAD_NOW)) {
    relayHttp(req, res, (buf, r) => {
      const out = injectReload(buf, r.statusCode);
      if (out === buf) { if (warnOncePerMinute(Date.now(), 'reload-relay')) log(`reload-now: the brain's guidata_xml answer (${r.statusCode}) is not one ReloadGUI() can be added to: relayed unchanged, reload-now kept for the next poll`); return buf; }
      try { unlinkSync(RELOAD_NOW); } catch { /* gone */ }
      reloadPending = false;
      log('reload-now: ReloadGUI() sent to the remote (relay)');
      return out;
    }, REAL_BRAIN, { 'accept-encoding': 'identity' });
    return;
  }
  // auto-recovery: a boot while relaying after a trip restarts the 3 quiet minutes
  if (guardTrip && req.method === 'GET' && url.pathname === '/projects/home/tr2/gui_xml' && !url.search && !local(req)) lastBoot = Date.now();
  // from this machine only: ?zzmode=relay|test|ours answers one request in that mode, to check a mode before the
  // remote is switched to it
  if (local(req) && url.searchParams.has('zzmode')) {
    m = url.searchParams.get('zzmode');
    url.searchParams.delete('zzmode');
    req.url = url.pathname + url.search;
  }
  if (m === 'ours' || m === 'test') {
    // anything that goes wrong building our answer: the brain's own, so the remote always gets a working interface
    try { if (await (m === 'ours' ? serveOurs : serveTest)(req, res, url)) return; }
    catch (e) { if (warnOncePerMinute(Date.now(), `ours ${e.message}`)) log(`ours ${req.url} failed ${e.message}; ${standalone() ? 'standalone: there is no brain to relay to, so it is answered 404' : 'relaying instead'}`); }
    if (res.headersSent) return;
  }
  // the remote is being given a gui_xml that is not ours (relay, test, or ours failed and fell back)
  if (standalone()) {
    keepGuilog(req);
    if (!localAnswer(req, res, url)) { notFound(res); if (warnOncePerMinute(Date.now(), `404 ${url.pathname}`)) log(`local ${req.socket.remoteAddress} ${req.method} ${req.url} -> 404 (standalone)`); }
    return;
  }
  if (!local(req) && url.pathname === '/projects/home/tr2/gui_xml' && m !== 'test') setLoaded(false, `gui_xml in mode ${m}`);
  relayHttp(req, res);
}

// ── doorbell: jump the remote to the doorbell screen over the brain's radio ─
// The stock brain sends a radio pushAction for GET …/testpushaction?callback=ChangeScreen('<digits>',1) (KNOWLEDGE
// 8f). Only for a real ring (the HA doorbell event, fresh), once per ring, at most once a minute, and only while our
// interface is the one on the remote. `noradio` in data/brain/ui-options switches it off; `dryrun` only logs it.
let radioAt = 0, radioRing = 0;
export async function radioJump(screenId) {
  if (!/^\d+$/.test(String(screenId))) throw new Error('radio jump needs a numeric screen id');
  const path = `/projects/home/tr2/testpushaction?callback=${encodeURIComponent(`ChangeScreen('${screenId}',1)`)}`;
  if (process.env.NEEO_DRYRUN === '1' || uiOptions().has('dryrun')) { log(`radio jump dry-run: GET ${path}`); return 'dry-run'; }
  if (standalone()) { log('radio jump skipped: standalone, no brain radio (the guidata pushAction still opens the screen)'); return 'standalone'; }
  const answer = (await fetchBrain(path, 5000)).toString('utf8').slice(0, 120);
  log(`radio jump to ${screenId}: brain answered ${answer}`);
  return answer;
}
export function onDoorbell(p) {
  if (p?.id !== 'doorbell') return;
  // a real ring sets door.ringAt just before the popup event; the simulator's door.test does not
  const real = Number.isFinite(door.ringAt) && Date.now() - door.ringAt < DOORBELL.freshMs && door.ringAt !== radioRing;
  if (!real) { log('doorbell popup without a fresh ring (test): no radio jump'); return; }
  if (mode() !== 'ours' || !oursLoaded || uiOptions().has('noradio')) return;
  if (Date.now() - radioAt < 60_000) { log('doorbell: radio jump skipped (cooldown)'); return; }
  radioRing = door.ringAt; radioAt = Date.now();
  radioJump(DOOR_SCREEN).catch((e) => log(`radio jump failed: ${e.message}`));
}

/** One datagram from :3201. 21 Dec (reliability review): a failed send (an upstream name that does not resolve, an
 *  unreachable host) used to be an 'error' event nobody listened to, and an action that threw here (a switch file that
 *  could not be written) was uncaught: either ended the process. Both are now a line in the log. */
export function onUdp(msg, from, out) {
  try {
    const text = msg.toString('utf8');
    const id = text.trim().split('/').pop();
    if (id !== 'zzpoke') { noteSeen(from.address, 'udp'); remoteFeed.action(id); }
    const m = mode();
    // the poke (KNOWLEDGE 8f) arrives every ~2 s while the remote is awake: log the first and then every 20th
    if (id !== 'zzpoke') { log(`udp ${from.address}:${from.port} ${JSON.stringify(text.slice(0, 300))}`); afterKey.id = id.slice(0, 60); afterKey.at = Date.now(); }
    else if (pokes++ % 20 === 0) log(`udp ${from.address} zzpoke (#${pokes}, logged every 20th)`);
    // TriggerAction ids starting zz are ours and never reach the brain
    const up = upstream();
    if (up && !upstreamDown()) { out.send(msg, 3201, up, (e) => { if (e) log(`udp to ${up}:3201 failed: ${e.message}`); }); return; }
    if (/^zz/.test(id) && (m === 'ours' || m === 'test')) { if (m === 'ours') oursAction(id); else npAction(id); return; }
    if (!standalone() && brainUnusable()) { if (warnOncePerMinute()) log(`udp not passed on: ${brainUnusable()}; ${BRAIN_FIX}`); return; }
    if (!standalone()) out.send(msg, 3201, REAL_BRAIN, (e) => { if (e) log(`udp to ${REAL_BRAIN}:3201 failed: ${e.message}`); });
  } catch (e) { log(`udp ${from?.address} failed: ${e.message}`); }
}

export const BOOT_WAIT = 2000;
export function startBrain() {
  fwPrime('the server started');
  if (markFreshFwAuto(new URL('../data/brain/', import.meta.url))) log('firmware: a fresh data dir: each new build asks first (setup page, Status: Install), data/brain/fw-auto = ask');
  const srv = http.createServer(handle);
  // as the brain's nginx: an idle connection stays open 75 s (Node's 5 s would drop it between the remote's polls)
  srv.keepAliveTimeout = 75_000; srv.headersTimeout = 80_000;
  // our cards for every screen are rendered ahead, so the remote never waits for a render (only while it is about)
  setInterval(() => { if (mode() === 'ours' && oursLoaded && Date.now() - lastPoll < 600_000) uiWarm(); }, 20_000).unref();
  // 21 Dec: and once at start, as soon as Home Assistant and the music have answered (at most a minute), so the first
  // screens after a restart do not wait for their cards. At warm-up priority: a fetch from the remote goes first.
  const t0 = Date.now(), first = setInterval(() => {
    if (Date.now() - t0 > 60_000) return clearInterval(first);
    if (mode() !== 'ours' || !ha.states?.size || !music.ok) return;
    clearInterval(first);
    try { uiWarm(); log('warm-up at start'); } catch (e) { log(`warm-up at start failed: ${e.message}`); }
  }, 2000);
  first.unref();
  // One-step revert: once the remote has run this build's interface for 3 minutes (loaded it and kept polling, no
  // crash guard), keep a copy of the source that produced it in data/brain/good-src/. To go back to it:
  //   cp data/brain/good-src/*.js src/   and restart.
  const snap = setInterval(() => {
    if (!goodBuildProven({ mode: mode(), oursLoaded, stale: uiStaleNow(), loadedByStart, loadedAt, lastPoll })) return;
    try {
      const dir = new URL('../data/brain/good-src/', import.meta.url); mkdirSync(dir, { recursive: true });
      for (const f of readdirSync(new URL('.', import.meta.url))) if (f.endsWith('.js')) copyFileSync(new URL(f, import.meta.url), new URL(f, dir));
      writeFileSync(new URL('PROVEN', dir), `layout ${GUI_LAYOUT}, proven on the remote ${new Date().toISOString()}\n`);
      log(`this build ran on the remote for 3 minutes: source kept in data/brain/good-src/ (layout ${GUI_LAYOUT})`);
    } catch (e) { log(`good-src copy failed: ${e.message}`); }
    clearInterval(snap);
  }, 30_000); snap.unref();
  srv.on('error', (e) => console.warn('[brain] :3000', e.message));
  srv.listen(3000, '0.0.0.0', () => {
    console.log(`[brain] :3000 -> ${standalone() ? 'no brain (standalone)' : `${REAL_BRAIN}:3000`} (mode ${mode()})`);
    if (!standalone() && brainUnusable()) console.error(`[brain] ERROR: ${brainUnusable()}: ${BRAIN_FIX}`);
    const miss = standaloneProblem(); if (miss) console.error(`[brain] WARNING: standalone is on but ${miss}`);
  });
  bus.on('popup', onDoorbell);

  const udp = dgram.createSocket('udp4');
  const out = dgram.createSocket('udp4');
  udp.on('message', (msg, from) => onUdp(msg, from, out));
  out.on('error', (e) => log(`udp send failed: ${e.message}`));
  udp.on('error', (e) => console.warn('[brain] :3201', e.message));
  udp.bind(3201, '0.0.0.0', () => console.log(`[brain] udp :3201${standalone() ? ' (standalone)' : ` -> ${REAL_BRAIN}:3201`}`));
}
