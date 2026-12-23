// npm test     The providers (src/providers/), one by one, with fakes: a recorder sink stands in for Home Assistant,
// Music Assistant, the Apple TV bridge and the NEEO brain, so every key's service call is checked offline. No config
// is loaded (the providers take theirs as arguments).
import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.fetch = async () => { throw new Error('offline (providers test)'); };
globalThis.WebSocket = class { constructor() { throw new Error('offline (providers test)'); } };
const { recorder } = await import('../src/providers/record.js');
const { createRoles } = await import('../src/providers/index.js');
const { haProvider } = await import('../src/providers/ha.js');
const { tvKeysProvider } = await import('../src/providers/tvkeys.js');
const { irProvider } = await import('../src/providers/ir.js');
const { neeoBrain } = await import('../src/providers/neeo_brain.js');
const { keyCommand, KEYS, STYLES } = await import('../src/providers/keys.js');

const cmd = (command, remote, extra = {}) => ({ via: 'ha', service: 'remote.send_command', data: { command, ...extra }, target: { entity_id: remote } });
const svc = (service, entity, data = {}) => ({ via: 'ha', service, data, target: { entity_id: entity } });
/** Roles over a recorder, with a made-up config; `over` replaces parts of it. */
function roles(over = {}, state = {}) {
  const rec = recorder({ reply: over.reply });
  const r = createRoles({
    cfg: {
      music: { player: 'den_speaker', volumeStep: 3 },
      appleTv: { remote: 'remote.den_apple_tv', media: 'media_player.den_apple_tv', volumePlayer: 'den_speaker', provider: 'ha', quickApps: [{ key: 'nf', name: 'Netflix', id: 'com.netflix.Netflix' }], ...over.appleTv },
      tvKeys: over.tvKeys ?? null,
      routes: { nav: 'apple_tv', transport: 'apple_tv', volume: 'music', power: 'apple_tv', ...over.routes },
      ir: over.ir ?? { devices: {}, provider: 'ha', brain: { host: '192.0.2.10', port: 3000 } }
    },
    sink: rec,
    state: { bridgeUsable: () => false, apps: () => [], playerVolume: () => 40, playerMuted: () => false, haAttr: () => undefined, ...state }
  });
  return { r, calls: rec.calls };
}

// ── key styles ───────────────────────────────────────────────────────
const EXPECT = {
  appletv: { up: 'up', down: 'down', left: 'left', right: 'right', ok: 'select', back: 'menu', home: 'home', play_pause: 'play_pause', fwd: 'skip_forward', rew: 'skip_backward', next: 'next', previous: 'previous', vol_up: 'volume_up', vol_down: 'volume_down' },
  samsung: { up: 'KEY_UP', down: 'KEY_DOWN', left: 'KEY_LEFT', right: 'KEY_RIGHT', ok: 'KEY_ENTER', back: 'KEY_RETURN', home: 'KEY_HOME', menu: 'KEY_MENU', play_pause: 'KEY_PLAY', pause: 'KEY_PAUSE', fwd: 'KEY_FF', rew: 'KEY_REWIND', vol_up: 'KEY_VOLUP', vol_down: 'KEY_VOLDOWN', mute: 'KEY_MUTE', ch_up: 'KEY_CHUP', ch_down: 'KEY_CHDOWN' },
  androidtv: { up: 'DPAD_UP', down: 'DPAD_DOWN', left: 'DPAD_LEFT', right: 'DPAD_RIGHT', ok: 'DPAD_CENTER', back: 'BACK', home: 'HOME', menu: 'MENU', play_pause: 'MEDIA_PLAY_PAUSE', fwd: 'MEDIA_FAST_FORWARD', rew: 'MEDIA_REWIND', next: 'MEDIA_NEXT', previous: 'MEDIA_PREVIOUS', vol_up: 'VOLUME_UP', vol_down: 'VOLUME_DOWN', mute: 'VOLUME_MUTE' }
};
for (const style of ['appletv', 'samsung', 'androidtv']) {
  test(`tv keys, style ${style}: every key resolves to its remote.send_command`, async () => {
    const remote = `remote.den_${style}`;
    const { r, calls } = roles({ tvKeys: { style, remote, map: {} }, routes: { nav: 'tv', transport: 'tv', volume: 'tv', power: 'tv' } });
    // through the controller's own names (atv:<arg>): menu = BACK, as the Apple TV names it
    const ARG = { back: 'menu', vol_up: 'vol+', vol_down: 'vol-' };
    for (const [key, want] of Object.entries(EXPECT[style])) {
      calls.length = 0;
      if (key === 'menu') await r.tv.press('menu'); // the controller's atv:menu is BACK (the Apple TV's name for it)
      else await r.key(ARG[key] ?? key);
      assert.deepEqual(calls, [cmd(want, remote)], `${style} ${key}`);
    }
    calls.length = 0;
    await r.key('up', true);
    assert.deepEqual(calls, [cmd(EXPECT[style].up, remote, { hold_secs: 1 })], 'hold');
    calls.length = 0;
    await r.power(true); await r.power(false);
    assert.deepEqual(calls, [svc('remote.turn_on', remote), svc('remote.turn_off', remote)], 'power');
  });
}

test('tv keys, style appletv: Control Centre and the app switcher as the controller always sent them', async () => {
  const remote = 'remote.den_apple_tv';
  const rec = recorder();
  const t = tvKeysProvider({ cfg: { style: 'appletv', remote, map: {} }, haP: haProvider(recorder()) });
  const t2 = tvKeysProvider({ cfg: { style: 'appletv', remote, map: {} }, haP: haProvider(rec) });
  await t2.press('cc', true); await t2.press('apps', true);
  assert.deepEqual(rec.calls, [cmd('home_hold', remote), cmd(['home', 'home'], remote, { delay_secs: 0.15 })]);
  assert.equal(t.has('mute'), false); // the Apple TV has no mute
  assert.throws(() => t.press('mute'), /has no key mute/);
});

test('tv keys, style custom: only the map, names or full actions; power_on / power_off from the map', async () => {
  const rec = recorder();
  const t = tvKeysProvider({ cfg: { style: 'custom', remote: 'remote.den_lg', map: { up: 'Up', ok: 'Enter', vol_up: ['VolUp', 'VolUp'], guide: { action: 'script.turn_on', target: 'script.den_guide' }, power_on: 'PowerOn', power_off: { action: 'switch.turn_off', target: 'switch.den_tv_plug' } } }, haP: haProvider(rec) });
  await t.press('up'); await t.press('ok'); await t.press('vol_up'); await t.press('guide'); await t.power(true); await t.power(false);
  assert.deepEqual(rec.calls, [cmd('Up', 'remote.den_lg'), cmd('Enter', 'remote.den_lg'), cmd(['VolUp', 'VolUp'], 'remote.den_lg'),
    svc('script.turn_on', 'script.den_guide'), cmd('PowerOn', 'remote.den_lg'), svc('switch.turn_off', 'switch.den_tv_plug')]);
  assert.throws(() => t.press('down'), /has no key down/);
  // a map entry overrides a style's own name
  assert.deepEqual(keyCommand('samsung', 'apps', { apps: 'KEY_HOME' }), { command: 'KEY_HOME', data: {} });
});

test('every style names only known keys', () => {
  for (const [style, map] of Object.entries(STYLES)) for (const k of Object.keys(map)) assert.ok(KEYS.includes(k), `${style}.${k}`);
});

// ── the Apple TV role ────────────────────────────────────────────────
test('apple_tv through Home Assistant: keys, power, apps by name, pause', async () => {
  const { r, calls } = roles();
  await r.key('ok'); await r.key('menu'); await r.key('cc', true); await r.power(true);
  await r.appleTv.launch('com.netflix.Netflix'); await r.appleTv.launch('Disney+'); await r.appleTv.pause();
  assert.deepEqual(calls, [cmd('select', 'remote.den_apple_tv'), cmd('menu', 'remote.den_apple_tv'), cmd('home_hold', 'remote.den_apple_tv'), svc('remote.turn_on', 'remote.den_apple_tv'),
    svc('media_player.select_source', 'media_player.den_apple_tv', { source: 'Netflix' }), svc('media_player.select_source', 'media_player.den_apple_tv', { source: 'Disney+' }),
    svc('media_player.media_pause', 'media_player.den_apple_tv')]);
});

test('apple_tv through the bridge while it is up, Home Assistant while it is down', async () => {
  let up = true;
  const { r, calls } = roles({ appleTv: { provider: 'appletv' } }, { bridgeUsable: () => up, apps: () => [{ name: 'Netflix', id: 'com.netflix.Netflix' }] });
  await r.key('ok'); await r.key('menu', true); await r.key('cc'); await r.power(false); await r.appleTv.launch('com.netflix.Netflix');
  assert.deepEqual(calls, [
    { via: 'bridge', path: '/command', body: { name: 'select', hold: false } }, { via: 'bridge', path: '/command', body: { name: 'menu', hold: true } },
    { via: 'bridge', path: '/command', body: { name: 'home', hold: true } }, { via: 'bridge', path: '/power', body: { on: false } },
    { via: 'bridge', path: '/launch', body: { id: 'com.netflix.Netflix' } }]);
  up = false; calls.length = 0;
  await r.key('ok'); await r.appleTv.launch('com.netflix.Netflix');
  assert.deepEqual(calls, [cmd('select', 'remote.den_apple_tv'), svc('media_player.select_source', 'media_player.den_apple_tv', { source: 'Netflix' })]);
  // provider ha: the bridge is never used, even when it would be up
  const ha = roles({ appleTv: { provider: 'ha' } }, { bridgeUsable: () => true });
  await ha.r.key('ok');
  assert.deepEqual(ha.calls, [cmd('select', 'remote.den_apple_tv')]);
});

// ── routes ───────────────────────────────────────────────────────────
test('routes: volume to music (default), a media_player, IR or nowhere; power to an entity', async () => {
  const m = roles();
  await m.r.volume(1); await m.r.volume(-1); await m.r.volume(0);
  assert.deepEqual(m.calls, [{ via: 'ma', command: 'players/cmd/volume_set', args: { player_id: 'den_speaker', volume_level: 43 } },
    { via: 'ma', command: 'players/cmd/volume_set', args: { player_id: 'den_speaker', volume_level: 40 } }, // from the 43 just sent (volStep)
    { via: 'ma', command: 'players/cmd/volume_mute', args: { player_id: 'den_speaker', muted: true } }]);
  const mp = roles({ routes: { volume: 'media_player.den_soundbar', power: 'switch.den_tv_plug', transport: 'media_player.den_soundbar' } }, { haAttr: (id, k) => (k === 'is_volume_muted' ? true : undefined) });
  await mp.r.volume(1); await mp.r.volume(0); await mp.r.power(true); await mp.r.key('play_pause'); await mp.r.key('fwd');
  assert.deepEqual(mp.calls, [svc('media_player.volume_up', 'media_player.den_soundbar'), svc('media_player.volume_mute', 'media_player.den_soundbar', { is_volume_muted: false }),
    svc('switch.turn_on', 'switch.den_tv_plug'), svc('media_player.media_play_pause', 'media_player.den_soundbar'), svc('media_player.media_next_track', 'media_player.den_soundbar')]);
  const none = roles({ routes: { volume: 'none', nav: 'none' } });
  assert.deepEqual(await none.r.volume(1), { ok: true, note: 'volume: not routed' });
  await none.r.key('up');
  assert.deepEqual(none.calls, []);
  const ir = roles({ routes: { volume: 'ir:amp', power: 'ir:amp' }, ir: { provider: 'ha', devices: { amp: { template: 'amp', target: 'remote.den_ir', device: 'amp', commands: {} } } } });
  await ir.r.volume(1); await ir.r.volume(0); await ir.r.power(true);
  const amp = (c) => cmd(c, 'remote.den_ir', { device: 'amp' });
  assert.deepEqual(ir.calls, [amp('volume_up'), amp('mute'), amp('power_on')]);
  await assert.rejects(roles().r.key('nonsense'), /unknown key/);
  await assert.rejects(roles({ routes: { nav: 'tv' } }).r.key('up'), /no tv.keys/);
});

// ── IR ───────────────────────────────────────────────────────────────
test('IR via ha: template names, own names, full actions, power_on / power toggle', async () => {
  const rec = recorder();
  const ir = irProvider({ provider: 'ha', defaultProvider: 'ha', haP: haProvider(rec), sink: rec, devices: {
    tv: { template: 'tv', target: 'remote.den_broadlink', device: 'tv', commands: { netflix: 'app_netflix' } },
    fan: { target: 'remote.den_broadlink', device: 'fan', commands: { power: 'toggle', boost: { action: 'script.turn_on', target: 'script.den_fan_boost' }, raw: { data: { command: 'b64:JgBQAAAB', device: 'fan' } } } }
  } });
  await ir.send('tv', 'power_on'); await ir.key('tv', 'vol_up'); await ir.key('tv', 'fwd'); await ir.send('tv', 'netflix');
  await ir.power('fan', true); await ir.send('fan', 'boost'); await ir.send('fan', 'raw');
  const b = (device, command) => cmd(command, 'remote.den_broadlink', { device });
  assert.deepEqual(rec.calls, [b('tv', 'power_on'), b('tv', 'volume_up'), b('tv', 'fast_forward'), b('tv', 'app_netflix'), b('fan', 'toggle'),
    svc('script.turn_on', 'script.den_fan_boost'), b('fan', 'b64:JgBQAAAB')]);
  assert.throws(() => ir.send('tv', 'teleport'), /no command teleport/);
  assert.throws(() => ir.send('toaster', 'power'), /no IR device toaster/);
  assert.deepEqual(ir.resolve('tv', 'mute'), { provider: 'ha', action: 'remote.send_command', target: 'remote.den_broadlink', data: { device: 'tv', command: 'mute' } });
});

test('IR via neeo_brain: macros by name or key, recipes, NEEO macro names from the template (untested on a real brain)', async () => {
  const PROJECT = { rooms: { 11: { key: '11', name: 'Den', devices: { 22: { key: '22', name: 'Amplifier', macros: { 33: { key: '33', name: 'POWER ON' }, 34: { key: '34', name: 'VOLUME UP' }, 35: { key: '35', label: 'Input HDMI 2' } } } }, recipes: { 44: { key: '44', name: 'Watch TV' } } } } };
  const rec = recorder({ reply: (c) => (c.url.endsWith('/v1/projects/home') ? JSON.stringify(PROJECT) : '') });
  const ir = irProvider({ defaultProvider: 'neeo_brain', brain: { host: '192.0.2.10', port: 3000 }, haP: haProvider(rec), sink: rec, devices: {
    amp: { template: 'amp', room: 'Den', device: 'Amplifier', commands: { hdmi2: 'input hdmi 2', tv: { recipe: 'Watch TV' } } },
    keyed: { room: '11', device: '22', commands: { on: '33' } }
  } });
  const B = 'http://192.0.2.10:3000/v1/projects/home';
  assert.deepEqual(ir.resolve('amp', 'volume_up'), { provider: 'neeo_brain', room: 'Den', device: 'Amplifier', macro: 'VOLUME UP' });
  await ir.send('amp', 'power_on'); await ir.key('amp', 'vol_up'); await ir.send('amp', 'hdmi2'); await ir.send('amp', 'tv'); await ir.send('keyed', 'on');
  assert.deepEqual(rec.calls.map((c) => c.url), [B, `${B}/rooms/11/devices/22/macros/33/trigger`, `${B}/rooms/11/devices/22/macros/34/trigger`,
    `${B}/rooms/11/devices/22/macros/35/trigger`, `${B}/rooms/11/recipes/44/execute`, `${B}/rooms/11/devices/22/macros/33/trigger`]);
  assert.ok(rec.calls.every((c) => c.via === 'http' && c.method === 'GET'));
  // a name the brain does not have: the project is read again once, then a clear error
  rec.calls.length = 0;
  await assert.rejects(ir.send('amp', 'mute'), /no macro "MUTE TOGGLE" on "Amplifier" in room "Den"/);
  assert.deepEqual(rec.calls.map((c) => c.url), [B]);
  const cat = await neeoBrain({ sink: rec, host: '192.0.2.10' }).catalogue();
  assert.deepEqual(cat[0].devices[0].macros.map((m) => m.name), ['POWER ON', 'VOLUME UP', 'Input HDMI 2']);
  assert.deepEqual(cat[0].recipes, [{ name: 'Watch TV', key: '44' }]);
});

test('music_assistant: commands on the room player, the queue and grouping', async () => {
  const { r, calls } = roles();
  await r.music.cmd('play_pause'); await r.music.setShuffle('den_speaker', true); await r.music.join('den_speaker', ['study']); await r.music.playMedia('den_speaker', 'x://1', 'replace', '7');
  assert.deepEqual(calls, [{ via: 'ma', command: 'players/cmd/play_pause', args: { player_id: 'den_speaker' } },
    { via: 'ma', command: 'player_queues/shuffle', args: { queue_id: 'den_speaker', shuffle_enabled: true } },
    { via: 'ma', command: 'players/cmd/set_members', args: { target_player: 'den_speaker', player_ids_to_add: ['study'] } },
    { via: 'ma', command: 'player_queues/play_media', args: { queue_id: 'den_speaker', media: 'x://1', option: 'replace', start_item: '7' } }]);
});

test('NEEO_DRYRUN=1: the real sink logs every call and sends nothing', async () => {
  process.env.NEEO_CONFIG = new URL('../config.example.yaml', import.meta.url).pathname; // the sink loads the config
  process.env.NEEO_DRYRUN = '1';
  const { sink, setSink } = await import('../src/providers/sink.js');
  const { ha } = await import('../src/ha.js');
  ha.call = () => { throw new Error('Home Assistant must not be called in a dry run'); };
  const lines = [], log = console.log;
  console.log = (...a) => lines.push(a.join(' '));
  try {
    setSink(null);
    const r = createRoles({ cfg: { music: { player: 'p', volumeStep: 3 }, appleTv: { remote: 'remote.x_apple_tv', media: 'media_player.x', volumePlayer: 'p', provider: 'ha' }, tvKeys: { style: 'samsung', remote: 'remote.x_tv' }, routes: { nav: 'tv', transport: 'tv', volume: 'tv', power: 'tv' }, ir: { devices: { amp: { template: 'amp', target: 'remote.x_ir', device: 'amp', commands: {} } }, provider: 'ha', brain: { host: '192.0.2.10' } } },
      sink, state: { bridgeUsable: () => false, apps: () => [], playerVolume: () => 0, playerMuted: () => false, haAttr: () => undefined } });
    await r.key('up'); await r.volume(1); await r.ir.send('amp', 'power_on'); await sink.ma('players/cmd/play', { player_id: 'p' }); await sink.http('GET', 'http://192.0.2.10:3000/v1/projects/home');
  } finally { console.log = log; delete process.env.NEEO_DRYRUN; }
  assert.deepEqual(lines, [
    '[dry-run] ha remote.send_command {"command":"KEY_UP"} -> "remote.x_tv"', '[dry-run] ha remote.send_command {"command":"KEY_VOLUP"} -> "remote.x_tv"',
    '[dry-run] ha remote.send_command {"device":"amp","command":"power_on"} -> "remote.x_ir"', '[dry-run] ma players/cmd/play {"player_id":"p"}',
    '[dry-run] http GET http://192.0.2.10:3000/v1/projects/home']);
});

// Q7 (21 Dec): MA player commands wait 5 s, everything else 15 s
test('Music Assistant: players/cmd/* time out after 5 s, other calls after 15 s', async () => {
  const { maTimeout } = await import('../src/ma.js');
  assert.equal(maTimeout('players/cmd/play'), 5000);
  assert.equal(maTimeout('players/cmd/volume_set'), 5000);
  assert.equal(maTimeout('player_queues/play_media'), 15000);
  assert.equal(maTimeout('music/search'), 15000);
});

// Q8 (21 Dec): every HA / MA action says how long it took
test('sink: timed() writes "run X done in N ms" or "failed", and hands the promise back unchanged', async () => {
  const { timed, setSinkLog } = await import('../src/providers/sink.js');
  const lines = []; setSinkLog((l) => lines.push(l));
  assert.equal(await timed('ha light.turn_on light.desk', Promise.resolve(7)), 7);
  await assert.rejects(timed('ma players/cmd/play', Promise.reject(new Error('timed out'))), /timed out/);
  await new Promise((r) => setImmediate(r));
  setSinkLog(null);
  assert.match(lines[0], /^run ha light\.turn_on light\.desk done in \d+ ms$/);
  assert.match(lines[1], /^run ma players\/cmd\/play failed in \d+ ms: timed out$/);
});

test('tv keys: a key mapped to { event } presses that Home Assistant device trigger, no call of ours', async () => {
  const rec = recorder(), fired = [];
  const t = tvKeysProvider({ cfg: { style: 'samsung', remote: 'remote.made_up_tv', map: { info: { event: 'info_key' } } }, haP: haProvider(rec), events: { fire: (n) => { fired.push(n); return true; } } });
  assert.equal(t.has('info'), true);
  await t.press('info');
  assert.deepEqual(fired, ['info_key']);
  assert.deepEqual(rec.calls, []);
});
