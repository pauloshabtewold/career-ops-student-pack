// Shared module. Source of truth: career-ops-student-pack lib/shared/page-read-form.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// Reading an application form in the user's own Chrome. PAGE_READ_FORM_SCRIPT is the source the apply session runs in
// the page with the browser's JavaScript tool (session-fill read-script prints it); it only reads the DOM: it never
// types, clicks, focuses, scrolls or navigates. It returns the apply-gate read format:
//   { host, pathParts, submitText, form, submit, fields: [{ selector, label, name, id, type, required, value, text, checked, files,
//     options, optionsCut, optionCount, group, groupRequired, maxlength, kind, present, digest }] }
// It returns no URL anywhere, because the Claude in Chrome JavaScript tool blocks output that holds one: host is the
// page's hostname and pathParts its path segments, never its query (readAddress checks the tab address the session
// adds from the tab list against them, which binds that address to the page the script ran on; the query, and with it
// the job ids that tell two forms on one path apart, comes only from that tab address, which apply-gate record and
// session-fill import-read require), a link in a label, option or button text reads as [link], and a URL field (type url, or a value that
// looks like a link) carries kind 'url', present (true when it holds anything) and digest (linkDigest of the link, '' when
// empty) instead of its value, so apply-gate record compares it with the plan value with no URL in the output; the read-back also
// compares a URL with a boolean: pageReadFormScript(checks) embeds the plan's link values ([{ selector, value }], input
// only) and a URL field whose element a check selects also carries matches (true when the page value equals the plan
// value or ends with it, ignoring scheme, www., case and a trailing slash), which apply-gate record reads when there is no digest.
// PAGE_READ_FORM_SCRIPT is the read with no checks.
// form and submit are the selectors of the form and its submit button (null when none was found); submitText is the
// button's visible label. On a page where no form holds a field, a shown modal (dialog[open], or role=dialog with
// aria-modal=true) that holds shown fields and a step or submit button (Next, Review, Submit application) is the form, so
// the page around it is not read; a consent manager, known by its id or class, never is. A modal with no field is the form
// too when it shows Upload resume, Review or Submit application: the read then has bareStep true. With a modal as the form, a file
// input tagged data-co-parked (upload-hook.mjs puts the modal's detached file input under body) is read too and carries
// parked, that tag; formReadFromPage leaves it out, since it is no question. Every answerable field is listed, empty ones included; a radio group is one entry with
// its first radio's selector and id whatever is checked, named by the question shown before its options in their own block
// (membersHead) or else as an option names it, holding the checked radio's answer, with the group's choices as options
// (optionLabel carries the option's label when the question named the group, so formReadFromPage keeps protected words); each box of a checkbox group (boxes sharing a name)
// carries group (the question, '' when none is shown) and groupRequired, which no single box shows; a field with more than
// MAX_OPTIONS options carries optionsCut and optionCount (the full length of its list); a file input lists the attached file names, or
// the names the upload widget shows (fromText true then: the input itself holds nothing); a slot whose input the page
// swapped for a file-name chip with a "Remove file" button is a file entry with that name, chip: true and slot (its slot
// label's id). A field is required by its required or aria-required attribute, a label ending in "*", or a required
// class token or marker element on its labels or its own question block (markedRequired). react-select's hidden RequiredInput proxy (aria-hidden, tabIndex -1, no id, no
// name) is skipped, and a combobox is labelled through label[for] or aria-labelledby with its chosen single-value text
// as text. A box named only by its placeholder takes the question shown before it, and a radio group with no legend or
// label takes the question shown before its fieldset or group. A radio whose aria-label another radio of its group
// shares (there it is the question) is named by the text beside it, in the read and in the fill (OPTION_NAME_SOURCE). Answer widgets built from divs and buttons are listed too, with widget: true: an ARIA radio group or a group of
// pressed-state buttons (Ashby yes/no) as one radio entry whose text is the checked or pressed choice, an ARIA checkbox or
// switch as a checkbox with its aria-checked state (a pressed-state group keeps its first member's selector), and a button that opens a listbox (a Workday dropdown) as a select
// whose text is the shown choice (empty while it shows its "Select One" prompt). A field inside a Workday
// data-automation-id element carries automation (its own id, then its formField- container's). Password inputs are never listed, and a card, bank, SSN or government-id field never carries its value: it
// carries secret: true and present (true when it holds anything) instead.
// Fields inside same-origin iframes and open shadow roots are read too: such a field carries frame (the index path of
// iframes from the top document, each index into its document's iframe list) and shadow (the host selectors from that
// document down, each relative to its own root), and its selector is relative to the innermost root. A cross-origin
// iframe cannot be read: when it is shown with a size inside the form and is not a known captcha, analytics or chat
// host (WIDGET_HOST_SOURCE) it is listed in unreadFrames by its src host and index path, otherwise in skippedFrames with
// why (widget, hidden or outside the form; beside a modal it stays in unreadFrames); no URL is returned.
// formReadFromPage turns that output into a saved form read for planning.
//
// pageFillScript(fields) is the code-first fill, the sibling of the read: the source of one snippet, with the plan values
// embedded as JSON, that the session runs once in the page with the same tool. It fills plain text boxes, textareas,
// native selects through the native value setter plus input and change events, so React and Vue forms take the value.
// A checkbox or radio whose checked state must change is clicked, and only that input element: React takes a checkbox
// or radio change only from a click event, so a setter plus events would show checked in the DOM while the form's state
// stays unchanged. Nothing else is ever clicked (no link, label, submit control or button but an equal yes/no member or a
// listbox button, below), and it never submits or navigates; it focuses nothing but a combobox it picks for; it leaves
// file inputs, password boxes and disabled or read-only fields alone. A plan field of
// kind combobox or listbox is a picker: a combobox input gets the plan value typed through the native value setter plus
// input events, then within 2 s the role=option of its aria-controls/aria-owns listbox (else the one listbox shown since
// the fill began) whose text equals the plan value is clicked. A react-select menu opens on no input event, so while no
// option is shown the combobox is focused and sent a mousedown, then an ArrowDown keydown, both to the combobox only; the
// pick counts only when it reads back (the option says aria-selected, the widget's single-value node shows it, or the
// input holds it), else it is skipped as not taken; either way a pick left without an option puts the typed value back
// and, when the fill focused the combobox, closes the menu by a blur, never an Escape or other key event; a widget that
// then shows another choice is skipped as "the widget chose an option when closed", and one that shows the plan value
// counts as filled. A listbox picks its equal role=option the same way and counts when it reads back (aria-selected or
// its data-input value). An Ashby-style yes/no question (pressed-state
// buttons the read lists as one radio) gets one click on the button whose text equals the plan value, the same
// equality rule as a picker option, and only when that button says type="button" (so it submits nothing), is not
// pressed yet, and shows pressed after the click; no equal button, or a click that does not take, is skipped for the
// session. A button that opens a listbox (a Workday dropdown the read lists as a select with widget: true) is clicked
// once, type="button" only, and its equal role=option is clicked within 2 s, the same equality rule as a combobox; with
// no equal option Escape closes the list and the field is skipped with reason picker-no-match. Any other div or button
// widget (an ARIA radio, checkbox or switch, or a listbox button with no widget flag in the plan) is never clicked: it
// is skipped for the session. That option or member element is the only thing
// clicked; with no equal option the picker is put back as it was and skipped with reason picker-no-match. A plan with a picker (or a listbox button) makes the
// script chunked: it returns {"pending":true} until its fill ends, then its result in numbered parts. A field read inside an iframe or shadow root is found through its frame and shadow paths.
// It returns { filled: [labels], skipped: [{ label, reason }] } and never a value; the session fills the skipped
// fields itself.
// Pure: no fetch and no browser here.
import { createHash } from 'node:crypto';

// ---- Copied verbatim from form-answers.mjs (exports dropped, only the helpers this file uses): shared modules import
// only node: builtins, so each file carries what it needs. Change them in form-answers.mjs first, then copy them here
// unchanged; tests/shared/copied-blocks.test.mjs compares every copied declaration with its source.
const norm = (text) => String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
const YES_NO_KEYS = Object.freeze(['work_authorization', 'requires_sponsorship']);
// An answer's plain yes or no ('yes', 'no'), or null for any other text.
const plainYesNo = (answer) => (['yes', 'no'].includes(norm(answer)) ? norm(answer) : null);
const TRAP_Q = /\b(salary history|current (salary|compensation|pay)|previous (salary|compensation|pay)|last salary|criminal|convicted|conviction|felony|misdemeanor|arrested|why did you leave|reason for leaving|fired|terminated|dismissed|let go|gap in (your )?(employment|resume)|employment gap|weakness(es)?|other offers|interviewing (with|elsewhere)|other companies|rate yourself|on a scale of|date of birth|how old|your age|marital|married|pregnan|religio|political|union member|disciplin|polygraph|drug test|credit check)\b/;
const PROTECTED_Q = /\b(gender|sex|sexual|sexuality|transgender|lgbt\w*|queer|race|racial|ethnic\w*|hispanic|latin[oax]|disabilit\w*|disabled|veteran|military status|accommodat\w*|health|medical|pronouns?|age|religion|religious|faith|national origin|nationality|ancestry|caste|citizenship status|date of birth|birth date|dob|itar|ear|export control\w*|deemed export\w*|u s person|us person)\b/;
const isProtectedQuestion = (label) => PROTECTED_Q.test(norm(label));
const ATTESTS_FACT = /\b(citizen\w*|authori[sz]ed to work|work authori[sz]ation|eligible to work|right to work|work permit|legally (able|permitted|authori[sz]ed) to work|sponsor\w*|visa|green card|permanent resident|18|years of age|criminal|convict\w*|felon\w*|accurate|true and complete)\b/i;
const attestsFact = (label) => ATTESTS_FACT.test(String(label ?? '')) || isProtectedQuestion(label);
// ---- End of the copied block.

// Hosts of cross-origin frames that never hold a form field: captcha (reCAPTCHA, hCaptcha, Turnstile, Arkose),
// analytics and tag managers, and chat widgets. reCAPTCHA served from google.com is matched by its /recaptcha/ path.
export const WIDGET_HOST_SOURCE = '(^|\\.)(recaptcha\\.net|gstatic\\.com|hcaptcha\\.com|challenges\\.cloudflare\\.com|arkoselabs\\.com|funcaptcha\\.com|google-analytics\\.com|googletagmanager\\.com|doubleclick\\.net|googlesyndication\\.com|facebook\\.com|facebook\\.net|intercom\\.io|intercomcdn\\.com|drift\\.com|driftt\\.com|zdassets\\.com|zendesk\\.com|livechatinc\\.com|tawk\\.to|crisp\\.chat|hotjar\\.com|olark\\.com)$';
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

// The name of a radio's option, one source for the read and the fill, so the fill finds the option the read listed: its
// own label; else its aria-labelledby or aria-label when no other radio of its group has the same one; else the text of
// the nearest container holding this radio and no other field. text(node) is the caller's reading of an element's text.
const OPTION_NAME_SOURCE = String.raw`const optionName = (el, text) => {
  const root = rootOf(el);
  const byFor = el.id ? root.querySelector('label[for="' + (window.CSS && CSS.escape ? CSS.escape(el.id) : el.id) + '"]') : null;
  const own = (byFor && text(byFor)) || (el.closest('label') && text(el.closest('label')));
  if (own) return own;
  const named = (r) => (r.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean).map((id) => byId(r, id)).filter(Boolean).map(text).filter(Boolean).join(' ') || (r.getAttribute('aria-label') || '').trim();
  const name = named(el);
  const shared = Boolean(name && el.name) && [...root.querySelectorAll('input[type=radio]')].some((r) => r !== el && r.name === el.name && named(r) === name);
  if (name && !shared) return name;
  let node = el.parentElement;
  for (let i = 0; node && i < 3 && node.querySelectorAll('input, select, textarea').length === 1; i += 1, node = node.parentElement) if (text(node)) return text(node);
  return name || el.getAttribute('placeholder') || el.getAttribute('title') || '';
};`;

// A link, or a text holding one, as the read compares it: no scheme, no www., lower case, no trailing slash, and every run
// of whitespace as one space, since a text box returns \n where the planned text has \r\n.
export const bareLink = (u) => String(u == null ? '' : u).replace(/\s+/g, ' ').trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/^www\./, '').replace(/\/+$/, '');
// The digest a read gives a URL field in place of its value (FNV-1a, 32 bits, hex, over a bareLink): no URL, so the
// browser tool passes it, and apply-gate record compares it with the same digest of the plan value. '' for no link.
export const linkDigest = (s) => {
  if (!s) return '';
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
};

export const pageReadFormScript = (checks = []) => `(() => {
const CHECKS = ${JSON.stringify(linkChecks(checks))};
const MAX_FIELDS = ${MAX_FIELDS};
const MAX_OPTIONS = ${MAX_OPTIONS};
const LINKS = /\\b(?:https?:\\/\\/|www\\.)[^\\s)\\]>"']+|\\b[\\w-]+(?:\\.[\\w-]+)*\\.[a-z]{2,}\\/[^\\s)\\]>"']*/gi;
const LINKISH = /^(?:https?:\\/\\/|www\\.)|^[\\w-]+(?:\\.[\\w-]+)*\\.[a-z]{2,}\\/|:\\/\\//i;
const squash = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim().replace(LINKS, '[link]');
const textOf = (n) => (n ? squash(n.innerText || n.textContent) : '');
// A value is returned as is unless it is (or the field is for) a link: then only whether it holds anything and its digest.
const bare = ${bareLink};
const digestOf = ${linkDigest};
const checkFor = (el) => CHECKS.find((c) => { try { return document.querySelector(c.selector) === el; } catch (e) { return false; } });
const putValue = (field, v, isUrl, el) => {
  const text = String(v == null ? '' : v);
  const check = el ? checkFor(el) : null;
  if (isUrl || check || LINKISH.test(text.trim())) {
    field.value = ''; field.kind = 'url'; field.present = Boolean(text.trim()); field.digest = digestOf(bare(text));
    if (check) { const got = bare(text); const want = bare(check.value); field.matches = Boolean(got && want) && (got === want || got.endsWith(want) || (check.cut === true && got.startsWith(want))); }
    return;
  }
  field.value = text;
};
// The options a field reports. A list longer than the read keeps says so, with its full length, so no one takes the first
// options for all of them.
const putOptions = (field, list) => {
  field.options = list.slice(0, MAX_OPTIONS);
  if (list.length > MAX_OPTIONS) { field.optionsCut = true; field.optionCount = list.length; }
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
// The root an element lives in: its iframe's document or its shadow root; selectors and label lookups stay inside it.
const rootOf = (el) => (el.getRootNode ? el.getRootNode() : document);
const unique = (sel, root) => { try { return (root || document).querySelectorAll(sel).length === 1; } catch (e) { return false; } };
const pathOf = (el) => {
  const root = rootOf(el);
  if (el.id && unique('#' + esc(el.id), root)) return '#' + esc(el.id);
  if (el.name && unique(el.tagName.toLowerCase() + '[name="' + esc(el.name) + '"]', root)) return el.tagName.toLowerCase() + '[name="' + esc(el.name) + '"]';
  const parts = [];
  let node = el;
  while (node && node.nodeType === 1 && node !== root.documentElement) {
    if (node.id && unique('#' + esc(node.id), root)) { parts.unshift('#' + esc(node.id)); break; }
    const tag = node.tagName.toLowerCase();
    const same = node.parentElement ? [...node.parentElement.children].filter((c) => c.tagName === node.tagName) : [];
    parts.unshift(same.length > 1 ? tag + ':nth-of-type(' + (same.indexOf(node) + 1) + ')' : tag);
    node = node.parentElement;
  }
  return parts.join(' > ');
};
const byId = (el, id) => { const r = rootOf(el); return r.getElementById ? r.getElementById(id) : r.querySelector('#' + esc(id)); };
const labelledBy = (el) => squash((el.getAttribute('aria-labelledby') || '').split(/\\s+/).filter(Boolean).map((id) => textOf(byId(el, id))).filter(Boolean).join(' '));
const labelOf = (el) => {
  if (el.id) {
    const forLabel = rootOf(el).querySelector('label[for="' + esc(el.id) + '"]');
    if (forLabel && textOf(forLabel)) return textOf(forLabel);
  }
  const wrap = el.closest('label');
  if (wrap && textOf(wrap)) return textOf(wrap);
  const named = labelledBy(el);
  if (named) return named;
  const aria = squash(el.getAttribute('aria-label'));
  const holder = squash(el.getAttribute('placeholder'));
  return (aria && aria !== holder ? aria : questionAbove(el)) || aria || holder || squash(el.getAttribute('title'));
};
${OPTION_NAME_SOURCE}
const LABELISH = 'label, legend, [class*=label]';
const holdsField = (n) => n.matches(WIDGET_SEL) || (n.matches('input, select, textarea') && answerable(n)) || all(n).length > 0 || Boolean(n.querySelector(WIDGET_SEL));
// A label element that names another field by its for attribute is that field's, never this one's question.
const namesOther = (n, own) => {
  const target = n.getAttribute('for') ? byId(n, n.getAttribute('for')) : null;
  return Boolean(target) && !own.includes(target) && target.matches('input, select, textarea') && answerable(target);
};
// A note about the form's marks ("Required fields are marked *", "* indicates a required field", "Not sure?") asks nothing.
// A question may hold the same words ("Field of study (required)*"), so only the wordings of a note count.
const NOTE = /^not sure\\W*$|^(?!.*\\?\\W*$)(?:.*\\b(?:fields|questions)\\b.*\\bare\\b.*\\b(?:required|marked|mandatory)\\b|.*\\b(?:fields|questions) (?:are )?marked\\b|\\W*(?:all )?(?:required|mandatory)(?: (?:fields?|questions?))?\\W*$|\\W*optional\\W*$|.*\\*\\W*(?:(?:indicates?|denotes?|means|marks)\\b|=))/i;
// The question an element shows: its label, or its whole text when that ends like a question or a required mark.
const questionIn = (n, own) => {
  if (namesOther(n, own) || NOTE.test(textOf(n))) return '';
  const label = n.matches(LABELISH) ? n : [...n.querySelectorAll(LABELISH)].find((x) => visible(x) && textOf(x) && !namesOther(x, own));
  if (label && textOf(label)) return textOf(label);
  return /[*?]$/.test(textOf(n)) ? textOf(n) : '';
};
// The question shown before a box that names itself only by its placeholder: the nearest one earlier in its own container
// (3 levels, while the container holds no other field). A heading or a hint is none, so the placeholder stays.
const questionAbove = (el) => {
  if (!NATIVE.has(el.tagName) || el.type === 'checkbox' || el.type === 'radio' || el.type === 'file') return '';
  let node = el;
  for (let i = 0; i < 3 && node.parentElement && all(node.parentElement).every((f) => f === el); i += 1, node = node.parentElement) {
    for (let s = node.previousElementSibling; s; s = s.previousElementSibling) {
      if (holdsField(s) || s.matches('button') || s.querySelector('button')) return '';
      const text = visible(s) && !(/^H[1-6]$/.test(s.tagName) && /\\?$/.test(textOf(s))) ? questionIn(s, [el]) : '';
      if (text) return text;
    }
  }
  return '';
};
// The choices of one question: the radios of a name, the ARIA radios of a group or the pressed-state buttons of a parent.
const choicesOf = (el) => {
  if (el.tagName === 'INPUT') return el.name ? [...rootOf(el).querySelectorAll('input[type=radio]')].filter((r) => r.name === el.name) : [el];
  if (el.getAttribute('role') === 'radio') return [...(el.closest('[role=radiogroup]') || el.parentElement || el).querySelectorAll('[role=radio]')];
  return [...(el.parentElement || el).querySelectorAll('[aria-pressed]')];
};
// The boxes of a "check all that apply" question: those sharing a name in the form or dialog being read, never a box of
// the page around it.
const boxesOf = (el) => (el.name ? [...rootOf(el).querySelectorAll('input[type=checkbox]')].filter((b) => b.name === el.name && b.form === el.form && (scope === document || !scope.contains(el) || scope.contains(b))) : [el]);
// Anything a label may belong to, shown or not: a native control, an answer widget or an upload button.
const UPLOAD_BUTTON = /\\b(?:upload|attach|browse|choose)\\b/i;
const controlsIn = (root) => {
  const controls = 'input, select, textarea, [role=combobox], [role=textbox], ' + WIDGET_SEL;
  return [...root.querySelectorAll(controls + ', button')].filter((c) => (c.matches(controls) ? c.type !== 'hidden' : UPLOAD_BUTTON.test(textOf(c))));
};
// The question of a checkbox group with no legend or name of its own: a label shown before its first box, from the
// container of all its boxes up to 5 levels above. The label of an option (it names a field, or wraps or follows a box)
// is none, and so is the label of another control: one that shares a block with it, or stands before it with the boxes after
// both. With no label left the group has no question here, and is named by its boxes.
const boxesLabel = (el) => {
  const own = boxesOf(el);
  let node = el.parentElement;
  while (node && !own.every((b) => node.contains(b))) node = node.parentElement;
  for (let i = 0; node && i < 5; i += 1, node = node.parentElement) {
    const order = [...node.querySelectorAll('*')];
    const first = order.indexOf(own[0]);
    const others = controlsIn(node).filter((c) => !own.includes(c) && !own.some((b) => c.contains(b)));
    const isOthers = (n) => {
      let block = n;
      while (block.parentElement !== node) block = block.parentElement;
      return others.some((c) => block.contains(c) || (order.indexOf(c) > order.indexOf(n) && order.indexOf(c) < first));
    };
    const heads = order.slice(0, first).filter((n) => n.matches(LABELISH) && !n.contains(own[0]) && !holdsField(n) && !namesOther(n, []) && !n.closest('label')?.querySelector('input') && textOf(n) && !NOTE.test(textOf(n)) && !isOthers(n));
    const outer = heads.filter((n) => !heads.some((h) => h !== n && h.contains(n)));
    if (outer.length) return textOf(all(node).every((f) => own.includes(f)) ? outer[0] : outer[outer.length - 1]);
  }
  return '';
};
// The question of a choice group from the one block that holds all its members (their lowest common ancestor): a label,
// legend or label-classed element there that is shown, stands before the first member, is no option's (a label for or
// around a member, or text equal to a member's option text), is no label another control names (by for or
// aria-labelledby), and is no note. A head outside that block may be a neighbouring field's question, so none is looked for
// there; and a block that also holds another control of any state (a hidden or disabled field, a rich-text editor, a
// canvas, an uploaded file chip) names none either. '' then: the group is named as before, by its option.
const membersHead = (members) => {
  let node = members[0].parentElement;
  while (node && !members.every((m) => node.contains(m))) node = node.parentElement;
  if (!node || /^(FORM|BODY|HTML)$/.test(node.tagName)) return '';
  const ours = (c) => members.some((m) => m === c || m.contains(c) || c.contains(m));
  const foreign = [...node.querySelectorAll('input, select, textarea, canvas, [contenteditable], [role=textbox], ' + WIDGET_SEL)].some((c) => !ours(c) && c.getAttribute('contenteditable') !== 'false');
  if (foreign || [...node.querySelectorAll('button, [role=button]')].some((b) => REMOVE_FILE.test(squash(b.getAttribute('aria-label')) || textOf(b)))) return '';
  const order = [...node.querySelectorAll('*')];
  const first = Math.min(...members.map((m) => order.indexOf(m)));
  const opts = members.map(optionOf);
  const isOption = (n) => members.some((m) => n.contains(m) || (m.id && n.getAttribute('for') === m.id)) || opts.includes(textOf(n));
  const namedByOther = (n) => Boolean(n.getAttribute('for') && !members.some((m) => m.id === n.getAttribute('for')))
    || Boolean(n.id && [...rootOf(n).querySelectorAll('[aria-labelledby~="' + esc(n.id) + '"]')].some((x) => !members.some((m) => x === m || x.contains(m))));
  const head = order.slice(0, first).find((n) => n.matches(LABELISH) && visible(n) && !isOption(n) && !n.querySelector('input') && textOf(n) && !NOTE.test(textOf(n)) && !namedByOther(n));
  return head ? textOf(head) : '';
};
// The question that names a choice group (members: native radios of a name, ARIA radios, pressed-state buttons) ahead of
// groupLabel's option-near labels: the head in its members' own block, unless a legend or a group name names it first.
const groupHead = (el, members) => {
  const set = el.closest('fieldset');
  const legend = set && set.querySelector('legend');
  if (legend && textOf(legend)) return '';
  const group = el.closest('[role=radiogroup], [role=group]');
  if (group && (labelledBy(group) || squash(group.getAttribute('aria-label')))) return '';
  return members.length > 1 ? membersHead(members) : '';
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
  if (el.type === 'checkbox') return boxesLabel(el);
  // The nearest label up to 5 levels above, in the containers within(node) accepts, that takes(label) allows. A label
  // stop(label) marks is never taken, and no label beyond it on its side of el is either.
  const labelNear = (within, takes, stop = () => false) => {
    let node = el.parentElement;
    for (let i = 0; node && i < 5 && within(node); i += 1, node = node.parentElement) {
      let heads = [...node.querySelectorAll(LABELISH)].filter((n) => !n.contains(el) && !n.querySelector('input') && textOf(n));
      const stops = heads.filter(stop);
      if (stops.length) {
        // Document order is only needed when a stop is present, so a page with no such label is not walked again.
        const order = [...node.querySelectorAll('*')];
        const at = order.indexOf(el);
        const beyond = (n) => stops.some((s) => (order.indexOf(n) < at ? order.indexOf(n) <= order.indexOf(s) && order.indexOf(s) < at : at < order.indexOf(s) && order.indexOf(s) <= order.indexOf(n)));
        heads = heads.filter((n) => !beyond(n));
      }
      const head = heads.find(takes);
      if (head) return textOf(head);
    }
    return '';
  };
  const radio = el.tagName === 'INPUT' && el.type === 'radio';
  if (!radio && el.getAttribute('role') !== 'radio' && !el.hasAttribute('aria-pressed')) return labelNear(() => true, () => true);
  // A group with no legend or name of its own, in the order of what can least belong to another question: a label in a
  // container with no other field; the question shown before its fieldset or group; the aria-label its radios share; any
  // label near that names no other field; the plain text before its fieldset or group.
  const own = choicesOf(el);
  const ours = (c) => own.some((o) => o === c || o.contains(c) || c.contains(o));
  const alone = (node) => [...all(node), ...node.querySelectorAll(WIDGET_SEL)].every(ours);
  // Another field in any state (hidden or disabled included, since a later step may show or enable it), a rich-text
  // editor, a canvas or an uploaded file chip, at or inside n. A hidden token input is no field.
  const OTHER = 'input, select, textarea, canvas, [contenteditable], [role=textbox]';
  const othersIn = (n) => [n, ...n.querySelectorAll(OTHER)].some((c) => c.matches(OTHER) && !ours(c) && c.type !== 'hidden' && c.getAttribute('contenteditable') !== 'false')
    || [n, ...n.querySelectorAll('button, [role=button]')].some((b) => b.matches('button, [role=button]') && REMOVE_FILE.test(squash(b.getAttribute('aria-label')) || textOf(b)));
  // A label of another field: one whose for or aria-labelledby points outside the group, or whose own block (up to the
  // block it shares with the group) holds another field or is followed by one. It names the group nothing, and it ends
  // the search for the group's question on its side.
  const othersLabel = (n) => {
    const target = n.getAttribute('for') ? byId(n, n.getAttribute('for')) : null;
    if (target && !ours(target)) return true;
    if (n.id && [...rootOf(n).querySelectorAll('[aria-labelledby~="' + esc(n.id) + '"]')].some((x) => !ours(x))) return true;
    let block = n;
    while (block.parentElement && !own.some((o) => block.parentElement.contains(o))) block = block.parentElement;
    const next = block.nextElementSibling;
    return othersIn(block) || Boolean(next && !own.some((o) => next.contains(o)) && othersIn(next));
  };
  const textBefore = (pick) => {
    const BOX = 'fieldset, [role=radiogroup], [role=group]';
    const ends = (s) => holdsField(s) || othersIn(s) || [s, ...s.querySelectorAll(LABELISH)].some((n) => n.matches(LABELISH) && othersLabel(n));
    for (let box = el.closest(BOX); box && alone(box); box = box.parentElement && box.parentElement.closest(BOX)) {
      for (let s = box.previousElementSibling; s && !ends(s); s = s.previousElementSibling) if (visible(s) && pick(s)) return pick(s);
    }
    return '';
  };
  const named = (r) => labelledBy(r) || squash(r.getAttribute('aria-label'));
  const shared = radio && own.length > 1 && own.every((r) => named(r) === named(el)) ? named(el) : '';
  return labelNear(alone, () => true, othersLabel) || textBefore((s) => questionIn(s, own)) || shared || labelNear(() => true, (n) => !radio || !namesOther(n, own), othersLabel) || textBefore((s) => (namesOther(s, own) || NOTE.test(textOf(s)) ? '' : textOf(s)));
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
// The options of the list a control names (aria-controls or aria-owns, either may hold several ids), in full: only the
// options a field reports are cut to MAX_OPTIONS, so an answer far down a long country list is still found.
const optionsOf = (el) => (el.getAttribute('aria-controls') || el.getAttribute('aria-owns') || '').split(/\\s+/).filter(Boolean)
  .map((id) => byId(el, id)).filter(Boolean).flatMap((box) => [...box.querySelectorAll('[role=option]')]);
const openOptions = (el) => optionsOf(el).map(textOf).filter(Boolean);
const sameText = (a, b) => a.toLowerCase() === b.toLowerCase();
// A combobox's answer: react-select's chosen-value node first (its search input is empty after a pick); else an input
// combobox that keeps the picked option in its own value (a typeahead such as a location picker). While its list is open
// the text counts only when it is an option marked selected, because the same text may be typed and not picked yet, and an
// open list with no such option (still loading, no results) holds no answer. With the list closed but in the page the text
// must be one of the options; with no list in the page (it closed after a pick) it is taken as it is, and the field is
// marked typed: true (isTyped), because the page cannot show whether that text was picked or only typed. A read-only box takes no
// typing, so its text is a pick.
// A react-select shell (its value container near the input) shows its answer only in the chosen-value node: text typed
// into its search input is never an answer, even when it equals an option of the open menu.
const inShell = (el) => {
  let node = el.parentElement;
  for (let i = 0; node && i < 6; i += 1, node = node.parentElement) {
    if ([...node.querySelectorAll('[role=combobox]')].some((c) => c !== el)) return false;
    if (node.querySelector('[class*="value-container"], [class*="ValueContainer"]')) return true;
  }
  return false;
};
const comboValue = (el) => {
  const chosen = chosenText(el);
  if (chosen || el.tagName !== 'INPUT' || inShell(el)) return chosen;
  const typed = squash(el.value);
  if (!typed) return '';
  const options = optionsOf(el);
  const hits = options.filter((o) => sameText(textOf(o), typed));
  const expanded = el.getAttribute('aria-expanded');
  const open = expanded === 'true' || (expanded === null && options.some(visible));
  if (open) return hits.some((o) => o.getAttribute('aria-selected') === 'true') ? typed : '';
  return hits.length || !options.length ? typed : '';
};
const isTyped = (el) => el.tagName === 'INPUT' && !el.hasAttribute('readonly') && !chosenText(el) && !optionsOf(el).length;
// A standalone listbox (a ul role=listbox naming its question with aria-labelledby or aria-label) is read as a picker
// field. One that belongs to another control is that control's menu, not a field: a control names it (aria-controls or
// aria-owns), its whole label is also a control's label or a control itself, or a control shows an open list it does not name.
const POPUP = '[role=combobox], [aria-haspopup=listbox]';
// A native control the read skips (hidden, disabled, not shown) is no owner: the listbox beside it is the only question.
const isControl = (n) => Boolean(n) && (n.matches(POPUP) || (n.matches('input, select, textarea') && answerable(n)));
const menuOf = (box) => {
  const root = rootOf(box);
  if (box.id && root.querySelector('[aria-controls~="' + esc(box.id) + '"], [aria-owns~="' + esc(box.id) + '"]')) return true;
  const ids = (box.getAttribute('aria-labelledby') || '').split(/\\s+/).filter(Boolean);
  const shared = ids.length > 0 && ids.every((id) => {
    const named = byId(box, id);
    const target = named && named.getAttribute('for');
    return isControl(named) || Boolean(target && isControl(byId(box, target))) || [...root.querySelectorAll('[aria-labelledby~="' + esc(id) + '"]')].some((n) => n !== box && isControl(n));
  });
  return shared || [...root.querySelectorAll(POPUP)].some((n) => n.getAttribute('aria-expanded') === 'true' && !n.getAttribute('aria-controls') && !n.getAttribute('aria-owns'));
};
// Its answer: the aria-selected options; with none marked, the hidden input it names with data-input when that holds one
// of its options.
const listboxValue = (box) => {
  const options = [...box.querySelectorAll('[role=option]')];
  const picked = options.filter((o) => o.getAttribute('aria-selected') === 'true').map(textOf).filter(Boolean);
  if (picked.length) return picked.join(', ');
  const linked = box.getAttribute('data-input') ? byId(box, box.getAttribute('data-input')) : null;
  const held = linked ? squash(linked.value) : '';
  return (held && options.map(textOf).find((o) => sameText(o, held))) || '';
};
// The chip a "Remove file" (or bare "Remove") button belongs to: the nearest of its 3 ancestors that shows a file name,
// found below any file input; null when a file input comes first (the button sits beside its own input).
const chipOf = (btn) => {
  let chip = btn.parentElement;
  for (let i = 0; chip && i < 3 && !/^(FORM|BODY|HTML)$/.test(chip.tagName); i += 1, chip = chip.parentElement) {
    if (chip.querySelector('input[type=file]')) return null;
    if (fileNamesIn(textOf(chip)).length) return chip;
  }
  return null;
};
// Whether node holds another slot's chip: a Remove button whose chip does not hold el. A slot whose input the page
// replaced with a chip has no file input left, so the count of file inputs alone does not mark the slot boundary.
const otherChipIn = (node, el) => [...node.querySelectorAll('button, [role=button]')].some((b) => {
  const says = squash(b.getAttribute('aria-label')) || textOf(b);
  if (!REMOVE_FILE.test(says) && !BARE_REMOVE.test(says)) return false;
  const chip = chipOf(b);
  return Boolean(chip) && !chip.contains(el);
});
// Whether node reaches past the file input el's own slot: it holds another file input, another slot's chip, or another
// answerable control.
const pastSlot = (node, el) => node.querySelectorAll('input[type=file]').length > 1 || otherChipIn(node, el)
  || [...node.querySelectorAll('input, select, textarea')].some((c) => c !== el && answerable(c));
// A file input's own label that names no question: a slot may label its input so and show the question in a slot title
// beside it.
const GENERIC_FILE_LABEL = /^(?:attach|upload|choose file|browse)$/i;
// Text that only describes the files a slot takes ("Accepted file types: pdf, doc", "Max file size 5 MB", "pdf, docx"),
// anchored to the whole text: a title naming formats ("Resume/CV (PDF, DOCX)*") is still a title.
const FILE_HINT = /^(?:(?:(?:accepted|allowed|supported) (?:file )?(?:types|formats)|file types?)\\s*:?\\s*)?\\.?(?:pdf|docx?|txt|rtf|odt)(?:\\s*(?:,|\\/|or|and)\\s*\\.?(?:pdf|docx?|txt|rtf|odt))*\\.?$|^max(?:imum)? (?:file )?size\\b[^*]*$/i;
// The slot-title candidates in node: label, legend, label- or title-classed elements that hold no control and do not
// hold el, sit in no button or link, and are neither a generic file label nor a file-type hint.
const titlesIn = (node, el) => [...node.querySelectorAll(TITLE_SEL)].filter((n) => !n.contains(el) && !n.querySelector('input, select, textarea, button') && !n.closest('button, a, [role=button]')
  && textOf(n) && !GENERIC_FILE_LABEL.test(textOf(n)) && !FILE_HINT.test(textOf(n)));
// node's child on the path down to n.
const branchOf = (node, n) => { let b = n; while (b.parentElement && b.parentElement !== node) b = b.parentElement; return b; };
// Whether a sibling with node's tag and class list is another slot: it holds a file input or shows more than its title
// (a file name, an "Uploading" note). A sibling showing only a title is this slot's own title row.
const classList = (n) => String(n.getAttribute('class') || '').split(/\\s+/).filter(Boolean).sort().join(' ');
const repeatedSlot = (node, el) => {
  const cls = classList(node);
  if (!cls || !node.parentElement) return false;
  return [...node.parentElement.children].some((s) => s !== node && s.tagName === node.tagName && classList(s) === cls
    && (Boolean(s.querySelector('input[type=file]')) || Boolean(titlesIn(s, el).reduce((t, h) => t.replace(textOf(h), ' '), textOf(s)).trim())));
};
// The edge of a file input's own slot, and its title. It works by walking up to 3 levels above the input:
// 1. an ancestor that reaches past the slot (pastSlot) ends the walk with no title: what it holds is another slot's;
// 2. the lowest ancestor holding a title candidate is the slot, and its outermost candidate the title, unless that
//    candidate's branch shows a file name: then it is a neighbour's chip whose button the reader does not know
//    ("Delete", "x"), which ends the walk with no title;
// 3. an ancestor repeated beside another slot (repeatedSlot) is the last one searched, with no title.
// shownFiles searches no higher than the same edge. Slots wrapped apart from each other never take a neighbour's title
// or file name this way; flat or three-slot shapes still can, and the page-wide credit check below clears a file name
// such a slot shares with another slot.
const slotEdge = (el) => {
  let slot = null;
  let node = el.parentElement;
  for (let i = 0; node && i < 3 && !/^(FORM|BODY|HTML)$/.test(node.tagName); i += 1, node = node.parentElement) {
    if (pastSlot(node, el)) break;
    const heads = titlesIn(node, el);
    if (heads.length) {
      const depth = (n) => { let d = 0; for (let x = n; x && x !== node; x = x.parentElement) d += 1; return d; };
      const title = heads.reduce((best, n) => (depth(n) < depth(best) ? n : best), heads[0]);
      if (fileNamesIn(textOf(branchOf(node, title))).length) break;
      return { slot: node, title };
    }
    slot = node;
    if (repeatedSlot(node, el)) break;
  }
  return { slot, title: null };
};
// The file names shown near a file input, searched no higher than its slot edge (slotEdge), and the ancestor they were
// found in (at), which the page-wide credit check reads.
const shownFiles = (el, slot) => {
  const names = [];
  let at = null;
  for (let node = el.parentElement; slot && node && !names.length; node = node.parentElement) {
    at = node;
    for (const f of fileNamesIn(textOf(node))) if (!names.includes(f)) names.push(f);
    if (node === slot) break;
  }
  return { names, at };
};
// The element that holds a file name's text below node: the deepest descendant whose text still shows it.
const holderOf = (node, name) => {
  let h = node;
  for (let c = [...h.children].find((k) => textOf(k).includes(name)); c; c = [...h.children].find((k) => textOf(k).includes(name))) h = c;
  return h;
};
// Each file name the read credits to a slot: { field, holder, slots }. slots counts the slots the credit could belong to:
// 1 for a chip, and for a shown name the title candidates of the area it was found in (at least 1, the input's own).
const credits = [];
// A file-name chip's "Remove file" button, and the file names a text shows, each once. A file name needs a base name
// before its extension, so a format list in a title ("(.pdf, .docx)") is no file name.
const REMOVE_FILE = /\\bremove\\b[^.]{0,20}\\b(?:file|attachment|upload|resume|cv|document)\\b/i;
const BARE_REMOVE = /^remove$/i;
const fileNamesIn = (text) => [...new Set(String(text).match(/[^\\s/\\\\(),.][^\\s/\\\\,]*\\.(pdf|docx?|txt|rtf|odt|pages)\\b/gi) || [])];
const visible = (el) => el.getClientRects().length > 0;
const answerable = (el) => {
  const type = (el.getAttribute('type') || '').toLowerCase();
  if (el.tagName === 'INPUT' && SKIP_TYPES.has(type)) return false;
  if (isProxy(el) || el.disabled) return false;
  return type === 'file' || type === 'checkbox' || type === 'radio' || visible(el);
};
const all = (root) => [...root.querySelectorAll('input, select, textarea')].filter(answerable);
// Answer widgets built from divs and buttons (an ARIA radio, checkbox or switch, a pressed-state yes/no button, a button
// that opens a listbox such as a Workday dropdown): read with their state so the read-back sees them. A widget that
// wraps a native input is left to the input.
const WIDGET_SEL = '[role=radio], [role=checkbox], [role=switch], button[aria-pressed], [role=button][aria-pressed], button[aria-haspopup=listbox], [role=listbox]';
const NATIVE = new Set(['INPUT', 'SELECT', 'TEXTAREA']);
const widgetOk = (el) => !NATIVE.has(el.tagName) && !el.querySelector('input, select, textarea') && visible(el) && !el.disabled && el.getAttribute('aria-disabled') !== 'true';
// A pressed-state button of a text editor (Bold, Italic, a list button) is formatting, not an answer: one inside a toolbar
// or menu bar, or beside a contenteditable editor (its parent or grandparent holds one), is no widget.
const EDITOR_BAR = '[role=toolbar], [role=menubar], .ql-toolbar, .tox-toolbar, .ck-toolbar, .ProseMirror-menubar';
const editorButton = (el) => {
  if (!el.hasAttribute('aria-pressed')) return false;
  if (el.closest(EDITOR_BAR)) return true;
  let up = el.parentElement;
  for (let i = 0; up && i < 2; i++, up = up.parentElement) if (up.querySelector('[contenteditable=""], [contenteditable=true]')) return true;
  return false;
};
const isOn = (el) => el.getAttribute('aria-checked') === 'true' || el.getAttribute('aria-pressed') === 'true';
// A class token that marks a question required: a title label may carry one and draw its "*" with a CSS ::after, so the
// DOM text holds no mark. Only a token that is a required word itself counts: "required", "is-required", "field-required",
// "<name>_required", or a CSS-module "_required_<hash>". Any other token holding the word ("requiredness",
// "required-false", "required--false", "required-error"), a "not-required", "non_required" or "unrequired" style token and
// any token with "optional" in it mark nothing.
const REQ_TOKEN = /^(?:(?:is|field)[-_]?)?required$|^[a-z0-9]+_required$|^_required_[a-z0-9]+(?:_[a-z0-9]+)*$/i;
const NOT_REQ_TOKEN = /(?:^|[-_])(?:not|non|un)[-_]?required|optional|required[-_]+(?:false|no|0)(?:$|[-_])/i;
const reqClass = (n) => Boolean(n && n.getAttribute) && String(n.getAttribute('class') || '').split(/\\s+/).some((t) => REQ_TOKEN.test(t) && !NOT_REQ_TOKEN.test(t));
// Whether an element draws text through CSS generated content (::before or ::after), as a "*" drawn by a required class
// does; a page whose getComputedStyle throws counts as none.
const generated = (n) => {
  try {
    return ['::before', '::after'].some((p) => { const c = String((getComputedStyle(n, p) || {}).content || ''); return c !== '' && c !== 'none' && c !== 'normal' && c !== '""' && c !== "''"; });
  } catch (e) {
    return false;
  }
};
// A shown element that is only a required mark: its whole text a lone "*" or heavy asterisk, or no text and a title or
// aria-label of "required", or no text and a required class when it sits in the field's label (labelled) or draws
// generated content. An empty required-class element elsewhere with nothing drawn is an error placeholder. A note that
// explains the mark ("Fields marked * are required") has more text and is no mark, and neither is a mark inside such a
// note; an element holding a control is a container, never a mark.
const reqMarker = (n, labelled = false) => {
  if (!visible(n) || n.querySelector('input, select, textarea, button')) return false;
  if (n.parentElement && NOTE.test(textOf(n.parentElement))) return false;
  const t = textOf(n);
  if (t !== '' && !/^[*\\u2731]$/.test(t)) return false;
  return t !== '' || (reqClass(n) && (labelled || generated(n))) || /^required$/i.test(squash(n.getAttribute('title'))) || /^required$/i.test(squash(n.getAttribute('aria-label')));
};
// The question label or title of a single-question block, whose required class token marks the block's field.
const TITLE_SEL = 'label, legend, [class*=label], [class*=title]';
// A control that asks a question: an answerable native field, or an answer widget that is no editor button and no
// control's menu.
const asks = (c) => (NATIVE.has(c.tagName) ? answerable(c) : widgetOk(c) && !editorButton(c) && !(c.getAttribute('role') === 'listbox' && menuOf(c)));
// The asking controls under each element of a root, collected once per root on first use, so a block test is a lookup
// rather than a query of the whole block for every field.
const controlsUnder = new Map();
const askingUnder = (node) => {
  const root = rootOf(node);
  if (!controlsUnder.has(root)) {
    const map = new Map();
    for (const c of [...root.querySelectorAll('input, select, textarea, ' + WIDGET_SEL)].filter(asks)) {
      for (let up = c.parentElement; up; up = up.parentElement) {
        if (!map.has(up)) map.set(up, []);
        map.get(up).push(c);
      }
    }
    controlsUnder.set(root, map);
  }
  return controlsUnder.get(root).get(node) || [];
};
// The question block of a field: the highest ancestor, up to 5 levels and never the form or the page, that holds no
// control but own (the field, or the members of its group), so a mark found in it can be no other field's.
const blockOf = (el, own) => {
  let block = null;
  for (let node = el.parentElement, i = 0; node && i < 5 && !/^(FORM|BODY|HTML)$/.test(node.tagName); i += 1, node = node.parentElement) {
    if (askingUnder(node).some((c) => !own.includes(c) && !own.some((o) => c.contains(o) || o.contains(c)))) break;
    block = node;
  }
  return block;
};
// A write-in box of a choice group ("Other, specify"): a text box or textarea with no label of its own (no label[for],
// no wrapping label), named only by aria-label or placeholder.
const writeIn = (f) => (f.tagName === 'TEXTAREA' || (f.tagName === 'INPUT' && !['radio', 'checkbox', 'file'].includes((f.getAttribute('type') || '').toLowerCase())))
  && Boolean(squash(f.getAttribute('aria-label')) || squash(f.getAttribute('placeholder'))) && !f.closest('label') && !(f.id && labelFor(f));
// The label elements of a field: label[for], a wrapping label, its aria-labelledby elements, and the legend of its
// fieldset when that fieldset holds one question, own: no other answerable field and no other answer widget, a write-in
// box of own's group aside. A legend over two or more questions is a section's, no field's label.
// The first label[for] of each id in a root, collected once per root, so a field's label is a lookup rather than a query
// of the whole page.
const labelsFor = new Map();
const labelFor = (el) => {
  const root = rootOf(el);
  if (!labelsFor.has(root)) {
    const map = new Map();
    for (const l of root.querySelectorAll('label[for]')) if (!map.has(l.getAttribute('for'))) map.set(l.getAttribute('for'), l);
    labelsFor.set(root, map);
  }
  return labelsFor.get(root).get(el.id) || null;
};
const labelNodes = (el, own = [el]) => {
  const out = [];
  if (el.id) { const byFor = labelFor(el); if (byFor) out.push(byFor); }
  if (el.closest('label')) out.push(el.closest('label'));
  for (const id of (el.getAttribute('aria-labelledby') || '').split(/\\s+/).filter(Boolean)) { const n = byId(el, id); if (n) out.push(n); }
  const set = el.closest('fieldset');
  const legend = set && set.querySelector('legend');
  if (legend && askingUnder(set).every((c) => own.includes(c) || own.some((o) => c.contains(o) || o.contains(c)) || (own.length > 1 && NATIVE.has(c.tagName) && writeIn(c)))) out.push(legend);
  return out;
};
// Required beyond the required attribute, aria-required and a label ending in "*" (which callers test first): a label
// of the field, or its single-question block, marked by a required class token (on the block or its question label or
// title) or holding a required marker element.
// Only an element with a required class, a title or aria-label, or a one-character text of its own can be a marker, so
// the costlier marker test runs on those alone.
const mayMark = (m) => reqClass(m) || m.hasAttribute('title') || m.hasAttribute('aria-label') || (!m.children.length && squash(m.textContent).length === 1);
const markedRequired = (el, own, labels) => {
  if (labels.some((n) => reqClass(n) || [...n.querySelectorAll('*')].some((m) => mayMark(m) && reqMarker(m, true)))) return true;
  const block = blockOf(el, own);
  if (!block) return false;
  const inTitle = (m) => Boolean(m.parentElement) && Boolean(m.parentElement.closest(TITLE_SEL)) && block.contains(m.parentElement.closest(TITLE_SEL));
  return reqClass(block) || [...block.querySelectorAll(TITLE_SEL)].some(reqClass) || [...block.querySelectorAll('*')].some((m) => mayMark(m) && reqMarker(m, inTitle(m)));
};
// A dropdown button that shows its prompt ("Select One", "Choose...") holds no answer yet.
const PROMPT_TEXT = /^(?:(?:please )?(?:select|choose)(?: one| an option)?\\W*|-+|none selected)?$/i;
// Workday names each field with data-automation-id: the element's own, then its formField- container's.
const automationOf = (el) => {
  const own = el.getAttribute('data-automation-id') || '';
  const box = el.closest('[data-automation-id^="formField-"]');
  return [own, box ? box.getAttribute('data-automation-id') : ''].filter(Boolean).join(' ');
};
const forms = [...document.querySelectorAll('form')].map((f) => ({ f, n: all(f).length })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n);
// With no form holding a field, an application shown in a modal is the form. The step or submit button tells it from a
// newsletter or survey dialog over a page that asks its own questions, and a consent manager stays in the page after
// consent with its category boxes: both would hide the page's real fields. The dialog's own words are never tested
// against the consent list, because an employer's name may hold one of them. A step with no field (the first resume
// upload, a bare review) is still the form when it shows a button only an application has; a tour whose one box turns the
// tour off holds no question.
const CONSENT_BOX = /cookie|consent|onetrust|cybot|didomi|usercentrics|\\btruste\\b|osano|gdpr/i;
const STEP_BUTTON = /^(continue to )?next( step)?$|^review( your application)?$|^(submit|send) application$/i;
const BARE_STEP_BUTTON = /^review( your application)?$|^(submit|send) application$|^upload resume$/i;
const NAG_BOX = /\\b(?:don.?t|do not|never)\\b.*\\b(?:show|ask|remind|display)\\b/i;
const hasStep = (d, names) => [...d.querySelectorAll('button, input[type=submit], [role=button]')].some((b) => visible(b) && [textOf(b), squash(b.value), squash(b.getAttribute('aria-label'))].some((t) => names.test(t)));
const shownFields = (d) => all(d).filter((f) => (visible(f) || (f.parentElement && visible(f.parentElement))) && !(f.type === 'checkbox' && NAG_BOX.test(labelOf(f)))).length;
const modals = forms.length ? [] : [...document.querySelectorAll('dialog[open], [role=dialog][aria-modal=true]')]
  .filter((d) => visible(d) && !CONSENT_BOX.test(d.id + ' ' + (d.getAttribute('class') || '')))
  .map((d) => ({ d, n: shownFields(d) })).filter((x) => hasStep(x.d, x.n ? STEP_BUTTON : BARE_STEP_BUTTON)).sort((a, b) => b.n - a.n);
const scope = forms.length ? forms[0].f : modals.length ? modals[0].d : document;
const parked = modals.length ? [...document.querySelectorAll('input[type=file][data-co-parked]')].filter((f) => !f.disabled && !scope.contains(f)) : [];
const SUBMIT = /submit|apply|send application|finish application|complete application/i;
const NOT_SUBMIT = /sign in|log in|save( for later)?|linkedin|indeed|upload|attach|browse|remove|add another|cancel|back|previous|next step/i;
const buttons = [...scope.querySelectorAll('button, input[type=submit]')].filter((b) => visible(b) && !b.disabled);
const btnText = (b) => squash(b.tagName === 'INPUT' ? b.value : (b.innerText || b.textContent));
const submitBtn = buttons.find((b) => (b.type === 'submit' || b.tagName === 'INPUT') && SUBMIT.test(btnText(b)) && !NOT_SUBMIT.test(btnText(b)))
  || buttons.find((b) => SUBMIT.test(btnText(b)) && !NOT_SUBMIT.test(btnText(b))) || null;
const optionOf = (el) => squash(optionName(el, textOf));
const fields = [];
const radios = new Set();
// The other roots read after the main one: open shadow roots (depth 5) inside each document, and same-origin iframe
// documents (depth 3). A cross-origin iframe that is shown with a size, sits inside the form scope and is not a known
// captcha, analytics or chat widget is named in unreadFrames; any other cross-origin iframe is named in skippedFrames
// with why: widget, hidden or outside the form.
const unreadFrames = [];
const skippedFrames = [];
const WIDGET_HOST = new RegExp(${JSON.stringify(WIDGET_HOST_SOURCE)}, 'i');
// A frame under this many CSS pixels wide or high (a tracking pixel, border included) holds no field.
const MIN_FRAME_PX = 16;
const frameSkip = (f, host, path, top) => {
  if (WIDGET_HOST.test(host) || (/^(www\\.)?google\\.com$/i.test(host) && /^\\/recaptcha\\//i.test(path))) return 'widget';
  const box = f.getBoundingClientRect();
  const style = getComputedStyle(f);
  if (!f.getClientRects().length || box.width < MIN_FRAME_PX || box.height < MIN_FRAME_PX || style.visibility === 'hidden' || style.display === 'none') return 'hidden';
  if (top && forms.length && !scope.contains(f)) return 'outside the form';
  return null;
};
const shadowRoots = (doc, hosts, depth, out) => {
  if (depth > 5) return out;
  for (const h of doc.querySelectorAll('*')) {
    if (!h.shadowRoot) continue;
    const path = [...hosts, pathOf(h)];
    out.push({ root: h.shadowRoot, shadow: path });
    shadowRoots(h.shadowRoot, path, depth + 1, out);
  }
  return out;
};
const roots = [{ root: scope, frame: [], shadow: [] }, ...shadowRoots(document, [], 1, []).map((x) => ({ ...x, frame: [] }))];
const frameDocs = (doc, path, depth) => {
  if (depth > 3) return;
  [...doc.querySelectorAll('iframe')].forEach((f, i) => {
    let inner = null;
    try { inner = f.contentDocument; } catch (e) { inner = null; }
    const at = [...path, i];
    if (!inner || !inner.documentElement) {
      let host = '';
      let path = '';
      try { const u = new URL(f.getAttribute('src') || '', location.href); host = u.hostname; path = u.pathname; } catch (e) { host = ''; }
      const why = frameSkip(f, host, path, doc === document);
      if (why) skippedFrames.push({ host, frame: at, why });
      else unreadFrames.push({ host, frame: at });
      return;
    }
    roots.push({ root: inner, frame: at, shadow: [] });
    for (const x of shadowRoots(inner, [], 1, [])) roots.push({ ...x, frame: at });
    frameDocs(inner, at, depth + 1);
  });
};
frameDocs(document, [], 1);
const placed = (field, at) => Object.assign(field, at.frame.length ? { frame: at.frame } : {}, at.shadow.length ? { shadow: at.shadow } : {});
for (const at of roots) {
const scope = at.root;
for (const el of at === roots[0] ? [...all(scope), ...parked] : all(scope)) {
  if (fields.length >= MAX_FIELDS) break;
  const tag = el.tagName.toLowerCase();
  const raw = (el.getAttribute('type') || '').toLowerCase();
  const type = el.getAttribute('role') === 'combobox' ? 'combobox' : tag === 'select' ? 'select' : tag === 'textarea' ? 'textarea' : raw || 'text';
  if (type === 'radio') {
    const key = el.name || el.id;
    if (radios.has(key)) continue;
    radios.add(key);
    const group = el.name ? [...scope.querySelectorAll('input[type=radio][name="' + esc(el.name) + '"]')] : [el];
    // The group keeps its first radio's selector and id whatever is checked, so a read after a pick still finds the field
    // the plan named. It is named by the question in its own block (membersHead), else as an option names it. The answer
    // is the checked radio.
    const pick = group.find((r) => r.checked) || group[0];
    const first = group[0];
    const before = groupLabel(pick) || labelOf(pick);
    const label = groupHead(pick, group) || before;
    fields.push(placed({ selector: pathOf(first), label, name: first.name || '', id: first.id || '', type,
      required: group.some((r) => r.required || r.getAttribute('aria-required') === 'true') || /\\*\\s*$/.test(label) || markedRequired(first, group, labelNodes(first, group)),
      value: '', text: pick.checked ? optionOf(pick) : '', checked: Boolean(pick.checked), ...(before !== label ? { optionLabel: before } : {}) }, at));
    putOptions(fields[fields.length - 1], group.map(optionOf).filter(Boolean));
    putValue(fields[fields.length - 1], pick.checked ? pick.value : '', false, null);
    continue;
  }
  // A file input labelled only "Attach" (or another generic word) is named, and marked required, by its own slot's title.
  const edge = type === 'file' ? slotEdge(el) : null;
  const title = edge && edge.title && GENERIC_FILE_LABEL.test(labelOf(el)) ? edge.title : null;
  const label = title ? textOf(title) : labelOf(el);
  const secret = SENSITIVE.test(label + ' ' + (el.name || '') + ' ' + (el.id || '') + ' ' + (el.getAttribute('autocomplete') || '')) || SENSITIVE_LABEL.test(label);
  const field = { selector: pathOf(el), label, name: el.name || '', id: el.id || '', type, required: Boolean(el.required) || el.getAttribute('aria-required') === 'true' || /\\*\\s*$/.test(label), value: '', text: '' };
  if (title && !field.required && (reqClass(title) || [...title.querySelectorAll('*')].some((m) => mayMark(m) && reqMarker(m, true)))) field.required = true;
  // A box of a group is required as a group (groupRequired below), never one box on its own.
  const boxes = type === 'checkbox' ? boxesOf(el) : [];
  if (!field.required && boxes.length < 2 && markedRequired(el, [el], labelNodes(el))) field.required = true;
  if (type === 'file') {
    const attached = el.files ? [...el.files].map((f) => f.name) : [];
    const tag = el.getAttribute('data-co-parked');
    // A parked input stands outside its widget, so a file name near it is the page's, not its upload.
    const shown = attached.length || tag !== null ? null : shownFiles(el, edge.slot);
    field.files = shown ? shown.names : attached;
    if (!attached.length && field.files.length) field.fromText = true;
    if (shown) for (const n of shown.names) credits.push({ field, holder: holderOf(shown.at, n), slots: Math.max(1, titlesIn(shown.at, el).length) });
    if (tag !== null) field.parked = squash(tag).slice(0, 80);
  } else if (type === 'checkbox') {
    field.checked = Boolean(el.checked);
    putValue(field, el.checked ? el.value : '', false, null);
    // No single box says that its group is required: a required box, a required mark on a container or a mark ending the
    // question does ("*", Lever's heavy asterisk U+2731, "(required)").
    if (boxes.length > 1) {
      field.group = groupLabel(el);
      field.groupRequired = boxes.some((b) => b.required || b.getAttribute('aria-required') === 'true') || Boolean(el.closest('[aria-required=true], .required-field')) || /(?:[*\\u2731]|\\(required\\))\\s*$/i.test(field.group)
        || markedRequired(el, boxes, labelNodes(el, boxes));
    }
  } else if (type === 'select') {
    const chosen = el.selectedOptions && el.selectedOptions[0];
    putValue(field, secret ? '' : el.value, false, null);
    field.text = secret || !chosen || !el.value ? '' : squash(chosen.textContent);
    putOptions(field, [...el.options].filter((o) => o.value !== '').map((o) => squash(o.textContent)).filter(Boolean));
  } else if (type === 'combobox') {
    // The chosen option is the picker's value: apply-gate record compares and counts a combobox by its value, so a
    // hand-picked choice is neither a mismatch nor a required field left empty.
    const options = openOptions(el);
    field.text = secret ? '' : comboValue(el);
    putValue(field, field.text, false, null);
    if (field.text && isTyped(el)) field.typed = true;
    if (field.kind === 'url') field.text = '';
    if (options.length) putOptions(field, options);
  } else {
    putValue(field, secret ? '' : el.value, type === 'url', el);
  }
  // A blanked secret still says whether it is filled, so the gate can tell a hand-off the user filled from an empty one.
  if (secret && type !== 'file' && type !== 'checkbox') { field.secret = true; field.present = Boolean(String((type === 'combobox' ? comboValue(el) : el.value) || '').trim()); }
  if (Number(el.maxLength) > 0) field.maxlength = Number(el.maxLength);
  const auto = automationOf(el);
  if (auto) field.automation = auto;
  fields.push(placed(field, at));
}
const widgetsDone = new Set();
for (const el of [...scope.querySelectorAll(WIDGET_SEL)]) {
  if (fields.length >= MAX_FIELDS) break;
  if (widgetsDone.has(el) || !widgetOk(el) || editorButton(el)) continue;
  const role = el.getAttribute('role');
  let field;
  if (role === 'listbox') {
    widgetsDone.add(el);
    const label = labelledBy(el) || squash(el.getAttribute('aria-label'));
    const options = [...el.querySelectorAll('[role=option]')].map(textOf).filter(Boolean);
    // A list with no options can hold no answer: a closed menu left in the page, or one not loaded yet.
    if (!label || !options.length || menuOf(el)) continue;
    const secret = SENSITIVE.test(label + ' ' + (el.id || '')) || SENSITIVE_LABEL.test(label);
    const held = listboxValue(el);
    const chosen = secret ? '' : held;
    field = { selector: pathOf(el), label, name: '', id: el.id || '', type: 'listbox', widget: true, required: el.getAttribute('aria-required') === 'true' || /\\*\\s*$/.test(label) || markedRequired(el, [el], labelNodes(el)), value: '', text: chosen };
    putOptions(field, secret ? [] : options);
    putValue(field, chosen, false, null);
    if (field.kind === 'url') field.text = '';
    if (secret) { field.secret = true; field.present = Boolean(held); }
  } else if (role === 'radio' || el.hasAttribute('aria-pressed')) {
    // One entry per group: the ARIA radiogroup, or the parent holding the pressed-state buttons.
    const group = (role === 'radio' && el.closest('[role=radiogroup]')) || el.parentElement || el;
    const members = [...group.querySelectorAll(role === 'radio' ? '[role=radio]' : '[aria-pressed]')].filter((m) => widgetOk(m) && !editorButton(m));
    for (const m of members) widgetsDone.add(m);
    const on = members.find(isOn);
    // Its first member's selector and id whatever is pressed, as a native radio group's; named by the question in its own
    // block (membersHead), else as before.
    const pick = on || members[0] || el;
    const first = members[0] || el;
    const own = members.length ? members : [el];
    const named = group.getAttribute('role') === 'radiogroup' ? labelledBy(group) || squash(group.getAttribute('aria-label')) : '';
    const before = named || groupLabel(pick) || labelOf(pick);
    const label = (!named && groupHead(pick, own)) || before;
    field = { selector: pathOf(first), label, name: '', id: first.id || '', type: 'radio', widget: true,
      required: group.getAttribute('aria-required') === 'true' || members.some((m) => m.getAttribute('aria-required') === 'true') || /\\*\\s*$/.test(label) || markedRequired(first, own, [...labelNodes(group, own), ...labelNodes(first, own)]),
      value: '', text: on ? textOf(on) : '', checked: Boolean(on), ...(before !== label ? { optionLabel: before } : {}) };
    putOptions(field, members.map(textOf).filter(Boolean));
    putValue(field, on ? textOf(on) : '', false, null);
  } else if (role === 'checkbox' || role === 'switch') {
    widgetsDone.add(el);
    const label = labelOf(el) || textOf(el);
    field = { selector: pathOf(el), label, name: '', id: el.id || '', type: 'checkbox', widget: true, required: el.getAttribute('aria-required') === 'true' || /\\*\\s*$/.test(label) || markedRequired(el, [el], labelNodes(el)), value: '', text: '', checked: isOn(el) };
    putValue(field, isOn(el) ? 'on' : '', false, null);
  } else {
    widgetsDone.add(el);
    const shown = textOf(el);
    const chosen = PROMPT_TEXT.test(shown) ? '' : shown;
    const label = labelledBy(el) || groupLabel(el) || labelOf(el);
    field = { selector: pathOf(el), label, name: '', id: el.id || '', type: 'select', widget: true, required: el.getAttribute('aria-required') === 'true' || /\\*\\s*$/.test(label) || /\\brequired\\b/i.test(el.getAttribute('aria-label') || '') || markedRequired(el, [el], labelNodes(el)), value: '', text: chosen };
    putValue(field, chosen, false, null);
    if (field.kind === 'url') field.text = '';
    const options = openOptions(el);
    if (options.length) putOptions(field, options);
  }
  const auto = automationOf(el);
  if (auto) field.automation = auto;
  fields.push(placed(field, at));
}
// A file slot whose input the page replaced after the upload: a chip with the file name and a "Remove file" button, and
// no file input in the chip. It is read as a file field holding that name, labelled by its slot's label, unless a file
// field already read shows the name (a chip beside its own input). A slot with neither reads nothing.
for (const btn of [...scope.querySelectorAll('button, [role=button]')]) {
  if (fields.length >= MAX_FIELDS) break;
  const says = squash(btn.getAttribute('aria-label')) || textOf(btn);
  if (!visible(btn) || !(REMOVE_FILE.test(says) || BARE_REMOVE.test(says))) continue;
  const chip = chipOf(btn);
  const names = chip ? fileNamesIn(textOf(chip)) : [];
  if (!names.length || fields.some((f) => f.type === 'file' && (f.files || []).some((n) => names.includes(n)))) continue;
  // A bare "Remove" counts only in a chip that shows nothing but the file name (an education entry naming a thesis is none).
  if (!REMOVE_FILE.test(says) && squash(textOf(chip).replace(textOf(btn), '')) !== names[0]) continue;
  const slot = blockOf(btn, [btn]) || chip;
  const head = [...slot.querySelectorAll(LABELISH)].find((n) => !chip.contains(n) && textOf(n));
  const label = head ? textOf(head) : groupLabel(chip);
  fields.push(placed({ selector: pathOf(chip), label, name: '', id: '', type: 'file', required: /\\*\\s*$/.test(label) || markedRequired(btn, [btn], head ? [head] : []),
    value: '', text: '', files: names, chip: true, slot: squash((head && head.id) || slot.id || '').slice(0, 200) }, at));
  for (const n of names) credits.push({ field: fields[fields.length - 1], holder: holderOf(chip, n), slots: 1 });
}
}
// A file name shown on the page (one chip, or one shown-file text) is credited to one slot at most. A name credited to
// two or more slots (two fields claim the same text, or one field found it in an area holding two slots' titles) is
// credited to none, since the read cannot tell the owner: every slot that claims it reads no file and carries
// fileAmbiguous, which apply-gate record treats as required.
for (const c of credits) {
  const claims = credits.filter((o) => o.holder === c.holder);
  if (new Set(claims.map((o) => o.field)).size < 2 && c.slots < 2) continue;
  for (const o of claims) {
    o.field.files = [];
    o.field.fileAmbiguous = true;
    delete o.field.fromText;
  }
}
const mainScope = roots[0].root;
// The page address as code reads it: the host and the path segments, a link-like segment read as [link]; never the
// query (page-capture.mjs QUERY_FREE).
const pathParts = location.pathname.split('/').filter(Boolean).slice(0, 50).map(squash);
return { host: location.hostname, pathParts, submitText: submitBtn ? btnText(submitBtn) : '', form: mainScope === document ? null : pathOf(mainScope), submit: submitBtn ? pathOf(submitBtn) : null, fields, ...(modals.length && fields.every((f) => f.parked !== undefined) ? { bareStep: true } : {}), ...(unreadFrames.length ? { unreadFrames } : {}), ...(skippedFrames.length ? { skippedFrames } : {}) };
})()`;

export const PAGE_READ_FORM_SCRIPT = pageReadFormScript([]);

const str = (v, max = MAX_TEXT) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
// A field's iframe index path and shadow host selectors, kept only when well formed; null when absent.
const framePath = (v) => (Array.isArray(v) && v.length && v.length <= 3 && v.every((i) => Number.isInteger(i) && i >= 0) ? v : null);
const shadowPath = (v) => (Array.isArray(v) && v.length && v.length <= 5 && v.every((x) => typeof x === 'string' && x.trim()) ? v.map((x) => str(x)) : null);

/**
 * openRequiredGroups(fields, ticked) -> [{ label, options, boxes: [{ label, selector }] }]: each required checkbox group
 * (fields carrying groupRequired, as the read gives them) none of whose boxes ticked(field) holds. A group is told by its
 * name, place and question together, since two groups may ask the same words; a box seen again starts the group anew, so
 * the same group on two pages of a form counts for each. A group with no question is named by its boxes. ticked defaults
 * to the box being checked on the page.
 */
export function openRequiredGroups(fields, ticked = (f) => f.checked === true) {
  const latest = new Map();
  const groups = [];
  for (const f of Array.isArray(fields) ? fields : []) {
    if (typeof f?.groupRequired !== 'boolean') continue;
    const id = JSON.stringify([f.name ?? '', f.frame ?? null, f.shadow ?? null, f.step ?? null, str(f.group).toLowerCase()]);
    let g = latest.get(id);
    if (!g || g.boxes.some((b) => b.selector === f.selector)) {
      g = { question: str(f.group), boxes: [], required: false, ticked: false };
      latest.set(id, g);
      groups.push(g);
    }
    g.boxes.push({ label: str(f.label), selector: f.selector ?? null });
    g.required = g.required || f.groupRequired;
    g.ticked = g.ticked || Boolean(ticked(f));
  }
  return groups.filter((g) => g.required && !g.ticked).map(({ question, boxes }) => {
    const options = boxes.map((b) => b.label || b.selector).filter(Boolean);
    return { label: question || str(`one or more of: ${options.join(', ')}`), options, boxes };
  });
}

const LINK_PART = '[link]';
const partsOf = (v) => (Array.isArray(v) && v.length <= 50 && v.every((x) => typeof x === 'string') ? v.map((x) => x.trim()) : null);
const decoded = (p) => {
  try {
    return decodeURIComponent(p).toLowerCase();
  } catch {
    return String(p).toLowerCase();
  }
};

/**
 * readAddress(doc) -> { url } or { url: '', problem }: the address of a page read. The read script returns the page's
 * host and pathParts itself (code-captured, never typed); a read without them (an older read) keeps the url the
 * session added, as before. With them: a typed url (the tab address from the tab list, which is not javascript_tool
 * output) is kept, query included, only when its host and path segments equal the read's own, so a url copied from the
 * wrong tab is a problem, never the address the gate checks. The query the gate compares (pageKey, and the gh_jid or
 * reqNo job ids otherPostingForm looks for) comes only from that typed url; the read sends none (QUERY_FREE in
 * page-capture.mjs). With no typed url the address is built from the parts, https host and path with no query (a query
 * field in an older read is not used); apply-gate record and session-fill import-read refuse such a read before they
 * call this, so a built address never stands in for the tab address.
 */
export function readAddress(doc) {
  const typed = str(doc?.url, 2000);
  const host = str(doc?.host, 253).toLowerCase();
  const parts = partsOf(doc?.pathParts);
  if (!host || !parts || !/^[a-z0-9.-]+$/.test(host)) return { url: typed };
  const own = `${host}/${parts.join('/')}`;
  if (!typed) {
    if (parts.includes(LINK_PART)) return { url: '', problem: `the page path of ${host} holds a link-like part the read cannot return; add the tab address as url` };
    return { url: `https://${host}/${parts.join('/')}` };
  }
  let t;
  try {
    t = new URL(typed);
  } catch {
    return { url: '', problem: `the url added to the read (${typed.slice(0, 200)}) is not an address; leave it out, the read names its page itself` };
  }
  const typedParts = t.pathname.split('/').filter(Boolean);
  const same = t.hostname.toLowerCase() === host && typedParts.length === parts.length && parts.every((p, i) => p === LINK_PART || decoded(p) === decoded(typedParts[i]));
  if (!same) return { url: '', problem: `the url added to the read (${t.hostname}${t.pathname}) is not the page the read script ran on (${own}); read again and leave the url out, or take it from that tab` };
  return { url: typed };
}

/**
 * formReadFromPage(doc) -> { read: { url, form, submit, submitText?, fields }, problems: [] } or { problems } when doc is
 * not a page read (no fields list, or no field with a selector). The read is for planning: each field keeps its
 * selector, label, name, id, type, required, options (with optionsCut and optionCount), checkbox group and maxlength, and drops what the page currently holds (value,
 * text, checked, files), so a plan never takes an answer from the page. A field with no selector is left out and named
 * in problems, and a parked upload (parked) is left out: it is no question of the form. A dialog step that asks nothing
 * (bareStep) gives a read with no fields. Strings are trimmed and capped; the doc is page data and nothing in it is evaluated. url is readAddress's;
 * a url added to the read that names another page than the read's own host and path gives { problems } and no read.
 */
// The label a plan takes for a read field. A choice group is named by its question; when the label an option gave it
// before (optionLabel) says the question is protected, a legal attestation or a trap and the question does not, both are
// kept, so naming a group by its question never lets a question be planned that was asked of the student before.
const asksStudent = (t) => isProtectedQuestion(t) || attestsFact(t) || TRAP_Q.test(norm(t));
const keptLabel = (f) => {
  const label = str(f.label);
  const before = str(f.optionLabel);
  return before && asksStudent(before) && !asksStudent(label) ? str(`${label} (${before})`) : label;
};

export function formReadFromPage(doc) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc) || !Array.isArray(doc.fields)) return { problems: ['not a page read: no fields list'] };
  const address = readAddress(doc);
  if (address.problem) return { problems: [address.problem] };
  const problems = [];
  const fields = [];
  for (const f of doc.fields.slice(0, MAX_FIELDS)) {
    if (typeof f?.parked === 'string') continue;
    const selector = str(f?.selector);
    if (!selector) {
      problems.push(`left out a field with no selector${str(f?.label) ? ` ("${str(f.label, 80)}")` : ''}`);
      continue;
    }
    const options = Array.isArray(f.options) ? f.options.map((o) => str(o, 200)).filter(Boolean).slice(0, MAX_OPTIONS) : [];
    const frame = framePath(f.frame);
    const shadow = shadowPath(f.shadow);
    fields.push({ selector, label: keptLabel(f), name: str(f.name, 200), id: str(f.id, 200), type: str(f.type, 40).toLowerCase() || 'text', required: f.required === true,
      ...(options.length ? { options } : {}), ...(Number(f.maxlength) > 0 ? { maxlength: Number(f.maxlength) } : {}), ...(frame ? { frame } : {}), ...(shadow ? { shadow } : {}),
      ...(f.widget === true ? { widget: true } : {}), ...(str(f.automation, 200) ? { automation: str(f.automation, 200) } : {}),
      ...(typeof f.groupRequired === 'boolean' ? { group: str(f.group), groupRequired: f.groupRequired } : {}),
      ...(f.optionsCut === true && Number.isInteger(f.optionCount) && f.optionCount > options.length ? { optionsCut: true, optionCount: f.optionCount } : {}) });
  }
  if (!fields.length && (doc.bareStep !== true || problems.length)) return { problems: [...problems, 'not a page read: no field with a selector'] };
  const submit = str(doc.submit) || null;
  const submitText = str(doc.submitText, 200);
  const unread = Array.isArray(doc.unreadFrames) ? doc.unreadFrames.slice(0, 50).map((u) => ({ host: str(u?.host, 200), frame: framePath(u?.frame) ?? [] })) : [];
  const skipped = Array.isArray(doc.skippedFrames) ? doc.skippedFrames.slice(0, 50).map((u) => ({ host: str(u?.host, 200), frame: framePath(u?.frame) ?? [], why: str(u?.why, 40) })) : [];
  return { read: { url: address.url, form: str(doc.form) || null, submit: submit && submitText ? submit : null, ...(submit && submitText ? { submitText } : {}), fields, ...(unread.length ? { unreadFrames: unread } : {}), ...(skipped.length ? { skippedFrames: skipped } : {}) }, problems };
}

// The plan field kinds the fill script may fill; anything else (file, combobox, an unknown kind) is skipped up front.
export const FILL_KINDS = Object.freeze(['text', 'textarea', 'email', 'tel', 'url', 'number', 'date', 'select', 'radio', 'checkbox', 'combobox', 'listbox']);
const PICKER_KINDS = new Set(['combobox', 'listbox']);
export const PICKER_WAIT_MS = 2000;

/**
 * pageFillScript(fields) -> the source of the in-page fill for plan fields [{ label, selector, kind, value, key?, yesNo? }].
 * Fields with no selector, no value or a kind outside FILL_KINDS are listed as skipped by the script without touching the
 * page. A field of an authorization key (YES_NO_KEYS) whose value is a plain Yes or No, or whose yesNo the caller read
 * from the saved answer, also takes the one option whose first word is that yes or no when no option equals the value;
 * with no such option, or several, it is skipped.
 */
// A form reader's DOM type (select-one) and a plan kind (select) name the same field kind; an empty kind is text.
const kindName = (k) => {
  const kind = str(k, 40).toLowerCase() || 'text';
  return kind.startsWith('select') ? 'select' : kind;
};

// The picker code, put into the fill script only for a plan with a picker.
const PICKER_HELPERS = String.raw`const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// The one option element a picker may click: a role=option whose text equals the plan value, never a button, link or
// submit control.
const optionIn = (box, want) => (box ? [...box.querySelectorAll('[role=option]')].find((o) => squash(o.textContent) === want && !o.matches('button, a, input, [type=submit]')) : null);
// For an authorization yes or no: the one option whose first word is that yes or no, or null when none or several are.
const yesNoIn = (box, yn) => { if (!box || !yn) return null; const hits = [...box.querySelectorAll('[role=option]')].filter((o) => firstWord(o.textContent) === yn && !o.matches('button, a, input, [type=submit]')); return hits.length === 1 ? hits[0] : null; };
// What a combobox shows as its answer after a pick: react-select's single-value (or multi-value) text near it, with
// shell true when that widget's value container is there (its input is cleared after a pick, so its typed text is no
// answer); shell false and text null for an input that keeps the pick in its own value.
const chosenNear = (el) => {
  let node = el.parentElement;
  for (let i = 0; node && i < 6; i += 1, node = node.parentElement) {
    if ([...node.querySelectorAll('[role=combobox]')].some((c) => c !== el)) break;
    const single = node.querySelector('[class*="single-value"], [class*="singleValue"]');
    if (single) return { shell: true, text: squash(single.textContent) };
    const multi = [...node.querySelectorAll('[class*="multi-value__label"]')].map((m) => squash(m.textContent));
    if (multi.length) return { shell: true, text: multi.join(', ') };
    if (node.querySelector('[class*="value-container"], [class*="ValueContainer"]')) return { shell: true, text: '' };
  }
  return { shell: false, text: null };
};
// Whether a standalone listbox took a click, as the read tells it: the option says aria-selected, or the input the list
// names with data-input holds the option's text.
const listTaken = (box, opt) => {
  if (opt.getAttribute('aria-selected') === 'true') return true;
  const linked = box.getAttribute('data-input') ? byId(box, box.getAttribute('data-input')) : null;
  return Boolean(linked) && squash(linked.value) === squash(opt.textContent);
};
// Whether a clicked option took: the option says aria-selected, or the widget's chosen-value node shows it, or (an input
// with no such node) the input holds the option's text.
const taken = (el, opt) => {
  const want = squash(opt.textContent);
  if (opt.getAttribute('aria-selected') === 'true') return true;
  const near = chosenNear(el);
  if (near.shell) return near.text === want || near.text.split(', ').includes(want);
  return (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') && squash(el.value) === want;
};
// A combobox gets the plan value typed, then its listbox (aria-controls or aria-owns, read again each try; else the one
// listbox shown since the fill began) is watched for WAIT_MS; a listbox is searched as it is. A react-select menu does
// not open on an input event: while no option is shown, the combobox is focused and sent a mousedown (its control
// listens for it), then an ArrowDown keydown, the two ways such a widget opens; neither is ever sent to anything but
// the combobox itself. Only an option equal to the plan value (or the one yes or no option) is clicked, and the pick
// counts only when it reads back within WAIT_MS (taken; a standalone listbox by listTaken). No equal option, or a pick
// that does not take: undo puts the typed value back and closes the menu, and nothing else is clicked. Returns 'ok',
// 'no-match', 'not-taken' or 'changed' (the widget chose another option when closed).
const OPEN_EVERY_MS = 200;
const pick = async (el, kind, value, yn) => {
  const want = squash(value);
  const isInput = el.tagName === 'INPUT' || el.tagName === 'TEXTAREA';
  const before = isInput ? el.value : null;
  const chosenAtStart = chosenNear(el).text;
  const root = rootOf(el);
  const shownAtStart = new Set(shownBoxes(root));
  const combo = kind === 'combobox' && el.getAttribute('role') !== 'listbox';
  const put = (v) => { setter(el.tagName === 'INPUT' ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype, 'value').call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); };
  if (combo && isInput) put(value);
  const boxOf = () => {
    if (!combo) return el;
    const id = el.getAttribute('aria-controls') || el.getAttribute('aria-owns');
    const named = id ? byId(el, id) : null;
    if (named) return named;
    const fresh = shownBoxes(root).filter((b) => !shownAtStart.has(b));
    return fresh.length === 1 ? fresh[0] : null;
  };
  let opened = 0;
  let focused = false;
  const openers = combo ? [
    () => { if (typeof el.focus === 'function') { el.focus(); focused = true; } el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 })); },
    () => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40, bubbles: true, cancelable: true })),
  ] : [];
  // A pick that ends without a chosen option leaves nothing behind: the typed value is put back first (its input event
  // can reopen a menu), then the combobox is blurred, only when the fill focused it, which closes its menu. No Escape
  // is sent, so nothing reaches a page or modal Escape handler (an Easy Apply dialog shares this fill). A widget can
  // choose an option on blur (select-on-blur), so the answer is read again: a change to the plan's own value is the
  // answer, landed late; any other change is 'changed', reported for the session, never passed as no match.
  const undo = async (result) => {
    if (isInput && combo && el.value !== before) put(before);
    if (combo && focused && typeof el.blur === 'function') { el.blur(); await sleep(100); }
    const now = chosenNear(el).text;
    const changed = now !== chosenAtStart || (isInput && combo && el.value !== before);
    if (changed && (now === want || (now === null && isInput && squash(el.value) === want))) return 'ok';
    return changed ? 'changed' : result;
  };
  for (let waited = 0; ; waited += 100) {
    const box = boxOf();
    const opt = optionIn(box, want) || yesNoIn(box, yn);
    if (opt) {
      opt.click();
      // The pick is read back the way the read reads it, for up to WAIT_MS and no longer than it takes to show.
      const ok = () => (combo ? taken(el, opt) : listTaken(el, opt));
      for (let w = 0; !ok() && w < WAIT_MS; w += 100) await sleep(100);
      if (ok()) return 'ok';
      return combo ? undo('not-taken') : 'not-taken';
    }
    if (waited >= WAIT_MS) break;
    const listed = Boolean(box) && Boolean(box.querySelector('[role=option]'));
    if (!listed && opened < openers.length && waited >= OPEN_EVERY_MS * (opened + 1)) { openers[opened](); opened += 1; }
    await sleep(100);
  }
  return undo('no-match');
};
// A button that opens a listbox (a Workday dropdown): one click on the button, then within WAIT_MS the listbox it names
// (aria-controls or aria-owns), else the one shown listbox that was not shown before the click, is searched for the
// role=option equal to the plan value, the same rule as a combobox. That option is the only other click. No equal option:
// Escape closes the list and nothing else is clicked. The choice counts only when the button then shows the plan value.
const shownBoxes = (root) => [...root.querySelectorAll('[role=listbox]')].filter((b) => b.getClientRects().length > 0);
const pressEscape = (el) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
const pickButton = async (el, value, yn) => {
  const want = squash(value);
  if (squash(el.textContent) === want) return true;
  const root = rootOf(el);
  const before = new Set(shownBoxes(root));
  el.click();
  const boxOf = () => {
    const id = el.getAttribute('aria-controls') || el.getAttribute('aria-owns');
    const named = id ? byId(el, id) : null;
    if (named) return named;
    const fresh = shownBoxes(root).filter((b) => !before.has(b));
    return fresh.length === 1 ? fresh[0] : null;
  };
  let opt = null;
  for (let waited = 0; ; waited += 100) {
    opt = optionIn(boxOf(), want) || yesNoIn(boxOf(), yn);
    if (opt || waited >= WAIT_MS) break;
    await sleep(100);
  }
  if (!opt) { pressEscape(el); return false; }
  opt.click();
  for (let waited = 0; squash(el.textContent) !== want && waited < WAIT_MS; waited += 100) await sleep(100);
  return squash(el.textContent) === want;
};
`;
// A Workday button dropdown the read listed as a select (widget: true), filled by pickButton; a button that would submit
// its form (no type="button") is left to the session.
const LISTBOX_BUTTON_BRANCH = String.raw`  if (el.tagName === 'BUTTON' && el.getAttribute('aria-haspopup') === 'listbox' && f.widget === true && (f.kind === 'select' || f.kind === 'listbox')) {
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') { skip('disabled or read-only'); continue; }
    if (String(el.getAttribute('type') || '').toLowerCase() !== 'button') { skip('widget: click it with the browser tool'); continue; }
    if (!(await pickButton(el, f.value, f.yesNo))) { skip('picker-no-match'); continue; }
    filled.push(f.label);
    continue;
  }
`;
const PICKER_BRANCH = String.raw`  if ((f.kind === 'combobox' || f.kind === 'listbox') && el.tagName !== 'SELECT') {
    if (el.disabled || el.getAttribute('aria-disabled') === 'true' || el.readOnly) { skip('disabled or read-only'); continue; }
    const got = await pick(el, f.kind, f.value, f.yesNo);
    if (got === 'no-match') { skip('picker-no-match'); continue; }
    if (got === 'changed') { skip('the widget chose an option when closed: clear it by hand'); continue; }
    if (got !== 'ok') { skip('the choice did not take the click: click it with the browser tool'); continue; }
    filled.push(f.label);
    continue;
  }
`;

// A picker fill waits for listboxes and its result can pass 1000 characters, and Claude in Chrome's javascript_tool
// neither awaits a Promise nor returns more than 1000 characters, so a picker plan's fill uses the same chunked transport
// as page-capture.mjs (copied here, since shared modules import only node: builtins; a test compares the two): the
// first run starts the fill and returns {"pending":true}, later runs return its { filled, skipped } in numbered parts,
// which the session saves one per line for session-fill fill-summary. The fill runs once per plan per page load: its
// nonce is the plan's hash, so the same printed script always finds the same fill, and a rerun at any time, after any
// address change, hands out the parts again from part 1 and never types or clicks again. A page cannot know the
// nonce in advance, since it hashes the plan's answers. A new fill of the same plan needs a reload of the page.
const PENDING = '{"pending":true}';
const DONE = '{"done":true}';
const PART_COST = 800;
const STATIC_NONCE = '0000000000000000';

const lit = (v) => JSON.stringify(v);
const slotOf = (nonce) => `__careerOpsRead_${nonce}`;
// The text of an expression giving the transport for nonce: the holder already on the page, or a new one defined once.
const holder = (nonce) => `(() => {
    const slot = ${lit(slotOf(nonce))};
    const own = Object.getOwnPropertyDescriptor(window, slot);
    if (own) return own.value;
    const runs = {};
    const where = () => String(location.href).replace(/\\?[^#]*/, '');
    const split = (s) => {
      const parts = [];
      let cur = '';
      let cost = 0;
      for (let i = 0; i < s.length; i++) {
        let ch = s[i];
        const code = s.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdbff && i + 1 < s.length) ch += s[++i];
        const c = code < 0x80 ? JSON.stringify(ch).length - 2 : 6 * ch.length;
        if (cost + c > ${PART_COST} && cur) {
          parts.push(cur);
          cur = '';
          cost = 0;
        }
        cur += ch;
        cost += c;
      }
      parts.push(cur);
      return parts;
    };
    const step = (key, start, once) => {
      let run = runs[key];
      if (run && !once && run.where !== where()) {
        if (!start) return ${lit(DONE)};
        run = null;
      }
      if (run && !once && start && run.state === 'sent' && run.href !== String(location.href)) run = null;
      if (!run) {
        if (!start) return ${lit(DONE)};
        const next = { state: 'running', c: Math.random().toString(36).slice(2, 10), where: where(), href: String(location.href), parts: null, sent: 0 };
        runs[key] = next;
        Promise.resolve().then(start).then((v) => (typeof v === 'string' ? v : JSON.stringify(v)), (err) => JSON.stringify({ error: String((err && err.message) || err) })).then((text) => {
          next.parts = split(String(text));
          next.state = 'ready';
        });
        return ${lit(PENDING)};
      }
      if (run.state === 'running') return ${lit(PENDING)};
      if (run.state === 'sent') {
        if (!once && !start) return ${lit(DONE)};
        run.sent = 0;
        run.state = 'ready';
      }
      const k = run.sent;
      run.sent += 1;
      if (run.sent >= run.parts.length) run.state = 'sent';
      return JSON.stringify({ r: ${lit(nonce)}, c: run.c, part: k + 1, of: run.parts.length, d: run.parts[k] });
    };
    const made = Object.freeze({ step });
    Object.defineProperty(window, slot, { value: made });
    return made;
  })()`;
// The full script: finds or defines the transport and runs one step of key with the work. body is the text of an async
// function that returns a string or a JSON-able value; once marks a fill, which never runs twice in a page load.
export const chunkedScript = (key, body, { nonce = STATIC_NONCE, once = false } = {}) => `(() => {
  const transport = ${holder(nonce)};
  return transport.step(${lit(key)}, async () => {
${body}
  }${once ? ', true' : ''});
})()`;
export function pageFillScript(fields) {
  const plan = (Array.isArray(fields) ? fields : []).slice(0, MAX_FIELDS).map((f) => {
    const frame = framePath(f?.frame);
    const shadow = shadowPath(f?.shadow);
    return {
      label: str(f?.label) || str(f?.selector), selector: str(f?.selector), kind: kindName(f?.kind ?? f?.type),
      value: typeof f?.value === 'string' || typeof f?.value === 'number' || typeof f?.value === 'boolean' ? String(f.value) : '',
      ...(frame ? { frame } : {}), ...(shadow ? { shadow } : {}), ...(f?.widget === true ? { widget: true } : {}),
      ...(YES_NO_KEYS.includes(f?.key) && (plainYesNo(f.value) || plainYesNo(f.yesNo)) ? { yesNo: plainYesNo(f.value) || plainYesNo(f.yesNo) } : {}),
    };
  });
  // A plan with a picker waits for its listbox, so its fill is chunked (chunkedScript); any other plan stays sync.
  const pickers = plan.some((f) => PICKER_KINDS.has(f.kind) || (f.kind === 'select' && f.widget));
  const body = `const PLAN = ${JSON.stringify(plan)};
const WAIT_MS = ${PICKER_WAIT_MS};
const KINDS = ${JSON.stringify(FILL_KINDS)};
const squash = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim().toLowerCase();
const firstWord = (s) => String(s == null ? '' : s).toLowerCase().replace(/[^\\p{L}\\p{N}\\s]/gu, ' ').trim().split(/\\s+/)[0] || '';
const YES = /^(yes|y|true|checked|on|accept|accepted|agree|i agree|1)$/;
const NO = /^(no|n|false|unchecked|off|decline|0)$/;
const setter = (proto, prop) => Object.getOwnPropertyDescriptor(proto, prop).set;
const fire = (el) => { el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
// The one click the fill makes: on a checkbox or radio input element, never on a button, link, label or submit control.
const clickInput = (el) => { if (el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) el.click(); };
const rootOf = (el) => (el.getRootNode ? el.getRootNode() : document);
// The root a plan field lives in: the top document, then its iframe documents by index, then its shadow roots by host.
const rootFor = (f) => {
  let root = document;
  for (const i of f.frame || []) { const fr = root.querySelectorAll('iframe')[i]; root = fr ? fr.contentDocument : null; if (!root) return null; }
  for (const sel of f.shadow || []) { const h = root.querySelector(sel); root = h ? h.shadowRoot : null; if (!root) return null; }
  return root;
};
const byId = (el, id) => { const r = rootOf(el); return r.getElementById ? r.getElementById(id) : r.querySelector('#' + id); };
${OPTION_NAME_SOURCE}
const labelOf = (el) => squash(optionName(el, (n) => squash(n.innerText || n.textContent)));
${pickers ? PICKER_HELPERS : ''}const filled = [];
const skipped = [];
for (const f of PLAN) {
  const skip = (reason) => skipped.push({ label: f.label, reason });
  if (!f.selector) { skip('no selector'); continue; }
  if (!f.value) { skip('no value in the plan'); continue; }
  if (!KINDS.includes(f.kind)) { skip(f.kind === 'file' ? 'file input: attach it with file_upload' : 'kind ' + f.kind + ' is not filled by code'); continue; }
  const root = rootFor(f);
  if (!root) { skip('not found on the page'); continue; }
  let el = null;
  try { el = root.querySelector(f.selector); } catch (e) { skip('selector does not parse'); continue; }
  if (!el) { skip('not found on the page'); continue; }
  const type = String(el.getAttribute('type') || '').toLowerCase();
  if (f.kind === 'radio' && el.tagName === 'BUTTON' && el.hasAttribute('aria-pressed')) {
    // An Ashby-style yes/no group of pressed-state buttons: one click on the button whose text equals the plan value,
    // never a submit control, kept only when it then shows pressed.
    const members = [...(el.parentElement || el).querySelectorAll('button[aria-pressed]')];
    const pressed = (m) => m.getAttribute('aria-pressed') === 'true';
    const want = squash(f.value);
    const choice = members.find((m) => squash(m.textContent) === want);
    if (!choice) { skip('no choice matches the plan value'); continue; }
    if (choice.disabled || choice.getAttribute('aria-disabled') === 'true') { skip('disabled or read-only'); continue; }
    if (!pressed(choice)) {
      // A button with no type="button" submits its form when clicked, so it is left to the session.
      if (String(choice.getAttribute('type') || '').toLowerCase() !== 'button') { skip('widget: click it with the browser tool'); continue; }
      choice.click();
    }
    if (!pressed(choice)) { skip('the choice did not take the click: click it with the browser tool'); continue; }
    filled.push(f.label);
    continue;
  }
${pickers ? LISTBOX_BUTTON_BRANCH : ''}  if (!['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName) && (/^(radio|checkbox|switch)$/.test(el.getAttribute('role') || '') || el.hasAttribute('aria-pressed') || (el.tagName === 'BUTTON' && el.getAttribute('aria-haspopup') === 'listbox'))) { skip('widget: click it with the browser tool'); continue; }
${pickers ? PICKER_BRANCH : ''}  if (el.getAttribute('role') === 'combobox') { skip('custom picker: click, type and click the option'); continue; }
  if (type === 'file') { skip('file input: attach it with file_upload'); continue; }
  if (type === 'password') { skip('password box: the user fills it'); continue; }
  if (el.disabled || el.readOnly) { skip('disabled or read-only'); continue; }
  if (el.tagName === 'SELECT') {
    const want = squash(f.value);
    const yesNo = f.yesNo ? [...el.options].filter((o) => o.value !== '' && firstWord(o.textContent) === f.yesNo) : [];
    const opt = [...el.options].find((o) => o.value !== '' && squash(o.textContent) === want) || [...el.options].find((o) => o.value !== '' && squash(o.value) === want) || (yesNo.length === 1 ? yesNo[0] : null);
    if (!opt) { skip('no option matches the plan value'); continue; }
    setter(HTMLSelectElement.prototype, 'value').call(el, opt.value);
    fire(el);
  } else if (type === 'radio') {
    const group = el.name ? [...root.querySelectorAll('input[type=radio]')].filter((r) => r.name === el.name && r.form === el.form) : [el];
    const want = squash(f.value);
    const yesNo = f.yesNo ? group.filter((r) => firstWord(labelOf(r) || r.value) === f.yesNo) : [];
    const pick = group.find((r) => squash(r.value) === want) || group.find((r) => labelOf(r) === want) || (yesNo.length === 1 ? yesNo[0] : null);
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
return { filled, skipped };`;
  return pickers ? chunkedScript('fill', body, { nonce: createHash('sha256').update(JSON.stringify(plan)).digest('hex').slice(0, 16), once: true }) : `(() => {
${body}
})()`;
}
