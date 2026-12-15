// SYNTHETIC FIXTURE: placeholder people, companies and postings only.
// Round 4 outreach and finding fixes: a company with a learned LinkedIn id is searched again once no saved person there
// can be reached; result names keep their person when they carry credentials or pronouns; the alumni lane has its own
// school search whose people are saved with the school (and `add --school`); "Early Careers" is a university recruiter;
// an intro email may go to a technical recruiter; the style tournament decides early on a large gap and the digest line
// carries referrals; a daily line asks for the accept read; the liveness sweep runs on a 7-day marker; the digest ranks
// the untriaged rows with no model while triage is off; a LinkedIn page that came back all new is followed by its next
// page; the software-cs preset reads Microsoft and Amazon through their providers; and a Flagged row gets a relaxed
// lookup before it expires. No network, no browser, no model.
//
// Run:  node --test tests/scripts/round4-outreach-finding.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as yaml from 'js-yaml';
import { PACK_ROOT, line, makeRoot, pipelineText, rowsOf } from '../helpers/script-harness.mjs';
import { ALUMNI_PAGE, READS_FILE, alumniDueCompanies, cleanName, dueCompanies, main as contactMain, parsePeople } from '../../scripts/contact-search.mjs';
import { FOUND_FILE, FOUND_HEADER, planDay } from '../../scripts/outreach-day.mjs';
import { draftPrompt } from '../../lib/shared/outreach-text.mjs';
import { alumniSearch, contactKind, earlyGap, laneSearch, styleTournament } from '../../lib/shared/outreach-plan.mjs';
import { OVERFLOW_MAX_AGE_MS, nextPageUrl, overflowPick, pageOverflowed } from '../../lib/shared/search-rotation.mjs';
import { ACCEPT_CHECK_DAYS, acceptCheckLine, staleInvites } from '../../lib/outreach-state.mjs';
import { summaryLines } from '../../lib/digest.mjs';
import { LIVENESS_MARK, sweepDue } from '../../lib/ingest.mjs';
import { plannedSteps } from '../../scripts/daily.mjs';
import { lookAtLines } from '../../scripts/rank-queue.mjs';
import { EXPIRE_DAYS, autoResolve, lastChance, relaxTitle } from '../../scripts/flagged.mjs';
import { parsePipeline, sectionRows } from '../../lib/pipeline-md.mjs';
import { serializeTsv } from '../../lib/tsv.mjs';
import { validatePreset } from '../../lib/presets.mjs';

const TODAY = '2026-12-03';
const NOW = Date.parse('2026-12-03T16:00:00Z');
const DAY = 86400000;
const PASS = { result: 'pass' };
const OPEN = 'chrome_in_schedule: "yes"\noutreach:\n  linkedin_risk_ack: "2026-12-07"\n  school: "State University"\n';
const keywordsOf = (url) => new URL(url).searchParams.get('keywords');

test('R4-1 a company with a learned id and no reachable saved person is due again; without an id it stays known', () => {
  const queue = ['Alpha Co', 'Beta Co', 'Gamma Co'].map((company) => ({ company }));
  const found = [
    { company: 'Alpha Co', name: 'Pat Example', headline: 'Product Designer at Alpha Co' },
    { company: 'Beta Co', name: 'Riley Sample', headline: 'University Recruiter at Beta Co' },
    { company: 'Gamma Co', name: 'Jordan Fixture', headline: 'Software Engineer at Gamma Co' },
  ];
  const ids = new Set(['alpha co', 'beta co', 'gamma co']);
  // Alpha: nobody in a lane. Beta: a recruiter, reachable. Gamma: an engineer who declined.
  const due = dueCompanies({ queue, found, nowMs: NOW, companyIds: ids, closed: new Set(['jordan fixture|gamma co']) });
  assert.deepEqual(due, ['Alpha Co', 'Gamma Co']);
  assert.deepEqual(dueCompanies({ queue, found, nowMs: NOW, closed: new Set(['jordan fixture|gamma co']) }), [], 'no id: no faceted re-search');
  const recent = [{ action: 'linkedin.contact_search', company: 'Alpha Co', ts: '2026-12-01T12:00:00Z' }];
  assert.deepEqual(dueCompanies({ queue, found, actionRows: recent, nowMs: NOW, companyIds: ids, closed: new Set(['jordan fixture|gamma co']) }), ['Gamma Co'], 'a search in the last week waits');
});

test('R4-1 the due run searches a used-up company again under the company facet', async () => {
  const r = makeRoot({ config: OPEN });
  try {
    writeFileSync(join(r.data, 'linkedin-company-ids.json'), JSON.stringify({ 'alpha co': '4242' }));
    writeFileSync(join(r.data, FOUND_FILE), serializeTsv(FOUND_HEADER, [{ found: '2026-11-20', company: 'Alpha Co', name: 'Pat Example', headline: 'Product Designer at Alpha Co' }]));
    const urls = [];
    const readPage = async ({ url }) => (urls.push(url), { ok: true, output: ['Riley Sample • 2nd', 'Software Engineer | Python'].join('\n') });
    const out = [];
    const code = await contactMain(['due', '--root', r.root, '--data-dir', r.data, '--today', TODAY], { say: (l) => out.push(l), nowFn: () => new Date(NOW), probe: PASS, readPage, queue: [{ company: 'Alpha Co' }] });
    assert.equal(code, 0, out.join('\n'));
    assert.equal(new URL(urls[0]).searchParams.get('currentCompany'), '["4242"]');
    assert.match(r.read(`data/${FOUND_FILE}`), /Riley Sample/, 'a faceted page keeps a headline that names no employer');
  } finally {
    r.cleanup();
  }
});

test('R4-1 a result name keeps its person when it carries credentials or pronouns', () => {
  assert.equal(cleanName('Jane Doe, PhD'), 'Jane Doe');
  assert.equal(cleanName('Jane Doe (she/her)'), 'Jane Doe');
  assert.equal(cleanName('Sam Q. Example MBA, PMP (they/them)'), 'Sam Q. Example');
  assert.equal(cleanName('Alex Placeholder PhD'), 'Alex Placeholder');
  const people = parsePeople(['Jane Doe, PhD (she/her) • 2nd', 'University Recruiter at Acme', 'Lee Sample MBA 3rd+', 'Software Engineer at Acme'].join('\n'), 'Acme');
  assert.deepEqual(people.map((p) => p.name), ['Jane Doe', 'Lee Sample']);
});

test('R4-2 the alumni lane: its own school search, its people saved with the school, filed as alumni engineers', async () => {
  const url = alumniSearch('Example Robotics', { school: 'State University' });
  assert.equal(keywordsOf(url), '("State University") "Example Robotics"');
  assert.equal(alumniSearch('Example Robotics', { school: '' }), null);
  assert.equal(new URL(alumniSearch('Example Robotics', { school: 'State University', companyId: '7' })).searchParams.get('currentCompany'), '["7"]');
  assert.equal(keywordsOf(laneSearch('Example Robotics', { school: 'State University' })), '("university recruiter" OR "software engineer" OR "State University") "Example Robotics"', 'the lane search is unchanged');
  const reads = [{ date: '2026-12-01', company: 'Example Robotics', page: '1' }, { date: '2026-12-01', company: 'Done Co', page: '1' }, { date: '2026-12-02', company: 'Done Co', page: ALUMNI_PAGE }, { date: TODAY, company: 'Today Co', page: '1' }];
  const queue = ['Example Robotics', 'Done Co', 'Today Co', 'Never Co'].map((company) => ({ company }));
  assert.deepEqual(alumniDueCompanies({ queue, readRows: reads, school: 'State University', today: TODAY }), ['Example Robotics']);
  assert.deepEqual(alumniDueCompanies({ queue, readRows: reads, school: '', today: TODAY }), []);
  const alum = [{ company: 'Example Robotics', name: 'Jordan Fixture', headline: 'Software Engineer at Example Robotics', school: 'State University' }];
  assert.deepEqual(alumniDueCompanies({ queue, found: alum, readRows: reads, school: 'State University', today: TODAY }), [], 'an alumnus already saved');
  assert.equal(contactKind(alum[0], { school: 'State University' }), 'alumni-engineer');

  const r = makeRoot({ config: OPEN });
  try {
    writeFileSync(join(r.data, READS_FILE), 'date\tcompany\tpage\n2026-12-01\tExample Robotics\t1\n');
    writeFileSync(join(r.data, FOUND_FILE), serializeTsv(FOUND_HEADER, [{ found: '2026-12-01', company: 'Example Robotics', name: 'Riley Sample', headline: 'University Recruiter at Example Robotics' }]));
    const urls = [];
    const readPage = async ({ url }) => (urls.push(url), { ok: true, output: ['Casey Stub • 2nd', 'Software Engineer at Example Robotics'].join('\n') });
    const out = [];
    const code = await contactMain(['due', '--root', r.root, '--data-dir', r.data, '--today', TODAY], { say: (l) => out.push(l), nowFn: () => new Date(NOW), probe: PASS, readPage, queue: [{ company: 'Example Robotics' }] });
    assert.equal(code, 0, out.join('\n'));
    assert.equal(urls.length, 1, out.join('\n'));
    assert.equal(keywordsOf(urls[0]), '("State University") "Example Robotics"');
    const saved = r.read(`data/${FOUND_FILE}`).split('\n');
    assert.equal(saved[0].split('\t').at(-1), 'school');
    assert.match(saved.find((l) => l.includes('Casey Stub')), /\tState University$/);
    assert.match(r.read(`data/${READS_FILE}`), /\tExample Robotics\talumni/);
    assert.match(out.join('\n'), /1 of 1 alumni searches read/);
  } finally {
    r.cleanup();
  }
});

test('R4-2 add --school keeps the school; a file written before the column still reads; "Early Careers" is a university recruiter', async () => {
  const r = makeRoot({ config: OPEN });
  try {
    writeFileSync(join(r.data, FOUND_FILE), `${FOUND_HEADER.slice(0, -1).join('\t')}\n2026-11-01\tAcme\tOld Row\tSoftware Engineer at Acme\t2\t1\t\t\t\t\tlinkedin\t\n`);
    const code = await contactMain(['add', '--company', 'Acme', '--name', 'Jordan Fixture', '--headline', 'Software Engineer at Acme', '--school', 'State University', '--root', r.root, '--data-dir', r.data, '--today', TODAY], { say: () => {} });
    assert.equal(code, 0);
    const text = r.read(`data/${FOUND_FILE}`);
    assert.match(text, /Old Row/);
    assert.match(text, /Jordan Fixture\t.*\tState University$/m);
  } finally {
    r.cleanup();
  }
  assert.equal(contactKind({ company: 'Acme', headline: 'Talent Acquisition Partner, Early Careers at Acme' }), 'university-recruiter');
  assert.equal(contactKind({ company: 'Acme', headline: 'Technical Recruiter at Acme' }), 'recruiter');
});

test('R4-3 the intro email goes to a technical recruiter with a usable address when no university recruiter has one', () => {
  const queue = [{ company: 'Acme', title: 'Software Engineering Intern', url: 'https://boards.greenhouse.io/acme/jobs/4000001' }];
  const found = [
    { company: 'Acme', name: 'Uma Campus', headline: 'University Recruiter at Acme', degree: '2', mutual: '2', email: '', email_source: '' },
    { company: 'Acme', name: 'Tess Tech', headline: 'Technical Recruiter at Acme', degree: '2', mutual: '2', email: 'tess@acme.example.com', email_source: 'company-page' },
  ];
  const plan = planDay({ queue, found, records: [], config: { daily_target: 1 }, nowMs: NOW, limits: { connect: 4, message: 10, email: 10 } });
  const mail = plan.jobs.find((j) => j.channel === 'email');
  assert.equal(mail?.contact.name, 'Tess Tech', JSON.stringify(plan.jobs));
  assert.equal(mail.kind, 'intro');
  const unsourced = planDay({ queue, found: found.map((f) => ({ ...f, email_source: '' })), records: [], config: { daily_target: 1 }, nowMs: NOW, limits: { connect: 4, message: 10, email: 10 } });
  assert.ok(!unsourced.jobs.some((j) => j.channel === 'email'), 'an address with no source is never used');
  // Review r4: the drafting task names the recruiter kind the contact's lane gives.
  assert.equal(mail.contact.kind, 'recruiter');
  const task = (it) => draftPrompt({ items: [{ ...it, id: '1' }], facts: 'B.S. Computer Science', posting: { company: 'Acme', title: 'Software Engineering Intern' } }).split('\n').find((l) => l.startsWith('- id 1:'));
  assert.match(task(mail), /First email to a technical recruiter\./);
  assert.doesNotMatch(task(mail), /university recruiter|naming the school/);
  assert.match(task({ ...mail, contact: { ...mail.contact, kind: 'university-recruiter' } }), /First email to a university recruiter\..*naming the school and the role/);
});

test('R4-4 the tournament decides at 15 accepted on a 2x gap with 3 replies, else waits for 30', () => {
  const base = { active: ['warm-direct', 'short-call'], all: ['warm-direct', 'short-call', 'long-rapport'], days: 30, retire: false };
  const big = styleTournament({ ...base, stats: { 'warm-direct': { accepted: 15, acceptedReplied: 6 }, 'short-call': { accepted: 15, acceptedReplied: 2 } } });
  assert.deepEqual(big.dropped, ['short-call']);
  assert.equal(big.early, true);
  assert.deepEqual(big.retired, [], 'the loser goes back to the pool');
  const small = styleTournament({ ...base, stats: { 'warm-direct': { accepted: 15, acceptedReplied: 6 }, 'short-call': { accepted: 15, acceptedReplied: 4 } } });
  assert.deepEqual(small.dropped, []);
  assert.equal(small.metric, null, 'a small gap waits');
  const fewReplies = styleTournament({ ...base, stats: { 'warm-direct': { accepted: 15, acceptedReplied: 2 }, 'short-call': { accepted: 15, acceptedReplied: 0 } } });
  assert.deepEqual(fewReplies.dropped, [], 'two replies are too few to decide early');
  assert.equal(earlyGap([3, 15], [0, 15]), true);
  assert.equal(styleTournament({ ...base, stats: { 'warm-direct': { accepted: 14, acceptedReplied: 9 }, 'short-call': { accepted: 15, acceptedReplied: 0 } } }).dropped.length, 0, 'under 15 nothing decides');
});

test('R4-5 a connection request pending past two days asks for the accept read in the digest', () => {
  const rec = (days, extra = {}) => ({ name: 'x', company: 'y', connects: 1, lastConnect: NOW - days * DAY, accepts: [], withdrawn: false, messages: [], replies: [], nudges: [], declined: false, ...extra });
  assert.equal(ACCEPT_CHECK_DAYS, 2);
  assert.equal(staleInvites([rec(3), rec(1), rec(5, { accepts: [NOW - DAY] }), rec(4, { withdrawn: true })], NOW).length, 1);
  assert.equal(acceptCheckLine(0), null);
  const line1 = acceptCheckLine(2);
  assert.match(line1, /2 connection request\(s\) pending more than 2 days/);
  assert.match(line1, /linkedin-accepted/);
  assert.ok(summaryLines({ acceptCheck: line1 }).includes(`- ${line1}`));
  assert.ok(!summaryLines({}).some((l) => /connection request/.test(l)));
});

test('R4-6 the liveness sweep runs 7 days after the last one, not on Sundays only; with no marker it waits for a Sunday', () => {
  assert.equal(sweepDue('', '2026-12-08'), false, 'a Tuesday with no marker');
  assert.equal(sweepDue('', '2026-12-13'), true, 'a Sunday with no marker');
  assert.equal(sweepDue('2026-12-06\n', '2026-12-14'), true, 'a Monday after a missed Sunday catches up');
  assert.equal(sweepDue('2026-12-13', '2026-12-14'), false);
  assert.ok(plannedSteps({ today: '2026-12-14', markerText: '2026-12', hasConfig: true, sweepMark: '2026-12-06' }).includes('liveness-sweep'));
  assert.ok(!plannedSteps({ today: '2026-12-14', markerText: '2026-12', hasConfig: true, sweepMark: '2026-12-13' }).includes('liveness-sweep'));
  assert.equal(LIVENESS_MARK, '.liveness-sweep');
});

test('R4-7 with triage off the digest lists a zero-model top 10 of the untriaged Pending rows', async () => {
  const r = makeRoot({ config: 'daily_target: 5\n' });
  try {
    const pending = Array.from({ length: 12 }, (_, i) => line(`https://boards.greenhouse.io/co${i}/jobs/4${i}000`, `Co${i} Example`, 'Software Engineer Intern', 'Remote', `posted=2026-12-0${(i % 3) + 1}; src=fresh`));
    r.write('data/pipeline.md', pipelineText({ pending }));
    const config = yaml.load(r.read('config/student.yml'));
    const lines = await lookAtLines({ dataDir: r.data, config, today: TODAY });
    assert.equal(lines.length, 10);
    assert.match(lines[0], /^1\. Co\d+ Example \| Software Engineer Intern \(rank [\d.]+\)/);
    const digest = summaryLines({ lookAt: lines });
    assert.ok(digest.includes('## Top 10 to look at (no model)'));
    assert.equal(sectionRows(parsePipeline(r.read('data/pipeline.md')), 'Pending').length, 12, 'no row moves');
  } finally {
    r.cleanup();
  }
});

test('R4-8 a LinkedIn page whose every card was new is followed by its next page on the next hourly read', () => {
  assert.equal(pageOverflowed({ read: 25, added: 25 }), true);
  assert.equal(pageOverflowed({ read: 25, added: 24 }), false);
  assert.equal(pageOverflowed({ read: 0, added: 0 }), false);
  const url = 'https://www.linkedin.com/jobs/search/?keywords=software%20intern&f_TPR=r3600&skipRedirect=true';
  assert.equal(new URL(nextPageUrl(url)).searchParams.get('start'), '25');
  assert.equal(new URL(nextPageUrl(nextPageUrl(url))).searchParams.get('start'), '50');
  const at = new Date('2026-12-03T15:00:00Z');
  const pick = overflowPick({ url, windowS: 3600, at: at.toISOString() }, new Date(at.getTime() + 3600000));
  assert.equal(pick.overflow, true);
  assert.equal(new URL(pick.url).searchParams.get('start'), '25');
  assert.equal(overflowPick({ url, at: at.toISOString() }, new Date(at.getTime() + OVERFLOW_MAX_AGE_MS + 1)), null, 'a stale overflow is dropped');
  assert.equal(overflowPick(null), null);
});

test('R4-9 the software-cs preset reads Microsoft on apply.careers.microsoft.com and Amazon through its provider', () => {
  const preset = yaml.load(readFileSync(join(PACK_ROOT, 'presets', 'software-cs.yml'), 'utf8'));
  const all = JSON.stringify(preset);
  const entry = (name) => findEntry(preset, name);
  const ms = entry('Microsoft');
  assert.equal(ms.provider, 'eightfold');
  assert.equal(ms.eightfold_host, 'apply.careers.microsoft.com');
  assert.match(ms.careers_url, /^https:\/\/apply\.careers\.microsoft\.com\//);
  const amazon = entry('Amazon');
  assert.equal(amazon.provider, 'amazon');
  assert.equal(amazon.amazon?.loc_query, 'USA');
  assert.doesNotMatch(all, /microsoft\.eightfold\.ai/);
  assert.doesNotThrow(() => validatePreset(preset, 'software-cs'), 'the amazon and eightfold seeds validate');
  assert.throws(() => validatePreset({ ...preset, seed_employers: [...preset.seed_employers, { name: 'Example Board', careers_url: 'https://example.com', provider: 'eightfold', eightfold_host: 'x', amazon: { loc_query: 'USA' } }] }, 'software-cs'), /does not read this key/);
});

function findEntry(node, name) {
  if (Array.isArray(node)) {
    for (const x of node) {
      const hit = findEntry(x, name);
      if (hit) return hit;
    }
  } else if (node && typeof node === 'object') {
    if (node.name === name && node.careers_url) return node;
    for (const v of Object.values(node)) {
      const hit = findEntry(v, name);
      if (hit) return hit;
    }
  }
  return null;
}

test('R4-10 a Flagged row in its last days before expiry gets a second lookup on a relaxed title', async () => {
  assert.equal(relaxTitle('Software Engineer Intern, Summer 2027'), 'Software Engineer Intern');
  // Level words stay (review r4), so "Software Engineer II" never resolves to the employer's plain "Software Engineer".
  assert.equal(relaxTitle('Software Engineer II (Remote)'), 'Software Engineer II');
  assert.equal(relaxTitle('Software Engineer II'), null);
  assert.equal(relaxTitle('Senior Software Engineer, L3 - 2027'), 'Senior Software Engineer L3');
  assert.equal(relaxTitle('Data Intern'), null, 'nothing to relax');
  const today = '2026-12-15';
  const row = (flagged) => ({ notes: new Map([['flagged', flagged]]) });
  assert.equal(lastChance(row('2026-12-04'), today), true, `${EXPIRE_DAYS - 3}+ days old`);
  assert.equal(lastChance(row('2026-12-10'), today), false);
  const r = makeRoot();
  try {
    const flagged = [
      line('https://www.indeed.com/viewjob?jk=r4a', 'Oldco Example', 'Software Engineer Intern - Summer 2027', 'Remote', 'flag=needs-url; flagged=2026-12-03; src=alerts'),
      line('https://www.indeed.com/viewjob?jk=r4b', 'Newco Example', 'Software Engineer Intern - Summer 2027', 'Remote', 'flag=needs-url; flagged=2026-12-13; src=alerts'),
    ];
    r.write('data/pipeline.md', pipelineText({ flagged }));
    const asked = [];
    const lookup = async (q) => (asked.push(`${q.company}: ${q.title}`), q.title === 'Software Engineer Intern' ? { url: `https://boards.greenhouse.io/${q.company.split(' ')[0].toLowerCase()}/jobs/77`, how: 'greenhouse board in portals.yml' } : { url: null, how: 'no single match' });
    const lines = [];
    const res = await autoResolve({ dataDir: r.data, portalsFile: r.file('portals.yml'), lookup, say: (l) => lines.push(l), today });
    assert.deepEqual(res, { moved: 1, left: 1 }, lines.join('\n'));
    assert.deepEqual(asked, ['Oldco Example: Software Engineer Intern - Summer 2027', 'Oldco Example: Software Engineer Intern', 'Newco Example: Software Engineer Intern - Summer 2027']);
    assert.deepEqual(rowsOf(r.read('data/pipeline.md'), 'Pending').map((x) => x.company), ['Oldco Example']);
    assert.ok(lines.some((l) => /relaxed title "Software Engineer Intern", before expiry/.test(l)), lines.join('\n'));
  } finally {
    r.cleanup();
  }
});
