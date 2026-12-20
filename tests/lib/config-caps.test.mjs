// Hand-edited caps in config/student.yml: fast_lane.per_day, easy_apply_per_day, min_score and every limits: value read a
// quoted number as that number and go to the safe side instead of stopping every script; writeConfigKey still refuses an
// out-of-range value of its own. writeBatches pages always advance. Scratch folders only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readBatch, writeBatches } from '../../lib/batch-file.mjs';
import * as configModule from '../../lib/config.mjs';
import { resolveTriageBudget } from '../../lib/triage-budget.mjs';
import { drawGapMs, effectiveLimits } from '../../scripts/budget.mjs';
import { makePack } from '../helpers/budget-harness.mjs';

const { ConfigError, loadStudentConfig, parseConfig, writeConfigKey } = configModule;
const lane = (block) => {
  const { per_day: perDay, easy_apply_per_day: easy, min_score: min } = parseConfig(`fast_lane:\n${block}`, '').fast_lane;
  return [perDay, easy, min];
};
const limits = (block) => parseConfig(`limits:\n${block}`, '').limits;

test('a fast_lane cap or floor out of range is held to the safe side, never an error', () => {
  assert.deepEqual(lane('  per_day: 15\n  easy_apply_per_day: 20\n  min_score: 7\n'), [10, 12, 5], 'above the range');
  assert.deepEqual(lane('  per_day: -3\n  easy_apply_per_day: 2.5\n  min_score: -1\n'), [0, 2, 5], 'below 0 or a fraction');
  assert.deepEqual(lane('  per_day: lots\n  easy_apply_per_day: lots\n  min_score: high\n'), [0, 0, 5], 'no number');
  assert.deepEqual(lane('  per_day:\n  easy_apply_per_day: true\n  min_score: [4]\n'), [0, 0, 5], 'empty, a boolean, a list');
});

test('a quoted fast_lane number reads as that number and is held to the same range', () => {
  assert.deepEqual(lane('  per_day: "3"\n  easy_apply_per_day: "2"\n  min_score: "4"\n'), [3, 2, 4]);
  assert.deepEqual(lane('  per_day: "15"\n  easy_apply_per_day: "20"\n  min_score: "-1"\n'), [10, 12, 5]);
});

test('a quoted limits: number tightens; no number, below 0, a fraction or past the ceiling goes to the safe side', () => {
  assert.deepEqual({ ...limits('  connect_per_day: "3"\n  connect_per_rolling_7d: " 12 "\n  nudge_min_days: "9"\n') }, { connect_per_day: 3, connect_per_rolling_7d: 12, nudge_min_days: 9 });
  assert.deepEqual({ ...limits('  connect_per_day: "50"\n  submit_per_day: 50\n  easy_apply_gap_s: 10\n') }, { connect_per_day: 20, submit_per_day: 10, easy_apply_gap_s: 300 });
  assert.deepEqual({ ...limits('  connect_per_day: lots\n  submit_per_day: .nan\n  contacts_per_company: .inf\n  easy_apply_gap_s: soon\n') }, { connect_per_day: 0, submit_per_day: 0, contacts_per_company: 0, easy_apply_gap_s: 300 });
  assert.deepEqual({ ...limits('  connect_per_day: -4\n  submit_per_day: "-1"\n  contacts_per_company: 2.5\n  run_lock_hours: 1.5\n') }, { connect_per_day: 0, submit_per_day: 0, contacts_per_company: 2, run_lock_hours: 1.5 });
});

test('a limits: typo never loosens a rule 0 would loosen, and never gives a page of 0 items', () => {
  const typo = limits('  invite_withdraw_days: 21d\n  first_week_days: seven\n  run_lock_hours: long\n  apply_session_lock_hours: long\n  snapshots_kept: all\n  approval_batch_max: ten\n  liveness_batch: many\n');
  assert.deepEqual({ ...typo }, { invite_withdraw_days: 21, first_week_days: 7, run_lock_hours: 12, apply_session_lock_hours: 6, snapshots_kept: 7, approval_batch_max: 1, liveness_batch: 1 });
  assert.equal(limits('  invite_withdraw_days: 0\n').invite_withdraw_days, 7);
});

test('limits: never sets a window time, and an older triage_daily typed wrong still loads', () => {
  assert.equal('window_end' in limits('  window_end: "23:59"\n  submit_per_day: 4\n'), false);
  assert.equal(resolveTriageBudget(parseConfig('limits:\n  triage_daily: "50"\n', '')).daily, 50);
  assert.equal(resolveTriageBudget(parseConfig('limits:\n  triage_daily: lots\n', '')).daily, 0);
});

test('clampsOf names each clamp with a number or "not a number", on a loaded config too', async () => {
  const p = await makePack({ config: 'limits:\n  submit_per_day: "3"\n  message_per_day: "40"\nfast_lane:\n  per_day: lots\n' });
  try {
    // A profile zone makes loadStudentConfig return a copy of the parsed config.
    writeFileSync(join(p.root, 'config', 'student.yml'), readFileSync(join(p.root, 'config', 'student.yml'), 'utf8').replace(/^timezone.*\n/, ''));
    writeFileSync(join(p.root, 'config', 'profile.yml'), 'location:\n  timezone: America/Chicago\n');
    const cfg = await loadStudentConfig({ root: p.root });
    assert.equal(cfg.timezone, 'America/Chicago');
    assert.deepEqual(configModule.clampsOf(cfg), [
      { path: 'fast_lane.per_day', key: 'fast_lane.per_day', configured: 'not a number', applied: 0 },
      { path: 'limits.message_per_day', key: 'message_per_day', configured: 40, applied: 10 },
    ]);
  } finally {
    p.cleanup();
  }
});

test('writeConfigKey writes over an older hand edit it clamps on load, keeps that line, and refuses an out-of-range value of its own', async () => {
  const p = await makePack({ config: 'fast_lane:\n  per_day: 15\nlimits:\n  submit_per_day: lots\n' });
  const file = join(p.root, 'config', 'student.yml');
  const refuses = (key, value) => {
    const before = readFileSync(file, 'utf8');
    assert.throws(() => writeConfigKey({ root: p.root }, key, value), (err) => err instanceof ConfigError && err.path === key, `${key} ${value}`);
    assert.equal(readFileSync(file, 'utf8'), before, 'nothing written');
  };
  try {
    writeConfigKey({ root: p.root }, 'resume.wording', 'technical');
    assert.equal((await loadStudentConfig({ root: p.root })).resume.wording, 'technical');
    assert.match(readFileSync(file, 'utf8'), /per_day: 15/);
    for (const v of [11, -1, 2.5, 'lots', '3']) refuses('fast_lane.per_day', v);
    refuses('fast_lane.min_score', 6);
    for (const v of [50, -1, 'lots']) refuses('limits.connect_per_day', v);
    writeConfigKey({ root: p.root }, 'limits.submit_per_day', 4);
    assert.equal((await loadStudentConfig({ root: p.root })).limits.submit_per_day, 4, 'the write repairs its own key');
  } finally {
    p.cleanup();
  }
});

test('writeBatches with a page size of 0, below 0 or no number writes one item per page, never a hang', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'pack-pages-'));
  const items = [1, 2, 3].map((n) => ({ company: `Example Co ${n}`, role: 'Data Intern', score: 4, link: `https://example.com/${n}` }));
  try {
    for (const [i, pageMax] of [NaN, 0.5, -3, 0].entries()) {
      const ids = writeBatches(dataDir, { date: `2026-03-1${i}`, kind: 'apply', items, pageMax });
      assert.deepEqual(ids.map((id) => readBatch(dataDir, id).items.length), [1, 1, 1], `pageMax ${pageMax}`);
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('a gap_max_s that is no number keeps the ceiling, so the LinkedIn gap is still drawn from a range', () => {
  const cfg = parseConfig('limits:\n  gap_max_s: abc\n', '');
  assert.equal(cfg.limits.gap_max_s, 120);
  const { gap_min_s: min } = effectiveLimits(cfg).values;
  assert.equal(drawGapMs(cfg, () => 0), min * 1000);
  assert.equal(drawGapMs(cfg, () => 1), 120_000);
  assert.ok(min < 120);
});

test('the two push settings read a quoted number and go to the side that sends fewer pushes', () => {
  const push = (block) => {
    const { push_min_score: score, push_max_age_hours: age } = parseConfig(`fast_lane:\n${block}`, '').fast_lane;
    return [score, age];
  };
  assert.deepEqual(push('  push_min_score: "4"\n  push_max_age_hours: "3"\n'), [4, 3]);
  assert.deepEqual(push('  push_min_score: 9\n  push_max_age_hours: 48\n'), [5, 24], 'above the range');
  assert.deepEqual(push('  push_min_score: -1\n  push_max_age_hours: 0\n'), [5, 0.5], 'below the range');
  assert.deepEqual(push('  push_min_score: high\n  push_max_age_hours:\n'), [5, 0.5], 'no number');
});
