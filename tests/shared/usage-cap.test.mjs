// lib/shared/usage-cap.mjs: the daily model-call cap (180 calls, 2400000 tokens, ping at 80%) over usage-ledger rows.
// Pure module: rows and settings in, status out. Rows are built with lib/usage-ledger.mjs so their shape matches the
// ledger file; no file is read.
//
// Run:  node --test --test-concurrency=1 tests/shared/usage-cap.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CAP, UsageCapError, capLine, capStatus, effectiveCap } from '../../lib/shared/usage-cap.mjs';
import { ledgerRow, tokensOf, zeroRow } from '../../lib/usage-ledger.mjs';

const DATE = '2026-11-30';
const call = (date = DATE, input = 10) => ledgerRow({ date, step: 'cover', feature: 'M8', agent: 'claude', model: 'sonnet', rows: 1, usage: { input, cache_read: 0, cache_write: 0, output: 0 } });
const calls = (n, date = DATE) => Array.from({ length: n }, () => call(date));
const status = (rows) => capStatus(rows, { date: DATE, cap: DEFAULT_CAP, tokensOf });

// M-001-S4-vuak
test('M-001-S4-vuak normal: 143 calls today is under the 80% ping and 144 calls reaches it, and the ping line names usage-cap and 144/180', () => {
  const under = status(calls(143));
  assert.equal(under?.calls, 143);
  assert.equal(under?.tokens, 1430);
  assert.equal(under?.ping, false);
  assert.equal(under?.stop, false);
  const at = status(calls(144));
  assert.equal(at?.calls, 144);
  assert.equal(at?.ping, true);
  assert.equal(at?.stop, false);
  const line = capLine(at, 'ping');
  assert.equal(line.split('\n').length, 1, 'one line');
  assert.ok(line.includes('usage-cap'), line);
  assert.ok(line.includes('144/180'), line);
  assert.ok(line.includes('1440/2400000'), line);
});

// M-001-S5-vuak
test('M-001-S5-vuak error: 180 calls or 2400000 tokens today stops, one less does not, and UsageCapError carries its name and status', () => {
  assert.equal(status(calls(179))?.stop, false);
  assert.equal(status(calls(180))?.stop, true, '180 calls stop');
  assert.equal(status([call(DATE, 2399999)])?.stop, false);
  const heavy = status([call(DATE, 2400000)]);
  assert.equal(heavy?.stop, true, '2400000 tokens stop');
  assert.equal(heavy?.calls, 1);
  assert.equal(heavy?.tokens, 2400000);
  const stopLine = capLine(status(calls(180)), 'stop');
  assert.ok(stopLine.includes('usage-cap') && stopLine.includes('180/180'), stopLine);
  const err = new UsageCapError('usage-cap: 180/180 calls');
  assert.ok(err instanceof Error);
  assert.equal(err.name, 'UsageCapError');
});

test('M-001-S5-vuak an unmeasured row counts as one call with 0 tokens; other dates and model none rows are not calls', () => {
  const unmeasured = ledgerRow({ date: DATE, step: 'review', feature: 'H4', agent: 'claude', model: 'sonnet', rows: 1, usage: null });
  const rows = [unmeasured, ...calls(5, '2026-11-29'), zeroRow({ date: DATE, step: 'batch', feature: 'H3', rows: 4 })];
  const s = status(rows);
  assert.equal(s?.calls, 1);
  assert.equal(s?.tokens, 0);
  assert.equal(s?.date, DATE);
});

// M-001-S6-vuak
test('M-001-S6-vuak edge: effectiveCap clamps calls_per_day 500 to 180 naming the clamp, keeps 100, and ignores non-numbers', () => {
  const high = effectiveCap({ calls_per_day: 500 });
  assert.equal(high?.cap?.callsPerDay, 180);
  assert.equal(high?.cap?.tokensPerDay, 2400000);
  assert.deepEqual(high?.clamped, [{ key: 'calls_per_day', value: 500, limit: 180 }]);
  const low = effectiveCap({ calls_per_day: 100, tokens_per_day: 1000000 });
  assert.equal(low?.cap?.callsPerDay, 100);
  assert.equal(low?.cap?.tokensPerDay, 1000000);
  assert.deepEqual(low?.clamped, []);
  const junk = effectiveCap({ calls_per_day: 'lots' });
  assert.equal(junk?.cap?.callsPerDay, 180);
  assert.deepEqual(junk?.clamped, []);
  const lowered = capStatus(calls(80), { date: DATE, cap: low?.cap ?? DEFAULT_CAP, tokensOf });
  assert.equal(lowered?.ping, true, '80 of a lowered 100-call cap reaches the 80% ping');
  const clampLine = capLine(status(calls(1)), 'clamp', 'calls_per_day 500 -> 180');
  assert.ok(clampLine.includes('usage-cap'), clampLine);
});
