// State files written whole or not at all (21 Dec, reliability review). A plain writeFileSync truncates the file first,
// so a crash, a SIGKILL or a power cut in the middle left a torn file (card-specs.json, fw-auto.json, the mode switch),
// which the next start read as empty or broken. writeAtomic writes a temp file next to it and renames it over the old
// one: a reader sees the old file or the new one, never half. Flushers run once at exit (SIGTERM, exit 75, a crash), so
// a debounced save is not lost with the process.
import { renameSync, rmSync, writeFileSync } from 'node:fs';
import { rename, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const pathOf = (f) => (f instanceof URL ? fileURLToPath(f) : String(f));
const tmpOf = (f) => `${f}.tmp-${process.pid}`;

/** writeFileSync, whole or not at all. Throws as writeFileSync does (the temp file is removed). */
export function writeAtomic(file, data, opts) {
  const f = pathOf(file), tmp = tmpOf(f);
  try { writeFileSync(tmp, data, opts); renameSync(tmp, f); }
  catch (e) { try { rmSync(tmp, { force: true }); } catch { /* gone */ } throw e; }
}
/** The same, in the background. Resolves when the file is in place; rejects as writeFile does. */
export async function writeAtomicAsync(file, data, opts) {
  const f = pathOf(file), tmp = tmpOf(f) + '.a';
  try { await writeFile(tmp, data, opts); await rename(tmp, f); }
  catch (e) { await rm(tmp, { force: true }).catch(() => {}); throw e; }
}

const flushers = new Set();
/** fn (synchronous) runs once when the process exits. */
export function onExitFlush(fn) { flushers.add(fn); }
let flushed = false;
/** Run every flusher, once (server.js calls it on exit). */
export function flushAll() {
  if (flushed) return;
  flushed = true;
  for (const fn of flushers) { try { fn(); } catch (e) { console.warn('[exit] flush failed:', e.message); } }
}
