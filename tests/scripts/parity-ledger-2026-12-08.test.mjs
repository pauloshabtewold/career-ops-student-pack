// The fix-all 2026-12-08 parity ledger is closed: docs/parity-2026-12-08.md lists every id of the run (ISS-01..43,
// WALK-01..11, DIF-001..107) exactly once, each with a final status. The personal repo's copy is the same file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PACK_ROOT } from '../helpers/script-harness.mjs';

const pad = (n, w) => String(n).padStart(w, '0');
const IDS = [
  ...Array.from({ length: 43 }, (_, i) => `ISS-${pad(i + 1, 2)}`),
  ...Array.from({ length: 11 }, (_, i) => `WALK-${pad(i + 1, 2)}`),
  ...Array.from({ length: 107 }, (_, i) => `DIF-${pad(i + 1, 3)}`),
];
// kept (<why>): a difference that stays, with its reason (DIF-013).
const FINAL = /^(fixed|not reproduced|owner item|duplicate of (ISS|WALK|DIF)-\d+|kept)( \(.+\))?$/;

test('parity ledger lists all 161 ids once, each fixed, not reproduced, an owner item, a duplicate or kept with a reason, none open or pending', () => {
  const rows = readFileSync(join(PACK_ROOT, 'docs', 'parity-2026-12-08.md'), 'utf8').split('\n').filter((l) => /^\| (ISS|WALK|DIF)-\d+ \|/.test(l)).map((l) => l.split('|').map((c) => c.trim()));
  assert.equal(IDS.length, 161);
  const ids = rows.map((c) => c[1]);
  assert.equal(new Set(ids).size, ids.length, 'each id once');
  assert.deepEqual([...ids].sort(), [...IDS].sort());
  const notFinal = rows.filter((c) => !FINAL.test(c[4]) || /\b(open|pending)\b/.test(c[4])).map((c) => `${c[1]}: ${c[4]}`);
  assert.deepEqual(notFinal, []);
  const noTest = rows.filter((c) => c[4] === 'fixed' && (!c[5] || c[5] === '-')).map((c) => c[1]);
  assert.deepEqual(noTest, [], 'every fixed row names its test');
});
