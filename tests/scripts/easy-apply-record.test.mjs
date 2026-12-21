// apply-gate record on an application dialog (the Easy Apply filler): the tab address of a LinkedIn posting is matched by
// its job id; a city the page completed ("Portland, Oregon, United States") is ok only when its region is the student's;
// a resume picked by name or held by a parked upload waits for the student's confirmation, since every tailored resume has
// the same file name; and the questions of a later step reach leftovers through import-read. Fake data only.
//
// Run:  node --test tests/scripts/easy-apply-record.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { compareRead, kept, main as gate, sameFormAddress } from '../../scripts/apply-gate.mjs';
import { cityFit, placeOf, profilePlace } from '../../lib/place.mjs';
import { PAGE_READ_FORM_SCRIPT } from '../../lib/shared/page-read-form.mjs';
import { uploadTag } from '../../lib/upload-hook.mjs';
import { BATCH, PLAN, PROFILE, sessionRoot } from '../helpers/session-fill-fixture.mjs';
import { Node, parse, runRead } from '../helpers/fake-dom.mjs';

const JOB = 'https://www.linkedin.com/jobs/view/4001001001/';
const TAB = `${JOB}apply/?trackingId=abc&companyName=northwind`;
const TAG = uploadTag(BATCH, 1);
const RESUME_CHECK = "CHECK: confirm in the tab that the selected resume is this application's upload";
const UNSEEN = 'CHECK: no recorded step shows which resume this application sends';
const OTHER_ITEM = 'CHECK: a parked upload from another item';
const CITY_CHECK = 'CHECK: the page completed the city; confirm the region';

const statuses = (res) => res.rows.map((r) => r.status);
const radio = (over = {}) => ({ selector: '#r-new', label: 'Resume', name: 'pick', type: 'radio', value: 'on', text: 'resume.pdf', checked: true, options: ['resume.pdf', 'old.pdf'], ...over });
const parked = (over = {}) => ({ selector: '#parked', label: 'Resume upload (parked)', type: 'file', files: ['resume.pdf'], parked: TAG, ...over });
const confirmed = (selector, kind, over = {}) => ({ selector, label: kind === 'radio' ? 'Resume' : 'Resume upload (parked)', type: kind, value: 'resume.pdf', source: 'user', ...over });
const resumeRead = (planFields, readFields, over = {}) => compareRead({ resume: '/x/work/resume.pdf', fields: planFields, ...over }, { fields: readFields }, { tag: TAG });

test('record address: a LinkedIn tab is this posting by its job id, whatever the query or the slug', () => {
  assert.equal(sameFormAddress(TAB, [JOB]), true);
  assert.equal(sameFormAddress(`${JOB}?companyName=northwind`, ['https://www.linkedin.com/jobs/view/harbor-data-intern-2027-at-northwind-4001001001?refId=x']), true);
  assert.equal(sameFormAddress('https://www.linkedin.com/jobs/view/4001001002/apply/', [JOB]), false, 'another job');
  assert.equal(sameFormAddress('https://www.linkedin.com/jobs/view/40010010011/', [JOB]), false, 'an id that only starts the same');
  assert.equal(sameFormAddress('https://www.linkedin.com/jobs/search/?currentJobId=4001001001', [JOB]), false, 'not a posting page');
  assert.equal(sameFormAddress('https://linkedin.com.example.com/jobs/view/4001001001/', [JOB]), false, 'another site');
  assert.equal(sameFormAddress('https://boards.example.com/jobs/view/4001001001/?a=1', ['https://boards.example.com/jobs/view/4001001001/']), false, 'any other site keeps its query');
});

test('place: the region and country of the profile, read from each place that holds them', () => {
  assert.deepEqual(placeOf({ candidate: { location: 'Portland, OR' } }), { city: 'Portland', region: 'OR', country: '' });
  assert.deepEqual(placeOf({ candidate: { location: 'Portland, OR, USA' }, application_answers: { state: 'Maine', city: 'Bangor' }, location: { country: 'Canada' } }), { city: 'Bangor', region: 'Maine', country: '' }, 'a block that names no city says nothing about this one');
  assert.deepEqual(placeOf({ candidate: { location: 'Salem, OR' }, application_answers: { city: 'Salem' } }), { city: 'Salem', region: 'OR', country: '' }, 'two blocks about one city complete each other');
  assert.deepEqual(placeOf({ candidate: { location: 'Portland, OR' }, application_answers: { city: 'Salem' } }), { city: 'Salem', region: '', country: '' }, 'a campus city never gets the home state');
  for (const doc of [null, undefined, 'text', [], { candidate: null }, { candidate: { location: 5 } }]) assert.deepEqual(placeOf(doc), { city: '', region: '', country: '' });
});

test('place: a missing or broken profile file gives no region, so a completed city is never ok', (t) => {
  const s = sessionRoot({ profile: 'candidate:\n  location: "Portland, OR"\n' });
  t.after(s.cleanup);
  const configDir = join(s.root, 'config');
  assert.equal(profilePlace({ configDir }).region, 'OR');
  writeFileSync(join(configDir, 'profile.yml'), 'candidate: [unclosed\n');
  assert.equal(profilePlace({ configDir }).region, '');
  assert.equal(profilePlace({ configDir: join(s.root, 'none') }).region, '');
});

test('city: the completed city is ok only with the region of the plan or the profile, and its country', () => {
  const OREGON = { city: 'Portland', region: 'OR', country: '' };
  const cases = [
    ['Portland', 'Portland, Oregon, United States', OREGON, 'ok'],
    ['Portland, OR', 'Portland, Oregon, United States', {}, 'ok'],
    ['Portland, Oregon', 'Portland, OR', {}, 'ok'],
    ['Portland, OR', 'Portland, Oregon, United States', { city: 'Portland', region: 'Maine' }, 'ok', 'the plan region comes first'],
    ['Portland', 'Portland, Maine, United States', OREGON, null, 'another state'],
    ['Portland, OR', 'Portland, Maine, United States', {}, null],
    ['Portland, OR', 'Portland, Oregon, Canada', {}, null, 'a US state in another country'],
    ['Portland', 'Portland, Oregon, United States', {}, 'check', 'no region known'],
    ['Portland', 'Portland, Oregon, United States', { country: 'United States' }, 'check', 'a country alone never settles it'],
    ['Portland', 'Portland, Oregon, United States', { city: 'Bangor', region: 'Oregon' }, 'check', 'the profile region belongs to another city'],
    ['Kingsport, Canada', 'Kingsport, Ontario, Canada', {}, 'check', 'a country in second place is no region'],
    ['Kingsport', 'Kingsport, Ontario, Canada', { city: 'Kingsport', region: 'Canada' }, 'check', 'a profile that names only the country'],
    ['Kingsport', 'Kingsport, Ontario, Canada', { region: 'Ontario', country: 'Canada' }, 'ok'],
    ['Kingsport', 'Kingsport, Ontario, Elsewhere', { region: 'Ontario', country: 'Canada' }, null],
    ['Portland, OR', 'Portland, Oregon, Multnomah, United States', {}, null, 'more parts than city, region and country'],
    ['Portland', 'Portland', OREGON, null, 'no completion'],
    ['Portland', 'South Portland, Maine, United States', OREGON, null, 'another city'],
    ['Yes', 'Yes, Oregon', OREGON, null, 'a yes or no is no city'],
    ['', 'Portland, Oregon', OREGON, null],
  ];
  for (const [plan, page, place, want, why] of cases) assert.equal(cityFit(plan, page, place), want, `${plan} -> ${page}: ${why ?? ''}`);
});

test('city: record reads a completed city box; other boxes and other questions keep the exact rules', () => {
  const place = { city: 'Portland', region: 'Oregon', country: '' };
  const one = (label, value, page, { kind = 'combobox', got = kind, key = null } = {}) => compareRead({ fields: [{ selector: '#c', label, type: kind, value, key }] }, { fields: [{ selector: '#c', label, type: got, value: page, text: page }] }, { place }).rows[0].status;
  const FULL = 'Portland, Oregon, United States';
  assert.equal(one('City you live in*', 'Portland', FULL), 'ok');
  assert.equal(one('Location (city)*', 'Portland', FULL), 'ok');
  assert.equal(one('City', 'Portland', FULL, { kind: 'text', got: 'combobox' }), 'ok');
  assert.equal(one('Where?', 'Portland', FULL, { kind: 'text', key: 'city' }), 'ok');
  assert.equal(one('City you live in*', 'Portland', 'Portland, Maine, United States'), 'MISMATCH');
  assert.equal(one('City you live in*', 'Portland', 'Salem, Oregon, United States'), 'MISMATCH');
  // The profile says where the student lives now; it settles no question about another place.
  for (const label of ['City of birth', 'City of your last employer', 'Preferred location', 'Previous city of residence']) assert.equal(one(label, 'Portland', FULL), CITY_CHECK, label);
  assert.equal(one('City of birth', 'Portland, OR', FULL), 'ok', 'the answer itself names the region');
  assert.equal(one('Location', 'Portland', FULL, { kind: 'text' }), 'MISMATCH', 'a plain location text box is compared as written');
  assert.equal(one('Employer', 'Portland', FULL), 'MISMATCH');
  assert.equal(kept({ kind: 'combobox', label: 'City', value: 'Portland' }, { type: 'combobox', label: 'City', text: FULL, value: FULL }), false, 'with no profile place nothing is settled');
});

test('resume by name: a picked radio waits for the confirmation, and is ok once the student confirmed that very choice', () => {
  const first = resumeRead([], [radio()]);
  assert.deepEqual(statuses(first), [RESUME_CHECK]);
  assert.equal(first.ok, false);
  assert.deepEqual(statuses(resumeRead([], [radio(), parked()])), [RESUME_CHECK], 'this item\'s own upload beside it changes nothing');
  assert.deepEqual(statuses(resumeRead([confirmed('#r-new', 'radio')], [radio(), parked()])), ['ok']);
  assert.deepEqual(statuses(resumeRead([confirmed('#r-new', 'radio', { source: 'rule' })], [radio()])), [RESUME_CHECK], 'only the student confirms');
  assert.deepEqual(statuses(resumeRead([confirmed('#r-new', 'radio', { source: 'resume', value: '/x/work/resume.pdf' })], [radio()])), [RESUME_CHECK], 'the path a plan holds by code confirms nothing');
  assert.deepEqual(statuses(resumeRead([confirmed('#r-new', 'radio')], [radio({ selector: '#r-other' })])), [RESUME_CHECK], 'another choice of the same name');
  assert.deepEqual(statuses(resumeRead([confirmed('#r-before', 'radio'), confirmed('#r-new', 'radio')], [radio()])), ['ok'], 'a confirmation of an earlier dialog stays in the plan');
  assert.deepEqual(statuses(resumeRead([confirmed('#parked', 'file')], [radio(), parked()])), [RESUME_CHECK], 'a file confirmation never confirms a radio');
});

test('resume by name: another file is never ok, and a planned resume the page does not show is missing', () => {
  assert.deepEqual(statuses(resumeRead([], [radio({ text: 'old.pdf' })])), ['EXTRA']);
  const swapped = resumeRead([confirmed('#r-new', 'radio')], [radio({ text: 'old.pdf' })]);
  assert.equal(swapped.ok, false);
  assert.deepEqual(statuses(swapped), ['MISSING from the read', 'EXTRA']);
  assert.deepEqual(statuses(resumeRead([confirmed('#r-new', 'radio')], [])), ['MISSING from the read']);
  assert.deepEqual(statuses(resumeRead([], [radio(), parked({ files: ['other.pdf'] })])), [RESUME_CHECK, 'MISMATCH']);
  assert.deepEqual(statuses(resumeRead([confirmed('#r-new', 'radio')], [radio(), parked({ files: ['other.pdf'] })])), ['ok', 'MISMATCH']);
  const unnamed = compareRead({ fields: [] }, { fields: [radio({ text: '', value: '' }), parked({ files: [] })] }, { tag: TAG });
  assert.equal(unnamed.ok, false, 'a plan with no resume names nothing');
});

test('resume by name: one uploads entry of the plan on the picked radio adds no second row', () => {
  const planned = confirmed('#r-new', 'radio', { source: 'resume', value: '/x/work/resume.pdf' });
  const uploads = [{ selector: '#r-new', path: '/x/work/resume.pdf' }];
  assert.deepEqual(statuses(resumeRead([planned], [radio()], { uploads })), [RESUME_CHECK]);
  assert.deepEqual(statuses(resumeRead([{ ...planned, value: 'resume.pdf', source: 'user' }], [radio()], { uploads })), ['ok']);
});

test('resume by name: a parked upload is checked by its file, its item and the confirmation of its selector', () => {
  assert.deepEqual(statuses(resumeRead([], [parked()])), [RESUME_CHECK]);
  assert.deepEqual(statuses(resumeRead([confirmed('#parked', 'file')], [parked()])), ['ok']);
  assert.deepEqual(statuses(resumeRead([confirmed('#parked', 'file')], [parked({ selector: '#elsewhere' })])), [RESUME_CHECK]);
  assert.deepEqual(statuses(resumeRead([confirmed('#parked', 'file', { source: 'saved:resume' })], [parked()])).includes('ok'), false);
  assert.deepEqual(statuses(resumeRead([], [parked({ files: [] })])), ['MISMATCH']);
  assert.deepEqual(statuses(resumeRead([confirmed('#parked', 'file')], [parked({ files: ['other.pdf'] })])), ['MISMATCH']);
  for (const tag of [uploadTag(BATCH, 2), '']) {
    assert.deepEqual(statuses(resumeRead([confirmed('#parked', 'file')], [parked({ parked: tag })])), ['MISSING from the read', OTHER_ITEM]);
    const beside = resumeRead([confirmed('#r-new', 'radio')], [radio(), parked({ parked: tag })]);
    assert.deepEqual(statuses(beside), ['ok', OTHER_ITEM]);
    assert.equal(beside.ok, false);
  }
  const labelled = resumeRead([{ selector: '#resume', label: 'Resume upload (parked)', type: 'file', value: '/x/work/resume.pdf' }], [parked()]);
  assert.equal(labelled.ok, false, 'a planned file field never takes a parked input by its label');
});

test('resume by name: an ordinary file field the student answered is compared as before', () => {
  const field = { selector: '#resume', label: 'Resume', type: 'file', value: 'resume.pdf', source: 'user' };
  assert.deepEqual(statuses(resumeRead([field], [{ selector: '#resume', label: 'Resume', type: 'file', files: ['resume.pdf'] }])), ['ok']);
  assert.deepEqual(statuses(resumeRead([field], [{ selector: '#resume', label: 'Resume', type: 'file', files: [] }])), ['MISMATCH']);
});

// One Easy Apply item of the filler whose posting text passed, with the dialog steps of the synthetic fixtures. attached
// gives the plan a resume field, for a read that shows the resume in its own file input (ATTACHED).
const RESUME = 'robin-sample-harbor.pdf';
const ATTACHED = { selector: '#resume', label: 'Resume', type: 'file', files: [RESUME] };
function easyApply(t, { resume = RESUME, profile = PROFILE, attached = false } = {}) {
  const s = sessionRoot({ profile, plan: (dir) => ({ ...PLAN(dir), url: JOB, link: JOB, fields: attached ? [{ selector: '#resume', label: 'Resume', type: 'file', slot: 'resume', value: join(dir, resume) }] : [], uploads: [], unknown: [], resume: join(dir, resume), via: 'easy-apply', easyApplyGate: { result: 'pass' } }) });
  t.after(s.cleanup);
  const batch = join(s.dataDir, 'batches', `${BATCH}.json`);
  const doc = JSON.parse(readFileSync(batch, 'utf8'));
  doc.items[0].link = JOB;
  writeFileSync(batch, JSON.stringify(doc));
  const item = ['--batch-id', BATCH, '--item', '1'];
  const save = (name, read) => {
    const file = join(s.root, name);
    writeFileSync(file, JSON.stringify({ url: TAB, ...read }));
    return file;
  };
  const record = async (file, page) => {
    const lines = [];
    const code = await gate(['record', ...item, '--read', file, ...(page ? ['--page', String(page)] : []), '--root', s.root], { env: {}, say: (l) => lines.push(l) });
    return { code, text: lines.join('\n') };
  };
  const imp = (file, page = 1, again = true) => s.run(['import-read', '--read', file, ...item, '--page', String(page), ...(again ? ['--again'] : [])]);
  return { ...s, item, save, record, imp };
}
const step = (name, change = (html) => html) => JSON.parse(JSON.stringify(runRead(PAGE_READ_FORM_SCRIPT, change(readFileSync(new URL(`../fixtures/page-read/${name}.html`, import.meta.url), 'utf8')))));

test('record: the LinkedIn tab with a query is this item\'s form; another job\'s tab is refused', async (t) => {
  const s = easyApply(t, { attached: true });
  const read = { fields: [ATTACHED], submit: true };
  for (const url of [TAB, `${JOB}?trackingId=abc&companyName=northwind`]) assert.equal((await s.record(s.save('a.json', { ...read, url }))).code, 0, url);
  const other = await s.record(s.save('b.json', { ...read, url: TAB.replace('4001001001', '4001001002') }));
  assert.equal(other.code, 3);
  assert.match(other.text, /another posting's form/);
});

test('record: a later step\'s questions reach leftovers through import-read, and another job\'s read does not', async (t) => {
  const s = easyApply(t);
  const bare = (name) => ({ ...step(name), host: undefined, pathParts: undefined });
  assert.equal(await s.imp(s.save('p1.json', bare('easy-apply-step1'))), 0, s.lines.join('\n'));
  assert.equal(await s.imp(s.save('p3.json', bare('easy-apply-questions')), 2), 0, s.lines.join('\n'));
  s.lines.length = 0;
  await s.run(['leftovers', '--batch-id', BATCH]);
  const said = s.lines.join('\n');
  for (const q of ['City you live in', 'Which shift suits you best?']) assert.ok(said.includes(q), `${q} is asked:\n${said}`);
  // The fixture's radio questions share one block with the select, so their own questions are not read: each group is
  // asked under its question-not-read name, for this form only.
  for (const g of ['q1', 'q2']) assert.match(said, new RegExp(`"\\(radio group ${g}, question not read\\)" \\[#${g}-[ab]\\]: radio, required; .*protected: question not read`), said);
  const before = s.text();
  assert.notEqual(await s.imp(s.save('x.json', { ...bare('easy-apply-questions'), url: TAB.replace('4001001001', '4001001002') })), 0);
  assert.equal(s.text(), before);
});

test('record: the resume step waits for the student, who confirms the choice with answer; nothing is saved for later forms', async (t) => {
  const s = easyApply(t);
  const page = { ...step('easy-apply-resume', (html) => html.replace('batch-a#1', TAG)), host: undefined, pathParts: undefined, submit: true };
  page.fields = page.fields.map((f) => (f.parked ? { ...f, files: ['robin-sample-harbor.pdf'] } : f));
  const file = s.save('resume.json', page);
  assert.equal(await s.imp(file), 0, s.lines.join('\n'));
  assert.ok(!s.read().fields.some((f) => f.selector === '#parked'), 'the parked input is no question');
  const first = await s.record(file);
  assert.equal(first.code, 3);
  assert.ok(first.text.includes(RESUME_CHECK), first.text);
  assert.match(first.text, /show the student/);
  assert.match(first.text, /session-fill\.mjs answer --batch-id '2026-12-07-apply-1' --item 1 --input <file> --kind <radio\|file\|combobox> --source user/);
  const input = join(s.root, 'confirm.json');
  const picked = page.fields.find((f) => f.type === 'radio');
  writeFileSync(input, JSON.stringify({ field: picked.selector, label: picked.label, value: picked.text }));
  assert.equal(await s.run(['answer', ...s.item, '--input', input, '--kind', 'radio', '--source', 'user']), 0, s.lines.join('\n'));
  const second = await s.record(file);
  assert.equal(second.code, 0, second.text);
  assert.equal(readFileSync(join(s.root, 'config', 'profile.yml'), 'utf8'), PROFILE);
});

test('record: a completed city with no region on file waits for the student, whose confirmation clears it', async (t) => {
  const s = easyApply(t, { attached: true });
  const city = { selector: '#f-city', label: 'City you live in*', type: 'combobox', required: true, value: 'Portland, Maine, United States', text: 'Portland, Maine, United States' };
  assert.equal(await s.run(['answer', ...s.item, '--field', '#f-city', '--label', city.label, '--kind', 'combobox', '--value', 'Portland', '--source', 'user']), 0, s.lines.join('\n'));
  const file = s.save('city.json', { fields: [city, ATTACHED], submit: true });
  const first = await s.record(file);
  assert.equal(first.code, 3);
  assert.ok(first.text.includes(CITY_CHECK), first.text);
  const input = join(s.root, 'confirm.json');
  writeFileSync(input, JSON.stringify({ field: '#f-city', label: city.label, value: city.text }));
  assert.equal(await s.run(['answer', ...s.item, '--input', input, '--kind', 'combobox', '--source', 'user']), 0, s.lines.join('\n'));
  assert.equal((await s.record(file)).code, 0);
  const settled = easyApply(t, { attached: true, profile: `${PROFILE}location:\n  state: "ME"\n` });
  await settled.run(['answer', ...settled.item, '--field', '#f-city', '--label', city.label, '--kind', 'combobox', '--value', 'Portland', '--source', 'user']);
  assert.equal((await settled.record(settled.save('city.json', { fields: [city, ATTACHED], submit: true }))).code, 0, 'the profile region settles it');
});

// The filler's steps over a dialog whose fields carry counter ids, as the page gives new ones each time it is opened.
const dialog = (inner, button = 'Submit application') => `<html><body><main><select id="lang" aria-label="Page language"><option value="en" selected>English</option></select></main><dialog open id="dlg">${inner}<button type="button"><span>${button}</span></button></dialog></body></html>`;
const textBox = ([id, label, value = '']) => `<div><label for="${id}">${label}</label><input type="text" id="${id}" value="${value}"></div>`;
const pageOf = (page) => ({ ...JSON.parse(JSON.stringify(runRead(PAGE_READ_FORM_SCRIPT, page))), host: undefined, pathParts: undefined });
const shownResume = async (s, label = 'Resume') => {
  const input = join(s.root, 'shown.json');
  writeFileSync(input, JSON.stringify({ field: 'resume-as-shown', label, value: RESUME }));
  assert.equal(await s.run(['answer', ...s.item, '--input', input, '--kind', 'file', '--source', 'user']), 0, s.lines.join('\n'));
};
const answer = async (s, read, label, value, kind = 'text') => assert.equal(await s.run(['answer', ...s.item, '--field', read.fields.find((f) => f.label === label).selector, '--label', label, '--kind', kind, '--value', value, '--source', 'user']), 0, s.lines.join('\n'));
// Runs the script page-script prints on the page, as the session does in the tab.
const fillPage = async (s, document) => {
  s.lines.length = 0;
  assert.equal(await s.run(['page-script', ...s.item]), 0, s.lines.join('\n'));
  const out = vm.runInNewContext(s.lines.at(-1), { document, window: {}, Event: class {}, HTMLInputElement: Node, HTMLSelectElement: Node, HTMLTextAreaElement: Node });
  return JSON.parse(JSON.stringify(out));
};

test('reopened dialog: ids that moved by one put every answer in its own box, and record reads them as ok', async (t) => {
  for (const ids of [['c6', 'c7', 'c8'], ['x1', 'x2', 'x3'], ['c7', 'c8', 'c9']]) {
    const s = easyApply(t);
    const first = pageOf(dialog([['c7', 'Given name*'], ['c8', 'Family name*'], ['c9', 'Nickname']].map(textBox).join('')));
    await s.imp(s.save('p.json', first));
    await answer(s, first, 'Given name*', 'Robin');
    await answer(s, first, 'Family name*', 'Sample');
    const document = parse(dialog(['Given name*', 'Family name*', 'Nickname'].map((label, i) => textBox([ids[i], label])).join('')));
    const again = s.save('p2.json', pageOf(document));
    assert.equal(await s.imp(again), 0, s.lines.join('\n'));
    assert.equal(s.read().fields.length, 3, 'no question twice');
    await shownResume(s);
    await fillPage(s, document);
    assert.deepEqual(ids.map((id) => document.getElementById(id).value), ['Robin', 'Sample', ''], ids.join());
    const res = await s.record(s.save('p3.json', pageOf(document)));
    assert.equal(res.code, 0, res.text);
  }
});

test('reopened dialog: with no new import, record never reads a planned answer from another question\'s box', async (t) => {
  const s = easyApply(t);
  const first = pageOf(dialog([['c7', 'Given name*'], ['c8', 'Family name*']].map(textBox).join('')));
  await s.imp(s.save('p.json', first));
  await answer(s, first, 'Given name*', 'Robin');
  await answer(s, first, 'Family name*', 'Sample');
  await shownResume(s);
  const res = await s.record(s.save('p2.json', pageOf(dialog([['c6', 'Given name*', 'Sample'], ['c7', 'Family name*', 'Robin']].map(textBox).join('')))));
  assert.equal(res.code, 3);
  assert.match(res.text, /\| Given name\* \| MISMATCH \| Robin \| Sample \|/);
  assert.match(res.text, /\| Family name\* \| MISMATCH \| Sample \| Robin \|/);
});

const stored = (ids, checked) => `<h3>Resume</h3>${ids.map((id) => `<div><input type="radio" name="pick" id="${id}" value="on"${id === checked ? ' checked' : ''}><label for="${id}">${RESUME}</label></div>`).join('')}`;
const confirmChoice = async (s, read) => {
  const picked = read.fields.find((f) => f.type === 'radio');
  const input = join(s.root, 'confirm.json');
  writeFileSync(input, JSON.stringify({ field: picked.selector, label: picked.label, value: picked.text }));
  assert.equal(await s.run(['answer', ...s.item, '--input', input, '--kind', 'radio', '--source', 'user']), 0, s.lines.join('\n'));
};

test('two stored resumes of one name: the fill leaves the choice the student confirmed', async (t) => {
  const s = easyApply(t);
  const document = parse(dialog(stored(['r1', 'r2'], 'r2')));
  const page = pageOf(document);
  const file = s.save('r.json', page);
  await s.imp(file);
  assert.equal((await s.record(file)).code, 3);
  await confirmChoice(s, page);
  assert.equal((await s.record(file)).code, 0);
  await fillPage(s, document);
  assert.deepEqual(['r1', 'r2'].map((id) => document.getElementById(id).checked), [false, true]);
});

test('a resume confirmation holds for one reading of the dialog: import-read and upload-hook ask again', async (t) => {
  for (const again of [(s, file) => ['import-read', '--read', file, ...s.item, '--page', '1'], (s) => ['upload-hook', ...s.item]]) {
    const s = easyApply(t);
    const page = pageOf(dialog(stored(['r1', 'r2'], 'r1')));
    await confirmChoice(s, page);
    assert.equal((await s.record(s.save('r.json', page))).code, 0);
    const later = s.save('r2.json', pageOf(dialog(stored(['r1', 'r2', 'r3'], 'r1'))));
    assert.equal(await s.run(again(s, later)), 0, s.lines.join('\n'));
    const res = await s.record(later);
    assert.equal(res.code, 3);
    assert.ok(res.text.includes(RESUME_CHECK), res.text);
  }
});

test('a dialog step with no field: import-read adds nothing, and record compares the recorded steps, never the page behind', async (t) => {
  const s = easyApply(t);
  const before = s.text();
  const upload = s.save('u.json', pageOf(dialog('<p>Add a resume</p>', 'Upload resume')));
  s.lines.length = 0;
  assert.equal(await s.imp(upload), 0, s.lines.join('\n'));
  assert.match(s.lines.join('\n'), /asks no question/);
  assert.deepEqual(s.read().fields, JSON.parse(before).fields);
  const step1 = pageOf(dialog(textBox(['c1', 'Given name*', 'Robin']), 'Next'));
  const file = s.save('p1.json', step1);
  await s.imp(file);
  await answer(s, step1, 'Given name*', 'Robin');
  assert.equal((await s.record(file, 1)).code, 0);
  const review = s.save('p2.json', pageOf(dialog('<p>Review your application</p>')));
  const unseen = await s.record(review, 2);
  assert.equal(unseen.code, 3);
  assert.ok(unseen.text.includes(UNSEEN), unseen.text);
  assert.doesNotMatch(unseen.text, /Page language/);
  await shownResume(s);
  const res = await s.record(review, 2);
  assert.equal(res.code, 0, res.text);
  assert.match(res.text, /\| Given name\* \| ok \|/);
});

test('a resume that is only text: beside an empty input it waits for the student, and so does one no step shows', async (t) => {
  const s = easyApply(t);
  writeFileSync(join(s.work, RESUME), '%PDF-1.4\n%%EOF\n');
  const page = pageOf(dialog(`<div><p>${RESUME} </p><label for="u">Resume</label><input type="file" id="u"></div>`));
  const file = s.save('t.json', page);
  await s.imp(file);
  const first = await s.record(file);
  assert.equal(first.code, 3);
  assert.ok(first.text.includes(RESUME_CHECK), first.text);
  assert.doesNotMatch(first.text, /\| MISSING/, 'the resume has one row');
  assert.equal(await s.run(['answer', ...s.item, '--field', '#u', '--label', 'Resume', '--kind', 'file', '--value', RESUME, '--source', 'user']), 0, s.lines.join('\n'));
  assert.equal((await s.record(file)).code, 0);

  const bare = easyApply(t);
  const textOnly = bare.save('n.json', pageOf(dialog(`<p>${RESUME}</p>${textBox(['n', 'Nickname'])}`)));
  await bare.imp(textOnly);
  const unseen = await bare.record(textOnly);
  assert.equal(unseen.code, 3);
  assert.ok(unseen.text.includes(UNSEEN), unseen.text);
  assert.match(unseen.text, /"field":"resume-as-shown"/);
  await shownResume(bare);
  assert.equal((await bare.record(textOnly)).code, 0);
  await bare.imp(textOnly);
  assert.equal((await bare.record(textOnly)).code, 3, 'a dialog read again is confirmed again');
});

test('a cover letter input beside the resume\'s name keeps its own upload row', async () => {
  const plan = { via: 'easy-apply', resume: `/x/work/${RESUME}`, fields: [{ selector: '#cover', label: 'Cover letter', type: 'file', slot: 'cover' }], uploads: [{ selector: '#cover', path: '/x/work/letter.pdf' }] };
  const res = compareRead(plan, { fields: [{ selector: '#cover', label: 'Cover letter', type: 'file', files: [RESUME], fromText: true }] }, { tag: TAG });
  assert.equal(res.ok, false);
  assert.ok(res.rows.some((r) => /letter\.pdf/.test(r.plan) && r.status !== 'ok'), JSON.stringify(res.rows));
});

test('ordinary forms keep their rules: a file name shown as text is the attached file, and a selector alone names a field', () => {
  const plan = { resume: `/x/work/${RESUME}`, fields: [{ selector: '#resume', label: 'Resume', type: 'file', value: `/x/work/${RESUME}` }, { selector: '#n', label: 'Name', type: 'text', value: 'Robin' }] };
  const res = compareRead(plan, { fields: [{ selector: '#resume', label: 'Resume/CV*', type: 'file', files: [RESUME], fromText: true }, { selector: '#n', label: 'Full name*', type: 'text', value: 'Robin' }] }, { tag: TAG });
  assert.deepEqual([statuses(res), res.ok], [['ok', 'ok'], true]);
});

test('a resume and a letter attached to the dialog\'s own file inputs are ok by their files, and a swap is not', async (t) => {
  const s = easyApply(t);
  for (const name of [RESUME, 'letter.pdf']) writeFileSync(join(s.work, name), '%PDF-1.4\n%%EOF\n');
  writeFileSync(s.planFile, JSON.stringify({ ...s.read(), cover: join(s.work, 'letter.pdf') }));
  const document = parse(dialog('<div><label for="u1">Resume*</label><input type="file" id="u1"></div><div><label for="u2">Cover letter</label><input type="file" id="u2"></div>'));
  const attach = (one, two) => { document.getElementById('u1').files = [{ name: one }]; document.getElementById('u2').files = [{ name: two }]; };
  assert.equal(await s.imp(s.save('f0.json', pageOf(document))), 0, s.lines.join('\n'));
  assert.equal(s.read().uploads.length, 2);
  attach(RESUME, 'letter.pdf');
  const good = await s.record(s.save('f1.json', pageOf(document)));
  assert.equal(good.code, 0, good.text);
  attach('letter.pdf', RESUME);
  const swapped = await s.record(s.save('f2.json', pageOf(document)));
  assert.equal(swapped.code, 3);
  assert.match(swapped.text, /\| MISMATCH \|/);
});

const yesNo = (a, b, label) => `<div><p>${label}</p><fieldset><label><input type="radio" name="n-${a}" id="${a}" value="Yes">Yes</label><label><input type="radio" name="n-${a}" id="${b}" value="No">No</label></fieldset></div>`;
const PERMIT = 'Do you need a work permit for this harbor?*';
const EVENINGS = 'Can you work evenings?*';

test('reopened dialog: a later step\'s old id on the other choice of a yes or no question never clicks it', async (t) => {
  const s = easyApply(t);
  const steps = (n) => [yesNo(`c${n}`, `c${n + 1}`, PERMIT), yesNo(`c${n + 2}`, `c${n + 3}`, EVENINGS)];
  for (const [i, [html, label, value]] of [[steps(1)[0], PERMIT, 'No'], [steps(1)[1], EVENINGS, 'Yes']].entries()) {
    const page = pageOf(dialog(html, 'Next'));
    await s.imp(s.save('p.json', page), i + 1);
    await answer(s, page, label, value, 'radio');
  }
  // Ids two later: the first question's No now has the id the second question's Yes had, or the other way round.
  for (const by of [1, 2, 3]) {
    const document = parse(dialog(steps(by + 1)[0], 'Next'));
    assert.equal(await s.imp(s.save('p.json', pageOf(document))), 0, s.lines.join('\n'));
    const { filled } = await fillPage(s, document);
    assert.deepEqual([filled, [by + 1, by + 2].map((i) => document.getElementById(`c${i}`).checked)], [[PERMIT], [false, true]], `moved by ${by}`);
  }
});

test('one question on two steps, the second answered with its second choice, is compared step by step', async (t) => {
  const s = easyApply(t);
  const pages = [];
  for (const [i, [a, value]] of [['c1', 'Yes'], ['c5', 'No']].entries()) {
    const html = dialog(textBox([`t${i}`, ['Port', 'Dock'][i]]) + yesNo(a, `${a}b`, EVENINGS), i ? 'Submit application' : 'Next');
    const document = parse(html);
    const page = pageOf(document);
    await s.imp(s.save('p.json', page), i + 1);
    await answer(s, page, EVENINGS, value, 'radio');
    document.getElementById(value === 'Yes' ? a : `${a}b`).checked = true;
    pages.push(s.save(`page${i}.json`, pageOf(document)));
  }
  await shownResume(s);
  assert.equal((await s.record(pages[0], 1)).code, 0);
  const res = await s.record(pages[1], 2);
  assert.equal(res.code, 0, res.text);
});

test('import-read: an ordinary form under a dialog with no question is not taken as a step with nothing to ask', async (t) => {
  const s = sessionRoot();
  t.after(s.cleanup);
  const before = s.text();
  const read = { ...pageOf(dialog('<p>Fill in from your resume?</p>', 'Upload resume')), url: s.read().url };
  const file = join(s.root, 'o.json');
  writeFileSync(file, JSON.stringify(read));
  assert.equal(await s.run(['import-read', '--read', file, '--batch-id', BATCH, '--item', '1']), 3);
  assert.match(s.lines.join('\n'), /Close the dialog/);
  assert.equal(s.text(), before);
});

const FOLLOW = 'Which port did you sail from?';
const sailed = (n, over = false) => dialog(yesNo(`c${n}`, `c${n + 1}`, 'Have you sailed before?*') + (over ? textBox([`c${n + 2}`, FOLLOW]) : ''), 'Next');

test('reopened dialog: a follow-up question the blank step hides keeps its answer, and a blank box is never ok', async (t) => {
  const s = easyApply(t);
  const first = pageOf(parse(sailed(1, true)));
  await s.imp(s.save('a.json', first));
  await answer(s, first, 'Have you sailed before?*', 'Yes', 'radio');
  await answer(s, first, FOLLOW, 'Northwind Harbor');
  s.lines.length = 0;
  assert.equal(await s.imp(s.save('b.json', pageOf(parse(sailed(7))))), 0, s.lines.join('\n'));
  assert.match(s.lines.join('\n'), /"Which port did you sail from\?".*set aside/);
  const document = parse(sailed(7, true));
  await fillPage(s, document);
  assert.deepEqual([document.getElementById('c7').checked, document.getElementById('c9').value], [true, '']);
  const review = s.save('r.json', pageOf(dialog('<p>Review your application</p>')));
  await shownResume(s);
  await s.record(s.save('c.json', pageOf(document)), 1);
  const blank = await s.record(review, 2);
  assert.equal(blank.code, 3, blank.text);
  assert.match(blank.text, /\| Which port did you sail from\? \| MISMATCH \| Northwind Harbor \|  \|/);
  assert.match(blank.text, /run import-read with its --page <P> and --again/);
  await s.imp(s.save('c.json', pageOf(document)));
  assert.equal(s.read().away, undefined, 'the answer is back with its question');
  await fillPage(s, document);
  assert.equal(document.getElementById('c9').value, 'Northwind Harbor');
  await shownResume(s);
  await s.record(s.save('c.json', pageOf(document)), 1);
  const res = await s.record(review, 2);
  assert.equal(res.code, 0, res.text);
});

test('a question its step really dropped does not stand in the way of the record', async (t) => {
  const s = easyApply(t);
  const first = pageOf(parse(sailed(1, true)));
  await s.imp(s.save('a.json', first));
  await answer(s, first, 'Have you sailed before?*', 'No', 'radio');
  await answer(s, first, FOLLOW, 'Northwind Harbor');
  const document = parse(sailed(1).replace('Next', 'Submit application'));
  await s.imp(s.save('b.json', pageOf(document)));
  await fillPage(s, document);
  await shownResume(s);
  const res = await s.record(s.save('c.json', pageOf(document)));
  assert.equal(res.code, 0, res.text);
});

test('the same form on two steps is asked twice, and one step\'s answers are never typed into the other', async (t) => {
  const s = easyApply(t);
  const jobs = (n, button) => parse(dialog([[`c${n}`, 'Employer*'], [`c${n + 1}`, 'Years there*']].map(textBox).join(''), button));
  const one = jobs(1, 'Next');
  await s.imp(s.save('a.json', pageOf(one)), 1);
  for (const [label, value] of [['Employer*', 'Northwind'], ['Years there*', '3']]) await answer(s, pageOf(one), label, value);
  await fillPage(s, one);
  await s.record(s.save('a.json', pageOf(one)), 1);
  const two = jobs(5, 'Submit application');
  await s.imp(s.save('b.json', pageOf(two)), 2, false);
  await fillPage(s, two);
  assert.deepEqual(['c5', 'c6'].map((id) => two.getElementById(id).value), ['', '']);
  s.lines.length = 0;
  await s.run(['leftovers', ...s.item]);
  assert.match(s.lines.join('\n'), /"Employer\*" \[#c5\][^]*"Years there\*" \[#c6\]/);
  await shownResume(s);
  assert.equal((await s.record(s.save('b.json', pageOf(two)), 2)).code, 5, 'the second form still waits for its answers');
  for (const [label, value] of [['Employer*', 'Southwind'], ['Years there*', '5']]) await answer(s, pageOf(two), label, value);
  await fillPage(s, two);
  const res = await s.record(s.save('b.json', pageOf(two)), 2);
  assert.equal(res.code, 0, res.text);
  assert.doesNotMatch(res.text, /on no recorded step now/);
  assert.deepEqual(s.read().fields.filter((f) => f.type === 'text').map((f) => [f.step, f.value]), [[1, 'Northwind'], [1, '3'], [2, 'Southwind'], [2, '5']]);
});

test('a second job on the same step is asked, filled and recorded on its own, and the first one is named to the student', async (t) => {
  const s = easyApply(t);
  const job = (n) => parse(dialog([[`c${n}`, 'Employer*'], [`c${n + 1}`, 'Years there']].map(textBox).join('')));
  const entry = async (n, values) => {
    const document = job(n);
    s.lines.length = 0;
    assert.equal(await s.imp(s.save('j.json', pageOf(document)), 1, false), 0, s.lines.join('\n'));
    const said = s.lines.join('\n');
    await fillPage(s, document);
    assert.deepEqual([n, n + 1].map((i) => document.getElementById(`c${i}`).value), ['', ''], 'nothing is typed before the student answers');
    for (const [label, value] of values) await answer(s, pageOf(document), label, value);
    await s.imp(s.save('j.json', pageOf(document)));
    await fillPage(s, document);
    await shownResume(s);
    return { said, res: await s.record(s.save('j.json', pageOf(document))) };
  };
  assert.equal((await entry(1, [['Employer*', 'Northwind'], ['Years there', '3']])).res.code, 0);
  const { said, res } = await entry(11, [['Employer*', 'Southwind']]);
  assert.match(said, /ask the student for "Employer\*", "Years there".*--again/);
  assert.equal(res.code, 0, res.text);
  assert.match(res.text, /\| Employer\* \| ok \| Southwind \| Southwind \|/);
  assert.match(res.text, /on no recorded step now .*: Employer\*, Years there; tell the student/);
});

test('a letter whose file input the step no longer shows waits for the student, who confirms that very file', async (t) => {
  const s = easyApply(t);
  writeFileSync(join(s.work, 'letter.pdf'), '%PDF-1.4\n%%EOF\n');
  writeFileSync(s.planFile, JSON.stringify({ ...s.read(), cover: join(s.work, 'letter.pdf') }));
  await s.imp(s.save('a.json', pageOf(dialog('<div><label for="u2">Cover letter</label><input type="file" id="u2"></div>'))));
  assert.equal(s.read().uploads.length, 1);
  const card = s.save('b.json', pageOf(dialog(`<p>Cover letter</p><span>other_letter.pdf</span>${textBox(['n', 'Nickname'])}`)));
  await s.imp(card);
  await shownResume(s);
  const waits = await s.record(card);
  assert.equal(waits.code, 3, waits.text);
  assert.match(waits.text, /\| Cover letter \| CHECK: no recorded step shows the input this file was attached to \| letter\.pdf \|/);
  const input = join(s.root, 'upload.json');
  const confirm = async (value) => {
    writeFileSync(input, JSON.stringify({ field: 'upload-as-shown', label: 'Attached file', value }));
    assert.equal(await s.run(['answer', ...s.item, '--input', input, '--kind', 'file', '--source', 'user']), 0, s.lines.join('\n'));
    return s.record(card);
  };
  assert.equal((await confirm('other_letter.pdf')).code, 3, 'another file is no confirmation');
  const res = await confirm('letter.pdf');
  assert.equal(res.code, 0, res.text);
  await s.imp(card);
  await shownResume(s);
  assert.equal((await s.record(card)).code, 3, 'a dialog read again is confirmed again');
});

test('import-read: a dialog step needs its number, and a read without one changes nothing', async (t) => {
  const s = easyApply(t);
  const before = s.text();
  const file = s.save('a.json', pageOf(dialog(textBox(['c1', 'Employer*']))));
  for (const page of [[], ['--page', '0']]) await assert.rejects(s.run(['import-read', '--read', file, ...s.item, ...page]), /--page P/);
  assert.equal(s.text(), before);
});
