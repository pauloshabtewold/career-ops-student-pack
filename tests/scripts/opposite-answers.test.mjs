// A saved Yes or No answers only its own question. A question in another order or tense, one that takes the other side,
// and a different question on the same topic are asked; a plain rewording still fills. Every case runs through the real
// commands: session-fill answer with each source that can name the saved answer, and import-read, which builds the plan.
// Fake people and companies, temp roots, no network.
//
// Run:  node --test --test-concurrency=1 tests/scripts/opposite-answers.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalQuestionKey, findSavedByCanonical, groupKeyOf, readMatches, savedKeyFits } from '../../lib/shared/form-answers.mjs';
import { checkSessionAnswer } from '../../lib/shared/session-answer.mjs';
import { BATCH, PLAN, URL, sessionRoot } from '../helpers/session-fill-fixture.mjs';

const ITEM = ['--batch-id', BATCH, '--item', '1'];
const stored = (q) => q.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
const radio = (label) => ({ selector: '#q', name: 'q', label, type: 'radio', required: true, options: ['Yes', 'No'] });
const profileOf = ({ questions = [], keys = [], value = 'Yes' }) => `candidate:
  full_name: "Jordan Testwell"
application_answers:
  notice: "two weeks"
  general_answers:
    notice: "two weeks"
${keys.map((k) => `    ${k}: "${value}"\n`).join('')}  questions:
    "what is your favorite programming language": "Python"
${questions.map((q) => `    "${stored(q)}": "${value}"\n`).join('')}`;

async function answer(label, source, saved) {
  const s = sessionRoot({ plan: (dir) => ({ ...PLAN(dir), location: 'Austin, TX', fields: [radio(label)] }), profile: profileOf(saved) });
  try {
    const code = await s.run(['answer', ...ITEM, '--field', '#q', '--value', saved.value ?? 'Yes', '--source', source]);
    return { code, said: s.lines.join(' | '), value: s.read().fields[0].value, matches: Object.values(readMatches(s.dataDir).pending) };
  } finally {
    s.cleanup();
  }
}

async function planned(label, saved) {
  const s = sessionRoot({ plan: (dir) => ({ ...PLAN(dir), url: URL, location: 'Austin, TX', fields: [], uploads: [], unknown: [], session: undefined }), profile: profileOf(saved) });
  try {
    const file = join(s.root, 'read.json');
    writeFileSync(file, JSON.stringify({ url: URL, form: '#f', submit: '#go', submitText: 'Submit Application', fields: [radio(label)] }));
    assert.equal(await s.run(['import-read', '--read', file, ...ITEM]), 0, s.lines.join('\n'));
    return s.read().fields[0].value ?? null;
  } finally {
    s.cleanup();
  }
}

const sourcesOf = (q) => [`saved:questions.${stored(q)}`, `profile:application_answers.questions.${stored(q)}`];

async function asked(question, label, keys = [], value = 'Yes') {
  const saved = { questions: question ? [question] : [], keys, value };
  for (const source of [...(question ? sourcesOf(question) : []), ...keys.map((k) => `saved:general_answers.${k}`)]) {
    const r = await answer(label, source, saved);
    assert.equal(r.code, 3, `${label} | ${source}: ${r.said}`);
    assert.equal(r.value, undefined, `${label} | ${source}`);
    assert.doesNotMatch(r.said, /holds no answer/, `${label} | ${source}`);
  }
  assert.equal(await planned(label, saved), null, `${label}: built plan`);
}

async function filled(question, label, { keys = [], plan = true } = {}) {
  const saved = { questions: question ? [question] : [], keys };
  for (const source of [...(question ? sourcesOf(question) : []), ...keys.map((k) => `saved:general_answers.${k}`)]) {
    const r = await answer(label, source, saved);
    assert.equal(r.code, 0, `${label} | ${source}: ${r.said}`);
    assert.equal(r.value, 'Yes', `${label} | ${source}`);
  }
  if (plan) assert.equal(await planned(label, saved), 'Yes', `${label}: built plan`);
}

test('a saved Yes is not recorded on the same words in another order, tense or direction', async () => {
  for (const [question, label] of [
    ['Is Python your primary language over Java?', 'Is Java your primary language over Python?'],
    ['Would you move from sales to engineering?', 'Would you move from engineering to sales?'],
    ['Did you hold a CPA license?', 'Do you currently hold a valid CPA license?'],
    ['Have you had a drivers license?', "Do you have a current driver's license?"],
    ["Do you have a driver's license?", "Did you have a driver's license?"],
    ['Have you run a marathon?', 'Do you run a marathon?'],
    ['Do we owe you money?', 'Do you owe money?'],
  ]) await asked(question, label);
  await asked(null, "Have you had a driver's license?", ['drivers_license']);
  await filled("Do you have a driver's license?", "Do you have a valid driver's license?", { keys: ['drivers_license'], plan: false });
  await filled('Did you hold a CPA license?', 'Did you hold a CPA license?');
});

test('a saved Yes to relocating is not recorded on a preference to stay, whichever source names it', async () => {
  for (const label of ['Would you rather stay than relocate?', 'Do you prefer to stay local instead of relocating?', 'Would You Rather Stay Than Relocate?', 'Did you relocate for your current job?', 'Are you local or willing to relocate?']) {
    await asked('Are you willing to relocate?', label, ['willing_to_relocate']);
  }
});

// [saved question, its short key, questions that ask something else, rewordings that still fill]
const TOPICS = [
  ['Are you willing to undergo a background check?', 'background_check',
    ['Would a background check show a record?', 'Do you have a background check pending?', 'Is your background check complete?', 'Have you had a background check?', 'Did you pass a background check?', 'Will you be able to pass a background check?', 'Are you willing to undergo a background check and drug screening?', 'Are you able to conduct a background check?', 'Are you willing to undergo a background check and an MVR check?'],
    ['Are you willing to undergo a background check, in accordance with local law/regulations?', 'Do you consent to a background check?', 'Will you agree to a pre-employment background check?', 'Are you willing to submit to a background check as a condition of employment?', 'Do you understand that you will be required to pass a background check?']],
  ['Are you willing to take a drug screening?', 'drug_test',
    ['Have you completed a drug screening?', 'Could you pass a drug screening?', 'Do you administer drug screening at work?'],
    ['Are you willing to undergo a drug screen?', 'Do you consent to a drug screening?']],
  ['Are you at least 18 years old?', 'age_18',
    ['Do you have at least 18 months of experience?', 'Do you have at least 18 credits in accounting?', 'Is everyone in your household over 18?', 'Will you be at least 18 years old when you join?', "Are you at least 18 years old with a valid Driver's License?"],
    ['Are you 18 or older?', 'Are you currently 18 years or older?', 'Are you over 18?']],
  ['Are you willing to travel?', 'travel',
    ['Would this position require travel?', 'Does this role require travel?', 'Will this role require travel?', 'Will travel be required?', 'Would this job require frequent travel?', 'Could you be required to travel?', 'Can this role require you to travel?', 'Would the job you are willing to do require travel?', 'Do you have a valid passport for international travel?', 'Do you travel for your current job?', 'Did you travel outside the US recently?', 'Do you have experience booking travel?', 'Do you prefer to travel?'],
    ['Are you open to travel?', 'Would you travel for this role?', 'Can you travel?', 'Are you willing to travel if the position requires travel?']],
  ['Are you open to remote work?', 'remote_ok',
    ['Would this position be open to remote work?', 'Is this position open to remote work?', 'Will this be a remote position?', 'Do you only want remote work?', 'Do you have remote work experience?', 'Are you currently in a remote position?', 'Do you manage a remote position?'],
    ['Are you open to working remotely?', 'Are you willing to work remotely?']],
  ['Are you willing to work on-site?', 'onsite_ok',
    ['Will this role require you to work on-site?', 'Would this position require on-site work?', 'Will the job be hybrid?', 'Do you currently work on-site?', 'Is your current job hybrid?', 'Do you have reliable transportation to commute to the office?'],
    ['Are you able to commute to the office?', 'Could you commute to the office?']],
  ['Do you hold a security clearance?', 'clearance_held',
    ['Do you have the ability to obtain a security clearance?', 'Did you hold a security clearance?', 'Do you have a pending security clearance?'],
    ['Do you have an active security clearance?', 'Do you currently possess a security clearance?']],
  ['Are you eligible to obtain a security clearance?', 'clearance_eligible',
    ['Are you able to help others obtain a security clearance?'],
    ['Are you willing and able to obtain a security clearance?']],
  ['Are you subject to a non-compete agreement?', 'non_compete',
    ['Are you willing to sign a non-compete?', 'Were you subject to a non-compete agreement?', 'Has your non-compete ended?', 'Do you enforce non-compete agreements?', 'Do you have experience drafting non-compete agreements?'],
    ['Are you bound by a non-compete?', 'Are you currently subject to any non-compete or non-solicitation agreement?', 'Are you bound by any non-compete agreement that would restrict you from working here?', 'Do you have a non-compete agreement that would prevent you from working at Example Robotics?']],
  ['Are you willing to relocate?', 'relocation',
    ['Would this position require relocation?', 'Will this role require relocation?', 'Does this position require relocation?', 'Will relocation be required?', 'Could you be required to relocate?', 'Can this role require you to relocate?', 'Will you be in a role that requires relocation?', 'Are you relocating?', 'Does the role require relocation?', 'Will you be required to relocate if the role requires it?', 'Do you plan to relocate?', 'Have you relocated for a job before?', 'Will you be relocating?', 'Will you be relocating for this position?', 'Will you be required to relocate?', 'Would you be required to relocate for this job?', 'Would this role require you to relocate?', 'Can you start prior to relocating?', 'Is your start date flexible for relocation?'],
    ['Would you be willing to relocate?', 'Are you open to relocation?', 'Are you able to relocate for this role?', 'Are you currently willing to relocate?', 'Could you relocate for this position?', 'Are you willing to relocate if this position requires relocation?', 'Would you relocate if the role requires relocation?', 'Can you relocate if this position requires relocating?']],
];
for (const [question, key, others, same] of TOPICS) {
  test(`a saved Yes to ${JSON.stringify(question)} answers no other question on its topic and still fills a plain rewording`, async () => {
    for (const label of others) await asked(question, label, [key]);
    for (const label of same) await filled(question, label, { keys: [key] });
  });
}

test('a consent to a check the company runs still fills when the plan is built', async () => {
  for (const label of ['Do you authorize Example Robotics to conduct a background check?', 'Do you authorize us to conduct a background check?']) {
    assert.equal(await planned(label, { questions: ['Are you willing to undergo a background check?'] }), 'Yes', label);
  }
});

test('an answer saved under a key still covers the place, the share of the time and the days a question names', async () => {
  for (const [key, label] of [
    ['relocation', 'Are you willing to relocate to Austin, TX if needed?'], ['relocation', 'Are you interested in relocating to the greater Boston area?'], ['relocation', 'Are you willing to relocate within 30 days?'],
    ['travel', 'Are you able to travel up to 25% of the time?'], ['travel', 'Are you willing to travel domestically and internationally?'],
    ['onsite_ok', 'Can you work in person in our Austin office?'], ['clearance_held', 'Do you have an active Secret clearance?'],
  ]) await filled(null, label, { keys: [key], plan: false });
});

test('an answer about relatives or earlier jobs saved under a key is about the company applied to and nobody else', async () => {
  for (const [key, label] of [
    ['relatives', 'Do you have relatives who are government officials?'], ['relatives', 'Do you have relatives at a competitor?'], ['relatives', 'Did a relative refer you?'], ['relatives', 'Do you have relatives at Initech?'],
    ['previously_employed', 'Have you ever worked for a competitor of ours?'], ['previously_employed', 'Have you ever worked for the federal government?'], ['previously_employed', 'Have you ever worked at a startup?'], ['previously_employed', 'Have you ever worked for Initech?'],
  ]) await asked(null, label, [key]);
  for (const [key, label] of [
    ['relatives', 'Do you have relatives employed at Example Robotics?'], ['relatives', 'Do you have any relatives who work here?'],
    ['previously_employed', 'Have you previously worked for Example Robotics?'], ['previously_employed', 'Have you ever been employed by Example Robotics?'],
  ]) await filled(null, label, { keys: [key], plan: false });
});

test('a profile source that names a saved question is held to the same checks, and its reuse waits for the same confirmation', async () => {
  const question = 'Are you willing to relocate?';
  for (const source of sourcesOf(question).reverse()) {
    const r = await answer('Are you open to relocation?', source, { questions: [question] });
    assert.equal(r.code, 0, r.said);
    assert.match(r.said, /reuses a saved answer worded differently/, source);
    assert.deepEqual(r.matches.map((m) => [m.label, m.key]), [['Are you open to relocation?', 'questions.are you willing to relocate']], source);
    assert.doesNotMatch((await answer(question, source, { questions: [question] })).said, /worded differently/, source);
    assert.equal((await answer('Are you willing to relocate to Boston, MA?', source, { questions: [question] })).code, 3, `${source}: another place`);
  }
});

test('the shared checks say the same with no command in front of them', () => {
  const question = 'Are you willing to undergo a background check?';
  const ask = (label, source, saved = 'Yes') => checkSessionAnswer({ field: radio(label), value: 'Yes', source, lookup: { saved: () => saved, profile: () => saved, canonicalKey: canonicalQuestionKey } }).ok;
  for (const [label, want] of [['Would a background check show a record?', false], ['Do you have a background check pending?', false], ['Do you consent to a background check?', true]]) {
    for (const source of [...sourcesOf(question), 'saved:background_check']) assert.equal(ask(label, source), want, `${label} | ${source}`);
    assert.equal(findSavedByCanonical([{ question, value: 'Yes' }], label)?.value ?? null, want ? 'Yes' : null, label);
    assert.equal(savedKeyFits('background_check', label), want, label);
  }
});

// [saved question, its short key, stock wordings of it]
const STOCK = [
  ['Are you willing to undergo a background check?', 'background_check', ['Are you willing to undergo a background check as part of the hiring process?', 'Are you willing to undergo a background check as part of our application process?', 'Are you willing to complete a background check upon receiving an offer?', 'Are you willing to undergo a background check after accepting an offer?']],
  ['Are you at least 18 years old?', 'age_18', ['Will you be 18 or older at the time of employment?', 'Will you be at least 18 years or older at the time of hire?', 'Are you at least 18 years old at the time of application?']],
];
test('a stock wording that only says when or why still fills from the plain question', async () => {
  for (const [question, key, labels] of STOCK) for (const label of labels) await filled(question, label, { keys: [key] });
});

const NOW = 'Are you at least 18 years old?';
const LATER = ['Will you be 18 or older at the time of employment?', 'Will you be at least 18 years old at the time of hire?', 'Are you 18 or older at the time of application?', 'Will you be at least 18 by the time of employment?', 'Will you be 18 or older?', 'Can you confirm you will be 18 or older?'];
test('a saved No to being 18 now says nothing about a later day, and an answer about a later day says nothing about now', async () => {
  for (const label of LATER) await asked(NOW, label, ['age_18'], 'No');
  for (const label of LATER) for (const value of ['Yes', 'No']) for (const now of [NOW, 'Are you 18 or older?', 'Are you currently 18 years or older?']) await asked(label, now, [], value);
  for (const value of ['Yes', 'No']) await asked('Will you be 18 or older at the time of hire?', 'Are you 18 or older at the time of application?', [], value);
  for (const label of LATER) await filled(NOW, label, { keys: ['age_18'] });
  await filled('Will you be 18 or older at the time of hire?', 'Will you be at least 18 years old at the time of employment?');
  assert.equal(await planned('Are you 18 or older?', { questions: [NOW], value: 'No' }), 'No');
});

test('one answer in a batch never covers being 18 now and at a later day', () => {
  const key = (label) => groupKeyOf({ label, kind: 'radio', offer: 'saved' });
  assert.equal(key(NOW), key('Are you 18 or older?'));
  for (const label of LATER) assert.notEqual(key(NOW), key(label), label);
});

test('a stock wording with a duration, a start date or an office still fills from an answer saved under a key', async () => {
  for (const [key, label] of [
    ['relocation', 'Are you willing to relocate for the duration of the internship?'], ['relocation', 'Are you willing to relocate prior to your start date?'], ['relocation', 'Are you willing to relocate to one of our offices?'],
    ['onsite_ok', "Are you able to reliably commute to this job's location?"], ['onsite_ok', 'Would a hybrid schedule work for you?'], ['remote_ok', 'Are you open to remote work arrangements?'], ['remote_ok', 'Are you open to remote positions?'],
  ]) await filled(null, label, { keys: [key], plan: false });
});

test('the added wordings open no other question', async () => {
  for (const [question, key, labels] of [
    ['Are you willing to undergo a background check?', 'background_check', ['Are you able to process background checks?', 'Is your background check in process?', 'Do you have experience with the background check process?']],
    ['Are you at least 18 years old?', 'age_18', ['Will you have at least 18 months of experience at the time of hire?', 'Do you have 18 months of experience?', 'Will you be at least 18 prior to your start date?']],
    ['Are you open to remote work?', 'remote_ok', ['Do you fill remote positions?']],
  ]) for (const label of labels) await asked(question, label, [key]);
});
