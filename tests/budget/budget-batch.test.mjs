// budget.mjs batch approvals: batch.approve logging with the approval_batch_max ceiling (outreach only since M-004),
// apply.submit checks keyed by --batch-id and --item with no approval, apply.pending rows that carry the student's submit
// words, and approvedItem(rows, batchId, item). Scratch packs only; fake companies.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PACK_ROOT, TZ, makePack, readLog, run } from '../helpers/budget-harness.mjs';

const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const BATCH = '2026-11-03-apply-1';
const SUBMIT = ['--target', 'ex-new', '--company', 'Example Robotics', '--track', 'swe-intern', '--score', '4.2', '--batch', '1'];

const items = (n) => Array.from({ length: n }, (_, i) => i + 1).join(',');
const approve = (p, list, { id = BATCH, words = 'approve all' } = {}) =>
  run(p, ['log', 'batch.approve', '--batch-id', id, '--items', list, '--approval', words], { today: TODAY });
const check = (p, item, { id = BATCH } = {}) => run(p, ['check', 'apply.submit', ...SUBMIT, '--batch-id', id, '--item', String(item)], { today: TODAY });
const pending = (p, item, { id = BATCH, words = 'submit it', go = true } = {}) =>
  run(p, ['log', 'apply.pending', '--kind', 'apply.submit', '--approval', words, ...(go ? ['--go'] : []), '--batch-id', id, '--item', String(item), '--target', 'ex-new', '--company', 'Example Robotics'], { today: TODAY });
const out = (r) => r.stdout + r.stderr;

test('M-002-S28-osdr a batch.approve listing 11 items exits 3 naming approval_batch_max and logs nothing while a 10-item approval logs', async () => {
  const p = await makePack();
  try {
    const eleven = approve(p, items(11));
    assert.equal(eleven.code, 3, out(eleven));
    assert.match(out(eleven), /approval_batch_max/);
    assert.equal((await readLog(p)).length, 0);

    const ten = approve(p, items(10));
    assert.equal(ten.code, 0, out(ten));
    const rows = await readLog(p);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].action, 'batch.approve');
    assert.equal(rows[0].approval, 'approve all');
  } finally {
    p.cleanup();
  }
});

// M-002-S30-osdr
test('M-002-S30-osdr a second apply.submit check for the same batch-id and item exits 3', async () => {
  const p = await makePack();
  try {
    assert.equal(check(p, 1).code, 0, 'an application item needs no batch approval');
    const logged = run(p, ['log', 'apply.submit', ...SUBMIT, '--batch-id', BATCH, '--item', '1', '--approval', 'submit 1'], { today: TODAY });
    assert.equal(logged.code, 0, out(logged));
    const again = check(p, 1);
    assert.equal(again.code, 3, out(again));
    assert.equal(check(p, 2).code, 0, 'the other approved item is still unspent');
  } finally {
    p.cleanup();
  }
});

// M-002-S42-osdr
test('M-002-S42-osdr approvedItem treats an item with an apply.pending row as used', async () => {
  const { approvedItem } = await import('../../scripts/budget.mjs');
  const p = await makePack();
  try {
    assert.equal(approve(p, '1,2,3').code, 0);
    let rows = await readLog(p);
    assert.equal(approvedItem(rows, BATCH, 2), true);
    assert.equal(approvedItem(rows, BATCH, 4), false);
    assert.equal(approvedItem(rows, 'another-batch', 2), false);

    const logged = pending(p, 2);
    assert.equal(logged.code, 0, out(logged));
    rows = await readLog(p);
    assert.equal(approvedItem(rows, BATCH, 2), false, 'an apply.pending row spends the item');
    assert.equal(approvedItem(rows, BATCH, 1), true);
    assert.equal(check(p, 2).code, 3);
    assert.equal(rows.filter((r) => r.action === 'apply.pending')[0].approval, 'submit it', 'the pending row records the submit words');
  } finally {
    p.cleanup();
  }
});

// M-004-S3: outreach send kinds keep their batch approval; the refusal is a blocked-on line naming batch.mjs approve.
test('M-004-S3 linkedin.connect, linkedin.message, linkedin.nudge, gmail.send and apply.followup refuse without an unspent batch approval, naming batch.mjs approve', async () => {
  const p = await makePack();
  try {
    const kinds = [
      ['linkedin.connect', '--target', 'Ann Example', '--company', 'Example Robotics'],
      ['linkedin.message', '--target', 'Ann Example', '--company', 'Example Robotics'],
      ['linkedin.nudge', '--target', 'Ann Example', '--company', 'Example Robotics'],
      ['gmail.send', '--target', 'Ann Example', '--company', 'Example Robotics', '--email', 'ann@example.com'],
      ['apply.followup', '--target', 'https://example.com/jobs/1'],
    ];
    for (const [kind, ...rest] of kinds) {
      const res = run(p, ['check', kind, ...rest, '--batch-id', '2026-11-03-outreach-1', '--item', '1'], { today: TODAY });
      assert.equal(res.code, 3, `${kind}: ${out(res)}`);
      assert.match(out(res), /blocked-on-user: item 1 of batch 2026-11-03-outreach-1 has no unused logged approval; approve it with node student\/scripts\/batch\.mjs approve/, kind);
    }
    // The pre-click logs of an outreach send (linkedin.pending, gmail.pending) refuse the same way and write nothing.
    const li = run(p, ['log', 'linkedin.pending', '--kind', 'linkedin.connect', '--target', 'Ann Example', '--company', 'Example Robotics', '--batch-id', '2026-11-03-outreach-1', '--item', '1'], { today: TODAY });
    assert.equal(li.code, 3, out(li));
    assert.match(out(li), /blocked-on-user: .*batch\.mjs approve/);
    const mail = run(p, ['log', 'gmail.pending', '--target', 'Ann Example', '--company', 'Example Robotics', '--email', 'ann@example.com', '--batch-id', '2026-11-03-outreach-1', '--item', '1'], { today: TODAY });
    assert.equal(mail.code, 3, out(mail));
    assert.match(out(mail), /blocked-on-user: .*batch\.mjs approve/);
    assert.equal((await readLog(p)).filter((r) => r.action !== 'budget.refusal').length, 0);
  } finally {
    p.cleanup();
  }
});

// M-004-S20: apply.pending for an apply kind needs the student's reply judged a go (--go); no batch.approve is involved.
test('M-004-S20 log apply.pending without --go, or with --go and "submit later" or "do not submit", is refused with the words quoted and logs nothing; "submit it" --go logs go=1 with no batch.approve', async () => {
  const p = await makePack();
  try {
    for (const [words, go] of [['ok go', false], ['submit it', false], ['should I submit?', false], ['submit later', true], ['do not submit', true], ['send it later', true], ['', true]]) {
      const res = pending(p, 1, { words, go });
      assert.equal(res.code, 3, `${words}: ${out(res)}`);
      assert.match(out(res), /blocked-on-user/);
      if (words) assert.ok(out(res).includes(JSON.stringify(words)), `the refusal quotes ${words}: ${out(res)}`);
      assert.equal((await readLog(p)).length, 0, words);
    }
    const ok = pending(p, 1);
    assert.equal(ok.code, 0, out(ok));
    const rows = await readLog(p);
    assert.deepEqual(rows.map((r) => r.action), ['apply.pending']);
    assert.equal(rows[0].approval, 'submit it');
    assert.match(rows[0].detail, /kind=apply\.submit;go=1$/);
    const twice = pending(p, 1);
    assert.equal(twice.code, 3, 'one item is spent once');
  } finally {
    p.cleanup();
  }
});
