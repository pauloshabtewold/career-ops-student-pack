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
// parked, that tag; formReadFromPage leaves it out, since it is no question. Every answerable field is listed, empty ones included; a radio group is one entry (the
// checked radio, else the first). A radio or pressed-state
// group (choiceName) takes a name only from a candidate that passes one ownership rule: the text of a label wrapping its
// options, its fieldset's own legend, its radiogroup's or group's ARIA name, the label membersHead finds in its own block,
// or the line just before its fieldset or group, each taken only when the smallest element holding that candidate and
// the group's members holds no other field (an element otherField lists, in any state) and no other shown text but the
// options' own text and descriptions (a run of 12 words or more that ends in "." with no "?", no "*" and no request
// word: a VEVRAA definition, CC-305 text, an EEO statement). When an option states something beyond its yes, no, agree
// or disagree word ("Yes, I will require sponsorship"), the line before the fieldset or group and a label outside it
// never name the group. An option's own text is the text of a label holding that one member and nothing else (no other
// member or field, no text beyond the option's), or the text beside a member inside a label that wraps several; a label
// holding two or more members, or a member and a question, is a shared label: its other text is shown text, and a
// candidate outside it never passes. A candidate that is, or sits in, a shared label passes only when that label's own
// text is the candidate's and its question block (the largest element around it with no other field) shows nothing
// else; a legend or group name over a wrapping label that names another question leaves the group asked. A text that
// asks ("?") without being shown (a hidden element, an icon's aria-label) in a candidate's box vetoes every candidate.
// Option text is strict (optionsStrict): every member's option text must be one text run (no <br>, block element or
// second element with text splitting it), hold no "?" and not end in "*", come from the same kind of source on the
// same side for every member (all wrapping labels, all label[for], all ARIA names, all text beside); a member whose
// value is yes, no, true, false, y or n must show that word first (alone or followed by punctuation), and when one
// option is a bare "Yes" or "No" every option starting with yes or no must too, or go on in lower case ("No
// preference"); other values (ids, numbers, words) are not checked. A label[for] that disagrees with its member's ARIA
// name (or, beside a wrapping label, its value) is no option text. A name whose protected families (work eligibility,
// veteran, disability, gender, race or ethnicity, national origin, religion, sexual orientation, age, criminal history)
// disagree with the group's own texts (its options, the labels naming its members, its legend and aria-labelledby
// elements, the text around its members but descriptions; never an aria-describedby element) is another question's
// (familyClash; a self-identification name such as "How do you identify?" agrees with options of one family).
// Otherwise, or with no candidate, the group
// is "(radio group NAME, question not read)" with questionRead: false, which no answer is saved under or filled from,
// so it is asked; it is required, whichever candidate passes, when its own plain-text question, a label wrapping its
// options, a label whose for names a member, a member's or the group's aria-labelledby element, the group's aria-label
// or its fieldset's own legend ends in "*", when the group element says aria-required, or when a candidate or another
// text in a candidate's box with no other field ends in "*" (a class or marker mark outside its block is not read); it
// holds the checked radio's answer, with the group's choices as options; each box of a checkbox group (boxes sharing a name)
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
// switch as a checkbox with its aria-checked state, and a button that opens a listbox (a Workday dropdown) as a select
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
// file inputs, password boxes and disabled or read-only fields alone. A radio group or pressed-state group is filled
// only while it still shows the plan's question and no other (askedHere): the largest element around its members that
// holds no other field, with the elements its nodes name by aria-labelledby, holds a text piece equal to the plan's
// whole question (links read as [link], a required mark before or after aside; a question longer than the plan keeps
// is compared by questionDigest), no other text there that ends in "?" is another field's question (a label, legend or
// question-classed element, a yes or no question put to the applicant, a text tied to a control outside the group,
// another plan question, or a text naming a protected family the plan question does not; a help line such as "Why do we
// ask?" is none), and no question of another choice group or protected field of the plan shows there as whole words;
// or, for a group whose question the read did not find, its own name matches; else it is skipped for the session, so a
// page that renumbered its groups after the read gives no group another one's answer.
// A plan field of kind combobox or listbox is a picker: a combobox input gets the plan value typed through the native value setter plus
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
const PROTECTED_Q = /\b(gender|sex|sexual|sexuality|transgender|lgbt\w*|queer|race|racial|ethnic\w*|hispanic|latin[oax]|disabilit\w*|disabled|veteran|military status|accommodat\w*|health|medical|pronouns?|age|religion|religious|faith|national origin|nationality|ancestry|caste|citizenship status|date of birth|birth date|dob|itar|ear|export control\w*|deemed export\w*|u s person|us person)\b/;
const isProtectedQuestion = (label) => PROTECTED_Q.test(norm(label));
// ---- End of the copied block.

// ---- Copied verbatim from answer-rules.mjs (exports dropped, only the helpers this file uses): the read script carries
// the protected-family guard (choiceName) as the plan side does (questionNotRead); change them in answer-rules.mjs first,
// then copy them here unchanged; tests/shared/copied-blocks.test.mjs compares every copied declaration with its source.
// The protected families a question or an option can name, as [family, words]: words is a regular expression source
// matched as whole words on norm's text (lower case, punctuation as spaces, so "Non-binary" reads "non binary" and
// "CC-305" reads "cc 305"), plurals included. A choice group whose own text names a family its name does not is named
// by another question whatever the page's layout (familyClash). Every protected word of PROTECTED_Q and of
// lib/ats-fields.mjs's EEO_PATTERNS names a family here (tests/shared/copied-blocks.test.mjs checks it), so a question
// those lists treat as protected names its family. "Native" alone is left out of race: it names a language level
// ("Native speaker") as often as a race, and every race option set names it as "Native American", "Native Hawaiian" or
// "Alaska Native". "Disabled veteran" and a "service-connected disability" are VEVRAA veteran classes, so they name
// veterans only. "Over 40" names age only beside "years", since "Over 40" is also an hours or headcount option. A third
// entry holds words that name the family in a question only (familiesOf's name side): "medical devices", "public
// health", "temporary accommodation", "able to work weekends", "under 18 months" and "faith-based" are plain options
// too, so in a group's own text they name nothing, while a question saying them still agrees with options of that
// family.
const PROTECTED_FAMILIES = Object.freeze([
  ['work eligibility', 'authori[sz]ed|authori[sz]ations?|sponsor(?:s|ed|ship|ships)?|visas?|citizens?|citizenships?|work permits?|right to work|(?:eligible|eligibility|permitted|allowed|entitled) to work|work eligibility|immigration|green cards?|permanent residen(?:t|ts|ce|cy)|h 1 ?b|export controls?|export controlled|export administration regulations|deemed exports?|itar|u s persons?|us persons?', 'able to work|ear'],
  ['veteran', 'veterans?|vevraa|military|armed forces|service members?|servicemembers?|service connected disabilit(?:y|ies)'],
  ['disability', '(?<!service connected )disabilit(?:y|ies)|disabled(?! veterans?\\b)|cc 305', 'accommodations?|health|medical'],
  ['gender', 'genders?|sex|males?|females?|non binary|nonbinary|transgender|trans experience|pronouns?'],
  ['race or ethnicity', 'races?|racial|ethnic|ethnicit(?:y|ies)|hispanic|latin[oax]|black|african americans?|asians?|whites?|native americans?|native hawaiians?|alaska natives?|american indians?|pacific islanders?|two or more races'],
  ['national origin', 'national origin|nationalit(?:y|ies)|ancestry|caste'],
  ['religion', 'religions?|religious', 'faith'],
  ['sexual orientation', 'sexual orientation|sexual|sexuality|queer|gay|lesbians?|bisexual|heterosexual|lgbt\\w*'],
  ['age', 'age|date of birth|birth date|dob|18 years|(?:over|at least) 18|18 (?:or|and) (?:older|over)|over 40 years|40 (?:or|and) (?:older|over)', 'under 18'],
  ['criminal history', 'convicted|convictions?|felon(?:y|ies|s)?|criminal'],
]);

// Phrases whose protected word names no protected question, matched on norm's text and removed before the family words
// are: a "Black Belt" or "White Belt" level, "military time", a military or veteran job fair (a referral source).
const NOT_PROTECTED = /\b(?:(?:black|white) belts?|military time|(?:military|veterans?)(?: (?:or|and) (?:military|veterans?))? (?:job|career|hiring) fairs?)\b/g;

// A self-identification question that names no family ("How do you identify?", "Which of the following best describes
// you?", "Voluntary self-identification") asks for whatever its own options name, so options naming one family agree
// with it. "Identification" alone is no such question ("Do you have valid identification?").
const SELF_ID = /\b(?:self[- ]?identif\w*|how do you identify|identify as|describes? (?:you|yourself))\b/;

// The family table as [family, compiled whole-word expression, the same with the name-only words], built once
// (familiesOf runs for every own text of every choice group).
const compiledFamilies = (table) => table.map(([family, w, name]) => [family, new RegExp(`\\b(?:${w})\\b`), new RegExp(`\\b(?:${name ? `${w}|${name}` : w})\\b`)]);
const FAMILY_PATTERNS = compiledFamilies(PROTECTED_FAMILIES);

// The protected families a text names (PROTECTED_FAMILIES, after NOT_PROTECTED's phrases are removed), in table order:
// as a question by default, with own true as a group's own text (the name-only words left out).
const familiesOf = (text, own = false) => {
  const words = norm(text).replace(NOT_PROTECTED, ' ');
  return FAMILY_PATTERNS.filter(([, re, asName]) => (own ? re : asName).test(words)).map(([family]) => family);
};

// Whether a choice group's name and its own texts (its options, the labels naming its members, its legend, the text
// around its members) disagree on the protected families they name: an own text names a family the name does not, or
// the name names one no own text does while an own text names another. Either way the name is another question's (a
// work authorization line above a group whose option says "Yes, protected veteran"), so the group is asked. Texts that
// name no family ("Yes", "No", "Decline to answer") never disagree. The name is read as a question and the own texts as
// own texts (familiesOf), so a name-only word widens what a name agrees with and never makes a group's text clash. A
// self-identification name (SELF_ID) that names no family disagrees only with own texts naming two families or more.
const familyClash = (name, texts) => {
  const named = familiesOf(name);
  const shown = [...new Set((Array.isArray(texts) ? texts : [texts]).flatMap((t) => familiesOf(t, true)))];
  if (!named.length && SELF_ID.test(norm(name))) return shown.length > 1;
  return shown.some((f) => !named.includes(f)) || (shown.length > 0 && named.some((f) => !shown.includes(f)));
};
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

// A link in page text, which the read shows as [link] (and the fill compares the same way).
const LINKS_RE = /\b(?:https?:\/\/|www\.)[^\s)\]>"']+|\b[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\/[^\s)\]>"']*/gi;
// A question as the fill compares it: links as [link] (as the read shows them), no required mark before or after it,
// lower case and no spaces (the read takes innerText and the fill may take textContent, which space nested elements
// apart differently). links is LINKS_RE, passed in so the page script carries this same function.
export const flatQuestion = (t, links) => String(t == null ? '' : t).replace(/\s+/g, ' ').trim().replace(links, '[link]').toLowerCase()
  .replace(/^[*\u2731]\s*/, '')
  .replace(/\s*[*\u2731]$/, '')
  .replace(/\s+/g, '');
// A 53-bit digest of a text (cyrb53) as hex: a choice group whose question is longer than the read keeps (MAX_TEXT)
// carries the digest of its whole flat question (questionDigest), so the fill compares the whole question, not its cut
// first part. The page script carries this same function.
export const textDigest = (text) => {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (const ch of String(text)) {
    const c = ch.codePointAt(0);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(16);
};

// The questionDigest of a choice group's question (the digest of its whole flat question), which formReadFromPage gives a
// group whose question is longer than the read keeps and apply-gate record compares.
export const questionDigestOf = (label) => textDigest(flatQuestion(label, LINKS_RE));

export const pageReadFormScript = (checks = []) => `(() => {
const CHECKS = ${JSON.stringify(linkChecks(checks))};
const MAX_FIELDS = ${MAX_FIELDS};
const MAX_OPTIONS = ${MAX_OPTIONS};
const LINKS = ${LINKS_RE};
const LINKISH = /^(?:https?:\\/\\/|www\\.)|^[\\w-]+(?:\\.[\\w-]+)*\\.[a-z]{2,}\\/|:\\/\\//i;
const squash = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim().replace(LINKS, '[link]');
const textOf = (n) => (n ? squash(n.innerText || n.textContent) : '');
const norm = ${norm};
const PROTECTED_FAMILIES = ${JSON.stringify(PROTECTED_FAMILIES)};
const NOT_PROTECTED = ${NOT_PROTECTED};
const SELF_ID = ${SELF_ID};
const compiledFamilies = ${compiledFamilies};
const FAMILY_PATTERNS = compiledFamilies(PROTECTED_FAMILIES);
const familiesOf = ${familiesOf};
const familyClash = ${familyClash};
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
// The shown labels whose for names el.
const forLabels = (el) => (el.id ? [...rootOf(el).querySelectorAll('label[for="' + esc(el.id) + '"]')].filter((n) => textOf(n)) : []);
const lettered = (t) => /[\\p{L}\\p{N}]/u.test(t);
const isText = (c) => typeof c === 'string' || c.nodeType === 3;
const SKIP_TAGS = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/;
const nodeText = (c) => (isText(c) ? squash(typeof c === 'string' ? c : c.textContent) : c.nodeType === 1 && !SKIP_TAGS.test(c.tagName) ? textOf(c) : '');
// The option text beside el inside label: the nodes on one side of el (side 'after' or 'before') up to the next member or
// field, as { parent, idx (their indexes in parent's child nodes), text }; null when they hold no letter or digit. el is
// first lifted to the highest element under label that holds it and no other field (an input inside its own span).
const optionRun = (el, side, label) => {
  let a = el;
  while (a.parentElement && a.parentElement !== label && label.contains(a.parentElement) && !othersIn(a.parentElement, [a])) a = a.parentElement;
  const parent = a.parentElement;
  if (!parent) return null;
  const kids = [...parent.childNodes];
  const step = side === 'after' ? 1 : -1;
  const idx = [];
  for (let i = kids.indexOf(a) + step; i >= 0 && i < kids.length && (isText(kids[i]) || kids[i].nodeType !== 1 || !othersIn(kids[i], [])); i += step) idx.push(i);
  const text = squash(idx.slice().sort((x, y) => x - y).map((i) => nodeText(kids[i])).join(' '));
  return lettered(text) ? { parent, idx, text } : null;
};
// The shown text pieces in box outside members, the option labels in labels and the option text runs in runs.
const looseIn = (box, members, runs, labels = new Set()) => {
  const out = [];
  const walk = (el) => [...el.childNodes].forEach((c, i) => {
    if (runs.some((r) => r.parent === el && r.idx.includes(i))) return;
    if (isText(c)) {
      const t = nodeText(c);
      if (t && visible(el)) out.push(t);
    } else if (c.nodeType === 1 && !SKIP_TAGS.test(c.tagName) && !members.includes(c) && !labels.has(c)) walk(c);
  });
  walk(box);
  return out;
};
// Whether label holds el and, beyond the option text beside el, no text with a letter or digit.
const holdsOnlyOption = (el, label) => {
  const run = optionRun(el, 'after', label) || optionRun(el, 'before', label);
  return Boolean(run) && !looseIn(label, [el], [run]).some(lettered);
};
// Text as words only: lower case, punctuation as spaces.
const plainWords = (t) => squash(t).toLowerCase().replace(/[^\\p{L}\\p{N}\\s]/gu, ' ').replace(/\\s+/g, ' ').trim();
// Whether two texts name the same option: equal as words, or one is the other's first words ("Yes" and "Yes, I consent").
const agrees = (a, b) => {
  const x = plainWords(a);
  const y = plainWords(b);
  return Boolean(x && y) && (x === y || x.startsWith(y + ' ') || y.startsWith(x + ' '));
};
// A radio's own ARIA name (aria-labelledby, else aria-label) when it can be an option's text: '' when every radio of its
// group carries the same one, since that is the group's question (LinkedIn repeats the question on each radio).
const ownAria = (el) => {
  const named = (r) => labelledBy(r) || squash(r.getAttribute('aria-label'));
  const own = named(el);
  const peers = peersOf(el);
  return own && !(peers.length > 1 && peers.every((r) => plainWords(named(r)) === plainWords(own))) ? own : '';
};
// A choice member's option label: a label that holds this one member (or names it by for) and nothing else: no other
// member or field, and no text but the member's own option text beside it. Its label[for] when it has such a one, the
// last when it has several (a question label that points its for at the first radio comes before that radio's own
// option label); else such a label wrapping it. A label[for] that disagrees with the member's own ARIA name, or, when the
// member also has a label wrapping it, with its value, is not that member's option text but a question candidate like
// any other shown text (agrees). A label holding two or more members, or a member and a question, is no option's label:
// it is a shared label, and its text outside the options is shown text (optionParts). Cached per element: the read never
// changes the page.
const labelCache = new Map();
const optionLabelOf = (el) => {
  if (labelCache.has(el)) return labelCache.get(el);
  const sole = (l) => !othersIn(l, [el]) && (!l.contains(el) || holdsOnlyOption(el, l));
  const wrap = el.closest('label');
  const soleWrap = wrap && textOf(wrap) && sole(wrap) ? wrap : null;
  const aria = el.tagName === 'INPUT' ? ownAria(el) : '';
  const fits = (l) => l.contains(el) || (aria ? agrees(textOf(l), aria) : !soleWrap || agrees(textOf(l), el.getAttribute('value')));
  const byFor = forLabels(el).filter((l) => sole(l) && fits(l));
  const got = byFor.length ? byFor[byFor.length - 1] : soleWrap;
  labelCache.set(el, got);
  return got;
};
// What belongs to the options of a choice group (members), as { labels, shared, runs }: labels holds the members'
// option labels; shared every other label holding a member (a label wrapping the options, or an option and a question);
// runs each native member's option text in its shared label when it has no option label of its own (optionRun): the
// nodes after each such member, or, when one of them has nothing after it, the nodes before each; none when either side
// leaves a member with no text, so those texts stay shown text. Cached per group, by its first member.
const partsCache = new Map();
const optionParts = (members) => {
  const hit = partsCache.get(members[0]);
  if (hit && hit.members.length === members.length && hit.members.every((m, i) => m === members[i])) return hit;
  const labels = new Set(members.map(optionLabelOf).filter(Boolean));
  const shared = new Set();
  for (const m of members) for (let a = m.parentElement; a; a = a.parentElement) if (a.tagName === 'LABEL' && !labels.has(a)) shared.add(a);
  const loose = members.filter((m) => m.tagName === 'INPUT' && !optionLabelOf(m) && m.closest('label'));
  const side = ['after', 'before'].find((s) => loose.every((m) => optionRun(m, s, m.closest('label'))));
  const runs = side ? loose.map((m) => ({ ...optionRun(m, side, m.closest('label')), member: m })) : [];
  const parts = { members, labels, shared, runs };
  partsCache.set(members[0], parts);
  return parts;
};
// Whether n is the option label of one of the group's members (members).
const isOptionLabel = (n, members) => optionParts(members).labels.has(n);
// The radios of el's group (its name), else el alone.
const peersOf = (el) => {
  const peers = el.tagName === 'INPUT' && el.name ? [...rootOf(el).querySelectorAll('input[type=radio][name="' + esc(el.name) + '"]')] : [];
  return peers.includes(el) ? peers : [el];
};
// A radio's option text: its own option label; else its option text beside it in a shared label (optionParts); else,
// when its aria-label repeats the group question (LinkedIn: an empty label for, the option in a <p> beside it), the text
// of the nearest container that holds this radio and no other field.
const optionText = (el, question) => {
  const label = optionLabelOf(el);
  const own = label ? textOf(label) : '';
  if (own) return own;
  const run = el.closest('label') ? optionParts(peersOf(el)).runs.find((r) => r.member === el) : null;
  if (run) return run.text;
  const named = labelledBy(el) || squash(el.getAttribute('aria-label'));
  const plain = (t) => squash(t).replace(/\\s*\\*$/, '').toLowerCase();
  if (named && plain(named) !== plain(question)) return named;
  let node = el.parentElement;
  for (let i = 0; node && i < 3; i += 1, node = node.parentElement) {
    if (node.querySelectorAll('input, select, textarea').length > 1) break;
    if (textOf(node)) return textOf(node);
  }
  return named || squash(el.getAttribute('placeholder')) || squash(el.getAttribute('title'));
};
const BLOCK_TAGS = /^(P|DIV|LI|UL|OL|DL|DT|DD|H[1-6]|SECTION|ARTICLE|ASIDE|HEADER|FOOTER|NAV|MAIN|TABLE|TBODY|THEAD|TR|TD|TH|BLOCKQUOTE|PRE|FIGURE|FIELDSET|LEGEND|FORM|HR)$/;
// The separate text runs with a letter or digit among nodes (an option's text source), members (skip) left out.
// Consecutive text nodes are one run; a member, a <br> or a block element ends a run, and every element holding text
// counts its own runs, so a text node beside an element with text is two runs while inline formatting around the whole
// text (<b>Yes</b>, a span holding it all) stays one.
const runsIn = (nodes, skip) => {
  let count = 0;
  let open = false;
  for (const c of nodes) {
    if (isText(c)) {
      if (lettered(nodeText(c)) && !open) count += 1;
      if (lettered(nodeText(c))) open = true;
      continue;
    }
    if (c.nodeType !== 1 || SKIP_TAGS.test(c.tagName)) continue;
    if (skip.includes(c) || c.tagName === 'BR' || BLOCK_TAGS.test(c.tagName)) open = false;
    if (skip.includes(c)) continue;
    const inner = runsIn([...c.childNodes], skip);
    if (inner) {
      count += inner;
      open = false;
    }
  }
  return count;
};
// Where node's text with a letter or digit stands against the member m inside it: 'before', 'after' or '' (both or none).
const sideOf = (node, m) => {
  let passed = false;
  let before = false;
  let after = false;
  const walk = (n) => [...n.childNodes].forEach((c) => {
    if (c === m) passed = true;
    else if (isText(c)) {
      if (lettered(nodeText(c))) { if (passed) after = true; else before = true; }
    } else if (c.nodeType === 1 && !SKIP_TAGS.test(c.tagName)) walk(c);
  });
  walk(node);
  return before === after ? '' : before ? 'before' : 'after';
};
// Document order of an element in its root, for the side a label[for] stands on. Built once per root: the read never
// changes the page.
const orderCache = new Map();
const orderOf = (el) => {
  const root = rootOf(el);
  if (!orderCache.has(root)) orderCache.set(root, new Map([...root.querySelectorAll('*')].map((n, i) => [n, i])));
  return orderCache.get(root).get(el) ?? -1;
};
// A text that is more than one option's: it asks ("?") or ends in a required mark. A sentence break or a trailing ":"
// is no sign of a question ("St. Louis, MO", "Hispanic or Latino: A person of ...", "Other:"); a question written as a
// statement inside an option is caught by what it says (familyClash), not by its punctuation.
const notOneOption = (t) => /\\?/.test(t) || /[*\\u2731]\\s*$/.test(t);
// Where a choice member's option text comes from, as { kind, side, nodes, text }, or null when it has none: its own text
// (a pressed-state or ARIA button: kind own), its option label (wrap: a label around it; for: a label naming it by
// for), its text beside it in a label wrapping several members (run), its own ARIA name when the group's radios do not
// share it (aria), or the text of the nearest container holding it and no other field (beside: LinkedIn's <p> next to
// its radio). side is where that text stands against the member.
const optionSource = (m, members) => {
  if (m.tagName !== 'INPUT') {
    const own = textOf(m);
    return own ? { kind: 'own', side: '', nodes: [...m.childNodes], text: own } : { kind: 'own', side: '', nodes: [squash(m.getAttribute('aria-label'))], text: squash(m.getAttribute('aria-label')) };
  }
  const label = optionLabelOf(m);
  if (label && textOf(label)) {
    const wrapped = label.contains(m);
    const side = wrapped ? sideOf(label, m) : orderOf(label) < orderOf(m) ? 'before' : 'after';
    return { kind: wrapped ? 'wrap' : 'for', side, nodes: [...label.childNodes], text: textOf(label) };
  }
  const run = m.closest('label') ? optionParts(members).runs.find((r) => r.member === m) : null;
  if (run) return { kind: 'run', side: '', nodes: run.idx.slice().sort((x, y) => x - y).map((i) => run.parent.childNodes[i]), text: run.text };
  const aria = ownAria(m);
  if (aria) return { kind: 'aria', side: '', nodes: [aria], text: aria };
  let node = m.parentElement;
  for (let i = 0; node && i < 3; i += 1, node = node.parentElement) {
    if (node.querySelectorAll('input, select, textarea').length > 1) break;
    if (textOf(node)) return { kind: 'beside', side: sideOf(node, m), nodes: [...node.childNodes], text: textOf(node) };
  }
  return null;
};
// Whether every member of a choice group shows one option's text, read the same way (strict option text). It holds
// when:
// 1. every member has an option text source (optionSource) whose text is one run (runsIn) and no more than one option's
//    (notOneOption);
// 2. every member's source is of the same kind and stands on the same side of its member;
// 3. a member whose value is a yes or no (yes, no, true, false, y, n) shows that yes or no as its whole option text or
//    as its first word followed by punctuation ("Yes, I consent") or by lower-case words ("No preference"): "Yes
//    Veteran status" or a question in its place is
//    not that option's text alone (other values, ids and numbers, say nothing); and when one option reads a bare "Yes"
//    or "No", every option whose first word is yes or no reads it the same way, value or not (a button "Yes Veteran
//    status" beside a button "No"). The first word is the first token with its trailing punctuation removed, so "N/A"
//    is no "no".
// Otherwise a question may sit inside an option's text, where it can never be told from that option, so the group's
// question is not read and the group is asked.
const YES_NO_VALUE = { yes: 'yes', y: 'yes', true: 'yes', no: 'no', n: 'no', false: 'no' };
const readsAsValue = (text, value) => {
  const yn = YES_NO_VALUE[plainWords(value)];
  if (!yn) return true;
  const shown = squash(text);
  const rest = shown.slice(yn.length);
  return shown.toLowerCase().startsWith(yn) && (!rest || /^\\s*[^\\p{L}\\p{N}\\s]/u.test(rest) || /^\\s+\\p{Ll}/u.test(rest));
};
// An option text's first token with its trailing punctuation removed, lower case ("No," reads "no", "N/A" reads "n/a").
const firstToken = (text) => squash(text).toLowerCase().split(' ')[0].replace(/[^\\p{L}\\p{N}]+$/u, '');
const YES_OR_NO = /^(?:yes|no)$/;
// Whether an option text states something beyond its yes, no, agree or disagree word: that word first, then more words
// ("Yes, I will require sponsorship", "Agree Status code A"). A bare "Yes." or "No" states nothing.
const statesSomething = (text) => /^(?:yes|no|agree|disagree)$/.test(firstToken(text)) && lettered(squash(text).split(' ').slice(1).join(' '));
const optionsStrict = (members) => {
  const sources = members.map((m) => optionSource(m, members));
  if (sources.some((s) => !s || runsIn(s.nodes, members) !== 1 || notOneOption(s.text))) return false;
  if (new Set(sources.map((s) => s.kind + ' ' + s.side)).size > 1) return false;
  if (!members.every((m, i) => m.tagName !== 'INPUT' || sources[i].kind === 'aria' || readsAsValue(sources[i].text, m.getAttribute('value')))) return false;
  const bare = sources.some((src) => YES_OR_NO.test(plainWords(src.text)));
  const readsBare = (text) => {
    const first = firstToken(text);
    return !YES_OR_NO.test(first) || readsAsValue(text, first);
  };
  return !bare || sources.every((src) => readsBare(src.text));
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
// Another field in any state (hidden or disabled included, since a later step may show or enable it), at or inside n,
// that is none of own: any interactive element, so a control the read does not list still counts. That covers a
// named type=hidden input behind a custom select, a combobox, a button of any text or icon (a plain yes/no button, a
// listbox button, a file chip's remove button), a link (a link-styled dropdown toggle), a summary, an element with an
// onclick handler, an iframe, a spinbutton, a slider, any focusable element, a rich-text editor, a canvas and an answer
// widget. A control built from a plain div with none of these marks is not seen; membersHead's text-between rule asks
// the group in that case when any text stands between that control's label and the options. A type=hidden input with
// no name (a token) is no field.
// A function, since WIDGET_SEL is defined further down the script.
const otherField = () => 'input, select, textarea, canvas, iframe, button, a[href], summary, [onclick], [contenteditable], [role=textbox], [role=combobox], [role=button], [role=spinbutton], [role=slider], [role=searchbox], [role=listbox], [aria-haspopup], [tabindex], ' + WIDGET_SEL;
const ownsIt = (own, c) => own.some((o) => o === c || o.contains(c) || c.contains(o));
const isOther = (c, own) => c.matches(otherField()) && !ownsIt(own, c) && !(c.tagName === 'INPUT' && c.type === 'hidden' && !c.getAttribute('name')) && c.getAttribute('contenteditable') !== 'false';
const othersIn = (n, own) => [n, ...n.querySelectorAll(otherField())].some((c) => isOther(c, own));
// A label whose for or aria-labelledby names a field outside own (a missing id included). Named apart from namesOther,
// which tests only a for that names another answerable field.
const labelsOther = (n, own) => {
  const named = n.getAttribute('for');
  if (named) {
    const target = byId(n, named);
    if (!target || !ownsIt(own, target)) return true;
  }
  return Boolean(n.id) && [...rootOf(n).querySelectorAll('[aria-labelledby]')].some((x) => x.getAttribute('aria-labelledby').split(/\\s+/).includes(n.id) && !ownsIt(own, x));
};
// A label of another field, which never names a choice group (own: its members): one whose for or aria-labelledby
// points outside the group, or whose own block (up to the block it shares with the group) holds another field or is
// followed by one. Such a label also ends the search for the group's question on its side.
const othersLabel = (n, own) => {
  if (labelsOther(n, own)) return true;
  let block = n;
  while (block.parentElement && !own.some((o) => block.parentElement.contains(o))) block = block.parentElement;
  const sibs = block.parentElement ? [...block.parentElement.children] : [];
  const next = sibs[sibs.indexOf(block) + 1];
  return othersIn(block, own) || Boolean(next && !own.some((o) => next.contains(o)) && othersIn(next, own));
};
// The shown text inside node after start (the last other field or other field's label before the members, or the last
// member; null: from the start of node) up to end (the group's first member, or a field after the group), in document
// order, outside skip (the head; null: none): text of a shown element that is no option's (not equal to an option's
// text, not in a member's option label or option text run: optionParts). Text with no letter or digit (a lone "*") is no question and is left
// out. With shownOnly false, hidden text counts too (a hidden field's own label is still that field's).
const textBetween = (node, start, skip, end, opts, members, shownOnly = true) => {
  const out = [];
  let state = start ? 0 : 1;
  const { runs } = optionParts(members);
  const optionLabel = (el) => el.matches(LABELISH) && isOptionLabel(el, members);
  const walk = (el) => {
    for (const [i, c] of [...el.childNodes].entries()) {
      if (state === 2) return;
      if (typeof c === 'string' || c.nodeType === 3) {
        const t = squash(typeof c === 'string' ? c : c.textContent);
        const inRun = runs.some((r) => r.parent === el && r.idx.includes(i));
        if (state === 1 && t && /[\\p{L}\\p{N}]/u.test(t) && !opts.includes(t) && !optionLabel(el) && !inRun && (!shownOnly || visible(el))) out.push(t);
      } else if (c.nodeType === 1) {
        if (c === end) {
          state = 2;
          return;
        }
        if (c === start) {
          state = 1;
          continue;
        }
        if (c !== skip) walk(c);
      }
    }
  };
  walk(node);
  return out;
};
// Whether a label that wraps all the members (lca: their lowest common ancestor) carries a required mark in its own text
// before the first member: <label>Question? * <input type=radio> Yes ...</label>. The text before the members, with no
// other field in it, must end in "*" or U+2731; a label whose for or aria-labelledby names another field never counts.
const wrapMarked = (members, lca) => {
  if (!lca) return false;
  const order = [...lca.querySelectorAll('*')];
  const first = order[Math.min(...members.map((m) => order.indexOf(m)))];
  for (let a = lca, i = 0; a && i < 6 && !/^(FORM|BODY|HTML)$/.test(a.tagName); a = a.parentElement, i += 1) {
    if (!a.matches(LABELISH) || !visible(a) || labelsOther(a, members)) continue;
    const pre = [];
    let clean = true;
    for (const c of [...a.childNodes]) {
      if (c.nodeType === 1 && (c === first || c.contains(first))) break;
      if (typeof c === 'string' || c.nodeType === 3) pre.push(typeof c === 'string' ? c : c.textContent);
      else if (c.nodeType === 1) {
        if (othersIn(c, members)) clean = false;
        pre.push(textOf(c));
      }
    }
    if (clean && /[*\\u2731]\\s*$/.test(squash(pre.join(' ')))) return true;
  }
  return false;
};
// The question of a choice group (members: native radios of one name, or pressed-state buttons) in its own block, as
// { text, marked }. It works by:
// 1. searching the lowest common ancestor (LCA) of the members, even when it holds another field, then each ancestor
//    above it (5 levels at most, never the form or the page) while that ancestor holds no other field in any state
//    (othersIn);
// 2. at each level, taking the last (nearest) label, legend or label-classed element that is shown, stands before the
//    first member, is no option's (a member's option label, an element holding a member, or text equal to a member's option text) and comes
//    after any label of another field (othersLabel) before the members; none when another shown text that ends in "?"
//    or "*" stands before the members after the last other field (a field-label line or a section label next to the
//    group's own question, or a label with no control between that question and the options: which one is the group's
//    cannot be told, so the group is asked); none either when any other shown text with a letter or digit (textBetween)
//    stands before the first member after the last other field, whatever its last character: it may be the group's own
//    plain-text question ("Veteran status") beside another question's label-like line, so the group is asked;
// 3. stopping the climb at a level whose part before the members holds plain text of its own (the group's question
//    written as a p or h4), so a section title above that question never names the group.
// text is '' when the block names none: the group is then read as a group whose question is not read. marked is true
// when a shown text before the first member there or in the ancestor that ends the climb ends in "*" or U+2731 and is
// the group's own: it comes after every other field before the members, or no question text sits between the last such
// field and the first member (a consent box between the group's own question and its options), or a label wrapping the
// members whose own text before them ends so (wrapMarked); never a label whose for or aria-labelledby names another
// field. So the group's own plain-text question marks it required even when that text is not its name, and an extra
// mark only makes the group asked.
const membersHead = (members) => {
  let node = members[0].parentElement;
  while (node && !members.every((m) => node.contains(m))) node = node.parentElement;
  const opts = members.map((m) => (m.tagName === 'INPUT' ? optionText(m, '') : textOf(m)));
  const option = (n) => members.some((m) => n.contains(m)) || isOptionLabel(n, members) || opts.includes(textOf(n));
  let marked = wrapMarked(members, node);
  for (let i = 0; node && i < 5 && !/^(FORM|BODY|HTML)$/.test(node.tagName); i += 1, node = node.parentElement) {
    const order = [...node.querySelectorAll('*')];
    const before = order.slice(0, Math.min(...members.map((m) => order.indexOf(m))));
    let from = 0;
    let afterOther = 0;
    before.forEach((n, at) => {
      if (n.matches(LABELISH) && othersLabel(n, members)) from = at + 1;
      if (isOther(n, members)) afterOther = at + 1;
    });
    const shown = (n) => visible(n) && !option(n) && textOf(n);
    const asks = (n) => !n.children.length && shown(n) && /[?*\\u2731]\\s*$/.test(textOf(n));
    const questionAfter = before.slice(afterOther).some((n) => asks(n) && !labelsOther(n, members));
    const ownMark = (n, at) => shown(n) && !othersIn(n, members) && !labelsOther(n, members) && /[*\\u2731]\\s*$/.test(textOf(n)) && (at >= afterOther || !questionAfter);
    if (before.some(ownMark)) marked = true;
    // The required mark is read at the level that ends the climb too (a question block holding the group's buttons and
    // another field), but no name is taken there.
    if (i > 0 && othersIn(node, members)) break;
    const heads = before.slice(from).filter((n) => n.matches(LABELISH) && shown(n) && !n.querySelector('input'));
    const head = heads.filter((n) => !heads.some((h) => h !== n && h.contains(n))).pop();
    // The head is unsure, and the group asked, when another question line stands before the members after the last
    // other field (otherQuestionLine), when any other shown text does, whatever its last character (textBeforeOptions: a
    // field-label line, a section label, the group's own p or h4 question such as "Veteran status", a hint), or when a
    // field with no text of its own follows the group (bareFieldAfter, below): which text names the group cannot be told.
    const first = order[Math.min(...members.map((m) => order.indexOf(m)))];
    const start = Math.max(from, afterOther) ? before[Math.max(from, afterOther) - 1] : null;
    // bareFieldAfter: a field after the last member with no text between them (a text box with no label of its own) may
    // be the field the head labels, the group's own question not shown; not when a member names the head with
    // aria-labelledby.
    const last = order[Math.max(...members.map((m) => order.indexOf(m)))];
    const later = order.slice(order.indexOf(last) + 1).find((n) => isOther(n, members));
    const tied = head && Boolean(head.id) && members.some((m) => String(m.getAttribute('aria-labelledby') || '').split(/\\s+/).includes(head.id));
    if (head) {
      const otherQuestionLine = before.slice(Math.max(from, afterOther)).some((n) => !head.contains(n) && !n.contains(head) && (asks(n) || (heads.includes(n) && /[?*\\u2731]\\s*$/.test(textOf(n)))));
      const textBeforeOptions = textBetween(node, start, head, first, opts, members).some((t) => !isDescription(t));
      const bareFieldAfter = !tied && Boolean(later) && textBetween(node, last, null, later, opts, members, false).length === 0;
      if (!otherQuestionLine && !textBeforeOptions && !bareFieldAfter) return { text: textOf(head), marked, head };
      break;
    }
    if (before.slice(from).some((n) => !n.children.length && visible(n) && !option(n) && textOf(n) && !isDescription(textOf(n)))) break;
  }
  return { text: '', marked, head: null };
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
  // The nearest label up to 5 levels above, in the containers within(node) accepts, that takes(label) allows.
  const labelNear = (within, takes) => {
    let node = el.parentElement;
    for (let i = 0; node && i < 5 && within(node); i += 1, node = node.parentElement) {
      const head = [...node.querySelectorAll(LABELISH)].find((n) => !n.contains(el) && !n.querySelector('input') && textOf(n) && takes(n));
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
  const alone = (node) => [...all(node), ...node.querySelectorAll(WIDGET_SEL)].every((f) => own.some((o) => o === f || o.contains(f) || f.contains(o)));
  const textBefore = (pick) => {
    const BOX = 'fieldset, [role=radiogroup], [role=group]';
    for (let box = el.closest(BOX); box && alone(box); box = box.parentElement && box.parentElement.closest(BOX)) {
      for (let s = box.previousElementSibling; s && !holdsField(s); s = s.previousElementSibling) if (visible(s) && pick(s)) return pick(s);
    }
    return '';
  };
  const named = (r) => labelledBy(r) || squash(r.getAttribute('aria-label'));
  const shared = radio && own.length > 1 && own.every((r) => named(r) === named(el)) ? named(el) : '';
  return labelNear(alone, () => true) || textBefore((s) => questionIn(s, own)) || shared || labelNear(() => true, (n) => !radio || !namesOther(n, own)) || textBefore((s) => (namesOther(s, own) || NOTE.test(textOf(s)) ? '' : textOf(s)));
};
const STAR_END = /[*\\u2731]\\s*$/;
// A description standing in a group's box (a VEVRAA definition, the CC-305 text, an EEO statement): a text run of 12
// words or more that ends in "." and holds no "?" and no required mark. It names no question, so it neither vetoes a
// candidate nor counts as the group's own text for the family guard; a shorter line still does. A run that asks for
// something ("please", "indicate", "whether", "select") is no description: it may be the group's own question written
// as a statement ("Please indicate whether you will require sponsorship."). Whether a run is a description does not
// depend on the options: a group whose container holds one is never named by the line before that container
// (holdsDescription, choiceName), since the description may be the group's own question ("I am a protected veteran
// under ..." over Yes and No).
const DESCRIPTION_ASKS = /\\b(?:please|indicate|whether|select|choose|check|confirm|answer)\\b/i;
const isDescription = (t) => {
  const s = squash(t);
  return s.split(' ').length >= 12 && /\\.$/.test(s) && !/[?*\\u2731]/.test(s) && !DESCRIPTION_ASKS.test(s);
};
// The smallest element holding all of nodes.
const boxOf = (nodes) => {
  let box = nodes[0];
  while (box && !nodes.every((n) => box.contains(n))) box = box.parentElement;
  return box;
};
// The shown texts with a letter or digit in box that are not the group's own: outside every candidate element (cands),
// every member, every option label and every option text run (optionParts), and not equal to an option's text (opts).
// A shared label inside box (a label wrapping the options, or an option and a question) is one text as a whole, options
// included: whatever it says, the group's question may be in it, so no candidate outside it names the group. Walked
// from box itself, or from inside it, its options' runs and labels are the options'.
const strayText = (box, cands, members, opts) => {
  const parts = optionParts(members);
  const out = [];
  const walk = (el) => [...el.childNodes].forEach((c, i) => {
    if (parts.runs.some((r) => r.parent === el && r.idx.includes(i))) return;
    if (isText(c)) {
      const t = nodeText(c);
      if (t && lettered(t) && !opts.includes(t) && visible(el) && !isDescription(t)) out.push(t);
    } else if (c.nodeType === 1 && !SKIP_TAGS.test(c.tagName) && !cands.includes(c) && !members.includes(c) && !parts.labels.has(c)) {
      if (!parts.shared.has(c)) walk(c);
      else if (lettered(textOf(c)) && visible(c)) out.push(textOf(c));
    }
  });
  walk(box);
  return out;
};
// The texts in box that ask ("?") without being shown: a hidden element's text, and an aria-label (an icon's), outside
// the candidate elements (cands) and the members. A page may hold the group's own question that way while another
// question is shown beside the group, so such a text counts against a candidate as shown text does.
const hiddenAsks = (box, cands, members) => {
  const out = [];
  const walk = (el) => {
    if (cands.includes(el) || members.includes(el) || SKIP_TAGS.test(el.tagName)) return;
    const aria = squash(el.getAttribute('aria-label'));
    if (aria.includes('?')) out.push(aria);
    if (!visible(el)) {
      if (textOf(el).includes('?')) out.push(textOf(el));
      return;
    }
    [...el.children].forEach(walk);
  };
  walk(box);
  return out;
};
// Whether box shows a description (isDescription) outside the members, their option labels and their option text runs.
const holdsDescription = (box, members) => {
  const parts = optionParts(members);
  const walk = (el) => [...el.childNodes].some((c, i) => {
    if (parts.runs.some((r) => r.parent === el && r.idx.includes(i))) return false;
    if (isText(c)) return visible(el) && isDescription(nodeText(c));
    return c.nodeType === 1 && !SKIP_TAGS.test(c.tagName) && !members.includes(c) && !parts.labels.has(c) && walk(c);
  });
  return walk(box);
};
// All the text in n, hidden text included, its text nodes spaced apart (textContent runs "Gender" and "Gender" of two
// spans into one word, which no family word matches), leaving out the elements in skip with all they hold, and with
// plain true the descriptions (isDescription) too.
const spacedText = (n, skip = [], plain = false) => {
  const out = [];
  const walk = (el) => [...el.childNodes].forEach((c) => {
    if (isText(c) && !(plain && isDescription(nodeText(c)))) out.push(nodeText(c));
    else if (c.nodeType === 1 && !SKIP_TAGS.test(c.tagName) && !skip.includes(c)) walk(c);
  });
  walk(n);
  return squash(out.join(' '));
};
// A choice group's own texts for the protected-family guard (familyClash): its option texts (opts), every label wrapping
// or naming a member, the members' ARIA names and the elements their or the group element's aria-labelledby names
// (wherever those stand), the legend of its fieldset (set) and the ARIA name of its group element when that holds no
// other field, and all the text of the smallest element holding the members, descriptions (isDescription) aside, when
// that holds no other field. A description stays out, because a VEVRAA or EEO paragraph beside an own legend would
// clash with that legend; the line before the container never names a group whose container holds one
// (holdsDescription), so no guard is needed there. An aria-describedby element describes the question and names none:
// the VEVRAA definitions say "has been authorized", so they never count. Hidden text counts: a question hidden beside the options
// is still the group's own. The name's own source
// is left out (from: its candidate elements, and any text equal to the name), so a name that names two families beside
// options naming one of them ("Are you authorized to work, and are you a veteran?" over "Yes, protected veteran") is
// weighed against the options, not against itself.
const familyTexts = (members, opts, set, legend, group, name = '', from = []) => {
  const refs = (n) => (n.getAttribute('aria-labelledby') || '').split(/\\s+/).filter(Boolean)
    .map((id) => byId(n, id))
    .filter(Boolean)
    .map((x) => spacedText(x));
  const out = [...opts];
  for (const m of members) {
    out.push(...forLabels(m).map((l) => spacedText(l)), ...refs(m), squash(m.getAttribute('aria-label')));
    for (let a = m.parentElement; a; a = a.parentElement) if (a.tagName === 'LABEL') out.push(spacedText(a));
  }
  if (group) out.push(...refs(group));
  if (group && !othersIn(group, members)) out.push(squash(group.getAttribute('aria-label')));
  if (legend && !from.includes(legend) && !othersIn(set, members)) out.push(spacedText(legend));
  const lca = boxOf(members);
  if (lca && !othersIn(lca, members)) out.push(spacedText(lca, from, true));
  const plainName = plainWords(name);
  return out.filter((t) => t && plainWords(t) !== plainName);
};
// The question of a choice group (members: native radios of one name, or pressed-state or ARIA buttons), as
// { text, marked }, under one ownership rule that every naming source passes: a candidate name is taken only when the
// smallest element holding the candidate and all the members (its box) holds no other field (othersIn) and no other
// shown text with a letter or digit (strayText): nothing but the candidate, the members, their option labels (a label
// holding one member and only its option text) and their option texts. A nested fieldset's legend, a section legend or
// group name over other questions, another question's line before the group's container, and any candidate outside a
// label that wraps the options all fail it, so whatever a page wraps around a group, the group takes no question but
// its own; with no candidate left it is read as a group whose question is not read, and asked. The candidates:
// 1. a label wrapping all the members (or one the group's aria-labelledby names): its text outside the options' labels
//    and option texts, only when that is one piece (a lone "*" aside), with the label itself as the box;
// 2. the nearest fieldset's own legend (a direct child, never a nested fieldset's) and the nearest radiogroup's or
//    group's ARIA name (aria-labelledby's elements are the candidate, so a name pointing at text beside the members
//    stays valid; an aria-label leaves the group element itself as the box);
// 3. the label membersHead finds before the first member in the group's own block (inside the fieldset or group when
//    an option states something: statesSomething);
// 4. the text of an element just before the fieldset or group (LinkedIn's <p> above its fieldset), only when that
//    container shows nothing but options, holds no description (holdsDescription) and no option states something: an
//    own question inside it, a statement over Yes and No included, is never replaced by a line before it.
// Candidates that pass but name different questions leave the group asked too.
// marked does not depend on which candidate passes: it is true when membersHead finds a "*" of the group's own; when
// one of the group's own sources ends in "*" (a label whose for names a member, a member's or the group's
// aria-labelledby element, the group's aria-label, its fieldset's own legend, or the text of a label wrapping the
// options); when the group element says aria-required; or when a candidate, or a stray text in a candidate's box that
// holds no other field, ends in "*". An extra mark only makes the group asked.
const choiceName = (el, members) => {
  // Each option's text as the field lists it once named: a radio whose aria-label repeats the question (LinkedIn) shows
  // its option in the container beside it, so its own ARIA name stands in for the question here.
  const opts = members.map((m) => (m.tagName === 'INPUT' ? optionText(m, labelledBy(m) || squash(m.getAttribute('aria-label'))) : textOf(m)));
  const parts = optionParts(members);
  const found = members.length > 1 ? membersHead(members) : { text: '', marked: false, head: null };
  const none = { text: '', mark: false };
  // One candidate under the rule (own: the candidate's own text pieces, when box is the candidate itself).
  // The question text of an element holding the members (a wrapping label): its pieces outside the options, when one
  // of them has a letter or digit.
  const regionText = (n) => {
    const pieces = looseIn(n, members, parts.runs, parts.labels);
    return pieces.filter(lettered).length === 1 ? { text: squash(pieces.join(' ')), pieces } : null;
  };
  const plain = (t) => squash(t).replace(/[*\\u2731]\\s*$/, '').trim().toLowerCase();
  // One candidate under the rule, as { text, mark } (own: the candidate's own text pieces, when box is the candidate
  // itself). A box inside a shared label (a candidate that is, or sits in, a label wrapping the options) passes only
  // when that label's own text is the candidate's, and when its whole question block, the largest element around the
  // label that holds no other field, shows nothing else: text beside a wrapping label there (a line before it, a legend
  // over it) may be the group's question as well as the label's text, so the group is asked; a wrapping label inside
  // another label is asked too.
  const judge = (text, cands, box, own = []) => {
    if (!text || !box) return none;
    const other = othersIn(box, members);
    const hidden = hiddenAsks(box, cands, members).filter((t) => plain(t) !== plain(text));
    const stray = [...strayText(box, cands, members, opts), ...hidden].filter((t) => !own.includes(t));
    const mark = !other && (STAR_END.test(text) || stray.some((t) => STAR_END.test(t)));
    // A hidden or ARIA question beside the candidate vetoes every candidate: it may be the group's own question, and the
    // candidate it beats would otherwise be the only one left to name the group.
    if (other || stray.length) return { text: '', mark, veto: !other && hidden.length > 0 };
    let shared = null;
    for (let a = box; a; a = a.parentElement) if (parts.shared.has(a)) shared = a;
    // named: the candidate's own text with its text nodes spaced apart (a legend of two spans reading "GenderGender"
    // still names gender), for the protected-family guard.
    const named = own.length ? own.join(' ') : cands.map((c) => spacedText(c)).join(' ');
    if (!shared) return { text, mark, named, from: cands };
    const region = regionText(shared);
    if (!region || plain(region.text) !== plain(text) || !visible(shared) || othersIn(shared, members) || labelsOther(shared, members) || (shared.parentElement && shared.parentElement.closest('label'))) return { text: '', mark };
    let block = shared;
    while (block.parentElement && !/^(FORM|BODY|HTML)$/.test(block.parentElement.tagName) && !othersIn(block.parentElement, members)) block = block.parentElement;
    return { text: block === shared || ![...strayText(block, [shared], members, opts), ...hiddenAsks(block, [shared], members)].some((t) => plain(t) !== plain(text)) ? text : '', mark, named, from: cands };
  };
  const refsOf = (n) => (n.getAttribute('aria-labelledby') || '').split(/\\s+/).filter(Boolean).map((id) => byId(n, id)).filter((x) => x && textOf(x));
  const set = el.closest('fieldset');
  const legend = set && [...set.children].find((c) => c.tagName === 'LEGEND');
  const group = el.closest('[role=radiogroup], [role=group]');
  const lca = boxOf(members);
  const wrap = members.length > 1 && lca ? lca.closest('label') : null;
  const fromWrap = () => {
    const own = wrap && parts.shared.has(wrap) ? regionText(wrap) : null;
    return own ? judge(own.text, [], wrap, own.pieces) : none;
  };
  const fromLegend = () => (legend ? judge(textOf(legend), [legend], boxOf([legend, ...members])) : none);
  const fromGroup = () => {
    if (!group) return none;
    const refs = refsOf(group);
    // Several named elements are several candidates (a question and another question's line): they must agree.
    if (refs.length > 1 && new Set(refs.map((n) => plain(textOf(n)))).size > 1) return none;
    // A named element holding the members (a label wrapping them) names the group by its own text outside the options.
    if (refs.some((n) => members.some((m) => n.contains(m)))) {
      const own = refs.length === 1 ? regionText(refs[0]) : null;
      return own ? judge(own.text, [], refs[0], own.pieces) : none;
    }
    const by = labelledBy(group);
    if (by) return judge(by, refs, boxOf([...refs, ...members]));
    return judge(squash(group.getAttribute('aria-label')), [], boxOf([group, ...members]));
  };
  const named = set && group && set.contains(group) ? [fromGroup(), fromLegend()] : [fromLegend(), fromGroup()];
  const container = set || group;
  // An option that states something ("Yes, I will require sponsorship", "Agree to relocate") can hold the group's own
  // question, so a statement group takes a name only from inside its fieldset or group (or its aria-labelledby): never
  // from a line before that container, nor from a label membersHead finds outside it.
  const statements = opts.some(statesSomething);
  const outside = statements && Boolean(container) && Boolean(found.head) && !container.contains(found.head);
  const head = found.head && !outside ? judge(found.text, [found.head], boxOf([found.head, ...members])) : none;
  let before = none;
  if (!statements && container && !strayText(container, [], members, opts).length && !hiddenAsks(container, [], members).length && !holdsDescription(container, members)) {
    for (let s = container.previousElementSibling; s; s = s.previousElementSibling) {
      if (s.querySelector('input, select, textarea') || othersIn(s, members) || [s, ...s.querySelectorAll(LABELISH)].some((n) => n.matches(LABELISH) && othersLabel(n, members))) break;
      if (!textOf(s)) continue;
      before = judge(textOf(s), [s], boxOf([s, ...members]));
      break;
    }
  }
  const judged = [fromWrap(), ...named, head, before];
  const sources = [...members.flatMap(forLabels), ...members.flatMap(refsOf), ...(group ? refsOf(group) : []), ...(legend ? [legend] : [])];
  const ownMark = sources.some((n) => STAR_END.test(textOf(n)))
    || Boolean(group) && (STAR_END.test(squash(group.getAttribute('aria-label'))) || group.getAttribute('aria-required') === 'true')
    || Boolean(wrap) && parts.shared.has(wrap) && STAR_END.test(squash(looseIn(wrap, members, parts.runs, parts.labels).join(' ')));
  // Two candidates that pass and name different questions (an inner radiogroup's aria-label and the fieldset's legend)
  // cannot both be the group's own: the group is asked.
  // A wrapping label's text is weighed against the fieldset's own legend and the group's ARIA name as well, even when
  // those fail the rule because of that text: a legend or group name over the wrapping label, in a box with no other
  // field, that names another question cannot be told from it, so the group is asked.
  const groupRefs = group ? refsOf(group) : [];
  const legendRival = legend && !othersIn(boxOf([legend, ...members]), members) ? textOf(legend) : '';
  // The group's ARIA name as a rival: a named element holding the members (a wrapping label) by its own text outside the
  // options, else its aria-labelledby text or aria-label.
  const groupName = () => {
    if (groupRefs.some((n) => members.some((m) => n.contains(m)))) {
      const region = groupRefs.length === 1 ? regionText(groupRefs[0]) : null;
      return region ? region.text : '';
    }
    return labelledBy(group) || squash(group.getAttribute('aria-label'));
  };
  const groupRival = group && !othersIn(boxOf([...groupRefs, group, ...members]), members) ? groupName() : '';
  const rivals = [legendRival, groupRival].filter(Boolean);
  const passed = judged.map((j) => j.text).filter(Boolean);
  const wrapText = judged[0].text;
  const texts = new Set((wrapText ? [...passed, ...rivals] : passed).map(plain));
  // A member whose option text is not strictly one option's (optionsStrict) may hold the question: no candidate is taken.
  const chosen = texts.size > 1 || judged.some((j) => j.veto) || !optionsStrict(members) ? '' : passed[0] || '';
  // The protected-family guard, which reads what the texts say and not where they stand: a name whose protected families
  // disagree with the group's own texts (familyClash) is another question's, so no candidate is taken.
  const namedBy = judged.find((j) => j.text === chosen) || {};
  const nameWords = [chosen, namedBy.named || ''].join(' ');
  const ownTexts = familyTexts(members, opts, set, legend, group, chosen, namedBy.from || []);
  const clash = Boolean(chosen) && familyClash(nameWords, ownTexts);
  return { text: clash ? '' : chosen, marked: found.marked || ownMark || judged.some((j) => j.mark) };
};
// The name of a choice group whose own question the read did not find: no answer can be saved under it or matched by it
// (session-fill and fill-plan also skip any field carrying questionRead: false), so the group is always asked. The
// checkbox group with no question read is named the same way.
const unreadGroup = (name) => '(radio group ' + name + ', question not read)';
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
// An element is shown when it has a layout box. One whose computed display is contents has none of its own yet shows its
// content: it is shown when a child element is, or when it holds text and its parent is shown.
const displayOf = (el) => {
  try {
    return String((getComputedStyle(el) || {}).display || '');
  } catch (e) {
    return '';
  }
};
const visible = (el) => {
  if (el.getClientRects().length > 0) return true;
  if (displayOf(el) !== 'contents') return false;
  if ([...el.children].some(visible)) return true;
  const holdsText = [...el.childNodes].some((c) => isText(c) && lettered(nodeText(c)));
  return holdsText && Boolean(el.parentElement) && visible(el.parentElement);
};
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
// A pressed-state button of a text editor (Bold, Italic, a list button) is formatting, not an answer. It is no widget when
// it sits inside a toolbar or menu bar, or when its own parent holds a contenteditable editor. It is also no widget in
// an editor's own menu one or two levels down (rte > menu > button, or rte > menu > group > button, beside rte's
// editable area, which may hold a counter, a hidden input or a placeholder too), but only when every pressed-state
// button in its container is named with a formatting word, the container holds no question (own text, a label, legend
// or heading), each level climbed holds only the menu, the editor and a counter, and that editor has no menu of its own.
// A group of Yes/No, Remote/Hybrid or any other answer is read wherever an editor sits. Accepted loss: a group named only
// with formatting words (Link / Code) that shares a wrapper with nothing but a menu-less editor is the same DOM as that
// editor's own menu (q > [label, ans > [options, editable]] = q > [label, rte > [menu, editable]]), so it is not read.
const EDITOR_BAR = '[role=toolbar], [role=menubar], .ql-toolbar, .tox-toolbar, .ck-toolbar, .ProseMirror-menubar';
const FORMAT_WORD = /^(?:b|i|u|s|bold|italic|underline|strike|strikethrough|code|code block|link|quote|block ?quote|list|(?:bullet|bulleted|numbered|ordered|unordered) list|heading(?: [1-6])?|h[1-6]|subscript|superscript|align (?:left|center|right|justify)|indent|outdent|undo|redo|highlight|clear formatting)$/i;
const formatWord = (b) => FORMAT_WORD.test(squash(b.getAttribute('aria-label') || textOf(b) || b.getAttribute('title') || ''));
const EDITABLE = '[contenteditable=""], [contenteditable=true]';
const QUESTION_TAGS = 'label, legend, h1, h2, h3, h4, h5, h6, [role=heading]';
// An answer control: select, textarea or a non-hidden input (filtered here, not with :not(), so every DOM agrees).
const answerControls = (n) => [n, ...n.querySelectorAll('select, textarea, input')].filter((t) => /^(?:SELECT|TEXTAREA|INPUT)$/.test(t.tagName) && String(t.getAttribute('type') || '').toLowerCase() !== 'hidden');
// Own text with a letter or digit in it ("|" separators and stray punctuation do not count); a container's own "*" marks
// a question too (ownText(n, true)).
const ownText = (n, star = false) => [...n.childNodes].some((c) => (star ? /[\\p{L}\\p{N}*]/u : /[\\p{L}\\p{N}]/u).test(String(typeof c === 'string' ? c : c.nodeType === 3 ? c.textContent : '')));
// An editor's character or word counter: "0 / 3000", "0 of 3000", "250 words left", "Characters remaining: 3000". A bare
// number counts only in a live region (role=status or alert, aria-live).
const COUNT = /^(?:(?:max(?:imum)?|characters?|chars?|words?)(?:\\s+(?:left|remaining|used))?\\s*:?\\s*)?\\d[\\d,]*(?:\\s*(?:\\/|of)\\s*\\d[\\d,]*)?(?:\\s*(?:characters?|chars?|words?))?(?:\\s*(?:left|remaining|used|max(?:imum)?))?\\.?$/i;
const NOT_COUNT = '[aria-pressed], button, select, textarea, ' + QUESTION_TAGS;
// The only roles a counter may carry: a live region's, or none.
const counterRole = (n) => !n.hasAttribute('role') || /^(?:status|alert|log|note|presentation|none)$/i.test(n.getAttribute('role'));
const counterPart = (c) => {
  if (c.matches(NOT_COUNT) || c.querySelector(NOT_COUNT + ', ' + EDITABLE) || answerControls(c).length) return false;
  if (![c, ...c.querySelectorAll('[role]')].every(counterRole)) return false;
  const t = textOf(c);
  return !t || (COUNT.test(t) && (/\\/|\\bof\\b|[a-z]{3}/i.test(t) || c.matches('[role=status], [role=alert], [aria-live]')));
};
const editorPart = (c) => c.matches(EDITABLE) || (Boolean(c.querySelector(EDITABLE)) && ![...c.querySelectorAll(QUESTION_TAGS), ...answerControls(c)].some((t) => !t.closest(EDITABLE)));
const menuPart = (c) => { const b = [...c.querySelectorAll('[aria-pressed]')]; return (c.matches('[aria-pressed]') ? formatWord(c) : b.length > 0 && b.every(formatWord)) && !c.querySelector(EDITABLE + ', label, legend') && !answerControls(c).length; };
// An editor that already has a menu: a toolbar, or pressed buttons in the wrapper that holds its editable area.
const ownMenu = (c) => c.matches(EDITOR_BAR) || Boolean(c.querySelector(EDITOR_BAR)) || (Boolean(c.querySelector(EDITABLE)) && Boolean(c.querySelector('[aria-pressed]')));
const editorButton = (el) => {
  if (!el.hasAttribute('aria-pressed')) return false;
  if (el.closest(EDITOR_BAR)) return true;
  const up = el.parentElement;
  if (!up) return false;
  if (up.querySelector(EDITABLE)) return true;
  if (![...up.querySelectorAll('[aria-pressed]')].every(formatWord)) return false;
  // The buttons' own container holding its question, or being a fieldset or radio group, is a question block.
  if (ownText(up, true) || up.querySelector(QUESTION_TAGS) || up.matches('fieldset, [role=radiogroup]')) return false;
  // Climbing past it, each level may hold only the menu (the container, or sibling containers of formatting buttons), the
  // editor (the editable area, or a wrapper holding it with no question or answer control outside it) and a counter,
  // and no text of its own; an editor beside it with a menu of its own does not own this group.
  for (let box = up.parentElement, i = 0; box && i < 2; box = box.parentElement, i++) {
    const others = [...box.children].filter((c) => !c.contains(el));
    if (ownText(box) || others.some(ownMenu) || !others.every((c) => editorPart(c) || menuPart(c) || counterPart(c))) return false;
    if (box.querySelector(EDITABLE)) return true;
  }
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
    const pick = group.find((r) => r.checked) || group[0];
    const first = group[0];
    const named = choiceName(first, group);
    const own = named.text;
    const label = own || unreadGroup(first.name || pathOf(first));
    // The options are read against the group's question; a group whose question was not read is read against the ARIA
    // name its radios share (LinkedIn repeats the question on each radio), so that name is never taken as an option.
    const ariaOf = (r) => labelledBy(r) || squash(r.getAttribute('aria-label'));
    const shared = group.length > 1 && group.every((r) => ariaOf(r) === ariaOf(first)) ? ariaOf(first) : '';
    const asked = own || shared || label;
    // The required mark is read from the first radio's block, so it does not change with the checked option.
    fields.push(placed({ selector: pathOf(pick), label, name: pick.name || '', id: pick.id || '', type,
      required: group.some((r) => r.required || r.getAttribute('aria-required') === 'true') || /\\*\\s*$/.test(own) || named.marked || markedRequired(group[0], group, labelNodes(group[0], group)),
      value: '', text: pick.checked ? optionText(pick, asked) : '', checked: Boolean(pick.checked), ...(own ? {} : { questionRead: false }) }, at));
    putOptions(fields[fields.length - 1], group.map((r) => optionText(r, asked)).filter(Boolean));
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
    const pick = on || members[0] || el;
    const first = members[0] || el;
    const own = members.length ? members : [el];
    // Never the text just before its buttons: that can be a neighbouring custom select's shown value as well as the
    // group's own question, so a group with no label of its own is read as a group whose question is not read.
    const named = members.length ? choiceName(first, members) : { text: groupLabel(first), marked: false };
    const label = named.text || unreadGroup(pathOf(first));
    field = { selector: pathOf(pick), label, name: '', id: pick.id || '', type: 'radio', widget: true,
      required: group.getAttribute('aria-required') === 'true' || members.some((m) => m.getAttribute('aria-required') === 'true') || /\\*\\s*$/.test(named.text) || named.marked || markedRequired(first, own, [...labelNodes(group, own), ...labelNodes(first, own)]),
      value: '', text: on ? textOf(on) : '', checked: Boolean(on), ...(named.text ? {} : { questionRead: false }) };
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
    fields.push({ selector, label: str(f.label), name: str(f.name, 200), id: str(f.id, 200), type: str(f.type, 40).toLowerCase() || 'text', required: f.required === true,
      ...(options.length ? { options } : {}), ...(Number(f.maxlength) > 0 ? { maxlength: Number(f.maxlength) } : {}), ...(frame ? { frame } : {}), ...(shadow ? { shadow } : {}),
      ...(f.widget === true ? { widget: true } : {}), ...(str(f.automation, 200) ? { automation: str(f.automation, 200) } : {}),
      ...(typeof f.groupRequired === 'boolean' ? { group: str(f.group), groupRequired: f.groupRequired } : {}),
      ...(f.questionRead === false ? { questionRead: false } : {}),
      ...(str(f.type, 40).toLowerCase() === 'radio' && str(f.label, MAX_TEXT + 1).length > MAX_TEXT ? { questionDigest: questionDigestOf(f.label) } : {}),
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
 * pageFillScript(fields, questions = fields) -> the source of the in-page fill for plan fields [{ label, selector, kind,
 * value, key?, yesNo? }]. questions is every field of the plan, answered or not: the labels of its choice groups and
 * protected or authorization fields go into the script, and a choice group is clicked only where none of the others
 * shows (askedHere). Fields with no selector, no value or a kind outside FILL_KINDS are listed as skipped by the script
 * without touching the page. A field of an authorization key (YES_NO_KEYS) whose value is a plain Yes or No, or whose yesNo the caller read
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
export function pageFillScript(fields, questions = fields) {
  const plan = (Array.isArray(fields) ? fields : []).slice(0, MAX_FIELDS).map((f) => {
    const frame = framePath(f?.frame);
    const shadow = shadowPath(f?.shadow);
    return {
      label: str(f?.label) || str(f?.selector), selector: str(f?.selector), kind: kindName(f?.kind ?? f?.type),
      value: typeof f?.value === 'string' || typeof f?.value === 'number' || typeof f?.value === 'boolean' ? String(f.value) : '',
      ...(frame ? { frame } : {}), ...(shadow ? { shadow } : {}), ...(f?.widget === true ? { widget: true } : {}),
      ...(typeof f?.questionDigest === 'string' && /^[0-9a-f]{1,14}$/.test(f.questionDigest) ? { questionDigest: f.questionDigest } : {}),
      ...(YES_NO_KEYS.includes(f?.key) && (plainYesNo(f.value) || plainYesNo(f.yesNo)) ? { yesNo: plainYesNo(f.value) || plainYesNo(f.yesNo) } : {}),
    };
  });
  // A plan with a picker waits for its listbox, so its fill is chunked (chunkedScript); any other plan stays sync.
  const pickers = plan.some((f) => PICKER_KINDS.has(f.kind) || (f.kind === 'select' && f.widget));
  // The questions of the plan's choice groups and protected or authorization fields, answered or not: a choice group is
  // clicked only where none of them shows beside its own (askedHere).
  const asked = (Array.isArray(questions) ? questions : []).filter((f) => f && (kindName(f.kind ?? f.type) === 'radio' || YES_NO_KEYS.includes(f.key) || isProtectedQuestion(f.label)))
    .slice(0, MAX_FIELDS).map((f) => ({ selector: str(f.selector), label: str(f.label) })).filter((q) => q.label);
  const body = `const PLAN = ${JSON.stringify(plan)};
const QUESTIONS_RAW = ${JSON.stringify(asked)};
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
// Whether a choice group (members) still shows the plan's question and no other. It works by:
// 1. taking the region: the largest element around the members that holds no other field, and the elements that any
//    node of the region names by aria-labelledby, wherever those stand (they name the group too);
// 2. requiring a text piece there equal to the plan label (an element's text, a text node or an aria-label; a required
//    mark before or after it aside, links as the read shows them), or, for a question longer than the plan keeps, one
//    whose whole flat text has the plan's questionDigest;
// 3. requiring that no other element there asks another field's question: a text ending in "?" that neither holds nor
//    sits in a piece equal to the plan label, and that is a label, legend or question-classed element, a yes or no
//    question put to the applicant ("Are you ...?", "Will you ...?"), a label naming a control outside the group (for),
//    an element a control outside the group names by aria-labelledby, another plan question, or a text naming a
//    protected family the plan question does not (a hint quoting the plan's question on a page that put another
//    question at the plan's selector leaves the group to the session). A help line such as "Why do we ask?" or CC-305's
//    "How do you know if you have a disability?" is none of these;
// 4. requiring that no question of another choice group or protected field of the plan (QUESTIONS) shows there: one of
//    three words or more anywhere in the region's words, a shorter one ("Gender", "Age") only as a whole piece, never as
//    letters inside another word ("age" in "page").
// The read names a group only by a candidate whose box holds no other field, so its question is such a piece of the
// region. A group whose question the read did not find is named by its own name attribute (or its first member's
// selector, own), so that name is checked.
const OTHER_FIELD = 'input, select, textarea, button, a[href], iframe, summary, [contenteditable], [role=textbox], [role=combobox], [role=radio], [role=checkbox], [role=switch], [role=listbox], [role=spinbutton], [role=slider], [aria-haspopup]';
const LINKS = ${LINKS_RE};
const flatQuestion = ${flatQuestion};
const textDigest = ${textDigest};
const flat = (t) => flatQuestion(t, LINKS);
const norm = ${norm};
const PROTECTED_FAMILIES = ${JSON.stringify(PROTECTED_FAMILIES)};
const NOT_PROTECTED = ${NOT_PROTECTED};
const compiledFamilies = ${compiledFamilies};
const FAMILY_PATTERNS = compiledFamilies(PROTECTED_FAMILIES);
const familiesOf = ${familiesOf};
const QUESTION_ELEMENT = 'label, legend, [class*=label], [class*=question]';
// A question put to the applicant for a yes or no ("Are you a U.S. citizen?", "Will you require sponsorship?"), which
// a field answers; a help line asks why, how or what ("Why do we ask?", "What is a protected veteran?").
const APPLICANT_QUESTION = /^(?:are|is|do|does|did|will|would|have|has|had|can|could|should|was|were|may)\\b/;
// Text as whole words, padded with a space on each side: lower case, links as [link], punctuation as spaces.
const wordsOf = (t) => ' ' + String(t == null ? '' : t).replace(LINKS, '[link]').toLowerCase().replace(/[^\\p{L}\\p{N}]+/gu, ' ').trim() + ' ';
const QUESTIONS = QUESTIONS_RAW.map((q) => ({ selector: q.selector, text: flat(q.label), words: wordsOf(q.label) }));
const isTextNode = (c) => typeof c === 'string' || c.nodeType === 3;
const ownTexts = (n) => [...n.childNodes].filter(isTextNode).map((c) => (typeof c === 'string' ? c : c.textContent));
const elementText = (n) => n.innerText || n.textContent || '';
const labelledTargets = (n) => String(n.getAttribute('aria-labelledby') || '').split(/\\s+/).filter(Boolean).map((id) => byId(n, id)).filter(Boolean);
const askedHere = (members, f, own) => {
  const label = String(f.label == null ? '' : f.label);
  const unread = /^\\(radio group (.*), question not read\\)$/.exec(label.replace(/\\s+/g, ' ').trim());
  if (unread) return unread[1] === own;
  const want = flat(label);
  if (!want) return false;
  const equal = (t) => Boolean(t) && (f.questionDigest ? textDigest(flat(t)) === f.questionDigest : flat(t) === want);
  const holdsOther = (n) => [n, ...n.querySelectorAll(OTHER_FIELD)].some((c) => c.matches(OTHER_FIELD) && !members.some((m) => m === c || m.contains(c) || c.contains(m)) && !(c.tagName === 'INPUT' && String(c.getAttribute('type') || '').toLowerCase() === 'hidden' && !c.getAttribute('name')));
  let region = members[0];
  while (region && !members.every((m) => region.contains(m))) region = region.parentElement;
  if (!region || holdsOther(region)) return false;
  while (region.parentElement && !/^(FORM|BODY|HTML)$/.test(region.parentElement.tagName) && !holdsOther(region.parentElement)) region = region.parentElement;
  const nodes = [region, ...region.querySelectorAll('*')];
  const targets = [...new Set(nodes.flatMap(labelledTargets))].filter((x) => !region.contains(x));
  const elements = [...nodes, ...targets];
  const piecesOf = (n) => [elementText(n), n.getAttribute('aria-label') || '', ...ownTexts(n)].filter((t) => flat(t));
  const holders = elements.filter((n) => piecesOf(n).some(equal));
  if (!holders.length) return false;
  const asks = (n) => squash(elementText(n)).replace(/[\\s*\\u2731]+$/, '').endsWith('?');
  const outsideGroup = (c) => !members.some((m) => m === c || m.contains(c) || c.contains(m));
  const wantFamilies = familiesOf(label);
  const othersQuestion = (n) => {
    const forId = n.tagName === 'LABEL' ? n.getAttribute('for') : '';
    const target = forId ? byId(n, forId) : null;
    if (n.matches(QUESTION_ELEMENT) || APPLICANT_QUESTION.test(squash(elementText(n))) || (forId && (!target || outsideGroup(target)))) return true;
    if (n.id && [...rootOf(n).querySelectorAll('[aria-labelledby]')].some((x) => outsideGroup(x) && String(x.getAttribute('aria-labelledby')).split(/\\s+/).includes(n.id))) return true;
    if (QUESTIONS.some((q) => q.selector !== f.selector && q.text && q.text === flat(elementText(n)))) return true;
    return familiesOf(elementText(n)).some((fam) => !wantFamilies.includes(fam));
  };
  if (elements.some((n) => asks(n) && !equal(elementText(n)) && !holders.some((h) => h.contains(n) || n.contains(h)) && othersQuestion(n))) return false;
  const pieceWords = new Set(elements.flatMap(piecesOf).map(wordsOf));
  const shownWords = wordsOf([...nodes.flatMap(ownTexts), ...targets.map(elementText), ...nodes.map((n) => n.getAttribute('aria-label') || '')].join(' '));
  const wantWords = wordsOf(label);
  const shows = (q) => pieceWords.has(q.words) || (q.words.trim().split(' ').length >= 3 && shownWords.includes(q.words));
  return !QUESTIONS.some((q) => q.selector !== f.selector && q.words.trim() && q.text !== want && !wantWords.includes(q.words) && shows(q));
};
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
    if (!askedHere(members, f, f.selector)) { skip('the group does not show the plan question: check it and click it with the browser tool'); continue; }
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
    if (!askedHere(group, f, el.name || f.selector)) { skip('the group does not show the plan question: check it and click it with the browser tool'); continue; }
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
