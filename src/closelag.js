// Item 7 (21 Dec, firmware review): how long the remote keeps a connection after our answer is out. For each picture
// and guidata request from the remote: the time from the response's 'finish' (the last byte handed to the kernel) to
// the socket's 'close', with the answer's size. A socket that carries another request first counts as "reused" (no
// lag), one still open after CAP_MS as "open". One line a minute in remote.log: per kind n, p50 / p90 / max in ms,
// mean size, and the reused / open counts.
export const CAP_MS = 10_000;

export function createCloseLag({ log = () => {}, now = () => Date.now(), every = 60_000 } = {}) {
  let bin = new Map(), started = now();
  const add = (kind, rec) => { if (!bin.has(kind)) bin.set(kind, { ms: [], bytes: 0, reused: 0, open: 0, n: 0 }); const b = bin.get(kind); b.n++; b.bytes += rec.size; if (rec.ms != null) b.ms.push(rec.ms); else b[rec.why]++; };
  const pct = (a, p) => a[Math.min(a.length - 1, Math.floor((a.length - 1) * p + 0.5))];
  function summary() {
    const parts = [];
    for (const [kind, b] of [...bin].sort()) {
      const a = [...b.ms].sort((x, y) => x - y);
      parts.push(`${kind} n=${b.n}${a.length ? ` p50=${pct(a, 0.5)} p90=${pct(a, 0.9)} max=${a[a.length - 1]}ms` : ''} avg ${Math.round(b.bytes / b.n)}B${b.reused ? ` reused=${b.reused}` : ''}${b.open ? ` open=${b.open}` : ''}`);
    }
    return parts.join(' | ');
  }
  function flush(t = now()) {
    if (bin.size) log(`close lag (answer out -> socket closed) last ${Math.round((t - started) / 1000)}s: ${summary()}`);
    bin = new Map(); started = t;
  }
  return {
    /** A remote request of `kind` ('picture' | 'guidata') whose answer of `size` bytes goes out on `res`. */
    track(kind, res, size) {
      const sock = res.socket ?? res.req?.socket;
      if (!sock) return;
      res.once('finish', () => {
        const t0 = now();
        if (sock.destroyed) return add(kind, { size, ms: 0 });
        let done = false;
        const tm = setTimeout(() => note({ why: 'open' }), CAP_MS); tm.unref?.();
        const onClose = () => note({ ms: now() - t0 });
        const onData = () => note({ why: 'reused' });
        sock.once('close', onClose); sock.once('data', onData);
        function note(r) { if (done) return; done = true; clearTimeout(tm); sock.off('close', onClose); sock.off('data', onData); add(kind, { size, ...r }); }
      });
      if (now() - started >= every) flush();
    },
    flush,
    summary
  };
}
