// Rework phase 2 wiring in the pack: free filters before any fetch (already applied on another board fails with its
// reason, a company in process is held and spends no budget), every drop logged for the weekly filter report, code
// rescoring of the model's CV match with pay and location, the bank fingerprint in the triage cache, and the live check
// in fill-plan that hands a closed posting's slot to the next ranked row. Fake companies and people only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dailyTriage, rescoreLines } from '../../scripts/daily-triage.mjs';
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

test('P2 free filters: an applied posting fails with its reason, an in-process company is held and not sent, both are logged', async () => {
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
    assert.deepEqual([...sent], [jobUrl(3)], 'only the row past every filter reaches the model');
    const pipeline = r.read('data/pipeline.md');
    const skipped = rowsOf(pipeline, 'Skipped');
    const reason = (n) => skipped.find((x) => x.url === jobUrl(n))?.notes.get('reason') ?? '';
    assert.match(reason(1), /applied: already applied \(#1\)/);
    assert.match(reason(4), /seniority: senior title/);
    assert.equal(rowsOf(pipeline, 'Pending').find((x) => x.url === jobUrl(2)).notes.has('triage'), false, 'the held row stays untriaged');
    const drops = await readDrops(r.data);
    assert.deepEqual(drops.map((d) => d.rule).sort(), ['applied', 'in-process', 'seniority']);
    const report = await weeklyFilterReport({ dataDir: r.data, today: TODAY });
    assert.match(report.lines[0], /2 posting\(s\) dropped and 1 held by free filters, no model calls/);
    const digest = summaryLines({ sunday: true, filterReport: report.lines });
    assert.ok(digest.includes('## Filter report this week'));
  } finally {
    r.cleanup();
  }
});

test('P2 rescoreLines: CV 50%, estimated pay inside the gap, remote location; FAIL keeps its reason', () => {
  const open = [{ row: { url: jobUrl(1), location: 'Remote' }, text: 'Build dashboards.' }, { row: { url: jobUrl(2), location: 'Remote' }, text: 'x' }];
  const prefs = prefsFromConfig({ locations: ['Remote'], job_prefs: { target_hourly: 40 } }).score;
  const out = rescoreLines(['TRIAGE: PASS | https://example.com/jobs/1 | 4.0/5 | SQL match; pay ~$25/hr', 'TRIAGE: FAIL | https://example.com/jobs/2 | 1.0/5 | needs an RN license'], open, prefs);
  assert.equal(out[0], 'TRIAGE: PASS | https://example.com/jobs/1 | 4.5/5 | cv 4.0 SQL match; pay 5.0 (estimated) estimated ~$25/hr vs target $40/hr; location 5.0 remote');
  assert.equal(out[1], 'TRIAGE: FAIL | https://example.com/jobs/2 | 1.0/5 | needs an RN license');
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
  const res = await fillPlans({ paths: { root, dataDir, packRoot: PACK_ROOT }, rows, today: TODAY, limit: 2, deps: { fieldsFor: () => fields, headless: s.headless, buildResume: s.buildResume, atsCheck: s.atsCheck, isLive }, say: (l) => said.push(String(l)) });
  assert.match(said.join('\n'), /Globex \| Software Engineering Intern: closed at the live check; the next ranked job takes its slot/);
  const links = res.ids.flatMap((id) => readBatch(dataDir, id).items.map((it) => it.link)).sort();
  assert.deepEqual(links, [rows[1].url, rows[2].url].sort(), said.join('\n'));
});
