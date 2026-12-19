import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { effectiveLimits, evaluate } from '../../scripts/budget.mjs';
import { DAY, TZ, at, shiftDate, row, liRow, many, baseConfig, makePack, readLog, run } from '../helpers/budget-harness.mjs';

const rng = () => 0.5;
// LinkedIn sends need an approved batch item: the fixture approves item 1 of batch b1, and every send passes those ids.
const APPROVAL = row({ ts: at(DAY, 7, 0), action: 'batch.approve', detail: 'batch=b1;items=1', approval: 'send all' });
const APPROVED = ['--batch-id', 'b1', '--item', '1'];
const pack = (o = {}) => makePack({ ...o, rows: [APPROVAL, ...(o.rows ?? [])] });
const ev = (action, { args = {}, history = [], config = baseConfig() } = {}) =>
  evaluate({ action, args: { batchId: 'b1', item: 1, ...args }, history: [APPROVAL, ...history], config, session: 's1', now: at(DAY, 15, 0), rng });
const connects = (n) => many(n, (i) => liRow({ ts: at(DAY, 8, 30 + i * 10), action: 'linkedin.connect', target: `ex-${i}`, company: `Example Co ${i}` }));
const connectArgs = { target: 'ex-new', company: 'Example Robotics', pending: 50 };

// M-002-S17
test('M-002-S17 a looser max limit is clamped to the ceiling', () => {
  const config = baseConfig({ limits: { connect_per_day: 50 } });
  assert.equal(ev('linkedin.connect', { args: connectArgs, history: connects(20), config }).status, 'refused');
  assert.equal(ev('linkedin.connect', { args: connectArgs, history: connects(19), config }).status, 'ok');
});

test('M-002-S17 a looser min limit is clamped to the ceiling', () => {
  // nudge_min_days tightens upward, so a configured 2 is looser than the ceiling of 5.
  const config = baseConfig({ limits: { nudge_min_days: 2 } });
  const history = [liRow({ ts: at(shiftDate(DAY, -4), 12, 0), action: 'linkedin.message', target: 'ex-n', company: 'Example Robotics' })];
  assert.equal(ev('linkedin.nudge', { args: { target: 'ex-n', company: 'Example Robotics' }, history, config }).status, 'refused');
});

test('M-002-S17 CLI logs one clamp row per distinct configured value and session-start prints it', async () => {
  const p = await pack({ config: 'limits:\n  connect_per_day: 50\n' });
  const clampRows = async (needle) => (await readLog(p)).filter((r) => r.detail.includes(needle));
  const check = () => run(p, ['check', 'linkedin.connect', ...APPROVED, '--target', 'ex-new', '--company', 'Example Robotics', '--pending', '50']);
  try {
    assert.equal(check().code, 0);
    const start = run(p, ['session-start']);
    assert.equal(start.code, 0);
    assert.match(start.stdout, /connect_per_day/);
    assert.match(start.stdout, /50/);
    assert.ok(existsSync(join(p.dataDir, '.student-session.json')));
    check();
    run(p, ['session-start']);
    assert.equal((await clampRows('connect_per_day=50')).length, 1);

    writeFileSync(join(p.root, 'config', 'student.yml'), `timezone: ${TZ}\nlimits:\n  connect_per_day: 40\n`);
    check();
    run(p, ['session-start']);
    assert.equal((await clampRows('connect_per_day=40')).length, 1);
    assert.equal((await clampRows('connect_per_day=50')).length, 1);
  } finally {
    p.cleanup();
  }
});

test('M-002-S17 CLI enforces the ceiling when config holds a looser limit', async () => {
  const p = await pack({ config: 'limits:\n  connect_per_day: 50\n', rows: connects(20) });
  try {
    assert.equal(run(p, ['check', 'linkedin.connect', ...APPROVED, '--target', 'ex-new', '--company', 'Example Robotics', '--pending', '50']).code, 3);
  } finally {
    p.cleanup();
  }
});

// M-002-S18
test('M-002-S18 a tighter max limit is enforced as configured', () => {
  const config = baseConfig({ limits: { connect_per_day: 5 } });
  assert.equal(ev('linkedin.connect', { args: connectArgs, history: connects(4), config }).status, 'ok');
  assert.equal(ev('linkedin.connect', { args: connectArgs, history: connects(5), config }).status, 'refused');
});

test('M-002-S18 a tighter min limit is enforced as configured', () => {
  const config = baseConfig({ limits: { nudge_min_days: 7 } });
  const msg = (days) => [liRow({ ts: at(shiftDate(DAY, -days), 12, 0), action: 'linkedin.message', target: 'ex-n', company: 'Example Robotics' })];
  const args = { target: 'ex-n', company: 'Example Robotics' };
  assert.equal(ev('linkedin.nudge', { args, history: msg(6), config }).status, 'refused');
  assert.equal(ev('linkedin.nudge', { args, history: msg(8), config }).status, 'ok');
});

test('M-002-S18 CLI enforces a tighter configured limit', async () => {
  const p = await pack({ config: 'limits:\n  connect_per_day: 5\n', rows: connects(5) });
  try {
    assert.equal(run(p, ['check', 'linkedin.connect', ...APPROVED, '--target', 'ex-new', '--company', 'Example Robotics', '--pending', '50']).code, 3);
  } finally {
    p.cleanup();
  }
});

test('a configured approval_batch_max above 10 is clamped and a batch.approve of 11 items exits 3', async () => {
  const p = await makePack({ config: 'limits:\n  approval_batch_max: 25\n' });
  try {
    const items = Array.from({ length: 11 }, (_, i) => i + 1).join(',');
    assert.equal(run(p, ['log', 'batch.approve', '--batch-id', 'b1', '--items', items, '--approval', 'approve all']).code, 3);
    assert.equal(run(p, ['log', 'batch.approve', '--batch-id', 'b1', '--items', '1,2,3,4,5,6,7,8,9,10', '--approval', 'approve all']).code, 0);
    assert.equal((await readLog(p)).filter((r) => r.action === 'batch.approve').length, 1);
  } finally {
    p.cleanup();
  }
});

test('effectiveLimits reads a quoted number and never lets a bad value loosen a cap', () => {
  const L = (limits) => effectiveLimits({ limits });
  assert.deepEqual([L({ submit_per_day: ' 3 ' }).values.submit_per_day, L({ submit_per_day: '3' }).clamps], [3, []], 'a quoted tightening is not a clamp');
  for (const bad of ['three', '', NaN, Infinity, '1e999', true, null, [3], { n: 3 }]) {
    const r = L({ submit_per_day: bad, easy_apply_gap_s: bad, invite_withdraw_days: bad });
    assert.deepEqual([r.values.submit_per_day, r.values.easy_apply_gap_s, r.values.invite_withdraw_days], [0, 300, 21], String(bad));
    assert.ok(r.clamps.every((c) => c.configured === 'not a number'), JSON.stringify(r.clamps));
  }
  assert.deepEqual([L({ submit_per_day: '50' }).values.submit_per_day, L({ submit_per_day: -2 }).values.submit_per_day, L({ submit_per_day: 2.5 }).values.submit_per_day], [10, 0, 2]);
  for (const [v, want] of [['3', 7], [0, 7], ['10', 10], [30, 21]]) assert.equal(L({ invite_withdraw_days: v }).values.invite_withdraw_days, want, String(v));
  for (const v of ['ten', 0, -2]) assert.equal(L({ approval_batch_max: v }).values.approval_batch_max, 1, String(v));
  assert.deepEqual(L({ window_end: '23:59', never_fetch_hosts: 0 }), { values: effectiveLimits().values, clamps: [] });
});

test('an invite_withdraw_days typo or 0 keeps an hour-old invite holding its company', () => {
  for (const invite of ['21d', 0]) {
    const config = baseConfig({ limits: { invite_withdraw_days: invite } });
    const history = [liRow({ ts: at(DAY, 14, 0), action: 'linkedin.connect', target: 'ex-first', company: 'Example Robotics' })];
    const res = ev('linkedin.connect', { args: connectArgs, history, config });
    assert.equal(res.status, 'refused', String(invite));
    assert.match(res.reason, /already has an active contact/);
  }
});

test('an hourly LinkedIn read limit of 0 refuses the read without a refusal row, and a quoted 1 allows it', () => {
  for (const [action, key] of [['linkedin.contact_search', 'linkedin_contact_search_per_hour'], ['linkedin.inbox_read', 'linkedin_inbox_read_per_hour'], ['linkedin.fresh_search', 'linkedin_fresh_search_per_hour']]) {
    const read = (v) => ev(action, { config: baseConfig({ outreach: { linkedin_risk_ack: '2026-12-07' }, limits: { [key]: v } }) });
    for (const v of [0, 'abc', -1]) {
      const res = read(v);
      assert.deepEqual([res.status, res.unlogged], ['refused', true], `${key} ${v}`);
      assert.equal(res.reason, `${key} is set to 0; no read`);
    }
    assert.equal(read('1').status, 'ok', key);
  }
});

test('CLI logs each hand-edit clamp once, fast_lane keys included, with a number or "not a number" and never the text', async () => {
  const p = await pack({ config: 'limits:\n  submit_per_day: "3"\n  easy_apply_per_day: "lots"\n  per_company_per_day: "-1"\n  message_per_day: "40"\n  easy_apply_gap_s: quick\nfast_lane:\n  per_day: 15\n  min_score: high\n' });
  try {
    for (let i = 0; i < 2; i++) assert.equal(run(p, ['session-start']).code, 0);
    const rows = (await readLog(p)).filter((r) => r.action === 'budget.clamp');
    assert.deepEqual(rows.map((r) => [r.target, r.detail]).sort(), [
      ['easy_apply_gap_s', 'easy_apply_gap_s=not a number;ceiling=300'],
      ['easy_apply_per_day', 'easy_apply_per_day=not a number;ceiling=0'],
      ['fast_lane.min_score', 'fast_lane.min_score=not a number;ceiling=5'],
      ['fast_lane.per_day', 'fast_lane.per_day=15;ceiling=10'],
      ['message_per_day', 'message_per_day=40;ceiling=10'],
      ['per_company_per_day', 'per_company_per_day=-1;ceiling=0'],
    ]);
  } finally {
    p.cleanup();
  }
});
