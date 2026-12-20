// Runs src/admin/preview-child.mjs on an unsaved config (Phase 4): Home's plan for the preview, or (check) whether the
// config loads at all, as the server would load it at start. The config goes to a private temp folder (mode 700, the
// file 600) that is removed afterwards; the child gets a clean environment (no HA / MA tokens, no admin token) and a
// time limit. One child at a time: a newer request waits for the one before it.
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';

const CHILD = fileURLToPath(new URL('./preview-child.mjs', import.meta.url));
let queue = Promise.resolve();

/** { ok, model } | { ok: false, errors: [string] } */
export function runPreview(raw, { options = '', theme = 'night', room = 0, check = false, timeoutMs = 15_000 } = {}) {
  const job = queue.then(() => new Promise((resolve) => {
    const dir = mkdtempSync(join(tmpdir(), 'neeo-preview-'));
    const file = join(dir, 'config.yaml');
    writeFileSync(file, stringify(raw), { mode: 0o600 });
    const env = {
      PATH: process.env.PATH ?? '', HOME: dir, LANG: 'C.UTF-8', TZ: process.env.TZ ?? 'UTC', NEEO_CONFIG: file,
      PREVIEW_OPTIONS: String(options), PREVIEW_THEME: theme === 'day' ? 'day' : 'night', PREVIEW_ROOM: String(Math.max(0, Math.floor(Number(room)) || 0)),
      ...(check ? { PREVIEW_CHECK: '1' } : {})
    };
    execFile(process.execPath, [CHILD], { env, cwd: dir, timeout: timeoutMs, maxBuffer: 4 << 20 }, (err, stdout) => {
      rmSync(dir, { recursive: true, force: true });
      const line = String(stdout ?? '').trim().split('\n').pop();
      try { resolve(JSON.parse(line)); }
      catch { resolve({ ok: false, errors: [err ? `the preview did not finish (${err.killed ? 'too slow' : err.code ?? err.message})` : 'the preview gave no answer'] }); }
    });
  }));
  queue = job.catch(() => {});
  return job;
}
