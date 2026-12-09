// Review fix 2026-12-09, group g7 (schedule and setup, pack side): S-33/SD-20 a daily.mjs that stops early is a failed
// ledger row with a digest, S-34 a schedule time installed with --time is kept in config/student.yml, S-35 the first-run
// triage scores on the scheduled run's scale, X-02 fail-audit apply refuses lines in another shape. Temp roots, fake
// children and a stub agent only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { readRuns } from '../../lib/run-ledger.mjs';
import { loadStudentConfig } from '../../lib/config.mjs';
import { DAILY_STOPPED_LINE, scheduledRun } from '../../scripts/scheduled.mjs';
import { persistTime } from '../../scripts/schedule.mjs';
import { ON_REQUEST_REFUSAL, dailyTriage } from '../../scripts/daily-triage.mjs';
import { parseAudit } from '../../scripts/fail-audit.mjs';
import { healthLine } from '../../lib/shared/health-line.mjs';
import { makeRoot, PACK_ROOT, TODAY, jobUrl, line, pipelineText, runScript } from '../helpers/script-harness.mjs';
import { args, makeRunner, makeTriageRoot, readLedger, untriaged } from '../helpers/triage-harness.mjs';

const scriptOf = (argv) => basename(String(argv?.[0] ?? ''));
const run = (r, runner) => scheduledRun({ root: r.root, packRoot: PACK_ROOT, passThrough: [], dataDir: r.data, today: TODAY, runner, out: () => {} });

test('S-33 SD-20 a daily.mjs that prints its stop line is a failed ledger row and leaves a digest the health line reads as FAIL', async () => {
  const r = makeRoot({ config: 'automation: scheduled-discovery\n' });
  try {
    const stopped = (cmd, argv) => (scriptOf(argv) === 'daily.mjs' ? `${DAILY_STOPPED_LINE} early (config/student.yml: bad indentation)\n` : '');
    await run(r, stopped);
    assert.equal((await readRuns(r.data)).at(-1).status, 'failed');
    const digest = r.read(`data/digest/student-${TODAY}.md`);
    assert.match(digest, /^## Failures\n- daily run: student-daily: stopped early \(config\/student\.yml: bad indentation\)/m);
    assert.match(healthLine({ date: TODAY, digestText: digest }), /: FAIL \|.*failed steps 1/);
    // A daily run that finished keeps the ok row, and a digest it wrote is never replaced.
    r.write(`data/digest/student-${TODAY}.md`, '# kept\n');
    await run(r, () => 'student-daily: 5 step(s) ok, 0 failed\n');
    assert.equal((await readRuns(r.data)).at(-1).status, 'ok');
    await run(r, stopped);
    assert.equal(r.read(`data/digest/student-${TODAY}.md`), '# kept\n');
  } finally {
    r.cleanup();
  }
});

test('S-34 persistTime writes the installed --time to schedule.time, and nothing without --time, for the same time or with no config', async () => {
  const r = makeRoot({ config: 'schedule:\n  time: "06:00"\n' });
  try {
    const config = await loadStudentConfig({ root: r.root });
    assert.equal(persistTime({ root: r.root, config, time: undefined }), null);
    assert.equal(persistTime({ root: r.root, config, time: '6:00' }), null, 'the same time, padded');
    assert.equal(persistTime({ root: r.root, config: null, time: '07:30' }), null);
    assert.equal(persistTime({ root: r.root, config, time: '7:30' }), 'schedule.time is now 07:30 in config/student.yml');
    assert.equal((await loadStudentConfig({ root: r.root })).schedule.time, '07:30');
    const failed = persistTime({ root: r.root, config, time: '08:00', write: () => { throw new Error('disk full'); } });
    assert.match(failed, /^warning: the schedule runs at 08:00, but schedule\.time .* could not be set \(disk full\)/);
  } finally {
    r.cleanup();
  }
});

test('S-35 --first-run scores in a session against the first-run budget with ledger source first-run, then stops at that budget', async () => {
  const r = makeTriageRoot({ config: 'automation: manual\ntriage_budget:\n  daily: 0\n  first_run: 2\n', pending: untriaged(3) });
  try {
    const { runner, calls } = makeRunner(r);
    const res = await dailyTriage({ ...args(r), runner, firstRun: true, env: {} });
    assert.equal(res.ran, true, 'the daily budget of 0 does not stop the first run');
    assert.equal(res.triaged, 2);
    const argv = calls.claude[0].args;
    assert.equal(argv[argv.indexOf('--model') + 1], 'sonnet');
    assert.deepEqual(readLedger(r).map((x) => [x.source, x.rows]), [['first-run', '2']]);
    const said = [];
    const again = await dailyTriage({ ...args(r), runner, firstRun: true, env: {}, say: (l) => said.push(l) });
    assert.equal(again.ran, false);
    assert.match(said.join('\n'), /first-run triage: budget of 2 rows already used \(2 sent\)/);
    const refused = [];
    const headless = makeRunner(r);
    assert.equal((await dailyTriage({ ...args(r), runner: headless.runner, firstRun: true, env: { CAREER_OPS_SCHEDULED: '1' }, say: (l) => refused.push(l) })).ran, false);
    assert.equal(headless.calls.claude.length, 0);
    assert.ok(refused.includes(ON_REQUEST_REFUSAL));
  } finally {
    r.cleanup();
  }
});

test('X-02 fail-audit apply refuses a results file with a line in another shape and leaves pipeline.md unchanged', () => {
  const url = jobUrl(1001);
  const r = makeRoot();
  try {
    r.write('data/pipeline.md', pipelineText({ skipped: [line(url, 'Example Robotics', 'Role 1', 'Remote', 'triage=1.0; reason=experience mismatch; triaged=2026-11-01')] }));
    const before = r.read('data/pipeline.md');
    r.write('data/audit.txt', `- ${url}: WRONG, 4.0, fits\n`);
    const bad = runScript('fail-audit', ['apply', r.file('data/audit.txt')], r);
    assert.equal(bad.code, 2, bad.stdout);
    assert.match(bad.stderr, /line\(s\) 1 of .* are not in the format AUDIT: KEEP\|WRONG \| <url> \| <score>\/5 \| <reason>; pipeline\.md left unchanged/);
    assert.equal(r.read('data/pipeline.md'), before);
    const pick = runScript('fail-audit', ['pick'], r);
    assert.match(pick.stderr, /write one line per row you re-read/);
    assert.equal(JSON.parse(pick.stdout)[0].url, url, 'stdout stays plain JSON');
    r.write('data/audit.txt', `AUDIT: WRONG | ${url} | 4.0/5 | fits the role\n\n`);
    const good = runScript('fail-audit', ['apply', r.file('data/audit.txt')], r);
    assert.equal(good.code, 0, good.stderr);
    assert.deepEqual(JSON.parse(good.stdout), { audited: 1, returned: 1 });
    assert.deepEqual(parseAudit('AUDIT: KEEP | https://a.example/1 | 1.0 | right\nnote\n').bad, [2]);
  } finally {
    r.cleanup();
  }
});

test('S-32 the health line counts the personal scheduled.mjs failure notes as failed steps', () => {
  const base = ['## v2 (2026-12-09)', '', '- applied since the last digest: 0', '- replies to answer: 0', '- missed runs: none', '- waiting for Chrome: none'];
  const crashed = [...base, '- daily step daily failed (exit 1); the run went on', ''].join('\n');
  assert.match(healthLine({ date: 'd', digestText: crashed }), /^health d: FAIL \|.*failed steps 1/);
  const stopped = [...base, '- the daily run was stopped by SIGTERM; the steps after it did not run', '- daily step daily failed (timed out); the run went on', ''].join('\n');
  assert.match(healthLine({ date: 'd', digestText: stopped }), /failed steps 2/);
  const withDaily = [...base, '- failed steps: scan (exit 1); the run went on with the rest', '', '### Scheduled run', '- daily step autopilot failed (exit 1); the run went on', ''].join('\n');
  assert.match(healthLine({ date: 'd', digestText: withDaily }), /failed steps 2/);
  assert.match(healthLine({ date: 'd', digestText: [...base, ''].join('\n') }), /^health d: OK \|.*failed steps 0/);
});

// Every set-status.mjs call names the tracker row with --row; compat.json must list each flag those calls pass, so a
// release that drops one fails the compat review instead of every status change.
test('X-01 compat.json set-status contract lists every flag the pack passes to set-status.mjs', () => {
  const allowed = new Set(JSON.parse(readFileSync(join(PACK_ROOT, 'compat.json'), 'utf8')).cliContracts['set-status']);
  const files = ['scripts/inbox.mjs', 'scripts/after-apply.mjs', 'lib/shared/applied-row.mjs'];
  const passed = files.flatMap((f) => readFileSync(join(PACK_ROOT, f), 'utf8').split('\n')
    .filter((l) => /'set-status\.mjs',\s*\[?\s*'--/.test(l))
    .flatMap((l) => [...l.matchAll(/'(--[a-z-]+)'/g)].map((m) => `${f}: ${m[1]}`)));
  assert.ok(passed.some((p) => p.endsWith(': --row')), passed.join('; '));
  assert.deepEqual(passed.filter((p) => !allowed.has(p.split(': ')[1])), []);
});
