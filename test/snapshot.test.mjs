// npm test     Screen snapshots: gui_xml, every screen's guidata content and the simulator's screens, rendered
// from a fake state (test/snapshot/render.mjs) and compared with a recorded baseline. Offline and dry-run: the code runs
// from a scratch copy of src/ with its own data/ folder, so the dev server's files are never read or written.
//
// Five suites:
//  - example: config.example.yaml (a made-up house). Baseline in test/snapshots/ (public, no house data in it).
//  - samsung: test/configs/samsung-ha-only.yaml (another made-up house, Phase 2: the Apple TV through Home Assistant
//             only, a Samsung TV on its own remote entity, no power sensor, IR). Baseline in test/snapshots-samsung/.
//  - two-rooms: test/configs/two-rooms-ha-music.yaml (Phase 3: two rooms, no Apple TV, the music through Home
//             Assistant, no cameras), with one more variant on its second room. Baseline in test/snapshots-two-rooms/.
//  - minimal: test/configs/minimal-lights.yaml (Phase 3: one room, lights and scenes only). test/snapshots-minimal/.
//  - house:   data/config.yaml (this house). Baseline in data/snapshots/ (git-ignored: it names our entities and rooms).
//             Skipped when there is no data/config.yaml.
// SNAP_UPDATE=1 records the baseline again (also done when a baseline is missing). SNAP_SUITE=house|example runs one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { REPO, at, scratch as makeScratch } from './snapshot/scratch.mjs';
// The option words of the house's remote (data/brain/ui-options, 20 Dec) without `fwinfo`: its screen pings the remote.
const NATIVE = 'warmup icons shapes jpeg rgb3 native overtext applogos overdisc fwv2 adaptive pickup doorbell scenes smartkeys heroart neutral dither volbar upnext predict';
const VARIANTS = [
  { name: 'plain-night-tv', options: '', theme: 'night', scenario: 'tv', time: '2026-12-20T21:05:00Z' },
  { name: 'native-night-music', options: NATIVE, theme: 'night', scenario: 'music', time: '2026-12-20T20:30:00Z', fw: 'v6' },
  { name: 'native-day-door', options: NATIVE, theme: 'day', scenario: 'door', time: '2026-12-20T14:00:00Z', fw: 'v6' }
];
const SUITES = [
  { name: 'example', baseline: at('test', 'snapshots'), ready: () => existsSync(at('config.example.yaml')) && existsSync(at('src', 'settings.js')), config: () => ({ 'config.yaml': at('config.example.yaml') }) },
  { name: 'samsung', baseline: at('test', 'snapshots-samsung'), ready: () => existsSync(at('test', 'configs', 'samsung-ha-only.yaml')), config: () => ({ 'config.yaml': at('test', 'configs', 'samsung-ha-only.yaml') }) },
  { name: 'two-rooms', baseline: at('test', 'snapshots-two-rooms'), ready: () => existsSync(at('test', 'configs', 'two-rooms-ha-music.yaml')), config: () => ({ 'config.yaml': at('test', 'configs', 'two-rooms-ha-music.yaml') }),
    more: [{ name: 'native-night-music-kitchen', options: NATIVE, theme: 'night', scenario: 'music', time: '2026-12-20T20:30:00Z', fw: 'v6', room: 1 }] },
  { name: 'minimal', baseline: at('test', 'snapshots-minimal'), ready: () => existsSync(at('test', 'configs', 'minimal-lights.yaml')), config: () => ({ 'config.yaml': at('test', 'configs', 'minimal-lights.yaml') }) },
  { name: 'house', baseline: at('data', 'snapshots'), ready: () => ['config.yaml', 'config.json', 'cameras.json'].some((f) => existsSync(at('data', f))),
    // config.yaml / .json: the house config; cameras.json / scenes.json: the house lists before Phase 1 (baseline only)
    config: () => Object.fromEntries(['config.yaml', 'config.json', 'cameras.json', 'scenes.json'].filter((f) => existsSync(at('data', f))).map((f) => [f, at('data', f)])) }
].filter((s) => !process.env.SNAP_SUITE || s.name === process.env.SNAP_SUITE);

/** A scratch tree: src/ copied, node_modules linked, a data/ of its own (test/snapshot/scratch.mjs). */
const scratch = (suite, v) => makeScratch({ config: suite.config(), options: v.options, fw: v.fw });
function render(suite, v) {
  const root = scratch(suite, v), out = path.join(root, 'out');
  // a clean environment: no HA / MA / bridge address or token of the real house reaches the child
  const env = { PATH: process.env.PATH, HOME: root, TZ: 'Europe/London', LANG: 'C.UTF-8', NEEO_DRYRUN: '1', NEEO_THEME: v.theme,
    MA_URL: 'http://ma.example', MA_TOKEN: 'snapshot', ATV_BRIDGE_URL: 'http://atv.example', HA_DASH_URL: 'http://hadash.example',
    SNAP_ROOT: root, SNAP_OUT: out, SNAP_SCENARIO: v.scenario, SNAP_TIME: String(Date.parse(v.time)), ...(v.room ? { SNAP_ROOM: String(v.room) } : {}) };
  let summary;
  try { summary = execFileSync(process.execPath, [at('test', 'snapshot', 'render.mjs')], { env, cwd: root, encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch (e) { rmSync(root, { recursive: true, force: true }); throw new Error(`render ${suite.name}/${v.name} failed (${e.status}): ${e.stdout}\n${e.stderr}`); }
  return { root, out, summary: JSON.parse(summary.trim().split('\n').pop()) };
}
const files = (dir, base = dir) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? files(path.join(dir, d.name), base) : [path.relative(base, path.join(dir, d.name))])) : []).sort();
function firstDiff(a, b) {
  const x = a.split('\n'), y = b.split('\n');
  for (let i = 0; i < Math.max(x.length, y.length); i++) if (x[i] !== y[i]) return `line ${i + 1}:\n  - ${String(y[i]).slice(0, 300)}\n  + ${String(x[i]).slice(0, 300)}`;
  return '';
}

for (const suite of SUITES) {
  for (const v of [...VARIANTS, ...(suite.more ?? [])]) {
    test(`snapshot ${suite.name}/${v.name}`, { skip: !suite.ready() && `no ${suite.name} config` }, (t) => {
      const { root, out, summary } = render(suite, v);
      try {
        assert.deepEqual(summary.violations, [], 'the render tried to reach the network or run a process');
        const base = path.join(suite.baseline, v.name);
        if (process.env.SNAP_UPDATE === '1' || !existsSync(base)) {
          rmSync(base, { recursive: true, force: true });
          cpSync(out, base, { recursive: true });
          t.diagnostic(`baseline recorded in ${path.relative(REPO, base)} (${files(base).length} files)`);
          return;
        }
        const got = files(out), want = files(base);
        assert.deepEqual(got, want, 'the set of screens changed');
        const diffs = [];
        for (const f of got) {
          const a = readFileSync(path.join(out, f), 'utf8'), b = readFileSync(path.join(base, f), 'utf8');
          if (a !== b) diffs.push(`${f} ${firstDiff(a, b)}`);
        }
        assert.equal(diffs.length, 0, `${diffs.length} file(s) differ from ${path.relative(REPO, base)}:\n${diffs.slice(0, 8).join('\n')}`);
      } finally { rmSync(root, { recursive: true, force: true }); }
    });
  }
}
