// Review 2026-12-14 group g6: the first-message ask check, interviewers kept out of outreach-day, the reply rules for a
// busy reply and a question about a referral, the LinkedIn card's Pending read on its control lines, a refused LinkedIn
// item no longer blocking the items behind it, the inbox pass reaching back to its last pass, one rule for Indeed's
// relayed replies and job alerts, and the cybersecurity preset's USAJOBS feed. Synthetic names and example links only.
//
// Run:  node --test tests/scripts/review-fix-2026-12-14-g6.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { serializeTsv } from '../../lib/tsv.mjs';
import { writeBatches } from '../../lib/batch-file.mjs';
import { classifyMail } from '../../lib/mail-classify.mjs';
import { presetFeedPlugins } from '../../lib/ingest.mjs';
import { loadMerged } from '../../lib/presets.mjs';
import { contactRecords } from '../../lib/outreach-state.mjs';
import { parseAlertEmail } from '../../lib/shared/alert-parsers.mjs';
import { profileProblem } from '../../lib/shared/linkedin-send.mjs';
import { checkEmail, checkLinkedIn, hasFirstMessageAsk, hasReplyAsk } from '../../lib/shared/outreach-text.mjs';
import { replyEvent } from '../../lib/shared/reply-watch.mjs';
import { alertPlan, formatPlan } from '../../scripts/alert-plan.mjs';
import { inboxPass } from '../../scripts/inbox-pass.mjs';
import { main as linkedinSend } from '../../scripts/linkedin-send.mjs';
import { FOUND_FILE, FOUND_HEADER, planDay } from '../../scripts/outreach-day.mjs';
import { main as replyWatch } from '../../scripts/reply-watch.mjs';
import { DAY, makePack, readLog } from '../helpers/budget-harness.mjs';
import { NOW, answerText, claudeStream, digestOf, handshakeAlert, makeInboxRoot, runPass, staging } from '../helpers/inbox-harness.mjs';
import { A, ACME, C, OB, approve, connectCheck, out } from '../helpers/outreach-harness.mjs';
import { makeRoot } from '../helpers/script-harness.mjs';

// ---- OU-1: a referral asked for with an adjective or "an" in front ----

test('OU-1 an internal or employee referral ask is caught in a first message and a reply; plain statements still pass', () => {
  const asks = [
    "I'm hoping for an internal referral for the SWE intern role.",
    'Would an employee referral be possible for the data role?',
    'Could you give me an internal referral for the role?',
    "I'd really appreciate an employee referral.",
    'Would you be open to an internal referral?',
    'Any chance of an employee referral?',
  ];
  for (const t of asks) {
    assert.equal(hasFirstMessageAsk(t), true, t);
    assert.equal(hasReplyAsk(t), true, t);
  }
  const notAsks = [
    'I got an internal referral from my professor last year.',
    'Could you tell me how your employee referral program works?',
    'Your internal referral bonus post was a fun read.',
    'What do you enjoy most about the team?',
  ];
  for (const t of notAsks) assert.equal(hasFirstMessageAsk(t), false, t);
  const text = "Hi Sam, I loved your talk on search infra. I'm hoping for an internal referral for the SWE intern role. What does your team work on?";
  assert.ok(checkLinkedIn({ kind: 'advice', text }).some((p) => /first message is a warm opener/.test(p)));
  assert.ok(checkLinkedIn({ kind: 'reply', text }).some((p) => /a reply answers what they wrote/.test(p)));
  const body = `${'I study computer science at State University and enjoyed reading about your team. '.repeat(3)}Could you give me an internal referral for the role?`;
  assert.ok(checkEmail({ kind: 'intro', subject: 'Hello from a student', body, first: true }).some((p) => /first message is a warm opener/.test(p)));
});

// ---- OU-2: interviewers are never a same-day or referral-ask target of outreach-day ----

test('OU-2 outreach-day plans no same-day message or referral ask to an interviewer; another contact still gets one', () => {
  const nowMs = Date.parse('2026-12-03T14:00:00Z');
  const rows = (name, type) => [
    { date: '2026-11-20', company: ACME, name, stage: type, type, role: '' },
    { date: '2026-11-21', company: ACME, name, stage: 'connect' },
    { date: '2026-11-22', company: ACME, name, stage: 'accepted' },
  ];
  const queue = [{ company: ACME, title: 'Software Engineering Intern', url: 'https://boards.greenhouse.io/acme/jobs/4000001' }];
  const plan = (contactRows) => planDay({ queue, found: [], records: contactRecords(contactRows, []), contactRows, config: { daily_target: 2 }, nowMs, limits: { connect: 4, message: 10, email: 10 } });
  const iv = plan(rows('Dana Example', 'interviewer'));
  assert.deepEqual(iv.jobs.filter((j) => j.contact?.name === 'Dana Example'), [], JSON.stringify(iv.jobs));
  const peer = plan(rows('Pat Example', 'peer'));
  assert.deepEqual(peer.jobs.map((j) => [j.contact?.name, j.kind]), [['Pat Example', 'same-day']]);
});

// ---- OU-3: a busy reply is no rejection and a question about a referral is no referral made ----

test('OU-3 "Unfortunately, we are slammed" is no rejection and a question about a referral is no referral made', () => {
  const ev = (text) => replyEvent({ from: 'Riley Sample <riley.sample@example.com>', subject: 'Re: hello', text });
  assert.equal(ev("Hey! Unfortunately, we're slammed this week. Can we talk next week?"), 'question');
  assert.equal(ev('Is your referral in? Let me know which role.'), 'question');
  assert.equal(ev('Was your referral submitted by someone else already?'), 'question');
  assert.equal(ev('Let me know once your referral is in and I will look.'), 'other');
  // True positives still fire.
  assert.equal(ev('Unfortunately, we have decided to move forward with other candidates.'), 'rejection');
  assert.equal(ev("Unfortunately, we won't be moving forward with your application."), 'rejection');
  assert.equal(ev('Unfortunately, we are unable to offer you a position at this time.'), 'rejection');
  assert.equal(ev('Unfortunately we went with another candidate for this role.'), 'rejection');
  assert.equal(ev('My referral is in! You should hear from the recruiter soon.'), 'referral-made');
  assert.equal(ev('Referral submitted for the intern role.'), 'referral-made');
  assert.equal(ev("I've referred you for the role."), 'referral-made');
  assert.equal(ev("I've referred you, you should get an email when the system processes it."), 'referral-made');
});

test('OU-3 a question about a referral writes no referred row and drafts no thank-you for a referral', async () => {
  const r = makeRoot({ config: 'outreach:\n  school: "State University"\n' });
  try {
    r.write('cv.md', '# Sam Placeholder\n\n- Built a Python service\n');
    const sent = [{ ts: '2026-12-01T15:00:00Z', date: '2026-12-01', session: 's', action: 'gmail.send', target: 'Riley Sample', company: 'Example Robotics', approval: 'send all', detail: 'email=riley.sample@example.com;batch=b1;item=1' }];
    writeFileSync(join(r.data, 'action-log.tsv'), serializeTsv(['ts', 'date', 'session', 'action', 'target', 'company', 'approval', 'detail'], sent));
    const input = join(r.root, 'inbox.json');
    writeFileSync(input, JSON.stringify([{ id: 'm1', ts: '2026-12-03T14:00:00Z', from: 'Riley Sample <riley.sample@example.com>', subject: 'Re: State University student', text: 'Is your referral in? Let me know which role.' }]));
    const lines = [];
    const headless = async () => ({ text: JSON.stringify({ drafts: [{ id: '1', subject: 'Re: hello', body: 'Thank you for asking. I have not applied yet, and I would love to hear which role you think fits best.' }] }) });
    const code = await replyWatch(['poll', '--input', input, '--root', r.root, '--data-dir', r.data, '--today', '2026-12-03'], { say: (l) => lines.push(l), nowFn: () => new Date('2026-12-03T15:00:00Z'), headless });
    assert.equal(code, 0, lines.join('\n'));
    const contacts = r.exists('data/contacts.tsv') ? r.read('data/contacts.tsv') : '';
    assert.doesNotMatch(contacts, /referred/, contacts);
  } finally {
    r.cleanup();
  }
});

// ---- OU-4: Pending read on the card's control lines only ----

test('OU-4 "pending" in a headline refuses neither a message nor a connection request; a Pending control still does', () => {
  const page = (card) => ({ text: `Home My Network Messaging\nContact Alpha\n${card}\nAbout\nPeople also viewed\nSam Other Connect Pending` });
  assert.equal(profileProblem('linkedin.message', page('PhD candidate | Patent pending sensor work\n· 1st\nMessage More'), 'Contact Alpha'), null);
  assert.equal(profileProblem('linkedin.message', page('Software Engineer (security clearance pending)\n· 1st\nMessage More'), 'Contact Alpha'), null);
  assert.equal(profileProblem('linkedin.connect', page('PhD candidate | Patent pending sensor work\n· 2nd\nConnect Message More'), 'Contact Alpha'), null);
  assert.match(profileProblem('linkedin.connect', page('Engineer\n· 2nd\nPending Message More'), 'Contact Alpha'), /already pending/);
  assert.match(profileProblem('linkedin.message', page('Engineer\n· 2nd\nPending More'), 'Contact Alpha'), /Connect or Pending/);
});

// ---- AI-2: a refused item does not block the items behind it ----

const slug = (name) => name.toLowerCase().replace(/[^a-z]+/g, '-');
const URL_OF = (name) => `https://www.linkedin.com/in/example-${slug(name)}/`;
const ITEMS = [
  { company: ACME, role: `${A} (connect, no note)`, action: 'connect', channel: 'linkedin', target: A, message: '', score: null, link: '' },
  { company: 'Initech Example', role: `${C} (connect, no note)`, action: 'connect', channel: 'linkedin', target: C, message: '', score: null, link: '' },
];
async function sendPack() {
  const p = await makePack({ config: 'outreach:\n  linkedin_risk_ack: "2026-12-07"\n' });
  const [id] = writeBatches(p.dataDir, { date: DAY, kind: 'outreach', items: ITEMS });
  assert.equal(id, OB);
  const found = [A, C].map((name, i) => ({ found: '2026-02-01', company: ITEMS[i].company, name, headline: 'Engineer', degree: '2', mutual: '0', email: '', email_source: '', profile_url: URL_OF(name), timezone: '', source: 'web' }));
  writeFileSync(join(p.dataDir, FOUND_FILE), serializeTsv(FOUND_HEADER, found));
  approve(p, '1,2');
  return p;
}
async function send(p, args) {
  const said = [];
  const code = await linkedinSend([...args, '--root', p.root, '--data-dir', p.dataDir, '--today', DAY], { say: (l) => said.push(String(l)), fetchFn: async () => ({ ok: true }) });
  return { code, text: said.join('\n') };
}
const cardPage = (p, tag, name, card) => {
  const file = join(p.root, `page-${tag}.txt`);
  writeFileSync(file, `Home My Network Jobs Messaging Notifications\n${name}\nEngineer at Somewhere\n${card}\nAbout\nPeople also viewed\nSam Other Connect`);
  return file;
};

test('AI-2 a connect refused on a 1st-degree card is closed out and next moves on to the item behind it', async () => {
  const p = await sendPack();
  try {
    const first = await send(p, ['next', '--pending', '40']);
    assert.match(first.text, /next is item 1 /, first.text);
    const pend = await send(p, ['pending', '--batch-id', OB, '--item', '1', '--url', URL_OF(A), '--page-file', cardPage(p, 'a', A, '· 1st\nMessage More'), '--pending', '40']);
    assert.equal(pend.code, 3, pend.text);
    assert.match(pend.text, /already a 1st-degree connection/);
    const next = await send(p, ['next', '--pending', '40']);
    assert.equal(next.code, 0, next.text);
    assert.match(next.text, /next is item 2 /, next.text);
    assert.ok((await readLog(p)).some((r) => r.action === 'linkedin.closed'), 'the closed-out item is in the action log');
    const check = connectCheck(p, A, ACME, 1);
    assert.notEqual(check.status, 0, `a closed item cannot be sent: ${out(check)}`);
  } finally {
    p.cleanup();
  }
});

test('AI-2 another page refusal skips the item for today only, so next names the item behind it', async () => {
  const p = await sendPack();
  try {
    const pend = await send(p, ['pending', '--batch-id', OB, '--item', '1', '--url', URL_OF(A), '--page-file', cardPage(p, 'a', A, '· 2nd\nPending More'), '--pending', '40']);
    assert.equal(pend.code, 3, pend.text);
    const next = await send(p, ['next', '--pending', '40']);
    assert.equal(next.code, 0, next.text);
    assert.match(next.text, /item 1 .*skipped for today/, next.text);
    assert.match(next.text, /next is item 2 /, next.text);
    const tomorrow = [];
    await linkedinSend(['next', '--pending', '40', '--root', p.root, '--data-dir', p.dataDir, '--today', '2026-03-11'], { say: (l) => tomorrow.push(String(l)) });
    assert.match(tomorrow.join('\n'), /next is item 1 /, 'the next day the item is tried again');
  } finally {
    p.cleanup();
  }
});

// ---- SC-1: the inbox pass reaches back to its last pass, up to 7 days ----

test('SC-1 with the last pass 3 days ago the search starts at that pass and its mail is staged', async () => {
  const r = makeInboxRoot();
  try {
    const last = NOW - 3 * 86400000;
    r.write('data/.student-inbox-last-pass', String(last));
    const old = { ...handshakeAlert('a-old'), date: new Date(NOW - 2.5 * 86400000).toISOString() };
    const { calls } = await runPass(r, { inboxPass, handlers: { claude: () => claudeStream({ answer: answerText([old]) }) } });
    assert.ok(String(calls.claude[0].opts.input).includes(`after:${(last - 3600000) / 1000}`), 'the search starts an hour before the last pass');
    assert.ok(staging(r).includes('https://app.joinhandshake.com/jobs/8800123'), `the 2.5-day-old alert is staged: ${digestOf(r)}`);
  } finally {
    r.cleanup();
  }
});

test('SC-1 the search never reaches back more than 7 days', async () => {
  const r = makeInboxRoot();
  try {
    r.write('data/.student-inbox-last-pass', String(NOW - 20 * 86400000));
    const { calls } = await runPass(r, { inboxPass });
    assert.ok(String(calls.claude[0].opts.input).includes(`after:${(NOW - 7 * 86400000) / 1000}`));
  } finally {
    r.cleanup();
  }
});

// ---- PI-2 / FX-D1: one rule for Indeed relays and Indeed job alerts ----

const at = (local, domain) => [local, domain].join('@');
const ctx = { assessmentDomains: [], companies: [{ name: 'Acme' }] };
const REPLY_BODY = "Hi Jane,\n\nThanks for applying to the Data Intern role at Acme.\nWe would like to schedule an interview with you next week.\n\nBest,\nJane Doe";
const ALERT_BODY = 'Data Intern\nContoso\nAustin, TX\n\nAnalyst Intern\nFabrikam\nRemote';
const ALERT_LINKS = ['https://www.indeed.com/rc/clk?jk=0123456789abcdef&from=ja', 'https://www.indeed.com/rc/clk?jk=fedcba9876543210&from=ja'];

test('PI-2 a recruiter reply relayed from any indeedemail.com address is an outcome, not an alert', () => {
  for (const local of ['jane.doe.a1b2c3', 'noreply', 'acme-7f3a2c', 'reply-abc']) {
    const m = { id: local, from: `Jane Doe <${at(local, 'indeedemail.com')}>`, subject: 'Interview request from Acme', snippet: 'We would like to schedule an interview', text: REPLY_BODY };
    assert.equal(classifyMail(m, ctx).kind, 'interview', local);
    assert.deepEqual(parseAlertEmail(m).jobs, [], `no junk alert rows from ${local}`);
  }
});

test('FX-D1 a real Indeed job alert from indeedemail.com still stages its jobs', () => {
  const m = { id: 'a', from: `Indeed <${at('noreply', 'indeedemail.com')}>`, subject: 'New jobs for you', snippet: 'Jobs for you.', text: ALERT_BODY, links: ALERT_LINKS };
  const c = classifyMail(m, ctx);
  assert.equal(c.kind, 'alert');
  assert.deepEqual(c.jobs.map((j) => j.company), ['Contoso', 'Fabrikam']);
  assert.equal(parseAlertEmail(m).jobs.length, 2);
  const given = classifyMail({ id: 'g', from: `Indeed <${at('alert', 'indeedemail.com')}>`, subject: 'New jobs', snippet: 'Jobs for you.', jobs: [{ title: 'Data Intern', company: 'Contoso', site: 'indeed' }] }, ctx);
  assert.equal(given.kind, 'alert', "a reader's jobs array keeps an alert an alert");
});

// ---- LS-1: the cybersecurity preset turns on the pack's USAJOBS feed ----

test('LS-1 the cybersecurity preset asks for the usajobs feed, which runs once the student enables it', () => {
  const r = makeRoot();
  try {
    mkdirSync(join(r.root, 'config'), { recursive: true });
    writeFileSync(join(r.root, 'config', 'plugins.yml'), 'plugins:\n  usajobs:\n    enabled: true\n');
    assert.deepEqual(presetFeedPlugins({ root: r.root, presets: ['cybersecurity'] }), ['usajobs']);
  } finally {
    r.cleanup();
  }
  const merged = loadMerged(['cybersecurity']);
  const plan = formatPlan(alertPlan({ config: { presets: ['cybersecurity'], locations: ['Austin, TX'] }, archetypes: ['security analyst'], merged })).join('\n');
  assert.doesNotMatch(plan, /Upstream|HiringPath/, plan);
  assert.match(plan, /USAJOBS saved search/);
  assert.match(plan, /usajobs\.gov\/search\/results\/\?k=student%20cybersecurity/);
  assert.doesNotMatch(JSON.stringify(merged.sources.alerts), /Upstream|HiringPath/);
});
