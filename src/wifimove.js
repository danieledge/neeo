// Firmware v17's Wi-Fi move (docs/FIRMWARE-V17.md): the setup page moves the remote to another Wi-Fi network, without
// the brain. The setup page arms a one-time offer; the next gui_xml to the remote's verified address carries
// appConfig wifiMove="<token>" (a mark, never a name or password); the remote then asks GET /neeo/wifimove?<token> of
// the server it is set to (config key 7) and gets "NEEOWIFI\0<ssid>\0<password>\0". It tries that network and keeps it only
// if it reaches this server there; otherwise it goes back to the old one, by itself (the firmware's MOVE).
//
// The password: from the environment (a WIFI_... variable the config names, read when the offer is armed) or typed
// once on the setup page. It is kept in memory only while the offer is armed, sent once, to the verified address only,
// and dropped as soon as it has gone (or the offer ends). It is never logged, never in an answer to the setup page.
import { randomBytes, timingSafeEqual } from 'node:crypto';

export const WIFI_MAGIC = 'NEEOWIFI';
export const WIFI_PATH = '/neeo/wifimove';
export const OFFER_MS = 10 * 60_000;      // an armed offer not fetched by then ends
export const RESULT_MS = 6 * 60_000;      // the firmware's worst case is about 4 minutes (two joins, five reach tries)
export const BACK_MS = 30_000;            // the old address seen this long after the fetch: the move did not hold
export const WIFI_FW = 17;
const norm = (ip) => String(ip ?? '').replace(/^::ffff:/, '');
const bytes = (s) => Buffer.byteLength(s, 'utf8');
/** The token the remote sent against ours, in constant time (both 16 hex digits when right). */
function sameToken(got, want) {
  const a = Buffer.from(String(got ?? ''), 'utf8'), b = Buffer.from(want, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The answer body the firmware reads (build_v17.py MOVE): magic, name, password, each ended by a 0 byte. */
export function wifiBody(ssid, password) {
  return Buffer.concat([Buffer.from(`${WIFI_MAGIC}\0`, 'latin1'), Buffer.from(ssid, 'utf8'), Buffer.from([0]), Buffer.from(password, 'utf8'), Buffer.from([0])]);
}
/** Problems with a name / password pair, as the firmware would refuse them (or as WPA2 would). */
export function wifiProblem(ssid, password, open) {
  if (typeof ssid !== 'string' || !ssid || bytes(ssid) > 32 || ssid.includes('\0')) return 'the network name must be 1 to 32 bytes';
  if (open) return password ? 'an open network has no password' : null;
  if (typeof password !== 'string' || password.includes('\0')) return 'no password';
  if (password.length < 8 || bytes(password) > 63) return 'the password must be 8 to 63 characters (WPA2)';
  return null;
}

/**
 * networks(): the config's remote.wifi list. remote(): the remote's verified address (remote.address / NEEO_REMOTE_IP).
 * fw(): the firmware build the remote runs (a number). ready(): null, or why an offer cannot be served now (relay mode,
 * an upstream). env: the environment. reload(): ask the remote to fetch gui_xml again. log(line).
 */
export function createWifiMove({ networks = () => [], remote = () => '', fw = () => 0, ready = () => null, env = process.env, reload = () => {}, log = () => {}, now = () => Date.now() } = {}) {
  let offer = null;   // { token, name, ssid, password, from, to, at, marked, served, servedAt }
  let last = null;    // { name, ssid, from, result, at, newIp }

  const list = () => (networks() ?? []).map((n) => {
    const ssid = n.ssid ?? (n.ssid_env ? env[n.ssid_env] ?? '' : '');
    const pw = n.open ? 'open' : n.password_env ? 'env' : 'ask';
    const envSet = pw === 'env' ? !!env[n.password_env] : null;
    return { name: n.name, ssid, ssidFrom: n.ssid ? 'config' : `env ${n.ssid_env}`, password: pw, passwordEnv: n.password_env ?? null, envSet, address: n.address ?? null };
  });
  const find = (name) => list().find((n) => n.name === name) ?? null;
  const end = (result, extra = {}) => {
    if (!offer) return;
    last = { name: offer.name, ssid: offer.ssid, from: offer.from, to: offer.to, result, at: now(), ...extra };
    log(`wifi: ${offer.ssid}: ${result}${extra.newIp ? ` (now at ${extra.newIp})` : ''}`);
    offer = null;
  };
  /** Expire what is due. */
  function tick() {
    if (!offer) return;
    const t = now();
    if (!offer.served && t - offer.at > OFFER_MS) end('not fetched: the offer ended (the remote never asked)');
    else if (offer.served && t - offer.servedAt > RESULT_MS) end('no word from the remote since it fetched the network');
  }
  /** Why a move cannot be armed now, or null. */
  function blocked() {
    if (fw() < WIFI_FW) return `the remote runs firmware ${fw() ? `v${fw()}` : 'that is not known'}: the Wi-Fi move needs v17`;
    if (!norm(remote())) return 'remote.address (or NEEO_REMOTE_IP) is not set: the network goes only to the remote\'s fixed address';
    return ready();
  }

  /** What a move to `name` would do, for the setup page to show before it asks to confirm. No password. */
  function preview(name) {
    tick();
    const n = find(name);
    if (!n) return { ok: false, error: `no network called ${JSON.stringify(String(name)).slice(0, 50)} in remote.wifi` };
    const why = blocked() ?? (n.ssid ? null : `${n.ssidFrom} is not set`) ?? (n.password === 'env' && !n.envSet ? `${n.passwordEnv} is not set in the server's environment` : null)
      ?? (n.address ? null : 'the network has no address (the remote\'s reservation there) in remote.wifi');
    return { ok: !why, error: why ?? undefined, network: n, from: norm(remote()), to: n.address, busy: !!offer,
      steps: [
        `The remote's next gui_xml (from ${norm(remote())}) marks the move; the remote then fetches the network from this server, once.`,
        `It joins "${n.ssid}" and checks that it reaches this server there (up to about 2 minutes).`,
        'If it does, it keeps the new network (written to its own settings). If not, it goes back to the old one by itself.',
        `On the new network it should come from ${n.address}: set remote.address to it so the live picture keeps working.`
      ] };
  }
  /** Arm a move: { name, password? (only for a network whose password the setup page asks for), confirm: true }. */
  function arm({ name, password, confirm } = {}) {
    tick();
    if (confirm !== true) return { ok: false, error: 'not confirmed' };
    if (offer) return { ok: false, error: `a move to ${offer.ssid} is already under way` };
    const p = preview(name);
    if (!p.ok) return p;
    const n = p.network;
    const pw = n.password === 'open' ? '' : n.password === 'env' ? env[n.passwordEnv] ?? '' : typeof password === 'string' ? password : '';
    const bad = wifiProblem(n.ssid, pw, n.password === 'open');
    if (bad) return { ok: false, error: bad };
    offer = { token: randomBytes(8).toString('hex'), name: n.name, ssid: n.ssid, password: pw, from: norm(remote()), to: n.address, at: now(), marked: false, served: false, servedAt: 0 };
    log(`wifi: a move to ${n.ssid} armed for ${offer.from} (password ${n.password === 'env' ? `from ${n.passwordEnv}` : n.password === 'open' ? 'none, open' : 'typed on the setup page'})`);
    reload();
    return { ok: true, ssid: n.ssid, until: offer.at + OFFER_MS };
  }
  function cancel() {
    if (!offer) return { ok: false, error: 'no move under way' };
    if (offer.served) return { ok: false, error: 'the remote already has the network: it decides by itself now' };
    end('cancelled on the setup page');
    return { ok: true };
  }
  /** gui_xml for `ip`: the mark goes in its appConfig while an offer waits for that address. */
  function guiXml(xml, ip) {
    tick();
    if (!offer || offer.served || norm(ip) !== offer.from || norm(remote()) !== offer.from) return xml;
    const x = xml.replace(/<appConfig\b/, `<appConfig wifiMove="${offer.token}"`);
    if (x !== xml) offer.marked = true;
    return x;
  }
  /** The answer to GET /neeo/wifimove?<token> from `ip`: the body once, to the armed remote's address, with the token
   *  its gui_xml carried (compared in constant time), after that gui_xml went out; else null (404). */
  function take(ip, token) {
    tick();
    const why = !offer ? 'no move armed' : offer.served ? 'already fetched' : norm(ip) !== offer.from || norm(remote()) !== offer.from ? 'not the remote\'s address'
      : !offer.marked ? 'the mark has not been sent yet' : !sameToken(token, offer.token) ? 'wrong token' : null;
    if (why) {
      log(`wifi: ${WIFI_PATH} from ${norm(ip)} refused (${why})`);
      return null;
    }
    const body = wifiBody(offer.ssid, offer.password);
    offer.password = null;       // sent: dropped from memory
    offer.served = true; offer.servedAt = now();
    log(`wifi: ${offer.ssid} sent to ${norm(ip)}; it tries the network now`);
    return body;
  }
  /** Every request from the remote's side (not this machine): how a move ended. */
  function seen(ip) {
    if (!offer?.served) return;
    const who = norm(ip), t = now();
    // only the network's reservation counts (any other device on port 3000 is not the remote): else, in time, no word
    if (who === offer.to && who !== offer.from) end('moved: the remote reached this server from the new network', { newIp: who });
    else if (who === offer.from && t - offer.servedAt > BACK_MS) end('back on the old network: the new one did not join or did not reach this server');
  }
  function status() {
    tick();
    return { needs: WIFI_FW, available: fw() >= WIFI_FW, blocked: blocked(), networks: list().map(({ passwordEnv, ...n }) => ({ ...n, passwordEnv })),
      offer: offer && { name: offer.name, ssid: offer.ssid, from: offer.from, to: offer.to, at: offer.at, served: offer.served, servedAt: offer.servedAt || null },
      last };
  }
  /** Values the setup page's answers and the log view must never hold: every configured network's password (from its
   *  password_env) and an armed one, whatever the variables are called. */
  const secrets = () => [...(networks() ?? []).map((n) => (n.password_env ? env[n.password_env] : null)), offer?.password].filter((v) => typeof v === 'string' && v);
  return { preview, arm, cancel, guiXml, take, seen, status, secrets, tick };
}
