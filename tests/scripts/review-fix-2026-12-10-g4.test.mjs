// Review fix 2026-12-10 (fourth review), group G4 outreach (pack side): OUD-01 parity, an alert message that staged no
// job is left unseen for the alert-mail read; OU-03 a referral ask for an email-only contact is
// drafted as an email, OU-04 a pending LinkedIn referral ask counts as asked, OU-08 no connect is drafted for a
// 1st-degree search result, OU-11 the reply the ask stands in for. Synthetic people, companies and mail only; nothing is
// sent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeBatches } from '../../lib/batch-file.mjs';
import { readActionLog } from '../../lib/action-log.mjs';
import { serializeTsv } from '../../lib/tsv.mjs';
import { checkEmail, draftPrompt as sharedPrompt } from '../../lib/shared/outreach-text.mjs';
import { outreachState } from '../../scripts/outreach-state.mjs';
import { assembleDraft, draftJobs, draftPrompt } from '../../scripts/outreach-drafts.mjs';
import { main as replyWatchMain } from '../../scripts/reply-watch.mjs';
import { runInbox } from '../../scripts/inbox.mjs';
import { makeRoot } from '../helpers/script-harness.mjs';
import { contactRecords, nextAction } from '../../lib/outreach-state.mjs';
import { planDay } from '../../scripts/outreach-day.mjs';
import { makePack, readLog, row, run } from '../helpers/budget-harness.mjs';
import { approve, out, writeContacts } from '../helpers/outreach-harness.mjs';

const OB = '2026-03-10-outreach-1';

// ---- OU-04 ----

test('OU-04 an unconfirmed LinkedIn referral ask (linkedin.pending) carries ask=1, so a new reply does not recommend a second ask', async () => {
  const who = { target: 'Ivy Rapport', company: 'Fco Example' };
  const r = (date, action, detail = '') => row({ ts: `${date}T15:00:00Z`, action, ...who, detail });
  const p = await makePack({
    config: 'switches:\n  outreach: on\n',
    rows: [
      r('2026-02-20', 'linkedin.connect', 'next_allowed=2026-02-20T15:01:00Z'),
      r('2026-02-21', 'linkedin.accept'),
      r('2026-02-22', 'linkedin.message', 'next_allowed=2026-02-22T15:01:00Z'),
      r('2026-02-23', 'linkedin.reply', 'reply=r1'),
      r('2026-02-24', 'linkedin.message', 'next_allowed=2026-02-24T15:01:00Z'),
      r('2026-03-09', 'linkedin.reply', 'reply=r2'),
    ],
  });
  try {
    writeContacts(p.dataDir, []);
    const nowMs = Date.parse('2026-03-10T16:00:00Z');
    const next = (rows) => nextAction(contactRecords([], rows.map((x) => ({ ...x, ms: Date.parse(x.ts) }))).find((c) => c.name === who.target), { nowMs, openPostings: new Set(['fco example']) }).action;
    assert.equal(next(await readLog(p)), 'referral-ask', 'two exchanges and an open posting: the ask is due');
    writeBatches(p.dataDir, { date: OB.slice(0, 10), kind: 'outreach', items: [{ company: who.company, role: `${who.target} (referral-ask)`, score: null, preview: 'x', link: '', message: 'Hi Ivy, would you be comfortable referring me for job 4200001?', action: 'referral-ask', channel: 'linkedin', target: who.target }] });
    approve(p, '1');
    const res = run(p, ['log', 'linkedin.pending', '--kind', 'linkedin.message', '--length', '80', '--target', who.target, '--company', who.company, '--batch-id', OB, '--item', '1', '--approval', 'send all']);
    assert.equal(res.code, 0, out(res));
    const pending = (await readLog(p)).find((x) => x.action === 'linkedin.pending');
    assert.match(pending.detail, /(?:^|;)ask=1(?:;|$)/, pending.detail);
    const later = [...(await readLog(p)), r('2026-03-11', 'linkedin.reply', 'reply=r3')];
    assert.equal(nextAction(contactRecords([], later.map((x) => ({ ...x, ms: Date.parse(x.ts) }))).find((c) => c.name === who.target), { nowMs: Date.parse('2026-03-11T18:00:00Z'), openPostings: new Set(['fco example']) }).action, 'stop', 'the unconfirmed ask is an ask: no second one');
  } finally {
    p.cleanup();
  }
});

// ---- OU-08 ----

test('OU-08 planDay drafts no connect for a 1st-degree search result: under PD-032 that contact gets a same-day opener instead', () => {
  const queue = [{ company: 'Co8 Example', title: 'Software Engineering Intern', url: 'https://boards.greenhouse.io/co8/jobs/4000008' }];
  const firstDegree = { company: 'Co8 Example', name: 'Fay Connected', headline: 'Software Engineer II at Co8 Example', degree: 1, mutual: 9, source: 'known' };
  const second = { company: 'Co8 Example', name: 'Sol Second', headline: 'Software Engineer I at Co8 Example', degree: 2, mutual: 3 };
  const plan = (found) => planDay({ queue, found, records: [], config: { daily_target: 2 }, nowMs: Date.parse('2026-03-10T15:00:00Z'), limits: { connect: 4, message: 10, email: 10 } });
  const both = plan([firstDegree, second]);
  assert.deepEqual(both.jobs.map((j) => [j.contact.name, j.kind]), [['Fay Connected', 'same-day']], 'the 1st-degree contact gets the opener and no connect is drafted');
  assert.ok(!both.skipped.some((x) => /already a 1st-degree connection/.test(x.reason)), JSON.stringify(both.skipped));
  const only = plan([firstDegree]);
  assert.deepEqual(only.jobs.map((j) => [j.contact.name, j.kind]), [['Fay Connected', 'same-day']], 'the only person found, already connected, gets an opener');
  assert.ok(!only.skipped.some((x) => /already a 1st-degree connection/.test(x.reason)), JSON.stringify(only.skipped));
});

// ---- OU-03 / OU-11 ----

// A recruiter the student only emailed: two emails out, two email replies back (reply-watch logs each as linkedin.reply),
// and an open posting at their company.
const LOG_HEADER = ['ts', 'date', 'session', 'action', 'target', 'company', 'approval', 'detail'];
const MAILER = { target: 'Rae Mailer', company: 'Co3 Example', email: 'rae@co3.example.com' };
function emailOnlyRoot() {
  const r = makeRoot();
  r.write('cv.md', '# Sam Placeholder\n\n- Built a Python service\n');
  const at = (date, action, detail) => ({ ts: `${date}T15:00:00.000Z`, date, session: 's', action, target: MAILER.target, company: MAILER.company, approval: action === 'gmail.send' ? 'send 1' : '', detail });
  writeFileSync(join(r.data, 'action-log.tsv'), serializeTsv(LOG_HEADER, [
    at('2026-11-10', 'gmail.send', `batch=b1;item=1;email=${MAILER.email}`),
    at('2026-11-11', 'linkedin.reply', 'reply=e1'),
    at('2026-11-12', 'gmail.send', `batch=b2;item=1;email=${MAILER.email}`),
    at('2026-11-20', 'linkedin.reply', 'reply=e2'),
  ]));
  writeContacts(r.data, []);
  writeFileSync(join(r.data, 'pipeline.md'), ['# Pipeline', '', '## Pending', '', `- [ ] https://boards.greenhouse.io/co3/jobs/4300003 | ${MAILER.company} | Software Engineering Intern | Remote`, '', '## Processed', ''].join('\n'));
  return r;
}
const NOW3 = Date.parse('2026-11-21T18:00:00Z');

test('OU-03 a referral ask for a contact the student only emailed is due on email, with the address, and drafted as an email', async () => {
  const r = emailOnlyRoot();
  try {
    const ask = (await outreachState(r.data, NOW3)).due.find((d) => d.name === MAILER.target);
    assert.equal(ask?.action, 'referral-ask');
    assert.equal(ask.channel, 'email');
    assert.equal(ask.email, MAILER.email);
    const [job] = draftJobs({ due: [ask], followups: [], postings: new Map([['co3 example', { jobId: '4300003', title: 'Software Engineering Intern' }]]) });
    assert.equal(job.channel, 'email');
    assert.equal(job.to, MAILER.email);
    assert.equal(job.subject, 'Referral for job 4300003');
    assert.match(draftPrompt({ ...job, cv: '# Sam Placeholder' }), /Task: Email reply to someone who already answered/);
    assert.match(sharedPrompt({ items: [{ id: '1', channel: 'email', kind: 'referral-ask', contact: { name: MAILER.target } }] }), /email referral-ask to the person in CONTACT-1\. Email reply to someone/);
    const text = assembleDraft('Thanks again for the tips on the interview loop. I applied for job 4300003; would you be comfortable referring me? No worries at all if not.', { ...job, signature: 'Sam Placeholder' });
    assert.match(text, /^Hello \{first_name\},/, 'the email frame, not the LinkedIn one');
    assert.deepEqual(checkEmail({ kind: 'referral-ask', subject: job.subject, body: 'Thanks again for the tips on the interview loop, they really helped. I applied for the Software Engineering Intern role (job 4300003). Would you be comfortable referring me? No worries at all if not.', jobId: '4300003' }), []);
  } finally {
    r.cleanup();
  }
});

test('OU-03 planDay drafts the referral ask for an email-only contact as an email to their address', async () => {
  const r = emailOnlyRoot();
  try {
    const actionRows = await readActionLog(join(r.data, 'action-log.tsv'));
    const records = contactRecords([], actionRows);
    const queue = [{ company: MAILER.company, title: 'Software Engineering Intern', url: 'https://boards.greenhouse.io/co3/jobs/4300003' }];
    const plan = planDay({ queue, found: [], records, actionRows, config: { daily_target: 2 }, nowMs: NOW3, limits: { connect: 4, message: 10, email: 10 } });
    const job = plan.jobs.find((j) => j.kind === 'referral-ask');
    assert.ok(job, JSON.stringify(plan));
    assert.equal(job.channel, 'email');
    assert.equal(job.contact.email, MAILER.email);
  } finally {
    r.cleanup();
  }
});

test('OU-03 OU-11 the email reply that makes the ask due is answered by the ask, which reply-watch says goes by email', async () => {
  const r = emailOnlyRoot();
  try {
    const input = join(r.root, 'replies.json');
    writeFileSync(input, JSON.stringify([{ id: 'e3', ts: '2026-11-21T15:00:00Z', channel: 'email', from: `Rae Mailer <${MAILER.email}>`, subject: 'Re: hello', text: 'Happy to help. The team mostly looks for projects you can talk about in depth. What are you working on now?' }]));
    const lines = [];
    await replyWatchMain(['poll', '--input', input, '--root', r.root, '--data-dir', r.data, '--today', '2026-11-21'], { say: (l) => lines.push(String(l)), nowFn: () => new Date(NOW3), headless: async () => assert.fail('no drafting call') });
    assert.ok(lines.some((l) => /Rae Mailer at Co3 Example: outreach-state recommends the referral ask now; the next outreach round drafts it by email as the answer to this reply/.test(l)), lines.join('\n'));
  } finally {
    r.cleanup();
  }
});

// ---- OUD-01 parity (OU-01 is personal; the pack already stages the agent's jobs) ----

test('OUD-01 an alert message the inbox pass staged no job from stays unseen; one that staged its jobs is marked seen', async () => {
  const r = makeRoot();
  try {
    r.write('data/applications.md', '# Applications\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n');
    const date = '2026-11-20T15:00:00.000Z';
    const from = 'LinkedIn Job Alerts <jobalerts-noreply@linkedin.com>';
    const input = join(r.root, 'msgs.json');
    writeFileSync(input, JSON.stringify([
      { id: 'a-empty', from, subject: 'New jobs for you', snippet: 'Your job alert has new matches.', date, jobs: [] },
      { id: 'a-jobs', from, subject: 'New jobs for you', snippet: 'Your job alert has new matches.', date, jobs: [{ title: 'Data Engineer Intern', company: 'Tailspin Systems', location: 'Remote', job_id: '3900001234', site: 'linkedin' }] },
    ]));
    const res = await runInbox(['--backend', 'connector', '--input', input, '--root', r.root, '--data-dir', r.data, '--today', '2026-11-21'], { runner: async () => ({ code: 0, stdout: '' }), assessmentDomains: [], out: () => {}, findAtEmployer: async () => ({ url: null, how: 'none' }) });
    assert.equal(res.code, 0);
    const seenFile = join(r.data, '.student-inbox-seen');
    const seen = existsSync(seenFile) ? readFileSync(seenFile, 'utf8').split('\n').filter(Boolean) : [];
    assert.deepEqual(seen, ['a-jobs']);
  } finally {
    r.cleanup();
  }
});
