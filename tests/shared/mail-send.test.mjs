// lib/shared/mail-send.mjs: the pure checks around an approved email sent by an agent in Gmail in the student's own
// Chrome. Synthetic names and example.com addresses only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { composeLink, mailProblem, mailSent, mailSteps, pageProblem, sentLink } from '../../lib/shared/mail-send.mjs';

const item = { channel: 'email', target: 'Contact Alpha', company: 'Acme Example', to: 'alpha@example.com', subject: 'Hello', message: 'Hi there' };
const mail = { to: 'alpha@example.com', subject: 'Hello', body: 'Hi there' };

test('mailProblem needs an email item with one plain address, a subject and text', () => {
  assert.equal(mailProblem(item), null);
  assert.match(mailProblem({ ...item, channel: 'linkedin' }), /not an email/);
  assert.match(mailProblem({ ...item, to: 'a@example.com, b@example.com' }), /single plain/);
  assert.match(mailProblem({ ...item, subject: ' ' }), /no subject/);
  assert.match(mailProblem({ ...item, message: '' }), /no text/);
});

test('the compose and Sent links carry the approved fields', () => {
  assert.match(composeLink(mail), /^https:\/\/mail\.google\.com\/mail\/u\/0\/\?view=cm&fs=1&to=alpha%40example\.com&su=Hello&body=Hi%20there$/);
  assert.match(decodeURIComponent(sentLink(mail)), /in:sent to:alpha@example.com subject:"Hello"/);
});

test('pageProblem refuses a page that is not Gmail and a sign-in page', () => {
  assert.equal(pageProblem({ url: 'https://mail.google.com/mail/u/0/#inbox', text: 'Inbox' }), null);
  assert.match(pageProblem({ url: 'https://evil.example/mail.google.com', text: 'Inbox' }), /not Gmail/);
  assert.match(pageProblem({ url: 'https://mail.google.com/mail/u/0/', text: "Verify it's you" }), /sign-in/);
});

test('mailSent needs the subject plus the address or the name, never a bare "Message sent"', () => {
  const at = (text) => ({ url: 'https://mail.google.com/mail/u/0/#sent', text });
  const query = 'in:sent to:alpha@example.com subject:"Hello"';
  assert.equal(mailSent(at(`${query}\nNo messages matched your search. Hi there`), mail, 'Contact Alpha'), false, 'empty search');
  assert.equal(mailSent(at(`${query}\nInbox Sent`), mail, 'Contact Alpha'), false, 'search box echo alone');
  assert.equal(mailSent({ url: 'https://mail.google.com/mail/u/0/?view=cm&fs=1&to=alpha', text: 'To alpha@example.com Subject Hello Hi there' }, mail, 'Contact Alpha'), false, 'compose page');
  assert.equal(mailSent(at('To: alpha@example.com Hello - An older note'), mail, 'Contact Alpha'), false, 'older email with the same subject');
  assert.equal(mailSent(at('To: alpha@example.com Hello - Hi there'), mail, 'Contact Alpha'), true);
  assert.equal(mailSent(at('To: Contact Alpha Hello - Hi there'), mail, 'Contact Alpha'), true);
  assert.equal(mailSent(at('Message sent. Undo'), mail, 'Contact Alpha'), false);
  assert.equal(mailSent(at('To: beta@example.com Hello'), mail, 'Contact Alpha'), false);
  assert.equal(mailSent({ url: 'https://example.com', text: 'alpha@example.com Hello' }, mail, 'Contact Alpha'), false);
});

test('mailSteps says to send once, add nobody, and run done with the Sent page', () => {
  const steps = mailSteps({ mail, name: 'Contact Alpha', doneCmd: 'DONE' }).join('\n');
  assert.match(steps, /Click Send once/);
  assert.match(steps, /Never add a recipient, a CC, a BCC/);
  assert.match(steps, /DONE --url/);
});
