// Round 7, people and outreach, and after applying (pack side): the manual student's read-only reply check at session
// start, the reply watch's Gmail messages reaching the inbox harvester, the hourly contact search with its idle rest, a
// session search that starts the browser-queue item itself, the same-day opener and the personal fact filter in the day
// planner, engineer contact kinds, late application follow-ups and their sourced addresses, the inbox pass searches, the
// interview and rejection phrase rules, the busy list's age, and the prep pack's coding practice and behavioral prompts.
// Synthetic people, companies and mail only; nothing is sent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LOG_HEADER } from '../../lib/action-log.mjs';
import { serializeTsv } from '../../lib/tsv.mjs';
import { phraseClass } from '../../lib/outcome-rules.mjs';
import { followupsDue, sourcedFollowupAddress } from '../../lib/outreach-state.mjs';
import { contactKind } from '../../lib/shared/outreach-plan.mjs';
import { BEHAVIORAL_PROMPTS, busyState, codingPractice, postingSkills, prepPackText } from '../../lib/shared/after-apply.mjs';
import { REPLY_POLL_MARK, harvestReplies } from '../../scripts/reply-watch.mjs';
import { replyCheck } from '../../scripts/session-start.mjs';
import { CONTACT_SEARCH_IDLE_FILE, CONTACT_SEARCH_RUNS_PER_DAY, contactSearchDue } from '../../scripts/autopilot.mjs';
import { main as contactSearch } from '../../scripts/contact-search.mjs';
import { draftProblems, planDay } from '../../scripts/outreach-day.mjs';
import { followupLine } from '../../scripts/outreach-state.mjs';
import { buildPrompt, trackedDomains } from '../../scripts/inbox-pass.mjs';
import { makeRoot } from '../helpers/script-harness.mjs';

const addr = (user, domain) => `${user}@${domain}`;
const NOW = Date.parse('2026-12-15T15:00:00Z');
const DAY = 86400000;
const HEAD = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n';
const logRow = (date, action, target, company, detail = '') => ({ ts: `${date}T12:00:00.000Z`, date, session: 'fixture', action, target, company, approval: '', detail });

test('r7 session reply check: a manual student with outreach email sent gets one read-only connector line, not again within 4 h of a poll', async () => {
  const r = makeRoot();
  try {
    writeFileSync(join(r.data, 'action-log.tsv'), serializeTsv([...LOG_HEADER], [logRow('2026-12-12', 'gmail.send', 'Riley Sample', 'Example', `email=${addr('riley.sample', 'example.com')}`)]));
    const manual = { automation: 'manual', mailbox: { backend: 'connector' } };
    const line = await replyCheck({ dataDir: r.data, config: manual, nowMs: NOW });
    assert.match(line, /Gmail connector \(read only\)/);
    assert.match(line, /reply-watch\.mjs poll --input/);
    assert.match(line, /nothing is sent/);
    assert.equal(await replyCheck({ dataDir: r.data, config: { automation: 'scheduled-discovery' }, nowMs: NOW }), null, 'a scheduled student has the hourly reply watch');
    writeFileSync(join(r.data, REPLY_POLL_MARK), `${NOW - 3600000}\n`);
    assert.equal(await replyCheck({ dataDir: r.data, config: manual, nowMs: NOW }), null, 'polled an hour ago');
  } finally {
    r.cleanup();
  }
});

test('r7 reply watch: the Gmail messages it read also feed the inbox harvester (a tracked domain sample and its role inbox)', async () => {
  const r = makeRoot();
  try {
    writeFileSync(join(r.data, 'applications.md'), `${HEAD}| 1 | 2026-12-01 | Example | Data Intern | 4.0/5 | Applied | n | - | |\n`);
    const messages = [{ from: `Riley Sample <${addr('riley.sample', 'example.com')}>`, text: `Thanks for applying. Riley Sample, Recruiter. Questions: ${addr('campus-recruiting', 'example.com')}`, channel: 'email' }];
    const added = await harvestReplies({ paths: { root: r.root, dataDir: r.data, configDir: join(r.root, 'config') }, config: {}, messages, actionRows: [], today: '2026-12-15' });
    assert.equal(added, 1);
    assert.ok(existsSync(join(r.data, 'outreach', 'role-inboxes.tsv')));
    const said = [];
    assert.equal(await harvestReplies({ paths: null, config: {}, messages, today: '2026-12-15', say: (l) => said.push(l) }), 0);
    assert.match(said[0], /address harvest skipped/, 'a failure is one line');
  } finally {
    r.cleanup();
  }
});

test('r7 contact search: every hourly run in the window while companies are due; a run with nothing due rests 3 h', () => {
  const r = makeRoot();
  try {
    assert.equal(CONTACT_SEARCH_RUNS_PER_DAY, 15);
    const local = { date: '2026-12-15', hour: 10, minute: 0 };
    writeFileSync(join(r.data, '.contact-search-day'), '2026-12-15 5\n');
    assert.equal(contactSearchDue({ dataDir: r.data, local, nowMs: NOW }).due, true, 'a sixth run the same day');
    writeFileSync(join(r.data, CONTACT_SEARCH_IDLE_FILE), `${NOW - 3600000}\n`);
    assert.match(contactSearchDue({ dataDir: r.data, local, nowMs: NOW }).reason, /no company was due/);
    assert.equal(contactSearchDue({ dataDir: r.data, local, nowMs: NOW + 2.5 * 3600000 }).due, true, '3 h after the empty search');
    assert.equal(contactSearchDue({ dataDir: r.data, local: { ...local, hour: 23 }, nowMs: NOW + 9 * 3600000 }).due, false, 'outside the window');
  } finally {
    r.cleanup();
  }
});

test('r7 session contact search starts the browser-queue item itself and prints its url and token', async () => {
  const r = makeRoot({ config: 'outreach:\n  linkedin_risk_ack: "2026-12-07"\n  school: "State University"\n' });
  try {
    const lines = [];
    const code = await contactSearch(['search', '--company', 'Sample Labs', '--root', r.root, '--data-dir', r.data, '--today', '2026-12-07'], { say: (l) => lines.push(l), nowFn: () => new Date('2026-12-07T18:00:00Z'), queue: [{ company: 'Sample Labs' }], env: { ...process.env, CAREER_OPS_SCHEDULED: '' } });
    const out = lines.join('\n');
    assert.equal(code, 0, out);
    assert.match(out, /started the browser-queue item contacts:Sample Labs/);
    assert.match(out, /token: [0-9a-f]{16}/);
  } finally {
    r.cleanup();
  }
});

test('r7 day planner: a same-day opener to a 1st-degree contact is no first message, so a connect sent today does not hold it', () => {
  const queue = [{ company: 'Co1 Example', title: 'Software Engineering Intern', url: 'https://boards.greenhouse.io/co1/jobs/401' }];
  const found = [{ company: 'Co1 Example', name: 'Pat Friend', headline: 'Software Engineer I', degree: '1', mutual: '2' }];
  const actionRows = [{ ts: '2026-12-03T13:00:00Z', date: '2026-12-03', action: 'linkedin.connect', target: 'Someone Else', company: 'Co1 Example', detail: '' }];
  const p = planDay({ queue, found, records: [], config: { daily_target: 2, timezone: 'America/Chicago' }, nowMs: Date.parse('2026-12-03T14:00:00Z'), limits: { connect: 4, message: 10, email: 10 }, actionRows });
  assert.deepEqual(p.jobs.map((j) => j.kind), ['same-day']);
  assert.ok(!p.skipped.some((s) => /one first message per company per day/.test(s.reason)));
});

test('r7 day planner fact check: a scope or result word counts only in a sentence about the student', () => {
  const job = { company: 'Example Robotics', title: 'Software Engineer Intern', channel: 'linkedin', kind: 'same-day', contact: { name: 'Riley Sample' } };
  const facts = { sources: 'I built a robot arm in Python.', sign: 'Alex' };
  assert.ok(!draftProblems(job, { body: 'Your team led the move to the new robot platform.' }, facts).some((p) => /scope-added/.test(p)));
  assert.ok(draftProblems(job, { body: 'I led the move to the new robot platform.' }, facts).some((p) => /scope-added/.test(p)));
});

test('r7 contact kinds: Product Engineer, Tech Lead and Engineering @ X are engineers; managers are not', () => {
  assert.equal(contactKind({ headline: 'Product Engineer at Acme' }), 'early-career-engineer');
  assert.equal(contactKind({ headline: 'Tech Lead, Software Engineering, Payments' }), 'senior-engineer');
  assert.equal(contactKind({ headline: 'Engineering @ Acme', company: 'Acme' }), 'early-career-engineer', 'an Engineering @ headline at the company the person was found under');
  assert.equal(contactKind({ headline: 'Engineering Manager' }), null);
  assert.equal(contactKind({ headline: 'Product Manager' }), null);
});

test('r7 contact kinds: a tech lead or product developer needs a software word to count as an engineer', () => {
  assert.equal(contactKind({ headline: 'Technical Lead, Mechanical Engineering' }), null);
  assert.equal(contactKind({ headline: 'Tech Lead, Payments' }), null, 'no software word');
  assert.equal(contactKind({ headline: 'Product Developer' }), null, 'an apparel product developer');
  assert.equal(contactKind({ headline: 'Product Developer, Software' }), 'early-career-engineer');
  assert.equal(contactKind({ headline: 'Tech Lead | Software Engineer' }), 'senior-engineer');
  assert.equal(contactKind({ headline: 'Software Developer' }), 'early-career-engineer');
});

test('r7 follow-ups: due from day 7 to day 21, late after day 10, and the late tag shows on the line', () => {
  const submitted = (days) => [{ ts: new Date(NOW - days * DAY).toISOString(), date: new Date(NOW - days * DAY).toISOString().slice(0, 10), action: 'apply.submit', target: 'ex-role-1', company: 'Acme Example', detail: '' }];
  assert.equal(followupsDue(submitted(9), NOW)[0].late, undefined);
  assert.equal(followupsDue(submitted(14), NOW)[0].late, true);
  assert.equal(followupsDue(submitted(21.5), NOW).length, 0);
  assert.match(followupLine({ company: 'Acme Example', target: 'ex-role-1', email: addr('jobs', 'example.com'), late: true }), /^application follow-up \(late\)\t/);
});

test('r7 follow-up address: a sourced recruiter in contacts-found, else the saved role inbox; never a guessed pattern', () => {
  const f = { company: 'Acme Example', target: 'ex-role-1' };
  const found = [
    { company: 'Acme Example', name: 'Pat Guess', headline: 'University Recruiter', email: addr('pat.guess', 'example.com'), email_source: 'pattern' },
    { company: 'Acme Example', name: 'Riley Sample', headline: 'Software Engineer', email: addr('riley', 'example.com'), email_source: 'posting' },
  ];
  const roleInboxes = new Map([['acme example', { email: addr('campus', 'example.com') }]]);
  assert.equal(sourcedFollowupAddress(f, { found, roleInboxes }), addr('campus', 'example.com'), 'no sourced recruiter: the role inbox');
  found.push({ company: 'Acme Example', name: 'Casey Talent', headline: 'Talent Acquisition', email: addr('casey', 'example.com'), email_source: 'company-page' });
  assert.equal(sourcedFollowupAddress(f, { found, roleInboxes }), addr('casey', 'example.com'));
  assert.equal(sourcedFollowupAddress(f, {}), '');
});

test('r7 follow-up fallback: only a recruiter contact kind, never an engineer alum or a hiring headline', () => {
  const f = { company: 'Acme Example' };
  const row = (name, headline, user) => ({ company: 'Acme Example', name, headline, email: addr(user, 'example.com'), email_source: 'posting' });
  const roleInboxes = { 'acme example': { email: addr('campus', 'example.com') } };
  const found = [row('Jordan Alum', "Software Engineer | University of Michigan '24", 'jordan'), row('Pat Hire', 'Hiring Manager, Payments', 'pat'), row('Sam Ops', 'Campus Operations Lead', 'sam')];
  assert.equal(sourcedFollowupAddress(f, { found, roleInboxes }), addr('campus', 'example.com'), 'no recruiter: the role inbox');
  found.push(row('Riley Recruit', 'Technical Recruiter at Acme Example', 'riley'));
  assert.equal(sourcedFollowupAddress(f, { found, roleInboxes }), addr('riley', 'example.com'));
});

test('r7 inbox pass: company searches leave out order and receipt mail, add outcome words and the tracked domains, and keep 10 of 40 for alerts', () => {
  const tracker = `${HEAD}| 1 | 2026-12-01 | Acme Example | Data Intern | 4.0/5 | Applied | n | - | https://careers.acme.example.com/jobs/1 |\n`;
  const domains = trackedDomains(tracker, ['Acme Example']);
  const prompt = buildPrompt({ epoch: 1765000000, companies: ['Acme Example'], companyDomains: domains });
  assert.match(prompt, /"Acme Example"\) .*-category:\(promotions OR social OR purchases\)/);
  assert.match(prompt, /stop at 30 messages/);
  for (const d of domains) assert.match(prompt, new RegExp(`from:\\([^)]*${d.replace(/\./g, '\\.')}`));
});

test('r7 phrase rules: next-round and final-round invites are interviews; "candidates who more closely align" is a rejection', () => {
  assert.equal(phraseClass('We would like to invite you to the next round of interviews.'), 'interview');
  assert.equal(phraseClass('Please share your availability for a final round interview.'), 'interview');
  assert.equal(phraseClass('We have decided to move forward with candidates who more closely align with our needs.'), 'rejection');
  assert.notEqual(phraseClass('We will not be moving forward to the next round of interviews.'), 'interview');
});

test('r7 busy list: "checked against your calendar" only while the saved list is under 24 h old', () => {
  const fresh = busyState({ fetched_at: new Date(NOW - 3600000).toISOString(), busy: [{ start: 'a', end: 'b' }] }, { nowMs: NOW });
  assert.equal(fresh.known, true);
  assert.equal(fresh.busy.length, 1);
  assert.equal(busyState({ fetched_at: new Date(NOW - 30 * 3600000).toISOString(), busy: [] }, { nowMs: NOW }).known, false);
  assert.equal(busyState([], { fileMs: NOW - 2 * 3600000, nowMs: NOW }).known, true, 'a bare list falls back to the file time');
  assert.equal(busyState(null, { nowMs: NOW }).known, false);
  assert.equal(busyState({ fetched_at: new Date(NOW + 5 * 3600000).toISOString(), busy: [] }, { nowMs: NOW }).known, false, 'a future stamp is not fresh');
  assert.equal(busyState({ fetched_at: new Date(NOW + 5 * 60000).toISOString(), busy: [] }, { nowMs: NOW }).known, true, 'a few minutes of clock skew is');
});

test('r7 prep pack: a coding-practice block from the posting skills, and standard behavioral prompts when no story matches', () => {
  const posting = 'Requirements:\n- Experience with Python and SQL\n- Familiar with data structures and algorithms\nAbout us: a robotics company.';
  const skills = postingSkills(posting);
  assert.deepEqual(skills.languages, ['Python', 'SQL']);
  assert.ok(codingPractice(skills).length > 0);
  assert.ok(BEHAVIORAL_PROMPTS.length >= 3);
  const text = prepPackText({ company: 'Acme Example', role: 'Data Intern', prep: { skills, stories: [] } });
  assert.doesNotMatch(prepPackText({ company: 'Acme Example', role: 'Data Intern', prep: { round: 'behavioral', skills, stories: [] } }), /## Coding practice/, 'no coding block for a behavioral round');
  assert.match(text, /## Coding practice/);
  assert.match(text, /Python/);
  for (const p of BEHAVIORAL_PROMPTS.slice(0, 2)) assert.ok(text.includes(p), 'behavioral prompts when no story matches');
});
