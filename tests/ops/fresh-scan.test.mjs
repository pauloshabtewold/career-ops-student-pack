// scripts/fresh-scan.mjs: the hourly zero-token scan of Greenhouse, Lever and Ashby boards named in portals.yml, and the
// one LinkedIn past-hour page read through a fake read runner (deps.readPage) behind an open read gate (deps.probe pass
// and chrome_in_schedule yes). No network, no browser, no agent: board API answers come from a fake fetch (also installed
// as globalThis.fetch for the test so nothing reaches the network), and every child process goes through a fake runner
// that answers budget.mjs check with exit 0. Fake companies and LinkedIn job ids only.
// deps used here (ruling): { fetchFn, robots, sleep, runner, probe, readPage, now }. fetchFn(url, init) is fetch-shaped
// and returns a Response; robots is a { check } robots checker; runner(cmd, args, opts) runs child processes (budget.mjs,
// linkedin-guard.mjs) and returns stdout or throws like execFileSync. The digest is any file under data/digest/; rows land in data/pipeline.md.
// LinkedIn card shape in the read output: a numbered /jobs/view/ link ref carries the title. A /company/ link ref before
// the next card's ref is that card's own and wins over the page text; /company/ refs after the last card belong to the
// detail pane and name the last card's company only when the page text gives none.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import { resolvePaths } from '../../lib/paths.mjs';
import { makeRoot, pipelineText, line, rowsOf } from '../helpers/script-harness.mjs';

const TODAY = '2026-11-04';
const PORTALS = [
  'tracked_companies:',
  '  - name: Example Robotics',
  '    careers_url: https://boards.greenhouse.io/examplerobotics',
  '    enabled: true',
  '  - name: Sample Labs',
  '    careers_url: https://jobs.lever.co/samplelabs',
  '    enabled: true',
  '  - name: Demo Works',
  '    careers_url: https://jobs.ashbyhq.com/demoworks',
  '    enabled: true',
  '  - name: Example Analytics',
  '    careers_url: https://careers.example.com/analytics',
  '    enabled: true',
  '',
].join('\n');

const GH = (n) => `https://boards.greenhouse.io/examplerobotics/jobs/${n}`;
const LV = (id) => `https://jobs.lever.co/samplelabs/${id}`;
const AB = (id) => `https://jobs.ashbyhq.com/demoworks/${id}`;
const greenhouse = (jobs) => ({ jobs: jobs.map(([id, title]) => ({ id, title, absolute_url: GH(id), location: { name: 'Remote' }, updated_at: `${TODAY}T09:00:00-05:00` })) });
const lever = (jobs) => jobs.map(([id, title]) => ({ id, text: title, hostedUrl: LV(id), categories: { location: 'Austin, TX' }, createdAt: Date.parse(`${TODAY}T14:00:00Z`) }));
const ashby = (jobs) => ({ jobs: jobs.map(([id, title]) => ({ id, title, jobUrl: AB(id), location: 'Remote', isListed: true, publishedAt: `${TODAY}T15:00:00Z` })) });

const BOARD_URLS = {
  greenhouse: 'https://boards-api.greenhouse.io/v1/boards/examplerobotics/jobs',
  lever: 'https://api.lever.co/v0/postings/samplelabs',
  ashby: 'https://api.ashbyhq.com/posting-api/job-board/demoworks',
};

// An answer that makes a board reply with that HTTP status and no body.
class HttpStatus {
  constructor(status) {
    this.status = status;
  }
}

// answers: { greenhouse, lever, ashby } bodies, an Error to make that board fail, or an HttpStatus to make it answer one.
function fakeFetch(answers) {
  const seen = [];
  const fn = async (input) => {
    const url = String(input?.url ?? input);
    seen.push(url);
    if (/\/robots\.txt$/.test(new URL(url).pathname)) return new Response('', { status: 404 });
    for (const [kind, prefix] of Object.entries(BOARD_URLS)) {
      if (!url.startsWith(prefix)) continue;
      const a = answers[kind];
      if (a instanceof Error) throw a;
      if (a instanceof HttpStatus) return new Response('', { status: a.status });
      return new Response(JSON.stringify(a), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    throw new Error(`unexpected fetch in test: ${url}`);
  };
  return { fn, seen };
}

const LI = (id) => `https://www.linkedin.com/jobs/view/${id}/`;
const liPage = (cards) =>
  [
    'Software engineering intern jobs in United States',
    'Past hour',
    `${cards.length} results`,
    '',
    ...cards.flatMap(([id, title, company, slug], i) => [`[${i * 2 + 1}] ${title} -> ${LI(id)}`, `[${i * 2 + 2}] ${company} -> https://www.linkedin.com/company/${slug}/`]),
    `[${cards.length * 2 + 1}] Jobs -> https://www.linkedin.com/jobs/`,
    `[${cards.length * 2 + 2}] Help Center -> https://www.linkedin.com/help/`,
  ].join('\n');

function fakeRunner({ page = '' } = {}) {
  const calls = [];
  const runner = (cmd, args = [], opts = {}) => {
    const script = cmd === process.execPath ? basename(String(args[0] ?? '')) : basename(String(cmd));
    calls.push({ cmd, args, opts, script });
    if (script === 'budget.mjs') return 'ok';
    if (script === 'linkedin-guard.mjs') return 'linkedin-guard: probe read ok; guard run';
    throw new Error(`unexpected child process in test: ${cmd} ${args.join(' ')}`);
  };
  // The read runner's page read: recorded in the same call list, so its order against budget.mjs shows.
  const readPage = async (opts) => {
    calls.push({ script: 'readPage', id: opts.id, url: opts.url, args: [] });
    return { ok: true, output: page };
  };
  return { runner, readPage, calls };
}

// 10:00 in Chicago on TODAY, inside the LinkedIn window.
const IN_WINDOW = () => new Date('2026-11-04T16:00:00.000Z');
const GATED = 'chrome_in_schedule: "yes"\n';

const allowAll = { check: async () => ({ allowed: true, reason: '', crawlDelay: null }) };
const agentCalls = (calls) => calls.filter((c) => /claude|codex/i.test(basename(String(c.cmd))));
const digestText = (r) => (existsSync(join(r.data, 'digest')) ? readdirSync(join(r.data, 'digest')).map((f) => readFileSync(join(r.data, 'digest', f), 'utf8')).join('\n') : '');
const pendingUrls = (r) => rowsOf(r.read('data/pipeline.md'), 'Pending').map((x) => x.url);
const anyUrls = (r) => ['Pending', 'Flagged', 'Skipped', 'Processed'].flatMap((s) => rowsOf(r.read('data/pipeline.md'), s).map((x) => x.url));

// Ledger rows written by the scan carry zero tokens (data/usage-ledger.tsv; columns input cache_read cache_write output).
function nonZeroLedgerRows(r) {
  if (!r.exists('data/usage-ledger.tsv')) return [];
  const [head, ...rows] = r.read('data/usage-ledger.tsv').split('\n').filter((l) => l.trim());
  const keys = head.split('\t');
  return rows.filter((l) => {
    const c = Object.fromEntries(keys.map((k, i) => [k, l.split('\t')[i]]));
    return ['input', 'cache_read', 'cache_write', 'output'].some((k) => Number(c[k] ?? 0) !== 0);
  });
}

async function withScan({ config = '', pipeline = pipelineText() } = {}, fn) {
  const r = makeRoot({ config });
  r.write('portals.yml', PORTALS);
  r.write('data/pipeline.md', pipeline);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    throw new Error(`network blocked in test: ${String(input?.url ?? input)}`);
  };
  try {
    const { freshScan } = await import('../../scripts/fresh-scan.mjs');
    // gated: the read gate is open (a pass record) at 10:00, so the hourly run reads the LinkedIn page through readPage.
    const scan = async ({ answers = {}, page = '', linkedinOnly = false, gated = false } = {}) => {
      const f = fakeFetch(answers);
      globalThis.fetch = f.fn;
      const run = fakeRunner({ page });
      const paths = resolvePaths({ root: r.root, dataDir: r.data });
      const gate = gated ? { probe: { result: 'pass' }, readPage: run.readPage, now: IN_WINDOW, rng: () => 0 } : { probe: null, readPage: run.readPage };
      await freshScan({ paths, today: TODAY, deps: { fetchFn: f.fn, robots: allowAll, sleep: async () => {}, runner: run.runner, ...gate }, linkedinOnly });
      return { fetched: f.seen, calls: run.calls };
    };
    await fn(r, scan);
  } finally {
    globalThis.fetch = realFetch;
    r.cleanup();
  }
}

// Drops the given urls from data/pipeline.md, as if the student handled and cleared those rows.
function dropRows(r, urls) {
  const text = r.read('data/pipeline.md');
  r.write('data/pipeline.md', text.split('\n').filter((l) => !urls.some((u) => l.includes(u))).join('\n'));
}

// M-003-S2-osdr
test('M-003-S2-osdr fresh-scan adds only Greenhouse Lever and Ashby rows new since the last run with zero agent calls', () =>
  withScan({}, async (r, scan) => {
    const first = await scan({
      answers: {
        greenhouse: greenhouse([[1001, 'Software Engineering Intern']]),
        lever: lever([['a1b2c3d4-0000-4000-8000-000000000001', 'Data Engineering Intern']]),
        ashby: ashby([['e5f6a7b8-0000-4000-8000-000000000001', 'Backend Engineering Intern']]),
      },
    });
    assert.deepEqual(pendingUrls(r).sort(), [GH(1001), LV('a1b2c3d4-0000-4000-8000-000000000001'), AB('e5f6a7b8-0000-4000-8000-000000000001')].sort());
    assert.ok(r.exists('data/fresh-seen.tsv'), 'the seen file is written');
    assert.ok(!first.fetched.some((u) => /careers\.example\.com/.test(u)), 'a company without a known ATS host is not fetched');

    // The student clears the first rows; a second run sees them again on the boards next to one new posting each.
    dropRows(r, [GH(1001), LV('a1b2c3d4-0000-4000-8000-000000000001'), AB('e5f6a7b8-0000-4000-8000-000000000001')]);
    const second = await scan({
      answers: {
        greenhouse: greenhouse([[1001, 'Software Engineering Intern'], [1002, 'Firmware Engineering Intern']]),
        lever: lever([['a1b2c3d4-0000-4000-8000-000000000001', 'Data Engineering Intern'], ['a1b2c3d4-0000-4000-8000-000000000002', 'Data Science Intern']]),
        ashby: ashby([['e5f6a7b8-0000-4000-8000-000000000001', 'Backend Engineering Intern']]),
      },
    });
    assert.deepEqual(pendingUrls(r).sort(), [GH(1002), LV('a1b2c3d4-0000-4000-8000-000000000002')].sort(), 'only rows absent from data/fresh-seen.tsv are added');
    for (const run of [first, second]) {
      assert.deepEqual(agentCalls(run.calls), [], 'no agent is started');
      assert.ok(!run.calls.some((c) => c.script === 'readPage'), 'no LinkedIn read without the read gate');
    }
    assert.deepEqual(nonZeroLedgerRows(r), [], 'every ledger row is zero-token');
  }));

// M-003-S8-osdr
test('M-003-S8-osdr a board fetch failure is named in the digest notes and the other boards still scan', () =>
  withScan({}, async (r, scan) => {
    const run = await scan({
      answers: {
        greenhouse: greenhouse([[2001, 'Software Engineering Intern']]),
        lever: new Error('connect ECONNREFUSED'),
        ashby: ashby([['e5f6a7b8-0000-4000-8000-000000000009', 'Backend Engineering Intern']]),
      },
    });
    assert.deepEqual(pendingUrls(r).sort(), [GH(2001), AB('e5f6a7b8-0000-4000-8000-000000000009')].sort());
    const digest = digestText(r);
    const failLine = digest.split('\n').find((l) => /Sample Labs|samplelabs/i.test(l));
    assert.ok(failLine, `the failed board is named in the digest:\n${digest}`);
    assert.deepEqual(agentCalls(run.calls), []);
  }));

// M-001-S6
test('M-001-S6 a board answering an error status and a careers URL with no hourly reader are both named in the digest notes and the scan goes on', () =>
  withScan({}, async (r, scan) => {
    await scan({
      answers: {
        greenhouse: greenhouse([[3001, 'Software Engineering Intern']]),
        lever: new HttpStatus(503),
        ashby: ashby([['e5f6a7b8-0000-4000-8000-000000000031', 'Backend Engineering Intern']]),
      },
    });
    assert.deepEqual(pendingUrls(r).sort(), [GH(3001), AB('e5f6a7b8-0000-4000-8000-000000000031')].sort());
    const digest = digestText(r);
    assert.match(digest, /Sample Labs board failed \(lever board samplelabs answered 503\); the other boards still scanned/);
    assert.match(digest, /1 board\(s\) have no hourly reader \(Example Analytics\); the daily scan still reads them/);
    // Named on the day's first run only, so the hourly digest does not repeat it.
    await scan({ answers: { greenhouse: greenhouse([]), lever: lever([]), ashby: ashby([]) } });
    assert.equal(digestText(r).match(/have no hourly reader/g).length, 1);
  }));

// M-003-S13-osdr
test('M-003-S13-osdr fresh-scan takes the job cards from the read runner\'s page text and adds only new LinkedIn rows with a fresh LinkedIn page digest line and zero agent calls', async () => {
  const { linkedinJobs } = await import('../../scripts/fresh-scan.mjs');
  const page = liPage([
    [4100000001, 'Software Engineering Intern', 'Example Robotics', 'example-robotics'],
    [4100000002, 'Data Engineering Intern', 'Sample Labs', 'sample-labs'],
  ]);
  const jobs = linkedinJobs(page);
  assert.deepEqual(
    jobs.map((j) => ({ url: j.url, company: j.company, title: j.title })),
    [
      { url: LI(4100000001), company: 'Example Robotics', title: 'Software Engineering Intern' },
      { url: LI(4100000002), company: 'Sample Labs', title: 'Data Engineering Intern' },
    ],
  );

  await withScan({ config: GATED }, async (r, scan) => {
    const run = await scan({ page, gated: true });
    const pend = rowsOf(r.read('data/pipeline.md'), 'Pending');
    assert.deepEqual(pend.map((x) => x.url).sort(), [LI(4100000001), LI(4100000002)].sort());
    for (const row of pend) assert.equal(row.notes.get('src'), 'fresh-linkedin');
    assert.match(digestText(r), /fresh LinkedIn page:/);
    const budgetAt = run.calls.findIndex((c) => c.script === 'budget.mjs' && c.args.includes('check') && c.args.includes('linkedin.fresh_search'));
    const readAt = run.calls.findIndex((c) => c.script === 'readPage' && c.id === 'linkedin-fresh');
    assert.ok(budgetAt >= 0, 'budget.mjs check linkedin.fresh_search runs');
    assert.ok(readAt > budgetAt, 'the page is read only after the budget check');
    assert.equal(run.calls.filter((c) => c.script === 'readPage').length, 1, 'one page read');
    assert.deepEqual(agentCalls(run.calls), []);
    assert.deepEqual(nonZeroLedgerRows(r), []);
  });
});

// M-003-S14-osdr
test('M-003-S14-osdr a LinkedIn job card already in data/fresh-seen.tsv or the pipeline is not added again', () =>
  withScan(
    { config: GATED, pipeline: pipelineText({ processed: [line(LI(4200000001), 'Example Robotics', 'Software Engineering Intern', 'Remote', 'src=linkedin')] }) },
    async (r, scan) => {
      await scan({ page: liPage([[4200000002, 'Data Engineering Intern', 'Sample Labs', 'sample-labs']]), gated: true });
      assert.deepEqual(pendingUrls(r), [LI(4200000002)]);
      dropRows(r, [LI(4200000002)]);

      await scan({
        page: liPage([
          [4200000001, 'Software Engineering Intern', 'Example Robotics', 'example-robotics'],
          [4200000002, 'Data Engineering Intern', 'Sample Labs', 'sample-labs'],
          [4200000003, 'Backend Engineering Intern', 'Demo Works', 'demo-works'],
        ]),
        gated: true,
      });
      assert.deepEqual(pendingUrls(r), [LI(4200000003)], 'only the card in neither the seen file nor the pipeline is added');
      assert.equal(anyUrls(r).filter((u) => u === LI(4200000001)).length, 1, 'the pipeline card is not duplicated');
    },
  ));

// Classic search (/jobs/search/?...&skipRedirect=true) card shape from a live read: the title anchor's innerText is the
// visible title, a hidden copy and a "with verification" badge, and the company is a plain span with no /company/ link.
const CLASSIC_PAGE = [
  'software engineer intern in United States',
  '3 results',
  'Data Analyst Intern',
  'Data Analyst Intern with verification',
  'Example Robotics',
  'Austin, TX (On-site)',
  'Viewed',
  'Software Developer',
  'Software Developer',
  'Sample Labs',
  'Boone, NC (On-site)',
  'Easy Apply',
  'ML Intern',
  'ML Intern with verification',
  'https://example.com/not-a-company',
  '',
];

test('fresh-scan linkedinJobs on a classic search read cleans doubled titles and the verification badge and takes the company from the page text', async () => {
  const { linkedinJobs } = await import('../../scripts/fresh-scan.mjs');
  const jobs = linkedinJobs([
    ...CLASSIC_PAGE,
    '[1] Data Analyst Intern Data Analyst Intern with verification -> https://www.linkedin.com/jobs/view/4434210024/?eBP=x',
    '[2] Software Developer Software Developer -> https://www.linkedin.com/jobs/view/4484369864/',
    '[3] ML Intern ML Intern With Verification -> https://www.linkedin.com/jobs/view/4459777883/',
    '[4] Quant Intern -> https://www.linkedin.com/jobs/view/4490435027/',
  ].join('\n'));
  assert.deepEqual(
    jobs.map((j) => ({ url: j.url, title: j.title, company: j.company })),
    [
      { url: LI(4434210024), title: 'Data Analyst Intern', company: 'Example Robotics' },
      { url: LI(4484369864), title: 'Software Developer', company: 'Sample Labs' },
      { url: LI(4459777883), title: 'ML Intern', company: 'unknown' },
      { url: LI(4490435027), title: 'Quant Intern', company: 'unknown' },
    ],
  );
});

test('fresh-scan linkedinJobs keeps a card\'s own /company/ link over the page text, takes a link after the last card only when the page text gives none, and leaves a plain title unchanged', async () => {
  const { linkedinJobs } = await import('../../scripts/fresh-scan.mjs');
  const jobs = linkedinJobs([
    ...CLASSIC_PAGE,
    '[1] Data Analyst Intern -> https://www.linkedin.com/jobs/view/4466964573/',
    '[2] Demo Health -> https://www.linkedin.com/company/demo-health/',
    '[3] Data Data Analyst -> https://www.linkedin.com/jobs/view/4486804846/',
    '[4] Quant Intern -> https://www.linkedin.com/jobs/view/4490435027/',
    '[5] Demo Health -> https://www.linkedin.com/company/demo-health/',
  ].join('\n'));
  assert.deepEqual(
    jobs.map((j) => ({ title: j.title, company: j.company })),
    [
      { title: 'Data Analyst Intern', company: 'Demo Health' },
      { title: 'Data Data Analyst', company: 'unknown' },
      { title: 'Quant Intern', company: 'Demo Health' },
    ],
  );
});

test('fresh-scan linkedinJobs never takes a header line that merely starts with a short card title as that card, so the card keeps its title and company link', async () => {
  const { linkedinJobs } = await import('../../scripts/fresh-scan.mjs');
  const jobs = linkedinJobs(liPage([[4100000003, 'Software engineering intern', 'Example Robotics', 'example-robotics']]));
  assert.deepEqual(
    jobs.map((j) => ({ url: j.url, title: j.title, company: j.company })),
    [{ url: LI(4100000003), title: 'Software engineering intern', company: 'Example Robotics' }],
  );
});

test('fresh-scan linkedinJobs never lets the detail pane\'s company links after the last classic card replace that card\'s page-text company', async () => {
  const { linkedinJobs } = await import('../../scripts/fresh-scan.mjs');
  const jobs = linkedinJobs([
    'Software Engineer (AI/ML) Intern', 'Software Engineer (AI/ML) Intern with verification', 'KLA', 'Milpitas, CA', 'Viewed',
    '2027 Summer Intern - System Safety', '2027 Summer Intern - System Safety with verification', 'General Motors', 'Warren, MI (Hybrid)',
    'Junior Cloud Backend Engineer', 'Junior Cloud Backend Engineer with verification', 'Waites', 'Huntsville, AL (On-site)', '4 benefits',
    'Are these results helpful?', '1', 'KLA', 'Share', 'Software Engineer (AI/ML) Intern ', 'Milpitas, CA · Reposted 17 minutes ago',
    '',
    '[1] Software Engineer (AI/ML) Intern Software Engineer (AI/ML) Intern with verification -> https://www.linkedin.com/jobs/view/4484612532/?eBP=x',
    '[2] 2027 Summer Intern - System Safety 2027 Summer Intern - System Safety with verification -> https://www.linkedin.com/jobs/view/4478704310/',
    '[3] Junior Cloud Backend Engineer Junior Cloud Backend Engineer with verification -> https://www.linkedin.com/jobs/view/4478708577/?eBP=y',
    '[4] KLA logo -> https://www.linkedin.com/company/klacorp/life',
    '[5] KLA -> https://www.linkedin.com/company/klacorp/life',
    '[6] Software Engineer (AI/ML) Intern -> https://www.linkedin.com/jobs/view/4484612532/?alternateChannel=search',
  ].join('\n'));
  assert.deepEqual(
    jobs.map((j) => ({ url: j.url, company: j.company })),
    [
      { url: LI(4484612532), company: 'KLA' },
      { url: LI(4478704310), company: 'General Motors' },
      { url: LI(4478708577), company: 'Waites' },
    ],
  );
  const unplaced = linkedinJobs(['[1] Quant Intern -> https://www.linkedin.com/jobs/view/4478708577/', '[2] KLA logo -> https://www.linkedin.com/company/klacorp/life'].join('\n'));
  assert.deepEqual(unplaced.map((j) => j.company), ['KLA'], 'a link-derived name drops its trailing " logo"');
});

test('fresh-scan linkedinJobs resolves a classic card title cut to 60 characters by linkRefs from the page text, cut inside the first copy or inside the hidden copy', async () => {
  const { linkedinJobs } = await import('../../scripts/fresh-scan.mjs');
  const LONG = 'Machine Learning Engineer Intern (Knowledge Graph) - 2027 Start (PhD)';
  const MID = 'Electric Vehicle Charging Data Analysis Intern';
  const cut = (title) => `${title} ${title} with verification`.slice(0, 60).trim();
  assert.ok(LONG.startsWith(cut(LONG)) && cut(LONG).length < LONG.length, 'the cut falls inside the first copy');
  assert.ok(cut(MID).startsWith(`${MID} `) && cut(MID).length > MID.length, 'the cut falls inside the hidden copy');
  const page = [
    'software engineer intern in United States',
    LONG,
    `${LONG} with verification`,
    'Example Robotics',
    'San Jose, CA',
    MID,
    `${MID} with verification`,
    'Sample Labs',
    'Idaho Falls, ID (On-site)',
    '',
  ];
  const jobs = linkedinJobs([
    ...page,
    `[1] ${cut(LONG)} -> https://www.linkedin.com/jobs/view/4434210024/`,
    `[2] ${cut(MID)} -> https://www.linkedin.com/jobs/view/4466964573/`,
  ].join('\n'));
  assert.deepEqual(
    jobs.map((j) => ({ url: j.url, title: j.title, company: j.company })),
    [
      { url: LI(4434210024), title: LONG, company: 'Example Robotics' },
      { url: LI(4466964573), title: MID, company: 'Sample Labs' },
    ],
  );
});

test('fresh-scan linkedinJobs resolves classic cards in link order, so two cards with one title or one 60-character prefix keep their own title and company and splitNew keeps both', async () => {
  const { linkedinJobs, splitNew } = await import('../../scripts/fresh-scan.mjs');
  const cut = (title) => `${title} ${title} with verification`.slice(0, 60).trim();
  const PHD = 'Machine Learning Engineer Intern (Knowledge Graph) - 2027 Start (PhD)';
  const BSMS = 'Machine Learning Engineer Intern (Knowledge Graph) - 2027 Start (BS/MS)';
  assert.equal(cut(PHD), cut(BSMS), 'the two titles share their first 60 characters');
  const page = [
    'Software Engineer Intern',
    'Software Engineer Intern with verification',
    'Acme Robotics',
    'Austin, TX',
    'Software Engineer Intern',
    'Software Engineer Intern with verification',
    'Beta Labs',
    'Denver, CO',
    PHD,
    `${PHD} with verification`,
    'Example Media',
    'San Jose, CA',
    BSMS,
    `${BSMS} with verification`,
    'Example Media',
    'San Jose, CA',
    '',
  ];
  const jobs = linkedinJobs([
    ...page,
    '[1] Software Engineer Intern Software Engineer Intern with verification -> https://www.linkedin.com/jobs/view/4434210024/',
    '[2] Software Engineer Intern Software Engineer Intern with verification -> https://www.linkedin.com/jobs/view/4459777883/',
    `[3] ${cut(PHD)} -> https://www.linkedin.com/jobs/view/4490435027/`,
    `[4] ${cut(BSMS)} -> https://www.linkedin.com/jobs/view/4466964573/`,
  ].join('\n'));
  assert.deepEqual(
    jobs.map((j) => ({ url: j.url, title: j.title, company: j.company })),
    [
      { url: LI(4434210024), title: 'Software Engineer Intern', company: 'Acme Robotics' },
      { url: LI(4459777883), title: 'Software Engineer Intern', company: 'Beta Labs' },
      { url: LI(4490435027), title: PHD, company: 'Example Media' },
      { url: LI(4466964573), title: BSMS, company: 'Example Media' },
    ],
  );
  const split = splitNew(jobs, { seen: new Set(), pipelineRows: [] });
  assert.deepEqual(split.fresh.map((j) => j.url), [LI(4434210024), LI(4459777883), LI(4490435027), LI(4466964573)]);
  assert.deepEqual(split.repeats, []);
});

test('fresh-scan linkedinJobs never takes a header nav line as the title of a first card whose title starts with it', async () => {
  const { linkedinJobs } = await import('../../scripts/fresh-scan.mjs');
  const nav = ['Skip to main content', 'Search by title, skill, or company', 'Search', 'new feed updates notifications', 'Home', '3', 'My Network', 'Jobs', 'Company', 'All filters', ''];
  const jobs = linkedinJobs([
    ...nav,
    'Home Health Aide Intern',
    'Home Health Aide Intern with verification',
    'CarePlus',
    'Austin, TX',
    'Search Quality Intern',
    'Search Quality Intern',
    'Acme Search',
    'Boston, MA',
    '',
    '[1] Home Health Aide Intern Home Health Aide Intern with verif -> https://www.linkedin.com/jobs/view/4434210024/',
    '[2] Search Quality Intern Search Quality Intern -> https://www.linkedin.com/jobs/view/4459777883/',
  ].join('\n'));
  assert.deepEqual(
    jobs.map((j) => ({ url: j.url, title: j.title, company: j.company })),
    [
      { url: LI(4434210024), title: 'Home Health Aide Intern', company: 'CarePlus' },
      { url: LI(4459777883), title: 'Search Quality Intern', company: 'Acme Search' },
    ],
  );
});

test('fresh-scan linkedinJobs never takes the previous card\'s Remote location as the title of a Remote Sensing Intern card, and splitNew queues two such cards', async () => {
  const { linkedinJobs, splitNew } = await import('../../scripts/fresh-scan.mjs');
  const jobs = linkedinJobs([
    'software engineer intern in United States',
    'Data Intern',
    'Data Intern with verification',
    'Acme',
    'Remote',
    'Easy Apply',
    'Remote Sensing Intern',
    'Remote Sensing Intern with verification',
    'GeoCo',
    'Remote',
    'Easy Apply',
    'Remote Sensing Intern',
    'Remote Sensing Intern with verification',
    'Orbit Labs',
    'Denver, CO',
    '',
    '[1] Data Intern Data Intern with verification -> https://www.linkedin.com/jobs/view/4434210024/',
    '[2] Remote Sensing Intern Remote Sensing Intern with verificati -> https://www.linkedin.com/jobs/view/4459777883/',
    '[3] Remote Sensing Intern Remote Sensing Intern with verificati -> https://www.linkedin.com/jobs/view/4490435027/',
  ].join('\n'));
  assert.deepEqual(
    jobs.map((j) => ({ url: j.url, title: j.title, company: j.company })),
    [
      { url: LI(4434210024), title: 'Data Intern', company: 'Acme' },
      { url: LI(4459777883), title: 'Remote Sensing Intern', company: 'GeoCo' },
      { url: LI(4490435027), title: 'Remote Sensing Intern', company: 'Orbit Labs' },
    ],
  );
  const split = splitNew(jobs, { seen: new Set(), pipelineRows: [] });
  assert.deepEqual(split.fresh.map((j) => j.url), [LI(4434210024), LI(4459777883), LI(4490435027)]);
  assert.deepEqual(split.repeats, []);
});

// Phase 4: the LinkedIn guard reads the fresh page. A checkpoint page adds no postings, logs a linkedin.guard row and
// stops LinkedIn jobs; budget.mjs then refuses the next LinkedIn read until the student clears it.
test('fresh-scan: a checkpoint page on the LinkedIn read stops LinkedIn jobs and adds no postings', async () => {
  const page = 'Security Verification\nWe noticed some unusual activity on your account\n[1] Software Engineering Intern -> https://www.linkedin.com/jobs/view/4100000009/';
  await withScan({ config: GATED }, async (r, scan) => {
    await scan({ page, gated: true });
    assert.deepEqual(pendingUrls(r), []);
    assert.match(r.read('data/action-log.tsv'), /linkedin\.guard\t.*state=checkpoint/);
    assert.match(digestText(r), /checkpoint page; LinkedIn jobs are stopped/);
  });
});

// Review fix 4: a signed-out pause lifts only after a signed-in read, so the hourly run starts the guard's sign-in probe
// while paused (the probe itself checks the acknowledgement and its 30-minute spacing).
test('fresh-scan: while LinkedIn jobs are paused the hourly run starts the sign-in probe', async () => {
  await withScan({ config: `${GATED}outreach:\n  linkedin_risk_ack: "2026-12-07"\n` }, async (r, scan) => {
    r.write('data/action-log.tsv', 'ts\tdate\tsession\taction\ttarget\tcompany\tapproval\tdetail\n2026-11-30T15:00:00.000Z\t2026-11-30\ts\tlinkedin.guard\t\t\t\tstate=logged-out\n');
    const { calls } = await scan({ page: 'Feed\nMy Network Messaging Notifications', gated: true });
    assert.ok(calls.some((c) => c.script === 'linkedin-guard.mjs' && c.args.includes('probe')), calls.map((c) => c.script).join(','));
    assert.match(digestText(r), /sign-in probe: linkedin-guard: probe read ok/);
  });
});
