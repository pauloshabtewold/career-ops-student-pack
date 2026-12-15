// Review 2026-12-14 group g3, pack side. TR-1: fail-audit recheck reruns today's free rules on the saved job text of
// every other free-rule FAIL and reopens a row no rule fails any more. TR-13: the closed line fetch-jd writes is a free
// closed FAIL. FD-1: a later merge expands short links an earlier merge ran out of time for. FD-2: bigtech-feed keeps
// same-title postings in other cities. FD-4: a guessed board's single title match must match the location. Invented
// companies and urls; no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeRoot, runScript, line, pipelineText, rowsOf, sectionText, jobUrl, TODAY } from '../helpers/script-harness.mjs';
import { save as saveJd } from '../../lib/jd-store.mjs';
import { readTsv } from '../../lib/tsv.mjs';
import { preModel } from '../../scripts/daily-triage.mjs';
import { studentFromConfig } from '../../lib/jd-rules.mjs';

test('TR-1 fail-audit recheck reopens a free-rule FAIL the current rules pass and keeps one they still fail', async () => {
  const r = makeRoot();
  try {
    const [closedNow, yearsStill, scamNow, scamStill, grad, unsaved] = [3001, 3002, 3003, 3004, 3005, 3006].map(jobUrl);
    r.write('data/pipeline.md', pipelineText({
      skipped: [
        line(closedNow, 'Example Robotics', 'Data Intern', 'Remote', 'triage=0.0; reason=rule closed; triaged=2026-10-20'),
        line(yearsStill, 'Sample Labs', 'ML Intern', 'Remote', 'triage=0.0; reason=rule years; triaged=2026-10-19'),
        line(scamNow, 'Demo Works', 'QA Intern', 'Remote', 'triage=0.0; reason=rule scam: scam-payment; triaged=2026-10-18'),
        line(scamStill, 'Fabrikam', 'Ops Intern', 'Remote', 'triage=0.0; reason=rule scam: scam-payment; triaged=2026-10-17'),
        line(grad, 'Contoso', 'Web Intern', 'Remote', 'triage=0.0; reason=rule grad-window: graduates 2025-2026 only; triaged=2026-10-16'),
        line(unsaved, 'Initech', 'Test Intern', 'Remote', 'triage=0.0; reason=rule closed; triaged=2026-10-15'),
      ],
    }));
    saveJd(r.data, closedNow, 'Data Intern. Applications are reviewed until the position has been filled. Build dashboards in Python.');
    saveJd(r.data, yearsStill, 'ML Intern. Requires 6+ years of professional machine learning experience.');
    saveJd(r.data, scamNow, 'QA Intern. Interns are paid hourly. Test our web app with Playwright.');
    saveJd(r.data, scamStill, 'Ops Intern. You must purchase a $300 starter kit by wire transfer before your first day.');
    saveJd(r.data, grad, 'Web Intern. Open to students graduating in 2027.');
    const out = runScript('fail-audit', ['recheck'], r);
    assert.equal(out.code, 0, out.stderr);
    // Follow-up 2026-12-15 (sonnet route): years and the grad window are never clear rules now, so their FAILs reopen to
    // triage, where the model reads them with a hint; the explicit priced starter kit is a clear scam hit and stays.
    assert.deepEqual(JSON.parse(out.stdout.trim().split('\n').at(-1)), { rechecked: 5, reopened: 4, kept: 1 });
    const doc = r.read('data/pipeline.md');
    const pending = rowsOf(doc, 'Pending');
    assert.deepEqual(pending.map((x) => x.url).sort(), [closedNow, scamNow, yearsStill, grad].sort());
    for (const row of pending) {
      assert.ok(!row.notes.has('triage') && !row.notes.has('reason'), 'no verdict, so daily-triage triages it again');
      assert.equal(row.notes.get('audited'), TODAY);
    }
    const skipped = rowsOf(doc, 'Skipped');
    for (const url of [scamStill]) assert.equal(skipped.find((x) => x.url === url)?.notes.get('audited'), TODAY, `${url} stays in Skipped, audited`);
    for (const url of [unsaved]) assert.ok(!skipped.find((x) => x.url === url)?.notes.has('audited'), `${url} is not rechecked`);
    const log = (await readTsv(r.file('data/triage-audit.tsv'))).rows ?? [];
    const flat = JSON.stringify(log);
    assert.match(flat, /REOPEN/);
    assert.match(flat, /still fails rule scam: scam-payment/);
  } finally {
    r.cleanup();
  }
});

test('TR-1 fail-audit recheck is bounded per run by --n, newest first', () => {
  const r = makeRoot();
  try {
    const urls = [3011, 3012, 3013].map(jobUrl);
    r.write('data/pipeline.md', pipelineText({ skipped: urls.map((u, i) => line(u, 'Example Robotics', `Data Intern ${i}`, 'Remote', `triage=0.0; reason=rule closed; triaged=2026-10-1${i}`)) }));
    for (const u of urls) saveJd(r.data, u, 'Data Intern. Build dashboards in Python.');
    const out = runScript('fail-audit', ['recheck', '--n', '1'], r);
    assert.equal(out.code, 0, out.stderr);
    assert.deepEqual(JSON.parse(out.stdout.trim().split('\n').at(-1)), { rechecked: 1, reopened: 1, kept: 0 });
    assert.match(sectionText(r.read('data/pipeline.md'), 'Pending'), new RegExp(urls[2].replace(/[.?]/g, '\\$&')));
  } finally {
    r.cleanup();
  }
});

test('TR-13 the closed line fetch-jd writes for a Workday posting is a free closed FAIL, with no model call', () => {
  const url = 'https://examplecorp.wd5.myworkdayjobs.com/en-US/External/job/Austin-TX/Software-Intern_R-1001';
  const row = { url, company: 'Example Corp', title: 'Software Intern', location: 'Austin, TX', notes: new Map() };
  const text = 'Location: Austin, TX\nJob type: Full time\nApplications closed (canApply: false)\n\nBuild internal tools in Python.';
  const res = preModel([{ row, text }], { student: studentFromConfig({}), cache: null, t1On: false, t16On: true, today: TODAY });
  assert.deepEqual(res.send, [], 'not sent to the model');
  assert.equal(res.decided.length, 1);
  assert.match(res.decided[0], /^TRIAGE: FAIL \| \S+ \| 0\.0 \| rule closed$/);
});

// ---- FD-1 ----

const SHORT = (id) => `https://go.vansh.nyc/${id}`;
const shortHost = (targets) => {
  const calls = [];
  const fetchFn = async (url) => {
    calls.push(String(url));
    const target = targets[String(url).split('/').pop()];
    if (target instanceof Error) throw target;
    return target ? new Response('', { status: 302, headers: { location: target } }) : new Response('', { status: 404 });
  };
  return { fetchFn, calls };
};

test('FD-1 a short link left over the expansion budget is expanded by a later merge; a failed one is asked once', async () => {
  const { expandWithin, mergePost } = await import('../../scripts/merge-post.mjs');
  const { freeFilters } = await import('../../scripts/daily-triage.mjs');
  const r = makeRoot();
  try {
    let clock = 0;
    const first = shortHost({ a: 'https://boards.greenhouse.io/acme/jobs/1', b: new Error('down') });
    const slow = async (url) => {
      clock += 60_000;
      return first.fetchFn(url);
    };
    const { out, tried } = await expandWithin([SHORT('a'), SHORT('b'), SHORT('c'), SHORT('d')], slow, { budgetMs: 120_000, now: () => clock });
    assert.deepEqual(first.calls, [SHORT('a'), SHORT('b')]);
    assert.deepEqual([...tried], [SHORT('b')], 'only a link a request was sent for counts as tried');
    assert.equal(out.get(SHORT('c')), null);
    // The rows as the first merge staged them: a, the leftovers c and d with check=url only, b failed and tried.
    r.write('data/pipeline.staging.md', [
      line(SHORT('b'), 'Beta Labs', 'Data Intern', 'Remote', 'src=github:list'),
      line(SHORT('c'), 'Acme Robotics', 'SWE Intern', 'Austin, TX', 'src=github:list'),
      line(SHORT('d'), 'Delta Co', 'QA Intern', 'Remote', 'src=github:list'),
    ].join('\n') + '\n');
    await mergePost({ dataDir: r.data, today: '2026-12-13', fetchFn: slow, expandOptions: { budgetMs: 60_000, now: () => clock } });
    let pipe = r.read('data/pipeline.md');
    assert.match(pipe, /go\.vansh\.nyc\/b \| Beta Labs \| Data Intern \| Remote \| note: src=github:list; check=url; tried=2026-12-13$/m, pipe);
    assert.match(pipe, /go\.vansh\.nyc\/c \| Acme Robotics \| SWE Intern \| Austin, TX \| note: src=github:list; check=url$/m, pipe);
    const held = freeFilters({ config: {}, root: r.root, dataDir: r.data, today: '2026-12-13', left: 10 });
    assert.deepEqual(held.keep.map((x) => x.url), [SHORT('b')], 'a short link no merge has asked about waits for the merge');
    const later = shortHost({ c: 'https://boards.greenhouse.io/acme/jobs/3', d: 'https://www.linkedin.com/jobs/view/9' });
    await mergePost({ dataDir: r.data, today: '2026-12-14', fetchFn: later.fetchFn });
    assert.deepEqual(later.calls, [SHORT('c'), SHORT('d')], 'the leftovers are asked; the tried row is not');
    pipe = r.read('data/pipeline.md');
    assert.match(pipe, /^- \[ \] https:\/\/boards\.greenhouse\.io\/acme\/jobs\/3 \| Acme Robotics \| SWE Intern \| Austin, TX \| note: src=github:list; orig=https:\/\/go\.vansh\.nyc\/c$/m, pipe);
    assert.match(pipe, /go\.vansh\.nyc\/d \| Delta Co \| QA Intern \| Remote \| note: src=github:list; check=url; tried=2026-12-14$/m, pipe);
    const again = shortHost({});
    await mergePost({ dataDir: r.data, today: '2026-12-15', fetchFn: again.fetchFn });
    assert.deepEqual(again.calls, [], 'nothing left to ask');
  } finally {
    r.cleanup();
  }
});

// ---- FD-2 ----

test('FD-2 bigtech-feed stages same-title postings in different cities on the same board; the title on another board still blocks', async () => {
  const { bigtechFeed } = await import('../../scripts/bigtech-feed.mjs');
  const { resolvePaths } = await import('../../lib/paths.mjs');
  const r = makeRoot();
  try {
    const jobs = [
      { slug: '71001', title: 'Software Engineering Intern/Co-Op', full_location: 'Austin, Texas, United States', city: 'Austin' },
      { slug: '71002', title: 'Software Engineering Intern/Co-Op', full_location: 'Sunnyvale, California, United States', city: 'Sunnyvale' },
      { slug: '71003', title: 'Software Engineering Intern/Co-Op', full_location: 'Boxborough, Massachusetts, United States', city: 'Boxborough' },
      { slug: '71004', title: 'Silicon Design Engineer Intern', full_location: 'Austin, Texas, United States', city: 'Austin' },
    ];
    const fetchFn = async (url) => (new URL(String(url)).hostname === 'careers.amd.com' ? new Response(JSON.stringify({ totalCount: jobs.length, jobs: jobs.map((data) => ({ data: { country_code: 'US', country: 'United States', category: ['Students'], ...data } })) }), { status: 200 }) : new Response('not found', { status: 404 }));
    // The silicon title is already Pending from another board: the same opening listed twice.
    r.write('data/pipeline.md', pipelineText({ pending: [line('https://boards.greenhouse.io/amd/jobs/5', 'AMD', 'Silicon Design Engineer Intern', 'Austin, TX')] }));
    const allowAll = { check: async () => ({ allowed: true, reason: '', crawlDelay: null }) };
    const res = await bigtechFeed({ paths: resolvePaths({ root: r.root, dataDir: r.data }), today: TODAY, sources: ['amd'], sourcesGiven: true, dryRun: true, deps: { fetchFn, sleep: async () => {}, config: {}, preset: {}, robots: allowAll, say: () => {} } });
    assert.deepEqual(res.rows.map((x) => x.split(' | ')[0].replace('- [ ] ', '').split('/').pop()), ['71001', '71002', '71003']);
  } finally {
    r.cleanup();
  }
});


// ---- FD-4 ----

// One board on a slug guessed from the company name, answering every lookup: a Greenhouse board `mercury` with one
// "Software Engineer Intern" posting at the given location (none when loc is null).
const oneBoard = (loc) => async (url) => {
  const u = String(url);
  if (u.startsWith('https://boards-api.greenhouse.io/v1/boards/mercury/jobs')) return new Response(JSON.stringify({ jobs: [{ id: 1, title: 'Software Engineer Intern', absolute_url: 'https://boards.greenhouse.io/mercury/jobs/1', ...(loc === null ? {} : { location: { name: loc } }) }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  return new Response('not found', { status: 404 });
};

test('FD-4 a single title match on a guessed board in another city is declined; a matching, remote or unstated location is kept', async () => {
  const { findAtEmployer } = await import('../../plugins/github-lists/_resolve.mjs');
  const row = (location) => ({ company: 'Mercury', title: 'Software Engineer Intern', location });
  const opts = (loc) => ({ fetch: oneBoard(loc), sleep: async () => {}, limits: { aggregator_in_flight: 4, resolver_pause_ms: 0, request_gap_ms: 0 } });
  assert.equal((await findAtEmployer(row('Austin, TX'), opts('San Francisco, CA'))).url, null, 'another city on a guessed board is another company or another opening');
  assert.equal((await findAtEmployer(row('Austin, TX'), opts('Austin, TX'))).url, 'https://boards.greenhouse.io/mercury/jobs/1');
  assert.equal((await findAtEmployer(row('Remote'), opts('Remote - US'))).url, 'https://boards.greenhouse.io/mercury/jobs/1');
  assert.equal((await findAtEmployer(row('Remote'), opts('New York, NY'))).url, null, 'a remote alert job is not an on-site posting');
  assert.equal((await findAtEmployer(row('Austin, TX'), opts(null))).url, 'https://boards.greenhouse.io/mercury/jobs/1', 'a board that states no location cannot contradict the alert');
  assert.equal((await findAtEmployer(row(''), opts('San Francisco, CA'))).url, 'https://boards.greenhouse.io/mercury/jobs/1', 'an alert job with no location has nothing to compare');
});

// QR1A-15: [board location, alert row location, kept]. City names, not raw words, decide: a metro abbreviation, a
// remote line in other words and a row that names no city keep the employer's own posting; another city in the same
// state, or a city whose name holds another's, is declined.
const FD4_TABLE = [
  [['New York, NY', 'NYC'], true],
  [['San Francisco, CA', 'SF'], true],
  [['San Francisco, CA', 'Bay Area'], true],
  [['Sunnyvale, CA', 'SF Bay Area'], true],
  [['Boston, MA', 'Hybrid'], true],
  [['New York, NY; Austin, TX', 'Multiple Locations'], true],
  [['Remote (US)', 'Remote in USA'], true],
  [['Hybrid - Chicago, IL', 'Chicago'], true],
  [['Austin, Texas, United States', 'Austin TX'], true],
  [['Dallas, TX', 'Austin, TX'], false],
  [['New York, NY', 'York, PA'], false],
  [['Remote - US', 'Austin, TX'], false],
  // QR2-9: Saint and Fort spelled short, a Workday country-state-city code, a New York borough and an HQ tag fit the
  // same city; another city in the same state, or another Saint city, still declines.
  [['St. Louis, MO', 'Saint Louis, MO'], true],
  [['Fort Worth, TX', 'Ft. Worth, TX'], true],
  [['US-NY-New York', 'New York, NY'], true],
  [['New York, NY', 'Brooklyn, NY'], true],
  [['US-TX-Fort Worth', 'Ft Worth, TX'], true],
  [['Queens, NY', 'New York, NY'], true],
  [['Mt. Laurel, NJ', 'Mount Laurel, NJ'], true],
  [['NYC HQ', 'New York, NY'], true],
  [['US-NY-Albany', 'New York, NY'], false],
  [['St. Paul, MN', 'Saint Louis, MO'], false],
  // QR3-10: a trailing MT is Montana, not "mount".
  [['Bozeman, MT', 'Bozeman MT'], true],
  [['Missoula MT', 'Missoula, Montana'], true],
  [['Billings MT', 'Billings, MT'], true],
];

test('QR1A-15 a guessed board matches the alert row by city: aliases, remote wordings and cityless rows keep it; another city declines', async () => {
  const { pickPosting } = await import('../../plugins/github-lists/_resolve.mjs');
  const wrong = FD4_TABLE.filter(([[board, row], want]) => Boolean(pickPosting([{ title: 'Software Engineer Intern', url: 'https://boards.greenhouse.io/mercury/jobs/1', loc: board }], 'Software Engineer Intern', row, { guessed: true })) !== want);
  assert.deepEqual(wrong, []);
});

// QR1A-8 and QR1A-9: recheck reads a row's repost history as daily-triage does, so a stale repost still fails; a row
// the pre-fetch filters dropped on its cells alone (work mode, seniority, agency name) has no saved text and is rerun on
// those cells, so a cell rule fixed since reopens it.
test('QR1A-8/9 fail-audit recheck keeps a ghost repost failed and reruns cell-only rules on rows with no saved text', async () => {
  const r = makeRoot({ config: 'job_prefs:\n  work_modes: [onsite, hybrid]\n  max_seniority: entry\n' });
  try {
    const [ghost, modeNow, modeStill, agencyNow, agencyStill, titleNow, clientText] = [3101, 3102, 3103, 3104, 3105, 3106, 3107].map(jobUrl);
    r.write('data/pipeline.md', pipelineText({
      skipped: [
        line(ghost, 'Example Robotics', 'Data Intern', 'Austin, TX', 'triage=0.0; reason=rule scam: ghost-stale-repost; reposts=6; posted=2026-07-01; triaged=2026-10-20'),
        line(modeNow, 'Sample Labs', 'Data Intern', 'New York, NY or Remote', 'triage=0.0; reason=rule work-mode: remote posting, you want onsite or hybrid; triaged=2026-10-19'),
        line(modeStill, 'Sample Labs', 'QA Intern', 'Remote / US', 'triage=0.0; reason=rule work-mode: remote posting, you want onsite or hybrid; triaged=2026-10-18'),
        line(agencyNow, 'Workforce Solutions Greater Dallas', 'Data Intern', 'Dallas, TX', 'triage=0.0; reason=rule agency: company name reads as an agency (Workforce Solutions Greater Dallas); triaged=2026-10-17'),
        line(agencyStill, 'Bright Staffing Group', 'Data Intern', 'Dallas, TX', 'triage=0.0; reason=rule agency: company name reads as an agency (Bright Staffing Group); triaged=2026-10-16'),
        line(titleNow, 'Contoso', 'Summer Intern, Senior Product Analytics', 'Austin, TX', 'triage=0.0; reason=rule seniority: senior title; triaged=2026-10-15'),
        line(clientText, 'Initech', 'Data Intern', 'Austin, TX', 'triage=0.0; reason=rule agency: posted by an agency for an unnamed client; triaged=2026-10-14'),
      ],
    }));
    saveJd(r.data, ghost, 'Data Intern. Build dashboards in Python and SQL for our analytics team. Paid hourly.');
    const out = runScript('fail-audit', ['recheck'], r);
    assert.equal(out.code, 0, out.stderr);
    // Follow-up 2026-12-15 (sonnet route): the ghost repost, an agency name and an agency client line are never clear
    // rules now, so their FAILs reopen to triage (the client line with no saved text too), where the model reads them
    // with a hint; the remote-only location cell is a clear work-mode hit and stays.
    assert.deepEqual(JSON.parse(out.stdout.trim().split('\n').at(-1)), { rechecked: 7, reopened: 6, kept: 1 });
    const doc = r.read('data/pipeline.md');
    assert.deepEqual(rowsOf(doc, 'Pending').map((x) => x.url).sort(), [modeNow, agencyNow, titleNow, ghost, agencyStill, clientText].sort());
    const skipped = rowsOf(doc, 'Skipped');
    for (const url of [modeStill]) assert.equal(skipped.find((x) => x.url === url)?.notes.get('audited'), TODAY, `${url} stays in Skipped, audited`);
    const flat = JSON.stringify((await readTsv(r.file('data/triage-audit.tsv'))).rows ?? []);
    assert.doesNotMatch(flat, /still fails rule scam: ghost-stale-repost/);
    assert.match(flat, /still fails rule work-mode/);
  } finally {
    r.cleanup();
  }
});
