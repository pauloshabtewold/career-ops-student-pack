// Every first outreach message is a warm opener that asks nothing beyond a conversation; a referral ask comes only after
// the contact replied (owner rule, 2026-12-07). Checks the shared ask detector, the same-day prompt, the LinkedIn and
// email checks, and outreach-drafts' first-message rail, which uses the same detector. Synthetic text only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linkedinKind } from '../../lib/shared/outreach-plan.mjs';
import { checkEmail, checkLinkedIn, draftPrompt, hasFirstMessageAsk } from '../../lib/shared/outreach-text.mjs';
import { rails } from '../../scripts/outreach-drafts.mjs';

const ASK_FLAG = /first message is a warm opener/;
const ASKS = [
  'Can you submit a referral on my behalf?', 'Could you send a referral my way?', 'Could you put in a referral?', 'Could you help me get a referral?',
  'I would appreciate a referral.', 'Would a referral be possible?',
  'Could I send you my resume?', 'Could you forward my profile to the recruiter?', 'Could you refer my application?', 'Would you be my referral?',
  'Could you introduce me to the hiring manager?', 'Could you connect me with the recruiter?', 'Could you refer me to the hiring manager?',
  'Would you be open to referring me?', 'Could you put in a word for me?', 'Could you put a word in with the team?',
  'Happy to forward my resume?', 'Can you pass along my application?', 'Could you flag my application to the hiring manager?',
  'Would you recommend me?', 'Would you consider recommending me?', 'Could you send my resume to the hiring manager?',
  'Can I share my resume with you?', 'Could you pass my application along?', 'Could I submit my resume through you?',
  'Could you mention my name to the team?', 'Would you be open to a referral?', 'Could you get my resume in front of the hiring manager?',
  'Could you put my name forward?',
];
const NOT_ASKS = [
  'What would you recommend me focusing on?', 'Could you tell me how your referral program works?',
  'I am sending my application today for the Intern role. What do you enjoy about the team?', "I'm submitting my resume today for the Intern role.",
  'Could you recommend me a good book on distributed systems?', 'What would you recommend me to learn before an infra internship?',
  'Could you refer me to any public talks by your team?', 'I got a referral from my professor.', 'Thanks for any referral tips you have posted.',
  'I saw your referral program page and liked how it works.', 'I referred to your talk in my class notes.',
  'I just submitted my application for the intern role (R-1042).', 'Your referral bonus post was a fun read.',
  'I hope to get my application in this week.', 'What do you enjoy most about the team?',
];

test('the ask detector catches common asks and skips a bare referral word', () => {
  for (const t of ASKS) assert.equal(hasFirstMessageAsk(t), true, t);
  for (const t of NOT_ASKS) assert.equal(hasFirstMessageAsk(t), false, t);
});

test('linkedinKind gives a first message only same-day or advice, and referral-ask only after a reply', () => {
  assert.equal(linkedinKind({ accepted: true, sameDay: true, jobId: 'R-1042' }), 'same-day');
  assert.equal(linkedinKind({ accepted: true, sameDay: false, jobId: 'R-1042' }), 'advice');
  assert.equal(linkedinKind({ accepted: true, sameDay: true, messaged: true, jobId: 'R-1042' }), 'wait');
  assert.equal(linkedinKind({ accepted: true, sameDay: true, messaged: true, replied: true, jobId: 'R-1042' }), 'referral-ask');
});

test('the same-day prompt asks for a warm opener and no referral', () => {
  const prompt = draftPrompt({ items: [{ id: '1', channel: 'linkedin', kind: 'same-day', contact: { name: 'Avery Example' } }], posting: { company: 'Co2 Example', title: 'Intern', jobId: 'R-1042' } });
  const line = prompt.split('\n').find((l) => l.startsWith('- id 1:'));
  assert.match(line, /warm opener/);
  assert.match(line, /no referral/);
  assert.doesNotMatch(line, /may ask whether they would be open to referring/);
});

test('same-day, advice and first intro drafts that ask are flagged; a later referral ask passes', () => {
  for (const ask of ASKS) {
    const text = `I applied today for the Intern role, job id R-1042. ${ask}`;
    assert.match(checkLinkedIn({ kind: 'same-day', text, jobId: 'R-1042' }).join(' | '), ASK_FLAG, ask);
    assert.match(checkLinkedIn({ kind: 'advice', text: `${text} What do you enjoy about the team?` }).join(' | '), ASK_FLAG, ask);
  }
  assert.deepEqual(checkLinkedIn({ kind: 'advice', text: 'I saw your referral program page. What do you enjoy most about the team?' }), []);
  assert.deepEqual(checkLinkedIn({ kind: 'referral-ask', text: 'Thank you for the advice. Would you be comfortable referring me for job id R-1042?', jobId: 'R-1042' }), []);
  const words = 'I am a computer science student at State University and I build small web tools in my spare time with friends.';
  const body = `${words} ${words} I applied for the Intern role, job id R-1042. Would you be open to referring me for this role?`;
  const email = { kind: 'intro', subject: 'State University student, Intern', body, signature: 'Sam Placeholder', jobId: 'R-1042' };
  assert.match(checkEmail({ ...email, first: true }).join(' | '), ASK_FLAG);
  assert.doesNotMatch(checkEmail({ ...email, first: false }).join(' | '), ASK_FLAG);
  assert.match(checkEmail({ ...email, kind: 'follow-up', first: false }).join(' | '), ASK_FLAG, 'a follow-up email comes before any reply');
});

test('outreach-drafts flags an ask in a warm opener with the shared detector, and not a bare referral word', () => {
  const job = { action: 'warm-opener', channel: 'linkedin', contact: { name: 'Avery Example', company: 'Co2 Example' } };
  for (const t of ASKS) assert.ok(rails(`Hi Avery, ${t}`, job).includes('asks for a referral in a first message'), t);
  assert.deepEqual(rails('Hi Avery, I saw your referral program page. What do you enjoy most about the team?', job), []);
  assert.ok(!rails('Hi Avery, Could you put in a word for me?', { ...job, action: 'referral-ask' }).includes('asks for a referral in a first message'), 'a referral ask comes after a reply');
  assert.deepEqual(rails('Hi Avery, Could you put in a word for me at Co2 Example?', { ...job, action: 'referral-ask' }), [], 'a referral ask naming the company passes');
  assert.ok(rails('Hi Avery, Just following up. Could you put in a word for me?', { ...job, action: 'follow-up' }).includes('asks for a referral in a first message'), 'a follow-up comes before any reply');
});
