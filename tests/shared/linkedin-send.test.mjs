// lib/shared/linkedin-send.mjs: the pure checks around an approved LinkedIn send made by an agent in the student's own
// Chrome. Synthetic names and example links only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { itemProblem, profileFor, profileProblem, profileUrl, sendKind, sendSteps, sentConfirmed } from '../../lib/shared/linkedin-send.mjs';

test('sendKind maps each LinkedIn item action to its budget send kind and ignores email items', () => {
  assert.equal(sendKind({ channel: 'linkedin', action: 'connect' }), 'linkedin.connect');
  assert.equal(sendKind({ channel: 'linkedin', action: 'follow-up' }), 'linkedin.nudge');
  for (const action of ['warm-opener', 'same-day', 'referral-ask', 'intro', 'reply']) assert.equal(sendKind({ channel: 'linkedin', action }), 'linkedin.message');
  assert.equal(sendKind({ channel: 'email', action: 'intro' }), null);
});

test('itemProblem refuses a note while notes are off and a message with no text', () => {
  const base = { channel: 'linkedin', target: 'Contact Alpha', company: 'Acme Example' };
  assert.equal(itemProblem({ ...base, action: 'connect', message: '' }), null);
  assert.match(itemProblem({ ...base, action: 'connect', message: 'Hi' }), /notes are off/);
  assert.equal(itemProblem({ ...base, action: 'connect', message: 'Hi' }, { notesOn: true }), null);
  assert.match(itemProblem({ ...base, action: 'warm-opener', message: ' ' }), /no text/);
  assert.match(itemProblem({ channel: 'email', action: 'intro' }), /not a LinkedIn item/);
});

test('profileUrl keeps only /in/ profile links, in one canonical form', () => {
  assert.equal(profileUrl('https://uk.linkedin.com/in/Example-Alpha?trk=x'), 'https://www.linkedin.com/in/example-alpha/');
  assert.equal(profileUrl('linkedin.com/in/example-alpha/'), 'https://www.linkedin.com/in/example-alpha/');
  assert.equal(profileUrl('https://www.linkedin.com/company/acme'), '');
  assert.equal(profileUrl('https://evil.example/in/linkedin.com/in/x'), '');
});

test('profileFor needs exactly one saved profile for the approved person', () => {
  const item = { target: 'Contact Alpha', company: 'Acme Example' };
  const row = (url, name = 'Contact Alpha') => ({ name, company: 'Acme Example', url });
  assert.deepEqual(profileFor(item, [row('https://www.linkedin.com/in/example-alpha'), row('linkedin.com/in/Example-Alpha/')]), { url: 'https://www.linkedin.com/in/example-alpha/' });
  assert.match(profileFor(item, [row('https://www.linkedin.com/in/other', 'Contact Beta')]).problem, /no LinkedIn profile link/);
  assert.match(profileFor(item, [row('https://www.linkedin.com/in/a-one'), row('https://www.linkedin.com/in/a-two')]).problem, /2 different LinkedIn profiles/);
});

test('profileProblem reads only the profile card for Connect, Pending and Message', () => {
  const page = (card) => ({ text: `Home My Network Messaging\nContact Alpha\nEngineer\n${card}\n${'x'.repeat(900)}\nPeople also viewed\nSam Other Connect Pending` });
  assert.equal(profileProblem('linkedin.connect', page('Connect Message'), 'Contact Alpha'), null);
  assert.match(profileProblem('linkedin.connect', page('Pending'), 'Contact Alpha'), /already pending/);
  assert.match(profileProblem('linkedin.connect', page('Message More'), 'Contact Alpha'), /no Connect control/);
  assert.equal(profileProblem('linkedin.message', page('· 1st Message More'), 'Contact Alpha'), null);
  assert.match(profileProblem('linkedin.message', page('Message'), 'Contact Beta'), /does not show Contact Beta/);
});

test('the card ends at the first section heading, so a sidebar inside the window never counts', () => {
  const near = (card) => ({ text: `Home\nContact Alpha\nEngineer\n${card}\nPeople also viewed\nSam Other Connect Pending\nPat Other Message` });
  assert.match(profileProblem('linkedin.connect', near('Message More'), 'Contact Alpha'), /no Connect control/);
  assert.equal(profileProblem('linkedin.connect', near('Connect Message'), 'Contact Alpha'), null);
  assert.match(profileProblem('linkedin.message', near('More'), 'Contact Alpha'), /no Message control/);
  assert.match(profileProblem('linkedin.message', near('Connect Message'), 'Contact Alpha'), /not a 1st-degree connection yet/);
  assert.equal(sentConfirmed('linkedin.connect', near('Connect More'), 'Contact Alpha', ''), false);
});

test('sentConfirmed needs Pending on the card or the exact message text', () => {
  assert.equal(sentConfirmed('linkedin.connect', { text: 'Contact Alpha\nPending' }, 'Contact Alpha', ''), true);
  assert.equal(sentConfirmed('linkedin.connect', { text: 'Contact Alpha\nConnect' }, 'Contact Alpha', ''), false);
  assert.equal(sentConfirmed('linkedin.message', { text: 'Contact Alpha\nHi   there,\nthanks' }, 'Contact Alpha', 'Hi there, thanks'), true);
  assert.equal(sentConfirmed('linkedin.message', { text: 'Contact Alpha' }, 'Contact Alpha', 'Hi there'), false);
  assert.equal(sentConfirmed('linkedin.message', { text: 'Contact Beta\nHi there' }, 'Contact Alpha', 'Hi there'), false);
  assert.equal(sentConfirmed('linkedin.connect', { text: 'Contact Alpha\nConnect\nInvitation sent to Contact Alpha' }, 'Contact Alpha', ''), true);
  assert.equal(sentConfirmed('linkedin.connect', { text: 'Contact Alpha\nConnect\nInvitation sent to Sam Other' }, 'Contact Alpha', ''), false);
});

test('sendSteps tells the agent to stop on a check page and never to add a note to a plain request', () => {
  const steps = sendSteps({ kind: 'linkedin.connect', url: 'https://www.linkedin.com/in/example-alpha/', name: 'Contact Alpha', text: '', stopCmd: 'STOP', doneCmd: 'DONE' }).join('\n');
  assert.match(steps, /STOP --state captcha/);
  assert.match(steps, /Send without a note/);
  assert.match(steps, /DONE --page-file/);
});
