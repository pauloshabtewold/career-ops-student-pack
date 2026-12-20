// A saved Yes or No answers only its own question: a work authorization, sponsorship or citizenship question takes the
// saved answer of that same question, in the shared check and through session-fill answer, whatever the saved key is
// called and however the question is worded. Run:  node --test tests/scripts/sponsor-answers.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as ats from '../../lib/ats-fields.mjs';
import { canonicalQuestionKey, findSavedByCanonical, savedKeyFits } from '../../lib/shared/form-answers.mjs';
import { checkSessionAnswer } from '../../lib/shared/session-answer.mjs';
import { BATCH, PLAN, sessionRoot } from '../helpers/session-fill-fixture.mjs';

const AUTH = 'Are you legally authorized to work in the United States?';
const SPONSOR = 'Will you now or in the future require sponsorship for employment visa status?';
const opposite = { Yes: 'No', No: 'Yes' };

// One application_answers map; every named answer holds the same text, so an accepted one is accepted for its name alone.
const profileOf = (authorization, sponsorship, named = authorization) => `candidate:
  full_name: "Jordan Testwell"
  phone: "555-0100"
  last_name: "No"
needs_h1b: "${named}"
opt_cpt: "${named}"
ead: "${named}"
visa:
  status: "${named}"
location:
  visa_status: "${named}"
application_answers:
  work_authorization: "${authorization}"
  requires_sponsorship: "${sponsorship}"
  sponsorship: "${sponsorship}"
  needs_h1b: "${named}"
  opt_cpt: "${named}"
  ead: "${named}"
  tn_status: "${named}"
  lawful_status: "${named}"
  visa:
    status: "${named}"
  us_citizen: "${named}"
  willing_to_relocate: "${named}"
  clearance_eligible: "${named}"
  remote_ok: "${named}"
  drivers_license: "${named}"
  highest_degree_completed: "No degree yet"
  notice_period: "None"
  questions:
    "can you be employed in the us": "${named}"
    "do you hold an ead": "${named}"
    "are you authorized to work in the us": "${authorization}"
    "are you authorized to work in canada": "${named}"
    "are you willing to relocate": "${named}"
    "do you have a forklift license": "${named}"
    "what is your favorite programming language": "Python"
`;
const NAMED = ['needs_h1b', 'opt_cpt', 'ead', 'visa.status'].flatMap((key) => [`saved:${key}`, `profile:${key}`]);
const OWN = ['saved:work_authorization', 'saved:requires_sponsorship', 'profile:application_answers.work_authorization', 'profile:application_answers.requires_sponsorship'];
const OTHER = ['saved:sponsorship', 'saved:us_citizen', 'saved:tn_status', 'saved:lawful_status', 'saved:willing_to_relocate', 'profile:location.visa_status', 'saved:questions.do you hold an ead', 'saved:questions.are you authorized to work in the us', 'saved:questions.are you willing to relocate'];
const KINDS = [['radio', ['Yes', 'No']], ['combobox', undefined], ['text', undefined]];

// Runs answer on a fresh synthetic root (the command finds a field by selector and keeps its first label).
async function answer({ label, key, kind, options, value, source, profile }) {
  const plan = (dir) => {
    const p = PLAN(dir);
    // A US-only posting, so a wording that names no country is the US question (posting-country.test.mjs has the rest).
    return { ...p, location: 'Austin, TX', fields: [...p.fields, { selector: '#asked', label, type: kind, required: true, ...(key ? { key } : {}), ...(options ? { options } : {}) }] };
  };
  const s = sessionRoot({ plan, profile });
  try {
    const code = await s.run(['answer', '--batch-id', BATCH, '--item', '1', '--field', '#asked', '--value', value, '--source', source]);
    return { code, said: s.lines.join(' | '), field: s.read().fields.find((f) => f.selector === '#asked') };
  } finally {
    s.cleanup();
  }
}

async function refusedEverywhere(label, sources, { key, named } = {}) {
  for (const [authorization, sponsorship] of [['Yes', 'No'], ['No', 'Yes']]) {
    const profile = profileOf(authorization, sponsorship, named ?? authorization);
    for (const source of sources) for (const [kind, options] of KINDS) for (const value of ['Yes', 'No']) {
      const r = await answer({ label, key, kind, options, value, source, profile });
      const at = `${label} | ${source} | ${kind} ${value} | saved authorization ${authorization}`;
      assert.equal(r.code, 3, `${at}: ${r.said}`);
      assert.equal(r.field.value, undefined, at);
      assert.match(r.said, /ask the student/, at);
      assert.doesNotMatch(r.said.replaceAll(source, ''), /\b(saved|profile):|use the saved answer/, `${at}: the refusal points to another saved answer`);
    }
  }
}

// Wordings the command does not recognize as one of the two questions, then wordings it does.
for (const label of ['Can you be employed in the US?', 'Will you require sponsership?', 'Will you need a TN?', 'Legal Status', 'Do you have permission to work here?', 'Do you need a visa to work in the US?', 'Will you require an H-1B visa?', AUTH, SPONSOR]) {
  test(`answer: ${JSON.stringify(label)} takes no Yes or No from a visa answer saved under a name of the student's own`, () => refusedEverywhere(label, NAMED));
}

for (const label of ['Can you be employed in the US?', 'Will you require sponsership?', 'Can you work in Brazil?', 'Are you able to work in the US without restrictions?', 'Will you need us to file a petition for you?']) {
  test(`answer: ${JSON.stringify(label)} takes no other saved answer either`, () => refusedEverywhere(label, [...OWN, ...OTHER]));
}

test('answer: a field keyed to its question is held to that kind of answer, and a field keyed to something else takes none of them', async () => {
  await refusedEverywhere('Can you be employed in the US?', ['saved:willing_to_relocate', 'saved:needs_h1b', 'saved:requires_sponsorship', 'saved:questions.do you hold an ead'], { key: 'work_authorization' });
  await refusedEverywhere('Will you require sponsership?', ['saved:willing_to_relocate', 'saved:needs_h1b', 'saved:work_authorization', 'saved:us_citizen'], { key: 'requires_sponsorship' });
  await refusedEverywhere(AUTH, ['saved:needs_h1b', 'saved:ead', 'saved:requires_sponsorship'], { key: 'relocation' });
});

test('answer: the plain US questions still take their own saved answer, both ways, keyed or not', async () => {
  const cases = [
    [AUTH, 'saved:work_authorization', 'authorization'], [AUTH, 'profile:application_answers.work_authorization', 'authorization'],
    ['Do you have the right to work in the United States?', 'saved:work_authorization', 'authorization'],
    ['Are you authorized to work in the US?', 'saved:questions.are you authorized to work in the us', 'authorization'],
    [AUTH, 'saved:questions.are you authorized to work in the us', 'authorization'],
    [SPONSOR, 'saved:requires_sponsorship', 'sponsorship'], ['Will you require visa sponsorship?', 'saved:requires_sponsorship', 'sponsorship'],
    ['Do you need a visa to work in the US?', 'saved:requires_sponsorship', 'sponsorship'],
  ];
  for (const [authorization, sponsorship] of [['Yes', 'No'], ['No', 'Yes'], ['Yes', 'Yes']]) {
    const profile = profileOf(authorization, sponsorship);
    for (const [label, source, kind] of cases) for (const key of [undefined, kind === 'authorization' ? 'work_authorization' : 'requires_sponsorship']) for (const [type, options] of KINDS) {
      const right = kind === 'authorization' ? authorization : sponsorship;
      const yes = await answer({ label, key, kind: type, options, value: right, source, profile });
      assert.equal(yes.code, 0, `${label} | ${source} | ${type} | key ${key}: ${yes.said}`);
      assert.equal(yes.field.value, right);
      assert.equal((await answer({ label, key, kind: type, options, value: opposite[right], source, profile })).code, 3, `${label} | ${source} | ${type}: the opposite answer`);
    }
  }
});

test('answer: worded saved answers on the plain US questions are read as before', async () => {
  const run = (label, source, value, authorization, sponsorship) => answer({ label, kind: 'radio', options: ['Yes', 'No'], value, source, profile: profileOf(authorization, sponsorship, 'Yes') }).then((r) => r.code);
  assert.equal(await run(AUTH, 'saved:work_authorization', 'Yes', 'US citizen', 'No'), 0);
  assert.equal(await run(AUTH, 'saved:work_authorization', 'No', 'No sponsorship needed', 'No'), 3);
  assert.equal(await run(SPONSOR, 'saved:requires_sponsorship', 'No', 'Yes', 'No sponsorship needed'), 0);
  assert.equal(await run(SPONSOR, 'saved:requires_sponsorship', 'No', 'Yes', 'No, but I will need H-1B later'), 3);
  assert.equal(await run(SPONSOR, 'saved:work_authorization', 'Yes', 'US citizen', 'No'), 3);
});

test('answer: an exact saved question, a citizenship answer on its own question and ordinary saved answers still ground', async () => {
  const profile = profileOf('Yes', 'No', 'Yes');
  const radio = ['radio', ['Yes', 'No']];
  const text = ['text', undefined];
  const cases = [
    ['Can you be employed in the US?', radio, 'Yes', 'saved:questions.can you be employed in the us'],
    ['Are you legally authorized to work in Canada?', radio, 'Yes', 'saved:questions.are you authorized to work in canada'],
    ['Are you a U.S. citizen?', radio, 'Yes', 'saved:us_citizen'],
    ['Are you willing to relocate?', radio, 'Yes', 'saved:willing_to_relocate'],
    ['Would you be willing to relocate for this role?', radio, 'Yes', 'saved:willing_to_relocate'],
    ['Would you be willing to relocate for this role?', radio, 'Yes', 'saved:questions.are you willing to relocate'],
    ['Are you eligible to obtain a security clearance?', radio, 'Yes', 'saved:clearance_eligible'],
    ['Are you open to remote work from anywhere in the United States?', radio, 'Yes', 'profile:application_answers.remote_ok'],
    ["Do you have a driver's license?", radio, 'Yes', 'saved:drivers_license'],
    ['Highest level of education completed', text, 'No degree yet', 'saved:highest_degree_completed'],
    ['What is your notice period?', text, 'None', 'saved:notice_period'],
    ['Last Name', text, 'No', 'profile:candidate.last_name'],
    ['Your full name as it legally appears', text, 'Jordan Testwell', 'profile:candidate.full_name'],
    ['Phone', text, '555-0100', 'profile:candidate.phone'],
    ['Which programming language do you like best?', text, 'Python', 'saved:questions.what is your favorite programming language'],
  ];
  for (const [label, [kind, options], value, source] of cases) {
    const r = await answer({ label, kind, options, value, source, profile });
    assert.equal(r.code, 0, `${label} | ${source}: ${r.said}`);
    assert.equal(r.field.value, value);
  }
});

test('answer: a saved Yes or No grounds no other ordinary question', async () => {
  const profile = profileOf('Yes', 'No', 'Yes');
  for (const [label, source] of [
    ['Is your drivers license suspended?', 'saved:drivers_license'],
    ['Do you smoke?', 'saved:willing_to_relocate'],
    ['Do you need relocation assistance or have an allergy?', 'saved:drivers_license'],
    ['Has your forklift license expired?', 'saved:questions.do you have a forklift license'],
  ]) for (const [kind, options] of KINDS) {
    const r = await answer({ label, kind, options, value: 'Yes', source, profile });
    assert.equal(r.code, 3, `${label} | ${source} | ${kind}: ${r.said}`);
    assert.match(r.said, /another question; ask the student/);
  }
});

const withQuestions = (questions, more = '') => `candidate:\n  full_name: "Jordan Testwell"\n  last_name: "N. Kumar"\napplication_answers:\n${more}  questions:\n${Object.entries(questions).map(([q, v]) => `    "${q}": "${v}"\n`).join('')}`;

test('answer: a source naming a question that was never saved holds no answer, so a negated wording never takes the opposite one', async () => {
  for (const [saved, value, label] of [
    ['will you require sponsorship to work in the us', 'No', 'Can you work in the US with no sponsorship?'],
    ['are you authorized to work in the us', 'Yes', 'Are you not authorized to work in the US?'],
    ['are you not authorized to work in the us', 'No', AUTH],
    ['are you willing to relocate', 'Yes', 'Are you not willing to relocate?'],
  ]) for (const [kind, options] of KINDS) {
    const cited = label.toLowerCase().replace(/\?/g, '');
    for (const question of [cited, cited.replace('legally ', '').replace('united states', 'us'), saved]) {
      const r = await answer({ label, kind, options, value, source: `saved:questions.${question}`, profile: withQuestions({ [saved]: value }) });
      assert.equal(r.code, 3, `${label} | ${question} | ${kind}: ${r.said}`);
    }
  }
});

test('answer --all-items: one answer never reaches a question that is turned round', async () => {
  const turned = { selector: '#turned', label: 'Can you work in the US with no sponsorship?', type: 'radio', options: ['Yes', 'No'], required: true };
  const asked = { selector: '#asked', label: 'Will you require sponsorship to work in the US?', type: 'radio', options: ['Yes', 'No'], required: true };
  const hinted = { ...asked, selector: '#hinted', label: 'Will you require sponsorship to work in the US (yes or no)?' };
  const s = sessionRoot({ plan: (dir) => ({ ...PLAN(dir), fields: [turned, asked, hinted] }) });
  try {
    assert.equal(await s.run(['answer', '--batch-id', BATCH, '--all-items', '--label', asked.label, '--value', 'No', '--source', 'user']), 0, s.lines.join(' | '));
    assert.deepEqual(s.read().fields.map((f) => f.value), [undefined, 'No', 'No']);
  } finally {
    s.cleanup();
  }
});

test('answer: saved text that opens like a yes or a no is still text on an ordinary question', async () => {
  const more = '  availability: "I am available from May 2027"\n  shift_preference: "No preference"\n  residential_address: "12 Example Street"\n  middle_name: "None"\n';
  const profile = withQuestions({ 'what is your python experience': 'I have 3 years of Python experience', 'tell us about yourself': 'I am a student who likes robots, with two internships' }, more);
  for (const [label, value, source] of [
    ['What is your availability?', 'I am available from May 2027', 'saved:availability'],
    ['Which shift do you prefer?', 'No preference', 'saved:shift_preference'],
    ['Describe your Python experience', 'I have 3 years of Python experience', 'saved:questions.what is your python experience'],
    ['Please tell us a bit about yourself', 'I am a student who likes robots, with two internships', 'saved:questions.tell us about yourself'],
    ['Street Address', '12 Example Street', 'saved:residential_address'],
    ['Residential address', '12 Example Street', 'saved:residential_address'],
    ['Family name', 'N. Kumar', 'profile:candidate.last_name'],
    ['Other names', 'None', 'saved:middle_name'],
  ]) assert.equal((await answer({ label, kind: 'text', value, source, profile })).code, 0, `${label} | ${source}`);
});

test('answer: text that still says only yes or no, or speaks of a visa, grounds no question the pack does not know', async () => {
  for (const saved of ['I am not', 'No, I am not', 'Yes, I will', 'N - not needed', 'Y - needed', 'N/A', 'Nope', 'Needed', 'I will need an H-1B visa', 'No sponsorship needed']) for (const label of ['Can you be employed in the US?', 'Will you need a TN?']) {
    const r = await answer({ label, kind: 'text', value: saved, source: 'saved:needs_h1b', profile: withQuestions({ x: 'y' }, `  needs_h1b: "${saved}"\n`) });
    assert.equal(r.code, 3, `${label} | ${saved}: ${r.said}`);
  }
});

test('answer: a yes or no still reaches a question worded with a neutral word more, or saved under a short name', async () => {
  const profile = withQuestions({ 'do you have a driver s license': 'Yes', 'can you lift 50 pounds': 'Yes' }, '  drivers_license: "Yes"\n  security_clearance: "Yes"\n  remote: "Yes"\n  eligible_for_rehire: "Yes"\n  work_country: "United States"\n  relocation_assistance: "Yes"\n  not_willing_to_relocate: "Yes"\n  green_card: "Yes"\n  remote_ok: "Yes"\n  clearance_eligible: "Yes"\n');
  const radio = { kind: 'radio', options: ['Yes', 'No'], value: 'Yes', profile };
  for (const [label, source] of [
    ["Do you have a valid driver's license?", 'saved:drivers_license'], ["Do you have a valid driver's license?", 'saved:questions.do you have a driver s license'],
    ['Do you have an active security clearance?', 'saved:security_clearance'], ['Are you open to remote work?', 'saved:remote'],
    ['Can you lift up to 50 pounds?', 'saved:questions.can you lift 50 pounds'], ['Are you eligible for rehire?', 'saved:eligible_for_rehire'],
  ]) assert.equal((await answer({ ...radio, label, source })).code, 0, `${label} | ${source}`);
  assert.equal((await answer({ label: 'In which country do you plan to work?', kind: 'select', options: ['United States of America', 'Canada'], value: 'United States of America', source: 'saved:work_country', profile })).code, 0);
  for (const [label, source, key] of [
    ['Are you willing to relocate?', 'saved:relocation_assistance'], ['Are you willing to relocate?', 'saved:not_willing_to_relocate'],
    ['Are you a US citizen?', 'saved:green_card', 'us_citizen'],
    ['Are you eligible for US employment and able to obtain a clearance?', 'saved:clearance_eligible'], ['Is remote work from the US permitted under your status?', 'saved:remote_ok'],
  ]) assert.equal((await answer({ ...radio, label, source, key })).code, 3, `${label} | ${source}`);
});

// Records one answer for every open field that asks the same question, and returns the value each field got.
async function answerAll(labels, value, type = 'radio') {
  const fields = labels.map((label, i) => ({ selector: `#q${i}`, label, type, required: true, ...(type === 'radio' ? { options: ['Yes', 'No'] } : {}) }));
  const s = sessionRoot({ plan: (dir) => ({ ...PLAN(dir), location: 'Austin, TX', fields }) });
  try {
    assert.equal(await s.run(['answer', '--batch-id', BATCH, '--all-items', '--label', labels[0], '--value', value, '--source', 'user']), 0, s.lines.join(' | '));
    return s.read().fields.map((f) => f.value);
  } finally {
    s.cleanup();
  }
}

test('answer --all-items: having a work permit or visa and needing one are two questions', async () => {
  for (const [have, need] of [
    ['Do you have work authorization for the US?', 'Do you need work authorization for the US?'],
    ['Do you have a work permit?', 'Do you require a work permit?'],
    ['Do you have the right to work in the US?', 'Will you now or in the future need the right to work in the US?'],
    ['Do you now hold a US work visa?', 'Do you now need a US work visa?'],
  ]) {
    assert.deepEqual(await answerAll([have, need], 'Yes'), ['Yes', undefined], need);
    assert.deepEqual(await answerAll([need, have], 'Yes'), ['Yes', undefined], have);
  }
  assert.deepEqual(await answerAll(['Will you require sponsorship to work in the US?', 'Do you need sponsorship to work in the US?', 'Will you now or in the future require sponsorship to work in the US?'], 'No'), ['No', 'No', 'No']);
  assert.deepEqual(await answerAll(['Do you consent to a background check?', 'Are you willing to undergo a background check?', 'Have you ever failed a background check?', 'Do you object to a background check?'], 'Yes'), ['Yes', 'Yes', undefined, undefined]);
});

test('answer: a saved Yes never answers the same topic turned round, and still answers it with a condition of the job around it', async () => {
  const profile = withQuestions({ 'are you willing to relocate': 'Yes', 'do you consent to a background check': 'Yes' }, '  relocation: "Yes"\n  willing_to_relocate: "Yes"\n  remote_ok: "Yes"\n  onsite_ok: "Yes"\n  clearance_held: "Yes"\n  clearance_eligible: "Yes"\n  needs_relocation_assistance: "Yes"\n  not_willing_to_relocate: "Yes"\n');
  const radio = { kind: 'radio', options: ['Yes', 'No'], value: 'Yes', profile };
  for (const [source, labels] of [
    ['saved:relocation', ['Are you not willing to relocate?', 'Are you unwilling to relocate?', "Aren't you willing to relocate?", 'Will you require relocation assistance?', 'Do you need to relocate for this role?', 'Would you mind relocating?', 'Do you have any concerns about relocating?', 'Are you willing to relocate at your own expense?', 'This role is in Austin. Are you unable to relocate?']],
    ['saved:willing_to_relocate', ['Are you unwilling to relocate?', 'Do you object to relocating?']],
    ['saved:questions.are you willing to relocate', ['Are you unwilling to relocate?', 'Will you need relocation assistance?']],
    ['saved:questions.do you consent to a background check', ['Have you ever failed a background check?', 'Do you object to a background check?']],
    ['saved:remote_ok', ['Are you opposed to remote work?']],
    ['saved:onsite_ok', ['Are you unable to work on-site?']],
    ['saved:clearance_held', ['Have you ever been denied a security clearance?', 'Have you had a security clearance revoked?']],
    ['saved:clearance_eligible', ['Are you not eligible to obtain a security clearance?']],
  ]) for (const label of labels) assert.equal((await answer({ ...radio, label, source })).code, 3, `${label} | ${source}`);
  for (const [source, labels] of [
    ['saved:relocation', ['Are you willing to relocate?', 'Willing to relocate', 'Are you willing to relocate to Austin, TX if needed?', 'This position requires relocation. Are you willing to relocate?', 'We do not offer relocation assistance. Are you willing to relocate?', 'Are you willing to relocate (relocation assistance is not provided)?', 'If selected, are you willing to relocate? If not, please explain.', 'Are you willing to relocate? (yes or no)']],
    ['saved:needs_relocation_assistance', ['Will you require relocation assistance?', 'Do you need relocation assistance?']],
    ['saved:not_willing_to_relocate', ['Are you unwilling to relocate?']],
    ['saved:onsite_ok', ['Are you willing to work onsite as required by the role?']],
    ['saved:remote_ok', ['Are you open to remote work?', 'Are you open to working remotely?']],
    ['saved:questions.do you consent to a background check', ['Are you willing to undergo a background check?']],
    ['saved:clearance_eligible', ['Are you able to obtain a Secret or Top Secret security clearance?', 'Are you eligible to obtain a TS/SCI security clearance?', 'Security clearance eligibility']],
  ]) for (const label of labels) { const r = await answer({ ...radio, label, source }); assert.equal(r.code, 0, `${label} | ${source}: ${r.said}`); }
});

test('answer: an open question about a region, a country or the student takes the saved text word for word', async () => {
  const story = 'I have two summers of lab work in Ohio and one in Texas';
  const sponsors = 'I have raised money from sponsors for our robotics club';
  const profile = withQuestions({ 'describe your work history in the united states': story, 'tell us about a project': sponsors }, '  region: "No preference"\n  needs_h1b: "No"\n  work_limits: "No restrictions"\n');
  for (const [label, kind, options, value, source] of [
    ['Which region would you prefer to work in?', 'text', undefined, 'No preference', 'saved:region'],
    ['Which region would you prefer to work in?', 'select', ['No preference', 'East', 'West'], 'No preference', 'saved:region'],
    ['Describe your work experience in the United States', 'text', undefined, story, 'saved:questions.describe your work history in the united states'],
    ['Describe a project you are proud of', 'text', undefined, sponsors, 'saved:questions.tell us about a project'],
  ]) { const r = await answer({ label, kind, options, value, source, profile }); assert.equal(r.code, 0, `${label} | ${kind}: ${r.said}`); }
  for (const [label, value, source] of [['Can you work in the United States?', 'No restrictions', 'saved:work_limits'], ['What is your work status in the United States?', 'No', 'saved:needs_h1b'], ['Which country can you work in?', 'No', 'saved:needs_h1b']]) {
    assert.equal((await answer({ label, kind: 'text', value, source, profile })).code, 3, label);
  }
});

test('answer: a citizenship answer reads "United States" and "US" as one country', async () => {
  const r = await answer({ label: 'Are you a citizen of the United States?', kind: 'radio', options: ['Yes', 'No'], value: 'Yes', source: 'saved:us_citizen', profile: profileOf('Yes', 'No', 'Yes') });
  assert.equal(r.code, 0, r.said);
});

test('answer --all-items: requiring sponsorship, having it and being able to get a permit stay apart, and 18 or over is not under 18', async () => {
  assert.deepEqual(await answerAll(['Do you require H-1B sponsorship?', 'Do you currently have H-1B sponsorship?', 'Are you currently sponsored for work?', 'Do you currently have sponsorship?'], 'Yes'), ['Yes', undefined, undefined, undefined]);
  assert.deepEqual(await answerAll(['Can you obtain a work permit for the US?', 'Do you have a work permit for the US?'], 'Yes'), ['Yes', undefined]);
  assert.deepEqual(await answerAll(['Are you at least 18 years old?', 'Are you 18 or older?', 'Are you under 18 years old?', 'Are you younger than 18 years old?'], 'Yes'), ['Yes', 'Yes', undefined, undefined]);
});

test('saved questions: a text fact is found whatever note its label carries, and a yes or no only for the same side', () => {
  const saved = [
    ['what is your gpa', '3.8'], ['linkedin profile url', 'https://www.linkedin.com/in/example'], ['phone number', '555-0100'], ['school name', 'Example State University'], ['expected graduation date', 'May 2027'],
    ['are you at least 18 years old', 'Yes'], ['are you subject to a non compete agreement', 'No'], ['do you consent to a background check', 'Yes'], ['are you willing to travel', 'Yes'],
  ].map(([question, value]) => ({ question, value }));
  const found = (label) => findSavedByCanonical(saved, label)?.value;
  for (const [label, value] of [
    ['What is your GPA (do not round)?', '3.8'], ['Phone number (no dashes)', '555-0100'], ['LinkedIn Profile (not required)', 'https://www.linkedin.com/in/example'], ['School name (do not abbreviate)', 'Example State University'], ['Expected graduation date (not required)', 'May 2027'],
    ['Are you 18 or older?', 'Yes'], ['Are you under 18 years old?', undefined],
    ['Are you subject to a non-compete or other agreement that may prevent or limit your employment with us?', 'No'], ['Are you bound by a non-compete or other restrictive covenants?', 'No'], ['Are you free from any non-compete agreement?', undefined],
    ['Do you understand that you will be required to pass a background check?', 'Yes'], ['Is there anything that would come up on a background check?', undefined],
  ]) assert.equal(found(label), value, label);
  for (const [key, label, fits] of [['non_compete', 'Do you have a non-compete that would restrict your work here?', true], ['age_18', 'Are you under 18 years old?', false], ['gpa', 'GPA (not required)', true]]) assert.equal(savedKeyFits(key, label), fits, label);
});

test('answer: a visa answer in words never answers an open question about where or how the student may work', async () => {
  for (const saved of ['No, I do not need an H-1B visa', 'I will need an H-1B visa after I graduate']) for (const label of ['Tell us whether you can work in the US', 'Which best describes your ability to work in the United States?', 'What is your status in the United States?', 'Which countries can you work in?']) {
    const r = await answer({ label, kind: 'text', value: saved, source: 'saved:needs_h1b', profile: withQuestions({ x: 'y' }, `  needs_h1b: "${saved}"\n`) });
    assert.equal(r.code, 3, `${label} | ${saved}`);
  }
  const why = 'I am a careful builder who likes small teams';
  for (const label of ['Why are you a good fit for this role?', 'How have you shown leadership?']) {
    assert.equal((await answer({ label, kind: 'text', value: why, source: 'saved:questions.why should we pick you', profile: withQuestions({ 'why should we pick you': why }) })).code, 0, label);
  }
});

test('a Yes to one threshold, window or field of study never answers another one', async () => {
  for (const [saved, other, same] of [
    ['Is your GPA 3.0 or higher?', 'Is your GPA 3.5 or higher?', 'Is your current GPA 3.0 or higher?'],
    ['Do you have 2+ years of experience?', 'Do you have 5+ years of experience?', 'Do you have at least 2 years of experience?'],
    ['Is your major Computer Science?', 'Is your major Mechanical Engineering?', null],
    ['Is your graduation date between May 2027 and August 2027?', 'Is your graduation date between December 2027 and May 2028?', null],
  ]) {
    const entry = [{ question: saved.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/ +/g, ' ').trim(), value: 'Yes' }];
    assert.equal(findSavedByCanonical(entry, other), null, other);
    if (same?.includes('current')) assert.equal(findSavedByCanonical(entry, same)?.value, 'Yes', same);
    assert.deepEqual(await answerAll([saved, other], 'Yes'), ['Yes', undefined], other);
    const r = await answer({ label: other, kind: 'radio', options: ['Yes', 'No'], value: 'Yes', source: `saved:questions.${entry[0].question}`, profile: withQuestions({ [entry[0].question]: 'Yes' }) });
    assert.equal(r.code, 3, `${other}: ${r.said}`);
  }
  assert.equal(findSavedByCanonical([{ question: 'do you have a linkedin profile', value: 'https://www.linkedin.com/in/example' }], 'Can you share your LinkedIn URL?')?.value, 'https://www.linkedin.com/in/example');
});

test('answer: the sponsorship answer for now or later does not say whether it is needed now, and 18 or over says nothing about minors', async () => {
  const profile = withQuestions({ x: 'y' }, '  requires_sponsorship: "Yes"\n  age_18: "Yes"\n  travel: "Yes"\n  previously_employed: "No"\n');
  const run = async (label, source, value = 'Yes') => (await answer({ label, kind: 'radio', options: ['Yes', 'No'], value, source, profile })).code;
  for (const label of ['Do you now require sponsorship?', 'Do you require visa sponsorship now?']) assert.equal(await run(label, 'saved:requires_sponsorship'), 3, label);
  for (const label of [SPONSOR, 'Do you now or will you in the future require sponsorship?']) assert.equal(await run(label, 'saved:requires_sponsorship'), 0, label);
  assert.equal(await run('If you are under 18 years old, can you furnish a work permit?', 'saved:age_18'), 3);
  assert.equal(await run('Are you at least 18 years old?', 'saved:age_18'), 0);
  assert.equal(await run('Are you free to travel?', 'saved:travel'), 0);
  assert.equal(await run('Have you previously worked for Example Robotics?', 'saved:previously_employed', 'No'), 0);
});

test('a number that is only a note on a text fact or on the 18 question splits nothing', async () => {
  for (const [label, noted, value] of [['GPA', 'GPA (out of 4.0)', '3.8'], ['Phone number', 'Phone number (10 digits)', '5550100000'], ['Expected graduation date', 'Expected graduation date (e.g. 05/2027)', '05/2027'], ['Years of experience', 'Years of experience (0-10)', '2']]) {
    assert.deepEqual(await answerAll([label, noted], value, 'text'), [value, value], noted);
  }
  assert.deepEqual(await answerAll(['GPA 3.0 or higher', 'GPA 3.5 or higher', 'GPA of at least 3.5'], 'Yes'), ['Yes', undefined, undefined]);
  const ask = async (label, source, profile) => (await answer({ label, kind: 'radio', options: ['Yes', 'No'], value: 'Yes', source, profile })).code;
  assert.equal(await ask('Are you at least 18 years old? (If under 18, parental consent is required)', 'saved:age_18', withQuestions({ x: 'y' }, '  age_18: "Yes"\n')), 0);
  assert.equal(await ask('Is your current GPA 3.0 or higher?', 'saved:questions.is your gpa 3 0 or higher', withQuestions({ 'is your gpa 3 0 or higher': 'Yes' })), 0);
});

test('answer: a match the student confirmed (a field keyed to a saved question) still takes that saved question', async () => {
  const r = await answer({ label: 'Forklift ticket held?', key: 'questions.do you have a forklift license', kind: 'radio', options: ['Yes', 'No'], value: 'Yes', source: 'saved:questions.do you have a forklift license', profile: profileOf('Yes', 'No', 'Yes') });
  assert.equal(r.code, 0, r.said);
});

test('shared check: the same rule with no caller in front of it, and a caller that passes no lookups is refused more, never less', () => {
  const known = { knownKey: (label) => ats.usKeyOf(ats.knownLabelKey(label)), canonicalKey: canonicalQuestionKey };
  const ask = (label, key, source, saved, value, extra, kind = 'radio', options = ['Yes', 'No']) => checkSessionAnswer({ field: { label, type: kind, ...(options ? { options } : {}), ...(key ? { key } : {}) }, value, source, lookup: { saved: () => saved, profile: () => saved, ...extra } }).ok;
  for (const extra of [known, {}]) for (const saved of ['Yes', 'No', true, false, 'Authorized to work in the US', 'No sponsorship needed']) for (const value of ['Yes', 'No']) for (const [kind, options] of [['radio', ['Yes', 'No']], ['combobox', null], ['text', null]]) {
    for (const label of ['Will you require sponsorship for work authorization?', 'Do you need a visa to work in the US?', 'Will you require an H-1B visa?', 'Can you be employed in the US?', SPONSOR]) {
      for (const source of ['saved:work_authorization', 'saved:needs_h1b', 'profile:visa.status', 'saved:general_answers.us_citizen']) assert.equal(ask(label, null, source, saved, value, extra, kind, options), false, `${label} | ${source} ${saved} -> ${value} (${kind})`);
    }
    for (const source of ['saved:requires_sponsorship', 'saved:sponsorship', 'saved:ead']) assert.equal(ask(AUTH, null, source, saved, value, extra, kind, options), false, `${AUTH} | ${source} ${saved} -> ${value} (${kind})`);
  }
  assert.equal(ask(AUTH, null, 'saved:work_authorization', 'Yes', 'Yes', known), true);
  assert.equal(ask(AUTH, 'work_authorization', 'saved:work_authorization', 'Yes', 'Yes', {}), true);
  assert.equal(ask(AUTH, null, 'saved:work_authorization', 'Yes', 'Yes', {}), false);
  assert.equal(ask(SPONSOR, null, 'saved:requires_sponsorship', 'No', 'No', known), true);
  assert.equal(ask('Visa status', 'location.visa_status', 'profile:location.visa_status', 'No sponsorship needed', 'No sponsorship needed', known, 'text', null), true);
  assert.equal(ask('Visa status', 'location.visa_status', 'profile:location.visa_status', 'No sponsorship needed', 'No', known, 'text', null), false);
});

test('answer: a saved key that names a limit answers only a question with that limit', async () => {
  const profile = withQuestions({ x: 'y' }, '  gpa_above_3: "Yes"\n');
  for (const [label, code] of [['Is your GPA above 3?', 0], ['Is your GPA above 3.0?', 0], ['Is your GPA above 3.0 on a 4.0 scale?', 0], ['Is your GPA above 3.0 (out of 4.0)?', 0], ['Is your GPA above 3.0 on a 5.0 scale?', 3], ['Is your GPA above 3.5 on a 4.0 scale?', 3], ['Is your GPA 3.5 or above?', 3], ['GPA 3.5 and above', 3], ['Is your GPA below 3?', 3]]) {
    const r = await answer({ label, kind: 'radio', options: ['Yes', 'No'], value: 'Yes', source: 'saved:gpa_above_3', profile });
    assert.equal(r.code, code, `${label}: ${r.said}`);
  }
});

test('answer: the countries the student can work in take only the answer saved for that question', async () => {
  const [label, value] = ['Which countries can you work in?', 'No restrictions at all'];
  const profile = withQuestions({ 'which places do you prefer': value, 'which countries can you work in': value });
  for (const [source, code] of [['saved:questions.which places do you prefer', 3], ['saved:questions.which countries can you work in', 0]]) {
    const r = await answer({ label, kind: 'text', value, source, profile });
    assert.equal(r.code, code, `${source}: ${r.said}`);
  }
});
