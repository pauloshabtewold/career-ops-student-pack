// lib/shared/run-health-core.mjs assessRuns: the run-health problems judged from run-ledger rows alone. Pure, no files.
//
// Run:  node --test --test-concurrency=1 tests/shared/run-health-core.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FRESH_FAIL_RUN, assessRuns, fingerprint } from '../../lib/shared/run-health-core.mjs';

const H = 3600000;
const NOW = Date.parse('2026-12-04T12:00:00Z');
const LABELS = { runsFile: 'data/student-runs.tsv', freshJob: 'the hourly job', dailyStart: 'at 05:00', timeZone: 'UTC', machine: 'this computer' };
const at = (hoursAgo) => new Date(NOW - hoursAgo * H).toISOString();
const run = (kind, hoursAgo, status = 'ok', detail = '') => ({ kind, start: at(hoursAgo), status, detail });
const codes = (problems) => problems.map((p) => p.code.split(':')[0]).sort();
// A healthy day: a daily run 7 h ago and an hourly run every hour for two days.
const healthy = () => [run('daily', 31), run('daily', 7), ...Array.from({ length: 48 }, (_, i) => run('fresh', i + 0.5))];

test('run health: a healthy ledger has no problem', () => {
  assert.deepEqual(assessRuns(healthy(), NOW, LABELS), []);
});

test('run health: no rows names both missing kinds; fresh false skips the hourly checks', () => {
  assert.deepEqual(codes(assessRuns([], NOW, LABELS)), ['daily-none', 'fresh-none']);
  assert.deepEqual(codes(assessRuns([], NOW, LABELS, { fresh: false })), ['daily-none']);
  assert.match(assessRuns([], NOW, LABELS)[0].text, /data\/student-runs\.tsv/);
});

test('run health: a daily run older than 30 h is stale; a paused or skipped day keeps the schedule alive', () => {
  const rows = healthy().filter((r) => r.kind !== 'daily').concat(run('daily', 31));
  assert.deepEqual(codes(assessRuns(rows, NOW, LABELS)), ['daily-stale']);
  for (const status of ['paused', 'skipped']) assert.deepEqual(assessRuns([...rows, run('daily', 6, status)], NOW, LABELS), [], status);
});

test('run health: the latest daily run that failed or carries failed steps is named by its day and step names', () => {
  const failed = assessRuns([...healthy(), run('daily', 2, 'failed')], NOW, LABELS);
  assert.deepEqual(failed.map((p) => p.code), ['daily-failed:2026-12-04']);
  const steps = assessRuns([...healthy(), run('daily', 2, 'ok', 'failed=scan,merge interrupted by SIGTERM')], NOW, LABELS);
  assert.equal(steps[0].text, 'Daily run of 2026-12-04: step(s) failed: scan, merge; stopped by SIGTERM.');
});

test('run health: the hourly job stale after 6 h, and failing for 3 runs in a row with a code that stays put', () => {
  const stale = healthy().filter((r) => r.kind === 'daily' || Date.parse(r.start) < NOW - 7 * H);
  assert.ok(codes(assessRuns(stale, NOW, LABELS)).includes('fresh-stale'));
  const fails = (n) => [...healthy().filter((r) => r.kind === 'daily' || Date.parse(r.start) < NOW - 5 * H), ...Array.from({ length: n }, (_, i) => run('fresh', 4 - i, 'failed'))];
  assert.ok(!codes(assessRuns(fails(FRESH_FAIL_RUN - 1), NOW, LABELS)).includes('fresh-failing'));
  const three = assessRuns(fails(FRESH_FAIL_RUN), NOW, LABELS).find((p) => p.code.startsWith('fresh-failing'));
  const four = assessRuns(fails(FRESH_FAIL_RUN + 1), NOW, LABELS).find((p) => p.code.startsWith('fresh-failing'));
  assert.equal(three.code, `fresh-failing:${at(4)}`);
  assert.equal(four.code, three.code, 'a growing failure run keeps its code, so the issue is not commented every hour');
});

test('run health: a silence over 6 h inside the last 48 h is reported once, the longest one, and ages out after the window', () => {
  const rows = healthy().filter((r) => !(Date.parse(r.start) > NOW - 20 * H && Date.parse(r.start) < NOW - 10 * H));
  const gap = assessRuns(rows, NOW, LABELS).filter((p) => p.code.startsWith('gap:'));
  assert.equal(gap.length, 1);
  assert.match(gap[0].text, /this computer was asleep, off or hung/);
  assert.deepEqual(assessRuns(rows, NOW + 60 * H, LABELS).filter((p) => p.code.startsWith('gap:')), [], 'past the 48 h window');
});

test('run health: rows without a parseable start are ignored, and the fingerprint is order-free', () => {
  assert.deepEqual(assessRuns([...healthy(), { kind: 'daily', start: 'not a time', status: 'failed' }], NOW, LABELS), []);
  assert.equal(fingerprint([{ code: 'b' }, { code: 'a' }]), fingerprint([{ code: 'a' }, { code: 'b' }]));
});
