// Checks for the speed work of 21 Dec (child process of test/perf.test.mjs), in the fake house of fake-house.mjs:
// offline, dry-run, frozen clock that the checks move on themselves. Prints one JSON line: { results, violations }.
// PERF_CHECKS names the checks to run (comma-separated).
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
  }
};

for (const name of (process.env.PERF_CHECKS ?? '').split(',').filter(Boolean)) {
  try { results[name] = await checks[name](); } catch (e) { results[name] = { error: e.stack ?? String(e) }; }
}
console.log(JSON.stringify({ results, violations }));
process.exit(0);
