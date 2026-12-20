// Required "check all that apply" questions the page shows in other ways than a legend or label ending in "*": plain text,
// a mark in mid-question, boxes with different names or none, ARIA boxes, a box or text field between the question and its
// options. Each is asked once under its own question, one tick answers it, an optional group is never asked, and a group
// the page marks in no clear way is named without holding the form. Fake DOM and temp folders only. Fake data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as gate from '../../scripts/apply-gate.mjs';
import { PAGE_READ_FORM_SCRIPT, openRequiredGroups } from '../../lib/shared/page-read-form.mjs';
import { leftoversOf } from '../../scripts/session-fill.mjs';
import { runRead } from '../helpers/fake-dom.mjs';
import { BATCH, PLAN, URL, sessionRoot } from '../helpers/session-fill-fixture.mjs';

const bx = (id, name, text, extra = '') => `<input type="checkbox" id="${id}"${name ? ` name="${name}"` : ''}${extra}><label for="${id}">${text}</label>`;
const wrap = (name, text) => `<label><input type="checkbox" name="${name}" value="${text}"> ${text}</label>`;
const days = bx('d0', 'days', 'Monday') + bx('d1', 'days', 'Tuesday');
const daysW = wrap('days', 'Monday') + wrap('days', 'Tuesday');
const diff = bx('d0', 'day_mon', 'Monday') + bx('d1', 'day_tue', 'Tuesday');
const none = bx('d0', '', 'Monday') + bx('d1', '', 'Tuesday');
const aria = '<div role="checkbox" aria-checked="false" id="d0" tabindex="0">Monday</div><div role="checkbox" aria-checked="false" id="d1" tabindex="0">Tuesday</div>';
const phone = '<label>Phone *</label><input type="text" name="phone" value="555-0100">';
const Q = 'Which days can you work? *';
const SHAPES = [
  ...['h3', 'h4', 'p', 'div', 'strong', 'span'].map((t) => [`plain ${t}`, 'open', `<${t}>${Q}</${t}><div>${days}</div>`, Q]),
  ['plain h4, wrapped options', 'open', `<h4>${Q}</h4><div>${daysW}</div>`, Q],
  ['plain table cell', 'open', `<table><tr><td>${Q}</td><td>${days}</td></tr></table>`, Q],
  ['plain text with no element', 'open', `<div>${Q}<br>${days}</div>`, Q],
  ['plain h4 with a hint under it', 'open', `<h4>${Q}</h4><p>Select all that apply.</p><div>${days}</div>`, Q],
  ['plain h4, a Required badge', 'open', `<h4>Which days can you work? <span>Required</span></h4><div>${days}</div>`],
  ['mark mid-question, label', 'open', `<div class="label">Which days can you work? * (select all that apply)</div><div>${days}</div>`],
  ['mark mid-question, legend', 'open', `<fieldset><legend>Which days can you work? * Select all that apply</legend>${days}</fieldset>`],
  ['mark mid-question, h4', 'open', `<h4>Which days can you work * (select all that apply)</h4><div>${days}</div>`],
  ['mark first', 'open', `<fieldset><legend>* Which days can you work?</legend>${days}</fieldset>`],
  ['different names, legend', 'open', `<fieldset><legend>${Q}</legend>${diff}</fieldset>`, Q],
  ['different names, label', 'open', `<div class="label">${Q}</div><div>${diff}</div>`, Q],
  ['different names, flat after a field', 'open', `${phone}<h4>${Q}</h4>${diff}`, Q],
  ['different names, role=group aria-required', 'open', `<div role="group" aria-label="Which days can you work?" aria-required="true">${diff}</div>`],
  ['no names, legend', 'open', `<fieldset><legend>${Q}</legend>${none}</fieldset>`, Q],
  ['ARIA boxes, role=group', 'open', `<div role="group" aria-labelledby="q"><p id="q">${Q}</p>${aria}</div>`, Q],
  ['ARIA boxes, aria-required group', 'open', `<div role="group" aria-label="Which days can you work?" aria-required="true">${aria}</div>`],
  ['ARIA boxes, plain h4', 'open', `<h4>${Q}</h4><div>${aria}</div>`, Q],
  ['Select all box first, label', 'open', `<label>${Q}</label>${bx('all', 'all', 'Select all')}<div>${days}</div>`, Q],
  ['Select all box first, h4', 'open', `<h4>${Q}</h4>${bx('all', 'all', 'Select all')}<div>${daysW}</div>`, Q],
  ['Other text box between (named Other)', 'open', `<label>${Q}</label><input type="text" name="x1" placeholder="Other"><div>${days}</div>`, Q],
  ['for= label on the first box', 'open', `<label for="d0">${Q}</label><input type="checkbox" id="d0" name="days"><span>Monday</span><input type="checkbox" id="d1" name="days"><span>Tuesday</span>`, Q],
  ['aria-required container, h4', 'open', `${phone}<h4>Which days can you work?</h4><div aria-required="true">${days}</div>`],
  ['required label of another field, then h4', 'open', `${phone}<h4>${Q}</h4><div>${days}</div>`, Q],
  ['required label of another field, then p', 'open', `<div>${phone}</div><div><p>${Q}</p>${days}</div>`, Q],
  ['UNCLEAR: unnamed text box between', 'unclear', `<label>${Q}</label><input type="text" name="x1"><div>${days}</div>`],
  ['list items, different names, hint', 'open', `<p>${Q}</p><p>Pick any that suit you.</p><ul><li>${bx('d0', 'x1', 'Monday')}</li><li>${bx('d1', 'x2', 'Tuesday')}</li></ul>`, Q],
  ['different names, then a news box', 'open', `<h4>${Q}</h4>${diff}${bx('n0', 'news', 'Send me job news')}`, Q],
  ['drawn ARIA box before each named box', 'open', `<div class="label">${Q}</div>${['Monday', 'Tuesday'].map((t, i) => `<div><button type="button" role="checkbox" aria-checked="false" id="b${i}"></button><input type="checkbox" id="d${i}" name="days" aria-hidden="true" tabindex="-1"><label for="b${i}">${t}</label></div>`).join('')}`, Q],
  ['filter box between', 'open', `<h4>${Q}</h4><input type="text" name="x1" placeholder="Search"><div>${days}</div>`, Q],
  ['plain heading, unmarked legend hint', 'open', `<h4>${Q}</h4><fieldset><legend>Select all that apply</legend>${days}</fieldset>`, Q],
  ['two marked questions in a row', 'open', `<h4>Which shifts? *</h4>${bx('s0', 's0', 'Early', ' checked')}${bx('s1', 's1', 'Late')}<h4>${Q}</h4>${diff}`, Q],
  ['UNCLEAR: a star-first heading that asks nothing', 'unclear', `<h4>* Days available</h4><div>${days}</div>`],
  // optional groups
  ['optional group named by aria-label after a marked text', 'pass', `<p>Availability *</p><div role="group" aria-label="Hobbies">${days}</div>`],
  ['optional list, item texts beside the boxes', 'pass', `${phone}<p>Hobbies</p><ul><li><input type="checkbox" id="d0" name="h"><span>Chess</span></li><li><input type="checkbox" id="d1" name="h"><span>Rowing</span></li></ul>`],
  ['optional, question says (optional) after a mark', 'pass', `<h4>Which days suit you? * (optional)</h4>${days}`],
  ['switches after a marked heading', 'pass', `<h4>Alerts *</h4><div role="switch" aria-checked="false" id="d0">Mail</div><div role="switch" aria-checked="false" id="d1">Text</div>`],
  ['optional h4 after a required field', 'pass', `${phone}<h4>Hobbies</h4><div>${days}</div>`],
  ['optional legend', 'pass', `<fieldset><legend>Hobbies</legend>${days}</fieldset>`],
  ['optional h4, different names', 'pass', `${phone}<h4>Hobbies</h4>${diff}`],
  ['optional, ARIA', 'pass', `${phone}<h4>Hobbies</h4>${aria}`],
  ['optional after a marks note', 'pass', `<p>Fields marked * are required</p><div>${days}</div>`],
  ['optional after "* Required"', 'pass', `<p>* Required</p><div>${days}</div>`],
  ['optional with a footnote mark', 'pass', `<h4>Which languages do you know? (* indicates preferred)</h4><div>${days}</div>`],
  ['optional, C* in the question', 'pass', `<h4>Have you used C* algebras or Python?</h4><div>${days}</div>`],
  ['optional after a required rich text editor', 'pass', `<div class="label">Cover letter *</div><div contenteditable="true">x</div><h4>Hobbies</h4><div>${days}</div>`],
  ['optional after a required group', 'pass', `<h4>${Q}</h4><div>${bx('a0', 'a', 'Mon', ' checked')}${bx('a1', 'a', 'Tue')}</div><h4>Hobbies</h4><div>${days}</div>`],
  ['optional after a required group, different names', 'pass', `<h4>${Q}</h4><div>${bx('a0', 'a0', 'Mon', ' checked')}${bx('a1', 'a1', 'Tue')}</div><h4>Hobbies</h4><div>${diff}</div>`],
  ['optional after a required select with a label after it', 'pass', `<div><select name="s"><option value="1" selected>A</option></select><span>Office *</span></div><div>${days}</div>`],
  ['two unrelated single boxes', 'pass', `${phone}${bx('d0', 'news', 'Send me news')}${bx('d1', 'sms', 'Text me')}`],
  ['UNCLEAR: title-case heading ending Required', 'unclear', `<h4>Accommodations Required</h4><div>${days}</div>`],
];

const fieldsOf = (html) => JSON.parse(JSON.stringify(runRead(PAGE_READ_FORM_SCRIPT, `<html><body><form id="f">${html}<button type="submit">Submit application</button></form></body></html>`))).fields;
const check = (fields) => gate.compareRead({ fields: [] }, { fields });
const tickTuesday = (fields) => fields.map((f) => (f.id === 'd1' || (f.id === '' && f.label === 'Tuesday') ? { ...f, checked: true } : f));
const emptyPlan = (dir) => ({ ...PLAN(dir), fields: [], uploads: [], unknown: [], session: undefined });

for (const [name, want, html, question] of SHAPES) {
  test(`required groups, ${want === 'open' ? 'asked' : want === 'pass' ? 'not asked' : 'named only'}: ${name}`, () => {
    const fields = fieldsOf(html);
    const { empty, optional } = check(fields);
    assert.equal(empty.length, want === 'open' ? 1 : 0, JSON.stringify(empty));
    assert.equal(optional.some((o) => o.startsWith('may be required: ')), want === 'unclear', JSON.stringify(optional));
    if (want !== 'open') return;
    if (question) assert.equal(empty[0], question);
    assert.ok(!/Phone/.test(empty[0]), 'never under another field');
    assert.deepEqual(check(tickTuesday(fields)).empty, [], 'one ticked box answers it');
  });
}

test('required groups: a box that answers no option, such as job news, never answers the question before it', () => {
  const fields = fieldsOf(`<h4>${Q}</h4>${diff}${bx('n0', 'news', 'Send me job news')}`);
  assert.deepEqual(check(fields.map((f) => (f.id === 'n0' ? { ...f, checked: true } : f))).empty, [Q]);
});

test('required groups: import-read, leftovers, answer and record hold a group whose boxes share no name until one is ticked', async () => {
  for (const html of [`<h4>${Q}</h4>${diff}`, `<h4>${Q}</h4>${aria}`]) {
    const r = sessionRoot({ plan: emptyPlan });
    try {
      const file = join(r.root, 'read.json');
      const save = (fields) => writeFileSync(file, JSON.stringify({ url: URL, form: '#f', submit: '#go', submitText: 'Submit application', fields }));
      const record = () => gate.main(['record', '--batch-id', BATCH, '--item', '1', '--read', file, '--root', r.root], { env: {}, say: () => {} });
      const fields = fieldsOf(html);
      save(fields);
      assert.equal(await r.run(['import-read', '--read', file, '--batch-id', BATCH, '--item', '1']), 0, r.lines.join('\n'));
      assert.deepEqual(leftoversOf(r.read()).rows.map((x) => [x.label, x.options]), [[Q, ['Monday', 'Tuesday']]]);
      assert.equal(await record(), gate.EXIT.needsUser);
      assert.equal(await r.run(['answer', '--batch-id', BATCH, '--item', '1', '--field', '#d1', '--value', 'Yes', '--source', 'user']), 0, r.lines.join('\n'));
      assert.deepEqual(leftoversOf(r.read()).rows, []);
      save(tickTuesday(fields));
      assert.equal(await record(), 0);
    } finally {
      r.cleanup();
    }
  }
});

test('required groups: the page text is cut and cleaned, and a name attribute gives a group no question', () => {
  const fields = [0, 1].map((i) => ({ selector: `#r${i}`, name: 'relocate', label: `A\u001b[31m${i}\u202e`, type: 'checkbox', group: `Days?\u0007${'x'.repeat(400)}`, groupRequired: true }));
  const [open] = openRequiredGroups(fields);
  assert.ok(open.label.length <= 200 && !/[\p{Cc}\p{Cf}]/u.test(open.label + open.options.join('')), JSON.stringify(open));
  const unnamed = fieldsOf(`<div aria-required="true">${bx('d0', 'relocate', 'Monday')}${bx('d1', 'relocate', 'Tuesday')}</div>`);
  assert.deepEqual(check(unnamed).empty, ['one or more of: Monday, Tuesday']);
});

test('required groups: the options of a protected question found as plain text stay hidden', () => {
  const fields = fieldsOf('<h4>Race/Ethnicity (select all that apply) *</h4><div><input type="checkbox" id="r0" name="a" checked><label for="r0">Group A</label><input type="checkbox" id="r1" name="b"><label for="r1">Group B</label></div>');
  const { rows } = check(fields);
  assert.deepEqual(rows.map((r) => [r.label, r.page]), [['Race/Ethnicity (select all that apply) *', '(hidden)']]);
});
