// 21 Dec: the kept formatters (src/timefmt.js) write what toLocale*String wrote, over both clock changes, and
// clean()'s ASCII shortcut is tested in perf.test.mjs (nowplaying.js needs the fake house).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lf } from '../src/timefmt.js';

const OPTS = [{ hour: '2-digit', minute: '2-digit' }, { hour: '2-digit', minute: '2-digit', second: '2-digit' }, { weekday: 'long' },
  { weekday: 'long', day: 'numeric', month: 'short' }, { hour: 'numeric', hour12: false }, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }];
const ref = (d, o) => ('hour' in o && !('day' in o) ? d.toLocaleTimeString('en-GB', o) : !('hour' in o) ? d.toLocaleDateString('en-GB', o) : d.toLocaleString('en-GB', o));

test('C: cached formatters give the same text, clock changes included', () => {
  for (const timeZone of ['Europe/London', 'America/New_York', undefined]) for (const o0 of OPTS) {
    const o = { ...o0, timeZone };
    for (const start of [Date.UTC(2026, 2, 28, 22), Date.UTC(2026, 9, 24, 22)]) for (let t = start; t < start + 36 * 3600_000; t += 7 * 60_000) {
      const d = new Date(t);
      assert.equal(lf(d, o), ref(d, o));
      assert.equal(lf(t, o), ref(d, o));
    }
  }
});
