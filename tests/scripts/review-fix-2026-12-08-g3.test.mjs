// Job-finding review fixes of 2026-12-08 (group g3). fresh-scan: the title dedupe keys on the board host and open
// Pending rows only (F-02), filter-dropped rows are never marked seen (F-03), a first scan filters before it seeds
// (F-04), Workday "N Locations" rows skip the location test (F-05). feed-health credits plugin:github-lists rows and
// covers bigtech-feed and alert-mail (F-07). bigtech-feed takes company+title only from Pending (F-15). The github-lists
// plugin caps the new rows of first-read lists (FD-11). Fixture boards through an injected fetch and a fixture upstream
// scan.mjs in a temp root; fake companies and hosts only, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { resolvePaths } from '../../lib/paths.mjs';
import { runText } from '../../lib/run.mjs';
import { FILTER_SCRIPT, freshScan, splitNew } from '../../scripts/fresh-scan.mjs';
import { feedHealth, feedOf } from '../../lib/feed-health.mjs';
import { knownState } from '../../scripts/bigtech-feed.mjs';
import plugin, { firstRunSplit } from '../../plugins/github-lists/index.mjs';
import { readTsv } from '../../lib/tsv.mjs';
import { loadSidecar, lookup } from '../../lib/sidecar.mjs';
import { plan as mergePlan } from '../../scripts/merge-post.mjs';
import { parsePipeline, sectionRows } from '../../lib/pipeline-md.mjs';
import * as H from '../helpers/feed-harness.mjs';
import { line, makeRoot, pipelineText, rowsOf } from '../helpers/script-harness.mjs';

const TODAY = '2026-12-08';
const GH = 'https://job-boards.greenhouse.io/acmerobotics/jobs';
const WD_HOST = 'examplecorp.wd5.myworkdayjobs.com';
const allowAll = { check: async () => ({ allowed: true, reason: '', crawlDelay: null }) };
const UPSTREAM_SCAN = `export function buildLocationFilter(lf) {
  const allow = (lf?.allow ?? []).map((a) => a.toLowerCase());
  return (location) => allow.some((a) => String(location ?? '').toLowerCase().includes(a));
}
export function buildPostingAgeFilter(days, now = Date.now()) {
  return (postedAtMs) => postedAtMs === undefined || now - postedAtMs <= days * 86400000;
}
`;
const portals = ({ negative = [], workday = false } = {}) => `tracked_companies:
  - name: Acme Robotics
    careers_url: https://job-boards.greenhouse.io/acmerobotics
    enabled: true
${workday ? `  - name: Example Corp\n    careers_url: https://${WD_HOST}/en-US/External\n    enabled: true\n` : ''}location_filter:
  allow:
    - "Austin"
    - "Remote"
title_filter:
  negative: [${negative.map((n) => JSON.stringify(n)).join(', ')}]
`;
const ghJob = (id, title, location, day) => ({ title, absolute_url: `${GH}/${id}`, location: { name: location }, first_published: `${day}T10:00:00Z` });

function boardFetch({ greenhouse = [], workday = [] }) {
  return async (input) => {
    const url = String(input?.url ?? input);
    if (url.endsWith('/robots.txt')) return new Response('', { status: 404 });
    if (url.startsWith('https://boards-api.greenhouse.io/')) return new Response(JSON.stringify({ jobs: greenhouse }), { status: 200 });
    if (url.includes('/wday/cxs/')) return new Response(JSON.stringify({ total: workday.length, jobPostings: workday }), { status: 200 });
    throw new Error(`unexpected fetch ${url}`);
  };
}
const filterRunner = (cmd, args, opts) => (args.includes(FILTER_SCRIPT) ? runText(cmd, args, opts) : '');

async function withRoot(fn, { portalsText = portals(), pipeline = pipelineText() } = {}) {
  const r = makeRoot();
  try {
    r.write('portals.yml', portalsText);
    r.write('data/pipeline.md', pipeline);
    r.write('scan.mjs', UPSTREAM_SCAN);
    await fn(r, resolvePaths({ root: r.root, dataDir: r.data }));
  } finally {
    r.cleanup();
  }
}
const scan = (paths, boards, extra = {}) => freshScan({ paths, today: TODAY, deps: { fetchFn: boardFetch(boards), robots: allowAll, sleep: async () => {}, runner: filterRunner }, ...extra });
const pendingTitles = (r) => rowsOf(r.read('data/pipeline.md'), 'Pending').map((x) => x.title).sort();

test('F-02 splitNew: a title in Skipped, Flagged or Processed, or on another host, is a relisting; one on an open Pending row of the same host is a repeat', () => {
  const rows = [
    { url: `${GH}/1`, company: 'Acme Robotics', title: 'Data Analyst Intern', section: 'Skipped', checkbox: 'x' },
    { url: `${GH}/2`, company: 'Acme Robotics', title: 'QA Intern', section: 'Processed', checkbox: 'x' },
    { url: `${GH}/3`, company: 'Acme Robotics', title: 'Robotics Intern', section: 'Pending', checkbox: ' ' },
    { url: 'https://jobs.lever.co/acmerobotics/4', company: 'Acme Robotics', title: 'Firmware Intern', section: 'Pending', checkbox: ' ' },
  ];
  const jobs = [
    { url: `${GH}/11`, company: 'Acme Robotics', title: 'Data Analyst Intern' },
    { url: `${GH}/12`, company: 'Acme Robotics', title: 'QA Intern' },
    { url: `${GH}/13`, company: 'Acme Robotics', title: 'Robotics Intern' },
    { url: `${GH}/14`, company: 'Acme Robotics', title: 'Firmware Intern' },
  ];
  const { fresh, repeats } = splitNew(jobs, { seen: new Set(), pipelineRows: rows });
  assert.deepEqual(fresh.map((j) => j.title), ['Data Analyst Intern', 'QA Intern', 'Firmware Intern']);
  assert.deepEqual(repeats.map((j) => j.title), ['Robotics Intern']);
});

test('F-02 freshScan: a relisted title whose old row sits in Skipped is queued and not marked seen as a repeat', () =>
  withRoot(async (r, paths) => {
    r.write('data/fresh-seen.tsv', 'url_key\tfirst_seen\ttitle_key\tboard\nhttps://job-boards.greenhouse.io/acmerobotics/jobs/1\t2026-11-01\tacme robotics|data analyst intern\tgreenhouse:acmerobotics\n');
    await scan(paths, { greenhouse: [ghJob(1, 'Data Analyst Intern', 'Austin, TX', '2026-11-01'), ghJob(21, 'Data Analyst Intern', 'Austin, TX', '2026-12-07')] });
    assert.deepEqual(pendingTitles(r), ['Data Analyst Intern']);
    assert.equal(rowsOf(r.read('data/pipeline.md'), 'Pending')[0].url, `${GH}/21`);
  }, { pipeline: pipelineText({ skipped: [line(`${GH}/1`, 'Acme Robotics', 'Data Analyst Intern', 'Austin, TX', 'skipped=2026-11-02')] }) }));

test('F-03 freshScan: a posting the title filter drops is not marked seen, so a widened filter queues it on the next scan', async () => {
  const boards = { greenhouse: [ghJob(31, 'Sales Engineering Intern', 'Austin, TX', '2026-12-07'), ghJob(32, 'Data Analyst Intern', 'Austin, TX', '2026-12-07')] };
  await withRoot(async (r, paths) => {
    await scan(paths, boards);
    assert.deepEqual(pendingTitles(r), ['Data Analyst Intern']);
    assert.doesNotMatch(r.read('data/fresh-seen.tsv'), /jobs\/31/);
    r.write('portals.yml', portals());
    await scan(paths, boards);
    assert.deepEqual(pendingTitles(r), ['Data Analyst Intern', 'Sales Engineering Intern']);
  }, { portalsText: portals({ negative: ['Sales'] }) });
});

test('F-04 freshScan: a first scan seeds after the filters, so the newest matching posting is kept even when newer ones are off-filter', () =>
  withRoot(async (r, paths) => {
    const res = await scan(paths, { greenhouse: [ghJob(41, 'Operations Intern', 'Berlin, Germany', '2026-12-07'), ghJob(42, 'Data Analyst Intern', 'Austin, TX', '2026-12-05'), ghJob(43, 'QA Intern', 'Austin, TX', '2026-12-01')] }, { firstScan: 1 });
    assert.equal(res.added, 1);
    assert.deepEqual(pendingTitles(r), ['Data Analyst Intern']);
    const seen = r.read('data/fresh-seen.tsv');
    assert.match(seen, /jobs\/43/, 'the older matching posting is seeded');
    assert.doesNotMatch(seen, /jobs\/41/, 'the off-filter posting is not seeded');
  }));

test('F-05 freshScan: a Workday "N Locations" row skips the location test and is queued with check=location', () =>
  withRoot(async (r, paths) => {
    const workday = [{ title: 'Data Analyst Intern', locationsText: '3 Locations', externalPath: '/job/Berlin/Data-Analyst-Intern_R9', postedOn: 'Posted Today' }];
    await scan(paths, { workday });
    const row = rowsOf(r.read('data/pipeline.md'), 'Pending').find((x) => x.title === 'Data Analyst Intern');
    assert.ok(row, r.read('data/pipeline.md'));
    assert.equal(row.notes.get('check'), 'location');
  }, { portalsText: portals({ workday: true }) }));

test('F-07 feedOf credits plugin:github-lists to github-lists, bigtech to bigtech-feed and job-alert rows to alert-mail', () => {
  assert.equal(feedOf({ url: 'https://boards.greenhouse.io/x/jobs/1', portal: 'plugin:github-lists' }), 'github-lists');
  assert.equal(feedOf({ url: 'https://example.com/1', portal: 'plugin:nyc-jobs' }), 'nyc-jobs');
  assert.equal(feedOf({ url: 'https://jobs.apple.com/x', portal: 'bigtech' }), 'bigtech-feed');
  assert.equal(feedOf({ url: 'https://www.linkedin.com/jobs/view/1', portal: 'linkedin-alert' }), 'alert-mail');
  assert.equal(feedOf({ url: 'https://example.com/x', portal: 'plugin:unknown-thing' }), 'scan');
});

test('F-07 feedHealth: github-lists rows from upstream are not EMPTY, and a silent bigtech-feed is flagged', () => {
  const r = makeRoot();
  try {
    writeFileSync(join(r.data, 'feed-health.tsv'), `date\tfeed\trows\n${['2026-12-05', '2026-12-06', '2026-12-07'].flatMap((d) => [`${d}\tgithub-lists\t0`, `${d}\tbigtech-feed\t0`]).join('\n')}\n`);
    writeFileSync(join(r.data, 'scan-history.tsv'), `url\tfirst_seen\tportal\ttitle\tcompany\tstatus\tlocation\nhttps://boards.greenhouse.io/x/jobs/1\t${TODAY}\tplugin:github-lists\tData Intern\tExample Robotics\tadded\tRemote\n`);
    // PD-037: a feed counts the rows still in Pending or Flagged after merge-post and the prefilter.
    writeFileSync(join(r.data, 'pipeline.md'), '# Pipeline\n\n## Pending\n\n- [ ] https://boards.greenhouse.io/x/jobs/1 | Example Robotics | Data Intern\n');
    const lines = feedHealth({ dataDir: r.data, today: TODAY, results: ['github-lists', 'bigtech-feed', 'alert-mail'].map((name) => ({ name, ok: true })) });
    assert.ok(!lines.some((l) => /github-lists/.test(l)), lines.join('\n'));
    assert.ok(lines.some((l) => /^- bigtech-feed: EMPTY, no new rows in the last 4 runs; check by hand in the career-ops folder: node student\/scripts\/bigtech-feed\.mjs --dry-run$/.test(l)), lines.join('\n'));
  } finally {
    r.cleanup();
  }
});

test('F-15 bigtech-feed knownState: company+title pairs come from Pending and staging only', () => {
  const r = makeRoot();
  try {
    r.write('data/pipeline.md', pipelineText({ pending: [line('https://jobs.example.net/1', 'Delta Grid', 'Platform Intern')], skipped: [line('https://jobs.apple.com/old', 'Apple', 'Software Engineering Intern')] }));
    const known = knownState(r.data, '');
    assert.ok(known.pairs.has('deltagrid|platformintern'));
    assert.ok(!known.pairs.has('apple|softwareengineeringintern'), 'a Skipped title is reposted under a new requisition');
    assert.ok(known.urls.has('https://jobs.apple.com/old'));
  } finally {
    r.cleanup();
  }
});

test('FD-11 firstRunSplit keeps every row of a list read before and at most firstMax new rows from first-read lists', () => {
  const jobs = [
    { key: 'a', source: 'old', isNew: true },
    { key: 'b', source: 'first', isNew: true },
    { key: 'c', source: 'first', isNew: false },
    { key: 'd', source: 'first', isNew: true },
  ];
  const { jobs: kept, seeded } = firstRunSplit(jobs, { firstRead: new Set(['first']), firstMax: 1 });
  assert.deepEqual(kept.map((j) => j.key), ['a', 'b', 'c']);
  assert.deepEqual([...seeded], ['d']);
});

test('FD-11 github-lists: a first read past the cap seeds the rest in the sidecar, and a later run never returns a seeded row', async () => {
  const s = H.scratch();
  try {
    H.writeJson(join(s.data, 'student-github-sources.json'), { sources: [{ name: 'list-a', repo: 'example-org/list-a', path: 'listings.json', format: 'simplify-json', kind: 'internship', status: 'active' }] });
    H.writeJson(join(s.data, 'student-cycle.json'), H.CYCLE);
    const stub = H.stubFetch([[(u) => u.startsWith('https://raw.githubusercontent.com/example-org/list-a/'), () => H.text(H.SIMPLIFY_JSON, 200)]]);
    const logs = [];
    const ctx = { dataRoot: s.data, fetch: stub.fetch, sleep: async () => {}, today: H.TODAY, dryRun: false, preset: H.PRESET, firstRunMax: 1, log: (l) => logs.push(l) };
    const first = await plugin.ingest(ctx);
    assert.equal(first.length, 1);
    assert.ok(logs.some((l) => /first read of list-a, 1 older row\(s\) marked seen/.test(l)), logs.join('\n'));
    const side = (await readTsv(join(s.data, 'student-rows.tsv'))).rows;
    assert.equal(side.filter((row) => /seeded/.test(row.notes)).length, 1);
    const second = await plugin.ingest({ ...ctx, firstRunMax: undefined });
    assert.deepEqual(second.map((j) => j.url), first.map((j) => j.url));
  } finally {
    s.cleanup();
  }
});

test('QR g3 github-lists + merge-post: a seeded sidecar row keeps the list company on a Pending row with the same URL', async () => {
  const s = H.scratch();
  try {
    H.writeJson(join(s.data, 'student-github-sources.json'), { sources: [{ name: 'list-a', repo: 'example-org/list-a', path: 'listings.json', format: 'simplify-json', kind: 'internship', status: 'active' }] });
    H.writeJson(join(s.data, 'student-cycle.json'), H.CYCLE);
    const stub = H.stubFetch([[(u) => u.startsWith('https://raw.githubusercontent.com/example-org/list-a/'), () => H.text(H.SIMPLIFY_JSON, 200)]]);
    await plugin.ingest({ dataRoot: s.data, fetch: stub.fetch, sleep: async () => {}, today: H.TODAY, dryRun: false, preset: H.PRESET, firstRunMax: 1 });
    const data = await loadSidecar(join(s.data, 'student-rows.tsv'));
    const seededRow = (await readTsv(join(s.data, 'student-rows.tsv'))).rows.find((r) => /seeded=/.test(r.notes));
    assert.ok(seededRow, 'one row is seeded');
    assert.match(seededRow.notes, new RegExp(`seeded=${H.TODAY}`));
    const listCompany = H.SIMPLIFY_JSON_EXPECTED.find((j) => j.url === seededRow.url).company;
    // The same posting reaches Pending later through another feed, under the company upstream rebuilt from the address.
    const doc = parsePipeline(`# Pipeline\n\n## Pending\n\n- [ ] ${seededRow.url} | Rebuilt Name | Intern | Remote | note: src=fresh-scan\n\n## Flagged\n\n## Skipped\n\n## Processed\n`);
    mergePlan({ doc, stagingText: '', applicationsText: '', blacklistText: '', sidecar: { lookup: (u) => lookup(data, u) }, today: H.TODAY });
    assert.deepEqual(sectionRows(doc, 'Pending').map(({ row }) => row.company), [listCompany]);
  } finally {
    s.cleanup();
  }
});

test('QR g3 merge-post: the list company ends at the seeded=DATE token the plugin writes', () => {
  const url = 'https://jobs.lever.co/acme/1111';
  for (const notes of ['company=Acme Robotics; seeded=2026-12-09', 'company=Acme Robotics']) {
    const doc = parsePipeline(`# Pipeline\n\n## Pending\n\n- [ ] ${url} | Acme | Software Engineer Intern | Remote | note: src=fresh-scan\n\n## Flagged\n\n## Skipped\n\n## Processed\n`);
    const hit = { url_key: url, url, src: 'github:list-a', imported: '2026-12-01', extid: '', notes };
    mergePlan({ doc, stagingText: '', applicationsText: '', blacklistText: '', sidecar: { lookup: (u) => (u === url ? hit : null) }, today: '2026-12-09' });
    assert.deepEqual(sectionRows(doc, 'Pending').map(({ row }) => row.company), ['Acme Robotics'], notes);
  }
});
