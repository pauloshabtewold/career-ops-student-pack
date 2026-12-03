// scripts/chrome.mjs read-back of the filled form (phase 3): every filled field and upload is read back from the page
// before approval; a dropdown must show the chosen option, a text box the whole text and an upload the package file. A
// fake CDP client answers the read script; no browser runs. Fake data only.
//
// Run:  node --test tests/scripts/chrome-readback.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readBack, readBackRow } from '../../scripts/chrome.mjs';

const PAGE = {
  '#first_name': { type: 'text', value: 'Jordan', text: null, checked: false, files: [] },
  '#source': { type: 'select', value: 'board', text: 'Job board (LinkedIn, Indeed)', checked: false, files: [] },
  '#why': { type: 'textarea', value: 'Globex builds route planning', text: null, checked: false, files: [] },
  '#resume': { type: 'file', value: '', text: null, checked: false, files: ['Jordan-Testwell-Resume.pdf'] },
};
const client = { send: async (_m, { expression }) => ({ result: { value: PAGE[/querySelector\("([^"]+)"\)/.exec(expression)?.[1]] ?? null } }) };

test('P3-RB1 readBackRow: option chosen, text kept or cut short, file attached, field missing', () => {
  assert.equal(readBackRow({ label: 'Source', value: 'Job board (LinkedIn, Indeed)' }, PAGE['#source']).ok, true);
  assert.equal(readBackRow({ label: 'Source', value: 'Referral' }, PAGE['#source']).ok, false);
  const cut = readBackRow({ label: 'Why us', value: 'Globex builds route planning software used by delivery fleets' }, PAGE['#why']);
  assert.deepEqual([cut.ok, cut.note], [false, 'text cut short by the page']);
  assert.equal(readBackRow({ label: 'Resume', upload: true, path: '/x/packages/2026-12-03-a/Jordan-Testwell-Resume.pdf' }, PAGE['#resume']).ok, true);
  assert.equal(readBackRow({ label: 'Phone', value: '555-0100' }, null).note, 'field not found after the fill');
});

test('P3-RB2 readBack reads every filled field and upload; one mismatch makes the whole read-back fail', async () => {
  const good = await readBack(client, 's1', [{ label: 'First name', selector: '#first_name', value: 'Jordan' }, { label: 'Source', selector: '#source', value: 'Job board (LinkedIn, Indeed)' }], [{ selector: '#resume', path: '/p/Jordan-Testwell-Resume.pdf' }]);
  assert.equal(good.ok, true);
  assert.equal(good.rows.length, 3);
  assert.ok(good.rows.every((r) => !('value' in r)), 'rows carry no values, only labels and notes');
  const bad = await readBack(client, 's1', [{ label: 'Why us', selector: '#why', value: 'Globex builds route planning software' }], []);
  assert.equal(bad.ok, false);
});
