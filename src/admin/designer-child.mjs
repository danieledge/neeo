// The designer's live preview of an unsaved config (docs/DESIGNER.md), in a child process of its own: it runs in a
// scratch copy of src/ (src/admin/designer-preview.js makes it) with its own data/, so nothing the server reads or
// writes is touched, and with a clean environment (no tokens). Offline: fetch and WebSocket throw, child processes too.
// Dry run: ui.js's dry hook collects every controller action, explain.js says it in words; nothing reaches a device.
//
// Builds our gui_xml from this config (ui.js uiGuiXml) inside a small shell of the parts the remote's brain gives (keys,
// status bar, page colours, fonts), Home's content and values as the remote would get them, Home's pictures (PNG data
// URLs), and for every action id on Home's screens and keys what a press would do. Prints one JSON line.
//   DESIGNER_STATES  a JSON file of Home Assistant states (ids, states and safe attributes) to show, or none
//   DESIGNER_SCREEN  the screen to show (home, dock, cams, np, lib, door; default home)
// the answer is large: exit only once it is written (a pipe is asynchronous)
const out = (o) => process.stdout.write(`\n${JSON.stringify(o)}\n`, () => process.exit(0));
globalThis.fetch = async () => { throw new Error('no network in the preview'); };
globalThis.WebSocket = class { constructor() { throw new Error('no network in the preview'); } };
const { createRequire, syncBuiltinESMExports } = await import('node:module');
const cp = createRequire(import.meta.url)('node:child_process');
for (const f of ['execFile', 'exec', 'spawn', 'execFileSync', 'execSync', 'spawnSync']) cp[f] = () => { throw new Error('no processes in the preview'); };
syncBuiltinESMExports();
const { readFileSync } = await import('node:fs');

try {
  const { ha } = await import('../ha.js');
  try {
    for (const s of JSON.parse(readFileSync(process.env.DESIGNER_STATES, 'utf8'))) ha.states.set(s.entity_id, s);
    ha.connected = ha.states.size > 0;
  } catch { /* no states: Home as with Home Assistant away */ }
  const ui = await import('../ui.js');
  const { explain } = await import('../viewer/explain.js');
  const { fwFontStyles } = await import('../fwfont.js');
  const { render } = await import('../cards.js');
  const { decodePic } = await import('../fourzl.js');
  const sharp = (await import('sharp')).default;
  const words = [];
  ui.setDryHook((a) => words.push(a));
  const ours = ui.uiGuiXml({ keepTheme: true });
  const t = ui.uiTheme(), argb = (h) => `#FF${String(h).replace('#', '').slice(0, 6).toUpperCase()}`;
  const nat = ui.nativeFonts();
  const shell = '<keypadMapping><key id="POWER" longPressDelay="2000"/><key id="VOLUP" longPressDelay="400" repeat="80"/><key id="VOLDOWN" longPressDelay="400" repeat="80"/><key id="CHUP" repeat="80"/><key id="CHDOWN" repeat="80"/><key id="UP" repeat="80"/><key id="DOWN" repeat="80"/><key id="LEFT" repeat="80"/><key id="RIGHT" repeat="80"/></keypadMapping>'
    + `<header height="30" backgroundColor="${argb(t.gradTop)}"><guiClock x="10" y="0" height="30" width="80" font="small" foregroundColor="#FFFFFFFF"/><image id="batteryicon" x="420" y="7"/></header>`
    + `<guiConfig startScreenId="zhome" backgroundGradientColorTop="${argb(t.gradTop)}" backgroundGradientColorBottom="${argb(t.gradBottom)}" dotYPos="780"/>`
    + `<font-styles><font-style name="small" file="small.font"/><font-style name="normal" file="normal.font"/><font-style name="normallight" file="normallight.font"/><font-style name="large" file="large.font"/><font-style name="largelight" file="largelight.font"/><font-style name="symbol" file="symbol.font"/><font-style name="smallsymbol" file="smallsymbol.font"/>${nat.length ? fwFontStyles(nat) : ''}</font-styles>`
    + (ui.uiPopups() ?? '');
  const gui = `<doc>${shell}\n${ours}</doc>`;
  ui.uiReset('designer');
  const full = ui.uiGuidata();
  const want = /^[a-z]{2,8}$/.test(process.env.DESIGNER_SCREEN ?? '') ? process.env.DESIGNER_SCREEN : 'home';
  const screen = ui.screenNames().includes(want) ? want : 'home';
  const content = ui.uiGuidata({ peek: screen });
  const els = {};
  const unesc = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  for (const m of full.matchAll(/<element key="([^"]+)"(?: type="[^"]*")?>([^<]*)<\/element>/g)) els[m[1].replace(/^kp\./, '')] = unesc(m[2]);
  // Home's pictures, as the page draws them
  const pics = {};
  for (const h of [...new Set([...`${content}${Object.values(els).join(' ')}`.matchAll(/neeo\/c\/([0-9a-f]{16})/g)].map((m) => m[1]))].slice(0, 30)) {
    try {
      const r = await render(h);
      if (!r) continue;
      const d = await decodePic(r.z);
      pics[h] = `data:image/png;base64,${(await sharp(d.data, { raw: { width: d.w, height: d.h, channels: 4 } }).png().toBuffer()).toString('base64')}`;
    } catch { /* its placeholder */ }
  }
  // every action id of Home's screens and keys: what a press would do (in a dry run; moves of the room or the brain
  // switches are said, not done)
  const homeXml = [...gui.matchAll(new RegExp(`<screen type="Custom" id="z${screen}(?:-\\d+)?"[\\s\\S]*?<\\/screen>`, 'g'))].map((m) => m[0]).join('') + content + (ui.uiPopups() ?? ''); // + the popups (POWER held's buttons)
  const ids = [...new Set([...homeXml.matchAll(/TriggerAction\((?:'|&#39;)(zz[a-z0-9.]+)(?:'|&#39;)\)/gi)].map((m) => m[1]))];
  const acts = {};
  for (const id of ids) {
    if (/^zz(on|poke|bk|bl|leave)\b/.test(id)) { acts[id] = []; continue; }
    if (/^zz(fw|rm)\./.test(id)) { acts[id] = ['changes the remote itself (a switch or the room): not run in the preview']; continue; }
    words.length = 0;
    try { ui.uiAction(id); } catch (e) { acts[id] = [`fails: ${e.message}`]; continue; }
    acts[id] = words.flatMap((a) => explain(a));
  }
  out({ ok: true, gui, content, els, pics, acts, theme: t.name, screen, screens: ui.screenNames() });
} catch (e) {
  out({ ok: false, errors: e.problems ?? [String(e.message).split('\n')[0]] });
}
