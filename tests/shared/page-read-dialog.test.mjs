// The in-page form read on an application shown in a modal with no <form> (an Easy Apply dialog), run in the fake DOM
// (tests/helpers/fake-dom.mjs, no browser): the modal is the form, so the page around it is not read; a radio question
// and its options, and a typeahead's label, come from the text shown beside them; a file input the upload hook parked is
// read with its tag and never planned. Every other page reads as before: a cookie, newsletter or survey dialog never
// hides a page's own fields, and hint text never replaces a question. Synthetic fixtures only.
//
// Run:  node --test tests/shared/page-read-dialog.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { saveDecision } from '../../lib/shared/answer-rules.mjs';
import { PAGE_READ_FORM_SCRIPT, formReadFromPage, pageFillScript } from '../../lib/shared/page-read-form.mjs';
import { resolveFields } from '../../scripts/fill-plan.mjs';
import { InputNode, Node, parse, runRead } from '../helpers/fake-dom.mjs';

const fixture = (name) => readFileSync(new URL(`../fixtures/page-read/${name}`, import.meta.url), 'utf8');
// Through JSON, as a session hands the read over (and out of the vm realm, so deepEqual compares plain arrays).
const plain = (v) => JSON.parse(JSON.stringify(v));
const read = (page) => plain(runRead(PAGE_READ_FORM_SCRIPT, page));
const labels = (r) => r.fields.map((f) => f.label);
const EVENINGS = 'Can you work evenings at the harbor site?*';
const FORKLIFT = 'Do you hold a forklift permit?*';
const SHIFT = 'Which shift suits you best?*';
// A group whose own question the read did not find is asked: no saved answer, rule or key fills it, and no answer to it
// is saved (it holds for that form only).
const isAsked = (f) => {
  const answers = { work_authorization: 'Yes', requires_sponsorship: 'No', questions: { yes: 'Yes' } };
  const { fields, unknown } = resolveFields({ fields: [{ ...f }] }, { answers });
  return fields[0].value === undefined && unknown.includes(f.label) && saveDecision({ label: f.label, type: f.type, options: f.options, questionRead: f.questionRead, value: 'Yes' }).action === 'refused';
};
const unread = (name) => `(radio group ${name}, question not read)`;
// The questions step with each question in its own block, as the modal groups them: the line before each fieldset then
// shares its block with nothing but that group, so it names the group.
const ownBlocks = (html) => html.replace('<p>Can you work evenings', '<div><p>Can you work evenings')
  .replace('</fieldset>\n   <p>Do you hold', '</fieldset></div>\n   <div><p>Do you hold')
  .replace('</fieldset>\n   <div><label for="q3">', '</fieldset></div>\n   <div><label for="q3">');

const fill = (document, fields) => plain(vm.runInNewContext(pageFillScript(fields), { document, window: {}, Event: class {}, HTMLInputElement: InputNode, HTMLSelectElement: Node, HTMLTextAreaElement: Node }));

test('dialog read: an open application modal is the form; the page around it is not read and its Easy Apply is no submit', () => {
  const r = read(fixture('easy-apply-questions.html'));
  // Both questions and the select share one block, so the line before a fieldset may be another field's: each group is
  // asked under its question-not-read name, never filled or saved.
  assert.deepEqual(labels(r), [unread('q1'), unread('q2'), SHIFT]);
  for (const g of r.fields.slice(0, 2)) {
    assert.equal(g.questionRead, false, g.label);
    assert.equal(g.required, true, `${g.label}: its own "*" still marks it required`);
    assert.ok(isAsked(g), g.label);
  }
  assert.equal(r.form, '#dlg');
  assert.equal(r.submit, null, 'Back and Review submit nothing');
  const last = read(fixture('easy-apply-questions.html').replace('<span>Review</span>', '<span>Submit application</span>'));
  assert.equal(last.submitText, 'Submit application');
});

test('dialog read: with each question in its own block, the text before each fieldset names its group as before', () => {
  const r = read(ownBlocks(fixture('easy-apply-questions.html')));
  assert.deepEqual(labels(r), [EVENINGS, FORKLIFT, SHIFT]);
  assert.deepEqual(r.fields.slice(0, 2).map((f) => [f.questionRead, f.required, f.options]), [[undefined, true, ['Yes', 'No']], [undefined, true, ['Yes', 'No']]]);
  assert.equal(r.form, '#dlg');
});

test('dialog read: radio options are the text beside each radio, the question is the text before the fieldset', () => {
  const r = read(fixture('easy-apply-questions.html'));
  const [evenings, forklift, shift] = r.fields;
  assert.deepEqual([evenings.type, evenings.options, evenings.required, evenings.checked, evenings.text], ['radio', ['Yes', 'No'], true, false, '']);
  assert.deepEqual([forklift.options, forklift.required, forklift.checked, forklift.text], [['Yes', 'No'], true, true, 'No']);
  assert.deepEqual([shift.type, shift.options], ['select', ['Day', 'Night']]);
});

test('dialog read: a question with no mark, or only the radios\' shared aria-label, never takes another field\'s label', () => {
  const html = fixture('easy-apply-questions.html');
  // In the shared block no candidate passes (the radios' shared aria-label is no candidate either), so the group is asked
  // under its question-not-read name: never the select's label after it, never filled or saved.
  const bare = read(html.replaceAll('permit?*</p>', 'permit</p>').replaceAll('permit?"', 'permit"'));
  assert.deepEqual([bare.fields[1].label, bare.fields[1].questionRead], [unread('q2'), false], 'no mark');
  const gone = read(html.replace('<p>Do you hold a forklift permit?*</p>', ''));
  assert.deepEqual([gone.fields[1].label, gone.fields[1].questionRead], [unread('q2'), false], 'only the shared aria-label');
  const shown = read(html.replace('permit?*</p>', 'permit</p>').replaceAll(' aria-label="Do you hold a forklift permit?"', ''));
  assert.deepEqual([shown.fields[1].label, shown.fields[1].options], [unread('q2'), ['Yes', 'No']], 'not the label of the select after it');
  for (const r of [bare, gone, shown]) {
    assert.ok(!labels(r).slice(0, 2).includes(SHIFT));
    assert.ok(isAsked(r.fields[1]));
  }
  // In its own block the text before the fieldset names the group again.
  const own = ownBlocks(html);
  assert.equal(read(own.replaceAll('permit?*</p>', 'permit</p>').replaceAll('permit?"', 'permit"')).fields[1].label, 'Do you hold a forklift permit');
  assert.deepEqual(read(own.replace('permit?*</p>', 'permit</p>').replaceAll(' aria-label="Do you hold a forklift permit?"', '')).fields[1].options, ['Yes', 'No']);
});

test('dialog fill: the fill picks the radio whose shown option equals the plan value, as the read names it', () => {
  const document = parse(fixture('easy-apply-questions.html'));
  assert.deepEqual(fill(document, [{ label: EVENINGS, selector: '#q1-a', kind: 'radio', value: 'No' }, { label: FORKLIFT, selector: '#q2-b', kind: 'radio', value: 'Yes' }]), { filled: [EVENINGS, FORKLIFT], skipped: [] });
  assert.deepEqual(['q1-a', 'q1-b', 'q2-a', 'q2-b'].map((id) => document.getElementById(id).checked), [false, true, true, false]);
  const after = read(document);
  assert.deepEqual(after.fields.slice(0, 2).map((f) => f.text), ['No', 'Yes']);
});

test('radio options: an aria-label or aria-labelledby of its own names a radio in the read and the fill', () => {
  const html = `<html><body><form id="f"><fieldset><legend>Preferred start?</legend>
<span id="s1">Spring</span><span id="s2">Autumn</span>
<input type="radio" name="start" id="a" value="x1" aria-labelledby="s1"><input type="radio" name="start" id="b" value="x2" aria-labelledby="s2">
</fieldset></form></body></html>`;
  const document = parse(html);
  assert.deepEqual(read(document).fields[0].options, ['Spring', 'Autumn']);
  assert.deepEqual(fill(document, [{ label: 'Preferred start?', selector: '#a', kind: 'radio', value: 'Autumn' }]).skipped, []);
  assert.equal(read(document).fields[0].text, 'Autumn');
});

test('dialog read: a typeahead that names itself only by its placeholder is labelled by the question before it', () => {
  const r = read(fixture('easy-apply-step1.html'));
  assert.deepEqual(labels(r), ['Given name*', 'Family name*', 'Phone number', 'City you live in*']);
  const city = r.fields[3];
  assert.deepEqual([city.type, city.required], ['combobox', true]);
  assert.equal(r.submit, null, 'Next submits nothing');
});

test('field labels: a heading, a hint or an explicit aria-label keeps its place; only a question replaces a placeholder', () => {
  const r = read(`<html><body><form>
<div><h2>Ready to start?</h2><input type="text" id="a" placeholder="Nickname"></div>
<div><p>Please read our policy first.</p><input type="text" id="b" aria-label="Pronunciation" placeholder="Say it"></div>
<div><p>Do you agree?</p><input type="checkbox" id="c" aria-label="I confirm the details above"></div>
<div><span class="field-label">Portfolio name</span><p>Optional</p><input type="text" id="d" placeholder="Type here"></div>
<div><label for="f">Desk number*</label><div><input type="text" id="e" placeholder="Floor"></div></div><div><input type="text" id="f"></div>
</form></body></html>`);
  assert.deepEqual(labels(r), ['Nickname', 'Pronunciation', 'I confirm the details above', 'Portfolio name', 'Floor', 'Desk number*']);
});

test('radio question: hint text before a labelled group never replaces its label; the label of another field is never taken', () => {
  const r = read(`<html><body><form>
<div><label class="q-label">Do you need a parking space?*</label><p>Select one</p><div role="group"><label><input type="radio" name="park" value="Yes">Yes</label><label><input type="radio" name="park" value="No">No</label></div></div>
<div><p>Can you lift a crate?</p><fieldset><label><input type="radio" name="lift" value="Yes">Yes</label><label><input type="radio" name="lift" value="No">No</label></fieldset><label for="why">Why this harbor?*</label><textarea id="why"></textarea></div>
</form></body></html>`);
  // The hint between the label and the options could be the group's own question, and the lift question shares its block
  // with the text box's label: both groups are asked, never named by the hint or the other field's label.
  assert.deepEqual(labels(r), [unread('park'), unread('lift'), 'Why this harbor?*']);
  assert.equal(r.fields[0].required, true, 'the label\'s "*" still marks the parking group required');
  for (const g of r.fields.slice(0, 2)) {
    assert.equal(g.questionRead, false, g.label);
    assert.ok(isAsked(g), g.label);
  }
});

test('dropdown button: the text before its group never replaces its own aria-label', () => {
  const r = read(`<html><body><form><input type="text" id="n" aria-label="Name">
<div><p>Where do you live?</p><fieldset><button type="button" aria-haspopup="listbox" aria-label="Region">Select One</button></fieldset></div></form></body></html>`);
  assert.deepEqual(labels(r), ['Name', 'Region']);
});

// A page whose application has no <form>, with one more dialog (and one more element) beside it.
const formless = (dialog, extra = '') => `<html><body><div id="app">
<div><label for="g">Given name*</label><input type="text" id="g"></div><div><label for="m">Email*</label><input type="email" id="m"></div>
<button type="button">Submit application</button>${extra}</div>${dialog}</body></html>`;
const BOXES = '<div><input type="checkbox" id="k1"><label for="k1">Statistics</label></div><div><input type="checkbox" id="k2"><label for="k2">Marketing</label></div>';
const FRAME = '<iframe src="https://forms.example.com/embed/application"></iframe>';

test('form-less page: a hidden dialog, a consent manager, a newsletter or a survey is never the form', () => {
  const dialogs = {
    hidden: `<div role="dialog" aria-modal="true" hidden>${BOXES}<button type="button">Next</button></div>`,
    'display none': `<div style="display:none"><div role="dialog" aria-modal="true">${BOXES}<button type="button">Next</button></div></div>`,
    consent: `<div role="dialog" aria-modal="true" id="onetrust-pc">${BOXES}<button type="button">Next</button></div>`,
    'consent by class': `<div role="dialog" aria-modal="true" class="x CookieBox">${BOXES}<button type="button">Next</button></div>`,
    newsletter: '<dialog open><input type="email" aria-label="Your email"><button type="button">Subscribe</button></dialog>',
    survey: '<dialog open><input type="text" aria-label="How did we do?"><button type="button">Send answers</button></dialog>',
    closed: `<dialog>${BOXES}<button type="button">Next</button></dialog>`,
  };
  for (const [name, dialog] of Object.entries(dialogs)) {
    const r = read(formless(dialog, FRAME));
    assert.deepEqual(labels(r).slice(0, 2), ['Given name*', 'Email*'], name);
    assert.equal(r.submitText, 'Submit application', name);
    assert.equal(r.form, null, name);
    assert.deepEqual(r.unreadFrames?.map((u) => u.host), ['forms.example.com'], name);
  }
});

test('dialog read: an employer whose name holds a consent word keeps the modal as the form', () => {
  for (const employer of ['Crumble Cookie Works', 'Trustee Partners', 'Consent Labs']) {
    const r = read(fixture('easy-apply-step1.html').replace('Northwind Harbor Labs', employer).replace('aria-labelledby="dlg-title"', `aria-labelledby="dlg-title" aria-label="Apply to ${employer}"`));
    assert.equal(r.form, '#dlg', employer);
    assert.equal(r.fields.length, 4, employer);
  }
});

test('dialog read: a page with a form keeps that form; a frame beside a modal stays unread', () => {
  const withForm = read(fixture('easy-apply-step1.html').replace('<main>', '<main><form id="real"><label for="z">Badge name</label><input type="text" id="z"></form>'));
  assert.deepEqual([withForm.form, labels(withForm)], ['#real', ['Badge name']]);
  const framed = read(fixture('easy-apply-step1.html').replace('</main>', `${FRAME}</main>`));
  assert.deepEqual(framed.unreadFrames?.map((u) => u.host), ['forms.example.com']);
  assert.equal(framed.skippedFrames, undefined);
});

test('dialog read: the parked upload is read with the modal and its tag, the page\'s own file input is not, and neither is planned', () => {
  const document = parse(fixture('easy-apply-resume.html'));
  const empty = read(document).fields.filter((f) => f.type === 'file');
  assert.deepEqual(empty.map((f) => [f.parked, f.files]), [['batch-a#1', []]], 'a file name shown on the page is not its upload');
  document.getElementById('parked').files = [{ name: 'robin-sample-harbor.pdf' }];
  const r = read(document);
  assert.deepEqual(r.fields.map((f) => [f.type, f.text, f.files]), [['radio', 'robin-sample-harbor.pdf', undefined], ['file', '', ['robin-sample-harbor.pdf']]]);
  const planned = formReadFromPage(r);
  assert.deepEqual(planned.problems, []);
  assert.deepEqual(planned.read.fields.map((f) => f.type), ['radio']);
  document.getElementById('parked').setAttribute('disabled', '');
  assert.deepEqual(read(document).fields.map((f) => f.type), ['radio']);
});

const modal = (inner, button = 'Next') => `<html><body><main><select id="lang" aria-label="Page language"><option value="en" selected>English</option></select><input type="file" id="page-own"></main>
<dialog open id="dlg">${inner}<button type="button"><span>${button}</span></button></dialog></body></html>`;

test('dialog read: a step with no field is still the form when only an application shows its button, and it asks nothing', () => {
  for (const [button, submitText] of [['Upload resume', ''], ['Review', ''], ['Submit application', 'Submit application']]) {
    const r = read(modal('<p>Check your details</p>', button));
    assert.deepEqual([r.form, r.fields, r.bareStep, r.submitText], ['#dlg', [], true, submitText], button);
    const planned = formReadFromPage(r);
    assert.deepEqual([planned.problems, planned.read?.fields], [[], []], button);
  }
  for (const button of ['Next', 'Close']) {
    const r = read(modal('<p>Welcome</p>', button));
    assert.deepEqual([r.form, labels(r).length, r.bareStep], [null, 2, undefined], `${button}: a dialog with no field and no such button hides nothing`);
  }
  assert.ok(formReadFromPage({ host: 'forms.example.com', fields: [] }).problems.length, 'any other read with no field is no page read');
});

test('dialog read: a parked upload on a step with no field is read, and the step still asks nothing', () => {
  const html = modal('<p>Add a resume</p>', 'Upload resume').replace('</body>', '<input type="file" data-co-parked="batch-a#1" hidden></body>');
  const r = read(html);
  assert.deepEqual([r.fields.map((f) => f.parked), r.bareStep], [['batch-a#1'], true]);
  assert.deepEqual(formReadFromPage(r).read?.fields, []);
});

test('dialog read: a file name that is only text beside an empty input is marked fromText; an attached file is not', () => {
  const html = modal('<div><p>robin-sample-harbor.pdf </p><label for="u">Resume</label><input type="file" id="u"></div>');
  const shown = read(html).fields[0];
  assert.deepEqual([shown.files, shown.fromText], [['robin-sample-harbor.pdf'], true]);
  const document = parse(html);
  document.getElementById('u').files = [{ name: 'robin-sample-harbor.pdf' }];
  const attached = read(document).fields[0];
  assert.deepEqual([attached.files, attached.fromText], [['robin-sample-harbor.pdf'], undefined]);
});

test('form-less page: a tour whose one box turns the tour off never hides the page\'s own fields', () => {
  for (const words of ['Do not show again', "Don't show this again", 'Never ask me again']) {
    const r = read(formless(`<div role="dialog" aria-modal="true" id="tour"><p>Welcome</p><input type="checkbox" id="no"><label for="no">${words}</label><button type="button">Next</button></div>`));
    assert.equal(r.form, null, words);
    assert.deepEqual(labels(r).slice(0, 2), ['Given name*', 'Email*'], words);
  }
});

test('field labels: a note about the form is never the question of a field', () => {
  const radios = '<fieldset><label><input type="radio" name="a" value="Yes">Yes</label><label><input type="radio" name="a" value="No">No</label></fieldset>';
  for (const note of ['Required fields are marked *', 'Fields marked * are required*', '* indicates a required field', 'Required*', 'Not sure?']) {
    const group = read(`<html><body><form><div><div><label>Do you need sponsorship?</label></div><p>${note}</p>${radios}<input type="text" id="t" aria-label="Detail"></div></form></body></html>`);
    // The note between the label and the options leaves the group asked: never named by the note, never filled or saved.
    assert.deepEqual(labels(group), [unread('a'), 'Detail'], note);
    assert.ok(isAsked(group.fields[0]), note);
    const box = read(`<html><body><form><div><p>${note}</p><input type="text" id="t" placeholder="First name"></div></form></body></html>`);
    assert.deepEqual([labels(box), box.fields[0].required], [['First name'], false], note);
  }
  const asked = read('<html><body><form><div><p>Which field of study is required for this role?</p><input type="text" id="t" placeholder="Type here"></div></form></body></html>');
  assert.equal(asked.fields[0].label, 'Which field of study is required for this role?', 'a question that names a required field is still a question');
});

test('field labels: a question that holds the words of a note is still the question', () => {
  for (const q of ['Field of study (required)*', 'Security questions (required)*', 'Mandatory field trip availability *', 'Not sure about relocation? Tell us *', 'Required: work permit*']) {
    const r = read(`<html><body><form><div><p>${q}</p><fieldset><label><input type="radio" name="a" value="Yes">Yes</label><label><input type="radio" name="a" value="No">No</label></fieldset></div></form></body></html>`);
    assert.deepEqual([labels(r), r.fields[0].required], [[q], true], q);
  }
});
