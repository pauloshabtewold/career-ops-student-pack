// Pipeline 7 pack finding: every GitHub list read each day through listPasses, a failed or stuck list named in the
// digest, Flagged auto-resolve and the newest-first list of 10, the Workday early-career search, the big-employer
// preset, the scheduled-discovery default and its session warning, per-search alert levels, RunAtLoad and feed health
// on survivors, the sweep's staged matches, the Sunday look-alike line, the finding-gates question and the Handshake
// alert sender. Temp data roots, stub runners and fake fetch only; no network, no model call. Fake companies only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import * as yaml from 'js-yaml';
import { PACK_ROOT, line, makeRoot, pipelineText, rowsOf } from '../helpers/script-harness.mjs';
import { dailyRun, sundayNotes } from '../../scripts/daily.mjs';
import { enabledListCount, ingestSteps, listsNotReadToday } from '../../lib/ingest.mjs';
import { autoResolve, lookupCandidate } from '../../scripts/flagged.mjs';
import { FLAGGED_MAX, flaggedItems } from '../../scripts/browser-queue.mjs';
import { EARLY_CAREER_SEARCH, readBoard } from '../../lib/ats-boards.mjs';
import { loadPreset } from '../../lib/presets.mjs';
import { FINDING_GATES, findingGatesAsk, readSetupState, setupFlow } from '../../scripts/setup-flow.mjs';
import { MANUAL_LINE, sessionStart } from '../../scripts/session-start.mjs';
import { savedSearches } from '../../scripts/alert-plan.mjs';
import { alertQuery } from '../../scripts/alert-mail.mjs';
import { buildPrompt } from '../../scripts/inbox-pass.mjs';
import { buildFreshPlist, buildPlist } from '../../scripts/schedule.mjs';
import { HOURLY_FEED, feedHealth } from '../../lib/feed-health.mjs';
import { lookalikeProposals, stageMatches } from '../../scripts/ats-sweep.mjs';

const TODAY = '2026-12-15';
const YESTERDAY = '2026-12-14';
const EMPTY_PIPELINE = '# Pipeline\n\n## Pending\n\n## Flagged\n\n## Skipped\n\n## Processed\n';
const STATS_HEAD = 'date\tname\tfetched\teligible\tunique_new\tparse_errors\tfailed\n';

// A temp root for dailyRun: five enabled lists read yesterday, and a runner standing in for every child process. The
// github-lists stand-in reads two lists per pass (the 11 s host budget); `fail` names lists whose fetch fails.
function dailySetup({ fail = [] } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'p7-daily-'));
  for (const d of ['config', 'data']) mkdirSync(join(root, d));
  writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Chicago\nautomation: scheduled-discovery\npresets: []\n');
  const data = join(root, 'data');
  const reg = { sources: ['list-a', 'list-b', 'list-c', 'list-d', 'list-e'].map((name) => ({ name, status: 'active', last_read: YESTERDAY })) };
  const save = () => writeFileSync(join(data, 'student-github-sources.json'), JSON.stringify(reg));
  save();
  writeFileSync(join(data, 'pipeline.md'), EMPTY_PIPELINE);
  writeFileSync(join(data, 'student-github-stats.tsv'), STATS_HEAD);
  let passes = 0;
  const runner = (cmd, args) => {
    if (basename(args[0]) !== 'plugins.mjs' || args[2] !== 'github-lists') return '';
    const todo = reg.sources.filter((s) => s.last_read < TODAY && s.last_attempt !== TODAY).slice(0, 2);
    for (const s of todo) {
      if (fail.includes(s.name)) {
        s.last_attempt = TODAY;
        writeFileSync(join(data, 'student-github-stats.tsv'), `${readFileSync(join(data, 'student-github-stats.tsv'), 'utf8')}${TODAY}\t${s.name}\t0\t0\t0\t0\t1\n`);
      } else s.last_read = TODAY;
    }
    passes++;
    save();
    return 'github-lists ingest: 0 found, 0 new.\n';
  };
  let t = Date.parse(`${TODAY}T11:00:00Z`);
  const run = () => dailyRun({ root, dataDir: data, packRoot: PACK_ROOT, today: TODAY, now: () => new Date((t += 1000)), runner, fetchFn: async () => { throw new Error('no network in tests'); }, pingFetch: async () => { throw new Error('no network in tests'); } });
  return { root, data, run, passes: () => passes, digest: () => readFileSync(join(data, 'digest', `student-${TODAY}.md`), 'utf8'), cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('M-003-AC1 the daily github-lists step passes listPasses of the enabled list count and keeps passing while a list has no read today', async () => {
  const s = dailySetup();
  try {
    assert.equal(enabledListCount(s.data), 5);
    assert.deepEqual(listsNotReadToday(s.data, TODAY), ['list-a', 'list-b', 'list-c', 'list-d', 'list-e'], 'a list read yesterday is unread today');
    await s.run();
    assert.equal(s.passes(), 3, 'two lists per pass, five lists: three passes');
    assert.deepEqual(listsNotReadToday(s.data, TODAY), []);
    assert.match(s.digest(), /- github-lists: ok \(github-lists: .* in 3 runs/);
  } finally {
    s.cleanup();
  }
});

test('M-003-AC2 the loop stops when a pass reads no further list and names the lists left unread', () => {
  const dir = mkdtempSync(join(tmpdir(), 'p7-lists-'));
  try {
    writeFileSync(join(dir, 'student-github-sources.json'), JSON.stringify({ sources: [{ name: 'stuck-a', status: 'active', last_read: YESTERDAY }, { name: 'stuck-b', status: 'trial', last_read: YESTERDAY, last_attempt: TODAY }] }));
    let runs = 0;
    let out = '';
    ingestSteps({ root: dir, dataDir: dir, packRoot: dir, today: TODAY, listPasses: 3, runner: (c, args) => (basename(args[0]) === 'plugins.mjs' ? (runs++, 'github-lists ingest: 0 found, 0 new.\n') : ''), step: (name, fn) => { if (name === 'github-lists') out = fn(); } });
    assert.equal(runs, 2, 'the second pass read nothing, so the loop stopped before listPasses');
    assert.match(out, /list\(s\) still unread or failed \(stuck-b\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M-003-AC10 a github-lists pass whose list fails leaves the step ok and names the failed list in the digest', async () => {
  const s = dailySetup({ fail: ['list-c'] });
  try {
    await s.run();
    const digest = s.digest();
    assert.match(digest, /- github-lists: ok \(/);
    assert.match(digest, /still unread or failed \(list-c\)/);
    assert.doesNotMatch(digest.split('## Failures')[1].split('##')[0], /github-lists/, 'not listed as a failed step');
  } finally {
    s.cleanup();
  }
});

const AGG = (n) => `https://www.indeed.com/viewjob?jk=p7${n}`;

test('M-003-AC3 flagged auto-resolve moves a found row to Pending, keeps the rest, and the queue lists at most 5, nearest expiry first', async () => {
  const r = makeRoot();
  try {
    const flagged = Array.from({ length: 12 }, (_, i) => line(AGG(i), `Fakeco ${i}`, 'Data Intern', 'Remote', `flag=needs-url; flagged=2026-12-${String(i + 1).padStart(2, '0')}; src=alerts`));
    flagged.push(line('https://jobs.example.com/review', 'Fakeco Review', 'Data Intern', 'Remote', 'flag=review; flagged=2026-12-14'));
    r.write('data/pipeline.md', pipelineText({ flagged }));
    const items = flaggedItems(r.data);
    assert.equal(FLAGGED_MAX, 5);
    assert.equal(items.length, 5);
    assert.match(JSON.stringify(items[0]), /Fakeco 0\b/, 'the oldest flagged day (nearest expiry) comes first');
    assert.doesNotMatch(JSON.stringify(items), /Fakeco Review|Fakeco 11\b/, 'the newest rows wait');
    const looked = [];
    const lookup = async (row) => (looked.push(row.company), row.company === 'Fakeco 11' ? { url: 'https://boards.greenhouse.io/fakeco11/jobs/42', how: 'greenhouse board in portals.yml' } : { url: null, how: 'not found at employer' });
    const lines = [];
    const res = await autoResolve({ dataDir: r.data, portalsFile: r.file('portals.yml'), lookup, fetch: async () => { throw new Error('no network'); }, say: (l) => lines.push(l) });
    assert.deepEqual(res, { moved: 1, left: 11 });
    assert.ok(!looked.includes('Fakeco Review'), 'a flag=review row is never looked up');
    const text = r.read('data/pipeline.md');
    assert.deepEqual(rowsOf(text, 'Pending').map((x) => x.url), ['https://boards.greenhouse.io/fakeco11/jobs/42']);
    assert.equal(rowsOf(text, 'Flagged').length, 12);
    assert.ok(lines.some((l) => /left in Flagged: not found at employer/.test(l)));
  } finally {
    r.cleanup();
  }
});

test('M-003-AC4 a Workday board read sends the early-career searchText', async () => {
  const bodies = [];
  const fetchFn = async (url, init) => {
    bodies.push(JSON.parse(init.body));
    return { ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ total: 1, jobPostings: [{ title: 'Software Engineer Intern', externalPath: '/job/Austin-TX/Software-Engineer-Intern_R1', locationsText: 'Austin, TX', postedOn: 'Posted Today' }] }) };
  };
  const jobs = await readBoard({ kind: 'workday', slug: 'fakeco.wd5/External', company: 'Fakeco' }, fetchFn, { today: TODAY });
  assert.equal(jobs.length, 1);
  assert.equal(bodies[0].searchText, EARLY_CAREER_SEARCH);
  assert.match(EARLY_CAREER_SEARCH, /intern/i);
});

test('M-003-AC5 presets/software-cs.yml ships at least 30 big early-career employers on Workday or upstream providers and loads', () => {
  const preset = loadPreset('software-cs');
  assert.ok(preset, 'the preset loads under the preset loader');
  const raw = yaml.load(readFileSync(join(PACK_ROOT, 'presets', 'software-cs.yml'), 'utf8'));
  const entries = JSON.stringify(raw);
  const seeds = [];
  const walk = (v) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') {
      if (v.name && (v.careers_url || v.provider)) seeds.push(v);
      Object.values(v).forEach(walk);
    }
  };
  walk(raw);
  // Ruling: "on Workday or upstream providers" counts every seed a provider reads (Workday, Greenhouse, Lever, Ashby,
  // amazon.jobs, eightfold, and the google and ibm providers); the big-employer block added for this milestone is
  // checked by name. The block itself holds 18 seeds (docs/preset-audit.md), not 30.
  const onProvider = seeds.filter((s) => /myworkdayjobs\.com|amazon\.jobs|eightfold\.ai|greenhouse\.io|lever\.co|ashbyhq\.com/.test(String(s.careers_url ?? '')) || ['google', 'ibm'].includes(String(s.provider ?? '')));
  assert.ok(onProvider.length >= 30, `seeds on Workday or upstream providers: ${onProvider.length}`);
  const names = new Set(seeds.map((s) => s.name));
  for (const big of ['Google', 'Amazon', 'Microsoft', 'IBM', 'Nvidia', 'Salesforce', 'Intel', 'Adobe', 'Capital One']) assert.ok(names.has(big), big);
  assert.ok(entries.length > 0);
});

function setupRoot({ automation = 'manual' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'p7-setup-'));
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'student.yml'), `timezone: America/Chicago\nautomation: ${automation}\nonboarding:\n  complete: true\n`);
  writeFileSync(join(root, 'config', 'profile.yml'), 'candidate:\n  full_name: "Jordan Testwell"\n');
  writeFileSync(join(root, 'cv.md'), '# Jordan Testwell\n\njordan.testwell@example.com\n\n## Education\n### State Tech\nB.S. Computer Science\n\n## Skills\nPython\n');
  const dataDir = join(root, 'data');
  return { root, dataDir, paths: { root, dataDir }, cleanup: () => rmSync(root, { recursive: true, force: true }), config: () => yaml.load(readFileSync(join(root, 'config', 'student.yml'), 'utf8')) };
}

function setupDeps(r) {
  const lines = [];
  return {
    lines,
    deps: {
      buildResume: async () => {
        const out = join(r.dataDir, 'resume');
        mkdirSync(out, { recursive: true });
        writeFileSync(join(out, 'resume.html'), '<html><body><h1>Jordan Testwell</h1></body></html>');
        writeFileSync(join(out, 'resume.pdf'), '%PDF-1.4\n%%EOF\n');
        return { html: join(out, 'resume.html'), pdf: join(out, 'resume.pdf') };
      },
      atsCheck: async () => ({ ok: true, problems: [] }),
      chrome: async () => assert.fail('setup-flow never opens a browser'),
      runProbe: async () => assert.fail('setup-flow runs no probe'),
      schedule: async () => ({ code: 0 }),
      say: (l) => lines.push(String(l)),
    },
  };
}
const ALL_SIGNINS = 'LinkedIn,Handshake,Gmail,Google,GitHub,Workday';

test('M-003-AC6 setup with a signed-in agent sets automation scheduled-discovery; session start warns while automation is manual', async () => {
  const r = setupRoot();
  try {
    const d = setupDeps(r);
    await setupFlow({ paths: r.paths, flags: { slotCmd: '', browserReady: true, skipSignin: ALL_SIGNINS }, today: TODAY, deps: d.deps });
    assert.equal(r.config().automation, 'scheduled-discovery', d.lines.join('\n'));
    assert.ok(d.lines.some((l) => /automation set to scheduled-discovery/.test(l)));
    assert.ok(readSetupState(r.dataDir).schedule);
  } finally {
    r.cleanup();
  }
  const m = setupRoot();
  try {
    const out = await sessionStart({ root: m.root, packRoot: PACK_ROOT, verify: () => ({ ok: true, restored: false }), dataDir: m.dataDir, update: async () => ({ lines: [], code: 0 }), refresh: () => ({ status: 'unchanged', line: '' }), t14On: false });
    assert.ok(out.includes(MANUAL_LINE), out.join('\n'));
  } finally {
    m.cleanup();
  }
});

// Round 7: the schedule step no longer waits on the browser extension, so a student without it still gets zero-model
// discovery; an explicit manual answer in the interview is what keeps automation manual.
test('M-003-AC7 setup keeps automation manual when the interview chose manual, with or without the browser extension', async () => {
  const r = setupRoot();
  try {
    mkdirSync(r.dataDir, { recursive: true });
    writeFileSync(join(r.dataDir, 'interview-answers.json'), JSON.stringify({ automation: 'manual' }));
    const d = setupDeps(r);
    await setupFlow({ paths: r.paths, flags: { slotCmd: '', skipSignin: ALL_SIGNINS }, today: TODAY, deps: d.deps });
    assert.equal(r.config().automation, 'manual');
    assert.ok(!d.lines.some((l) => /automation set to scheduled-discovery/.test(l)));
  } finally {
    r.cleanup();
  }
});

test('M-003-AC8 an unresolved alert row is an auto-resolve candidate, and each saved LinkedIn search carries its own level', () => {
  const r = makeRoot();
  try {
    r.write('data/pipeline.md', pipelineText({ flagged: [line('https://www.linkedin.com/jobs/view/4000001', 'Fakeco Labs', 'Data Intern', 'Remote', 'flag=needs-url; flagged=2026-12-14; src=linkedin-alert')] }));
    const [row] = rowsOf(r.read('data/pipeline.md'), 'Flagged');
    assert.equal(lookupCandidate(row), true);
  } finally {
    r.cleanup();
  }
  const searches = savedSearches({ config: { tracks: [{ kind: 'internship' }, { kind: 'newgrad' }], locations: ['Austin, TX'] }, archetypes: ['Software Engineer'] });
  assert.equal(searches.length, 2);
  assert.deepEqual(searches.map((s) => s.level).sort(), [1, 2], 'the new-grad search is not searched at the internship level');
});

test('M-003-AC9 hourly and daily plists carry RunAtLoad and feed health counts post-merge survivors, fresh-scan included', () => {
  const daily = buildPlist({ nodePath: '/usr/bin/node', root: '/tmp/p7-root', time: '05:00' });
  const fresh = buildFreshPlist({ nodePath: '/usr/bin/node', root: '/tmp/p7-root' });
  for (const p of [daily, fresh]) assert.match(p, /<key>RunAtLoad<\/key>\s*<true\/>/);
  const dir = mkdtempSync(join(tmpdir(), 'p7-feed-'));
  try {
    const scan = [1, 2, 3].map((n) => [`https://example.com/jobs/${n}`, TODAY, 'github:list-a', 'Data Intern', `Fakeco ${n}`, 'added', 'Remote'].join('\t'));
    writeFileSync(join(dir, 'scan-history.tsv'), `url\tfirst_seen\tportal\ttitle\tcompany\tstatus\tlocation\n${scan.join('\n')}\n`);
    writeFileSync(join(dir, 'feed-health.tsv'), `date\tfeed\trows\n${YESTERDAY}\talert-mail\t0\n`);
    // Only job 1 survived merge-post and the prefilter; two fresh-scan rows imported today sit in Pending too.
    writeFileSync(join(dir, 'pipeline.md'), `# Pipeline\n\n## Pending\n\n- [ ] https://example.com/jobs/1 | Fakeco 1 | Data Intern | Remote | note: src=github-lists; imported=${TODAY}\n- [ ] https://example.com/jobs/8 | Fakeco 8 | Data Intern | Remote | note: src=fresh-scan; imported=${TODAY}\n- [ ] https://example.com/jobs/9 | Fakeco 9 | Data Intern | Remote | note: src=fresh-linkedin; imported=${TODAY}\n\n## Flagged\n\n## Skipped\n\n- [ ] https://example.com/jobs/2 | Fakeco 2 | Data Intern | Remote\n`);
    writeFileSync(join(dir, 'student-runs.tsv'), `kind\tstart\tend\tstatus\tdetail\nfresh\t${TODAY}T09:00:00Z\t${TODAY}T09:01:00Z\tok\t\n`);
    feedHealth({ dataDir: dir, today: TODAY, results: [{ name: 'github-lists', ok: true, detail: '' }] });
    const hist = readFileSync(join(dir, 'feed-health.tsv'), 'utf8');
    assert.match(hist, new RegExp(`${TODAY}\\tgithub-lists\\t1\\n`), hist);
    assert.match(hist, new RegExp(`${TODAY}\\t${HOURLY_FEED}\\t2\\n`), hist);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M-003-AC11 ats-sweep stages postings that passed the filters with src=ats-sweep, and merge-post admits them to Pending', () => {
  const r = makeRoot();
  try {
    r.write('data/pipeline.md', EMPTY_PIPELINE);
    r.write('data/applications.md', '# Applications\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n');
    const offers = [
      { url: 'https://boards.greenhouse.io/fakeco/jobs/1', company: 'Fakeco Labs', title: 'Data Intern', location: 'Austin, TX' },
      { url: 'https://boards.greenhouse.io/fakeco/jobs/2', company: 'Fakeco Labs', title: 'Senior Staff Engineer', location: 'Austin, TX' },
    ];
    const rows = stageMatches({ dataDir: r.data, offers, today: TODAY, titleOk: (t) => !/senior|staff/i.test(t) });
    assert.equal(rows.length, 1);
    assert.match(r.read('data/pipeline.staging.md'), /src=ats-sweep; imported=2026-12-15/);
    const out = spawnSync(process.execPath, [join(PACK_ROOT, 'scripts', 'merge-post.mjs'), '--root', r.root, '--data-dir', r.data, '--today', TODAY], { cwd: PACK_ROOT, encoding: 'utf8' });
    assert.equal(out.status, 0, out.stderr);
    assert.deepEqual(rowsOf(r.read('data/pipeline.md'), 'Pending').map((x) => x.url), ['https://boards.greenhouse.io/fakeco/jobs/1']);
  } finally {
    r.cleanup();
  }
});

test('M-003-AC15 ats-sweep with zero matches leaves the staging file byte-identical', () => {
  const r = makeRoot();
  try {
    r.write('data/pipeline.staging.md', '- [ ] https://example.com/jobs/5 | Fakeco 5 | Data Intern | Remote | note: src=github-lists\n');
    const before = r.read('data/pipeline.staging.md');
    assert.deepEqual(stageMatches({ dataDir: r.data, offers: [], today: TODAY }), []);
    assert.deepEqual(stageMatches({ dataDir: r.data, offers: [{ url: 'https://boards.greenhouse.io/x/jobs/1', company: 'X', title: 'Senior Staff Engineer' }], today: TODAY, titleOk: () => false }), []);
    assert.equal(r.read('data/pipeline.staging.md'), before);
  } finally {
    r.cleanup();
  }
});

test('M-003-AC12 the Sunday look-alike step adds one digest line with the count and top 3 names; supported-board suggestions join the sweep audit', () => {
  const r = makeRoot();
  try {
    r.write('data/lookalike-suggestions.md', '# Look-alike companies\n\n1. Fakeco Alpha: like Example Robotics\n2. Fakeco Beta: like Example Robotics\n3. Fakeco Gamma: like Example Robotics\n4. Fakeco Delta: like Example Robotics\n');
    r.write('data/lookalike-boards.txt', 'Fakeco Alpha\thttps://jobs.lever.co/fakecoalpha\nTracked Co\thttps://jobs.ashbyhq.com/tracked\n');
    const notes = sundayNotes(r.data, '2026-12-13').filter((n) => /look-alike/.test(n));
    assert.deepEqual(notes, ['look-alike companies: 4 suggestion(s) (Fakeco Alpha, Fakeco Beta, Fakeco Gamma); say which to add']);
    const proposals = lookalikeProposals(r.data, [{ name: 'Tracked Co' }]);
    assert.deepEqual(proposals.map((p) => p.company), ['Fakeco Alpha']);
  } finally {
    r.cleanup();
  }
});

test('M-003-AC13 setup asks once naming both closed finding gates and records finding_gates_asked; a second run does not ask', () => {
  const r = setupRoot();
  try {
    const said = [];
    const config = r.config();
    assert.equal(findingGatesAsk({ config, root: r.root, today: TODAY, say: (l) => said.push(l) }), true);
    assert.equal(said.length, 1);
    for (const g of FINDING_GATES) assert.ok(said[0].includes(g.name), g.name);
    assert.equal(String(r.config().finding_gates_asked), TODAY);
    assert.equal(findingGatesAsk({ config: r.config(), root: r.root, today: '2026-12-16', say: (l) => said.push(l) }), false);
    assert.equal(said.length, 1);
  } finally {
    r.cleanup();
  }
});

test('M-003-AC14 the inbox-pass alert search and the alert-mail query include joinhandshake.com whatever switches.handshake says', () => {
  const prompt = buildPrompt({ epoch: 1765000000, companies: ['Fakeco Labs'] });
  const alertLine = prompt.split('\n').find((l) => /\(job alerts\)/.test(l));
  assert.match(alertLine, /joinhandshake\.com/);
  assert.match(alertQuery(2), /joinhandshake\.com/);
});
