// Review 2026-12-15 group g4: a connection request closed as already connected marks the person connected (OU-1); an
// address that is not the saved profile is skipped for today, and a saved member-id link that redirects to the person's
// own address is taken (OU-2, AI-5); "check my inbox" reads back to the last read and says what it skipped (OU-3); an
// interviewer's second reply is answered (OU-4); an interviewer found under another spelling of the company gets no cold
// connect (OU-5); a tracked company's interview invite is answered once (OU-6); -ing asks and "nominate me" in a first
// message (OU-7); Indeed alert copy with no jobs is no relay (AI-1); a question about a closed posting closes nothing
// (FX-3). Synthetic names and example links only.
//
// Run:  node --test tests/scripts/review-fix-2026-12-15-g4.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { serializeTsv } from '../../lib/tsv.mjs';
import { writeBatches } from '../../lib/batch-file.mjs';
import { classifyMail } from '../../lib/mail-classify.mjs';
import { contactRecords } from '../../lib/outreach-state.mjs';
import { indeedRelayed } from '../../lib/shared/alert-parsers.mjs';
import { sameProfile } from '../../lib/shared/linkedin-send.mjs';
import { hasFirstMessageAsk } from '../../lib/shared/outreach-text.mjs';
import { replyEvent } from '../../lib/shared/reply-watch.mjs';
import { main as inboxMain } from '../../scripts/inbox.mjs';
import { main as linkedinSend } from '../../scripts/linkedin-send.mjs';
import { FOUND_FILE, FOUND_HEADER, planDay } from '../../scripts/outreach-day.mjs';
import { outreachState } from '../../scripts/outreach-state.mjs';
import { main as replyWatch } from '../../scripts/reply-watch.mjs';
import { DAY, LOG_HEADER, makePack, readLog } from '../helpers/budget-harness.mjs';
import { A, ACME, C, OB, approve } from '../helpers/outreach-harness.mjs';
import { line, makeRoot, pipelineText } from '../helpers/script-harness.mjs';

// ---- OU-7: -ing asks and "nominate me" ----

test('OU-7 an -ing verb after an ask frame and "nominate me" are asks in a first message; advice and statements still pass', () => {
  const asks = [
    'Would you be open to submitting my resume through your referral portal?',
    'Would you mind sharing my resume with the hiring manager?',
    'Would you be open to sending my profile over to the recruiter?',
    'Could you nominate me for the internship?',
    'Would you consider forwarding my application to the team?',
    'Would you be willing to forward my application to the team?',
    'Do you think you could pass my resume along to the recruiting team?',
  ];
  for (const t of asks) assert.equal(hasFirstMessageAsk(t), true, t);
  const fine = [
    "I'm submitting my resume today for the Intern role.",
    'What should I check before submitting my application?',
    'My professor nominated me for a research award last year.',
    'Would you mind sharing what your first month on the team looked like?',
    'I am sending my application today. What do you enjoy about the team?',
  ];
  for (const t of fine) assert.equal(hasFirstMessageAsk(t), false, t);
});

// ---- FX-3: a question about the posting is no closed posting ----

test('FX-3 a question repeating a closed-posting phrase is a question; a statement still closes the posting', () => {
  const ev = (text) => replyEvent({ from: 'Riley Sample <riley.sample@example.com>', subject: 'Re: hello', text });
  assert.equal(ev('The intern role has been filled? I thought it was open'), 'question');
  assert.equal(ev('Has the position been filled? I saw it on the board yesterday.'), 'question');
  assert.equal(ev('The role has been filled, sorry. Happy to keep in touch though.'), 'posting-closed');
  assert.equal(ev('Thanks for reaching out. The position was filled last week. Any questions for me?'), 'posting-closed');
  assert.equal(ev('We are no longer accepting applications for this role.'), 'posting-closed');
});

// ---- AI-1: Indeed alert copy with no jobs is no relay ----

const at = (local, domain) => [local, domain].join('@');

test('AI-1 an Indeed alert whose copy mentions an interview stays an alert when the reader gave it no jobs; relays stay relays', () => {
  const alert = { from: `Indeed <${at('alert', 'indeedemail.com')}>`, subject: 'Schedule an interview directly from Indeed', snippet: 'Acme is hiring a Data Analyst in Austin, TX. Book a call with the hiring team.', jobs: [], links: [] };
  assert.equal(indeedRelayed(alert), false);
  assert.equal(indeedRelayed({ ...alert, subject: 'Jobs for you', snippet: 'Contoso is hiring.' }), false);
  assert.notEqual(classifyMail({ id: 'a1', date: '2026-12-14T10:00:00Z', ...alert }, { assessmentDomains: [], companies: [{ name: 'Acme' }] }).kind, 'outcome');
  // Relays keep their reading, with or without jobs.
  assert.equal(indeedRelayed({ from: `Jane Doe <${at('jane.doe.a1b2c3', 'indeedemail.com')}>`, subject: 'Interview request from Acme', snippet: 'We would like to schedule an interview.', jobs: [], links: [] }), true);
  assert.equal(indeedRelayed({ from: `Acme <${at('reply-abc123', 'indeedemail.com')}>`, subject: 'Jobs for you', snippet: '', jobs: [], links: [] }), true);
  assert.equal(indeedRelayed({ from: `Acme <${at('acme', 'indeedemail.com')}>`, subject: 'Following up', snippet: 'Hi Sam, are you free on Tuesday?', jobs: [], links: [] }), true);
  assert.equal(indeedRelayed({ from: `Acme <${at('acme', 'indeedemail.com')}>`, subject: 'Acme is hiring', snippet: 'Thanks for applying to the Data Intern role. We would like to invite you to interview.', jobs: [], links: [] }), true);
});

// ---- OU-1, OU-2: linkedin-send pending ----

const slug = (name) => name.toLowerCase().replace(/[^a-z]+/g, '-');
const URL_OF = (name) => `https://www.linkedin.com/in/example-${slug(name)}/`;
const ITEMS = [
  { company: ACME, role: `${A} (connect, no note)`, action: 'connect', channel: 'linkedin', target: A, message: '', score: null, link: '' },
  { company: 'Initech Example', role: `${C} (connect, no note)`, action: 'connect', channel: 'linkedin', target: C, message: '', score: null, link: '' },
];
async function sendPack(urls = {}) {
  const p = await makePack({ config: 'outreach:\n  linkedin_risk_ack: "2026-12-07"\n' });
  const [id] = writeBatches(p.dataDir, { date: DAY, kind: 'outreach', items: ITEMS });
  assert.equal(id, OB);
  const found = [A, C].map((name, i) => ({ found: '2026-02-01', company: ITEMS[i].company, name, headline: 'Engineer', degree: '2', mutual: '0', email: '', email_source: '', profile_url: urls[name] ?? URL_OF(name), timezone: '', source: 'web' }));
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

test('OU-1 a connection request closed as already connected records the person as connected, so a warm opener is due', async () => {
  const p = await sendPack();
  try {
    const pend = await send(p, ['pending', '--batch-id', OB, '--item', '1', '--url', URL_OF(A), '--page-file', cardPage(p, 'a', A, '· 1st\nMessage More'), '--pending', '40']);
    assert.equal(pend.code, 3, pend.text);
    assert.match(pend.text, /recorded as connected/);
    const log = await readLog(p);
    assert.ok(log.some((r) => r.action === 'linkedin.closed' && r.target === A));
    assert.ok(log.some((r) => r.action === 'linkedin.connected' && r.target === A && r.company === ACME), 'the person is recorded as connected');
    assert.ok(!log.some((r) => r.action === 'linkedin.accept'), 'no request was sent, so none is logged as accepted (QR1B-2)');
    const state = await outreachState(p.dataDir, Date.parse(`${DAY}T20:00:00Z`));
    assert.deepEqual(state.due.filter((d) => d.name === A).map((d) => d.action), ['warm-opener'], JSON.stringify(state.due));
  } finally {
    p.cleanup();
  }
});

test('OU-2 an address that is not the saved profile is skipped for today, so next moves on to the item behind it', async () => {
  const p = await sendPack();
  try {
    const pend = await send(p, ['pending', '--batch-id', OB, '--item', '1', '--url', 'https://www.linkedin.com/in/someone-else-42/', '--page-file', cardPage(p, 'a', A, '· 2nd\nConnect Message More'), '--pending', '40']);
    assert.equal(pend.code, 3, pend.text);
    assert.match(pend.text, /not the saved profile .*skipped for today/);
    assert.ok((await readLog(p)).some((r) => r.action === 'linkedin.skipped'), 'the refusal is recorded');
    const next = await send(p, ['next', '--pending', '40']);
    assert.equal(next.code, 0, next.text);
    assert.match(next.text, /next is item 2 /, next.text);
  } finally {
    p.cleanup();
  }
});

test("OU-2 a saved member-id link that lands on the person's own address is taken; another person's page is not", async () => {
  const saved = 'https://www.linkedin.com/in/ACoAABcdEfGh123/';
  const card = (name) => ({ url: 'https://www.linkedin.com/in/contact-alpha-42/', text: `Home\n${name}\nEngineer\n· 2nd\nConnect More\nAbout` });
  assert.equal(sameProfile('https://www.linkedin.com/in/acoaabcdefgh123/', card(A), A), true);
  assert.equal(sameProfile('https://www.linkedin.com/in/acoaabcdefgh123/', card('Somebody Else'), A), false);
  assert.equal(sameProfile(URL_OF(A), card(A), A), false, 'a saved vanity address is never swapped for another one');
  const p = await sendPack({ [A]: saved });
  try {
    const pend = await send(p, ['pending', '--batch-id', OB, '--item', '1', '--url', 'https://www.linkedin.com/in/contact-alpha-42/', '--page-file', cardPage(p, 'a', A, '· 2nd\nConnect Message More'), '--pending', '40']);
    assert.equal(pend.code, 0, pend.text);
    assert.match(pend.text, /Stay on https:\/\/www\.linkedin\.com\/in\/contact-alpha-42\//);
  } finally {
    p.cleanup();
  }
});

// ---- OU-5: interviewer found under another spelling of the company ----

test('OU-5 an interviewer saved at "Acme Inc" and found at "Acme" gets no cold connect; another person still does', () => {
  const nowMs = Date.parse('2026-12-03T14:00:00Z');
  const contactRows = [{ date: '2026-11-20', company: 'Acme Inc', name: 'Dana Example', stage: 'interviewer', type: 'interviewer', role: '' }];
  const queue = [{ company: 'Acme', title: 'Software Engineering Intern', url: 'https://boards.greenhouse.io/acme/jobs/4000001' }];
  // A software engineer headline: a bare "Engineer" is no engineer lane since ENGINEER names software roles only.
  const person = (name) => ({ found: '2026-12-01', company: 'Acme', name, headline: 'Software Engineer', degree: '2', mutual: '0', email: '', email_source: '', profile_url: '', timezone: '', source: 'web' });
  const plan = (found) => planDay({ queue, found, records: contactRecords(contactRows, []), contactRows, config: { daily_target: 2 }, nowMs, limits: { connect: 4, message: 10, email: 10 } });
  assert.deepEqual(plan([person('Dana Example')]).jobs.map((j) => [j.contact?.name, j.kind]), []);
  assert.deepEqual(plan([person('Pat Example')]).jobs.map((j) => [j.contact?.name, j.kind]), [['Pat Example', 'connect']]);
  const store = { v: 1, oas: [], interviews: [{ company: 'ACME, Inc.', role: 'Intern', state: 'scheduled', interviewers: [{ name: '  Pat   Example ' }] }], offers: [], rejections: [], asked: [] };
  const viaStore = planDay({ queue, found: [person('Pat Example')], records: [], contactRows: [], interviewStore: store, config: { daily_target: 2 }, nowMs, limits: { connect: 4, message: 10, email: 10 } });
  assert.deepEqual(viaStore.jobs, [], 'a name spelled with extra spaces in the after-apply store is the same person');
});

// ---- OU-4, OU-6: reply-watch ----

const LOG = (rows) => serializeTsv(LOG_HEADER, rows.map((r) => ({ session: 's', approval: 'send all', detail: '', ...r })));
const APPS = (company) => `# Applications\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n| 1 | 2026-11-20 | ${company} | Software Engineering Intern | 4.2/5 | Applied | no | none | |\n`;
async function poll(r, message, today) {
  const input = join(r.root, 'inbox.json');
  writeFileSync(input, JSON.stringify([message]));
  const lines = [];
  const calls = [];
  const headless = async ({ prompt }) => {
    calls.push(prompt);
    return { text: JSON.stringify({ drafts: [{ id: '1', subject: 'Re: hello', body: 'Thank you for the note. Tuesday afternoon works well for me, and I am glad to hear more about the team.' }] }) };
  };
  const code = await replyWatch(['poll', '--input', input, '--root', r.root, '--data-dir', r.data, '--today', today], { verify: false, say: (l) => lines.push(l), nowFn: () => new Date(`${today}T15:00:00Z`), headless });
  return { code, text: lines.join('\n'), calls };
}

test("OU-4 an interviewer's second reply is answered with a reply, never left for a referral ask no planner drafts", async () => {
  const r = makeRoot({ config: 'outreach:\n  school: "State University"\n' });
  try {
    r.write('cv.md', '# Sam Placeholder\n\n- Built a Python service\n');
    const dana = at('dana.example', 'acmeexample.com');
    r.write('data/contacts.tsv', serializeTsv(['date', 'company', 'name', 'stage', 'type', 'role'], [{ date: '2026-11-28', company: ACME, name: 'Dana Example', stage: 'interviewer', type: 'interviewer', role: '' }]));
    r.write('data/action-log.tsv', LOG([
      { ts: '2026-12-01T15:00:00Z', date: '2026-12-01', action: 'gmail.send', target: 'Dana Example', company: ACME, detail: `email=${dana};batch=b1;item=1` },
      { ts: '2026-12-02T15:00:00Z', date: '2026-12-02', action: 'linkedin.reply', target: 'Dana Example', company: ACME, approval: '', detail: 'reply=r1' },
      { ts: '2026-12-03T15:00:00Z', date: '2026-12-03', action: 'gmail.send', target: 'Dana Example', company: ACME, detail: `email=${dana};batch=b2;item=1` },
    ]));
    r.write('data/pipeline.md', pipelineText({ pending: [line('https://boards.greenhouse.io/acmeexample/jobs/4000002', ACME, 'Data Intern')] }));
    const res = await poll(r, { id: 'm2', ts: '2026-12-04T14:00:00Z', from: `Dana Example <${dana}>`, subject: 'Re: thank you', text: 'Glad it went well on your side too. What else would you like to know about the team?' }, '2026-12-04');
    assert.equal(res.code, 0, res.text);
    assert.doesNotMatch(res.text, /recommends the referral ask/, res.text);
    assert.equal(res.calls.length, 1, res.text);
    assert.match(res.text, /1 draft\(s\)/, res.text);
  } finally {
    r.cleanup();
  }
});

test("OU-6 an interview invite from a tracked company's own address is left to the inbox step; an untracked one is still answered", async () => {
  for (const tracked of [true, false]) {
    const r = makeRoot({ config: 'outreach:\n  school: "State University"\n' });
    try {
      r.write('cv.md', '# Sam Placeholder\n\n- Built a Python service\n');
      const pat = at('pat.recruiter', 'acmeexample.com');
      r.write('data/action-log.tsv', LOG([{ ts: '2026-12-10T15:00:00Z', date: '2026-12-10', action: 'gmail.send', target: 'Pat Recruiter', company: ACME, detail: `email=${pat};batch=b1;item=1` }]));
      if (tracked) r.write('data/applications.md', APPS(ACME));
      const res = await poll(r, { id: 'm3', ts: '2026-12-14T14:00:00Z', from: `Pat Recruiter <${pat}>`, subject: 'Next steps', text: 'Hi Sam, we would like to schedule an interview with you next week. Please share your availability.' }, '2026-12-14');
      assert.equal(res.code, 0, res.text);
      if (tracked) {
        assert.equal(res.calls.length, 0, res.text);
        assert.match(res.text, /the inbox step answers it/);
      } else {
        assert.equal(res.calls.length, 1, res.text);
      }
    } finally {
      r.cleanup();
    }
  }
});

// ---- OU-3: "check my inbox" reads back to the last read ----

const INVITE = (id, date) => ({ id, from: `Pat Recruiter <${at('pat.recruiter', 'acmeexample.com')}>`, subject: 'Interview invitation', snippet: 'We would like to invite you to interview for the Software Engineering Intern role.', date });
async function inbox(r, messages, extra = []) {
  const input = join(r.root, 'msgs.json');
  writeFileSync(input, JSON.stringify(messages));
  const lines = [];
  const code = await inboxMain(['--backend', 'connector', '--input', input, '--root', r.root, '--data-dir', r.data, '--today', '2026-12-14', ...extra], { runner: async () => ({ code: 0, stdout: '' }), assessmentDomains: [], out: (l) => lines.push(String(l)), classify: async () => 'interview' });
  return { code, text: lines.join('\n') };
}

test('OU-3 a session read reaches back to the last read, up to 7 days, and counts the older mail it skipped', async () => {
  const r = makeRoot({ config: 'presets: []\n' });
  try {
    r.write('config/levers.yml', 'T7: off\n');
    r.write('data/applications.md', APPS(ACME));
    writeFileSync(join(r.data, '.student-inbox-last-read'), `${Date.parse('2026-12-09T15:00:00Z')}\n`);
    const win = await inbox(r, [], ['--window']);
    assert.equal(win.code, 0, win.text);
    assert.match(win.text, new RegExp(`after:${Math.floor((Date.parse('2026-12-09T15:00:00Z') - 3600000) / 1000)}`));
    const res = await inbox(r, [INVITE('i-old', '2026-12-01T15:00:00.000Z'), INVITE('i-1', '2026-12-10T15:00:00.000Z'), INVITE('i-2', '2026-12-13T15:00:00.000Z')]);
    assert.equal(res.code, 0, res.text);
    assert.match(res.text, /inbox: 2 read/, res.text);
    assert.match(res.text, /inbox: 1 message\(s\) dated before 2026-12-09 skipped as older than the read window/, res.text);
    const mark = Number(readFileSync(join(r.data, '.student-inbox-last-read'), 'utf8'));
    assert.equal(mark, Date.parse('2026-12-13T15:00:00.000Z'), 'the read moves its window to the newest mail it read');
    // With no read or pass yet the first read keeps inbox_lookback_days, and the older mail is still counted.
    const fresh = makeRoot({ config: 'presets: []\n' });
    try {
      fresh.write('config/levers.yml', 'T7: off\n');
      fresh.write('data/applications.md', APPS(ACME));
      const first = await inbox(fresh, [INVITE('i-1', '2026-12-10T15:00:00.000Z'), INVITE('i-2', '2026-12-13T15:00:00.000Z')]);
      assert.match(first.text, /inbox: 1 read/, first.text);
      assert.match(first.text, /inbox: 1 message\(s\) dated before .* skipped/, first.text);
      assert.ok(existsSync(join(fresh.data, '.student-inbox-last-read')));
    } finally {
      fresh.cleanup();
    }
  } finally {
    r.cleanup();
  }
});
