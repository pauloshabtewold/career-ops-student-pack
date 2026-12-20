// lib/upload-hook.mjs: the page script that catches the file input an application dialog makes when its one "Upload
// resume" button is clicked, so file_upload can fill it and no native picker opens. Run in the fake DOM, where the
// button's onclick stands in for the site's handler. No browser, synthetic page.
//
// Run:  node --test tests/lib/upload-hook.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { UPLOAD_SELECTOR, uploadHookScript, uploadRemoveScript, uploadTag } from '../../lib/upload-hook.mjs';
import { InputNode, Node, parse } from '../helpers/fake-dom.mjs';

const TAG = uploadTag('batch-a', 1);
const BUTTON = '<button type="button" id="up"><span>Upload resume</span></button>';
const page = (inner = BUTTON, after = '') => `<html><body><button type="button" id="outside">Upload resume</button>
<dialog open><div><input type="radio" name="pick" id="old"><label for="old">old.pdf</label></div>${inner}<button type="button" id="send">Submit application</button></dialog>${after}</body></html>`;
const plain = (v) => JSON.parse(JSON.stringify(v));
const patched = (Input) => [[Input, 'click'], [Node, 'click'], [Input, 'showPicker']].map(([c, k]) => Object.getOwnPropertyDescriptor(c.prototype, k));

// Runs the hook on a page whose Upload resume button runs onclick(document); checks that every click is as it was before.
function hook(html, onclick = () => {}, { Input = InputNode } = {}) {
  const document = parse(html);
  const clicked = [];
  for (const b of document.querySelectorAll('button')) b.onclick = () => { clicked.push(b.id); if (/Upload resume/.test(b.textContent)) onclick(document); };
  const before = patched(Input);
  let out = null;
  let error = null;
  try {
    out = plain(vm.runInNewContext(uploadHookScript(TAG), { document, HTMLInputElement: Input, HTMLElement: Node }));
  } catch (err) {
    error = err;
  }
  assert.deepEqual(patched(Input), before, 'every click and showPicker is the page\'s own again');
  return { out, error, document, clicked };
}
const makeInput = (document, type = 'file') => { const el = document.createElement('input'); el.setAttribute('type', type); return el; };

test('upload hook: the detached file input the button clicks is parked under body with the item\'s tag, and no picker opens', () => {
  for (const how of ['click', 'showPicker']) {
    let made = null;
    const { out, document, clicked } = hook(page(), (d) => { d.getElementById('old').click(); made = makeInput(d); made[how](); });
    assert.deepEqual(out, { ok: true, selector: UPLOAD_SELECTOR }, how);
    assert.equal(made.pickers, undefined, 'no native picker');
    assert.equal(document.querySelector(out.selector), made, 'the selector finds that very input');
    assert.deepEqual([made.parentElement, made.getAttribute('data-co-parked'), made.hasAttribute('hidden')], [document.body, 'batch-a#1', true]);
    assert.equal(document.getElementById('old').checked, true, 'any other click goes to the page');
    assert.deepEqual(clicked, ['up'], 'only the dialog\'s own button is clicked');
    assert.deepEqual(plain(vm.runInNewContext(uploadRemoveScript(), { document })), { removed: 1 });
    assert.equal(document.querySelector(UPLOAD_SELECTOR), null);
    assert.equal(made.isConnected, false);
  }
});

test('upload hook: a file input the page already holds stays where it is, and remove only takes the tag off', () => {
  const html = page(`${BUTTON}<div id="slot"><input type="file" id="own"></div>`);
  const { out, document } = hook(html, (d) => d.getElementById('own').click());
  const own = document.getElementById('own');
  assert.deepEqual(out, { ok: true, selector: UPLOAD_SELECTOR });
  assert.equal(document.querySelector(out.selector), own);
  assert.deepEqual([own.parentElement.id, own.hasAttribute('hidden'), own.hasAttribute('aria-label'), own.pickers], ['slot', false, false, undefined]);
  assert.deepEqual(plain(vm.runInNewContext(uploadRemoveScript(), { document })), { removed: 1 });
  assert.deepEqual([own.parentElement.id, own.hasAttribute('data-co-parked')], ['slot', false]);
});

test('upload hook: an input the selector cannot find is not offered, and keeps no tag', () => {
  let made = null;
  const { out, document } = hook(page(), (d) => { made = makeInput(d); const query = d.querySelector; d.querySelector = (sel) => (sel === UPLOAD_SELECTOR ? null : query(sel)); made.click(); });
  assert.equal(out.ok, false);
  assert.deepEqual([made.hasAttribute('data-co-parked'), made.isConnected], [false, false]);
  assert.ok(document.body);
});

test('upload hook: no file input, two file inputs or a handler that throws restores the clicks and says so', () => {
  const none = hook(page(), (d) => makeInput(d, 'checkbox').click());
  assert.equal(none.out.ok, false);
  assert.match(none.out.why, /no file input/);
  const made = [];
  const two = hook(page(), (d) => { for (let i = 0; i < 2; i += 1) { made.push(makeInput(d)); made[i].click(); } });
  assert.equal(two.out.ok, false);
  assert.deepEqual(made.map((m) => [m.pickers, m.isConnected]), [[undefined, false], [undefined, false]]);
  const thrown = hook(page(), () => { throw new Error('handler failed'); });
  assert.match(String(thrown.error?.message), /handler failed/);
  class OwnClick extends InputNode { click() { super.click(); } }
  assert.equal(hook(page(), () => {}, { Input: OwnClick }).out.ok, false);
});

test('upload hook: it clicks nothing unless one enabled Upload resume button stands in the one open dialog, outside a form', () => {
  const cases = {
    'no button': page(''),
    'two buttons': page(BUTTON + BUTTON.replace('id="up"', 'id="up2"')),
    'another wording': page('<button type="button" id="up">Upload resume again</button>'),
    disabled: page(BUTTON.replace('id="up"', 'id="up" disabled')),
    'aria-disabled': page(BUTTON.replace('id="up"', 'id="up" aria-disabled="true"')),
    'in a form': page(`<form>${BUTTON}</form>`),
    'tied to a form by its form attribute': page(BUTTON.replace('id="up"', 'id="up" form="apply"'), '<form id="apply"></form>'),
    'two dialogs': page(BUTTON, '<dialog open><p>Discard?</p></dialog>'),
    'no dialog': page().replace('<dialog open>', '<dialog>'),
    'parked already': page(BUTTON, '<input type="file" data-co-parked="batch-a#7" hidden>'),
  };
  for (const [name, html] of Object.entries(cases)) {
    const { out, clicked } = hook(html);
    assert.equal(out.ok, false, name);
    assert.ok(out.why, name);
    assert.deepEqual(clicked, [], name);
  }
});
