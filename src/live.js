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
//     on v16 or later (docs/FIRMWARE-V16.md) as "livez" instead: half the camera's detail (each 2 x 2 block one
//     colour), the band and badge at full detail, as a 2-bytes-a-pixel 4ZL (RGB565, format 2, no dither). Every frame
//     of a session in the same form, the first too: the remote copies each frame over the stored one only when the
//     byte sizes match (448 x 336 x 2). LZ4 decodes far faster than JPEG on the remote, for 2 to 3 times the bytes;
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
import { toJpeg, packOff } from './fourzl.js';
import { cardRaw } from './cards.js';

export const LIVE_W = 448, LIVE_H = 336;
export const LIVE_RE = /^\/neeo\/live\/(\d+)\/([0-9a-f]{32})\.live$/;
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
const L = { sess: null, n: 0, src: null, keepAt: 0, failAt: 0, why: '', overlays: new Map() };
/** Tests. */
export const liveState = () => ({ sess: L.sess && { ...L.sess }, src: L.src && { entity: L.src.entity, seq: L.src.seq, dead: L.src.dead, why: L.src.why }, failAt: L.failAt, why: L.why });
export function liveReset() { L.src?.stop(); L.sess = null; L.src = null; L.failAt = 0; L.why = ''; L.keepAt = 0; L.overlays.clear(); cams = { at: 0, list: null }; fwSeen = { at: 0, n: 0, file: null }; }

function endSession(why) {
  const s = L.sess;
  if (!s || s.over) return;
  s.over = why; s.overAt = Date.now();
  const st = s.frames ? ` after ${s.frames} frames in ${((s.lastAt - s.firstAt) / 1000).toFixed(1)} s` : '';
  log(`live ${s.entity} #${s.n}: over (${why})${st}`);
  L.src?.wake();
  const src = L.src;
  if (src && !src.dead) { clearTimeout(src.killT); src.killT = setTimeout(() => { if (L.src === src && (!L.sess || L.sess.over)) { src.stop(); L.src = null; } }, LINGER_MS); src.killT.unref?.(); }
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
  if (s && !s.over && s.entity === entity) { s.overlay = overlay; return s.url; }
  if (s && !s.over) endSession('another camera');
  if (!L.src || L.src.dead || L.src.entity !== entity) {
    L.src?.stop();
    L.src = startSource(entity, overlay?.name ?? '');
  } else clearTimeout(L.src.killT);
  const n = ++L.n, id = randomBytes(16).toString('hex'); // not guessable (22 Dec security review)
  // the form is fixed for the session (the remote's loop stops at the first frame of another byte size)
  const z = fwLivez();
  L.sess = { id, n, entity, url: `neeo/live/${n % 1000}/${id}.live`, overlay, z, at: t, frames: 0, lastSeq: 0, firstAt: 0, lastAt: 0, sentAt: 0, bytes: 0, gaps: [], over: null, stats: t };
  L.keepAt = t;
  log(`live ${entity} #${n}: session started (${z ? 'livez: half detail, 4ZL RGB565' : 'JPEG'})`);
  return L.sess.url;
}
/** May a camera screen show the live picture now (v15, Protect configured, no failure in the last FAIL_MS)? */
export const liveReady = (t = Date.now()) => callerOk() && fwLive() && liveConfigured() && !(L.failAt && t - L.failAt < FAIL_MS);
/** Every poll: the camera on screen (null: not a live screen now), and whether a key came in the last IDLE_MS. */
export function liveKeep(entity, lastKey, t = Date.now()) {
  const s = L.sess;
  if (!s || s.over || !callerOk()) return; // only the remote's own polls keep it or end it
  if (entity !== s.entity) return endSession('left the screen');
  if (t - lastKey >= IDLE_MS) return endSession('no key for 2 min');
  L.keepAt = t;
}
const tick = setInterval(() => { const s = L.sess; if (s && !s.over && Date.now() - L.keepAt > KEEP_MS) endSession('no poll: asleep or out of range'); }, 2000);
tick.unref?.();

// ── the picture ────────────────────────────────────────────────────────────────────────────────────────────────────
async function overlayFor(ov) {
  const key = JSON.stringify(ov ?? null);
  let o = L.overlays.get(key);
  if (!o) {
    o = (async () => {
      const px = ov?.ops?.length ? (await cardRaw({ w: LIVE_W, h: LIVE_H, ops: ov.ops })).data : null;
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
export function compose(frame, ov) {
  const out = Buffer.from(frame), W = LIVE_W, H = LIVE_H;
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
const enc = new Map(); // session id + frame seq -> Promise<picture>
async function jpegOf(s, src, seq, frame) {
  const k = `${s.id}:${seq}`;
  let p = enc.get(k);
  if (!p) {
    p = overlayFor(s.overlay).then((ov) => (s.z
      ? packOff(compose(halfDetail(frame), ov), LIVE_W, LIVE_H, 2, { dither: false, rgb565: true })
      : toJpeg(compose(frame, ov), LIVE_W, LIVE_H, { quality: QUALITY, raw: { width: LIVE_W, height: LIVE_H, channels: 3 } })));
    enc.set(k, p);
    while (enc.size > 4) enc.delete(enc.keys().next().value);
  }
  return p;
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
  if (s.sentAt) { s.gaps.push(t0 - s.sentAt); if (s.gaps.length > 10) s.gaps.shift(); }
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
    log(`live ${s.entity} #${s.n}: ${s.frames} frames, ${fps.toFixed(2)} fps over the last 10, ${Math.round(s.bytes / s.frames)} B a frame (${s.z ? 'livez' : 'JPEG'}), remote ${gap} ms from an answer to its next request (decode, copy, redraw, connect)`);
    s.stats = t;
  }
  return { status: 200, body, ms: t - t0 };
}
