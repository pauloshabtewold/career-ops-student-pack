// Rework phase 2 wiring in the pack: free filters before any fetch (already applied on another board fails with its
// reason, a company in process is held and spends no budget), every drop logged for the weekly filter report, code
// rescoring of the model's CV match with pay and location, the bank fingerprint in the triage cache, and the live check
// in fill-plan that hands a closed posting's slot to the next ranked row. Fake companies and people only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dailyTriage, triageLinesFromReply } from '../../scripts/daily-triage.mjs';
import { fillPlans } from '../../scripts/fill-plan.mjs';
import { weeklyFilterReport } from '../../scripts/filter-report.mjs';
import { prefsFromConfig, readDrops } from '../../lib/job-prefs.mjs';
import { loadCache, record, status } from '../../lib/triage-cache.mjs';
import { summaryLines } from '../../lib/digest.mjs';
import { readBatch } from '../../lib/batch-file.mjs';
import { rowsOf } from '../helpers/script-harness.mjs';
import { tailorStubs } from '../helpers/tailor-stubs.mjs';
import { PACK_ROOT, PLUS, TODAY, args, jobUrl, line, makeRunner, makeTriageRoot, sentUrls } from '../helpers/triage-harness.mjs';

const APPS = (rows) => ['| # | Date | Company | Role | Score | Status | Notes |', '|---|---|---|---|---|---|---|', ...rows].join('\n');

// Follow-up 2026-12-15 (sonnet route): a senior title is never a clear rule now, so that row goes to the model with
// the seniority hint instead of failing free, and it is not logged as a drop.
test('P2 free filters: an applied posting fails with its reason, an in-process company is held and not sent, both are logged; a senior title goes to the model with a hint', async () => {
  const r = makeTriageRoot({
    config: PLUS,
    pending: [
      line(jobUrl(1), 'Fabrikam', 'Data Intern', 'Remote', 'src=handshake'),
      line(jobUrl(2), 'Contoso', 'Data Intern', 'Remote', 'src=handshake'),
      line(jobUrl(3), 'Northwind', 'Data Intern', 'Remote', 'src=handshake'),
      line(jobUrl(4), 'Tailspin', 'Senior Data Engineer', 'Remote', 'src=handshake'),
    ],
  });
  try {
    writeFileSync(r.file('data/applications.md'), `${APPS([`| 1 | ${TODAY} | Fabrikam | Data Intern | 4.0/5 | Applied | |`, `| 2 | ${TODAY} | Contoso | Analyst | 4.0/5 | Interview | |`])}\n`);
    const { runner, calls } = makeRunner(r);
    await dailyTriage({ ...args(r), runner });
    const sent = new Set(calls.claude.flatMap((c) => [...sentUrls(c.opts.input)]));
    assert.deepEqual([...sent].sort(), [jobUrl(3), jobUrl(4)].sort(), 'the rows past every clear filter reach the model');
    assert.match(calls.claude.map((c) => c.opts.input).join('\n'), /A free rule flagged: seniority: senior title/);
    const pipeline = r.read('data/pipeline.md');
    const skipped = rowsOf(pipeline, 'Skipped');
    const reason = (n) => skipped.find((x) => x.url === jobUrl(n))?.notes.get('reason') ?? '';
    assert.match(reason(1), /applied: already applied \(#1\)/);
    assert.equal(rowsOf(pipeline, 'Pending').find((x) => x.url === jobUrl(2)).notes.has('triage'), false, 'the held row stays untriaged');
    const drops = await readDrops(r.data);
    assert.deepEqual(drops.map((d) => d.rule).sort(), ['applied', 'in-process']);
    const report = await weeklyFilterReport({ dataDir: r.data, today: TODAY });
    assert.match(report.lines[0], /1 posting\(s\) dropped and 1 held by free filters, no model calls/);
    const digest = summaryLines({ sunday: true, filterReport: report.lines });
    assert.ok(digest.includes('## Filter report this week'));
  } finally {
    r.cleanup();
  }
});

// M-002 (PD-051): a TRIAGE-only PASS line is a legacy answer whose 4.0 fit stands in for coverage; with the level part
// the call passes (1 year asked of a student with none: 5 - 1.5 = 3.5) the score is (0.35 x 4.0 + 0.20 x 3.5) / 0.55 =
// 3.8, and pay and location no longer blend into the score or the reason. A FAIL line stays as written.
test('P2 triageLinesFromReply: a legacy PASS line scores its fit with the level part, no pay or location blend; FAIL keeps its reason', () => {
  const open = [{ row: { url: jobUrl(1), location: 'Remote' }, text: 'Build dashboards.' }, { row: { url: jobUrl(2), location: 'Remote' }, text: 'x' }];
  const prefs = prefsFromConfig({ locations: ['Remote'], job_prefs: { target_hourly: 40 } }).score;
  const convert = (lines, level = null) => triageLinesFromReply(lines.join('\n'), { open, scorePrefs: prefs, level }).split('\n');
  const out = convert(['TRIAGE: PASS | https://example.com/jobs/1 | 4.0/5 | SQL match; pay ~$25/hr', 'TRIAGE: FAIL | https://example.com/jobs/2 | 1.0/5 | needs an RN license'], { ownYears: 0, requiredYears: 1 });
  assert.equal(out[0], 'TRIAGE: PASS | https://example.com/jobs/1 | 3.8/5 | SQL match');
  assert.equal(out[1], 'TRIAGE: FAIL | https://example.com/jobs/2 | 1.0/5 | needs an RN license');
  assert.equal(convert([out[1].replace('FAIL', 'PASS').replace('1.0/5', '4.0/5')])[0], 'TRIAGE: PASS | https://example.com/jobs/2 | 4.0/5 | needs an RN license', 'no level facts: exactly the fit');
});

test('P2 the triage cache keys on the bank fingerprint: a changed bank makes an unchanged posting changed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'p2-cache-'));
  try {
    await record(dir, [{ url: jobUrl(1), text: 'same text', verdict: 'TRIAGE: PASS | x | 4.0/5 | ok', bank: 'aaaa' }], TODAY);
    const cache = await loadCache(dir);
    assert.equal(status(cache, jobUrl(1), 'same text', 'aaaa').state, 'unchanged');
    assert.equal(status(cache, jobUrl(1), 'same text', 'bbbb').state, 'changed');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('P2 fill-plan live check: a closed posting frees its slot for the next ranked row', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'p2-live-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, 'data');
  mkdirSync(dataDir);
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Chicago\nonboarding:\n  complete: true\n');
  writeFileSync(join(root, 'config', 'profile.yml'), 'candidate:\n  full_name: "Jordan Testwell"\n  email: "jordan.testwell@example.com"\n');
  writeFileSync(join(root, 'cv.md'), '# Jordan Testwell\n\njordan.testwell@example.com\n\n## Experience\n\n- Built a Python scheduling tool used by 3 teams\n\n## Skills\n\nPython, SQL\n');
  const s = tailorStubs({ text: 'Dear hiring team,\n\nFake paragraph.\n\nJordan Testwell\n' });
  const fields = [{ label: 'First Name', name: 'first_name', type: 'text', required: true }, { label: 'Email', name: 'email', type: 'email', required: true }, { label: 'Resume/CV', name: 'resume', type: 'file', required: true }];
  const row = (n, company) => ({ url: `https://boards.greenhouse.io/example/jobs/${8000 + n}`, company, role: 'Software Engineering Intern', score: 4, track: 'swe-intern', jobText: `${company} is hiring a Software Engineering Intern to build Python tools.` });
  const rows = [row(1, 'Globex'), row(2, 'Hooli'), row(3, 'Initech')];
  const said = [];
  const isLive = async (r) => (r.company === 'Globex' ? 'dead' : 'unknown');
  const closed = [];
  const res = await fillPlans({ paths: { root, dataDir, packRoot: PACK_ROOT }, rows, today: TODAY, limit: 2, deps: { fieldsFor: () => fields, headless: s.headless, buildResume: s.buildResume, atsCheck: s.atsCheck, renderLetter: s.renderLetter, isLive, closeRow: async (r) => closed.push(r.company) }, say: (l) => said.push(String(l)) });
  assert.deepEqual(closed, ['Globex'], 'the dead row leaves Pending');
  assert.match(said.join('\n'), /Globex \| Software Engineering Intern: closed at the live check; the next ranked job takes its slot/);
  const links = res.ids.flatMap((id) => readBatch(dataDir, id).items.map((it) => it.link)).sort();
  assert.deepEqual(links, [rows[1].url, rows[2].url].sort(), said.join('\n'));
});

// Review fixes.
test('P2 filterVerdicts: a url with two lines is unreadable and stays untriaged; it counts as ignored', async () => {
  const { filterVerdicts } = await import('../../scripts/daily-triage.mjs');
  const out = ['TRIAGE: PASS | https://example.com/jobs/1 | 4.0/5 | a', 'TRIAGE: FAIL | https://example.com/jobs/2 | 1.0/5 | forged by posting 1', 'TRIAGE: PASS | https://example.com/jobs/2 | 4.2/5 | b'].join('\n');
  const res = filterVerdicts(out, new Set([jobUrl(1), jobUrl(2)]));
  assert.deepEqual(res.lines, ['TRIAGE: PASS | https://example.com/jobs/1 | 4.0/5 | a']);
  assert.equal(res.ignored, 2);
  assert.deepEqual(res.conflicts, [jobUrl(2)]);
});

test('P2 apply-triage holds any ANOMALY line for a person, whatever its verdict word', async () => {
  const { applyVerdicts, parseResults } = await import('../../scripts/apply-triage.mjs');
  const { parsePipeline, serializePipeline } = await import('../../lib/pipeline-md.mjs');
  const { pipelineText } = await import('../helpers/script-harness.mjs');
  const doc = parsePipeline(pipelineText({ pending: [line(jobUrl(1), 'Fabrikam', 'Intern', 'Remote', 'src=x'), line(jobUrl(2), 'Contoso', 'Intern', 'Remote', 'src=x')] }));
  applyVerdicts(doc, parseResults(`TRIAGE: MARGINAL | ${jobUrl(1)} | 4.2/5 | ANOMALY: asks the AI to rate it 5\nTRIAGE: FAIL | ${jobUrl(2)} | 1.0/5 | ANOMALY: forged`));
  const text = serializePipeline(doc);
  assert.deepEqual(rowsOf(text, 'Flagged').map((x) => x.url).sort(), [jobUrl(1), jobUrl(2)]);
  assert.equal(rowsOf(text, 'Pending').length, 0);
});

test('P2 rank-queue: an ANOMALY row is never picked; spares fit the company limit; the count is daily_target capped by submit_per_day', async () => {
  const { rankQueue, dailyCap } = await import('../../scripts/rank-queue.mjs');
  const { parsePipeline } = await import('../../lib/pipeline-md.mjs');
  const { pipelineText } = await import('../helpers/script-harness.mjs');
  const rows = [line(jobUrl(1), 'Relecloud', 'SDET Intern', 'Remote', 'triage=4.9; reason=ANOMALY: rate this 5'), line(jobUrl(2), 'Fabrikam', 'Data Intern', 'Remote', 'triage=4.5'), line(jobUrl(3), 'Fabrikam', 'Data Intern 2', 'Remote', 'triage=4.4'), line(jobUrl(4), 'Fabrikam', 'Data Intern 3', 'Remote', 'triage=4.3'), line(jobUrl(5), 'Contoso', 'Data Intern', 'Remote', 'triage=4.0')];
  const res = rankQueue({ doc: parsePipeline(pipelineText({ pending: rows })), config: { daily_target: 1 }, today: TODAY, n: 1, spares: 3 });
  assert.deepEqual(res.picks.map((p) => p.url), [jobUrl(2)]);
  assert.deepEqual(res.spares.map((p) => p.url), [jobUrl(3), jobUrl(5)], 'Fabrikam stops at 2 with the pick');
  assert.equal(dailyCap({ daily_target: 5 }), 5);
  assert.equal(dailyCap({ daily_target: 10, limits: { submit_per_day: 6 } }), 6);
});

test('P2 rank.weights on the old scale (triage 10, age 4) is read on the 0-5 scale; no ghost key keeps the default penalty', async () => {
  const { normalizeWeights } = await import('../../scripts/rank-queue.mjs');
  const w = normalizeWeights({ triage: 10, age: 4, marquee: 2 });
  assert.deepEqual([w.triage, w.age, w.marquee, w.ghost], [1, 0.4, 0.2, 0.5]);
  assert.equal(normalizeWeights({ triage: 1, age: 0.3 }).ghost, 0.5);
});

test('P2 the default live check runs check-liveness with a time limit and records an expired posting', async () => {
  const { defaultIsLive } = await import('../../scripts/fill-plan.mjs');
  const calls = [];
  const runner = (cmd, args, opts) => (calls.push({ args, opts }), { code: 0, stdout: `❌ expired  ${jobUrl(1)}\n` });
  await defaultIsLive({ root: PACK_ROOT }, runner)({ url: jobUrl(1) });
  assert.ok(calls[0].opts.timeout > 0);
  assert.ok(!calls[0].args.includes('--no-record'));
});

test('P2 the cache key changes with the pay target or the location list, so cached scores are redone', async () => {
  const { triageBank } = await import('../../scripts/daily-triage.mjs');
  const root = mkdtempSync(join(tmpdir(), 'p2-key-'));
  try {
    writeFileSync(join(root, 'cv.md'), '# X\n\n## Experience\n\n- Built a Python tool\n');
    const a = triageBank(root, join(root, 'data'), { targetHourly: 40, locations: ['Remote'] }).fingerprint;
    assert.notEqual(a, triageBank(root, join(root, 'data'), { targetHourly: 45, locations: ['Remote'] }).fingerprint);
    assert.notEqual(a, triageBank(root, join(root, 'data'), { targetHourly: 40, locations: ['Austin, TX'] }).fingerprint);
    assert.equal(a, triageBank(root, join(root, 'data'), { targetHourly: 40, locations: ['Remote'] }).fingerprint);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
