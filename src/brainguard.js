// The hardware brain's address must be somewhere else: relaying to an empty, loopback or own-interface address makes
// this server answer its own request, forever (review round 1, item 1). Pure functions, so they can be tested alone.
import { networkInterfaces } from 'node:os';

/** Header every relay to the hardware brain carries: a request that arrives with it came from this server itself. */
export const HOP_HEADER = 'x-neeo-brain-hop';

/** Why `ip` cannot be the hardware brain (a sentence), or null when it can. */
export function brainProblem(ip, ifaces = networkInterfaces()) {
  const a = String(ip ?? '').trim().replace(/^::ffff:/, '');
  if (!a) return 'brain.ip is not set';
  if (/^127\./.test(a) || a === '::1' || a === 'localhost' || a === '0.0.0.0' || a === '::') return `brain.ip ${a} is this machine`;
  for (const list of Object.values(ifaces ?? {})) for (const i of list ?? []) if (i.address === a) return `brain.ip ${a} is this server's own address`;
  return null;
}

/** The sentence for the log and the Status page when there is no usable brain and standalone is off. */
export const BRAIN_FIX = 'the remote cannot be served: set brain.ip to the hardware brain (not this server), or, once the interface of the brain has been captured (data/brain/last-brain-*.xml, needs brain.ip), switch standalone on (README, "Modes")';

const lastWarn = new Map();
/** True once a minute per key: lets a loop of requests be logged without flooding the log. */
export function warnOncePerMinute(now = Date.now(), key = '') {
  if (now - (lastWarn.get(key) ?? 0) < 60_000) return false;
  if (lastWarn.size > 200) lastWarn.clear();
  lastWarn.set(key, now); return true;
}
export const _resetWarn = () => { lastWarn.clear(); };
