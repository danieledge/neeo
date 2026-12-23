// Round 2, item 21: Status's "what is off, and why": one list from what the server already knows, so a newcomer sees what is
// missing without reading each card. Pure: the caller passes the facts.
/** facts: { ha, ma: { used, connected }, atv, mqtt, live (a sentence or null), words: { native, scenes, doorbell, smartkeys },
 *  dock: { enabled, mode? (the dock mode the remote gets: screen | awake | sleep) }, fw (number, 0 = stock / not known), hasCameras } -> [{ what, why }] */
export function whatsOff(f) {
  const off = [];
  if (!f.ha?.connected) off.push({ what: 'Home Assistant', why: f.haConfigured === false ? 'HA_URL / HA_TOKEN are not set in the environment' : 'not connected: lights, climate and the pickers on the setup page have nothing to read' });
  if (!f.ma?.used) off.push({ what: 'Music Assistant', why: 'not used (MA_URL / MA_TOKEN and a music setup in the config switch it on)' });
  else if (!f.ma.connected) off.push({ what: 'Music Assistant', why: 'configured but not connected' });
  if (f.atv === 'none') off.push({ what: 'Apple TV', why: 'no apple_tv section in the config: no Apple TV screen' });
  else if (!f.atv) off.push({ what: 'Apple TV bridge', why: 'no bridge address (ATV_BRIDGE_URL or apple_tv.bridge_url): the Apple TV goes through Home Assistant only, slower and with less on screen' });
  if (f.mqtt && !f.mqtt.on) off.push({ what: 'MQTT / Home Assistant device', why: f.mqtt.why });
  else if (f.mqtt && !f.mqtt.connected) off.push({ what: 'MQTT / Home Assistant device', why: `not connected to the broker${f.mqtt.error ? `: ${f.mqtt.error}` : ''}` });
  if (f.live) off.push({ what: 'Live camera', why: f.live });
  const w = f.words ?? {};
  if (!w.native) off.push({ what: 'Option words', why: (f.fw ?? 0) >= 2 ? 'data/brain/ui-options does not have native: the remote shows the plain layout (remove the file for the newer layout\'s default words, or add native, scenes, doorbell, smartkeys)' : 'the plain layout: the newer one (native, scenes, doorbell, smartkeys) needs patched firmware v2 or later; with no data/brain/ui-options file it is then on by default' });
  else {
    const missing = ['scenes', 'doorbell', 'smartkeys'].filter((k) => !w[k]);
    if (missing.length) off.push({ what: 'Option words', why: `native is on; not loaded: ${missing.join(', ')}` });
  }
  if (!f.dock?.enabled) off.push({ what: 'Docked screen', why: 'remote.dock_screen is not enabled in the config' });
  else if (f.dock.mode && f.dock.mode !== 'screen' && f.fw >= 18) off.push({ what: 'Docked screen', why: `the dock mode is ${f.dock.mode === 'awake' ? 'Awake' : 'Sleep'} (the remote's Settings > Dock, or Remote settings below)` });
  else if ((f.fw ?? 0) < 18) off.push({ what: 'Docked screen', why: 'enabled, but it needs firmware v18' });
  if (!(f.fw > 0)) off.push({ what: 'Firmware', why: 'the remote runs the stock firmware: the patched builds add fonts, icons, speed, the live camera, the Wi-Fi move and the docked screen (README, firmware table)' });
  return off;
}
