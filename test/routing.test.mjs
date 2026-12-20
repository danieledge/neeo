// npm test     Routing (Phase 2, providers): every remote key and controller action, pressed in a scratch copy of the
// code with the house faked, and the calls it would make recorded at the transport (test/snapshot/route.mjs). Offline
// and dry: Home Assistant, Music Assistant, the Apple TV bridge and the NEEO brain are fakes; nothing leaves the process.
//
//  - before / after: the same keys and actions on the code from before Phase 2 (git PHASE1) and on this code make the
//    same calls, for the example house (its Phase 2 fields left out, as the old code does not know them) and, when
//    data/config.yaml is there, for this house. Two states each: TV on with the bridge up, TV off with it down.
//  - samsung: the made-up house of test/configs/samsung-ha-only.yaml (Apple TV through HA only, a Samsung TV for POWER
//    and VOL, IR through HA and the stock brain): each key lands on the right service.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync, mkdtempSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse, stringify } from 'yaml';
import { at, scratch } from './snapshot/scratch.mjs';

const PHASE1 = 'a655762'; // the last commit before the providers
const ENV = { PATH: process.env.PATH, TZ: 'Europe/London', LANG: 'C.UTF-8', MA_URL: 'http://ma.example', MA_TOKEN: 'routing', ATV_BRIDGE_URL: 'http://atv.example' };

function route({ config, src, scenario, extra = false }) {
  const root = scratch({ config, src });
  try {
    const out = execFileSync(process.execPath, [at('test', 'snapshot', 'route.mjs')], {
      env: { ...ENV, HOME: root, ROUTE_ROOT: root, ROUTE_SCENARIO: scenario, ...(extra ? { ROUTE_EXTRA: '1' } : {}) },
      cwd: root, encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe']
    });
    const r = JSON.parse(out.trim().split('\n').pop());
    assert.deepEqual(r.violations, [], 'the harness tried to reach the network or run a process');
    return r.rows;
  } catch (e) { if (e.stdout != null) throw new Error(`route ${scenario} failed (${e.status}): ${e.stdout}\n${e.stderr}`); throw e; }
  finally { rmSync(root, { recursive: true, force: true }); }
}

/** The src/ of the commit before Phase 2, from git (null when git or the commit is not there). */
function oldSrc() {
  const dir = mkdtempSync(path.join(tmpdir(), 'neeo-phase1-'));
  try {
    const tar = execFileSync('git', ['-C', at(), 'archive', PHASE1, 'src'], { maxBuffer: 64 << 20 });
    execFileSync('tar', ['-x', '-C', dir], { input: tar });
    return { dir, src: path.join(dir, 'src') };
  } catch { rmSync(dir, { recursive: true, force: true }); return null; }
}
/** A config without the Phase 2 fields (providers, tv keys / routes / entity, ir, ir steps), for the old code. */
function phase1Config(file, dir) {
  const c = parse(readFileSync(file, 'utf8'));
  delete c.providers; delete c.ir;
  if (c.tv) { delete c.tv.keys; delete c.tv.routes; delete c.tv.entity; }
  for (const s of c.house_scenes ?? []) s.steps = s.steps.filter((x) => x.do !== 'ir');
  const out = path.join(dir, 'config.yaml');
  writeFileSync(out, stringify(c));
  return out;
}
const show = (rows) => rows.map((r) => `${r.input} -> ${r.error ? `ERROR ${r.error}` : JSON.stringify(r.calls)}`).join('\n');

const old = oldSrc();
const HOUSES = [
  { name: 'example', file: at('config.example.yaml') },
  { name: 'house', file: at('data', 'config.yaml') }
];
for (const h of HOUSES) {
  for (const scenario of ['tv-on-bridge', 'tv-off-ha']) {
    test(`routing ${h.name}/${scenario}: the same calls as before Phase 2`, { skip: (!existsSync(h.file) && `no ${h.name} config`) || (!old && `no git commit ${PHASE1}`) }, () => {
      const dir = mkdtempSync(path.join(tmpdir(), 'neeo-cfg-'));
      try {
        const cfg = phase1Config(h.file, dir);
        const before = route({ config: { 'config.yaml': cfg }, src: old.src, scenario });
        const after = route({ config: { 'config.yaml': cfg }, scenario });
        assert.ok(before.length > 60, 'too few rows');
        assert.ok(before.some((r) => r.calls.length), 'nothing was called at all');
        assert.equal(show(after), show(before));
        // and with the Phase 2 fields left in (the example's tv.keys, ir ...): defaults route as before
        if (h.name === 'example') {
          const full = route({ config: { 'config.yaml': h.file }, scenario });
          const same = (r) => !/^hscene:movie$/.test(r.input); // the example's Movie scene gained an IR step
          assert.equal(show(full.filter(same)), show(before.filter(same)));
        }
      } finally { rmSync(dir, { recursive: true, force: true }); }
    });
  }
}
test.after(() => { if (old) rmSync(old.dir, { recursive: true, force: true }); });

// ── the made-up Samsung house ────────────────────────────────────────
const SAMSUNG = at('test', 'configs', 'samsung-ha-only.yaml');
const ha = (service, data, entity) => ({ via: 'ha', service, data, target: { entity_id: entity } });
const BRAIN = 'http://192.0.2.10:3000/v1/projects/home';

test('routing samsung/tv-on: every key goes where tv.routes sends it', () => {
  const rows = route({ config: { 'config.yaml': SAMSUNG }, scenario: 'tv-on-ha', extra: true });
  const by = Object.fromEntries(rows.map((r) => [r.input, r]));
  const calls = (k) => { assert.ok(by[k], `no row ${k}`); assert.equal(by[k].error, null, `${k}: ${by[k].error}`); return by[k].calls; };
  const atv = (cmd, extra = {}) => [ha('remote.send_command', { command: cmd, ...extra }, 'remote.den_apple_tv')];
  const tv = (cmd) => [ha('remote.send_command', { command: cmd }, 'remote.den_samsung')];
  // arrows, OK, BACK, MENU, transport: the Apple TV through Home Assistant (no bridge), apple_tv command names
  for (const [k, c] of [['zza.up', 'up'], ['zza.down', 'down'], ['zza.left', 'left'], ['zza.right', 'right'], ['zza.ok', 'select'], ['zza.back', 'menu'],
    ['zza.home', 'home'], ['zza.play', 'play_pause'], ['zza.fwd', 'skip_forward'], ['zza.rew', 'skip_backward'], ['zzmn.home', 'home'], ['zzbk.home', 'menu'],
    ['zzh.chu', 'skip_forward'], ['zzh.chd', 'skip_backward']]) assert.deepEqual(calls(k), atv(c), k);
  assert.deepEqual(calls('zza.cc'), atv('home_hold'));
  assert.deepEqual(calls('zzah.up'), atv('up', { hold_secs: 1 }));
  assert.deepEqual(calls('zzah.back'), atv('menu', { hold_secs: 1 }));
  assert.deepEqual(calls('atv:apps'), atv(['home', 'home'], { delay_secs: 0.15 }));
  // apps by name through the media_player's source list (HA knows no bundle ids)
  assert.deepEqual(calls('zza.app.netflix'), [ha('media_player.select_source', { source: 'Netflix' }, 'media_player.den_apple_tv')]);
  assert.deepEqual(calls('atv.app:com.google.ios.youtube'), [ha('media_player.select_source', { source: 'YouTube' }, 'media_player.den_apple_tv')]);
  // POWER and VOL: the Samsung's own remote (samsung key names); the TV is on, so POWER switches it off
  assert.deepEqual(calls('zzpower'), [ha('remote.turn_off', {}, 'remote.den_samsung')]);
  assert.deepEqual(calls('zzvolup'), tv('KEY_VOLUP'));
  assert.deepEqual(calls('zzvoldn'), tv('KEY_VOLDOWN'));
  assert.deepEqual(calls('zzmute'), tv('KEY_MUTE'));
  assert.deepEqual(calls('tv.vol+'), tv('KEY_VOLUP'));
  // IR through Home Assistant: remote.send_command on the blaster, under the device's learned names
  const bar = (cmd) => [ha('remote.send_command', { device: 'soundbar', command: cmd }, 'remote.den_broadlink')];
  assert.deepEqual(calls('ir:soundbar:power_on'), bar('power_on'));
  assert.deepEqual(calls('ir:soundbar:volume_up'), bar('volume_up'));
  assert.deepEqual(calls('ir:soundbar:input_tv'), bar('hdmi_arc'));
  // IR through the stock brain: names looked up in its project, then the macro triggered / the recipe executed
  // (the project is read once, by the first call that needs a name: the Movie scene's recipe, run earlier)
  assert.deepEqual(rows.flatMap((r) => r.calls).filter((c) => c.url === BRAIN).length, 1);
  assert.deepEqual(calls('ir:projector:power_on'), [{ via: 'http', method: 'GET', url: `${BRAIN}/rooms/1001/devices/2002/macros/3001/trigger` }]);
  assert.deepEqual(calls('ir:projector:power_off'), [{ via: 'http', method: 'GET', url: `${BRAIN}/rooms/1001/devices/2002/macros/3002/trigger` }]);
  assert.deepEqual(calls('ir:projector:lens'), [{ via: 'http', method: 'GET', url: `${BRAIN}/rooms/1001/devices/2002/macros/3009/trigger` }]);
  assert.deepEqual(calls('ir:projector:cinema'), [{ via: 'http', method: 'GET', url: `${BRAIN}/rooms/1001/recipes/4001/execute` }]);
  assert.match(by['ir:projector:volume_up'].error, /no command volume_up/);
  // house scenes: the TV already on (no power step); the IR steps in order
  assert.deepEqual(calls('hscene:movie'), [
    ha('light.turn_off', {}, 'light.den_ceiling'), ha('light.turn_on', { brightness_pct: 100 }, 'light.den_lamp'),
    ...bar('power_on'), { via: 'http', method: 'GET', url: BRAIN }, { via: 'http', method: 'GET', url: `${BRAIN}/rooms/1001/recipes/4001/execute` }]);
  const night = calls('hscene:night');
  assert.deepEqual(night.slice(-3), [ha('remote.turn_off', {}, 'remote.den_samsung'), ...bar('power_off'), ha('light.turn_off', {}, ['light.den_ceiling'])]);
  // the rest is plain Home Assistant
  assert.deepEqual(calls('light:light.den_ceiling:50'), [ha('light.turn_on', { brightness_pct: 50 }, 'light.den_ceiling')]);
  assert.deepEqual(calls('scene:scene.den_cinema'), [ha('scene.turn_on', {}, 'scene.den_cinema')]);
  assert.deepEqual(calls('door.say:0'), [ha('text.set_value', { value: 'COMING' }, 'text.den_doorbell_message')]);
  assert.deepEqual(calls('door.say:1'), [ha('select.select_option', { option: 'LEAVE PACKAGE AT DOOR' }, 'select.den_doorbell_message')]);
  // nothing went to the bridge (Home Assistant only), and every row ran without an error but the one above
  assert.deepEqual(rows.flatMap((r) => r.calls).filter((c) => c.via === 'http' && !c.url.startsWith(BRAIN)), []);
  assert.deepEqual(rows.filter((r) => r.error && r.input !== 'ir:projector:volume_up').map((r) => `${r.input}: ${r.error}`), []);
});

test('routing samsung/tv-off: POWER switches the Samsung on; VOL goes back to the music', () => {
  const rows = route({ config: { 'config.yaml': SAMSUNG }, scenario: 'tv-off-ha' });
  const by = Object.fromEntries(rows.map((r) => [r.input, r]));
  assert.deepEqual(by.zzpower.calls, [ha('remote.turn_on', {}, 'remote.den_samsung')]);
  assert.deepEqual(by.zzvolup.actions.length, 1);
  assert.match(by.zzvolup.actions[0], /^music\.vol:\d+$/);
  assert.equal(by.zzvolup.calls[0].command, 'players/cmd/volume_set');
  // the Movie scene switches the TV on first, through its route
  assert.deepEqual(by['hscene:movie'].calls.slice(2, 3), [ha('remote.turn_on', {}, 'remote.den_samsung')]);
});
