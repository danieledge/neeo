// npm test     The speed work of 21 Dec: each change that can be checked off the remote, in a scratch copy of the code
// with the fake house (test/snapshot/fake-house.mjs, offline and dry). The checks themselves are in
// test/snapshot/perf.mjs; the pure ones (LZ4, settings cache) are here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { at, scratch } from './snapshot/scratch.mjs';

const NATIVE = 'warmup icons shapes jpeg rgb3 native overtext applogos overdisc fwv2 fwinfo adaptive pickup doorbell scenes smartkeys heroart neutral dither volbar upnext predict';

/** Run checks in one child process; options = the ui-options words, scenario as fake-house.mjs knows them. */
function perf(checks, { options = NATIVE, scenario = 'music', config = at('config.example.yaml'), env = {} } = {}) {
  const root = scratch({ config: { 'config.yaml': config }, options, fw: 'v6' });
  try {
    const out = execFileSync(process.execPath, [at('test', 'snapshot', 'perf.mjs')], {
      env: { PATH: process.env.PATH, HOME: root, TZ: 'Europe/London', LANG: 'C.UTF-8', NEEO_DRYRUN: '1', NEEO_THEME: 'night',
        MA_URL: 'http://ma.example', MA_TOKEN: 'perf', ATV_BRIDGE_URL: 'http://atv.example', HA_DASH_URL: 'http://hadash.example',
        SNAP_ROOT: root, SNAP_SCENARIO: scenario, SNAP_TIME: String(Date.parse('2026-12-20T20:30:00Z')), PERF_CHECKS: checks.join(','), ...env },
      cwd: root, encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe']
    });
    const r = JSON.parse(out.trim().split('\n').pop());
    for (const [k, v] of Object.entries(r.results)) if (v?.error) throw new Error(`${k}: ${v.error}`);
    return r;
  } catch (e) { if (e.stdout != null) throw new Error(`perf ${checks} failed (${e.status}): ${e.stdout}\n${e.stderr}`); throw e; }
  finally { rmSync(root, { recursive: true, force: true }); }
}

test('3: the Firmware screen pings the remote only while it is shown', () => {
  const { results } = perf(['fwping']);
  assert.equal(results.fwping.pingsWhileOnHome, 0, 'uiWarm or a poll on Home ran the ping');
  assert.equal(results.fwping.pingsOnFw, 1, 'the Firmware screen did not ping');
});
