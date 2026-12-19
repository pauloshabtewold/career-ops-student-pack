// SYNTHETIC FIXTURE: placeholder people, companies and postings only.
// Round 3 outreach and finding fixes: the lane search ANDs the company with the bracketed lanes and the people-search
// ingest learns the LinkedIn company id; the hourly contact search runs up to three times a day; plain recruiters,
// sourcers, "Engineer at X" and Member of Technical Staff get lanes, senior engineers rank after peers, and a manager is a
// hiring manager only when the headline names the posting's team; one clear name-shaped email sample builds an address
// marked "pattern from 1 sample"; a referral ask can name an applied posting that is still open; the LinkedIn job-search
// capture scrolls and counts its cards; the hourly scan honours data/blacklist.md; the GitHub lists are read hourly with a
// conditional GET; and a codex-drafted batch says when its claim check ran on the same agent. No network, no browser.
//
// Run:  node --test tests/scripts/round3-outreach-finding.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { resolvePaths } from '../../lib/paths.mjs';
import { renderBatch } from '../../lib/batch-file.mjs';
import { serializeTsv } from '../../lib/tsv.mjs';
import { finishPeople } from '../../lib/linkedin-read.mjs';
import { CONTACT_ORDER, appliedOpenPostings, contactKind, laneSearch, rankContacts, teamWords } from '../../lib/shared/outreach-plan.mjs';
import { ONE_SAMPLE_NOTE, chooseAddress, singleSamplePattern } from '../../lib/shared/email-address.mjs';
import { JOBS_SCROLL_MAX, LINKEDIN_JOBS_CAPTURE_SCRIPT, parseCapture } from '../../lib/shared/page-capture.mjs';
import { CONTACT_SEARCH_DAY_FILE, CONTACT_SEARCH_RUNS_PER_DAY, contactSearchDue, contactSearchRuns } from '../../scripts/autopilot.mjs';
import { companyIdFor } from '../../scripts/contact-search.mjs';
import { GITHUB_HOURLY_EXPAND_BUDGET_MS, GITHUB_HOURLY_MERGE_TIMEOUT_MS, githubHourly, ingestJobs, linkedinCardsLine, notBlacklisted } from '../../scripts/fresh-scan.mjs';
import { EXPAND_BUDGET_MS } from '../../scripts/merge-post.mjs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SAME_AGENT_CHECK_NOTE, checkFlags, openPostingsByCompany, verifierAgent } from '../../scripts/outreach-drafts.mjs';
import { FOUND_FILE, FOUND_HEADER, outreachDay } from '../../scripts/outreach-day.mjs';
import { outreachState } from '../../scripts/outreach-state.mjs';
import { conditionalValidators, fetchList } from '../../plugins/github-lists/index.mjs';
import { makeRoot, pipelineText } from '../helpers/script-harness.mjs';

const keywordsOf = (url) => new URL(url).searchParams.get('keywords');

test('R3-1 the lane search brackets the lanes and ANDs the quoted company; with a company id it uses the facet', () => {
  assert.equal(keywordsOf(laneSearch('Example Robotics', { school: 'State University' })), '("university recruiter" OR "software engineer" OR "State University") "Example Robotics"');
  assert.equal(keywordsOf(laneSearch('Example Robotics')), '("university recruiter" OR "software engineer") "Example Robotics"');
  const faceted = new URL(laneSearch('Example Robotics', { companyId: '4242' }));
  assert.equal(faceted.searchParams.get('currentCompany'), '["4242"]');
  assert.doesNotMatch(faceted.searchParams.get('keywords'), /Example Robotics/);
});

test('R3-1 finishPeople (the browser-queue ingest) keeps the company id a result page links, so the next search uses the facet', async () => {
  const r = makeRoot({ config: 'outreach:\n  linkedin_risk_ack: "2026-12-07"\n' });
  try {
    const paths = resolvePaths({ root: r.root, dataDir: r.data });
    const url = laneSearch('Example Robotics');
    const output = [`URL: ${url}`, 'TITLE: Search | LinkedIn', 'Riley Sample • 2nd', 'University Recruiter at Example Robotics', 'Links:', '[1] Example Robotics https://www.linkedin.com/company/4242/'].join('\n');
    const res = await finishPeople({ paths, config: {}, output, company: 'Example Robotics', url, now: new Date('2026-12-03T16:00:00Z'), today: '2026-12-03', deps: { guardState: { state: 'ok' } } });
    assert.equal(res.mode, 'run', JSON.stringify(res));
    assert.equal(companyIdFor(r.data, 'Example Robotics'), '4242');
    assert.equal(new URL(laneSearch('Example Robotics', { companyId: companyIdFor(r.data, 'Example Robotics') })).searchParams.get('currentCompany'), '["4242"]');
  } finally {
    r.cleanup();
  }
});

test('R3-1 the hourly contact search runs on every hourly run inside the LinkedIn window, at most CONTACT_SEARCH_RUNS_PER_DAY a local day', () => {
  const r = makeRoot();
  try {
    const local = { date: '2026-12-03', hour: 12, minute: 0 };
    assert.equal(CONTACT_SEARCH_RUNS_PER_DAY, 15, 'every hourly run of the 08:00-22:00 window (round 7: was 3)');
    assert.equal(contactSearchDue({ dataDir: r.data, local }).due, true, 'no run yet');
    writeFileSync(join(r.data, CONTACT_SEARCH_DAY_FILE), '2026-12-03\n');
    assert.equal(contactSearchRuns('2026-12-03\n', '2026-12-03'), 1, 'a bare date from the older file is one run');
    assert.equal(contactSearchDue({ dataDir: r.data, local }).due, true);
    writeFileSync(join(r.data, CONTACT_SEARCH_DAY_FILE), '2026-12-03 2\n');
    assert.equal(contactSearchDue({ dataDir: r.data, local }).due, true);
    writeFileSync(join(r.data, CONTACT_SEARCH_DAY_FILE), '2026-12-03 3\n');
    assert.equal(contactSearchDue({ dataDir: r.data, local }).due, true, 'a fourth run the same day (round 7)');
    writeFileSync(join(r.data, CONTACT_SEARCH_DAY_FILE), '2026-12-03 15\n');
    assert.equal(contactSearchDue({ dataDir: r.data, local }).due, false);
    assert.equal(contactSearchDue({ dataDir: r.data, local: { ...local, date: '2026-12-04' } }).due, true, 'a new day starts over');
  } finally {
    r.cleanup();
  }
});

test('R3-2 plain recruiters, sourcers, talent acquisition, "Engineer at X" and Member of Technical Staff get lanes', () => {
  const kind = (headline, opts = {}) => contactKind({ name: 'Pat Example', company: 'Acme', headline }, opts);
  assert.equal(kind('Recruiter at Acme'), 'recruiter');
  assert.equal(kind('Sourcer at Acme'), 'recruiter');
  assert.equal(kind('Talent Acquisition at Acme'), 'recruiter');
  assert.equal(kind('Executive Recruiter at Acme'), null, 'a recruiter for other hiring stays out');
  assert.equal(kind('Engineer at Acme'), 'early-career-engineer');
  assert.equal(kind('Engineer II @ Acme'), 'early-career-engineer');
  assert.equal(kind('Engineer at Beta Corp'), null, 'another employer');
  assert.equal(kind('Sales Engineer at Acme'), null);
  assert.equal(kind('Member of Technical Staff'), 'early-career-engineer');
  assert.equal(kind('Senior Member of Technical Staff at Acme'), 'senior-engineer');
});

test('R3-2 senior and staff engineers are a fallback lane ranked after early-career peers; architects stay out', () => {
  assert.deepEqual(CONTACT_ORDER.slice(4), ['early-career-engineer', 'senior-engineer', 'hiring-manager']);
  const kind = (headline, extra = {}) => contactKind({ name: 'Pat Example', company: 'Acme', headline, ...extra });
  assert.equal(kind('Senior Software Engineer at Acme'), 'senior-engineer');
  assert.equal(kind('Staff Software Engineer'), 'senior-engineer');
  assert.equal(kind('Software Engineer', { years: 6 }), 'senior-engineer');
  assert.equal(kind('Principal Architect at Acme'), null);
  const ranked = rankContacts([
    { name: 'Sam Senior', company: 'Acme', headline: 'Senior Software Engineer at Acme', degree: 2, mutual: 3 },
    { name: 'Eli Early', company: 'Acme', headline: 'Software Engineer I at Acme', degree: 3, mutual: 0 },
  ]);
  assert.deepEqual(ranked.map((c) => `${c.name}:${c.kind}`), ['Eli Early:early-career-engineer', 'Sam Senior:senior-engineer']);
});

test("R3-2 a manager is a hiring-manager contact only when the headline names the posting's team or function words", () => {
  assert.deepEqual(teamWords('Software Engineer Intern, Payments Platform (Summer 2027)'), ['payments', 'platform']);
  const kind = (headline, postingTitle) => contactKind({ name: 'Pat Lead', company: 'Acme', headline }, { postingTitle });
  assert.equal(kind('Engineering Manager, Payments at Acme', 'Software Engineer, Payments'), 'hiring-manager');
  assert.equal(kind('Engineering Manager, Billing at Acme', 'Software Engineer, Payments'), null);
  assert.equal(kind('Engineering Manager at Acme', 'Software Engineer Intern'), null, 'a generic title names no team');
  assert.equal(kind('Engineering Manager at Acme', ''), null);
  assert.equal(contactKind({ name: 'Pat Lead', company: 'Acme', headline: 'Engineering Manager' }, { postingManager: 'Pat Lead' }), 'hiring-manager', 'a manager the posting names still counts');
});

const sample = (email, first, last, source = 'posting') => ({ email, first, last, source });
const mx = { ok: true, hosts: ['mx.example.com'] };

test('R3-3 one harvested sample with a clear name pattern builds an address; other shapes and other domains do not', () => {
  for (const [email, first, last, pattern] of [['ada.one@acme.example.com', 'Ada', 'One', 'first.last'], ['aone@acme.example.com', 'Ada', 'One', 'flast'], ['adaone@acme.example.com', 'Ada', 'One', 'firstlast'], ['ada_one@acme.example.com', 'Ada', 'One', 'first_last'], ['ada@acme.example.com', 'Ada', 'One', 'first']]) {
    assert.deepEqual(singleSamplePattern([sample(email, first, last)], 'acme.example.com'), { pattern, count: 1 }, email);
  }
  assert.equal(singleSamplePattern([sample('a.one@acme.example.com', 'Ada', 'One')], 'acme.example.com'), null, 'f.last is no clear single-sample shape');
  assert.equal(singleSamplePattern([sample('ada.one@other.example.com', 'Ada', 'One')], 'acme.example.com'), null, 'another domain');
  assert.equal(singleSamplePattern([sample('ada.one@acme.example.com', 'Ada', 'One'), sample('bone@acme.example.com', 'Bo', 'One')], 'acme.example.com'), null, 'two samples disagree');
  const got = chooseAddress({ contact: { first: 'Riley', last: 'Sample' }, domain: 'acme.example.com', samples: [sample('ada.one@acme.example.com', 'Ada', 'One')], mx });
  assert.deepEqual(got, { email: 'riley.sample@acme.example.com', source: 'pattern', pattern: 'first.last', samples: 1 });
  const two = chooseAddress({ contact: { first: 'Riley', last: 'Sample' }, domain: 'acme.example.com', samples: [sample('ada.one@acme.example.com', 'Ada', 'One'), sample('bo.two@acme.example.com', 'Bo', 'Two')], mx });
  assert.equal(two.samples, undefined, 'two agreeing samples carry no single-sample mark');
  assert.equal(chooseAddress({ contact: { first: 'Riley', last: 'Sample' }, domain: 'acme.example.com', samples: [sample('ada.one@acme.example.com', 'Ada', 'One')], mx, watch: 'bounced' }).skip !== undefined, true, 'the bounce watch still applies');
});

const TODAY = '2026-12-03';
const NOW = Date.parse('2026-12-03T14:00:00Z');
const CV = '# Sam Placeholder\n\nState University, B.S. Computer Science, 2027\n\n## Experience\n\n### Example Labs\n**Software Engineering Intern**\nJune 2026 - August 2026\n- Built a Python service that cut report time by 40 percent\n';
const queue = Array.from({ length: 3 }, (_, i) => ({ company: `Co${i + 1} Example`, title: 'Software Engineering Intern', url: `https://boards.greenhouse.io/co${i + 1}/jobs/40${String(i).padStart(5, '0')}` }));
const BODY = 'I am a computer science student at State University, and I am applying for the Software Engineering Intern role. Last summer at Example Labs I built a Python service that cut report time by 40 percent. Could you tell me what the team looks for in interns, and whether there is anything I should prepare before an interview?';
const fakeHeadless = () => async ({ prompt }) => {
  const ids = [...String(prompt).matchAll(/- id (\d+): (?:linkedin|email) /g)].map((m) => m[1]);
  return { text: JSON.stringify({ drafts: ids.map((id) => ({ id, subject: 'Software Engineering Intern question', body: BODY })) }) };
};
function dayRoot({ foundRows, samples = [] }) {
  const r = makeRoot({ config: 'daily_target: 2\noutreach:\n  school: "State University"\n  linkedin_url: "https://www.linkedin.com/in/sam-placeholder"\n' });
  r.write('cv.md', CV);
  writeFileSync(join(r.data, FOUND_FILE), serializeTsv(FOUND_HEADER, foundRows.map((x) => ({ found: TODAY, degree: '2', mutual: '3', email: '', email_source: '', profile_url: '', timezone: '', source: 'linkedin', domain: '', ...x }))));
  if (samples.length) {
    mkdirSync(join(r.data, 'outreach'), { recursive: true });
    writeFileSync(join(r.data, 'outreach', 'email-samples.tsv'), serializeTsv(['date', 'email', 'first', 'last', 'source', 'url'], samples.map((s) => ({ date: TODAY, url: '', ...s }))));
  }
  return { r, paths: { root: r.root, dataDir: r.data, configDir: join(r.root, 'config'), packRoot: '' } };
}

test('R3-3 an email built from one sample is marked "pattern from 1 sample" in the approval batch', async () => {
  const { r, paths } = dayRoot({
    foundRows: [{ company: 'Co1 Example', name: 'Riley Sample', headline: 'University Recruiter at Co1 Example', domain: 'co1.example.com' }],
    samples: [{ email: 'ada.one@co1.example.com', first: 'Ada', last: 'One', source: 'posting' }],
  });
  try {
    const res = await outreachDay({ paths, today: TODAY, deps: { verify: false, queue, headless: fakeHeadless(), nowMs: NOW, email: { resolveMx: async () => [{ exchange: 'mx.example.com', priority: 10 }], env: {} }, lessons: '' }, say: () => {} });
    const mail = res.items.find((it) => it.channel === 'email');
    assert.ok(mail, JSON.stringify(res));
    assert.equal(mail.to, 'riley.sample@co1.example.com');
    assert.match(mail.role, new RegExp(`; ${ONE_SAMPLE_NOTE}\\)$`));
  } finally {
    r.cleanup();
  }
});

const HEAD = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |\n|---|---|---|---|---|---|---|---|---|---|\n';
const trackerRow = (n, date, company, status, notes = '') => `| ${n} | ${date} | ${company} | Software Engineering Intern | 4.2/5 | ${status} | ✅ | \u2014 | ${notes} | https://boards.greenhouse.io/x/jobs/${4000000 + n} |\n`;

test('R3-4 appliedOpenPostings keeps Applied rows under 30 days old with nothing saying the posting closed', () => {
  const rows = [
    { date: '2026-11-20', company: 'Open Co', status: 'Applied', notes: '' },
    { date: '2026-10-01', company: 'Old Co', status: 'Applied', notes: '' },
    { date: '2026-11-25', company: 'Closed Co', status: 'Applied', notes: 'posting closed 2026-11-30' },
    { date: '2026-11-25', company: 'Interview Co', status: 'Interview', notes: '' },
  ];
  assert.deepEqual(appliedOpenPostings(rows, { today: TODAY }).map((r) => r.company), ['Open Co']);
});

test('R3-4 a referral ask fires for an applied company whose posting is still open, naming its job id; not once it closed', async () => {
  const contacts = [{ date: '2026-11-20', company: 'Co13 Example', name: 'Quinn Example', stage: 'accepted' }];
  const at = (date, action) => ({ ts: `${date}T15:00:00Z`, date, session: 's', action, target: 'Quinn Example', company: 'Co13 Example', approval: action === 'linkedin.message' ? 'send all' : '', detail: '' });
  const actions = [at('2026-11-22', 'linkedin.message'), at('2026-11-23', 'linkedin.reply'), at('2026-11-25', 'linkedin.message'), at('2026-11-26', 'linkedin.reply')];
  for (const [notes, want] of [['', 'referral-ask'], ['posting closed 2026-12-01', null]]) {
    const r = makeRoot();
    try {
      r.write('data/pipeline.md', pipelineText());
      writeFileSync(join(r.data, 'contacts.tsv'), serializeTsv(['date', 'company', 'name', 'stage'], contacts));
      writeFileSync(join(r.data, 'action-log.tsv'), serializeTsv(['ts', 'date', 'session', 'action', 'target', 'company', 'approval', 'detail'], actions));
      r.write('data/applications.md', `${HEAD}${trackerRow(13, '2026-11-24', 'Co13 Example', 'Applied', notes)}`);
      const state = await outreachState(r.data, NOW);
      const ask = state.due.find((d) => d.name === 'Quinn Example' && d.action === 'referral-ask');
      if (want) {
        assert.ok(ask, JSON.stringify(state.due));
        assert.deepEqual([...openPostingsByCompany(r.data, NOW).values()].find((p) => p.jobId === '4000013'), { title: 'Software Engineering Intern', jobId: '4000013' }, 'the applied posting is named by its job id');
      } else assert.equal(ask, undefined, JSON.stringify(state.due));
    } finally {
      r.cleanup();
    }
  }
});

test('R3-5 the LinkedIn job-search capture scrolls the list at most four times, stops when no new cards come, and counts them', () => {
  assert.equal(JOBS_SCROLL_MAX, 4);
  assert.match(LINKEDIN_JOBS_CAPTURE_SCRIPT, /^\(\(\) => \{/, 'the script itself returns no Promise, which the JavaScript tool would relay as {}');
  assert.match(LINKEDIN_JOBS_CAPTURE_SCRIPT, /for \(let i = 0; i < 4; i\+\+\)/);
  assert.match(LINKEDIN_JOBS_CAPTURE_SCRIPT, /if \(now <= seen\) break;/);
  assert.doesNotMatch(LINKEDIN_JOBS_CAPTURE_SCRIPT, /\.click\(|\.submit\(|\.focus\(/, 'scrolling reads; it clicks nothing');
  const capture = parseCapture(JSON.stringify({ host: 'www.linkedin.com', path: '/jobs/search/?keywords=intern', secure: true, title: 'Jobs', text: 'x', links: [], cards: 23, scrolls: 3 }));
  assert.equal(capture.cards, 23);
  assert.equal(linkedinCardsLine(capture, 21), 'fresh scan: LinkedIn read 23 job cards after 3 scroll(s), 21 parsed');
  assert.equal(linkedinCardsLine({}, 0), 'fresh scan: LinkedIn read an unknown number of job cards, 0 parsed');
  assert.equal(parseCapture(JSON.stringify({ host: 'www.linkedin.com', path: '/', secure: true, title: '', text: '', links: [], cards: 'many' })).cards, undefined);
});

const BLACKLIST = '| Company | Since | Scope | Reason |\n|---|---|---|---|\n| Blocked Co | 2026-11-01 | company | no |\n| badboards.example | 2026-11-01 | domain | no |\n';

test('R3-6 the hourly scan drops data/blacklist.md companies and domains before Pending, without marking them seen', async () => {
  const jobs = [
    { company: 'Blocked Co', title: 'Software Engineer Intern', url: 'https://job-boards.greenhouse.io/blocked/jobs/1' },
    { company: 'Blocked Co Securities', title: 'Software Engineer Intern', url: 'https://job-boards.greenhouse.io/blockedsec/jobs/2' },
    { company: 'Other Name', title: 'Software Engineer Intern', url: 'https://careers.badboards.example/jobs/3' },
    { company: 'Kept Co', title: 'Software Engineer Intern', url: 'https://job-boards.greenhouse.io/kept/jobs/4' },
  ];
  assert.deepEqual(notBlacklisted(jobs, BLACKLIST).map((j) => j.company), ['Kept Co']);
  assert.equal(notBlacklisted(jobs, '').length, 4);
  const r = makeRoot();
  try {
    r.write('data/pipeline.md', pipelineText());
    r.write('data/blacklist.md', BLACKLIST);
    const res = await ingestJobs({ paths: resolvePaths({ root: r.root, dataDir: r.data }), config: {}, today: TODAY, jobs });
    assert.equal(res.blacklisted, 3);
    assert.doesNotMatch(r.read('data/pipeline.md'), /Blocked Co|badboards/);
  } finally {
    r.cleanup();
  }
});

test('R3-7 a GitHub list read in full today is asked for with If-None-Match and If-Modified-Since, and a 304 parses nothing', async () => {
  assert.equal(conditionalValidators({ last_ingest: '2026-12-02', etag: '"a"' }, TODAY), null, 'the first read of a day is a full one');
  assert.equal(conditionalValidators({ last_ingest: TODAY }, TODAY), null, 'no validator kept');
  const validators = conditionalValidators({ last_ingest: TODAY, etag: '"a"', last_modified: 'Tue, 01 Dec 2026 10:00:00 GMT' }, TODAY);
  assert.deepEqual(validators, { etag: '"a"', last_modified: 'Tue, 01 Dec 2026 10:00:00 GMT' });
  const sent = [];
  const ctx304 = { fetch: async (url, opts) => (sent.push(opts.headers), { status: 304, ok: false, headers: new Map() }) };
  assert.deepEqual(await fetchList(ctx304, 'https://raw.githubusercontent.com/x/y/HEAD/README.md', async () => {}, Infinity, validators), { notModified: true });
  assert.equal(sent[0]['If-None-Match'], '"a"');
  assert.equal(sent[0]['If-Modified-Since'], 'Tue, 01 Dec 2026 10:00:00 GMT');
  const thrower = { fetch: async () => { throw Object.assign(new Error('HTTP 304'), { status: 304 }); } };
  assert.deepEqual(await fetchList(thrower, 'https://raw.githubusercontent.com/x/y/HEAD/README.md', async () => {}, Infinity, validators), { notModified: true }, 'the upstream ctx.fetch throws on a 304');
  const full = { fetch: async (url, opts) => (sent.push(opts.headers), { status: 200, ok: true, headers: new Map([['etag', '"b"'], ['last-modified', 'Wed, 02 Dec 2026 10:00:00 GMT']]), text: async () => 'rows' }) };
  assert.deepEqual(await fetchList(full, 'https://raw.githubusercontent.com/x/y/HEAD/README.md', async () => {}), { text: 'rows', etag: '"b"', lastModified: 'Wed, 02 Dec 2026 10:00:00 GMT' });
  assert.equal(sent.at(-1)['If-None-Match'], undefined, 'no validators, no conditional header');
});

test('R3-7 the hourly scan runs the GitHub lists hook and merge-post once the list registry exists', async () => {
  const r = makeRoot();
  try {
    r.write('data/pipeline.md', pipelineText());
    const paths = resolvePaths({ root: r.root, dataDir: r.data });
    const calls = [];
    const runner = (cmd, args = []) => {
      calls.push(basename(String(args[0])), ...(String(args[0]).endsWith('plugins.mjs') ? [args[1], args[2]] : []));
      return basename(String(args[0])) === 'merge-post.mjs' ? '{"added":2}\n' : '';
    };
    const notes = [];
    assert.deepEqual(await githubHourly({ paths, config: {}, today: TODAY, runner, notes }), { added: 0, failed: 0 }, 'no registry yet');
    assert.deepEqual(calls, []);
    r.write('data/student-github-sources.json', '{"sources":[]}\n');
    const res = await githubHourly({ paths, config: {}, today: TODAY, runner, notes });
    assert.deepEqual(calls, ['plugins.mjs', 'run', 'github-lists', 'merge-post.mjs']);
    assert.equal(res.added, 2);
    assert.match(notes.join('\n'), /GitHub lists \(hourly, conditional GET\): 2 new row\(s\) in Pending/);
  } finally {
    r.cleanup();
  }
});

test('R3-8 the claim check runs on Claude when it is there; a codex-only run marks the batch as a same-agent check', async () => {
  const claudeToo = (n) => (n === 'claude' || n === 'codex' ? `/usr/bin/${n}` : null);
  const codexOnly = (n) => (n === 'codex' ? '/usr/bin/codex' : null);
  assert.equal(verifierAgent('codex', claudeToo), 'claude');
  assert.equal(verifierAgent('codex', codexOnly), 'codex');
  assert.deepEqual(checkFlags('codex', 'claude'), []);
  assert.deepEqual(checkFlags('claude', 'claude'), []);
  assert.deepEqual(checkFlags('codex', 'codex'), [SAME_AGENT_CHECK_NOTE]);
  for (const [resolve, flags] of [[codexOnly, [SAME_AGENT_CHECK_NOTE]], [claudeToo, undefined]]) {
    const { r, paths } = dayRoot({ foundRows: [{ company: 'Co1 Example', name: 'Morgan Mock', headline: 'Software Engineer I' }] });
    try {
      const res = await outreachDay({ paths, today: TODAY, deps: { verify: async () => ({ claims: [] }), agent: 'codex', resolveAgentPath: resolve, queue, headless: fakeHeadless(), nowMs: NOW, email: { resolveMx: async () => [], env: {} }, lessons: '' }, say: () => {} });
      assert.equal(res.ids.length, 1, JSON.stringify(res.items));
      const batch = JSON.parse(readFileSync(join(r.data, 'batches', `${res.ids[0]}.json`), 'utf8'));
      assert.deepEqual(batch.flags, flags);
      // The rendered page shows the same-agent note as a batch note, never as a kept-out item or an undefined line.
      const page = readFileSync(join(r.data, 'batches', `${res.ids[0]}.md`), 'utf8');
      assert.doesNotMatch(page, /undefined/);
      assert.doesNotMatch(page, /Kept out of this batch/);
      if (flags) assert.match(page, new RegExp(`## Notes on this batch\\n\\n- ${SAME_AGENT_CHECK_NOTE.replace(/[()]/g, '\\$&')}`));
      else assert.doesNotMatch(page, /Notes on this batch/);
    } finally {
      r.cleanup();
    }
  }
});

test('R3 fix: a batch page shows note strings under their own heading and kept-out items under theirs', () => {
  const page = renderBatch({ id: '2026-12-15-outreach-1', kind: 'outreach', items: [{ company: 'Co1 Example', role: 'Intern', preview: 'Hi', link: 'mailto:x' }], flags: [SAME_AGENT_CHECK_NOTE, { company: 'Co2 Example', role: 'Intern', fault: 'unbacked claim' }] });
  assert.doesNotMatch(page, /undefined/);
  assert.match(page, /## Notes on this batch\n\n- claim check ran on the same agent/);
  assert.match(page, /## Kept out of this batch\n\n- Co2 Example \| Intern \| unbacked claim/);
  assert.doesNotMatch(page.split('## Kept out of this batch')[1], /claim check ran/);
});

test('R3 fix: the hourly merge-post gets a short-link budget under its kill timeout, and staged GitHub rows still merge', async () => {
  // One request may wait 15 s for its fetch plus the polite gap after the budget runs out, then the 8 s lock and the merge.
  assert.ok(GITHUB_HOURLY_EXPAND_BUDGET_MS < EXPAND_BUDGET_MS);
  assert.ok(GITHUB_HOURLY_MERGE_TIMEOUT_MS >= GITHUB_HOURLY_EXPAND_BUDGET_MS + 15_000 + 8_000 + 30_000, 'room for one request, the lock and the merge');
  const r = makeRoot();
  try {
    r.write('data/pipeline.md', pipelineText());
    r.write('data/student-github-sources.json', '{"sources":[]}\n');
    const paths = resolvePaths({ root: r.root, dataDir: r.data });
    const seen = [];
    const runner = (cmd, args = [], opts = {}) => {
      seen.push({ script: basename(String(args[0])), args: args.slice(1), timeout: opts.timeout });
      return basename(String(args[0])) === 'merge-post.mjs' ? '{"added":1}\n' : '';
    };
    await githubHourly({ paths, config: {}, today: TODAY, runner, notes: [] });
    const merge = seen.find((c) => c.script === 'merge-post.mjs');
    assert.equal(merge.timeout, GITHUB_HOURLY_MERGE_TIMEOUT_MS);
    assert.deepEqual(merge.args.slice(0, 4), ['--today', TODAY, '--expand-budget-ms', String(GITHUB_HOURLY_EXPAND_BUDGET_MS)]);
    // The real merge-post with a spent budget: the short link is left for a later merge (no request) and the GitHub
    // row lands in Pending.
    r.write('data/pipeline.staging.md', ['- [ ] https://job-boards.greenhouse.io/globex/jobs/9001 | Globex | Software Engineering Intern | Remote | note: src=github-lists', '- [ ] https://go.vansh.nyc/abc | Initech | Data Intern | Remote | note: src=github-lists', ''].join('\n'));
    const pack = fileURLToPath(new URL('../../', import.meta.url));
    const run = spawnSync(process.execPath, [join(pack, 'scripts', 'merge-post.mjs'), '--today', TODAY, '--expand-budget-ms', '0', '--root', r.root, '--data-dir', r.data], { encoding: 'utf8', timeout: 30_000 });
    assert.equal(run.status, 0, run.stderr);
    assert.match(r.read('data/pipeline.md'), /job-boards\.greenhouse\.io\/globex\/jobs\/9001/);
    assert.equal(spawnSync(process.execPath, [join(pack, 'scripts', 'merge-post.mjs'), '--today', TODAY, '--expand-budget-ms', '-1', '--root', r.root, '--data-dir', r.data], { encoding: 'utf8' }).status, 2);
  } finally {
    r.cleanup();
  }
});
