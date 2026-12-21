// Snapshot renderer (child process of test/snapshot.test.mjs). Never run it on the real tree: the test copies src/ into
// a scratch folder with its own data/ (config, ui-options, a fake img-key) and runs this there, so nothing the dev
// server reads or writes is touched. The fake house (offline, dry-run, frozen clock) is test/snapshot/fake-house.mjs.
//
// Writes into SNAP_OUT: gui.xml (gui_xml screens, popups, fonts, layout number), screens/<name>.xml (each screen's
// guidata content, peeked) and sim/<id>.json (the simulator's screens). Prints a JSON summary on stdout.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const OUT = process.env.SNAP_OUT, SCENARIO = process.env.SNAP_SCENARIO ?? 'tv';
if (!process.env.SNAP_ROOT || !OUT) { console.error('SNAP_ROOT and SNAP_OUT must be set'); process.exit(2); }
const { violations, ui, screens, cfg } = await import('./fake-house.mjs');
const { HAS, CAMERAS, LIGHTS } = cfg;

// ── render ───────────────────────────────────────────────────────────
const pretty = (xml) => xml.replace(/></g, '>\n<');
const write = (rel, s) => { const f = path.join(OUT, rel); mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, s); };
const gui = ui.uiGuiXml();
const pop = ui.uiPopups();
write('gui.xml', `<!-- layout ${ui.GUI_LAYOUT} fonts ${ui.nativeFonts().join(',')} -->\n${pretty(gui)}\n<!-- popups -->\n${pretty(pop)}\n`);
const names = ui.screenNames().filter((n) => n !== 'fw'); // the Firmware screen pings the remote: never here
// (Phase 3: only the simulator's screens of parts the house has)
const SIM = ['home', HAS.music && 'music', HAS.ma && 'lib', HAS.ma && 'list/recent/0', HAS.ma && 'list/albums/0', HAS.ma && 'queue/0', HAS.ma && 'rooms/0', HAS.tv && 'atv', HAS.appleTv && 'apps/0', LIGHTS.length && 'lights/0', HAS.cameras && 'cams', CAMERAS[0] ? `cam/${CAMERAS[0].id}` : null].filter(Boolean);
const pass = async () => {
  const out = {};
  for (const n of names) out[n] = ui.uiGuidata({ peek: n });
  const sim = {};
  for (const id of SIM) sim[id] = await screens.build(id).catch((e) => ({ error: e.message }));
  if (HAS.doorbell) sim['popup/doorbell'] = screens.popup('doorbell');
  return { out, sim };
};
await pass(); // starts the background loads (library lists, items)
await new Promise((r) => setTimeout(r, 600));
await pass();
await new Promise((r) => setTimeout(r, 300));
const { out, sim } = await pass();
for (const [n, x] of Object.entries(out)) write(`screens/${n}.xml`, pretty(x) + '\n');
// the search screen with keys typed (4 8 3, "gue…"): only its variables may differ from the empty screen's layout
if (out.search) {
  for (const d of '483') ui.uiAction(`zzs.k.${d}`);
  const typed = ui.uiGuidata({ peek: 'search' });
  const shape = (x) => x.replace(/<element [^>]*>[^<]*<\/element>/g, '').replace(/ (image|text|value|placeholderText)="[^"]*"/g, '');
  if (shape(typed) !== shape(out.search)) violations.push('search: a key changed the layout');
  write('screens/search-typed.xml', pretty(typed) + '\n');
}
for (const [id, s] of Object.entries(sim)) write(`sim/${id.replace(/\//g, '_')}.json`, JSON.stringify(s, null, 1) + '\n');
console.log(JSON.stringify({ scenario: SCENARIO, screens: names.length, sim: Object.keys(sim).length, violations }));
process.exit(violations.length ? 3 : 0);
