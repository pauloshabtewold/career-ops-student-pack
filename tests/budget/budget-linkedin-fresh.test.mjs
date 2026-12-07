// budget.mjs M-003 ceilings: easy_apply_per_day 12 (check apply.easy_apply, which also needs --batch-id and --item of a
// logged approved batch) and linkedin_fresh_search_per_hour 1 (check linkedin.fresh_search). Scratch packs only; fake
// companies.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DAY, PACK_ROOT, TZ, at, liRow, many, makePack, readLog, run } from '../helpers/budget-harness.mjs';

const BATCH = `${DAY}-apply-1`;
const out = (r) => r.stdout + r.stderr;
const easyRows = (n) => many(n, (i) => liRow({ ts: at(DAY, 8, i * 4), action: 'apply.easy_apply', target: `ex-ea-${i}`, company: `Example Co ${i}` }));
const approve = (p, list, { id = BATCH, today = DAY } = {}) => run(p, ['log', 'batch.approve', '--batch-id', id, '--items', list, '--approval', 'approve all'], { today });
const easyCheck = (p, extra) => run(p, ['check', 'apply.easy_apply', '--target', 'ex-new', '--company', 'Example Robotics', ...extra]);

// M-003-S7-osdr
test('M-003-S7-osdr the 13th Easy Apply of a day exits 3 and a second fresh search inside one hour exits 4', async () => {
  const { CEILINGS } = await import('../../scripts/budget.mjs');
  assert.deepEqual({ value: CEILINGS.easy_apply_per_day?.value, tighten: CEILINGS.easy_apply_per_day?.tighten }, { value: 12, tighten: 'down' });
  assert.deepEqual(
    { value: CEILINGS.linkedin_fresh_search_per_hour?.value, tighten: CEILINGS.linkedin_fresh_search_per_hour?.tighten },
    { value: 1, tighten: 'down' },
  );

  const eleven = await makePack({ rows: easyRows(11) });
  const twelve = await makePack({ rows: easyRows(12) });
  // Every automated LinkedIn read needs the risk acknowledgement (plan reading, lead decision 2026-12-03).
  const recent = await makePack({ config: 'outreach:\n  linkedin_risk_ack: "2026-12-07"\n', rows: [liRow({ ts: at(DAY, 11, 20), action: 'linkedin.fresh_search', target: 'fresh-search' })] });
  const older = await makePack({ config: 'outreach:\n  linkedin_risk_ack: "2026-12-07"\n', rows: [liRow({ ts: at(DAY, 10, 40), action: 'linkedin.fresh_search', target: 'fresh-search' })] });
  try {
    for (const p of [eleven, twelve]) assert.equal(approve(p, '1,2').code, 0);
    const twelfth = easyCheck(eleven, ['--batch-id', BATCH, '--item', '1']);
    assert.equal(twelfth.code, 0, `the 12th Easy Apply is allowed: ${out(twelfth)}`);
    const thirteenth = easyCheck(twelve, ['--batch-id', BATCH, '--item', '1']);
    assert.equal(thirteenth.code, 3, `the 13th Easy Apply is refused: ${out(thirteenth)}`);

    const again = run(recent, ['check', 'linkedin.fresh_search']);
    assert.equal(again.code, 4, `a fresh search 40 minutes after the last one waits: ${out(again)}`);
    const later = run(older, ['check', 'linkedin.fresh_search']);
    assert.equal(later.code, 0, `a fresh search 80 minutes after the last one is allowed: ${out(later)}`);
  } finally {
    for (const p of [eleven, twelve, recent, older]) p.cleanup();
  }
});
