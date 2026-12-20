// The optional parts of an application form: the preferred name, current company and GitHub fields, a "languages you
// speak" group, and what the Submit check says about optional fields left blank, boxes of a group and accounts.
// Fake people and companies, temp roots, no network.
//
// Run:  node --test --test-concurrency=1 tests/scripts/optional-fields.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as fields from '../../lib/ats-fields.mjs';
import { needsConfirmation } from '../../lib/profile-answers.mjs';
import * as form from '../../lib/shared/page-read-form.mjs';
import * as gate from '../../scripts/apply-gate.mjs';
import { resolveFields } from '../../scripts/fill-plan.mjs';
import { main as profileAnswers } from '../../scripts/profile-answers.mjs';
import { leftoversOf } from '../../scripts/session-fill.mjs';
import { runRead } from '../helpers/fake-dom.mjs';
import { BATCH, PLAN, URL, sessionRoot } from '../helpers/session-fill-fixture.mjs';

const PACK = new globalThis.URL('../../', import.meta.url);
const ITEM = ['--batch-id', BATCH, '--item', '1'];
const GITHUB = 'https://github.com/jordan-testwell';
const LEVER_LABEL = 'Preferred Name | What would you like us to call you?';
const keyOf = (label, over = {}, opts = {}) => fields.mapField({ label, type: 'text', ...over }, { ats: null, ...opts }).key;
const read = (html) => JSON.parse(JSON.stringify(runRead(form.PAGE_READ_FORM_SCRIPT, `<html><body><form id="f">${html}<button type="submit">Submit application</button></form></body></html>`)));
const text = (selector, label, over = {}) => ({ selector, label, type: 'text', required: false, value: '', ...over });
const solve = (field, { candidate = {}, answers = {} } = {}) => resolveFields({ url: URL, fields: [{ type: 'text', ...field }] }, { candidate, answers });

const profileOf = ({ github = GITHUB, saved = [] } = {}) => ['candidate:', '  full_name: "Jordan Testwell"', '  email: "jordan.testwell@example.com"', '  phone: "555-0100"', `  github: "${github}"`,
  'application_answers:', '  start_date: "2030-06"', ...saved.map(([k, v]) => `  ${k}: "${v}"`), ''].join('\n');
const emptyPlan = (dir) => ({ ...PLAN(dir), fields: [], uploads: [], unknown: [], session: undefined });

async function imported(fieldsRead, profile, use) {
  const s = sessionRoot({ plan: emptyPlan, profile });
  try {
    const file = join(s.root, 'read.json');
    writeFileSync(file, JSON.stringify({ url: URL, form: '#f', submit: '#go', submitText: 'Submit application', fields: fieldsRead }));
    assert.equal(await s.run(['import-read', '--read', file, ...ITEM]), 0, s.lines.join('\n'));
    return await use(s.read(), s);
  } finally {
    s.cleanup();
  }
}

async function record(s, fieldsRead) {
  const file = join(s.root, 'gate-read.json');
  writeFileSync(file, JSON.stringify({ url: URL, submit: '#go', fields: fieldsRead }));
  const said = [];
  const code = await gate.main(['record', ...ITEM, '--read', file, '--root', s.root], { env: {}, say: (l) => said.push(String(l)) });
  return { code, said };
}

// ---- preferred name, current company, GitHub ----

test('identity: the plain labels and the Greenhouse and Lever field names have their own keys', () => {
  const want = { 'Preferred Name': 'preferred_name', 'Current company': 'current_employer', 'Current employer': 'current_employer', 'GitHub URL': 'candidate.github', GitHub: 'candidate.github', 'GitHub profile': 'candidate.github' };
  for (const [label, key] of Object.entries(want)) for (const ats of [null, 'lever', 'greenhouse']) assert.equal(keyOf(label, {}, { ats }), key, `${label} on ${ats}`);
  assert.equal(keyOf('Org', { name: 'org' }, { ats: 'lever' }), 'current_employer');
  assert.equal(keyOf('Profile', { name: 'urls[GitHub]' }, { ats: 'lever' }), 'candidate.github');
  assert.equal(keyOf('Preferred First Name', { name: 'preferred_name' }, { ats: 'greenhouse' }), 'preferred_name');
});

test('identity: a label that asks something else, a choice and a box get no identity key', () => {
  for (const label of ['Name Pronunciation', 'Previous company', 'Company you are applying to', 'Referral company', 'Preferred location', 'GitHub username', 'Preferred start date']) assert.equal(keyOf(label), null, label);
  assert.equal(keyOf('Emergency contact preferred name', { name: 'preferred_name' }, { ats: 'greenhouse' }), null);
  assert.equal(keyOf('Citizenship Status', { name: 'org' }, { ats: 'lever' }), null, 'a protected question keeps no key');
  for (const type of ['checkbox', 'radio', 'select', 'combobox']) assert.equal(keyOf('GitHub', { type }), null, `a ${type} named GitHub is an option or a list, not the link field`);
  assert.equal(keyOf('Gender', { name: 'preferred_name' }, { ats: 'greenhouse' }), 'eeo.gender');
  assert.equal(keyOf('Social Security Number', { name: 'org' }, { ats: 'lever' }), fields.SENSITIVE_KEY);
});

test('identity: a map the student confirmed wins over the identity keys', () => {
  const learned = { _any: { 'current company': 'questions.current employer name', 'preferred name what would you like us to call you': 'candidate.first_name' } };
  assert.equal(keyOf('Current company', {}, { learned }), 'questions.current employer name');
  assert.equal(keyOf(LEVER_LABEL, {}, { learned }), 'candidate.first_name');
});

test('identity: the answers are saved with profile-answers set, shown, and never asked for as missing', async () => {
  const s = sessionRoot({ profile: profileOf() });
  const run = async (...argv) => {
    const said = [];
    const code = await profileAnswers([...argv, '--root', s.root], { out: (l) => said.push(String(l)) });
    return { code, said: said.join('\n') };
  };
  try {
    for (const [key, value] of [['preferred_name', 'Jo'], ['current_employer', 'Example Labs'], ['languages_spoken', 'English, Spanish']]) assert.equal((await run('set', key, value)).code, 0, key);
    const { said } = await run('show');
    assert.match(said, /^preferred_name: Jo$/m);
    assert.match(said, /^current_employer: Example Labs$/m);
    assert.match(said, /^languages_spoken: English, Spanish$/m);
    assert.deepEqual(needsConfirmation({}).filter((k) => /preferred_name|current_employer|languages_spoken/.test(k)), []);
    await assert.rejects(run('set', 'favorite_color', 'blue'), /is not a saved answer/);
  } finally {
    s.cleanup();
  }
});

test('identity: import-read fills the three fields from what is saved; with nothing saved they stay blank', async () => {
  const form3 = [text('#preferred_name', 'Preferred First Name', { name: 'preferred_name' }), text('#org', 'Current company'), text('#gh', 'GitHub URL'), text('#pron', 'Name Pronunciation')];
  const values = (plan) => Object.fromEntries(plan.fields.map((f) => [f.selector, f.value ?? null]));
  await imported(form3, profileOf({ saved: [['preferred_name', 'Jo'], ['current_employer', 'Example Labs']] }), (plan) => {
    assert.deepEqual(values(plan), { '#preferred_name': 'Jo', '#org': 'Example Labs', '#gh': GITHUB, '#pron': null });
  });
  await imported(form3, profileOf({ github: '' }), (plan) => {
    assert.deepEqual(values(plan), { '#preferred_name': null, '#org': null, '#gh': null, '#pron': null });
  });
});

test('identity: an answer saved for that exact question wins over the profile', () => {
  const answers = { current_employer: 'Example Labs', questions: { 'current company': 'Example Robotics Club', 'github url': 'https://github.com/jordan-new' } };
  assert.equal(solve({ label: 'Current company' }, { answers }).fields[0].value, 'Example Robotics Club');
  assert.equal(solve({ label: 'GitHub URL' }, { answers, candidate: { github: GITHUB } }).fields[0].value, 'https://github.com/jordan-new');
});

test('identity: a GitHub field takes a link; a username becomes one and anything else is asked', () => {
  const cases = { 'jordan-testwell': GITHUB, [GITHUB]: GITHUB, 'github.com/jordan-testwell': GITHUB, 'www.github.com/jordan-testwell': 'https://www.github.com/jordan-testwell', 'https://gitlab.com/jordan-testwell': null, 'https://github.com/': null, '-bad-': null, 'not a username': null,
    none: null, None: null, no: null, NA: null, 'n-a': null, nil: null, null: null, unknown: null, 'github.com/none': null, 'https://github.com/N-A/': null, nonesuch: 'https://github.com/nonesuch' };
  for (const [saved, want] of Object.entries(cases)) {
    const res = solve({ label: 'GitHub URL' }, { candidate: { github: saved } });
    assert.equal(res.fields[0].value ?? null, want, saved);
    assert.equal(res.unknown.includes('GitHub URL'), want === null, `asked for ${saved}`);
  }
});

// ---- Lever "label | description" ----

test('described label: the part before the bar picks an identity key when the description asks for the same thing', () => {
  for (const ats of [null, 'lever']) {
    for (const label of [LEVER_LABEL, `${LEVER_LABEL} *`, 'Preferred Name | If different from your legal name']) assert.equal(keyOf(label, {}, { ats }), 'preferred_name', `${label} on ${ats}`);
    assert.equal(keyOf('Current company | Where do you work today?', {}, { ats }), 'current_employer');
    assert.equal(keyOf('GitHub | A link to your profile', {}, { ats }), 'candidate.github');
  }
});

test('described label: a description asking for something else, or a head outside the identity keys, is asked', () => {
  for (const label of ['Nickname | Current company', 'Anything else | Preferred Name', 'Email | Where should we write to you?', 'Preferred Name | Current company', 'Preferred Name | Email', 'Current company | Which company referred you?',
    'Current company | Where did you work before?', 'Current company | Do you work for a competitor?', 'GitHub | Link to a project you are proud of', 'GitHub | Username', 'Preferred name | Legal name as on passport', 'Preferred Name | Who is your manager?',
    'Current company | Are you legally authorized to work in the country where this job is located?', 'Preferred Name | Citizenship status']) assert.equal(keyOf(label, {}, { ats: 'lever' }), null, label);
  assert.equal(keyOf('Current company | What is your expected salary?'), fields.SALARY_KEY);
  assert.equal(keyOf('Preferred Name | Gender identity'), 'eeo.gender');
});

test('described label: import-read of a Lever question card fills the preferred name', async () => {
  const card = read('<ul><li class="application-question custom-question"><div><div class="application-label full-width text">'
    + `<div class="text">${LEVER_LABEL}</div></div><div class="application-field full-width">`
    + '<input class="card-field-input" type="text" placeholder="Type your response" value="" name="cards[00000000-0000-0000-0000-000000000001][field1]"></div></div></li></ul>');
  assert.ok(card.fields.some((f) => f.label === LEVER_LABEL), JSON.stringify(card.fields));
  await imported(card.fields, profileOf({ saved: [['preferred_name', 'Jo']] }), (plan) => assert.deepEqual(plan.fields.map((f) => [f.key, f.value]), [['preferred_name', 'Jo']]));
});

// ---- languages group ----

const LANGUAGE_QUESTION = 'Language Skill(s) (Check all that apply)';
const languageCard = read(`<ul><li class="application-question"><div class="application-label">${LANGUAGE_QUESTION}<span class="required">✱</span></div>`
  + '<div class="application-field required-field"><ul data-qa="checkboxes">'
  + ['English (ENG)', 'Spanish (SPA)', 'Englisch'].map((l) => `<li><label><input type="checkbox" name="cards[b][field0]" value="${l}"><span>${l}</span></label></li>`).join('')
  + '</ul></div></li></ul>');
const tickedOf = (plan) => plan.fields.filter((f) => f.value === 'Yes').map((f) => f.label);
const isLanguageRow = (x) => x.label.startsWith('Language Skill');

test('languages: a required group ticks the box of each saved language and is then answered', async () => {
  await imported(languageCard.fields, profileOf({ saved: [['languages_spoken', 'Spanish, English']] }), (plan) => {
    assert.deepEqual(tickedOf(plan), ['English (ENG)', 'Spanish (SPA)']);
    assert.equal(plan.fields[0].source, 'saved:languages_spoken');
    assert.equal(leftoversOf(plan).rows.some(isLanguageRow), false);
  });
});

test('languages: no nearest match, and nothing saved ticks nothing', async () => {
  for (const saved of ['Engl', 'English speaker', 'Amharic', null]) {
    await imported(languageCard.fields, profileOf({ saved: saved ? [['languages_spoken', saved]] : [] }), (plan) => {
      assert.deepEqual(tickedOf(plan), [], String(saved));
      assert.ok(leftoversOf(plan).rows.some((x) => isLanguageRow(x) && x.required), `${saved}: the group is still asked`);
    });
  }
});

test('languages: only the question which languages the student speaks is answered', () => {
  const answers = { languages_spoken: 'English, Python' };
  const tick = (group, label = 'English') => solve({ label, type: 'checkbox', group, groupRequired: true }, { answers }).fields[0].value ?? null;
  for (const g of [LANGUAGE_QUESTION, 'Languages you speak', 'Which languages do you speak? *', 'Language(s)', 'Languages', 'Spoken languages', 'Which of the following languages do you speak?']) assert.equal(tick(g), 'Yes', g);
  for (const g of ['Which languages are you fluent in at a professional level?', 'What is your first language?', 'Native language', 'Languages you are learning', 'Preferred language(s) for communication', 'In which language would you like to interview?',
    'Which of these languages do you NOT speak?', 'Languages you speak at home', 'Languages spoken other than English', 'Language', 'Programming languages', 'Languages and frameworks you use', 'Scripting languages you know']) {
    assert.equal(tick(g), null, g);
    assert.equal(tick(g, 'Python'), null, `${g}: Python`);
  }
});

test('languages: a code in parentheses counts only when it names the same language', () => {
  const tick = (label, over = {}) => solve({ label, type: 'checkbox', group: LANGUAGE_QUESTION, groupRequired: true, ...over }, { answers: { languages_spoken: 'English, Spanish' } }).fields[0].value ?? null;
  for (const label of ['English (ENG)', 'English (EN)', 'Spanish (ES)']) assert.equal(tick(label), 'Yes', label);
  for (const label of ['English (Low)', 'English (Pro)', 'English (UK)', 'English (Business)', 'Spanish (no)', 'Old English (ANG)']) assert.equal(tick(label), null, label);
  assert.equal(tick('English', { key: 'eeo.race_ethnicity' }), null, 'a box with an EEO key is never answered from it');
});

// ---- the Submit check ----

const planWith = (over = {}) => ({ company: 'Example Robotics', role: 'Intern', fields: [], ...over });
const blanks = (plan, fieldsRead) => gate.compareRead(plan, { fields: fieldsRead }).optional;
const summary = (args) => gate.summaryLines({ read: { fields: [] }, ...args });

test('consent: a box the plan still asks about, ticked before the student answered, is not approved', () => {
  const LABEL = 'I have read the candidate privacy notice and consent to the processing of my personal data.';
  const plan = planWith({ fields: [{ selector: '#c', label: LABEL, kind: 'checkbox', key: null, required: true }], unknown: [LABEL] });
  const res = gate.compareRead(plan, { fields: [{ selector: '#c', label: LABEL, type: 'checkbox', required: true, checked: true, value: 'on' }] });
  assert.equal(res.rows[0].status, 'CHECK: consent box not approved by the student; ask them');
  assert.equal(res.ok, false);
});

test('optional blanks: each optional field the page shows blank is named once, whether or not the plan holds it', () => {
  const box = (selector, label, group, over = {}) => ({ selector, label, name: group, type: 'checkbox', group, groupRequired: false, checked: false, ...over });
  const radio = (selector, over = {}) => ({ selector, label: 'Shift', name: 'shift', type: 'radio', checked: false, value: 'Day', ...over });
  assert.deepEqual(blanks(planWith({ fields: [{ selector: '#p', label: 'Name Pronunciation', type: 'text' }] }), [
    text('#p', 'Name Pronunciation'),
    text('#f', 'If yes, please explain'),
    text('#done', 'Filled follow-up', { value: 'Some text' }),
    text('#req', 'Required follow-up', { required: true }),
    { selector: '#file', label: 'Transcript', type: 'file', files: [] },
    text('#ssn', 'Social Security Number'),
    box('#a', 'A', 'Ticked group', { checked: true }), box('#b', 'B', 'Ticked group'),
    box('#c', 'C', 'Open group'), box('#d', 'D', 'Open group'),
    box('#e', 'E', 'Required group', { groupRequired: true }),
    radio('#r1'), radio('#r2'),
  ]), ['Name Pronunciation', 'If yes, please explain', 'Open group', 'Shift']);
});

test('optional blanks: a field only the student fills keeps its own row and is not named again', () => {
  const plan = planWith({ handoff: ['Badge number'], blocked: ['Badge number'] });
  const res = gate.compareRead(plan, { fields: [text('#badge', 'Badge number')] });
  assert.match(res.rows[0].status, /^hand-off: yours to fill/);
  assert.deepEqual(res.optional, []);
  assert.ok(summary({ plan, read: { fields: [text('#badge', 'Badge number')] } }).includes('- optional fields left blank: none'));
});

test('optional blanks: record and the summary name them, cut and quoted, once no required field blocks', async () => {
  const LONG = `If yes | explain ${'x'.repeat(300)}`;
  const s = sessionRoot({ plan: emptyPlan, profile: profileOf() });
  try {
    const open = [text('#heard', 'Where did you see this posting?', { required: true }), text('#why', LONG)];
    const blocked = await record(s, open);
    assert.equal(blocked.code, gate.EXIT.needsUser, blocked.said.join('\n'));
    assert.ok(!blocked.said.some((l) => /optional field/.test(l)), blocked.said.join('\n'));
    const ready = await record(s, [open[1]]);
    assert.equal(ready.code, gate.EXIT.ok, ready.said.join('\n'));
    const quoted = JSON.stringify(LONG.replace('|', '/').slice(0, 200));
    assert.ok(ready.said.some((l) => l.startsWith('apply-gate: optional field(s) left blank') && l.includes(quoted)), ready.said.join('\n'));
    assert.ok(ready.said.includes(`- optional fields left blank (labels quoted from the page): ${quoted}`), ready.said.join('\n'));
  } finally {
    s.cleanup();
  }
});

test('group rows: a box is named with its question in the table and the summary; a protected group stays hidden', () => {
  const planned = (group, label, source) => ({ selector: `#${label}`, label, kind: 'checkbox', group, value: 'Yes', source });
  const onPage = (f) => ({ selector: f.selector, label: f.label, name: f.group, type: 'checkbox', group: f.group, groupRequired: false, checked: true });
  const open = planned(LANGUAGE_QUESTION, 'English', 'saved:languages_spoken');
  const mine = planned('Days you can work ✱', 'Monday', 'user');
  const hidden = planned('What is your race or ethnicity?', 'GroupA', 'user');
  const plan = planWith({ fields: [open, mine, hidden] });
  const res = gate.compareRead(plan, { fields: plan.fields.map(onPage) });
  assert.deepEqual(res.rows.map((r) => [r.label, r.status]), [[`${LANGUAGE_QUESTION}: English`, 'ok'], ['Days you can work: Monday', 'ok'], ['What is your race or ethnicity?', 'ok']]);
  const lines = summary({ plan });
  assert.ok(lines.includes(`- answers from rules or your saved files: ${LANGUAGE_QUESTION}: English`), lines.join('\n'));
  assert.ok(lines.includes('- answers from you: Days you can work: Monday; What is your race or ethnicity?'), lines.join('\n'));
  assert.doesNotMatch(JSON.stringify([res.rows, lines]), /GroupA/);
});

test('account: the summary says the site expects an account, never that one was created', () => {
  for (const args of [{ plan: planWith({ account: true }) }, { plan: planWith(), line: { account: true } }]) {
    const unusual = summary(args).find((l) => l.startsWith('- unusual:'));
    assert.match(unusual, /this site expects an account; the check cannot tell whether one was used/);
    assert.doesNotMatch(unusual, /was created/);
  }
  for (const file of ['modes/apply-loop.md', 'docs/usage.md', 'scripts/apply-gate.mjs']) {
    const doc = readFileSync(new globalThis.URL(file, PACK), 'utf8').replace(/\s*\n(?:\/\/ )?/g, ' ');
    assert.doesNotMatch(doc, /an account created/, file);
    assert.match(doc, /optional fields left blank/, file);
  }
});
