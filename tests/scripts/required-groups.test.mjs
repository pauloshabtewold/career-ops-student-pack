// Required "check all that apply" questions whose boxes share no name (different names, none, or ARIA boxes): plain text
// right above the boxes, a mark in mid-question, a marked fieldset or group. Each is asked once under its own question, a
// tick on any of its boxes answers it, and boxes the page does not tie to a marked question are named without holding the
// form. Boxes of one name read as they always did. Fake DOM and temp folders only. Fake data only.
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
  ...['h3', 'h4', 'p', 'div', 'strong', 'span'].map((t) => [`plain ${t}`, 'open', `<${t}>${Q}</${t}><div>${diff}</div>`, Q]),
  ['plain h4, wrapped options', 'open', `<h4>${Q}</h4><div>${wrap('mon', 'Monday')}${wrap('tue', 'Tuesday')}</div>`, Q],
  ['plain table cell', 'open', `<table><tr><td>${Q}</td><td>${diff}</td></tr></table>`, Q],
  ['plain text with no element', 'open', `<div>${Q}<br>${diff}</div>`, Q],
  ['plain h4 with a hint under it', 'open', `<h4>${Q}</h4><p>Select all that apply.</p><div>${diff}</div>`, Q],
  ['plain h4, a Required badge', 'open', `<h4>Which days can you work? <span>Required</span></h4><div>${diff}</div>`],
  ['mark mid-question, label', 'open', `<div class="label">Which days can you work? * (select all that apply)</div><div>${diff}</div>`],
  ['mark mid-question, legend', 'open', `<fieldset><legend>Which days can you work? * Select all that apply</legend>${diff}</fieldset>`],
  ['mark mid-question, h4', 'open', `<h4>Which days can you work * (select all that apply)</h4><div>${diff}</div>`],
  ['mark first', 'open', `<fieldset><legend>* Which days can you work?</legend>${diff}</fieldset>`],
  ['different names, legend', 'open', `<fieldset><legend>${Q}</legend>${diff}</fieldset>`, Q],
  ['different names, flat after a field', 'open', `${phone}<h4>${Q}</h4>${diff}`, Q],
  ['different names, role=group aria-required', 'open', `<div role="group" aria-label="Which days can you work?" aria-required="true">${diff}</div>`],
  ['no names, legend', 'open', `<fieldset><legend>${Q}</legend>${none}</fieldset>`, Q],
  ['ARIA boxes, role=group', 'open', `<div role="group" aria-labelledby="q"><p id="q">${Q}</p>${aria}</div>`, Q],
  ['ARIA boxes, aria-required group', 'open', `<div role="group" aria-label="Which days can you work?" aria-required="true">${aria}</div>`],
  ['ARIA boxes, plain h4', 'open', `<h4>${Q}</h4><div>${aria}</div>`, Q],
  ['a Select all box first', 'open', `<h4>${Q}</h4>${bx('all', 'all', 'Select all')}<div>${diff}</div>`, Q],
  ['required label of another field, then p', 'open', `<div>${phone}</div><div><p>${Q}</p>${diff}</div>`, Q],
  ['list items, different names, hint', 'open', `<p>${Q}</p><p>Pick any that suit you.</p><ul><li>${bx('d0', 'x1', 'Monday')}</li><li>${bx('d1', 'x2', 'Tuesday')}</li></ul>`, Q],
  ['different names, then a news box', 'open', `<h4>${Q}</h4>${diff}${bx('n0', 'news', 'Send me job news')}`, Q],
  ['plain heading, unmarked legend hint', 'open', `<h4>${Q}</h4><fieldset><legend>Select all that apply</legend>${diff}</fieldset>`, Q],
  ['two marked questions in a row', 'open', `<h4>Which shifts? *</h4>${bx('s0', 's0', 'Early', ' checked')}${bx('s1', 's1', 'Late')}<h4>${Q}</h4>${diff}`, Q],
  // Boxes of one name: the label or legend near them, or a required container, as before.
  ['one name, aria-required container', 'open', `${phone}<h4>Which days can you work?</h4><div aria-required="true">${days}</div>`],
  ['one name, a marked legend', 'open', `<fieldset><legend>${Q}</legend>${days}</fieldset>`, Q],
  ['one name, after a required rich text editor', 'open', `<div class="label">Cover letter *</div><div contenteditable="true">x</div><h4>Hobbies</h4><div>${days}</div>`],
  ...['h3', 'h4', 'p', 'strong'].map((t) => [`one name, plain ${t}`, 'pass', `<${t}>${Q}</${t}><div>${days}</div>`]),
  ['one name, plain h4, wrapped options', 'pass', `<h4>${Q}</h4><div>${daysW}</div>`],
  ['one name, a mark in mid-question', 'pass', `<h4>Which days can you work * (select all that apply)</h4><div>${days}</div>`],
  ['one name, a Select all box first', 'pass', `<h4>${Q}</h4>${bx('all', 'all', 'Select all')}<div>${daysW}</div>`],
  ['one name, a drawn ARIA box before each box', 'pass', `<div class="label">${Q}</div>${['Monday', 'Tuesday'].map((t, i) => `<div><button type="button" role="checkbox" aria-checked="false" id="b${i}"></button><input type="checkbox" id="d${i}" name="days" aria-hidden="true" tabindex="-1"><label for="b${i}">${t}</label></div>`).join('')}`],
  // Not tied to a marked question, or not marked: named, never held.
  ['a text box between', 'pass', `<label>${Q}</label><input type="text" name="x1" placeholder="Other"><div>${diff}</div>`],
  ['a filter box between', 'pass', `<h4>${Q}</h4><input type="text" name="x1" placeholder="Search"><div>${diff}</div>`],
  ['the question\'s label is the first box\'s', 'pass', `<label for="d0">Which days can you work?</label><input type="checkbox" id="d0" name="mon"><span>Monday</span><input type="checkbox" id="d1" name="tue"><span>Tuesday</span>`],
  ['a star-first heading that asks nothing', 'pass', `<h4>* Days available</h4><div>${diff}</div>`],
  ['a title-case heading ending Required', 'pass', `<h4>Accommodations Required</h4><div>${diff}</div>`],
  ['optional group named by aria-label after a marked text', 'pass', `<p>Availability *</p><div role="group" aria-label="Hobbies">${diff}</div>`],
  ['optional list, item texts beside the boxes', 'pass', `${phone}<p>Hobbies</p><ul><li><input type="checkbox" id="d0" name="h"><span>Chess</span></li><li><input type="checkbox" id="d1" name="h"><span>Rowing</span></li></ul>`],
  ['optional, question says (optional) after a mark', 'pass', `<h4>Which days suit you? * (optional)</h4>${diff}`],
  ['switches after a marked heading', 'pass', `<h4>Alerts *</h4><div role="switch" aria-checked="false" id="d0">Mail</div><div role="switch" aria-checked="false" id="d1">Text</div>`],
  ['optional h4, different names', 'pass', `${phone}<h4>Hobbies</h4>${diff}`],
  ['optional, ARIA', 'pass', `${phone}<h4>Hobbies</h4>${aria}`],
  ['optional legend', 'pass', `<fieldset><legend>Hobbies</legend>${diff}</fieldset>`],
  ['optional after a marks note', 'pass', `<p>Fields marked * are required</p><div>${diff}</div>`],
  ['optional after "* Required"', 'pass', `<p>* Required</p><div>${diff}</div>`],
  ...['Please complete everything marked *', 'Denotes required field *', 'Mandatory information *', 'Required information is marked with *', 'These must be filled in: *', 'By applying you accept our notice. *'].map((note) => [`optional after the note "${note}"`, 'pass', `<p>${note}</p><div>${diff}</div>`]),
  ['optional with a footnote mark', 'pass', `<h4>Which languages do you know? (* indicates preferred)</h4><div>${diff}</div>`],
  ['optional, C* in the question', 'pass', `<h4>Have you used C* algebras or Python?</h4><div>${diff}</div>`],
  ['optional after a required group', 'pass', `<h4>${Q}</h4><div>${bx('a0', 'a', 'Mon', ' checked')}${bx('a1', 'a', 'Tue')}</div><h4>Hobbies</h4><div>${days}</div>`],
  ['optional after a required group, different names', 'pass', `<h4>${Q}</h4><div>${bx('a0', 'a0', 'Mon', ' checked')}${bx('a1', 'a1', 'Tue')}</div><h4>Hobbies</h4><div>${diff}</div>`],
  ['optional after a required select with a label after it', 'pass', `<div><select name="s"><option value="1" selected>A</option></select><span>Office *</span></div><div>${diff}</div>`],
  ['two unrelated single boxes', 'pass', `${phone}${bx('d0', 'news', 'Send me news')}${bx('d1', 'sms', 'Text me')}`],
  ...[['a canvas', '<canvas></canvas>'], ['a frame', '<iframe title="Check"></iframe>'], ['an image', '<img alt="">'], ['an empty picker', '<div tabindex="0"></div>']].map(([what, part]) => [`${what} after the mark`, 'pass', `<p>Signature *</p>${part}${bx('d0', 'sms', 'I agree to receive text messages')}${bx('d1', 'news', 'Subscribe to the newsletter')}`]),
  ['the optional question\'s own label after a canvas', 'pass', `<p>Signature *</p><canvas></canvas><label for="d0">Hobbies (optional)</label><input type="checkbox" id="d0" name="h_0"><span>Chess</span><input type="checkbox" id="d1" name="h_1"><span>Go</span>`],
];

const fieldsOf = (html) => JSON.parse(JSON.stringify(runRead(PAGE_READ_FORM_SCRIPT, `<html><body><form id="f">${html}<button type="submit">Submit application</button></form></body></html>`))).fields;
const check = (fields) => gate.compareRead({ fields: [] }, { fields });
const tickTuesday = (fields) => fields.map((f) => (f.id === 'd1' || (f.id === '' && f.label === 'Tuesday') ? { ...f, checked: true } : f));
const emptyPlan = (dir) => ({ ...PLAN(dir), fields: [], uploads: [], unknown: [], session: undefined });

for (const [name, want, html, question] of SHAPES) {
  test(`required groups, ${want === 'open' ? 'asked' : 'named only'}: ${name}`, () => {
    const fields = fieldsOf(html);
    const { empty, optional } = check(fields);
    assert.equal(empty.length, want === 'open' ? 1 : 0, JSON.stringify(empty));
    if (want !== 'open') {
      assert.ok(optional.length > 0, 'the boxes are named');
      return;
    }
    if (question) assert.equal(empty[0], question);
    assert.ok(!/Phone/.test(empty[0]), 'never under another field');
    assert.deepEqual(check(tickTuesday(fields)).empty, [], 'one ticked box answers it');
  });
}

// A tick on any box of the run answers the question, whatever the box says: the student's own answer never has to wait for
// another box.
const tickOne = (html, id) => check(fieldsOf(html).map((f) => (f.id === id ? { ...f, checked: true } : f)));
test('required groups: a tick on any box right after the question answers it, a consent or news box too', () => {
  const after = (q, texts) => `<h4>${q}</h4>${texts.map((t, i) => bx(`o${i}`, `o_${i}`, t)).join('')}`;
  const workday = `<div><fieldset><legend><span>Which areas interest you?</span><abbr>*</abbr></legend>${['Data privacy', 'Machine learning', 'Security'].map((t, i) => bx(`o${i}`, '', t)).join('')}</fieldset></div>`;
  for (const [html, q] of [
    [`<h4>${Q}</h4>${diff}${bx('o0', 'news', 'Send me job news')}`, Q],
    [workday, 'Which areas interest you?*'],
    [after('How should we contact you? *', ['Text me', 'Phone call', 'Video call']), 'How should we contact you? *'],
    [after('Terms *', ['I agree to the terms', 'Open to relocation', 'Open to remote work']), 'Terms *'],
    [after('Privacy notice *', ['I have read the privacy notice', 'Open to relocation']), 'Privacy notice *'],
  ]) {
    assert.deepEqual(check(fieldsOf(html)).empty, [q]);
    assert.deepEqual(tickOne(html, 'o0').empty, [], html);
  }
});

test('required groups: a required box of one name keeps its own block when another box of that name is ticked', () => {
  for (const html of [
    '<div><label for="t">Are you at least 18? *</label><div><input type="checkbox" id="t" name="consent"><span>Yes</span></div></div><div><label for="n">Open to relocation?</label><div><input type="checkbox" id="n" name="consent"><span>Yes</span></div></div>',
    '<label for="t">Certification *</label><input type="checkbox" id="t" name="ack[]"><span>I certify that my answers are true</span><br><label for="n">Text messages</label><input type="checkbox" id="n" name="ack[]"><span>Text me about jobs</span>',
    '<label for="t">Terms *</label><input type="checkbox" id="t" name="opt"><span>I agree</span><label for="n">Newsletter</label><input type="checkbox" id="n" name="opt"><span>Yes</span>',
  ]) {
    const { empty } = tickOne(html, 'n');
    assert.equal(empty.length, 1, html);
    assert.match(empty[0], /\*$/);
  }
});

test('required groups: a tied group ends with its container, so boxes after it are named and hold nothing', () => {
  const two = bx('p0', 'p_0', 'Open to relocation') + bx('p1', 'p_1', 'Open to remote work');
  for (const html of [
    `<h4>Days *</h4><div role="group" aria-required="true">${diff}</div>${two}`,
    `<h4>Days *</h4><div role="group" aria-required="true">${diff}</div>${bx('p0', 'p_0', 'Open to relocation')}`,
    `<h4>Days *</h4><fieldset aria-required="true"><legend>Select all that apply</legend>${diff}</fieldset>${two}`,
  ]) {
    assert.deepEqual(check(fieldsOf(html)).empty, ['Days *'], html);
    const { empty, optional } = tickOne(html, 'd0');
    assert.deepEqual(empty, [], html);
    assert.ok(optional.includes('Open to relocation'), JSON.stringify(optional));
  }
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

// Where the page does not tie boxes to a question, nothing blocks and every box is named as left blank; a group that
// blocks has its own question. Each row: the page, the questions asked, the fields named as left blank.
const grp = (p, texts, name) => texts.map((t, i) => `<div>${bx(`${p}${i}`, name ?? `${p}_${i}`, t)}</div>`).join('');
const legend = (q, html) => `<fieldset><legend>${q}</legend>${html}</fieldset>`;
const DAYS = ['Mon', 'Tue'];
const HOBBY = ['Chess', 'Go'];
const OPEN_TO = ['Open to relocation', 'Open to remote work'];
const open2 = grp('p', OPEN_TO);
const DAYS_Q = 'Select the days you can work *';
const TIES = [
  ['a date button between', `<div><label>Start date *</label><button type="button">Pick a date</button></div>${open2}`, [], OPEN_TO],
  ['a date button inside the marked text', `<p>When can you start? * <button type="button">Pick a date</button></p>${open2}`, [], OPEN_TO],
  ['a date button named only for screen readers', `<label>Start date *</label><button type="button" aria-label="Choose date"></button>${open2}`, [], OPEN_TO],
  ['a "Select..." box between', `<div><p>Country *</p><div class="dropdown">Select...</div></div>${open2}`, [], OPEN_TO],
  ['a "Select one" box between', `<p>Country *</p><div>Select one</div>${open2}`, [], OPEN_TO],
  ['a file link between', `<p>Transcript *</p><a href="#">Select a file</a>${open2}`, [], OPEN_TO],
  ['a dropzone sentence between', `<div><p>Resume *</p><div>Drag and drop your file here.</div></div>${open2}`, [], OPEN_TO],
  ['a location picker between', `<label>Location *</label><div tabindex="0">Select location</div>${open2}`, [], OPEN_TO],
  ['a tags box between', `<p>Skills *</p><div>Choose up to 5 skills</div>${open2}`, [], OPEN_TO],
  ['a section heading and a sentence', `<h3>Additional information *</h3><p>Tell us more.</p>${open2}`, [], OPEN_TO],
  ['a check message after a field', `<label>Phone *</label><input type="text" id="ph" value="555-0100"><p>This field is required *</p>${open2}`, [], OPEN_TO],
  ['the text under a field', `<div><input type="text" id="ph" value="555-0100"><span>Phone *</span></div>${open2}`, [], OPEN_TO],
  ['a star with no words', `<h4>Extras</h4><p>*</p>${open2}`, [], OPEN_TO],
  ['a named group after a marked text', `<p>Availability *</p><div role="group" aria-label="Hobbies">${grp('h', HOBBY)}</div>`, [], HOBBY],
  // Boxes of one name keep the marked label before them, whatever button stands between: the check holds one form too
  // many here (the boxes after a date button) before it lets a required question pass.
  ['boxes of one name after a date button', `<div><label>Start date *</label><button type="button">Pick a date</button></div>${grp('p', OPEN_TO, 'p')}`, ['Start date *'], []],
  ['boxes of one name after a sentence', `<h4>Resume *</h4><p>Drag and drop your file here.</p>${grp('p', OPEN_TO, 'p')}`, [], OPEN_TO],
  ['hidden boxes under a shown question', `<h4>Days *</h4><div style="display:none">${grp('d', DAYS, 'd')}</div>`, [], DAYS],
  ['hidden boxes with different names', `<h4>Days *</h4><div style="display:none">${grp('d', DAYS)}</div>`, [], DAYS],
  ['hidden boxes with a legend', `<div style="display:none">${legend('Days *', grp('d', DAYS, 'd'))}</div>`, ['Days *'], []],
  ['hidden boxes of one name under a marked label', `<label>Days *</label><div style="display:none">${grp('d', DAYS, 'd')}</div>`, ['Days *'], []],
  ['boxes of one name after a help button', `<label>Days *</label><button type="button">Help</button>${grp('d', DAYS, 'd')}`, ['Days *'], []],
  ['boxes of one name after an info icon', `<div class="label">Days *</div><button type="button" aria-label="More information"></button>${grp('d', DAYS, 'd')}`, ['Days *'], []],
  ['boxes of one name after a link', `<label>Days *</label><a href="#">Learn more</a>${grp('d', DAYS, 'd')}`, ['Days *'], []],
  ['boxes of one name after a label and a sentence', `<label>Days *</label><p>We are open all week.</p>${grp('d', DAYS, 'd')}`, ['Days *'], []],
  ['boxes of one name, optional and marked at the end', legend('Days optional *', grp('d', DAYS, 'd')), ['Days optional *'], []],
  ['a section heading above, one name', `<h3>Personal details</h3><h4>${DAYS_Q}</h4>${grp('d', DAYS, 'd')}`, [], DAYS],
  ['a section heading above, different names', `<h3>Personal details</h3><h4>${DAYS_Q}</h4>${grp('d', DAYS)}`, [DAYS_Q], []],
  ['a section heading above a legend', `<h3>Personal details</h3>${legend(DAYS_Q, grp('d', DAYS))}`, [DAYS_Q], []],
  ['a race question under a section heading', `<h3>Work preferences</h3><h4>Select your race or ethnicity *</h4>${grp('r', ['Group A', 'Group B'])}`, ['Select your race or ethnicity *'], []],
  ['a visa question under a section heading', `<h3>Work preferences</h3><h4>Check each visa status you hold *</h4>${grp('v', ['F-1', 'H-1B'])}`, ['Check each visa status you hold *'], []],
  ['after an optional group', `<h4>Hobbies</h4>${grp('h', HOBBY)}<h4>${DAYS_Q}</h4>${grp('d', DAYS)}`, [DAYS_Q], HOBBY],
  ['a check message between', `<h4>Days *</h4><p>This field is required.</p>${grp('d', DAYS)}`, [], DAYS],
  ['an instruction between', `<h4>Days *</h4><p>Pick up to 3</p>${grp('d', DAYS)}`, ['Days *'], []],
  ['a sentence inside a legend\'s own set', legend('Days *', `<p>We are open all week.</p>${grp('d', DAYS)}`), ['Days *'], []],
  ['a section legend over two questions', legend('Availability *', `<h4>Days</h4>${grp('d', DAYS)}<h4>Shifts</h4>${grp('h', ['Early', 'Late'])}`), [], ['Mon', 'Tue', 'Early', 'Late']],
  ['labels hidden boxes are drawn by', `<h4>Days *</h4><div style="display:none"><input type="checkbox" id="d0" name="d"><input type="checkbox" id="d1" name="d"></div><label for="d0">Mon</label><label for="d1">Tue</label>`, [], DAYS],
];
for (const [name, html, asked, named] of TIES) {
  test(`required groups, what ties boxes to a question: ${name}`, () => {
    const { empty, optional } = check(fieldsOf(html).filter((f) => f.type === 'checkbox'));
    assert.deepEqual([empty, optional], [asked, named]);
  });
}

// A required question, then other boxes: a tick in those may end the block, but the question's own boxes stay named.
const AFTER = [
  ['optional legend "Select your hobbies"', legend('Days *', grp('d', DAYS, '')) + legend('Select your hobbies', grp('h', HOBBY, '')), ['Days *'], ['Go']],
  ['optional heading "Select any hobbies"', `<h4>Days *</h4>${grp('d', DAYS)}<h4>Select any hobbies</h4>${grp('h', HOBBY)}`, ['Days *'], ['Go']],
  ['optional sentence "Tell us your hobbies."', `<h4>Days *</h4>${grp('d', DAYS)}<p>Tell us your hobbies.</p>${grp('h', HOBBY)}`, ['Days *'], ['Go']],
  ['a second required question', `<h4>Days *</h4>${grp('d', DAYS)}<h4>Select your shifts *</h4>${grp('h', HOBBY)}`, ['Days *'], ['Go']],
  ['a second group with only an instruction', `<h4>Days *</h4>${grp('d', DAYS)}<p>Select all that apply</p>${grp('h', HOBBY)}`, ['Days *'], ['Go']],
  ['consent boxes', `<h4>Days *</h4>${grp('d', DAYS)}${grp('h', ['Text me about jobs', 'Send me the newsletter'])}`, [], ['Mon', 'Tue', 'Send me the newsletter']],
  ['optional boxes with no heading', `<h4>Days *</h4>${grp('d', DAYS)}<hr>${grp('h', OPEN_TO)}`, [], ['Mon', 'Tue', 'Open to remote work']],
];
for (const [name, html, asked, named] of AFTER) {
  test(`required groups, a tick in the boxes after the question: ${name}`, () => {
    const fields = fieldsOf(html);
    assert.ok(check(fields).empty.includes('Days *'));
    const { empty, optional } = check(fields.map((f) => (f.id === 'h0' ? { ...f, checked: true } : f)));
    assert.deepEqual([empty, optional], [asked, named]);
  });
}

test('required groups: the boxes left in a ticked protected question are never named, only the question', () => {
  const fields = fieldsOf(`<h4>Race/Ethnicity *</h4>${grp('r', ['Group A', 'Group B'])}`).map((f, i) => ({ ...f, checked: i === 0 }));
  const { optional } = check(fields);
  assert.deepEqual(optional, ['Race/Ethnicity * (other boxes)']);
});

test('required groups: a long form with many differently named boxes is read in time', () => {
  const text = Array.from({ length: 250 }, (_, i) => `<div><label for="t${i}">Question ${i} *</label><input type="text" id="t${i}" name="t${i}" value="x"></div>`).join('');
  const started = performance.now();
  fieldsOf(`${text}<h4>Skills *</h4>${grp('k', Array.from({ length: 40 }, (_, i) => `Skill ${i}`))}`);
  // Far over the usual time, so a slow machine passes and a search per pair of boxes does not.
  assert.ok(performance.now() - started < 2500, `${Math.round(performance.now() - started)} ms`);
});
