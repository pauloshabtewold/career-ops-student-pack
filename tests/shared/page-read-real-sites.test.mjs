// The form read and the code fill on shapes live job boards use, run in a fake DOM (tests/helpers/fake-dom.mjs, no
// browser): a question marked required only by a class on its title label (the "*" drawn by CSS) or by a marker element
// reads as required, while a section legend, an explanatory note, an error placeholder or a "not-required" token marks
// nothing; the code picker opens a react-select style combobox the way it listens (focus, mousedown, ArrowDown to the
// combobox only), clicks only an equal option and counts the pick only when it reads back, and cleans up without any key
// event; a file slot the page swapped for a file-name chip reads as holding that file, credited only to its own slot; an
// empty file slot reads no other slot's title or file name, and a file input labelled only "Attach" takes its own slot's
// title; a radio group keeps one identity whether or not an option is checked. Synthetic fixtures only.
//
// Run:  node --test tests/shared/page-read-real-sites.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import * as gateMod from '../../scripts/apply-gate.mjs';
import { EXIT, compareRead, main as gateMain } from '../../scripts/apply-gate.mjs';
import { assembleParts } from '../../lib/shared/page-capture.mjs';
import { PAGE_READ_FORM_SCRIPT, formReadFromPage, pageFillScript } from '../../lib/shared/page-read-form.mjs';
import { Node, parse, runRead } from '../helpers/fake-dom.mjs';
import { isLast, ticks } from '../helpers/page-parts.mjs';
import { BATCH, PLAN, PROFILE, URL as FORM_URL, sessionRoot } from '../helpers/session-fill-fixture.mjs';

const read = (page) => JSON.parse(JSON.stringify(runRead(PAGE_READ_FORM_SCRIPT, page)));
const byLabel = (r, label) => r.fields.find((f) => f.label === label);
const page = (body) => `<html><body><form id="form">${body}<button type="submit">Submit Application</button></form></body></html>`;

// ---- Required read from a class token or a marker element.

// Each question in its own entry block; the title label carries a class token holding "required" and no "*" in its text.
const TITLE = 'application-form-question-title _required_k7';
const entry = (inner) => `<div class="application-form-field-entry">${inner}</div>`;
const REQUIRED_BODY = [
  entry(`<label class="${TITLE}" for="loc">Where are you based?</label><div><input type="text" role="combobox" aria-autocomplete="list" id="loc"></div>`),
  entry(`<label class="${TITLE}">Can you commute to the office?</label><div class="_yesno_q"><button type="button" aria-pressed="false">Yes</button><button type="button" aria-pressed="false">No</button></div>`),
  entry(`<label class="${TITLE}">Handbook acknowledgement</label><div><input type="checkbox" id="ack" name="ack"><label for="ack">I have read the handbook.</label></div>`),
  entry(`<label class="${TITLE}">Which shift suits you?</label><div><span><input type="radio" id="sh0" name="shift" value="day"><label for="sh0">Day</label></span><span><input type="radio" id="sh1" name="shift" value="night"><label for="sh1">Night</label></span></div>`),
  entry(`<label class="${TITLE}" for="start">When could you start?</label><input type="text" id="start">`),
  entry('<label for="pref">Preferred start month</label><abbr class="marker" title="required">*</abbr><input type="text" id="pref">'),
].join('');
const REQUIRED_LABELS = ['Where are you based?', 'Can you commute to the office?', 'I have read the handbook.', 'When could you start?', 'Preferred start month'];
const OPTIONAL_BODY = [
  entry('<label class="application-form-question-title not-required" for="nick">Nickname</label><input type="text" id="nick">'),
  entry('<label class="question-title optional_q2" for="pron">Favourite colour</label><input type="text" id="pron">'),
  entry('<label for="site">Personal site</label><input type="text" id="site">'),
  '<div class="row"><label class="title is-required" for="first">First name</label><input type="text" id="first"><label for="mid">Middle name</label><input type="text" id="mid"></div>',
].join('');
const OPTIONAL_LABELS = ['Nickname', 'Favourite colour', 'Personal site', 'Middle name'];

test('a question whose label or block marks it required by class or by a marker element reads as required, for every control kind', () => {
  const r = read(page(REQUIRED_BODY));
  for (const label of REQUIRED_LABELS) {
    const f = byLabel(r, label);
    assert.ok(f, `${label} is read: ${JSON.stringify(r.fields.map((x) => x.label))}`);
    assert.equal(f.required, true, `${label} (${f.type}${f.widget ? ', widget' : ''}) is required`);
  }
  assert.equal(r.fields.find((f) => f.type === 'radio' && f.name === 'shift')?.required, true, 'the radio group is required');
  const o = read(page(OPTIONAL_BODY));
  for (const label of OPTIONAL_LABELS) assert.equal(byLabel(o, label)?.required, false, `${label} stays optional`);
  assert.equal(byLabel(o, 'First name')?.required, true, 'a label marked by class is required even beside another field');
});

test('the gate lists every class-marked blank as required, empty, and import keeps it required; an optional blank is not listed', () => {
  const r = read(page(REQUIRED_BODY + OPTIONAL_BODY));
  const res = compareRead({ fields: [] }, { fields: r.fields });
  const empty = new Set(res.empty);
  for (const label of REQUIRED_LABELS) assert.ok(empty.has(label), `${label} in ${JSON.stringify(res.empty)}`);
  for (const label of OPTIONAL_LABELS) assert.equal(empty.has(label), false, label);
  assert.equal(res.ok, false);
  const planned = formReadFromPage({ host: '127.0.0.1', pathParts: ['fixture', 'form'], fields: r.fields }).read.fields;
  for (const label of REQUIRED_LABELS) assert.equal(planned.find((f) => f.label === label)?.required, true, `${label} imported as required`);
});

test('a title label whose class alone marks it required (the mark drawn by CSS) is required in the read and listed by the gate', () => {
  const html = page(entry('<label class="application-form-question-title _required_x1" for="yrs">Years of study completed</label><input type="text" id="yrs" name="yrs">'));
  const f = read(html).fields.find((x) => x.name === 'yrs');
  assert.equal(f.required, true, JSON.stringify(f));
  assert.deepEqual(compareRead({ fields: [] }, { fields: read(html).fields }).empty, ['Years of study completed']);
});

test('a section legend or note that explains the mark makes no field required; a required-false token marks nothing', () => {
  const r = read(page([
    '<fieldset><legend>Contact (fields marked <span>*</span> are required)</legend><label for="nick">Nickname</label><input type="text" id="nick"><label for="tel">Pager</label><input type="text" id="tel"></fieldset>',
    '<fieldset><legend>About you <span class="required-legend">* required</span></legend><label for="town">Town</label><input type="text" id="town"><label for="zip">Zip</label><input type="text" id="zip"></fieldset>',
    '<div class="section"><p class="required-note">Fields marked * are required</p><label for="site">Personal site</label><input type="text" id="site"></div>',
    '<div><label class="question-title required-false" for="alias">Alias</label><input type="text" id="alias"></div>',
    '<div><label class="q isRequired=false" for="motto">Motto</label><input type="text" id="motto"></div>',
  ].join('')));
  for (const label of ['Nickname', 'Pager', 'Town', 'Zip', 'Personal site', 'Alias', 'Motto']) assert.equal(byLabel(r, label)?.required, false, label);
  const g = read(page('<fieldset><legend>Pick a shift <span>*</span></legend><span><input type="radio" id="a0" name="shift2"><label for="a0">Day</label></span><span><input type="radio" id="a1" name="shift2"><label for="a1">Night</label></span></fieldset>'));
  assert.equal(g.fields.find((f) => f.name === 'shift2').required, true, "a legend of the group's own fieldset still counts");
});

test('a question nested five levels deep is required from its title label', () => {
  const r = read(page(entry(`<label class="${TITLE}">Can you work on site?</label><div><div><div><div class="_yesno"><button type="button" aria-pressed="false">Yes</button><button type="button" aria-pressed="false">No</button></div></div></div></div>`)));
  assert.equal(byLabel(r, 'Can you work on site?')?.required, true, JSON.stringify(r.fields));
});

test('a fieldset legend marked required by class covers the fieldset\'s one question, a write-in box included, and never a labelled text field', () => {
  const LEG = `<legend class="${TITLE}">How did you find us?</legend>`;
  const radio = read(page(`<fieldset>${LEG}<span><input type="radio" id="h0" name="hear" value="friend"><label for="h0">Friend</label></span><span><input type="radio" id="h1" name="hear" value="other"><label for="h1">Other</label><input type="text" aria-label="Other, specify"></span></fieldset>`));
  assert.equal(radio.fields.find((f) => f.name === 'hear').required, true, JSON.stringify(radio.fields));
  const boxes = read(page(`<fieldset><legend class="${TITLE}">Languages</legend><span><input type="checkbox" id="l0" name="langs" value="en"><label for="l0">English</label></span><span><input type="checkbox" id="l1" name="langs" value="o"><label for="l1">Other</label></span><input type="text" placeholder="Other language"></fieldset>`));
  assert.equal(boxes.fields.find((f) => f.name === 'langs').groupRequired, true, JSON.stringify(boxes.fields));
  assert.ok(compareRead({ fields: [] }, { fields: boxes.fields }).empty.includes('Languages'));
  const own = read(page(`<fieldset><legend class="t _required_x">How did you find out?</legend><div><input type="radio" id="g0" name="h"><label for="g0">Friend</label></div><div><input type="radio" id="g1" name="h"><label for="g1">Other</label></div><label for="hx">If other, please specify</label><input type="text" id="hx"></fieldset><div><label for="o">Other q</label><input id="o"></div>`));
  assert.equal(own.fields.find((f) => f.name === 'h').required, false, `a legend over a group and a labelled follow-up field is a section's: ${JSON.stringify(own.fields)}`);
  assert.equal(byLabel(own, 'If other, please specify').required, false, 'the labelled follow-up keeps its own state');
  assert.equal(byLabel(own, 'Other q').required, false);
  const section = read(page(`<fieldset><legend class="section-title required">About you</legend><div><label for="n9">Nickname</label><input id="n9"></div><div><label for="t9">Town</label><input id="t9"></div></fieldset>`));
  for (const label of ['Nickname', 'Town']) assert.equal(byLabel(section, label).required, false, `${label}: a section legend marks no labelled text field`);
});

test('an empty element with a required class marks its field only inside the label or when it draws a mark; an error placeholder marks nothing', () => {
  const r = read(page([
    '<div class="q"><label for="city">City</label><input type="text" id="city"><div class="field-required-error"></div></div>',
    '<div class="q"><label for="zip2">Zip</label><input type="text" id="zip2"><span class="marker" title="required"></span></div>',
    '<div class="q"><label for="bee">Pet name<span class="required"></span></label><input type="text" id="bee"></div>',
    '<div class="q"><label for="alias2">Alias</label><span class="required" data-fake-after="&quot;*&quot;"></span><input type="text" id="alias2"></div>',
    '<div class="q"><label for="city2">Village</label><input type="text" id="city2"><div class="field-required-error" data-fake-after="none"></div></div>',
  ].join('')));
  assert.equal(byLabel(r, 'City').required, false);
  assert.equal(byLabel(r, 'Zip').required, true, 'an empty marker titled "required" still counts');
  assert.equal(byLabel(r, 'Pet name').required, true, 'an empty star span inside the label');
  assert.equal(byLabel(r, 'Alias').required, true, 'an empty span whose ::after draws "*"');
  assert.equal(byLabel(r, 'Village').required, false, 'an error placeholder with no generated content');
});

test('a required class never joins a lone box to the question before it: each box group keeps its own question and state', () => {
  const r = read(page([
    entry(`<label class="${TITLE}">Which days suit you?</label><span><input type="checkbox" id="d0" name="days" value="mon"><label for="d0">Monday</label></span><span><input type="checkbox" id="d1" name="days" value="tue"><label for="d1">Tuesday</label></span>`),
    '<div><span><input type="checkbox" id="news" name="news"><label for="news">Send me news</label></span></div>',
  ].join('')));
  const days = r.fields.filter((f) => f.name === 'days');
  assert.deepEqual(days.map((f) => [f.group, f.groupRequired]), [['Which days suit you?', true], ['Which days suit you?', true]]);
  const news = byLabel(r, 'Send me news');
  assert.deepEqual([news.required, news.group, news.groupRequired], [false, undefined, undefined], JSON.stringify(news));
});

// ---- The code picker on a combobox that opens only on mousedown or keydown.

class FakeEvent {
  constructor(type, init = {}) {
    Object.assign(this, init);
    this.type = type;
  }
}
const pageContext = (document) => vm.createContext({ document, window: {}, location: { href: 'http://127.0.0.1/fixture/form' }, setTimeout: (fn) => setImmediate(fn),
  Event: FakeEvent, MouseEvent: FakeEvent, KeyboardEvent: FakeEvent, HTMLInputElement: Node, HTMLSelectElement: Node, HTMLTextAreaElement: Node });
// Runs a chunked fill until its last part, as the session does, and returns its { filled, skipped }.
async function fill(plan, ctx) {
  const values = [];
  for (let i = 0; i < 400; i++) {
    values.push(vm.runInContext(pageFillScript(plan), ctx));
    if (isLast(values.at(-1))) return JSON.parse(assembleParts(values).texts[0]);
    await ticks();
  }
  throw new Error('the fill never finished');
}

// A react-select style combobox: the input sits in a value container with a placeholder; the menu (a role=listbox the
// input names with aria-controls while it is open) appears only on the events in opensOn, filtered by the typed text,
// and an option click shows a single-value node and closes it.
const REACT_SELECT = (id, label) => `<div class="field"><label for="${id}">${label}</label><div class="select__container"><div class="select__control"><div class="select__value-container">`
  + `<div class="select__placeholder">Select...</div><div class="select__input-container"><input type="text" id="${id}" role="combobox" aria-expanded="false" aria-haspopup="true" aria-autocomplete="list" value=""></div>`
  + '</div></div></div></div>';
// selectOnBlur: an ArrowDown highlights the first option and a blur while the menu is open chooses it. blurChooses: a
// blur sets that text as the chosen value (a pick landing late). takes: false makes an option click change nothing.
function reactSelect(document, id, options, { opensOn = ['mousedown', 'keydown'], takes = true, selectOnBlur = false, blurChooses = null } = {}) {
  const input = document.getElementById(id);
  const container = input.closest('.select__container');
  const log = [];
  const close = () => {
    const menu = container.querySelector('.select__menu');
    if (menu) menu.remove();
    input.removeAttribute('aria-controls');
    input.setAttribute('aria-expanded', 'false');
  };
  const choose = (text) => {
    const place = container.querySelector('.select__placeholder');
    if (place) { place.setAttribute('class', 'select__single-value'); place.textContent = text; } else container.querySelector('.select__single-value').textContent = text;
  };
  let highlighted = null;
  const open = () => {
    if (container.querySelector('.select__menu')) return;
    const typed = String(input.value ?? '').toLowerCase();
    const shown = options.filter((o) => o.toLowerCase().includes(typed));
    const menu = parse(`<div class="select__menu"><div role="listbox" id="${id}-listbox">${shown.map((o, i) => `<div role="option" id="${id}-option-${i}" aria-selected="false">${o}</div>`).join('')}</div></div>`).documentElement.children[0];
    container.appendChild(menu);
    input.setAttribute('aria-controls', `${id}-listbox`);
    input.setAttribute('aria-expanded', 'true');
    for (const opt of menu.querySelectorAll('[role=option]')) {
      opt.onclick = () => {
        log.push(`pick:${opt.textContent}`);
        if (!takes) return;
        choose(opt.textContent);
        input.value = '';
        close();
      };
    }
  };
  input.addEventListener('input', () => { log.push('input'); if (opensOn.includes('input') && String(input.value ?? '')) open(); });
  input.addEventListener('focus', () => log.push('focus'));
  input.addEventListener('blur', () => {
    log.push('blur');
    if (blurChooses) choose(blurChooses);
    if (selectOnBlur && highlighted && container.querySelector('.select__menu')) { highlighted.onclick(); return; }
    close();
  });
  container.addEventListener('mousedown', () => { log.push('mousedown'); if (opensOn.includes('mousedown')) open(); });
  input.addEventListener('keydown', (e) => {
    log.push(`keydown:${e.key}`);
    if (e.key === 'ArrowDown' && opensOn.includes('keydown')) { open(); highlighted = container.querySelector('[role=option]'); }
    if (e.key === 'Escape') close();
  });
  return { input, container, log, shown: () => (container.querySelector('.select__single-value')?.textContent ?? '') };
}
const PLACES = ['Northland', 'Southland', 'Southland Outer Isles'];
const comboPage = () => parse(page(REACT_SELECT('place', 'Region*') + REACT_SELECT('hear', 'How did you hear about this job?')));
const COMBO_PLAN = [
  { label: 'Region*', selector: '#place', kind: 'combobox', value: 'Southland' },
  { label: 'How did you hear about this job?', selector: '#hear', kind: 'combobox', value: 'A friend' },
];

test('a react-select combobox that opens on mousedown: the picker focuses it, opens it, clicks the equal option and reads the pick back', async () => {
  const document = comboPage();
  const place = reactSelect(document, 'place', PLACES, { opensOn: ['mousedown'] });
  const hear = reactSelect(document, 'hear', ['Job board', 'Career fair'], { opensOn: ['mousedown'] });
  const docKeys = [];
  document.addEventListener('keydown', (e) => docKeys.push(e.key));
  const out = await fill(COMBO_PLAN, pageContext(document));
  assert.deepEqual(out.filled, ['Region*'], JSON.stringify(out));
  assert.equal(place.shown(), 'Southland', 'the equal option, never the longer one that starts the same');
  assert.ok(place.log.indexOf('focus') < place.log.indexOf('mousedown'), `focus before the mousedown: ${place.log}`);
  assert.deepEqual(out.skipped, [{ label: 'How did you hear about this job?', reason: 'picker-no-match' }], 'no equal option: nothing is guessed');
  assert.equal(hear.shown(), '', 'the field with no equal option stays blank');
  assert.equal(hear.log.some((x) => x.startsWith('pick:')), false, 'no option of it was clicked');
  assert.equal(hear.container.querySelector('[role=listbox]'), null, 'its menu was closed again');
  assert.equal(hear.input.value, '', 'the typed text was put back');
  assert.ok(hear.log.lastIndexOf('blur') > hear.log.lastIndexOf('input'), `the value is put back before the menu closes: ${hear.log}`);
  assert.deepEqual(docKeys.filter((k) => k !== 'ArrowDown'), [], 'no key but the ArrowDown to a combobox reaches the page');
  assert.equal([...place.log, ...hear.log].some((x) => x === 'keydown:Escape'), false, 'no Escape is sent');
  const after = read(document).fields.find((f) => f.selector === '#place');
  assert.deepEqual([after.value, after.typed], ['Southland', undefined], 'the read takes the single-value node as the answer');
});

test('a combobox that opens only on an ArrowDown keydown is opened and picked the same way', async () => {
  const document = comboPage();
  const place = reactSelect(document, 'place', PLACES, { opensOn: ['keydown'] });
  reactSelect(document, 'hear', ['Job board'], { opensOn: ['keydown'] });
  const out = await fill(COMBO_PLAN.slice(0, 1), pageContext(document));
  assert.deepEqual(out.filled, ['Region*'], JSON.stringify(out));
  assert.equal(place.shown(), 'Southland');
  assert.ok(place.log.includes('keydown:ArrowDown'), String(place.log));
});

test('a pick that does not take is skipped and cleaned up like no match; the read and the gate credit nothing', async () => {
  const document = comboPage();
  const place = reactSelect(document, 'place', PLACES, { takes: false });
  reactSelect(document, 'hear', ['Job board']);
  const out = await fill(COMBO_PLAN.slice(0, 1), pageContext(document));
  assert.deepEqual(out.filled, [], JSON.stringify(out));
  assert.match(out.skipped[0]?.reason ?? '', /did not take/);
  assert.equal(place.shown(), '');
  assert.equal(place.input.value, '', 'the typed plan text was put back');
  assert.equal(place.container.querySelector('[role=listbox]'), null, 'the menu was closed');
  const fields = read(document).fields;
  assert.equal(fields.find((x) => x.selector === '#place').value, '');
  assert.ok(compareRead({ fields: [] }, { fields }).empty.includes('Region*'), 'the unchosen required combobox is asked');
});

test('typed plan text in a react-select shell is never read as its answer, even while an equal option is open', () => {
  const html = page(`<div class="field"><label for="place">Region*</label><div class="select__container"><div class="select__control"><div class="select__value-container"><div class="select__placeholder">Select...</div>`
    + '<div class="select__input-container"><input type="text" id="place" role="combobox" aria-controls="place-listbox" value="Southland"></div></div></div>'
    + '<div class="select__menu"><div role="listbox" id="place-listbox"><div role="option">Northland</div><div role="option" aria-selected="true">Southland</div></div></div></div></div>');
  const r = read(html);
  assert.equal(r.fields.find((x) => x.selector === '#place').value, '', JSON.stringify(r.fields));
  const res = compareRead({ fields: [{ label: 'Region*', selector: '#place', kind: 'combobox', value: 'Southland' }] }, { fields: r.fields });
  assert.notEqual(res.rows[0].status, 'ok', JSON.stringify(res.rows));
});

test('a select-on-blur widget that chooses another option when the fill closes it is reported, never passed as no match', async () => {
  const document = comboPage();
  const place = reactSelect(document, 'place', ['Northland', 'Southland Outer Isles'], { opensOn: ['keydown'], selectOnBlur: true });
  reactSelect(document, 'hear', ['Job board']);
  const out = await fill(COMBO_PLAN.slice(0, 1), pageContext(document));
  assert.equal(place.shown(), 'Southland Outer Isles', 'the widget chose a non-equal option on blur');
  assert.deepEqual(out.skipped.map((x) => x.reason), ['the widget chose an option when closed: clear it by hand'], JSON.stringify(out));
});

test('the fill blurs only a combobox it focused itself, and a late pick equal to the plan counts as filled', async () => {
  const document = comboPage();
  const hear = reactSelect(document, 'hear', ['Job board', 'A friend of mine'], { opensOn: ['input'] });
  reactSelect(document, 'place', ['Northland'], { opensOn: [], blurChooses: 'Southland' });
  const out = await fill(COMBO_PLAN.slice(1), pageContext(document));
  assert.deepEqual(out.skipped.map((x) => x.reason), ['picker-no-match']);
  assert.equal(hear.log.includes('focus'), false, String(hear.log));
  assert.equal(hear.log.includes('blur'), false, `no blur on a combobox the fill never focused: ${hear.log}`);
  assert.equal(hear.input.value, '', 'the typed text was put back');
  const late = await fill(COMBO_PLAN.slice(0, 1), pageContext(document));
  assert.deepEqual(late.filled, ['Region*'], JSON.stringify(late));
});

test('a standalone listbox pick counts only when it reads back: aria-selected (even a tick later) or its data-input value', async () => {
  const shown = parse(page('<p id="term-label">Which term? *</p><ul role="listbox" id="term" aria-labelledby="term-label" data-input="term-value"><li role="option">Summer</li><li role="option">Fall</li></ul><input type="hidden" id="term-value" name="term" value="">'));
  for (const o of shown.querySelectorAll('[role=option]')) o.onclick = () => { shown.getElementById('term-value').value = o.textContent; };
  assert.deepEqual((await fill([{ label: 'Which term? *', selector: '#term', kind: 'listbox', value: 'Fall' }], pageContext(shown))).filled, ['Which term? *']);
  const late = parse(page('<p id="t2-label">Which term? *</p><ul role="listbox" id="t2" aria-labelledby="t2-label"><li role="option" aria-selected="false">Summer</li><li role="option" aria-selected="false">Fall</li></ul>'));
  for (const o of late.querySelectorAll('[role=option]')) o.onclick = () => { setImmediate(() => o.setAttribute('aria-selected', 'true')); };
  assert.deepEqual((await fill([{ label: 'Which term? *', selector: '#t2', kind: 'listbox', value: 'Fall' }], pageContext(late))).filled, ['Which term? *']);
  const dead = parse(page('<p id="t3-label">Which term? *</p><ul role="listbox" id="t3" aria-labelledby="t3-label"><li role="option" aria-selected="false">Summer</li><li role="option" aria-selected="false">Fall</li></ul>'));
  const out = await fill([{ label: 'Which term? *', selector: '#t3', kind: 'listbox', value: 'Fall' }], pageContext(dead));
  assert.deepEqual([out.filled, out.skipped.map((x) => x.reason)], [[], ['the choice did not take the click: click it with the browser tool']]);
});

// ---- A file slot the page swapped for a file-name chip.

const SLOT_LABEL = (id, text) => `<div class="label upload-label" id="upload-label-${id}">${text}</div>`;
const CHIP = (id, text, file) => `<div class="field-wrapper"><div class="file-upload">${SLOT_LABEL(id, text)}<div class="file-upload__wrapper"><div class="file-upload__filename"><p class="body">${file}</p><button type="button" class="btn" aria-label="Remove file"></button></div></div></div></div>`;
const SLOT_INPUT = (id, text) => `<div class="field-wrapper"><div class="file-upload">${SLOT_LABEL(id, text)}<div class="file-upload__wrapper"><div class="button-container"><button type="button" class="btn">Attach</button><label for="${id}" class="visually-hidden">Attach</label><input id="${id}" type="file" class="visually-hidden"></div></div></div></div>`;
const SLOT_GONE = (id, text) => `<div class="field-wrapper"><div class="file-upload">${SLOT_LABEL(id, text)}<div class="file-upload__wrapper"></div></div></div>`;
const RESUME_PLAN = { fields: [], uploads: [{ label: 'Attach', selector: '#resume', path: '/tmp/out/Sample-Resume.pdf' }] };

test('a file-name chip with a Remove file button reads as the slot holding that file, and the gate finds the planned file there', () => {
  const r = read(page(CHIP('resume', 'Resume/CV*', 'Sample-Resume.pdf') + SLOT_INPUT('cover_letter', 'Cover Letter')));
  const chip = r.fields.find((f) => f.type === 'file' && (f.files ?? []).length);
  assert.ok(chip, JSON.stringify(r.fields));
  assert.deepEqual([chip.label, chip.files, chip.required, chip.chip], ['Resume/CV*', ['Sample-Resume.pdf'], true, true]);
  assert.equal(r.fields.filter((f) => f.type === 'file').length, 2, 'the chip slot and the cover letter input, each once');
  const res = compareRead(RESUME_PLAN, { fields: r.fields });
  assert.deepEqual(res.rows.find((x) => x.label === 'Attach'), { label: 'Attach', status: 'ok', plan: 'Sample-Resume.pdf', page: 'Sample-Resume.pdf' }, JSON.stringify(res.rows));
});

test('a slot with no input and no chip is still empty, and the input of another slot never answers for it', () => {
  for (const body of [SLOT_GONE('resume', 'Resume/CV*') + SLOT_INPUT('cover_letter', 'Cover Letter'), SLOT_INPUT('resume', 'Resume/CV*') + SLOT_INPUT('cover_letter', 'Cover Letter')]) {
    const r = read(page(body));
    assert.equal(r.fields.some((f) => (f.files ?? []).length), false, JSON.stringify(r.fields));
    const row = compareRead(RESUME_PLAN, { fields: r.fields }).rows.find((x) => x.label === 'Attach');
    assert.notEqual(row?.status, 'ok', JSON.stringify(row));
  }
});

test('a chip answers only the planned file of its own slot: swapped resume and cover chips read as MISMATCH', () => {
  const TWO = { fields: [], uploads: [{ label: 'Attach', selector: '#resume', path: '/tmp/out/Sample-Resume.pdf' }, { label: 'Attach', selector: '#cover_letter', path: '/tmp/out/Sample-Cover.pdf' }] };
  const swapped = read(page(CHIP('resume', 'Resume/CV*', 'Sample-Cover.pdf') + CHIP('cover_letter', 'Cover Letter', 'Sample-Resume.pdf')));
  assert.deepEqual(compareRead(TWO, { fields: swapped.fields }).rows.filter((x) => x.label === 'Attach').map((x) => x.status), ['MISMATCH', 'MISMATCH']);
  const right = read(page(CHIP('resume', 'Resume/CV*', 'Sample-Resume.pdf') + CHIP('cover_letter', 'Cover Letter', 'Sample-Cover.pdf')));
  assert.deepEqual(compareRead(TWO, { fields: right.fields }).rows.filter((x) => x.label === 'Attach').map((x) => x.status), ['ok', 'ok']);
});

test('a Remove button beside an input that still shows the file adds no second field; a bare Remove beside other text is no file', () => {
  const files = read(page('<div class="upload"><label for="cv">Resume</label><input type="file" id="cv"><span> Sample-Resume.pdf </span><button type="button" aria-label="Remove file">x</button></div>')).fields.filter((f) => f.type === 'file');
  assert.deepEqual(files.map((f) => f.files), [['Sample-Resume.pdf']]);
  const r = read(page('<div class="edu"><label for="school">School</label><input type="text" id="school"><div class="entry"><span> Thesis.pdf, final draft </span><button type="button">Remove</button></div></div>'));
  assert.equal(r.fields.filter((f) => f.type === 'file').length, 0, JSON.stringify(r.fields));
  const chip = read(page('<div class="up"><div class="label">Resume</div><div class="chip"><span> Sample-Resume.pdf </span><button type="button">Remove</button></div></div>'));
  assert.deepEqual(chip.fields.filter((f) => f.type === 'file').map((f) => f.files), [['Sample-Resume.pdf']], 'a chip that shows only the file name still reads');
});

// ---- A radio group keeps one identity whether or not an option is checked.

// inner: the title sits beside the options in their own block; outer: it sits one level up, outside that block.
const GROUP = (checked, title, inner = true) => {
  const head = title ? `<label class="application-form-question-title">${title}</label>` : '';
  const options = ['Mornings', 'Afternoons', 'Either is fine'].map((o, i) => `<span><input type="radio" id="when-${i}" name="when-q1" value="${i}"${checked === i ? ' checked' : ''}><label for="when-${i}">${o}</label></span>`).join('');
  return page(`<div class="application-form-field-entry">${inner ? '' : head}<div class="_radios">${inner ? head : ''}${options}</div></div>`);
};

test('a radio group keeps its selector whether or not an option is checked, is named by the question in its own block, and the gate finds the planned option', () => {
  for (const [title, inner] of [['Preferred interview time', true], ['Preferred interview time', false], [null, true]]) {
    const before = read(GROUP(null, title, inner)).fields.find((f) => f.name === 'when-q1');
    const after = read(GROUP(1, title, inner)).fields.find((f) => f.name === 'when-q1');
    assert.equal(after.selector, before.selector, `title ${title}, inner ${inner}`);
    if (title && inner) assert.deepEqual([before.label, after.label], [title, title], 'the question in the options\' own block names the group');
    else assert.deepEqual([before.label, after.label], ['Mornings', 'Afternoons'], 'with no question in that block the group is named by its option, as before');
    assert.deepEqual([after.checked, after.text], [true, 'Afternoons']);
    const plan = { fields: [{ label: before.label, selector: before.selector, kind: 'radio', value: 'Afternoons' }] };
    const res = compareRead(plan, { fields: read(GROUP(1, title, inner)).fields });
    assert.deepEqual(res.rows.map((x) => [x.label, x.status]), [[before.label, 'ok']], JSON.stringify(res.rows));
  }
});

test('a pressed-state button group keeps its first member\'s selector and its name whatever is pressed', () => {
  const yesNo = (pressed) => page(`<div class="q"><label class="title">Open to travel?</label><div class="_yn"><button type="button" id="yn-y" aria-pressed="${pressed === 0}">Yes</button><button type="button" id="yn-n" aria-pressed="${pressed === 1}">No</button></div></div>`);
  const before = read(yesNo(null)).fields.find((f) => f.widget);
  const after = read(yesNo(1)).fields.find((f) => f.widget);
  assert.deepEqual([after.selector, after.id, after.label, after.text], [before.selector, before.id, before.label, 'No']);
});

test('when the question of a radio group is not protected but the label the read gave it before is, import keeps the protected words', () => {
  const html = page('<div class="entry"><div><label class="question-title">Please choose one</label>'
    + ['I am a veteran', 'I am not a veteran'].map((o, i) => `<span><input type="radio" id="s-${i}" name="sq" value="${i}"><label for="s-${i}">${o}</label></span>`).join('') + '</div></div>');
  const f = read(html).fields.find((x) => x.name === 'sq');
  assert.equal(f.label, 'Please choose one', JSON.stringify(f));
  const planned = formReadFromPage({ host: '127.0.0.1', pathParts: ['fixture', 'form'], fields: [f] }).read.fields[0];
  assert.match(planned.label, /veteran/i, JSON.stringify(planned));
});

// ---- A choice group never takes a neighbouring field's question.

// Fields whose label holds no answerable control here: hidden or disabled, a rich-text editor, an uploaded file chip, a
// signature canvas. The first two carry legal questions with saved answers, so taking their label would fill the group.
const NEIGHBOURS = {
  'a hidden follow-up select': '<div class="followup" style="display:none"><label for="nb">Will you now or in the future require visa sponsorship?</label><select id="nb"><option value="">Select</option><option>Yes</option><option>No</option></select></div>',
  'a hidden text field': '<div style="display:none"><label for="nb">Are you legally authorized to work in the United States?</label><input type="text" id="nb"></div>',
  'a disabled text field': '<div><label for="nb">Are you legally authorized to work in the United States?</label><input type="text" id="nb" disabled></div>',
  'a rich-text editor': '<div class="col"><label id="nb-l">Why do you want to work here?</label><div contenteditable="true" role="textbox" aria-labelledby="nb-l"></div></div>',
  'an uploaded file chip': '<div class="file-upload"><div class="label" id="cv-l">Resume/CV *</div><div class="chip"><p>sample_resume.pdf</p><button type="button" aria-label="Remove file"></button></div></div>',
  'a signature canvas': '<div><label>Signature</label><canvas></canvas></div>',
};
// Protected (veteran, EEO), legal (citizenship, sponsorship) and ordinary (relocation) questions shown as plain text, not
// as a label.
const ASKED = [['h4', 'Are you a protected veteran?'], ['p', 'Do you identify as Hispanic or Latino?'], ['p', 'Are you a U.S. citizen? *'], ['p', 'Will you require visa sponsorship to work here?'], ['p', 'Are you open to relocation?']];
const yesNo = ([tag, q], checked = false) => `<${tag}>${q}</${tag}><input type="radio" id="g0" name="g" value="Yes"><label for="g0">Yes</label><input type="radio" id="g1" name="g" value="No"${checked ? ' checked' : ''}><label for="g1">No</label>`;
// The neighbour before the question or after the options in their block, or in its own block before or after the group's.
const SPOTS = {
  'before the question in their block': (nb, r) => `<div class="q">${nb}${r}</div>`,
  'after the options in their block': (nb, r) => `<div class="q">${r}${nb}</div>`,
  'in the block before': (nb, r) => `<div class="section">${nb}<div class="q">${r}</div></div>`,
  'in the block after': (nb, r) => `<div class="section"><div class="q">${r}</div>${nb}</div>`,
};
const SAVED = PROFILE.replace('  work_authorization: "Yes"\n', '  work_authorization: "Yes"\n  requires_sponsorship: "No"\n  relocation: "Yes"\n');
const bare = (dir) => ({ ...PLAN(dir), location: 'New York, NY', fields: [], unknown: [], uploads: [], resume: undefined, consents: [] });

test('a radio group beside a hidden, disabled, rich-text, file-chip or canvas field is named by its option, never by that field', () => {
  for (const [nk, nb] of Object.entries(NEIGHBOURS)) for (const asked of ASKED) for (const [pk, place] of Object.entries(SPOTS)) for (const checked of [false, true]) {
    const f = read(page(place(nb, yesNo(asked, checked)))).fields.find((x) => x.type === 'radio');
    assert.deepEqual([f.label, f.selector], ['Yes', '#g0'], `${asked[1]} with ${nk} ${pk}${checked ? ', No checked' : ''}`);
  }
});

test('import-read of such a group fills nothing: no saved legal answer lands on a protected or legal question', async () => {
  for (const [nk, nb] of Object.entries(NEIGHBOURS)) for (const asked of ASKED) for (const [pk, place] of Object.entries(SPOTS)) {
    const s = sessionRoot({ profile: SAVED, plan: bare });
    try {
      const r = read(page(place(nb, yesNo(asked))));
      delete r.host;
      delete r.pathParts;
      const file = join(s.root, 'read.json');
      writeFileSync(file, JSON.stringify({ ...r, url: FORM_URL }));
      assert.equal(await s.run(['import-read', '--read', file, '--batch-id', BATCH, '--item', '1']), 0, s.lines.join('\n'));
      const group = s.read().fields.find((x) => x.selector === '#g0');
      assert.ok(group, `${asked[1]} with ${nk} ${pk}: ${JSON.stringify(s.read().fields)}`);
      assert.deepEqual([group.label, group.value ?? null, group.key ?? null], ['Yes', null, null], `${asked[1]} with ${nk} ${pk}`);
    } finally {
      s.cleanup();
    }
  }
});

// Pressed-state buttons and ARIA radios with the same neighbour before the question in their block. Each reads as it does
// with no neighbour: the pressed-state group has no question it can read and so no name; the ARIA radio group is named by
// the question shown before it. The buttons sit a level deeper than an editor's toolbar would, so they stay answer buttons
// beside a rich-text editor.
const WIDGET_GROUPS = {
  'pressed-state buttons': ['<div class="opts"><div class="_yn"><button type="button" id="g0" aria-pressed="false">Yes</button><button type="button" id="g1" aria-pressed="false">No</button></div></div>', () => ''],
  'ARIA radios': ['<div role="radiogroup"><div role="radio" id="g0" aria-checked="false" tabindex="0">Yes</div><div role="radio" id="g1" aria-checked="false" tabindex="0">No</div></div>', (q) => q],
};

test('a pressed-state or ARIA radio group with such a field before its question reads as it does alone, and import-read fills nothing into it', async () => {
  for (const [nk, nb] of Object.entries(NEIGHBOURS)) for (const [tag, q] of ASKED) for (const [gk, [group, name]] of Object.entries(WIDGET_GROUPS)) {
    const r = read(page(`<div class="q">${nb}<${tag}>${q}</${tag}>${group}</div>`));
    const f = r.fields.find((x) => x.widget && x.type === 'radio');
    assert.deepEqual([f.label, f.selector], [name(q), '#g0'], `${q} as ${gk} with ${nk}`);
    const s = sessionRoot({ profile: SAVED, plan: bare });
    try {
      delete r.host;
      delete r.pathParts;
      const file = join(s.root, 'read.json');
      writeFileSync(file, JSON.stringify({ ...r, url: FORM_URL }));
      assert.equal(await s.run(['import-read', '--read', file, '--batch-id', BATCH, '--item', '1']), 0, s.lines.join('\n'));
      const filled = s.read().fields.filter((x) => x.value !== undefined && x.value !== null && x.value !== '');
      assert.deepEqual(filled.map((x) => [x.label, x.value]), [], `${q} as ${gk} with ${nk}`);
    } finally {
      s.cleanup();
    }
  }
});

test('a group is named by a shown question before its options in their own block; a hidden or later label there, or a label another field names, is no question', () => {
  const r = (inner) => read(page(`<div class="entry"><div class="opts">${inner}</div></div>`)).fields.find((x) => x.type === 'radio');
  const opts = '<span><input type="radio" id="o0" name="o"><label for="o0">Yes</label></span><span><input type="radio" id="o1" name="o"><label for="o1">No</label></span>';
  assert.equal(r(`<label class="q-title">Are you open to relocation?</label>${opts}`).label, 'Are you open to relocation?');
  assert.equal(r(`<label class="q-title" style="display:none">Are you open to relocation?</label>${opts}`).label, 'Yes', 'a hidden head');
  assert.equal(r(`${opts}<label class="q-title">Are you open to relocation?</label>`).label, 'Yes', 'a label after the options');
  assert.equal(r(`<label class="q-title" for="elsewhere">Are you open to relocation?</label>${opts}`).label, 'Yes', 'a label for another field');
  assert.equal(r(`<label class="q-title">Are you open to relocation?</label>${opts}<input type="hidden" name="token" value="1">`).label, 'Yes', 'a block that holds another input');
  const pressed = (on) => read(page(`<div class="q"><div class="_yn"><label class="title">Open to travel?</label><button type="button" aria-pressed="${on === 0}">Yes</button><button type="button" aria-pressed="${on === 1}">No</button></div></div>`)).fields.find((x) => x.widget);
  assert.deepEqual([pressed(null).label, pressed(1).label], ['Open to travel?', 'Open to travel?'], 'a pressed-state group the same way');
});

// ---- Required marks: only a required word, never a look-alike token, a note's mark or a section legend.

test('only a class token that is a required word marks a field; look-alike tokens, a mark inside a note and a legend over two questions mark nothing', () => {
  const field = (cls, id) => entry(`<label class="${cls}" for="${id}">Question ${id}</label><input type="text" id="${id}">`);
  const marked = { r1: 'q required', r2: 'q is-required', r3: 'q field-required', r4: 'q question_required', r5: 'q _required_ab12' };
  const plain = { p1: 'q requiredness', p2: 'q required--false', p3: 'q required-false', p4: 'q not-required', p5: 'q optional', p6: 'q required-error', p7: 'q not_required' };
  const r = read(page(Object.entries({ ...marked, ...plain }).map(([id, cls]) => field(cls, id)).join('')));
  for (const id of Object.keys(marked)) assert.equal(byLabel(r, `Question ${id}`).required, true, marked[id]);
  for (const id of Object.keys(plain)) assert.equal(byLabel(r, `Question ${id}`).required, false, plain[id]);
  const note = read(page(entry('<label for="pet">Pet name</label><input type="text" id="pet"><p class="hint">Fields marked <span class="asterisk">*</span> are required</p>')));
  assert.equal(byLabel(note, 'Pet name').required, false, 'a star inside a note');
  const YN = '<div class="_yn"><button type="button" aria-pressed="false">Yes</button><button type="button" aria-pressed="false">No</button></div>';
  const mixed = read(page(`<fieldset><legend class="required">About you</legend><div><label for="nick">Nickname</label><input type="text" id="nick"></div>${YN}</fieldset>`));
  assert.deepEqual([byLabel(mixed, 'Nickname').required, mixed.fields.find((f) => f.widget).required], [false, false], JSON.stringify(mixed.fields));
  const aria = read(page('<fieldset><legend class="required">About you</legend><div><input type="radio" id="w0" name="w"><label for="w0">Day</label><input type="radio" id="w1" name="w"><label for="w1">Night</label></div>'
    + '<div role="radiogroup" aria-label="Shift length"><div role="radio" aria-checked="false">Short</div><div role="radio" aria-checked="false">Long</div></div></fieldset>'));
  assert.deepEqual(aria.fields.filter((f) => f.type === 'radio').map((f) => f.required), [false, false], JSON.stringify(aria.fields));
  const boxes = read(page('<fieldset><legend class="required">About you</legend><div><label>Hobbies</label><label><input type="checkbox" name="hb"> One</label><label><input type="checkbox" name="hb"> Two</label></div>'
    + '<div class="application-question"><div class="text">Anything else?</div><textarea name="more"></textarea></div></fieldset>'));
  assert.equal(boxes.fields.find((f) => f.name === 'hb').groupRequired, false, 'a textarea with no name of its own is a second question, not a write-in');
});

// ---- A chip credited by its label only when that label is one chip's and one planned slot's.

test('a chip is never credited to another slot by a shared label or a partial id', () => {
  const slot = (label, inner, id) => `<div class="upload"><div class="label" id="${id}">${label}</div>${inner}</div>`;
  const chip = (file) => `<div class="chip"><p>${file}</p><button type="button" aria-label="Remove file"></button></div>`;
  const both = read(page(slot('Attach', '', 'upload-label-resume') + slot('Attach', chip('Sample-Resume.pdf'), 'upload-label-cover_letter')));
  const TWO = { fields: [], uploads: [{ label: 'Attach', selector: '#resume', path: '/tmp/out/Sample-Resume.pdf' }, { label: 'Attach', selector: '#cover_letter', path: '/tmp/out/Sample-Cover.pdf' }] };
  const rows = compareRead(TWO, { fields: both.fields }).rows.filter((x) => x.label === 'Attach');
  assert.deepEqual(rows.map((x) => x.status === 'ok'), [false, false], JSON.stringify(rows));
  const token = read(page(slot('Resume', '', 'resume-label') + slot('Cover', chip('Sample-Resume.pdf'), 'upload-label-cover')));
  const lone = compareRead({ fields: [], uploads: [{ label: 'Resume', selector: '#upload', path: '/tmp/out/Sample-Resume.pdf' }] }, { fields: token.fields }).rows.find((x) => x.label === 'Resume');
  assert.notEqual(lone?.status, 'ok', JSON.stringify(lone));
  const own = read(page(slot('Attach', chip('Sample-Resume.pdf'), 'upload-label-other')));
  assert.equal(compareRead({ fields: [], uploads: [{ label: 'Attach', selector: '#cv', path: '/tmp/out/Sample-Resume.pdf' }] }, { fields: own.fields }).rows.find((x) => x.label === 'Attach')?.status, 'ok', 'one chip and one slot labelled Attach');
});

// ---- Read time.

// Half a second on the machine these limits were set on. A slower machine (a shared CI runner) gets a limit scaled by how
// long it takes for fixed fake-DOM work that does not use the read, so the test catches a read that grows about twice as
// costly, not a slow machine. The limit never drops below half a second.
const CALIBRATION_MS = 40;
const readLimitMs = (() => {
  let cached;
  return () => {
    if (cached) return cached;
    const field = (i) => `<div class="field"><label for="c${i}">Question ${i}</label><input type="text" id="c${i}" name="c${i}"></div>`;
    const html = page(`<div class="all">${Array.from({ length: 250 }, (_, i) => field(i)).join('')}</div>`);
    const work = () => { let n = 0; for (let k = 0; k < 20; k++) for (const e of parse(html).querySelectorAll('*')) n += e.textContent.length + e.querySelectorAll('label').length; return n; };
    work();
    const times = Array.from({ length: 5 }, () => { const start = process.hrtime.bigint(); work(); return Number(process.hrtime.bigint() - start) / 1e6; });
    cached = 500 * Math.max(1, Math.min(...times) / CALIBRATION_MS);
    return cached;
  };
})();

test('the read of 250 fields and 40 boxes stays under half a second on this machine', () => {
  const text = Array.from({ length: 250 }, (_, i) => entry(`<label class="${i % 2 ? TITLE : 'question-title'}" for="t${i}">Question ${i}</label><input type="text" id="t${i}" name="t${i}">`)).join('');
  const boxes = Array.from({ length: 4 }, (_, g) => entry(`<label class="${TITLE}">Group ${g}</label>${Array.from({ length: 10 }, (_, i) => `<span><input type="checkbox" id="b${g}-${i}" name="b${g}" value="${i}"><label for="b${g}-${i}">Box ${g}.${i}</label></span>`).join('')}`)).join('');
  const document = parse(page(text + boxes));
  runRead(PAGE_READ_FORM_SCRIPT, document);
  const start = process.hrtime.bigint();
  const r = runRead(PAGE_READ_FORM_SCRIPT, document);
  const ms = Number(process.hrtime.bigint() - start) / 1e6;
  assert.equal(r.fields.length, 290);
  const limit = readLimitMs();
  assert.ok(ms < limit, `read took ${ms.toFixed(0)} ms, limit ${limit.toFixed(0)} ms`);
});

test('the read of unmarked fields with boxes or radio groups stays under half a second on this machine', () => {
  const field = (i) => `<div class="field"><label for="t${i}">Question ${i}</label><input type="text" id="t${i}" name="t${i}"></div>`;
  const boxes = ['a', 'b', 'c', 'd', 'e'].map((p) => `<div class="field"><label>Group ${p}</label>${Array.from({ length: 8 }, (_, i) => `<div><input type="checkbox" id="${p}${i}" name="${p}[]"><label for="${p}${i}">Opt ${i}</label></div>`).join('')}</div>`).join('');
  const radio = (p) => `<div class="q"><p>Radio ${p}</p><span><input type="radio" id="${p}0" name="${p}"><label for="${p}0">Yes</label></span><span><input type="radio" id="${p}1" name="${p}"><label for="${p}1">No</label></span></div>`;
  const pages = [
    [`<div class="all">${Array.from({ length: 250 }, (_, i) => field(i)).join('')}${boxes}</div>`, 290],
    [`<div class="all">${Array.from({ length: 200 }, (_, i) => field(i)).join('')}${Array.from({ length: 40 }, (_, i) => radio(`r${i}`)).join('')}${boxes}</div>`, 280],
  ];
  for (const [body, count] of pages) {
    const times = [];
    for (let i = 0; i < 3; i++) {
      const start = process.hrtime.bigint();
      const r = runRead(PAGE_READ_FORM_SCRIPT, page(body));
      times.push(Number(process.hrtime.bigint() - start) / 1e6);
      assert.equal(r.fields.length, count);
    }
    const limit = readLimitMs();
    assert.ok(Math.min(...times) < limit, `read took ${Math.min(...times).toFixed(0)} ms, limit ${limit.toFixed(0)} ms`);
  }
});

// ---- A file slot's own edge: its title, its required state and the file names shown in it.

// A shallow slot: a title row, then the input's row with a hidden generic "Attach" label beside an Attach button.
const ATTACH_SLOT = (id, title, { titleClass = 'label' } = {}) => `<div class="slot">${title === null ? '' : `<div class="${titleClass}">${title}</div>`}<div><button type="button">Attach</button><label for="${id}" class="visually-hidden">Attach</label><input type="file" id="${id}"></div></div>`;
const KNOWN_CHIP = '<div class="slot"><div class="label">Resume/CV*</div><div class="chip"><span> Sample-Resume.pdf </span><button type="button" aria-label="Remove file"></button></div></div>';
const OWN_SLOT = (cls, id, title) => `<div${cls ? ` class="${cls}"` : ''}>${title === null ? '' : `<div class="label">${title}</div>`}<div><label for="${id}" class="visually-hidden">Attach</label><input type="file" id="${id}"></div></div>`;
const NEIGHBOUR = (cls, inner) => `<div${cls ? ` class="${cls}"` : ''}><div class="label">Resume/CV*</div>${inner}</div>`;
const DELETE_CHIP = '<div><span> Sample-Resume.pdf </span><button type="button">Delete</button></div>';
const MID_UPLOAD = '<div><span> Uploading </span></div>';
const RESUME_FILE = { fields: [{ label: 'Resume/CV', selector: '#resume', kind: 'file', value: '/tmp/out/Sample-Resume.pdf' }] };
const fileOf = (r, sel) => r.fields.find((f) => f.selector === sel);

test('an empty file slot never takes another slot\'s chip, title or file name, however shallow or classless the slot', () => {
  const r = read(page(`<div class="files">${KNOWN_CHIP}<div class="slot"><div class="label">Cover Letter*</div><div><input type="file" id="cover"></div></div></div>`));
  assert.deepEqual(fileOf(r, '#cover')?.files, [], JSON.stringify(r.fields));
  const chip = r.fields.find((f) => f.chip);
  assert.deepEqual([chip?.label, chip?.files], ['Resume/CV*', ['Sample-Resume.pdf']], 'the chip is still read for its own slot');
  const row = compareRead({ fields: [{ label: 'Attach', selector: '#cover', kind: 'file', value: '/tmp/out/Sample-Resume.pdf' }] }, { fields: r.fields }).rows.find((x) => x.label === 'Attach');
  assert.notEqual(row?.status, 'ok', `the empty cover slot is not credited with the resume: ${JSON.stringify(row)}`);
  for (const [name, mine, theirs] of [['classless', '', ''], ['different class lists', 'slot slot--cover', 'slot slot--resume']]) {
    for (const [what, inner] of [['Delete chip', DELETE_CHIP], ['mid-upload', MID_UPLOAD]]) {
      const own = read(page(`<div class="files">${NEIGHBOUR(theirs, inner)}${OWN_SLOT(mine, 'c2', 'Cover Letter*')}</div>`));
      assert.deepEqual([fileOf(own, '#c2').label, fileOf(own, '#c2').required, fileOf(own, '#c2').files], ['Cover Letter*', true, []], `${name}, ${what}: ${JSON.stringify(own.fields)}`);
      const gate = compareRead(RESUME_FILE, { fields: own.fields });
      assert.ok(gate.empty.includes('Cover Letter*'), `${name}, ${what}: the empty cover letter is asked: ${JSON.stringify(gate)}`);
      assert.equal(gate.rows.some((x) => x.label === 'Resume/CV' && x.status === 'ok'), false, `${name}, ${what}: the resume is never credited from the cover slot`);
    }
  }
  const untitled = read(page(`<div class="files">${NEIGHBOUR('', DELETE_CHIP)}${OWN_SLOT('', 'c1', null)}</div>`));
  assert.deepEqual([fileOf(untitled, '#c1').label, fileOf(untitled, '#c1').files], ['Attach', []], JSON.stringify(untitled.fields));
  const beside = read(page(`<div class="files">${KNOWN_CHIP}${ATTACH_SLOT('c3', null)}</div>`));
  assert.deepEqual([fileOf(beside, '#c3').label, fileOf(beside, '#c3').required, fileOf(beside, '#c3').files], ['Attach', false, []], JSON.stringify(beside.fields));
  const uploading = read(page(`<div class="files"><div class="slot"><div class="label">Resume/CV*</div><div class="upload-progress"><span> Uploading </span></div></div>${ATTACH_SLOT('c4', null)}</div>`));
  assert.deepEqual([fileOf(uploading, '#c4').label, fileOf(uploading, '#c4').required], ['Attach', false], 'an untitled slot beside a repeated titled slot keeps its own label');
  const section = read(page(`<div class="section"><div class="title">Documents</div>${OWN_SLOT('slot', 's1', 'Resume*')}</div>`));
  assert.deepEqual([fileOf(section, '#s1').label, fileOf(section, '#s1').required], ['Resume*', true], 'a section heading never hides the slot\'s own title');
  for (const cls of ['row', 'col']) {
    const rows = read(page(`<div class="slot"><div class="${cls}"><div class="label">Resume/CV*</div></div><div class="${cls}"><label for="r1" class="visually-hidden">Attach</label><input type="file" id="r1"></div></div>`));
    assert.deepEqual([fileOf(rows, '#r1').label, fileOf(rows, '#r1').required], ['Resume/CV*', true], `${cls}: a title row and an input row sharing a class`);
  }
});

test('a file input labelled only "Attach", "Upload", "Choose file" or "Browse" takes its label and required state from its own slot title', () => {
  const live = read(page(SLOT_INPUT('resume', 'Resume/CV*') + SLOT_INPUT('cover_letter', 'Cover Letter'))).fields.filter((f) => f.type === 'file');
  assert.deepEqual(live.map((f) => [f.selector, f.label, f.required]), [['#resume', 'Resume/CV*', true], ['#cover_letter', 'Cover Letter', false]]);
  const marked = read(page(`<div class="files">${ATTACH_SLOT('folio', 'Portfolio', { titleClass: 'label title _required_q7' })}${ATTACH_SLOT('extra', 'Other files', { titleClass: 'label not-required' })}`
    + `${ATTACH_SLOT('more', 'More files', { titleClass: 'label requiredness' })}${ATTACH_SLOT('star', 'Writing sample <span>*</span> <span class="hint">(max 5 MB)</span>')}</div>`)).fields;
  assert.deepEqual(marked.filter((f) => f.type === 'file').map((f) => [f.selector, f.required]), [['#folio', true], ['#extra', false], ['#more', false], ['#star', true]], JSON.stringify(marked));
  for (const word of ['Upload', 'choose file', 'BROWSE']) {
    const r = read(page(`<div class="slot"><div class="label">Transcript*</div><div><label for="tr">${word}</label><input type="file" id="tr"></div></div>`)).fields;
    assert.deepEqual([r[0].label, r[0].required], ['Transcript*', true], word);
  }
  const own = read(page('<div class="slot"><div class="label">Resume/CV*</div><div><label for="cv2">Attach your resume</label><input type="file" id="cv2"></div></div>')).fields;
  assert.equal(own[0].label, 'Attach your resume', 'a label that says more than the generic word is kept');
  const two = read(page(`<div class="files">${ATTACH_SLOT('a1', 'Resume/CV*')}${ATTACH_SLOT('b1', null)}</div>`)).fields;
  assert.deepEqual(two.map((f) => [f.selector, f.label, f.required]), [['#a1', 'Resume/CV*', true], ['#b1', 'Attach', false]], 'never a neighbour slot\'s title');
  const slot = (extra, hint = '') => page(`<div class="field-wrapper"><div class="file-upload">${SLOT_LABEL('resume', 'Resume/CV*')}<div class="file-upload__wrapper">${hint}<div class="button-container">`
    + `<button type="button" class="btn">Attach</button>${extra}<label for="resume" class="visually-hidden">Attach</label><input type="file" id="resume"></div></div></div></div>`);
  for (const [name, html] of [['Dropbox button', slot('<button type="button" class="btn"><span class="btn-label">Dropbox</span></button>')], ['accepted-types hint', slot('', '<p class="upload-label-hint">Accepted file types: pdf, doc, docx, txt, rtf</p>')]]) {
    const f = fileOf(read(html), '#resume');
    assert.deepEqual([f.label, f.required], ['Resume/CV*', true], `${name}: ${JSON.stringify(f)}`);
  }
  for (const title of ['Resume/CV (PDF, DOCX)*', 'Resume/CV (.pdf, .docx)*']) {
    const f = fileOf(read(page(SLOT_INPUT('resume', title))), '#resume');
    assert.deepEqual([f.label, f.required, f.files], [title, true, []], JSON.stringify(f));
    assert.ok(compareRead({ fields: [] }, { fields: [f] }).empty.includes(title), `${title} is asked while empty`);
  }
});

test('an empty required resume in a slot labelled "Attach" is planned as the required resume upload and asked by the gate', async () => {
  const fields = read(page(SLOT_INPUT('resume', 'Resume/CV*') + SLOT_INPUT('cover_letter', 'Cover Letter'))).fields;
  const r = sessionRoot({ plan: (dir) => ({ ...PLAN(dir), fields: [], uploads: [], unknown: [], consents: [], session: undefined }) });
  try {
    const file = join(r.root, 'read.json');
    writeFileSync(file, JSON.stringify({ url: FORM_URL, form: '#form', submit: 'button[type=submit]', submitText: 'Submit Application', fields }));
    assert.equal(await r.run(['import-read', '--read', file, '--batch-id', BATCH, '--item', '1']), 0, r.lines.join('\n'));
    const plan = r.read();
    const slots = plan.fields.filter((f) => (f.kind ?? f.type) === 'file').map((f) => [f.selector, f.label, f.key, f.required]);
    assert.deepEqual(slots, [['#resume', 'Resume/CV*', 'upload.resume', true], ['#cover_letter', 'Cover Letter', 'upload.cover_letter', false]], JSON.stringify(slots));
    assert.deepEqual(plan.uploads.map((u) => u.selector), ['#resume'], 'the resume is planned for upload');
  } finally {
    r.cleanup();
  }
  const gate = compareRead({ fields: [] }, { fields });
  assert.ok(gate.empty.includes('Resume/CV*'), `the gate lists the empty resume as required, empty: ${JSON.stringify(gate.empty)}`);
  assert.equal(gate.empty.includes('Cover Letter'), false, 'the optional cover letter is not asked');
});

const FLAT = page('<div class="files"><div class="label">Resume/CV*</div><span> Sample-Resume.pdf </span><button type="button">Delete</button>'
  + '<div class="label">Cover Letter*</div><label for="x4" class="visually-hidden">Attach</label><input type="file" id="x4"></div>');
const THREE = (req) => page('<div><div><div class="label">Cover Letter*</div><div><span> Uploading </span></div></div>'
  + '<div><div class="label">Resume/CV*</div><div><span> Sample-Resume.pdf </span><button type="button">Delete</button></div></div>'
  + `<div><div><label for="x5" class="visually-hidden">Attach</label><input type="file" id="x5"${req ? ' aria-required="true"' : ''}></div></div></div>`);

test('a file name two slots could claim is credited to none: the slot reads no file, is marked ambiguous and is never passed', () => {
  for (const [name, html, sel] of [['flat', FLAT, '#x4'], ['three slots', THREE(false), '#x5'], ['three slots, aria-required', THREE(true), '#x5']]) {
    const r = read(html);
    const f = fileOf(r, sel);
    assert.deepEqual([f.files, f.fileAmbiguous], [[], true], `${name}: ${JSON.stringify(r.fields)}`);
    const attach = compareRead({ fields: [{ label: 'Attach', selector: '#resume', kind: 'file', value: '/tmp/out/Sample-Resume.pdf' }] }, { fields: r.fields });
    assert.ok(attach.empty.includes(f.label), `${name}: the empty slot is asked: ${JSON.stringify(attach)}`);
    assert.equal(attach.ok, false, name);
    const planned = compareRead({ fields: [{ label: f.label, selector: sel, kind: 'file', value: '/tmp/out/Sample-Resume.pdf' }] }, { fields: r.fields });
    const row = planned.rows.find((x) => x.label === f.label);
    assert.ok(row && row.status !== 'ok', `${name}: the planned slot is listed, never ok: ${JSON.stringify(planned)}`);
    assert.equal(planned.ok, false, name);
  }
  const one = read(page('<div class="slot"><div class="label">Resume/CV*</div><div><span> Sample-Resume.pdf </span><label for="o1" class="visually-hidden">Attach</label><input type="file" id="o1"></div></div>')).fields;
  assert.deepEqual([one[0].files, one[0].fileAmbiguous], [['Sample-Resume.pdf'], undefined], 'a name shown once in its own slot is credited');
  const two = read(page('<div class="files"><div class="slot"><div class="label">Resume/CV*</div><div><span> Sample.pdf </span><label for="t1" class="visually-hidden">Attach</label><input type="file" id="t1"></div></div>'
    + '<div class="slot"><div class="label">Cover Letter</div><div><span> Sample.pdf </span><label for="t2" class="visually-hidden">Attach</label><input type="file" id="t2"></div></div></div>')).fields;
  assert.deepEqual(two.map((f) => [f.selector, f.files, f.fileAmbiguous]), [['#t1', ['Sample.pdf'], undefined], ['#t2', ['Sample.pdf'], undefined]], 'the same name in two slots\' own texts is two credits');
});

test('record lists an empty optional file slot no plan field holds as an ok row that never fails a passing record; a required one asks', async () => {
  const file = (label, required) => ({ selector: '#up1', label, type: 'file', required, files: [] });
  const opt = compareRead({ fields: [] }, { fields: [file('Attach', false)] });
  assert.deepEqual(opt.rows.map((x) => [x.label, x.status]), [['Attach', gateMod.FILE_EMPTY_OPTIONAL]], JSON.stringify(opt));
  assert.deepEqual([opt.ok, opt.empty], [true, []]);
  assert.equal(gateMod.FILE_EMPTY_OPTIONAL, 'file slot, empty: check whether required');
  const req = compareRead({ fields: [] }, { fields: [file('Resume/CV*', true)] });
  assert.deepEqual([req.rows.map((x) => [x.label, x.status]), req.empty], [[['Resume/CV*', 'required, empty']], ['Resume/CV*']]);
  const planned = compareRead({ fields: [{ label: 'Attach', selector: '#up1', kind: 'file', value: '/tmp/out/Sample-Resume.pdf' }] }, { fields: [file('Attach', false)] });
  assert.equal(planned.rows.length, 1, JSON.stringify(planned));
  assert.notEqual(planned.rows[0].status, 'ok', 'a planned upload the slot does not hold is not ok');
  const r = sessionRoot({ plan: (dir) => ({ ...PLAN(dir), fields: [], uploads: [], unknown: [], consents: [], session: undefined }) });
  try {
    const text = { selector: '#t1', label: 'A synthetic optional note', type: 'text', required: false, value: '' };
    const record = async (fields) => {
      const f = join(r.root, 'gate-read.json');
      writeFileSync(f, JSON.stringify({ url: FORM_URL, form: '#form', submit: 'button[type=submit]', submitText: 'Submit Application', fields }));
      const said = [];
      const code = await gateMain(['record', '--batch-id', BATCH, '--item', '1', '--read', f, '--root', r.root], { env: {}, say: (l) => said.push(String(l)) });
      return { code, said };
    };
    const base = await record([text]);
    const withOpt = await record([text, file('Attach', false)]);
    assert.equal(withOpt.code, base.code, `${base.said.join('\n')}\n----\n${withOpt.said.join('\n')}`);
    assert.ok(withOpt.said.some((l) => l.startsWith('| Attach |') && l.includes(gateMod.FILE_EMPTY_OPTIONAL)), withOpt.said.join('\n'));
    const withReq = await record([text, file('Resume/CV*', true)]);
    assert.equal(withReq.code, EXIT.needsUser, withReq.said.join('\n'));
  } finally {
    r.cleanup();
  }
});
