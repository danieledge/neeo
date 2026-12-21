// Checks for the speed work of 21 Dec (child process of test/perf.test.mjs), in the fake house of fake-house.mjs:
// offline, dry-run, frozen clock that the checks move on themselves. Prints one JSON line: { results, violations }.
// PERF_CHECKS names the checks to run (comma-separated).
import { createRequire, syncBuiltinESMExports } from 'node:module';
// file reads are counted (7: the settings cache): patched before the code under test is loaded
const fs = createRequire(import.meta.url)('node:fs');
const reads = new Map(), realRead = fs.readFileSync;
fs.readFileSync = function (f, ...a) { const k = String(f?.href ?? f).split('/').pop(); reads.set(k, (reads.get(k) ?? 0) + 1); return realRead.call(this, f, ...a); };
syncBuiltinESMExports();
const H = await import('./fake-house.mjs');
const { ui, violations, advance } = H;

const results = {};
const checks = {
  // 3: the Firmware screen's ping runs only while the remote shows that screen (uiWarm builds every screen)
  fwping() {
    const before = violations.length;
    ui.uiAction('zzon.home.0');
    ui.uiWarm(); ui.uiGuidata();
    const warm = violations.length - before;
    ui.uiAction('zzon.fw.0');
    ui.uiGuidata();
    return { pingsWhileOnHome: warm, pingsOnFw: violations.length - before - warm };
  },
  // 7: ui-options is read at most once a second, and a word written to it counts within a second or so
  async optcache() {
    ui.uiAction('zzon.home.0'); ui.uiGuidata();
    reads.clear();
    for (let i = 0; i < 5; i++) ui.uiGuidata();
    const perFivePolls = reads.get('ui-options') ?? 0;
    const file = new URL('../data/brain/ui-options', new URL(`file://${H.ROOT}/src/`));
    const had = ui.uiOptions().has('perftest');
    fs.writeFileSync(file, realRead(file, 'utf8') + ' perftest');
    await new Promise((r) => setTimeout(r, 1100));
    return { perFivePolls, had, seen: ui.uiOptions().has('perftest') };
  }
};

for (const name of (process.env.PERF_CHECKS ?? '').split(',').filter(Boolean)) {
  try { results[name] = await checks[name](); } catch (e) { results[name] = { error: e.stack ?? String(e) }; }
}
console.log(JSON.stringify({ results, violations }));
process.exit(0);
