// Follow-up to the eighth review (2026-12-15), QR2-4 finished, pack side. A Taleo login step names the requisition by
// reqNo, Taleo's internal number, which the posting URL (job=...) never shows. When a reqNo of this posting was seen
// before (the address import-read saved at the first form visit, or a plan address that carries one), a later tab with
// another reqNo on the same tenant is another posting's form and the same reqNo is this form. With no reqNo seen, a login
// step on the tenant stays this posting's form (the QR1B-8 row). Fake companies and links only; temp roots, no model, no
// network.
//
// Run:  node --test --test-concurrency=1 tests/scripts/review-fix-2026-12-15-taleo-req.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FIELDS_DIR, formFieldsFile } from '../../lib/ats-fields.mjs';
import { writeBatches } from '../../lib/batch-file.mjs';
import { otherPostingForm } from '../../lib/shared/form-url.mjs';
import { main as gateMain } from '../../scripts/apply-gate.mjs';
import { main as sessionFillMain } from '../../scripts/session-fill.mjs';
import { makeRoot } from '../helpers/script-harness.mjs';

const TODAY = '2026-12-15';
const POSTING = 'https://acme.taleo.net/careersection/ex/jobdetail.ftl?job=2400123&lang=en';
const LOGIN = 'https://acme.taleo.net/careersection/iam/accessmanagement/login.jsf?lang=en&redirectionURI=https%3A%2F%2Facme.taleo.net%2Fcareersection%2Fex%2Fapplication.ftl';
const OWN = `${LOGIN}&reqNo=456789`;
const OTHER = `${LOGIN}&reqNo=999111`;
const say = () => {
  const lines = [];
  return { say: (l) => lines.push(String(l)), text: () => lines.join('\n') };
};

test('QR2-4 a Taleo login step with another reqNo than the one seen before is another posting form', () => {
  assert.equal(otherPostingForm([POSTING], OTHER, [OWN]), true);
  assert.equal(otherPostingForm([POSTING], 'https://acme.taleo.net/careersection/iam/accessmanagement/login.jsf?lang=en&reqNo=999111', [OWN]), true);
  // A plan address that carries the reqNo counts as seen too.
  assert.equal(otherPostingForm([POSTING, 'https://acme.taleo.net/careersection/ex/jobapply.ftl?job=2400123&reqNo=456789'], OTHER), true);
});

test('QR2-4 the same reqNo is this posting form, and no reqNo seen keeps the QR1B-8 behaviour', () => {
  assert.equal(otherPostingForm([POSTING], 'https://acme.taleo.net/careersection/iam/accessmanagement/login.jsf?lang=fr&reqNo=456789', [OWN]), false);
  assert.equal(otherPostingForm([POSTING], OTHER), false, 'no reqNo seen: the login step stays this form');
  assert.equal(otherPostingForm([POSTING], OTHER, []), false);
  // A reqNo seen on another tenant says nothing about this one.
  assert.equal(otherPostingForm([POSTING], OTHER, ['https://globex.taleo.net/careersection/iam/accessmanagement/login.jsf?reqNo=456789']), false);
  // A saved address with no reqNo (another step) gives no evidence.
  assert.equal(otherPostingForm([POSTING], OTHER, [`${LOGIN}`]), false);
  // The QR1B-8 row, unchanged.
  assert.equal(otherPostingForm([POSTING], OWN), false);
  assert.equal(otherPostingForm([POSTING], 'https://globex.taleo.net/careersection/iam/accessmanagement/login.jsf?lang=en&reqNo=456789'), true);
});

function taleoRoot(t) {
  const r = makeRoot();
  t.after(r.cleanup);
  const [id] = writeBatches(r.data, { date: TODAY, kind: 'apply', items: [{ company: 'Acme', role: 'Data Intern', score: 4.1, link: POSTING }] });
  mkdirSync(join(r.data, 'fill-plans', id), { recursive: true });
  writeFileSync(join(r.data, 'fill-plans', id, '1.json'), JSON.stringify({ batchId: id, item: 1, url: POSTING, link: POSTING, tab: { url: POSTING }, company: 'Acme', role: 'Data Intern', fields: [{ selector: '#name', label: 'Full name', type: 'text', value: 'Jordan Testwell' }] }));
  const readFile = join(r.root, 'read.json');
  const writeRead = (url) => writeFileSync(readFile, JSON.stringify({ url, form: '#application_form', submit: '#submit_app', fields: [{ selector: '#name', label: 'Full name', type: 'text', value: 'Jordan Testwell' }] }));
  const record = async (url) => {
    writeRead(url);
    const o = say();
    const code = await gateMain(['record', '--batch-id', id, '--item', '1', '--read', readFile, '--root', r.root, '--data-dir', r.data], { say: o.say, env: {} });
    return { code, text: o.text() };
  };
  const importRead = async (url, extra = []) => {
    writeRead(url);
    const o = say();
    const code = await sessionFillMain(['import-read', '--read', readFile, '--batch-id', id, '--item', '1', ...extra, '--root', r.root, '--data-dir', r.data], { say: o.say });
    return { code, text: o.text() };
  };
  const saved = () => JSON.parse(readFileSync(formFieldsFile(join(r.data, FIELDS_DIR), POSTING), 'utf8')).pageUrl;
  return { record, importRead, saved };
}

test('QR2-4 import-read records the first form visit; a later tab with another reqNo is refused by import-read and record', async (t) => {
  const { record, importRead, saved } = taleoRoot(t);
  const first = await importRead(OWN);
  assert.equal(first.code, 0, first.text);
  assert.equal(saved(), OWN);
  const again = await importRead(OTHER);
  assert.equal(again.code, 3, again.text);
  assert.match(again.text, /looks like another posting's form on the same site, so nothing was saved/);
  assert.equal(saved(), OWN, 'the recorded first visit is kept');
  const wrong = await record(OTHER);
  assert.equal(wrong.code, 3, wrong.text);
  assert.match(wrong.text, /it is another posting's form on the same site/);
  const right = await record(OWN);
  assert.doesNotMatch(right.text, /not the form of this item/);
  assert.equal(right.code, 0, right.text);
});

test('QR2-4 with no recorded reqNo, record and import-read treat a tenant login step as this form, as before', async (t) => {
  const { record, importRead, saved } = taleoRoot(t);
  const gate = await record(OTHER);
  assert.equal(gate.code, 3, gate.text);
  assert.doesNotMatch(gate.text, /it is another posting's form/);
  assert.match(gate.text, /import-read/);
  const imported = await importRead(OTHER);
  assert.equal(imported.code, 0, imported.text);
  assert.equal(saved(), OTHER);
});

test('QR2-4 import-read --yes saves a confirmed address with another reqNo, as before', async (t) => {
  const { importRead, saved } = taleoRoot(t);
  assert.equal((await importRead(OWN)).code, 0);
  const forced = await importRead(OTHER, ['--yes']);
  assert.equal(forced.code, 0, forced.text);
  assert.equal(saved(), OTHER);
});
