// The saved application answers in config/profile.yml (the application_answers block): the keys forms ask for again and
// again, how a single key is checked and set, and a merge that rewrites only that block so everything else the student
// keeps in the file stays byte for byte. Node built-ins plus js-yaml.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as yaml from 'js-yaml';
import { resolvePaths } from './paths.mjs';
// ats-fields.mjs imports this module too; its functions are called only inside functions, after both have loaded.
import { eeoKeyFor, isPostingCountryEntry, isPostingCountryQuestion } from './ats-fields.mjs';
import { RuleError, perApplication, ruleCategoryOf, validateHandling, validateRule } from './shared/answer-rules.mjs';
import { findSavedByCanonical, isProtectedQuestion, questionKind } from './shared/form-answers.mjs';

export const EEO_KEYS = Object.freeze(['gender', 'race_ethnicity', 'hispanic_latino', 'veteran', 'disability', 'pronouns', 'sexual_orientation', 'transgender']);
export const CANONICAL_KEYS = Object.freeze(['work_authorization', 'requires_sponsorship', 'start_date', 'relocation', 'how_did_you_hear', ...EEO_KEYS.map((k) => `eeo.${k}`)]);
// Answers only some forms ask for, so they can be saved and are never listed as missing. languages_spoken holds the
// spoken languages alone, separated by commas.
export const OPTIONAL_KEYS = Object.freeze(['preferred_name', 'current_employer', 'languages_spoken']);

export class ProfileParseError extends Error {
  constructor(reason) {
    super(reason);
    this.name = 'ProfileParseError';
  }
}

export class ProfileAnswerError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ProfileAnswerError';
  }
}

const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const BLOCK_START = /^application_answers:/;

// application_answers parsed from the file text. A parse error, or two application_answers keys, is a ProfileParseError:
// the merge must not guess which copy the student meant.
function parseAnswers(text) {
  let doc;
  try {
    doc = yaml.load(text);
  } catch (err) {
    // js-yaml's message echoes a snippet of the file, which can hold EEO values; keep only the line number.
    throw new ProfileParseError(Number.isInteger(err?.mark?.line) ? `YAML syntax error at line ${err.mark.line + 1}` : 'YAML syntax error');
  }
  if (text.split('\n').filter((l) => BLOCK_START.test(l)).length > 1) throw new ProfileParseError('application_answers appears twice');
  const answers = isMap(doc) ? doc.application_answers : undefined;
  if (answers !== undefined && answers !== null && !isMap(answers)) throw new ProfileParseError('application_answers is not a map');
  return answers ?? {};
}

// The saved answers, or null when config/profile.yml does not exist.
export function readProfileAnswers(root) {
  const file = join(resolvePaths({ root }).configDir, 'profile.yml');
  return existsSync(file) ? parseAnswers(readFileSync(file, 'utf8')) : null;
}

// The patch's items replace the existing ones key by key; eeo is merged item by item. A legacy eeo string (leave-blank,
// ask-each-time) is replaced by a map only when the patch carries eeo items, so a patch without them keeps it.
function mergeMaps(existing, patch) {
  const merged = { ...existing, ...patch };
  if (isMap(patch.eeo)) merged.eeo = { ...(isMap(existing.eeo) ? existing.eeo : {}), ...patch.eeo };
  else if (patch.eeo === undefined && existing.eeo !== undefined) merged.eeo = existing.eeo;
  // Learned questions accumulate one at a time, so a patch adds to the map instead of replacing it.
  if (isMap(patch.questions)) merged.questions = { ...(isMap(existing.questions) ? existing.questions : {}), ...patch.questions };
  // Rules too: saving one category keeps the others.
  if (isMap(patch.rules)) merged.rules = { ...(isMap(existing.rules) ? existing.rules : {}), ...patch.rules };
  // Handling too: saving one category keeps the others.
  if (isMap(patch.handling)) merged.handling = { ...(isMap(existing.handling) ? existing.handling : {}), ...patch.handling };
  return merged;
}

// Line range of the top-level application_answers block. It starts at a column-0 'application_answers:' line (block or
// one-line flow style) and ends before the next column-0 line that is not blank, indented or part of the block; a
// column-0 comment ends it. Blank lines that only separate it from what follows stay outside.
function blockRange(lines) {
  const start = lines.findIndex((l) => BLOCK_START.test(l));
  if (start === -1) return null;
  let end = start + 1;
  while (end < lines.length && /^(\s|$)/.test(lines[end])) end++;
  while (end > start + 1 && /^\r?$/.test(lines[end - 1])) end--;
  return { start, end };
}

// Returns the file text with only the application_answers block replaced by the merged map (appended when absent).
export function mergeProfileAnswers(text, patch) {
  const merged = mergeMaps(parseAnswers(text), patch);
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const dumped = yaml.dump({ application_answers: merged }, { lineWidth: -1, quotingType: '"', noRefs: true }).trimEnd().split('\n');
  const lines = text.split('\n');
  const range = blockRange(lines);
  if (!range) return `${text}${text && !text.endsWith('\n') ? eol : ''}${dumped.join(eol)}${eol}`;
  const replaced = dumped.map((l) => (eol === '\r\n' ? `${l}\r` : l));
  return [...lines.slice(0, range.start), ...replaced, ...lines.slice(range.end)].join('\n');
}

export const valueAt = (answers, key) => (key.startsWith('eeo.') ? (isMap(answers.eeo) ? answers.eeo[key.slice(4)] : undefined) : answers[key]);
export const blank = (v) => v === undefined || v === null || v === '';

// Every canonical key with no usable saved answer. A legacy eeo string saves no item, so all eight eeo keys are listed.
export function needsConfirmation(answers) {
  return CANONICAL_KEYS.filter((key) => blank(valueAt(answers ?? {}, key)));
}

// Checks one key and value from the command line and returns the value as it is stored, or throws a
// ProfileAnswerError that names the key.
export function validateAnswer(key, value) {
  const text = String(value ?? '').trim();
  if (![...CANONICAL_KEYS, ...OPTIONAL_KEYS].includes(key)) throw new ProfileAnswerError(`${key} is not a saved answer; use one of: ${[...CANONICAL_KEYS, ...OPTIONAL_KEYS].join(', ')}`);
  if (!text) throw new ProfileAnswerError(`${key} needs a value`);
  if (key === 'start_date' && !/^(\d{4}-(0[1-9]|1[0-2])|immediately)$/.test(text)) throw new ProfileAnswerError('start_date must be YYYY-MM or immediately');
  if (key === 'relocation' && !['yes', 'no', 'within-locations'].includes(text)) throw new ProfileAnswerError('relocation must be yes, no or within-locations');
  if (key === 'requires_sponsorship') {
    if (!['yes', 'no'].includes(text)) throw new ProfileAnswerError('requires_sponsorship must be yes or no');
    return text === 'yes';
  }
  return text;
}

// The merge patch for one key: eeo.<item> becomes {eeo: {<item>: value}}.
export const patchFor = (key, value) => (key.startsWith('eeo.') ? { eeo: { [key.slice(4)]: value } } : { [key]: value });

// The Education facts cv.md states, as read-only saved keys a form can ask for (source cv): gpa, grad_date, degree,
// major and school from the first entry under an Education heading. A key cv.md does not state is left out, never
// written empty; nothing here is saved to config/profile.yml.
export const CV_EDUCATION_KEYS = Object.freeze(['gpa', 'grad_date', 'degree', 'major', 'school']);
const MONTH = '(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\\.?';
const DATE_RE = new RegExp(`\\b(?:${MONTH}\\s+)?(?:19|20)\\d{2}\\b`, 'gi');
const DEGREE_RE = /\b(?:Bachelor|Master|Associate|Doctor)(?:'s)?(?: of [A-Z][A-Za-z]+(?: [A-Z][A-Za-z]+)?)?|\b(?:B\.?S\.?E?|B\.?A\.?|M\.?S\.?|M\.?A\.?|M\.?Eng\.?|B\.?Eng\.?|Ph\.?D\.?)(?=[\s,]|$)/;

/** cvEducation(cvText) -> { gpa?, grad_date?, degree?, major?, school? } from cv.md's first Education entry. */
export function cvEducation(cvText) {
  const lines = String(cvText ?? '').split('\n');
  const start = lines.findIndex((l) => /^#{1,3}\s.*\beducation\b/i.test(l.replace(/[*_[\]{}.]/g, ' ')));
  if (start < 0) return {};
  const level = lines[start].match(/^#+/)[0].length;
  const end = lines.findIndex((l, i) => i > start && new RegExp(`^#{1,${level}}\\s`).test(l));
  const body = lines.slice(start + 1, end < 0 ? undefined : end);
  const firstAt = body.findIndex((l) => l.trim());
  const nextEntry = body.findIndex((l, i) => i > firstAt && /^#{1,6}\s/.test(l) && /^#{1,6}\s/.test(body[firstAt]));
  const entry = body.slice(firstAt < 0 ? 0 : firstAt, nextEntry < 0 ? undefined : nextEntry).map((l) => l.replace(/[*_]/g, '').trim()).filter(Boolean);
  const text = entry.join('\n');
  const out = {};
  const school = entry[0]?.replace(/^(?:#+|[-*])\s*/, '').split(/\s+[\u2014\u2013|-]\s+|,\s/)[0].trim();
  if (school && /\b(university|college|institute|school|academy)\b/i.test(school)) out.school = school;
  const degree = text.match(DEGREE_RE)?.[0]?.trim();
  if (degree) {
    out.degree = degree;
    const after = text.slice(text.indexOf(degree) + degree.length).match(/^\s*(?:,\s*|in\s+)([A-Z][\w&/ ]+?)(?=\s*(?:[,|\u2014\u2013(]|\bminor\b|$|\n))/m);
    if (after) out.major = after[1].trim();
  }
  const gpa = text.match(/\bGPA\b[:\s]*([0-4]\.\d{1,2})\b|\b([0-4]\.\d{1,2})\s*(?:\/\s*4(?:\.0+)?\s*)?GPA\b/i);
  if (gpa) out.gpa = gpa[1] ?? gpa[2];
  const dates = text.match(DATE_RE);
  if (dates?.length) out.grad_date = dates.at(-1);
  return Object.fromEntries(CV_EDUCATION_KEYS.filter((k) => out[k]).map((k) => [k, out[k]]));
}

// cvEducation of the student's cv.md, or {} when there is none.
export function cvAnswers(root) {
  const file = join(resolvePaths({ root }).root, 'cv.md');
  return existsSync(file) ? cvEducation(readFileSync(file, 'utf8')) : {};
}

// Question text as the answer bank keys it: lowercase, punctuation stripped, whitespace collapsed. Matching is exact on
// this form and never fuzzy, so a saved answer only fills the question it was given for.
export function normalize(question) {
  return String(question ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Fields the student always fills themselves: government ids, payment cards, bank details and sign-in secrets. They are
// never filled, typed or saved in the answer bank, whatever the field label, name or autocomplete hint says.
const SENSITIVE_LABEL = /\b(ssn|social security|seguro social|seguridad social|nss|nuss|social insurance|sin number|national insurance|tax id|taxpayer id|itin|passport (number|no)|drivers? s? ?licen[cs]e (number|no)|credit card|debit card|card number|card no|cvv|cvc|cvv2|security code|(?<!(visa|permit|authori[sz]ation|ead|certification|licen[cs]e|document) )expir(y|ation)( date)?|exp date|bank account|account number|(?<!network )routing (transit|number|no)|(bank|aba) routing|(?<=^|\| )routing(?= \||$)|iban|swift (code|bic)|bic code|sort code|password|passcode|passphrase|pin(?! code))\b/;
// A bank's SWIFT code is written in capitals; Swift the language is not, and a lowercase "swift" stays a skill question.
const SWIFT_BANK = /\bSWIFT\b/;
const SENSITIVE_AUTOCOMPLETE = /^(cc-|.*\s+cc-)|(^|\s)(current-password|new-password|one-time-code)$/;

// Splits camelCase (cardNumber -> card Number) and snake or kebab names into words before normalize.
const wordsOf = (t) => normalize(String(t ?? '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' '));

// True for a field or question the student must fill themselves. field = { label?, name?, type?, autocomplete? } or a
// label. A type=password field is always one.
export function isSensitive(field) {
  const f = typeof field === 'string' ? { label: field } : field ?? {};
  if (String(f.type ?? '').toLowerCase() === 'password') return true;
  const words = [f.label, f.name].map(wordsOf).join(' | ');
  return SENSITIVE_LABEL.test(words) || SWIFT_BANK.test(`${f.label ?? ''} ${f.name ?? ''}`) || SENSITIVE_AUTOCOMPLETE.test(String(f.autocomplete ?? '').toLowerCase().trim());
}

// True for a question text that ends in the mark of an answer given for a US-only posting (ats-fields usPostingQuestion).
export const isUsPostingStamp = (question) => normalize(question).endsWith(' us posting');

// The merge patch that saves one answered form question as its exact answer: under application_answers.questions, or
// for an EEO question under its eeo.<item>. A sensitive question (password, card, bank, government id) and a question
// answered for each application (perApplication: why-us, pay, start date, location preference, relatives, previous
// employment, referral) are refused. Protected questions (citizenship, health, accommodation ...) are saved as exact
// answers; savedProtectedAnswer reuses one only for that exact question, and a rule never answers them. A question about
// the posting's country is saved only under the mark of a US-only posting (session-fill saveAnswer).
export function learn(question, answer) {
  const key = normalize(question);
  const text = String(answer ?? '').trim();
  if (!key) throw new ProfileAnswerError('the question is empty');
  if (isSensitive(question)) throw new ProfileAnswerError(`"${key}" asks for a password, card, bank or government id number; that answer is never saved, you fill it yourself`);
  if (!text) throw new ProfileAnswerError('the answer is empty');
  if (isPostingCountryQuestion(question) && !isUsPostingStamp(question)) throw new ProfileAnswerError(`"${key}" asks about the posting's country, so its answer is saved only from a form whose posting is in the US only`);
  const each = perApplication(question, { value: text });
  if (each) throw new ProfileAnswerError(`"${key}" is answered for each application (${each.reason}); use the answer on this form only`);
  const eeo = eeoKeyFor(question);
  if (eeo && CANONICAL_KEYS.includes(eeo)) return patchFor(eeo, validateAnswer(eeo, text));
  return { questions: { [key]: text } };
}

/**
 * matchQuestionHit(answers, question, field?) -> { value, question, canonical } or undefined. The saved answer keyed by
 * the question's exact normalized text first; when that misses, the saved question with the same canonical screening key
 * (shared findSavedByCanonical, which also checks the form field's type and options when field is given), with canonical
 * true and question the saved wording it came from. Protected and EEO questions never reach that fallback, and a question
 * about the posting's country has no hit on either side: ats-fields savedPostingAnswer reads it with the posting's
 * location. Storage stays keyed by question text.
 */
export function matchQuestionHit(answers, question, field = null) {
  if (isPostingCountryEntry(question)) return undefined;
  const questions = isMap(answers?.questions) ? answers.questions : {};
  const value = questions[normalize(question)];
  if (!blank(value)) return { value, question: normalize(question), canonical: false };
  if (isProtectedQuestion(question) || eeoKeyFor(question)) return undefined;
  const hit = findSavedByCanonical(Object.entries(questions).filter(([, v]) => !blank(v)).map(([q, v]) => ({ question: q, value: v })), question, field);
  // Checked on the hit, not before it: saved answers that disagree must still leave the question open.
  return hit && !isPostingCountryEntry(hit.question) ? { value: hit.value, question: hit.question, canonical: true } : undefined;
}

// The saved answer to exactly this question, or undefined: for a source that names the saved question, where the answer
// to another wording ("not authorized" for "authorized") would pass as this one's. Never one about the posting's country.
export function exactQuestion(answers, question) {
  const value = isMap(answers?.questions) && !isPostingCountryEntry(question) ? answers.questions[normalize(question)] : undefined;
  return blank(value) ? undefined : value;
}

// The saved answer for a question (exact, then canonical-key fallback), or undefined.
export const matchQuestion = (answers, question) => matchQuestionHit(answers, question)?.value;

/**
 * learnRule(category, value, { question, type, options }) -> the merge patch { rules: { [category]: stored } } for one general answer
 * rule the student confirmed. The question the rule came from must not be sensitive, protected, EEO or a trap, and must
 * belong to that category (type and options are the form field's, so a consent box reads as demographic_consent); a ProfileAnswerError names the question (or the category with no question) and the reason.
 */
export function learnRule(category, value, { question, type, options } = {}) {
  const name = question ? `"${normalize(question)}"` : `rule ${category}`;
  if (question) {
    if (isSensitive(question)) throw new ProfileAnswerError(`${name} asks for a password, card, bank or government id number; it never becomes a rule`);
    const eeo = eeoKeyFor(question);
    if (isProtectedQuestion(question) || eeo) throw new ProfileAnswerError(`${name} is an EEO, demographic, health, accommodation or other protected question; it never becomes a rule (answer it on the form yourself)`);
    if (questionKind({ label: question }) === 'trap') throw new ProfileAnswerError(`${name} is a question only you answer each time; it never becomes a rule`);
    const match = ruleCategoryOf(question, { eeo, type, options });
    if (match?.category !== category) throw new ProfileAnswerError(`${name} is not a ${category} question${match ? ` (it reads as ${match.category})` : ''}; save it as an exact answer instead`);
    if (match.about === 'other') throw new ProfileAnswerError(`${name} asks about another organization, agency or subject, not the company you apply to; it never becomes a rule`);
  }
  try {
    return { rules: { [category]: validateRule(category, value) } };
  } catch (err) {
    if (err instanceof RuleError) throw new ProfileAnswerError(`${name}: ${err.reason}`);
    throw err;
  }
}

/**
 * learnHandling(category, { value, how }) -> the merge patch { handling: { [category]: stored } } for how the student
 * wants one kind of per-application question handled: a fixed answer they stated, or an instruction the session
 * follows. validateHandling's refusals become a ProfileAnswerError naming the category.
 */
export function learnHandling(category, { value, how } = {}) {
  try {
    return { handling: { [category]: validateHandling(category, { value, how }) } };
  } catch (err) {
    if (err instanceof RuleError) throw new ProfileAnswerError(`handling ${category}: ${err.reason}`);
    throw err;
  }
}
