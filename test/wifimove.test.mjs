// npm test     Firmware v17's Wi-Fi move, the server side (src/wifimove.js, docs/FIRMWARE-V17.md): the offer goes only
// to the remote's fixed address, once; the gui_xml mark carries no name or password; the password comes from the
// environment or the setup page, is dropped once sent and never logged; the outcome is read from where the remote
// comes back from. All names, passwords and addresses here are made up (192.0.2.x / 198.51.100.x are documentation
// ranges).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createWifiMove, wifiBody, wifiProblem, OFFER_MS, RESULT_MS, BACK_MS, WIFI_PATH } from '../src/wifimove.js';

const REMOTE = '192.0.2.31', NEW = '198.51.100.31', OTHER = '192.0.2.77';
const ENV_PW = 'made-up-iot-pass-42', TYPED = 'typed-made-up-pw-7';
const NETS = [
  { name: 'IoT', ssid: null, ssid_env: 'WIFI_TEST_SSID', password_env: 'WIFI_TEST_PASSWORD', open: false, address: NEW },
  { name: 'Guest', ssid: 'Made-Up-Guest', ssid_env: null, password_env: null, open: false, address: null },
  { name: 'Open', ssid: 'Made-Up-Open', ssid_env: null, password_env: null, open: true, address: null },
  { name: 'Unset', ssid: 'Made-Up-X', ssid_env: null, password_env: 'WIFI_NOT_SET_PASSWORD', open: false, address: null }
];
function make(over = {}) {
  const t = { now: 1_000_000 }, logs = [], reloads = [];
  const w = createWifiMove({
    networks: () => NETS, remote: () => over.remote ?? REMOTE, fw: () => over.fw ?? 17, ready: () => over.ready ?? null,
    env: { WIFI_TEST_SSID: 'Made-Up-IoT', WIFI_TEST_PASSWORD: ENV_PW }, reload: () => reloads.push(1), log: (l) => logs.push(l), now: () => t.now
  });
  return { w, t, logs, reloads };
}
const GUI = '<doc><header x="1"/><appConfig cp6Ipv4="192.0.2.10" powerSaveTimeout="60"/><screen id="0"/></doc>';

test('wifi body: magic, name and password each ended by a 0 byte, as MOVE reads it', () => {
  const b = wifiBody('Made-Up-IoT', 'pw-made-up-1');
  assert.equal(b.toString('latin1'), 'NEEOWIFI\0Made-Up-IoT\0pw-made-up-1\0');
  assert.equal(wifiBody('Open', '').toString('latin1'), 'NEEOWIFI\0Open\0\0');
  assert.equal(wifiProblem('S'.repeat(33), 'x'.repeat(10)), 'the network name must be 1 to 32 bytes');
  assert.match(wifiProblem('ok', 'short'), /8 to 63/);
  assert.match(wifiProblem('ok', 'p'.repeat(64)), /8 to 63/);
  assert.equal(wifiProblem('S'.repeat(32), 'p'.repeat(63)), null);
  assert.equal(wifiProblem('ok', '', true), null);
  assert.match(wifiProblem('ok', 'x', true), /open network/);
  assert.match(wifiProblem('a\0b', 'p'.repeat(10)), /1 to 32/);
});

test('wifi: nothing before v17, without remote.address, or while the server does not build the remote\'s gui_xml', () => {
  for (const [over, re] of [[{ fw: 16 }, /needs v17/], [{ fw: 0 }, /not known/], [{ remote: '' }, /remote\.address/], [{ ready: 'the server is in relay mode' }, /relay mode/]]) {
    const { w, reloads } = make(over);
    assert.match(w.arm({ name: 'IoT', confirm: true }).error, re);
    assert.equal(w.guiXml(GUI, REMOTE), GUI);
    assert.equal(w.take(REMOTE), null);
    assert.equal(reloads.length, 0);
    assert.equal(w.status().available, (over.fw ?? 17) >= 17);
  }
});

test('wifi: preview names the network and the steps, never a password; arm needs confirm', () => {
  const { w, logs } = make();
  const p = w.preview('IoT');
  assert.equal(p.ok, true); assert.equal(p.network.ssid, 'Made-Up-IoT'); assert.equal(p.network.password, 'env'); assert.equal(p.to, NEW);
  assert.ok(!JSON.stringify(p).includes(ENV_PW) && !JSON.stringify(w.status()).includes(ENV_PW));
  assert.equal(w.preview('Unset').ok, false); assert.match(w.preview('Unset').error, /WIFI_NOT_SET_PASSWORD is not set/);
  assert.equal(w.preview('Nope').ok, false);
  assert.equal(w.arm({ name: 'IoT' }).error, 'not confirmed');
  assert.equal(w.arm({ name: 'IoT', confirm: 'yes' }).error, 'not confirmed');
  assert.equal(logs.length, 0);
});

test('wifi: a move that works: the mark only to the remote, the network once, the password dropped and never logged', () => {
  const { w, t, logs, reloads } = make();
  const a = w.arm({ name: 'IoT', confirm: true });
  assert.equal(a.ok, true); assert.equal(reloads.length, 1);
  assert.equal(w.arm({ name: 'Guest', confirm: true, password: TYPED }).ok, false, 'one move at a time');
  // the mark: a token in appConfig, only in the remote's gui_xml; no name, no password
  const x = w.guiXml(GUI, `::ffff:${REMOTE}`);
  const tok = /<appConfig wifiMove="([0-9a-f]{16})" cp6Ipv4=/.exec(x)?.[1];
  assert.ok(tok, x);
  assert.ok(!x.includes('Made-Up-IoT') && !x.includes(ENV_PW) && !/wifiSsid|wifiPass/.test(x));
  assert.equal(w.guiXml(GUI, OTHER), GUI, 'another address: no mark');
  // the network: refused to another address, once to the remote
  assert.equal(w.take(OTHER), null);
  const b = w.take(`::ffff:${REMOTE}`);
  assert.equal(b.toString('latin1'), `NEEOWIFI\0Made-Up-IoT\0${ENV_PW}\0`);
  assert.equal(w.take(REMOTE), null, 'once');
  assert.equal(w.guiXml(GUI, REMOTE), GUI, 'no mark once fetched');
  assert.equal(w.secrets().length, 0);
  // the remote comes back from its new address: moved
  t.now += 5000; w.seen(REMOTE);                 // a poll in flight from the old address right after: not the end
  assert.ok(w.status().offer.served);
  t.now += 60_000; w.seen(OTHER);                // another device: not the remote's reservation on the new network
  assert.ok(w.status().offer);
  w.seen(NEW);
  const s = w.status();
  assert.equal(s.offer, null); assert.match(s.last.result, /^moved/); assert.equal(s.last.newIp, NEW);
  assert.ok(logs.every((l) => !l.includes(ENV_PW)), logs.join('\n'));
  assert.ok(logs.some((l) => l.includes(WIFI_PATH) && l.includes(OTHER) && /refused/.test(l)));
});

test('wifi: the move fails on the remote: the old address after the fetch means it went back', () => {
  const { w, t } = make();
  w.arm({ name: 'Open', confirm: true });
  assert.equal(w.take(REMOTE).toString('latin1'), 'NEEOWIFI\0Made-Up-Open\0\0');
  t.now += BACK_MS - 1; w.seen(REMOTE); assert.ok(w.status().offer);
  t.now += 2; w.seen(REMOTE);
  assert.match(w.status().last.result, /^back on the old network/);
});

test('wifi: a typed password: kept in memory only until sent (and in secrets() meanwhile), never in a log or the status', () => {
  const { w, logs } = make();
  assert.match(w.arm({ name: 'Guest', confirm: true, password: 'short' }).error, /8 to 63/);
  assert.equal(w.arm({ name: 'Guest', confirm: true, password: TYPED }).ok, true);
  assert.deepEqual(w.secrets(), [TYPED]);
  assert.ok(!JSON.stringify(w.status()).includes(TYPED));
  assert.equal(w.take(REMOTE).toString('latin1'), `NEEOWIFI\0Made-Up-Guest\0${TYPED}\0`);
  assert.deepEqual(w.secrets(), []);
  assert.ok(logs.every((l) => !l.includes(TYPED)));
  assert.ok(logs.some((l) => /typed on the setup page/.test(l)));
});

test('wifi: an offer ends unfetched after 10 minutes, a fetched one without word after 6; cancel only before the fetch', () => {
  const { w, t } = make();
  w.arm({ name: 'IoT', confirm: true });
  t.now += OFFER_MS + 1;
  assert.equal(w.take(REMOTE), null);
  assert.match(w.status().last.result, /not fetched/);
  w.arm({ name: 'IoT', confirm: true });
  assert.equal(w.cancel().ok, true); assert.match(w.status().last.result, /cancelled/);
  assert.equal(w.guiXml(GUI, REMOTE), GUI);
  w.arm({ name: 'IoT', confirm: true }); w.take(REMOTE);
  assert.equal(w.cancel().ok, false);
  t.now += RESULT_MS + 1; w.tick();
  assert.match(w.status().last.result, /no word/);
});

test('wifi: remote.address changed while armed: neither the mark nor the network goes anywhere', () => {
  let addr = REMOTE;
  const w = createWifiMove({ networks: () => NETS, remote: () => addr, fw: () => 17, env: { WIFI_TEST_SSID: 'Made-Up-IoT', WIFI_TEST_PASSWORD: ENV_PW } });
  w.arm({ name: 'IoT', confirm: true });
  addr = OTHER;
  assert.equal(w.guiXml(GUI, REMOTE), GUI); assert.equal(w.guiXml(GUI, OTHER), GUI);
  assert.equal(w.take(REMOTE), null); assert.equal(w.take(OTHER), null);
});
