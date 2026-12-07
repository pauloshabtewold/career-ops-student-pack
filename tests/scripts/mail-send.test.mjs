// Approved emails sent by an agent in Gmail in the student's own Chrome: mail-send.mjs pending spends only an approved,
// unspent email item after the page and budget checks, done logs it only when the Sent folder page shows it, and every
// refusal leaves the action log without a gmail.pending or gmail.send row. budget.mjs runs for real on a scratch pack;
// no browser or Gmail page is reached. Synthetic names and example.com addresses only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeBatches } from '../../lib/batch-file.mjs';
import { main } from '../../scripts/mail-send.mjs';
import { makePack, readLog } from '../helpers/budget-harness.mjs';
import { A, ACME, EMAIL, OB, approve, realToday } from '../helpers/outreach-harness.mjs';

const TEXT = 'Hello Contact,\n\nThanks for the chat about the campus team.\n\nBest regards,\nSam Placeholder';
const SUBJECT = 'Campus team chat';
const INBOX = 'https://mail.google.com/mail/u/0/#inbox';
const SENT = 'https://mail.google.com/mail/u/0/#search/in%3Asent';

async function pack(items = '1') {
  const p = await makePack();
  const item = { company: ACME, role: `${A} (warm-opener, email to ${EMAIL[A]})`, score: null, preview: TEXT, link: '', message: TEXT, action: 'warm-opener', channel: 'email', target: A, to: EMAIL[A], subject: SUBJECT };
  const [id] = writeBatches(p.dataDir, { date: OB.slice(0, 10), kind: 'outreach', items: [item, { ...item }, { ...item, subject: '' }, { ...item, not_before: '2099-01-01T09:00:00Z' }] });
  assert.equal(id, OB);
  approve(p, items, { today: realToday() });
  return p;
}
function page(p, tag, text) {
  const file = join(p.root, `page-${tag}.txt`);
  writeFileSync(file, text);
  return file;
}
const cli = async (p, args) => {
  const said = [];
  const code = await main([...args, '--root', p.root, '--data-dir', p.dataDir], { say: (l) => said.push(String(l)) });
  return { code, text: said.join('\n') };
};
const ids = (n) => ['--batch-id', OB, '--item', String(n)];
const gmailRows = async (p) => (await readLog(p)).map((r) => r.action).filter((a) => a.startsWith('gmail.'));

test('an approved email: next names it, pending spends it once, done logs it from the Sent folder page', async () => {
  const p = await pack('1');
  try {
    const next = await cli(p, ['next']);
    assert.equal(next.code, 0, next.text);
    assert.match(next.text, new RegExp(`to: ${EMAIL[A]}`));
    assert.match(next.text, /subject: Campus team chat/);
    const inbox = page(p, 'inbox', 'Inbox Compose Primary');
    const pend = await cli(p, ['pending', ...ids(1), '--url', INBOX, '--page-file', inbox]);
    assert.equal(pend.code, 0, pend.text);
    assert.match(pend.text, /view=cm/);
    assert.match(pend.text, /Click Send once/);
    const again = await cli(p, ['pending', ...ids(1), '--url', INBOX, '--page-file', inbox]);
    assert.equal(again.code, 3, `a spent item is refused: ${again.text}`);
    const done = await cli(p, ['done', ...ids(1), '--url', SENT, '--page-file', page(p, 'sent', `Sent\nTo: ${EMAIL[A]}\n${SUBJECT} - Hello Contact, Thanks for the chat about the campus team. Best regards`)]);
    assert.equal(done.code, 0, done.text);
    assert.deepEqual(await gmailRows(p), ['gmail.pending', 'gmail.send']);
    assert.equal(readdirSync(join(p.dataDir, 'threads')).length, 1, 'the email is kept in the thread file');
  } finally {
    p.cleanup();
  }
});

test('refusals spend nothing: unapproved, no subject, a sign-in page, a page that is not Gmail', async () => {
  const p = await pack('1,3');
  try {
    const cases = [
      { n: 2, url: INBOX, text: 'Inbox', why: /no unused logged approval/ },
      { n: 3, url: INBOX, text: 'Inbox', why: /no subject/ },
      { n: 1, url: 'https://accounts.google.com/signin', text: 'Choose an account', why: /not Gmail/ },
      { n: 1, url: INBOX, text: 'Sign in to continue to Gmail', why: /sign-in page/ },
    ];
    for (const c of cases) {
      const res = await cli(p, ['pending', ...ids(c.n), '--url', c.url, '--page-file', page(p, `c${c.n}`, c.text)]);
      assert.equal(res.code, 3, res.text);
      assert.match(res.text, c.why);
    }
    assert.deepEqual(await gmailRows(p), []);
  } finally {
    p.cleanup();
  }
});

test('done needs the subject and the recipient on a Gmail page; an unconfirmed send stays spent', async () => {
  const p = await pack('1');
  try {
    assert.equal((await cli(p, ['done', ...ids(1), '--url', SENT, '--page-file', page(p, 'x', SUBJECT)])).code, 3, 'no pending row yet');
    assert.equal((await cli(p, ['pending', ...ids(1), '--url', INBOX, '--page-file', page(p, 'inbox', 'Inbox')])).code, 0);
    const toast = await cli(p, ['done', ...ids(1), '--url', SENT, '--page-file', page(p, 'toast', 'Message sent. Undo View message')]);
    assert.equal(toast.code, 5, toast.text);
    const other = await cli(p, ['done', ...ids(1), '--url', SENT, '--page-file', page(p, 'other', `To: someone@example.com\n${SUBJECT}`)]);
    assert.equal(other.code, 5, other.text);
    assert.deepEqual(await gmailRows(p), ['gmail.pending']);
    assert.equal((await cli(p, ['pending', ...ids(1), '--url', INBOX, '--page-file', page(p, 'inbox2', 'Inbox')])).code, 3, 'still spent');
    assert.ok(!existsSync(join(p.dataDir, 'threads')) || readdirSync(join(p.dataDir, 'threads')).length === 0);
  } finally {
    p.cleanup();
  }
});

test('pending keeps the item send window: an email not due yet waits and spends nothing; done twice logs once', async () => {
  const p = await pack('1,4');
  try {
    const early = await cli(p, ['pending', ...ids(4), '--url', INBOX, '--page-file', page(p, 'early', 'Inbox')]);
    assert.equal(early.code, 4, early.text);
    assert.deepEqual(await gmailRows(p), []);
    assert.equal((await cli(p, ['pending', ...ids(1), '--url', INBOX, '--page-file', page(p, 'inbox', 'Inbox')])).code, 0);
    const sent = page(p, 'sent', `To: ${EMAIL[A]}\n${SUBJECT} - ${TEXT}`);
    assert.equal((await cli(p, ['done', ...ids(1), '--url', SENT, '--page-file', sent])).code, 0);
    const twice = await cli(p, ['done', ...ids(1), '--url', SENT, '--page-file', sent]);
    assert.equal(twice.code, 0, twice.text);
    assert.match(twice.text, /already logged/);
    assert.deepEqual(await gmailRows(p), ['gmail.pending', 'gmail.send']);
  } finally {
    p.cleanup();
  }
});
