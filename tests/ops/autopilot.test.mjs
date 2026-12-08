// Assumed (M-005, M-004): scripts/autopilot.mjs exports autopilot({ paths, today, deps }), hourly() and unsubmittedApply(dataDir).
//   paths = resolvePaths({ root, dataDir }); config/student.yml is read from paths.root.
//   deps.runner(cmd, args, opts) runs every pack script child (rank-queue, fill-plan, cover, outreach-drafts, budget) as
//     runner(process.execPath, [script, ...args], opts); it returns stdout or throws { status, stderr }.
//   deps.probe is the read-probe record (null: no record, so the read gate stays closed); deps.out(line) gets progress.
//   A scheduled run never fills, submits or sends: approved items wait for the browser queue. Batches are written with
//   lib/batch-file.mjs under data/batches. autopilot appends its digest lines to data/digest/student-<today>.md, one line
//   per failed step, and never rejects. Approvals live in data/action-log.tsv as batch.approve rows (detail
//   batch=<id>;items=1,2) and a spent item as an apply.submit row (detail batch=<id>;item=<n>).
// The fake runner runs the read-only rank-queue.mjs for real and answers every other child itself. No browser, model or
// network is reached. Fake data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { basename, join } from 'node:path';
import { existsSync } from 'node:fs';
import { PAGE_MAX, listBatches, readBatch, writeBatches } from '../../lib/batch-file.mjs';
import { resolvePaths } from '../../lib/paths.mjs';
import { appendTsv, readTsv } from '../../lib/tsv.mjs';
import { autopilot, fillWaitingLine, hourly, unsubmittedApply } from '../../scripts/autopilot.mjs';
import { scheduledRun } from '../../scripts/scheduled.mjs';
import { LOG_HEADER, row } from '../helpers/budget-harness.mjs';
import { makeRoot, PACK_ROOT, TODAY, jobUrl, line, pipelineText } from '../helpers/script-harness.mjs';

const YESTERDAY = '2026-10-26';
const BASE = 'daily_target: 5\nscore_floor: 3.0\n';
const COMPANIES = ['Northwind Robotics', 'Contoso Analytics', 'Fabrikam Labs', 'Tailspin Data', 'Woodgrove Systems', 'Litware Health', 'Adatum Energy', 'Proseware Media', 'Lucerne Mapping', 'Wingtip Partners', 'Alpine Ski Tech', 'Blue Yonder Freight'];
const digestFile = `data/digest/student-${TODAY}.md`;
const scriptOf = (args) => basename(String(args?.[0] ?? ''));
const flag = (args, f) => (args.includes(f) ? String(args[args.indexOf(f) + 1]) : null);

function makePilotRoot(config) {
  const r = makeRoot({ config: `${BASE}${config}` });
  const pending = COMPANIES.map((c, i) => line(jobUrl(i + 1), c, `Data Analyst Intern ${i + 1}`, 'Remote', `triage=${(4.8 - i * 0.1).toFixed(1)}`));
  r.write('data/pipeline.md', pipelineText({ pending }));
  return r;
}

// An apply batch from yesterday with two items and no approval (applications need none); spent lists the items already
// submitted.
async function approvedBatch(r, { spent = [] } = {}) {
  const items = [1, 2].map((n) => ({ company: COMPANIES[n - 1], role: `Data Analyst Intern ${n}`, score: 4.5, preview: 'Fake letter preview.', link: jobUrl(n) }));
  const [id] = writeBatches(r.data, { date: YESTERDAY, kind: 'apply', items });
  const rows = [row({ ts: `${YESTERDAY}T20:00:00.000Z`, action: 'linkedin.profile_view', target: 'ex-view' })];
  for (const n of spent) rows.push(row({ ts: `${YESTERDAY}T21:00:00.000Z`, action: 'apply.submit', target: `ex-${n}`, company: COMPANIES[n - 1], detail: `batch=${id};item=${n}` }));
  await appendTsv(join(r.data, 'action-log.tsv'), LOG_HEADER, rows);
  return { id, approved: new Set([1, 2].map((n) => `${id}#${n}`)), used: new Set(spent.map((n) => `${id}#${n}`)) };
}

function fakeRunner({ approved = new Set(), used = new Set(), fail = () => false } = {}) {
  const calls = [];
  const runner = (cmd, args = [], opts = {}) => {
    calls.push({ cmd, args: [...args], opts });
    const script = scriptOf(args);
    if (fail(script, args)) throw Object.assign(new Error(`${script} failed`), { status: 1, stderr: 'fake failure' });
    if (script === 'budget.mjs' && args.includes('check')) {
      const key = `${flag(args, '--batch-id')}#${flag(args, '--item')}`;
      if (!approved.has(key) || used.has(key)) throw Object.assign(new Error('refused'), { status: 3, stderr: 'no unused logged approval' });
      return '';
    }
    if (script === 'rank-queue.mjs') return execFileSync(process.execPath, args, { cwd: opts.cwd ?? PACK_ROOT, encoding: 'utf8' });
    return '';
  };
  return { runner, calls };
}

async function runPilot(r, runnerOpts = {}) {
  const { runner, calls } = fakeRunner(runnerOpts);
  const lines = [];
  await autopilot({ paths: resolvePaths({ root: r.root, dataDir: r.data }), today: TODAY, deps: { runner, probe: null, out: (l) => lines.push(String(l)) } });
  const digest = r.exists(digestFile) ? r.read(digestFile) : '';
  return { calls, lines, digest };
}

// The hourly job on the same fixture, with no read-probe record: it reads nothing and submits nothing.
async function runHourly(r, runnerOpts = {}) {
  const { runner, calls } = fakeRunner(runnerOpts);
  const res = await hourly({ paths: resolvePaths({ root: r.root, dataDir: r.data }), today: TODAY, deps: { runner, probe: null, out: () => {} } });
  return { calls, lines: res.lines };
}

const submits = (calls) => calls.filter((c) => c.args.includes('submit') || (scriptOf(c.args) === 'budget.mjs' && c.args.includes('apply.submit')));
const logRows = async (r) => (existsSync(join(r.data, 'action-log.tsv')) ? (await readTsv(join(r.data, 'action-log.tsv'))).rows : []);

// M-005-S3-osdr
test('M-005-S3-osdr autopilot writes one-page apply and outreach batches with zero submits before approval', async () => {
  const r = makePilotRoot('chrome_in_schedule: yes\n');
  try {
    const { calls } = await runPilot(r);
    const batches = listBatches(r.data).map((id) => readBatch(r.data, id));
    const apply = batches.filter((b) => b.kind === 'apply' && b.date === TODAY);
    assert.ok(apply.length >= 1, `an apply batch for today: ${listBatches(r.data).join(', ')}`);
    for (const b of batches) assert.ok(b.items.length <= PAGE_MAX, `${b.id} fits one page`);
    const outreachRan = batches.some((b) => b.kind === 'outreach') || calls.some((c) => scriptOf(c.args) === 'outreach-drafts.mjs');
    assert.ok(outreachRan, 'the outreach batch step ran');
    for (const b of apply) assert.equal(b.approved, null, `${b.id} waits for the student's approval`);
    assert.deepEqual(submits(calls), [], 'nothing is submitted before a logged approval');
    assert.deepEqual((await logRows(r)).filter((x) => x.action === 'batch.approve'), [], 'the autopilot never approves for the student');
  } finally {
    r.cleanup();
  }
});

// M-005-S9-osdr
test('M-005-S9-osdr with chrome_in_schedule no the digest names the steps waiting for the browser queue', async () => {
  const r = makePilotRoot('chrome_in_schedule: no\n');
  try {
    const batch = await approvedBatch(r);
    const { calls, digest } = await runPilot(r, batch);
    assert.deepEqual(submits(calls), [], 'no submit step runs');
    const toFill = (await unsubmittedApply(r.data)).length;
    assert.ok(toFill >= 2, `yesterday's two items still wait: ${toFill}`);
    assert.ok(digest.includes(fillWaitingLine(toFill)), digest);
    const waiting = digest.split('\n').filter((l) => /browser steps waiting/i.test(l));
    assert.ok(waiting.length >= 1, `the digest has a browser-steps-waiting line:\n${digest}`);
    assert.ok(waiting.some((l) => /run my browser queue/.test(l)), `the session phrase is named: ${waiting.join(' / ')}`);
  } finally {
    r.cleanup();
  }
});

// M-005-S11-osdr
test('M-005-S11-osdr a failing autopilot step becomes a digest line and scheduled.mjs still exits 0', async () => {
  const r = makePilotRoot('chrome_in_schedule: no\n');
  try {
    const { digest } = await runPilot(r, { fail: (script) => script === 'fill-plan.mjs' });
    const failed = digest.split('\n').filter((l) => /fill[- ]?plan/i.test(l) && /(fail|stopp|error|threw)/i.test(l));
    assert.equal(failed.length, 1, `one digest line names the failed fill-plan step:\n${digest}`);
  } finally {
    r.cleanup();
  }
  const s = makePilotRoot('automation: scheduled-discovery\nchrome_in_schedule: no\n');
  try {
    const runner = () => {
      throw Object.assign(new Error('child failed'), { status: 1, stderr: 'fake failure' });
    };
    const code = await scheduledRun({ root: s.root, packRoot: PACK_ROOT, passThrough: [], dataDir: s.data, today: TODAY, runner, out: () => {} });
    assert.equal(code, 0, 'scheduledRun resolves 0 when every step throws');
  } finally {
    s.cleanup();
  }
});

// M-005-S15-osdr
test('M-005-S15-osdr neither the daily nor the hourly run submits an application item; the unsubmitted one waits for a session', async () => {
  const r = makePilotRoot('chrome_in_schedule: yes\n');
  try {
    const batch = await approvedBatch(r, { spent: [1] });
    const unsent = await unsubmittedApply(r.data);
    assert.equal(unsent.length, 1, `only item 2 is unsubmitted: ${JSON.stringify(unsent)}`);
    const hourlyRun = await runHourly(r, batch);
    assert.deepEqual(submits(hourlyRun.calls), [], 'the hourly run submits nothing');
    assert.ok(hourlyRun.lines.includes(fillWaitingLine(1)), hourlyRun.lines.join('\n'));
    const daily = await runPilot(r, batch);
    assert.deepEqual(submits(daily.calls), [], 'the daily run submits nothing');
    assert.ok(daily.digest.includes(fillWaitingLine((await unsubmittedApply(r.data)).length)), daily.digest);
  } finally {
    r.cleanup();
  }
});

// M-004-S12
test('M-004-S12 unsubmittedApply lists every unsubmitted, unblocked apply item with no approval and leaves out finish-yourself, pending, blocked and outreach items', async () => {
  const r = makePilotRoot('chrome_in_schedule: no\n');
  try {
    const items = [1, 2, 3, 4, 5].map((n) => ({ company: COMPANIES[n - 1], role: `Data Analyst Intern ${n}`, score: 4.5, preview: 'Fake letter preview.', link: jobUrl(n) }));
    const [id] = writeBatches(r.data, { date: YESTERDAY, kind: 'apply', items, finishYourself: [{ company: COMPANIES[4], role: 'Data Analyst Intern 5', link: jobUrl(5), reason: 'CAPTCHA' }] });
    writeBatches(r.data, { date: YESTERDAY, kind: 'outreach', items: [{ company: COMPANIES[6], role: 'Recruiter', score: null, preview: 'Fake note.', link: 'https://example.com/in/fake', kind: 'linkedin.connect' }] });
    const at = (h) => `${YESTERDAY}T${h}:00:00.000Z`;
    await appendTsv(join(r.data, 'action-log.tsv'), LOG_HEADER, [
      row({ ts: at(20), action: 'apply.submit', target: 'ex-2', company: COMPANIES[1], detail: `batch=${id};item=2` }),
      row({ ts: at(20), action: 'apply.pending', target: 'ex-3', company: COMPANIES[2], approval: 'submit it', detail: `batch=${id};item=3` }),
      row({ ts: at(21), action: 'apply.pending', target: 'ex-4', company: COMPANIES[3], approval: 'submit it', detail: `batch=${id};item=4` }),
      row({ ts: at(22), action: 'apply.blocked', target: 'ex-4', company: COMPANIES[3], approval: 'site refused the click', detail: `batch=${id};item=4` }),
    ]);
    assert.deepEqual((await logRows(r)).filter((x) => x.action === 'batch.approve'), [], 'no approval anywhere');
    const list = await unsubmittedApply(r.data);
    assert.deepEqual(list.map((x) => `${x.batchId}#${x.item}`), [`${id}#1`], JSON.stringify(list));
    assert.equal(list[0].company, COMPANIES[0]);
  } finally {
    r.cleanup();
  }
});

// Rework phase 2 review fixes: the prepared count follows daily_target (capped by submit_per_day), the ranked list is
// measured at that count, and spares go to fill-plan so a dead job's slot is refilled.
test('P2 autopilot ranks at daily_target and hands fill-plan spares past it', async () => {
  const r = makePilotRoot('chrome_in_schedule: no\n');
  try {
    const { calls } = await runPilot(r);
    const rank = calls.find((c) => scriptOf(c.args) === 'rank-queue.mjs');
    assert.equal(flag(rank.args, '--n'), '5', 'daily_target 5, not submit_per_day 10');
    assert.ok(Number(flag(rank.args, '--spares')) >= 5, rank.args.join(' '));
    const fill = calls.find((c) => scriptOf(c.args) === 'fill-plan.mjs');
    const rows = JSON.parse(r.read(`data/.autopilot-rows-${TODAY}.json`));
    assert.ok(fill, 'fill-plan ran');
    assert.equal(flag(fill.args, '--n'), '5', 'fill-plan prepares at most daily_target, not one per row it is handed');
    assert.ok(rows.length > 5, `spares go with the picks: ${rows.length} rows`);
  } finally {
    r.cleanup();
  }
});
