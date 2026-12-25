// The setup web page (Phase 4 of the generic release), served by the simulator's server under /admin/.
//   GET  /admin/                 the page (static; it holds no data and asks /admin/api/session what to show)
//   GET  /admin/api/session      { enabled, authed, why }                       (no login needed)
//   POST /admin/api/login        { token } -> session cookie                    (Origin checked, 5 tries a minute)
//   POST /admin/api/logout
//   ... everything below needs the session cookie, and every POST the page's own Origin and a JSON body:
//   GET  /admin/api/status       brain mode, last poll, firmware, HA / MA, switches, rooms, the remote seen lately
//   POST /admin/api/firmware-confirm   (a new install: the offered build may install by itself)
//   POST /admin/api/switch       { radio | dock | fwauto: true / false } or { mode: relay | ours | standalone }   POST /admin/api/reload   (the remote reloads)
//                                or (23 Dec, as the remote's Settings) { dockMode: screen | awake | sleep } { livePreset: tiny | smooth |
//                                balanced | sharp | null (the config's) } { theme: auto | day | night }
//   POST /admin/api/alert-clear  { key } (or none: all): a problem with the remote is over (and the stall's dock hold)
//   POST /admin/api/firmware-installed   the downloaded firmware was installed (bootloader menu OK): it now runs
//   GET  /admin/api/config       the config (text and data), the schema as data, its problems
//   POST /admin/api/check        { config | text } -> problems by path
//   POST /admin/api/preview      { config, theme, room } -> Home's plan (src/ui/homeplan.js) for the simulator to draw
//   POST /admin/api/config       { config | text, base? } -> checked, backed up, written (mode 600); base = the hash the
//                                page loaded: another change since (the file's hash differs) is a 409, nothing written
//   POST /admin/api/config/undo  { base } -> the save before put back (the newest backup; the file now kept as one too)
//   GET  /admin/api/music/items?kind=radios  Music Assistant's radios / playlists / favourites / albums / artists (read only)
//   GET  /admin/api/designer     the designer (docs/DESIGNER.md): the config, its hash, the built-ins, screens, keys,
//                                HA actions, glyphs and step kinds it offers
//   POST /admin/api/designer/preview  { config, theme } -> our gui_xml and Home's content from that config, its pictures
//                                and what each press would do (src/admin/designer-preview.js: a scratch tree, dry run)
//   POST /admin/api/restart      applies a saved config (only when a supervisor restarts the server)
//   GET  /admin/api/entities?domain=light    entity ids and names from Home Assistant (read only)
//   GET  /admin/api/players      Music Assistant players (ids and names)
//   POST /admin/api/pair         { brainIp, serverIp } -> overrideBrainHost on the brain (the only call to a brain)
//   GET  /admin/api/logs?lines=  the end of data/brain/remote.log, cleaned (src/admin/logs.js)
//   POST /admin/api/wifi-preview { name } -> what a move of the remote to that network would do (firmware v17)
//   POST /admin/api/wifi-move    { name, confirm: true, password? } -> the move armed (src/wifimove.js)
//   POST /admin/api/wifi-cancel  ends an armed move the remote has not fetched yet
//   ...  /admin/api/wizard...    the setup guide (src/admin/wizard.js): step checks, progress, connection tests, a starter
//                                Home, and saves of its own steps only with confirm: true
//   GET  /admin/viewer/          the viewer (static; admin/viewer/): draws what the server sends the remote
//   ...  /admin/api/viewer/...   its API (src/viewer/api.js), behind the same login, Origin and JSON checks
//   GET  /admin/sim/...          the Home preview's renderer and fonts (sim/draw.js, sim/screen.css; fixed files)
// Security: KNOWLEDGE §13. Every answer is JSON or a fixed file; no request names a file; every JSON answer is
// checked against the known secret values before it leaves (a match is a 500, never the secret).
import { isNight } from '../theme.js';
import { readFile } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAuth, createLimiter } from './auth.js';
import { checkConfig, compactConfig, effectiveOf, parseText, readConfig, writeConfig } from './configfile.js';
import { runPreview } from './preview.js';
import { sendOverride, IPV4 } from './pair.js';
import { brainProblem } from '../brainguard.js';
import { tailLog } from './logs.js';
import { describeSchema, BUILTINS, GO_SCREENS, HW_KEYS, HA_STEP_SERVICES, LIB_KINDS, NP_BUTTONS, DOCK_PARTS, SEARCH_TYPES } from '../settings.js';
import { runDesignerPreview } from './designer-preview.js';
import { GLYPHS, ICO_BASE } from '../../tools/fw/glyphs.mjs';
import { glyphSince } from '../fwfont.js';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync as readSync } from 'node:fs';
import { dirname, basename } from 'node:path';
import { lucideSet, ICONS } from '../icons.js';
import { eventNames } from '../config.js';
import { wizardRoutes } from './wizard.js';

const WWW = fileURLToPath(new URL('../../admin/', import.meta.url));
const SIM = fileURLToPath(new URL('../../sim/', import.meta.url));
const HTML = 'text/html; charset=utf-8', CSS = 'text/css; charset=utf-8', JS = 'text/javascript; charset=utf-8', WOFF = 'font/woff2';
// every file the page may be served, by its path: no request names a file
const FILES = {
  '/admin/': ['index.html', HTML], '/admin/admin.css': ['admin.css', CSS], '/admin/admin.js': ['admin.js', JS],
  '/admin/viewer/': ['viewer/index.html', HTML], '/admin/viewer/viewer.css': ['viewer/viewer.css', CSS], '/admin/viewer/viewer.js': ['viewer/viewer.js', JS],
  '/admin/viewer/model.js': ['viewer/model.js', JS], '/admin/viewer/paint.js': ['viewer/paint.js', JS],
  // the Home preview's renderer (the old simulator's, which is gone) and its fonts
  '/admin/designer/designer.js': ['designer/designer.js', JS], '/admin/designer/map.js': ['designer/map.js', JS],
  '/admin/wizard/wizard.js': ['wizard/wizard.js', JS], '/admin/wizard/art.js': ['wizard/art.js', JS], '/admin/wizard/screens.js': ['wizard/screens.js', JS],
  '/admin/sim/draw.js': [`${SIM}draw.js`, JS], '/admin/sim/screen.css': [`${SIM}screen.css`, CSS],
  ...Object.fromEntries(['bricolage-grotesque-latin-opsz-wght', 'geist-latin-wght-normal', 'geist-mono-latin-wght-normal'].map((f) => [`/admin/sim/fonts/${f}.woff2`, [`${SIM}fonts/${f}.woff2`, WOFF]]))
};
const CHROME = ['settings-2', 'shield-check', 'radio-tower', 'link-2', 'file-text', 'save', 'rotate-ccw', 'log-out', 'triangle-alert', 'circle-check', 'wifi-off', 'arrow-up', 'arrow-down', 'eye', 'eye-off', 'trash-2', 'plus', 'refresh-cw', 'power', 'house', 'tv', 'lightbulb', 'sparkles', 'speaker', 'video', 'bell', 'layout-grid', 'music', 'code-xml', 'moon', 'sun', 'radio', 'wifi', 'x', 'thermometer', 'compass', 'check', 'chevron-left', 'chevron-right', 'arrow-right', 'cpu', 'plug', 'camera', 'clock', 'circle-alert', 'circle-dashed', 'list-checks', 'server', 'smartphone', 'external-link', 'info', 'skip-forward', 'party-popper'];
const HEADERS = {
  'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
  // inline styles only (the simulator's drawing sets sizes in style attributes); no inline script, nothing from elsewhere
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
};
export const HOW_TO_ENABLE = 'Set NEEO_ADMIN_TOKEN in the server\'s environment to a long random string (at least 16 characters, e.g. the output of `openssl rand -hex 24`) and restart the server. Then open /admin/ and enter it.';

class HttpError extends Error { constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; } }

async function readBody(req, limit) {
  if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) throw new HttpError(415, 'send JSON (Content-Type: application/json)');
  const parts = [];
  let n = 0;
  for await (const c of req) {
    n += c.length;
    if (n > limit) throw new HttpError(413, `too big (at most ${Math.round(limit / 1024)} KB)`);
    parts.push(c);
  }
  try { const v = JSON.parse(Buffer.concat(parts).toString('utf8') || '{}'); if (v && typeof v === 'object' && !Array.isArray(v)) return v; } catch { /* below */ }
  throw new HttpError(400, 'not a JSON object');
}

/**
 * deps (all injected, so the tests run it with fakes):
 *   token, configFile, brainDir, status(), setRadio(on), setDock(on), reloadRemote(), haStates() (array or null),
 *   haUrl, haToken, maPlayers(), fetch, log(line), uiOptions() (words), publicHost, supervised, restart(), secrets(),
 *   extraOrigins, now, viewer (optional: src/viewer/api.js's { handle }), setDockMode(m), setLivePreset(p | null),
 *   setTheme(c), clearAlert(key | null) -> how many (optional: the remote's Settings, 23 Dec)
 */
export function createAdmin(deps) {
  const auth = createAuth({ token: deps.token, extraOrigins: deps.extraOrigins ?? [], now: deps.now });
  const limiter = createLimiter({ now: deps.now });
  const icons = lucideSet(CHROME);
  const schema = describeSchema();
  let restCache = { at: 0, states: null };
  let lastPair = 0;
  // round 3, item 6: brain.ip as the file has it now (the running one is read at start)
  const savedBrainIp = () => { try { const v = readConfig(deps.configFile).raw?.brain?.ip; return typeof v === 'string' ? v : null; } catch { return null; } };
  let pendingApply = false; // a config was saved since start: a restart applies it

  const secretValues = () => (deps.secrets?.() ?? []).filter((s) => typeof s === 'string' && s.length >= 8);
  function send(res, status, body, extra = {}) {
    const text = JSON.stringify(body);
    // the last guard: no known secret value ever leaves in an answer
    if (secretValues().some((s) => text.includes(s))) {
      deps.log?.('admin: an answer held a secret value and was refused');
      res.writeHead(500, { ...HEADERS, 'Content-Type': 'application/json' }).end('{"error":"refused: the answer held a secret"}');
      return;
    }
    res.writeHead(status, { ...HEADERS, 'Content-Type': 'application/json', ...extra }).end(text);
  }
  const ipOf = (req) => String(req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
  const secure = (req) => !!req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https';

  /** Round 1 (items 2, 7): settings that save fine but do nothing here. Non-blocking, in words for the page. */
  function configWarnings(raw) {
    const out = [];
    if (!raw || typeof raw !== 'object') return out;
    const words = new Set(String(deps.uiOptions?.() ?? '').split(/\s+/).filter(Boolean));
    const native = words.has('native');
    // what this process built its screens with: the words are read once at start, so a word added since is "restart pending"
    const loaded = deps.uiLoaded?.() ?? { native, scenes: native && words.has('scenes'), doorbell: native && words.has('doorbell'), smartkeys: native && words.has('smartkeys') };
    const need = (word, on, what) => {
      if (on) return;
      out.push(words.has(word) && words.has('native')
        ? `${what}: data/brain/ui-options has \`${word}\` now, but this server loaded it without: restart the server, then reload the remote.`
        : `${what}: data/brain/ui-options needs the words \`native ${word}\` (patched firmware v2 or later; restart the server and reload the remote).`);
    };
    const has = (v) => (Array.isArray(v) ? v.length > 0 : v && typeof v === 'object' ? Object.keys(v).length > 0 : !!v);
    if (has(raw.house_scenes) || has(raw.home_scene_row) || (raw.rooms ?? []).some((r) => has(r?.home_scene_row))) need('scenes', loaded.scenes, 'house_scenes / the scene row show nothing yet');
    if (has(raw.doorbell?.replies)) need('doorbell', loaded.doorbell, 'doorbell.replies are not shown');
    // round 2, item 22: the doorbell's entities must exist in Home Assistant (checked only while it is connected)
    const states = deps.haStates?.();
    if (states && raw.doorbell) {
      const ids = new Set(states.map((x) => x.entity_id));
      for (const k of ['ring', 'camera', 'person', 'lcd_text', 'lcd_select']) if (raw.doorbell[k] && !ids.has(raw.doorbell[k])) out.push(`doorbell.${k}: ${raw.doorbell[k]} is not an entity in Home Assistant.`);
    }
    const m = deps.mqtt?.();
    const ev = eventNames(raw);
    if (ev.length && m && !m.on) out.push(`events (${ev.slice(0, 4).join(', ')}${ev.length > 4 ? ', ...' : ''}) go nowhere: MQTT is off (${m.why}).`);
    return out;
  }
  /** The config as the page edits it (the file's data, or the parse error), with its problems. */
  function configNow() {
    const c = readConfig(deps.configFile);
    const words = new Set(String(deps.uiOptions?.() ?? '').split(/\s+/));
    return {
      file: c.file, format: c.format, text: c.text, config: c.raw, parseError: c.parseError, problems: c.raw ? checkConfig(c.raw) : [],
      effective: c.raw ? effectiveOf(compactConfig(c.raw)) : null, schema, pendingApply, hash: hashOf(c.text), supervised: !!deps.supervised,
      look: { native: words.has('native'), scenes: words.has('native') && words.has('scenes'), smartkeys: words.has('native') && words.has('smartkeys') }
    };
  }
  /** The config a POST names: { config } (the forms) or { text } (raw YAML); { raw, text } or an HttpError. */
  function configFrom(b) {
    if (typeof b.text === 'string') {
      const p = parseText(b.text);
      if (p.error) throw new HttpError(400, 'the YAML does not parse', { problems: [{ path: '', message: p.error }] });
      return { raw: compactConfig(p.raw), text: b.text };
    }
    if (b.config && typeof b.config === 'object' && !Array.isArray(b.config)) return { raw: compactConfig(b.config), text: null };
    throw new HttpError(400, 'give config (data) or text (YAML)');
  }
  async function entities(domain) {
    if (!/^[a-z_]{2,32}$/.test(domain ?? '')) throw new HttpError(400, 'domain: lower-case letters and _');
    let states = deps.haStates?.() ?? null, source = 'ha';
    if (!states && deps.haUrl && deps.haToken) {
      // HA's websocket is down: its REST API, read only (GET /api/states), at most every 30 s
      source = 'ha-rest';
      if (Date.now() - restCache.at > 30_000) {
        try {
          const r = await deps.fetch(`${deps.haUrl.replace(/\/$/, '')}/api/states`, { headers: { Authorization: `Bearer ${deps.haToken}` }, signal: AbortSignal.timeout(8000) });
          restCache = { at: Date.now(), states: r.ok ? await r.json() : null };
        } catch { restCache = { at: Date.now(), states: null }; }
      }
      states = restCache.states;
    }
    if (!Array.isArray(states)) return { source: 'none', entities: [] };
    // ids and names only: attributes can carry access tokens (entity_picture)
    const list = states.filter((s) => typeof s?.entity_id === 'string' && s.entity_id.startsWith(`${domain}.`))
      .map((s) => ({ id: s.entity_id, name: String(s.attributes?.friendly_name ?? '').slice(0, 80) }))
      .sort((a, b) => a.id.localeCompare(b.id)).slice(0, 2000);
    return { source, entities: list };
  }

  /** The config file's hash: the page sends back the one it loaded, so a change made elsewhere is not overwritten. */
  const hashOf = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16);
  const fileHash = () => hashOf(readConfig(deps.configFile).text);
  function baseOk(b) {
    if (b.base == null) return;
    if (typeof b.base !== 'string' || b.base !== fileHash()) throw new HttpError(409, 'the config was changed elsewhere since this page loaded it: reload, then make the change again', { changed: true });
  }
  /** Checked by the schema and by the server's own loader (a child process), backed up, written: the one way a config is
   *  saved (the Config page, the Designer, the setup guide). next: { raw, text } or a raw object. */
  async function saveRaw(next) {
    if (!next || typeof next !== 'object' || !('raw' in next)) next = { raw: next, text: null };
    const problems = checkConfig(next.raw);
    if (problems.length) throw new HttpError(400, `${problems.length} problem${problems.length > 1 ? 's' : ''} in the config: nothing was saved`, { problems });
    // the server's own loader, in a child process: what the next start will do with this file
    const loads = await runPreview(next.raw, { check: true });
    if (!loads.ok) throw new HttpError(400, 'the config does not load: nothing was saved', { problems: (loads.errors ?? []).map((m) => ({ path: '', message: String(m) })) });
    const w = writeConfig(deps.configFile, next);
    pendingApply = true;
    deps.log?.(`admin: config saved (${w.bytes} B), the old one kept as ${w.backup}`);
    return { ok: true, warnings: configWarnings(next.raw), backup: w.backup, hash: fileHash(), supervised: !!deps.supervised, apply: deps.supervised ? 'restart' : 'by hand' };
  }
  const DESIGNER = {
    builtins: Object.fromEntries(Object.entries(BUILTINS).map(([k, [words]]) => [k, words])), screens: GO_SCREENS, hwKeys: HW_KEYS,
    haActions: HA_STEP_SERVICES, glyphs: GLYPHS.map(([n], i) => ({ name: n, cp: ICO_BASE + i, since: glyphSince(n) })), // since: the first build whose ico28 has it
    steps: ['lights', 'lights.off', 'ha', 'event', 'builtin', 'tv', 'atv.app', 'music.resume', 'music.play', 'music.group', 'music.pause.all', 'ir', 'delay', 'frame.update'],
    libKinds: LIB_KINDS, npButtons: NP_BUTTONS, dockParts: DOCK_PARTS, searchTypes: SEARCH_TYPES,
    rows: ['tv', 'music', 'library', 'lights', 'cameras', 'rooms', 'heating']
  };
  const routes = {
    'GET /admin/api/status': () => ({ ...deps.status(), mqtt: deps.mqtt?.() ?? null, pendingApply, savedBrainIp: savedBrainIp(), supervised: !!deps.supervised, publicHost: deps.publicHost ?? null }),
    'POST /admin/api/switch': (b) => {
      // round 3, item 8: as the page greys them, a switch cannot be turned ON for firmware it does not have (off is always allowed)
      const run = deps.fwRunning ? Number(deps.fwRunning()) || 0 : Infinity, NEED = { radio: 7, dock: 8, fwauto: 10 };
      for (const k of Object.keys(NEED)) if (b[k] === true && run < NEED[k]) throw new HttpError(409, `${k === 'radio' ? 'Brain radio' : k === 'dock' ? 'Stay awake on the dock' : 'Install firmware by itself'} needs firmware v${NEED[k]}; the remote runs ${run ? `v${run}` : 'stock or an unknown build'}`);
      // 23 Dec: the remote's Settings rows (src/ui/settings.js), the same choices
      const choice = (k, f, label) => { if (!f) throw new HttpError(400, `${label}: not here`); try { f(b[k]); } catch (e) { throw new HttpError(409, e.message); } deps.log?.(`admin: ${label} ${b[k] ?? 'from the config'}`); return { ok: true }; };
      if ('dockMode' in b) return choice('dockMode', deps.setDockMode, 'dock mode');
      if ('livePreset' in b) return choice('livePreset', deps.setLivePreset, 'camera picture');
      if ('theme' in b) return choice('theme', deps.setTheme, 'theme');
      if ('weather' in b) return choice('weather', deps.setWeather, 'banner weather');
      if (typeof b.radio === 'boolean') deps.setRadio(b.radio);
      else if (typeof b.dock === 'boolean') deps.setDock(b.dock);
      else if (typeof b.fwauto === 'boolean' && deps.setFwAuto) deps.setFwAuto(b.fwauto);
      else if (typeof b.mode === 'string' && deps.setMode) {
        try { deps.setMode(b.mode); } catch (e) { throw new HttpError(409, e.message); }
        return { ok: true };
      }
      else throw new HttpError(400, 'give radio, dock or fwauto: true / false, or mode: relay, ours or standalone');
      deps.log?.(`admin: ${'radio' in b ? `radio ${b.radio ? 'on' : 'off'}` : 'dock' in b ? `dock awake ${b.dock ? 'on' : 'off'}` : `firmware installs by itself ${b.fwauto ? 'on' : 'off'}`}`);
      return { ok: true };
    },
    // 23 Dec: a new install asks before a build installs by itself (data/brain/fw-auto = ask): Status's "Install vN"
    // 24 Dec: it also arms the remote's next boot (data/brain/fw-boot), so turning the remote off and on installs it
    'POST /admin/api/firmware-confirm': () => {
      const build = deps.fwConfirm?.() ?? null;
      if (!build) throw new HttpError(409, 'no firmware build is waiting to install (none offered, it already runs, or installing by itself is switched off)');
      deps.log?.(`admin: firmware ${build} confirmed: it installs by itself`);
      return { ok: true, build };
    },
    'POST /admin/api/firmware-installed': () => {
      const build = deps.fwInstalled?.() ?? null;
      if (!build) throw new HttpError(409, 'no downloaded firmware is waiting to be installed');
      deps.log?.(`admin: firmware ${build} marked as installed (running)`);
      return { ok: true, running: build };
    },
    'POST /admin/api/alert-clear': (b) => {
      const n = deps.clearAlert?.(typeof b.key === 'string' ? b.key : null) ?? 0;
      deps.log?.(`admin: ${n} problem${n === 1 ? '' : 's'} cleared`);
      return { ok: true, cleared: n };
    },
    'POST /admin/api/reload': () => { deps.reloadRemote(); deps.log?.('admin: reload-now (the remote reloads at its next poll)'); return { ok: true }; },
    'GET /admin/api/config': () => configNow(),
    'POST /admin/api/check': (b) => { const { raw } = configFrom(b); const problems = checkConfig(raw); return { problems, warnings: problems.length ? [] : configWarnings(raw), effective: problems.length ? null : effectiveOf(raw) }; },
    'POST /admin/api/preview': async (b) => {
      const { raw } = configFrom(b);
      const problems = checkConfig(raw);
      if (problems.length) return { ok: false, problems };
      const r = await runPreview(raw, { options: deps.uiOptions?.() ?? '', theme: b.theme, room: b.room });
      if (!r.ok) return { ok: false, problems: (r.errors ?? []).map((m) => ({ path: '', message: String(m) })) };
      // the plan draws nothing from the house: no picture URLs, so nothing is fetched from a camera or a cover
      for (const e of r.model.els) delete e.src;
      delete r.model.bgImg;
      return { ok: true, model: r.model };
    },
    'GET /admin/api/designer': () => { const c = configNow(); return { file: c.file, format: c.format, config: c.config, parseError: c.parseError, problems: c.problems, effective: c.effective, hash: c.hash, schema, look: c.look, pendingApply, supervised: !!deps.supervised, designer: DESIGNER, mqtt: deps.mqtt?.() ?? null }; },
    'POST /admin/api/designer/preview': async (b) => {
      const { raw } = configFrom(b);
      const problems = checkConfig(raw);
      if (problems.length) return { ok: false, problems };
      const r = await runDesignerPreview(raw, { states: deps.haStates?.() ?? [], theme: b.theme === 'day' || b.theme === 'night' ? b.theme : isNight() ? 'night' : 'day', screen: typeof b.screen === 'string' ? b.screen : 'home', dataDir: deps.brainDir ? dirname(deps.brainDir) : undefined });
      if (!r.ok) return { ok: false, problems: (r.errors ?? []).map((m) => ({ path: '', message: String(m) })) };
      return { ok: true, gui: r.gui, content: r.content, els: r.els, pics: r.pics, acts: r.acts, theme: r.theme, screen: r.screen, screens: r.screens };
    },
    'POST /admin/api/config/undo': (b) => {
      baseOk(b);
      const dir = dirname(deps.configFile), name = basename(deps.configFile);
      const baks = readdirSync(dir).filter((f) => f.startsWith(`${name}.bak-`)).sort();
      if (!baks.length) throw new HttpError(409, 'no earlier config kept: nothing to undo');
      const prev = readSync(`${dir}/${baks.at(-1)}`, 'utf8');
      const problems = checkConfig(parseText(prev).raw ?? null);
      if (problems.length) throw new HttpError(409, 'the config before does not pass the checks of this server: open it in the Config page\'s raw tab', { problems });
      const w = writeConfig(deps.configFile, { raw: parseText(prev).raw, text: prev });
      pendingApply = true;
      deps.log?.(`admin: config put back to ${baks.at(-1)} (the one replaced kept as ${w.backup})`);
      return { ok: true, restored: baks.at(-1), backup: w.backup, supervised: !!deps.supervised, apply: deps.supervised ? 'restart' : 'by hand' };
    },
    'POST /admin/api/config': async (b) => {
      baseOk(b);
      return saveRaw(configFrom(b));
    },
    'POST /admin/api/restart': () => {
      if (!deps.supervised) throw new HttpError(409, 'this server is not run by a supervisor that would start it again (NEEO_SUPERVISED is not 1): restart it by hand');
      deps.log?.('admin: restart asked for, to apply the config');
      setTimeout(() => deps.restart(), 300);
      return { ok: true };
    },
    'GET /admin/api/entities': (b, url) => entities(url.searchParams.get('domain')),
    'GET /admin/api/music/items': async (b, url) => {
      const kind = url.searchParams.get('kind');
      if (!['radios', 'playlists', 'favourites', 'albums', 'artists'].includes(kind)) throw new HttpError(400, 'kind: radios, playlists, favourites, albums or artists');
      if (!deps.maItems) return { source: 'none', items: [] };
      try {
        const list = await deps.maItems(kind);
        // uri, name, type and the line under it only (no picture addresses)
        return { source: 'ma', items: (list ?? []).slice(0, 500).map((i) => ({ uri: String(i.uri ?? ''), name: String(i.name ?? '').slice(0, 80), type: i.type ?? null, sub: i.sub ? String(i.sub).slice(0, 80) : null })).filter((i) => i.uri) };
      } catch (e) { return { source: 'none', items: [], error: `Music Assistant: ${String(e.message).slice(0, 120)}` }; }
    },
    'GET /admin/api/players': () => ({ players: (deps.maPlayers?.() ?? []).slice(0, 200) }),
    'POST /admin/api/pair': async (b) => {
      const serverIp = b.serverIp ?? deps.publicHost;
      if (!IPV4.test(String(b.brainIp ?? ''))) throw new HttpError(400, 'the brain\'s address must be an IPv4 address, e.g. 192.168.1.30');
      if (!IPV4.test(String(serverIp ?? ''))) throw new HttpError(400, 'this server\'s address must be an IPv4 address');
      // round 3, item 10: the remote would be pointed at itself
      if (/^127\.|^0\.0\.0\.0$/.test(String(serverIp))) throw new HttpError(400, `this server's address ${serverIp} is a loopback address: use the address the remote reaches this machine by (e.g. 192.168.1.20)`);
      if (Date.now() - lastPair < 3000) throw new HttpError(429, 'one at a time: wait a few seconds');
      lastPair = Date.now();
      const r = await sendOverride({ brainIp: b.brainIp, serverIp, fetch: deps.fetch });
      deps.log?.(`admin: overrideBrainHost/${serverIp} sent to the brain at ${b.brainIp}: ${r.ok ? 'taken' : `not taken (${r.status} ${r.answer})`}`);
      return r;
    },
    // review round 2, item 5: the pairing page saves the brain's address as brain.ip (read at start: a restart applies it)
    'POST /admin/api/brain-ip': (b) => {
      baseOk(b);
      if (typeof b.ip !== 'string') throw new HttpError(400, 'ip: a string, e.g. "192.168.1.30"');
      const ip = b.ip.trim();
      if (!IPV4.test(ip)) throw new HttpError(400, 'the brain\'s address must be an IPv4 address, e.g. 192.168.1.30');
      const bad = brainProblem(ip);
      if (bad) throw new HttpError(400, `${bad}: it must be the hardware brain, not this server`);
      const cur = readConfig(deps.configFile);
      if (!cur.raw) throw new HttpError(409, 'the config does not parse: fix it in the Config page first');
      const next = compactConfig({ ...cur.raw, brain: { ...(cur.raw.brain ?? {}), ip } });
      const problems = checkConfig(next);
      if (problems.length) throw new HttpError(400, 'the config has problems: nothing was saved', { problems });
      const w = writeConfig(deps.configFile, { raw: next, text: null });
      pendingApply = true;
      deps.log?.(`admin: brain.ip saved (${ip}), the old config kept as ${w.backup}`);
      const envSet = !!process.env.NEEO_BRAIN_IP; // round 3, item 5: the environment beats the file when it is not empty
      return { ok: true, ip, backup: w.backup, supervised: !!deps.supervised, apply: deps.supervised ? 'restart' : 'by hand',
        ...(envSet ? { warning: `NEEO_BRAIN_IP is set in the server's environment (${process.env.NEEO_BRAIN_IP}) and wins over brain.ip: change or unset it too` } : {}) };
    },
    'POST /admin/api/wifi-preview': (b) => {
      if (!deps.wifi) throw new HttpError(404, 'not found');
      const r = deps.wifi.preview(String(b.name ?? ''));
      if (!r.ok && !r.network) throw new HttpError(400, r.error);
      return r;
    },
    'POST /admin/api/wifi-move': (b) => {
      if (!deps.wifi) throw new HttpError(404, 'not found');
      if (b.password !== undefined && typeof b.password !== 'string') throw new HttpError(400, 'password: a string');
      const r = deps.wifi.arm({ name: String(b.name ?? ''), password: b.password, confirm: b.confirm });
      if (!r.ok) throw new HttpError(409, r.error);
      return r;
    },
    'POST /admin/api/wifi-cancel': () => {
      if (!deps.wifi) throw new HttpError(404, 'not found');
      const r = deps.wifi.cancel();
      if (!r.ok) throw new HttpError(409, r.error);
      return r;
    },
    'GET /admin/api/logs': (b, url) => {
      const n = Math.max(20, Math.min(1000, Number(url.searchParams.get('lines')) || 300));
      return tailLog(join(deps.brainDir, 'remote.log'), n, secretValues());
    },
    // the setup guide (src/admin/wizard.js): its checks, progress, tests and its one confirmed save
    ...wizardRoutes({ deps, HttpError, baseOk, saveRaw, savedBrainIp })
  };
  { const g = routes['GET /admin/api/wizard']; routes['GET /admin/api/wizard'] = () => ({ ...g(), pendingApply, hash: fileHash() }); }

  async function handle(req, res, url) {
    const p = url.pathname;
    try {
      if (p === '/admin') { res.writeHead(302, { Location: '/admin/' }).end(); return; }
      if (p === '/admin/viewer') { res.writeHead(302, { Location: '/admin/viewer/' }).end(); return; }
      if (req.method === 'GET' && FILES[p]) {
        const [f, type] = FILES[p];
        const buf = await readFile(f.startsWith('/') ? f : join(WWW, f));
        res.writeHead(200, { ...HEADERS, 'Content-Type': type, 'Cache-Control': 'no-cache' }).end(buf);
        return;
      }
      if (req.method === 'GET' && p === '/admin/api/icons') return send(res, 200, icons);
      if (req.method === 'GET' && p === '/admin/api/simicons') return send(res, 200, ICONS); // the Home preview's icon set
      if (req.method === 'GET' && p === '/admin/api/session') return send(res, 200, { enabled: auth.enabled, authed: auth.sessionOk(req.headers.cookie), why: auth.why, how: auth.enabled ? null : HOW_TO_ENABLE });
      if (!p.startsWith('/admin/api/')) return send(res, 404, { error: 'not found' });
      if (!auth.enabled) return send(res, 403, { error: `the admin page is disabled: ${auth.why}`, how: HOW_TO_ENABLE });
      if (req.method === 'POST' && !auth.originOk(req)) return send(res, 403, { error: 'refused: the request did not come from this page (Origin)' });
      if (req.method === 'POST' && p === '/admin/api/login') {
        const ip = ipOf(req);
        if (limiter.blocked(ip)) return send(res, 429, { error: 'too many tries: wait a minute' });
        const b = await readBody(req, 2048);
        if (!auth.tokenOk(b.token)) { limiter.fail(ip); deps.log?.(`admin: wrong token from ${ip}`); return send(res, 401, { error: 'wrong token' }); }
        limiter.clear(ip);
        deps.log?.(`admin: login from ${ip}`);
        return send(res, 200, { ok: true }, { 'Set-Cookie': auth.cookie(auth.issue(), secure(req)) });
      }
      if (req.method === 'POST' && p === '/admin/api/logout') return send(res, 200, { ok: true }, { 'Set-Cookie': auth.cookie(null, secure(req)) });
      if (!auth.sessionOk(req.headers.cookie)) return send(res, 401, { error: 'log in first' });
      if (p.startsWith('/admin/api/viewer/')) {
        if (!deps.viewer) return send(res, 404, { error: 'the viewer is not running in this server' });
        return await deps.viewer.handle(req, res, url, { send, readBody });
      }
      const fn = routes[`${req.method} ${p}`];
      if (!fn) return send(res, req.method === 'GET' || req.method === 'POST' ? 404 : 405, { error: 'not found' });
      const b = req.method === 'POST' ? await readBody(req, p === '/admin/api/config' || p === '/admin/api/check' || p === '/admin/api/preview' || p === '/admin/api/designer/preview' ? 256 * 1024 : p === '/admin/api/wizard/save' ? 64 * 1024 : 8 * 1024) : {};
      return send(res, 200, await fn(b, url));
    } catch (e) {
      if (e instanceof HttpError) return send(res, e.status, { error: e.message, ...(e.extra ?? {}) });
      console.error('[admin]', p, e);
      return send(res, 500, { error: 'the server failed; see its log' });
    }
  }
  return { handle, auth };
}

/** data/brain/reload-now: the remote reloads its interface at its next poll (brain.js). */
export const touchReload = (brainDir) => writeFileSync(join(brainDir, 'reload-now'), '');
