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
import { normalize, readProfileAnswers } from '../../lib/profile-answers.mjs';
import { addMatches } from '../../lib/shared/form-answers.mjs';
import { resolveFields } from '../../scripts/fill-plan.mjs';
import { kept } from '../../scripts/apply-gate.mjs';
import { main as profileAnswers } from '../../scripts/profile-answers.mjs';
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
async function record(field, profile, value, source, location) {
  const r = sessionRoot({ plan: (dir) => ({ ...PLAN(dir), location, fields: [{ selector: '#a', required: true, ...field }], unknown: [field.label] }), profile: profileOf(profile) });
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
  assert.equal(await record({ label: 'Will you need us to sponsor a visa?', type: 'combobox', options: YES_NO }, ['work_authorization: "US citizen"'], 'Yes', from, 'Austin, TX'), 3, 'another question is never answered Yes from it');
});

// Worded answers whose first word reads as a yes or no the rest takes back, or that state no authorization at all.
const MIXED = ['No sponsorship needed', 'No sponsorship needed; US citizen', 'N/A', 'No longer a permanent resident', 'Not a US citizen, permanent resident', 'No. US citizen', 'Not; US citizen', 'Yes. Not authorized', 'Status under review'];

test('authorization: a mixed or first-word answer never becomes a wrong Yes or No in the plan, the page script, the gate or the answer check', async () => {
  const options = ['Select...', 'Yes, I am authorized to work in the United States', 'No, I am not authorized to work in the United States'];
  for (const v of MIXED) {
    const right = authorizationYesNo('work_authorization', v);
    for (const opts of [YES_NO, options]) {
      const got = auth(v, opts).value;
      assert.ok(got === undefined || (right === 'Yes' && got.startsWith('Yes')), `${v}: filled ${got}`);
    }
    assert.equal(kept(combo(v), page('No')), false, `${v}: gate No`);
    assert.equal(kept(combo(v), page('Yes')), right === 'Yes', `${v}: gate Yes`);
    const r = sessionRoot({ plan: (dir) => ({ ...PLAN(dir), fields: [{ ...combo(v), type: 'select' }] }) });
    try {
      assert.equal(await r.run(['page-script', BATCH, '1']), 0);
      assert.equal(/"yesNo":\s*"no"/i.test(r.lines.join('\n')), false, `${v}: page script No`);
      assert.equal(/"yesNo":\s*"yes"/i.test(r.lines.join('\n')), right === 'Yes', `${v}: page script Yes`);
    } finally {
      r.cleanup();
    }
    for (const field of [{ label: AUTH, key: 'work_authorization', type: 'radio', options: YES_NO }, { label: AUTH, key: 'work_authorization', type: 'combobox' }, { label: AUTH, key: 'work_authorization', type: 'listbox' }]) {
      const saved = [`work_authorization: "${v}"`];
      assert.equal(await record(field, saved, 'No', 'saved:work_authorization'), 3, `${v}: recorded No on a ${field.type}`);
      assert.equal(await record(field, saved, 'Yes', 'saved:work_authorization'), right === 'Yes' ? 0 : 3, `${v}: recorded Yes on a ${field.type}`);
    }
  }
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

const ask = { value: undefined, asked: true };
const RIGHT = 'Do you have the right to work in the United States?';
const SPONSOR = 'Will you now or in the future require visa sponsorship?';
const exactly = (label, value) => ({ questions: { [normalize(label)]: value } });

test('authorization options: only the one that says the plain yes or no and adds nothing is picked, and the gate agrees', () => {
  const picks = (saved, options) => {
    const { value } = auth(saved, options);
    const planned = { label: AUTH, key: 'work_authorization', type: 'select', value: value ?? 'Yes', options };
    const agreed = value ?? ats.pickAuthorization('Yes', options);
    for (const text of options) assert.equal(kept(planned, { type: 'select', text }), text === agreed, `${saved} -> ${text}`);
    return value;
  };
  const LONG = ['Authorized to work without sponsorship', 'I will require sponsorship', 'Not authorized'];
  for (const [saved, options] of [
    [P1, LONG], ['US citizen', LONG], ['US citizen', ['Yes, with sponsorship', 'No']], ['US citizen', ['Yes, temporarily', 'No']], ['US citizen', ['Yes, on a student work permit', 'No']],
    ['Green card', ['Yes, I am a US citizen', 'No']], ['Not authorized', ['Yes', 'No, I require a visa']], ['US citizen', ['Yes, I am authorized', 'Yes, I am authorized to work in the US', 'No']],
  ]) assert.equal(picks(saved, options), undefined, `${saved} ${options}`);
  assert.equal(picks('Yes', YES_NO), 'Yes');
  assert.equal(picks('No', YES_NO), 'No');
  assert.equal(picks('US citizen', ['Yes', 'Yes, with sponsorship', 'No']), 'Yes');
  assert.equal(picks('Yes, I am authorized to work in the US', YES_NO), 'Yes');
  assert.equal(picks('Yes', ['Yes, I am authorized to work in the US', 'No']), 'Yes, I am authorized to work in the US');
  for (const text of ['Yes, with sponsorship', 'Yes, temporarily', 'I will require sponsorship', 'No']) assert.equal(kept(combo('US citizen'), page(text)), false, text);
});

test('a work authorization question with no key is read the same way, in the plan and at the gate', () => {
  const saved = (value, over = {}) => resolveOne({ label: RIGHT, options: YES_NO, ...over }, exactly(RIGHT, value));
  assert.equal(saved(P1).value, 'Yes');
  assert.deepEqual(saved('I have an H-1B'), ask);
  assert.equal(saved(P1, { type: 'checkbox', options: undefined }).value, 'Yes');
  assert.deepEqual(saved('I have an H-1B', { type: 'checkbox', options: undefined }), ask);
  const planned = (value) => ({ label: RIGHT, key: null, type: 'combobox', value });
  assert.equal(kept(planned(P1), page('No')), false);
  assert.equal(kept(planned(P1), page('Yes')), true);
  assert.equal(kept(planned('I have an H-1B'), page('Yes')), false);
});

// A confirmed rewording and learn --url both key the next form's field to the saved question (questions.<question>).
test('a learned question key is read as the legal question it asks, from confirm or learn to the next form, the gate and the answer check', async () => {
  const usQuestion = normalize(AUTH);
  const NEED = 'Will you need us to sponsor you for a visa in the United States?';
  const US_SPONSOR = 'Will you require sponsorship to work in the US?';
  const learned = (label, question, value) => resolveOne({ label, key: `questions.${normalize(question)}`, options: YES_NO }, exactly(question, value));
  assert.equal(learned(RIGHT, AUTH, P1).value, 'Yes');
  assert.equal(learned(RIGHT, RIGHT, P1).value, 'Yes');
  for (const v of ['I am on OPT', 'I have an H-1B']) assert.deepEqual(learned(RIGHT, AUTH, v), ask, v);
  assert.equal(learned(NEED, US_SPONSOR, 'No').value, 'No');
  assert.deepEqual(learned(NEED, US_SPONSOR, 'No, but will need H-1B later'), ask);
  for (const label of TURNED) assert.deepEqual(learned(label, AUTH, 'Yes'), ask, label);
  assert.deepEqual(learned('Is your US work status unrestricted?', AUTH, 'Yes'), ask, 'a label the code does not know');
  assert.deepEqual(learned('Will you maintain US employment authorization?', 'Do you require sponsorship?', 'No'), ask, 'a label with no known question takes only its own saved answer');
  const key = `questions.${usQuestion}`;
  const field = { label: RIGHT, key, type: 'select', options: YES_NO };
  const profile = ['questions:', `  "${usQuestion}": "${P1}"`];
  assert.equal(await record(field, profile, 'No', `saved:${key}`), 3);
  assert.equal(await record(field, profile, 'Yes', `saved:${key}`), 0);
  assert.equal(kept({ label: RIGHT, key, type: 'combobox', value: P1 }, page('No')), false);
  assert.equal(kept({ label: RIGHT, key, type: 'combobox', value: P1 }, page('Yes')), true);

  for (const by of ['confirm', 'learn']) {
    const r = sessionRoot({ plan: PLAN, profile: profileOf(profile) });
    try {
      const dataDir = join(r.root, 'data');
      const run = (args) => profileAnswers([...args, '--root', r.root], { out: () => {}, learnedOn: true });
      if (by === 'confirm') {
        const [id] = addMatches(dataDir, [{ ats: ats.atsOf(URL), label: RIGHT, key, saved: usQuestion, url: URL, date: '2030-01-02' }]);
        assert.equal(await run(['confirm', id]), 0);
      } else assert.equal(await run(['learn', RIGHT, P1, '--url', URL]), 0);
      const [mapped] = ats.mapForm([{ id: 'q', label: RIGHT, type: 'select', options: YES_NO, required: true }], { url: URL, dataDir, learnedOn: true }).fields;
      assert.match(String(mapped.key), /^questions\./, by);
      assert.equal(resolveFields({ url: URL, fields: [mapped] }, ctx(readProfileAnswers(r.root))).fields[0].value, 'Yes', by);
    } finally {
      r.cleanup();
    }
  }
});

const TURNED = ['Are you not authorized to work in the US?', 'Are you unauthorized to work in the US?', "Aren't you authorized to work in the US?", 'Are you ineligible to work in the US?', 'Are you authorized to work in Canada?', 'Are you authorized to work in the US without sponsorship?'];
test('a question turned round or about another country takes only its own plain answer', () => {
  const us = { work_authorization: 'Yes', requires_sponsorship: false, questions: { 'are you legally authorized to work in the us': 'Yes', 'do you require sponsorship': 'No' } };
  for (const label of TURNED) {
    assert.deepEqual(resolveOne({ label, options: YES_NO }, us), ask, label);
    assert.deepEqual(resolveOne({ label, key: 'work_authorization', options: YES_NO }, us), ask, `keyed ${label}`);
    assert.deepEqual(resolveOne({ label, options: YES_NO }, exactly(label, P1)), ask, label);
    assert.equal(resolveOne({ label, options: YES_NO }, exactly(label, 'No')).value, 'No', label);
  }
  assert.equal(resolveOne({ label: RIGHT, options: YES_NO }, us).value, 'Yes');
});

test('answer: the saved authorization and sponsorship back only their own plain question', async () => {
  const profile = ['work_authorization: "Yes"', 'requires_sponsorship: "No, but will need H-1B later"', 'questions:', '  "are you legally authorized to work in the us": "Yes"'];
  for (const label of TURNED) {
    for (const source of ['saved:work_authorization', 'profile:application_answers.work_authorization', 'saved:questions.are you legally authorized to work in the us']) {
      assert.equal(await record({ label, type: 'select', options: YES_NO }, profile, 'Yes', source), 3, `${label} ${source}`);
    }
  }
  assert.equal(await record({ label: RIGHT, type: 'select', options: YES_NO }, profile, 'Yes', 'saved:work_authorization'), 0);
  assert.equal(await record({ label: RIGHT, type: 'combobox' }, [`work_authorization: "${P1}"`], 'No', 'saved:work_authorization'), 3);
  // SPONSOR names no country, so the posting is a US one here.
  assert.equal(await record({ label: SPONSOR, type: 'select', options: YES_NO }, profile, 'No', 'saved:requires_sponsorship', 'Austin, TX'), 3);
  assert.equal(await record({ label: SPONSOR, type: 'select', options: YES_NO }, ['requires_sponsorship: false'], 'No', 'saved:requires_sponsorship', 'Austin, TX'), 0);
});

test('sponsorship fills from a plain yes or no or "no sponsorship needed"; a condition is asked', () => {
  const us = { postingLocation: 'Austin, TX' };
  const says = (saved, options = YES_NO) => resolveOne({ label: SPONSOR, options }, { requires_sponsorship: saved }, us);
  for (const v of [false, 'No', 'No sponsorship needed', 'I do not require sponsorship', 'No, I will not require sponsorship']) assert.equal(says(v).value, 'No', String(v));
  for (const v of [true, 'Yes']) assert.equal(says(v).value, 'Yes', String(v));
  for (const v of ['No, but will need H-1B later', 'No, not until 2029', 'No for now', 'Not now', 'No?', 'Maybe', 'US citizen']) assert.deepEqual(says(v), ask, v);
  for (const type of ['text', 'combobox']) assert.deepEqual(resolveOne({ label: SPONSOR, type }, { requires_sponsorship: 'No, but will need H-1B later' }, us), ask, type);
  assert.equal(says('No, but will need H-1B later', ['No, but will need H-1B later', 'No']).value, 'No, but will need H-1B later');
  assert.equal(says(false, ['Yes, I will require sponsorship', 'No, I do not require sponsorship']).value, 'No, I do not require sponsorship');
  assert.deepEqual(says(false, ['No, but I will in the future', 'Yes']), ask);
});

test('education is read by an allow-list: one finished level, matched to an option of that level', async () => {
  for (const v of ["Bachelor's degree, rising senior", "Studying for a Bachelor's degree", "Dropped out of Bachelor's degree", "Bachelor's degree, May '31", "Master of Science and Bachelor's degree", "Almost finished Bachelor's", "Bachelor's degree?", "Bachelor's (3 of 4 years)", "Left Master's early"]) {
    assert.equal(pickEducation(v, DEGREES), null, v);
    assert.deepEqual(resolveOne({ label: EDUCATION, type: 'text' }, { highest_degree_completed: v }), ask, v);
  }
  for (const v of ["Bachelor's", 'B.S.', 'BA', 'Bachelor of Science', "Bachelor's degree or equivalent", 'Completed a Bachelor\u2019s degree']) assert.equal(pickEducation(v, DEGREES), "Bachelor's degree", v);
  for (const [value, saved, code] of [["Bachelor's degree", 'BS', 0], ["Bachelor's degree", "Bachelor's degree, rising senior", 3]]) {
    assert.equal(await record({ label: EDUCATION, type: 'select', options: DEGREES }, [`highest_degree_completed: "${saved}"`], value, 'saved:highest_degree_completed'), code, saved);
  }
  assert.equal(await record({ label: EDUCATION, type: 'select', options: DEGREES }, [`degree: "Bachelor's degree"`], "Bachelor's degree", 'saved:degree'), 3, 'the degree being studied');
  assert.equal(pickEducation('High school', ['High school dropout', "Bachelor's degree"]), null);
  assert.equal(pickEducation('High school', ['High school diploma or GED', "Bachelor's degree"]), 'High school diploma or GED');
  assert.equal(pickEducation('GED', ['High school diploma', "Bachelor's degree"]), null);
  assert.equal(pickEducation('BS', ['Bachelor of Arts', "Master's"]), null);
  assert.equal(pickEducation("Bachelor's", ["Associate or Bachelor's degree", "Master's"]), null);
  assert.deepEqual(resolveOne({ label: 'What is the highest degree you have earned?', options: DEGREES }, exactly('What degree are you pursuing?', "Bachelor's degree")), ask, 'the degree being studied');
});

test('a term question uses only the words such a question is made of, and options that are seasons', () => {
  const is = (label, options = ['Summer', 'Fall']) => isSeasonQuestion({ label, options });
  for (const l of ['Which term(s) are you available?', 'Which internship term are you applying for?', 'Which term are you interested in?']) assert.equal(is(l), true, l);
  for (const l of ['Which term did you previously intern with us?', 'Which semester are you taking off?', "Which term can't you work?", 'Which term would you not join?', "Which term won't you be available?", 'Which season do you like least?', 'Which term does your lease start?', 'Term']) assert.equal(is(l), false, l);
  for (const options of [['Summer', 'Not summer'], ['Any term except Summer', 'Fall'], ['Anything but Summer', 'Fall']]) assert.equal(is(TERM, options), false, options[0]);
  assert.equal(pickSeason('Summer', ['Any term except Summer', 'Fall']), null);
  assert.equal(is(TERM, ['Summer 2031 (May - August)', 'Fall 2031']), true);
});

test('saved-answers prints a value only for the allowed questions; any other is named by its key', async () => {
  const PRIVATE = { 'What hourly rate are you looking for?': '41', 'Minimum acceptable rate': '42', 'Where are you based?': 'Exampleville', 'Are you pregnant?': 'Example no', Birthday: 'Example day', 'Do you identify as a person of color?': 'Example maybe', 'What is your citizenship?': 'Exampleland', 'Favorite snack': 'Example crackers', 'Are you authorized to work in Canada?': 'Example eh' };
  const shown = { [RIGHT]: 'Yes', 'Where did you hear about this opening?': 'Campus fair' };
  const all = { ...PRIVATE, ...shown };
  const fields = Object.keys(all).map((label, i) => ({ selector: `#f${i}`, label, type: 'text', key: null, required: true }));
  const profile = profileOf(['questions:', ...Object.entries(all).map(([q, v]) => `  "${Object.keys(exactly(q, v).questions)[0]}": "${v}"`)]);
  const r = sessionRoot({ plan: (dir) => ({ ...PLAN(dir), fields, consents: [], unknown: [] }), profile });
  try {
    assert.equal(await r.run(LOOK), 0);
    const line = (label) => r.lines.find((l) => l.includes(JSON.stringify(label))) ?? '';
    for (const [label, value] of Object.entries(PRIVATE)) {
      assert.match(line(label), /^ {2}ask /, label);
      assert.ok(!line(label).includes(`"${value}"`), label);
    }
    assert.match(line('Favorite snack'), /\(questions\.favorite snack\) and is not printed here.*--source saved:questions\.favorite snack$/);
    for (const [label, value] of Object.entries(shown)) assert.match(line(label), new RegExp(`^ {2}match .*-> "${value}"`), label);
  } finally {
    r.cleanup();
  }
});
