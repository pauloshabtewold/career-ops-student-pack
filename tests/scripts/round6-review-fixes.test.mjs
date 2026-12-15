// SYNTHETIC FIXTURE: placeholder companies, titles and URLs only.
// Round 6 review fixes:
// - a Pending job-alert row waiting for its employer posting gets flagged=<day> when parked, expires to Skipped after 14
//   days (resolve still takes it), is looked up least recently tried first, and is listed in the browser queue
// - the Flagged list keeps one slot for a row in its last days before expiry
// - the stale sweep leaves a plan a session or the Submit gate worked on, and retries a failed rebuild at most once a
//   day and not after two failures for the same cv.md
// - companyDomains never takes a hosted ATS (UKG, Paylocity, ADP, Teamtailor, ...) for the employer's own domain
// - linkedinAccepted needs a linkedin.com sender address, not only the display name
// - the daily top check skips a malformed URL instead of failing
// - the Workday listbox-button branch needs the widget flag
// No network, no model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parsePipeline } from '../../lib/pipeline-md.mjs';
import { writeBatches } from '../../lib/batch-file.mjs';
import { companyDomains } from '../../lib/outcome-rules.mjs';
import { linkedinAccepted } from '../../lib/shared/reply-watch.mjs';
import { pageFillScript } from '../../lib/shared/page-read-form.mjs';
import { ALERT_WAITING_MAX, FLAGGED_MAX, flaggedItems, waitingAlertItems } from '../../scripts/browser-queue.mjs';
import { STALE_SWEEP_TRIES, stalePackages, sweepStale } from '../../scripts/fill-plan.mjs';
import { ALERT_EXPIRED_REASON, autoResolve, byLastTry, dropRow, expireRows, main as flaggedMain, pendingLookupRows, resolveRow, rowId } from '../../scripts/flagged.mjs';
import { topRows } from '../../scripts/liveness-sweep.mjs';
import { mergePost } from '../../scripts/merge-post.mjs';
import { PACK_ROOT, line, makeRoot, pipelineText, rowsOf, sectionText } from '../helpers/script-harness.mjs';

const TODAY = '2026-12-15';
const noNetwork = async () => {
  throw new Error('no network');
};
const alertRow = (key, company, note = '') => line(`needs-url:${key}`, company, 'Software Engineer Intern', 'Remote', `src=linkedin-alert; check=employer-url${note ? `; ${note}` : ''}`);

// ---- waiting alert rows

test('R6 review: merge-post stamps flagged=<today> on a job-alert row it parks in Pending, before the board url', async () => {
  const r = makeRoot();
  try {
    r.write('data/pipeline.md', pipelineText({}));
    r.write('data/pipeline.staging.md', `${line('https://www.linkedin.com/jobs/view/4100000009', 'Northwind Robotics', 'Software Engineer, New Grad', 'Pittsburgh, PA', 'src=linkedin-alert; extid=4100000009')}\n`);
    await mergePost({ dataDir: r.data, today: TODAY, fetchFn: noNetwork });
    const text = sectionText(r.read('data/pipeline.md'), 'Pending');
    assert.match(text, /check=employer-url; flagged=2026-12-15; url=https:\/\/www\.linkedin\.com\/jobs\/view\/4100000009$/m, text);
  } finally {
    r.cleanup();
  }
});

test('R6 review: a waiting alert row expires to Skipped after 14 days, an unstamped one is stamped, and resolve still takes it', () => {
  const doc = parsePipeline(pipelineText({ pending: [
    alertRow('linkedin-alert-1', 'Old Co', 'flagged=2026-11-30'),
    alertRow('linkedin-alert-2', 'Fresh Co', 'flagged=2026-12-10'),
    alertRow('linkedin-alert-3', 'Unstamped Co'),
    line('https://boards.greenhouse.io/plainco/jobs/1', 'Plain Co', 'Data Intern'),
  ] }));
  const res = expireRows(doc, TODAY);
  assert.equal(res.expired, 1);
  assert.equal(res.alerts, 1);
  assert.equal(res.stamped, 1);
  const pending = pendingLookupRows(doc).map((x) => x.row);
  assert.deepEqual(pending.map((x) => x.company), ['Fresh Co', 'Unstamped Co']);
  assert.equal(pending[1].notes.get('flagged'), TODAY);
  const skipped = getSkipped(doc);
  assert.equal(skipped.length, 1);
  assert.match(skipped[0], /Old Co/);
  assert.match(skipped[0], new RegExp(`reason=${ALERT_EXPIRED_REASON}`));
  const moved = resolveRow(doc, 'needs-url:linkedin-alert-1', 'https://boards.greenhouse.io/oldco/jobs/5');
  assert.ok(moved.line, JSON.stringify(moved));
  const now = pendingLines(doc).find((l) => /Old Co/.test(l));
  assert.match(now, /^- \[ \] https:\/\/boards\.greenhouse\.io\/oldco\/jobs\/5 \| Old Co/);
  assert.doesNotMatch(now, /check=|reason=|flagged=/, 'the check, the expiry reason and the day go');
  assert.equal(getSkipped(doc).length, 0);
});

test('R6 review: the CLI expire line counts the waiting alert rows apart', async () => {
  const r = makeRoot();
  try {
    r.write('data/pipeline.md', pipelineText({ pending: [alertRow('linkedin-alert-1', 'Old Co', 'flagged=2026-11-20')] }));
    const out = [];
    assert.equal(await flaggedMain(['expire', '--root', r.root, '--data-dir', r.data, '--today', TODAY], { out: (l) => out.push(l) }), 0);
    assert.match(out.join('\n'), /0 row\(s\) moved to Skipped \('flagged, not resolved'\); 1 waiting alert row\(s\) moved to Skipped \('alert, employer posting not found'\)/);
  } finally {
    r.cleanup();
  }
});

test('R6 review: auto-resolve looks up the least recently tried alert rows first and stamps tried= only on a real miss', async () => {
  const r = makeRoot();
  try {
    r.write('data/pipeline.md', pipelineText({ pending: [
      alertRow('linkedin-alert-1', 'Tried Co', 'flagged=2026-12-10; tried=2026-12-14'),
      alertRow('linkedin-alert-2', 'Never A', 'flagged=2026-12-10'),
      alertRow('linkedin-alert-3', 'Never B', 'flagged=2026-12-10'),
    ] }));
    const looked = [];
    const lookup = async (row) => {
      looked.push(row.company);
      return looked.length === 1 ? { url: null, how: 'not found at employer' } : { url: null, how: 'deferred: time budget reached' };
    };
    await autoResolve({ dataDir: r.data, portalsFile: r.file('portals.yml'), lookup, fetch: noNetwork, say: () => {}, today: TODAY });
    assert.deepEqual(looked, ['Never A', 'Never B', 'Tried Co'], 'untried rows first, the oldest tried day next');
    const rows = rowsOf(r.read('data/pipeline.md'), 'Pending');
    assert.equal(rows.find((x) => x.company === 'Never A').notes.get('tried'), TODAY);
    assert.equal(rows.find((x) => x.company === 'Never B').notes.has('tried'), false, 'a deferred lookup is no try');
    assert.equal(rows.find((x) => x.company === 'Tried Co').notes.get('tried'), '2026-12-14');
    // Next day: the row cut by the budget goes first, the one tried today goes last.
    const order = byLastTry(pendingLookupRows(parsePipeline(r.read('data/pipeline.md')))).map((x) => x.row.company);
    assert.deepEqual(order, ['Never B', 'Tried Co', 'Never A']);
  } finally {
    r.cleanup();
  }
});

test('R6 review: the browser queue lists waiting alert rows, nearest expiry first, and drop by id moves one to Skipped', () => {
  const r = makeRoot();
  try {
    const pending = [
      alertRow('linkedin-alert-1', 'Third Co', 'flagged=2026-12-12'),
      alertRow('linkedin-alert-2', 'First Co', 'flagged=2026-12-02'),
      alertRow('linkedin-alert-3', 'No Day Co'),
      alertRow('linkedin-alert-4', 'Second Co', 'flagged=2026-12-05'),
    ];
    r.write('data/pipeline.md', pipelineText({ pending }));
    const items = waitingAlertItems(r.data);
    assert.equal(ALERT_WAITING_MAX, 3);
    assert.deepEqual(items.map((i) => i.target.split(' | ')[0]), ['waiting alert: First Co', 'waiting alert: Second Co', 'waiting alert: Third Co']);
    const doc = parsePipeline(r.read('data/pipeline.md'));
    const first = pendingLookupRows(doc).find((x) => x.row.company === 'First Co').row;
    assert.equal(items[0].id, `alert:${rowId(first)}`);
    assert.match(items[0].gate, new RegExp(`flagged\\.mjs resolve --id ${rowId(first)} --employer-url`));
    assert.doesNotMatch(items[0].gate, /needs-url/, 'the row is named by its id');
    const dropped = dropRow(doc, rowId(first), 'not hiring');
    assert.ok(dropped.line, JSON.stringify(dropped));
    assert.match(getSkipped(doc).join('\n'), /First Co.*reason=not hiring/);
  } finally {
    r.cleanup();
  }
});

test('R6 review: a Flagged row in its last days keeps the last queue slot when the rank leaves it out', () => {
  const r = makeRoot();
  try {
    const strong = Array.from({ length: 6 }, (_, i) => line(`https://www.indeed.com/viewjob?jk=s${i}`, `Strong ${i}`, 'Software Engineer New Grad', 'Remote', `flag=needs-url; flagged=2026-12-1${i % 4}; posted=2026-12-14`));
    const weak = line('https://www.indeed.com/viewjob?jk=w1', 'Weak Co', 'Data Analyst', 'Remote', 'flag=needs-url; flagged=2026-12-02');
    r.write('data/pipeline.md', pipelineText({ flagged: [...strong, weak] }));
    const items = flaggedItems(r.data, TODAY);
    assert.equal(items.length, FLAGGED_MAX);
    assert.match(items.at(-1).target, /Weak Co/, 'flagged 13 days ago, one day before it expires');
    // Not yet in its last days: the rank alone decides.
    r.write('data/pipeline.md', pipelineText({ flagged: [...strong, weak.replace('flagged=2026-12-02', 'flagged=2026-12-08')] }));
    assert.doesNotMatch(JSON.stringify(flaggedItems(r.data, TODAY)), /Weak Co/);
  } finally {
    r.cleanup();
  }
});

// ---- stale sweep

const LINK = 'https://boards.greenhouse.io/examplerobotics/jobs/8411';
function staleRoot(count = 1) {
  const r = makeRoot();
  writeFileSync(join(r.root, 'cv.md'), '# Jordan Testwell\n\n## Skills\nPython\n');
  const items = [];
  const files = [];
  for (let i = 1; i <= count; i += 1) {
    const pkg = join(r.data, 'packages', `2026-12-14-pkg${i}`);
    mkdirSync(pkg, { recursive: true });
    const resume = join(pkg, 'Jordan_Testwell_resume.pdf');
    writeFileSync(resume, '%PDF-1.4\n%%EOF\n');
    writeFileSync(join(pkg, 'manifest.json'), JSON.stringify({ url: `${LINK}${i}`, files: { resume } }));
    const old = new Date(Date.now() - 3600_000);
    utimesSync(resume, old, old);
    files.push(resume);
    items.push({ company: `Example Co ${i}`, role: 'Software Intern', score: 4, preview: 'Fake.', link: `${LINK}${i}` });
  }
  const [id] = writeBatches(r.data, { date: '2026-12-14', kind: 'apply', items });
  mkdirSync(join(r.data, 'fill-plans', id), { recursive: true });
  const batchFile = join(r.data, 'batches', `${id}.json`);
  const batch = JSON.parse(readFileSync(batchFile, 'utf8'));
  const plans = [];
  batch.items = batch.items.map((it, k) => {
    const plan = join(r.data, 'fill-plans', id, `${k + 1}.json`);
    writeFileSync(plan, JSON.stringify({ batchId: id, item: k + 1, url: it.link, link: it.link, resume: files[k], score: 4 }));
    plans.push(plan);
    return { ...it, plan };
  });
  writeFileSync(batchFile, JSON.stringify(batch));
  return { ...r, id, plans, batchFile, paths: { root: r.root, dataDir: r.data, packRoot: PACK_ROOT } };
}

test('R6 review: the stale sweep leaves a plan a session changed or the Submit gate recorded, and says why', async () => {
  const r = staleRoot(3);
  try {
    const one = JSON.parse(readFileSync(r.plans[0], 'utf8'));
    writeFileSync(r.plans[0], JSON.stringify({ ...one, session: { changed: true, at: '2026-12-14T12:00:00Z', fields: ['Why us?'] } }));
    writeFileSync(r.plans[1].replace(/\.json$/, '.shown.json'), JSON.stringify({ hash: 'abc', at: '2026-12-14T12:00:00Z' }));
    const held = [];
    const found = stalePackages(r.data, join(r.root, 'cv.md'), { today: TODAY, onHold: (h) => held.push(h) });
    assert.deepEqual(found.map((x) => x.item), [3]);
    assert.deepEqual(held.map((h) => h.item), [1, 2]);
    const said = [];
    await sweepStale({ paths: r.paths, today: TODAY, say: (l) => said.push(l), prepare: async (o) => ({ code: 0, replaced: join(r.data, 'fill-plans', o.into.batchId, `${o.into.item}.json`) }) });
    assert.ok(said.some((l) => /item 1 skipped: a session has worked on its plan/.test(l)), said.join('\n'));
    assert.ok(said.some((l) => /item 2 skipped: the Submit gate has a record of its form/.test(l)), said.join('\n'));
  } finally {
    r.cleanup();
  }
});

test('R6 review: a failed sweep rebuild is retried at most once a day and not after two failures for the same cv.md', async () => {
  const r = staleRoot(1);
  try {
    let calls = 0;
    const failing = async () => {
      calls += 1;
      return { code: 0, ids: [], ready: 0, replaced: null };
    };
    const sweep = (today) => sweepStale({ paths: r.paths, today, say: () => {}, prepare: failing });
    await sweep('2026-12-15');
    assert.equal(calls, 1);
    assert.equal(JSON.parse(readFileSync(r.batchFile, 'utf8')).items[0].staleTried.fails, 1);
    await sweep('2026-12-15');
    assert.equal(calls, 1, 'not again the same day');
    await sweep('2026-12-16');
    assert.equal(calls, 2, 'once the next day');
    assert.equal(STALE_SWEEP_TRIES, 2);
    await sweep('2026-12-17');
    assert.equal(calls, 2, 'given up after two failures');
    // A cv.md edit starts the count again.
    const later = new Date(Date.now() + 60_000);
    utimesSync(join(r.root, 'cv.md'), later, later);
    await sweep('2026-12-17');
    assert.equal(calls, 3);
  } finally {
    r.cleanup();
  }
});

// ---- outreach and liveness

test('R6 review: companyDomains never takes a hosted ATS host for the employer domain', () => {
  const hosted = [
    'https://recruiting.ultipro.com/EXA1000/JobBoard/abc/OpportunityDetail?opportunityId=1',
    'https://recruiting.paylocity.com/Recruiting/Jobs/Details/1',
    'https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html?cid=1',
    'https://exampleco.teamtailor.com/jobs/1-intern',
    'https://apply.workable.com/exampleco/j/1/',
    'https://jobs.jobvite.com/exampleco/job/1',
    'https://jobs.smartrecruiters.com/ExampleCo/1',
    'https://careers-exampleco.icims.com/jobs/1/job',
    'https://exampleco.taleo.net/careersection/2/jobdetail.ftl?job=1',
    'https://career4.successfactors.com/career?company=exampleco',
    'https://exampleco.breezy.hr/p/1',
    'https://exampleco.recruitee.com/o/intern',
    'https://exampleco.bamboohr.com/careers/1',
    'https://ats.rippling.com/exampleco/jobs/1',
    'https://jobs.dayforcehcm.com/en-US/exampleco/CANDIDATEPORTAL/jobs/1',
    'https://exampleco.avature.net/careers/JobDetail/1',
    'https://exampleco.csod.com/ux/ats/careersite/1/home/requisition/1',
    'https://exampleco.pinpointhq.com/postings/1',
    'https://jobs.gem.com/exampleco/1',
    'https://exampleco.jobs.personio.de/job/1',
  ];
  for (const url of hosted) assert.deepEqual(companyDomains(url), [], url);
  assert.deepEqual(companyDomains('https://careers.examplerobotics.com/jobs/1'), ['examplerobotics.com'], 'an employer-owned host still counts');
});

test('R6 review: linkedinAccepted needs a linkedin.com sender address', () => {
  assert.deepEqual(linkedinAccepted({ from: 'LinkedIn <invitations@linkedin.com>', subject: 'Dana Example accepted your invitation' }), { name: 'Dana Example' });
  assert.equal(linkedinAccepted({ from: '"LinkedIn" <notify@example.com>', subject: 'Dana Example accepted your invitation' }), null);
  assert.equal(linkedinAccepted({ from: 'LinkedIn <x@linkedin.com.example.com>', subject: 'Dana Example accepted your invitation' }), null);
});

test('R6 review: the daily top check skips a malformed URL instead of failing', () => {
  const doc = parsePipeline(pipelineText({ pending: [
    line('https://[x', 'Broken Co', 'Data Intern', 'Remote', 'triage=4.5'),
    line('https://boards.greenhouse.io/goodco/jobs/1', 'Good Co', 'Data Intern', 'Remote', 'triage=4.0'),
  ] }));
  assert.deepEqual(topRows(doc).map((x) => x.company), ['Good Co']);
});

test('R6 review: the listbox-button branch clicks only a plan field with the widget flag', () => {
  const script = pageFillScript([{ label: 'Country', selector: '#country', kind: 'select', value: 'United States', widget: true }]);
  assert.match(script, /aria-haspopup'\) === 'listbox' && f\.widget === true && \(f\.kind === 'select' \|\| f\.kind === 'listbox'\)/);
  const plain = pageFillScript([{ label: 'Country', selector: '#country', kind: 'listbox', value: 'United States' }]);
  assert.doesNotMatch(plain.split('const PLAN = ')[1].split('\n')[0], /widget/, 'no widget flag in the plan, so the branch never clicks it');
});

function getSkipped(doc) {
  return doc.blocks.find((b) => b.kind === 'section' && b.name === 'Skipped').lines.filter((l) => l.startsWith('- '));
}
function pendingLines(doc) {
  return doc.blocks.find((b) => b.kind === 'section' && b.name === 'Pending').lines.filter((l) => l.startsWith('- '));
}
