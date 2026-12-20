// Follow-ups to the saved-answer, picker and Easy Apply checks: a saved work authorization backs no sponsorship answer and
// is never read by its first word; text a closed typeahead holds is marked typed, and record takes it as the picked option
// only after the fill script picked it or the student said so; a years line under a requirements heading is a
// requirement; a reposted posting is refused, and the commands the posting check prints keep the root it ran on. Fake
// data only.
//
// Run:  node --test tests/scripts/stress-followups.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { authorizationMeaning, authorizationYesNo } from '../../lib/ats-fields.mjs';
import { requiredYears } from '../../lib/jd-rules.mjs';
import { PAGE_READ_FORM_SCRIPT } from '../../lib/shared/page-read-form.mjs';
import { checkSessionAnswer } from '../../lib/shared/session-answer.mjs';
import { compareRead, main as gate } from '../../scripts/apply-gate.mjs';
import { main as postingCheck } from '../../scripts/easy-apply-gate.mjs';
import { BATCH, PLAN, URL as FORM, sessionRoot } from '../helpers/session-fill-fixture.mjs';
import { runRead } from '../helpers/fake-dom.mjs';

const AUTH = 'Are you legally authorized to work in the United States?';
const SPONSOR = 'Will you now or in the future require sponsorship for employment visa status?';
const SOURCE = 'saved:work_authorization';
const PICK_CHECK = 'CHECK: typed, no pick seen; confirm the option is chosen on the page';

const grounded = (saved, field, value, lookup = { means: authorizationYesNo, authorization: authorizationMeaning }) => checkSessionAnswer({ field, value, source: SOURCE, lookup: { saved: (k) => (k === 'work_authorization' ? saved : null), ...lookup } }).ok;
const yesNo = (label, key) => ({ label, type: 'radio', options: ['Yes', 'No'], ...(key ? { key } : {}) });

test('saved work authorization: never an answer to a sponsorship question, whatever its wording', () => {
  for (const saved of ['US citizen', 'Permanent resident', 'Authorized to work in the US', 'No sponsorship needed', 'Yes, with sponsorship', 'Yes', 'No']) {
    for (const field of [yesNo(SPONSOR, 'requires_sponsorship'), yesNo(SPONSOR), { label: SPONSOR, type: 'combobox' }, yesNo('Visa sponsorship needed?')]) {
      for (const value of ['Yes', 'No']) {
        assert.equal(grounded(saved, field, value), false, `${saved} | ${field.key ?? 'no key'} ${field.type} | ${value}`);
        assert.equal(grounded(saved, field, value, {}), false, `${saved} | ${value}, a caller with no reading of its own`);
      }
    }
  }
});

test('saved work authorization: a worded one is read by the allow-list for its own key, else by its exact text, never by its first word', () => {
  const keyed = yesNo(AUTH, 'work_authorization');
  for (const saved of ['No sponsorship needed', 'No, but I am authorized', 'Yes, with sponsorship']) {
    for (const field of [keyed, yesNo(AUTH), { label: AUTH, type: 'combobox' }]) for (const value of ['Yes', 'No']) assert.equal(grounded(saved, field, value), false, `${saved} | ${field.key ?? 'no key'} ${field.type} | ${value}`);
    assert.equal(grounded(saved, { label: AUTH, type: 'combobox' }, saved), true, 'its own text');
  }
  assert.equal(grounded('US citizen', keyed, 'Yes'), true);
  assert.equal(grounded('US citizen', keyed, 'No'), false);
  assert.equal(grounded('Not authorized to work in the US', keyed, 'No'), true);
  assert.equal(grounded('US citizen', yesNo(AUTH), 'Yes'), false, 'no key: exact text only');
  assert.equal(grounded('US citizen', { ...keyed, options: ['US citizen', 'Other'] }, 'US citizen'), true);
  for (const field of [keyed, yesNo(AUTH), yesNo('Are you authorized to work in the US without sponsorship?'), yesNo(AUTH, `questions.${AUTH}`)]) {
    assert.equal(grounded('Yes', field, 'Yes'), true, `a plain Yes | ${field.label} ${field.key ?? ''}`);
    assert.equal(grounded('Yes', field, 'No'), false);
  }
});

test('answer: the script refuses the same cases on a plan and takes the plain ones', async (t) => {
  const run = async (saved, label, value) => {
    const s = sessionRoot({ profile: `candidate:\n  full_name: "Jordan Testwell"\napplication_answers:\n  work_authorization: "${saved}"\n` });
    t.after(s.cleanup);
    return s.run(['answer', '--batch-id', BATCH, '--item', '1', '--field', '#extra', '--label', label, '--kind', 'combobox', '--value', value, '--source', SOURCE]);
  };
  for (const saved of ['US citizen', 'Permanent resident', 'Yes']) assert.equal(await run(saved, SPONSOR, 'Yes'), 3, `${saved} on sponsorship`);
  assert.equal(await run('No sponsorship needed', AUTH, 'No'), 3);
  assert.equal(await run('US citizen', AUTH, 'Yes'), 0);
});

const CITY = { selector: '#loc', label: 'Location', type: 'combobox' };
const held = (text, over = {}) => ({ ...CITY, value: text, text, typed: true, ...over });
const statusOf = (plan, field) => compareRead(plan, { fields: [field] }).rows[0].status;

test('form read: text in a closed typeahead is marked typed; a chosen node or a listed option is not', () => {
  const read = (inner) => JSON.parse(JSON.stringify(runRead(PAGE_READ_FORM_SCRIPT, `<form><label for="loc">Location</label>${inner}</form>`))).fields[0];
  const closed = read('<input id="loc" role="combobox" aria-expanded="false" value="Testville">');
  assert.deepEqual([closed.value, closed.typed], ['Testville', true]);
  assert.equal(read('<input id="loc" role="combobox" aria-expanded="false" value="">').typed, undefined);
  const listed = read('<input id="loc" role="combobox" aria-expanded="false" aria-controls="m" value="Testville"><ul id="m" role="listbox"><li role="option">Testville</li></ul>');
  assert.deepEqual([listed.value, listed.typed], ['Testville', undefined]);
});

test('record: typed text is the answer only once its pick is known', () => {
  const plan = { fields: [{ ...CITY, value: 'Testville' }] };
  assert.equal(statusOf(plan, held('Testville')), PICK_CHECK);
  assert.equal(statusOf(plan, held('Testville', { typed: undefined })), 'ok', 'the page shows the pick');
  assert.equal(statusOf(plan, held('Otherville')), 'MISMATCH');
  assert.equal(statusOf({ ...plan, scriptPicked: [{ label: 'Location', value: 'Testville' }] }, held('Testville')), 'ok');
  assert.equal(statusOf({ ...plan, scriptPicked: [{ label: 'Location', value: 'Oldtown' }] }, held('Testville')), PICK_CHECK, 'a pick of an earlier value');
  assert.equal(statusOf({ fields: [{ ...CITY, value: 'Testville', source: 'user' }] }, held('Testville')), 'ok');
  const home = { fields: [{ ...CITY, label: 'City', value: 'Portland' }] };
  const done = { ...held('Portland, Oregon, United States'), label: 'City' };
  assert.equal(compareRead(home, { fields: [done] }, { place: { city: 'Portland', region: 'OR', country: '' } }).rows[0].status, 'ok', 'the page completed it, so it was picked');
});

test('fill-summary keeps the pickers the script picked, and record then takes them; one it skipped waits for the student', async (t) => {
  const s = sessionRoot({ plan: (dir) => ({ ...PLAN(dir), unknown: [], uploads: [], resume: undefined, fields: [{ ...CITY, value: 'Testville' }, { selector: '#n', label: 'Nickname', type: 'text', value: 'Jo' }] }) });
  t.after(s.cleanup);
  const file = (name, doc) => {
    writeFileSync(join(s.root, name), JSON.stringify(doc));
    return join(s.root, name);
  };
  const page = file('page.json', { url: FORM, fields: [held('Testville'), { selector: '#n', label: 'Nickname', type: 'text', value: 'Jo' }], submit: '#go' });
  const record = async () => {
    const lines = [];
    return { code: await gate(['record', '--batch-id', BATCH, '--item', '1', '--read', page, '--root', s.root], { env: {}, say: (l) => lines.push(l) }), text: lines.join('\n') };
  };
  const summary = (name, doc) => s.run(['fill-summary', BATCH, '1', '--read', file(name, doc)]);
  assert.equal(await summary('a.json', { filled: ['Nickname'], skipped: [{ label: 'Location', reason: 'picker-no-match' }] }), 0);
  assert.equal(s.read().scriptPicked, undefined, 'a text box needs no mark');
  const first = await record();
  assert.equal(first.code, 3, first.text);
  assert.ok(first.text.includes(PICK_CHECK), first.text);
  assert.match(first.text, /fill-summary/);
  assert.equal(await summary('b.json', { filled: ['Location', 'Nickname'], skipped: [] }), 0);
  assert.deepEqual(s.read().scriptPicked, [{ label: 'Location', value: 'Testville' }]);
  const second = await record();
  assert.equal(second.code, 0, second.text);
});

test('years: a line that opens with them counts under a requirements heading', () => {
  for (const [text, years] of [
    ['Experience\n6-8+ years in data engineering', 8],
    ['Requirements:\n- 5+ years in a lab setting', 5],
    ['What you\u2019ll need\n4+ years with SQL', 4],
    ['Requirements and Qualifications\n4+ years as an analyst', 4],
    ["Minimum Qualifications\nBachelor's degree in Computer Science\nStrong SQL and Python skills\n6+ years in analytics", 6],
  ]) assert.equal(requiredYears(text), years, text);
});

test('years: a company line stays a blurb with no heading, or under any other one', () => {
  const BLURB = '25+ years at the forefront of fintech innovation';
  for (const before of ['', 'About us', 'Benefits', 'Why Acme?', 'Requirements\n- BS in CS\nAbout Acme Inc.', 'Requirements\nAbout Acme, LLC', 'Qualifications\nLife at Acme', 'Qualifications\nInnovation at Acme', 'Requirements\nWhy you will love building your career here', 'Company Profile', 'Profile', 'Requirements\nPreferred qualifications', 'Requirements\n**Our story**', 'Requirements\nBenefits and perks']) assert.equal(requiredYears(`${before}\n${BLURB}`), 0, before);
  assert.equal(requiredYears('Requirements\n12+ years of age'), 0);
});

const JOB = 'https://www.linkedin.com/jobs/view/4400000001/';
const TOP = (age) => `Data Intern\nGamma Co\nAustin, TX \u00b7 ${age} \u00b7 Over 100 applicants\nEasy Apply\nSave\n`;
const BODY = `About the job\n${'Gamma Co hires a data intern to build Python and SQL reports with the analytics team in a friendly office. '.repeat(8)}\n`;

test('posting check: a reposted opening is refused by its top card only, and the printed command keeps the root', async (t) => {
  const s = sessionRoot({ plan: (dir) => ({ ...PLAN(dir), url: JOB, link: JOB, via: 'easy-apply', kind: 'easy-apply' }) });
  t.after(s.cleanup);
  const batch = join(s.dataDir, 'batches', `${BATCH}.json`);
  const doc = JSON.parse(readFileSync(batch, 'utf8'));
  doc.items[0].link = JOB;
  writeFileSync(batch, JSON.stringify(doc));
  const dir = mkdtempSync(join(tmpdir(), 'pack-posting-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const check = async (text, flags = []) => {
    const file = join(dir, 'posting.txt');
    writeFileSync(file, text);
    const lines = [];
    const code = await postingCheck(['check', '--batch-id', BATCH, '--item', '1', '--text', file, '--root', s.root, ...flags], { env: {}, say: (l) => lines.push(l) });
    return { code, text: lines.join('\n') };
  };
  const old = await check(TOP('Reposted 3 hours ago') + BODY);
  assert.equal(old.code, 3);
  assert.match(old.text, /reposted/);
  assert.ok(old.text.includes(`drop --batch-id '${BATCH}' --item 1 --reason reposted --root '${s.root}'`), old.text);
  assert.ok((await check(TOP('Reposted 3 hours ago') + BODY, ['--data-dir', s.dataDir])).text.includes(`--reason reposted --root '${s.root}' --data-dir '${s.dataDir}'`));
  assert.equal(s.read().easyApplyGate, undefined);
  const fresh = await check(`${TOP('3 hours ago')}${BODY}Similar jobs\nData Analyst\nReposted 2 days ago\n`);
  assert.equal(fresh.code, 0, fresh.text);
});
