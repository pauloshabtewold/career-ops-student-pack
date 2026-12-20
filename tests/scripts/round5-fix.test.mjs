// Round-5 review fixes (pack side): a box that commits the student to something is never a consent, even when it names a
// policy or terms; a zone label that cannot be resolved exactly leaves the time unconverted and never calls it "your
// time", and UTC offsets keep their minutes; claim words a posting uses never pass the posting-word rule; next-step mail
// is never a plain receipt; a first-person letter sentence keeps its fact words; the inbox pass survives a failed sample
// harvest and harvests ghost-closed companies; a filled research stub is the prep pack's research note; lead times and
// test lengths are not the round length; the ping reads <root>/.env; --push-url with no student.yml says so; the
// faceted contact search uses the local date; and a Coursework section seeds no story. Fake data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { COMMON_WORDS } from '../../lib/common-words.mjs';
import { ping } from '../../lib/outreach-ping.mjs';
import { ruleCategoryOf } from '../../lib/shared/answer-rules.mjs';
import { interviewMinutes, parseDeadline, parseProposedTime, receiptMail, researchStubFilled, researchStubText, zoneAfter } from '../../lib/shared/after-apply.mjs';
import { commitsTo } from '../../lib/shared/form-answers.mjs';
import { checkClaims } from '../../lib/shared/locked-facts.mjs';
import { checkRewrites } from '../../lib/shared/resume-tailor.mjs';
import { runAfterApply, seedStoryBank } from '../../scripts/after-apply.mjs';
import { compareRead } from '../../scripts/apply-gate.mjs';
import { dueCompanies } from '../../scripts/contact-search.mjs';
import { withoutLetterFact } from '../../scripts/cover.mjs';
import { SAMPLES_FILE } from '../../scripts/email-address.mjs';
import { inboxPass } from '../../scripts/inbox-pass.mjs';
import { setupFlow } from '../../scripts/setup-flow.mjs';
import { answerText, claudeStream, digestFile, makeInboxRoot, msg, runPass } from '../helpers/inbox-harness.mjs';

const PT = 'America/Los_Angeles';
const ET = 'America/New_York';
const NOW = Date.parse('2026-12-15T17:00:00Z');
const HEAD = ['| # | Date | Company | Role | Score | Status | PDF | Report | Notes |', '|---|---|---|---|---|---|---|---|---|'];

function setup(t, rows = []) {
  const root = mkdtempSync(join(tmpdir(), 'r5-fix-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'data'), { recursive: true });
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Los_Angeles\npresets: []\n');
  writeFileSync(join(root, 'config', 'profile.yml'), 'candidate:\n  full_name: Riley Example\n');
  writeFileSync(join(root, 'data', 'applications.md'), [...HEAD, ...rows, ''].join('\n'));
  return { root, data: join(root, 'data') };
}
const run = (s, command, input, extra = {}) => runAfterApply(command, input, { root: s.root, dataDir: s.data, say: () => {}, config: { timezone: PT }, ...extra });

// ---- 1. consent safety ----

const COMMITMENT_BOXES = [
  'I understand this role requires working on-site 5 days a week per our return-to-office policy',
  'I agree to relocate to Seattle at my own expense as stated in the offer terms',
  'I acknowledge this internship requires availability for 12 weeks, per the program terms',
  'I agree to submit to a background check and drug screening under the company\'s policy',
  'I agree to work in-office as described in the job notice',
];

test('r5 fix consent: a commitment box that names a policy or terms is never grounded as a ticked consent', () => {
  const plan = { fields: [{ selector: '#first', label: 'First name', value: 'Jordan' }] };
  const read = (box) => ({ url: 'https://jobs.lever.co/example/abc/apply', fields: [{ selector: '#first', label: 'First name', value: 'Jordan' }, box] });
  for (const label of COMMITMENT_BOXES) {
    assert.equal(commitsTo(label), true, label);
    const box = { selector: '#c', label, type: 'checkbox', checked: true, required: true, value: 'on' };
    const r = compareRead(plan, read(box));
    assert.equal(r.rows.find((x) => x.label === label).status, 'EXTRA', label);
    assert.equal(r.ok, false, label);
    // A plan.consents entry does not ground it either.
    assert.equal(compareRead({ ...plan, consents: [{ selector: '#c' }] }, read(box)).ok, false, label);
  }
  const box = { selector: '#p', label: 'I have read and agree to the candidate privacy notice', type: 'checkbox', checked: true, required: true, value: 'on' };
  assert.equal(compareRead(plan, read(box)).ok, false, 'its wording alone grounds no privacy box');
  const privacy = compareRead({ ...plan, consents: [{ selector: '#p' }] }, read(box));
  assert.equal(privacy.rows.find((x) => x.label === 'I have read and agree to the candidate privacy notice').status, 'consent, ticked');
  assert.equal(privacy.ok, true);
});

test('r5 fix consent: a privacy box that also commits the student is no privacy_ack rule box', () => {
  assert.equal(ruleCategoryOf('I acknowledge the candidate privacy notice and agree to relocate', { type: 'checkbox' }), null);
  assert.equal(ruleCategoryOf('I consent to the processing of my data and to a background check', { type: 'checkbox' }), null);
  assert.equal(ruleCategoryOf('I acknowledge the candidate privacy notice', { type: 'checkbox' })?.category, 'privacy_ack');
  assert.equal(commitsTo('I agree to the privacy policy'), false);
});

// ---- 2. time zones ----

test('r5 fix zones: a label the parser cannot resolve leaves the time as written and marks the zone unknown', () => {
  for (const label of ['CET', 'CEST', 'BST', 'IST', 'AEST', 'Central European Time', 'Eastern European Time', 'Central European Summer Time']) {
    const z = zoneAfter(` ${label}`);
    assert.equal(z.zone, null, label);
    assert.equal(z.unknown, true, label);
    const p = parseProposedTime(`Dec 18 at 2:00 PM ${label}`, PT, { nowMs: NOW });
    assert.deepEqual([p.date, p.time, p.conversion, p.unknownZone], ['2026-12-18', '14:00', '', label], label);
    const d = parseDeadline(`Complete it by December 20 at 11:59 PM ${label}.`, { received: '2026-12-15', tz: ET });
    assert.deepEqual([d.date, d.time, d.unknownZone, d.conversion], ['2026-12-20', '23:59', label, undefined], label);
  }
  // Central and Eastern European are never the US Central and Eastern zones.
  assert.notEqual(parseProposedTime('Dec 18 at 2:00 PM Central European Time', PT, { nowMs: NOW }).time, '12:00');
  assert.equal(zoneAfter(' Eastern Europe').unknown, true);
  // The US words still resolve.
  assert.equal(parseProposedTime('Dec 18 at 2:00 PM Central Time', PT, { nowMs: NOW }).time, '12:00');
  assert.equal(parseProposedTime('Dec 18 at 2:00 PM Eastern Standard Time', PT, { nowMs: NOW }).time, '11:00');
});

test('r5 fix zones: UTC and GMT offsets keep their minutes', () => {
  for (const label of ['UTC+5:30', 'UTC+05:30', 'GMT+0530']) {
    const p = parseProposedTime(`Dec 18 at 9am ${label}`, ET, { nowMs: NOW });
    assert.equal(new Date(p.ms).toISOString(), '2026-12-18T03:30:00.000Z', label);
    assert.deepEqual([p.date, p.time], ['2026-12-17', '22:30'], label);
    assert.match(p.conversion, /^9:00 AM UTC\+5:30 = 10:30 PM ET on 2026-12-17$/, label);
  }
  const d = parseDeadline('Complete it by December 20 at 11:59 PM UTC+05:30.', { received: '2026-12-15', tz: ET });
  assert.deepEqual([d.date, d.time], ['2026-12-20', '13:29']);
  assert.equal(parseProposedTime('Dec 18 at 9am UTC-3:30', 'UTC', { nowMs: NOW }).time, '12:30');
  assert.equal(parseProposedTime('Dec 18 at 10am GMT+1', 'UTC', { nowMs: NOW }).time, '09:00');
});

test('r5 fix zones: the OA line and event never call an unconverted time "your time"', async (t) => {
  const s = setup(t, ['| 4 | 2026-12-01 | Woodgrove | Data Intern | 4.0/5 | Applied | no | none | |']);
  const res = await run(s, 'oa', { company: 'Woodgrove', role: 'Data Intern', text: 'Please complete the assessment by December 20 at 11:59 PM CET.', received: '2026-12-15' }, { nowMs: NOW });
  const line = res.lines.find((l) => l.startsWith('oa: Woodgrove'));
  assert.match(line, /due 2026-12-20 23:59 CET \(zone not converted: check the zone in the mail\)/);
  assert.doesNotMatch(line, /your time/);
  const ev = res.events.find((e) => /^OA due/.test(e.title));
  assert.doesNotMatch(ev.description, /your time/);
  assert.match(ev.description, /check the zone in the mail/);
});

test('r5 fix zones: an invite time in an unknown zone is asked, never pended for a one-word confirm', async (t) => {
  const s = setup(t, ['| 4 | 2026-12-01 | Woodgrove | Data Intern | 4.0/5 | Applied | no | none | |']);
  const res = await run(s, 'invite', { company: 'Woodgrove', role: 'Data Intern', text: 'Could you do a 30-minute call on December 18 at 2:00 PM CET?' }, { nowMs: NOW });
  assert.ok(res.lines.some((l) => /^ask: interview Woodgrove, Data Intern at 2026-12-18 14:00 CET, 30 minutes .*zone not converted: check the zone in the mail/.test(l)), res.lines.join('\n'));
  assert.ok(!res.lines.some((l) => /^proposal: interview/.test(l) || /your time \(/.test(l)), res.lines.join('\n'));
  const confirm = await run(s, 'confirm', { company: 'Woodgrove' }, { nowMs: NOW });
  assert.deepEqual(confirm.lines, ['confirm: no pending interview to confirm']);
});

// ---- 3. claim words ----

test('r5 fix resume: a claim word the posting uses is refused; plain style words still pass', () => {
  const src = 'Built a Python scheduling tool used by 3 teams';
  const posting = 'Join national teams of senior directors; own the budget and revenue reporting. We want collaborating, high-performance engineers.';
  const opts = { posting, cv: `# CV\n- ${src}\n`, common: COMMON_WORDS, id: 'a' };
  const added = (text) => checkClaims(src, text, opts).filter((p) => p.kind === 'posting-term-added').map((p) => p.value);
  assert.deepEqual(added('Built a Python scheduling tool used by 3 national teams'), ['national']);
  assert.deepEqual(added('Built a Python budget and revenue reporting tool'), ['budget', 'revenue']);
  assert.deepEqual(added('Built a Python scheduling tool used by 3 teams of senior directors'), ['senior', 'directors']);
  assert.deepEqual(added('Built a Python scheduling tool used by 3 teams, collaborating with them'), []);
  assert.deepEqual(added('Built a high-performance Python scheduling tool used by 3 teams'), []);
  // The copy resume-tailor runs refuses the same rewrites.
  const bank = new Map([['a', { text: src }]]);
  const rt = (text) => checkRewrites([{ id: 'a', text }], bank, opts);
  for (const text of ['Built a Python scheduling tool used by 3 national teams', 'Built a Python budget and revenue reporting tool', 'Built a Python scheduling tool used by 3 teams of senior directors']) assert.equal(rt(text).passed.has('a'), false, text);
  assert.ok(rt('Built a high-performance Python scheduling tool used by 3 teams, collaborating with them').passed.has('a'));
});

// ---- 4. receipts ----

test('r5 fix receipts: next-step mail with receipt wording is not a plain receipt', () => {
  for (const text of [
    "Thanks for applying! We'd love to move you forward to the next round. Our recruiter may contact you this week.",
    'Thank you for applying. The hiring team would like to speak with you. A recruiter may contact you shortly.',
    "We'd like to set up a call. If selected for the final round, we may contact you.",
    'Thanks for applying. Could you hop on a call with our team?',
  ]) assert.equal(receiptMail(text), false, text);
  assert.equal(receiptMail('Thank you for applying. We received your application and will review it. If selected, we may contact you.'), true);
});

// ---- 5. letter paraphrase ----

test('r5 fix letter: a first-person sentence keeps the fact words it shares, so the gate reads them', () => {
  const fact = 'Acme builds payment infrastructure for small businesses';
  const mine = 'My background includes payment infrastructure for small businesses at Stripe.';
  assert.equal(withoutLetterFact(mine, fact), mine);
  assert.equal(withoutLetterFact('We shipped payment infrastructure for small businesses.', fact), 'We shipped payment infrastructure for small businesses.');
  const third = 'The company builds payment infrastructure for small businesses.';
  assert.doesNotMatch(withoutLetterFact(third, fact), /payment|infrastructure/);
});

// ---- 6. inbox pass ----

test('r5 fix inbox pass: a failed sample harvest is one digest line and the pass goes on', async () => {
  const r = makeInboxRoot();
  try {
    r.write('config/profile.yml', 'candidate: [unclosed\n');
    const reject = msg('o-501', 'Northwind Robotics Recruiting <recruiting@northwindrobotics.example.com>', 'Update on your application', 'We have decided to move forward with other candidates for this role.');
    const classifier = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'rejection', usage: { input_tokens: 10, output_tokens: 1 } });
    const claude = (args) => (args.includes('stream-json') ? claudeStream({ answer: answerText([reject]) }) : classifier);
    const { result } = await runPass(r, { inboxPass, handlers: { claude } });
    assert.equal(result.ok, true);
    assert.match(r.read(digestFile), /address sample harvest failed \(/);
    assert.equal(r.exists('data/.student-inbox-last-pass'), true, 'the window moved: the pass finished');
  } finally {
    r.cleanup();
  }
});

test('r5 fix inbox pass: mail from a ghost-closed company still gives address samples', async () => {
  const r = makeInboxRoot();
  try {
    r.write('data/applications.md', [...HEAD, '| 1 | 2026-05-01 | Example | Data Intern | 4.0/5 | Rejected | no | none | ghosted: no reply 46 days |', ''].join('\n'));
    r.write('data/status-log.tsv', '1\t2026-09-20\tApplied\tRejected\tauto\tghosted\n');
    const mail = msg('o-502', 'Jordan Placeholder <jordan.placeholder@example.com>', 'Checking in', 'Casey Stub <casey.stub@example.com> will reach out about next steps.');
    const classifier = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'other', usage: { input_tokens: 10, output_tokens: 1 } });
    const claude = (args) => (args.includes('stream-json') ? claudeStream({ answer: answerText([mail]) }) : classifier);
    await runPass(r, { inboxPass, handlers: { claude } });
    const samples = r.exists(`data/${SAMPLES_FILE}`) ? r.read(`data/${SAMPLES_FILE}`) : '';
    assert.match(samples, /jordan\.placeholder@example\.com/);
  } finally {
    r.cleanup();
  }
});

// ---- 7. research stub ----

test('r5 fix prep: a research stub the student filled in is the prep pack research note', async (t) => {
  const s = setup(t, ['| 4 | 2026-12-01 | Woodgrove | Data Intern | 4.0/5 | Applied | no | none | |']);
  await run(s, 'invite', { company: 'Woodgrove', role: 'Data Intern', text: 'Can we talk?' }, { nowMs: NOW });
  const file = join(s.data, 'prep', 'research-woodgrove.md');
  const stub = readFileSync(file, 'utf8');
  assert.equal(researchStubFilled(stub), false);
  writeFileSync(file, `${stub}Woodgrove makes route software (their site).\n`);
  const again = await run(s, 'invite', { company: 'Woodgrove', role: 'Data Intern', text: 'Can we talk?' }, { nowMs: NOW });
  assert.match(again.prep.text, new RegExp(`- Note: ${file.replace(/[.\\/]/g, (c) => `\\${c}`)}`));
  assert.doesNotMatch(again.prep.text, /No research note yet/);
  assert.equal(researchStubFilled(researchStubText({ company: 'Woodgrove' })), false);
  assert.equal(researchStubFilled(''), false);
});

// ---- 8. round length ----

test('r5 fix length: a lead time or a test length is not the round length', () => {
  assert.equal(interviewMinutes('30 minutes before the interview, join the lobby'), null);
  assert.equal(interviewMinutes('the assessment is 90 minutes long, followed by a call'), null);
  assert.equal(interviewMinutes('Please arrive 15 minutes early for your interview'), null);
  assert.equal(interviewMinutes('The take-home takes 2 hours; then a 45-minute interview'), 45);
  assert.equal(interviewMinutes('a 30-minute phone screen'), 30);
});

// ---- could items ----

test('r5 fix ping: the push URL is read from <root>/.env, where setup writes it', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'r5-ping-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, 'elsewhere', 'student-data');
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(root, '.env'), 'STUDENT_PUSH_URL=https://push.example.com/topic\n');
  const calls = [];
  const res = await ping({ dataDir, root, config: { outreach: { ping: 'push', ping_push_url_env: 'STUDENT_PUSH_URL' } }, kind: 'due', line: 'x', env: {}, fetchFn: async (url) => (calls.push(url), { ok: true }) });
  assert.equal(res.pushed, true);
  assert.deepEqual(calls, ['https://push.example.com/topic']);
});

test('r5 fix setup: --push-url with no config/student.yml says it was not saved', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'r5-setup-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const said = [];
  await setupFlow({ paths: { root, dataDir: join(root, 'data') }, flags: { slotCmd: '', pushUrl: 'https://push.example.com/topic' }, today: '2026-12-15', deps: { say: (l) => said.push(String(l)) } });
  assert.ok(said.some((l) => /push URL was not saved: config\/student\.yml does not exist yet/.test(l)), said.join('\n'));
  assert.equal(existsSync(join(root, '.env')), false);
});

test('r5 fix contacts: an evening search in a US zone counts as today for the same-day faceted search', () => {
  // 2026-12-15 19:30 Pacific is 2026-12-16 03:30 UTC.
  const ts = '2026-12-16T03:30:00.000Z';
  const args = { queue: [{ company: 'Example' }], companyIds: new Set(['example']), nowMs: Date.parse(ts) + 60000, today: '2026-12-15', tz: PT, actionRows: [{ ts, action: 'linkedin.contact_search', company: 'Example', detail: '' }], readRows: [{ date: '2026-12-15', company: 'Example', page: '1' }] };
  assert.deepEqual(dueCompanies(args), ['Example']);
});

test('r5 fix story bank: a Relevant Coursework section seeds no story', () => {
  const cv = ['# Riley Example', '', '## Relevant Coursework', '- Data Structures, Algorithms and Operating Systems', '', '## Work History', '- Built a Python pipeline that cut report time from 3 hours to 20 minutes', ''].join('\n');
  const bank = seedStoryBank(cv, '2026-12-15');
  assert.doesNotMatch(bank, /Data Structures/);
  assert.match(bank, /Built a Python pipeline/);
});
