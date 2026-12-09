// scripts/fresh-scan.mjs over the Workday, SmartRecruiters, Workable and Recruitee boards (M-001 S4, S5, S7, S17, S24):
// fixture board JSON through an injected fetch, and a fixture upstream scan.mjs in the temp root standing in for the
// upstream location and age filters. No network, no browser, no agent. Fake companies and job ids only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolvePaths } from '../../lib/paths.mjs';
import { runText } from '../../lib/run.mjs';
import { FILTER_SCRIPT, MULTI_PAGE_CAP, freshScan, portalsTitleReason, titleSplit } from '../../scripts/fresh-scan.mjs';
import { loadPreset } from '../../lib/presets.mjs';
import { makeRoot, pipelineText, rowsOf } from '../helpers/script-harness.mjs';

const TODAY = '2026-12-08';
const WD_HOST = 'examplecorp.wd5.myworkdayjobs.com';
const allowAll = { check: async () => ({ allowed: true, reason: '', crawlDelay: null }) };

// Stands in for upstream scan.mjs: an allow-list location filter and a day-count age filter with the upstream signatures.
const UPSTREAM_SCAN = `export function buildLocationFilter(lf) {
  const allow = (lf?.allow ?? []).map((a) => a.toLowerCase());
  return (location) => allow.some((a) => String(location ?? '').toLowerCase().includes(a));
}
export function buildPostingAgeFilter(days, now = Date.now()) {
  return (postedAtMs) => postedAtMs === undefined || now - postedAtMs <= days * 86400000;
}
`;

const PORTALS = `tracked_companies:
  - name: Example Corp
    careers_url: https://${WD_HOST}/en-US/External
    enabled: true
  - name: Example Labs
    careers_url: https://jobs.smartrecruiters.com/ExampleLabs
    enabled: true
  - name: Example Works
    careers_url: https://apply.workable.com/exampleworks/
    enabled: true
  - name: Example Shop
    careers_url: https://exampleshop.recruitee.com/
    enabled: true
location_filter:
  allow:
    - "Austin"
    - "Remote"
max_posting_age_days: 30
title_filter:
  negative:
    - "Sales"
`;

const BODIES = {
  workday: { total: 4, jobPostings: [
    { title: 'Data Analyst Intern', locationsText: 'Austin, TX', externalPath: '/job/Austin/Data-Analyst-Intern_R1', postedOn: 'Posted Today' },
    { title: 'Operations Intern', locationsText: 'Berlin, Germany', externalPath: '/job/Berlin/Operations-Intern_R2', postedOn: 'Posted Yesterday' },
    { title: 'Support Engineering Intern', locationsText: 'Boston, MA', remoteType: 'Fully Remote', externalPath: '/job/Boston/Support-Engineering-Intern_R4', postedOn: 'Posted Today' },
    { title: 'Finance Intern', locationsText: 'Austin, TX', externalPath: '/job/Austin/Finance-Intern_R3', postedOn: 'Posted 45 Days Ago' },
  ] },
  smartrecruiters: { totalFound: 2, content: [
    { id: '7001', name: 'Marketing Intern', location: { city: 'Austin', region: 'TX', country: 'us' }, releasedDate: '2026-12-01T10:00:00Z', applicationDeadline: '2026-12-31T00:00:00Z' },
    { id: '7002', name: 'Sales Development Intern', location: { city: 'Austin', region: 'TX', country: 'us' }, releasedDate: '2026-12-01T10:00:00Z' },
  ] },
  workable: { jobs: [{ title: 'Support Intern', city: 'Remote', country: 'United States', shortlink: 'https://apply.workable.com/j/AB12CD', published_on: '2026-12-02' }] },
  recruitee: { offers: [{ title: 'Design Intern', location: 'Remote', careers_url: 'https://exampleshop.recruitee.com/o/design-intern', published_at: '2026-12-03 09:00:00 UTC' }] },
};

// A fetch that answers robots.txt with 404 (allowed) and each board API with its fixture; every board call is recorded.
function boardFetch(bodies = BODIES, calls = []) {
  return async (input, init) => {
    const url = String(input?.url ?? input);
    if (url.endsWith('/robots.txt')) return new Response('', { status: 404 });
    calls.push({ url, method: init?.method ?? 'GET' });
    const json = (b) => new Response(JSON.stringify(b), { status: 200 });
    if (url.includes('/wday/cxs/')) return json(bodies.workday);
    if (url.startsWith('https://api.smartrecruiters.com/')) return json(bodies.smartrecruiters);
    if (url.startsWith('https://apply.workable.com/api/')) return json(bodies.workable);
    if (url.includes('.recruitee.com/api/offers')) return json(bodies.recruitee);
    throw new Error(`unexpected fetch ${url}`);
  };
}

// Runs the filter child for real; every other child process the scan might start answers empty.
const filterRunner = (cmd, args, opts) => (args.includes(FILTER_SCRIPT) ? runText(cmd, args, opts) : '');

function withRoot(fn, { portals = PORTALS, scan = UPSTREAM_SCAN } = {}) {
  const r = makeRoot();
  r.write('portals.yml', portals);
  r.write('data/pipeline.md', pipelineText());
  if (scan !== null) r.write('scan.mjs', scan);
  return Promise.resolve(fn(r, resolvePaths({ root: r.root, dataDir: r.data }))).finally(() => r.cleanup());
}

const run = (paths, calls = [], extra = {}) => freshScan({ paths, today: TODAY, deps: { fetchFn: boardFetch(BODIES, calls), robots: allowAll, sleep: async () => {}, runner: filterRunner, ...extra } });
const pendingByTitle = (r) => new Map(rowsOf(r.read('data/pipeline.md'), 'Pending').map((x) => [x.title, x]));

// M-001-S4
test('M-001-S4 Workday, SmartRecruiters, Workable and Recruitee boards stage only rows that pass location_filter and max_posting_age_days', () =>
  withRoot(async (r, paths) => {
    const calls = [];
    const res = await run(paths, calls);
    assert.equal(res.boardFailures, 0);
    const pending = pendingByTitle(r);
    assert.deepEqual([...pending.keys()].sort(), ['Data Analyst Intern', 'Design Intern', 'Marketing Intern', 'Support Engineering Intern', 'Support Intern']);
    assert.equal(pending.get('Support Engineering Intern').location, 'Boston, MA · Remote', 'a Fully Remote Workday posting passes a remote allow');
    assert.equal(pending.get('Data Analyst Intern').url, `https://${WD_HOST}/External/job/Austin/Data-Analyst-Intern_R1`);
    assert.equal(pending.get('Data Analyst Intern').notes.get('posted'), TODAY);
    assert.ok(calls.some((c) => c.url === `https://${WD_HOST}/wday/cxs/examplecorp/External/jobs` && c.method === 'POST'), 'Workday read by POST');
    const digest = r.read(`data/digest/fresh-${TODAY}.md`);
    assert.match(digest, /2 outside location_filter or max_posting_age_days/);
    // A row the filters kept out is never marked seen, so a widened filter brings it back; a second run the same day
    // judges it again without staging it and without logging the drop twice.
    await run(paths);
    assert.equal(rowsOf(r.read('data/pipeline.md'), 'Pending').length, 5);
    assert.doesNotMatch(r.read('data/fresh-seen.tsv'), /Operations-Intern_R2/);
    const drops = r.read('data/filter-drops.tsv');
    assert.equal(drops.match(/fresh-location\t[^\n]*Operations-Intern_R2[^\n]*Berlin, Germany/g)?.length, 1);
    assert.equal(drops.match(/fresh-age\t[^\n]*Finance-Intern_R3/g)?.length, 1);
  }));

// M-001-S5
test(`M-001-S5 with more than ${MULTI_PAGE_CAP} multi-page boards a run reads ${MULTI_PAGE_CAP} and the next run starts at the first one it skipped`, () => {
  const n = MULTI_PAGE_CAP + 3;
  const companies = Array.from({ length: n }, (_, i) => `  - name: Example Org ${i}\n    careers_url: https://jobs.smartrecruiters.com/ExampleOrg${i}\n    enabled: true\n`).join('');
  return withRoot(async (r, paths) => {
    const first = [];
    await run(paths, first);
    const slugsOf = (calls) => calls.map((c) => /companies\/([^/]+)\/postings/.exec(c.url)?.[1]).filter(Boolean);
    assert.equal(slugsOf(first).length, MULTI_PAGE_CAP);
    assert.ok(!slugsOf(first).includes(`ExampleOrg${MULTI_PAGE_CAP}`));
    assert.deepEqual(JSON.parse(r.read('data/fresh-board-rotation.json')), { next: `smartrecruiters:ExampleOrg${MULTI_PAGE_CAP}` });
    assert.match(r.read(`data/digest/fresh-${TODAY}.md`), new RegExp(`read ${MULTI_PAGE_CAP} of ${n} Workday and SmartRecruiters boards; the next run starts at smartrecruiters:ExampleOrg${MULTI_PAGE_CAP}`));
    const second = [];
    await run(paths, second);
    assert.equal(slugsOf(second)[0], `ExampleOrg${MULTI_PAGE_CAP}`);
    assert.equal(slugsOf(second).length, MULTI_PAGE_CAP);
  }, { portals: `tracked_companies:\n${companies}` });
});

// M-001-S7
test('M-001-S7 when upstream scan.mjs lacks the filters rows are staged without them and one note per filter names it, never as warning:', () =>
  withRoot(async (r, paths) => {
    await run(paths);
    const pending = pendingByTitle(r);
    assert.ok(pending.has('Operations Intern') && pending.has('Finance Intern'), 'rows staged without the location and age filters');
    const digest = r.read(`data/digest/fresh-${TODAY}.md`);
    assert.equal(digest.match(/location_filter not applied \(upstream scan\.mjs has no buildLocationFilter\)/g)?.length, 1);
    assert.equal(digest.match(/max_posting_age_days not applied \(upstream scan\.mjs has no buildPostingAgeFilter\)/g)?.length, 1);
    assert.equal(digest.match(/title_filter read as plain substrings \(upstream scan\.mjs has no buildTitleFilter\)/g)?.length, 1);
    assert.doesNotMatch(digest, /^-?\s*warning:/m);
  }, { scan: 'export const somethingElse = 1;\n' }));

// M-001-S17: "Sales Development Intern" passes every prefilter rule, so only the portals title_filter can drop it.
test('M-001-S17 a board row whose title fails the portals title_filter never reaches Pending and is counted in the filter report', () =>
  withRoot(async (r, paths) => {
    await run(paths);
    assert.ok(!pendingByTitle(r).has('Sales Development Intern'));
    const drops = r.read('data/filter-drops.tsv');
    assert.match(drops, /fresh-title\t[^\n]*Sales Development Intern[^\n]*portals title_filter negative term "sales"/);
    assert.match(r.read(`data/digest/fresh-${TODAY}.md`), /1 dropped by the title rules/);
  }));

test('M-001-S17 titleSplit drops a title only a preset title_rules exclude rejects, and one only the portals title_filter rejects, each with its reason', () => {
  const merged = { ...loadPreset('software-cs'), early_career: '' };
  merged.title_rules = { include: [], exclude: ['warehouse'] };
  const jobs = [
    { company: 'Example Corp', title: 'Warehouse Systems Intern', url: 'https://jobs.example.com/1', location: 'Austin, TX' },
    { company: 'Example Corp', title: 'Sales Development Intern', url: 'https://jobs.example.com/2', location: 'Austin, TX' },
    { company: 'Example Corp', title: 'Data Analyst Intern', url: 'https://jobs.example.com/3', location: 'Austin, TX' },
  ];
  const out = titleSplit(jobs, { merged, config: {}, cycle: null, titleFilter: { negative: ['Sales'] } });
  assert.deepEqual(out.kept.map((j) => j.title), ['Data Analyst Intern']);
  assert.deepEqual(out.dropped.map((d) => [d.row.title, d.rule, d.reason]), [
    ['Warehouse Systems Intern', 'fresh-title', 'title pre-filter: excluded title'],
    ['Sales Development Intern', 'fresh-title', 'portals title_filter negative term "sales"'],
  ]);
  assert.equal(portalsTitleReason('Data Analyst Intern', { positive: ['analyst'] }), null);
  assert.equal(portalsTitleReason('Lab Intern', { positive: ['analyst'] }), 'portals title_filter: no positive term');
});

// M-001-S24
test('M-001-S24 a board row with a closing date carries closes=YYYY-MM-DD and a row without one carries no closes= token', () =>
  withRoot(async (r, paths) => {
    await run(paths);
    const pending = pendingByTitle(r);
    assert.equal(pending.get('Marketing Intern').notes.get('closes'), '2026-12-31');
    for (const t of ['Data Analyst Intern', 'Support Intern', 'Design Intern']) assert.equal(pending.get(t).notes.has('closes'), false, t);
  }));
