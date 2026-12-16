// scripts/reply-watch.mjs: the poll is code-only for seen and non-outreach mail; a new outreach reply gets one drafting
// call in the contact's tone, a batch item and a ping; bounces, stop requests, referrals, interviews and calls get their
// reactions; LinkedIn inbox reads need the acknowledgement and keep their hourly limit. Synthetic data only.
//
// Run:  node --test tests/scripts/reply-watch.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { serializeTsv } from '../../lib/tsv.mjs';
import { makeRoot } from '../helpers/script-harness.mjs';
import { main } from '../../scripts/reply-watch.mjs';

const CV = '# Sam Placeholder\n\nState University, B.S. Computer Science, 2027\n\n- Built a Python service that cut report time by 40 percent\n';
const SENT = [
  { ts: '2026-12-01T15:00:00Z', date: '2026-12-01', session: 's', action: 'gmail.send', target: 'Riley Sample', company: 'Example Robotics', approval: 'send all', detail: 'email=riley.sample@example.com;batch=b1;item=1' },
  { ts: '2026-12-01T16:00:00Z', date: '2026-12-01', session: 's', action: 'linkedin.message', target: 'Jordan Fixture', company: 'Example Robotics', approval: 'send all', detail: '' },
];
const msg = (id, from, subject, text) => ({ id, ts: '2026-12-03T14:00:00Z', from, subject, text });

function setup(config = '') {
  const r = makeRoot({ config: `outreach:\n  school: "State University"\n${config}` });
  r.write('cv.md', CV);
  writeFileSync(join(r.data, 'action-log.tsv'), serializeTsv(['ts', 'date', 'session', 'action', 'target', 'company', 'approval', 'detail'], SENT));
  return r;
}
async function run(r, argv, deps = {}) {
  const lines = [];
  const code = await main([...argv, '--root', r.root, '--data-dir', r.data, '--today', '2026-12-03'], { say: (l) => lines.push(l), nowFn: () => new Date('2026-12-03T15:00:00Z'), verify: false, ...deps });
  return { code, out: lines.join('\n') };
}
function writeInput(r, list) {
  const file = join(r.root, 'inbox.json');
  writeFileSync(file, JSON.stringify(list));
  return file;
}
const headless = (calls) => async ({ prompt }) => {
  calls.push(prompt);
  return { text: JSON.stringify({ drafts: [{ id: '1', subject: 'Re: thanks', body: 'Thank you so much for writing back. A short call next week would be great, and I can work around your schedule.' }] }) };
};

test('only a new reply from an outreach contact costs a drafting call; a second poll costs nothing', async () => {
  const r = setup();
  try {
    const calls = [];
    const input = writeInput(r, [msg('m1', 'Riley Sample <riley.sample@example.com>', 'Re: State University student', 'Happy to chat! Want to hop on a quick call next week?'), msg('m2', 'News <news@example.org>', 'Weekly digest', 'Top stories')]);
    const first = await run(r, ['poll', '--input', input], { headless: headless(calls) });
    assert.equal(first.code, 0, first.out);
    assert.equal(calls.length, 1);
    assert.match(calls[0], /casual register|neutral register/, 'the reply mirrors the tone');
    assert.match(first.out, /2 new message\(s\), 1 from outreach contacts, 1 draft/);
    const batch = JSON.parse(readFileSync(join(r.data, 'batches', '2026-12-03-outreach-1.json'), 'utf8'));
    assert.equal(batch.items[0].to, 'riley.sample@example.com');
    assert.match(batch.items[0].preview, /Times to offer/);
    assert.ok(r.list('data/outreach/prep').length === 1, 'a prep brief for the call');
    assert.match(r.read('data/outreach/pings.md'), /reply: 1 outreach reply drafted/);
    const second = await run(r, ['poll', '--input', input], { headless: headless(calls) });
    assert.match(second.out, /no new messages/);
    assert.equal(calls.length, 1);
  } finally {
    r.cleanup();
  }
});

test('a stop request and a bounce are recorded with no drafting call', async () => {
  const r = setup();
  try {
    const input = writeInput(r, [
      msg('m3', 'Riley Sample <riley.sample@example.com>', 'Re: hello', 'Please do not contact me again.'),
      msg('m4', 'Mail Delivery Subsystem <mailer-daemon@example.net>', 'Delivery Status Notification (Failure)', 'Your message to riley.sample@example.com could not be delivered.'),
    ]);
    const res = await run(r, ['poll', '--input', input], { headless: async () => assert.fail('no call') });
    assert.match(res.out, /asked to stop/);
    assert.match(r.read('data/outreach/stops.tsv'), /Riley Sample\tExample Robotics/);
    assert.match(r.read('data/outreach/bounces.tsv'), /riley\.sample@example\.com\texample\.com\tfirst\.last/);
  } finally {
    r.cleanup();
  }
});

test('a LinkedIn notification email for a referral records it and drafts a thank-you with a handoff kit', async () => {
  const r = setup();
  try {
    const calls = [];
    const input = writeInput(r, [msg('m5', 'LinkedIn <messages-noreply@linkedin.example.com>', 'Jordan Fixture sent you a message', 'I just referred you, you should get an email from our system soon.')]);
    const res = await run(r, ['poll', '--input', input], { headless: headless(calls) });
    assert.equal(calls.length, 1, res.out);
    assert.match(r.read('data/contacts.tsv'), /Example Robotics\tJordan Fixture\treferred/);
    const batch = JSON.parse(readFileSync(join(r.data, 'batches', '2026-12-03-outreach-1.json'), 'utf8'));
    assert.equal(batch.items[0].channel, 'linkedin');
    assert.match(batch.items[0].preview, /Referral kit for Sam Placeholder/);
  } finally {
    r.cleanup();
  }
});

test('an interview is credited to its source', async () => {
  const r = setup();
  try {
    const input = writeInput(r, [msg('m6', 'riley.sample@example.com', 'Next steps', 'We would like to schedule an interview with you next week.')]);
    await run(r, ['poll', '--input', input], { headless: headless([]) });
    assert.match(r.read('data/outreach/credits.tsv'), /Example Robotics\tRiley Sample\toutreach-linkedin|Example Robotics\tRiley Sample\toutreach-email/);
  } finally {
    r.cleanup();
  }
});

test('the LinkedIn inbox read needs the acknowledgement and keeps its hourly limit', async () => {
  const plain = setup();
  try {
    const res = await run(plain, ['linkedin'], { probe: { result: 'pass' }, readPage: async () => assert.fail('no read') });
    assert.equal(res.code, 3);
  } finally {
    plain.cleanup();
  }
  const r = setup('  linkedin_risk_ack: "2026-12-07"\nchrome_in_schedule: "yes"\n');
  try {
    const reads = [];
    const readPage = async (opts) => (reads.push(opts.url), { ok: true, output: 'Messaging\nJordan Fixture: thanks for connecting' });
    assert.equal((await run(r, ['linkedin'], { probe: { result: 'pass' }, readPage, headless: headless([]) })).code, 0);
    assert.equal(reads.length, 2);
    const again = await run(r, ['linkedin'], { probe: { result: 'pass' }, readPage });
    assert.equal(again.code, 4);
    assert.equal(reads.length, 2);
  } finally {
    r.cleanup();
  }
});

test('the LinkedIn inbox read parses conversations into the poll and records accepted invitations (saved pages)', async () => {
  const { htmlLines } = await import('../../lib/shared/reply-watch.mjs');
  const { PACK_ROOT } = await import('../helpers/script-harness.mjs');
  const fix = join(PACK_ROOT, 'tests', 'fixtures', 'linkedin-guard');
  const r = setup('  linkedin_risk_ack: "2026-12-07"\nchrome_in_schedule: "yes"\n');
  try {
    writeFileSync(join(r.data, 'contacts.tsv'), serializeTsv(['date', 'company', 'name', 'stage'], [{ date: '2026-11-28', company: 'Example Robotics', name: 'Morgan Mock', stage: 'connect' }]));
    const pages = { messaging: htmlLines(readFileSync(join(fix, 'messaging.html'), 'utf8')), connections: htmlLines(readFileSync(join(fix, 'connections.html'), 'utf8')) };
    const readPage = async (opts) => ({ ok: true, output: opts.url.includes('/messaging/') ? pages.messaging : pages.connections });
    const calls = [];
    const res = await run(r, ['linkedin'], { probe: { result: 'pass' }, readPage, headless: headless(calls) });
    assert.equal(res.code, 0, res.out);
    assert.match(res.out, /3 LinkedIn conversation\(s\) read/);
    assert.equal(calls.length, 1, 'one draft: Jordan Fixture is an outreach contact; Riley Sample has no LinkedIn send');
    const batch = JSON.parse(readFileSync(join(r.data, 'batches', '2026-12-03-outreach-1.json'), 'utf8'));
    assert.equal(batch.items[0].target, 'Jordan Fixture');
    assert.match(batch.items[0].preview, /Times to offer/, 'a call request gets proposed times');
    assert.match(res.out, /1 accepted invitation\(s\) recorded/);
    assert.match(r.read('data/contacts.tsv'), /Example Robotics\tMorgan Mock\taccepted/);
  } finally {
    r.cleanup();
  }
});
