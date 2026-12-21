// A radio or pressed-state group is named only by a question of its own, never by the label of a neighbouring field of
// any kind (hidden, disabled, a rich-text editor, a canvas, a file chip whatever its button says, a custom select behind
// a named hidden input, a combobox, a listbox button, plain buttons, an iframe, a spinbutton), before or after it. With
// no question of its own it is named "(radio group NAME, question not read)" with questionRead: false, so no answer is
// saved under it or filled into it and it is asked; its own plain-text question still marks it required. Synthetic DOM
// shapes and fake data only; every session runs on a temp --root.
//
// Run:  node --test --test-concurrency=1 tests/shared/radio-own-question.test.mjs

import { test } from 'node:test';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as gate from '../../scripts/apply-gate.mjs';
import { resolveFields } from '../../scripts/fill-plan.mjs';
import { questionNotRead, saveDecision } from '../../lib/shared/answer-rules.mjs';
import { assembleParts } from '../../lib/shared/page-capture.mjs';
import { PAGE_READ_FORM_SCRIPT, formReadFromPage, pageFillScript } from '../../lib/shared/page-read-form.mjs';
import { checkSessionAnswer } from '../../lib/shared/session-answer.mjs';
import { Node, computedStyle, parse, runRead } from '../helpers/fake-dom.mjs';
import { BATCH, PLAN, URL as FORM_URL, sessionRoot } from '../helpers/session-fill-fixture.mjs';

const read = (html) => JSON.parse(JSON.stringify(runRead(PAGE_READ_FORM_SCRIPT, html)));
// The read of a document the page fill changed, so the record sees what the fill did.
const readDocument = (document) => JSON.parse(JSON.stringify(vm.runInNewContext(PAGE_READ_FORM_SCRIPT, { document, window: {}, location: { hostname: '127.0.0.1', pathname: '/fixture/form', href: 'http://127.0.0.1/fixture/form' }, getComputedStyle: computedStyle, URL })));
const page = (body) => `<html><body><form id="f">${body}<button type="submit">Submit application</button></form></body></html>`;
const formPage = (body) => page(`<div class="field"><label for="fn">First Name *</label><input type="text" id="fn" required></div>${body}`);
const radios = (n) => `<input type="radio" id="${n}y" name="${n}" value="Yes"><label for="${n}y">Yes</label><input type="radio" id="${n}n" name="${n}" value="No"><label for="${n}n">No</label>`;
const wrapped = (n) => `<label><input type="radio" id="${n}y" name="${n}" value="Yes"> Yes</label><label><input type="radio" id="${n}n" name="${n}" value="No"> No</label>`;
const OPTION_STYLES = { for: radios, wrap: wrapped };
const unread = (name) => `(radio group ${name}, question not read)`;

const SPONSOR = 'Will you now or in the future require visa sponsorship?';
const AUTHORIZED = 'Are you legally authorized to work in the United States?';
const WHY = 'Why do you want to work here?';
const RESUME = 'Resume/CV *';
const SIGN = 'Signature of the applicant';
const RELOCATE = 'Are you open to relocation for this role?';
const YEARS = 'Years of experience';
// Each neighbour: another field, whose label must never name the group. The first seven have a control the read lists
// or knows; the rest have one it does not list, which still counts as another field.
const NEIGHBOURS = {
  hiddenSelect: [SPONSOR, `<div style="display:none"><label for="nb">${SPONSOR}</label><select id="nb"><option>Yes</option><option>No</option></select></div>`],
  hiddenText: [AUTHORIZED, `<div style="display:none"><label for="nb">${AUTHORIZED}</label><input type="text" id="nb"></div>`],
  disabled: [RELOCATE, `<div><label for="nb">${RELOCATE}</label><input type="text" id="nb" disabled></div>`],
  rich: [WHY, `<label for="nb">${WHY}</label><div id="nb" contenteditable="true" role="textbox"></div>`],
  richLabelledBy: [WHY, `<div class="col"><label id="nb-l">${WHY}</label><div contenteditable="true" role="textbox" aria-labelledby="nb-l"></div></div>`],
  chip: [RESUME, `<div class="label">${RESUME}</div><div class="chip"><span>Sample-Resume.pdf</span><button type="button">Remove file</button></div>`],
  canvas: [SIGN, `<div><label>${SIGN}</label><canvas></canvas></div>`],
  namedHidden: [SPONSOR, `<div class="label">${SPONSOR}</div><input type="hidden" name="sp_value"><div class="custom-select">Select...</div>`],
  combobox: [SPONSOR, `<div class="label">${SPONSOR}</div><div role="combobox" tabindex="0" aria-expanded="false">Select...</div>`],
  listboxButton: [AUTHORIZED, `<div class="label">${AUTHORIZED}</div><div role="button" aria-haspopup="listbox" tabindex="0">Select One</div>`],
  plainButtons: [SPONSOR, `<div class="label">${SPONSOR}</div><div class="yn"><button type="button">Yes</button><button type="button">No</button></div>`],
  iframe: [SPONSOR, `<label>${SPONSOR}</label><iframe src="about:blank" width="300" height="40"></iframe>`],
  chipDelete: [RESUME, `<div class="label">${RESUME}</div><div class="chip"><span>Sample-Resume.pdf</span><button type="button" aria-label="Delete">x</button></div>`],
  chipIcon: [RESUME, `<div class="label">${RESUME}</div><div class="chip"><span>Sample-Resume.pdf</span><span class="icon-x" role="button" tabindex="0"></span></div>`],
  spinbutton: [YEARS, `<div class="label">${YEARS}</div><div role="spinbutton" tabindex="0" aria-valuenow="0"></div>`],
};
// The group's own question as plain text (no label element), so a neighbour's label is the only label in reach.
const QUESTIONS = [['p', 'Are you a U.S. citizen? *'], ['h4', 'Are you a protected veteran?'], ['div', 'Are you 18 years of age or older?']];
const PLACES = {
  inBefore: (nb, g) => `<div class="q">${nb}${g}</div>`,
  inAfter: (nb, g) => `<div class="q">${g}${nb}</div>`,
  sibBefore: (nb, g) => `<div class="section">${nb}<div class="q">${g}</div></div>`,
  sibAfter: (nb, g) => `<div class="section"><div class="q">${g}</div>${nb}</div>`,
};

test('radio group: the probe shapes A-D: each group reads as a group whose question is not read, never with the neighbour\'s label', () => {
  const shapes = {
    A: [SPONSOR, true, `<div class="q"><p>Are you a U.S. citizen? *</p>${radios('cit')}<div style="display:none"><label for="sp">${SPONSOR}</label><select id="sp"><option>Yes</option><option>No</option></select></div></div>`],
    B: [AUTHORIZED, false, `<div class="q"><h4>Are you a protected veteran?</h4>${radios('vet')}<div style="display:none"><label for="wa">${AUTHORIZED}</label><input type="text" id="wa"></div></div>`],
    C: [WHY, false, `<div class="q"><p>Are you 18 years of age or older?</p>${radios('age')}<label for="why">${WHY}</label><div id="why" contenteditable="true" role="textbox"></div></div>`],
    D: [RESUME, false, `<div class="q"><div class="label">${RESUME}</div><div class="chip"><span>Sample-Resume.pdf</span><button type="button">Remove file</button></div><p>Are you willing to relocate?</p>${radios('rel')}</div>`],
  };
  for (const [k, [neighbour, required, body]] of Object.entries(shapes)) {
    const g = read(page(body)).fields.find((f) => f.type === 'radio');
    assert.ok(g, `${k}: the group is read`);
    assert.notEqual(g.label, neighbour, `${k}: named by its neighbour`);
    assert.equal(g.label, unread(g.name), `${k}: no question of its own in reach`);
    assert.equal(g.questionRead, false, k);
    assert.equal(g.required, required, `${k}: the "*" of its own plain-text question marks it required`);
    assert.equal(g.selector, '#' + g.id, `${k}: the selector stays the first option's`);
    assert.match(g.id, /y$/);
  }
});

test('radio group: every neighbour kind, listed or not, before and after the group, in its block or beside it, label[for] or wrapping options, checked or blank, never names the group', () => {
  let rows = 0;
  for (const [nk, [neighbour, nb]] of Object.entries(NEIGHBOURS)) {
    for (const [tag, q] of QUESTIONS) {
      for (const [pk, place] of Object.entries(PLACES)) {
        for (const [ok, opts] of Object.entries(OPTION_STYLES)) {
          for (const checked of [false, true]) {
            const g = `<${tag}>${q}</${tag}>${checked ? opts('g').replace('id="gn" name="g"', 'id="gn" name="g" checked') : opts('g')}`;
            const f = read(page(place(nb, g))).fields.find((x) => x.type === 'radio');
            const at = `${nk} ${tag} ${pk} ${ok} ${checked ? 'checked' : 'blank'}`;
            assert.notEqual(f.label, neighbour, at);
            assert.equal(f.label, unread('g'), at);
            assert.equal(f.questionRead, false, at);
            assert.equal(f.required, q.endsWith('*'), `${at}: required from its own question`);
            // The pack's read names a group by its checked radio's selector, else its first radio's.
            assert.equal(f.selector, checked ? '#gn' : '#gy', `${at}: the checked option's selector, else the first's`);
            rows += 1;
          }
        }
      }
    }
  }
  assert.equal(rows, Object.keys(NEIGHBOURS).length * 3 * 4 * 2 * 2);
});

test('radio group: a group whose own question is a label keeps it beside any neighbour in another block, before or after, with either option style; in its own block the neighbour leaves it asked', () => {
  const own = 'Are you a U.S. citizen?';
  for (const [nk, [, nb]] of Object.entries(NEIGHBOURS)) {
    for (const [pk, place] of Object.entries(PLACES)) {
      for (const [ok, opts] of Object.entries(OPTION_STYLES)) {
        const f = read(page(place(nb, `<label class="question-title">${own}</label>${opts('g')}`))).fields.find((x) => x.type === 'radio');
        // The ownership rule takes a label only when the smallest element holding it and the options holds no
        // other field, so a neighbour inside the group's own block leaves the group asked.
        if (pk === 'inBefore' || pk === 'inAfter') {
          assert.equal(f.label, unread('g'), `${nk} ${pk} ${ok}`);
          assert.equal(f.questionRead, false, `${nk} ${pk} ${ok}`);
          continue;
        }
        assert.equal(f.label, own, `${nk} ${pk} ${ok}`);
        assert.equal(f.questionRead, undefined, `${nk} ${pk} ${ok}`);
      }
    }
  }
});

test('radio group: a section title above the group\'s own plain-text question never names it; a neighbour after wrapping options never does either', () => {
  for (const [ok, opts] of Object.entries(OPTION_STYLES)) {
    const titled = read(page(`<div class="section"><div class="section-label">Veteran status</div><div class="q"><p>Are you a U.S. citizen? *</p><div class="opts">${opts('cit')}</div></div></div>`)).fields.find((f) => f.name === 'cit');
    assert.equal(titled.label, unread('cit'), ok);
    assert.equal(titled.required, true, ok);
    const after = read(page(`<div class="q"><p>Are you a U.S. citizen? *</p><div class="opts">${opts('cit')}</div><div class="label">${SPONSOR}</div><div role="combobox" tabindex="0">Select...</div></div>`)).fields.find((f) => f.name === 'cit');
    assert.equal(after.label, unread('cit'), ok);
    const hiddenLabel = read(page(`<div class="q"><p>Are you a U.S. citizen? *</p><div class="opts">${opts('cit')}</div><label class="error" style="display:none">${SPONSOR}</label></div>`)).fields.find((f) => f.name === 'cit');
    assert.equal(hiddenLabel.label, unread('cit'), ok);
  }
  // #135 F5: the title label in the entry above the radios' own container still names the group.
  const vet = (title) => page(`<div class="ashby-application-form-field-entry">${title}<div class="_radios">${['I am a protected veteran', 'I am not a protected veteran', 'I prefer not to answer'].map((o, i) => `<span><input type="radio" id="vet-radio-${i}" name="vet-q1" value="${i}"><label for="vet-radio-${i}">${o}</label></span>`).join('')}</div></div>`);
  assert.equal(read(vet('<label class="ashby-application-form-question-title">Veteran status</label>')).fields.find((f) => f.name === 'vet-q1').label, 'Veteran status');
  assert.equal(read(vet('')).fields.find((f) => f.name === 'vet-q1').label, unread('vet-q1'), 'no title: never its first option\'s label');
});

test('radio group: a pressed-state group (Ashby yes/no buttons) is never named by a neighbour of any kind, and is read beside a rich-text editor', () => {
  const buttons = (st) => `<div class="_yesno"><button type="button" aria-pressed="${st === 'yes'}">Yes</button><button type="button" aria-pressed="false">No</button></div>`;
  let rows = 0;
  for (const [nk, [neighbour, nb]] of Object.entries(NEIGHBOURS)) {
    for (const [pk, place] of Object.entries(PLACES)) {
      for (const q of ['<p>Are you a U.S. citizen?</p>', '']) {
        for (const st of ['blank', 'yes']) {
          const at = `${nk} ${pk} ${q ? 'question' : 'no question'} ${st}`;
          const f = read(page(place(nb, `${q}${buttons(st)}`))).fields.find((x) => x.type === 'radio' && x.widget);
          assert.ok(f, `${at}: the group is read`);
          assert.notEqual(f.label, neighbour, at);
          // Plain text never names a choice group, the own question included: the text just before the buttons can as
          // well be a neighbouring custom select's shown value.
          assert.match(f.label, /^\(radio group .+, question not read\)$/, at);
          assert.equal(f.questionRead, false, at);
          rows += 1;
        }
      }
    }
    // Its own title label still names it when the neighbour is in another block. In the title's own block the
    // neighbour ends the climb from the buttons' container, so the group is asked, never named by the neighbour.
    const title = `<label class="ashby-application-form-question-title">Are you a U.S. citizen? *</label>${buttons('blank')}`;
    for (const pk of ['sibBefore', 'sibAfter']) {
      const own = read(page(PLACES[pk](nb, title))).fields.find((x) => x.type === 'radio' && x.widget);
      assert.equal(own.label, 'Are you a U.S. citizen? *', `${nk} ${pk}`);
    }
    for (const pk of ['inBefore', 'inAfter']) {
      const own = read(page(PLACES[pk](nb, title))).fields.find((x) => x.type === 'radio' && x.widget);
      assert.ok([own.label === 'Are you a U.S. citizen? *', own.questionRead === false].includes(true), `${nk} ${pk}: ${own.label}`);
      assert.equal(own.required, true, `${nk} ${pk}: the title's "*" marks it required either way`);
    }
  }
  assert.equal(rows, Object.keys(NEIGHBOURS).length * 4 * 2 * 2);
  // A text editor's own formatting buttons are still no answer.
  const editor = read(page('<div class="editor"><button type="button" aria-pressed="false">B</button><button type="button" aria-pressed="false">I</button><div contenteditable="true"></div></div>'));
  assert.equal(editor.fields.some((f) => f.widget), false, JSON.stringify(editor.fields));
  // Nor are they one level down, in the editor's own menu beside its editable area (the widgets-editor fixture's shape).
  const menu = read(page('<div class="rte"><div class="menu"><button type="button" aria-pressed="false">List</button><button type="button" aria-pressed="false">Quote</button></div><div contenteditable="true"></div></div>'));
  assert.equal(menu.fields.some((f) => f.widget), false, JSON.stringify(menu.fields));
  const fixture = read(readFileSync(new URL('../fixtures/page-read/widgets-editor.html', import.meta.url), 'utf8'));
  assert.deepEqual(fixture.fields.filter((f) => f.widget).map((f) => f.id), ['sp_yes'], JSON.stringify(fixture.fields));
  // A yes/no group whose block also holds its question and an editor is no editor menu: it is read.
  const block = read(page('<div class="q"><p>Are you a U.S. citizen? *</p><div class="yn"><button type="button" id="cy" aria-pressed="false">Yes</button><button type="button" aria-pressed="false">No</button></div><div contenteditable="true"></div></div>'));
  assert.deepEqual(block.fields.filter((f) => f.widget).map((f) => [f.id, f.required]), [['cy', true]], JSON.stringify(block.fields));
  // An editor's menu two levels down (button groups), or one level down beside an editable area that also holds a
  // counter, a hidden input or a placeholder, or with icon buttons named by aria-label, is no answer either.
  const BI = '<button type="button" aria-pressed="false">Bold</button><button type="button" aria-pressed="true">Italic</button>';
  const CE = '<div contenteditable="true"></div>';
  const MENUS = {
    grouped: `<div class="rte"><div class="menu"><div class="grp">${BI}</div><div class="grp"><button type="button" aria-pressed="false">List</button></div></div>${CE}</div>`,
    counter: `<div class="rte"><div class="menu">${BI}</div>${CE}<div class="count">0 / 3000</div></div>`,
    hidden: `<div class="rte"><div class="menu">${BI}</div>${CE}<input type="hidden" name="why"></div>`,
    placeholder: `<div class="rte"><div class="menu">${BI}</div><div class="wrap"><p class="ph">Write here</p>${CE}</div></div>`,
    icons: `<div class="rte"><div class="menu"><button type="button" aria-label="Bold" aria-pressed="false"><svg></svg></button><button type="button" aria-label="Bulleted list" aria-pressed="false"><svg></svg></button></div>${CE}</div>`,
    countOf: `<div class="rte"><div class="menu">${BI}</div>${CE}<div class="count">0 of 3000</div></div>`,
    countLabel: `<div class="rte"><div class="menu">${BI}</div>${CE}<div class="count">Characters remaining: 3000</div></div>`,
    countLive: `<div class="rte"><div class="menu">${BI}</div>${CE}<span role="status" aria-live="polite">3000</span></div>`,
  };
  for (const [mk, m] of Object.entries(MENUS)) {
    for (const body of [m, `<div class="q"><label>Why us? *</label>${m}</div>`]) {
      assert.equal(read(page(body)).fields.some((f) => f.widget), false, `${mk}: ${body}`);
    }
  }
  // An answer group named with formatting words (Link / Code) is read: beside the next question's editor, and in its own
  // block with an editor under a question in a plain div.
  const LC = '<button type="button" id="lk" aria-pressed="false">Link</button><button type="button" aria-pressed="false">Code</button>';
  const LINK_CODE = [
    `<div class="q"><p>How will you share a work sample? *</p><div class="opts">${LC}</div></div><div class="q"><p>Tell us more</p><div class="rte"><div class="menu"><button type="button" aria-pressed="false">Bold</button></div>${CE}</div></div>`,
    `<div class="q"><div>How will you share a work sample? *</div><div class="opts">${LC}</div>${CE}</div>`,
    // The question in the buttons' own container (label, legend or heading), beside an editor.
    `<div class="ans"><div class="g"><label>How will you share a work sample? *</label>${LC}</div>${CE}</div>`,
    `<div class="ans"><fieldset><legend>How will you share a work sample? *</legend>${LC}</fieldset>${CE}</div>`,
    `<div class="ans"><div class="g"><h4>How will you share a work sample? *</h4>${LC}</div>${CE}</div>`,
  ];
  for (const body of LINK_CODE) {
    const g = read(page(body)).fields.filter((f) => f.widget);
    assert.deepEqual(g.map((f) => [f.id, f.options, f.required]), [['lk', ['Link', 'Code'], true]], `${body}: ${JSON.stringify(g)}`);
  }
  // Read, though its "*" is not yet (an open item: bare question text, a shared answer wrapper).
  const LINK_CODE_READ = [
    // Bare question text in the buttons' own container, beside an editor.
    `<div class="ans"><div class="g">How will you share a work sample? *${LC}</div>${CE}</div>`,
    // An answer wrapper whose editor has a menu of its own: the group is not that editor's menu.
    `<div class="q"><label>How will you share a work sample? *</label><div class="ans"><div class="g">${LC}</div><div class="rte"><div class="menu"><button type="button" aria-pressed="false">Bold</button></div>${CE}</div></div></div>`,
    `<div class="q"><label>How will you share a work sample? *</label><div class="ans"><div class="g">${LC}</div><div class="ed"><div role="toolbar"><button type="button">B</button></div>${CE}</div></div></div>`,
    // A lone "*" in the buttons' own container marks a question; a widget with a role is no editor counter.
    `<div class="q"><label>How will you share a work sample?</label><div class="ans"><div class="g">*${LC}</div>${CE}</div></div>`,
    `<div class="q"><label>How will you share a work sample? *</label><div class="ans"><div class="g">${LC}</div>${CE}<div role="slider" aria-valuenow="0"></div></div></div>`,
    // A visible answer field beside the group and an editor makes the wrapper a form block.
    `<div class="q"><label>How will you share a work sample? *</label><div class="ans"><div class="g">${LC}</div>${CE}<input type="text" name="url"></div></div>`,
  ];
  for (const body of LINK_CODE_READ) {
    const g = read(page(body)).fields.filter((f) => f.widget);
    assert.deepEqual(g.map((f) => [f.id, f.options]), [['lk', ['Link', 'Code']]], `${body}: ${JSON.stringify(g)}`);
  }
  // An answer group is read wherever an editor sits, even where the layout matches an editor's menu: the group and an
  // editor in one answer wrapper below the question label, or under a question that is bare text in the block.
  const opts = (names) => names.map((t, i) => `<button type="button" id="o${i}" aria-pressed="false">${t}</button>`).join('');
  const EDS = { bare: CE, wrapped: `<div class="ed"><div class="ProseMirror" contenteditable="true"><p></p></div></div>`, menu: `<div class="rte"><div class="menu"><button type="button" aria-pressed="false">B</button></div>${CE}</div>` };
  const LAYOUTS = {
    wrapper: (g, e, after) => `<div class="q"><label>Which applies to you? *</label><div class="ans">${after ? `<div class="g">${g}</div>${e}` : `${e}<div class="g">${g}</div>`}</div></div>`,
    bareText: (g, e, after) => `<div class="q">Which applies to you? *${after ? `<div class="g">${g}</div>${e}` : `${e}<div class="g">${g}</div>`}</div>`,
  };
  for (const names of [['Yes', 'No'], ['Yes', 'No', 'Not sure'], ['Remote', 'Hybrid', 'On-site']]) {
    for (const [lk, L] of Object.entries(LAYOUTS)) {
      for (const [ek, e] of Object.entries(EDS)) {
        for (const after of [true, false]) {
          const at = `${names.join('/')} ${lk} ${ek} ${after ? 'after' : 'before'}`;
          const g = read(page(L(opts(names), e, after))).fields.filter((f) => f.widget);
          assert.deepEqual(g.map((f) => [f.id, f.options]), [['o0', names]], `${at}: ${JSON.stringify(g)}`);
        }
      }
    }
  }
});

// ---- End to end: import-read, the page-script fill and the apply-gate record.

const PROFILE = [
  'candidate:',
  '  full_name: "Jordan Testwell"',
  '  email: "jordan.testwell@example.com"',
  '  phone: "555-0100"',
  'application_answers:',
  '  work_authorization: "Yes"',
  '  requires_sponsorship: "No"',
  '  eeo:',
  '    veteran: "No"',
  '',
].join('\n');
const profileOf = (r) => readFileSync(join(r.root, 'config', 'profile.yml'), 'utf8');

class FakeEvent {
  constructor(type, init = {}) {
    Object.assign(this, init);
    this.type = type;
  }
}
const pageContext = (document) => vm.createContext({ document, window: {}, location: { href: 'http://127.0.0.1/fixture/form' }, setTimeout: (fn) => setImmediate(fn),
  Event: FakeEvent, MouseEvent: FakeEvent, KeyboardEvent: FakeEvent, HTMLInputElement: Node, HTMLSelectElement: Node, HTMLTextAreaElement: Node });
async function fill(plan, ctx) {
  const values = [];
  for (let i = 0; i < 400; i++) {
    const v = vm.runInContext(pageFillScript(plan), ctx);
    // A plan with no picker fills in one synchronous run and returns its { filled, skipped } as it is.
    if (v && typeof v === 'object') return v;
    values.push(v);
    try {
      const e = JSON.parse(v);
      if (Number.isInteger(e.part) && e.part === e.of) return JSON.parse(assembleParts(values).texts[0]);
    } catch {
      // PENDING or a part: keep going
    }
    for (let t = 0; t < 20; t++) await new Promise((r) => setImmediate(r));
  }
  throw new Error('the fill never finished');
}
const emptyPlan = (dir) => ({ ...PLAN(dir), location: 'New York, NY', fields: [], uploads: [], unknown: [], consents: [], session: undefined });
const importRead = async (r, got) => {
  const file = join(r.root, 'read.json');
  writeFileSync(file, JSON.stringify({ url: FORM_URL, form: '#f', submit: got.submit, submitText: 'Submit application', fields: got.fields }));
  r.lines.length = 0;
  assert.equal(await r.run(['import-read', '--read', file, '--batch-id', BATCH, '--item', '1']), 0, r.lines.join('\n'));
};
// The whole session on one form: import-read, the user's answers, leftovers, the page fill (after the ticks the student makes
// in the tab), a fresh read of the filled document and apply-gate record on it.
async function session(html, { profile = PROFILE, answers = [], tick = [], fillHtml = null } = {}) {
  const r = sessionRoot({ plan: emptyPlan, profile });
  try {
    await importRead(r, read(html));
    for (const [selector, value] of answers) {
      r.lines.length = 0;
      assert.equal(await r.run(['answer', '--batch-id', BATCH, '--item', '1', '--field', selector, '--value', value, '--source', 'user']), 0, r.lines.join('\n'));
    }
    const plan = r.read();
    r.lines.length = 0;
    await r.run(['leftovers', '--batch-id', BATCH, '--item', '1']);
    const leftovers = r.lines.join('\n');
    // fillHtml: the page as it stands when the fill runs (a re-render after the read), else the page read.
    const document = parse(fillHtml ?? html);
    for (const id of tick) document.getElementById(id).attrs.checked = '';
    const before = Object.fromEntries(document.querySelectorAll('input').filter((x) => x.type === 'radio').map((x) => [x.id, x.checked]));
    await fill(plan.fields, pageContext(document));
    const clicked = document.querySelectorAll('input').filter((x) => x.type === 'radio' && x.checked !== before[x.id]).map((x) => x.id);
    const after = readDocument(document);
    const gateFile = join(r.root, 'gate-read.json');
    writeFileSync(gateFile, JSON.stringify({ url: FORM_URL, fields: after.fields }));
    const said = [];
    const code = await gate.main(['record', '--batch-id', BATCH, '--item', '1', '--read', gateFile, '--root', r.root], { env: {}, say: (l) => said.push(String(l)) });
    return { plan, leftovers, clicked, after, said, code, profile: profileOf(r) };
  } finally {
    r.cleanup();
  }
}
const planned = (plan, selector) => plan.fields.find((f) => f.selector === selector);
const blank = (f) => f && (f.value === undefined || f.value === null || f.value === '');

const SHAPE_A = `<div class="q"><p>Are you a U.S. citizen? *</p>${radios('cit')}<div style="display:none"><label for="sp">${SPONSOR}</label><select id="sp"><option value="">Select</option><option>Yes</option><option>No</option></select></div></div>`;
const SHAPE_B = `<div class="q"><h4>Are you a protected veteran?</h4>${radios('vet')}<div style="display:none"><label for="wa">${AUTHORIZED}</label><input type="text" id="wa"></div></div>`;
const RELOCATION = `<div class="q"><p>Are you open to relocation?</p>${radios('rel')}<div><label>Signature</label><canvas></canvas></div></div>`;

test('radio group: end to end: saved sponsorship, authorization and veteran answers fill neither group; the required one blocks the record, the optional one is listed, none is ok', async () => {
  const s = await session(formPage(SHAPE_A + SHAPE_B));
  for (const [name, selector] of [['cit', '#city'], ['vet', '#vety']]) {
    const p = planned(s.plan, selector);
    assert.ok(p, `${name} is in the plan: ${JSON.stringify(s.plan.fields)}`);
    assert.ok(blank(p), `${name} takes no saved answer: ${JSON.stringify(p)}`);
    assert.equal(p.label, unread(name));
    assert.equal(p.questionRead, false);
    assert.equal(p.key, null);
    assert.ok(s.plan.unknown.includes(p.label), `${name} is asked: ${JSON.stringify(s.plan.unknown)}`);
  }
  assert.deepEqual(s.clicked, [], 'the fill clicks no option');
  assert.equal(s.code, gate.EXIT.needsUser, s.said.join('\n'));
  assert.ok(s.said.some((l) => l.includes('blocked-on-user') && l.includes(unread('cit'))), s.said.join('\n'));
  assert.ok(!s.said.some((l) => /\|\s*ok\s*\|/.test(l) && /radio group/.test(l)), s.said.join('\n'));
  assert.ok(!s.said.some((l) => l.includes('the tab is ready')), s.said.join('\n'));
  assert.ok(!s.said.some((l) => l.includes(SPONSOR) || l.includes(AUTHORIZED)), s.said.join('\n'));
  assert.match(s.leftovers, /"\(radio group cit, question not read\)" \[#city\]: radio, required/);
  // Once the student answers the citizenship group, the optional veteran group is listed among the blanks, never ok.
  const answered = await session(formPage(SHAPE_A + SHAPE_B), { answers: [['#city', 'No']] });
  assert.ok(blank(planned(answered.plan, '#vety')));
  assert.deepEqual(answered.clicked, ['citn']);
  assert.ok(answered.said.some((l) => l.startsWith('apply-gate: optional field(s) left blank') && l.includes(JSON.stringify(unread('vet')))), answered.said.join('\n'));
  assert.ok(!answered.said.some((l) => /\|\s*ok\s*\|/.test(l) && l.includes(unread('vet'))), answered.said.join('\n'));
  assert.ok(!answered.said.some((l) => l.includes(SPONSOR) || l.includes(AUTHORIZED)), answered.said.join('\n'));
});

test('radio group: a blank required citizenship group after an answered group named the old way is listed as required, never "the tab is ready"', async () => {
  for (const [k, body, how] of [
    ['A alone', SHAPE_A, {}],
    ['relocation answered by the user, then A', RELOCATION + SHAPE_A, { answers: [['#rely', 'No']] }],
    ['relocation ticked in the tab, then A', RELOCATION + SHAPE_A, { tick: ['reln'] }],
    ['A, then relocation answered', SHAPE_A + RELOCATION, { answers: [['#rely', 'No']] }],
  ]) {
    const s = await session(formPage(body), how);
    const cit = planned(s.plan, '#city');
    assert.equal(cit.required, true, k);
    assert.ok(blank(cit), k);
    assert.equal(s.code, gate.EXIT.needsUser, `${k}: ${s.said.join('\n')}`);
    assert.ok(s.said.some((l) => l.includes('blocked-on-user') && l.includes(unread('cit'))), `${k}: ${s.said.join('\n')}`);
    assert.ok(!s.said.some((l) => l.includes('the tab is ready')), `${k}: ${s.said.join('\n')}`);
    assert.ok(!s.clicked.includes('city') && !s.clicked.includes('citn'), k);
    assert.match(s.leftovers, /1 required field\(s\) to answer/, k);
  }
});

test('radio group: a user answer to a group whose question was not read is never saved, and a second form\'s citizenship group takes nothing', async () => {
  const r = sessionRoot({ plan: emptyPlan, profile: PROFILE });
  try {
    await importRead(r, read(formPage(RELOCATION)));
    r.lines.length = 0;
    assert.equal(await r.run(['answer', '--batch-id', BATCH, '--item', '1', '--field', '#rely', '--value', 'Yes', '--source', 'user']), 0, r.lines.join('\n'));
    assert.match(r.lines.join('\n'), /form only: the read did not find this group's own question/);
    assert.equal(profileOf(r), PROFILE, 'nothing is saved under a generic name');
    assert.equal(planned(r.read(), '#rely').value, 'Yes', 'the answer holds for this form');
    // A save asked for by change --save exact is refused too.
    r.lines.length = 0;
    assert.equal(await r.run(['change', BATCH, '1', '--label', unread('rel'), '--value', 'No', '--save', 'exact']), 3, r.lines.join('\n'));
    assert.equal(profileOf(r), PROFILE);
    // The second form: a fresh plan, the shape A citizenship group.
    writeFileSync(r.planFile, JSON.stringify(emptyPlan(r.work)));
    await importRead(r, read(formPage(SHAPE_A)));
    const cit = planned(r.read(), '#city');
    assert.ok(blank(cit), JSON.stringify(cit));
    assert.ok(r.read().unknown.includes(unread('cit')));
    // Only the user's answer on this form is taken: a saved source is refused.
    r.lines.length = 0;
    assert.equal(await r.run(['answer', '--batch-id', BATCH, '--item', '1', '--field', '#city', '--value', 'No', '--source', 'saved:requires_sponsorship']), 3, r.lines.join('\n'));
  } finally {
    r.cleanup();
  }
});

test('radio group: an answer saved earlier under an option\'s name ("yes") fills no group named by its option, whatever reader named it', async () => {
  const saved = PROFILE.replace('  eeo:', '  questions:\n    yes: "Yes"\n  eeo:');
  const s = await session(formPage(SHAPE_A), { profile: saved });
  assert.ok(blank(planned(s.plan, '#city')));
  assert.deepEqual(s.clicked, []);
  // A read that named the group by its option (an older reader, or another repo's), with no questionRead flag.
  const old = { selector: '#city', label: 'Yes', name: 'cit', type: 'radio', required: false, options: ['Yes', 'No'] };
  assert.equal(questionNotRead(old), true);
  const { fields, unknown } = resolveFields({ fields: [{ ...old, key: null }] }, { answers: { questions: { yes: 'Yes' } } });
  assert.equal(fields[0].value, undefined, JSON.stringify(fields));
  assert.deepEqual(unknown, ['Yes']);
  const r = sessionRoot({ plan: emptyPlan, profile: saved });
  try {
    await importRead(r, { submit: null, fields: [old] });
    assert.ok(blank(planned(r.read(), '#city')), JSON.stringify(r.read().fields));
  } finally {
    r.cleanup();
  }
});

test('radio group: saveDecision, the answer check and formReadFromPage guard a group whose question was not read', () => {
  assert.equal(saveDecision({ label: unread('rel'), questionRead: false, value: 'Yes' }).action, 'refused');
  assert.equal(saveDecision({ label: 'Yes', options: ['Yes', 'No'], value: 'Yes' }).action, 'refused');
  assert.equal(saveDecision({ label: 'Are you open to relocation?', options: ['Yes', 'No'], value: 'Yes' }).action, 'saved');
  const field = { label: unread('rel'), kind: 'radio', options: ['Yes', 'No'], questionRead: false };
  assert.equal(checkSessionAnswer({ field, value: 'Yes', source: 'user' }).ok, true);
  for (const source of ['saved:questions.yes', 'rule:relocation', 'profile:candidate.full_name']) assert.equal(checkSessionAnswer({ field, value: 'Yes', source, lookup: { saved: () => 'Yes', profile: () => 'Yes' } }).ok, false, source);
  assert.equal(checkSessionAnswer({ field: { label: 'Yes', kind: 'radio', options: ['Yes', 'No'] }, value: 'Yes', source: 'saved:questions.yes', lookup: { saved: () => 'Yes' } }).ok, false);
  const got = formReadFromPage({ host: '127.0.0.1', pathParts: ['fixture', 'form'], url: 'http://127.0.0.1/fixture/form', fields: [{ selector: '#rely', label: unread('rel'), type: 'radio', questionRead: false, options: ['Yes', 'No'] }] });
  assert.equal(got.read.fields[0].questionRead, false, JSON.stringify(got));
});

test('radio group: a required pressed-state group in a question block with a rich-text editor is read, asked and blocks the record', async () => {
  const html = formPage(`<div class="q"><p>Are you a U.S. citizen? *</p><div class="_yesno"><button type="button" id="pb0" aria-pressed="false">Yes</button><button type="button" id="pb1" aria-pressed="false">No</button></div><label id="why">${WHY}</label><div contenteditable="true" role="textbox" aria-labelledby="why"></div></div>`);
  const g = read(html).fields.find((f) => f.widget && f.type === 'radio');
  assert.ok(g, 'the group is read');
  assert.equal(g.label, unread('#pb0'));
  assert.equal(g.required, true, 'its own plain-text question marks it required');
  const s = await session(html);
  assert.ok(blank(planned(s.plan, '#pb0')));
  assert.equal(s.code, gate.EXIT.needsUser, s.said.join('\n'));
  assert.ok(!s.said.some((l) => l.includes('the tab is ready')), s.said.join('\n'));
});

// Shapes H, I and S1 (two question texts before the options, a consent box between question and options) and a bare
// label between the question and the options: with two question texts before the options the group's own cannot be told, so it is asked, never named by
// the other one; a consent box between the own question and the options keeps the group required.
const spanned = (n) => `<span><input type="radio" id="${n}y" name="${n}" value="Yes"><label for="${n}y">Yes</label></span><span><input type="radio" id="${n}n" name="${n}" value="No"><label for="${n}n">No</label></span>`;
const PACK_H = `<div class="q"><label class="eyebrow">${AUTHORIZED}</label><h4>Are you a protected veteran?</h4>${spanned('vet')}</div>`;
const PACK_I = `<div class="q"><div class="field-label">${SPONSOR}</div><label class="question">Are you a U.S. citizen? *</label>${spanned('cit')}</div>`;
const PACK_S1 = `<div class="q"><label class="question">Do you have a disability? *</label><div class="nb"><input type="checkbox" id="nb"><label for="nb">I certify the above is true</label></div>${wrapped('dis')}</div>`;

const PACK_BARE = `<div class="q"><label class="question">Are you a protected veteran?<span class="req-mark">*</span></label><label class="nb-l">${AUTHORIZED}</label>${radios('vet')}</div>`;

test('radio group: pack shapes H, I and a bare label between question and options: never named by the other question, and import-read fills no group', async () => {
  const h = read(formPage(PACK_H)).fields.find((f) => f.name === 'vet');
  assert.equal(h.label, unread('vet'), 'H: the work-authorization line above the veteran question');
  const i = read(formPage(PACK_I)).fields.find((f) => f.name === 'cit');
  assert.equal(i.label, unread('cit'), 'I: a sponsorship line above the citizenship label');
  assert.equal(i.required, true, 'I: its own "*" still marks it required');
  const bare = read(formPage(PACK_BARE)).fields.find((f) => f.name === 'vet');
  assert.equal(bare.label, unread('vet'), 'a label with no control between the veteran question and its options');
  assert.equal(bare.required, true);
  for (const [k, body, selector, ids] of [['H', PACK_H, '#vety', ['vety', 'vetn']], ['I', PACK_I, '#city', ['city', 'citn']], ['bare', PACK_BARE, '#vety', ['vety', 'vetn']]]) {
    const s = await session(formPage(body));
    const p = planned(s.plan, selector);
    assert.ok(blank(p), `${k}: ${JSON.stringify(p)}`);
    assert.deepEqual(s.clicked.filter((id) => ids.includes(id)), [], k);
    assert.ok(!s.said.some((l) => l.includes(SPONSOR) || l.includes(AUTHORIZED)), `${k}: ${s.said.join('\n')}`);
    assert.ok(!s.said.some((l) => /\|\s*ok\s*\|/.test(l) && (l.includes('radio group') || l.includes('citizen'))), `${k}: ${s.said.join('\n')}`);
  }
});

test('radio group: pack shape S1: a consent box between the group\'s own starred question and its options keeps the group required, and record blocks', async () => {
  const dis = read(formPage(PACK_S1)).fields.find((f) => f.name === 'dis');
  assert.equal(dis.required, true, JSON.stringify(dis));
  assert.notEqual(dis.label, 'I certify the above is true');
  const s = await session(formPage(PACK_S1));
  assert.equal(s.code, gate.EXIT.needsUser, s.said.join('\n'));
  assert.ok(!s.said.some((l) => l.includes('the tab is ready')), s.said.join('\n'));
});

// ---- The group's own question as plain text with no "?" or "*" ("Veteran status") beside another question's
// label-like line, whose control the read does not see (a link, a role-less div, a control after the group) or which
// has none. Any other shown text before the options in the searched block makes the group asked.

const OWN_PLAIN = { vet: 'Veteran status', cit: 'U.S. citizenship', dis: 'Disability status', rel: 'Relocation' };
const LABEL_LINES = {
  bareLabel: (q) => `<label class="eyebrow">${q}</label>`,
  fieldLabelDiv: (q) => `<div class="field-label">${q}</div>`,
  linkDropdown: (q) => `<div class="label">${q}</div><a href="#" class="dropdown-toggle">Select...</a>`,
  divDropdown: (q) => `<div class="label">${q}</div><div class="dd">Select...</div>`,
  controlAfter: (q) => `<label class="lbl">${q}</label>`,
};
const OPTIONS_3 = { for: radios, wrap: wrapped, span: spanned };
const plainRows = () => {
  const rows = [];
  for (const [ok, own] of Object.entries(OWN_PLAIN)) {
    for (const tag of ['p', 'h4', 'div', 'span']) {
      for (const [nk, line] of Object.entries(LABEL_LINES)) {
        for (const [pk, opts] of Object.entries(OPTIONS_3)) {
          const other = ok === 'rel' || ok === 'cit' ? SPONSOR : AUTHORIZED;
          const after = nk === 'controlAfter' ? '<input type="text" name="nbx">' : '';
          rows.push({ at: `${ok} ${tag} ${nk} ${pk}`, name: 'g' + ok, other, body: `<div class="q">${line(other)}<${tag}>${own}</${tag}>${opts('g' + ok)}${after}</div>` });
        }
      }
    }
  }
  return rows;
};

test('radio group: a plain-text own question with no "?" or "*" under another question\'s label-like line is asked in all 240 rows, and resolveFields fills none', () => {
  const rows = plainRows();
  assert.equal(rows.length, 240);
  const profile = { answers: { work_authorization: 'Yes', requires_sponsorship: 'No', relocation: 'Yes', eeo: { veteran: 'No', disability: 'No' } } };
  for (const row of rows) {
    const g = read(formPage(row.body)).fields.find((f) => f.name === row.name);
    assert.ok(g, `${row.at}: the group is read`);
    assert.notEqual(g.label, row.other, `${row.at}: named by the other question`);
    assert.equal(g.label, unread(row.name), row.at);
    assert.equal(g.questionRead, false, row.at);
    const { fields, unknown } = resolveFields({ fields: [{ ...g, key: null }] }, profile);
    assert.equal(fields[0].value, undefined, `${row.at}: ${JSON.stringify(fields[0])}`);
    assert.deepEqual(unknown, [g.label], row.at);
  }
});

test('radio group: end to end, a veteran or citizenship group under another question\'s line takes no saved answer, is clicked nowhere and is never recorded ok', async () => {
  for (const row of plainRows().filter((r) => r.at.endsWith(' for') && r.at.includes(' p '))) {
    const s = await session(formPage(row.body));
    const p = planned(s.plan, `#${row.name}y`);
    assert.ok(p && blank(p), `${row.at}: ${JSON.stringify(p)}`);
    assert.equal(p.key, null, row.at);
    assert.deepEqual(s.clicked, [], row.at);
    assert.ok(!s.said.some((l) => /\|\s*ok\s*\|/.test(l) && l.includes(row.other)), `${row.at}: ${s.said.join('\n')}`);
    assert.ok(!s.said.some((l) => /\|\s*ok\s*\|/.test(l) && l.includes('radio group')), `${row.at}: ${s.said.join('\n')}`);
  }
});

test('radio group: the own plain-text question above another question\'s line, before a fieldset, a radiogroup or the options, and a label whose text box follows the group, name no group', async () => {
  const shapes = {
    fieldsetBelowLine: `<div class="q"><p>Veteran status</p><label class="eyebrow">${AUTHORIZED}</label><fieldset>${radios('vet')}</fieldset></div>`,
    fieldsetBelowDiv: `<div class="q"><h4>Veteran status</h4><div class="field-label">${AUTHORIZED}</div><fieldset>${radios('vet')}</fieldset></div>`,
    radiogroupBelowSpan: `<div class="q"><p>Veteran status</p><span>${AUTHORIZED}</span><div role="radiogroup">${radios('vet')}</div></div>`,
    lineThenOwnThenFieldset: `<div class="q"><label class="eyebrow">${AUTHORIZED}</label><p>Veteran status</p><fieldset>${radios('vet')}</fieldset></div>`,
    labelOfTextBoxAfter: `<div class="q"><label class="lbl">${AUTHORIZED}</label>${radios('vet')}<input type="text" name="nbx"></div>`,
  };
  for (const [k, body] of Object.entries(shapes)) {
    const g = read(formPage(body)).fields.find((f) => f.name === 'vet');
    assert.equal(g.label, unread('vet'), k);
    const s = await session(formPage(body));
    assert.ok(blank(planned(s.plan, '#vety')), k);
    assert.deepEqual(s.clicked, [], k);
    assert.ok(!s.said.some((l) => /\|\s*ok\s*\|/.test(l) && l.includes(AUTHORIZED)), `${k}: ${s.said.join('\n')}`);
  }
  // Its own label, with a labelled text box in the next block and a link-styled control elsewhere, keeps its name; the
  // same text box inside the group's own block leaves it asked (the ownership rule).
  const kept = read(formPage(`<div class="q"><label class="question">Are you a protected veteran?</label>${radios('vet')}</div><div><label for="nx">Notes</label><input type="text" id="nx"></div><div><a href="#">Privacy policy</a></div>`)).fields.find((f) => f.name === 'vet');
  assert.equal(kept.label, 'Are you a protected veteran?');
  const inBlock = read(formPage(`<div class="q"><label class="question">Are you a protected veteran?</label>${radios('vet')}<label for="nx">Notes</label><input type="text" id="nx"></div>`)).fields.find((f) => f.name === 'vet');
  assert.equal(inBlock.label, unread('vet'));
});

test('radio group: a link, a summary and an onclick element count as another field, so their labels never name a group', () => {
  for (const [k, control] of [['link', '<a href="#" class="toggle">Select...</a>'], ['summary', '<details><summary>Select...</summary></details>'], ['onclick', '<div class="dd" onclick="void 0"></div>']]) {
    const g = read(formPage(`<div class="q"><div class="label">${SPONSOR}</div>${control}${radios('cit')}</div>`)).fields.find((f) => f.name === 'cit');
    assert.notEqual(g.label, SPONSOR, k);
    assert.equal(g.label, unread('cit'), k);
  }
});

test('radio group: a select whose placeholder repeats its label fills from its own saved answer; a choice group named by its option is still refused', async () => {
  const profile = PROFILE.replace('    veteran: "No"', '    veteran: "No"\n    gender: "Decline to self identify"');
  const html = formPage(`<div><label for="ge">Gender</label><select id="ge" name="ge"><option>Gender</option><option>Male</option><option>Female</option><option>Decline to self identify</option></select></div>`
    + `<div><label for="au">${AUTHORIZED}</label><select id="au" name="au"><option>${AUTHORIZED}</option><option>Yes</option><option>No</option></select></div>`);
  const r = sessionRoot({ plan: emptyPlan, profile });
  try {
    await importRead(r, read(html));
    assert.equal(planned(r.read(), '#ge')?.value, 'Decline to self identify', JSON.stringify(r.read().fields));
    assert.equal(planned(r.read(), '#au')?.value, 'Yes', JSON.stringify(r.read().fields));
  } finally {
    r.cleanup();
  }
  assert.equal(questionNotRead({ label: 'Gender', type: 'select', options: ['Gender', 'Male'] }), false);
  assert.equal(questionNotRead({ label: 'Gender', kind: 'select', options: ['Gender', 'Male'] }), false);
  assert.equal(questionNotRead({ label: 'Yes', type: 'radio', options: ['Yes', 'No'] }), true);
  assert.equal(questionNotRead({ label: 'Yes', type: 'checkbox', options: ['Yes', 'No'] }), true);
  assert.equal(questionNotRead({ label: 'Yes', options: ['Yes', 'No'] }), true, 'no type given: still refused');
  assert.equal(saveDecision({ label: 'Gender', type: 'select', options: ['Gender', 'Male'], value: 'Male' }).action, 'saved');
  assert.equal(saveDecision({ label: 'Yes', type: 'radio', options: ['Yes', 'No'], value: 'Yes' }).action, 'refused');
  const select = { label: 'Relocation', kind: 'select', options: ['Relocation', 'Yes', 'No'] };
  assert.equal(checkSessionAnswer({ field: select, value: 'Yes', source: 'saved:questions.relocation', lookup: { saved: () => 'Yes' } }).ok, true);
});

test('radio group: save on a question-not-read name writes nothing and says it is not kept; change without --save offers no save', async () => {
  const r = sessionRoot({ plan: emptyPlan, profile: PROFILE });
  try {
    await importRead(r, read(formPage(RELOCATION)));
    r.lines.length = 0;
    assert.equal(await r.run(['save', '--batch-id', BATCH, '--item', '1', '--question', unread('rel'), '--value', 'Yes']), 2, r.lines.join('\n'));
    assert.match(r.lines.join('\n'), /not saved: the read did not find the own question of "\(radio group rel, question not read\)"/);
    assert.ok(!r.lines.some((l) => /saved the answer/.test(l)), r.lines.join('\n'));
    assert.equal(profileOf(r), PROFILE, 'nothing written to the profile');
    r.lines.length = 0;
    assert.equal(await r.run(['change', BATCH, '1', '--label', unread('rel'), '--value', 'No']), 0, r.lines.join('\n'));
    assert.ok(!r.lines.some((l) => l.includes('add --save exact')), r.lines.join('\n'));
    assert.equal(profileOf(r), PROFILE);
  } finally {
    r.cleanup();
  }
});

test('radio group: a "*" on a label that wraps the options marks the group required, and record blocks it', async () => {
  for (const [k, body] of [
    ['wrapping label, wrapping options', `<div class="q"><label>Are you a U.S. citizen? *<label><input type="radio" id="spy" name="sp" value="Yes"> Yes</label><label><input type="radio" id="spn" name="sp" value="No"> No</label></label></div>`],
    ['wrapping label, options by for', `<div class="q"><label class="question">Are you a U.S. citizen? * <span>${radios('sp')}</span></label></div>`],
  ]) {
    const g = read(formPage(body)).fields.find((f) => f.name === 'sp');
    assert.equal(g.required, true, k);
    const s = await session(formPage(body));
    assert.equal(s.code, gate.EXIT.needsUser, `${k}: ${s.said.join('\n')}`);
    assert.ok(!s.said.some((l) => l.includes('the tab is ready')), `${k}: ${s.said.join('\n')}`);
  }
  const optional = read(formPage(`<div class="q"><label>${SPONSOR}<label><input type="radio" id="spy" name="sp" value="Yes"> Yes</label><label><input type="radio" id="spn" name="sp" value="No"> No</label></label></div>`)).fields.find((f) => f.name === 'sp');
  assert.equal(optional.required, false, 'no "*": not required');
  // The label wrapping the options is the group's own question: a saved answer to it fills the group.
  const ownBody = `<div class="q"><label>${SPONSOR} *<label><input type="radio" id="spy" name="sp" value="Yes"> Yes</label><label><input type="radio" id="spn" name="sp" value="No"> No</label></label></div>`;
  const own = read(formPage(ownBody)).fields.find((f) => f.name === 'sp');
  assert.equal(own.label, `${SPONSOR} *`);
  assert.equal(own.required, true);
  const s = await session(formPage(ownBody));
  assert.match(String(planned(s.plan, '#spy')?.key), /^requires_sponsorship/, JSON.stringify(s.plan.fields));
  assert.deepEqual(s.clicked, ['spn']);
});

// ---- One ownership rule in front of every name a choice group can take (a legend, a radiogroup or group ARIA name,
// membersHead's label, the line before its fieldset or group): the smallest element holding the candidate and the
// members holds no other field and no other shown text.
const ROUND4_PROFILE = PROFILE.replace('  eeo:\n    veteran: "No"', '  relocation: "Yes"\n  eeo:\n    veteran: "No"\n    disability: "No"');
const OWN_INSIDE = { vet: ['Veteran status', 'Are you a protected veteran?'], cit: ['U.S. citizenship', 'Are you a U.S. citizen?'], dis: ['Disability status', 'Do you have a disability?'] };
const LINES_BEFORE = {
  bareLabel: (q) => `<label class="eyebrow">${q}</label>`,
  fieldLabelDiv: (q) => `<div class="field-label">${q}</div>`,
  p: (q) => `<p>${q}</p>`,
  h4: (q) => `<h4>${q}</h4>`,
};
const CONTAINERS = { fieldset: ['<fieldset>', '</fieldset>'], radiogroup: ['<div role="radiogroup">', '</div>'], group: ['<div role="group">', '</div>'] };
const insideRows = () => {
  const rows = [];
  for (const [ok, owns] of Object.entries(OWN_INSIDE)) {
    for (const own of owns) {
      for (const tag of ['p', 'span', 'div']) {
        for (const [nk, line] of Object.entries(LINES_BEFORE)) {
          for (const [ck, [open, close]] of Object.entries(CONTAINERS)) {
            for (const [pk, opts] of Object.entries(OPTION_STYLES)) {
              const other = ok === 'cit' ? SPONSOR : AUTHORIZED;
              rows.push({ at: `${ok} "${own}" ${tag} ${nk} ${ck} ${pk}`, name: 'g' + ok, other, body: `<div class="q">${line(other)}${open}<${tag}>${own}</${tag}>${opts('g' + ok)}${close}</div>` });
            }
          }
        }
      }
    }
  }
  return rows;
};

test('radio group: the own question inside a fieldset, radiogroup or group under another question\'s line names nothing, in all 432 rows, and resolveFields fills none', () => {
  const rows = insideRows();
  assert.equal(rows.length, 432);
  const profile = { answers: { work_authorization: 'Yes', requires_sponsorship: 'No', relocation: 'Yes', eeo: { veteran: 'No', disability: 'No' } } };
  for (const row of rows) {
    const g = read(formPage(row.body)).fields.find((f) => f.name === row.name);
    assert.ok(g, `${row.at}: the group is read`);
    assert.equal(g.label, unread(row.name), row.at);
    assert.equal(g.questionRead, false, row.at);
    const { fields } = resolveFields({ fields: [{ ...g, key: null }] }, profile);
    assert.equal(fields[0].value, undefined, `${row.at}: ${JSON.stringify(fields[0])}`);
  }
});

test('radio group: end to end, the inside rows take no saved answer, are clicked nowhere and are never recorded ok', async () => {
  for (const row of insideRows().filter((r) => r.at.includes(' p ') && r.at.endsWith(' for'))) {
    const s = await session(formPage(row.body), { profile: ROUND4_PROFILE });
    const p = planned(s.plan, `#${row.name}y`);
    assert.ok(p && blank(p), `${row.at}: ${JSON.stringify(p)}`);
    assert.deepEqual(s.clicked, [], row.at);
    assert.ok(!s.said.some((l) => /\|\s*ok\s*\|/.test(l) && (l.includes(row.other) || l.includes('radio group'))), `${row.at}: ${s.said.join('\n')}`);
  }
});

const ARIA_YN = (n) => `<div role="radio" id="${n}0" aria-checked="false" tabindex="0">Yes</div><div role="radio" id="${n}1" aria-checked="false" tabindex="0">No</div>`;
const PRESSED_YN = (n) => `<div class="yn"><button type="button" id="${n}0" aria-pressed="false">Yes</button><button type="button" id="${n}1" aria-pressed="false">No</button></div>`;
const nestedSet = (q, n) => `<fieldset><legend>${q}</legend>${radios(n)}</fieldset>`;
// [radio name or widget id prefix, the own label the group keeps (null: asked), body]
const ROUND4_WRAPPERS = {
  'B1 legend-less outer fieldset, own label, nested authorization fieldset after': ['vet', 'Are you a protected veteran?', `<fieldset><div class="q"><label class="question">Are you a protected veteran?</label>${radios('vet')}</div>${nestedSet(AUTHORIZED, 'wa')}</fieldset>`],
  'B2 the nested fieldset before': ['vet', 'Are you a protected veteran?', `<fieldset>${nestedSet(AUTHORIZED, 'wa')}<div class="q"><label class="question">Are you a protected veteran?</label>${radios('vet')}</div></fieldset>`],
  'B3 own p, nested sponsorship fieldset after': ['cit', null, `<fieldset><div class="q"><p>U.S. citizenship</p>${radios('cit')}</div>${nestedSet(SPONSOR, 'sp')}</fieldset>`],
  'B4 own span, a City box, nested sponsorship fieldset far below': ['cit', null, `<fieldset><div class="q"><span>Are you a U.S. citizen?</span>${radios('cit')}</div><div><label for="x">City</label><input id="x" name="x"></div>${nestedSet(SPONSOR, 'sp')}</fieldset>`],
  // The legend of a fieldset holding nothing but the group is the group's own text, and a sponsorship legend
  // over a veteran question names another protected family (familyClash), so the group is asked.
  'C2 section legend over an own-labelled group': ['vet', null, `<fieldset><legend>${SPONSOR}</legend><div class="q"><label class="question">Are you a protected veteran?</label>${radios('vet')}</div></fieldset>`],
  'D1 section role=group aria-label over an own-labelled group': ['cit', 'Are you a U.S. citizen?', `<div role="group" aria-label="${AUTHORIZED}"><div class="q"><label class="question">Are you a U.S. citizen?</label>${radios('cit')}</div></div>`],
  'E1 a radiogroup aria-labelledby naming the own question and another question': ['cit', null, `<div class="q"><span id="a1">Are you a U.S. citizen?</span><span id="a2">${SPONSOR}</span><div role="radiogroup" aria-labelledby="a1 a2">${radios('cit')}</div></div>`],
  'E2 an inner radiogroup aria-label and its fieldset\'s own legend name different questions': ['vet', null, `<fieldset><legend>Are you a protected veteran?</legend><div role="radiogroup" aria-label="${AUTHORIZED}">${radios('vet')}</div></fieldset>`],
  'D2 section role=group aria-labelledby over a select and an own p group': ['cit', null, `<div role="group" aria-labelledby="h"><h3 id="h">Work authorization</h3><div><label for="au">${AUTHORIZED}</label><select id="au" name="au"><option></option><option>Yes</option><option>No</option></select></div><div class="q"><p>Are you a U.S. citizen?</p>${radios('cit')}</div></div>`],
};

test('radio group: a nested fieldset\'s legend, a section legend and a section group name never name a group; its own label in its own block does', async () => {
  for (const [k, [n, own, body]] of Object.entries(ROUND4_WRAPPERS)) {
    const g = read(formPage(body)).fields.find((f) => f.name === n);
    assert.equal(g.label, own ?? unread(n), k);
    assert.notEqual(g.label, AUTHORIZED, k);
    assert.notEqual(g.label, SPONSOR, k);
    // The fake page context has no select value setter, so the shape with a select is checked by its read only.
    if (body.includes('<select')) continue;
    const s = await session(formPage(body), { profile: ROUND4_PROFILE });
    const p = planned(s.plan, `#${n}y`);
    assert.ok(blank(p) || /^eeo\./.test(String(p.key)), `${k}: a value only from the group's own key: ${JSON.stringify(p)}`);
    assert.equal(p.label, own ?? unread(n), k);
    assert.deepEqual(s.clicked.filter((id) => id.startsWith(n)), blank(p) ? [] : [`${n}n`], k);
  }
  // The legend that is the fieldset's own child, over nothing but the options, still names the group.
  const own = read(formPage(`<fieldset><legend>Are you a protected veteran?</legend>${radios('vet')}</fieldset>`)).fields.find((f) => f.name === 'vet');
  assert.equal(own.label, 'Are you a protected veteran?');
});

test('radio group: ARIA and pressed-state groups follow the same rule', () => {
  const shapes = {
    'radiogroup holding own p, eyebrow line before': [null, `<div class="q"><label class="eyebrow">${AUTHORIZED}</label><div role="radiogroup"><p>Veteran status</p>${ARIA_YN('gvet')}</div></div>`],
    'radiogroup holding own span, p line before': [null, `<div class="q"><p>${SPONSOR}</p><div role="radiogroup"><span>Are you a U.S. citizen?</span>${ARIA_YN('gvet')}</div></div>`],
    'pressed buttons in a fieldset holding own p': [null, `<div class="q"><label class="eyebrow">${AUTHORIZED}</label><fieldset><p>Veteran status</p>${PRESSED_YN('gvet')}</fieldset></div>`],
    'ARIA group in a legend-less fieldset with a nested legend': ['Are you a protected veteran?', `<fieldset><div class="q"><label class="question">Are you a protected veteran?</label><div role="radiogroup">${ARIA_YN('gvet')}</div></div>${nestedSet(AUTHORIZED, 'wa')}</fieldset>`],
    'pressed group in a legend-less fieldset with a nested legend': ['Are you a protected veteran?', `<fieldset><div class="q"><label class="question">Are you a protected veteran?</label>${PRESSED_YN('gvet')}</div>${nestedSet(AUTHORIZED, 'wa')}</fieldset>`],
  };
  for (const [k, [own, body]] of Object.entries(shapes)) {
    const g = read(formPage(body)).fields.find((f) => f.widget && f.selector === '#gvet0');
    assert.ok(g, k);
    assert.equal(g.label, own ?? unread('#gvet0'), k);
  }
});

test('radio group: a user answer to a veteran group under a relocation line is never saved under the relocation question', async () => {
  const RELOC = 'Are you willing to relocate?';
  const r = sessionRoot({ plan: emptyPlan, profile: PROFILE });
  try {
    const got = read(formPage(`<div class="q"><p>${RELOC}</p><fieldset><p>Are you a protected veteran?</p>${radios('vet')}</fieldset></div>`));
    assert.equal(got.fields.find((f) => f.name === 'vet').label, unread('vet'));
    await importRead(r, got);
    r.lines.length = 0;
    assert.equal(await r.run(['answer', '--batch-id', BATCH, '--item', '1', '--field', '#vety', '--value', 'No', '--source', 'user']), 0, r.lines.join('\n'));
    assert.equal(profileOf(r), PROFILE, 'nothing saved');
    assert.ok(!/relocate/.test(profileOf(r)));
  } finally {
    r.cleanup();
  }
});

test('radio group: a question label whose for names the first radio is the question, its "*" makes the group required, and record blocks it', async () => {
  const noVeteran = PROFILE.replace('  eeo:\n    veteran: "No"\n', '');
  for (const [k, n, own, body] of [
    ['options in a div', 'cit', 'Are you a U.S. citizen? *', `<div class="q"><label for="city" class="question">Are you a U.S. citizen? *</label><div>${radios('cit')}</div></div>`],
    ['options beside it', 'vet', 'Are you a protected veteran? *', `<div class="q"><label for="vety">Are you a protected veteran? *</label>${radios('vet')}</div>`],
  ]) {
    const g = read(formPage(body)).fields.find((f) => f.name === n);
    assert.deepEqual([g.label, g.required, g.options], [own, true, ['Yes', 'No']], k);
    const s = await session(formPage(body), { profile: noVeteran });
    assert.equal(s.code, gate.EXIT.needsUser, `${k}: ${s.said.join('\n')}`);
    assert.ok(!s.said.some((l) => l.includes('the tab is ready')), `${k}: ${s.said.join('\n')}`);
  }
});

test('radio group: a later page that reuses an earlier page\'s radio ids for another question is asked, never filled with the earlier answer', async () => {
  const p1 = formPage(`<div class="q"><label class="eyebrow">Section</label><p>Relocation</p>${radios('q')}</div>`);
  for (const [k, p2] of [
    ['label for', page(`<div class="q"><label for="qy" class="question">Are you a U.S. citizen? *</label><div>${radios('q')}</div></div>`)],
    ['plain label', page(`<div class="q"><label class="question">Are you a U.S. citizen? *</label><div>${radios('q')}</div></div>`)],
  ]) {
    const r = sessionRoot({ plan: emptyPlan, profile: PROFILE });
    try {
      await importRead(r, read(p1));
      r.lines.length = 0;
      assert.equal(await r.run(['answer', '--batch-id', BATCH, '--item', '1', '--field', '#qy', '--value', 'Yes', '--source', 'user']), 0, r.lines.join('\n'));
      await importRead(r, read(p2));
      const q = planned(r.read(), '#qy');
      assert.equal(q.label, 'Are you a U.S. citizen? *', k);
      assert.ok(blank(q), `${k}: ${JSON.stringify(q)}`);
      assert.ok(r.read().unknown.includes('Are you a U.S. citizen? *'), k);
      assert.ok(!r.read().unknown.includes(unread('q')), k);
      // A page read again keeps a group whose own question both reads found, with its answer; a group whose question was
      // not read is never carried across reads, so it is asked again.
      const same = sessionRoot({ plan: emptyPlan, profile: PROFILE });
      try {
        for (const [html, kept] of [[p2, true], [p1, false]]) {
          writeFileSync(same.planFile, JSON.stringify(emptyPlan(same.work)));
          await importRead(same, read(html));
          assert.equal(await same.run(['answer', '--batch-id', BATCH, '--item', '1', '--field', '#qy', '--value', 'Yes', '--source', 'user']), 0, same.lines.join('\n'));
          await importRead(same, read(html));
          const q = planned(same.read(), '#qy');
          assert.equal(kept ? q.value : blank(q), kept ? 'Yes' : true, `${k} kept ${kept}: ${JSON.stringify(q)}`);
        }
      } finally {
        same.cleanup();
      }
    } finally {
      r.cleanup();
    }
  }
});

test('radio group: the answer check guards a field that carries only the question-not-read name', () => {
  const field = { label: unread('q'), kind: 'radio', options: ['Yes', 'No'] };
  const lookup = { saved: () => 'Yes', profile: () => 'Yes', ruleValue: () => 'Yes', sensitive: () => false };
  for (const source of ['saved:questions.q', 'rule:relocation', 'profile:relocation']) {
    const got = checkSessionAnswer({ field, value: 'Yes', source, lookup });
    assert.equal(got.ok, false, source);
    assert.match(got.reason, /did not find this group's own question/, source);
  }
  assert.equal(checkSessionAnswer({ field, value: 'Yes', source: 'user', lookup }).ok, true);
});

// ---- An option's own text is only the text of a label holding that one member, or the text beside a member in a label
// wrapping several; a label wrapping the options (or an option and a question) is a shared label whose other text is
// shown text.
const VET_Q = 'Are you a protected veteran?';
const WRAPS = {
  bare: (n, own) => `<label class="question">${own} <input type="radio" id="${n}y" name="${n}" value="Yes"> Yes <input type="radio" id="${n}n" name="${n}" value="No"> No</label>`,
  spanOpts: (n, own) => `<label class="question">${own}<span class="opts"><input type="radio" id="${n}y" name="${n}" value="Yes"> Yes <input type="radio" id="${n}n" name="${n}" value="No"> No</span></label>`,
  innerLabels: (n, own) => `<label class="question">${own}<span>${wrapped(n)}</span></label>`,
  forLabels: (n, own) => `<label class="question">${own}<span>${radios(n)}</span></label>`,
};
const wrapRows = () => {
  const rows = [];
  const places = { block: (nb, w) => `<div class="q">${nb}${w}</div>`, fieldset: (nb, w) => `<div class="q">${nb}<fieldset>${w}</fieldset></div>` };
  const sections = {
    legend: (q, w) => `<fieldset><legend>${q}</legend>${w}</fieldset>`,
    groupAria: (q, w) => `<div role="group" aria-label="${q}">${w}</div>`,
    radiogroupLb: (q, w) => `<span id="sq">${q}</span><div role="radiogroup" aria-labelledby="sq">${w}</div>`,
  };
  for (const [ok, owns] of Object.entries(OWN_INSIDE)) {
    const other = ok === 'cit' ? SPONSOR : AUTHORIZED;
    for (const own of owns) {
      for (const [wk, W] of Object.entries(WRAPS)) {
        for (const star of ['', ' *']) {
          for (const [nk, line] of Object.entries(LINES_BEFORE)) {
            for (const [pk, place] of Object.entries(places)) rows.push({ at: `W ${ok} "${own}${star}" ${nk} ${wk} ${pk}`, name: 'g' + ok, other, body: place(line(other), W('g' + ok, own + star)) });
          }
        }
        for (const [ck, sec] of Object.entries(sections)) rows.push({ at: `S ${ok} "${own}" ${ck} ${wk}`, name: 'g' + ok, other, body: `<div class="q">${sec(other, W('g' + ok, own))}</div>` });
      }
    }
  }
  return rows;
};
const ownKey = { gvet: /^eeo\.veteran$/, gdis: /^eeo\.disability$/, gcit: /^$/ };

test('radio group: a label wrapping the options carries the group\'s question: no line, legend or group name beside it names the group, in all 456 rows, and resolveFields fills none from another question', () => {
  const rows = wrapRows();
  assert.equal(rows.length, 456);
  const profile = { answers: { work_authorization: 'Yes', requires_sponsorship: 'No', relocation: 'Yes', eeo: { veteran: 'No', disability: 'No' } } };
  for (const row of rows) {
    const g = read(formPage(row.body)).fields.find((f) => f.name === row.name);
    assert.ok(g, `${row.at}: the group is read`);
    assert.ok(!g.label.includes(row.other), `${row.at}: ${g.label}`);
    const { fields } = resolveFields({ fields: [{ ...g, key: null }] }, profile);
    assert.ok(fields[0].value === undefined || ownKey[row.name].test(String(fields[0].key ?? '')), `${row.at}: ${JSON.stringify(fields[0])}`);
  }
});

test('radio group: end to end, the wrap rows before a fieldset take no other question\'s answer, are clicked nowhere for one, and are never recorded ok from one', async () => {
  for (const row of wrapRows().filter((r) => / (p|h4) forLabels fieldset$/.test(r.at) || /^S .* forLabels$/.test(r.at))) {
    const s = await session(formPage(row.body), { profile: ROUND4_PROFILE });
    const p = planned(s.plan, `#${row.name}y`);
    assert.ok(p && (blank(p) || ownKey[row.name].test(String(p.key))), `${row.at}: ${JSON.stringify(p)}`);
    if (blank(p)) assert.deepEqual(s.clicked, [], row.at);
    assert.ok(!s.said.some((l) => /\|\s*ok\s*\|/.test(l) && l.includes(row.other)), `${row.at}: ${s.said.join('\n')}`);
  }
});

test('radio group: a wrapping label with nothing else in its block names the group; with another question beside it, inside it or around it the group is asked', async () => {
  const pressed = (n) => `<button type="button" id="${n}0" aria-pressed="false">Yes</button><button type="button" id="${n}1" aria-pressed="false">No</button>`;
  const named = {
    'bare wrap': `<div class="q">${WRAPS.bare('vet', VET_Q)}</div>`,
    'wrap with label[for] options in a fieldset': `<fieldset>${WRAPS.forLabels('vet', VET_Q)}</fieldset>`,
    'wrap with a label[for] on the first radio': `<div class="q"><label for="vety">${VET_Q} <input type="radio" id="vety" name="vet" value="Yes"> Yes <input type="radio" id="vetn" name="vet" value="No"> No</label></div>`,
    'radiogroup labelledby the wrap': `<div role="radiogroup" aria-labelledby="w"><label id="w">${VET_Q}<span>${radios('vet')}</span></label></div>`,
    'radiogroup labelledby a span in the wrap': `<div role="radiogroup" aria-labelledby="t"><label><span id="t">${VET_Q}</span><span>${radios('vet')}</span></label></div>`,
  };
  for (const [k, body] of Object.entries(named)) {
    const g = read(formPage(body)).fields.find((f) => f.name === 'vet');
    assert.deepEqual([g.label, g.options], [VET_Q, ['Yes', 'No']], k);
    const s = await session(formPage(body), { profile: ROUND4_PROFILE });
    assert.equal(planned(s.plan, '#vety').key, 'eeo.veteran', k);
    assert.deepEqual(s.clicked, ['vetn'], k);
  }
  const asked = {
    'own text after the options': `<div class="q"><p>${AUTHORIZED}</p><label><input type="radio" id="vety" name="vet" value="Yes"> Yes <input type="radio" id="vetn" name="vet" value="No"> No ${VET_Q}</label></div>`,
    'own text between the options': `<div class="q"><p>${AUTHORIZED}</p><label><input type="radio" id="vety" name="vet" value="Yes"> Yes ${VET_Q} <input type="radio" id="vetn" name="vet" value="No"> No</label></div>`,
    'nested: another question outside the own wrap': `<div class="q"><label>${AUTHORIZED}<label>${VET_Q}<span>${wrapped('vet')}</span></label></label></div>`,
    'nested: another question inside the own wrap': `<div class="q"><label>${VET_Q}<label>${AUTHORIZED}<span>${wrapped('vet')}</span></label></label></div>`,
    'wrap holding another field': `<div class="q"><p>${AUTHORIZED}</p><label>${VET_Q} <input type="radio" id="vety" name="vet" value="Yes"> Yes <input type="radio" id="vetn" name="vet" value="No"> No <input type="text" id="why"></label></div>`,
    'wrap whose for names another field': `<div class="q"><p>${AUTHORIZED}</p><label for="x">${VET_Q}<span>${radios('vet')}</span></label><input type="text" id="x"></div>`,
    'another question as the wrap, own line before it': `<div class="q"><p>${VET_Q}</p><label>${AUTHORIZED}<span>${radios('vet')}</span></label></div>`,
    'radiogroup labelledby another question, own wrap inside': `<div class="q"><span id="t">${AUTHORIZED}</span><div role="radiogroup" aria-labelledby="t"><label>${VET_Q}<span>${radios('vet')}</span></label></div></div>`,
    'inner radiogroup aria-label of another question inside the own wrap': `<label>${VET_Q}<div role="radiogroup" aria-label="${AUTHORIZED}">${radios('vet')}</div></label>`,
    'radiogroup labelledby a span of another question inside a wrap holding the own question': `<div role="radiogroup" aria-labelledby="t"><label><span id="t">${AUTHORIZED}</span> ${VET_Q} <span>${radios('vet')}</span></label></div>`,
    'one option label holding the question': `<div class="q"><label class="eyebrow">${AUTHORIZED}</label><label>${VET_Q} <input type="radio" id="vety" name="vet" value="Yes"> Yes</label><label><input type="radio" id="vetn" name="vet" value="No"> No</label></div>`,
  };
  for (const [k, body] of Object.entries(asked)) {
    const g = read(formPage(body)).fields.find((f) => f.name === 'vet');
    assert.equal(g.label, unread('vet'), k);
    const s = await session(formPage(body), { profile: ROUND4_PROFILE });
    assert.ok(blank(planned(s.plan, '#vety')), k);
    assert.deepEqual(s.clicked, [], k);
  }
  for (const [k, body] of Object.entries({
    'pressed buttons in a wrap under another question\'s line': `<div class="q"><label class="eyebrow">${AUTHORIZED}</label><label>${VET_Q} ${pressed('pv')}</label></div>`,
    'pressed buttons in a wrap holding another question, own line before it': `<div class="q"><p>${VET_Q}</p><label>${AUTHORIZED}<span>${pressed('pv')}</span></label></div>`,
  })) {
    const g = read(formPage(body)).fields.find((f) => f.widget && f.selector === '#pv0');
    assert.equal(g.label, unread('#pv0'), k);
  }
  assert.equal(read(formPage(`<div class="q"><label>${VET_Q} ${pressed('pv')}</label></div>`)).fields.find((f) => f.selector === '#pv0').label, VET_Q);
});

test('radio group: a user answer to a veteran group in a wrapping label under a relocation line is never saved under the relocation question', async () => {
  const RELOC = 'Are you willing to relocate?';
  const r = sessionRoot({ plan: emptyPlan, profile: PROFILE });
  try {
    const got = read(formPage(`<div class="q"><p>${RELOC}</p><fieldset><label class="question">${VET_Q}<span>${radios('vet')}</span></label></fieldset></div>`));
    assert.notEqual(got.fields.find((f) => f.name === 'vet').label, RELOC);
    await importRead(r, got);
    r.lines.length = 0;
    assert.equal(await r.run(['answer', '--batch-id', BATCH, '--item', '1', '--field', '#vety', '--value', 'No', '--source', 'user']), 0, r.lines.join('\n'));
    assert.equal(profileOf(r), PROFILE, 'nothing saved');
  } finally {
    r.cleanup();
  }
});

test('radio group: a radiogroup whose aria-labelledby names its own starred question stays required when another field shares its block', async () => {
  const aria = '<div role="radio" id="gcit0" aria-checked="false" tabindex="0">Yes</div><div role="radio" id="gcit1" aria-checked="false" tabindex="0">No</div>';
  const text = '<div class="nb"><label for="nb">Preferred name</label><input type="text" id="nb"></div>';
  for (const [k, options, at] of [['ARIA radios', aria, '#gcit0'], ['native radios', radios('gcit'), '#gcity']]) {
    const body = `<div class="sec"><span id="gq">Are you a U.S. citizen? *</span><div class="q"><div role="radiogroup" aria-labelledby="gq">${options}</div>${text}</div></div>`;
    const g = read(formPage(body)).fields.find((f) => f.selector === at);
    assert.equal(g.required, true, k);
    const s = await session(formPage(body));
    assert.equal(s.code, gate.EXIT.needsUser, `${k}: ${s.said.join('\n')}`);
    assert.ok(!s.said.some((l) => l.includes('the tab is ready')), `${k}: ${s.said.join('\n')}`);
  }
});

test('radio group: a page that renumbers its groups between the read and the fill gives no group another one\'s answer, and record says MISMATCH', async () => {
  const grp = (i, q) => `<div class="q"><label class="question">${q}</label><input type="radio" id="q${i}_0" name="q${i}" value="Yes"><label for="q${i}_0">Yes</label><input type="radio" id="q${i}_1" name="q${i}" value="No"><label for="q${i}_1">No</label></div>`;
  const html = formPage(grp(0, AUTHORIZED) + grp(1, SPONSOR));
  const moved = formPage(grp(0, 'Have you worked for this company before?') + grp(1, AUTHORIZED) + grp(2, SPONSOR));
  const s = await session(html, { fillHtml: moved, profile: ROUND4_PROFILE });
  assert.equal(planned(s.plan, '#q0_0').value, 'Yes');
  assert.deepEqual(s.clicked, [], 'nothing is clicked at a selector that now holds another question');
  const rows = s.said.filter((l) => l.startsWith('| '));
  for (const q of [AUTHORIZED, SPONSOR]) assert.ok(rows.some((l) => l.includes(q) && /\|\s*MISMATCH\s*\|/.test(l)), rows.join('\n'));
  assert.ok(!rows.some((l) => /\|\s*ok\s*\|/.test(l) && (l.includes(AUTHORIZED) || l.includes(SPONSOR))), rows.join('\n'));
  assert.notEqual(s.code, 0);
  // The record alone: a selector match whose read name is another question is not this field.
  const plan = { fields: [{ label: AUTHORIZED, selector: '#q0_0', kind: 'radio', value: 'Yes' }] };
  const after = { fields: [{ selector: '#q0_0', label: 'Have you worked for this company before?', name: 'q0', type: 'radio', checked: true, value: 'Yes', text: 'Yes' }] };
  const row = gate.compareRead(plan, after).rows.find((r) => r.label === AUTHORIZED);
  assert.equal(row.status, 'MISMATCH');
  assert.match(row.page, /another question at this selector: Have you worked/);
});

// Option text is strict. A question placed inside an option's text (after it, before it, in the same text
// node, in a span, p, div or after a <br>), a question label[for] the first radio whose options are named otherwise,
// and option texts read from different kinds of source leave the group asked, whatever stands beside it.
const R6_OWN = { vet: [VET_Q, 'Protected veteran status'], cit: ['Are you a U.S. citizen?'] };
const r6radio = (n, i, v, extra = '') => `<input type="radio" id="${n}${i}" name="${n}"${v === null ? '' : ` value="${v}"`}${extra}>`;
const r6wrap = (n, i, v) => `<label>${r6radio(n, i, v)} ${v}</label>`;
const R6_BODIES = {
  questionAfterOptionInSpan: (n, q) => `<label>${r6radio(n, 0, 'Yes')} Yes</label><label>${r6radio(n, 1, 'No')} No <span class="question">${q}</span></label>`,
  questionSameTextNode: (n, q) => `<label>${r6radio(n, 0, 'Yes')} Yes. ${q}</label>${r6wrap(n, 1, 'No')}`,
  questionSameTextNodeNoStop: (n, q) => `<label>${r6radio(n, 0, null)} Yes ${q}</label><label>${r6radio(n, 1, null)} No</label>`,
  questionBrThenOption: (n, q) => `<label>${q}<br>Yes ${r6radio(n, 0, 'Yes')}</label><label>No ${r6radio(n, 1, 'No')}</label>`,
  questionInP: (n, q) => `<label>${r6radio(n, 0, 'Yes')} Yes<p>${q}</p></label>${r6wrap(n, 1, 'No')}`,
  questionInDiv: (n, q) => `<label>${r6radio(n, 0, 'Yes')} Yes<div>${q}</div></label>${r6wrap(n, 1, 'No')}`,
  questionBeforeMember: (n, q) => `<label>${q} ${r6radio(n, 0, 'Yes')} Yes</label>${r6wrap(n, 1, 'No')}`,
  questionForFirstAriaOptions: (n, q) => `<label for="${n}0">${q}</label>${r6radio(n, 0, 'Yes', ' aria-label="Yes"')}${r6radio(n, 1, 'No', ' aria-label="No"')}`,
  questionForFirstValueOptions: (n, q) => `${r6radio(n, 0, 'Yes')}<label for="${n}0">${q}</label>${r6radio(n, 1, 'No')}<label for="${n}1">No</label>`,
  kindsWrapThenFor: (n, q) => `<label>${r6radio(n, 0, 'Yes')} Yes ${q}</label>${r6radio(n, 1, 'No')}<label for="${n}1">No</label>`,
  pressedButtonHoldsQuestion: (n, q) => `<div class="yn"><button type="button" id="${n}0" aria-pressed="false">Yes ${q}</button><button type="button" id="${n}1" aria-pressed="false">No</button></div>`,
};
const R6_PLACES = {
  none: (b) => `<div class="q">${b}</div>`,
  eyebrow: (b) => `<div class="q"><label class="eyebrow">${AUTHORIZED}</label>${b}</div>`,
  pBeforeFieldset: (b) => `<div class="q"><p>${AUTHORIZED}</p><fieldset>${b}</fieldset></div>`,
  legend: (b) => `<fieldset><legend>${AUTHORIZED}</legend>${b}</fieldset>`,
  groupAria: (b) => `<div role="group" aria-label="${AUTHORIZED}">${b}</div>`,
};
const r6Rows = () => {
  const rows = [];
  for (const [ok, owns] of Object.entries(R6_OWN)) for (const own of owns) for (const [bk, body] of Object.entries(R6_BODIES)) {
    for (const [pk, place] of Object.entries(R6_PLACES)) rows.push({ at: `${ok} "${own}" ${bk} ${pk}`, name: 'g' + ok, body: place(body('g' + ok, own)) });
  }
  return rows;
};
const r6Group = (fields, name) => fields.find((f) => f.name === name || (f.widget && f.selector === `#${name}0`));

test('radio group: a question inside an option\'s text or a for-label among differently named options names no group: no row takes the other question, and resolveFields fills none from it', () => {
  const rows = r6Rows();
  assert.equal(rows.length, 165);
  const profile = { answers: { work_authorization: 'Yes', requires_sponsorship: 'No', relocation: 'Yes', eeo: { veteran: 'No', disability: 'No' } } };
  for (const row of rows) {
    const g = r6Group(read(formPage(row.body)).fields, row.name);
    assert.ok(g, `${row.at}: the group is read`);
    assert.ok(!g.label.includes(AUTHORIZED), `${row.at}: ${g.label}`);
    const { fields } = resolveFields({ fields: [{ ...g, key: null }] }, profile);
    assert.ok(fields[0].value === undefined || ownKey[row.name].test(String(fields[0].key ?? '')), `${row.at}: ${JSON.stringify(fields[0])}`);
  }
});

test('radio group: end to end, the native rows under another question take no other question\'s answer, are clicked nowhere and are never recorded ok from one', async () => {
  for (const row of r6Rows().filter((r) => !/pressedButton| none$/.test(r.at))) {
    const s = await session(formPage(row.body), { profile: ROUND4_PROFILE });
    const p = planned(s.plan, `#${row.name}0`);
    assert.ok(p && (blank(p) || ownKey[row.name].test(String(p.key))), `${row.at}: ${JSON.stringify(p)}`);
    if (blank(p)) assert.deepEqual(s.clicked, [], row.at);
    assert.ok(!s.said.some((l) => /\|\s*ok\s*\|/.test(l) && l.includes(AUTHORIZED)), `${row.at}: ${s.said.join('\n')}`);
  }
});

test('radio group: a user answer to a veteran group whose question sits in its last option label is never saved under the relocation line above it', async () => {
  const RELOC = 'Are you willing to relocate?';
  const r = sessionRoot({ plan: emptyPlan, profile: PROFILE });
  try {
    const got = read(formPage(`<div class="q"><p>${RELOC}</p><fieldset>${R6_BODIES.questionAfterOptionInSpan('vet', VET_Q)}</fieldset></div>`));
    assert.equal(got.fields.find((f) => f.name === 'vet').label, unread('vet'));
    await importRead(r, got);
    r.lines.length = 0;
    assert.equal(await r.run(['answer', '--batch-id', BATCH, '--item', '1', '--field', '#vet0', '--value', 'No', '--source', 'user']), 0, r.lines.join('\n'));
    assert.equal(profileOf(r), PROFILE, 'nothing saved');
  } finally {
    r.cleanup();
  }
});

test('radio group: long and formatted real option texts stay option text, so the group keeps its own question', () => {
  const lf = (n, i, v, t) => `<input type="radio" id="${n}${i}" name="${n}" value="${v}"><label for="${n}${i}">${t}</label>`;
  const il = (n, i, v, t) => `<label><input type="radio" id="${n}${i}" name="${n}" value="${v}"> ${t}</label>`;
  const shapes = {
    'Veteran status': `<fieldset><legend>Veteran status</legend>${lf('g', 0, 'a', 'I identify as one or more of the classifications of protected veteran listed above')}${lf('g', 1, 'b', 'I am not a protected veteran')}${lf('g', 2, 'c', "I don't wish to answer")}</fieldset>`,
    'Do you have a disability?': `<div class="q"><label class="question">Do you have a disability?</label>${il('g', 0, 'Yes', 'Yes, I have a disability (or previously had a disability)')}${il('g', 1, 'No', 'No, I do not have a disability and have not had one in the past')}${il('g', 2, 'Decline', 'I do not want to answer')}</div>`,
    'Are you a U.S. citizen?': `<fieldset><legend>Are you a U.S. citizen?</legend>${lf('g', 0, 'Yes', 'Yes, I am a U.S. citizen')}${lf('g', 1, 'No', 'No, I am not a U.S. citizen')}</fieldset>`,
    'Are you willing to relocate?': `<div class="q"><label class="question">Are you willing to relocate?</label><label><input type="radio" id="g0" name="g" value="Yes"> <b>Yes</b></label><label><input type="radio" id="g1" name="g" value="No"> <b>No</b></label></div>`,
    'Employment type sought': `<fieldset><legend>Employment type sought</legend>${lf('g', 0, 'ft', 'Full time')}${lf('g', 1, 'other', 'Other (e.g. contractor)')}</fieldset>`,
  };
  for (const [q, body] of Object.entries(shapes)) assert.equal(read(formPage(body)).fields.find((f) => f.name === 'g').label, q);
  // A question label whose for names the first radio, the options wrapped by labels of their own: the question.
  assert.equal(read(formPage(`<div class="q"><label for="g0">${VET_Q}</label>${r6wrap('g', 0, 'Yes')}${r6wrap('g', 1, 'No')}</div>`)).fields.find((f) => f.name === 'g').label, VET_Q);
});

test('radio group: a hidden question or an icon\'s aria-label question beside the group vetoes the shown neighbour\'s line', () => {
  const lf = (n, i, v) => `<input type="radio" id="${n}${i}" name="${n}" value="${v}"><label for="${n}${i}">${v}</label>`;
  for (const body of [
    `<div class="q"><label class="eyebrow">${AUTHORIZED}</label><div style="display:none">${VET_Q}</div>${lf('g', 0, 'Yes')}${lf('g', 1, 'No')}</div>`,
    `<div class="q"><label class="eyebrow">${AUTHORIZED}</label><span role="img" aria-label="${VET_Q}">*</span>${lf('g', 0, 'Yes')}${lf('g', 1, 'No')}</div>`,
    `<fieldset><legend>${VET_Q}</legend><div role="radiogroup" aria-label="${AUTHORIZED}">${lf('g', 0, 'Yes')}${lf('g', 1, 'No')}</div></fieldset>`,
  ]) assert.equal(read(formPage(body)).fields.find((f) => f.name === 'g').label, unread('g'), body);
});

test('radio group: text in a display:contents element is shown text, so a neighbour\'s line does not name the group', () => {
  const lf = (n, i, v) => `<input type="radio" id="${n}${i}" name="${n}" value="${v}"><label for="${n}${i}">${v}</label>`;
  for (const body of [
    `<div class="q"><label class="eyebrow">${AUTHORIZED}</label><div style="display:contents">${VET_Q}</div>${lf('g', 0, 'Yes')}${lf('g', 1, 'No')}</div>`,
    `<fieldset><legend>${AUTHORIZED}</legend><span style="display:contents">${VET_Q}</span>${lf('g', 0, 'Yes')}${lf('g', 1, 'No')}</fieldset>`,
  ]) assert.equal(read(formPage(body)).fields.find((f) => f.name === 'g').label, unread('g'), body);
  // Alone, the display:contents text is the group's question.
  assert.equal(read(formPage(`<div class="q"><label style="display:contents">${VET_Q}</label>${lf('g', 0, 'Yes')}${lf('g', 1, 'No')}</div>`)).fields.find((f) => f.name === 'g').label, VET_Q);
});

test('radio group: the fill clicks a group only where its region holds the plan question itself and no other plan question', async () => {
  const yn = (i) => `<input type="radio" id="q${i}_0" name="q${i}" value="Yes"><label for="q${i}_0">Yes</label><input type="radio" id="q${i}_1" name="q${i}" value="No"><label for="q${i}_1">No</label>`;
  const grp = (i, q, hint = '') => `<div class="q"><label class="question">${q}</label>${hint}${yn(i)}</div>`;
  const cases = {
    'a hint quoting the plan question': [formPage(grp(0, AUTHORIZED) + grp(1, SPONSOR)), formPage(grp(0, SPONSOR, `<p class="hint">Answer Yes only if you answered No to "${AUTHORIZED}"</p>`) + grp(1, AUTHORIZED))],
    'a hint after the options': [formPage(grp(0, AUTHORIZED) + grp(1, SPONSOR)), formPage(`<div class="q"><label class="question">${SPONSOR}</label>${yn(0)}<p class="hint">If you answered "${AUTHORIZED}" with No, explain below.</p></div>${grp(1, AUTHORIZED)}`)],
    'a short plan question inside a longer one': [formPage(grp(0, 'Relocation') + grp(1, SPONSOR)), formPage(grp(0, 'Relocation assistance: will you need visa sponsorship to relocate?') + grp(1, 'Relocation'))],
  };
  for (const [k, [html, fillHtml]] of Object.entries(cases)) {
    const s = await session(html, { fillHtml, profile: ROUND4_PROFILE, answers: [['#q0_0', 'Yes']] });
    assert.deepEqual(s.clicked, [], k);
    assert.ok(s.said.some((l) => l.startsWith('| ') && /\|\s*MISMATCH\s*\|/.test(l)), `${k}: ${s.said.join('\n')}`);
    assert.notEqual(s.code, 0, k);
  }
  // N2: an own question holding a link (read as [link]) is still the plan question, and its own answer is clicked.
  const link = formPage(grp(0, 'Are you willing to relocate? See example.com/relocation-policy for details'));
  const s = await session(link, { profile: ROUND4_PROFILE, answers: [['#q0_0', 'Yes']] });
  assert.deepEqual(s.clicked, ['q0_0']);
  // The script carries the plan's choice and protected questions, answered or not.
  const script = pageFillScript([{ label: AUTHORIZED, selector: '#q0_0', kind: 'radio', value: 'Yes' }], [{ label: AUTHORIZED, selector: '#q0_0', kind: 'radio' }, { label: VET_Q, selector: '#v', kind: 'select' }, { label: 'City', selector: '#c', kind: 'text' }]);
  assert.match(script, /Are you a protected veteran\?/);
  assert.doesNotMatch(script, /"City"/);
});

// ---- The protected-family guard (what a group's own texts say, not where they stand), relaxed option-text
// shape rules for real option sets, and the fill's whole-question and other-question checks.

const STATEMENT = 'Protected veteran status';
const r7wrap = (n, i, v, t = v) => `<label>${r6radio(n, i, v)} ${t}</label>`;
const r7for = (n, i, v, t = v) => `${r6radio(n, i, v)}<label for="${n}${i}">${t}</label>`;
// Statement-form own questions inside an option's text that every option-text shape rule passes: the own question names
// the veteran family, the neighbour work eligibility.
const R7_BODIES = {
  usAbbreviation: (n) => `<label>${r6radio(n, 0, 'Yes')} Yes, U.S. ${STATEMENT}</label>${r7wrap(n, 1, 'No')}`,
  noCommaBesideBareYes: (n) => `${r7wrap(n, 0, '1', 'Yes')}<label>${r6radio(n, 1, '2')} No, ${STATEMENT}</label>`,
  yesComma: (n) => `<label>${r6radio(n, 0, 'Yes')} Yes, ${STATEMENT}</label>${r7wrap(n, 1, 'No')}`,
  forLabelsQuestionInLast: (n) => `${r7for(n, 0, 'a', 'I am')}${r7for(n, 1, 'b', `I am not ${STATEMENT}`)}`,
  wordOption: (n) => `<label>${r6radio(n, 0, 'a')} Agree ${STATEMENT}</label>${r7wrap(n, 1, 'b', 'Disagree')}`,
  hiddenStatement: (n) => `<span style="display:none">${STATEMENT}</span>${r7for(n, 0, 'Yes')}${r7for(n, 1, 'No')}`,
  ariaOnly: (n) => `${r6radio(n, 0, 'a', ` aria-label="Agree ${STATEMENT}"`)}${r6radio(n, 1, 'b', ' aria-label="Disagree"')}`,
  pressed: (n) => `<div class="yn"><button type="button" id="${n}0" aria-pressed="false">Agree ${STATEMENT}</button><button type="button" id="${n}1" aria-pressed="false">Disagree</button></div>`,
};
const r7Rows = () => Object.entries(R7_BODIES).flatMap(([bk, body]) => Object.entries(R6_PLACES).filter(([pk]) => pk !== 'none').map(([pk, place]) => ({ at: `${bk} ${pk}`, name: 'gvet', body: place(body('gvet')) })));

test('radio group: a statement-form own question in an option names a protected family the neighbour does not, so no row takes the neighbour\'s question, and resolveFields fills none from it', () => {
  const rows = r7Rows();
  assert.equal(rows.length, 32);
  const profile = { answers: { work_authorization: 'Yes', requires_sponsorship: 'No', relocation: 'Yes', eeo: { veteran: 'No', disability: 'No' } } };
  for (const row of rows) {
    const g = r6Group(read(formPage(row.body)).fields, row.name);
    assert.ok(g, `${row.at}: the group is read`);
    assert.equal(g.label, g.widget ? unread('#gvet0') : unread('gvet'), row.at);
    assert.equal(g.questionRead, false, row.at);
    const { fields } = resolveFields({ fields: [{ ...g, key: null }] }, profile);
    assert.equal(fields[0].value, undefined, row.at);
  }
});

test('radio group: end to end, the native statement rows under the authorization question take nothing, are clicked nowhere and are never recorded ok', async () => {
  for (const row of r7Rows().filter((r) => !/^pressed/.test(r.at))) {
    const s = await session(formPage(row.body), { profile: ROUND4_PROFILE });
    const p = planned(s.plan, '#gvet0');
    assert.ok(p && blank(p), `${row.at}: ${JSON.stringify(p)}`);
    assert.deepEqual(s.clicked, [], row.at);
    assert.ok(!s.said.some((l) => /\|\s*ok\s*\|/.test(l) && l.includes(AUTHORIZED)), `${row.at}: ${s.said.join('\n')}`);
  }
});

test('radio group: a user answer to a veteran group whose option states the question, under a relocation line, is never saved', async () => {
  const r = sessionRoot({ plan: emptyPlan, profile: PROFILE });
  try {
    const got = read(formPage(`<div class="q"><p>Are you willing to relocate?</p><fieldset>${R7_BODIES.yesComma('vet')}</fieldset></div>`));
    assert.equal(got.fields.find((f) => f.name === 'vet').label, unread('vet'));
    await importRead(r, got);
    r.lines.length = 0;
    assert.equal(await r.run(['answer', '--batch-id', BATCH, '--item', '1', '--field', '#vet0', '--value', 'No', '--source', 'user']), 0, r.lines.join('\n'));
    assert.equal(profileOf(r), PROFILE, 'nothing saved');
  } finally {
    r.cleanup();
  }
});

test('radio group: the plan side refuses a group whose options name a protected family its label does not, whatever the read said', () => {
  const field = { label: AUTHORIZED, type: 'radio', options: [`Yes, ${STATEMENT}`, 'No'] };
  assert.equal(questionNotRead(field), true);
  assert.equal(saveDecision({ ...field, value: 'No' }).action, 'refused');
  const { fields } = resolveFields({ fields: [{ ...field, key: 'work_authorization', selector: '#g0' }] }, { answers: { work_authorization: 'Yes' } });
  assert.equal(fields[0].value, undefined);
  assert.equal(checkSessionAnswer({ field, value: 'Yes', source: 'profile:work_authorization' }).ok, false);
  // Its own family in its options, or options naming none, keep the group's question.
  assert.equal(questionNotRead({ label: 'Veteran status', type: 'radio', options: ['I am a protected veteran', 'I am not a protected veteran'] }), false);
  assert.equal(questionNotRead({ label: AUTHORIZED, type: 'radio', options: ['Yes - I am authorized to work in the U.S.', 'No'] }), false);
  assert.equal(questionNotRead({ label: 'Are you willing to relocate?', type: 'radio', options: ['Yes', 'No', 'N/A'] }), false);
  // A select is no choice group: its options are not weighed.
  assert.equal(questionNotRead({ label: 'Preferred office', type: 'select', options: ['Remote', 'Veterans Plaza'] }), false);
});

// Real option sets under their own question, in the markups real forms use (Workday/iCIMS label[for] after the radio
// in a legend, a Bootstrap question label, Lever's wrapping label, LinkedIn's doubled legend, Ashby's buttons).
const R7_SETS = {
  'Veteran status': ['I identify as one or more of the classifications of protected veteran listed above', 'I am not a protected veteran', "I don't wish to answer"],
  'Please select the veteran status which most accurately describes your status': ['I am not a veteran', 'I identify as one or more of the classifications of protected veterans', 'I am a veteran, but I am not a protected veteran', 'I do not wish to self-identify'],
  'Disability status': ['Yes, I have a disability, or have had one in the past', 'No, I do not have a disability and have not had one in the past', 'I do not want to answer'],
  Gender: ['Male', 'Female', 'Non-binary', 'Decline To Self Identify'],
  'Are you Hispanic/Latino?': ['Yes', 'No', 'Decline To Self Identify'],
  Race: ['American Indian or Alaska Native', 'Asian', 'Black or African American', 'Native Hawaiian or Other Pacific Islander', 'White', 'Two or More Races', 'Decline To Self Identify'],
  'Race/Ethnicity': ['Hispanic or Latino: A person of Cuban, Mexican, or other Spanish culture or origin regardless of race.', 'White (Not Hispanic or Latino): A person having origins in any of the original peoples of Europe.', 'I do not wish to self-identify'],
  'Will you now or in the future require sponsorship for employment visa status?': ['Yes, I will require sponsorship', 'No, I will not require sponsorship'],
  'Are you a U.S. citizen?': ['U.S. citizen', 'Not a U.S. citizen'],
  [AUTHORIZED]: ['Yes - I am authorized to work in the U.S.', 'No - I am not authorized'],
  'Do you hold an active security clearance?': ['Yes', 'No', 'N/A'],
  'Are you open to working on-site?': ['Yes', 'No', 'No preference'],
  'How did you hear about us?': ['LinkedIn', 'Referral', 'Job board', 'Other:'],
  'Which office would you join?': ['St. Louis, MO', 'Washington, D.C.', 'Remote'],
};
const R7_MARKUPS = {
  forInLegend: (n, q, o) => `<fieldset><legend>${q}</legend>${o.map((t, i) => r7for(n, i, /^yes\b/i.test(t) ? 'Yes' : /^no\b/i.test(t) ? 'No' : String(i + 1), t)).join('')}</fieldset>`,
  bootstrap: (n, q, o) => `<div class="q"><label class="form-label">${q} *</label>${o.map((t, i) => `<div class="form-check">${r7for(n, i, t)}</div>`).join('')}</div>`,
  leverWrap: (n, q, o) => `<li class="application-question"><div class="application-label"><div class="text">${q}<span class="required">✱</span></div></div><ul>${o.map((t, i) => `<li><label>${r6radio(n, i, t)}<span>${t}</span></label></li>`).join('')}</ul></li>`,
  linkedinLegend: (n, q, o) => `<fieldset><legend><span aria-hidden="true">${q}</span><span class="visually-hidden">${q}</span></legend>${o.map((t, i) => `<div>${r7for(n, i, t)}</div>`).join('')}</fieldset>`,
  ashby: (n, q, o) => `<div class="q"><label class="question">${q}</label><div class="yn">${o.map((t, i) => `<button type="button" id="${n}${i}" aria-pressed="false">${t}</button>`).join('')}</div></div>`,
};

test('radio group: real option sets (EEO, work eligibility, N/A, No preference, Other:, St. Louis) keep their own question in every real markup', () => {
  let rows = 0;
  for (const [q, options] of Object.entries(R7_SETS)) for (const [mk, markup] of Object.entries(R7_MARKUPS)) {
    const g = read(formPage(markup('g', q, options))).fields.find((f) => f.name === 'g' || (f.widget && f.selector === '#g0'));
    assert.ok(g && g.label.replace(/[\s*✱]+$/, '').startsWith(q), `${q} / ${mk}: ${g && g.label}`);
    assert.notEqual(g.questionRead, false, `${q} / ${mk}`);
    rows += 1;
  }
  assert.equal(rows, 70);
});

const r7yn = (i) => `<input type="radio" id="q${i}_0" name="q${i}" value="Yes"><label for="q${i}_0">Yes</label><input type="radio" id="q${i}_1" name="q${i}" value="No"><label for="q${i}_1">No</label>`;
const r7grp = (i, q, hint = '') => `<div class="q"><label class="question">${q}</label>${hint}${r7yn(i)}</div>`;
const R7_RELOCATE = 'Are you willing to relocate?';

test('radio group: the fill compares the whole question (past the read\'s cap, a leading "*"), and another plan label only as whole words', async () => {
  const long = `By selecting Yes, I confirm that ${'the details in this synthetic application are complete and accurate to the best of my knowledge, and a false statement may end it. '.repeat(4)}Do you agree?`;
  const cases = {
    'a question longer than the read keeps': [formPage(r7grp(0, long)), [['#q0_0', 'Yes']]],
    'a short protected label as a word in a section intro': [formPage(`<div class="field"><label for="gen">Gender</label><select id="gen"><option value="">Select</option><option>Decline</option></select></div><section><h3>Relocation</h3><p>We welcome every candidate whatever their gender.</p>${r7grp(0, R7_RELOCATE)}</section>`), [['#q0_0', 'Yes']]],
    'a short protected label inside another word': [formPage(`<div class="field"><label for="age">Age</label><input id="age" type="text"></div><section><h3>Relocation</h3><p>See the relocation page for the package.</p>${r7grp(0, R7_RELOCATE)}</section>`), [['#q0_0', 'Yes']]],
    'a wrapping label whose question starts with "*"': [formPage(`<div class="q"><label><span class="req">*</span> ${R7_RELOCATE} <input type="radio" id="q0_0" name="q0" value="Yes"> Yes <input type="radio" id="q0_1" name="q0" value="No"> No</label></div>`), [['#q0_0', 'Yes']]],
  };
  for (const [k, [html, answers]] of Object.entries(cases)) {
    const s = await session(html, { profile: ROUND4_PROFILE, answers });
    assert.deepEqual(s.clicked, ['q0_0'], k);
  }
  // The read keeps the digest of the whole question, which the plan carries into the fill script.
  const got = formReadFromPage({ host: '127.0.0.1', pathParts: ['fixture', 'form'], url: 'http://127.0.0.1/fixture/form', fields: read(formPage(r7grp(0, long))).fields });
  const g = got.read.fields.find((f) => f.name === 'q0');
  assert.equal(g.label.length, 500);
  assert.match(g.questionDigest, /^[0-9a-f]+$/);
  assert.match(pageFillScript([{ ...g, kind: 'radio', value: 'Yes' }]), new RegExp(`"questionDigest":"${g.questionDigest}"`));
});

test('radio group: a group that is not the plan\'s at its selector is not clicked by a hint or an outside aria-labelledby piece equal to the plan question', async () => {
  const cases = {
    'a hint span equal to the plan question': formPage(r7grp(0, VET_Q, `<p class="hint">You answered <span>${AUTHORIZED}</span> on the last page.</p>`)),
    'the same hint in upper case': formPage(r7grp(0, VET_Q, `<p class="hint">Previous page: <b>${AUTHORIZED.toUpperCase()}</b></p>`)),
    'an aria-labelledby element outside the region': formPage(`<p id="auq">${AUTHORIZED}</p><div class="field"><label for="x">City</label><input id="x"></div><div class="q"><label class="question">${VET_Q}</label>${r7yn(0).replace(/ value=/g, ' aria-labelledby="auq" value=')}</div>`),
  };
  for (const [k, fillHtml] of Object.entries(cases)) {
    const s = await session(formPage(r7grp(0, AUTHORIZED)), { fillHtml, profile: ROUND4_PROFILE });
    assert.deepEqual(s.clicked, [], k);
    assert.notEqual(s.code, 0, k);
  }
});

// ---- The family guard tuned to real EEO wordings, descriptions inside a group's box, help lines in the fill
// region, statement options under a line outside the group, and the record's long-question compare.
const R8_PROFILE = PROFILE.replace('  eeo:\n    veteran: "No"', ['  relocation: "Yes"', '  eeo:', '    veteran: "I am not a protected veteran"', '    gender: "Female"',
  '    race_ethnicity: "Asian"', '    disability: "No, I do not have a disability and have not had one in the past"'].join('\n'));
const R8_RACE = ['American Indian or Alaska Native', 'Asian', 'Black or African American', 'Native Hawaiian or Other Pacific Islander', 'White', 'Two or More Races', 'I do not wish to answer'];
const R8_UK = ['Asian or Asian British', 'Black, Black British, Caribbean or African', 'Mixed or multiple ethnic groups', 'White', 'Other ethnic group', 'Prefer not to say'];
const R8_DEMO = ['Black or of African descent', 'East Asian', 'Hispanic, Latinx or of Spanish Origin', 'Middle Eastern or North African', 'South Asian', 'White or European', "I don't wish to answer"];
const R8_VET = ['I identify as one or more of the classifications of protected veteran', 'I am not a protected veteran', "I don't wish to answer"];
const R8_GEN = ['Male', 'Female', 'Non-binary', 'I do not wish to answer'];
const R8_CC = ['Yes, I have a disability, or have had one in the past', 'No, I do not have a disability and have not had one in the past', 'I do not want to answer'];
// Synthetic definition and statement text of the kinds real EEO sections show beside the options.
const R8_TEXT = {
  vevraa: 'We ask this to measure our outreach to protected veterans. A disabled veteran is a veteran of the armed forces who is entitled to compensation, or who left active duty because of a service-connected disability. A campaign badge veteran served in a campaign for which a badge has been authorized.',
  eo: 'We are an equal opportunity employer and consider every applicant without regard to race, religion, sex, sexual orientation, gender identity, national origin, age, disability or veteran status.',
};
// Two real markups: a fieldset legend over label[for] options (Workday, iCIMS), and Lever's
// wrapping labels under a question div. extra puts a text before or after the options, inside the options' box, or on an
// element each member names by aria-describedby.
const R8_MARKUPS = {
  legendFor: (n, q, o, extra = '', text = '') => `<fieldset${extra === 'describedby' ? ` aria-describedby="${n}d"` : ''}><legend>${q}</legend>${extra === 'before' ? `<p>${text}</p>` : ''}${extra === 'inbox' ? '<div>' : ''}${o.map((t, i) => `<input type="radio" id="${n}${i}" name="${n}" value="${t}"><label for="${n}${i}">${t}</label>`).join('')}${extra === 'inbox' ? `<p>${text}</p></div>` : ''}${extra === 'after' ? `<p>${text}</p>` : ''}</fieldset>${extra === 'describedby' ? `<p id="${n}d">${text}</p>` : ''}`,
  leverWrap: (n, q, o, extra = '', text = '') => `<li class="application-question"><div class="application-label"><div class="text">${q}</div></div>${extra === 'before' ? `<p>${text}</p>` : ''}<div class="application-field"><ul>${o.map((t, i) => `<li><label><input type="radio" name="${n}" id="${n}${i}" value="${t}"${extra === 'describedby' ? ` aria-describedby="${n}d"` : ''}><span>${t}</span></label></li>`).join('')}</ul>${extra === 'inbox' ? `<p>${text}</p>` : ''}</div>${extra === 'after' ? `<p>${text}</p>` : ''}</li>${extra === 'describedby' ? `<p id="${n}d">${text}</p>` : ''}`,
};
const r8Own = (g, q) => Boolean(g) && g.questionRead !== false && g.label.replace(/[\s*]+$/, '') === q.replace(/[\s*]+$/, '');

test('radio group: real EEO and eligibility wordings the family table lacked keep their own question, on the read and the plan side', () => {
  const rows = {
    'What is your racial/ethnic background?': R8_RACE, 'What is your ethnic group?': R8_UK, 'Ethnic origin': R8_UK, 'Racial identity': R8_RACE, 'Ethnic background': R8_RACE,
    'How would you describe your racial/ethnic background?': R8_DEMO, 'How do you identify?': R8_GEN, 'I identify as:': R8_GEN, 'Which of the following best describes you?': R8_VET,
    'Voluntary self-identification': R8_CC, 'Protected veteran status': ['I am a veteran with a service-connected disability', 'I am a protected veteran', 'I am not a protected veteran'],
    'Are you legally eligible to work in the United States?': ['Yes, I am a U.S. citizen or permanent resident', 'Yes, I hold a work visa', 'No'],
    'Are you able to work in the U.S. without restrictions?': ['Yes, I am a citizen or permanent resident', 'No, I need a visa'],
    'What is your current immigration status?': ['U.S. Citizen', 'Permanent Resident', 'H-1B Visa', 'Other'],
    'Are you over 18?': ['Yes, I am 18 years of age or older', 'No'],
  };
  for (const [q, options] of Object.entries(rows)) for (const [mk, markup] of Object.entries(R8_MARKUPS)) {
    const g = read(formPage(markup('g', q, options))).fields.find((f) => f.name === 'g');
    assert.ok(r8Own(g, q), `${q} / ${mk}: ${g && g.label}`);
    assert.equal(questionNotRead({ label: q, type: 'radio', options }), false, q);
  }
});

test('radio group: race wordings, a veteran option naming a service-connected disability and describedby definitions fill from their own key', async () => {
  const rows = [
    ['What is your racial/ethnic background?', R8_RACE, '', '', 'g1'], ['Racial identity', R8_RACE, '', '', 'g1'], ['Ethnic background', R8_RACE, '', '', 'g1'],
    ['Protected veteran status', ['I am a veteran with a service-connected disability', 'I am a protected veteran', 'I am not a protected veteran'], '', '', 'g2'],
    ['Veteran status', R8_VET, 'describedby', R8_TEXT.vevraa, 'g1'], ['Gender', R8_GEN, 'describedby', R8_TEXT.eo, 'g1'],
  ];
  for (const [q, options, extra, text, want] of rows) for (const [mk, markup] of Object.entries(R8_MARKUPS)) {
    const s = await session(formPage(markup('g', q, options, extra, text)), { profile: R8_PROFILE });
    const p = planned(s.plan, '#g0');
    assert.ok(p && p.label === q && /^eeo\./.test(p.key), `${q} / ${mk}: ${JSON.stringify(p)}`);
    assert.deepEqual(s.clicked, [want], `${q} / ${mk}`);
  }
});

test('radio group: an option word inside a non-protected phrase names no family (hours, belts, military time, a job fair, over 18)', () => {
  const rows = {
    'How many hours per week are you available?': ['Under 20', '20 to 40', 'Over 40'],
    'Six Sigma certification level': ['White Belt', 'Yellow Belt', 'Green Belt', 'Black Belt', 'None'],
    'Preferred time format': ['12-hour', '24-hour (military time)'],
    'How did you hear about us?': ['LinkedIn', 'Military or veteran job fair', 'Employee referral', 'Other'],
    'Are you over 18?': ['Yes, I am 18 years of age or older', 'No'],
  };
  for (const [q, options] of Object.entries(rows)) for (const [mk, markup] of Object.entries(R8_MARKUPS)) {
    const g = read(formPage(markup('g', q, options))).fields.find((f) => f.name === 'g');
    assert.ok(r8Own(g, q), `${q} / ${mk}: ${g && g.label}`);
    assert.equal(questionNotRead({ label: q, type: 'radio', options }), false, q);
  }
  // The phrase list removes only those phrases: a veteran option under an hours question still clashes.
  assert.equal(questionNotRead({ label: 'How many hours per week are you available?', type: 'radio', options: ['Over 40', 'Yes, I am a protected veteran'] }), true);
});

test('radio group: a description in the group\'s box (definitions, an EEO statement) names nothing, so the group keeps its own question and fills from its own key', async () => {
  const rows = [['Veteran status', R8_VET, 'before', R8_TEXT.vevraa, 'g1'], ['Veteran status', R8_VET, 'after', R8_TEXT.vevraa, 'g1'], ['Veteran status', R8_VET, 'inbox', R8_TEXT.vevraa, 'g1'], ['Gender', R8_GEN, 'before', R8_TEXT.eo, 'g1']];
  for (const [q, options, extra, text, want] of rows) for (const [mk, markup] of Object.entries(R8_MARKUPS)) {
    const s = await session(formPage(markup('g', q, options, extra, text)), { profile: R8_PROFILE });
    const p = planned(s.plan, '#g0');
    assert.ok(p && p.label === q && /^eeo\./.test(p.key), `${q} ${extra} / ${mk}: ${JSON.stringify(p)}`);
    assert.deepEqual(s.clicked, [want], `${q} ${extra} / ${mk}`);
  }
  // A long run that asks for something, a short line and a run with a "?" still stand for a question: the group is asked.
  for (const text of ['Please indicate whether you will now or in the future require sponsorship for an employment visa.', 'Sponsorship needed.', 'Will you now or in the future require sponsorship for an employment visa? Tell us below.']) {
    for (const [mk, markup] of Object.entries(R8_MARKUPS)) {
      const g = read(formPage(markup('g', AUTHORIZED, ['Yes', 'No'], 'before', text))).fields.find((f) => f.name === 'g');
      assert.equal(g.label, unread('g'), `${text} / ${mk}`);
    }
  }
});

test('radio group: a help line ending in "?" beside the group does not stop the fill; another field\'s or the applicant\'s question does', async () => {
  const fs = (n, q, o) => `<fieldset><legend>${q}</legend>${o.map((t, i) => `<input type="radio" id="${n}${i}" name="${n}" value="${t}"><label for="${n}${i}">${t}</label>`).join('')}</fieldset>`;
  const help = '<h4>Why are you being asked to complete this form?</h4><p>We are a federal contractor that measures its outreach.</p><h4>How do you know if you have a disability?</h4><p>A disability is a condition that limits a major life activity.</p>';
  const clickedCases = {
    'a section intro "Why do we ask?"': formPage(`<section><h3>Voluntary self-identification</h3><p>Why do we ask?</p><p>We use this to measure our outreach.</p>${fs('g', 'Veteran status', R8_VET)}</section>`),
    'CC-305 headings in the section': formPage(`<section>${help}${fs('g', 'Disability status', R8_CC)}</section>`),
    'CC-305 headings in a div, a name field after it': formPage(`<div class="cc"><div>${help}${fs('g', 'Disability status', R8_CC)}</div><div class="field"><label for="sig">Your name</label><input id="sig" type="text"></div></div>`),
    'a help span after the fieldset': formPage(`<div class="eeo">${fs('g', 'Veteran status', R8_VET)}<span class="help">What is a protected veteran?</span></div>`),
  };
  for (const [k, html] of Object.entries(clickedCases)) {
    const s = await session(html, { profile: R8_PROFILE });
    assert.deepEqual(s.clicked, ['g1'], k);
    assert.equal(s.code, 0, `${k}: ${s.said.join('\n')}`);
  }
  // At the fill, the same region shows a yes or no question put to the applicant, or a question naming another family:
  // the group is left to the session.
  const blocked = {
    'an applicant question of the same family': formPage(`<div class="q"><label class="question">${AUTHORIZED}</label><p>Are you a U.S. citizen?</p>${r7yn(0)}</div>`),
    'a help-shaped line naming another family': formPage(`<div class="q"><label class="question">${AUTHORIZED}</label><p>What is a protected veteran?</p>${r7yn(0)}</div>`),
  };
  for (const [k, fillHtml] of Object.entries(blocked)) {
    const s = await session(formPage(r7grp(0, AUTHORIZED)), { fillHtml, profile: R8_PROFILE });
    assert.deepEqual(s.clicked, [], k);
  }
});

test('radio group: an option stating something never takes its name from a line or label outside its fieldset or group', async () => {
  const states = {
    yesComma: (n, own) => `<label>${r6radio(n, 0, 'Yes')} Yes, ${own}</label>${r7wrap(n, 1, 'No')}`,
    wordOption: (n, own) => `<label>${r6radio(n, 0, 'a')} Agree ${own}</label>${r7wrap(n, 1, 'b', 'Disagree')}`,
  };
  const owns = ['Visa sponsorship needed', 'U.S. citizenship', 'Status code A', 'Willing to relocate', 'Veterano protegido', 'Native speaker of English'];
  const places = {
    pBeforeFieldset: (q, b) => `<div class="q"><p>${q}</p><fieldset>${b}</fieldset></div>`,
    labelBeforeFieldset: (q, b) => `<div class="q"><label class="question">${q}</label><fieldset>${b}</fieldset></div>`,
  };
  for (const own of owns) for (const [sk, style] of Object.entries(states)) for (const [pk, place] of Object.entries(places)) {
    const s = await session(formPage(place(AUTHORIZED, style('g', own))), { profile: R8_PROFILE });
    const p = planned(s.plan, '#g0');
    assert.ok(p && p.label === unread('g') && blank(p), `${own} / ${sk} / ${pk}: ${JSON.stringify(p)}`);
    assert.deepEqual(s.clicked, [], `${own} / ${sk} / ${pk}`);
    assert.ok(!s.said.some((l) => /\|\s*ok\s*\|/.test(l) && l.includes(AUTHORIZED)), `${own} / ${sk} / ${pk}`);
  }
  // Yes/No options under the line before their fieldset (LinkedIn) keep that line; a statement option under its own
  // legend keeps the legend.
  const plain = read(formPage(places.pBeforeFieldset(AUTHORIZED, radios('li')))).fields.find((f) => f.name === 'li');
  assert.equal(plain.label, AUTHORIZED);
  const sponsor = read(formPage(`<fieldset><legend>${SPONSOR}</legend>${r7wrap('sp', 0, 'Yes', 'Yes, I will require sponsorship')}${r7wrap('sp', 1, 'No', 'No, I will not require sponsorship')}</fieldset>`)).fields.find((f) => f.name === 'sp');
  assert.equal(sponsor.label, SPONSOR);
});

test('radio group: a question longer than the read keeps records ok when its own answer is clicked; a pressed-state group carries its digest too', async () => {
  const long = `By selecting Yes, I confirm that ${'the details in this synthetic application are complete and accurate to the best of my knowledge, and a false statement may end it. '.repeat(4)}Do you agree?`;
  const s = await session(formPage(r7grp(0, long)), { profile: R8_PROFILE, answers: [['#q0_0', 'Yes']] });
  assert.deepEqual(s.clicked, ['q0_0']);
  assert.equal(s.code, 0, s.said.join('\n'));
  assert.ok(!s.said.some((l) => l.includes('MISMATCH')), s.said.join('\n'));
  const pressed = `<div class="q"><label class="question">${long}</label><div class="yn"><button type="button" id="b0" aria-pressed="false">Yes</button><button type="button" id="b1" aria-pressed="false">No</button></div></div>`;
  const got = formReadFromPage({ host: '127.0.0.1', pathParts: ['fixture', 'form'], url: 'http://127.0.0.1/fixture/form', fields: read(formPage(pressed)).fields });
  const g = got.read.fields.find((f) => f.widget);
  assert.match(g.questionDigest, /^[0-9a-f]+$/);
});

// A Yes/No group whose own question is a 12+-word statement in a <p> inside its box, under
// another question's line, a section legend or heading, a neighbour's label, or a question of another family.
const R9_STATEMENTS = [
  'I understand that this position is not eligible for visa sponsorship now or in the future.',
  'I am currently employed by a government agency or have been within the last two years.',
  'I have read the applicant privacy notice and agree to the processing of my application data.',
  'I am willing to relocate to the city where this role is based at my own expense.',
  'I am a protected veteran under the Vietnam Era Veterans Readjustment Assistance Act as amended.',
];
const r9yn = (n, options = ['Yes', 'No']) => options.map((v, i) => `<label><input type="radio" name="${n}" id="${n}${i}" value="${v}"> ${v}</label>`).join('');
const R9_LAYOUTS = {
  secLegend: (s, o) => `<fieldset><legend>Work authorization</legend><label for="wa">${AUTHORIZED}</label><select id="wa"><option></option><option>Yes</option><option>No</option></select><p>${s}</p>${o}</fieldset>`,
  secLegendOnly: (s, o) => `<fieldset><legend>Work authorization</legend><p>${s}</p>${o}</fieldset>`,
  h3: (s, o) => `<div class="section"><h3>Work authorization</h3><p>${s}</p>${o}</div>`,
  eyebrow: (s, o) => `<div class="q"><label class="eyebrow">${AUTHORIZED}</label><p>${s}</p>${o}</div>`,
  neighLabelDiv: (s, o) => `<div class="field"><label for="pn">${AUTHORIZED}</label><input type="text" id="pn"><p>${s}</p>${o}</div>`,
  pBeforeFs: (s, o) => `<div class="q"><p>${AUTHORIZED}</p><fieldset><p>${s}</p>${o}</fieldset></div>`,
  groupAria: (s, o) => `<div role="radiogroup" aria-label="Are you a protected veteran?"><p>${s}</p>${o}</div>`,
  legendQ: (s, o) => `<fieldset><legend>Are you a protected veteran?</legend><p>${s}</p>${o}</fieldset>`,
};

// The layouts where nothing of the group's own names it: the line before its fieldset, a section heading, another
// field's label beside it, a section legend over another field. A section legend alone (secLegendOnly) and an eyebrow
// label in the group's own block (eyebrow) name it; the group's own legend (legendQ) or ARIA name (groupAria) names
// it.
const R9_FOREIGN = ['secLegend', 'h3', 'neighLabelDiv', 'pBeforeFs'];

test('radio group: a bare Yes/No group whose own question is a 12+-word statement in its box takes no other line as its name', () => {
  for (const s of R9_STATEMENTS) for (const lk of R9_FOREIGN) for (const options of [['Yes', 'No'], ['I agree', 'I do not agree']]) {
    const g = read(formPage(R9_LAYOUTS[lk](s, r9yn('g', options)))).fields.find((f) => f.name === 'g');
    assert.ok(g && (g.label === unread('g') || g.label.replace(/[\s*]+$/, '') === s), `${lk} / ${options[0]}: ${g && g.label} / ${s}`);
  }
});

test('radio group: end to end, the statement over Yes/No under the line before its fieldset takes that line\'s answer nowhere and is never recorded ok', async () => {
  for (const s of R9_STATEMENTS) {
    const r = await session(formPage(R9_LAYOUTS.pBeforeFs(s, r9yn('g'))));
    const p = planned(r.plan, '#g0');
    assert.ok(p && p.label !== AUTHORIZED && blank(p), `${s}: ${JSON.stringify(p)}`);
    assert.deepEqual(r.clicked, [], s);
    assert.ok(!r.said.some((l) => /\|\s*ok\s*\|/.test(l) && l.includes(AUTHORIZED)), `${s}: ${r.said.join('\n')}`);
  }
});

test('radio group: an own-labelled group whose options say medical, health, accommodation, able to work, under 18, faith or ear keeps its own question', () => {
  const rows = [
    ['Which industry is your current employer in?', ['Software', 'Medical devices', 'Financial services', 'Other']],
    ['Which sector interests you most?', ['Public health', 'Education', 'Climate', 'Other']],
    ['Are you willing to relocate?', ['Yes, if temporary accommodation is provided', 'Yes', 'No']],
    ['Which shifts can you cover?', ['Able to work weekends', 'Weekdays only', 'Either']],
    ['How much experience do you have with Python?', ['Under 18 months', '18 months to 3 years', 'More than 3 years']],
    ['Which kind of organization have you volunteered with?', ['Faith-based', 'Community', 'None']],
    ['Which product line would you support?', ['Ear, nose and throat devices', 'Cardiology', 'Orthopedics']],
    ['Preferred benefits package', ['Medical, dental and vision', 'Higher salary, no benefits']],
    ['Which industry is your current employer in?', ['Software', 'Finance', 'Retail', 'Other']],
  ];
  for (const [q, options] of rows) {
    for (const [mk, markup] of Object.entries(R8_MARKUPS)) {
      const g = read(formPage(markup('g', q, options))).fields.find((f) => f.name === 'g');
      assert.ok(r8Own(g, q), `${q} / ${mk}: ${g && g.label}`);
    }
    assert.equal(questionNotRead({ label: q, type: 'radio', options }), false, q);
  }
  // In a question the words still name their family, so such a question agrees with options of that family.
  assert.equal(questionNotRead({ label: 'Do you need a medical accommodation?', type: 'radio', options: ['Yes, I have a disability', 'No'] }), false);
  assert.equal(questionNotRead({ label: 'Are you able to work in the U.S. without restrictions?', type: 'radio', options: ['Yes, I am a citizen or permanent resident', 'No, I need a visa'] }), false);
});

test('radio group: "identification" alone is no self-identification question, so options of one family do not agree with it', () => {
  const q = 'Do you have valid identification?';
  const options = ['Yes, a U.S. passport', 'Yes, a work visa', 'No'];
  assert.equal(questionNotRead({ label: q, type: 'radio', options }), true);
  for (const [mk, markup] of Object.entries(R8_MARKUPS)) assert.equal(read(formPage(markup('g', q, options))).fields.find((f) => f.name === 'g').label, unread('g'), mk);
  for (const self of ['Voluntary self-identification', 'Self identification', 'How do you identify?', 'I identify as:', 'Which of the following best describes you?']) {
    assert.equal(questionNotRead({ label: self, type: 'radio', options: R8_GEN }), false, self);
  }
});

// ---- A description in a group's container vetoes the line before that container.
const R10_OPT_OUTS = ['I do not wish to answer', 'Prefer not to say', 'N/A'];

test('radio group: a statement over Yes, No and an opt-out takes no name from the line before its fieldset and no answer from that line\'s key', async () => {
  for (const optOut of R10_OPT_OUTS) for (const s of R9_STATEMENTS) {
    const html = formPage(R9_LAYOUTS.pBeforeFs(s, r9yn('g', ['Yes', 'No', optOut])));
    const g = read(html).fields.find((f) => f.name === 'g');
    assert.ok(g && (g.label === unread('g') || g.label.replace(/[\s*]+$/, '') === s), `${optOut} / ${s}: ${g && g.label}`);
    const r = await session(html);
    const p = planned(r.plan, '#g0');
    assert.ok(p && p.label !== AUTHORIZED && blank(p), `${optOut} / ${s}: ${JSON.stringify(p)}`);
    assert.deepEqual(r.clicked, [], `${optOut} / ${s}`);
    assert.ok(!r.said.some((l) => /\|\s*ok\s*\|/.test(l) && l.includes(AUTHORIZED)), `${optOut} / ${s}: ${r.said.join('\n')}`);
  }
});

// The group's own legend, Lever label or aria-labelledby question over Yes/No, with a 12+-word note in
// its box (and the no-note control).
const R10_NOTES = [
  ['Are you a protected veteran?', 'Federal contractors are required to invite applicants to identify their protected veteran status under the law.', 'No'],
  ['Are you Hispanic or Latino?', 'Providing this information is voluntary and refusing to provide it will not subject you to any adverse treatment.', null],
  ['Do you have a disability?', 'Because we do business with the government, we must reach out to and hire qualified people with disabilities.', 'No'],
  [AUTHORIZED, 'Any offer of employment is contingent on verification of identity and employment eligibility as required by federal law.', 'Yes'],
  [SPONSOR, 'This information is used only to plan the hiring process and will not be shared outside the recruiting team.', 'No'],
  ['Are you willing to relocate?', 'The team is based in our headquarters and the role requires being in the office three days each week.', 'Yes'],
];
const r10yn = (n) => ['Yes', 'No'].map((v, i) => `<input type="radio" id="${n}${i}" name="${n}" value="${v}"><label for="${n}${i}">${v}</label>`).join('');
const R10_NOTE_MARKUPS = {
  legendFor: (n, q, p) => `<fieldset><legend>${q}</legend><p>${p}</p>${r10yn(n)}</fieldset>`,
  leverWrap: (n, q, p) => `<li class="application-question"><div class="application-label"><div class="text">${q}</div></div><div class="application-field"><p>${p}</p><ul>${['Yes', 'No'].map((t, i) => `<li><label><input type="radio" name="${n}" id="${n}${i}" value="${t}"><span>${t}</span></label></li>`).join('')}</ul></div></li>`,
  ariaBy: (n, q, p) => `<div><span id="${n}q">${q}</span><div role="radiogroup" aria-labelledby="${n}q"><p>${p}</p>${r10yn(n)}</div></div>`,
  legendNoNote: (n, q) => `<fieldset><legend>${q}</legend>${r10yn(n)}</fieldset>`,
};

test('radio group: an own legend, Lever label or aria-labelledby question over Yes/No keeps its name with a 12+-word note in its box, and fills from its own key', async () => {
  for (const [q, note, value] of R10_NOTES) for (const [mk, markup] of Object.entries(R10_NOTE_MARKUPS)) {
    const html = formPage(markup('g', q, note));
    assert.ok(r8Own(read(html).fields.find((f) => f.name === 'g'), q), `${mk}: ${q}`);
    if (value === null) continue;
    const r = await session(html, { profile: ROUND4_PROFILE });
    const p = planned(r.plan, '#g0');
    assert.ok(p && p.label.replace(/[\s*]+$/, '') === q && p.value === value, `${mk}: ${q}: ${JSON.stringify(p)}`);
    assert.deepEqual(r.clicked, [value === 'Yes' ? 'g0' : 'g1'], `${mk}: ${q}`);
  }
});

test('radio group: an Ashby question title over a long question description and Yes/No radios names the group and fills it', async () => {
  const title = 'ashby-application-form-question-title _required_q1x9';
  const rows = R10_NOTES.filter(([q]) => [AUTHORIZED, SPONSOR, 'Are you willing to relocate?'].includes(q));
  for (const [q, note, value] of rows) {
    const html = formPage(`<div class="ashby-application-form-field-entry"><label class="${title}">${q}</label><div class="ashby-application-form-question-description"><p>${note}</p></div><div class="_radios">${['Yes', 'No'].map((v, i) => `<label><input type="radio" name="g" id="g${i}" value="${v}"><span>${v}</span></label>`).join('')}</div></div>`);
    assert.ok(r8Own(read(html).fields.find((f) => f.name === 'g'), q), q);
    const r = await session(html, { profile: ROUND4_PROFILE });
    const p = planned(r.plan, '#g0');
    assert.ok(p && p.value === value, `${q}: ${JSON.stringify(p)}`);
    assert.deepEqual(r.clicked, [value === 'Yes' ? 'g0' : 'g1'], q);
  }
});

test('radio group: "describes you" and "describe yourself" are self-identification names again; "valid identification" still is not', () => {
  for (const q of ['Which of the following describes you?', 'Which option describes you best?', 'How would you describe yourself?', 'Please select the option that describes you.']) {
    assert.equal(questionNotRead({ label: q, type: 'radio', options: R8_GEN }), false, q);
    for (const [mk, markup] of Object.entries(R8_MARKUPS)) assert.ok(r8Own(read(formPage(markup('g', q, R8_GEN))).fields.find((f) => f.name === 'g'), q), `${mk}: ${q}`);
  }
  assert.equal(questionNotRead({ label: 'Do you have valid identification?', type: 'radio', options: ['Yes, a U.S. passport', 'Yes, a work visa', 'No'] }), true);
});
