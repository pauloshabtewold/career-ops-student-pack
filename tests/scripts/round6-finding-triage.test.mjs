// SYNTHETIC FIXTURE: placeholder companies, titles and URLs only.
// Round 6 of the pipeline rating (finding jobs; filtering, scoring, ranking):
// - job-alert rows with no employer posting wait in Pending (needs-url:<key>, check=employer-url) instead of Flagged;
//   the daily auto-resolve looks them up (a Workday board in the sweep block included), fill-plan keeps them out, and an
//   employer posting of the same company and title takes their line
// - the browser queue lists Flagged rows by the zero-model rank, nearest expiry on a tie
// - the Apple feed also reads phrase searches for early-career roles (Apple has no new-grad team)
// - a LinkedIn saved search whose loaded pages keep holding no job card is a DEAD feed-health line
// - the daily top check asks the ATS API about the best-scored Pending rows
// - the rank's early-career part reads the saved job text
// No network: every fetch, API child and page read is a stand-in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolvePaths } from '../../lib/paths.mjs';
import { parsePipeline, parseRow } from '../../lib/pipeline-md.mjs';
import { findEmployerPosting } from '../../lib/employer-lookup.mjs';
import { FETCHERS, appleSearchUrls } from '../../lib/shared/bigtech-sources.mjs';
import { ZERO_CARD_RUNS, brokenSearches, markCards, markRead, normalizeSearches } from '../../lib/shared/search-rotation.mjs';
import { fieldFilter } from '../../scripts/bigtech-feed.mjs';
import { FLAGGED_MAX, flaggedItems, flaggedRank } from '../../scripts/browser-queue.mjs';
import { feedWarnings, linkedinSearchLines } from '../../scripts/daily.mjs';
import { fetchPosting } from '../../scripts/daily-triage.mjs';
import { fillPlans } from '../../scripts/fill-plan.mjs';
import { autoResolve, resolvePendingRow } from '../../scripts/flagged.mjs';
import { DAILY_TOP, dailyTop, main as livenessMain, parseApiLines, topRows } from '../../scripts/liveness-sweep.mjs';
import { alertKey, mergePost } from '../../scripts/merge-post.mjs';
import { rankQueue } from '../../scripts/rank-queue.mjs';
import { PACK_ROOT, line, makeRoot, pipelineText, rowsOf, sectionText } from '../helpers/script-harness.mjs';

const TODAY = '2026-12-15';
const noNetwork = async () => {
  throw new Error('no network');
};

// ---- Job alert mail: Pending, not Flagged ----

test('R6 alert: a job-alert row with no employer posting is staged into Pending under a needs-url key with check=employer-url', async () => {
  const r = makeRoot();
  try {
    r.write('data/pipeline.md', pipelineText({}));
    r.write('data/pipeline.staging.md', `${line('needs-url', 'Northwind Robotics', 'Software Engineer, New Grad', 'Pittsburgh, PA', 'src=linkedin-alert; extid=4100000001; imported=2026-12-15')}\n${line('needs-url', 'Globex', 'Data Analyst Intern', 'Remote', 'src=github:list; imported=2026-12-15')}\n`);
    const res = await mergePost({ dataDir: r.data, today: TODAY, fetchFn: noNetwork });
    const text = r.read('data/pipeline.md');
    const pending = rowsOf(text, 'Pending');
    assert.deepEqual(pending.map((x) => x.url), ['needs-url:linkedin-alert-4100000001']);
    assert.equal(pending[0].notes.get('check'), 'employer-url');
    assert.match(sectionText(text, 'Flagged'), /Globex/, 'a needs-url row that is not a job alert is still flagged');
    assert.equal(res.stats.flagged, 1);
    // The next merge keeps the waiting row in Pending.
    r.write('data/pipeline.staging.md', '');
    await mergePost({ dataDir: r.data, today: '2026-12-16', fetchFn: noNetwork });
    assert.deepEqual(rowsOf(r.read('data/pipeline.md'), 'Pending').map((x) => x.url), ['needs-url:linkedin-alert-4100000001']);
  } finally {
    r.cleanup();
  }
});

test('R6 alert: alertKey uses the alert job id, else a stable slug and hash; parseRow reads the key, not a bare needs-url cell', () => {
  const notes = (s) => new Map(s ? [['extid', s]] : []);
  assert.equal(alertKey('linkedin-alert', { company: 'Acme', title: 'SWE Intern', location: 'Remote', notes: notes('4001') }), 'needs-url:linkedin-alert-4001');
  const a = alertKey('indeed-alert', { company: 'Acme', title: 'SWE Intern', location: 'Remote', notes: notes('none') });
  assert.match(a, /^needs-url:indeed-alert-acme-sweintern-[0-9a-f]{8}$/);
  assert.equal(a, alertKey('indeed-alert', { company: 'Acme', title: 'SWE Intern', location: 'Remote', notes: notes('') }));
  assert.notEqual(a, alertKey('indeed-alert', { company: 'Acme', title: 'SWE Intern', location: 'Austin, TX', notes: notes('') }));
  assert.equal(parseRow('- [ ] needs-url:linkedin-alert-4001 | Acme | SWE Intern | Remote | note: check=employer-url').url, 'needs-url:linkedin-alert-4001');
  assert.equal(parseRow('- [ ] needs-url | Acme | SWE Intern | Remote | note: flag=needs-url'), null);
});

test('R6 alert: an employer posting of the same company and title takes the waiting alert row line, without its title-only verdict', async () => {
  const r = makeRoot();
  try {
    r.write('data/pipeline.md', pipelineText({ pending: [line('needs-url:linkedin-alert-4001', 'Acme', 'Software Engineer Intern', 'Austin, TX', 'src=linkedin-alert; extid=4001; check=employer-url; triage=2.5; reason=fit unknown (no job text)')] }));
    r.write('data/pipeline.staging.md', `${line('https://boards.greenhouse.io/acme/jobs/77', 'Acme', 'Software Engineer Intern', 'Austin, TX', 'src=github-lists')}\n`);
    const res = await mergePost({ dataDir: r.data, today: TODAY, fetchFn: noNetwork });
    const pending = rowsOf(r.read('data/pipeline.md'), 'Pending');
    assert.deepEqual(pending.map((x) => x.url), ['https://boards.greenhouse.io/acme/jobs/77']);
    assert.equal(res.stats.replaced, 1);
    for (const k of ['check', 'triage', 'reason']) assert.equal(pending[0].notes.has(k), false, k);
    assert.equal(pending[0].notes.get('extid'), '4001');
  } finally {
    r.cleanup();
  }
});

test('R6 alert: auto-resolve looks up a waiting Pending alert row and gives it the employer posting in place', async () => {
  const r = makeRoot();
  try {
    r.write('data/pipeline.md', pipelineText({ pending: [
      line('needs-url:linkedin-alert-4001', 'Acme', 'Software Engineer Intern', 'Austin, TX', 'src=linkedin-alert; check=employer-url; triage=2.5'),
      line('needs-url:indeed-alert-5002', 'Globex', 'Data Intern', 'Remote', 'src=indeed-alert; check=employer-url'),
    ] }));
    const lookup = async (row) => (row.company === 'Acme' ? { url: 'https://boards.greenhouse.io/acme/jobs/77', how: 'greenhouse board in portals.yml' } : { url: null, how: 'not found at employer' });
    const lines = [];
    const res = await autoResolve({ dataDir: r.data, portalsFile: r.file('portals.yml'), lookup, fetch: noNetwork, say: (l) => lines.push(l), today: TODAY });
    assert.deepEqual(res, { moved: 1, left: 1 });
    const pending = rowsOf(r.read('data/pipeline.md'), 'Pending');
    assert.deepEqual(pending.map((x) => x.url), ['https://boards.greenhouse.io/acme/jobs/77', 'needs-url:indeed-alert-5002']);
    assert.equal(pending[0].notes.has('check'), false);
    assert.equal(pending[0].notes.has('triage'), false, 'the title-only verdict goes, so the job text is scored');
    assert.ok(lines.some((l) => /needs-url:indeed-alert-5002 .*left in Pending: not found at employer/.test(l)), lines.join('\n'));
  } finally {
    r.cleanup();
  }
});

test('R6 alert: triage fetches nothing for a waiting alert row, so it is scored fit unknown with no page read', async () => {
  const res = await fetchPosting({ root: '/r', row: { url: 'needs-url:linkedin-alert-4001' }, runner: () => assert.fail('no fetch-jd'), mayFetch: async () => assert.fail('no robots check') });
  assert.equal(res.text, '');
});

test('R6 alert: resolvePendingRow refuses an aggregator URL and keeps the row waiting', () => {
  const doc = parsePipeline(pipelineText({ pending: [line('needs-url:linkedin-alert-4001', 'Acme', 'SWE Intern', 'Remote', 'check=employer-url')] }));
  const res = resolvePendingRow(doc, 'needs-url:linkedin-alert-4001', 'https://www.linkedin.com/jobs/view/4001');
  assert.match(res.refused, /aggregator/);
});

test('R6 alert: the employer lookup reads a Workday board the weekly sweep added to portals.yml', async () => {
  const portals = { sweep_companies: [{ name: 'Fakeco', careers_url: 'https://fakeco.wd5.myworkdayjobs.com/External' }] };
  const fetchFn = async (url) => {
    assert.match(String(url), /fakeco\.wd5\.myworkdayjobs\.com/);
    return { ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ total: 1, jobPostings: [{ title: 'Software Engineer Intern', externalPath: '/job/Austin-TX/Software-Engineer-Intern_R1', locationsText: 'Austin, TX', postedOn: 'Posted Today' }] }) };
  };
  const res = await findEmployerPosting({ company: 'Fakeco', title: 'Software Engineer Intern', location: 'Austin, TX' }, { portals, fetch: fetchFn });
  assert.match(res.url, /^https:\/\/fakeco\.wd5\.myworkdayjobs\.com\/.*Software-Engineer-Intern_R1$/);
  assert.match(res.how, /workday board in portals\.yml/);
});

test('R6 alert: fill-plan keeps a waiting alert row out with the resolve command and takes no slot', async () => {
  const r = makeRoot();
  try {
    r.write('cv.md', '# Jordan Testwell\n\njordan.testwell@example.com\n\n## Skills\nPython\n');
    const said = [];
    const res = await fillPlans({ paths: { root: r.root, dataDir: r.data, packRoot: PACK_ROOT }, rows: [{ url: 'needs-url:linkedin-alert-4001', company: 'Acme', title: 'SWE Intern', score: 4 }], today: TODAY, limit: 1, deps: { headless: async () => assert.fail('no model call') }, say: (l) => said.push(l) });
    assert.equal(res.ready, 0);
    assert.ok(said.some((l) => /Acme \| SWE Intern: kept out: needs a link: .*flagged\.mjs resolve needs-url:linkedin-alert-4001 --employer-url/.test(l)), said.join('\n'));
  } finally {
    r.cleanup();
  }
});

// ---- Flagged queue: by zero-model rank ----

test('R6 flagged: the queue lists Flagged rows by the zero-model rank, nearest expiry on a tie, at most FLAGGED_MAX', () => {
  const r = makeRoot();
  try {
    const flagged = [
      line('https://www.linkedin.com/jobs/view/1', 'Example A', 'Data Analyst', 'Remote', 'flag=needs-url; flagged=2026-12-05'),
      line('https://www.linkedin.com/jobs/view/2', 'Example B', 'Software Engineer Intern', 'Remote', 'flag=needs-url; flagged=2026-12-10; posted=2026-12-14'),
      line('https://www.linkedin.com/jobs/view/3', 'Example C', 'Data Analyst', 'Remote', 'flag=needs-url; flagged=2026-12-01'),
      line('https://www.linkedin.com/jobs/view/4', 'Example D', 'Data Analyst', 'Remote', 'flag=needs-url; flagged=2026-12-03'),
    ];
    r.write('data/pipeline.md', pipelineText({ flagged }));
    const items = flaggedItems(r.data, TODAY);
    assert.deepEqual(items.map((x) => x.target.split(' | ')[0]), ['flagged: Example B', 'flagged: Example C', 'flagged: Example D', 'flagged: Example A']);
    const many = Array.from({ length: 8 }, (_, i) => line(`https://www.linkedin.com/jobs/view/${10 + i}`, `Org ${i}`, 'Data Analyst', 'Remote', `flag=needs-url; flagged=2026-12-0${i + 1}`));
    r.write('data/pipeline.md', pipelineText({ flagged: many }));
    assert.equal(flaggedItems(r.data, TODAY).length, FLAGGED_MAX);
  } finally {
    r.cleanup();
  }
});

test('R6 flagged: flaggedRank lifts early-career wording and a fresh posting date', () => {
  const row = (title, notes = {}) => ({ url: 'https://www.linkedin.com/jobs/view/1', title, notes: new Map(Object.entries(notes)) });
  assert.ok(flaggedRank(row('Software Engineer Intern'), TODAY) > flaggedRank(row('Software Engineer'), TODAY));
  assert.ok(flaggedRank(row('Software Engineer', { posted: '2026-12-14' }), TODAY) > flaggedRank(row('Software Engineer', { posted: '2026-10-01' }), TODAY));
});

// ---- Apple: phrase searches beside the internships team ----

const hydration = (results) => `<html><script>window.__staticRouterHydrationData = JSON.parse(${JSON.stringify(JSON.stringify({ loaderData: { search: { searchResults: results } } }))});</script></html>`;
const appleResult = (id, title) => ({ positionId: id, postingTitle: title, transformedPostingTitle: title.toLowerCase().replace(/\W+/g, '-'), locations: [{ name: 'Cupertino', countryName: 'United States of America' }] });

test('R6 apple: the Apple feed reads the internships team and the early-career phrase searches, and the title rules still decide', async () => {
  const urls = appleSearchUrls(1);
  assert.equal(urls.length, 3);
  assert.match(urls[0], /team=internships-STDNT-INTRN/);
  assert.ok(urls.some((u) => /search=%22early%20career%22/.test(u)) && urls.some((u) => /search=%22new%20grad%22/.test(u)), urls.join('\n'));
  const asked = [];
  const pages = { STDNT: [appleResult('200001', 'Software Engineering Internship')], early: [appleResult('200002', 'Network Engineer - IS&T Early Career')], grad: [appleResult('200003', 'Sr. Optical Safety Engineer')] };
  const http = async (url) => {
    asked.push(url);
    const key = /STDNT/.test(url) ? 'STDNT' : /early/.test(url) ? 'early' : 'grad';
    return { text: async () => hydration(pages[key]) };
  };
  const jobs = await FETCHERS.apple(http, async () => {});
  assert.equal(asked.length, 3, 'one page per search when a page holds fewer than 20 results');
  assert.deepEqual(jobs.map((j) => j.title).sort(), ['Network Engineer - IS&T Early Career', 'Software Engineering Internship', 'Sr. Optical Safety Engineer']);
  const keep = fieldFilter({}, {});
  assert.deepEqual(jobs.filter(keep).map((j) => j.title).sort(), ['Network Engineer - IS&T Early Career', 'Software Engineering Internship'], 'a senior title from a phrase search is dropped by the early-career rule');
});

// ---- LinkedIn: zero-card pages ----

test('R6 linkedin: ZERO_CARD_RUNS loaded pages with no job card mark the search broken; a card or a no-results notice resets it', () => {
  const searches = normalizeSearches(['software engineer new grad', 'sdet']);
  const [s] = searches;
  let state = {};
  for (let i = 0; i < ZERO_CARD_RUNS - 1; i++) state = markCards(state, s, 0, 'Jobs page', searches);
  assert.deepEqual(brokenSearches(state), []);
  state = markCards(state, s, 0, 'Jobs page', searches);
  assert.deepEqual(brokenSearches(state), [{ key: s.key, keywords: 'software engineer new grad', runs: ZERO_CARD_RUNS }]);
  assert.deepEqual(markRead(state, searches[1], '2026-12-15T10:00:00Z', searches).zeroRuns, state.zeroRuns, 'a read keeps the counts');
  assert.deepEqual(brokenSearches(markCards(state, s, 4, '', searches)), [], 'a page with cards resets the count');
  assert.deepEqual(brokenSearches(markCards(state, s, 0, 'No matching jobs found.', searches)), [], 'a no-results notice is a quiet search, not a broken page');
});

test('R6 linkedin: a broken search is a DEAD feed-health line and a Today warning', () => {
  const lines = linkedinSearchLines({ zeroRuns: { 'software engineer new grad||2': 3, 'sdet||1': 1 } });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^- linkedin-search: DEAD, "software engineer new grad" loaded 3 result pages in a row with no job card/);
  assert.equal(feedWarnings(lines).length, 1);
});

test('R6 linkedin: three hourly reads of a page with no job card leave the rotation counting the search as broken', async () => {
  const { freshScan, readRotation } = await import('../../scripts/fresh-scan.mjs');
  const config = ['chrome_in_schedule: "yes"', 'tracks:', '  - kind: newgrad', 'locations:', '  - United States', 'linkedin_searches:', '  - software engineer new grad', ''].join('\n');
  const r = makeRoot({ config });
  try {
    r.write('portals.yml', 'tracked_companies: []\n');
    r.write('data/pipeline.md', pipelineText());
    const paths = resolvePaths({ root: r.root, dataDir: r.data });
    for (let h = 0; h < ZERO_CARD_RUNS; h++) {
      const runner = (cmd, args = []) => (String(args[0] ?? '').endsWith('budget.mjs') ? 'ok' : assert.fail(`unexpected child ${args[0]}`));
      const at = new Date(Date.UTC(2026, 11, 15, 15 + h, 5));
      await freshScan({ paths, today: TODAY, deps: { runner, readPage: async () => ({ ok: true, output: 'URL: https://www.linkedin.com/jobs/search/\nTITLE: Jobs\n\nJobs you may be interested in' }), probe: { result: 'pass' }, rng: () => 0, sleep: async () => {}, now: () => at, fetchFn: noNetwork } });
    }
    assert.equal(linkedinSearchLines(readRotation(r.data)).length, 1, JSON.stringify(readRotation(r.data)));
  } finally {
    r.cleanup();
  }
});

// ---- Daily top liveness check ----

test('R6 liveness: topRows takes the best-scored Pending rows with an employer URL', () => {
  const doc = parsePipeline(pipelineText({ pending: [
    line('https://boards.greenhouse.io/a/jobs/1', 'A', 'Intern', 'Remote', 'triage=3.0'),
    line('https://boards.greenhouse.io/b/jobs/2', 'B', 'Intern', 'Remote', 'triage=4.5'),
    line('https://www.linkedin.com/jobs/view/3', 'C', 'Intern', 'Remote', 'triage=5.0'),
    line('needs-url:linkedin-alert-4', 'D', 'Intern', 'Remote', 'triage=2.5; check=employer-url'),
    line('https://boards.greenhouse.io/e/jobs/5', 'E', 'Intern', 'Remote'),
    line('https://boards.greenhouse.io/f/jobs/6', 'F', 'Intern', 'Remote', 'triage=4.5'),
  ] }));
  assert.deepEqual(topRows(doc, 2).map((r) => r.company), ['B', 'F']);
  assert.deepEqual(topRows(doc).map((r) => r.company), ['B', 'F', 'A']);
  assert.equal(DAILY_TOP, 25);
  assert.deepEqual(parseApiLines('{"url":"https://x/1","result":"expired"}\nnoise\n{"url":"https://x/2","result":null}\n'), [{ url: 'https://x/1', result: 'expired' }, { url: 'https://x/2', result: null }]);
});

test('R6 liveness: the daily top check moves an expired posting to Skipped through the API only, and its CLI prints one line', async () => {
  const r = makeRoot();
  try {
    r.write('data/pipeline.md', pipelineText({ pending: [line('https://boards.greenhouse.io/a/jobs/1', 'A', 'Intern', 'Remote', 'triage=4.0'), line('https://boards.greenhouse.io/b/jobs/2', 'B', 'Intern', 'Remote', 'triage=3.0')] }));
    const asked = [];
    const api = (root, urls) => {
      asked.push(urls);
      return { code: 0, stdout: urls.map((url) => JSON.stringify({ url, result: url.endsWith('/1') ? 'expired' : null })).join('\n') };
    };
    const res = await dailyTop({ root: r.root, dataDir: r.data, today: TODAY, top: 25, api });
    assert.deepEqual(asked, [['https://boards.greenhouse.io/a/jobs/1', 'https://boards.greenhouse.io/b/jobs/2']]);
    assert.deepEqual({ checked: res.checked, expired: res.expired, unknown: res.unknown }, { checked: 2, expired: 1, unknown: 1 });
    const text = r.read('data/pipeline.md');
    assert.deepEqual(rowsOf(text, 'Pending').map((x) => x.company), ['B']);
    assert.match(sectionText(text, 'Skipped'), /liveness daily check 2026-12-15: posting closed \(ATS API\)/);
    const said = [];
    assert.equal(await livenessMain(['--top', '5', '--root', r.root, '--data-dir', r.data, '--today', TODAY], { say: (l) => said.push(l), api: () => ({ code: 0, stdout: '' }) }), 0);
    assert.match(said.at(-1), /^liveness daily check: top 1 Pending rows asked through the ATS API, 0 expired/);
  } finally {
    r.cleanup();
  }
});

// ---- Rank: the early-career part reads the saved job text ----

test('R6 rank: a plain-titled role whose saved job text says new grad ranks above the same title without it', () => {
  const doc = parsePipeline(pipelineText({ pending: [
    line('https://boards.greenhouse.io/a/jobs/1', 'Acme', 'Software Engineer', 'Remote', 'triage=3.5'),
    line('https://boards.greenhouse.io/b/jobs/2', 'Globex', 'Software Engineer', 'Remote', 'triage=3.5'),
  ] }));
  const jdText = (url) => (url.endsWith('/2') ? 'This role is for new grad engineers joining in 2027.' : 'Build services.');
  const res = rankQueue({ doc, config: {}, today: TODAY, n: 2, jdText });
  assert.deepEqual(res.picks.map((p) => p.company), ['Globex', 'Acme']);
  assert.ok(res.picks[0].likelihood > res.picks[1].likelihood);
});
