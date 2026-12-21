// 21 Dec: one Intl.DateTimeFormat for each set of options, kept. d.toLocaleTimeString('en-GB', { …, timeZone }) built a
// new formatter (and loaded the time zone's rules) on every call: ~0.1 ms each, many times a poll (clock, date, the
// Apple TV's hour, "Today 18:04"). Same text (tested over the clock changes).
const cache = new Map();
/** d (a Date or ms) as d.toLocaleString('en-GB', opts) would write it, with options that name the fields wanted. */
export function lf(d, opts) {
  const k = JSON.stringify(opts);
  let f = cache.get(k);
  if (!f) { f = new Intl.DateTimeFormat('en-GB', opts); cache.set(k, f); }
  return f.format(d);
}
