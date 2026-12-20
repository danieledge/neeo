// The admin page's login (Phase 4). One admin token from the environment (NEEO_ADMIN_TOKEN); none set (or too short)
// = the admin page is disabled, never open. A right token gives a session cookie: HttpOnly, SameSite=Strict, Path
// /admin, 12 hours. The cookie is stateless, `v1.<expiry>.<hmac>`, signed with a key derived from the token, so a
// restart (the way a saved config is applied) keeps the session, and changing the token ends every session.
// Every comparison is constant-time (timingSafeEqual on equal-length digests). Every POST must come from this page's
// own origin (CSRF): the Origin header must name the host the request was sent to.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export const COOKIE = 'neeo_admin';
export const MIN_TOKEN = 16;
const sha = (s) => createHash('sha256').update(String(s)).digest();

export function createAuth({ token = '', ttlMs = 12 * 3600_000, now = () => Date.now(), extraOrigins = [] } = {}) {
  const enabled = typeof token === 'string' && token.length >= MIN_TOKEN;
  const why = !token ? 'NEEO_ADMIN_TOKEN is not set' : enabled ? null : `NEEO_ADMIN_TOKEN is shorter than ${MIN_TOKEN} characters`;
  const key = enabled ? sha(`neeo-admin-session\0${token}`) : null;
  const sign = (exp) => createHmac('sha256', key).update(`v1.${exp}`).digest('hex');

  /** Is `given` the admin token? Constant time whatever the lengths (both sides hashed first). */
  function tokenOk(given) {
    if (!enabled || typeof given !== 'string' || !given) return false;
    return timingSafeEqual(sha(given), sha(token));
  }
  /** A new session cookie's value. */
  function issue() {
    const exp = now() + ttlMs;
    return `v1.${exp}.${sign(exp)}`;
  }
  /** The session from a Cookie header: true while its signature is right and it has not expired. */
  function sessionOk(cookieHeader) {
    if (!enabled) return false;
    const v = readCookie(cookieHeader, COOKIE);
    const m = /^v1\.(\d{10,16})\.([0-9a-f]{64})$/.exec(v ?? '');
    if (!m) return false;
    const exp = Number(m[1]);
    const good = timingSafeEqual(Buffer.from(m[2], 'hex'), Buffer.from(sign(exp), 'hex'));
    return good && exp > now();
  }
  /** Set-Cookie for a session (value) or for logging out (null). Secure when the page was reached over https. */
  function cookie(value, secure = false) {
    const life = value ? `Max-Age=${Math.floor(ttlMs / 1000)}` : 'Max-Age=0';
    return `${COOKIE}=${value ?? ''}; Path=/admin; HttpOnly; SameSite=Strict; ${life}${secure ? '; Secure' : ''}`;
  }
  /** CSRF: a POST must carry an Origin, and it must be this server as the browser reached it (Host, or the proxy's
   *  X-Forwarded-Host), or one of NEEO_ADMIN_ORIGIN. */
  function originOk(req) {
    const o = req.headers.origin;
    if (!o || o === 'null') return false;
    let u;
    try { u = new URL(o); } catch { return false; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    if (extraOrigins.includes(u.origin)) return true;
    const hosts = [req.headers.host, ...String(req.headers['x-forwarded-host'] ?? '').split(',')].map((h) => String(h ?? '').trim().toLowerCase()).filter(Boolean);
    return hosts.includes(u.host.toLowerCase());
  }
  return { enabled, why, tokenOk, issue, sessionOk, cookie, originOk };
}

/** One cookie's value from a Cookie header (null if absent). */
export function readCookie(header, name) {
  for (const part of String(header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

/** Login attempts: at most `max` failures per address in `windowMs`, then 429 until the window passes. */
export function createLimiter({ max = 5, windowMs = 60_000, now = () => Date.now() } = {}) {
  const fails = new Map();
  const recent = (ip) => (fails.get(ip) ?? []).filter((t) => now() - t < windowMs);
  return {
    blocked: (ip) => recent(ip).length >= max,
    fail: (ip) => { const r = recent(ip); r.push(now()); fails.set(ip, r); if (fails.size > 1000) fails.delete(fails.keys().next().value); },
    clear: (ip) => fails.delete(ip)
  };
}
