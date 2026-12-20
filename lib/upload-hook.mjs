// The resume upload of an application dialog that shows no file input (modes/fast-lane.md, the Easy Apply filler). Its
// "Upload resume" button makes a file input nobody can reach and clicks it, which opens the native file picker, where a
// session can do nothing. uploadHookScript(tag) is the page script the session runs once with javascript_tool. It:
// 1. finds the one enabled button reading "Upload resume" in the one open dialog, and stops when there is any doubt;
// 2. catches click() and showPicker() on file inputs for the length of that one button click, so no picker opens, and
//    passes every other click on; the page's own functions are back before it returns, whatever the button did;
// 3. tags the caught input data-co-parked=<tag> and, when the page had not placed it anywhere, puts it hidden under body.
// It returns { ok: true, selector } for file_upload, or { ok: false, why } with nothing parked. uploadRemoveScript()
// undoes it once the step is recorded, so no upload is taken for the next posting's in the same tab: it removes an input
// the hook placed and only untags one the page owns. The form read lists the tagged input as parked
// (lib/shared/page-read-form.mjs) and apply-gate compares the tag with the item. Neither script sends anything.
export const UPLOAD_SELECTOR = 'input[type=file][data-co-parked]';

/** uploadTag(batchId, item) -> the tag that names the item a parked upload belongs to. */
export const uploadTag = (batchId, item) => `${batchId}#${item}`;

export const uploadHookScript = (tag) => `(() => {
const SELECTOR = ${JSON.stringify(UPLOAD_SELECTOR)};
const no = (why) => ({ ok: false, why });
const squash = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim();
const shown = (el) => el.getClientRects().length > 0;
if (document.querySelector(SELECTOR)) return no('an earlier upload is still parked on this page: run the upload-hook --remove script first');
const dialogs = [...document.querySelectorAll('dialog[open], [role=dialog][aria-modal=true]')].filter(shown);
if (dialogs.length !== 1) return no(dialogs.length + ' open dialogs, not one');
const buttons = [...dialogs[0].querySelectorAll('button, [role=button]')].filter((b) => shown(b) && !b.disabled && b.getAttribute('aria-disabled') !== 'true' && squash(b.innerText || b.textContent).toLowerCase() === 'upload resume');
if (buttons.length !== 1) return no(buttons.length + ' enabled Upload resume buttons in the dialog, not one');
if (buttons[0].closest('form') || buttons[0].form || buttons[0].hasAttribute('form')) return no('the Upload resume button is inside a form, where a click may submit it');
const input = HTMLInputElement.prototype;
const element = HTMLElement.prototype;
const originals = [[input, 'click'], [element, 'click'], [input, 'showPicker']].map(([proto, name]) => ({ proto, name, own: Object.getOwnPropertyDescriptor(proto, name), call: proto[name] }));
const press = element.click;
const caught = new Set();
try {
  for (const { proto, name, call } of originals) {
    if (typeof call !== 'function') continue;
    Object.defineProperty(proto, name, { configurable: true, writable: true, value: function () {
      if (this && this.tagName === 'INPUT' && String(this.type).toLowerCase() === 'file') { caught.add(this); return undefined; }
      return call.apply(this, arguments);
    } });
  }
  press.call(buttons[0]);
} finally {
  for (const { proto, name, own } of originals) { if (own) Object.defineProperty(proto, name, own); else delete proto[name]; }
}
if (!caught.size) return no('the button clicked no file input the hook could catch; if a file picker opened, the user closes it with Cancel; nothing was uploaded');
if (caught.size > 1) return no('the button clicked ' + caught.size + ' file inputs, not one; nothing was uploaded');
const file = [...caught][0];
const placed = !file.isConnected;
file.setAttribute('data-co-parked', ${JSON.stringify(String(tag))});
if (placed) {
  file.setAttribute('data-co-moved', '');
  file.setAttribute('aria-label', 'Resume upload (parked)');
  file.setAttribute('hidden', '');
  document.body.appendChild(file);
}
if (document.querySelector(SELECTOR) === file) return { ok: true, selector: SELECTOR };
file.removeAttribute('data-co-parked');
if (placed) file.remove();
return no('the file input the button clicked cannot be reached by a selector; nothing was uploaded');
})()`;

export const uploadRemoveScript = () => `(() => {
const parked = [...document.querySelectorAll(${JSON.stringify(UPLOAD_SELECTOR)})];
for (const el of parked) { if (el.hasAttribute('data-co-moved')) el.remove(); else el.removeAttribute('data-co-parked'); }
return { removed: parked.length };
})()`;
