// npm test     What a NEW install gets when a switch file is missing (src/defaults.js); an install with the file keeps it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DEFAULT_UI_WORDS, uiWordsWhenMissing, radioWhenMissing, fwAutoModeOf, markFreshFwAuto } from '../src/defaults.js';

test('defaults: ui-options missing: the newer layout words from firmware v2, none on stock / unknown', () => {
  for (const w of ['native', 'scenes', 'smartkeys', 'doorbell']) assert.ok(DEFAULT_UI_WORDS.includes(w), w);
  for (const w of ['warmup', 'predict', 'overtext', 'dither', 'fwinfo', 'dryrun']) assert.ok(!DEFAULT_UI_WORDS.includes(w), w);
  assert.deepEqual(uiWordsWhenMissing(0), []); assert.deepEqual(uiWordsWhenMissing(1), []);
  assert.equal(uiWordsWhenMissing(2), DEFAULT_UI_WORDS); assert.equal(uiWordsWhenMissing(18), DEFAULT_UI_WORDS);
});

test('defaults: radio missing: on unless standalone', () => {
  assert.equal(radioWhenMissing(false), true); assert.equal(radioWhenMissing(true), false);
});

test('defaults: fw-auto: missing = on (an existing install as before); ask only on a fresh data dir', () => {
  assert.equal(fwAutoModeOf(null), 'on'); assert.equal(fwAutoModeOf('on\n'), 'on'); assert.equal(fwAutoModeOf('off\n'), 'off'); assert.equal(fwAutoModeOf('ask\n'), 'ask');
  const dir = mkdtempSync(path.join(tmpdir(), 'neeo-defaults-'));
  try {
    const fresh = path.join(dir, 'fresh', 'brain') + path.sep;
    assert.equal(markFreshFwAuto(fresh), true);
    assert.equal(readFileSync(`${fresh}fw-auto`, 'utf8'), 'ask\n');
    assert.equal(markFreshFwAuto(fresh), false, 'once');
    for (const f of ['fw-auto.json', 'fw-running']) {
      const old = path.join(dir, f, 'brain') + path.sep;
      mkdirSync(old, { recursive: true }); writeFileSync(`${old}${f}`, f === 'fw-running' ? 'v17\n' : '{}');
      assert.equal(markFreshFwAuto(old), false, `${f}: an existing install keeps today's behaviour`);
      assert.equal(existsSync(`${old}fw-auto`), false);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
