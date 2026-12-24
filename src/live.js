// Live camera picture for firmware v15 (docs/FIRMWARE-V15.md).
//
// v15 keeps a picture thread on a picture whose address ends in "live": it downloads the same address again and again
// and copies each new frame over the stored picture (same size, same slot), until we answer 204. So:
//   - each time the Camera or Doorbell screen is opened, ui.js asks for a session (liveUrl): one address,
//     neeo/live/<n>/<session>.live, for as long as the remote stays on that camera (not one per frame: the remote keeps
//     every address it has seen in its picture cache until it needs the room);
//   - a frame source: ffmpeg reads the camera's LOW-quality RTSPS stream from UniFi Protect, cut and scaled to the
//     picture's size (448 x 336, raw RGB); only the newest frame is kept;
//   - each request on the session's address gets the newest frame not yet sent (held up to HOLD_MS for one), with the
//     name band and LIVE badge laid over it and the corners in the page's colour, as a baseline JPEG (toJpeg);
//     on v16 or later (docs/FIRMWARE-V16.md) as "livez" instead: the camera at the preset's detail (each 2 x 2 or
//     4 x 4 block one colour), the band and badge at full detail, as a 2-bytes-a-pixel 4ZL (RGB565, format 2, no
//     dither), at the preset's size and no more often than its fps (23 Dec: the presets, below). Every frame
//     of a session in the same form, the first too: the remote copies each frame over the stored one only when the
//     byte sizes match (w x h x 2). LZ4 decodes far faster than JPEG on the remote, for 2 to 3 times the bytes;
//   - 204 (no picture: the remote's loop ends, its last frame stays on the screen) once the session is over: the
//     remote left the screen, went quiet (asleep, out of range: no poll for KEEP_MS), no key for IDLE_MS (2 min), the
//     stream failed or stalled. ffmpeg is stopped then (a little later, in case the screen is opened again).
// Nothing here runs unless fw-running names v15 or later and Protect is configured (UNIFI_PROTECT_URL,
// UNIFI_PROTECT_USERNAME, UNIFI_PROTECT_PASSWORD, and UNIFI_PROTECT_FINGERPRINT for the console's self-signed
// certificate; from the environment only); otherwise the screens show the stills. Frames go only to the remote's own
// address, on a session address with a random 128-bit id.
// The RTSPS address works without a login (its alias is the key), so it is never written to a log, nor are the
// credentials.
// 22 Dec (commit security review):
//   - who: only the remote, by its configured fixed address (remote.address in the config, env NEEO_REMOTE_IP wins).
//     Not the address of its last start: the serial it shows travels in plain HTTP.
//     brain.js names the caller of each gui_xml / guidata it builds (liveAs); a live address is made and kept only
//     for that caller, and frames go only to it. No verified address known: stills and 204 (fail closed).
//   - the stream: ffmpeg never talks TLS to the console itself. Node opens the TLS connection to port 7441, checks the
//     console's certificate against UNIFI_PROTECT_FINGERPRINT before a byte goes either way, and ffmpeg reads RTSP
//     through a loopback tunnel (127.0.0.1, a random port, one connection). No pin: no stream (and no login).
import { spawn as nodeSpawn } from 'node:child_process';
import https from 'node:https';
import tls from 'node:tls';
import net from 'node:net';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import sharp from 'sharp';
import { toJpeg, packOff } from './fourzl.js';
import { cardRaw } from './cards.js';

export const LIVE_W = 448, LIVE_H = 336;
export const LIVE_RE = /^\/neeo\/live\/(\d+)\/([0-9a-f]{32})\.(?:live|swap)$/; // .swap: firmware v20 (no copy)
const OUT_FPS = 8; // frames a second ffmpeg hands over (the remote manages fewer; more is CPU for nothing)
const HOLD_MS = 1000; // a request waits this long for a frame newer than the last one sent
const FIRST_MS = 6000; // the session's first request waits this long for the stream's first frame
const STALL_MS = 4000; // no new frame for this long while the remote waits: the stream is broken, the session ends
const KEEP_MS = 10_000; // no poll for this long (asleep, out of range): the session ends
const IDLE_MS = 120_000; // no key for this long: the session ends (the remote shows the last frame)
const LINGER_MS = 8000; // ffmpeg stays up this long after a session ends, for a quick return to the screen
const FAIL_MS = 30_000; // after a failed start or a broken stream: stills for this long before the next try
const QUALITY = 70;
const CAMS_TTL = 600_000; // Protect's camera list (names, RTSP aliases) is fetched again after this long

// ── presets (23 Dec: the wobble, docs/FIRMWARE-V16.md section 7) ─────────────────────────────────────────────────
// On v16-v18 the whole screen wobbled while a live picture ran (text doubled and shifted, tear bands). The firmware
// hook is intact and the server sends no redraws; the likely cause is the panel's scan-out slipping while the remote
// decodes each 45 to 69 kB frame and copies 301 kB, 1.6 to 3 times a second. So the cadence and the size are knobs:
//   fps     frames a second at most (0: as fast as the remote asks, as on 22 Dec). The remote's request is held until
//           1 / fps after the last answer, so its decode and copy come at most that often.
//   detail  full (each pixel), half (each 2 x 2 block one colour), quarter (4 x 4): fewer bytes to fetch and decode
//   size    the picture's own size, centred in the 448 x 336 place: full 448 x 336 (301 kB copied a frame), medium
//           384 x 288 (221 kB), small 320 x 240 (154 kB), tiny 224 x 168 (75 kB)
//   poke    seconds between new poke ids while the picture runs (0: none; the frame requests keep the session)
// From remote.live in the config (preset, then any of fps / detail / size / poke_s over it); the option words in
// data/brain/ui-options win, read when used (no restart): live<preset> (livesmooth, livebalanced, livesharp,
// livetiny) takes that preset whole; livefps=<n>, livedetail=<d>, livesize=<s>, livepoke=<n> change one knob.
// A change of size or detail starts a new session (a new address: the remote's loop stops at another byte size);
// fps and poke apply at once.
export const LIVE_SIZES = { full: [448, 336], medium: [384, 288], small: [320, 240], s312: [312, 232], s304: [304, 228], s288: [288, 216], s256: [256, 192], tiny: [224, 168] }; // s288, s256: 23 Dec, between tiny (steady) and small (the wobble); s304, s312: the two sides of the remote's slab class step (docs/FIRMWARE-V20.md)
// 24 Dec, firmware v20 (docs/FIRMWARE-V20.md): on v15..v19 each frame is copied over the stored picture (a CPU memcpy
// of w x h x 2 bytes), and the whole screen wobbles from 320 x 240 up; 288 x 216 and below are steady. Every one of
// those steady frames is a Generic128k slot on the remote (w x h x 2 + 0x13 <= 139 000), every wobbling one a larger
// class. v20 can take a frame without the copy (the stored picture is given the new frame's slot): the session's
// address then ends in .swap. So: a size above 288 x 216 only where frames are swapped (v20 and later), unless the
// option word livebig asks for it anyway (a test on v19); livecopy keeps v20 on the copy (to compare).
export const LIVE_STEADY = 288 * 216; // the largest area that stays steady with the copy (23 Dec, on the device)
const wordsHas = (words, w) => [...(words ?? [])].includes(w);
/** How a frame reaches the stored picture: 'swap' on v20 and later (option word livecopy: 'copy'), else 'copy'. */
export const liveMode = (words = liveWords(), fw = fwRunning()) => (fw >= 20 && !wordsHas(words, 'livecopy') ? 'swap' : 'copy');
export const LIVE_DETAILS = { full: 1, half: 2, quarter: 4 };
export const LIVE_PRESETS = {
  // 23 Dec, measured on the device: the whole-screen wobble follows the frame's area (the copy over the shown picture),
  // not its rate or detail: 224 x 168, 256 x 192 and 288 x 216 at full detail and ~3 fps are steady, 320 x 240 wobbles
  smooth: { fps: 3, detail: 'full', size: 'full', poke: 10 }, // the default: 448 x 336 sharp on v20 (steady swapped, ~1.6 fps there, the owner 24 Dec); cut to s288 before v20
  balanced: { fps: 1, detail: 'quarter', size: 'full', poke: 6 },
  sharp: { fps: 0, detail: 'half', size: 'full', poke: 2 }, // 22 Dec's: as fast as the remote asks (wobbles)
  tiny: { fps: 3, detail: 'full', size: 'tiny', poke: 10 } // the test of the hypothesis: a quarter of the copy
};
export const LIVE_DEFAULT = 'smooth';
let liveCfg = null; // remote.live (ui.js, from the config)
let liveWords = () => new Set(); // ui-options (ui.js)
export const setLiveConfig = (c) => { liveCfg = c ?? null; };
export const setLiveWords = (f) => { liveWords = f ?? (() => new Set()); };
// 23 Dec (Settings > Camera picture on the remote, or the setup page): a preset chosen there (data/brain/live-preset,
// src/remoteprefs.js) wins over remote.live (its preset and knobs); the option words still win over it
let liveStored = () => null;
export const setLiveStored = (f) => { liveStored = f ?? (() => null); };
const knob = (v, ok) => (v != null && ok(v) ? v : undefined);
const okFps = (v) => Number.isFinite(v) && v >= 0 && v <= 10, okPoke = (v) => Number.isFinite(v) && v >= 0 && v <= 10;
/** The live picture's settings now: { name, fps, detail, size, poke, w, h, n (block side), from, mode ('swap' |
 *  'copy'), and capped (the size asked for) when a size above 288 x 216 was cut to s288 for a remote that copies }. */
export function livePrefs(words = liveWords(), cfg = liveCfg, stored = liveStored(), fw = fwRunning()) {
  const ws = [...(words ?? [])];
  const pw = ws.map((w) => /^live(smooth|balanced|sharp|tiny)$/.exec(w)?.[1]).filter(Boolean).pop();
  const sp = LIVE_PRESETS[stored] ? stored : null;
  let name = pw ?? sp ?? (LIVE_PRESETS[cfg?.preset] ? cfg.preset : LIVE_DEFAULT);
  const p = { ...LIVE_PRESETS[name] };
  let from = pw ? 'ui-options' : sp ? 'settings' : cfg?.preset ? 'config' : 'default';
  if (!pw && !sp && cfg) {
    const over = { fps: knob(cfg.fps, okFps), detail: knob(cfg.detail, (v) => v in LIVE_DETAILS), size: knob(cfg.size, (v) => v in LIVE_SIZES), poke: knob(cfg.poke_s, okPoke) };
    for (const [k, v] of Object.entries(over)) if (v !== undefined && v !== p[k]) { p[k] = v; if (!name.endsWith('*')) name = `${name}*`; from = 'config'; }
  }
  for (const w of ws) {
    const m = /^live(fps|detail|size|poke)=(.+)$/.exec(w);
    if (!m) continue;
    const v = m[1] === 'fps' || m[1] === 'poke' ? Number(m[2]) : m[2];
    const ok = m[1] === 'fps' ? okFps(v) : m[1] === 'poke' ? okPoke(v) : m[1] === 'detail' ? v in LIVE_DETAILS : v in LIVE_SIZES;
    if (ok && p[m[1]] !== v) { p[m[1]] = v; if (!name.endsWith('*')) name = `${name}*`; from = 'ui-options'; }
  }
  const mode = liveMode(ws, fw);
  let capped = null;
  if (mode === 'copy' && !ws.includes('livebig') && LIVE_SIZES[p.size][0] * LIVE_SIZES[p.size][1] > LIVE_STEADY) { capped = p.size; p.size = 's288'; }
  const [w, h] = LIVE_SIZES[p.size];
  return { name, ...p, w, h, n: LIVE_DETAILS[p.detail], from, mode, ...(capped ? { capped } : {}) };
}
const prefsLine = (p) => `${p.name} (${p.w}x${p.h}${p.capped ? ` (${p.capped} cut to s288: firmware v20 for more)` : ''}, ${p.mode ?? 'copy'}, ${p.detail} detail, ${p.fps ? `${p.fps} fps at most` : 'as fast as the remote asks'}, poke ${p.poke ? `every ${p.poke} s` : 'off'}; from ${p.from})`;
// 23 Dec, firmware v19 (docs/FIRMWARE-V19.md): the jolt on each live frame is the LTDC starving for SDRAM (a FIFO
// underrun shifts whole lines sideways). v19 uploads each underrun as an error, and takes appConfig dma2dGap: a dead
// time of that many AHB cycles between the DMA2D's accesses (DMA2D_AMTCR), so the panel's scan-out gets its share
// while the top layer is redrawn. Option word dmagap=<0..255> in ui-options wins over remote.live.dma2d_gap; 0 (the
// default) = off, as stock. Only read by the remote with a gui_xml: brain.js asks for a reload when it changes.
const okGap = (v) => Number.isInteger(v) && v >= 0 && v <= 255;
/** The DMA2D gap to send (0..255): the option word dmagap=, else remote.live.dma2d_gap, else 0. */
export function dmaGap(words = liveWords(), cfg = liveCfg) {
  const w = [...(words ?? [])].map((x) => /^dmagap=(\d{1,3})$/.exec(x)?.[1]).filter((x) => x != null).map(Number).filter(okGap).pop();
  if (w != null) return w;
  return okGap(cfg?.dma2d_gap) ? cfg.dma2d_gap : 0;
}
// 24 Dec, firmware v20 (docs/FIRMWARE-V20.md section 5): appConfig varLocal="1" lets a changed guidata variable redraw
// nothing but what reads it (no full redraw: no flicker on each Heating step). Off unless the option word varlocal is
// in ui-options. Elements on layer 0 that read a variable (the screen headers' [[kvol]], [[kfps]] ...) then show a new
// value only at the next full redraw (a screen change), so never with live0 (the camera screens' areas on layer 0).
/** Is varLocal asked for (option word varlocal, and not live0)? */
export const varLocalOn = (words = liveWords()) => wordsHas(words, 'varlocal') && !wordsHas(words, 'live0');
/** appConfig attributes for firmware `fw` (a number): { dma2dGap } on v19 and later (always sent, so 0 turns a gap
 *  off again: absent leaves the remote's register as it was), and { varLocal } "1" / "0" on v20 and later (always sent
 *  too: absent leaves the remote's last value), else null. */
export const gapAttrs = (fw, gap = dmaGap(), vl = varLocalOn()) => (fw >= 19 ? { dma2dGap: String(gap), ...(fw >= 20 ? { varLocal: vl ? '1' : '0' } : {}) } : null);
/** The picture's size for a camera's screen: the running session's, else the one a new session would have. */
export function liveShape(entity) {
  const s = L.sess, p = livePrefs();
  if (s && !s.over && s.entity === entity && s.w === p.w && s.blk === p.n && s.mode === p.mode) return { w: s.w, h: s.h };
  return { w: p.w, h: p.h };
}

let log = (l) => console.log('[live]', l);
export const setLiveLog = (f) => { log = f; };
let spawn = nodeSpawn; // tests: a fake ffmpeg
let resolver = protectStream; // tests: a fake Protect
let fwFile = null; // tests: another fw-running
export const setLiveDeps = ({ spawn: s, resolve: r, fw } = {}) => { spawn = s ?? nodeSpawn; resolver = r ?? protectStream; fwFile = fw ?? null; fwSeen = { at: 0, n: 0, file: null }; };

// ── firmware ───────────────────────────────────────────────────────────────────────────────────────────────────────
/** The build the remote runs, as a number (v16 -> 16), or 0 (stock, unknown, another word). From data/brain/fw-running
 *  (read every 5 s). */
const FW_FILE = new URL('../data/brain/fw-running', import.meta.url);
let fwSeen = { at: 0, n: 0, file: null };
export function fwRunning(file = fwFile ?? FW_FILE) {
  const t = Date.now();
  if (fwSeen.file === String(file) && t - fwSeen.at < 5000) return fwSeen.n;
  let n = 0;
  try { const m = /^v(\d+)$/.exec(readFileSync(file, 'utf8').trim()); n = m ? Number(m[1]) : 0; } catch { /* not known: stills */ }
  fwSeen = { at: t, n, file: String(file) };
  return n;
}
/** Round 1, item 10: why the live picture is off (a sentence), or null when nothing is missing. */
export function liveMissing({ cameras = 0, address = '', ffmpeg = true } = {}) {
  const e = env(), why = [];
  if (!cameras) return null; // nothing asks for it
  // round 2, item 12: on stock firmware nothing else matters yet (the Protect names are noise to someone who has no v15)
  if (fwRunning() < 15) return fwRunning() ? `needs firmware v15 (the remote runs v${fwRunning()})` : 'needs firmware v15 (the remote runs stock)';
  if (!e.url) why.push('UNIFI_PROTECT_URL'); if (!e.user) why.push('UNIFI_PROTECT_USERNAME'); if (!e.pass) why.push('UNIFI_PROTECT_PASSWORD');
  if (fpWant().length !== 64) why.push('UNIFI_PROTECT_FINGERPRINT (the console\'s SHA-256, openssl s_client ... | openssl x509 -noout -fingerprint -sha256)');
  const out = [];
  if (why.length) out.push(`not set: ${why.join(', ')}`);
  if (!address) out.push('remote.address is not set');
  if (!ffmpeg) out.push('ffmpeg is not installed');
  return out.length ? out.join('; ') : null;
}
/** Does the remote run a build with the live picture (v15 or later)? */
export const fwLive = (file) => fwRunning(file) >= 15;
/** Does it draw the live picture alone, so frames go as livez (v16 or later)? */
export const fwLivez = (file) => fwRunning(file) >= 16;

// ── UniFi Protect ──────────────────────────────────────────────────────────────────────────────────────────────────
const env = () => ({ url: (process.env.UNIFI_PROTECT_URL ?? '').replace(/\/$/, ''), user: process.env.UNIFI_PROTECT_USERNAME ?? '', pass: process.env.UNIFI_PROTECT_PASSWORD ?? '' });
/** Protect is configured (all three from the environment). */
export const liveConfigured = () => { const e = env(); return !!(e.url && e.user && e.pass && fpWant().length === 64); };

// ── who may have it: the remote only ───────────────────────────────────────────────────────────────────────────────
let remoteOf = () => null; // brain.js: the remote's configured fixed address (remote.address / NEEO_REMOTE_IP)
export const setLiveRemote = (f) => { remoteOf = f ?? (() => null); };
const norm = (ip) => String(ip ?? '').replace(/^::ffff:/, '') || null;
let caller = null; // the address the answer being built goes to (brain.js, liveAs)
const callerOk = () => { const r = norm(remoteOf()); return !!r && norm(caller) === r; };
/** Build an answer (gui_xml, guidata) for `ip`: live addresses only if it is the verified remote. */
export function liveAs(ip, fn) { const was = caller; caller = ip; try { return fn(); } finally { caller = was; } }

// Fail closed (22 Dec security review): the credentials go only to a verified console. With UNIFI_PROTECT_FINGERPRINT
// (the SHA-256 of the console's certificate, as openssl or a browser shows it, colons optional) the certificate must be
// exactly that one, and nothing (headers, body) is sent before the handshake has shown it. Without it the normal CA
// check applies, which the console's self-signed certificate fails: then no login is tried and the screens show stills.
const fpWant = () => (process.env.UNIFI_PROTECT_FINGERPRINT ?? '').replace(/[^0-9a-f]/gi, '').toUpperCase();
function request(method, url, { body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url), want = fpWant();
    if (want && want.length !== 64) return reject(new Error('UNIFI_PROTECT_FINGERPRINT is not a SHA-256'));
    const r = https.request({ method, hostname: u.hostname, port: u.port || 443, path: u.pathname + u.search, headers, rejectUnauthorized: !want, agent: false, timeout: 8000 }, (res) => {
      const parts = [];
      res.on('data', (d) => parts.push(d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }));
    });
    r.on('timeout', () => r.destroy(new Error('timeout')));
    r.on('error', reject);
    // headers and body go out only after the handshake; with a pin, only to that certificate
    r.on('socket', (sock) => sock.once('secureConnect', () => {
      if (want) {
        const got = (sock.getPeerCertificate()?.fingerprint256 ?? '').replace(/:/g, '').toUpperCase();
        if (got !== want) return r.destroy(new Error('Protect: not the pinned certificate (nothing sent)'));
      } else if (!sock.authorized) return r.destroy(new Error(`Protect: certificate not trusted (${sock.authorizationError}); set UNIFI_PROTECT_FINGERPRINT`));
      if (body) r.end(body); else r.end();
    }));
  });
}
let cams = { at: 0, list: null };
/** Protect's cameras: [{ name, low: RTSP alias of the Low channel or null }] (cached CAMS_TTL). */
async function protectCameras() {
  if (cams.list && Date.now() - cams.at < CAMS_TTL) return cams.list;
  const e = env();
  const body = JSON.stringify({ username: e.user, password: e.pass, rememberMe: false });
  const li = await request('POST', `${e.url}/api/auth/login`, { body, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } });
  if (li.status !== 200) throw new Error(`Protect login ${li.status}`);
  const cookie = (li.headers['set-cookie'] ?? []).map((c) => c.split(';')[0]).join('; ');
  const csrf = li.headers['x-csrf-token'];
  const r = await request('GET', `${e.url}/proxy/protect/api/cameras`, { headers: { Cookie: cookie, ...(csrf ? { 'X-CSRF-Token': csrf } : {}) } });
  if (r.status !== 200) throw new Error(`Protect cameras ${r.status}`);
  const list = JSON.parse(r.body.toString('utf8')).map((c) => {
    const low = (c.channels ?? []).find((ch) => /^low$/i.test(ch.name ?? '')) ?? null;
    return { name: String(c.name ?? ''), low: low?.isRtspEnabled && low.rtspAlias ? String(low.rtspAlias) : null, has: !!low };
  });
  cams = { at: Date.now(), list };
  return list;
}
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
/** The Protect camera for a Home Assistant camera entity: by the entity's name (camera.front_door_high_resolution_channel
 *  -> front_door), else by our label. */
export function matchCamera(entity, name, list) {
  const base = slug(String(entity).replace(/^camera\./, '')).replace(/_(high|medium|low)(_resolution)?(_channel)?$/, '').replace(/_(insecure|package_camera)$/, '');
  return list.find((c) => slug(c.name) === base) ?? list.find((c) => slug(c.name) === slug(name)) ?? null;
}
/** A TLS connection to host:port whose certificate is the pinned one, offered to ffmpeg as plain TCP on
 *  127.0.0.1:<random port> for one connection. Resolves { port, close } only once the certificate has been checked;
 *  nothing is read from or written to the console before that. */
export function pinnedTunnel(host, port, want, { connect = tls.connect, acceptMs = 10_000 } = {}) {
  return new Promise((resolve, reject) => {
    if (!/^[0-9A-F]{64}$/.test(want ?? '')) return reject(new Error('no certificate pin (UNIFI_PROTECT_FINGERPRINT): no stream'));
    const up = connect({ host, port, rejectUnauthorized: false, ...(net.isIP(host) ? {} : { servername: host }) });
    up.pause();
    let srv = null, down = null, tm = null;
    const close = () => { clearTimeout(tm); try { srv?.close(); } catch { /* closed */ } up.destroy(); down?.destroy(); };
    up.once('error', (e) => { close(); reject(new Error(`stream TLS: ${e.message}`)); });
    up.once('secureConnect', () => {
      const got = (up.getPeerCertificate()?.fingerprint256 ?? '').replace(/:/g, '').toUpperCase();
      if (got !== want) { close(); return reject(new Error('stream: not the pinned certificate (nothing sent)')); }
      srv = net.createServer({ pauseOnConnect: true }, (c) => {
        srv.close(); clearTimeout(tm); // one connection only
        if (down || !['127.0.0.1', '::ffff:127.0.0.1'].includes(c.remoteAddress)) { c.destroy(); return; }
        down = c;
        c.pipe(up); up.pipe(c);
        c.on('error', close); up.on('error', close); c.on('close', close); up.on('close', close);
        c.resume(); up.resume();
      });
      srv.maxConnections = 1;
      srv.on('error', (e) => { close(); reject(e); });
      srv.listen(0, '127.0.0.1', () => {
        tm = setTimeout(close, acceptMs); tm.unref?.();
        resolve({ port: srv.address().port, close });
      });
    });
  });
}
/** { url, label, close } of a camera's Low RTSPS stream, through a pinned tunnel, or throws with why not (the URL never
 *  goes into a message). */
async function protectStream(entity, name) {
  if (fpWant().length !== 64) throw new Error('no certificate pin (UNIFI_PROTECT_FINGERPRINT): no stream');
  const c = matchCamera(entity, name, await protectCameras());
  if (!c) throw new Error(`no Protect camera matches ${entity}`);
  if (!c.low) throw new Error(c.has ? `Protect camera "${c.name}": RTSP is off for its Low quality stream (Protect: the camera, Settings, Advanced, RTSP: Low)` : `Protect camera "${c.name}" has no Low channel`);
  const host = new URL(env().url).hostname;
  const t = await pinnedTunnel(host, 7441, fpWant());
  // RTSP over the tunnel's TCP is what rtsps is (RTSP inside TLS, media interleaved with -rtsp_transport tcp)
  return { url: `rtsp://127.0.0.1:${t.port}/${c.low}?enableSrtp`, label: `Protect "${c.name}" Low (pinned TLS)`, close: t.close };
}

// ── the frame source ───────────────────────────────────────────────────────────────────────────────────────────────
// the top 5 % holds the camera's own date and time (as CAM_CROP in ui.js), then cover 448 x 336, at OUT_FPS
const FILTER = `crop=iw:ih*0.95:0:ih*0.05,scale=${LIVE_W}:${LIVE_H}:force_original_aspect_ratio=increase,crop=${LIVE_W}:${LIVE_H},fps=${OUT_FPS}`;
export const ffmpegArgs = (url) => ['-hide_banner', '-nostats', '-loglevel', 'error', '-rtsp_transport', 'tcp', '-i', url, '-an', '-vf', FILTER, '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'];
const FRAME = LIVE_W * LIVE_H * 3;

function startSource(entity, name) {
  const src = { entity, label: entity, frame: null, seq: 0, at: 0, dead: false, why: '', proc: null, waiters: new Set(), started: Date.now(), killT: null };
  const wake = () => { for (const w of src.waiters) w(); src.waiters.clear(); };
  const die = (why) => { if (src.dead) return; src.dead = true; src.why = why; wake(); try { src.close?.(); } catch { /* closed */ } }; // the tunnel goes with it
  src.wake = wake;
  src.die = die;
  src.stop = () => { clearTimeout(src.killT); die('stopped'); try { src.proc?.kill('SIGKILL'); } catch { /* gone */ } };
  resolver(entity, name).then(({ url, label, close }) => {
    src.close = close;
    if (src.dead) { close?.(); return; }
    src.label = label;
    const p = spawn('ffmpeg', ffmpegArgs(url), { stdio: ['ignore', 'pipe', 'pipe'] });
    src.proc = p;
    let buf = Buffer.alloc(0), err = '';
    p.stdout.on('data', (d) => {
      buf = buf.length ? Buffer.concat([buf, d]) : d;
      while (buf.length >= FRAME) {
        src.frame = Buffer.from(buf.subarray(0, FRAME)); src.seq++; src.at = Date.now();
        buf = buf.subarray(FRAME);
        wake();
      }
    });
    // ffmpeg's errors may quote the stream's address: the alias is cut out before anything is logged
    p.stderr.on('data', (d) => { err = (err + d.toString('utf8')).slice(-600); });
    p.on('error', (e) => die(`ffmpeg: ${e.message}`));
    p.on('close', (code) => die(`ffmpeg ended (${code})${err ? `: ${err.replaceAll(url, '<stream>').replace(/rtsps?:\/\/\S+/g, '<stream>').trim().split('\n').pop()}` : ''}`));
    log(`live ${entity}: started ffmpeg on ${label}`);
  }, (e) => die(e.message));
  return src;
}

// ── sessions ───────────────────────────────────────────────────────────────────────────────────────────────────────
const L = { sess: null, n: 0, src: null, keepAt: 0, keyAt: 0, failAt: 0, why: '', overlays: new Map() };
/** Tests. */
export const liveState = () => ({ sess: L.sess && { ...L.sess }, src: L.src && { entity: L.src.entity, seq: L.src.seq, dead: L.src.dead, why: L.src.why }, failAt: L.failAt, why: L.why });
export function liveReset() { L.src?.stop(); L.sess = null; L.src = null; L.failAt = 0; L.why = ''; L.keepAt = 0; L.keyAt = 0; L.overlays.clear(); cams = { at: 0, list: null }; fwSeen = { at: 0, n: 0, file: null }; }

function endSession(why) {
  const s = L.sess;
  if (!s || s.over) return;
  s.over = why; s.overAt = Date.now();
  log(`live ${s.entity} #${s.n}: over (${why})${s.frames ? ` after ${s.frames} frames in ${((s.lastAt - s.firstAt) / 1000).toFixed(1)} s; ${sessionStats(s)}` : ''}`);
  L.src?.wake();
  const src = L.src;
  if (src && !src.dead) { clearTimeout(src.killT); src.killT = setTimeout(() => { if (L.src === src && (!L.sess || L.sess.over)) { src.stop(); L.src = null; } }, LINGER_MS); src.killT.unref?.(); }
}
/** One session's figures, for comparing presets from the log: the preset, bytes a frame, fps, the remote's time from an
 *  answer to its next request (its decode, copy, redraw and a new connection: our own hold is not in it), and how long
 *  we held its requests for the frame rate. */
export function sessionStats(s) {
  const secs = (s.lastAt - s.firstAt) / 1000, fps = s.frames > 1 && secs > 0 ? (s.frames - 1) / secs : 0;
  const g = s.allGaps, avg = g.n ? Math.round(g.sum / g.n) : 0;
  return `preset ${s.pname} ${s.w}x${s.h} ${s.detail} ${s.mode ?? 'copy'}, ${Math.round(s.bytes / Math.max(1, s.frames))} B a frame (${s.z ? 'livez' : 'JPEG'}), ${fps.toFixed(2)} fps, remote ${avg} ms average / ${g.max} ms most from an answer to its next request, held ${g.n ? Math.round(s.held / g.n) : 0} ms a request for the rate`;
}
/** The address of the live picture of a camera for the screen being built, or null (stills): not v15, Protect not
 *  configured, or a failure in the last FAIL_MS. overlay = { name, ops, r, c0, c1 }: the card ops to lay over each
 *  frame (transparent card of 448 x 336) and the rounded corners' radius and page colours (top, bottom). */
export function liveUrl(entity, overlay, { awake = true, t = Date.now() } = {}) {
  if (!entity || !callerOk() || !fwLive() || !liveConfigured()) return null;
  const s = L.sess;
  // no key for 2 min: the session that ended keeps its address (the remote shows its last frame), no new one starts;
  // the next key makes a new session (a new address: the remote fetches it and its loop starts again)
  if (!awake) return s && s.entity === entity && !(L.failAt && t - L.failAt < FAIL_MS) ? s.url : null;
  if (L.failAt && t - L.failAt < FAIL_MS) return null;
  const p = livePrefs();
  if (s && !s.over && s.entity === entity && s.w === p.w && s.blk === p.n && s.mode === p.mode) { s.overlay = overlay; return s.url; }
  if (s && !s.over) endSession(s.entity === entity ? `live preset changed to ${p.name}` : 'another camera');
  if (!L.src || L.src.dead || L.src.entity !== entity) {
    L.src?.stop();
    L.src = startSource(entity, overlay?.name ?? '');
  } else clearTimeout(L.src.killT);
  const n = ++L.n, id = randomBytes(16).toString('hex'); // not guessable (22 Dec security review)
  // the form is fixed for the session (the remote's loop stops at the first frame of another byte size)
  const z = fwLivez();
  // v20: the address's last four letters tell the remote's loop to swap the frame in instead of copying it (P46)
  L.sess = { id, n, entity, url: `neeo/live/${n % 1000}/${id}.${p.mode === 'swap' ? 'swap' : 'live'}`, mode: p.mode, overlay, z, w: p.w, h: p.h, blk: p.n, detail: p.detail, pname: p.name, at: t, frames: 0, lastSeq: 0, firstAt: 0, lastAt: 0, sentAt: 0, bytes: 0, gaps: [], allGaps: { n: 0, sum: 0, max: 0 }, held: 0, over: null, stats: t };
  L.keepAt = t; L.keyAt = t;
  log(`live ${entity} #${n}: session started (${z ? `livez: ${p.detail} detail, 4ZL RGB565` : 'JPEG'}; ${p.mode === 'swap' ? 'swapped in, no copy: firmware v20' : 'copied over the stored picture'}), preset ${prefsLine(p)}`);
  return L.sess.url;
}
/** May a camera screen show the live picture now (v15, Protect configured, no failure in the last FAIL_MS)? */
export const liveReady = (t = Date.now()) => callerOk() && fwLive() && liveConfigured() && !(L.failAt && t - L.failAt < FAIL_MS);
/** Every poll: the camera on screen (null: not a live screen now), and whether a key came in the last IDLE_MS. */
export function liveKeep(entity, lastKey, t = Date.now()) {
  const s = L.sess;
  if (!s || s.over || !callerOk()) return; // only the remote's own polls keep it or end it
  if (entity !== s.entity) return endSession('left the screen');
  L.keyAt = Math.max(L.keyAt, lastKey);
  if (t - lastKey >= IDLE_MS) return endSession('no key for 2 min');
  L.keepAt = t;
}
// 23 Dec: the remote's frame requests count as polls too (the poke may be slow or off while the picture runs), so the
// two-minute rule is checked here as well, from the last key a poll reported
const tick = setInterval(() => {
  const s = L.sess, t = Date.now();
  if (!s || s.over) return;
  if (t - L.keepAt > KEEP_MS) endSession('no poll: asleep or out of range');
  else if (t - L.keyAt >= IDLE_MS) endSession('no key for 2 min');
}, 2000);
tick.unref?.();

// ── the picture ────────────────────────────────────────────────────────────────────────────────────────────────────
async function overlayFor(ov, W = LIVE_W, H = LIVE_H) {
  const key = `${W}x${H}:${JSON.stringify(ov ?? null)}`;
  let o = L.overlays.get(key);
  if (!o) {
    o = (async () => {
      const px = ov?.ops?.length ? (await cardRaw({ w: W, h: H, ops: ov.ops })).data : null;
      return { px, r: ov?.r ?? 0, c0: hex(ov?.c0), c1: hex(ov?.c1) };
    })();
    L.overlays.set(key, o);
    if (L.overlays.size > 8) L.overlays.delete(L.overlays.keys().next().value);
    o.catch(() => L.overlays.delete(key));
  }
  return o;
}
const hex = (s) => { const m = /^#?([0-9a-f]{6})/i.exec(String(s ?? '')); const v = m ? parseInt(m[1], 16) : 0; return [v >> 16, (v >> 8) & 255, v & 255]; };
/** A frame with the overlay: the card's pixels blended over it, and outside the rounded rectangle the page colour. */
export function compose(frame, ov, W = LIVE_W, H = LIVE_H) {
  const out = Buffer.from(frame);
  if (ov.px) {
    const p = ov.px;
    for (let i = 0, j = 0; i < W * H; i++, j += 3) {
      const a = p[i * 4 + 3];
      if (!a) continue;
      if (a === 255) { out[j] = p[i * 4]; out[j + 1] = p[i * 4 + 1]; out[j + 2] = p[i * 4 + 2]; continue; }
      for (let k = 0; k < 3; k++) out[j + k] = (p[i * 4 + k] * a + out[j + k] * (255 - a) + 127) / 255;
    }
  }
  const r = ov.r;
  if (r > 0) {
    for (let y = 0; y < H; y++) {
      const dy = y < r ? r - y - 0.5 : y >= H - r ? y - (H - r) + 0.5 : -1;
      if (dy < 0) continue;
      const tt = y / (H - 1), col = [0, 1, 2].map((k) => Math.round(ov.c0[k] + (ov.c1[k] - ov.c0[k]) * tt));
      for (let x = 0; x < r; x++) {
        const dx = r - x - 0.5, d = Math.hypot(dx, dy) - r; // > 0: outside the corner's circle
        if (d <= -0.5) continue;
        const a = Math.min(1, d + 0.5);
        for (const xx of [x, W - 1 - x]) { const j = (y * W + xx) * 3; for (let k = 0; k < 3; k++) out[j + k] = Math.round(col[k] * a + out[j + k] * (1 - a)); }
      }
    }
  }
  return out;
}
/** livez: half the detail, each 2 x 2 block of the frame (raw RGB) one colour, their average. LZ4 then finds every odd
 *  row whole in the row above it, and the remote's picture keeps its size (448 x 336, 2 bytes a pixel). */
export function halfDetail(frame, W = LIVE_W, H = LIVE_H) {
  const out = Buffer.allocUnsafe(W * H * 3), row = W * 3;
  for (let y = 0; y < H; y += 2) {
    for (let x = 0; x < W; x += 2) {
      const a = (y * W + x) * 3;
      for (let k = 0; k < 3; k++) {
        const v = (frame[a + k] + frame[a + 3 + k] + frame[a + row + k] + frame[a + row + 3 + k] + 2) >> 2;
        out[a + k] = out[a + 3 + k] = out[a + row + k] = out[a + row + 3 + k] = v;
      }
    }
  }
  return out;
}
/** 23 Dec: any detail: each n x n block one colour, the rounded average of its pixels (n 1: the frame as it is; n 2:
 *  halfDetail). W and H are multiples of n (every LIVE_SIZES entry is a multiple of 4). */
export function blockDetail(frame, n, W = LIVE_W, H = LIVE_H) {
  if (n <= 1) return frame;
  if (n === 2) return halfDetail(frame, W, H);
  const out = Buffer.allocUnsafe(W * H * 3), nn = n * n, half = nn >> 1;
  for (let y = 0; y < H; y += n) {
    for (let x = 0; x < W; x += n) {
      for (let k = 0; k < 3; k++) {
        let sum = 0;
        for (let dy = 0; dy < n; dy++) for (let dx = 0, a = ((y + dy) * W + x) * 3 + k; dx < n; dx++, a += 3) sum += frame[a];
        const v = Math.floor((sum + half) / nn);
        for (let dy = 0; dy < n; dy++) for (let dx = 0, a = ((y + dy) * W + x) * 3 + k; dx < n; dx++, a += 3) out[a] = v;
      }
    }
  }
  return out;
}
/** The source's 448 x 336 frame at the session's size (all sizes are 4:3, so nothing is cut). */
const sized = (frame, w, h) => (w === LIVE_W && h === LIVE_H ? Promise.resolve(frame)
  : sharp(frame, { raw: { width: LIVE_W, height: LIVE_H, channels: 3 } }).resize(w, h, { kernel: 'lanczos3' }).raw().toBuffer());
const enc = new Map(); // session id + frame seq -> Promise<picture>
async function jpegOf(s, src, seq, frame) {
  const k = `${s.id}:${seq}`;
  let p = enc.get(k);
  if (!p) {
    const W = s.w ?? LIVE_W, H = s.h ?? LIVE_H;
    p = Promise.all([overlayFor(s.overlay, W, H), sized(frame, W, H)]).then(([ov, f]) => (s.z
      ? packOff(compose(blockDetail(f, s.blk ?? 2, W, H), ov, W, H), W, H, 2, { dither: false, rgb565: true })
      : toJpeg(compose(f, ov, W, H), W, H, { quality: QUALITY, raw: { width: W, height: H, channels: 3 } })));
    enc.set(k, p);
    while (enc.size > 4) enc.delete(enc.keys().next().value);
  }
  return p;
}
/** When the next frame may go: 1 / fps after the last answer (fps 0: at once). */
export const frameDue = (sentAt, fps) => (fps > 0 && sentAt ? sentAt + Math.round(1000 / fps) : 0);
/** Wait until `due`, or less if the session ends (endSession wakes the source's waiters). */
async function holdUntil(src, s, due) {
  for (let left = due - Date.now(); left > 0 && !s.over && L.sess === s && !src.dead; left = due - Date.now()) await waitFrame(src, Infinity, left);
}
const waitFrame = (src, after, ms) => new Promise((resolve) => {
  if (src.dead || src.seq > after) return resolve();
  const done = () => { clearTimeout(tm); src.waiters.delete(done); resolve(); };
  const tm = setTimeout(done, ms);
  src.waiters.add(done);
});

/** A request for a live address: { status: 200, body } (a JPEG, or on v16 a livez 4ZL) or { status: 204 } (the remote's loop ends). Only the
 *  remote's own address (`from`, as brain.js last saw it poll) gets frames; any other gets 204. Also
 *  logs every 10 frames the rate and how long the remote took between an answer and its next request (its decode,
 *  copy and redraw, and the new connection). */
export async function liveFrame(pathname, { from = null } = {}) {
  const m = LIVE_RE.exec(pathname);
  if (!m) return null;
  const id = m[2], t0 = Date.now(), remote = norm(remoteOf());
  if (!remote || norm(from) !== remote) return { status: 204, why: remote ? 'not the remote' : 'no remote address configured (remote.address)' };
  let s = L.sess;
  if (!s || s.id !== id || s.over) return { status: 204, why: s?.id === id ? s.over : 'not the current session' };
  const src = L.src;
  if (!src) return { status: 204, why: 'no source' };
  L.keepAt = Math.max(L.keepAt, t0); // the remote is awake and on the screen's picture (see tick)
  if (s.sentAt) {
    const g = t0 - s.sentAt;
    s.gaps.push(g); if (s.gaps.length > 10) s.gaps.shift();
    s.allGaps.n++; s.allGaps.sum += g; s.allGaps.max = Math.max(s.allGaps.max, g);
    // the frame rate: hold the request until 1 / fps after the last answer (read now: a change applies at once)
    const due = frameDue(s.sentAt, livePrefs().fps);
    if (due > t0) { await holdUntil(src, s, due); s.held += Date.now() - t0; }
    if (s.over || L.sess !== s) return { status: 204, why: s.over ?? 'session replaced' };
  }
  await waitFrame(src, s.lastSeq, s.frames ? HOLD_MS : FIRST_MS);
  if (!src.dead && src.seq <= s.lastSeq && s.frames) await waitFrame(src, s.lastSeq, STALL_MS - HOLD_MS);
  s = L.sess;
  if (!s || s.id !== id || s.over) return { status: 204, why: s?.id === id ? s.over : 'session replaced' };
  if (src.dead || !src.frame || src.seq <= s.lastSeq) {
    const why = src.dead ? src.why : !src.frame ? 'no first frame' : 'stream stalled';
    L.failAt = Date.now(); L.why = why;
    endSession(why);
    return { status: 204, why };
  }
  const seq = src.seq, body = await jpegOf(s, src, seq, src.frame);
  const t = Date.now();
  if (!s.frames) { s.firstAt = t; log(`live ${s.entity} #${s.n}: first frame ${body.length} B after ${t - s.at} ms`); }
  s.frames++; s.lastSeq = seq; s.lastAt = t; s.bytes += body.length; s.sentAt = t;
  if (s.frames % 10 === 0) {
    const fps = (10 * 1000) / Math.max(1, t - s.stats), gap = s.gaps.length ? Math.round(s.gaps.reduce((a, b) => a + b, 0) / s.gaps.length) : 0;
    log(`live ${s.entity} #${s.n}: ${s.frames} frames, ${fps.toFixed(2)} fps over the last 10, ${Math.round(s.bytes / s.frames)} B a frame (${s.z ? 'livez' : 'JPEG'}, ${s.pname} ${s.w}x${s.h} ${s.detail}), remote ${gap} ms from an answer to its next request (decode, copy, redraw, connect), held ${Math.round(s.held / Math.max(1, s.allGaps.n))} ms a request for the rate`);
    s.stats = t;
  }
  return { status: 200, body, ms: t - t0 };
}
