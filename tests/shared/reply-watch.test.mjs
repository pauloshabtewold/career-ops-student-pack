// lib/shared/reply-watch.mjs: new-message detection, LinkedIn notification emails, reply events and the reaction to
// each, bounce addresses, the ping guard (own address only, no names in a push), interview credit, the call prep brief
// and the referral handoff kit. Synthetic messages only.
//
// Run:  node --test tests/shared/reply-watch.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bouncedAddress, handoffKit, interviewSource, linkedinNotification, messageKey, newMessages, pingFor, prepBrief, reactionTo, replyEvent } from '../../lib/shared/reply-watch.mjs';

test('only messages not seen before come back, oldest first, each once', () => {
  const msgs = [
    { id: 'b', ts: '2026-12-03T10:05:00Z', text: 'second' },
    { id: 'a', ts: '2026-12-03T10:00:00Z', text: 'first' },
    { id: 'a', ts: '2026-12-03T10:00:00Z', text: 'first' },
    { from: 'x@example.com', subject: 'Re: hi', text: 'no id', ts: '2026-12-03T10:10:00Z' },
  ];
  const fresh = newMessages(msgs, new Set(['id:b']));
  assert.deepEqual(fresh.map((m) => m.key), ['id:a', messageKey(msgs[3])]);
  assert.deepEqual(newMessages(msgs, new Set(fresh.map((m) => m.key).concat('id:b'))), []);
});

test('LinkedIn message notifications are read as a backup; other LinkedIn mail is not', () => {
  assert.deepEqual(linkedinNotification({ from: 'LinkedIn <messages-noreply@notify.example.com>', subject: 'Jordan Fixture sent you a message', text: 'Happy to chat about the team!' }), { name: 'Jordan Fixture', preview: 'Happy to chat about the team!' });
  assert.equal(linkedinNotification({ from: 'LinkedIn Messages', subject: 'New message from Riley Sample' }).name, 'Riley Sample');
  assert.equal(linkedinNotification({ from: 'LinkedIn Job Alerts', subject: '5 new jobs for you' }), null);
  assert.equal(linkedinNotification({ from: 'someone@example.com', subject: 'Jordan sent you a message' }), null);
});

test('reply events, first rule wins, and what outreach does next', () => {
  const ev = (text, extra = {}) => replyEvent({ text, ...extra });
  assert.equal(ev('Happy to help, but please do not contact me again about referrals.'), 'stop');
  assert.equal(ev('The role has been filled, sorry!'), 'posting-closed');
  assert.equal(ev('Unfortunately, we will not be moving forward with your application.'), 'rejection');
  assert.equal(ev('We would like to schedule an interview next week.'), 'interview');
  assert.equal(ev("I've referred you, you should get an email from our system."), 'referral-made');
  assert.equal(ev('Happy to jump on a call, send me some times.'), 'call');
  assert.equal(ev('Thanks!'), 'thanks');
  assert.equal(ev('What team are you most interested in?'), 'question');
  assert.equal(ev('Sounds good.'), 'other');
  assert.equal(replyEvent({ from: 'Mail Delivery Subsystem <mailer-daemon@mail.example.com>', subject: 'Delivery Status Notification (Failure)', text: 'x' }), 'bounce');
  assert.deepEqual(reactionTo('stop'), { draft: null, stop: true, note: 'stop request: no more messages to this person on any channel' });
  assert.equal(reactionTo('interview').draft, 'invite-reply');
  assert.equal(reactionTo('interview').creditInterview, true);
  assert.equal(reactionTo('referral-made').thankWithinDay, true);
  assert.equal(reactionTo('call').proposeTimes, true);
  assert.equal(reactionTo('posting-closed').closePosting, true);
  assert.equal(reactionTo('thanks').draft, null);
});

test('the failed address is read from a bounce report', () => {
  assert.equal(bouncedAddress("Your message wasn't delivered to riley.sample@example.com because the address couldn't be found."), 'riley.sample@example.com');
  assert.equal(bouncedAddress('nothing here'), '');
});

test('a ping reaches only the user: email to the own address, push with a count and no names', () => {
  assert.deepEqual(pingFor({ channel: 'email-self', ownAddress: 'Me@Example.com', count: 2 }), { channel: 'email-self', to: 'me@example.com', subject: 'Outreach: new reply draft', body: '2 new outreach replies have drafts waiting for your OK.' });
  assert.throws(() => pingFor({ channel: 'email-self', ownAddress: 'me@example.com', to: 'riley.sample@example.com' }), /only to your own address/);
  assert.throws(() => pingFor({ channel: 'email-self', ownAddress: '' }), /only to your own address/);
  const push = pingFor({ channel: 'push', count: 1 });
  assert.equal(push.body, '1 new outreach reply has a draft waiting for your OK.');
  assert.throws(() => pingFor({ channel: 'sms' }), /unknown ping channel/);
  // M-003-S10: the due-today kind is a count and nothing else; the reply kind keeps its wording.
  assert.equal(pingFor({ channel: 'push', count: 3, kind: 'due' }).body, '3 career-ops items are due today.');
  assert.equal(pingFor({ channel: 'push', count: 1, kind: 'due' }).body, '1 career-ops item is due today.');
  assert.equal(pingFor({ channel: 'push', count: 3 }).body, '3 new outreach replies have drafts waiting for your OK.');
});

test('interviews are credited to their source', () => {
  const li = { action: 'linkedin.message', detail: '' };
  const mail = { action: 'gmail.send', detail: 'email=r@example.com' };
  const appFollowup = { action: 'gmail.send', detail: 'followup=1' };
  assert.equal(interviewSource([li, mail], { referred: true }), 'referral');
  assert.equal(interviewSource([li, mail]), 'outreach-email');
  assert.equal(interviewSource([mail, li]), 'outreach-linkedin');
  assert.equal(interviewSource([appFollowup]), 'cold');
  assert.equal(interviewSource([]), 'cold');
});

test('prep brief and handoff kit are built from records only', () => {
  const brief = prepBrief({ contact: { name: 'Jordan Fixture', headline: 'Software Engineer' }, company: 'Example Robotics', title: 'SWE Intern', jobId: 'R-1042', lastReply: 'Happy to chat Thursday.' });
  assert.match(brief, /^# Call prep: Jordan Fixture \(Example Robotics\)/);
  assert.match(brief, /job ID R-1042/);
  assert.match(brief, /They wrote: "Happy to chat Thursday."/);
  const kit = handoffKit({ student: 'Sam Example', title: 'SWE Intern', company: 'Example Robotics', jobId: 'R-1042', url: 'https://jobs.example.com/r-1042', blurbLines: ['Built a robot arm controller in Python', 'TA for data structures', 'third', 'fourth'] });
  assert.match(kit, /job ID R-1042/);
  assert.equal((kit.match(/^- /gm) ?? []).length, 3, 'at most three blurb lines');
});

test('LinkedIn messaging and connections pages parse into threads and accepted people (saved fixture pages)', async () => {
  const { readFileSync } = await import('node:fs');
  const { join, dirname } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const { htmlLines, parseLinkedInInbox, parseAcceptedConnections, inboxMessages } = await import('../../lib/shared/reply-watch.mjs');
  const fix = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'linkedin-guard');
  const threads = parseLinkedInInbox(htmlLines(readFileSync(join(fix, 'messaging.html'), 'utf8')));
  assert.deepEqual(threads.map((t) => [t.name, t.from]), [['Jordan Fixture', 'them'], ['Morgan Mock', 'me'], ['Riley Sample', 'them']]);
  assert.equal(threads[0].preview, 'Happy to help! Want to hop on a quick call next week?');
  const msgs = inboxMessages(threads, '2026-12-03T15:00:00Z');
  assert.deepEqual(msgs.map((m) => m.from), ['Jordan Fixture', 'Riley Sample'], 'only threads where they wrote last');
  assert.equal(msgs[0].channel, 'linkedin');
  const people = parseAcceptedConnections(htmlLines(readFileSync(join(fix, 'connections.html'), 'utf8')));
  assert.deepEqual(people.map((p) => [p.name, p.connected]), [['Morgan Mock', 'December 1, 2026'], ['Casey Stub', '3 weeks ago']]);
  assert.deepEqual(parseLinkedInInbox('Home\nMy Network\nMessaging'), []);
});

// Review fix 2: the stop rule reads only the person's own words. Saved emails with real notification and ATS footers.
test('a footer unsubscribe link or quoted history is never a stop; a stop in a notification preview is', async () => {
  const { readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { ownText } = await import('../../lib/shared/reply-watch.mjs');
  const fix = (f) => readFileSync(join(import.meta.dirname, '..', 'fixtures', 'reply-watch', f), 'utf8');
  const li = { from: 'LinkedIn <messages-noreply@linkedin.example.com>', subject: 'Jordan Fixture sent you a message', text: fix('linkedin-notification.txt') };
  assert.equal(replyEvent(li), 'call');
  assert.doesNotMatch(linkedinNotification(li).preview, /Unsubscribe|LinkedIn Corporation/);
  assert.equal(replyEvent({ from: 'Riley Sample <riley@example-ats.example.com>', subject: 'Re: State University student', text: fix('ats-relay-reply.txt') }), 'interview', 'a call request, not a stop');
  assert.equal(replyEvent({ from: 'riley.sample@example.com', subject: 'Re: hello', text: fix('quoted-stop.txt') }), 'question');
  assert.doesNotMatch(ownText(fix('quoted-stop.txt')), /Do not contact/);
  assert.equal(replyEvent({ from: 'LinkedIn <messages-noreply@linkedin.example.com>', subject: 'Quinn Example sent you a message', text: fix('linkedin-notification-stop.txt') }), 'stop');
  for (const t of ['Stop reaching out.', "Please don't reach out to me again.", 'Please take me off your list.', 'Not interested, thanks.']) assert.equal(replyEvent({ from: 'a@example.com', subject: 'Re: hi', text: t }), 'stop', t);
});
