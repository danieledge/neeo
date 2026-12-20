// The admin page's log view (Phase 4): the last lines of data/brain/remote.log only. brain.js already hides the airkey
// when it writes a line; this hides it again (and anything shaped like a token, password or key, and any known secret
// value) in case an older line or another writer missed it. Lines with XML markup are left out whole: the brain's
// gui_xml holds the Wi-Fi password, and no capture of it may ever reach the page. Other files in data/brain (the
// captures, last-brain-*.xml, guilogger.log) are never read here.
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';

const TAIL_BYTES = 512 * 1024;

/** One log line made safe to show, or null to leave it out. */
export function cleanLine(line, secrets = []) {
  if (/<\s*[A-Za-z!?/]/.test(line)) return null;
  let l = line
    .replace(/(airkey=)[^\s&"']+/gi, '$1…')
    .replace(/((?:access_)?token|password|passwd|psk|secret|api_?key|wifi_?key)(["']?\s*[=:]\s*["']?)[^\s&"',}]+/gi, '$1$2…')
    .replace(/("(?:authorization|cookie|x-ha-access|proxy-authorization)"\s*:\s*")[^"]*"/gi, '$1…"')
    .replace(/(Bearer\s+)\S+/gi, '$1…');
  for (const s of secrets) if (s && s.length >= 6) l = l.split(s).join('…');
  return l.length > 600 ? `${l.slice(0, 600)} …` : l;
}

/** The last `n` lines of `file`, cleaned; { lines, left: how many were left out } (no file: no lines). */
export function tailLog(file, n = 300, secrets = []) {
  let fd;
  try { fd = openSync(file, 'r'); } catch { return { lines: [], left: 0, missing: true }; }
  try {
    const size = fstatSync(fd).size, len = Math.min(size, TAIL_BYTES), buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    let raw = buf.toString('utf8').split('\n');
    if (len < size) raw = raw.slice(1); // the first line is cut
    raw = raw.filter((l) => l.trim()).slice(-n);
    const lines = [];
    let left = 0;
    for (const l of raw) { const c = cleanLine(l, secrets); if (c == null) left++; else lines.push(c); }
    return { lines, left };
  } finally { closeSync(fd); }
}
