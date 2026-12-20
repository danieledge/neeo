// Where every house-changing call leaves this process: one door per kind of service.
//   ha(domain, service, data, target)   a Home Assistant action (websocket call_service)
//   ma(command, args, timeoutMs)        a Music Assistant command (also its reads: recoverSpotify asks before it acts)
//   bridge(path, body)                  a POST to the Apple TV bridge (pyatv)
//   http(method, url)                   a plain HTTP request (the stock NEEO brain's REST API); resolves to the body text
// The providers only ever call these, so a test (or a dry run) swaps the doors and sees every call a key would make.
//
// Dry run: with NEEO_DRYRUN=1 the doors log and record instead of acting (ui.js already stops its own actions earlier;
// this also covers the simulator's /api/action). setSink(recorder()) is how the tests capture calls.
import { ha } from '../ha.js';
import { maCall } from '../ma.js';
import { bridgePost } from '../atv.js';
import { recorder } from './record.js';
export { recorder, describe } from './record.js';

const real = {
  ha: (domain, service, data = {}, target) => ha.call(domain, service, data, target),
  ma: (command, args = {}, timeoutMs) => maCall(command, args, timeoutMs),
  bridge: (path, body) => bridgePost(path, body),
  http: async (method, url, { timeoutMs = 10_000 } = {}) => {
    const r = await fetch(url, { method, signal: AbortSignal.timeout(timeoutMs) });
    const text = await r.text();
    if (!r.ok) throw new Error(`${method} ${url.split('?')[0]} -> ${r.status}`);
    return text;
  }
};

let over = null;
let dry = null;
/** Tests: every call goes to `s` (a recorder()); null puts the real doors back. */
export const setSink = (s) => { over = s; };
const door = (via) => (...a) => {
  if (over) return over[via](...a);
  if (process.env.NEEO_DRYRUN === '1') return (dry ??= recorder({ keep: false, log: (l) => console.log('[dry-run]', l) }))[via](...a);
  return real[via](...a);
};
/** The doors the providers use. */
export const sink = { ha: door('ha'), ma: door('ma'), bridge: door('bridge'), http: door('http') };
