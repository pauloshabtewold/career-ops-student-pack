// lib/shared/schedule-parity.mjs: the schedule of both repos as data. This is the pack half of its promise: per
// compared cadence, the union of the pack names in the table equals the steps the pack really runs, read from
// daily.mjs plannedSteps (every condition on), the children scheduled.mjs starts (scheduledRun for the daily run,
// freshRun for the hourly one), the step names the hourly autopilot job reports, and the hourly entry's sweep start.
// A step added to the pack without a table row, or a row naming a step that is gone, fails here. No network: every
// child is a stand-in.
//
// Run:  node --test --test-concurrency=1 tests/shared/schedule-parity.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { COMPARED_CADENCES, SCHEDULE, stepsFor } from '../../lib/shared/schedule-parity.mjs';
import { zonedInstant } from '../../lib/clock.mjs';
import { resolvePaths } from '../../lib/paths.mjs';
import { hourly } from '../../scripts/autopilot.mjs';
import { plannedSteps } from '../../scripts/daily.mjs';
import { freshRun, scheduledRun } from '../../scripts/scheduled.mjs';
import { PACK_ROOT, makeRoot } from '../helpers/script-harness.mjs';
import { READ_SCRIPTS_HASH } from '../../lib/read-runner.mjs';

const sorted = (set) => [...set].sort();
const minus = (a, b) => new Set([...a].filter((x) => !b.has(x)));
// The feed plugins a preset can ask for: every pack plugin except github-lists, which runs on its own step.
const FEEDS = readdirSync(join(PACK_ROOT, 'plugins'), { withFileTypes: true }).filter((d) => d.isDirectory() && d.name !== 'github-lists').map((d) => d.name).sort();
const planned = (today, markerText) => new Set(plannedSteps({ today, markerText, hasConfig: true, feeds: FEEDS, alerts: true }));
// 2026-12-10 is a Thursday past the monthly window; 2026-12-13 a Sunday; 2026-12-03 a day the monthly steps are due.
const WEEKDAY = planned('2026-12-10', '2026-12');

const CONFIG = 'automation: scheduled-discovery-plus-triage\nchrome_in_schedule: "yes"\nmailbox:\n  backend: connector\n  schedule: on\noutreach:\n  linkedin_risk_ack: "2026-12-07"\n';

test('schedule parity: the table compares exactly the cadences it names, and every pack name is a string', () => {
  for (const r of SCHEDULE) assert.ok(r.pack.every((n) => typeof n === 'string' && n), r.step);
  for (const r of SCHEDULE) if (!r.pack.length) assert.ok(r.reason, `${r.step}: an empty pack list carries its reason`);
  assert.deepEqual(sorted(new Set(SCHEDULE.map((r) => r.cadence).filter((c) => COMPARED_CADENCES.includes(c)))), sorted(new Set(COMPARED_CADENCES)));
  assert.throws(() => stepsFor('other', 'daily'), /unknown repo other/);
});

test('schedule parity: daily pack names equal daily.mjs plannedSteps plus the children scheduledRun starts around it', async () => {
  const r = makeRoot({ config: CONFIG });
  try {
    const children = [];
    const runner = (cmd, args) => (children.push(basename(String(args[0]))), '');
    await scheduledRun({ root: r.root, packRoot: PACK_ROOT, passThrough: [], dataDir: r.data, agent: 'claude', agentPath: '/opt/sample/bin/claude', runner, out: () => {} });
    // With mailbox.schedule on the inbox pass goes first, as in the personal run, then daily.mjs.
    assert.deepEqual(children.slice(0, 2), ['inbox-pass.mjs', 'daily.mjs'], 'the wrapper starts the inbox pass, then daily.mjs');
    // daily.mjs is the runner wrapper whose own steps plannedSteps lists, so it is not a step itself.
    const real = new Set([...WEEKDAY, ...children.filter((c) => c !== 'daily.mjs')]);
    assert.deepEqual(sorted(stepsFor('pack', 'daily')), sorted(real));
  } finally {
    r.cleanup();
  }
});

test('schedule parity: sunday and monthly pack names equal the steps plannedSteps adds on those days', () => {
  assert.deepEqual(sorted(stepsFor('pack', 'sunday')), sorted(minus(planned('2026-12-13', '2026-12'), WEEKDAY)));
  assert.deepEqual(sorted(stepsFor('pack', 'monthly')), sorted(minus(planned('2026-12-03', ''), WEEKDAY)));
});

test('schedule parity: hourly pack names equal the hourly entry children and the steps the hourly autopilot job reports', async () => {
  const r = makeRoot({ config: CONFIG });
  try {
    const children = [];
    let sweeps = 0;
    // The read gate open for Gmail (a pass probe with its gmail task), so the hourly job-alert read is in the real list.
    r.write('data/read-probe.json', JSON.stringify({ result: 'pass', scripts: READ_SCRIPTS_HASH, tasks: { gmail: { result: 'pass', scripts: READ_SCRIPTS_HASH } } }));
    await freshRun({ root: r.root, packRoot: PACK_ROOT, passThrough: [], dataDir: r.data, runner: (cmd, args) => (children.push(basename(String(args[0]))), ''), out: () => {}, sweep: () => (sweeps++, null) });
    // With the LinkedIn acknowledgement the fast lane runs: the 24-hour catch-up (fresh-scan.mjs --fast-lane) and the
    // employer lookup before the hourly triage, the fast-lane digest (rank-queue.mjs --fast-lane-digest) after the hourly job.
    assert.deepEqual(children, ['fresh-scan.mjs', 'fresh-scan.mjs', 'fast-lane-resolve.mjs', 'autopilot.mjs', 'rank-queue.mjs', 'alert-mail.mjs', 'bigtech-feed.mjs', 'merge-post.mjs', 'prefilter.mjs']);
    // autopilot.mjs --hourly is the wrapper of the hourly job; its steps are the names its lines start with when every
    // condition holds (the read gate open with a passing preflight, the LinkedIn acknowledgement given, inside the
    // LinkedIn window).
    const paths = resolvePaths({ root: r.root, dataDir: r.data });
    const res = await hourly({ paths, today: '2026-12-03', deps: { runner: () => '', nowFn: () => zonedInstant('2026-12-03', 'America/Chicago', 12, 0), probe: { result: 'pass' }, preflight: async () => ({ ok: true, at: new Date().toISOString() }), out: () => {} } });
    const reported = new Set(res.lines.map((l) => /^([a-z ]+): /.exec(l)?.[1]).filter(Boolean));
    const real = new Set([...children.filter((c) => c !== 'autopilot.mjs'), ...reported]);
    assert.deepEqual(sorted(stepsFor('pack', 'hourly')), sorted(real), res.lines.join('\n'));
    assert.equal(sweeps, 1, 'the hourly entry asks for the weekly sweep start');
  } finally {
    r.cleanup();
  }
});

test('schedule parity: the weekly pack name is the sweep the hourly entry starts, scripts/ats-sweep.mjs', () => {
  assert.deepEqual(sorted(stepsFor('pack', 'weekly')), ['ats-sweep']);
  assert.ok(readdirSync(join(PACK_ROOT, 'scripts')).includes('ats-sweep.mjs'));
});
