// Shared module. Source of truth: career-ops-student-pack lib/shared/page-read-form.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// Reading an application form in the user's own Chrome. PAGE_READ_FORM_SCRIPT is the source the apply session runs in
// the page with the browser's JavaScript tool (session-fill read-script prints it); it only reads the DOM: it never
// types, clicks, focuses, scrolls or navigates. It returns the apply-gate read format:
//   { host, submitText, form, submit, fields: [{ selector, label, name, id, type, required, value, text, checked, files,
//     options, maxlength, kind, present }] }
// It returns no URL anywhere, because the Claude in Chrome JavaScript tool blocks output that holds one: host is the
// page's hostname, a link in a label, option or button text reads as [link], and a URL field (type url, or a value that
// looks like a link) carries kind 'url' and present (true when it holds anything) instead of its value; the read-back
// compares a URL with a boolean: pageReadFormScript(checks) embeds the plan's link values ([{ selector, value }], input
// only) and a URL field whose element a check selects also carries matches (true when the page value equals the plan
// value or ends with it, ignoring scheme, www., case and a trailing slash), the boolean apply-gate record reads.
// PAGE_READ_FORM_SCRIPT is the read with no checks.
// form and submit are the selectors of the form and its submit button (null when none was found); submitText is the
// button's visible label. Every answerable field is listed, empty ones included; a radio group is one entry (the
// checked radio, else the first) with the group's choices as options; a file input lists the attached file names, or
// the names the upload widget shows. react-select's hidden RequiredInput proxy (aria-hidden, tabIndex -1, no id, no
// name) is skipped, and a combobox is labelled through label[for] or aria-labelledby with its chosen single-value text
// as text. Password inputs are never listed, and a card, bank, SSN or government-id field never carries its value: it
// carries secret: true and present (true when it holds anything) instead.
// formReadFromPage turns that output into a saved form read for planning.
//
// pageFillScript(fields) is the code-first fill, the sibling of the read: the source of one snippet, with the plan values
// embedded as JSON, that the session runs once in the page with the same tool. It fills plain text boxes, textareas,
// native selects through the native value setter plus input and change events, so React and Vue forms take the value.
// A checkbox or radio whose checked state must change is clicked, and only that input element: React takes a checkbox
// or radio change only from a click event, so a setter plus events would show checked in the DOM while the form's state
// stays unchanged. Nothing else is ever clicked (no button, link, label or submit control), and it never focuses,
// submits or navigates; it leaves file inputs, role=combobox pickers (react-select), password boxes and disabled or
// read-only fields alone. It returns
// { filled: [labels], skipped: [{ label, reason }] } and never a value; the session fills the skipped fields itself.
// Pure: no fetch and no browser here.

export const MAX_FIELDS = 300;
export const MAX_OPTIONS = 200;
const MAX_TEXT = 500;
// A longer planned value (a pasted letter) is checked by its first MAX_CHECK characters, so the page script stays small.
const MAX_CHECK = 2000;

const linkChecks = (checks) => (Array.isArray(checks) ? checks : [])
  .filter((c) => c && typeof c.selector === 'string' && c.selector.trim() && (typeof c.value === 'string' || typeof c.value === 'number'))
  .slice(0, MAX_FIELDS)
  .map((c) => {
    const value = String(c.value).trim();
    return { selector: c.selector.trim().slice(0, MAX_TEXT), value: value.slice(0, MAX_CHECK), ...(value.length > MAX_CHECK ? { cut: true } : {}) };
  });

export const pageReadFormScript = (checks = []) => `(() => {
const CHECKS = ${JSON.stringify(linkChecks(checks))};
const MAX_FIELDS = ${MAX_FIELDS};
const MAX_OPTIONS = ${MAX_OPTIONS};
const LINKS = /\\b(?:https?:\\/\\/|www\\.)[^\\s)\\]>"']+|\\b[\\w-]+(?:\\.[\\w-]+)*\\.[a-z]{2,}\\/[^\\s)\\]>"']*/gi;
const LINKISH = /^(?:https?:\\/\\/|www\\.)|^[\\w-]+(?:\\.[\\w-]+)*\\.[a-z]{2,}\\/|:\\/\\//i;
const squash = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim().replace(LINKS, '[link]');
const textOf = (n) => (n ? squash(n.innerText || n.textContent) : '');
// A value is returned as is unless it is (or the field is for) a link: then only whether it holds anything.
const bare = (u) => String(u == null ? '' : u).trim().toLowerCase().replace(/^[a-z]+:\\/\\//, '').replace(/^www\\./, '').replace(/\\/+$/, '');
const checkFor = (el) => CHECKS.find((c) => { try { return document.querySelector(c.selector) === el; } catch (e) { return false; } });
const putValue = (field, v, isUrl, el) => {
  const text = String(v == null ? '' : v);
  const check = el ? checkFor(el) : null;
  if (isUrl || check || LINKISH.test(text.trim())) {
    field.value = ''; field.kind = 'url'; field.present = Boolean(text.trim());
    if (check) { const got = bare(text); const want = bare(check.value); field.matches = Boolean(got && want) && (got === want || got.endsWith(want) || (check.cut === true && got.startsWith(want))); }
    return;
  }
  field.value = text;
};
const esc = (s) => (window.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/["\\\\]/g, '\\\\$&'));
// Only the secret itself (an id, card or account number), never a question that names the word: "Do you hold a valid
// passport?" or "Have you worked at a bank?" is answered from the plan, and a blanked answer could never match it.
const SENSITIVE = /password|social security|\\bssn\\b|card[\\s_-]*(number|no\\b)|credit[\\s_-]*card|debit[\\s_-]*card|\\bcvv\\b|\\bcvc\\b|security[\\s_-]*code|bank[\\s_-]*account|account[\\s_-]*number|(?<!network[\\s_-]*)routing[\\s_/-]*(number|no\\b|transit|#)|(bank|aba)[\\s_-]*routing|\\biban\\b|\\bswift[\\s_/-]*(code|bic)\\b|passport[\\s_-]*(number|no\\b)|driver'?s?[\\s_-]*licen[cs]e[\\s_-]*(number|no\\b)|national[\\s_-]*id|tax[\\s_-]*id|\\bitin\\b/i;
// A bank's SWIFT code is written in capitals (Swift the language is not), and a box labelled only "Routing" asks for
// the number.
const SENSITIVE_LABEL = /\\bSWIFT\\b|^\\s*(routing|Routing|ROUTING)\\W*$/;
const SKIP_TYPES = new Set(['hidden', 'submit', 'button', 'reset', 'image', 'password']);
const isProxy = (el) => el.tagName === 'INPUT' && el.getAttribute('aria-hidden') === 'true' && el.tabIndex === -1 && !el.id && !el.name;
const unique = (sel) => { try { return document.querySelectorAll(sel).length === 1; } catch (e) { return false; } };
const pathOf = (el) => {
  if (el.id && unique('#' + esc(el.id))) return '#' + esc(el.id);
  if (el.name && unique(el.tagName.toLowerCase() + '[name="' + esc(el.name) + '"]')) return el.tagName.toLowerCase() + '[name="' + esc(el.name) + '"]';
  const parts = [];
  let node = el;
  while (node && node.nodeType === 1 && node !== document.documentElement) {
    if (node.id && unique('#' + esc(node.id))) { parts.unshift('#' + esc(node.id)); break; }
    const tag = node.tagName.toLowerCase();
    const same = node.parentElement ? [...node.parentElement.children].filter((c) => c.tagName === node.tagName) : [];
    parts.unshift(same.length > 1 ? tag + ':nth-of-type(' + (same.indexOf(node) + 1) + ')' : tag);
    node = node.parentElement;
  }
  return parts.join(' > ');
};
const labelledBy = (el) => squash((el.getAttribute('aria-labelledby') || '').split(/\\s+/).filter(Boolean).map((id) => textOf(document.getElementById(id))).filter(Boolean).join(' '));
const labelOf = (el) => {
  if (el.id) {
    const forLabel = document.querySelector('label[for="' + esc(el.id) + '"]');
    if (forLabel && textOf(forLabel)) return textOf(forLabel);
  }
  const wrap = el.closest('label');
  if (wrap && textOf(wrap)) return textOf(wrap);
  return labelledBy(el) || squash(el.getAttribute('aria-label')) || squash(el.getAttribute('placeholder')) || squash(el.getAttribute('title'));
};
const groupLabel = (el) => {
  const set = el.closest('fieldset');
  const legend = set && set.querySelector('legend');
  if (legend && textOf(legend)) return textOf(legend);
  const group = el.closest('[role=radiogroup], [role=group]');
  if (group) {
    const named = labelledBy(group) || squash(group.getAttribute('aria-label'));
    if (named) return named;
  }
  let node = el.parentElement;
  for (let i = 0; node && i < 5; i += 1, node = node.parentElement) {
    const head = [...node.querySelectorAll('label, legend, [class*=label]')].find((n) => !n.contains(el) && !n.querySelector('input') && textOf(n));
    if (head) return textOf(head);
  }
  return '';
};
const chosenText = (el) => {
  let node = el.parentElement;
  for (let i = 0; node && i < 6; i += 1, node = node.parentElement) {
    if ([...node.querySelectorAll('[role=combobox]')].some((c) => c !== el)) break;
    const single = node.querySelector('[class*="single-value"], [class*="singleValue"]');
    if (single) return textOf(single);
    const multi = [...node.querySelectorAll('[class*="multi-value__label"]')].map(textOf).filter(Boolean);
    if (multi.length) return multi.join(', ');
  }
  return '';
};
const openOptions = (el) => {
  const id = el.getAttribute('aria-controls') || el.getAttribute('aria-owns');
  const box = id ? document.getElementById(id) : null;
  return box ? [...box.querySelectorAll('[role=option]')].map(textOf).filter(Boolean).slice(0, MAX_OPTIONS) : [];
};
const shownFiles = (el) => {
  const names = [];
  let node = el.parentElement;
  for (let i = 0; node && i < 3 && !names.length; i += 1, node = node.parentElement) {
    if (node.querySelectorAll('input[type=file]').length > 1) break;
    const found = textOf(node).match(/[^\\s/\\\\]+\\.(pdf|docx?|txt|rtf|odt|pages)\\b/gi);
    if (found) for (const f of found) if (!names.includes(f)) names.push(f);
  }
  return names;
};
const visible = (el) => el.getClientRects().length > 0;
const answerable = (el) => {
  const type = (el.getAttribute('type') || '').toLowerCase();
  if (el.tagName === 'INPUT' && SKIP_TYPES.has(type)) return false;
  if (isProxy(el) || el.disabled) return false;
  return type === 'file' || type === 'checkbox' || type === 'radio' || visible(el);
};
const all = (root) => [...root.querySelectorAll('input, select, textarea')].filter(answerable);
const forms = [...document.querySelectorAll('form')].map((f) => ({ f, n: all(f).length })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n);
const scope = forms.length ? forms[0].f : document;
const SUBMIT = /submit|apply|send application|finish application|complete application/i;
const NOT_SUBMIT = /sign in|log in|save( for later)?|linkedin|indeed|upload|attach|browse|remove|add another|cancel|back|previous|next step/i;
const buttons = [...scope.querySelectorAll('button, input[type=submit]')].filter((b) => visible(b) && !b.disabled);
const btnText = (b) => squash(b.tagName === 'INPUT' ? b.value : (b.innerText || b.textContent));
const submitBtn = buttons.find((b) => (b.type === 'submit' || b.tagName === 'INPUT') && SUBMIT.test(btnText(b)) && !NOT_SUBMIT.test(btnText(b)))
  || buttons.find((b) => SUBMIT.test(btnText(b)) && !NOT_SUBMIT.test(btnText(b))) || null;
const fields = [];
const radios = new Set();
for (const el of all(scope)) {
  if (fields.length >= MAX_FIELDS) break;
  const tag = el.tagName.toLowerCase();
  const raw = (el.getAttribute('type') || '').toLowerCase();
  const type = el.getAttribute('role') === 'combobox' ? 'combobox' : tag === 'select' ? 'select' : tag === 'textarea' ? 'textarea' : raw || 'text';
  if (type === 'radio') {
    const key = el.name || el.id;
    if (radios.has(key)) continue;
    radios.add(key);
    const group = el.name ? [...scope.querySelectorAll('input[type=radio][name="' + esc(el.name) + '"]')] : [el];
    const pick = group.find((r) => r.checked) || group[0];
    const label = groupLabel(pick) || labelOf(pick);
    fields.push({ selector: pathOf(pick), label, name: pick.name || '', id: pick.id || '', type, required: group.some((r) => r.required || r.getAttribute('aria-required') === 'true') || /\\*\\s*$/.test(label),
      value: '', text: pick.checked ? labelOf(pick) : '', checked: Boolean(pick.checked), options: group.map(labelOf).filter(Boolean).slice(0, MAX_OPTIONS) });
    putValue(fields[fields.length - 1], pick.checked ? pick.value : '', false, null);
    continue;
  }
  const label = labelOf(el);
  const secret = SENSITIVE.test(label + ' ' + (el.name || '') + ' ' + (el.id || '') + ' ' + (el.getAttribute('autocomplete') || '')) || SENSITIVE_LABEL.test(label);
  const field = { selector: pathOf(el), label, name: el.name || '', id: el.id || '', type, required: Boolean(el.required) || el.getAttribute('aria-required') === 'true' || /\\*\\s*$/.test(label), value: '', text: '' };
  if (type === 'file') {
    const attached = el.files ? [...el.files].map((f) => f.name) : [];
    field.files = attached.length ? attached : shownFiles(el);
  } else if (type === 'checkbox') {
    field.checked = Boolean(el.checked);
    putValue(field, el.checked ? el.value : '', false, null);
  } else if (type === 'select') {
    const chosen = el.selectedOptions && el.selectedOptions[0];
    putValue(field, secret ? '' : el.value, false, null);
    field.text = secret || !chosen || !el.value ? '' : squash(chosen.textContent);
    field.options = [...el.options].filter((o) => o.value !== '').map((o) => squash(o.textContent)).filter(Boolean).slice(0, MAX_OPTIONS);
  } else if (type === 'combobox') {
    // The chosen option is the picker's value: apply-gate record compares and counts a combobox by its value, so a
    // hand-picked choice is neither a mismatch nor a required field left empty.
    field.text = secret ? '' : chosenText(el);
    putValue(field, field.text, false, null);
    if (field.kind === 'url') field.text = '';
    const options = openOptions(el);
    if (options.length) field.options = options;
  } else {
    putValue(field, secret ? '' : el.value, type === 'url', el);
  }
  // A blanked secret still says whether it is filled, so the gate can tell a hand-off the user filled from an empty one.
  if (secret && type !== 'file' && type !== 'checkbox') { field.secret = true; field.present = Boolean(String((type === 'combobox' ? chosenText(el) : el.value) || '').trim()); }
  if (Number(el.maxLength) > 0) field.maxlength = Number(el.maxLength);
  fields.push(field);
}
return { host: location.hostname, submitText: submitBtn ? btnText(submitBtn) : '', form: scope === document ? null : pathOf(scope), submit: submitBtn ? pathOf(submitBtn) : null, fields };
})()`;

export const PAGE_READ_FORM_SCRIPT = pageReadFormScript([]);

const str = (v, max = MAX_TEXT) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/**
 * formReadFromPage(doc) -> { read: { url, form, submit, submitText?, fields }, problems: [] } or { problems } when doc is
 * not a page read (no fields list, or no field with a selector). The read is for planning: each field keeps its
 * selector, label, name, id, type, required, options and maxlength, and drops what the page currently holds (value,
 * text, checked, files), so a plan never takes an answer from the page. A field with no selector is left out and named
 * in problems. Strings are trimmed and capped; the doc is page data and nothing in it is evaluated.
 */
export function formReadFromPage(doc) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc) || !Array.isArray(doc.fields)) return { problems: ['not a page read: no fields list'] };
  const problems = [];
  const fields = [];
  for (const f of doc.fields.slice(0, MAX_FIELDS)) {
    const selector = str(f?.selector);
    if (!selector) {
      problems.push(`left out a field with no selector${str(f?.label) ? ` ("${str(f.label, 80)}")` : ''}`);
      continue;
    }
    const options = Array.isArray(f.options) ? f.options.map((o) => str(o, 200)).filter(Boolean).slice(0, MAX_OPTIONS) : [];
    fields.push({ selector, label: str(f.label), name: str(f.name, 200), id: str(f.id, 200), type: str(f.type, 40).toLowerCase() || 'text', required: f.required === true,
      ...(options.length ? { options } : {}), ...(Number(f.maxlength) > 0 ? { maxlength: Number(f.maxlength) } : {}) });
  }
  if (!fields.length) return { problems: [...problems, 'not a page read: no field with a selector'] };
  const submit = str(doc.submit) || null;
  const submitText = str(doc.submitText, 200);
  return { read: { url: str(doc.url, 2000), form: str(doc.form) || null, submit: submit && submitText ? submit : null, ...(submit && submitText ? { submitText } : {}), fields }, problems };
}

// The plan field kinds the fill script may fill; anything else (file, combobox, an unknown kind) is skipped up front.
export const FILL_KINDS = Object.freeze(['text', 'textarea', 'email', 'tel', 'url', 'number', 'date', 'select', 'radio', 'checkbox']);

/**
 * pageFillScript(fields) -> the source of the in-page fill for plan fields [{ label, selector, kind, value }]. Fields
 * with no selector, no value or a kind outside FILL_KINDS are listed as skipped by the script without touching the page.
 */
// A form reader's DOM type (select-one) and a plan kind (select) name the same field kind; an empty kind is text.
const kindName = (k) => {
  const kind = str(k, 40).toLowerCase() || 'text';
  return kind.startsWith('select') ? 'select' : kind;
};

export function pageFillScript(fields) {
  const plan = (Array.isArray(fields) ? fields : []).slice(0, MAX_FIELDS).map((f) => ({
    label: str(f?.label) || str(f?.selector), selector: str(f?.selector), kind: kindName(f?.kind ?? f?.type),
    value: typeof f?.value === 'string' || typeof f?.value === 'number' || typeof f?.value === 'boolean' ? String(f.value) : '',
  }));
  return `(() => {
const PLAN = ${JSON.stringify(plan)};
const KINDS = ${JSON.stringify(FILL_KINDS)};
const squash = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim().toLowerCase();
const YES = /^(yes|y|true|checked|on|accept|accepted|agree|i agree|1)$/;
const NO = /^(no|n|false|unchecked|off|decline|0)$/;
const setter = (proto, prop) => Object.getOwnPropertyDescriptor(proto, prop).set;
const fire = (el) => { el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
// The one click the fill makes: on a checkbox or radio input element, never on a button, link, label or submit control.
const clickInput = (el) => { if (el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) el.click(); };
const labelOf = (el) => {
  const byFor = el.id ? document.querySelector('label[for="' + (window.CSS && CSS.escape ? CSS.escape(el.id) : el.id) + '"]') : null;
  const wrap = el.closest('label');
  return squash((byFor && byFor.textContent) || (wrap && wrap.textContent) || el.getAttribute('aria-label') || '');
};
const filled = [];
const skipped = [];
for (const f of PLAN) {
  const skip = (reason) => skipped.push({ label: f.label, reason });
  if (!f.selector) { skip('no selector'); continue; }
  if (!f.value) { skip('no value in the plan'); continue; }
  if (!KINDS.includes(f.kind)) { skip(f.kind === 'file' ? 'file input: attach it with file_upload' : f.kind === 'combobox' ? 'custom picker: click, type and click the option' : 'kind ' + f.kind + ' is not filled by code'); continue; }
  let el = null;
  try { el = document.querySelector(f.selector); } catch (e) { skip('selector does not parse'); continue; }
  if (!el) { skip('not found on the page'); continue; }
  const type = String(el.getAttribute('type') || '').toLowerCase();
  if (el.getAttribute('role') === 'combobox') { skip('custom picker: click, type and click the option'); continue; }
  if (type === 'file') { skip('file input: attach it with file_upload'); continue; }
  if (type === 'password') { skip('password box: the user fills it'); continue; }
  if (el.disabled || el.readOnly) { skip('disabled or read-only'); continue; }
  if (el.tagName === 'SELECT') {
    const want = squash(f.value);
    const opt = [...el.options].find((o) => o.value !== '' && squash(o.textContent) === want) || [...el.options].find((o) => o.value !== '' && squash(o.value) === want);
    if (!opt) { skip('no option matches the plan value'); continue; }
    setter(HTMLSelectElement.prototype, 'value').call(el, opt.value);
    fire(el);
  } else if (type === 'radio') {
    const group = el.name ? [...document.querySelectorAll('input[type=radio]')].filter((r) => r.name === el.name && r.form === el.form) : [el];
    const want = squash(f.value);
    const pick = group.find((r) => squash(r.value) === want) || group.find((r) => labelOf(r) === want);
    if (!pick) { skip('no choice matches the plan value'); continue; }
    if (pick.disabled) { skip('disabled or read-only'); continue; }
    if (!pick.checked) clickInput(pick);
    if (!pick.checked) { skip('the choice did not take the click: click it with the browser tool'); continue; }
  } else if (type === 'checkbox') {
    const want = squash(f.value);
    const state = YES.test(want) ? true : NO.test(want) ? false : null;
    if (state === null) { skip('the plan value is not a yes or no'); continue; }
    if (el.checked !== state) clickInput(el);
    if (el.checked !== state) { skip('the box did not take the click: click it with the browser tool'); continue; }
  } else if (el.tagName === 'TEXTAREA') {
    setter(HTMLTextAreaElement.prototype, 'value').call(el, f.value);
    fire(el);
  } else if (el.tagName === 'INPUT') {
    setter(HTMLInputElement.prototype, 'value').call(el, f.value);
    fire(el);
  } else { skip('not a form field'); continue; }
  filled.push(f.label);
}
return { filled, skipped };
})()`;
}
