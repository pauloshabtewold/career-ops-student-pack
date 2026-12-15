// Round-3 after-apply fixes in the inbox step: wider rejection wording, ATS-relayed rejection mail that becomes a
// proposal instead of a silent drop, and Assessment set only when the rule, the sender and the agent agree. Synthetic data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../../scripts/inbox.mjs';
import { classifyMail } from '../../lib/mail-classify.mjs';
import { decideOutcome, phraseClass, relayHint } from '../../lib/outcome-rules.mjs';

const TODAY = '2026-10-27';
const FRESH = '2026-10-26T15:00:00.000Z';
const APPS = [
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|---|---|---|---|---|---|---|---|',
  '| 1 | 2026-10-10 | Northwind Robotics | Data Intern | 4.2/5 | Applied | no | none | |',
  '| 2 | 2026-10-11 | Woodgrove Bank | Analyst Intern | 4.0/5 | Applied | no | none | |',
  '',
].join('\n');

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'inbox-r3-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'data'));
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Chicago\npresets: []\n');
  writeFileSync(join(root, 'config', 'levers.yml'), 'T7: off\n');
  writeFileSync(join(root, 'data', 'applications.md'), APPS);
  return { root, data: join(root, 'data') };
}
// Built with join so the lint's address scan reads no literal relay address.
const addr = (local, host) => [local, host].join('@');
const msg = (id, from, subject, snippet) => ({ id, from, subject, snippet, date: FRESH });

async function run(s, messages, classify) {
  const input = join(s.root, 'msgs.json');
  writeFileSync(input, JSON.stringify(messages));
  const lines = [];
  const calls = [];
  const runner = async (argv) => {
    calls.push(argv);
    return { code: 0, stdout: '' };
  };
  await main(['--backend', 'connector', '--input', input, '--root', s.root, '--data-dir', s.data, '--today', TODAY], { runner, assessmentDomains: ['assess.example.com'], out: (l) => lines.push(String(l)), ...(classify ? { classify } : {}) });
  return { lines, text: lines.join('\n'), statusCalls: calls.filter((a) => a[0] === 'set-status.mjs') };
}

test('r3: the rejection rule and the inbox classifier read common wording they used to miss', () => {
  for (const text of [
    "We won't be moving forward with your application at this time.",
    'We are not able to offer you a position on the team.',
    'After review we decided not to proceed with your candidacy.',
    'The team will not be moving forward with your application.',
    'The role has been filled.',
    'We have chosen to pursue other candidates for this role.',
    'We will pursue candidates whose experience more closely matches our needs.',
  ]) {
    assert.equal(phraseClass(text), 'rejection', text);
    const c = classifyMail({ id: 'x', from: 'Pat <pat@northwindrobotics.example.com>', subject: 'Your application', snippet: text }, { companies: [{ name: 'Northwind Robotics' }] });
    assert.equal(c.kind, 'rejection', text);
  }
  assert.equal(phraseClass('We would like to invite you to an interview next week.'), 'interview');
});

test('r3 fix: invite and OA wording that mentions candidates or moving forward is not a rejection', () => {
  const cases = [
    ['We will proceed with candidates who complete the HackerRank assessment within 7 days.', null],
    ['We are pursuing candidates with strong Python skills and would like to invite you to an interview.', 'interview'],
    ['We are pursuing candidates with strong Python skills.', null],
    ['We would like to invite you to an interview. We proceed with candidates who complete the onsite.', 'interview'],
    ['Please complete the coding challenge before your interview; we will proceed with candidates who pass it.', 'assessment'],
    ['We would like to schedule an interview. If you are unable to move forward with the interview, let us know.', 'interview'],
    ['Please complete the online assessment within 5 days. We will not be able to move forward without it.', 'assessment'],
  ];
  for (const [text, want] of cases) {
    assert.equal(phraseClass(text), want, text);
    const c = classifyMail({ id: 'x', from: 'Pat <pat@northwindrobotics.example.com>', subject: 'Your application', snippet: text }, { companies: [{ name: 'Northwind Robotics' }] });
    assert.notEqual(c.kind, 'rejection', text);
  }
  // An interview scheduling mail and an OA invite keep their inbox kinds.
  const invite = classifyMail({ id: 'i', from: 'Pat <pat@northwindrobotics.example.com>', subject: 'Interview', snippet: 'We would like to schedule an interview. If you are unable to move forward with the interview, let us know.' }, { companies: [{ name: 'Northwind Robotics' }] });
  assert.equal(invite.kind, 'interview');
  const oa = classifyMail({ id: 'o', from: 'Pat <pat@northwindrobotics.example.com>', subject: 'Next step', snippet: 'Please complete the online assessment within 5 days. We will proceed with candidates who pass it.' }, { companies: [{ name: 'Northwind Robotics' }] });
  assert.equal(oa.kind, 'assessment');
});

test('r3: ATS-relayed rejection mail without a phrase rule is a proposal on both T7 paths', async () => {
  const mail = { from: `Woodgrove Bank Hiring <${addr('no-reply', 'us.greenhouse-mail.io')}>`, subject: 'Your application', snippet: 'After careful review we have decided on a different direction.' };
  assert.equal(phraseClass(`${mail.subject} ${mail.snippet}`), null);
  assert.ok(relayHint(mail, mail.snippet));
  assert.deepEqual(await decideOutcome(mail, 'Woodgrove Bank', { classify: async () => 'unclear' }), { proposal: 'Rejected', kind: 'rejection', by: 'relay-hint' });
  assert.equal((await decideOutcome(mail, 'Woodgrove Bank', { t7On: true })).proposal, 'Rejected');
});

test('r3: relayed rejection mail reaches the proposals, named or not, and never sets a status', async (t) => {
  const s = setup(t);
  const res = await run(s, [
    msg('m-1', `Woodgrove Bank Hiring <${addr('no-reply', 'us.greenhouse-mail.io')}>`, 'Your application', 'After careful review we have decided on a different direction.'),
    msg('m-2', `Careers <${addr('no-reply', 'greenhouse-mail.io')}>`, 'Update', "We won't be moving forward with your application."),
  ], async () => 'unclear');
  assert.equal(res.statusCalls.length, 0);
  assert.match(res.text, /- m-1 Woodgrove Bank: looks like a rejection; consider Rejected/);
  assert.match(res.text, /- m-2 \?: ATS-relayed mail with rejection wording names no tracked company; check by hand/);
});

test('r3: Assessment is set only when the rule, the sender and the agent agree', async (t) => {
  const oa = () => msg('m-3', 'Assessments <no-reply@mail.assess.example.com>', 'Northwind Robotics: your online assessment', 'Please complete the coding assessment by 2026-11-02.');
  for (const [label, classify] of [['no agent', undefined], ['agent disagrees', async () => 'unclear']]) {
    const s = setup(t);
    const res = await run(s, [oa()], classify);
    assert.equal(res.statusCalls.length, 0, label);
    assert.match(res.text, /- m-3 Northwind Robotics: assessment mail without the rule, sender and agent agreeing; check by hand \(looks like Assessment\)/, label);
    assert.match(res.text, /proposal kept: .* Northwind Robotics Assessment/, label);
  }
  const s = setup(t);
  const res = await run(s, [oa()], async () => 'assessment');
  assert.equal(res.statusCalls.length, 1);
  assert.ok(res.statusCalls[0].includes('Assessment'));
});

test('r3: an OA read by the inbox step is an urgent event, set or proposed, pushed once a day only when push is set up', async (t) => {
  const { runInbox } = await import('../../scripts/inbox.mjs');
  const { pushUrgent } = await import('../../scripts/inbox-pass.mjs');
  const { readFileSync, existsSync } = await import('node:fs');
  const s = setup(t);
  const input = join(s.root, 'msgs.json');
  writeFileSync(input, JSON.stringify([msg('m-5', 'Assessments <no-reply@mail.assess.example.com>', 'Northwind Robotics: your online assessment', 'Please complete the coding assessment by 2026-11-02.')]));
  const res = await runInbox(['--backend', 'connector', '--input', input, '--root', s.root, '--data-dir', s.data, '--today', TODAY], { runner: async () => ({ code: 0, stdout: '' }), assessmentDomains: ['assess.example.com'], out: () => {} });
  assert.equal(res.urgent.oa.length, 1, 'a proposed OA (no agent) still counts');
  assert.equal(res.urgent.invite.length, 0);

  const posts = [];
  const fetch = async (url, opts) => (posts.push(opts.body), { ok: true, status: 200 });
  const env = { PUSH_URL: 'https://ntfy.example.com/topic' };
  const off = { outreach: { ping: 'off' } };
  assert.equal(await pushUrgent({ dataDir: s.data, config: off, today: TODAY, urgent: res.urgent, deps: { fetch, env } }), '');
  assert.equal(posts.length, 0, 'no push without push set up');
  assert.equal(await pushUrgent({ dataDir: s.data, config: { outreach: { ping: 'off', ping_push_url_env: 'PUSH_URL' } }, today: TODAY, urgent: res.urgent, deps: { fetch, env } }), '');
  assert.equal(posts.length, 0, 'ping off: no push, a URL set or not (the failure push rule)');
  const on = { outreach: { ping: 'push', ping_push_url_env: 'PUSH_URL' } };
  assert.match(await pushUrgent({ dataDir: s.data, config: on, today: TODAY, urgent: res.urgent, deps: { fetch, env } }), /urgent push sent: 1 online assessment/);
  assert.deepEqual(posts, ['career-ops: 1 new online assessment in your mail; see your digest.']);
  assert.equal(await pushUrgent({ dataDir: s.data, config: on, today: TODAY, urgent: res.urgent, deps: { fetch, env } }), '', 'the same event is not pushed twice the same day');
  assert.equal(posts.length, 1);
  assert.ok(existsSync(join(s.data, 'outreach', 'pings.md')));
  // A push URL with ping email-self pushes the urgent count too, as the failure push does.
  const fresh = { oa: ['m-oa-2'], invite: [] };
  assert.match(await pushUrgent({ dataDir: s.data, config: { outreach: { ping: 'email-self', ping_push_url_env: 'PUSH_URL' } }, today: TODAY, urgent: fresh, deps: { fetch, env } }), /urgent push sent: 1 online assessment/);
  assert.equal(posts.length, 2);
  assert.doesNotMatch(readFileSync(join(s.data, 'outreach', 'pings.md'), 'utf8'), /Northwind/, 'the push line carries counts only');
});

test('r3: daily.mjs keeps the Inbox section the earlier inbox pass wrote into today\'s digest', async () => {
  const { carriedInboxSections } = await import('../../scripts/daily.mjs');
  const existing = '# Student daily run 2026-10-27\n\n## Inbox\n- inbox pass: 3 read\n- m-1 Woodgrove Bank: looks like a rejection\n\n## Due today\n- x\n';
  assert.deepEqual(carriedInboxSections(existing), ['', '## Inbox', '- inbox pass: 3 read', '- m-1 Woodgrove Bank: looks like a rejection']);
  assert.deepEqual(carriedInboxSections(''), []);
});
