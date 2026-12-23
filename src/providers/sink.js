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

// 21 Dec: keys for one target leave one at a time, in the order pressed: two quick different keys (right then OK) were
// two requests side by side, and the second could reach the Apple TV first. Each waits for the one before it at most
// ORDER_WAIT_MS (a request that hangs must not hold the keys after it for its whole 10 s timeout).
const ORDER_WAIT_MS = 1500, chains = new Map();
export function inOrder(key, fn) {
  const before = chains.get(key) ?? Promise.resolve();
  const p = Promise.race([before, new Promise((r) => setTimeout(r, ORDER_WAIT_MS).unref?.())]).then(fn);
  const settled = p.then(() => {}, () => {});
  chains.set(key, settled);
  settled.then(() => { if (chains.get(key) === settled) chains.delete(key); });
  return p;
}
const entityOf = (target) => [target?.entity_id].flat().join(',');
// 21 Dec (Q8): every Home Assistant and Music Assistant action says how long it took ("run X done in N ms") in the
// remote's log (brain.js setSinkLog): a slow key is then the house's time or ours, at a glance
let sinkLog = () => {};
export const setSinkLog = (f) => { sinkLog = typeof f === 'function' ? f : () => {}; };
export function timed(what, p) {
  const t0 = Date.now();
  Promise.resolve(p).then(() => sinkLog(`run ${what} done in ${Date.now() - t0} ms`), (e) => sinkLog(`run ${what} failed in ${Date.now() - t0} ms: ${e?.message ?? e}`));
  return p;
}
const real = {
  // the Apple TV's keys through Home Assistant (remote.send_command) in order per remote; other actions as they come
  ha: (domain, service, data = {}, target) => timed(`ha ${domain}.${service}${entityOf(target) ? ` ${entityOf(target)}` : ''}`,
    domain === 'remote' ? inOrder(`ha:${entityOf(target)}`, () => ha.call(domain, service, data, target)) : ha.call(domain, service, data, target)),
  ma: (command, args = {}, timeoutMs) => timed(`ma ${command}`, maCall(command, args, timeoutMs)),
  bridge: (path, body) => inOrder('bridge', () => bridgePost(path, body)),
  // (23 Dec: body = a JSON body, ha-dash's POST /api/frame)
  http: async (method, url, { timeoutMs = 10_000, body } = {}) => {
    const r = await fetch(url, { method, signal: AbortSignal.timeout(timeoutMs), ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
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
