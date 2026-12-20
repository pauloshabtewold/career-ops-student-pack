// budget.mjs log apply.pending --kind apply.easy_apply re-checks the LinkedIn window, the filler's daily cap and
// easy_apply_gap_s under the log lock for a session's click, and the filler cap counts unconfirmed clicks. Scratch packs,
// fake companies; the clock is local noon.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeBatches } from '../../lib/batch-file.mjs';
import { BUDGET_CLI, DAY, PACK_ROOT, at, makePack, readLog, row, run } from '../helpers/budget-harness.mjs';

const CAP_2 = 'fast_lane:\n  easy_apply_per_day: 2\n';
const easyRow = (ts, action, item, detail = '') => row({ ts, action, target: `ex-${item}`, company: `Example Co ${item}`, approval: 'submit it', detail: `batch=old;item=${item}${detail}` });
const click = (ts, item) => easyRow(ts, 'apply.pending', item, ';kind=apply.easy_apply;go=1');
const sent = (ts, item) => easyRow(ts, 'apply.easy_apply', item);

// Runs fn over a scratch pack holding one Easy Apply item, a filler one unless hand is set.
async function withItem({ config = CAP_2, rows = [], hand = false }, fn) {
  const p = await makePack({ config, rows });
  try {
    const item = { company: 'Example Robotics', role: 'Data Intern', score: 4, link: 'ex-new', ...(hand ? {} : { kind: 'easy-apply', via: 'easy-apply' }) };
    const [id] = writeBatches(p.dataDir, { date: DAY, kind: 'apply', items: [item] });
    const args = ['--batch-id', id, '--item', '1', '--target', 'ex-new', '--company', 'Example Robotics'];
    return await fn(p, ['log', 'apply.pending', '--kind', 'apply.easy_apply', '--approval', 'submit it', '--go', ...args], args);
  } finally {
    p.cleanup();
  }
}
const pending = (o) => withItem(o, (p, argv) => run(p, argv));

test('a session click past the filler daily cap is refused under the lock, and no row is logged', async () => {
  await withItem({ rows: [sent(at(DAY, 9), 1), sent(at(DAY, 10), 2)] }, async (p, argv) => {
    const res = run(p, argv);
    assert.equal(res.code, 3, res.stdout);
    assert.match(res.stdout, /refused: Easy Apply filler jobs today \(fast_lane\.easy_apply_per_day\): 2 of 2 used/);
    assert.equal((await readLog(p)).some((r) => r.action === 'apply.pending'), false);
  });
});

test('an unconfirmed click of another item counts against the filler cap at the check and at the pending log', async () => {
  await withItem({ rows: [sent(at(DAY, 9), 1), click(at(DAY, 11), 2)] }, async (p, argv, args) => {
    const res = run(p, argv);
    assert.equal(res.code, 3, res.stdout);
    assert.match(res.stdout, /fast_lane\.easy_apply_per_day\): 2 of 2/);
    const check = run(p, ['check', 'apply.easy_apply', '--score', '4', ...args]);
    assert.equal(check.code, 3, check.stdout);
    assert.match(check.stdout, /fast_lane\.easy_apply_per_day\): 2 of 2/);
  });
});

test('limits.easy_apply_per_day below the filler cap is the filler cap', async () => {
  const res = await pending({ config: 'fast_lane:\n  easy_apply_per_day: 5\nlimits:\n  easy_apply_per_day: "2"\n', rows: [sent(at(DAY, 9), 1), sent(at(DAY, 10), 2)] });
  assert.equal(res.code, 3, res.stdout);
  assert.match(res.stdout, /Easy Apply filler jobs today .*: 2 of 2/);
});

test('a session click inside easy_apply_gap_s waits with exit 4, and passes at 300 s', async () => {
  const early = await pending({ rows: [sent(at(DAY, 11, 55, 1), 1)] });
  assert.equal(early.code, 4, early.stdout);
  assert.match(early.stdout, /wait: earliest allowed 12:00:01 local/);
  const onTime = await pending({ rows: [sent(at(DAY, 11, 55), 1)] });
  assert.equal(onTime.code, 0, onTime.stdout);
});

test('a session Easy Apply click outside 08:00 to 22:00 local time is refused', async () => {
  await withItem({}, (p, argv) => {
    // The real clock with a zone where it is now 03:xx: --today always pins noon.
    const offset = ((3 - new Date().getUTCHours() + 36) % 24) - 12;
    const zone = offset === 0 ? 'UTC' : `Etc/GMT${offset > 0 ? '-' : '+'}${Math.abs(offset)}`;
    writeFileSync(join(p.root, 'config', 'student.yml'), `timezone: ${zone}\n`);
    const res = spawnSync(process.execPath, [BUDGET_CLI, ...argv, '--root', p.root, '--data-dir', p.dataDir], { cwd: PACK_ROOT, encoding: 'utf8' });
    assert.equal(res.status, 3, res.stdout + res.stderr);
    assert.match(res.stdout, /refused: outside the LinkedIn window of 08:00 to 22:00 local time/);
  });
});

test('a confirmed click counts once, a blocked or dropped one not at all, and a blocked one the student then sent counts', async () => {
  const first = [click(at(DAY, 9), 1), sent(at(DAY, 9, 1), 1)];
  const blocked = [...first, click(at(DAY, 10), 2), easyRow(at(DAY, 10, 1), 'apply.blocked', 2)];
  const left = await pending({ rows: blocked });
  assert.equal(left.code, 0, left.stdout);
  const dropped = await pending({ rows: [...blocked, easyRow(at(DAY, 10, 2), 'apply.dropped', 2)] });
  assert.equal(dropped.code, 0, dropped.stdout);
  const resent = await pending({ rows: [...blocked, click(at(DAY, 10, 30), 2), sent(at(DAY, 10, 31), 2)] });
  assert.equal(resent.code, 3, resent.stdout);
  assert.match(resent.stdout, /2 of 2/);
});

test('a click the student made is logged whatever the gap, and a hand Easy Apply item keeps the plain caps', async () => {
  const rows = [sent(at(DAY, 10), 1), sent(at(DAY, 11, 59), 2)];
  const own = await withItem({ rows }, (p, argv) => run(p, [...argv, '--user-clicked']));
  assert.equal(own.code, 0, own.stdout);
  const hand = await pending({ rows, hand: true });
  assert.equal(hand.code, 0, hand.stdout);
});
