// 25 Dec: the remote crashed building a 988 kB gui_xml (the roundfocus trial: one progressBar per pixel row of each
// focus frame's corners, 8 512 of them) and went into a boot loop; 236 kB is the normal size. This builds our screens
// from the example house with every option word in use and the newest firmware, and keeps them well under the
// server's limit (src/brain.js GUI_MAX), so a change that makes them balloon fails here, not on the remote.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { at, scratch } from './snapshot/scratch.mjs';

const WORDS = 'warmup icons shapes jpeg rgb3 native overtext applogos overdisc fwv2 fwinfo adaptive pickup doorbell scenes smartkeys heroart neutral dither volbar upnext predict varlocal roundfocus';

test('gui_xml: the screens of the example house with every option word stay under 400 kB (the remote crashed at 988 kB)', () => {
  const root = scratch({ config: { 'config.yaml': at('config.example.yaml') }, options: WORDS, fw: 'v21' });
  try {
    const prog = `globalThis.fetch = async () => { throw new Error('offline'); }; globalThis.WebSocket = class { constructor() { throw new Error('offline'); } };
      const ui = await import('./src/ui.js'); const x = ui.uiGuiXml({ keepTheme: true });
      console.log(JSON.stringify({ n: x.length, bars: (x.match(/<progressBar /g) ?? []).length })); process.exit(0);`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', prog], { cwd: root, env: { PATH: process.env.PATH, HOME: root, TZ: 'Europe/London' }, encoding: 'utf8', timeout: 60_000 });
    const line = r.stdout.trim().split('\n').filter((l) => l.startsWith('{')).pop();
    assert.ok(line, `no answer: ${r.stderr.slice(-600)}`);
    const { n, bars } = JSON.parse(line);
    assert.ok(n < 400_000, `gui_xml is ${n} bytes with every word (limit here 400 kB; the server refuses over 600 kB)`);
    assert.ok(bars < 1500, `${bars} progressBars (448 is normal)`);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
