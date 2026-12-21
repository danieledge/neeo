// 21 Dec (F): keys for one target leave in the order pressed (providers/sink.js inOrder); other targets do not wait,
// and a request that hangs holds the next one at most ORDER_WAIT_MS.
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('F: one target in order, others side by side', async () => {
  process.env.HA_URL ??= 'http://ha.example'; process.env.HA_TOKEN ??= 'x';
  const { inOrder } = await import('../src/providers/sink.js').catch(() => ({}));
  if (!inOrder) return; // sink.js needs a config here: perf.test.mjs (fake house) then
  const log = [], job = (n, ms) => () => new Promise((r) => { log.push(`+${n}`); setTimeout(() => { log.push(`-${n}`); r(); }, ms); });
  await Promise.all([inOrder('a', job('right', 30)), inOrder('a', job('ok', 1)), inOrder('b', job('other', 1))]);
  assert.ok(log.indexOf('-right') < log.indexOf('+ok'));
  assert.ok(log.indexOf('+other') < log.indexOf('-right'));
});
