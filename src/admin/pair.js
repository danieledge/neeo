// The pairing wizard's one call (Phase 4): overrideBrainHost on the stock NEEO brain, which then hands the remote this
// server's address when it pairs (KNOWLEDGE §1 item 5, §11). It is the only thing in the admin page that ever contacts
// a brain, and only when the person presses its button: nothing calls it on a timer or at start. Both addresses must
// be IPv4 literals (no names, no ports, no paths), so the URL can only ever be the brain's own endpoint.
const OCTET = '(25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
export const IPV4 = new RegExp(`^${OCTET}(\\.${OCTET}){3}$`);

/** The brain's overrideBrainHost URL; throws on an address that is not a plain IPv4. */
export function overrideUrl(brainIp, serverIp) {
  if (!IPV4.test(String(brainIp ?? ''))) throw new Error('the brain\'s address must be an IPv4 address, e.g. 192.168.1.20');
  if (!IPV4.test(String(serverIp ?? ''))) throw new Error('this server\'s address must be an IPv4 address');
  return `http://${brainIp}:3000/projects/home/tr2/overrideBrainHost/${serverIp}`;
}

/** Send it. The brain answers WITH_GREAT_POWER_COMES_GREAT_RESPONSIBILITY when it took it (nginx says 502 for about
 *  45 s after the brain boots). Returns { ok, url, status, answer } (answer: the first 120 characters, text only). */
export async function sendOverride({ brainIp, serverIp, fetch = globalThis.fetch, timeoutMs = 6000 }) {
  const url = overrideUrl(brainIp, serverIp);
  try {
    const r = await fetch(url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    const answer = String(await r.text()).replace(/[^\x20-\x7e]/g, ' ').trim().slice(0, 120);
    return { ok: r.status === 200 && /WITH_GREAT_POWER/.test(answer), url, status: r.status, answer };
  } catch (e) {
    return { ok: false, url, status: 0, answer: e.name === 'TimeoutError' ? 'no answer within 6 s' : String(e.cause?.code ?? e.message).slice(0, 120) };
  }
}
