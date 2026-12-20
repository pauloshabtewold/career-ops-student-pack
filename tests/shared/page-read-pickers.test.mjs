// The in-page form read on picker fixtures, run in a fake DOM (tests/helpers/fake-dom.mjs, no browser): an input
// combobox that keeps the picked option in its own value reads that value, typed text that is none of the shown options
// reads as no answer, a react-select combobox still reads its chosen-value node, and a standalone ARIA listbox is read
// as a field with its aria-selected option (or the hidden input it names). apply-gate compareRead then finds the filled
// pickers equal to the plan and still flags an empty one. Synthetic fixtures only.
//
// Run:  node --test tests/shared/page-read-pickers.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compareRead, kept } from '../../scripts/apply-gate.mjs';
import { PAGE_READ_FORM_SCRIPT } from '../../lib/shared/page-read-form.mjs';
import { runRead } from '../helpers/fake-dom.mjs';

const fixture = (name) => readFileSync(new URL(`../fixtures/page-read/${name}`, import.meta.url), 'utf8');
// Through JSON, as a session hands the read over (and out of the vm realm, so deepEqual compares plain arrays).
const read = (name) => JSON.parse(JSON.stringify(runRead(PAGE_READ_FORM_SCRIPT, fixture(name))));
const byLabel = (r, label) => r.fields.find((f) => f.label === label);

test('page read, input combobox: the chosen option in its own value is read; empty and typed-not-chosen read as no answer', () => {
  const r = read('pickers-input-combobox.html');
  const office = byLabel(r, 'Which office would you prefer? *');
  assert.equal(office.type, 'combobox');
  assert.equal(office.value, 'Austin office');
  assert.deepEqual(office.options, ['Remote', 'Austin office', 'Seattle office']);
  assert.equal(byLabel(r, 'Which team? *').value, '');
  assert.equal(byLabel(r, 'Preferred city? *').value, '', 'typed text that is none of the shown options is not an answer');
  assert.equal(byLabel(r, 'Location *').value, 'Testville, Region', 'menu closed after a pick: the value is taken as it is');
});

test('page read, react-select combobox: the chosen-value node still decides, unchanged', () => {
  const r = read('pickers-react-select.html');
  assert.equal(byLabel(r, 'Which office would you prefer? *').value, 'Remote');
  assert.equal(byLabel(r, 'Which team? *').value, '');
});

test('page read, standalone listbox: read as a field with its label, options and selected option; a combobox menu is not', () => {
  const r = read('pickers-listbox.html');
  const term = byLabel(r, 'Which term would you join? *');
  assert.ok(term, JSON.stringify(r.fields.map((f) => f.label)));
  assert.equal(term.type, 'listbox');
  assert.equal(term.value, 'Summer');
  assert.equal(term.required, true);
  assert.deepEqual(term.options, ['Summer', 'Fall']);
  assert.equal(byLabel(r, 'Which shift? *').value, '', 'nothing selected');
  assert.equal(byLabel(r, 'Start month *').value, 'July', 'the hidden input it names holds one of its options');
  assert.equal(byLabel(r, 'Offices'), undefined, "a combobox's own menu is no field");
  assert.equal(byLabel(r, 'Which office would you prefer? *').value, 'Remote');
});

test('page read, menus: text in an open typeahead counts only when its option is selected, and no control\'s menu is a field', () => {
  const r = read('pickers-menus.html');
  assert.deepEqual(r.fields.map((f) => [f.label, f.type, f.value]), [
    ['Sponsor *', 'combobox', ''],
    ['Loading city *', 'combobox', ''],
    ['Keep two ids *', 'combobox', 'Alpha'],
    ['Keep closed menu *', 'combobox', 'Testville, Region'],
    ['Keep named menu *', 'combobox', 'Gamma'],
    ['Keep team *', 'select', 'Platform'],
    ['Keep region *', 'listbox', 'South'],
    ['Passport number *', 'listbox', ''],
  ]);
  const passport = byLabel(r, 'Passport number *');
  assert.deepEqual([passport.text, passport.secret, passport.present, passport.options], ['', true, true, []]);
});

test('page read, menus: an open popup that its button does not name is not a field', () => {
  const html = (expanded) => `<form><button type="button" id="b" aria-haspopup="listbox" aria-expanded="${expanded}" aria-label="Team *">Select one</button><ul role="listbox" aria-label="Choices"><li role="option">Platform</li></ul></form>`;
  const labels = (h) => JSON.parse(JSON.stringify(runRead(PAGE_READ_FORM_SCRIPT, h))).fields.map((f) => f.type);
  assert.deepEqual(labels(html('true')), ['select']);
  assert.deepEqual(labels(html('false')), ['select', 'listbox']);
});

test('page read, menus: a listbox sharing only a section title with a control, or labelled for a control the read skips, stays a field', () => {
  const read1 = (h) => JSON.parse(JSON.stringify(runRead(PAGE_READ_FORM_SCRIPT, `<form>${h}</form>`))).fields.map((f) => [f.label, f.type]);
  const options = '<li role="option">Day</li><li role="option">Night</li>';
  assert.deepEqual(read1(`<p id="sec">Work</p><p id="q1">Shift *</p><p id="q2">Hours *</p><input id="h" aria-labelledby="sec q2"><ul role="listbox" aria-labelledby="sec q1">${options}</ul>`),
    [['Work Hours *', 'text'], ['Work Shift *', 'listbox']]);
  assert.deepEqual(read1(`<label id="sl" for="mirror">Shift *</label><input id="mirror" disabled value=""><ul role="listbox" aria-labelledby="sl">${options}</ul>`), [['Shift *', 'listbox']]);
});

test('page read, long lists: an answer past the 200 listed options is still read', () => {
  const items = Array.from({ length: 250 }, (_, i) => `<li role="option">Country ${i}</li>`).join('');
  const html = `<form><label for="c">Country *</label><input role="combobox" aria-expanded="false" aria-controls="cl" id="c" value="Country 233"><ul role="listbox" id="cl">${items}</ul>
    <p id="rl">Region *</p><ul role="listbox" id="r" aria-labelledby="rl" data-input="rv">${items}</ul><input type="hidden" id="rv" value="Country 240"></form>`;
  const r = JSON.parse(JSON.stringify(runRead(PAGE_READ_FORM_SCRIPT, html)));
  assert.deepEqual(r.fields.map((f) => [f.value, f.options.length]), [['Country 233', 200], ['Country 240', 200]]);
});

test('apply-gate compareRead: a filled office and term read back equal to the plan; an empty picker is still flagged', () => {
  const combo = read('pickers-input-combobox.html');
  const list = read('pickers-listbox.html');
  const page = { fields: [...combo.fields.filter((f) => f.label !== 'Which office would you prefer? *'), ...list.fields] };
  // The office answer is the combobox fixture's (Austin office); the listbox fixture's own office is left out of the read.
  page.fields.push(byLabel(combo, 'Which office would you prefer? *'));
  page.fields = page.fields.filter((f) => !(f.label === 'Which office would you prefer? *' && f.value === 'Remote'));
  const plan = { fields: [
    { label: 'Which office would you prefer? *', selector: '#office', kind: 'combobox', value: 'Austin office', options: ['Remote', 'Austin office', 'Seattle office'] },
    { label: 'Which term would you join? *', kind: 'listbox', value: 'Summer', options: ['Summer', 'Fall'] },
    { label: 'Which team? *', selector: '#team', kind: 'combobox', value: 'Platform', options: ['Platform', 'Tools'] },
  ] };
  const res = compareRead(plan, page);
  const status = Object.fromEntries(res.rows.map((r) => [r.label, r.status]));
  assert.equal(status['Which office would you prefer? *'], 'ok');
  assert.equal(status['Which term would you join? *'], 'ok');
  assert.equal(status['Which team? *'], 'MISMATCH', 'a planned picker left empty');
  assert.ok(res.empty.includes('Which shift? *'), 'an unplanned required listbox left empty');
  assert.ok(res.empty.includes('Preferred city? *'), 'typed-not-chosen counts as empty');
  assert.equal(res.ok, false);
});

test('apply-gate kept: a listbox is a picker, so a saved authorization keeps only the option it plainly says', () => {
  const label = 'Are you legally authorized to work in the US?';
  const planned = (value) => ({ label, key: 'work_authorization', kind: 'listbox', value });
  const page = (text) => ({ label, type: 'listbox', text, value: text });
  assert.equal(kept(planned('US citizen'), page('Yes')), true);
  assert.equal(kept(planned('No sponsorship needed'), page('No')), false);
  assert.equal(kept(planned('Authorized only with CPT'), page('Yes')), false);
  assert.equal(kept(planned('US citizen'), page('')), false, 'nothing selected');
  assert.equal(kept({ label: 'Which shift?', kind: 'listbox', value: 'day' }, { label: 'Which shift?', type: 'listbox', text: 'Day', value: 'Day' }), true, 'letter case, as in a select');
  assert.equal(kept({ label: 'Which shift?', kind: 'listbox', value: 'Day' }, { label: 'Which shift?', type: 'listbox', text: 'Day, Night', value: 'Day, Night' }), false, 'a second option is also selected');
});
