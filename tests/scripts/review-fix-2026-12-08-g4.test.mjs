// Review fix 2026-12-08, group G4 (pack side): outreach, inbox and sending. OUT-04 a contact time zone Intl rejects,
// OUT-03 Gmail sending stops at the first unconfirmed email, OUT-01 a sent referral ask is recorded, OUT-02 reply-watch
// leaves the referral-ask turn to the outreach round, OUT-05 the inbox row choice, OUT-07 the inbox window at the cap,
// OUT-08 no second draft for a waiting contact, OUT-12 a reply is checked for a referral ask, OUT-13 the two-exchange
// rule in modes/outreach.md and OD-07 the weekly invitation limit notice. Synthetic people, companies and mail only;
// every agent is a stub and nothing is sent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readActionLog } from '../../lib/action-log.mjs';
import { writeBatches } from '../../lib/batch-file.mjs';
import { resolvePaths } from '../../lib/paths.mjs';
import { contactRecords, nextAction, stageOf } from '../../lib/outreach-state.mjs';
import { unconfirmedMail } from '../../lib/shared/mail-send.mjs';
import { checkEmail, checkLinkedIn, hasFirstMessageAsk, hasReplyAsk } from '../../lib/shared/outreach-text.mjs';
import { serializeTsv } from '../../lib/tsv.mjs';
import { FOUND_FILE, FOUND_HEADER, outreachDay } from '../../scripts/outreach-day.mjs';
import { outreachDrafts, rails } from '../../scripts/outreach-drafts.mjs';
import { main as mailSendMain } from '../../scripts/mail-send.mjs';
import { main as inboxMain } from '../../scripts/inbox.mjs';
import { inboxPass } from '../../scripts/inbox-pass.mjs';
import { main as replyWatchMain } from '../../scripts/reply-watch.mjs';
import { observeLinkedIn } from '../../scripts/linkedin-guard.mjs';
import { makePack, readLog, run } from '../helpers/budget-harness.mjs';
import { A, ACME, EMAIL, GLOBEX, OB, approve, contact, out, realToday, writeContacts } from '../helpers/outreach-harness.mjs';
import { answerText, claudeStream, digestFile, makeInboxRoot, msg, runPass } from '../helpers/inbox-harness.mjs';
import { PACK_ROOT, makeRoot } from '../helpers/script-harness.mjs';

const read = (rel) => readFileSync(join(PACK_ROOT, rel), 'utf8');
const LOG_HEADER = ['ts', 'date', 'session', 'action', 'target', 'company', 'approval', 'detail'];

// ---- OUT-04 ----

const TODAY = '2026-12-03';
const NOW = Date.parse('2026-12-03T14:00:00Z');
const CV = '# Sam Placeholder\n\nState University, B.S. Computer Science, 2027\n\n## Experience\n\n### Example Labs\n**Software Engineering Intern**\nJune 2026 - August 2026\n- Built a Python service that cut report time by 40 percent\n';
const QUEUE = [{ company: 'Co1 Example', title: 'Software Engineering Intern', url: 'https://boards.greenhouse.io/co1/jobs/4000001' }];
const mx = { resolveMx: async () => [{ exchange: 'mx.example.com', priority: 10 }], env: {} };
const INTRO = 'I am a computer science student at State University, and I am applying for the Software Engineering Intern role, job id 4000001. Last summer at Example Labs I built a Python service that cut report time by 40 percent, and I would like to bring that kind of work to your team. Could you tell me what the team looks for in interns, or whether there is a good time for a short call this month?';
const introHeadless = async ({ prompt }) => ({ text: JSON.stringify({ drafts: [...prompt.matchAll(/- id (\d+): (linkedin|email) (\S+)/g)].map(([, id]) => ({ id, subject: 'State University student, Software Engineering Intern', body: INTRO })) }) });

async function dayWithZone(timezone) {
  const r = makeRoot({ config: 'daily_target: 2\noutreach:\n  school: "State University"\n  linkedin_url: "https://www.linkedin.com/in/sam-placeholder"\n' });
  try {
    r.write('cv.md', CV);
    writeFileSync(join(r.data, FOUND_FILE), serializeTsv(FOUND_HEADER, [{ found: TODAY, company: 'Co1 Example', name: 'Riley Sample', headline: 'University Recruiter at Co1 Example', degree: '2', mutual: '3', email: 'riley.sample@co1.example.com', email_source: 'posting', profile_url: '', timezone, source: 'linkedin' }]));
    const paths = { root: r.root, dataDir: r.data, configDir: join(r.root, 'config'), packRoot: '' };
    const res = await outreachDay({ paths, today: TODAY, deps: { verify: false, queue: QUEUE, headless: introHeadless, nowMs: NOW, email: mx, lessons: '' }, say: () => {} });
    return res.items.find((it) => it.target === 'Riley Sample');
  } finally {
    r.cleanup();
  }
}

test('OUT-04 OD-01 a contact zone Intl rejects falls back to the student zone; an alias resolves; the run never throws', async () => {
  const bad = await dayWithZone('Nowhere/Zone');
  assert.ok(bad, 'the recruiter email is still drafted');
  assert.equal(bad.not_before, '2026-12-03T14:30:00.000Z', '08:30 in the student zone');
  const alias = await dayWithZone('PT');
  assert.equal(alias.not_before, '2026-12-03T16:30:00.000Z', '08:30 in America/Los_Angeles');
});

// ---- OUT-03 ----

test('OUT-03 unconfirmedMail names a gmail.pending row of today with no gmail.send', () => {
  const rows = [
    { action: 'gmail.pending', date: '2026-12-03', detail: 'batch=b1;item=1' },
    { action: 'gmail.send', date: '2026-12-03', detail: 'batch=b1;item=1' },
    { action: 'gmail.pending', date: '2026-12-03', detail: 'batch=b1;item=2' },
  ];
  assert.deepEqual(unconfirmedMail(rows, '2026-12-03'), { batch: 'b1', item: 2 });
  assert.equal(unconfirmedMail(rows, '2026-12-04'), null, 'a new day starts clean');
  assert.equal(unconfirmedMail(rows.slice(0, 2), '2026-12-03'), null);
});

const TEXT = 'Hello Contact,\n\nThanks for the chat about the campus team.\n\nBest regards,\nSam Placeholder';
const SUBJECT = 'Campus team chat';
const INBOX = 'https://mail.google.com/mail/u/0/#inbox';
const SENT = 'https://mail.google.com/mail/u/0/#search/in%3Asent';

test('OUT-03 after an unconfirmed send, next and pending refuse every other email until done confirms it', async () => {
  const p = await makePack();
  try {
    const item = { company: ACME, role: `${A} (warm-opener)`, score: null, preview: TEXT, link: '', message: TEXT, action: 'warm-opener', channel: 'email', target: A, to: EMAIL[A], subject: SUBJECT };
    writeBatches(p.dataDir, { date: OB.slice(0, 10), kind: 'outreach', items: [item, { ...item, company: GLOBEX, target: 'Contact Beta', to: 'beta@example.com' }] });
    approve(p, '1,2', { today: realToday() });
    const page = (tag, text) => {
      const file = join(p.root, `page-${tag}.txt`);
      writeFileSync(file, text);
      return file;
    };
    const cli = async (args) => {
      const said = [];
      const code = await mailSendMain([...args, '--root', p.root, '--data-dir', p.dataDir], { say: (l) => said.push(String(l)) });
      return { code, text: said.join('\n') };
    };
    assert.equal((await cli(['pending', '--batch-id', OB, '--item', '1', '--url', INBOX, '--page-file', page('inbox', 'Inbox')])).code, 0);
    const toast = await cli(['done', '--batch-id', OB, '--item', '1', '--url', SENT, '--page-file', page('toast', 'Message sent. Undo')]);
    assert.equal(toast.code, 5, toast.text);
    const next = await cli(['next']);
    assert.equal(next.code, 3, next.text);
    assert.match(next.text, new RegExp(`item 1 of ${OB} was spent today but its send is not confirmed`));
    const other = await cli(['pending', '--batch-id', OB, '--item', '2', '--url', INBOX, '--page-file', page('inbox2', 'Inbox')]);
    assert.equal(other.code, 3, other.text);
    assert.match(other.text, /Sending stops here/);
    assert.deepEqual((await readLog(p)).map((r) => r.action).filter((a) => a.startsWith('gmail.')), ['gmail.pending'], 'nothing more was spent');
    const done = await cli(['done', '--batch-id', OB, '--item', '1', '--url', SENT, '--page-file', page('sent', `Sent\nTo: ${EMAIL[A]}\n${SUBJECT} - Hello Contact, Thanks for the chat about the campus team. Best regards`)]);
    assert.equal(done.code, 0, done.text);
    const after = await cli(['next']);
    assert.equal(after.code, 0, after.text);
    assert.match(after.text, /to: beta@example\.com/);
  } finally {
    p.cleanup();
  }
});

test('OUT-03 modes/outreach.md stops sending after exit 5, exit 1 or a compose mismatch', () => {
  assert.match(read('modes/outreach.md'), /Send the next email only after `done` exits 0\. After exit 5, exit 1, or a compose window that did not match, stop sending/);
});

// ---- OUT-01 ----

test('OUT-01 a logged referral-ask send carries ask=1 and adds a referral-ask row to contacts.tsv', async () => {
  const p = await makePack();
  try {
    writeContacts(p.dataDir, [contact('2026-03-01', ACME, A, 'connect'), contact('2026-03-02', ACME, A, 'accepted')]);
    writeBatches(p.dataDir, { date: OB.slice(0, 10), kind: 'outreach', items: [{ company: ACME, role: 'x', score: null, preview: 'x', link: '', message: 'Would you refer me for job 4000001?', action: 'referral-ask', channel: 'linkedin', target: A }] });
    approve(p, '1');
    const r = run(p, ['log', 'linkedin.message', '--target', A, '--company', ACME, '--length', '120', '--batch-id', OB, '--item', '1', '--approval', 'send all'], { today: '2026-03-10' });
    assert.equal(r.code, 0, out(r));
    const sent = (await readLog(p)).find((x) => x.action === 'linkedin.message');
    assert.match(sent.detail, /(?:^|;)ask=1(?:;|$)/);
    assert.match(readFileSync(join(p.dataDir, 'contacts.tsv'), 'utf8'), /2026-03-10\tAcme Example\tContact Alpha\treferral-ask/);
  } finally {
    p.cleanup();
  }
});

test('OUT-01 once the ask is sent, more replies never bring a second referral ask', () => {
  const t = (d) => Date.parse(`2026-11-${d}T15:00:00Z`);
  const r = (d, action, detail = '') => ({ ts: new Date(t(d)).toISOString(), date: `2026-11-${d}`, action, target: 'Riley Sample', company: 'Acme Example', detail, ms: t(d) });
  const rows = [r('01', 'linkedin.connect'), r('02', 'linkedin.accept'), r('03', 'linkedin.message'), r('04', 'linkedin.reply'), r('05', 'linkedin.message'), r('06', 'linkedin.reply'), r('07', 'linkedin.message', 'batch=b1;item=1;ask=1'), r('08', 'linkedin.reply')];
  const openPostings = new Set(['acme example']);
  const nowMs = t('09');
  const [before] = contactRecords([], rows.slice(0, 6));
  assert.equal(nextAction(before, { nowMs, openPostings }).action, 'referral-ask', 'two exchanges and an open posting: the ask is due');
  const [after] = contactRecords([], rows);
  assert.equal(stageOf(after, nowMs), 'referral-asked');
  assert.equal(nextAction(after, { nowMs, openPostings }).action, 'stop');
  const sheet = contactRecords([{ date: '2026-11-07', company: 'Acme Example', name: 'Riley Sample', stage: 'referral-ask' }, { date: '2026-11-08', company: 'Acme Example', name: 'Riley Sample', stage: 'accepted' }], rows.slice(0, 6).concat([r('07', 'linkedin.message'), r('08', 'linkedin.reply')]))[0];
  assert.equal(stageOf(sheet, nowMs), 'referral-asked', 'a later sheet row does not erase the ask');
});

test('OUT-01 OUT-13 modes/outreach.md says the send records the ask and that an ask needs two exchanges', () => {
  const mode = read('modes/outreach.md');
  assert.match(mode, /only after two exchanges with the contact and only when `outreach-state\.mjs` recommends it/);
  assert.match(mode, /the logged send adds a `referral-ask` row/);
  assert.doesNotMatch(mode, /to a contact who answered a warm-up message/);
});

// ---- OUT-02 ----

test('OUT-02 a reply that brings the referral bar is left to the outreach round, which drafts the ask', async () => {
  const r = makeRoot({ config: 'outreach:\n  school: "State University"\n' });
  try {
    r.write('cv.md', CV);
    const who = { target: 'Jordan Fixture', company: 'Example Robotics', session: 's', approval: '' };
    const at = (ts, action) => ({ ts, date: ts.slice(0, 10), action, ...who, detail: '' });
    writeFileSync(join(r.data, 'action-log.tsv'), serializeTsv(LOG_HEADER, [at('2026-11-20T15:00:00Z', 'linkedin.connect'), at('2026-11-21T15:00:00Z', 'linkedin.accept'), at('2026-11-22T15:00:00Z', 'linkedin.message'), at('2026-11-23T15:00:00Z', 'linkedin.reply'), at('2026-11-24T15:00:00Z', 'linkedin.message')]));
    r.write('data/pipeline.md', ['# Pipeline', '', '## Pending', '', '- https://boards.greenhouse.io/examplerobotics/jobs/4000777 | Example Robotics | Software Engineering Intern', ''].join('\n'));
    const input = join(r.root, 'inbox.json');
    writeFileSync(input, JSON.stringify([{ id: 'li-1', ts: '2026-12-03T14:00:00Z', channel: 'linkedin', from: 'Jordan Fixture', subject: '', text: 'Good question. The team mostly works in Python and ships every week.' }]));
    const lines = [];
    const code = await replyWatchMain(['poll', '--input', input, '--root', r.root, '--data-dir', r.data, '--today', '2026-12-03'], { verify: false, say: (l) => lines.push(String(l)), nowFn: () => new Date('2026-12-03T15:00:00Z'), headless: async () => assert.fail('no reply is drafted') });
    assert.equal(code, 0, lines.join('\n'));
    assert.match(lines.join('\n'), /Jordan Fixture at Example Robotics: outreach-state recommends the referral ask now/);
    assert.equal(r.exists('data/batches/2026-12-03-outreach-1.json'), false, 'no no-ask reply waits for approval');
    assert.ok((await readActionLog(join(r.data, 'action-log.tsv'))).some((x) => x.action === 'linkedin.reply' && x.ts.startsWith('2026-12-03')), 'the reply is still logged');
  } finally {
    r.cleanup();
  }
});

// ---- OUT-05 ----

test('OUT-05 OD-02 a reply for the older of two applications sets Responded on its own row, not the newest', async () => {
  const root = mkdtempSync(join(tmpdir(), 'inbox-g4-'));
  try {
    mkdirSync(join(root, 'data'));
    mkdirSync(join(root, 'config'));
    writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Chicago\npresets: []\n');
    writeFileSync(join(root, 'config', 'levers.yml'), 'T7: off\n');
    writeFileSync(join(root, 'data', 'applications.md'), ['# Applications', '', '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |', '|---|---|---|---|---|---|---|---|---|', '| 1 | 2026-10-10 | Contoso Analytics | Analyst Intern | 4.0/5 | Applied | no | none | |', '| 2 | 2026-10-20 | Contoso Analytics | Data Engineering Intern | 4.1/5 | Applied | no | none | |', ''].join('\n'));
    // OD-09: a Responded set needs a person's sender and the agent's reply class, so this run has both.
    const run = async (snippet, id) => {
      const input = join(root, `${id}.json`);
      writeFileSync(input, JSON.stringify([{ id, from: 'Dana Fixture <dana@contosoanalytics.example.com>', subject: 'Re: your question', snippet, date: '2026-10-26T15:00:00.000Z' }]));
      const calls = [];
      const lines = [];
      await inboxMain(['--backend', 'connector', '--input', input, '--root', root, '--data-dir', join(root, 'data'), '--today', '2026-10-27'], { runner: async (argv) => (calls.push(argv), { code: 0, stdout: '' }), assessmentDomains: [], out: (l) => lines.push(String(l)), classify: async () => 'reply' });
      return { status: calls.filter((c) => c[0] === 'set-status.mjs'), text: lines.join('\n') };
    };
    const named = await run('Thanks for your note about the Analyst Intern role. The team sits in Austin and works hybrid.', 'm-g4-1');
    assert.equal(named.status.length, 1, named.text);
    assert.deepEqual(named.status[0].slice(0, 4), ['set-status.mjs', '--row', '1', 'Responded']);
    const unnamed = await run('Thanks for your note. The team sits in Austin and works hybrid.', 'm-g4-2');
    assert.equal(unnamed.status.length, 0, 'two open applications and no role named: a proposal, not a guess');
    assert.match(unnamed.text, /more than one open application here/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---- OUT-07 ----

test('OUT-07 mail left unread at the cap holds the window, and the next pass skips the mail already read', async () => {
  const r = makeInboxRoot();
  try {
    const plain = msg('p-701', 'Friend <friend@example.org>', 'Hello', 'Lunch on Friday?');
    const capped = { claude: (args) => (args.includes('stream-json') ? claudeStream({ answer: answerText([plain], 12) }) : '') };
    await runPass(r, { inboxPass, handlers: capped });
    assert.equal(r.exists('data/.student-inbox-last-pass'), false, 'the window did not move');
    assert.match(r.read(digestFile), /12 left unread at the cap; window not moved/);
    const second = await runPass(r, { inboxPass, handlers: { claude: (args) => (args.includes('stream-json') ? claudeStream({ answer: answerText([]) }) : '') } });
    const prompt = JSON.stringify(second.calls.claude[0]);
    assert.match(prompt, /were read already: leave them out and do not count them toward the 40-message cap: p-701/);
    assert.equal(r.exists('data/.student-inbox-last-pass'), true, 'a pass that read everything moves the window');
    assert.equal(r.exists('data/.student-inbox-overflow'), false);
  } finally {
    r.cleanup();
  }
});

test('OUT-07 ISS-16 on a cap day a mail whose status update failed stays out of the skip list, so the next pass retries it', async () => {
  const r = makeInboxRoot();
  try {
    const reject = msg('o-1701', 'Northwind Robotics Recruiting <recruiting@northwindrobotics.example.com>', 'Update on your application', 'We have decided to move forward with other candidates for this role.');
    const plain = msg('p-702', 'Friend <friend@example.org>', 'Hello', 'Lunch on Friday?');
    const classifier = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'rejection', usage: { input_tokens: 10, output_tokens: 1 } });
    const agent = (messages, notRead) => ({ claude: (args) => (args.includes('stream-json') ? claudeStream({ answer: answerText(messages, notRead) }) : classifier) });
    const failing = { runner: async (argv) => ({ code: argv[0] === 'set-status.mjs' ? 1 : 0, stdout: '' }) };
    await runPass(r, { inboxPass, handlers: agent([reject, plain], 5), inboxDeps: failing });
    assert.equal(r.exists('data/.student-inbox-last-pass'), false, 'the window did not move');
    assert.deepEqual(r.read('data/.student-inbox-overflow').trim().split('\n'), ['p-702'], 'only the handled mail is skipped next time');
    const second = await runPass(r, { inboxPass, handlers: agent([reject], 0) });
    const prompt = JSON.stringify(second.calls.claude[0]);
    assert.match(prompt, /were read already: leave them out and do not count them toward the 40-message cap: p-702/);
    assert.doesNotMatch(prompt, /o-1701/, 'the failed mail is not on the skip list');
    assert.ok(second.statusCalls.some((c) => c.argv[0] === 'set-status.mjs'), 'the rejection is retried');
    assert.equal(r.exists('data/.student-inbox-last-pass'), true, 'the retried pass moves the window');
  } finally {
    r.cleanup();
  }
});

// ---- OUT-08 ----

test('OUT-08 OD-04 a session round drafts nothing for a contact with an outreach item waiting', async () => {
  const r = makeRoot();
  try {
    r.write('cv.md', CV);
    r.write('data/contacts.tsv', serializeTsv(['date', 'company', 'name', 'stage'], []));
    writeBatches(r.data, { date: TODAY, kind: 'outreach', items: [{ company: 'Acme Example', role: 'Riley Sample (same-day)', score: null, preview: 'x', link: '', message: 'x', action: 'same-day', channel: 'linkedin', target: 'Riley Sample' }] });
    const said = [];
    const res = await outreachDrafts({ paths: resolvePaths({ root: r.root, dataDir: r.data }), today: TODAY, deps: { headless: async () => assert.fail('no drafting call'), state: { due: [{ name: 'Riley Sample', company: 'Acme Example', action: 'warm-opener' }], followups: [] }, t6On: false }, say: (l) => said.push(String(l)) });
    assert.deepEqual(res.ids, []);
    assert.ok(said.some((l) => /1 already waiting for your approval; not drafted again/.test(l)), said.join('\n'));
  } finally {
    r.cleanup();
  }
});

// ---- OUT-12 ----

test('OUT-12 a reply that asks for a referral is flagged on LinkedIn, by email and in the round rails', () => {
  const ask = 'Thanks for the tips about the team. Would you be comfortable giving me a referral for the role?';
  assert.ok(checkLinkedIn({ kind: 'reply', text: ask }).some((p) => /asks for no referral/.test(p)));
  assert.ok(checkEmail({ kind: 'reply', subject: 'Re: thanks', body: `${ask} I am happy to work around your schedule for a call.` }).some((p) => /asks for no referral/.test(p)));
  assert.ok(rails(ask, { action: 'reply' }).some((f) => /asks for no referral/.test(f)));
  const offer = "Thanks for asking. I'd be happy to share my resume or set up a quick chat.";
  assert.equal(hasReplyAsk(offer), false, 'offering the resume the contact asked about is no referral ask in a reply');
  assert.equal(hasFirstMessageAsk(offer), true, 'it still is in a first message');
  assert.deepEqual(checkLinkedIn({ kind: 'reply', text: offer }), []);
});

// ---- OD-07 ----

test('OD-07 the weekly invitation limit notice logs a LinkedIn warning by itself, once a day', async () => {
  const r = makeRoot();
  try {
    const paths = resolvePaths({ root: r.root, dataDir: r.data });
    const page = { url: 'https://www.linkedin.com/in/sample/', title: 'Sample', text: "You've reached the weekly invitation limit. Try again next week." };
    const now = new Date('2026-12-03T15:00:00Z');
    const seen = await observeLinkedIn({ paths, page, now, today: TODAY });
    assert.equal(seen.weeklyLimit, true);
    await observeLinkedIn({ paths, page, now, today: TODAY });
    const warnings = (await readActionLog(join(r.data, 'action-log.tsv'))).filter((x) => x.action === 'linkedin.warning');
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0].date, TODAY);
    assert.match(read('scripts/linkedin-send.mjs'), /if \(seen\.weeklyLimit\) return refuse\(/);
  } finally {
    r.cleanup();
  }
});
