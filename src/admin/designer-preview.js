// Runs src/admin/designer-child.mjs on an unsaved config (the designer's live preview, docs/DESIGNER.md). The child
// runs in a scratch tree: a temp folder (mode 700) with a copy of src/, the repo's node_modules and tools linked (read
// only), and a data/ of its own holding only the config, the option words and the firmware build the remote runs.
// Whatever ui.js or cards.js write goes there, and the folder is removed afterwards. Clean environment (no tokens),
// a time limit, one child at a time.
import { isNight } from '../theme.js';
import { execFile } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
let queue = Promise.resolve();
const read = (f) => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };
/** Home Assistant states safe to hand to the child: id, state, and attributes without pictures or anything token-like. */
export function safeStates(states) {
  if (!Array.isArray(states)) return [];
  return states.filter((s) => typeof s?.entity_id === 'string').slice(0, 5000).map((s) => ({
    entity_id: s.entity_id, state: String(s.state ?? ''), last_changed: s.last_changed, last_updated: s.last_updated,
    attributes: Object.fromEntries(Object.entries(s.attributes ?? {}).filter(([k, v]) => !/picture|token|url|access|key|password/i.test(k) && !/token=|access_token/i.test(JSON.stringify(v) ?? '')))
  }));
}

/** { ok, gui, content, els, pics, acts } | { ok: false, errors } */
export function runDesignerPreview(raw, { states = [], theme = 'night', screen = 'home', dataDir = join(ROOT, 'data'), timeoutMs = 30_000 } = {}) {
  const job = queue.then(() => new Promise((resolve) => {
    const dir = mkdtempSync(join(tmpdir(), 'neeo-designer-'));
    try {
      cpSync(join(ROOT, 'src'), join(dir, 'src'), { recursive: true });
      for (const d of ['node_modules', 'tools']) if (existsSync(join(ROOT, d))) symlinkSync(join(ROOT, d), join(dir, d));
      writeFileSync(join(dir, 'package.json'), read(join(ROOT, 'package.json')) || '{"type":"module"}');
      mkdirSync(join(dir, 'data', 'brain'), { recursive: true, mode: 0o700 });
      writeFileSync(join(dir, 'data', 'config.yaml'), stringify(raw), { mode: 0o600 });
      for (const f of ['ui-options', 'fw-running']) writeFileSync(join(dir, 'data', 'brain', f), read(join(dataDir, 'brain', f)));
      writeFileSync(join(dir, 'states.json'), JSON.stringify(safeStates(states)), { mode: 0o600 });
    } catch (e) { rmSync(dir, { recursive: true, force: true }); resolve({ ok: false, errors: [`the preview could not start: ${e.message}`] }); return; }
    const env = { PATH: process.env.PATH ?? '', HOME: dir, LANG: 'C.UTF-8', TZ: process.env.TZ ?? 'UTC', NEEO_CONFIG: join(dir, 'data', 'config.yaml'),
      NEEO_DRYRUN: '1', NEEO_THEME: theme === 'day' ? 'day' : 'night', NEEO_SKY: isNight() ? 'night' : 'day', DESIGNER_SCREEN: /^[a-z]{2,8}$/.test(screen) ? screen : 'home', DESIGNER_STATES: join(dir, 'states.json'), NEEO_HA_SENSORS: '0' };
    execFile(process.execPath, [join(dir, 'src', 'admin', 'designer-child.mjs')], { env, cwd: dir, timeout: timeoutMs, maxBuffer: 32 << 20 }, (err, stdout, stderr) => {
      rmSync(dir, { recursive: true, force: true });
      // (the modules log to stdout too, also after the answer: the answer is the line that starts {"ok")
      const line = String(stdout ?? '').split('\n').findLast((l) => l.startsWith('{"ok"'));
      try { resolve(JSON.parse(line)); }
      catch { resolve({ ok: false, errors: [err ? `the preview did not finish (${err.killed ? 'too slow' : err.code ?? err.message})` : `the preview gave no answer${String(stderr ?? '').trim() ? `: ${String(stderr).trim().split('\n').filter((l) => /Error|error/.test(l))[0]?.slice(0, 200) ?? ''}` : ''}`] }); }
    });
  }));
  queue = job.catch(() => {});
  return job;
}
