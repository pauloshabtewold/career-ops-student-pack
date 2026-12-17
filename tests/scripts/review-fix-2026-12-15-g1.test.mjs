// Review 2026-12-15 group g1, pack side. TR-1: a Skipped row failed as a duplicate is not the original, so a row the
// recheck reopened is not failed as a duplicate of its own copy. TR-2: recheck reads a kept row again once the rules
// change (rules=<version>), and a reopened row that triage fails on a judgment reason is still picked for the audit.
// PI-1/TR-3: recheck reruns the prefilter's own row rule on its title drops. TR-4/TRD-3: apply reruns a cell rule on
// the cells of a WRONG row with no saved text. TR-5/TRD-2: apply runs the scam rules before a WRONG returns. TRD-1: the
// free rules read the whole fetched text, the model 6000 characters. AI-2/AID-1: the recheck runs once a week from
// daily.mjs and, for a manual student, from session start. Invented companies and urls; no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeRoot, runScript, line, pipelineText, rowsOf, jobUrl, PACK_ROOT, TODAY } from '../helpers/script-harness.mjs';
import { createFakeUpstream } from '../helpers/fake-upstream.mjs';
import { save as saveJd } from '../../lib/jd-store.mjs';
import { studentFromConfig } from '../../lib/jd-rules.mjs';
import { fetchPosting, knownDuplicates, knownPostings, modelText, preModel } from '../../scripts/daily-triage.mjs';
import { RECHECK_MARK, applyAudit, parseAudit, recheckDue, weeklyRecheck } from '../../scripts/fail-audit.mjs';
import { parsePipeline, serializePipeline } from '../../lib/pipeline-md.mjs';
import { dailyRun } from '../../scripts/daily.mjs';

const last = (out) => JSON.parse(out.stdout.trim().split('\n').at(-1));
const GH = (n) => `https://boards.greenhouse.io/examplecorp/jobs/${n}`;
const LEVER = (n) => `https://jobs.lever.co/examplecorp/${n}`;

test('TR-1 a reopened row is not failed as a duplicate of its own Skipped copy; a fresh third copy still is', () => {
  const a = GH(5001);
  const b = LEVER('5002');
  const c = 'https://examplecorp.wd5.myworkdayjobs.com/en-US/External/job/Data-Intern_R-5003';
  // A was skipped by a rule, then B (the same opening on Lever) was failed as a duplicate of A; recheck reopened A.
  const reopened = pipelineText({
    pending: [line(a, 'Example Corp', 'Data Intern', 'Remote', 'audited=2026-12-13')],
    skipped: [line(b, 'Example Corp', 'Data Intern', 'Remote', `triage=0.0; reason=duplicate of ${a}`)],
  });
  const res = knownDuplicates([{ url: a, company: 'Example Corp', title: 'Data Intern' }], knownPostings(reopened));
  assert.deepEqual(res.lines, [], 'A goes on to triage');
  assert.deepEqual(res.rest.map((r) => r.url), [a]);
  // The original A, still Skipped by its rule, keeps catching a later copy.
  const skippedA = pipelineText({ skipped: [line(a, 'Example Corp', 'Data Intern', 'Remote', 'triage=0.0; reason=rule language: asks for spanish')] });
  assert.match(knownDuplicates([{ url: c, company: 'Example Corp', title: 'Data Intern' }], knownPostings(skippedA)).lines[0] ?? '', /duplicate of https:\/\/boards\.greenhouse\.io/);
  // The shared filter and prefilter wordings are copies too.
  for (const reason of [`rule duplicate: same company and title as ${a} on another board`, `Title pre-filter: duplicate of ${a} (same job id)`]) {
    const text = pipelineText({ pending: [line(a, 'Example Corp', 'Data Intern', 'Remote', '')], skipped: [line(b, 'Example Corp', 'Data Intern', 'Remote', `triage=0.0; reason=${reason}`)] });
    assert.deepEqual(knownDuplicates([{ url: a, company: 'Example Corp', title: 'Data Intern' }], knownPostings(text)).lines, [], reason);
  }
});

// Follow-up 2026-12-15 (sonnet route): the kept rule here was years, which is never clear now (its FAIL reopens to
// triage, model with a hint); a must-have word the text never names is clear, so it stands in for a kept rule.
test('TR-2 recheck reads a kept row again once the rules change, and an old audited= row once', () => {
  const r = makeRoot({ config: 'must_have:\n  - Rust\n' });
  try {
    const [years, legacy] = [5101, 5102].map(jobUrl);
    r.write('data/pipeline.md', pipelineText({
      skipped: [
        line(years, 'Sample Labs', 'ML Intern', 'Remote', 'triage=0.0; reason=rule must-have keyword; triaged=2026-12-01'),
        line(legacy, 'Sample Labs', 'QA Intern', 'Remote', 'triage=0.0; reason=rule must-have keyword; triaged=2026-11-30; audited=2026-12-06'),
      ],
    }));
    saveJd(r.data, years, 'ML Intern. Train models in Python.');
    saveJd(r.data, legacy, 'QA Intern. Test web apps in Python.');
    const first = runScript('fail-audit', ['recheck'], r);
    assert.equal(first.code, 0, first.stderr);
    assert.deepEqual(last(first), { rechecked: 2, reopened: 0, kept: 2 }, 'a row an earlier recheck marked audited= is read again');
    const version = rowsOf(r.read('data/pipeline.md'), 'Skipped').find((x) => x.url === years).notes.get('rules');
    assert.match(version ?? '', /^[0-9a-f]{12}$/);
    assert.deepEqual(last(runScript('fail-audit', ['recheck'], r)), { rechecked: 0, reopened: 0, kept: 0 }, 'same rules: not read again');
    // A config change is a rules change: the must-have word is gone.
    writeFileSync(r.file('config/student.yml'), 'timezone: America/Chicago\n');
    const again = runScript('fail-audit', ['recheck'], r);
    assert.deepEqual(last(again), { rechecked: 2, reopened: 2, kept: 0 }, again.stderr);
  } finally {
    r.cleanup();
  }
});

test('TR-2 a row recheck reopened and triage then failed on a judgment reason is picked for the audit, once', () => {
  const r = makeRoot();
  try {
    const url = jobUrl(5201);
    r.write('data/pipeline.md', pipelineText({ skipped: [line(url, 'Contoso', 'Web Intern', 'Remote', 'audited=2026-12-13; rules=0123456789ab; triage=1.0; reason=graduation window: graduates 2025 only')] }));
    const pick = runScript('fail-audit', ['pick'], r);
    assert.deepEqual(JSON.parse(pick.stdout).map((x) => x.url), [url]);
    writeFileSync(r.file('results.txt'), `AUDIT: KEEP | ${url} | 1.0/5 | window right\n`);
    assert.equal(runScript('fail-audit', ['apply', r.file('results.txt')], r).code, 0);
    const row = rowsOf(r.read('data/pipeline.md'), 'Skipped')[0];
    assert.equal(row.notes.get('audited'), TODAY);
    assert.ok(!row.notes.has('rules'), 'the audit read it, so the audited= is the audit\'s now');
    assert.deepEqual(JSON.parse(runScript('fail-audit', ['pick'], r).stdout), []);
  } finally {
    r.cleanup();
  }
});

test('PI-1/TR-3 recheck reruns the prefilter row rule on its title and location drops, never on duplicates', () => {
  const r = makeRoot({ config: 'locations:\n  - Boston, MA\n' });
  try {
    const [senior, boston, seattle, dup, applied] = [5301, 5302, 5303, 5304, 5305].map(jobUrl);
    r.write('data/pipeline.md', pipelineText({
      skipped: [
        line(senior, 'Mercy Health', 'Senior Nursing Student Extern', 'Boston, MA', 'triage=0.0; reason=Title pre-filter: above entry level (Senior Nursing Student Extern); triaged=2026-12-01'),
        line(boston, 'Example Robotics', 'Data Intern', 'Boston, MA', 'triage=0.0; reason=Title pre-filter: location not in your list (Data Intern); triaged=2026-12-01'),
        line(seattle, 'Example Robotics', 'QA Intern', 'Seattle, WA', 'triage=0.0; reason=Title pre-filter: location not in your list (QA Intern); triaged=2026-12-01'),
        line(dup, 'Example Robotics', 'ML Intern', 'Boston, MA', `triage=0.0; reason=Title pre-filter: duplicate of ${jobUrl(9)} (same job id); triaged=2026-12-01`),
        line(applied, 'Example Robotics', 'Ops Intern', 'Boston, MA', 'triage=0.0; reason=Title pre-filter: already applied (#4) under another URL; triaged=2026-12-01'),
      ],
    }));
    const out = runScript('fail-audit', ['recheck'], r);
    assert.equal(out.code, 0, out.stderr);
    assert.deepEqual(last(out), { rechecked: 3, reopened: 2, kept: 1 });
    const doc = r.read('data/pipeline.md');
    assert.deepEqual(rowsOf(doc, 'Pending').map((x) => x.url).sort(), [senior, boston].sort());
    const skipped = rowsOf(doc, 'Skipped');
    assert.ok(skipped.find((x) => x.url === seattle).notes.has('rules'));
    for (const url of [dup, applied]) assert.ok(!skipped.find((x) => x.url === url).notes.has('rules'), `${url} is about the queue, not the row`);
    assert.match(r.read('data/triage-audit.tsv'), /still fails Title pre-filter: location not in your list/);
  } finally {
    r.cleanup();
  }
});

// Follow-up 2026-12-15 (sonnet route): a seniority title and an agency name are never clear rules now, so a WRONG
// returns past them; a remote-only location cell (mode) is a clear cell rule and still keeps its WRONG row.
test('TR-4/TRD-3 and TR-5/TRD-2 apply reruns cell rules on a WRONG row with no saved text and the scam rules on saved text', () => {
  const r = makeRoot({ config: 'job_prefs:\n  work_modes: [onsite, hybrid]\n' });
  try {
    const [fixed, still, agency, scam, clean, mode] = [5401, 5402, 5403, 5404, 5405, 5406].map(jobUrl);
    r.write('data/pipeline.md', pipelineText({
      skipped: [
        line(fixed, 'Mercy Health', 'Staff Nurse III Extern', 'Austin, TX', 'triage=0.0; reason=rule seniority: level III+; triaged=2026-12-01'),
        line(still, 'Example Robotics', 'Accounting Intern Level 3', 'Austin, TX', 'triage=0.0; reason=rule seniority: level III+; triaged=2026-12-01'),
        line(agency, 'PayStart Staffing', 'Data Intern', 'Austin, TX', 'triage=0.0; reason=rule agency: company name reads as an agency (PayStart Staffing); triaged=2026-12-01'),
        line(scam, 'Fabrikam', 'Ops Intern', 'Austin, TX', 'triage=1.0; reason=rule pay: pays up to $10/hr, below your minimum $20/hr; triaged=2026-12-01'),
        line(clean, 'Contoso', 'Web Intern', 'Austin, TX', 'triage=1.0; reason=graduation window mismatch; triaged=2026-12-01'),
        line(mode, 'Sample Labs', 'QA Intern', 'Remote / US', 'triage=0.0; reason=rule work-mode: remote posting; you want onsite or hybrid; triaged=2026-12-01'),
      ],
    }));
    saveJd(r.data, scam, 'Ops Intern. You must purchase a $300 starter kit by wire transfer before your first day.');
    saveJd(r.data, clean, 'Web Intern. Open to students graduating in 2027. Build pages in React.');
    const picked = JSON.parse(runScript('fail-audit', ['pick'], r).stdout).map((x) => x.url);
    for (const url of [fixed, still, agency, scam, clean]) assert.ok(picked.includes(url), `${url} is picked`);
    writeFileSync(r.file('results.txt'), [fixed, still, agency, scam, clean, mode].map((u) => `AUDIT: WRONG | ${u} | 4.0/5 | fits`).join('\n'));
    const out = runScript('fail-audit', ['apply', r.file('results.txt')], r);
    assert.equal(out.code, 0, out.stderr);
    const doc = r.read('data/pipeline.md');
    assert.deepEqual(rowsOf(doc, 'Pending').map((x) => x.url).sort(), [fixed, still, agency, clean].sort());
    const log = r.read('data/triage-audit.tsv');
    assert.doesNotMatch(log, /still fails rule seniority/);
    assert.doesNotMatch(log, /still fails rule agency/);
    assert.match(log, /still fails rule work-mode/);
    assert.match(log, /still fails rule scam: scam-payment/);
    assert.doesNotMatch(log, /not re-checked/);
  } finally {
    r.cleanup();
  }
});

test('TRD-1 the free rules, the saved copy and the cache read the text past 6000 characters; the model reads 6000', async () => {
  const filler = 'We build data tools for hospitals. '.repeat(200);
  const raw = `Data Intern.\n${filler}\nRequires 6+ years of professional experience in data engineering.`;
  assert.ok(raw.indexOf('6+ years') > 6000);
  const row = { url: jobUrl(5501), company: 'Example Robotics', title: 'Data Intern', location: 'Remote', notes: new Map() };
  const fetched = await fetchPosting({ root: PACK_ROOT, row, runner: () => raw, mayFetch: async () => true });
  assert.ok(fetched.text.includes('6+ years'), 'the rules see the line past 6000 characters');
  const pre = preModel([{ row, ...fetched }], { student: studentFromConfig({}), cache: null, t1On: false, t16On: true, today: TODAY });
  // Follow-up 2026-12-15 (sonnet route): years is never a clear rule now, so the hit rides to the model as a hint.
  assert.deepEqual(pre.decided, []);
  assert.match(pre.send[0]?.hint ?? '', /\byears: /);
  assert.equal(modelText(fetched.text).length, 6000, 'the prompt is still cut');
});

test('AI-2/AID-1 the recheck runs once a week from daily.mjs under any automation, with a digest line', async () => {
  const up = createFakeUpstream();
  try {
    const data = join(up.root, 'data');
    const url = jobUrl(5601);
    writeFileSync(join(up.root, 'config', 'student.yml'), 'timezone: America/Chicago\nautomation: manual\npresets: []\n');
    writeFileSync(join(data, 'pipeline.md'), pipelineText({ skipped: [line(url, 'Example Robotics', 'Data Intern', 'Remote', 'triage=0.0; reason=rule closed; triaged=2026-12-01')] }));
    saveJd(data, url, 'Data Intern. Applications are reviewed until the position has been filled. Build dashboards in Python.');
    const run = (today) => dailyRun({ root: up.root, dataDir: data, packRoot: PACK_ROOT, today, now: () => new Date(`${today}T13:00:00Z`), fetchFn: async () => { throw new Error('no network in tests'); }, pingFetch: async () => { throw new Error('no network in tests'); }, env: {} });
    assert.equal(await run('2026-12-15'), 0);
    assert.match(readFileSync(join(data, 'digest', 'student-2026-12-15.md'), 'utf8'), /weekly free-rule recheck: 1 skipped row\(s\) read again, 1 back in Pending for triage/);
    assert.equal(readFileSync(join(data, RECHECK_MARK), 'utf8').trim(), '2026-12-15');
    assert.deepEqual(rowsOf(readFileSync(join(data, 'pipeline.md'), 'utf8'), 'Pending').map((x) => x.url), [url]);
    assert.equal(recheckDue(data, '2026-12-21'), false);
    assert.equal(recheckDue(data, '2026-12-22'), true);
  } finally {
    rmSync(up.root, { recursive: true, force: true });
  }
});

test('AI-2 weeklyRecheck: nothing without a pipeline, once per week with one', async () => {
  const r = makeRoot({ config: 'automation: manual\n' });
  try {
    assert.equal(await weeklyRecheck({ root: r.root, dataDir: r.data, config: { automation: 'manual' }, today: '2026-12-15' }), null);
    assert.ok(!existsSync(join(r.data, RECHECK_MARK)), 'no pipeline: not marked, so the first run after setup still rechecks');
    r.write('data/pipeline.md', pipelineText({}));
    assert.deepEqual(await weeklyRecheck({ root: r.root, dataDir: r.data, config: { automation: 'manual' }, today: '2026-12-15' }), { rechecked: 0, reopened: 0, kept: 0 });
    assert.equal(await weeklyRecheck({ root: r.root, dataDir: r.data, config: { automation: 'manual' }, today: '2026-12-16' }), null);
    const out = runScript('fail-audit', ['recheck', '--weekly'], r, { today: '2026-12-17' });
    assert.match(out.stdout, /weekly recheck not due/);
  } finally {
    r.cleanup();
  }
});

test('AI-2 session start runs the weekly recheck for a manual student only, with one line when rows came back', async () => {
  const { sessionStart } = await import('../../scripts/session-start.mjs');
  const update = async () => ({ lines: [], code: 0 });
  const refresh = () => ({ status: 'unchanged', line: '' });
  for (const automation of ['manual', 'scheduled-discovery']) {
    const r = makeRoot({ config: `automation: ${automation}\nonboarding:\n  complete: true\n` });
    try {
      const url = jobUrl(5701);
      r.write('data/pipeline.md', pipelineText({ skipped: [line(url, 'Example Robotics', 'Data Intern', 'Remote', 'triage=0.0; reason=rule closed; triaged=2026-12-01')] }));
      saveJd(r.data, url, 'Data Intern. Applications are reviewed until the position has been filled. Build dashboards in Python.');
      const lines = await sessionStart({ root: r.root, packRoot: PACK_ROOT, verify: () => ({ ok: true, restored: false }), dataDir: r.data, update, refresh, t14On: false });
      const back = rowsOf(r.read('data/pipeline.md'), 'Pending').map((x) => x.url);
      if (automation === 'manual') {
        assert.ok(lines.includes('weekly free-rule recheck: 1 skipped row(s) read again, 1 back in Pending for triage'), lines.join('\n'));
        assert.deepEqual(back, [url]);
        assert.ok(existsSync(join(r.data, RECHECK_MARK)));
      } else {
        assert.ok(!lines.some((l) => /recheck/.test(l)), 'a scheduled student gets it from daily.mjs');
        assert.deepEqual(back, []);
      }
    } finally {
      r.cleanup();
    }
  }
});

// The weekly judge's WRONG row carries daily triage's own score (scored: true); a session's apply returns it untriaged
// (fail-audit.test.mjs M-004-S8 and tests/scripts/fail-audit-session-score.test.mjs).
test('TR-7 (parity) a WRONG row the weekly judge returns keeps the deadline=, missing= and check= notes of its reason', () => {
  const r = makeRoot();
  try {
    const url = jobUrl(5801);
    const doc = parsePipeline(pipelineText({ skipped: [line(url, 'Example Robotics', 'Data Intern', 'Remote', 'triage=0.0; reason=graduation window mismatch; triaged=2026-12-01')] }));
    const { verdicts } = parseAudit(`AUDIT: WRONG | ${url} | 4.0/5 | strong fit check=browser-jd deadline=2026-12-20 missing: SQL / Excel\n`);
    assert.equal(applyAudit(doc, verdicts, TODAY, { scored: true }).returned, 1);
    const row = rowsOf(serializePipeline(doc), 'Pending')[0];
    assert.equal(row.notes.get('triage'), '4.0');
    assert.equal(row.notes.get('deadline'), '2026-12-20');
    assert.equal(row.notes.get('missing'), 'SQL / Excel');
    assert.equal(row.notes.get('check'), 'browser-jd');
  } finally {
    r.cleanup();
  }
});
