#!/usr/bin/env node
// The README's pictures of the remote's screens (assets/screens/*.png), drawn offline the way the setup page's viewer
// draws them: our gui_xml and each screen's <screenContent> from the viewer's own session (src/viewer/session.js),
// laid out by the viewer's model (admin/viewer/model.js) and painted here in Node instead of on a canvas, with the
// remote's own bitmap fonts when a firmware image is on this machine (data/firmware/<build>/neeo_release.bin, read
// only; the newest build wins).
//
//   node tools/screenshots.mjs                 every picture, into assets/screens/
//   node tools/screenshots.mjs --out /tmp/x    somewhere else
//   node tools/screenshots.mjs --only home     only the pictures whose name starts with one of these words
//
// Nothing real: the house is config.example.yaml (made up) with a few settings switched on below, in a scratch copy
// of src/ with its own data/ (as the tests make them, test/snapshot/scratch.mjs), and the states are the tests' fake
// house (test/snapshot/fake-house.mjs: offline, no processes, a frozen clock) with made-up music, rooms and cameras.
// The covers and camera stills are drawn here. Nothing is fetched and nothing under data/ is written.
import { spawnSync } from 'node:child_process';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = fileURLToPath(import.meta.url);
const REPO = path.resolve(path.dirname(HERE), '..');
const at = (...p) => path.join(REPO, ...p);

// the option words of a remote on patched firmware (the setup page's defaults for a new build)
const WORDS = 'warmup icons shapes jpeg rgb3 native overtext applogos overdisc fwv2 fwinfo adaptive pickup doorbell scenes smartkeys heroart neutral dither volbar upnext predict';

if (!process.env.SNAP_ROOT) await parent();
else await child();

// ── the parent: a scratch tree per run, one child per house state ─────────────────────────────────────────────────
async function parent() {
  const args = process.argv.slice(2);
  const arg = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
  const out = path.resolve(arg('--out') ?? at('assets', 'screens'));
  const only = (arg('--only') ?? '').split(',').filter(Boolean);
  mkdirSync(out, { recursive: true });
  const { scratch } = await import(pathToFileURL(at('test', 'snapshot', 'scratch.mjs')).href);
  const YAML = (await import('yaml')).default;

  // the example house, with the parts that are off there switched on: the docked screen, the weather on Home's banner,
  // the POWER-held menu (the example from the config's own comment)
  const cfg = YAML.parse(readFileSync(at('config.example.yaml'), 'utf8'));
  cfg.remote = { ...cfg.remote, dock_screen: { enabled: true, brightness: 'fixed', level: 40, parts: ['music', 'atv', 'clock', 'weather'], weather: 'weather.home', clock: '24h', date: 'long' } };
  cfg.home = { ...(cfg.home ?? {}), weather: true };
  cfg.power_menu = [
    { label: 'Night', icon: 'power', scene: 'night' },
    { label: 'Bedtime', icon: 'light', steps: [{ do: 'ha', service: 'script.turn_on', entity: 'script.bedtime' }] },
    { label: 'TV off', icon: 'tv', steps: [{ do: 'tv', on: false }] }
  ];
  // a second house with two rooms, for the Rooms screen
  const two = structuredClone(cfg);
  delete two.room;
  two.rooms = [
    { name: 'Lounge', music: { player: 'lounge_speaker' }, lights: cfg.lights },
    { name: 'Kitchen', name_lower: 'kitchen', music: { player: 'kitchen_speaker' }, lights: [{ id: 'light.kitchen_spots', name: 'Spots' }, { id: 'light.kitchen_pendants', name: 'Pendants' }] },
    { name: 'Bedroom', name_lower: 'bedroom', lights: [{ id: 'light.bedroom_lamp', name: 'Lamp' }] }
  ];
  delete two.lights;
  two.home = { ...two.home, rows: ['music', 'lights', 'rooms', 'heating'] };
  // and more zones than the three that get big cards: the Heating list
  two.heating = { zones: [{ id: 'climate.lounge', name: 'Lounge' }, { id: 'climate.kitchen', name: 'Kitchen' }, { id: 'climate.main_bedroom', name: 'Bedroom' }, { id: 'climate.study', name: 'Study' }, { id: 'climate.bathroom', name: 'Bathroom' }] };

  const tmp = mkdtempSync(path.join(tmpdir(), 'neeo-shots-'));
  const files = { one: path.join(tmp, 'one.yaml'), two: path.join(tmp, 'two.yaml') };
  writeFileSync(files.one, YAML.stringify(cfg));
  writeFileSync(files.two, YAML.stringify(two));

  // the newest firmware on this machine, for its fonts (read only, never copied)
  const fwDir = at('data', 'firmware');
  const builds = existsSync(fwDir) ? readdirSync(fwDir).filter((b) => /^v\d+$/.test(b) && existsSync(path.join(fwDir, b, 'neeo_release.bin'))) : [];
  const newest = builds.sort((a, b) => Number(b.slice(1)) - Number(a.slice(1)))[0] ?? null;
  console.log(newest ? `fonts: firmware ${newest} (data/firmware/${newest})` : 'fonts: no firmware image here: stand-in boxes for text (put one in data/firmware/<build>/)');

  // runs: { house, theme, scenario, hour (local, Europe/London), weather }
  const RUNS = [
    { name: 'night', house: 'one', theme: 'night', scenario: 'music', time: '2026-12-20T20:30:00Z' },
    { name: 'quiet', house: 'one', theme: 'night', scenario: 'door', time: '2026-12-20T21:10:00Z', quiet: true },
    { name: 'tv', house: 'one', theme: 'night', scenario: 'tv', time: '2026-12-20T20:45:00Z' },
    { name: 'door', house: 'one', theme: 'night', scenario: 'door', time: '2026-12-20T17:42:00Z' },
    { name: 'day', house: 'one', theme: 'day', scenario: 'music', time: '2026-12-20T11:15:00Z' },
    { name: 'dayquiet', house: 'one', theme: 'day', scenario: 'door', time: '2026-12-20T10:20:00Z', quiet: true },
    { name: 'rooms', house: 'two', theme: 'night', scenario: 'music', time: '2026-12-20T20:30:00Z' }
  ];
  const made = [];
  for (const run of RUNS) {
    const root = scratch({ config: { 'config.yaml': files[run.house] }, options: WORDS, fw: newest ?? 'v21' });
    try {
      if (newest) symlinkSync(fwDir, path.join(root, 'data', 'firmware')); // read only: the fonts
      writeFileSync(path.join(root, 'data', 'brain', 'theme-choice'), `${run.theme}\n`);
      writeFileSync(path.join(root, 'data', 'brain', 'theme-last'), `${run.theme}\n`); // the viewer session's theme
      const env = {
        PATH: process.env.PATH, HOME: root, TZ: 'Europe/London', LANG: 'C.UTF-8', NEEO_THEME: run.theme, NEEO_SKY: run.theme,
        MA_URL: 'http://ma.example', MA_TOKEN: 'screenshots', ATV_BRIDGE_URL: 'http://atv.example',
        SNAP_ROOT: root, SNAP_SCENARIO: run.scenario, SNAP_TIME: String(Date.parse(run.time)),
        SHOT_RUN: JSON.stringify(run), SHOT_OUT: out, SHOT_ONLY: only.join(','), SHOT_MODEL: at('admin', 'viewer', 'model.js')
      };
      const r = spawnSync(process.execPath, [HERE], { env, cwd: root, encoding: 'utf8', timeout: 180_000, maxBuffer: 1 << 26 });
      const line = r.stdout.trim().split('\n').filter((l) => l.startsWith('{')).pop();
      if (!line) { console.error(`${run.name}: no answer\n${r.stderr.slice(-3000)}`); process.exitCode = 1; continue; }
      const res = JSON.parse(line);
      for (const m of res.notes ?? []) console.log(`${run.name}: ${m}`);
      if (!res.ok) { console.error(`${run.name}: ${res.error}`); process.exitCode = 1; }
      for (const f of res.made ?? []) { made.push(f); console.log(`${f.name}.png  ${f.cur}  ${f.bytes} B`); }
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
  rmSync(tmp, { recursive: true, force: true });
  console.log(`${made.length} pictures in ${path.relative(process.cwd(), out) || '.'}`);
}

// ── the child: the fake house, the viewer session, the shots ──────────────────────────────────────────────────────
async function child() {
  const RUN = JSON.parse(process.env.SHOT_RUN), OUT = process.env.SHOT_OUT;
  const ONLY = (process.env.SHOT_ONLY ?? '').split(',').filter(Boolean);
  const notes = [], made = [];
  const done = (o) => { process.stdout.write(`${JSON.stringify({ notes, made, ...o })}\n`); process.exit(0); };
  process.on('uncaughtException', (e) => done({ ok: false, error: `uncaughtException: ${e.stack ?? e.message}` }));
  process.on('unhandledRejection', (e) => done({ ok: false, error: `unhandledRejection: ${e?.stack ?? e}` }));

  // this machine's own address never reaches a picture (About shows the server's address): a made-up one
  const os = createRequire(import.meta.url)('node:os');
  os.networkInterfaces = () => ({ eth0: [{ family: 'IPv4', internal: false, address: '192.168.1.20' }] });
  syncBuiltinESMExports();
  // the fake Music Assistant's pictures are on img.example, which cards.js rightly refuses: here they go through Music
  // Assistant's image proxy instead (made-up paths), so the library, the lists and the queue get covers drawn below
  let WS;
  Object.defineProperty(globalThis, 'WebSocket', {
    configurable: true, get: () => WS,
    set(C) {
      WS = class extends C {
        set onmessage(f) { this.f = f; }
        get onmessage() { return this.f && ((e) => this.f({ data: String(e.data).replaceAll('https://img.example/', 'example-art/') })); }
      };
    }
  });
  const { mod, ha, ctl, cfg, ROOT, T0, RealDate, TRACKS, advance } = await import(pathToFileURL(at('test', 'snapshot', 'fake-house.mjs')).href);
  const sharp = (await import('sharp')).default;
  for (const t of TRACKS) for (const im of t.metadata?.images ?? []) im.path = im.path.replace('https://img.example/', 'example-art/');
  const M = await import(pathToFileURL(process.env.SHOT_MODEL).href);

  // ── made-up pictures: covers and camera stills, drawn here (the fake house's fetch refuses everything) ─────────
  const COVERS = [['#2b5876', '#4e4376'], ['#c06c84', '#355c7d'], ['#f8b195', '#6c5b7b'], ['#43cea2', '#185a9d'], ['#ee9ca7', '#ffdde1'], ['#ff9966', '#ff5e62'], ['#3a6073', '#16222a']];
  const hashOf = (s) => [...String(s)].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7);
  function coverSvg(seed) {
    const [a, b] = COVERS[hashOf(seed) % COVERS.length], k = hashOf(seed + 'x');
    const circles = Array.from({ length: 3 }, (_, i) => `<circle cx="${(k >> (i * 3)) % 400 + 50}" cy="${(k >> (i * 4 + 2)) % 400 + 50}" r="${60 + ((k >> i) % 90)}" fill="#ffffff" opacity="${0.08 + i * 0.05}"/>`).join('');
    return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="512" height="512" fill="url(#g)"/>${circles}<rect x="56" y="400" width="200" height="10" rx="5" fill="#ffffff" opacity="0.5"/><rect x="56" y="424" width="120" height="10" rx="5" fill="#ffffff" opacity="0.3"/></svg>`;
  }
  // a camera still: a made-up front garden by evening light (no real place)
  function stillSvg(seed) {
    const n = hashOf(seed) % 3;
    const sky = [['#2c3e57', '#6b7f99'], ['#33475b', '#8a9bb0'], ['#1f2a38', '#4d5f75']][n];
    return `<svg xmlns="http://www.w3.org/2000/svg" width="896" height="672"><defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${sky[0]}"/><stop offset="1" stop-color="${sky[1]}"/></linearGradient></defs>`
      + `<rect width="896" height="672" fill="url(#s)"/><rect y="430" width="896" height="242" fill="#3d4a3a"/><rect x="${300 + n * 60}" y="440" width="160" height="232" fill="#6e6a63"/>`
      + `<polygon points="${80 + n * 40},430 ${260 + n * 40},300 ${440 + n * 40},430" fill="#4a3f3a"/><rect x="${110 + n * 40}" y="430" width="300" height="150" fill="#8c7f72"/><rect x="${230 + n * 40}" y="480" width="60" height="100" fill="#3a302b"/>`
      + `<rect x="${140 + n * 40}" y="460" width="60" height="50" fill="#e8c77d" opacity="0.8"/><rect x="${320 + n * 40}" y="460" width="60" height="50" fill="#e8c77d" opacity="0.6"/>`
      + `<circle cx="${700 - n * 80}" cy="420" r="70" fill="#2f3d2c"/><circle cx="${760 - n * 80}" cy="440" r="50" fill="#344331"/><rect x="0" y="0" width="896" height="672" fill="#000" opacity="0.08"/></svg>`;
  }
  const png = async (svg) => sharp(Buffer.from(svg)).png().toBuffer();
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (u, o) => {
    const s = String(u);
    let body = null;
    if (/^https?:\/\/ma\.example\//.test(s)) body = await png(coverSvg(/0a1b2c3d/.test(s) ? 'cover-1.' : /cover-\d+\./.exec(decodeURIComponent(s))?.[0] ?? s));
    else if (/camera_proxy|\/api\/camera/.test(s)) body = await png(stillSvg(s));
    else if (/^https?:\/\/atv\.example\//.test(s) && /artwork/.test(s)) body = await png(coverSvg(s));
    if (!body) return realFetch(u, o);
    return new Response(body, { status: 200, headers: { 'Content-Type': 'image/png' } });
  };
  // ha.fetchBuffer (camera stills, a media player's picture) goes through fetch with HA_URL: give it one
  if (typeof ha.fetchBuffer === 'function') {
    const realFB = ha.fetchBuffer.bind(ha);
    ha.fetchBuffer = async (p) => (/camera/.test(String(p)) ? png(stillSvg(p)) : /media_player/.test(String(p)) ? png(coverSvg(p)) : realFB(p));
  }

  // ── the house as this run wants it ─────────────────────────────────────────────────────────────────────────────
  const iso = (ms) => new RealDate(T0 + ms).toISOString();
  const st = (id, state, attributes = {}) => ha.states.set(id, { entity_id: id, state: String(state), attributes, last_changed: iso(-600_000), last_updated: iso(-600_000) });
  st('weather.home', RUN.quiet ? (RUN.theme === 'day' ? 'partlycloudy' : 'rainy') : 'cloudy', { temperature: RUN.theme === 'day' ? 9 : 6, temperature_unit: '°C', friendly_name: 'Home' });
  st('sun.sun', RUN.theme === 'day' ? 'above_horizon' : 'below_horizon');
  if (RUN.quiet) {
    // nothing playing, the TV off, no one at the door: Home's greeting, with the weather on the banner
    ctl.door.popupUntil = 0; ctl.door.ringAt = T0 - 5 * 3600_000;
    if (cfg.DOORBELL.ring) st(cfg.DOORBELL.ring, iso(-5 * 3600_000));
    if (cfg.DOORBELL.person) st(cfg.DOORBELL.person, 'off');
    if (cfg.LIGHT_PAUSE?.timer) st(cfg.LIGHT_PAUSE.timer, 'idle');
    cfg.LIGHTS.forEach((l, i) => st(l.id, i < 2 ? 'on' : 'off', i < 2 ? { brightness: 150 - i * 40, friendly_name: l.name } : { friendly_name: l.name }));
  }
  // Heating: the fake house names its zones "Zone n" (the config's names win where it has them)
  (cfg.HEATING.zones ?? []).forEach((z, i) => { const s = ha.states.get(z.id); if (s) s.attributes.friendly_name = z.name ?? ['Lounge', 'Kitchen', 'Bedroom'][i] ?? `Zone ${i + 1}`; });

  // ── the viewer session, as the setup page's viewer uses it ────────────────────────────────────────────────────
  const brain = await mod('brain.js');
  const { createViewerSession } = await mod('viewer/session.js');
  const { createFontStore } = await mod('viewer/romfs.js');
  const { render } = await mod('cards.js');
  const { decodePic } = await mod('fourzl.js');
  // the brain's own parts our gui_xml keeps (a made-up one, as the viewer's test has it: no real brain's)
  const BRAIN = readFileSync(at('test', 'snapshot', 'viewer.mjs'), 'utf8').match(/const BRAIN = (`[\s\S]*?'<\/doc>');/)?.[1];
  if (!BRAIN) done({ ok: false, error: 'the made-up brain gui_xml was not found in test/snapshot/viewer.mjs' });
  mkdirSync(path.join(ROOT, 'data', 'brain'), { recursive: true });
  writeFileSync(path.join(ROOT, 'data', 'brain', 'last-brain-gui.xml'), (0, eval)(BRAIN));
  const dataDir = pathToFileURL(path.join(ROOT, 'data') + path.sep);
  const v = await createViewerSession({ gui: brain.viewerGui, dataDir, log: () => {} });
  await v.reset();
  const g = M.loadGui(v.gui().xml);
  const fonts = createFontStore(dataDir);
  const FONT = new Map();
  for (const n of g.fonts) { const f = fonts.font(n); FONT.set(n, f?.font ? { ...f.font, bits: Buffer.from(f.font.bits, 'base64') } : null); }
  const missing = g.fonts.filter((n) => !FONT.get(n));
  if (missing.length) notes.push(`fonts not in the firmware image: ${missing.join(', ')}`);

  // ── the page's part: callbacks, keys, the poll ────────────────────────────────────────────────────────────────
  const V = { screen: null, areas: new Map(), vars: { ...M.TR2_VARS }, popup: null, history: [] };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  function run(cb) {
    for (const { fn, args } of M.callbacks(cb)) {
      if (fn === 'ChangeScreen') change(String(args[0]), args[1]);
      else if (fn === 'TriggerAction') v.action(String(args[0]), false);
      else if (fn === 'ShowPopup' && g.popups.has(args[0])) V.popup = args[0];
      else if (fn === 'HidePopup') V.popup = null;
      else if (fn === 'PreviousScreen') { const p = V.history.pop(); if (p) change(p, -1, true); }
    }
  }
  function change(id, dir = 1, back = false) {
    if (V.popup) return;
    const to = g.screens.get(id);
    if (!to) throw new Error(`no screen ${id}`);
    const from = g.screens.get(V.screen);
    if (from?.a.onUnload) run(from.a.onUnload);
    if (!back && V.screen && V.screen !== id) V.history.push(V.screen);
    V.screen = id;
    if (to.a.onLoad) run(to.a.onLoad);
  }
  async function poll(n = 3) {
    for (let i = 0; i < n; i++) {
      const r = v.poll();
      for (const [id, x] of M.contentAreas(r.content)) V.areas.set(id, x);
      Object.assign(V.vars, r.els);
      for (const cb of r.push) run(cb);
      await sleep(120);
    }
  }
  function key(id, { long = false } = {}) {
    const k = M.screenKeys(g.screens.get(V.screen))[id] ?? {};
    if (long) { if (k.onLongPress) run(k.onLongPress); return; }
    if (k.onPress) run(k.onPress);
    if (k.onRelease) run(k.onRelease);
  }
  // a press a moment after the screen opened (ui.js ignores the press that opened a screen: the clock is frozen here)
  const press = async (cb) => { advance(1500); run(cb); await poll(); await sleep(400); await poll(1); };
  const go = async (id) => { V.popup = null; change(id); await poll(); };
  // a screen's id by its name (ours are z<name>, or z<name>-<focus>)
  const idOf = (name) => (g.screens.has(`z${name}`) ? `z${name}` : [...g.screens.keys()].find((s) => s.startsWith(`z${name}-`)));

  // ── pictures: the cards the screen names, rendered as the viewer's API renders them ────────────────────────────
  const PICS = new Map(); // url -> { w, h, data } | null
  async function pictures(ops) {
    for (let round = 0; round < 6; round++) {
      const want = new Set();
      const f = M.frame(g, { screen: V.screen, areas: V.areas, vars: V.vars, popup: V.popup, now: new Date(), image: (u) => { want.add(u); return PICS.get(u) ?? null; }, rows: (n) => FONT.get(n)?.h });
      const todo = [...want].filter((u) => !PICS.get(u));
      if (!todo.length) return f;
      for (const u of todo) {
        const m = /^neeo\/c\/([0-9a-f]{16})$/.exec(u);
        if (!m) { PICS.set(u, null); continue; }
        const outp = await render(m[1]).catch(() => null);
        if (!outp) continue;
        const d = await decodePic(outp.z);
        PICS.set(u, { w: d.w, h: d.h, data: d.data });
      }
      await sleep(400);
      await poll(1);
    }
    return M.frame(g, { screen: V.screen, areas: V.areas, vars: V.vars, popup: V.popup, now: new Date(), image: (u) => PICS.get(u) ?? null, rows: (n) => FONT.get(n)?.h });
  }

  async function shot(name, setup) {
    if (ONLY.length && !ONLY.some((w) => name.startsWith(w))) return;
    try {
      await setup();
      await poll(2);
      const f = await pictures();
      const px = paint(f.ops, FONT, PICS, M.layoutText);
      const buf = await sharp(px, { raw: { width: 480, height: 800, channels: 4 } }).removeAlpha().png({ palette: true, quality: 90, effort: 10, colours: 256, dither: 0.6 }).toBuffer();
      writeFileSync(path.join(OUT, `${name}.png`), buf);
      made.push({ name, cur: `${v.poll().cur}${V.popup ? ` + ${V.popup}` : ''}`, bytes: buf.length });
    } catch (e) { notes.push(`${name}: not drawn: ${e.message}`); }
  }

  // ── the shots of each run ──────────────────────────────────────────────────────────────────────────────────────
  const S = (name) => `${name}-${RUN.theme}`;
  if (RUN.name === 'night' || RUN.name === 'day') {
    await shot(S('home'), () => go('zhome'));
    await shot(S('now-playing'), () => go(idOf('np')));
    await shot(S('lights'), () => go(idOf('lights')));
    if (RUN.name === 'night') {
      await shot(S('library'), () => go(idOf('lib')));
      await shot(S('heating'), () => go(idOf('heat')));
      await shot(S('queue'), () => go(idOf('queue')));
      await shot(S('speakers'), () => go(idOf('rooms')));
      await shot(S('list-albums'), async () => { await go(idOf('lib')); await press("TriggerAction('zzlib.ok.3');ChangeScreen('zlist',1)"); });
      await shot(S('album'), async () => { await go(idOf('lib')); await press("TriggerAction('zzlib.ok.3');ChangeScreen('zlist',1)"); await press("TriggerAction('zzl.ok.0');ChangeScreen('zitem',1)"); });
      await shot(S('search'), () => go(idOf('search')));
      await shot(S('search-typed'), async () => { await go(idOf('search')); for (const d of ['6', '4', '7']) { v.action(`zzs.k.${d}`, false); await poll(1); } });
      await shot(S('cameras'), () => go(idOf('cams')));
      await shot(S('camera'), () => go(idOf('cam')));
      await shot(S('settings'), () => go(idOf('settings')));
      await shot(S('about'), () => go('systeminfo'));
      await shot(S('power-menu'), async () => { await go('zhome'); key('POWER', { long: true }); await poll(); if (!V.popup && g.popups.has('zNight')) V.popup = 'zNight'; });
      await shot(S('docked'), () => go(idOf('dock')));
    }
  }
  if (RUN.name === 'quiet' || RUN.name === 'dayquiet') await shot(`home-weather-${RUN.theme}`, () => go('zhome'));
  if (RUN.name === 'quiet') await shot('docked-clock-night', () => go(idOf('dock')));
  if (RUN.name === 'tv') {
    await shot('apple-tv-night', () => go(idOf('atv')));
    await shot('apps-night', () => go(idOf('apps')));
    await shot('home-tv-night', () => go('zhome'));
  }
  if (RUN.name === 'door') {
    await shot('doorbell-night', () => go(idOf('door') ?? '9001'));
    await shot('home-door-night', () => go('zhome'));
  }
  if (RUN.name === 'rooms') {
    await shot('rooms-night', () => go(idOf('house')));
    await shot('heating-list-night', () => go(idOf('heat')));
  }
  done({ ok: true, screens: [...g.screens.keys()].filter((s) => /^z/.test(s)).length });
}

// ── a small painter: model.js's operations on 480 x 800 RGBA, as admin/viewer/paint.js draws them on a canvas ──────
function parseColour(c) {
  const s = String(c ?? '').trim();
  let m = /^rgba?\(([^)]*)\)$/.exec(s);
  if (m) { const p = m[1].split(',').map(Number); return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1]; }
  m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(s);
  if (m) { const h = m[1].length === 3 ? [...m[1]].map((x) => x + x).join('') : m[1]; return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)).concat(1); }
  return [255, 255, 255, 1];
}
function paint(ops, FONT, PICS, layoutText) {
  const W = 480, H = 800, px = new Uint8ClampedArray(W * H * 4);
  for (let i = 3; i < px.length; i += 4) px[i] = 255;
  const clips = [];
  let clip = { x0: 0, y0: 0, x1: W, y1: H };
  const push = (x, y, w, h) => { clips.push(clip); clip = { x0: Math.max(clip.x0, x), y0: Math.max(clip.y0, y), x1: Math.min(clip.x1, x + w), y1: Math.min(clip.y1, y + h) }; };
  const pop = () => { if (clips.length) clip = clips.pop(); };
  function blend(x, y, [r, g, b], a) {
    if (a <= 0 || x < clip.x0 || y < clip.y0 || x >= clip.x1 || y >= clip.y1) return;
    const i = (y * W + x) * 4;
    px[i] = px[i] * (1 - a) + r * a; px[i + 1] = px[i + 1] * (1 - a) + g * a; px[i + 2] = px[i + 2] * (1 - a) + b * a;
  }
  // coverage of a pixel centre by a rounded rectangle
  function rr(cx, cy, x, y, w, h, r) {
    if (cx < x || cy < y || cx > x + w || cy > y + h) return 0;
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    const dx = cx < x + r ? x + r - cx : cx > x + w - r ? cx - (x + w - r) : 0;
    const dy = cy < y + r ? y + r - cy : cy > y + h - r ? cy - (y + h - r) : 0;
    if (!dx || !dy) return 1;
    return Math.max(0, Math.min(1, r - Math.hypot(dx, dy) + 0.5));
  }
  function fill(o, outline = false) {
    const col = parseColour(o.c), r = o.r ?? 0;
    const x0 = Math.max(Math.floor(o.x), clip.x0), y0 = Math.max(Math.floor(o.y), clip.y0), x1 = Math.min(Math.ceil(o.x + o.w), clip.x1), y1 = Math.min(Math.ceil(o.y + o.h), clip.y1);
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      let cov = r ? rr(x + 0.5, y + 0.5, o.x, o.y, o.w, o.h, r) : 1;
      if (outline) cov = Math.max(0, cov - rr(x + 0.5, y + 0.5, o.x + 1, o.y + 1, o.w - 2, o.h - 2, Math.max(0, r - 1)));
      if (cov > 0) blend(x, y, col, col[3] * cov);
    }
  }
  function bitmap(font, cp, col, dx, dy) {
    const gl = font.glyphs[cp];
    if (!gl) return;
    const [w, off] = gl;
    for (let r = 0; r < font.h; r++) for (let q = 0; q < w; q++) { const a = font.bits[off + r * w + q]; if (a) blend(dx + q, dy + r, col, (a / 255) * col[3]); }
  }
  for (const o of ops) {
    switch (o.k) {
      case 'grad': {
        const a = parseColour(o.top), b = parseColour(o.bottom);
        for (let y = Math.max(o.y, clip.y0); y < Math.min(o.y + o.h, clip.y1); y++) {
          const t = (y + 0.5 - o.y) / o.h, c = [0, 1, 2].map((i) => a[i] + (b[i] - a[i]) * t);
          for (let x = Math.max(o.x, clip.x0); x < Math.min(o.x + o.w, clip.x1); x++) blend(x, y, c, 1);
        }
        break;
      }
      case 'fill': fill(o); break;
      case 'stroke': fill(o, true); break;
      case 'clip': push(o.x, o.y, o.w, o.h); break;
      case 'unclip': pop(); break;
      case 'img': {
        const im = PICS.get(o.url);
        if (!im) break;
        push(o.clip.x, o.clip.y, o.clip.w, o.clip.h);
        for (let y = 0; y < o.h; y++) for (let x = 0; x < o.w; x++) {
          const sx = Math.floor((x * im.w) / o.w), sy = Math.floor((y * im.h) / o.h), i = (sy * im.w + sx) * 4;
          blend(o.x + x, o.y + y, [im.data[i], im.data[i + 1], im.data[i + 2]], im.data[i + 3] / 255);
        }
        pop();
        break;
      }
      case 'text': {
        const f = FONT.get(o.font);
        if (!f) break;
        const lay = layoutText(f, o.s), col = parseColour(o.c);
        const x0 = o.align === 'Center' ? o.x + Math.round((o.w - lay.w) / 2) : o.align === 'Right' ? o.x + o.w - lay.w : o.x;
        const y0 = o.y + Math.round((o.h - f.h) / 2);
        push(o.x, o.y, o.w, o.h);
        for (const gl of lay.glyphs) bitmap(f, gl.cp, col, x0 + gl.x, y0);
        pop();
        break;
      }
      case 'glyph': {
        const f = FONT.get(o.font), gl = f?.glyphs[o.cp], col = parseColour(o.c);
        if (gl) { bitmap(f, o.cp, col, o.x + Math.round((o.w - gl[0]) / 2), o.y + Math.round((o.h - f.h) / 2)); break; }
        const s = Math.min(o.w, o.h, 28);
        fill({ x: o.x + (o.w - s) / 2, y: o.y + (o.h - s) / 2, w: s, h: s, c: o.c, r: 0 }, true);
        break;
      }
      case 'battery': {
        const c = 'rgba(255,255,255,0.8)';
        fill({ x: o.x, y: o.y, w: 37, h: 16, c, r: 0 }, true);
        fill({ x: o.x + 37, y: o.y + 5, w: 3, h: 6, c }); fill({ x: o.x + 3, y: o.y + 3, w: 26, h: 10, c });
        break;
      }
      case 'wifi': for (let i = 0; i < 4; i++) fill({ x: o.x + i * 7, y: o.y + 14 - i * 4, w: 5, h: 4 + i * 4, c: 'rgba(255,255,255,0.8)' }); break;
      default: break;
    }
  }
  return Buffer.from(px.buffer);
}
