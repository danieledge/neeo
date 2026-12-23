// 23 Dec: problems with the remote that someone should hear about, not only find in remote.log: the poll stall
// (src/pollstall.js: keys arrive, polls do not, so no screen can change) and a crash the remote reports itself (its
// exception upload, POST /guilogger/tr2/exception, "FATAL ERROR: ..."). Each problem is:
//  - one line in the log;
//  - a Pushover message (PUSHOVER_APP_TOKEN + PUSHOVER_USER_KEY from the environment, as the house's other jobs send
//    theirs; without them: one line saying it is off), at most once per problem per REPEAT_MS;
//  - on the Status page (list()) and in Home Assistant through the remote's MQTT device (onChange -> hasensors'
//    "Problem" binary sensor and "Problem detail").
// A problem ends with clear(key), or by itself after forMs (a crash is a moment, not a state).
export const REPEAT_MS = 30 * 60_000;
export const PUSHOVER_URL = 'https://api.pushover.net/1/messages.json';

export function createAlerts({ env = process.env, fetchFn = (...a) => fetch(...a), log = () => {}, now = () => Date.now(), onChange = () => {}, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const active = new Map();   // key -> { key, title, text, since }
  const pushedAt = new Map(); // key -> when it last went to Pushover
  const timers = new Map();
  let saidOff = false;
  const list = () => [...active.values()].map((a) => ({ ...a }));
  const changed = () => { try { onChange(list()); } catch { /* only a note */ } };
  async function push(title, text) {
    const token = env.PUSHOVER_APP_TOKEN, user = env.PUSHOVER_USER_KEY;
    if (!token || !user) { if (!saidOff) { saidOff = true; log('alerts: Pushover is off (PUSHOVER_APP_TOKEN and PUSHOVER_USER_KEY not set): problems go to the log, the Status page and Home Assistant only'); } return false; }
    try {
      const r = await fetchFn(PUSHOVER_URL, { method: 'POST', body: new URLSearchParams({ token, user, title, message: text }), signal: AbortSignal.timeout(10_000) });
      if (!r.ok) { log(`alerts: Pushover answered ${r.status}`); return false; }
      return true;
    } catch (e) { log(`alerts: Pushover failed (${e.message})`); return false; }
  }
  return {
    /** A problem starts (or is still there: the text is updated, nothing is sent again). */
    raise(key, title, text, { forMs = 0 } = {}) {
      const was = active.get(key), t = now();
      active.set(key, { key, title, text, since: was?.since ?? t });
      if (timers.has(key)) { clearTimer(timers.get(key)); timers.delete(key); }
      if (forMs > 0) { const tm = setTimer(() => { timers.delete(key); this.clear(key); }, forMs); tm?.unref?.(); timers.set(key, tm); }
      changed();
      if (was) return null;
      log(`ALERT ${title}: ${text}`);
      if (t - (pushedAt.get(key) ?? -Infinity) < REPEAT_MS) return null;
      pushedAt.set(key, t);
      return push(`NEEO remote: ${title}`, text);
    },
    /** A problem is over. */
    clear(key, why = '') {
      if (!active.delete(key)) return;
      if (timers.has(key)) { clearTimer(timers.get(key)); timers.delete(key); }
      log(`alert over: ${key}${why ? ` (${why})` : ''}`);
      changed();
    },
    list
  };
}

/** The remote's exception upload: its "FATAL ERROR: ..." line and the thread it names, or null when it has none. */
export function remoteFatal(text) {
  const s = String(text ?? '');
  const raw = /FATAL ERROR:\s*([^\r\n]+)/.exec(s)?.[1];
  if (raw == null) return null;
  const fatal = raw.replace(/[^A-Za-z0-9 _.:()-]/g, '').trim().slice(0, 80) || 'unknown'; // plain and short: it goes into a notification
  const stuck = [...s.matchAll(/\[([A-Z0-9_]{1,32})\] not sleeping/g)].map((m) => m[1]);
  return { fatal, stuck: [...new Set(stuck)].slice(0, 5) };
}
