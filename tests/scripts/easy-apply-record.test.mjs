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
import { compareRead, kept, main as gate, sameFormAddress } from '../../scripts/apply-gate.mjs';
import { cityFit, placeOf, profilePlace } from '../../lib/place.mjs';
import { PAGE_READ_FORM_SCRIPT } from '../../lib/shared/page-read-form.mjs';
import { uploadTag } from '../../lib/upload-hook.mjs';
import { BATCH, PLAN, PROFILE, sessionRoot } from '../helpers/session-fill-fixture.mjs';
import { runRead } from '../helpers/fake-dom.mjs';

const JOB = 'https://www.linkedin.com/jobs/view/4001001001/';
const TAB = `${JOB}apply/?trackingId=abc&companyName=northwind`;
const TAG = uploadTag(BATCH, 1);
const RESUME_CHECK = "CHECK: confirm in the tab that the selected resume is this application's upload";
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
  assert.deepEqual(placeOf({ candidate: { location: 'Portland, OR, USA' }, application_answers: { state: 'Maine', city: 'Bangor' }, location: { country: 'Canada' } }), { city: 'Bangor', region: 'Maine', country: 'Canada' });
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

// One Easy Apply item of the filler whose posting text passed, with the dialog steps of the synthetic fixtures.
function easyApply(t, { resume = 'robin-sample-harbor.pdf', profile = PROFILE } = {}) {
  const s = sessionRoot({ profile, plan: (dir) => ({ ...PLAN(dir), url: JOB, link: JOB, fields: [], uploads: [], unknown: [], resume: join(dir, resume), via: 'easy-apply', easyApplyGate: { result: 'pass' } }) });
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
  return { ...s, item, save, record };
}
const step = (name, change = (html) => html) => JSON.parse(JSON.stringify(runRead(PAGE_READ_FORM_SCRIPT, change(readFileSync(new URL(`../fixtures/page-read/${name}.html`, import.meta.url), 'utf8')))));

test('record: the LinkedIn tab with a query is this item\'s form; another job\'s tab is refused', async (t) => {
  const s = easyApply(t);
  const read = { fields: [], submit: true };
  for (const url of [TAB, `${JOB}?trackingId=abc&companyName=northwind`]) assert.equal((await s.record(s.save('a.json', { ...read, url }))).code, 0, url);
  const other = await s.record(s.save('b.json', { ...read, url: TAB.replace('4001001001', '4001001002') }));
  assert.equal(other.code, 3);
  assert.match(other.text, /another posting's form/);
});

test('record: a later step\'s questions reach leftovers through import-read, and another job\'s read does not', async (t) => {
  const s = easyApply(t);
  const bare = (name) => ({ ...step(name), host: undefined, pathParts: undefined });
  assert.equal(await s.run(['import-read', '--read', s.save('p1.json', bare('easy-apply-step1')), ...s.item]), 0, s.lines.join('\n'));
  assert.equal(await s.run(['import-read', '--read', s.save('p3.json', bare('easy-apply-questions')), ...s.item]), 0, s.lines.join('\n'));
  s.lines.length = 0;
  await s.run(['leftovers', '--batch-id', BATCH]);
  const said = s.lines.join('\n');
  for (const q of ['City you live in', 'Can you work evenings at the harbor site?', 'Which shift suits you best?']) assert.ok(said.includes(q), `${q} is asked:\n${said}`);
  const before = s.text();
  assert.notEqual(await s.run(['import-read', '--read', s.save('x.json', { ...bare('easy-apply-questions'), url: TAB.replace('4001001001', '4001001002') }), ...s.item]), 0);
  assert.equal(s.text(), before);
});

test('record: the resume step waits for the student, who confirms the choice with answer; nothing is saved for later forms', async (t) => {
  const s = easyApply(t);
  const page = { ...step('easy-apply-resume', (html) => html.replace('batch-a#1', TAG)), host: undefined, pathParts: undefined, submit: true };
  page.fields = page.fields.map((f) => (f.parked ? { ...f, files: ['robin-sample-harbor.pdf'] } : f));
  const file = s.save('resume.json', page);
  assert.equal(await s.run(['import-read', '--read', file, ...s.item]), 0, s.lines.join('\n'));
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
  const s = easyApply(t);
  const city = { selector: '#f-city', label: 'City you live in*', type: 'combobox', required: true, value: 'Portland, Maine, United States', text: 'Portland, Maine, United States' };
  assert.equal(await s.run(['answer', ...s.item, '--field', '#f-city', '--label', city.label, '--kind', 'combobox', '--value', 'Portland', '--source', 'user']), 0, s.lines.join('\n'));
  const file = s.save('city.json', { fields: [city], submit: true });
  const first = await s.record(file);
  assert.equal(first.code, 3);
  assert.ok(first.text.includes(CITY_CHECK), first.text);
  const input = join(s.root, 'confirm.json');
  writeFileSync(input, JSON.stringify({ field: '#f-city', label: city.label, value: city.text }));
  assert.equal(await s.run(['answer', ...s.item, '--input', input, '--kind', 'combobox', '--source', 'user']), 0, s.lines.join('\n'));
  assert.equal((await s.record(file)).code, 0);
  const settled = easyApply(t, { profile: `${PROFILE}location:\n  state: "ME"\n` });
  await settled.run(['answer', ...settled.item, '--field', '#f-city', '--label', city.label, '--kind', 'combobox', '--value', 'Portland', '--source', 'user']);
  assert.equal((await settled.record(settled.save('city.json', { fields: [city], submit: true }))).code, 0, 'the profile region settles it');
});
