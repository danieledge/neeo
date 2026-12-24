// Can this server serve a firmware build now (its files pass the checks the firmware paths make)? 21 Dec (reliability
// review): an install is started only for a build that can be served, so the remote is never sent into an update that
// then gets a refused manifest. The check reads and checks the image files, so it runs in the background and its
// answer is kept TTL.
//
// 24 Dec (the owner: data/brain/fw-boot = v20, the remote turned off and on, no install; the log then said "v20 can be
// served"): the check ran only when an install would otherwise start, so at the boot the answer was "checking" and the
// boot went by. Now it runs as soon as a build is wanted (`prime`: fw-patch, fw-boot, fw-install or fw-recovery written,
// Status's Install, the server's start) and again before the kept answer runs out (REFRESH, with the old answer kept
// meanwhile), so it is ready at the boot. A boot that still finds it under way waits for it (`wait`, bounded).
export const TTL = 10 * 60_000;
export const REFRESH = 8 * 60_000;
export const CHECKING = 'checking the firmware files';

/** `check(build)`: resolves when the build (a build word, null = stock) can be served, rejects with why not. */
export function createServable({ check, log = () => {}, now = () => Date.now(), ttl = TTL, refresh = REFRESH } = {}) {
  const done = new Map(), flying = new Map();
  const key = (build) => (build == null || build === 'stock' ? 'stock' : String(build));
  function prime(build, why = '') {
    const k = key(build), c = done.get(k);
    if (flying.has(k)) return flying.get(k);
    if (c && now() - c.at < refresh) return Promise.resolve(c);
    const p = Promise.resolve().then(() => check(k === 'stock' ? null : k))
      .then(() => ({ ok: true, why: '' }), (e) => ({ ok: false, why: `its firmware files do not pass the checks (${e?.message ?? e})` }))
      .then((r) => {
        const was = done.get(k), res = { ...r, at: now() };
        done.set(k, res); flying.delete(k);
        if (!was || was.ok !== r.ok || was.why !== r.why) log(`firmware: ${k} ${r.ok ? 'can be served: an install may start' : r.why}${why ? ` (checked: ${why})` : ''}`);
        return res;
      });
    flying.set(k, p);
    return p;
  }
  /** null when `build` can be served, else why not; CHECKING while the first check runs (it is started here). */
  function get(build) {
    const k = key(build), c = done.get(k);
    if (c && now() - c.at < ttl) { if (now() - c.at >= refresh) prime(build, 'kept answer refreshed'); return c.ok ? null : c.why; }
    prime(build, 'asked');
    return CHECKING;
  }
  return {
    get,
    prime,
    /** As get, but while the check is under way waits for it, at most `ms`. */
    async wait(build, ms = 2000) {
      const first = get(build);
      if (first !== CHECKING) return first;
      let timer;
      await Promise.race([flying.get(key(build)), new Promise((r) => { timer = setTimeout(r, ms); })]);
      clearTimeout(timer);
      return get(build);
    },
    /** For the Status page: the kept answer for `build` ({ ok, why, at }), whether a check is under way. */
    state(build) { const k = key(build), c = done.get(k); return { build: k, ok: c ? c.ok : null, why: c?.why ?? '', at: c?.at ?? null, checking: flying.has(k) }; }
  };
}
