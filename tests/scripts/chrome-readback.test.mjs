// scripts/chrome.mjs read-back of the filled form (phase 3): every filled field and upload is read back from the page
// before approval; a dropdown must show the chosen option, a text box the whole text and an upload the package file. A
// fake CDP client answers the read script; no browser runs. Fake data only.
//
// Run:  node --test tests/scripts/chrome-readback.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EXIT, main, readBack, readBackRow } from '../../scripts/chrome.mjs';
import { updateBatch, writeBatches } from '../../lib/batch-file.mjs';
import { appendTsv } from '../../lib/tsv.mjs';
import { LOG_HEADER, row } from '../helpers/budget-harness.mjs';

const PAGE = {
  '#first_name': { type: 'text', value: 'Jordan', text: null, checked: false, files: [] },
  '#source': { type: 'select', value: 'board', text: 'Job board (LinkedIn, Indeed)', checked: false, files: [] },
  '#why': { type: 'textarea', value: 'Globex builds route planning', text: null, checked: false, files: [] },
  '#resume': { type: 'file', value: '', text: null, checked: false, files: ['Jordan_Testwell_resume.pdf'] },
};
const client = { send: async (_m, { expression }) => ({ result: { value: PAGE[/querySelector\("([^"]+)"\)/.exec(expression)?.[1]] ?? null } }) };

test('P3-RB1 readBackRow: option chosen, text kept or cut short, file attached, field missing', () => {
  assert.equal(readBackRow({ label: 'Source', value: 'Job board (LinkedIn, Indeed)' }, PAGE['#source']).ok, true);
  assert.equal(readBackRow({ label: 'Source', value: 'Referral' }, PAGE['#source']).ok, false);
  const cut = readBackRow({ label: 'Why us', value: 'Globex builds route planning software used by delivery fleets' }, PAGE['#why']);
  assert.deepEqual([cut.ok, cut.note], [false, 'text cut short by the page']);
  assert.equal(readBackRow({ label: 'Resume', upload: true, path: '/x/packages/2026-12-03-a/Jordan_Testwell_resume.pdf' }, PAGE['#resume']).ok, true);
  assert.equal(readBackRow({ label: 'Phone', value: '555-0100' }, null).note, 'field not found after the fill');
});

test('P3-RB2 readBack reads every filled field and upload; one mismatch makes the whole read-back fail', async () => {
  const good = await readBack(client, 's1', [{ label: 'First name', selector: '#first_name', value: 'Jordan' }, { label: 'Source', selector: '#source', value: 'Job board (LinkedIn, Indeed)' }], [{ selector: '#resume', path: '/p/Jordan_Testwell_resume.pdf' }]);
  assert.equal(good.ok, true);
  assert.equal(good.rows.length, 3);
  assert.ok(good.rows.every((r) => !('value' in r)), 'rows carry no values, only labels and notes');
  const bad = await readBack(client, 's1', [{ label: 'Why us', selector: '#why', value: 'Globex builds route planning software' }], []);
  assert.equal(bad.ok, false);
});

test('P3-RB3 a radio reads back the chosen choice of its group; another choice or none is a mismatch', () => {
  assert.equal(readBackRow({ label: 'Authorized?', type: 'radio', value: 'Yes' }, { type: 'radio', value: 'yes', text: 'Yes', checked: true, files: [] }).ok, true);
  assert.equal(readBackRow({ label: 'Authorized?', type: 'radio', value: 'No' }, { type: 'radio', value: 'yes', text: 'Yes', checked: true, files: [] }).ok, false);
  assert.equal(readBackRow({ label: 'Authorized?', type: 'radio', value: 'Yes' }, { type: 'radio', value: null, text: null, checked: false, files: [] }).ok, false);
  assert.equal(readBackRow({ label: 'Veteran', type: 'radio', value: 'decline' }, { type: 'radio', value: 'dw', text: 'I do not wish to answer', checked: true, files: [] }).ok, true);
});

// The submit command on an approved item, driven through main with a budget runner that passes every check; the
// automation Chrome is never reached.
const LINK = 'https://boards.greenhouse.io/examplerobotics/jobs/9101';
const TEXT_FIELD = { selector: '#first_name', key: 'candidate.first_name', label: 'First Name', type: 'text', value: 'Jordan' };
const SENTINEL = { targetId: 'T1', url: LINK, sentinel: { selector: '#first_name', value: 'Jordan' } };
async function approved(plan) {
  const root = mkdtempSync(join(tmpdir(), 'pack-rb-submit-'));
  const dataDir = join(root, 'data');
  mkdirSync(join(root, 'config'), { recursive: true });
  writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Chicago\n');
  const [id] = writeBatches(dataDir, { date: '2026-11-03', kind: 'apply', items: [{ company: 'Example Robotics', role: 'Intern', score: 4.1, preview: 'Fake.', link: LINK }] });
  const file = join(dataDir, 'fill-plans', id, '1.json');
  mkdirSync(join(dataDir, 'fill-plans', id), { recursive: true });
  writeFileSync(file, JSON.stringify({ batchId: id, item: 1, url: LINK, link: LINK, company: 'Example Robotics', role: 'Intern', score: 4.1, formSelector: '#application_form', submitSelector: '#submit_app', submitText: 'submit application', ...plan }));
  updateBatch(dataDir, id, (b) => ({ ...b, items: b.items.map((it) => ({ ...it, plan: file })) }));
  await appendTsv(join(dataDir, 'action-log.tsv'), LOG_HEADER, [row({ ts: '2026-11-03T18:00:00.000Z', action: 'batch.approve', approval: 'approve all', detail: `batch=${id};items=1` })]);
  const said = [];
  const budget = [];
  const code = await main(['submit', '--batch-id', id, '--item', '1', '--root', root, '--data-dir', dataDir], { say: (l) => said.push(String(l)), runner: (cmd, args) => (budget.push(args[2]), { code: 0, stdout: 'ok', stderr: '' }) });
  rmSync(root, { recursive: true, force: true });
  return { code, text: said.join('\n'), budget };
}

test('P3-RB4 submit refuses an item whose read-back failed: exit 3, the mismatched field named, nothing clicked', async () => {
  const res = await approved({ fields: [TEXT_FIELD], tab: SENTINEL, readBack: { ok: false, rows: [{ label: 'Why us', ok: false, note: 'text cut short by the page' }] } });
  assert.equal(res.code, EXIT.refused, res.text);
  assert.match(res.text, /read-back of the filled form did not match the plan: Why us \(text cut short by the page\)/);
  assert.match(res.text, /nothing was clicked/);
  assert.ok(!res.budget.includes('apply.pending'));
});

test('P3-RB5 submit refuses a filled item with no read-back at all; a clean read-back goes on to the browser', async () => {
  const none = await approved({ fields: [TEXT_FIELD], tab: SENTINEL });
  assert.equal(none.code, EXIT.refused, none.text);
  assert.match(none.text, /no read-back/);
  assert.match(none.text, /nothing was clicked/);
  const clean = await approved({ fields: [TEXT_FIELD], tab: SENTINEL, readBack: { ok: true, rows: [{ label: 'First Name', ok: true, note: 'text kept' }] } });
  assert.equal(clean.code, EXIT.notRunning, clean.text);
});

test('a phone box that reformats the number keeps it; a changed or cut-off number is a mismatch', () => {
  assert.equal(readBackRow({ label: 'Phone', type: 'text', value: '408-555-0123' }, { type: 'tel', value: '(408) 555-0123' }).ok, true);
  assert.equal(readBackRow({ label: 'Phone', type: 'text', value: '408-555-0123' }, { type: 'tel', value: '(408) 555-0124' }).ok, false);
  assert.equal(readBackRow({ label: 'Phone', type: 'text', value: '408-555-0123' }, { type: 'tel', value: '408-555' }).ok, false);
  assert.equal(readBackRow({ label: 'Why', type: 'text', value: 'call 4085550123' }, { type: 'text', value: '(408) 555-0123' }).ok, false);
  assert.equal(readBackRow({ label: 'Salary', type: 'text', value: '1000000' }, { type: 'text', value: '10000.00' }).ok, false);
  assert.equal(readBackRow({ label: 'Salary', type: 'text', value: '1000000' }, { type: 'text', value: '(100) 0000' }).ok, false);
});
