// Apply review fixes 2026-12-08 (group g1): the Lever "Additional information" box takes the letter text instead of a
// planned file, the summary names a letter written in a box, the read blanks only real secrets and says whether they
// are filled, a hand-off the student filled passes the gate, and a Workday step page counts as the posting's form.
// Fake data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeBatches } from '../../lib/batch-file.mjs';
import { COVER_TEXT_KEY, mapForm } from '../../lib/ats-fields.mjs';
import { isSensitive } from '../../lib/profile-answers.mjs';
import { formNeeds } from '../../scripts/fill-plan.mjs';
import { compareRead, main as gateMain, stepOfPosting, summaryLines } from '../../scripts/apply-gate.mjs';
import { makeRoot } from '../helpers/script-harness.mjs';

const LEVER = 'https://jobs.lever.co/examplerobotics/0a1b2c3d-1111-2222-3333-444455556666/apply';
const LETTER = 'Dear Example Robotics team,\n\nI build test rigs for small robots.\n\nJordan Testwell';

test('APPLY-01 the Lever comments textarea takes the letter text: cover_text key, no file slot, a letter is written and the gate passes', () => {
  const raw = [
    { selector: 'input[name="name"]', name: 'name', label: 'Full name', type: 'text' },
    { selector: 'textarea[name="comments"]', name: 'comments', label: 'Additional information', type: 'textarea' },
    { selector: '#resume-upload-input', name: 'resume', label: 'Resume/CV', type: 'file' },
  ];
  const { fields, hasCoverSlot } = mapForm(raw, { url: LEVER });
  const box = fields.find((f) => f.name === 'comments');
  assert.deepEqual([box.key, box.slot], [COVER_TEXT_KEY, null]);
  assert.equal(hasCoverSlot, false, 'no cover upload is planned for a textarea');
  const needs = formNeeds(fields.map((f) => ({ ...f, value: undefined })));
  assert.ok(needs.letter, 'the form still gets a letter');
  assert.equal(needs.coverField?.name, 'comments', 'the letter goes into the comments box');
  const plan = { fields: [{ label: 'Additional information', selector: 'textarea[name="comments"]', key: COVER_TEXT_KEY, type: 'textarea', value: LETTER, drafted: 'cover' }] };
  const res = compareRead(plan, { url: LEVER, fields: [{ selector: 'textarea[name="comments"]', label: 'Additional information', type: 'textarea', value: LETTER }] });
  assert.equal(res.ok, true, JSON.stringify(res.rows));
});

test('APPLY-02 the summary names a letter written in a box and the attached package letter', () => {
  const box = summaryLines({ plan: { company: 'X', role: 'Y', fields: [{ label: 'Additional information', selector: '#c', type: 'textarea', value: LETTER, drafted: 'cover' }] }, read: { fields: [] } });
  assert.ok(box.includes('- letter: written in the box "Additional information"'), box.join('\n'));
  assert.ok(box.includes('- answers from rules or your saved files: none'), 'the letter is not listed as an answer');
  const file = summaryLines({ plan: { company: 'X', role: 'Y', cover: '/pkg/Jordan_Testwell_cover_letter.txt', fields: [] }, read: { fields: [{ label: 'Cover Letter', type: 'file', files: ['Jordan_Testwell_cover_letter.txt'] }] } });
  assert.ok(file.includes('- letter: attached (Jordan_Testwell_cover_letter.txt)'), file.join('\n'));
});

test('APPLY-05 ordinary questions naming Swift, a PIN code or a visa expiration date are not sensitive; real secrets still are', () => {
  for (const label of ['How many years of experience with Swift?', 'SwiftUI', 'Pin code', 'Visa expiration date', 'Experience with network routing?']) assert.equal(isSensitive({ label }), false, label);
  for (const label of ['SWIFT code', 'PIN number', 'Card expiration date', 'Routing number', 'Bank account number', 'Passport number']) assert.equal(isSensitive({ label }), true, label);
});

test('APPLY-05 bank routing and a bare SWIFT stay hand-offs; Swift the language and network routing do not', () => {
  for (const label of ['Routing #', 'Routing/Transit Number', 'Bank routing', 'ABA routing number', 'Routing no.', 'SWIFT', 'SWIFT/BIC']) assert.equal(isSensitive({ label }), true, label);
  assert.equal(isSensitive({ label: 'Routing', name: 'routing' }), true, 'a box labelled only Routing');
  for (const label of ['Swift', 'Years of Swift experience', 'SwiftUI', 'Network routing number of hops', 'Do you have experience with BGP routing?']) assert.equal(isSensitive({ label }), false, label);
});

test('APPLY-04 APPLY-05 the gate passes a hand-off the student filled (read as secret and present) and asks for an empty required one', () => {
  // The read shape the page script returns (tests/shared/page-read-form.test.mjs runs it in Chrome on the same form).
  const fields = [
    { selector: '#pp', id: 'pp', label: 'Do you hold a valid passport?', type: 'select', value: 'yes', text: 'Yes' },
    { selector: '#bank', id: 'bank', label: 'Have you previously worked for a bank?', type: 'text', value: 'No' },
    { selector: '#ssn', id: 'ssn', label: 'SSN (last 4)', type: 'text', required: true, value: '', text: '', secret: true, present: true },
    { selector: '#ppn', id: 'ppn', label: 'Passport number', type: 'text', value: '', text: '', secret: true, present: false },
  ];
  const plan = { fields: [{ label: 'Do you hold a valid passport?', selector: '#pp', type: 'select', value: 'Yes' }, { label: 'Have you previously worked for a bank?', selector: '#bank', type: 'text', value: 'No' }], blocked: ['SSN (last 4)', 'Passport number'] };
  const res = compareRead(plan, { url: 'https://boards.greenhouse.io/x/jobs/1', fields });
  assert.equal(res.ok, true, JSON.stringify(res.rows));
  assert.deepEqual(res.rows.find((r) => r.label === 'SSN (last 4)'), { label: 'SSN (last 4)', status: 'hand-off, filled by you', plan: '', page: '(hidden)' });
  const empty = compareRead(plan, { url: 'x', fields: fields.map((f) => (f.id === 'ssn' ? { ...f, present: false } : f)) });
  assert.deepEqual([empty.empty, empty.handoff], [['SSN (last 4)'], ['SSN (last 4)']], 'a required hand-off left empty is the student\'s to fill');
});

test('APPLY-08 a Workday step page below the posting counts as its form; a page below a generic path does not', async () => {
  const posting = 'https://example.wd5.myworkdayjobs.com/en-US/External/job/Austin-TX/Robotics-Intern_R12345';
  assert.equal(stepOfPosting(`${posting}/apply/applyManually`, [posting]), true);
  assert.equal(stepOfPosting('https://example.wd5.myworkdayjobs.com/en-US/External/job/Austin-TX/Other_R99999/apply', [posting]), false, 'another posting');
  assert.equal(stepOfPosting('https://other.wd5.myworkdayjobs.com/en-US/External/job/Austin-TX/Robotics-Intern_R12345/apply', [posting]), false, 'another host');
  assert.equal(stepOfPosting('https://example.com/careers/job/999', ['https://example.com/careers']), false, 'a generic path carries no id');
  const r = makeRoot();
  try {
    const [id] = writeBatches(r.data, { date: '2026-12-08', kind: 'apply', items: [{ company: 'Example Robotics', role: 'Robotics Intern', score: 4.1, link: posting }] });
    mkdirSync(join(r.data, 'fill-plans', id), { recursive: true });
    writeFileSync(join(r.data, 'fill-plans', id, '1.json'), JSON.stringify({ batchId: id, item: 1, url: posting, link: posting, company: 'Example Robotics', role: 'Robotics Intern', fields: [{ selector: '#name', label: 'Full name', type: 'text', value: 'Jordan Testwell' }] }));
    const readFile = join(r.root, 'read.json');
    const record = async (url) => {
      writeFileSync(readFile, JSON.stringify({ url, fields: [{ selector: '#name', label: 'Full name', type: 'text', value: 'Jordan Testwell' }] }));
      const lines = [];
      const code = await gateMain(['record', '--batch-id', id, '--item', '1', '--read', readFile, '--root', r.root, '--data-dir', r.data], { say: (l) => lines.push(String(l)), env: {} });
      return { code, text: lines.join('\n') };
    };
    const step = await record(`${posting}/apply/applyManually`);
    assert.equal(step.code, 0, step.text);
    const other = await record('https://example.wd5.myworkdayjobs.com/en-US/External/job/Austin-TX/Other_R99999/apply');
    assert.equal(other.code, 3, other.text);
    assert.match(other.text, /not the form of this item/);
  } finally {
    r.cleanup();
  }
});
