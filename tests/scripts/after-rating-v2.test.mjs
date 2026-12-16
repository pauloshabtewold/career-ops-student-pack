// After-apply rating v2, script side: inbox accept/dismiss through set-status, the reapply hold in rank-queue, the
// Sunday outcome summary, the manual student's due-today and run-health lines, the class-timetable question, the inbox
// pass prompt (excerpts, every active company) and its failure ledger row. All names are invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeRoot, runScript, line, pipelineText, jobUrl, TODAY } from '../helpers/script-harness.mjs';
import { shiftDate } from '../helpers/budget-harness.mjs';
import { addProposals, readProposals, writeProposals } from '../../lib/shared/inbox-proposals.mjs';
import { resolveCommand } from '../../scripts/inbox.mjs';
import { outcomeSummary } from '../../scripts/outcome-report.mjs';
import { manualDue } from '../../scripts/session-start.mjs';
import { classScheduleAsk, seedClassSchedule } from '../../scripts/setup-flow.mjs';
import { ACTIVE_DAYS, activeCompanies, buildPrompt, inboxPass } from '../../scripts/inbox-pass.mjs';
import { join } from 'node:path';

const APP_HEAD = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n';

function withProposal(t, status = 'Rejected') {
  const r = makeRoot();
  t.after(() => r.cleanup());
  r.write('data/applications.md', `${APP_HEAD}| 3 | 2026-10-01 | Fabrikam | Data Intern | 4.0/5 | Applied | - | - | |\n`);
  const file = join(r.data, 'inbox-proposals.json');
  const { list, added } = addProposals([], [{ company: 'Fabrikam', role: 'Data Intern', num: '3', status, reason: 'ATS relay', mail: 'm1' }], TODAY);
  writeProposals(file, list);
  return { r, file, id: added[0].id, paths: { root: r.root, dataDir: r.data } };
}

test('inbox accept runs set-status for the proposal row, runs the rejected hook, and closes the proposal', async (t) => {
  const { r, file, id, paths } = withProposal(t);
  const calls = [];
  const runner = async (argv) => {
    calls.push(argv);
    return { code: 0, stdout: '', stderr: '' };
  };
  const said = [];
  const code = await resolveCommand({ paths, command: 'accept', id, today: TODAY, runner, print: (l) => said.push(l) });
  assert.equal(code, 0, said.join('\n'));
  assert.deepEqual(calls[0].slice(0, 4), ['set-status.mjs', '--row', '3', 'Rejected']);
  assert.match(calls[0][5], /prior status Applied; accepted inbox proposal/);
  assert.equal(readProposals(file)[0].state, 'accepted');
  assert.ok(said.some((l) => /Fabrikam: Rejected \(was Applied\)/.test(l)), said.join('\n'));
  assert.ok(r.exists('data/after-apply.json'), 'the rejected hook ran and wrote its store');
  assert.ok(JSON.parse(r.read('data/after-apply.json')).rejections.some((x) => x.company === 'Fabrikam'));
});

test('inbox accept leaves the proposal open when set-status fails; dismiss closes it without a status change', async (t) => {
  const { file, id, paths } = withProposal(t, 'Interview');
  const code = await resolveCommand({ paths, command: 'accept', id, today: TODAY, runner: async () => ({ code: 1 }), print: () => {} });
  assert.equal(code, 3);
  assert.equal(readProposals(file)[0].state, 'open');
  let ran = false;
  assert.equal(await resolveCommand({ paths, command: 'dismiss', id, today: TODAY, runner: async () => { ran = true; return { code: 0 }; }, print: () => {} }), 0);
  assert.equal(ran, false);
  assert.equal(readProposals(file)[0].state, 'dismissed');
  await assert.rejects(resolveCommand({ paths, command: 'accept', id, today: TODAY, runner: async () => ({ code: 0 }), print: () => {} }), /no open proposal/);
});

test('rank-queue holds a company whose stored reapplyAfter has not passed', (t) => {
  const r = makeRoot({ config: 'daily_target: 10\nscore_floor: 3.0\nrank:\n  weights:\n    triage: 1\n' });
  t.after(() => r.cleanup());
  r.write('data/pipeline.md', pipelineText({ pending: [line(jobUrl(1), 'Woodgrove', 'Data Intern', 'Remote', 'triage=4.5'), line(jobUrl(2), 'Litware', 'Data Intern', 'Remote', 'triage=4.0')] }));
  r.write('data/after-apply.json', JSON.stringify({ rejections: [{ company: 'Woodgrove', role: 'Analyst', reapplyAfter: shiftDate(TODAY, 30) }] }));
  const out = runScript('rank-queue', ['--json'], r);
  assert.equal(out.code, 0, out.stderr);
  const v = JSON.parse(out.stdout);
  assert.deepEqual((Array.isArray(v) ? v : v.rows).map((x) => x.url), [jobUrl(2)]);
  r.write('data/after-apply.json', JSON.stringify({ rejections: [{ company: 'Woodgrove', reapplyAfter: shiftDate(TODAY, -1) }] }));
  const later = JSON.parse(runScript('rank-queue', ['--json'], r).stdout);
  assert.equal((Array.isArray(later) ? later : later.rows).length, 2, 'a passed cooldown holds nothing');
});

test('the Sunday outcome summary is one line, empty before any applied row', (t) => {
  const r = makeRoot();
  t.after(() => r.cleanup());
  assert.equal(outcomeSummary({ dataDir: r.data, today: TODAY }), '');
  const rows = Array.from({ length: 6 }, (_, i) => `| ${i + 1} | 2026-09-01 | Co ${i} | Intern | 4.0/5 | ${i < 2 ? 'Interview' : 'Applied'} | - | - | src=gh-list |`);
  r.write('data/applications.md', `${APP_HEAD}${rows.join('\n')}\n`);
  const s = outcomeSummary({ dataDir: r.data, today: TODAY });
  assert.match(s, /^outcome report: 6 applied, 2 interviewed \(33%\); best source gh-list \(2 of 6\); scores vs interviews: not enough outcomes \(\d+ of 40\); say "outcome report" for the full table$/);
});

test('a manual student sees the due-today count and run-health problems at session start', async (t) => {
  const r = makeRoot();
  t.after(() => r.cleanup());
  const due = async () => ({ lines: ['today: oa Contoso due today', 'today: replies 2', 'stale: x'] });
  const lines = await manualDue({ root: r.root, dataDir: r.data, config: { timezone: 'America/Chicago' }, due, nowMs: Date.parse('2026-12-15T12:00:00Z') });
  assert.equal(lines[0], 'due today: 2 (oa Contoso due today; replies 2); say "daily run" for the full list');
  r.write('data/student-runs.tsv', ['start\tend\tkind\tstatus\tdetail', ...[1, 2, 3].map((d) => `2026-12-1${d}T12:00:00Z\t2026-12-1${d}T12:01:00Z\tinbox\tfailed\tnot JSON`)].join('\n') + '\n');
  const health = await manualDue({ root: r.root, dataDir: r.data, config: { timezone: 'America/Chicago' }, due: async () => ({ lines: [] }), nowMs: Date.parse('2026-12-15T12:00:00Z') });
  assert.ok(health.some((l) => /^run health: The inbox check has failed 3 runs in a row/.test(l)), health.join('\n'));
});

test('setup asks for the class timetable once and seeds interview and OA hours from it', (t) => {
  const r = makeRoot();
  t.after(() => r.cleanup());
  const said = [];
  const state = {};
  assert.equal(classScheduleAsk({ config: {}, root: r.root, state, today: TODAY, say: (l) => said.push(l) }), true);
  assert.equal(state.classes_asked, TODAY);
  assert.equal(classScheduleAsk({ config: {}, root: r.root, state, today: TODAY, say: () => {} }), false, 'asked once');
  const written = seedClassSchedule({ root: r.root, text: 'Mon Wed Fri 10:00-11:15; Tue Thu 1-2:30pm', say: () => {} });
  assert.equal(written.length, 3);
  assert.match(r.read('config/student.yml'), /interview_hours:[\s\S]*11:30-12:45/);
  assert.deepEqual(seedClassSchedule({ root: r.root, text: 'Mon 9-10', say: () => {} }), [], 'set keys are not overwritten');
});

test('inbox pass: every active company within 90 days is searched and the prompt asks for an excerpt', () => {
  const rows = Array.from({ length: 40 }, (_, i) => `| ${i + 1} | 2026-10-01 | Company ${i + 1} | Intern | 4.0/5 | Applied | - | - | |`);
  const companies = activeCompanies(`${APP_HEAD}${rows.join('\n')}\n`, TODAY);
  assert.equal(ACTIVE_DAYS, 90);
  assert.equal(companies.length, 40, 'no 30-company cap');
  const prompt = buildPrompt({ epoch: 1, assessmentDomains: ['hackerrank.com'], companies: companies.slice(0, 2) });
  assert.match(prompt, /excerpt/i);
  assert.match(prompt, /1,?000/);
});

test('inbox pass records a kind:inbox failed ledger row when it fails', async (t) => {
  const r = makeRoot();
  t.after(() => r.cleanup());
  const rows = [];
  const res = await inboxPass({ paths: { root: r.root, dataDir: r.data, packRoot: r.root }, config: { timezone: 'America/Chicago' }, agent: 'claude', agentPath: null, today: TODAY, runner: async () => ({ code: 1, stdout: '', stderr: 'boom' }), inboxDeps: { recordRun: async (dir, row) => rows.push(row) } });
  assert.ok(res, 'the pass returns its result');
  assert.equal(rows.at(-1)?.kind, 'inbox');
  assert.equal(rows.at(-1)?.status, 'failed');
});
