// The viewer's harness (child process of test/viewer.test.mjs): the viewer session (src/viewer/session.js) on a
// scratch copy of src/ in the fake house, offline. Never run it on the real tree.
// env: SNAP_ROOT and the fake house's variables, VIEWER_CASE = render | dry, VIEWER_MODEL = admin/viewer/model.js.
// Prints one JSON line.
import { mkdirSync, writeFileSync, readdirSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const { mod, ui, ha, ctl, cfg, ROOT, violations, advance } = await import('./fake-house.mjs');
const out = (o) => { process.stdout.write(`${JSON.stringify(o)}\n`); process.exit(0); };
process.on('uncaughtException', (e) => out({ ok: false, crashed: `uncaughtException: ${e.stack ?? e.message}` }));
process.on('unhandledRejection', (e) => out({ ok: false, crashed: `unhandledRejection: ${e?.stack ?? e}` }));

// a made-up brain gui_xml: only the parts our gui_xml keeps from it (brain.js buildOursGui), none of a real brain's
const BRAIN = `<doc><keypadMapping><key id="POWER" longPressDelay="2000"/><key id="VOLUP" longPressDelay="400" repeat="80"/><key id="VOLDOWN" longPressDelay="400" repeat="80"/><key id="CHUP" repeat="80"/><key id="CHDOWN" repeat="80"/><key id="UP" repeat="80"/><key id="DOWN" repeat="80"/></keypadMapping>`
  + '<header height="30" backgroundColor="#FF000000"><guiClock x="10" y="0" height="30" width="80" font="small" foregroundColor="#FFFFFFFF"/><image id="batteryicon" x="420" y="7"/></header>'
  + '<guiConfig startScreenId="1234567890" backgroundGradientColorTop="#FF1D1D1D" backgroundGradientColorBottom="#FF000000" dotYPos="780" dotColor="#FF555555" dotActiveColor="#FFFFFFFF"/>'
  + '<appConfig powerSaveTimeout="60"/>'
  + '<font-styles><font-style name="small" file="small.font"/><font-style name="normal" file="normal.font"/><font-style name="symbol" file="symbol.font"/><font-style name="smallsymbol" file="smallsymbol.font"/><font-style name="largelight" file="largelight.font"/></font-styles>'
  + `<popupStyle id="PowerOffConfirm" x="40" y="250" width="400" height="300" backgroundColor="#FF222222"><button x="20" y="200" width="160" height="60" text="CANCEL" font="normal" onClick="HidePopup()"/><button x="220" y="200" width="160" height="60" text="OFF" font="normal" onClick="PowerOff(1)"/></popupStyle>`
  + '<popupStyle id="charging_screen" x="0" y="0" width="480" height="800" backgroundColor="#FF000000"></popupStyle>'
  + '<screen type="Custom" id="loading"><textView x="0" y="60" width="480" height="40" font="normal" text="LOADING"/></screen>'
  + `<screen type="Custom" id="0"><header height="70"><button x="380" y="0" height="70" width="100" onClick="ChangeScreen('settings',1)" icoFont="smallsymbol" icoChar="#e06d" icoColor="#FFFFFFFF"/></header><textView font="largelight" alignment="Center" x="0" y="300" width="480" height="40" textColor="#FFFFFFFF" text="Welcome"/></screen>`
  + `<screen type="Custom" id="settings"><header height="70"/><button x="20" y="300" width="50" height="40" onClick="ChangeScreen('0',-1)" frameColor="#00000000" icoFont="smallsymbol" icoChar="#e034" icoColor="#FFFFFFFF"/><button y="480" x="335" width="140" height="100" onClick="ChangeScreen('systeminfo',1)" frameColor="#00000000" font="normal" text="ABOUT" textColor="#FFFFFFFF" icoFont="symbol" icoChar="#e014" icoColor="#FFFFFFFF"/></screen>`
  + `<screen type="Custom" id="systeminfo"><key id='BACK' onPress="ChangeScreen('settings', -1)"/><header height="70"/><textView x="0" y="110" height="40" width="240" font="normal" text="WIFI REGION: "/><textView x="240" y="110" height="40" width="240" font="normal" text="EU"/></screen>`
  + '</doc>';
mkdirSync(path.join(ROOT, 'data', 'brain'), { recursive: true });
writeFileSync(path.join(ROOT, 'data', 'brain', 'last-brain-gui.xml'), BRAIN);

const M = await import(pathToFileURL(process.env.VIEWER_MODEL).href);
const brain = await mod('brain.js');
const { createViewerSession } = await mod('viewer/session.js');

// every write to the house, whoever makes it
const houseCalls = [];
const realCall = ha.call.bind(ha);
ha.call = (...a) => { houseCalls.push(`ha.call ${a.slice(0, 2).join('.')}`); return realCall(...a).catch(() => {}); };
const realFetch = globalThis.fetch;
const fetched = [];
globalThis.fetch = (u, o) => { fetched.push(`${o?.method ?? 'GET'} ${String(u).split('?')[0]}`); return realFetch(u, o); };

const v = await createViewerSession({ gui: brain.viewerGui, dataDir: pathToFileURL(path.join(ROOT, 'data') + path.sep), log: () => {} });
const g = M.loadGui(v.gui().xml);
await v.reset();

/** The page's part: a ChangeScreen runs the new screen's onLoad; each TriggerAction goes to the session. */
const sent = [];
async function go(id) {
  const s = g.screens.get(id);
  if (!s) throw new Error(`no screen ${id}`);
  for (const cb of M.callbacks(s.a.onLoad)) if (cb.fn === 'TriggerAction') sent.push(v.action(cb.args[0], false));
  await new Promise((r) => setTimeout(r, 20));
  return s;
}
const areasOf = (r) => M.contentAreas(r.content);
function drawn(id, r) {
  const f = M.frame(g, { screen: id, areas: areasOf(r), vars: { ...M.TR2_VARS, ...r.els }, image: () => ({ w: 10, h: 10 }), now: new Date() });
  return {
    texts: f.ops.filter((o) => o.k === 'text').map((o) => o.s),
    imgs: f.ops.filter((o) => o.k === 'img').length,
    glyphs: f.ops.filter((o) => o.k === 'glyph').length,
    bars: f.ops.filter((o) => o.k === 'fill' && o.bar).length,
    hits: f.hits.length,
    skips: f.ops.filter((o) => o.k === 'skip').length,
    inBounds: f.ops.every((o) => o.x == null || (o.x >= -1 && o.x <= 481 && o.y >= -1 && o.y <= 801))
  };
}
const CASE = process.env.VIEWER_CASE;

if (CASE === 'render') {
  const shots = {};
  const want = ['zhome', ...['zlights', 'znp', 'zscenes', 'zatv'].filter((id) => g.screens.has(id))];
  for (const id of want) { await go(id); const r = v.poll(); shots[id] = { cur: r.cur, content: r.content.length, ...drawn(id, r) }; }
  // the brain's About, as ours rewrites it
  await go('systeminfo');
  shots.systeminfo = drawn('systeminfo', { content: '', els: {} });
  // a picture of Home, through the viewer's API, decoded to PNG as the page gets it
  const { createViewerApi } = await mod('viewer/api.js');
  const api = createViewerApi({ session: () => v, dataDir: pathToFileURL(path.join(ROOT, 'data') + path.sep) });
  const ask = (p) => new Promise((resolve) => {
    const res = { writeHead(status, h) { this.status = status; this.h = h; return this; }, end(b) { resolve({ status: this.status, type: this.h?.['Content-Type'], png: Buffer.isBuffer(b) && b.subarray(1, 4).toString() === 'PNG', size: b?.length }); } };
    const send = (r, status, body) => r.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    api.handle({ method: 'GET' }, res, new URL(`http://x/admin/api/viewer/${p}`), { send, readBody: async () => ({}) });
  });
  await go('zhome');
  const hash = /neeo\/c\/([0-9a-f]{16})/.exec(v.poll().content + v.gui().xml)?.[1];
  const pic = hash ? await ask(`pic/${hash}`) : null;
  const nopic = await ask('pic/0000000000000000');
  const font = await ask('font/normal');
  const screens = [...g.screens.keys()];
  out({ ok: true, pic, nopic, font, start: g.start, statusBar: g.statusBar, fonts: g.fonts, screens: screens.length, ours: screens.filter((s) => /^z/.test(s)).length, shots, houseCalls, violations });
}

if (CASE === 'dry') {
  const realBefore = { cur: ui.uiCurrent(), stack: ui.uiStack().join('>'), door: ctl.door.popupUntil, room: cfg.ROOM_INDEX };
  const brainDir = path.join(ROOT, 'data', 'brain');
  const files = () => Object.fromEntries(readdirSync(brainDir).filter((f) => f !== 'last-brain-gui.xml' && f !== 'log.txt' && !f.endsWith('.log')).map((f) => [f, readFileSync(path.join(brainDir, f), 'utf8')]));
  const filesBefore = files();
  // every action id our gui_xml can send, and a few the server refuses in dry run
  const ids = new Set(['zzpwlong', 'zzfw.radio', 'zzfw.dock', 'zzrm.ok.0', 'zzrm.ok.1', 'zzh.chu', 'zzh.chd', 'zzpower']);
  const xml = v.gui().xml;
  for (const m of xml.matchAll(/TriggerAction\(&#39;(zz[a-z0-9.]+)&#39;\)|TriggerAction\('(zz[a-z0-9.]+)'\)/gi)) ids.add(m[1] ?? m[2]);
  const results = [];
  for (const id of ids) {
    const r = v.action(id, false);
    results.push(r);
    v.poll();
    advance(700);
    await new Promise((res) => setTimeout(res, 2));
  }
  await new Promise((res) => setTimeout(res, 200)); // anything a deferred send would do
  v.poll();
  const realAfter = { cur: ui.uiCurrent(), stack: ui.uiStack().join('>'), door: ctl.door.popupUntil, room: cfg.ROOM_INDEX };
  const filesAfter = files();
  // (card-specs.json is cards.js's cache of how to draw a picture, saved 3 s after a new one: under load the run is
  // longer than that; it is not the remote's state)
  const changed = Object.keys({ ...filesBefore, ...filesAfter }).filter((f) => filesBefore[f] !== filesAfter[f] && f !== 'card-specs.json');
  out({
    ok: true, tried: ids.size, described: results.reduce((n, r) => n + r.sent.length, 0), refused: results.filter((r) => r.refused).map((r) => r.id),
    errors: results.filter((r) => r.error).map((r) => `${r.id}: ${r.error}`), liveFlags: results.filter((r) => r.live).length,
    sample: results.flatMap((r) => r.sent.map((s) => `${r.id} -> ${s.explain.join(' / ')}`)).slice(0, 8),
    houseCalls, writes: fetched.filter((f) => !f.startsWith('GET ')), violations, realBefore, realAfter, changed, viewerCur: v.ui.uiCurrent()
  });
}
out({ ok: false, error: `unknown case ${CASE}` });
