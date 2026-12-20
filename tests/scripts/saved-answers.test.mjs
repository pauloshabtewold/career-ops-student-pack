// Saved answers that plainly answer a question are used, and anything unclear is asked: work authorization (an
// allow-list of plain phrases, in fill-plan, page-script, the answer check and the apply gate), highest education, the
// internship term, and session-fill saved-answers, the read-only lookup for "that is already saved". Fake data only.
//
// Run:  node --test tests/scripts/saved-answers.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as ats from '../../lib/ats-fields.mjs';
import { resolveFields } from '../../scripts/fill-plan.mjs';
import { kept } from '../../scripts/apply-gate.mjs';
import { BATCH, PLAN, URL, sessionRoot } from '../helpers/session-fill-fixture.mjs';

const { authorizationYesNo, isSeasonQuestion, mapField, pickEducation, pickSeason } = ats;
const AUTH = 'Are you legally authorized to work in the US?';
const EDUCATION = 'What is your highest level of education?';
const TERM = 'Which term would you join?';
const YEARS = 'How many years of work experience do you have with Python?';
const OFFICE = 'Which office would you prefer?';
const PRIVACY = 'I have read the candidate privacy notice';
const P1 = 'No sponsorship needed, authorized to work in the US';
const DEGREES = ['High school', "Bachelor's degree", "Master's degree"];
const YES_NO = ['Yes', 'No'];

const PLAIN = ['US citizen', 'U.S. citizen', 'I am a US citizen', 'Yes, I am a U.S. citizen.', 'United States citizen', 'Permanent resident', 'Lawful permanent resident (green card)', 'Green card', 'I have a green card', 'Green card holder',
  'Authorized to work in the US', 'Yes, authorized to work in the United States', 'I am legally authorized to work in the U.S.', 'Authorized to work for any employer', 'Authorised to work in the USA without sponsorship',
  'Authorized to work; no sponsorship needed', 'US citizen and authorized to work in the US; I do not require sponsorship now or in the future', P1];
const UNCLEAR = ['Authorized only with CPT', 'F-1 OPT, authorized until 2028', 'F-1 student, needs sponsorship', 'No sponsorship needed', 'Do not need sponsorship', 'Yes, no sponsorship needed', 'Authorized now, but will require sponsorship',
  'Authorized to work in the US; need sponsorship later', 'Authorized to work in the US until 2028', 'Currently not authorized to work in the US without sponsorship', 'Authorized: no', 'Unauthorized', 'Not a US citizen', 'Non-US citizen',
  'Green card pending', 'Authorized to work in Canada', 'US citizen?', 'No, US citizen', 'Yes, not authorized', 'I am on OPT', 'I have an H-1B', 'Yes, with CPT', ''];

const ctx = (answers, over = {}) => ({ answers, candidate: {}, intern: true, ...over });
const resolveOne = (field, answers, over) => {
  const { fields: [f], unknown } = resolveFields({ url: URL, fields: [{ id: 'q', required: true, type: 'select', ...field }] }, ctx(answers, over));
  return { value: f.value, asked: unknown.includes(field.label) };
};
const auth = (saved, options = YES_NO) => resolveOne({ label: AUTH, options }, { work_authorization: saved });

test('authorization: Yes only when every phrase is plainly affirmative and one states authorization', () => {
  for (const v of PLAIN) assert.equal(authorizationYesNo('work_authorization', v), 'Yes', v);
  for (const v of [...UNCLEAR, 'Yes', 'No', 'Not authorized']) assert.equal(authorizationYesNo('work_authorization', v), null, v);
  assert.equal(authorizationYesNo('requires_sponsorship', 'US citizen'), null);
});

test('authorization dropdown: plain text fills Yes, a conditional, dated or unclear one is asked', () => {
  for (const v of PLAIN) assert.deepEqual(auth(v), { value: 'Yes', asked: false }, v);
  for (const v of UNCLEAR) assert.deepEqual(auth(v), { value: undefined, asked: true }, v);
});

test('P1: "No sponsorship needed, authorized to work in the US" fills Yes, never No', () => {
  assert.equal(auth(P1).value, 'Yes');
  assert.equal(auth(P1, ['Yes, I am authorized', 'No, I am not authorized']).value, 'Yes, I am authorized');
});

test('authorization: "Yes", "No", "Not authorized" and an exact option keep their option', () => {
  assert.equal(auth('Yes').value, 'Yes');
  assert.equal(auth(true).value, 'Yes');
  for (const v of ['No', 'Not authorized', 'Not authorized to work in the US', 'No, I am not legally authorized to work in the United States']) assert.equal(auth(v).value, 'No', v);
  assert.equal(auth('F-1 OPT', ['US citizen', 'F-1 OPT', 'Other']).value, 'F-1 OPT');
});

const combo = (value) => ({ label: AUTH, key: 'work_authorization', type: 'combobox', selector: '#a', value });
const page = (text) => ({ label: AUTH, type: 'combobox', selector: '#a', text, value: text });

test('P2: with no options read, the apply gate keeps Yes only for a plain text and never keeps No for P1', () => {
  assert.equal(kept(combo('US citizen'), page('Yes')), true);
  assert.equal(kept(combo(P1), page('Yes')), true);
  assert.equal(kept(combo(P1), page('No')), false);
  assert.equal(kept(combo('No sponsorship needed'), page('No')), false);
  for (const v of ['Authorized only with CPT', 'F-1 OPT, authorized until 2028']) assert.equal(kept(combo(v), page('Yes')), false, v);
  assert.equal(kept(combo('Not authorized'), page('No')), true);
  assert.equal(kept(combo('F-1 OPT'), page('F-1 OPT')), true, 'the saved text itself');
});

test('P2: page-script reads a conditional authorization as no Yes', async () => {
  for (const [value, yes] of [['US citizen', true], [P1, true], ['Authorized only with CPT', false]]) {
    const r = sessionRoot({ plan: (dir) => ({ ...PLAN(dir), fields: [{ ...combo(value), type: 'select' }] }) });
    try {
      assert.equal(await r.run(['page-script', BATCH, '1']), 0);
      assert.equal(/"yesNo":\s*"yes"/i.test(r.lines.join('\n')), yes, value);
    } finally {
      r.cleanup();
    }
  }
});

const profileOf = (lines) => ['candidate:', '  full_name: "Jordan Testwell"', '  phone: "555-0100"', 'application_answers:', ...lines.map((l) => `  ${l}`), ''].join('\n');
async function record(field, profile, value, source) {
  const r = sessionRoot({ plan: (dir) => ({ ...PLAN(dir), fields: [{ selector: '#a', required: true, ...field }], unknown: [field.label] }), profile: profileOf(profile) });
  try {
    const file = join(r.root, 'answer.json');
    writeFileSync(file, JSON.stringify({ field: '#a', value }));
    return await r.run(['answer', '--batch-id', BATCH, '--item', '1', '--input', file, '--source', source]);
  } finally {
    r.cleanup();
  }
}

test('answer: a saved authorization backs only what it plainly says, with and without options', async () => {
  const from = 'saved:work_authorization';
  for (const options of [undefined, YES_NO]) {
    const field = { label: AUTH, key: 'work_authorization', type: 'combobox', ...(options ? { options } : {}) };
    assert.equal(await record(field, [`work_authorization: "${P1}"`], 'Yes', from), 0);
    assert.equal(await record(field, [`work_authorization: "${P1}"`], 'No', from), 3);
    assert.equal(await record(field, ['work_authorization: "Authorized only with CPT"'], 'Yes', from), 3);
    assert.equal(await record(field, ['questions:', `  "are you legally authorized to work in the us": "${P1}"`], 'No', 'saved:questions.are you legally authorized to work in the us'), 3);
  }
  assert.equal(await record({ label: 'Will you need us to sponsor a visa?', type: 'combobox', options: YES_NO }, ['work_authorization: "US citizen"'], 'Yes', from), 3, 'another question is never answered Yes from it');
});

test('highest education: the completed degree picks the one option naming it; anything unfinished or ambiguous is asked', () => {
  assert.equal(mapField({ label: `${EDUCATION} *`, type: 'select' }).key, 'highest_education');
  const ask = (answers, options = DEGREES) => resolveOne({ label: EDUCATION, options }, answers);
  assert.equal(ask({ highest_degree_completed: "Bachelor's" }).value, "Bachelor's degree");
  assert.equal(ask({ highest_education: "Master's degree" }).value, "Master's degree");
  assert.equal(ask({ highest_degree_completed: "Bachelor's" }, ["Bachelor's degree (in progress)", "Bachelor's degree"]).asked, true);
  for (const v of ["Pursuing Bachelor's degree", "Bachelor's degree, expected 2031", "Bachelor's degree, May 2031", "Bachelor's degree (in progress)", "Some Bachelor's degree", 'Associate']) assert.equal(ask({ highest_degree_completed: v }).asked, true, v);
  assert.equal(ask({ education_level: "Bachelor's degree", degree: "Bachelor's degree" }).asked, true, 'neither the level in progress nor the degree being studied');
  assert.equal(ask({ questions: { 'what is your highest level of education': "Bachelor's degree (in progress)" } }, ["Bachelor's degree (in progress)", "Bachelor's degree"]).value, "Bachelor's degree (in progress)", 'an answer to that exact question');
});

test('pickEducation matches whole words only and never part of a level', () => {
  assert.equal(pickEducation('Bachelor of Science in Information Systems', ['BS', 'MS', 'PhD']), null);
  assert.equal(pickEducation('MS', ['BS', 'MS', 'PhD']), 'MS');
  assert.equal(pickEducation('High school', ['Less than high school', 'GED']), null);
  assert.equal(pickEducation("Bachelor's", ["Bachelor's degree (in progress)", 'High school']), null);
});

test('internship term: filled on an internship only, from the first preferred season offered', () => {
  const saved = { internship_seasons: 'Summer 2030 (preferred); Fall 2030' };
  const term = (over, label = TERM) => resolveOne({ label, options: ['Summer', 'Fall'] }, saved, over);
  assert.equal(term({ intern: true }).value, 'Summer');
  assert.equal(term({ intern: false }).asked, true);
  assert.equal(term({ intern: undefined }).asked, true, 'a posting not known to be an internship');
  assert.equal(term({ intern: true }, 'Which 2031 term would you join?').asked, true);
});

test('pickSeason reads a plain list in order and asks any other wording', () => {
  const opts = ['Summer 2030', 'Fall 2030'];
  for (const v of ['Summer 2030', 'Summer 2030, Fall 2030', 'Summer 2030 first; Fall 2030', 'Summer 2030 top choice / Fall 2030', 'Summer 2030 then Fall 2030']) assert.equal(pickSeason(v, opts), 'Summer 2030', v);
  for (const v of ['Summer or Fall 2030', 'not Summer; Fall 2030', 'Summer 2030 is booked; Fall 2030', 'Summer 2030, Fall 2030 (preferred)', 'Summer 2030 second, Fall 2030 first', 'Summer 2030 first preferred', 'Summer 2030 only if needed', '', undefined]) assert.equal(pickSeason(v, opts), null, String(v));
  assert.equal(pickSeason('Summer 2030 > Fall 2030', ['Fall 2030', 'Spring 2031']), 'Fall 2030', 'a term not offered passes to the next');
  assert.equal(pickSeason('Summer', ['Summer 2030', 'Summer 2031']), null);
});

test('a term question is a picker of seasons; studies, past terms and second choices are not', () => {
  const is = (label, options = ['Summer 2030', 'Fall 2030']) => isSeasonQuestion({ label, options });
  assert.equal(is(TERM), true);
  assert.equal(is('Preferred internship season', ['Select...', 'Summer', 'Autumn']), true);
  for (const label of ['Which semester do you graduate?', 'What was your last academic term?', 'Second choice of term', 'Earliest start date']) assert.equal(is(label), false, label);
  assert.equal(is(TERM, ['Summer', 'Not sure']), false);
  assert.equal(isSeasonQuestion({ label: TERM }), false);
});

test('held back: general years never answer one technology, and "No preference" picks no office', () => {
  const answers = { years_of_experience: '2', location_preference: 'No preference', questions: { 'how many years of work experience do you have': '2', 'how many years of experience do you have': '2' } };
  assert.equal(resolveOne({ label: YEARS, type: 'text' }, answers).asked, true);
  assert.equal(resolveOne({ label: OFFICE, options: ['Remote', 'Austin office'] }, answers, { handling: { location_preference: { value: 'No preference' } } }).asked, true);
});

const GENDER = 'Gender';
const STREET = 'Street address';
const HOME = 'What is your home address?';
const SALARY = 'What is your desired salary?';
const CITIZEN = 'Citizenship Status';
const PROFILE = profileOf([
  `work_authorization: "${P1}"`, `highest_degree_completed: "Bachelor's"`, 'internship_seasons: "Summer 2030 (preferred); Fall 2030"', 'address_line1: "9 Example Lane"', 'unrelated_note: "unrelated example text"',
  'eeo:', '  gender: "Example option B"', 'questions:', '  "what is your home address": "7 Example Court"', '  "what is your desired salary": "91234"', '  "citizenship status": "Permanent Resident"',
]);
// A plan built before these keys existed: the education and term fields carry none.
const STALE = (dir) => ({
  ...PLAN(dir),
  fields: [
    { selector: '#auth', label: AUTH, type: 'radio', key: 'work_authorization', options: YES_NO, required: true },
    { selector: '#edu', label: EDUCATION, type: 'select', key: null, options: DEGREES, required: true },
    { selector: '#term', label: TERM, type: 'select', key: null, options: ['Summer', 'Fall'], required: true },
    { selector: '#years', label: YEARS, type: 'text', key: null, required: true },
    { selector: '#gender', label: GENDER, type: 'select', key: 'eeo.gender', options: ['Example option A', 'Example option B'], required: true },
    { selector: '#street', label: STREET, type: 'text', key: 'address_line1', required: true },
    { selector: '#home', label: HOME, type: 'text', key: null, required: true },
    { selector: '#pay', label: SALARY, type: 'text', key: null, required: true },
    { selector: '#cit', label: CITIZEN, type: 'select', key: null, options: ['U.S. Citizen', 'Permanent Resident'], required: true },
  ],
  consents: [{ selector: '#ok', label: PRIVACY }],
  unknown: [],
});
const tree = (dir) => readdirSync(dir).sort().flatMap((n) => {
  const p = join(dir, n);
  return statSync(p).isDirectory() ? tree(p) : [[p, readFileSync(p, 'utf8'), statSync(p).mtimeMs]];
});
const LOOK = ['saved-answers', '--batch-id', BATCH, '--item', '1'];

test('saved-answers prints what can be recorded, asks the rest, hides private values and changes no file', async () => {
  const r = sessionRoot({ plan: STALE, profile: PROFILE });
  try {
    const before = tree(r.root);
    assert.equal(await r.run(LOOK), 0, r.lines.join('\n'));
    assert.deepEqual(tree(r.root), before, 'read only');
    const out = r.lines.join('\n');
    const line = (label) => r.lines.find((l) => l.includes(JSON.stringify(label))) ?? '';
    assert.equal(line(AUTH), `  match "${AUTH}" [#auth]: saved work_authorization = "${P1}" -> "Yes"; record with --source saved:work_authorization`);
    assert.equal(line(EDUCATION), `  match "${EDUCATION}" [#edu]: saved highest_degree_completed = "Bachelor's" -> "Bachelor's degree"; record with --source saved:highest_degree_completed`);
    assert.match(line(TERM), /^ {2}ask .*saved answers point to "Summer".*--source user$/);
    assert.match(line(GENDER), /^ {2}ask .*\(eeo\.gender\) and is not printed here.*--source saved:eeo\.gender$/);
    assert.match(line(STREET), /^ {2}ask .*\(address_line1\) and is not printed here/);
    for (const label of [YEARS, HOME, SALARY, CITIZEN]) assert.match(line(label), /^ {2}ask /, label);
    assert.match(line(PRIVACY), /^ {2}consent .*listed in the plan's consents/);
    assert.match(out, /2 of 9 blank required field\(s\)/);
    assert.doesNotMatch(out, /Example option|Example Lane|Example Court|91234|Permanent Resident|unrelated example|555-0100|Testwell/);
  } finally {
    r.cleanup();
  }
});

test('each printed match records with its printed source, and leftovers then drops it', async () => {
  const r = sessionRoot({ plan: STALE, profile: PROFILE });
  try {
    assert.equal(await r.run(LOOK), 0);
    const matches = r.lines.map((l) => /^ {2}match .*? \[(#\w+)\]: .* -> (".*"); record with --source (.+)$/.exec(l)).filter(Boolean);
    assert.equal(matches.length, 2);
    const file = join(r.root, 'answer.json');
    for (const [, field, value, source] of matches) {
      writeFileSync(file, JSON.stringify({ field, value: JSON.parse(value) }));
      assert.equal(await r.run(['answer', '--batch-id', BATCH, '--item', '1', '--input', file, '--source', source]), 0, r.lines.at(-1));
    }
    r.lines.length = 0;
    assert.equal(await r.run(['leftovers', '--batch-id', BATCH, '--item', '1']), 0);
    const out = r.lines.join('\n');
    assert.ok(!out.includes(AUTH) && !out.includes(EDUCATION) && out.includes(YEARS), out);
  } finally {
    r.cleanup();
  }
});

test('saved-answers needs --batch-id and exits 1 for a missing batch or plan', async () => {
  const r = sessionRoot({ plan: STALE, profile: PROFILE });
  try {
    await assert.rejects(() => r.run(['saved-answers', '--item', '1']), /needs --batch-id/);
    assert.equal(await r.run(['saved-answers', '--batch-id', 'no-such-batch']), 1);
    assert.equal(await r.run(['saved-answers', '--batch-id', BATCH, '--item', '2']), 1);
  } finally {
    r.cleanup();
  }
});
