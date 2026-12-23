// Reading, checking and writing the house's config for the admin page (Phase 4). The file is the one the server
// itself reads (settings.js configPath(): NEEO_CONFIG, else data/config.yaml, else data/config.json); no path ever
// comes from a request. A save is checked by settings.js's own schema first, the old file is kept as
// <file>.bak-<time> (mode 600, the newest ten kept), and the new one is written to a temp file (mode 600) and renamed
// over the old, so a half-written config is never read. A form save keeps the file's comments where the values did
// not change (the yaml Document is edited in place); the raw YAML tab writes the text as given.
import { chmodSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parseDocument } from 'yaml';
import { validate } from '../settings.js';

export const KEEP_BACKUPS = 10;
const isMap = (v) => v && typeof v === 'object' && !Array.isArray(v);

/** Drop null and undefined values from mappings (a field left empty in the form = the default). */
export function compactConfig(v) {
  if (Array.isArray(v)) return v.map(compactConfig);
  if (isMap(v)) return Object.fromEntries(Object.entries(v).filter(([, x]) => x != null).map(([k, x]) => [k, compactConfig(x)]));
  return v;
}

/** "lights[1].id: expected ..." -> { path: 'lights[1].id', message: 'expected ...' }. */
export function splitProblem(p) {
  const m = /^((?:\(top level\))|[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+|\[\d+\])*): ([\s\S]*)$/.exec(p);
  return m ? { path: m[1] === '(top level)' ? '' : m[1], message: m[2] } : { path: '', message: p };
}

/** The schema's verdict on a parsed config: [] when it is good, else the problems by path. */
export function checkConfig(raw) {
  if (!isMap(raw)) return [{ path: '', message: 'the config must be a mapping (key: value)' }];
  try { validate(structuredClone(raw)); return []; }
  catch (e) { return (e.problems ?? [e.message]).map(splitProblem); }
}

/** What a good config comes to with its defaults (for the Home editor): Home's rows, the rooms with their scenes and
 *  scene rows, the house scenes. null when the config has problems. */
export function effectiveOf(raw) {
  let s;
  try { s = validate(structuredClone(raw)); } catch { return null; }
  return {
    rows: s.home.rows.map((r) => ({ row: r.row, label: r.label ?? null, icon: r.icon ?? null })), ch: s.home.ch,
    rooms: s.rooms.map((r) => ({ name: r.name, scenes: r.scenes.map((x) => ({ id: x.id, name: x.name })), home_scene_row: r.home_scene_row })),
    house_scenes: s.house_scenes.map((h) => ({ key: h.key, name: h.name }))
  };
}

/** The config file now: its text and what it parses to (null if it does not parse). */
export function readConfig(file) {
  const text = readFileSync(file, 'utf8');
  const json = file.endsWith('.json');
  let raw = null, parseError = null;
  try { raw = json ? JSON.parse(text) : parseDocument(text).toJS(); }
  catch (e) { parseError = e.message; }
  return { file: basename(file), format: json ? 'json' : 'yaml', text, raw, parseError };
}

/** Parse YAML text from the raw tab; { raw } or { error }. */
export function parseText(text) {
  const doc = parseDocument(text);
  if (doc.errors.length) return { error: doc.errors[0].message.split('\n')[0] };
  return { raw: doc.toJS() ?? {} };
}

/** The old YAML with the new values put in place: comments and order stay where the values did not change. */
export function mergeYaml(oldText, next) {
  const doc = parseDocument(oldText);
  if (doc.errors.length || !isMap(doc.toJS())) return null;
  // 23 Dec (the designer): nothing changed, nothing rewritten (the yaml writer would move the comments' columns)
  if (isDeepStrictEqual(doc.toJS(), next)) return oldText;
  const sync = (path, a, b) => {
    if (isMap(a) && isMap(b)) {
      for (const k of Object.keys(a)) if (!(k in b)) doc.deleteIn([...path, k]);
      for (const [k, v] of Object.entries(b)) { if (k in a) sync([...path, k], a[k], v); else doc.setIn([...path, k], v); }
      return;
    }
    if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) { b.forEach((v, i) => sync([...path, i], a[i], v)); return; }
    if (isDeepStrictEqual(a, b)) return;
    doc.setIn(path, b);
  };
  sync([], doc.toJS(), next);
  return doc.toString({ lineWidth: 0 });
}

const stamp = (t) => new Date(t).toISOString().replace(/[:.]/g, '-');
/** Keep the file as <file>.bak-<time> (mode 600) and drop all but the newest KEEP_BACKUPS. Returns the backup's name. */
export function backup(file, now = Date.now()) {
  const name = `${basename(file)}.bak-${stamp(now)}`, to = join(dirname(file), name);
  writeFileSync(to, readFileSync(file), { mode: 0o600 });
  chmodSync(to, 0o600);
  const all = readdirSync(dirname(file)).filter((f) => f.startsWith(`${basename(file)}.bak-`)).sort();
  for (const f of all.slice(0, Math.max(0, all.length - KEEP_BACKUPS))) rmSync(join(dirname(file), f), { force: true });
  return name;
}

/** Write the config: backup, temp file (mode 600), rename. `next` is the config as data (form) or text (raw tab). */
export function writeConfig(file, { raw, text }, now = Date.now()) {
  const cur = readConfig(file);
  let body;
  if (text != null && cur.format !== 'json') body = text.endsWith('\n') ? text : `${text}\n`;
  else if (cur.format === 'json') body = `${JSON.stringify(raw, null, 2)}\n`;
  else body = mergeYaml(cur.text, raw) ?? parseDocument(JSON.stringify(raw)).toString({ lineWidth: 0 });
  const saved = backup(file, now);
  const tmp = join(dirname(file), `.${basename(file)}.tmp-${process.pid}`);
  writeFileSync(tmp, body, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
  chmodSync(file, 0o600);
  return { backup: saved, bytes: Buffer.byteLength(body) };
}
