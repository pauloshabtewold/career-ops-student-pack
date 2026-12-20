// Shared module. Source of truth: career-ops-student-pack lib/shared/session-answer.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// The check every answer a session records into an approved plan passes: each value names its source from a closed set
// (saved:<key>, profile:<key>, cv, rule:<category>, handling:<category>, user) and must trace to it, so a session can fill leftovers but
// never invent an answer. Sensitive questions are refused; protected and EEO questions take the user's own answer on
// this form or the saved EEO answer for that question (saved:eeo.<item>). cv grounds only a whole word or phrase of 4 or
// more characters found in cv.md, never a yes/no answer and never a trap question (criminal record, current salary).
// Reasons name the field label and the rule broken, never a value. The lookups arrive as arguments.

// ---- Copied verbatim from form-answers.mjs (exports dropped, only the helpers this file uses): shared modules import
// only node: builtins, so each file carries what it needs. Change them in form-answers.mjs first, then copy them here
// unchanged; tests/shared/copied-blocks.test.mjs compares every copied declaration with its source.
const norm = (text) => String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();

const TRAP_Q = /\b(salary history|current (salary|compensation|pay)|previous (salary|compensation|pay)|last salary|criminal|convicted|conviction|felony|misdemeanor|arrested|why did you leave|reason for leaving|fired|terminated|dismissed|let go|gap in (your )?(employment|resume)|employment gap|weakness(es)?|other offers|interviewing (with|elsewhere)|other companies|rate yourself|on a scale of|date of birth|how old|your age|marital|married|pregnan|religio|political|union member|disciplin|polygraph|drug test|credit check)\b/;

const PROTECTED_Q = /\b(gender|sex|sexual|sexuality|transgender|lgbt\w*|queer|race|racial|ethnic\w*|hispanic|latin[oax]|disabilit\w*|disabled|veteran|military status|accommodat\w*|health|medical|pronouns?|age|religion|religious|faith|national origin|nationality|ancestry|caste|citizenship status|date of birth|birth date|dob|itar|ear|export control\w*|deemed export\w*|u s person|us person)\b/;

const isProtectedQuestion = (label) => PROTECTED_Q.test(norm(label));

const DECLINE = /\b(decline|declined|prefer not|do not wish|don t wish|do not want to (answer|say|disclose|self identify|identify)|don t want to (answer|say|disclose)|rather not|choose not to|not to (answer|say|disclose|identify)|not (specified|disclosed)|no answer)\b/;

const NO = /^(no|n|false|not|none|never)\b|^i (am|m|do|will|have|ve) not\b|^i (don|won|haven|wasn|didn) t\b|^(do|will|am|have) not\b/;

const YES = /^(yes|y|true)\b|^i (am|m|do|will|have|ve)\b(?! not\b)/;

const UNSURE = /\b(not sure|unsure|don t know|do not know|not certain|uncertain|no idea)\b/;

const polarity = (text) => (DECLINE.test(text) ? 'decline' : UNSURE.test(text) ? 'unsure' : NO.test(text) ? 'no' : YES.test(text) ? 'yes' : null);

function pickOption(value, options = [], { strict = false } = {}) {
  const want = norm(value);
  const real = options.map((o) => String(typeof o === 'object' && o ? (o.text ?? o.label ?? o.value ?? '') : o).trim()).filter((o) => o && !/^(select|choose|please (select|choose)|--)/i.test(o));
  if (!want || !real.length) return null;
  const exact = real.find((o) => norm(o) === want);
  if (exact) return exact;
  const meaning = polarity(want);
  if (meaning) {
    const hit = real.filter((o) => polarity(norm(o)) === meaning);
    return hit.length === 1 ? hit[0] : null;
  }
  if (strict) return null;
  const contains = real.filter((o) => !polarity(norm(o)) && (norm(o).includes(want) || want.includes(norm(o))));
  return contains.length === 1 ? contains[0] : null;
}

const QUALIFIER = /\b(but|however|except|unless|if|only|pending|until|once|after|conditional\w*|subject|provided|future|later|requir\w*|need\w*|sponsor\w*|visa|with|opt|cpt|f ?1|h ?1b|ead|at this time)\b/;
// Words that negate what follows them in a clause ("without the need for visa sponsorship"); n't is read as not first.
const NEGATION = /^(without|not|no|never|nor)$/;

// The words a question asks about: every word of it, less any word that follows a negation in its clause. "Without the
// need for visa sponsorship" rules sponsorship out, so an option that adds "need" or "sponsorship" adds a condition.
const askedWords = (question) => {
  const asked = new Set();
  const negated = new Set();
  for (const clause of String(question ?? '').toLowerCase().replace(/n['\u2019]t\b/g, ' not').split(/[,.;:?!()]/)) {
    let neg = false;
    for (const w of norm(clause).split(' ')) {
      if (NEGATION.test(w)) neg = true;
      else (neg ? negated : asked).add(w);
    }
  }
  return [...asked].filter((w) => !negated.has(w));
};

function comboPickFits(value, picked, question = '') {
  const want = norm(value);
  const got = norm(picked);
  if (!want || !got) return false;
  if (got === want) return true;
  if (pickOption(value, [picked], { strict: true }) === null) return false;
  const own = new Set([...want.split(' '), ...askedWords(question)]);
  return !QUALIFIER.test(got.split(' ').filter((w) => !own.has(w)).join(' '));
}
// ---- End of the copied block.

export const SOURCE_KINDS = Object.freeze(['saved', 'profile', 'cv', 'rule', 'handling', 'user']);

// parseSource('saved:<key>' | 'profile:<key>' | 'cv' | 'rule:<category>' | 'handling:<category>' | 'user') -> { kind, key } or null.
export function parseSource(text) {
  const s = String(text ?? '').trim();
  if (s === 'cv' || s === 'user') return { kind: s, key: null };
  const m = /^(saved|profile|rule|handling):([^\r\n]{1,300})$/.exec(s);
  return m && m[2].trim() ? { kind: m[1], key: m[2].trim() } : null;
}

const asText = (v) => (typeof v === 'boolean' ? (v ? 'Yes' : 'No') : v === null || v === undefined ? null : String(v));
const fieldName = (field) => JSON.stringify(String(field?.label ?? field?.selector ?? 'field').replace(/\s+/g, ' ').trim().slice(0, 120));
const optionList = (options) => (Array.isArray(options) ? options : []).map((o) => String(typeof o === 'object' && o ? (o.text ?? o.label ?? o.value ?? '') : o).trim()).filter(Boolean);

// True when a looked-up value is the answer given: equal after normalizing, or picking the same option. combo is set for
// a combobox read with no options (a react-select lists them only while its menu is open), whose plan keeps the saved
// text ("US citizen", "decline") for the session to pick by: the option typed is that saved answer when it is the one
// the answer means, the same match apply-gate's kept() accepts (comboPickFits): exact, or a decline or a clear yes or no
// with no added condition ("Yes, but I will require sponsorship" is not a saved "Yes"), or combo.means(text) (the
// caller's work authorization read as Yes). Never a containment guess.
function sameAnswer(found, typed, chosen, options, strict, combo = null) {
  const text = asText(found);
  if (text === null || !norm(text)) return false;
  if (norm(text) === norm(typed) || norm(text) === norm(chosen)) return true;
  if (!options.length && combo) return [text, combo.means?.(text)].some((v) => v && comboPickFits(v, typed, combo.question));
  return options.length > 0 && pickOption(text, options, { strict }) === chosen;
}

const AUTHORIZATION = 'work_authorization';
// Whether a field asks about sponsorship: by its key, or with no work authorization key by a label that names sponsorship
// and no right to work. A saved work authorization answers the opposite question there, so it backs no answer to it.
const asksSponsorship = (field) => field.key === 'requires_sponsorship' || (field.key !== AUTHORIZATION && /\bsponsor\w*/i.test(String(field.label ?? '')) && !/\b(?:authori[sz]\w*|eligib\w*|right to work)\b/i.test(String(field.label ?? '')));

// True when a worded saved work authorization ("No sponsorship needed", "US citizen") grounds the answer given: its own
// text, picked or typed, or on a field keyed work_authorization the Yes or No the caller reads it as
// (lookup.authorization, else its means rule), picked among the options or on a combobox read with none. Never its first
// word: "No sponsorship needed" is no No to "Are you authorized?".
function sameAuthorization(text, { field, typed, chosen, options, combo, lookup }) {
  if (norm(text) === norm(options.length ? chosen : typed)) return true;
  if (field.key !== AUTHORIZATION || !(options.length || combo)) return false;
  const yesNo = lookup.authorization ? lookup.authorization(text) : lookup.means?.(AUTHORIZATION, text);
  if (yesNo !== 'Yes' && yesNo !== 'No') return false;
  return options.length ? pickOption(yesNo, options, { strict: true }) === chosen : comboPickFits(yesNo, typed, field.label);
}

/**
 * checkSessionAnswer({ field, value, source, lookup, eeo }) -> { ok: true, value, source } with value the option text
 * it picks, or { ok: false, reason }. lookup = { saved(key), profile(key), cvText, ruleValue(field), sensitive(field),
 * means(key, text), authorization(text) }; means gives the option a saved answer stands for on a combobox read with no
 * options (the caller's authorizationYesNo), or null; authorization gives the Yes or No a worded work authorization
 * plainly says, or null. eeo is the caller's EEO key for the label.
 */
export function checkSessionAnswer({ field = {}, value, source, lookup = {}, eeo = null } = {}) {
  const name = fieldName(field);
  const refuse = (rule) => ({ ok: false, reason: `${name}: ${rule}` });
  const src = typeof source === 'string' ? parseSource(source) : source && SOURCE_KINDS.includes(source.kind) ? source : null;
  if (!src) return refuse('unknown source; use saved:<key>, profile:<key>, cv, rule:<category>, handling:<category> or user');
  if (lookup.sensitive?.(field)) return refuse('sensitive question; only the user answers it, on the form');
  const guarded = isProtectedQuestion(field.label) || Boolean(eeo);
  // The saved EEO answer to this question is grounded: eeo.<item> must be the item the caller's EEO key names.
  const eeoItem = String(eeo ?? '').replace(/^eeo\./, '');
  const savedEeo = src.kind === 'saved' && Boolean(eeoItem) && src.key === `eeo.${eeoItem}`;
  if (guarded && src.kind !== 'user' && !savedEeo) {
    return refuse("protected question; only the user's answer on this form is taken (source user). An exact saved answer fills by code when the plan is built (fill-plan)");
  }
  const typed = String(value ?? '').trim();
  const options = optionList(field.options);
  let chosen = typed;
  if (options.length) {
    chosen = pickOption(typed, options, { strict: guarded });
    if (chosen === null) return refuse('not one of the options the field offers');
  }
  const kind = String(field.kind ?? field.type ?? '').toLowerCase();
  // The saved answer's meaning is read by the field's own key only: an unkeyed question ("Will you require sponsorship?")
  // read by the saved answer's key (work_authorization) would take "US citizen" as Yes. With no field key only the exact
  // or strict text match counts.
  const combo = kind === 'combobox' && !options.length ? { question: field.label, means: (text) => (field.key ? lookup.means?.(field.key, text) ?? null : null) } : null;
  const max = Number(field.maxlength ?? field.maxLength);
  if (Number.isFinite(max) && max > 0 && chosen.length > max) return refuse(`longer than the field's ${max}-character limit`);
  switch (src.kind) {
    case 'saved':
    case 'profile': {
      const found = lookup[src.kind]?.(src.key);
      if (asText(found) === null) return refuse(`${src.kind}:${src.key} holds no answer`);
      const isAuthorization = src.key.replace(/^application_answers\./, '') === AUTHORIZATION;
      if (isAuthorization && asksSponsorship(field)) return refuse(`${src.kind}:${src.key} does not answer a sponsorship question`);
      const worded = isAuthorization && !['yes', 'no'].includes(norm(asText(found)));
      if (!(worded ? sameAuthorization(asText(found), { field, typed, chosen, options, combo, lookup }) : sameAnswer(found, typed, chosen, options, guarded, combo))) return refuse(`does not match ${src.kind}:${src.key}`);
      break;
    }
    case 'cv': {
      if (TRAP_Q.test(norm(field.label))) return refuse('a question only the user answers (criminal record, salary history and the like); cv is never its source');
      if ([typed, chosen].some((v) => ['yes', 'no', 'decline', 'unsure'].includes(polarity(norm(v))))) return refuse('a yes/no answer is never grounded in cv.md; use the saved answer or the user');
      const cv = ` ${norm(lookup.cvText)} `;
      const hit = [typed, chosen].map(norm).some((v) => v.length >= 4 && cv.includes(` ${v} `));
      if (!hit) return refuse('not found in cv.md as a whole word or phrase of 4 or more characters');
      break;
    }
    case 'rule':
      if (!sameAnswer(lookup.ruleValue?.(field), typed, chosen, options, guarded)) return refuse(`does not match the saved rule ${src.key}`);
      break;
    case 'handling':
      // Only a fixed handling answer the user saved for this category grounds a value; an instruction never does.
      if (!sameAnswer(lookup.handlingValue?.(field, src.key), typed, chosen, options, guarded)) return refuse(`does not match the saved handling ${src.key}`);
      break;
    default:
      if (!chosen) return refuse('empty answer');
  }
  return { ok: true, value: chosen, source: src };
}

/**
 * markSession(plan, labels, at) -> a new plan whose session is { changed: true, at, fields }: the labels of every field
 * a session write changed, never values. A previous session.commit is dropped, so an approval given before this write
 * no longer covers the plan; the submit side reads only this key.
 */
export function markSession(plan, labels = [], at) {
  const fields = [];
  for (const raw of [...(plan?.session?.fields ?? []), ...labels]) {
    const label = String(raw ?? '').replace(/\s+/g, ' ').trim();
    if (label && !fields.includes(label)) fields.push(label);
  }
  return { ...plan, session: { changed: true, at, fields } };
}
