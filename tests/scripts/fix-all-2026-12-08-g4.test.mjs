// Fix-all 2026-12-08, group G4 (pack side): job finding and feeds. ISS-15 DIF-014 the alert read cap and step name,
// DIF-013 alert jobs flagged (kept difference), ISS-17 DIF-022 the liveness sweep, ISS-40 settings typos, DIF-002 DIF-005 DIF-006
// DIF-007 DIF-008 the board readers, DIF-017 the Instant alert, DIF-018 the weekly sweep, DIF-020 GitHub list discovery
// and DIF-024 the blacklist by domain. Synthetic boards, mail, rows and people only; every fetch is a stub.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { MAX_BODY_BYTES, parseBoard, readBoard, workdayLocation } from '../../lib/ats-boards.mjs';
import { loadStudentConfig } from '../../lib/config.mjs';
import { resolvePaths } from '../../lib/paths.mjs';
import { parsePipeline, parseRow } from '../../lib/pipeline-md.mjs';
import { GMAIL_ALERT_CAP, GMAIL_CAP } from '../../lib/shared/read-runner-core.mjs';
import { DEFAULT_CAP, alertMail } from '../../scripts/alert-mail.mjs';
import { INSTANT_ALERT_STEPS } from '../../scripts/alert-plan.mjs';
import { SWEEP_FAMILIES, robotsVetted, runSweep, upstreamFamilies } from '../../scripts/ats-sweep.mjs';
import { backfillCaps } from '../../scripts/backfill.mjs';
import { main as discoverMain, searchRepos } from '../../scripts/discover-github-lists.mjs';
import { MULTI_PAGE_CAP, multiPageCap, rowLine } from '../../scripts/fresh-scan.mjs';
import { main as livenessMain, parseLiveness, sweep as livenessSweep } from '../../scripts/liveness-sweep.mjs';
import { lookalikes } from '../../scripts/lookalike.mjs';
import { blacklistDomainMatcher, plan as mergePlan } from '../../scripts/merge-post.mjs';
import { TODAY, jobUrl, line, makeRoot, pipelineText } from '../helpers/script-harness.mjs';

const json = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });

// PD-021: job-alert searches read up to 25 conversations; other Gmail reads keep GMAIL_CAP.
test('ISS-15 DIF-014 alert mail reads at most the shared job-alert Gmail cap and names its step for the ledger', async () => {
  assert.equal(GMAIL_CAP, 10);
  assert.equal(GMAIL_ALERT_CAP, 25);
  assert.equal(DEFAULT_CAP, GMAIL_ALERT_CAP);
  const r = makeRoot();
  try {
    const paths = resolvePaths({ root: r.root, dataDir: r.data });
    const asked = [];
    const read = async (opts) => (asked.push(opts), { ok: true, messages: [], threads: 0 });
    const deps = { config: { chrome_in_schedule: 'yes' }, probe: { result: 'pass', tasks: { gmail: { result: 'pass' } } }, read, say: () => {} };
    await alertMail({ paths, today: '2026-12-08', cap: 50, deps });
    await alertMail({ paths, today: '2026-12-08', deps });
    assert.deepEqual(asked.map((a) => a.cap), [25, 25]);
    assert.ok(asked.every((a) => a.step === 'alert-mail' && !('mode' in a)));
  } finally {
    r.cleanup();
  }
});

// DIF-013, reversed in round 6 (pipeline rating, job alert mail): a job-alert row with no employer posting waits in
// Pending under a needs-url:<key> placeholder with check=employer-url, as in the personal merge; other needs-url rows
// still go to Flagged.
test('DIF-013 (round 6) an alert job with no employer URL or with an aggregator URL waits in Pending for its employer posting; other needs-url rows are flagged', () => {
  const doc = parsePipeline(pipelineText({}));
  const staging = [
    '- [ ] needs-url | Northwind Robotics | Software Engineer, New Grad | Pittsburgh, PA | note: src=linkedin-alert; extid=4100000001; imported=2026-12-08',
    '- [ ] https://www.indeed.com/viewjob?jk=9f8e7d6c5b4a3f2e | Harbor Point Health | QA Engineer | Columbus, OH | note: src=indeed-alert; imported=2026-12-08',
    '- [ ] needs-url | Globex | Data Analyst Intern | Remote | note: src=github:list; imported=2026-12-08',
  ].join('\n');
  const res = mergePlan({ doc, stagingText: staging, applicationsText: '', blacklistText: '', sidecar: { lookup: () => null }, today: '2026-12-08' });
  const pending = doc.blocks.find((b) => b.name === 'Pending').lines.filter((l) => l.startsWith('- ['));
  const flagged = doc.blocks.find((b) => b.name === 'Flagged').lines.filter((l) => l.trim());
  assert.equal(pending.length, 2, pending.join('\n'));
  assert.ok(pending.every((l) => /^- \[ \] needs-url:\S+ \| /.test(l) && /check=employer-url/.test(l)), pending.join('\n'));
  assert.ok(pending.some((l) => l.startsWith('- [ ] needs-url:linkedin-alert-4100000001 | Northwind Robotics')));
  assert.ok(pending.some((l) => /Harbor Point Health/.test(l) && /url=https:\/\/www\.indeed\.com\/viewjob\?jk=9f8e7d6c5b4a3f2e/.test(l)), 'the aggregator page is kept in the note');
  assert.equal(flagged.length, 1, flagged.join('\n'));
  assert.ok(/Globex/.test(flagged[0]) && /flag=needs-url/.test(flagged[0]) && /flagged=2026-12-08/.test(flagged[0]));
  assert.equal(res.stats.flagged, 1);
  // Every waiting row stays readable by the Pending tools: parseRow reads the needs-url:<key> placeholder.
  assert.ok(pending.every((l) => parseRow(l)?.company));
});

test('ISS-17 a reason line naming a status word and a link is not read as a verdict', () => {
  const out = [
    '❌ expired (api) Acme  https://boards.greenhouse.io/acme/jobs/1',
    '   reason: the expired banner links https://boards.greenhouse.io/acme/jobs/2',
    'active Example Robotics https://example.com/jobs/3',
  ].join('\n');
  assert.deepEqual(parseLiveness(out), [
    { status: 'expired', url: 'https://boards.greenhouse.io/acme/jobs/1' },
    { status: 'active', url: 'https://example.com/jobs/3' },
  ]);
});

test('DIF-022 the liveness sweep honours --skip-days, prints one summary line and exits 1 while the pipeline is locked', async () => {
  const r = makeRoot();
  try {
    r.write('data/pipeline.md', pipelineText({ pending: [1, 2].map((n) => line(jobUrl(n), 'Acme', `Intern ${n}`, 'Remote', 'triage=4.0')) }));
    const checked = [];
    const runner = async (argv) => {
      const urls = (await import('node:fs')).readFileSync(argv[argv.indexOf('--file') + 1], 'utf8').split('\n').filter(Boolean);
      checked.push(...urls);
      return { code: 0, stdout: urls.map((u) => `active Acme ${u}`).join('\n') };
    };
    const config = await loadStudentConfig({ root: r.root });
    await livenessSweep({ root: r.root, dataDir: r.data, config, today: TODAY, runner });
    assert.equal(checked.length, 2);
    checked.length = 0;
    await livenessSweep({ root: r.root, dataDir: r.data, config, today: TODAY, skipDays: 7, runner });
    assert.equal(checked.length, 0, 'rows checked today are skipped with --skip-days 7');
    const said = [];
    assert.equal(await livenessMain(['--root', r.root, '--data-dir', r.data, '--today', TODAY, '--skip-days', '0'], { say: (l) => said.push(l), runner }), 0);
    assert.match(said.at(-1), /^liveness sweep: 2 checked, 0 expired moved to Skipped, 0 uncertain left in Pending$/);
    const expiring = async (argv) => {
      const urls = (await import('node:fs')).readFileSync(argv[argv.indexOf('--file') + 1], 'utf8').split('\n').filter(Boolean);
      return { code: 0, stdout: urls.map((u) => `expired Acme ${u}`).join('\n') };
    };
    // A live owner (this process) holds the pipeline lock, so apply-triage times out waiting for it.
    mkdirSync(join(r.data, 'pipeline.md.lock'), { recursive: true });
    writeFileSync(join(r.data, 'pipeline.md.lock', 'owner.json'), JSON.stringify({ pid: process.pid, token: 'held', at: Date.now() }));
    const locked = [];
    const code = await livenessMain(['--root', r.root, '--data-dir', r.data, '--today', TODAY], { say: (l) => locked.push(l), runner: expiring });
    assert.equal(code, 1, locked.join('\n'));
    assert.match(locked.at(-1), /locked by another process; nothing moved/);
  } finally {
    r.cleanup();
  }
});

test("ISS-40 backfill caps refuse a non-positive or non-integer value naming the key, and a text auto_add stops the config load naming the key", async (t) => {
  assert.deepEqual(backfillCaps({ backfill: { first_scan: 50 } }), { first_scan: 50, alert_days: 30 });
  assert.throws(() => backfillCaps({ backfill: { first_scan: 0 } }), /backfill\.first_scan/);
  assert.throws(() => backfillCaps({ backfill: { alert_days: '30' } }), /backfill\.alert_days/);
  for (const value of ['no', 'yes', 'flase']) {
    const r = makeRoot({ config: `presets: []\nats_sweep:\n  auto_add: ${value}\n` });
    t.after(r.cleanup);
    await assert.rejects(loadStudentConfig({ root: r.root }), /ats_sweep\.auto_add: expected true or false/);
  }
});

test('DIF-002 a board answer over 5 MB or a redirect aborts that board with its name and reason', async () => {
  assert.equal(MAX_BODY_BYTES, 5 * 1024 * 1024);
  const big = { ok: true, status: 200, headers: { get: (h) => (h === 'content-length' ? String(6 * 1024 * 1024) : null) }, json: async () => ({ jobs: [] }) };
  await assert.rejects(readBoard({ kind: 'greenhouse', slug: 'acme', company: 'Acme' }, async () => big), /greenhouse board acme: body over the 5 MB cap/);
  const inits = [];
  const moved = async (_u, init) => (inits.push(init), { ok: false, status: 301, headers: { get: () => null } });
  await assert.rejects(readBoard({ kind: 'lever', slug: 'acme', company: 'Acme' }, moved), /lever board acme answered a redirect \(301\); not followed/);
  assert.equal(inits[0].redirect, 'manual', 'redirects are never followed');
  const ok = await readBoard({ kind: 'greenhouse', slug: 'acme', company: 'Acme' }, async () => json({ jobs: [{ title: 'Intern', absolute_url: 'https://boards.greenhouse.io/acme/jobs/1', location: { name: 'Remote' } }] }));
  assert.equal(ok.length, 1, 'a normal answer still reads');
});

test("DIF-005 a Workday 'N Locations' row takes the place from its path and is marked check=location in the row note", () => {
  const j = { title: 'Software Engineer Intern', locationsText: '3 Locations', externalPath: '/job/Austin-TX/Software-Engineer-Intern_R1', postedOn: 'Posted Today' };
  assert.equal(workdayLocation(j), 'Austin TX');
  const [row] = parseBoard('workday', { jobPostings: [j] }, 'Acme', { slug: 'acme.wd1.myworkdayjobs.com/External', today: TODAY });
  assert.equal(row.check, 'location');
  assert.match(rowLine(row, TODAY), /; check=location$/);
  const [plain] = parseBoard('workday', { jobPostings: [{ ...j, locationsText: 'Austin, TX' }] }, 'Acme', { slug: 'acme.wd1.myworkdayjobs.com/External', today: TODAY });
  assert.equal(plain.check, undefined);
});

test('DIF-006 remote postings from SmartRecruiters, Workable and Recruitee are tagged Remote', () => {
  const [sr] = parseBoard('smartrecruiters', { content: [{ id: '1', name: 'Intern', location: { city: 'Austin', country: 'us', remote: true } }] }, 'Acme', { slug: 'acme' });
  const [wk] = parseBoard('workable', { jobs: [{ title: 'Intern', city: 'Austin', country: 'US', telecommuting: true, url: 'https://apply.workable.com/acme/j/1' }] }, 'Acme');
  const [rc] = parseBoard('recruitee', { offers: [{ title: 'Intern', city: 'Austin', country: 'US', remote: true, careers_url: 'https://acme.recruitee.com/o/intern' }] }, 'Acme');
  for (const r of [sr, wk, rc]) assert.match(r.location, /Remote$/, JSON.stringify(r));
  const [onsite] = parseBoard('workable', { jobs: [{ title: 'Intern', city: 'Austin', country: 'US', url: 'https://apply.workable.com/acme/j/2' }] }, 'Acme');
  assert.equal(onsite.location, 'Austin, US');
});

test('DIF-007 deadline fields on every board and the Recruitee created date are read', () => {
  const [gh] = parseBoard('greenhouse', { jobs: [{ title: 'Intern', absolute_url: 'https://boards.greenhouse.io/a/jobs/1' }] }, 'A');
  assert.equal(gh.closes, undefined);
  const [wk] = parseBoard('workable', { jobs: [{ title: 'Intern', url: 'https://apply.workable.com/a/j/1', application_deadline: '2026-12-20' }] }, 'A');
  assert.equal(wk.closes, '2026-12-20');
  const [rc] = parseBoard('recruitee', { offers: [{ title: 'Intern', careers_url: 'https://a.recruitee.com/o/i', created_at: '2026-11-01T10:00:00Z', closes_at: '2026-12-31' }] }, 'A');
  assert.equal(rc.posted, '2026-11-01');
  assert.equal(rc.closes, '2026-12-31');
  const [wd] = parseBoard('workday', { jobPostings: [{ title: 'Intern', locationsText: 'Austin, TX', externalPath: '/job/Austin-TX/Intern_R2', endDate: '2027-01-15' }] }, 'A', { slug: 'a.wd1.myworkdayjobs.com/Ext', today: TODAY });
  assert.equal(wd.closes, '2027-01-15');
});

test('DIF-008 the multi-page board cap is the fresh_multi_page_boards setting, 15 when unset', () => {
  assert.equal(MULTI_PAGE_CAP, 15);
  assert.equal(multiPageCap({}), 15);
  assert.equal(multiPageCap({ fresh_multi_page_boards: 4 }), 4);
  assert.equal(multiPageCap({ fresh_multi_page_boards: -1 }), 15);
});

test('DIF-017 the LinkedIn alert setup says Instant, not Daily', () => {
  const step = INSTANT_ALERT_STEPS.find((s) => /Set alert/.test(s));
  assert.match(step, /choose Instant \(not Daily\)/);
});

test('DIF-018 the sweep takes families from upstream, catches a robots.txt error per board, lists unreachable boards and reads auto_add as a boolean', async () => {
  const r = makeRoot();
  try {
    assert.deepEqual(upstreamFamilies(r.root), [...SWEEP_FAMILIES], 'no upstream copy: the fallback list');
    r.write('scan-ats-full.mjs', "throw new Error('never loaded');\nexport const SOURCES = {\n  greenhouse: {\n    url: 'x',\n  },\n  lever: {},\n  newboard: {\n    nested: { deep: 1 },\n  },\n};\n");
    assert.deepEqual(upstreamFamilies(r.root), ['greenhouse', 'lever', 'newboard'], 'read from the text, never imported');
    const proposals = [{ company: 'Kestrel Data', careers_url: 'https://job-boards.greenhouse.io/kestreldata', matches: 3, audit: { verdict: 'ok' } }];
    const vetted = await robotsVetted(proposals, { check: async () => { throw new Error('socket hang up'); } });
    assert.equal(vetted.proposals.length, 0);
    assert.match(vetted.lines[0], /not added: robots\.txt not read \(socket hang up\)/);
    r.write('portals.yml', 'tracked_companies: []\n');
    const paths = resolvePaths({ root: r.root, dataDir: r.data });
    const sweep = { date: TODAY, companiesScanned: 40, unreachableBoards: 7, postingsKept: 0, offers: [] };
    const runner = async (_cmd, args) => (basename(args[0]) === 'scan-ats-full.mjs' ? { code: 0, stdout: JSON.stringify(sweep), stderr: '' } : { code: 0, stdout: '[]', stderr: '' });
    const said = [];
    await runSweep({ paths, today: TODAY, runner, sources: ['greenhouse'], say: (l) => said.push(l) });
    assert.ok(said.some((l) => /40 boards read \(7 unreachable\)/.test(l)), said.join('\n'));
    assert.match(r.read('data/board-proposals.md'), /7 of the boards read were unreachable/);
  } finally {
    r.cleanup();
  }
});

test('DIF-020 discovery keeps going after a search error, refuses a bad --max-add and runs without a cycle file', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    if (calls === 1) throw new Error('rate limited');
    return json({ items: [{ full_name: 'example-org/list-1', pushed_at: '2026-12-07T00:00:00Z' }] });
  };
  const errors = [];
  const repos = await searchRepos({ fetchImpl, sleep: async () => {}, queries: ['a 2027', 'b 2027'], cutoff: '2026-11-24', onError: (q, m) => errors.push(`${q}: ${m}`) });
  assert.deepEqual(repos.map((x) => x.full_name), ['example-org/list-1']);
  assert.deepEqual(errors, ['a 2027: rate limited']);
  await assert.rejects(discoverMain(['--max-add', '0']), /--max-add expects a positive whole number/);
  const r = makeRoot();
  try {
    r.write('data/student-github-sources.json', JSON.stringify({ version: 1, rules: {}, sources: [] }));
    const res = await discoverMain(['--root', r.root, '--data-dir', r.data, '--today', TODAY, '--json'], { fetch: async () => { throw new Error('no network in tests'); }, sleep: async () => {}, preset: { search_terms: ['software engineer intern'], title_rules: {} } });
    assert.equal(res, 0, 'no cycle file: maintenance runs and the search is skipped');
  } finally {
    r.cleanup();
  }
});

test('DIF-024 look-alike suggestions leave out a company blacklisted by name or by board domain', () => {
  const r = makeRoot();
  try {
    r.write('data/applications.md', '| # | Date | Company | Role | Score | Status |\n|---|---|---|---|---|---|\n| 1 | 2026-12-01 | Liked Co | Software Engineer Intern | 4.5 | Applied |\n');
    const rows = [
      line('https://boards.greenhouse.io/likedco/jobs/1', 'Liked Co', 'Software Engineer Intern robotics python'),
      line('https://jobs.lever.co/shadyco/1', 'Rebrand Inc', 'Software Engineer Intern robotics python'),
      line('https://boards.greenhouse.io/namedco/jobs/2', 'Named Co', 'Software Engineer Intern robotics python'),
    ];
    r.write('data/pipeline.md', pipelineText({ processed: rows }));
    r.write('data/blacklist.md', '| Company | Reason | Scope |\n|---|---|---|\n| Named Co | test | company |\n| jobs.lever.co | test | domain |\n');
    const res = lookalikes({ dataDir: r.data, root: r.root, limit: 10 });
    const names = res.suggestions.map((s) => s.company);
    assert.ok(!names.includes('Named Co') && !names.includes('Rebrand Inc'), JSON.stringify(names));
    const domain = blacklistDomainMatcher('| Company | Reason | Scope |\n|---|---|---|\n| shady.example | x | domain |\n');
    assert.equal(domain('https://careers.shady.example/jobs/1'), true);
    assert.equal(domain('https://notshady.example/jobs/1'), false);
  } finally {
    r.cleanup();
  }
});

test('DIF-019 a backfill progress file older than yesterday is ignored, so a new backfill runs every source again', async (t) => {
  const { BACKFILL_PROGRESS, backfill } = await import('../../scripts/backfill.mjs');
  const { PACK_ROOT } = await import('../helpers/script-harness.mjs');
  const r = makeRoot({ config: 'presets: []\n' });
  t.after(r.cleanup);
  r.write(join('data', BACKFILL_PROGRESS), `${JSON.stringify({ date: '2026-01-01', found: false, sources: { 'github-lists': 'staged' } })}\n`);
  const calls = [];
  const runner = (cmd, args) => (calls.push(basename(args[0])), '');
  const out = [];
  await backfill({ paths: { root: r.root, dataDir: r.data, packRoot: PACK_ROOT }, today: TODAY, deps: { runner, sweep: () => null, out: (l) => out.push(l) } });
  assert.ok(calls.includes('plugins.mjs'), `github-lists ran again: ${calls.join(', ')}`);
  assert.ok(!/resuming/.test(out.join('\n')), out.join('\n'));
});

test('DIF-002 a Lever board is read in pages of 100, so a board too big for one 5 MB answer is still read', async () => {
  const urls = [];
  const posting = (n) => ({ id: `p${n}`, text: `Software Engineer Intern ${n}`, hostedUrl: `https://jobs.lever.co/initrode/p${n}`, categories: { location: 'Remote' }, createdAt: Date.parse('2026-10-20T00:00:00Z') });
  const fetchFn = async (url) => {
    urls.push(String(url));
    const skip = Number(new URL(String(url)).searchParams.get('skip'));
    const n = skip === 0 ? 100 : 30;
    return json(Array.from({ length: n }, (_, i) => posting(skip + i)));
  };
  const jobs = await readBoard({ kind: 'lever', slug: 'initrode', company: 'Initrode' }, fetchFn, { today: TODAY });
  assert.equal(jobs.length, 130);
  assert.deepEqual(urls.map((u) => new URL(u).searchParams.get('skip')), ['0', '100']);
  assert.ok(urls.every((u) => new URL(u).searchParams.get('limit') === '100'));
});
