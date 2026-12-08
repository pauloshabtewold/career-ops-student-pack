// Fix-all 2026-12-08, group G6 (pack side): outreach. ISS-18 DIF-088 reply-watch keys, accepts and its ledger row,
// ISS-19 follow-up history, ISS-27 titles, ISS-38 the weekly count, WALK-10 the one referral ask, DIF-078 one first
// message per company per day, DIF-079 the guard on failed reads, DIF-081 today's drafting plan, DIF-083 a ledger row for
// a failed call, DIF-086 DIF-087 the send rules, DIF-090 followups and name folding and DIF-091 owner-only threads.
// Synthetic contacts, logs and mail only; every agent is a stub and nothing is sent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LOG_HEADER } from '../../lib/action-log.mjs';
import { resolvePaths } from '../../lib/paths.mjs';
import { serializeTsv } from '../../lib/tsv.mjs';
import { read as readLedger } from '../../lib/usage-ledger.mjs';
import { weeklySentBy } from '../../lib/outreach-state.mjs';
import { archiveMessage } from '../../lib/thread-archive.mjs';
import { REFERRAL_ASK_INSTRUCTION, checkLinkedIn, referralAskCheck, referralAskFrame } from '../../lib/shared/outreach-text.mjs';
import { assembleDraft, checkDraft, draftJobs, draftPrompt, frameSentences, openPostingsByCompany, outreachDrafts, planRound, plainTitle } from '../../scripts/outreach-drafts.mjs';
import { companyKey } from '../../lib/company-key.mjs';
import { planDay } from '../../scripts/outreach-day.mjs';
import { recordAccepted, replyMessages } from '../../scripts/reply-watch.mjs';
import { currentMode, guardSkip } from '../../scripts/linkedin-guard.mjs';
import { addressPrompt, followupLine } from '../../scripts/outreach-state.mjs';
import { PACK_ROOT, line, makeRoot, pipelineText } from '../helpers/script-harness.mjs';
import { CV, DAY, PROFILE } from '../helpers/outreach-verify-harness.mjs';

const read = (rel) => readFileSync(join(PACK_ROOT, rel), 'utf8');
const logText = (rows) => serializeTsv([...LOG_HEADER], rows.map(([date, action, target, company, detail = '']) => ({ ts: `${date}T12:00:00.000Z`, date, session: 'fixture', action, target, company, approval: '', detail })));

test('ISS-18 DIF-088 reply-watch keys a message with no id by sender, date and subject, keeps the subject, and writes a ledger row', () => {
  const now = new Date('2026-12-03T14:00:00Z');
  const got = replyMessages([{ from: 'a@x.example.com', date: '2026-12-02T10:00:00Z', subject: 'Re: hello', text: 'one' }, { from: 'a@x.example.com', date: '2026-12-02T11:00:00Z', subject: 'Re: hello', text: 'two' }, { id: 'm-9', from: 'b@x.example.com', subject: 'Hi', text: 'three' }], now);
  assert.equal(got.length, 3);
  assert.notEqual(got[0].id, got[1].id);
  assert.equal(got[0].id, 'noid:a@x.example.com|2026-12-02T10:00:00Z|Re: hello');
  assert.equal(got[2].id, 'm-9');
  assert.deepEqual(got.map((m) => m.subject), ['Re: hello', 'Re: hello', 'Hi']);
  assert.match(read('scripts/reply-watch.mjs'), /zeroRow\(\{ date: today, step: 'gmail-read', feature: 'M7', rows: messages\.length \}\)/);
});

test('DIF-088 an accepted invite is matched to a sent connect: one accepted row, none for a namesake with no request or one already accepted', async () => {
  const r = makeRoot();
  try {
    r.write('data/contacts.tsv', serializeTsv(['date', 'company', 'name', 'stage'], [{ date: '2026-11-20', company: 'Done Example', name: 'Dana Done', stage: 'accepted' }]));
    r.write('data/action-log.tsv', logText([['2026-11-25', 'linkedin.connect', 'Ana Ruiz', 'Acme Example'], ['2026-11-18', 'linkedin.connect', 'Dana Done', 'Done Example']]));
    const paths = resolvePaths({ root: r.root, dataDir: r.data });
    assert.equal(await recordAccepted(paths, [{ name: 'Ana Ruiz' }, { name: 'Ana Ruiz' }, { name: 'Dana Done' }, { name: 'Nobody Asked' }], '2026-12-03'), 1);
    const rows = r.read('data/contacts.tsv').trim().split('\n');
    assert.equal(rows.at(-1), '2026-12-03\tAcme Example\tAna Ruiz\taccepted');
    assert.equal(rows.length, 3);
  } finally {
    r.cleanup();
  }
});

test('ISS-19 a --followup-to draft is given the action log and contacts as its records', () => {
  const src = read('scripts/outreach-drafts.mjs');
  const fn = src.slice(src.indexOf('export async function addFollowupTo'));
  const body = fn.slice(0, fn.indexOf('\n}\n'));
  assert.match(body, /const records = \{ actionRows: await readActionLog\(join\(paths\.dataDir, 'action-log\.tsv'\)\), contactRows: /);
  assert.match(body, /draftOne\(job, \{[^}]*\brecords,/);
});

test('ISS-27 the pack title filter keeps Software Engineer I and a US title, and still drops first-person text', () => {
  assert.equal(plainTitle('Software Engineer I'), 'Software Engineer I');
  assert.equal(plainTitle('Software Engineer, US Remote'), 'Software Engineer, US Remote');
  assert.equal(plainTitle('Tell us about you'), '');
  assert.equal(plainTitle('I built a thing'), '');
});

test('ISS-38 the weekly outreach count includes an email logged as pending with no confirming send, and not a confirmed one twice', () => {
  const nowMs = Date.parse('2026-12-03T14:00:00Z');
  const row = (action, target, item, extra = '') => ({ ts: '2026-12-02T12:00:00.000Z', date: '2026-12-02', action, target, company: 'Acme Example', detail: `batch=b1;item=${item}${extra}` });
  const counts = weeklySentBy([row('gmail.pending', 'Ana Ruiz', 1), row('gmail.pending', 'Bo Chen', 2), row('gmail.send', 'Bo Chen', 2)], nowMs);
  assert.equal(counts.emails, 2);
  assert.equal(counts.total, 2);
});

test('WALK-10 the pack drafters share one referral ask: instruction, connect-greeting frame and the job-id check', () => {
  const prompt = draftPrompt({ action: 'referral-ask', cv: CV, contact: { name: 'Ana Ruiz', company: 'Acme Example' } });
  assert.ok(prompt.includes(REFERRAL_ASK_INSTRUCTION));
  const body = 'Would you be comfortable referring me for job 4411?';
  assert.equal(assembleDraft(body, { action: 'referral-ask', contact: { name: 'Ana Ruiz', company: 'Acme Example' }, jobId: '4411' }), referralAskFrame({ first: '{first_name}', body }));
  assert.deepEqual(referralAskCheck('Thanks Ana! Would you be comfortable referring me for job 4411?', { jobId: '4411' }), []);
  assert.deepEqual(referralAskCheck('Thanks Ana! Would you refer me?', {}), ['a referral ask names the job id, or the role or the company when no job id is known']);
  const text = referralAskFrame({ first: 'Ana', body: 'Thank you for the advice. Would you be comfortable referring me for job 4411? No worries if not.' });
  assert.deepEqual(checkLinkedIn({ kind: 'referral-ask', text, jobId: '4411', role: 'Software Engineering Intern', company: 'Acme Example' }).filter((f) => /referral ask|first message/.test(f)), []);
  assert.match(read('scripts/outreach-day.mjs'), /job\.kind === 'referral-ask' \? referralAskFrame : assembleLinkedIn/);
});

test('WALK-10 a drafted referral ask carries the open posting job id and title, and its greeting comes from the shared frame', () => {
  const dir = mkdtempSync(join(tmpdir(), 'walk10-'));
  try {
    writeFileSync(join(dir, 'pipeline.md'), pipelineText({ pending: [line('https://example.com/careers/role', 'Acme Example', 'Software Engineering Intern', 'Remote', 'req=JR-4411'), line('https://example.com/careers/other', 'Acme Example', 'Data Intern')], processed: [line('https://example.com/jobs/7788', 'Other Example', 'Closed Role')] }));
    const postings = openPostingsByCompany(dir);
    assert.deepEqual(postings.get(companyKey('Acme Example')), { title: 'Software Engineering Intern', jobId: 'JR-4411' });
    assert.equal(postings.has(companyKey('Other Example')), false);
    const due = [
      { name: 'Ana Ruiz', company: 'Acme Example', action: 'referral-ask' },
      { name: 'Bo Chen', company: 'No Posting Example', action: 'referral-ask' },
      { name: 'Cy Diaz', company: 'Acme Example', action: 'warm-opener' },
    ];
    const [ask, bare, opener] = draftJobs({ due, followups: [], postings });
    assert.deepEqual(ask, { action: 'referral-ask', channel: 'linkedin', contact: { name: 'Ana Ruiz', company: 'Acme Example' }, jobId: 'JR-4411', title: 'Software Engineering Intern' });
    assert.deepEqual(bare, { action: 'referral-ask', channel: 'linkedin', contact: { name: 'Bo Chen', company: 'No Posting Example' } });
    assert.equal(opener.jobId, undefined);
    assert.match(draftPrompt({ ...ask, cv: CV }), /Posting: Software Engineering Intern at Acme Example, job id JR-4411/);
    assert.doesNotMatch(draftPrompt({ ...bare, cv: CV }), /Posting:/);
    assert.doesNotMatch(draftPrompt({ ...opener, cv: CV }), /Posting:/);
    const flags = checkDraft('Thanks Ana. Would you be comfortable referring me?', ask).flags;
    assert.ok(flags.includes('a referral ask names the job id JR-4411'), JSON.stringify(flags));
    assert.deepEqual(frameSentences(ask), [referralAskFrame({ first: '{first_name}' }).trim()]);
    assert.match(read('scripts/outreach-drafts.mjs'), /referralAskFrame\(\{ first: '\{first_name\}' \}\)\.trim\(\)/);
    assert.doesNotMatch(read('scripts/outreach-drafts.mjs'), /job\.action === 'referral-ask'\) return \[filled\('Hi \{first_name\},'\)\]/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('DIF-078 one first message per company per channel per day: a company with an opener sent today waits', () => {
  const nowMs = Date.parse('2026-12-03T14:00:00Z');
  const queue = Array.from({ length: 4 }, (_, i) => ({ company: `Co${i + 1} Example`, title: 'Software Engineering Intern', url: `https://boards.greenhouse.io/co${i + 1}/jobs/40${i}` }));
  const people = queue.map((q, i) => ({ company: q.company, name: `Person ${i + 1}`, headline: 'Software Engineer I', degree: '2', mutual: '2' }));
  const base = { queue, found: people, records: [], config: { daily_target: 2, timezone: 'America/Chicago' }, nowMs, limits: { connect: 4, message: 10, email: 10 } };
  const sentToday = [{ ts: '2026-12-03T13:00:00Z', date: '2026-12-03', action: 'linkedin.connect', target: 'Someone Else', company: 'Co1 Example', detail: '' }];
  const plan = planDay({ ...base, actionRows: sentToday });
  assert.ok(!plan.jobs.some((j) => j.company === 'Co1 Example' && j.channel === 'linkedin'), JSON.stringify(plan.jobs.map((j) => [j.kind, j.company])));
  assert.ok(plan.skipped.some((s) => s.company === 'Co1 Example' && /one first message per company per day/.test(s.reason)));
  const yesterday = planDay({ ...base, actionRows: [{ ...sentToday[0], ts: '2026-12-02T13:00:00Z', date: '2026-12-02' }] });
  assert.ok(!yesterday.skipped.some((s) => /one first message per company per day/.test(s.reason)), 'a send on an earlier day does not hold today');
});

test('DIF-079 a CAPTCHA skip stops LinkedIn work for the day, a sign-in skip pauses it, other skips change nothing', async () => {
  const r = makeRoot();
  try {
    const paths = resolvePaths({ root: r.root, dataDir: r.data });
    const now = new Date('2026-12-03T14:00:00Z');
    assert.equal(await guardSkip({ paths, config: {}, reason: 'timeout', url: 'https://www.linkedin.com/feed/', now, today: '2026-12-03' }), null);
    const signIn = await guardSkip({ paths, config: {}, reason: 'sign-in', url: 'https://www.linkedin.com/feed/', now, today: '2026-12-03' });
    assert.equal(signIn.verdict.state, 'logged-out');
    const captcha = await guardSkip({ paths, config: {}, reason: 'captcha', url: 'https://www.linkedin.com/feed/', now, today: '2026-12-03' });
    assert.equal(captcha.verdict.state, 'captcha');
    assert.equal(captcha.mode, 'stopped');
    assert.equal((await currentMode(paths)).mode ?? (await currentMode(paths)), 'stopped');
    for (const f of ['scripts/contact-search.mjs', 'scripts/reply-watch.mjs', 'scripts/fresh-scan.mjs']) assert.match(read(f), /await guardSkip\(\{ paths, config, reason: /, f);
  } finally {
    r.cleanup();
  }
});

test('DIF-081 a round drafts only what the budget allows today, replies first', () => {
  const plan = planRound({
    due: [{ name: 'A', company: 'X', action: 'connect' }, { name: 'B', company: 'Y', action: 'connect' }, { name: 'C', company: 'Z', action: 'warm-opener' }],
    replies: [{ name: 'R', company: 'Q', channel: 'linkedin' }],
    actionRows: [],
    waiting: [],
    config: { limits: { connect_per_day: 1, message_per_day: 1 } },
    today: '2026-12-03',
  });
  assert.deepEqual(plan.replies.map((x) => x.name), ['R']);
  assert.deepEqual(plan.due.map((x) => x.name), ['A']);
  assert.equal(plan.deferred, 2);
  const busy = planRound({ due: [{ name: 'A', company: 'X', action: 'connect' }], replies: [], actionRows: [{ action: 'linkedin.connect', date: '2026-12-03' }], waiting: [], config: { limits: { connect_per_day: 1 } }, today: '2026-12-03' });
  assert.deepEqual(busy.due, []);
  // A due reply is drafted only from the session's replies, so it takes none of the room an opener needs.
  const replyDue = planRound({ due: [{ name: 'R1', company: 'Q', action: 'reply', channel: 'linkedin' }, { name: 'R2', company: 'P', action: 'reply', channel: 'linkedin' }, { name: 'W1', company: 'Z', action: 'warm-opener' }], replies: [{ name: 'R1', company: 'Q', channel: 'linkedin' }], actionRows: [], waiting: [], config: { limits: { message_per_day: 3 } }, today: '2026-12-03' });
  assert.deepEqual(replyDue.replies.map((x) => x.name), ['R1']);
  assert.deepEqual(replyDue.due.map((x) => x.name), ['W1']);
  assert.equal(replyDue.deferred, 0);
});

test('DIF-083 a drafting call that fails before the agent runs leaves a (not started) usage-ledger row', async () => {
  const r = makeRoot({ config: 'outreach:\n  connect_notes: "on"\n' });
  try {
    r.write('cv.md', CV);
    r.write('config/profile.yml', PROFILE);
    r.write('data/contacts.tsv', serializeTsv(['date', 'company', 'name', 'stage', 'role'], []));
    r.write('data/pipeline.md', '# Pipeline\n\n## Pending\n\n');
    const headless = async (opts) => {
      if (opts.step !== 'outreach-verify') throw new Error('usage cap reached before the call');
      return { text: '{"unsupported": []}', model: 'sonnet', usage: null };
    };
    const paths = resolvePaths({ root: r.root, dataDir: r.data });
    const res = await outreachDrafts({ paths, today: DAY, replies: [], deps: { headless, state: { due: [{ name: 'Alice Alpha', company: 'Acme Example', action: 'warm-opener' }], followups: [] }, t6On: false }, say: () => {} });
    assert.equal(res.flagged.length, 1);
    assert.match(res.flagged[0].flags[0], /^the drafting call failed \(usage cap reached before the call\), so the draft is held and never sent unchecked$/);
    const rows = await readLedger(r.data, { from: DAY, to: DAY });
    assert.ok(rows.some((x) => /\(not started\)/.test(x.model)), JSON.stringify(rows));
  } finally {
    r.cleanup();
  }
});

test('DIF-086 DIF-087 InMail, a Premium offer or a message request means send nothing, and the Gmail send checklist', () => {
  const mode = read('modes/outreach.md');
  assert.match(mode, /InMail, a Premium offer or a message request means close it and send nothing/);
  assert.match(mode, /the account is the student's job-search Gmail, To is only the approved address, and the subject and the text match exactly/);
  assert.match(mode, /Never add a recipient, CC, BCC or attachment, and never edit the text/);
});

test('DIF-090 the followups command prints the address or the words that give one', () => {
  assert.equal(addressPrompt('Acme, Inc.'), 'follow up with Acme, Inc. at <email>');
  assert.equal(followupLine({ company: 'Acme', target: 'https://example.com/jobs/1', email: 'r@acme.example.com' }), 'application follow-up\tAcme\thttps://example.com/jobs/1\tto r@acme.example.com');
  assert.equal(followupLine({ company: 'Acme', target: 'https://example.com/jobs/1' }), 'needs an address\tAcme\thttps://example.com/jobs/1\tsay "follow up with Acme at <email>"');
  assert.match(read('scripts/outreach-state.mjs'), /flatMap\(\(\{ row \}\) => \[lower\(row\.company\), companyKey\(String\(row\.company \?\? ''\)\)\]\)/);
});

test('DIF-091 the thread folder is owner-only and a new thread file too', { skip: process.platform === 'win32' ? 'POSIX modes' : false }, () => {
  const r = makeRoot();
  try {
    const file = archiveMessage(r.data, { name: 'Ana Ruiz', company: 'Acme Example', direction: 'received', channel: 'linkedin', text: 'Hello there.' });
    assert.equal(statSync(join(r.data, 'threads')).mode & 0o777, 0o700);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    // An older install's folder and file are tightened on the next write too.
    chmodSync(join(r.data, 'threads'), 0o755);
    chmodSync(file, 0o644);
    archiveMessage(r.data, { name: 'Ana Ruiz', company: 'Acme Example', direction: 'sent', channel: 'linkedin', text: 'Thanks, talk soon.' });
    assert.equal(statSync(join(r.data, 'threads')).mode & 0o777, 0o700);
    assert.equal(statSync(file).mode & 0o777, 0o600);
  } finally {
    r.cleanup();
  }
});
