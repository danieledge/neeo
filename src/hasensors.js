// The remote as a device in Home Assistant (23 Dec): MQTT discovery on the house broker. One device, "NEEO Remote",
// with sensors for what this server sees of it: awake (polls arriving), last seen, last key, last action, the screen
// it is on, picked up, docked (inferred), firmware and the backlight its log uploads mention. Firmware v18's poll
// fields (battery, charging, the two light sensors, Wi-Fi RSSI, docked for sure) come in through the same feed():
// their entities appear the first time a value does.
//
// Never in the remote's way: brain.js calls the feed (remoteFeed.poll / action / boot / brightness), which only notes
// the value and returns; publishing runs on timers, rate-limited (at most one round a second, last seen once a minute,
// last key every 10 s), fire and forget (QoS 0, nothing queued while the broker is away; everything is published again
// on every connect). The broker is reconnected with backoff (5 s, doubling to 5 min).
//
// Configuration: ha_sensors in the config (enabled, prefix, discovery_prefix); the broker and its login only from the
// environment: MQTT_HOST (172.24.20.228), MQTT_PORT (1883), Z2M_USERNAME, Z2M_PASSWORD (as ha-dash). No login: off,
// one line in the log. It runs where the remote's traffic arrives: in the container (NODE_ENV=production), or with
// NEEO_HA_SENSORS=1; NEEO_HA_SENSORS=0 switches it off. (The dev box sees the remote only while prod passes it on, and
// two publishers would overwrite each other's retained states; prod sees every request, also the ones it passes on.)
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { writeAtomic } from './safefile.js';

export const AWAKE_GAP_MS = 60_000;   // no poll for this long: asleep or gone (an idle awake remote polls every ~31 s)
export const WAKE_GAP_MS = 50_000;    // a poll after a gap this long is a wake-up: picked up (ui.js sleepCheck's rule)
export const DOCK_IDLE_MS = 120_000;  // docked: polls less than DOCK_GAP_MS apart with no key for this long (ui.js dockedNow)
export const DOCK_GAP_MS = 5000;
const FIXED_ID = 'remote';
// ui.js's screen names as Home Assistant shows them (sys: the remote's own settings screens)
const SCREEN_LABEL = { home: 'Home', np: 'Now playing', atv: 'TV', apps: 'Apps', lib: 'Library', list: 'List', item: 'Album', search: 'Search',
  queue: 'Queue', rooms: 'Speakers', lights: 'Lights', cams: 'Cameras', cam: 'Camera', door: 'Doorbell', house: 'Rooms', heat: 'Heating',
  fw: 'Firmware', sys: 'Settings', ot: 'Overlay test' };

// Each entity: its component, name, how its state is written, and which availability it follows (bridge: this server
// is connected; remote: and the remote is awake). `later`: published only once a value has come (v18's fields).
const ts = (v) => (v ? new Date(v).toISOString() : 'None');
const onOff = (v) => (v == null ? 'None' : v ? 'ON' : 'OFF');
const num = (v) => (Number.isFinite(v) ? String(v) : 'None');
export const ENTITIES = {
  awake: { c: 'binary_sensor', name: 'Awake', icon: 'mdi:remote-tv', fmt: onOff },
  last_seen: { c: 'sensor', name: 'Last seen', dc: 'timestamp', fmt: ts, every: 60_000 },
  last_key: { c: 'sensor', name: 'Last key press', dc: 'timestamp', icon: 'mdi:gesture-tap-button', fmt: ts, every: 10_000 },
  last_action: { c: 'sensor', name: 'Last action', icon: 'mdi:gesture-tap', fmt: (v) => v ?? 'None' },
  screen: { c: 'sensor', name: 'Screen', icon: 'mdi:monitor', fmt: (v) => v ?? 'None', remote: true },
  picked_up: { c: 'binary_sensor', name: 'Picked up', icon: 'mdi:hand-back-left', fmt: onOff, event: true, extra: { off_delay: 30 } },
  docked: { c: 'binary_sensor', name: 'Docked', dc: 'plug', icon: 'mdi:dock-bottom', fmt: onOff },
  firmware: { c: 'sensor', name: 'Firmware', icon: 'mdi:chip', cat: 'diagnostic', fmt: (v) => v ?? 'None' },
  backlight: { c: 'sensor', name: 'Backlight', icon: 'mdi:brightness-6', unit: '%', sc: 'measurement', cat: 'diagnostic', fmt: num, later: true },
  // firmware v18's poll fields
  battery: { c: 'sensor', name: 'Battery', dc: 'battery', unit: '%', sc: 'measurement', fmt: num, later: true },
  charging: { c: 'binary_sensor', name: 'Charging', dc: 'battery_charging', fmt: onOff, later: true },
  light_1: { c: 'sensor', name: 'Light sensor 1', icon: 'mdi:brightness-5', sc: 'measurement', cat: 'diagnostic', fmt: num, later: true },
  light_2: { c: 'sensor', name: 'Light sensor 2', icon: 'mdi:brightness-5', sc: 'measurement', cat: 'diagnostic', fmt: num, later: true },
  rssi: { c: 'sensor', name: 'Wi-Fi signal', dc: 'signal_strength', unit: 'dBm', sc: 'measurement', cat: 'diagnostic', fmt: num, later: true }
};

/** A stable short id for the device from the remote's serial (never the serial itself: it travels in plain HTTP). */
export const serialId = (serial) => createHash('sha256').update(String(serial)).digest('hex').slice(0, 10);

/**
 * The publisher. connect(): an mqtt.js-like client (on, publish, end, options.reconnectPeriod). Not connected until
 * start(). feed({ key: value }) notes values; publishing follows on a timer. setId(id): the device's id (the serial's,
 * once known): the old id's entities are removed from Home Assistant.
 */
export function createRemoteSensors({ connect, prefix = 'neeo', discoveryPrefix = 'homeassistant', id = FIXED_ID, now = () => Date.now(), log = () => {}, setTimer = setTimeout, clearTimer = clearTimeout, minGapMs = 1000 }) {
  const base = `${prefix}/remote`, bridge = `${base}/bridge`, avail = `${base}/availability`;
  const values = {};             // key -> the value fed last
  const sent = new Map();        // key -> { payload, at } published on this connection
  const seen = new Set();        // keys with a value (the `later` entities are announced from then on)
  const announced = new Set();   // keys whose discovery config went out on this connection
  let client = null, up = false, timer = null, lastFlush = 0, backoff = 5000, devId = id, sw = null, stopped = false, availSent = null;

  const objectId = (k) => `neeo_remote_${k}`;
  const uid = (k) => `neeo_${devId}_${k}`;
  const cfgTopic = (k, d = devId) => `${discoveryPrefix}/${ENTITIES[k].c}/neeo_${d}/${k}/config`;
  const device = () => ({ identifiers: [`neeo_${devId}`], name: 'NEEO Remote', manufacturer: 'NEEO', model: 'Remote (TR2)', ...(sw ? { sw_version: sw } : {}) });
  const pub = (topic, payload, retain = true) => {
    try { client.publish(topic, payload, { qos: 0, retain }, (e) => { if (e) log(`publish ${topic} failed: ${e.message}`); }); }
    catch (e) { log(`publish ${topic} failed: ${e.message}`); }
  };
  function config(k) {
    const e = ENTITIES[k];
    return JSON.stringify({
      name: e.name, unique_id: uid(k), default_entity_id: `${e.c}.${objectId(k)}`, state_topic: `${base}/${k}`,
      ...(e.dc ? { device_class: e.dc } : {}), ...(e.icon ? { icon: e.icon } : {}), ...(e.unit ? { unit_of_measurement: e.unit } : {}),
      ...(e.sc ? { state_class: e.sc } : {}), ...(e.cat ? { entity_category: e.cat } : {}), ...(e.c === 'binary_sensor' ? { payload_on: 'ON', payload_off: 'OFF' } : {}),
      availability: e.remote ? [{ topic: bridge }, { topic: avail }] : [{ topic: bridge }], ...(e.remote ? { availability_mode: 'all' } : {}),
      ...(e.extra ?? {}), device: device()
    });
  }
  function announce() {
    for (const k of Object.keys(ENTITIES)) if (!ENTITIES[k].later || seen.has(k)) { if (!announced.has(k)) { pub(cfgTopic(k), config(k)); announced.add(k); } }
  }

  /** Publish what changed (each key at most every `every` ms); come back for what had to wait. */
  function flush() {
    timer = null;
    if (!up || stopped) return;
    const t = now();
    lastFlush = t;
    announce();
    let wait = Infinity;
    for (const [k, v] of Object.entries(values)) {
      const e = ENTITIES[k], payload = e.fmt(v), last = sent.get(k);
      if (e.event) { if (v) { pub(`${base}/${k}`, payload, false); delete values[k]; } continue; }
      if (last?.payload === payload) continue;
      const left = last && e.every ? last.at + e.every - t : 0;
      if (left > 0) { wait = Math.min(wait, left); continue; }
      pub(`${base}/${k}`, payload);
      sent.set(k, { payload, at: t });
    }
    // the remote's own availability (the Screen entity follows it): online while polls arrive
    const a = values.awake ? 'online' : 'offline';
    if ('awake' in values && availSent !== a) { pub(avail, a); availSent = a; }
    if (wait < Infinity) schedule(wait);
  }
  function schedule(ms = 0) {
    if (timer || !up || stopped) return;
    timer = setTimer(flush, Math.max(ms, lastFlush + minGapMs - now(), 0));
    timer?.unref?.();
  }

  return {
    start() {
      stopped = false;
      client = connect({ will: { topic: bridge, payload: 'offline', retain: true, qos: 0 }, reconnectPeriod: backoff, queueQoSZero: false });
      client.on('connect', () => {
        up = true; backoff = 5000; if (client.options) client.options.reconnectPeriod = backoff;
        sent.clear(); announced.clear(); availSent = null;
        log('connected');
        pub(bridge, 'online');
        flush();
      });
      client.on('close', () => {
        if (up) log('disconnected');
        up = false;
        if (timer) { clearTimer(timer); timer = null; }
        backoff = Math.min(backoff * 2, 300_000); if (client.options) client.options.reconnectPeriod = backoff;
      });
      client.on('error', (e) => log(`broker: ${e.message}`));
      return this;
    },
    /** Note values ({ key: value }, keys of ENTITIES); unknown keys are ignored. Returns at once. */
    feed(v) {
      for (const [k, x] of Object.entries(v ?? {})) {
        if (!ENTITIES[k] || x === undefined) continue;
        if (k === 'firmware' && x && x !== sw) { sw = x; announced.clear(); } // the device's sw_version: announced again
        values[k] = x;
        seen.add(k);
      }
      schedule();
    },
    /** The device's id: the serial's once known. The entities of the old id are removed (empty retained configs). */
    setId(next) {
      if (!next || next === devId) return false;
      if (up) for (const k of announced) pub(cfgTopic(k), '');
      devId = next; announced.clear();
      schedule();
      return true;
    },
    stop() { stopped = true; if (timer) clearTimer(timer); timer = null; if (client) { if (up) pub(bridge, 'offline'); try { client.end(); } catch { /* gone */ } } up = false; },
    get id() { return devId; },
    get connected() { return up; },
    values: () => ({ ...values })
  };
}

// ── what brain.js sees of the remote, turned into values ──────────────────────────────────────────────────────────
/**
 * The feed brain.js calls on the remote's traffic (every call returns at once and never throws). Until start() it only
 * keeps what it hears. tick() (every 5 s, and after each call) works out awake, docked, the screen and the firmware.
 * state(): { screen, dockAwake, firmware } from ui.js and data/brain (read lazily, so tests need neither).
 */
export function createRemoteFeed({ now = () => Date.now(), state = () => ({}) } = {}) {
  let sink = null, lastPoll = 0, lastGap = 0, lastKey = 0, idSink = null, stateFn = state, exactDock = null;
  const safe = (f) => (...a) => { try { f(...a); } catch { /* the remote's request goes on */ } };
  const feed = (v) => sink?.feed(v);
  const tick = safe(() => {
    if (!sink) return;
    // (the last poll before this process started: brain.js keeps it in data/brain/remote-seen.json)
    const t = now(), s = stateFn() ?? {}, lp = lastPoll || s.lastPoll || 0, awake = !!lp && t - lp < AWAKE_GAP_MS;
    // docked: awake, and polling with short gaps although nobody touched it for 2 minutes (or fwauto saw it docked);
    // asleep it is not on a dock that keeps it awake, and with dock-awake off nobody knows
    const docked = awake && exactDock != null ? exactDock : awake ? (t - lastKey >= DOCK_IDLE_MS && lastGap > 0 && lastGap < DOCK_GAP_MS) || !!s.fwDocked : s.dockAwake === false ? null : false;
    feed({ awake, last_seen: lp || null, docked, ...(s.screen !== undefined ? { screen: SCREEN_LABEL[s.screen] ?? s.screen } : {}), ...(s.firmware !== undefined ? { firmware: s.firmware } : {}) });
  });
  return {
    /** A guidata poll from the remote. */
    poll: safe(() => {
      const t = now(), gap = lastPoll ? t - lastPoll : 0;
      lastGap = gap; lastPoll = t;
      if (gap > WAKE_GAP_MS) feed({ picked_up: true });
      if (gap > WAKE_GAP_MS || gap === 0) tick();
    }),
    /** An action id from the remote (zz..., over HTTP or UDP). The poke and screen reports are not keys. */
    action: safe((id) => {
      if (!id || id === 'zzpoke') return;
      lastKey = now();
      const k = { last_key: lastKey };
      if (!/^zz(on|leave)\./.test(id)) k.last_action = String(id).slice(0, 60);
      feed(k);
    }),
    /** The remote started its app (gui_xml with ?serial): the device's id follows the serial. */
    boot: safe((serial) => { if (serial && idSink) idSink(serialId(serial)); }),
    /** "Setting Brightness from X to Y" in a log upload: the backlight it set last (%). */
    brightness: safe((pct) => { if (Number.isFinite(pct)) feed({ backlight: pct }); }),
    /** Firmware v18 and later: values from the poll's own fields (battery, charging, light_1, light_2, rssi, docked). */
    values: safe((v) => { if (typeof v?.docked === 'boolean') exactDock = v.docked; feed(v); }),
    tick,
    /** Start feeding the publisher s; onId(id) when the serial gives the device's id; st: the state() above. */
    attach(s, onId, st) { sink = s; idSink = onId; if (st) stateFn = st; tick(); },
    get lastPoll() { return lastPoll; }
  };
}

/** The last "Setting Brightness from X to Y" of a log upload: Y, or null. */
export function lastBrightness(text) {
  let m, y = null;
  const re = /Setting Brightness from (\d+) to (\d+)/g;
  while ((m = re.exec(String(text ?? '')))) y = Number(m[2]);
  return y;
}

export const remoteFeed = createRemoteFeed();

/** The firmware the remote runs, as the setup page names it: the build (data/brain/fw-running) and its version. */
export function firmwareText(build, version) {
  if (!build && !version) return null;
  return build ? [build, version && build !== version ? `(${version})` : null].filter(Boolean).join(' ') : version;
}

/** Start publishing, when the config and the environment say so. Returns the publisher, or null (off). */
export async function startHaSensors({ cfg, env = process.env, feed = remoteFeed, state, log = (l) => console.log(`[ha-sensors] ${l}`), idFile = null, mqttConnect = null }) {
  const on = env.NEEO_HA_SENSORS === '1' || (env.NEEO_HA_SENSORS !== '0' && env.NODE_ENV === 'production');
  if (!cfg?.enabled) { log('off (ha_sensors.enabled is false)'); return null; }
  if (!on) { log('off on this machine (NEEO_HA_SENSORS=1 to publish here; the container publishes by itself)'); return null; }
  const user = env.Z2M_USERNAME, pass = env.Z2M_PASSWORD;
  if (!user || !pass) { log('off: no MQTT login in the environment (Z2M_USERNAME / Z2M_PASSWORD)'); return null; }
  const host = env.MQTT_HOST || '172.24.20.228', port = Number(env.MQTT_PORT || 1883);
  let id = FIXED_ID;
  if (idFile) try { id = JSON.parse(readFileSync(idFile, 'utf8')).id || FIXED_ID; } catch { /* none yet */ }
  const connect = mqttConnect ?? (await import('mqtt')).default.connect;
  const pub = createRemoteSensors({
    prefix: cfg.prefix, discoveryPrefix: cfg.discoveryPrefix, id, log,
    connect: (opts) => connect(`mqtt://${host}:${port}`, { ...opts, username: user, password: pass, clientId: `neeo-brain-${id}-${Math.floor(Date.now() / 1000)}`, connectTimeout: 10_000 })
  }).start();
  feed.attach(pub, (next) => { if (pub.setId(next) && idFile) try { writeAtomic(idFile, JSON.stringify({ id: next })); } catch { /* read-only */ } }, state);
  setInterval(feed.tick, 5000).unref();
  log(`publishing to ${host}:${port} as device neeo_${id} (topics ${cfg.prefix}/remote/...)`);
  return pub;
}
