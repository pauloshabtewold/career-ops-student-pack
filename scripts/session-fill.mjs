#!/usr/bin/env node
// Session fill of an approved batch: the plan carries what code answers (saved answers, rules, the salary rule, the
// resume and letter files), and the session in apply mode, filling the form in the student's own Chrome with the
// browser tools, records every value it enters here, grounded in the student's own files, so the plan holds each value
// on the form. It never types, clicks or submits: the session types, and the submit gate owns the per-item OK and the
// click. Every write that changes a value marks plan.session (changed, at, field labels) and drops any earlier
// plan.session.commit, so a form the session changed is shown to the student again before it goes.
// Usage: session-fill.mjs leftovers --batch-id ID [--item N] [--merged] [--json]
//        session-fill.mjs saved-answers --batch-id ID [--item N]
//   saved-answers, for when the student says an answer is already saved: per item, each blank required field with the
//   saved answer that answers it (saved key, saved text, the option it takes, and the --source answer accepts for it),
//   or why none does; then the consent boxes the plan lists. Read only. The text and option are printed only for the work
//   authorization, sponsorship, highest education, internship term and how-did-you-hear questions; for any other saved
//   answer it names only the saved key. A value the answer check refuses is never shown, except the picked season of the
//   internship term, for the student to confirm.
//        session-fill.mjs answer --batch-id ID --item N --field SELECTOR --value V --source S [--label L] [--kind K]
//        session-fill.mjs answer --batch-id ID --all-items --label L --value V --source S
//   leftovers --merged lists each blank required question once for the whole batch, grouped by its canonical key
//   (shared canonicalQuestionKey, else its normalized label), with the items that hold it; protected, trap and
//   per-application questions (why-us, open, a handling category) stay per item. answer --all-items records one answer
//   into every item holding that question's group, each through answer's own checks. A saved:<key> source whose saved
//   question asks something else than the field (shared savedKeyFits) is refused (exit 3).
//        session-fill.mjs save --question Q --value V [--url URL]
//        session-fill.mjs rule <category> <value> --yes [--question Q] | rules
//        session-fill.mjs handle <category> (--value V | --how H) --yes
//   handle saves how the user wants one kind of per-application question handled (why_us, salary, start_date,
//   location_preference, relatives, previously_employed, referral, how_heard): a fixed answer code fills (source
//   handling:<category>; salary, start_date, location_preference, how_heard), an instruction the session follows
//   (why_us, salary, start_date, location_preference) or "ask" (relatives, previously_employed, referral: ask each time).
//   save keeps a stable answer and refuses a per-application one (shared saveDecision, exit 2). answer with source user
//   follows saveDecision for that answer: a stable answer is saved as the exact answer with no question asked, a
//   per-application kind with no saved handling asks the student once how to handle that kind (saved with handle), and
//   one whose handling is saved is for this form only. A protected or never-stored answer is for the form only and is
//   never saved automatically: a protected one is saved as an exact answer only when the student asks (save). A work
//   authorization or sponsorship question about the posting's country (lib/ats-fields.mjs isPostingCountryQuestion) is
//   saved only from a plan whose location is US only, and read only on such a plan; on any other plan answer takes source
//   user alone and save refuses it. When
//   lib/shared/answer-rules.mjs exports no saveDecision, one notice line names it and save, rule and change are offered.
//        session-fill.mjs letter --batch-id ID --item N | resume --batch-id ID --item N | draft --batch-id ID --item N
//   leftovers lists, per item, the required fields still blank (kind, options as quoted data, protected or trap flag,
//   rule category and whether that rule is saved, and what happens to the answer: saved, a handling to ask once, this
//   application only, or form only) and each cover slot with no letter, in one message the session asks all at once;
//   never a value. answer records one value after the grounding check (source saved:<key>, profile:<key>, cv, rule:<category>
//   or user); a selector the plan does not hold is added with --label (and --kind, default text). save keeps an exact
//   answer for one question; rule saves a general answer for a category, only after the student said yes to it (--yes).
//   letter writes a missing cover letter through cover.mjs, resume names the upload First_Last_resume.pdf, draft writes
//   the why-us and open answers through fill-plan's drafting and checks.
//        session-fill.mjs read-script [--batch-id ID --item N] | import-read --read FILE (--url URL | --batch-id ID --item N [--page P [--again]]) [--yes]
//        session-fill.mjs upload-hook --batch-id ID --item N | upload-hook --remove
//   upload-hook prints the page script for an application dialog that shows no file input: it clicks the dialog's one
//   "Upload resume" button and catches the file input that makes, tagged for this item, so file_upload can fill it
//   (lib/upload-hook.mjs); --remove prints the script that undoes it once the step is recorded.
//        session-fill.mjs page-script <batchId> <item> | change <batchId> <item> --label Q --value V [--save exact | --save rule --category C --yes | --save handle --category C --yes]
//   page-script prints the code-first in-page fill of the plan's values (text, textarea, select, radio, checkbox, and an
//   ARIA combobox or listbox picker, which is clicked only on an option equal to the plan value; the only other click is
//   on a checkbox or radio input whose state must change, never a file); fill-summary <batchId> <item> --read FILE prints
//   what that script's JSON result filled and left, a picker with no equal option as 'left for you: <label>', and keeps the
//   pickers it picked in the plan (scriptPicked) for apply-gate record (a plan with a picker gives a chunked script that returns
//   {"pending":true} until its fill ends, then its result in numbered parts: FILE holds every result, one per line, and a
//   part missing or only {"pending":true} is refused with exit 2); change applies a new answer the user gave to the plan, and with --save to the saved
//   answer or rule.
//   read-script prints the page script the session runs in the user's Chrome to read the open form (read only);
//   import-read saves its JSON output as the posting's form read, which fill-plan builds the plan's fields from; a plan
//   prepared before its form was read is filled in the session from the page and session-fill answer.
//   A read whose address is on the posting's site but names none of its job ids (another posting's form) is refused
//   (exit 3) unless --yes says the user confirmed that address is this posting's form.
//   answer, save, rule, handle and change also take --input FILE: a JSON object with label, question, value, how and field, read in
//   place of those flags (rule takes its value from it), so text from a page never has to go into a shell command.
// The first session write of a plan keeps a copy as <item>.json.bak-session, never overwritten afterwards.
// Exit 0 done (including a no-op), 1 no batch or plan file (or no config/profile.yml), 2 usage or a refused save, rule or handling (a sensitive or per-application question included)
// (nothing written), 3 refused answer or a missing resume file (plan unchanged), 4 held (cover letter or draft not
// written; the label stays in plan.unknown with its reason).
import { copyFileSync, existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import * as yaml from 'js-yaml';
import { UsageError, isMain, parseArgs, runCli } from '../lib/args.mjs';
import { AUTHORIZATION_KEY, COVER_TEXT_KEY, EDUCATION_KEY, FIELDS_DIR, PROFILE_FIELD_KEYS, SALARY_KEY, SEASON_KEY, SENSITIVE_KEY, SPONSORSHIP_KEY, asksPostingCountry, atsOf, authorizationYesNo, eeoKeyFor, formFieldsFile, isPostingCountryEntry, isPostingCountryQuestion, knownLabelKey, legalExtras, legalQuestion, mapField, mapForm, pickEducation, pickLegal, sameLegalQuestion, savedPostingAnswer, usKeyOf, usPostingQuestion } from '../lib/ats-fields.mjs';
import { answerLocation } from '../lib/ats-boards.mjs';
import { usOnlyLocation } from '../lib/jd-rules.mjs';
import { readBatch } from '../lib/batch-file.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { runHeadless, usageCapStatus } from '../lib/headless.mjs';
import { load as loadJd } from '../lib/jd-store.mjs';
import { cleanJobText } from '../lib/posting-guard.mjs';
import { isOn, readOverrides } from '../lib/levers.mjs';
import { ProfileAnswerError, ProfileParseError, exactQuestion, isSensitive, learn, learnHandling, learnRule, mergeProfileAnswers, normalize, readProfileAnswers, valueAt } from '../lib/profile-answers.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { uploadHookScript, uploadRemoveScript, uploadTag } from '../lib/upload-hook.mjs';
import { writeAtomic } from '../lib/tsv.mjs';
import * as answerRules from '../lib/shared/answer-rules.mjs';
import { commonPhrases } from '../lib/shared/application-writing.mjs';
import { COMPANY_SPECIFIC_KEYS, addMatches, canonicalQuestionKey, groupKeyOf, isProtectedQuestion, isSalaryQuestion, mergeLeftovers, otherWords, questionKind, readLimit, resumeFileName, savedKeyRefusal } from '../lib/shared/form-answers.mjs';
import { coverFileName } from '../lib/shared/app-package.mjs';
import { EXIT_WAIT, renderLetter } from './build-resume.mjs';
import { canReuseProtected } from '../lib/shared/protected-answer.mjs';
import { otherPostingForm } from '../lib/shared/form-url.mjs';
import { isTicked, savedPageUrl } from './apply-gate.mjs';
import { fillableNow, isDialogPlan, isResumePick, mergeDialogStep, withoutResumePicks } from '../lib/dialog-steps.mjs';
import { formReadFromPage, openRequiredGroups, pageFillScript, pageReadFormScript } from '../lib/shared/page-read-form.mjs';
import { assembleSaved } from '../lib/shared/page-capture.mjs';
import { checkSessionAnswer, markSession, parseSource } from '../lib/shared/session-answer.mjs';
import { remainingCalls } from '../lib/shared/usage-cap.mjs';
import { ensureBaseLetter, personalTies, writeCover, writingRules } from './cover.mjs';
import { runReview } from './review-app.mjs';
import { answerContext, namesCompany, planFieldsFromRead, previousLetters, resolveFields, referralFor, sessionDraft } from './fill-plan.mjs';

const { HANDLING_CATEGORIES, RULE_CATEGORIES, handlingCategoryOf, questionNotRead, readHandling, readRules, ruleAnswer, ruleCategoryOf, ruleProblems } = answerRules;

export const EXIT = Object.freeze({ ok: 0, missing: 1, usage: 2, refused: 3, held: 4 });
// The one line shown when the shared answer-rules module exports no saveDecision (the guided-fill thread owns it).
export const NO_SAVE_DECISION = 'saveDecision not exported by lib/shared/answer-rules.mjs: use session-fill save, rule or change';
// saveDecision from the shared module, or from deps.answerRules (a test stub); null when it is not exported.
const saveDecisionOf = (deps = {}) => {
  const fn = (deps.answerRules ?? answerRules).saveDecision;
  return typeof fn === 'function' ? fn : null;
};
export const BACKUP_SUFFIX = '.bak-session';
const OPTIONS_SHOWN = 10;
const OPTION_CHARS = 60;

export const planFile = (dataDir, batchId, item) => join(dataDir, 'fill-plans', batchId, `${item}.json`);
const flat = (text, max = 300) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
// A value that agrees: a ticked box (Yes, true, on, checked) or an agreeing option (I consent, I agree, I accept).
const AGREES = /^(yes|true|on|checked|accept|i (consent|agree|accept))\b/i;
const empty = (v) => v === undefined || v === null || v === '';

function readProfileDoc(paths) {
  const file = join(paths.configDir, 'profile.yml');
  if (!existsSync(file)) return {};
  try {
    return yaml.load(readFileSync(file, 'utf8')) ?? {};
  } catch {
    return {};
  }
}

const readCv = (paths) => (existsSync(join(paths.root, 'cv.md')) ? readFileSync(join(paths.root, 'cv.md'), 'utf8') : '');

// The plan of one batch item, the batch line's plan path first: { file, plan, line } or null when the batch, its line or
// the plan file is missing.
export function loadItem(paths, batchId, item) {
  const line = readBatch(paths.dataDir, batchId)?.items?.[item - 1];
  const file = [line?.plan, planFile(paths.dataDir, batchId, item)].find((f) => f && existsSync(f)) ?? null;
  if (!line || !file) return null;
  return { file, plan: JSON.parse(readFileSync(file, 'utf8')), line };
}

// One backup per plan, taken before the first session write and never replaced, so the plan as the batch approved it
// can always be put back.
function backupOnce(file) {
  if (!existsSync(`${file}${BACKUP_SUFFIX}`)) copyFileSync(file, `${file}${BACKUP_SUFFIX}`);
}

// <item>-fields.md beside the plan: where each field's value came from, never the value (EEO answers and phone numbers
// must not reach a file the student forwards).
export const fieldTableFile = (file) => file.replace(/\.json$/, '-fields.md');
export function fieldTable(plan) {
  const rows = (plan.fields ?? []).filter((f) => f.selector && f.key !== SENSITIVE_KEY).map((f) => {
    const from = f.slot ? `file (${f.slot})` : empty(f.value) ? 'empty' : f.source ?? (f.drafted ? 'drafted' : f.key ? `saved ${f.key}` : 'filled by code');
    return `| ${flat(f.label || f.selector, 120).replace(/\|/g, '/')} | ${from} |`;
  });
  return [`# Fields: ${flat(plan.company)} | ${flat(plan.role)}`, '', '| Field | Value from |', '|---|---|', ...rows, ''].join('\n');
}

function writePlan(file, plan) {
  writeAtomic(file, `${JSON.stringify(plan, null, 2)}\n`);
  writeAtomic(fieldTableFile(file), fieldTable(plan));
}

const withNote = (plan, note) => ({ ...plan, notes: [...(plan.notes ?? []).filter((n) => n !== note), note] });
const dropUnknown = (plan, label) => ({ ...plan, unknown: (plan.unknown ?? []).filter((l) => l !== label) });
const addUnknown = (plan, label) => ({ ...plan, unknown: [...new Set([...(plan.unknown ?? []), label])] });
const eeoOf = (field) => (String(field.key ?? '').startsWith('eeo.') ? field.key : eeoKeyFor(field.label, field.type));
const isTextBox = (f) => ['text', 'textarea', ''].includes(String(f.type ?? '').toLowerCase());

// A cover slot of the plan: the cover file upload, else a text box asking for a cover letter.
const coverSlot = (plan) => (plan.fields ?? []).find((f) => f.slot === 'cover') ?? (plan.fields ?? []).find((f) => !f.slot && isTextBox(f) && (f.key === COVER_TEXT_KEY || questionKind(f) === 'cover')) ?? null;
function slotHoldsLetter(plan, slot) {
  if (slot.slot !== 'cover') return !empty(slot.value);
  const up = (plan.uploads ?? []).find((u) => u.selector === slot.selector);
  // Only a rendered PDF counts: a plain-text letter left by an older plan is replaced with the PDF.
  return [up?.path, slot.value].some((p) => typeof p === 'string' && /\.pdf$/i.test(p) && existsSync(p));
}

function flagOf(field, eeo) {
  if (questionNotRead(field)) return 'protected: question not read, only you answer it on this form';
  if (eeo || isProtectedQuestion(field.label)) return canReuseProtected(field.label) && !eeo ? 'protected: answer on this form' : 'protected: never reused';
  return questionKind(field) === 'trap' ? 'trap: only you answer it' : null;
}

// What happens to the student's answer to one leftover, with no value: 'saved' (a stable answer, saved when given),
// 'ask-handling' (ask once how to handle its kind), 'this-only' (its saved handling applies), 'form-only' (a protected
// or never-stored question: not saved automatically), 'posting-only' (it asks about the posting's country, and its
// location does not read as US only: never saved nor merged with another item), or 'save-rule-change' when saveDecision is not exported.
function offerOf(field, flag, { plan, handling, decide }) {
  if (flag?.startsWith('protected') || isSensitive({ label: field.label, name: field.name, type: field.type })) return { offer: 'form-only' };
  if (asksPostingCountry(field) && !usOnlyLocation(answerLocation(plan))) return { offer: 'posting-only' };
  if (!decide) return { offer: 'save-rule-change' };
  const d = decide({ label: field.label, type: field.type, options: field.options, questionRead: field.questionRead, value: 'answer', company: plan.company, handling });
  return d.action === 'refused' ? { offer: 'form-only' } : { offer: d.action, ...(d.category ? { offerCategory: d.category } : {}) };
}

// One leftover line's data: what the session must still answer, with no value. The plan gives its company and location.
function leftoverOf(field, rules, plan, handling = {}, decide = null) {
  const eeo = eeoOf(field);
  const options = (Array.isArray(field.options) ? field.options : []).map((o) => flat(typeof o === 'object' && o ? (o.text ?? o.label ?? o.value) : o, OPTION_CHARS));
  const match = ruleCategoryOf(field.label, { type: field.type, eeo, options: field.options, company: plan.company });
  // A company-tied question about another organization, or not said to be about this company, has no rule.
  const rule = match && (!match.about || match.about === 'this') ? match : null;
  return {
    label: flat(field.label || field.selector), selector: field.selector ?? null, kind: field.type ?? 'text', required: Boolean(field.required), optionCount: options.length, options: options.slice(0, OPTIONS_SHOWN),
    // A list the read cut short: its full length, and how many of its options were read.
    ...(field.optionsCut === true && Number(field.optionCount) > options.length ? { optionsCut: true, optionCount: Number(field.optionCount), optionsRead: options.length } : {}),
    flag: flagOf(field, eeo), rule: rule?.category ?? null, ruleSaved: Boolean(rule && rules[rule.category]),
    ...handlingOf(field, handling, rule),
    ...offerOf(field, flagOf(field, eeo), { plan, handling, decide }),
  };
}

// The handling category of a leftover and whether one is saved ('value' a fixed answer, 'how' an instruction, 'ask'
// ask on each form), never the saved text. A how-did-you-hear question the heard_about rule covers lists only the
// rule, not how_heard handling as well.
function handlingOf(field, handling, rule = null) {
  const category = field.label && rule?.category !== 'heard_about' ? handlingCategoryOf(field.label, { type: field.kind ?? field.type }) : null;
  const entry = category ? handling[category] : null;
  return { handling: category, handlingSaved: entry ? (entry.ask ? 'ask' : entry.how ? 'how' : 'value') : null };
}

// The required fields still blank that are not slots, file pickers or hand-offs (never an optional one, never a sensitive
// one), each plan.unknown question with no field of its own, and the cover slot with no letter.
// decide is saveDecision, or null when the shared module does not export it.
const leftoverFields = (plan) => {
  const handoff = new Set([...(plan.handoff ?? []), ...(plan.blocked ?? [])]);
  return (plan.fields ?? []).filter((f) => !f.slot && String(f.kind ?? f.type ?? '').toLowerCase() !== 'file' && f.key !== SENSITIVE_KEY && !handoff.has(f.label) && f.required && empty(f.value) && (f.label || f.selector));
};

// Each required checkbox group ("check all that apply") none of whose boxes the plan answers Yes: one question with every
// box and its selector, since no single box is required. It has no selector of its own and is never saved or answered for
// several items at once: the answer is the boxes the student names, each recorded on its own selector.
const groupLeftovers = (plan) => openRequiredGroups(plan.fields, (f) => f.checked === true || isTicked(f.value)).map(({ label, options, boxes }) => ({
  label: flat(label), selector: null, kind: 'checkbox group', required: true, optionCount: options.length, options: options.map((o) => flat(o, OPTION_CHARS)), boxes,
  flag: flagOf({ label, type: 'checkbox' }, eeoKeyFor(label, 'checkbox')), rule: null, ruleSaved: false, handling: null, handlingSaved: null, offer: 'form-only',
}));
const boxList = (r) => r.boxes.map((b) => `${JSON.stringify(flat(b.label, OPTION_CHARS))} [${b.selector}]`).join(', ');

export function leftoversOf(plan, rules = {}, handling = {}, decide = null) {
  const fields = leftoverFields(plan);
  const rows = [...fields.map((f) => leftoverOf(f, rules, plan, handling, decide)), ...groupLeftovers(plan)];
  // A plan.unknown question with no field of its own has no required flag to read, so it is asked rather than missed;
  // a label that belongs to an optional field stays blank.
  const labels = new Set((plan.fields ?? []).map((f) => f.label));
  for (const label of plan.unknown ?? []) if (!labels.has(label)) rows.push(leftoverOf({ label }, rules, plan, handling, decide));
  const slot = coverSlot(plan);
  const cover = slot && !slotHoldsLetter(plan, slot) ? { label: flat(slot.label || slot.selector), kind: slot.slot === 'cover' ? 'file upload' : 'text box', required: Boolean(slot.required) } : null;
  return { rows, cover };
}

// The only questions whose saved answer is printed: work authorization and sponsorship (the plain US question), highest
// education, the internship term and how the student heard of the job. An allow-list, since no list names every private
// question; any other saved answer is named by its key alone.
const PRINTED_KEYS = new Set([EDUCATION_KEY, SEASON_KEY, 'how_did_you_hear']);
function printsAnswer(field) {
  const legal = legalQuestion(field);
  if (legal) return !legalExtras(legal, field.label);
  return field.key ? PRINTED_KEYS.has(field.key) : canonicalQuestionKey(field.label) === 'how_heard';
}

// The --source values a code answer could be recorded from, most specific first: the source resolveFields gave it
// (rule X, handling X, or the reworded saved question), each saved name of its key, then the exact saved question.
function sourcesFor(resolved, key, label) {
  const src = String(resolved.source ?? '');
  const out = /^(rule|handling) /.test(src) ? [src.replace(' ', ':')] : [];
  if (resolved.reusedFrom) out.push(`saved:questions.${resolved.reusedFrom}`);
  if (key) out.push(...(PROFILE_FIELD_KEYS[key] ?? [usKeyOf(key)]).map((name) => `saved:${name}`));
  out.push(`saved:questions.${normalize(label)}`);
  return [...new Set(out)];
}

/**
 * savedAnswersOf({ paths, plan, answers, deps }) -> { rows, consents, unplanned } for one item's blank required fields.
 * Each field is answered the way fill-plan would answer it now (its plan key, else the key its label maps to today, so
 * a plan built before a key existed is covered), and a value is a match only when answer's own check accepts it from a
 * source, so every printed match can be recorded as printed. The value is returned only for the questions printsAnswer
 * names, never for an EEO, protected or trap one; any other saved answer gives only the name of its source (in why).
 * found holds the one refused value shown, a picked season.
 * rows: { label, selector, match: { source, key, value, option } | null, found, why }.
 */
export async function savedAnswersOf({ paths, plan, answers = {}, deps = {} }) {
  const { config, learnedOn, ctx } = await answerContext({ paths, plan });
  const lookup = lookupFor({ paths, plan, answers, config });
  const rows = leftoverFields(plan).map((f) => {
    const ask = (why, found = null) => ({ label: flat(f.label || f.selector), selector: f.selector ?? null, match: null, found, why });
    const type = f.kind ?? f.type ?? 'text';
    const blankField = { ...f, type, value: undefined, source: undefined };
    const key = f.key ?? mapForm([blankField], { url: plan.url, dataDir: paths.dataDir, learnedOn: deps.learnedOn ?? learnedOn }).fields[0].key;
    const info = leftoverOf(f, ctx.rules, plan, ctx.handling);
    const why = [info.flag, info.handling ? `handling ${info.handling} ${info.handlingSaved ? 'saved' : 'not saved'}` : null].filter(Boolean).join('; ');
    if (key === SALARY_KEY || isSalaryQuestion(f.label)) return ask(why || 'a salary expectation is not a saved answer');
    const [resolved] = f.label ? resolveFields({ url: plan.url, fields: [{ ...blankField, key }] }, ctx).fields : [];
    if (!resolved || empty(resolved.value)) return ask(why || 'no saved answer answers it');
    const sources = sourcesFor(resolved, key, f.label);
    const source = sources.find((s) => !savedKeyRefusal(f.label, parseSource(s), 'the student') && checkAnswer({ paths, config }, plan, f, resolved.value, s).ok);
    const eeo = eeoOf(f) ?? (String(key ?? '').startsWith('eeo.') ? key : null);
    if (source) {
      const parsed = parseSource(source);
      if (eeo || info.flag || !printsAnswer({ ...f, key })) return ask(`a saved answer exists (${parsed.key}) and is not printed here; ask the student and record their answer with --source ${source}`);
      const saved = parsed.kind === 'saved' ? lookup.saved(parsed.key) : null;
      const value = saved === null ? null : flat(typeof saved === 'boolean' ? (saved ? 'Yes' : 'No') : saved, 120);
      return { ...ask(null), match: { source, key: parsed.key, value, option: flat(resolved.value, 120) } };
    }
    if (eeo || isProtectedQuestion(f.label)) return ask(why || "protected question: only the student's answer on this form is taken");
    if (key === SEASON_KEY) return ask('the answer check accepts it from no saved source', flat(resolved.value, 120));
    return ask('a saved value exists that the answer check does not accept for this question; it is not printed here, ask the student');
  });
  for (const g of groupLeftovers(plan)) rows.push({ label: g.label, selector: null, match: null, found: null, why: `one or more boxes to tick: ${boxList(g)}` });
  const labels = new Set((plan.fields ?? []).map((f) => f.label));
  const unplanned = (plan.unknown ?? []).filter((l) => !labels.has(l)).map((l) => flat(l));
  const consents = (plan.consents ?? []).map((c) => ({ label: flat(c.label || c.selector), selector: c.selector ?? null }));
  return { rows, consents, unplanned };
}

async function savedAnswers({ paths, flags, say, deps }) {
  const batch = readBatch(paths.dataDir, flags.batchId);
  if (!batch) {
    say(`session-fill: no batch ${flags.batchId}`);
    return EXIT.missing;
  }
  const answers = readProfileAnswers(paths.root) ?? {};
  const items = flags.item ? [flags.item] : batch.items.map((_, i) => i + 1);
  say('session-fill: saved answers for the blank required fields. Record each match with session-fill.mjs answer and the --source shown, then fill it; ask the student only the rest');
  for (const item of items) {
    const got = loadItem(paths, flags.batchId, item);
    if (!got) {
      say(`session-fill: no plan for item ${item} of ${flags.batchId}`);
      return EXIT.missing;
    }
    const { rows, consents, unplanned } = await savedAnswersOf({ paths, plan: got.plan, answers, deps });
    const at = (x) => `${JSON.stringify(x.label)}${x.selector ? ` [${x.selector}]` : ''}`;
    say(`item ${item} (${flat(got.plan.company)} | ${flat(got.plan.role)}): ${rows.filter((r) => r.match).length} of ${rows.length} blank required field(s) answered by a saved answer`);
    for (const r of rows) {
      if (r.match) say(`  match ${at(r)}: ${r.match.value === null ? r.match.source : `saved ${r.match.key} = ${JSON.stringify(r.match.value)}`} -> ${JSON.stringify(r.match.option)}; record with --source ${r.match.source}`);
      else if (r.found !== null) say(`  ask ${at(r)}: saved answers point to ${JSON.stringify(r.found)}, but ${r.why}; read it to the student and record their answer with --source user`);
      else say(`  ask ${at(r)}: ${r.why}`);
    }
    for (const label of unplanned) say(`  ask ${JSON.stringify(label)}: no field of its own in the plan`);
    for (const c of consents) say(`  consent ${at(c)}: listed in the plan's consents; tick it, the summary names it before submit`);
  }
  return EXIT.ok;
}

const OFFER_TEXT = {
  saved: 'saved when you answer (a stable answer)',
  'ask-handling': 'I ask once how to handle this kind of question, then save that',
  'this-only': 'this application only (your saved handling applies)',
  'form-only': 'this form only; not saved automatically (a protected answer is saved only if you ask)',
  'posting-only': "this application only; it asks about the posting's country, and the pack cannot tell from its location that it is in the US only, so it is not saved",
  'save-rule-change': 'offer session-fill save, rule or change',
};

function leftovers({ paths, flags, say, deps }) {
  const batch = readBatch(paths.dataDir, flags.batchId);
  if (!batch) {
    say(`session-fill: no batch ${flags.batchId}`);
    return EXIT.missing;
  }
  const answers = readProfileAnswers(paths.root) ?? {};
  const rules = readRules(answers);
  const handling = readHandling(answers);
  const decide = saveDecisionOf(deps);
  const items = flags.item ? [flags.item] : batch.items.map((_, i) => i + 1);
  const out = [];
  for (const item of items) {
    const got = loadItem(paths, flags.batchId, item);
    if (!got) {
      say(`session-fill: no plan for item ${item} of ${flags.batchId}`);
      return EXIT.missing;
    }
    out.push({ item, company: got.plan.company, role: got.plan.role, ...leftoversOf(got.plan, rules, handling, decide) });
  }
  if (flags.merged) return mergedLeftovers({ out, batchId: flags.batchId, json: flags.json, decide, say });
  if (flags.json) {
    say(JSON.stringify(decide ? out : { notice: NO_SAVE_DECISION, items: out }));
    return EXIT.ok;
  }
  if (!decide) say(`session-fill: ${NO_SAVE_DECISION}`);
  say('session-fill: ask the student every blank required field below in one message; optional fields stay blank');
  for (const it of out) {
    say(`item ${it.item} (${flat(it.company)} | ${flat(it.role)}): ${it.rows.length} required field(s) to answer${it.cover ? ', 1 cover letter' : ''}`);
    for (const r of it.rows) {
      const cut = r.optionsCut ? ` (the list was cut: the read holds only its first ${r.optionsRead}, so the answer may be past them; search the list on the page)` : '';
      const opts = r.boxes ? `; record a Yes on each box they name: ${boxList(r)}` : r.optionCount ? `; ${r.optionCount} option(s)${cut}: ${r.options.map((o) => JSON.stringify(o)).join(', ')}${r.optionCount > r.options.length ? ', ...' : ''}` : '';
      const rule = r.rule ? `; rule ${r.rule} ${r.ruleSaved ? 'saved' : 'not saved'}` : '';
      const handled = r.handling ? `; handling ${r.handling} ${r.handlingSaved === 'how' ? 'saved (instruction)' : r.handlingSaved === 'ask' ? 'saved (ask each time)' : r.handlingSaved === 'value' ? 'saved' : 'not saved'}` : '';
      const offer = `; answer: ${OFFER_TEXT[r.offer]}${r.offerCategory ? ` (${r.offerCategory})` : ''}`;
      say(`  ${JSON.stringify(r.label)}${r.selector ? ` [${r.selector}]` : ''}: ${r.kind}, ${r.required ? 'required' : 'optional'}${opts}${r.flag ? `; ${r.flag}` : ''}${rule}${handled}${offer}`);
    }
    if (it.cover) say(`  cover letter: ${JSON.stringify(it.cover.label)} (${it.cover.kind}, ${it.cover.required ? 'required' : 'optional'}): session-fill.mjs letter --batch-id ${flags.batchId} --item ${it.item}`);
  }
  return EXIT.ok;
}

function mergedLeftovers({ out, batchId, json, decide, say }) {
  const merged = mergeLeftovers(out);
  if (json) {
    say(JSON.stringify(decide ? merged : { notice: NO_SAVE_DECISION, ...merged }));
    return EXIT.ok;
  }
  if (!decide) say(`session-fill: ${NO_SAVE_DECISION}`);
  say('session-fill: ask the student each question below once for the whole batch; per-application questions are listed per item');
  for (const g of merged.groups) {
    const opts = g.options?.length ? `; options: ${g.options.map((o) => JSON.stringify(o)).join(', ')}` : '';
    say(`  ${JSON.stringify(g.label)}: ${g.kind}${opts}; items ${g.items.join(', ')}: one answer with session-fill.mjs answer --batch-id ${batchId} --all-items --input <file> --source user`);
  }
  for (const it of merged.perItem) {
    say(`item ${it.item} (${flat(it.company)} | ${flat(it.role)}): ${it.rows.length} question(s) for this application only${it.cover ? ', 1 cover letter' : ''}`);
    for (const r of it.rows) say(`  ${JSON.stringify(r.label)}${r.selector ? ` [${r.selector}]` : ''}: ${r.kind}${r.boxes ? `; record a Yes on each box they name: ${boxList(r)}` : ''}${r.flag ? `; ${r.flag}` : ''}${r.handling ? `; handling ${r.handling}` : ''}; answer: ${OFFER_TEXT[r.offer]}`);
    if (it.cover) say(`  cover letter: ${JSON.stringify(it.cover.label)}: session-fill.mjs letter --batch-id ${batchId} --item ${it.item}`);
  }
  return EXIT.ok;
}

// answer --all-items: the one answer goes into each item's blank required field of the same group, through answerItem
// (its grounding check per item); a user answer is saved at most once. Exit 1 when no item holds that question, else the
// highest exit of the items.
async function answerAllItems({ paths, flags, config, deps = {}, now, say }) {
  for (const k of ['batchId', 'label', 'value', 'source']) if (flags[k] === undefined) throw new UsageError(`answer --all-items needs --batch-id, --label, --value and --source (missing --${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)})`);
  const batch = readBatch(paths.dataDir, flags.batchId);
  if (!batch) {
    say(`session-fill: no batch ${flags.batchId}`);
    return EXIT.missing;
  }
  const answers = readProfileAnswers(paths.root) ?? {};
  const key = groupKeyOf({ label: flags.label, kind: flags.kind ?? 'text', offer: 'saved' });
  if (!key) {
    say(`session-fill: ${JSON.stringify(flat(flags.label))} is answered per application; answer it with --item N`);
    return EXIT.usage;
  }
  let code = EXIT.ok;
  let done = 0;
  for (let item = 1; item <= batch.items.length; item += 1) {
    const got = loadItem(paths, flags.batchId, item);
    if (!got) continue;
    const { rows } = leftoversOf(got.plan, readRules(answers), readHandling(answers), saveDecisionOf(deps));
    for (const r of rows.filter((x) => x.selector && groupKeyOf(x) === key)) {
      const res = await answerItem({ paths, flags: { ...flags, allItems: false, item, field: r.selector, label: undefined, saved: flags.saved || done > 0 }, config, deps, now, say });
      code = Math.max(code, res);
      done += 1;
    }
  }
  if (!done) {
    say(`session-fill: no item of ${flags.batchId} has a blank required field asking ${JSON.stringify(flat(flags.label))}`);
    return EXIT.missing;
  }
  return code;
}

// The fixed handling answer that grounds a session value: only for a field of that category, never salary (the session
// cannot see whether the posting gives a pay range, so fill-plan alone applies salary handling), never an instruction.
const handlingValueOf = (field, handling, category) => (category !== 'salary' && handlingCategoryOf(field.label, { type: field.type }) === category ? handling[category]?.value ?? null : null);

// A dotted path into a map ("candidate.phone", "general_answers.us_citizen"), or undefined.
const pathValue = (doc, key) => String(key).split('.').reduce((v, k) => (v && typeof v === 'object' ? v[k] : undefined), doc);

// The saved question a source key names (questions.<text>, under any map), or null.
const citedQuestion = (key) => /(?:^|\.)questions\.(.+)$/s.exec(String(key ?? ''))?.[1] ?? null;

// The lookups the grounding check reads: saved answers, profile fields, cv.md, the rule answer and the sensitive test.
// A saved question about the posting's country is read only as given for a US-only posting, and only on a US-only plan.
// config is the student's config, so the referral comes from contacts.tsv the way fill-plan reads it.
function lookupFor({ paths, plan, answers, config }) {
  const profile = readProfileDoc(paths);
  const cv = readCv(paths);
  const rules = readRules(answers);
  const handling = readHandling(answers);
  const referral = referralFor(paths.dataDir, plan.company, config ?? {});
  const ofPosting = (key, read) => {
    const question = citedQuestion(key);
    return question !== null && isPostingCountryEntry(question) ? savedPostingAnswer(answers, question, answerLocation(plan)) : read();
  };
  return {
    saved: (key) => ofPosting(key, () => (key.startsWith('questions.') ? exactQuestion(answers, key.slice(10)) : key.startsWith('eeo.') ? valueAt(answers, key) : pathValue(answers, key))),
    profile: (key) => ofPosting(key, () => pathValue(profile, key)),
    cvText: cv,
    handlingValue: (field, category) => handlingValueOf(field, handling, category),
    ruleValue: (field) => ruleAnswer(field, rules, { referral, cvNamesCompany: namesCompany(cv, plan.company), eeo: eeoOf(field), company: plan.company })?.value ?? null,
    sensitive: (field) => isSensitive({ label: field.label, name: field.name, type: field.type, autocomplete: field.autocomplete }),
    // The option a saved answer means on a combobox read with no options, as apply-gate's kept() reads it.
    means: authorizationYesNo,
    // What a label asks and which saved names answer it, so a saved Yes or No grounds only its own question.
    knownKey: (label) => usKeyOf(knownLabelKey(label)),
    canonicalKey: canonicalQuestionKey,
    keyNames: (key) => PROFILE_FIELD_KEYS[key] ?? [],
    sameQuestion: (question, label) => {
      const legal = legalQuestion({ label });
      return legal !== null && sameLegalQuestion(legal, question, label);
    },
  };
}

// What happens to an answer the student gave (shared saveDecision), said with no value. A stable answer is saved as the
// exact answer with no question asked; a per-application kind with no saved handling asks once how to handle that kind
// (asked records it in the plan, so one form asks it once); one whose handling is saved is for this form only. A
// protected or sensitive answer is never saved automatically. Returns the category asked about, or null.
function afterUserAnswer({ paths, deps, say }, field, value, plan, asked = []) {
  if (questionNotRead(field)) {
    say("session-fill: next: form only: the read did not find this group's own question, so the answer is for this form only and is never saved");
    return null;
  }
  const eeo = eeoOf(field);
  if (eeo || isProtectedQuestion(field.label) || isSensitive({ label: field.label, name: field.name, type: field.type })) {
    say('session-fill: next: form only: a protected or sensitive answer is not saved automatically; save a protected one only if the student asks');
    return null;
  }
  // A box of a group is named by its option alone ("Monday"), so saved without the group's question it would answer others.
  if (typeof field.groupRequired === 'boolean') {
    say('session-fill: next: form only: a box of a "check all that apply" question is not saved');
    return null;
  }
  // The label of a resume choice is a file name, so a saved answer would answer no later question.
  if (plan.resume && flat(value) === basename(plan.resume)) {
    say('session-fill: next: this-only: this application only; it confirms the resume of this form');
    return null;
  }
  if (asksPostingCountry(field) && !usOnlyLocation(answerLocation(plan))) {
    say("session-fill: next: form only: this question asks about the posting's country, and the pack cannot tell from its location that it is in the US only, so the answer is not saved");
    return null;
  }
  const decide = saveDecisionOf(deps);
  if (!decide) {
    say(`session-fill: ${NO_SAVE_DECISION}`);
    return null;
  }
  const d = decide({ label: field.label, type: field.type, options: field.options, questionRead: field.questionRead, value, company: plan.company, handling: readHandling(readProfileAnswers(paths.root) ?? {}) });
  if (d.action === 'saved') {
    say(`session-fill: next: saved: ${d.reason}`);
    saveAnswer({ paths, flags: { question: field.label, value }, say, deps, plan });
    return null;
  }
  if (d.action === 'ask-handling' && !asked.includes(d.category)) {
    say(`session-fill: next: ask-handling: ask once how to handle ${d.category} questions; ask the student how they want ${d.category} questions (${HANDLING_CATEGORIES[d.category]?.about ?? d.category}) handled from now on and save the reply with session-fill.mjs handle ${d.category} (--value V | --how H) --yes; this answer is for this application only`);
    return d.category;
  }
  const what = d.action === 'refused' ? 'not saved' : 'this application only';
  say(`session-fill: next: ${d.action === 'ask-handling' ? 'this-only' : d.action}: ${what}; ${d.reason}`);
  return null;
}

// True when a question about relatives or earlier jobs names somebody other than the posting's company, so an answer saved
// under a key ("relatives"), which is about the company applied to, says nothing about it.
const namesAnotherCompany = (label, company) => {
  const key = canonicalQuestionKey(label);
  const own = normalize(company).split(' ');
  return COMPANY_SPECIFIC_KEYS.includes(key) && otherWords(label, key).some((w) => !own.includes(w));
};

// The grounding check of one answer for one plan field, writing nothing. A work authorization or sponsorship question
// takes a saved answer only when that answer is about the same question (the saved US answer for the plain US question, or
// a saved question asking the same thing), and a picker takes only the option the text plainly says (pickLegal): the
// shared check reads the text itself, so it would take "No" from "No sponsorship needed, authorized to work in the US".
// No other question is answered from those two saved keys, and the shared check holds every other saved key to its own
// question. A highest education picker is read the same way (pickEducation). A question about the posting's country takes
// only the student's own answer unless the posting is US only, where it is checked as the US question; a saved answer to
// such a question answers no other kind.
function checkAnswer({ paths, config }, plan, planField, value, source) {
  const field = { ...planField, key: usKeyOf(planField.key) };
  const lookup = lookupFor({ paths, plan, answers: readProfileAnswers(paths.root) ?? {}, config });
  const check = (over = {}) => checkSessionAnswer({ field, value, source, lookup: { ...lookup, ...over }, eeo: eeoOf(field), asker: 'the student' });
  const src = parseSource(source);
  const refuse = (why) => ({ ok: false, reason: `${JSON.stringify(flat(field.label, 120))}: ${why}; ask the student` });
  const posting = asksPostingCountry(planField);
  if (posting && src && src.kind !== 'user' && !usOnlyLocation(answerLocation(plan))) return refuse("it asks about the posting's country, and the pack cannot tell from its location that it is in the US only, so no saved answer is used (source user)");
  if (!posting && isPostingCountryEntry(citedQuestion(src?.key) ?? '')) return refuse(`${source} is an answer about a posting's country, not this question`);
  if (['saved', 'profile'].includes(src?.kind) && citedQuestion(src.key) === null && namesAnotherCompany(field.label, plan.company)) return refuse(`${source} is not about the company this question names`);
  const key = usKeyOf(field.key ?? mapField(field, { ats: atsOf(plan.url) }).key);
  const legal = legalQuestion({ ...field, key });
  const name = ['saved', 'profile'].includes(src?.kind) ? src.key.replace(/^application_answers\./, '') : null;
  const own = [AUTHORIZATION_KEY, SPONSORSHIP_KEY].includes(name);
  const education = key === EDUCATION_KEY && name !== null;
  const saved = name !== null && (legal || own || education) ? lookup[src.kind](src.key) : null;
  if (empty(saved)) return check();
  const question = name.startsWith('questions.') ? name.slice(10) : null;
  const same = own ? name === legal && !legalExtras(legal, field.label)
    : education ? PROFILE_FIELD_KEYS[key].includes(name) || normalize(question) === normalize(field.label)
    : question !== null && sameLegalQuestion(legal, question, field.label);
  if (!same) return refuse(`${source} does not answer this question`);
  const options = Array.isArray(field.options) && field.options.length ? field.options : null;
  const picker = options || ['combobox', 'listbox', 'select', 'radio'].includes(String(field.kind ?? field.type ?? '').toLowerCase());
  if (!picker) return check();
  const meant = education ? pickEducation(saved, options ?? [value]) : pickLegal(legal, saved, options ?? [value], field.label);
  if (meant === null) return refuse('the saved answer does not plainly answer this question');
  return check({ [src.kind]: () => meant });
}

export function answerItem({ paths, flags, config, deps = {}, now = () => new Date().toISOString(), say }) {
  for (const k of ['batchId', 'field', 'value', 'source']) if (flags[k] === undefined) throw new UsageError(`answer needs --batch-id, --item, --field, --value and --source (missing --${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)})`);
  if (!Number.isInteger(flags.item)) throw new UsageError('answer needs --item N');
  const got = loadItem(paths, flags.batchId, flags.item);
  if (!got) {
    say(`session-fill: no plan for item ${flags.item} of ${flags.batchId}`);
    return EXIT.missing;
  }
  const { file, plan } = got;
  const index = (plan.fields ?? []).findIndex((f) => f.selector === flags.field);
  // A field the code read missed is added only with the label the session read on the form, so the check below runs on it.
  if (index < 0 && !flags.label) {
    say(`session-fill: ${flags.field} is not in the plan; pass --label`);
    return EXIT.usage;
  }
  const field = index >= 0 ? plan.fields[index] : { selector: flags.field, label: flat(flags.label), type: flags.kind ?? 'text' };
  const misfit = savedKeyRefusal(field.label, parseSource(flags.source), 'the student');
  if (misfit) {
    // The refusal points to no other saved answer: near a work authorization or sponsorship question that one may say the
    // opposite, and no word list knows every wording of those.
    say(`session-fill: item ${flags.item} (${flat(plan.company)}): ${misfit.replace(/ or use the saved answer for this question$/, '')}`);
    return EXIT.refused;
  }
  const res = checkAnswer({ paths, config }, plan, field, flags.value, flags.source);
  if (!res.ok) {
    say(`session-fill: item ${flags.item} (${flat(plan.company)}): ${res.reason}`);
    return EXIT.refused;
  }
  const source = String(flags.source).trim();
  if (index >= 0 && field.value === res.value && field.source === source) {
    say(`session-fill: item ${flags.item}: ${JSON.stringify(field.label)} already holds that answer from ${source}; nothing written`);
    return EXIT.ok;
  }
  backupOnce(file);
  const at = now();
  // The student's own answer carries the day it was given, an audit trail that holds no value beyond the field's own.
  const filled = { ...field, value: res.value, source, ...(source === 'user' ? { at: at.slice(0, 10) } : {}) };
  const fields = index >= 0 ? plan.fields.map((f, i) => (i === index ? filled : f)) : [...(plan.fields ?? []), filled];
  let next = withNote(dropUnknown({ ...plan, fields }, field.label), `answered in the session: ${JSON.stringify(field.label)} from ${source}`);
  next = markSession(next, [field.label], at);
  writePlan(file, next);
  say(`session-fill: item ${flags.item}: ${JSON.stringify(field.label)} recorded from ${source}`);
  // change --save already saved the answer the way the student chose, so nothing more is saved here. A change without --save
  // is for this form only: --save is the opt-in, so the saved answer stays as it was.
  if (flags.changed && !flags.saved) say(questionNotRead(field) ? 'session-fill: next: this-only: this application only; the read did not find this group\'s own question, so no answer is saved for it' : 'session-fill: next: this-only: this application only; the saved answer is unchanged (add --save exact to change it too)');
  else if (parseSource(source).kind === 'user' && !flags.saved) {
    const asked = afterUserAnswer({ paths, deps, say }, field, res.value, next, next.handlingAsked ?? []);
    if (asked) writePlan(file, { ...next, handlingAsked: [...(next.handlingAsked ?? []), asked] });
  }
  // A saved question used for another wording waits for one confirmation, as fill-plan's reworded matches do, whichever of
  // saved: and profile: named it.
  const src = parseSource(source);
  const reused = ['saved', 'profile'].includes(src.kind) ? citedQuestion(src.key) : null;
  if (reused !== null && !isProtectedQuestion(field.label) && !asksPostingCountry(field) && normalize(reused) !== normalize(field.label)) {
    const [id] = addMatches(paths.dataDir, [{ ats: atsOf(plan.url), label: field.label, key: `questions.${reused}`, saved: reused, url: plan.url, date: now().slice(0, 10) }]);
    // With T3 off a confirmation saves nothing (profile-answers.mjs exits 1), so the line does not ask for one.
    const learnedOn = deps.learnedOn ?? isOn('T3', { overrides: readOverrides(paths.root) });
    if (id) say(learnedOn
      ? `session-fill: ${JSON.stringify(field.label)} reuses a saved answer worded differently; confirm it once with profile-answers.mjs confirm ${id}`
      : `session-fill: ${JSON.stringify(field.label)} reuses a saved answer worded differently; learned maps (T3) are off, so match ${id} waits and a confirmation is saved only once T3 is on`);
  }
  return EXIT.ok;
}

function profileFile(paths, say) {
  const file = join(paths.configDir, 'profile.yml');
  if (existsSync(file)) return file;
  say('session-fill: config/profile.yml does not exist; run the interview first');
  return null;
}

// plan is the plan the answer was given on (answer, change --save exact), absent for save: an answer about the posting's
// country is saved only from a US-only plan, under the mark that says so.
function saveAnswer({ paths, flags, say, deps = {}, plan = null }) {
  if (!flags.question || flags.value === undefined) throw new UsageError('save needs --question Q --value V');
  const posting = isPostingCountryQuestion(flags.question);
  if (posting && !usOnlyLocation(answerLocation(plan))) {
    say(`session-fill: not saved: ${JSON.stringify(flat(flags.question))} asks about the posting's country; its answer is saved only from a form whose posting is in the US only (answer, or change <batchId> <item> --save exact)`);
    return EXIT.usage;
  }
  // A question the read did not find ("(radio group NAME, question not read)") is no question: an answer saved under
  // it would fill nothing, so it is refused here rather than written and reported as kept.
  const unread = questionNotRead({ label: flags.question }) || (plan?.fields ?? []).some((f) => f.label === flags.question && questionNotRead(f));
  if (unread) {
    say(`session-fill: not saved: the read did not find the own question of ${JSON.stringify(flat(flags.question))}, so no answer is kept for it; it is answered on each form, and nothing was written to the profile`);
    return EXIT.usage;
  }
  // saveDecision: a stable answer is saved; a per-application one never is (its handling is asked once, or it is for
  // this form only). Every refused save exits 2 and writes nothing. Without saveDecision, learn refuses those itself.
  const decide = saveDecisionOf(deps);
  const decision = decide ? decide({ label: flags.question, value: flags.value, handling: readHandling(readProfileAnswers(paths.root) ?? {}) }) : { action: 'saved' };
  if (decision.action === 'ask-handling' || decision.action === 'this-only') {
    say(`session-fill: not saved: ${JSON.stringify(flat(flags.question))} is answered for each application (${decision.reason})`);
    return EXIT.usage;
  }
  const file = profileFile(paths, say);
  if (!file) return EXIT.missing;
  let patch;
  try {
    patch = learn(posting ? usPostingQuestion(flags.question) : flags.question, flags.value);
  } catch (err) {
    if (!(err instanceof ProfileAnswerError)) throw err;
    say(`session-fill: not saved: ${err.message}`);
    return EXIT.usage;
  }
  writeAtomic(file, mergeProfileAnswers(readFileSync(file, 'utf8'), patch));
  say(`session-fill: saved the answer for ${JSON.stringify(patch.questions ? Object.keys(patch.questions)[0] : `eeo.${Object.keys(patch.eeo)[0]}`)}`);
  return EXIT.ok;
}

function saveRule({ paths, positionals, flags, say, ruleField = {} }) {
  if (positionals.length !== 2) throw new UsageError(`usage: session-fill.mjs rule <category> <value> --yes [--question Q]; categories: ${Object.keys(RULE_CATEGORIES).join(', ')}`);
  const [category, value] = positionals;
  if (!flags.yes) {
    say('session-fill: ask the user to confirm this rule first, then pass --yes');
    return EXIT.usage;
  }
  const file = profileFile(paths, say);
  if (!file) return EXIT.missing;
  let patch;
  try {
    patch = learnRule(category, value, { question: flags.question, type: ruleField.type, options: ruleField.options });
  } catch (err) {
    if (!(err instanceof ProfileAnswerError)) throw err;
    say(`session-fill: rule not saved: ${err.message}`);
    return EXIT.usage;
  }
  writeAtomic(file, mergeProfileAnswers(readFileSync(file, 'utf8'), patch));
  say(`session-fill: saved rule ${category}`);
  return EXIT.ok;
}

// Saves how the student wants one kind of per-application question handled (application_answers.handling): a fixed
// answer they stated (--value) or an instruction the session follows (--how), only after they said yes (--yes).
function saveHandling({ paths, positionals, flags, say }) {
  if (positionals.length !== 1) throw new UsageError(`usage: session-fill.mjs handle <category> (--value V | --how H) --yes; categories: ${Object.keys(HANDLING_CATEGORIES).join(', ')}`);
  const [category] = positionals;
  if (!flags.yes) {
    say('session-fill: ask the user how they want this kind of question handled and to confirm it, then pass --yes');
    return EXIT.usage;
  }
  const file = profileFile(paths, say);
  if (!file) return EXIT.missing;
  let patch;
  try {
    patch = learnHandling(category, { value: flags.value, how: flags.how });
  } catch (err) {
    if (!(err instanceof ProfileAnswerError)) throw err;
    say(`session-fill: handling not saved: ${err.message}`);
    return EXIT.usage;
  }
  writeAtomic(file, mergeProfileAnswers(readFileSync(file, 'utf8'), patch));
  say(`session-fill: saved handling ${category}`);
  return EXIT.ok;
}

function listRules({ paths, say }) {
  const answers = readProfileAnswers(paths.root);
  if (answers === null) {
    say('session-fill: config/profile.yml does not exist; run the interview first');
    return EXIT.missing;
  }
  const rules = readRules(answers);
  for (const category of Object.keys(RULE_CATEGORIES)) say(`${category}: ${rules[category] ?? '(not set)'}`);
  for (const line of ruleProblems(answers)) say(`session-fill: profile rule skipped: ${line}`);
  const handling = readHandling(answers);
  for (const category of Object.keys(HANDLING_CATEGORIES)) {
    const entry = handling[category];
    say(`handling ${category}: ${entry ? (entry.ask ? 'ask (ask me each time)' : entry.how ? `how: ${entry.how}` : entry.value) : '(not set)'}`);
  }
  return EXIT.ok;
}

// A letter needs its writing call and one repair call, then the fresh-context review of the letter.
const LETTER_CALLS = 2;
const LETTER_REVIEW_CALLS = 1;
// cv.md with the student's personal ties appended, so the reviewer reads a tie the letter used as stated (fill-plan's
// review does the same).
const withTies = (cv, ties = []) => (ties.length ? `${cv.trimEnd()}\n\n## Personal ties (stated by the student in config/profile.yml)\n${ties.map((t) => `- ${t}`).join('\n')}\n` : cv);

// Holds an item: the label stays in plan.unknown with the reason as a note, nothing is attached, exit 4.
function hold({ file, plan, item, label, what, reason, say }) {
  backupOnce(file);
  writePlan(file, withNote(addUnknown(plan, label), `${what} not written: ${reason}`));
  say(`session-fill: held: item ${item} (${flat(plan.company)} | ${flat(plan.role)}): ${what} not written: ${reason}`);
  return EXIT.held;
}

/**
 * letterItem({ paths, batchId, item, today, deps, now, say }) -> exit code. Writes the cover letter of an item whose
 * cover slot (a file upload, required or optional, or a cover text box) holds none, through cover.mjs writeCover with
 * the arguments fill-plan passes, so the same fact gate and repair apply. A file slot gets First_Last_cover_letter.pdf
 * in the item's package folder, rendered from the letter text (build-resume.mjs renderLetter); a text box gets the text.
 * Before it enters the plan the letter goes through review-app runReview (fresh context, no tools, Sonnet), as at
 * prepare; a REVISE verdict or a failed review call holds the slot. A letter whose PDF cannot be rendered is held, never
 * uploaded as text. The letter text is never printed.
 */
export async function letterItem({ paths, batchId, item, today, deps = {}, now = () => new Date().toISOString(), say }) {
  const got = loadItem(paths, batchId, item);
  if (!got) {
    say(`session-fill: no plan for item ${item} of ${batchId}`);
    return EXIT.missing;
  }
  const { file, plan } = got;
  const slot = coverSlot(plan);
  if (!slot) {
    say(`session-fill: item ${item}: no cover letter slot`);
    return EXIT.ok;
  }
  if (slotHoldsLetter(plan, slot)) {
    say(`session-fill: item ${item}: the cover letter is already in place`);
    return EXIT.ok;
  }
  const label = slot.label || slot.selector;
  const held = (reason) => hold({ file, plan, item, label, what: 'cover letter', reason, say });
  // A jds copy saved before the guard's flagged lines were left out of it is cleaned again here.
  const posting = cleanJobText(loadJd(paths.dataDir, plan.url)).trim();
  if (!posting) return held('no posting text for the letter');
  const left = remainingCalls(await (deps.usageCapStatus ?? usageCapStatus)({ dataDir: paths.dataDir, root: paths.root, date: today }));
  if (left < LETTER_CALLS + LETTER_REVIEW_CALLS) return held(`usage cap: ${left} call(s) left today`);
  const config = (await loadStudentConfig({ root: paths.root })) ?? {};
  const profile = readProfileDoc(paths);
  const cv = readCv(paths);
  const presets = config.presets ?? [];
  const textBox = slot.slot !== 'cover';
  const ties = personalTies(paths.root, cv);
  const res = await (deps.writeCover ?? writeCover)({
    cv, posting, answers: readProfileAnswers(paths.root) ?? {}, company: plan.company, role: plan.role, presets, signature: profile.candidate?.full_name ?? '', dataDir: paths.dataDir, date: today,
    agent: config.agent ?? 'claude', headless: deps.headless ?? runHeadless, baseLetter: (deps.ensureBaseLetter ?? ensureBaseLetter)({ dataDir: paths.dataDir, presets, cv, today }).text,
    ties, avoid: commonPhrases(previousLetters(paths.dataDir, null)), limit: textBox ? readLimit(slot) : {}, callsLeft: LETTER_CALLS,
    url: plan.url ?? plan.link ?? '', rules: writingRules(paths.root),
  });
  const path = typeof res === 'string' ? res : res?.path ?? null;
  const flags = typeof res === 'string' ? [] : res?.flags ?? (res?.flagged ? [String(res.flagged)] : []);
  if (!path || flags.length) return held(flags[0] ?? 'cover letter could not be written');
  const letter = readFileSync(path, 'utf8').trim();
  const max = readLimit(slot).chars;
  if (textBox && max && letter.length > max) return held(`letter longer than the box limit of ${max} characters`);
  // The fresh-context reviewer reads the letter before it enters the plan, as at prepare: any finding holds the slot.
  let rev;
  try {
    rev = await (deps.runReview ?? runReview)({ cv: withTies(cv, ties), posting: posting.slice(0, 6000), cover: letter, coverOnly: true, config, paths, deps: { headless: deps.headless } });
  } catch (err) {
    return held(`the fresh-context review failed (${flat(err.message, 200)})`);
  }
  if (rev?.verdict !== 'CLEAN') return held('the fresh-context review returned REVISE for the letter; write it yourself or run session-fill letter again');
  backupOnce(file);
  let next;
  if (textBox) {
    next = { ...plan, fields: plan.fields.map((f) => (f === slot ? { ...f, value: letter, letter: true, source: 'letter' } : f)), letter };
  } else {
    const dest = join(dirname(plan.resume ?? file), coverFileName(resumeFileName(profile.candidate?.full_name)));
    const built = await (deps.renderLetter ?? renderLetter)({ root: paths.root, letter: path, pdf: path.replace(/\.txt$/i, '') + '.pdf', config });
    if (built?.code === EXIT_WAIT) return held('waiting for a browser slot to render the letter PDF; run session-fill letter again');
    if (built?.code !== 0 || !built.pdf || !existsSync(built.pdf)) return held(`cover letter PDF not rendered: ${built?.error ?? 'render failed'}`);
    copyFileSync(built.pdf, dest);
    const uploads = [...(plan.uploads ?? []).filter((u) => u.selector !== slot.selector), { selector: slot.selector, path: dest }];
    next = { ...plan, fields: plan.fields.map((f) => (f === slot ? { ...f, value: dest, source: 'letter' } : f)), uploads, cover: dest, letter };
  }
  next = markSession(withNote(dropUnknown(next, label), 'cover letter written in the session'), [label], now());
  writePlan(file, next);
  say(`session-fill: item ${item}: cover letter written for ${JSON.stringify(label)} (${textBox ? 'text box' : basename(next.cover)})`);
  return EXIT.ok;
}

const letter = ({ paths, flags, deps, now, say }) => letterItem({ paths, batchId: flags.batchId, item: flags.item, today: flags.today ?? now().slice(0, 10), deps, now, say });

/**
 * resumeItem({ paths, batchId, item, now, say }) -> exit code. Names the resume upload First_Last_resume.pdf (the name
 * recruiters see): copies the plan's resume to that name in the same folder (the original stays) and points the upload,
 * the field and plan.resume at it. A plan already uploading that name is left byte-identical; a missing source file
 * exits 3 with nothing written.
 */
export function resumeItem({ paths, batchId, item, now = () => new Date().toISOString(), say }) {
  const got = loadItem(paths, batchId, item);
  if (!got) {
    say(`session-fill: no plan for item ${item} of ${batchId}`);
    return EXIT.missing;
  }
  const { file, plan } = got;
  const name = resumeFileName(readProfileDoc(paths).candidate?.full_name);
  const field = (plan.fields ?? []).find((f) => f.slot === 'resume') ?? null;
  const upload = (plan.uploads ?? []).find((u) => u.selector === field?.selector) ?? null;
  const current = upload?.path ?? (typeof field?.value === 'string' ? field.value : null) ?? plan.resume ?? null;
  if (!current) {
    say(`session-fill: item ${item}: no resume upload in the plan`);
    return EXIT.ok;
  }
  if (basename(current) === name) {
    say(`session-fill: item ${item}: the resume upload is already ${name}`);
    return EXIT.ok;
  }
  if (!existsSync(current)) {
    say(`session-fill: item ${item} (${flat(plan.company)}): the resume file ${basename(current)} is missing`);
    return EXIT.refused;
  }
  const dest = join(dirname(plan.resume ?? current), name);
  copyFileSync(current, dest);
  backupOnce(file);
  const label = field?.label || field?.selector || 'Resume';
  let next = {
    ...plan, resume: dest,
    fields: (plan.fields ?? []).map((f) => (f === field ? { ...f, value: dest } : f)),
    uploads: (plan.uploads ?? []).map((u) => (u === upload ? { ...u, path: dest } : u)),
  };
  next = markSession(withNote(next, `resume uploaded as ${name}`), [label], now());
  writePlan(file, next);
  say(`session-fill: item ${item}: the resume upload is now ${name}`);
  return EXIT.ok;
}

const resume = ({ paths, flags, now, say }) => resumeItem({ paths, batchId: flags.batchId, item: flags.item, now, say });

// The why-us and open answers need the writing call and one repair call.
// Two writing calls and the fresh-context review of what they drafted.
const DRAFT_CALLS = 3;

/**
 * draftItem({ paths, batchId, item, today, deps, now, say }) -> exit code. Drafts the unanswered why-us and open boxes of
 * an approved plan through fill-plan sessionDraft; each passing answer is recorded with source drafted. A failed check,
 * no posting text or a usage-cap hold leaves the box empty and in plan.unknown with the reason, exit 4; draft text that
 * did not pass is never written. Every draft goes through review-app runReview (fresh context, no tools) before it is
 * recorded: a draft the reviewer flags is held the same way and the clean drafts are recorded; a REVISE verdict that
 * names no draft, or a failed review call, holds every box.
 */
export async function draftItem({ paths, batchId, item, today, deps = {}, now = () => new Date().toISOString(), say }) {
  const got = loadItem(paths, batchId, item);
  if (!got) {
    say(`session-fill: no plan for item ${item} of ${batchId}`);
    return EXIT.missing;
  }
  const { file, plan } = got;
  const holdAll = (labels, reason) => {
    backupOnce(file);
    let next = plan;
    for (const label of labels) next = withNote(addUnknown(next, label), `draft not written for ${JSON.stringify(label)}: ${reason}`);
    writePlan(file, next);
    say(`session-fill: held: item ${item} (${flat(plan.company)} | ${flat(plan.role)}): draft not written: ${reason}`);
    return EXIT.held;
  };
  const open = (plan.fields ?? []).filter((f) => !f.slot && empty(f.value) && ['why-us', 'open'].includes(questionKind(f))).map((f) => f.label);
  if (!open.length) {
    say(`session-fill: item ${item}: no why-us or open question to draft`);
    return EXIT.ok;
  }
  const jobText = cleanJobText(typeof plan.jd === 'string' && existsSync(plan.jd) ? readFileSync(plan.jd, 'utf8') : loadJd(paths.dataDir, plan.url)).trim();
  if (!jobText) return holdAll(open, 'no posting text');
  const left = remainingCalls(await (deps.usageCapStatus ?? usageCapStatus)({ dataDir: paths.dataDir, root: paths.root, date: today }));
  if (left < DRAFT_CALLS) return holdAll(open, `usage cap: ${left} call(s) left today`);
  const config = (await loadStudentConfig({ root: paths.root })) ?? {};
  const cv = readCv(paths);
  const res = await (deps.sessionDraft ?? sessionDraft)(plan, { cv, ties: personalTies(paths.root, cv), candidate: readProfileDoc(paths).candidate ?? {}, jobText: jobText.slice(0, 6000), headless: deps.headless ?? runHeadless, agent: config.agent ?? 'claude', dataDir: paths.dataDir, date: today });
  if (res.held) return holdAll(open, res.held);
  const drafted = res.answers.filter((a) => a.text);
  // The fresh-context reviewer reads every draft before it enters the plan: a draft it flags is left for the student and
  // the clean ones are kept; a REVISE that names no draft, or a failed review call, holds them all.
  const flaggedByReview = [];
  if (drafted.length) {
    let rev;
    try {
      rev = await (deps.runReview ?? runReview)({ cv, posting: jobText.slice(0, 6000), drafts: drafted.map((a, i) => ({ id: `a${i + 1}`, label: a.label, text: a.text })), config, paths, deps: { headless: deps.headless } });
    } catch (err) {
      return holdAll(open, `the fresh-context review failed (${flat(err.message, 200)})`);
    }
    const flagged = (rev.flagged ?? []).filter((l) => drafted.some((a) => a.label === l));
    if (rev.verdict !== 'CLEAN' && !flagged.length) return holdAll(open, 'the fresh-context review returned REVISE');
    flaggedByReview.push(...flagged);
  }
  const passed = drafted.filter((a) => !flaggedByReview.includes(a.label));
  let next = plan;
  if (passed.length) {
    backupOnce(file);
    next = { ...next, fields: next.fields.map((f) => {
      const a = passed.find((x) => x.label === f.label && x.selector === f.selector);
      return a ? { ...f, value: a.text, source: 'drafted', drafted: a.kind } : f;
    }) };
    for (const a of passed) next = withNote(dropUnknown(next, a.label), `drafted in the session: ${JSON.stringify(a.label)}${a.source?.company_fact ? ` (company fact: ${flat(a.source.company_fact, 120)}${a.source.tie ? `; tie: ${flat(a.source.tie, 120)}` : ''})` : ''}`);
    next = markSession(next, passed.map((a) => a.label), now());
  }
  const failed = [...res.answers.filter((a) => !a.text).map((a) => a.label), ...res.noTie, ...flaggedByReview];
  for (const label of failed) {
    const why = res.noTie.includes(label) ? 'needs a personal tie (personal_ties in config/profile.yml) or your own answer' : flaggedByReview.includes(label) ? 'the fresh-context review returned REVISE for it; answer it yourself' : 'the draft did not pass the checks';
    next = withNote(addUnknown(next, label), `draft not written for ${JSON.stringify(label)}: ${why}`);
  }
  if (next === plan) return EXIT.ok;
  if (!passed.length) backupOnce(file);
  writePlan(file, next);
  say(`session-fill: item ${item}: ${passed.length} answer(s) drafted${failed.length ? `; ${failed.length} left for you` : ''}`);
  if (failed.length) {
    say(`session-fill: held: item ${item} (${flat(plan.company)} | ${flat(plan.role)}): draft not written for ${failed.map((l) => JSON.stringify(l)).join(', ')}`);
    return EXIT.held;
  }
  return EXIT.ok;
}

const draft = ({ paths, flags, deps, now, say }) => draftItem({ paths, batchId: flags.batchId, item: flags.item, today: flags.today ?? now().slice(0, 10), deps, now, say });

// The plan fields holding a link (a LinkedIn, portfolio or website answer, or text with a URL in it), as the read script's
// checks: the read blanks any value it would treat as a link (shared LINKISH), so only a check can show it was kept.
const LINK_VALUE = /^(?:https?:\/\/|www\.)|^[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\/|:\/\//i;
export const linkChecksOf = (plan) => (plan.fields ?? []).filter((f) => f.selector && typeof f.value === 'string' && LINK_VALUE.test(f.value.trim())).map((f) => ({ selector: f.selector, value: f.value }));

// The batch and item of a command that takes them as <batchId> <item> or as --batch-id ID --item N.
const itemOf = (flags, positionals) => ({ batchId: flags.batchId ?? positionals[0], item: Number.isInteger(flags.item) ? flags.item : Number(positionals[1]) });

// The code-first fill: prints the in-page fill script for the plan's fields that hold a value (never a file, a resume or
// letter slot or a field only the user fills); the session runs it in the form's tab until its last part (the fill itself
// runs once per page load), then fills what it skipped.
function pageScript({ paths, flags, positionals, say }) {
  const { batchId, item } = itemOf(flags, positionals);
  if (!batchId || !Number.isInteger(item)) throw new UsageError('page-script needs <batchId> <item>');
  const got = loadItem(paths, batchId, item);
  if (!got) {
    say(`session-fill: no plan for item ${item} of ${batchId}`);
    return EXIT.missing;
  }
  if (got.plan.via === 'easy-apply' && got.plan.easyApplyGate?.result !== 'pass') {
    say(`session-fill: item ${item} of ${batchId} is an Easy Apply item: run easy-apply-gate.mjs check first (node student/scripts/easy-apply-gate.mjs check --batch-id ${batchId} --item ${item} --text <file>)`);
    return EXIT.refused;
  }
  say(planFillScript(got.plan));
  return EXIT.ok;
}

function planFillScript(plan) {
  // A resume confirmed by its file name is never filled: two stored resumes may have that name, and the fill would pick the
  // first one over the student's choice.
  const fields = (plan.fields ?? []).filter((f) => f.selector && !empty(f.value) && f.key !== SENSITIVE_KEY && !isResumePick(plan, f) && fillableNow(plan, f) && !(Boolean(f.slot) || String(f.kind ?? f.type ?? '').toLowerCase() === 'file' || /^upload\./.test(String(f.key ?? ''))));
  // A saved authorization ("US citizen") is read as its Yes for a dropdown whose options say yes or no at length.
  // Every plan field goes with it as a question (a choice group is clicked only where no other plan question shows),
  // its posting-country key read as the US key it was answered from.
  return pageFillScript(fields.map((f) => ({ ...f, key: usKeyOf(f.key), yesNo: authorizationYesNo(usKeyOf(f.key), f.value) ?? undefined })), (plan.fields ?? []).map((f) => ({ ...f, key: usKeyOf(f.key) })));
}

// A fill with a picker keeps its result on the page under this name and hands it out in parts; any other fill returns
// its result once, and running it again types the plan's values again.
const PARTS_SLOT = '__careerOpsRead_';
const RERUN_GIVES_PARTS = 'The fill ran once and does not run again in this page load: run the same script again in the form\'s tab, unchanged, and it hands out its parts again from part 1 without typing or clicking. Save every result to a new file, one per line, until the part whose "part" equals its "of", and run fill-summary on that file';
const CHECK_THE_PAGE = 'Do not run the fill script again: it would type the plan\'s values over what the page holds now. Check the page first: read the form back with session-fill.mjs read-script and compare every field with the plan';

// A result saved with its quotes, one JSON string per line, read as the text inside. A file that is one JSON object or
// array is left alone, since a pretty-printed one has lines that are strings too.
function unquoteLines(text) {
  const parsed = (s) => {
    try {
      return JSON.parse(s);
    } catch {
      return undefined;
    }
  };
  const whole = parsed(text);
  if (whole !== null && typeof whole === 'object') return text;
  return text.split('\n').map((line) => {
    const v = parsed(line);
    return typeof v === 'string' ? v : line;
  }).join('\n');
}

// The pickers the fill script picked, as { label, value, step }: it lists one as filled only after it clicked the option,
// which the page cannot show afterwards, so apply-gate record reads them here (isPickSeen). The value tells a pick of an
// earlier answer from one of this answer; a label that was also skipped names two fields, so it proves neither. A mark
// speaks for the page as it was filled, so a later result for the same question replaces it: a reloaded form whose picker
// found no match holds no pick. A field that is not on this page (another page of the form) says nothing about its mark.
const PICKERS = ['combobox', 'listbox'];
const NOT_HERE = ['no selector', 'not found on the page'];
const labelKey = (v) => flat(v).toLowerCase();
function scriptPicked(plan, filled, skipped) {
  const left = new Set(skipped.map((x) => labelKey(x.label)));
  const done = new Set(filled.map(labelKey).filter((l) => l && !left.has(l)));
  const told = new Set([...done, ...skipped.filter((x) => !NOT_HERE.includes(x.reason)).map((x) => labelKey(x.label))]);
  const isHere = (x) => fillableNow(plan, x);
  const picked = (plan.fields ?? []).filter((f) => isHere(f) && PICKERS.includes(String(f.kind ?? f.type ?? '').toLowerCase()) && !empty(f.value) && done.has(labelKey(f.label))).map(({ label, value, step }) => ({ label, value, ...(step === undefined ? {} : { step }) }));
  return [...(plan.scriptPicked ?? []).filter((h) => !(isHere(h) && told.has(labelKey(h.label)))), ...picked];
}

// The marks a page read leaves standing: a picker of this page (the dialog step, when the plan has steps) that the read
// shows blank or with another text was emptied after its pick, by a reload or a reopened dialog.
const standingPicks = (plan, fields, step) => (plan.scriptPicked ?? []).filter((h) => h.step !== step
  || !fields.some((f) => labelKey(f.label) === labelKey(h.label) && labelKey(f.text || f.value) !== labelKey(h.value)));

// The id of the run a saved result came from (part.c of chunkedScript). A run is counted once: a dialog opened again with
// no page load hands its old result out again, which says nothing about the blank form now on the page.
const runIdOf = (text) => [...text.matchAll(/\\?"c\\?"\s*:\s*\\?"([a-z0-9]+)/g)].at(-1)?.[1] ?? null;

// The fill script's result ({ filled: [labels], skipped: [{ label, reason }] }) as the fill summary the session shows.
function fillSummary({ paths, flags, positionals, say }) {
  const { batchId, item } = itemOf(flags, positionals);
  if (!batchId || !Number.isInteger(item) || !flags.read) throw new UsageError('fill-summary needs <batchId> <item> --read FILE');
  const got = loadItem(paths, batchId, item);
  if (!got) {
    say(`session-fill: no plan for item ${item} of ${batchId}`);
    return EXIT.missing;
  }
  let res;
  let runId;
  try {
    const text = unquoteLines(readFileSync(flags.read, 'utf8'));
    runId = runIdOf(text);
    const saved = assembleSaved(text);
    if (saved.problem) {
      say(`session-fill: ${saved.problem}. ${planFillScript(got.plan).includes(PARTS_SLOT) ? RERUN_GIVES_PARTS : CHECK_THE_PAGE}`);
      return EXIT.usage;
    }
    res = JSON.parse(saved.text);
  } catch (err) {
    say(`session-fill: ${flags.read} is not the fill script's JSON result (${err.code ?? err.name})`);
    return EXIT.usage;
  }
  if (res?.error) {
    say(`session-fill: the fill script stopped with an error (${flat(res.error, 120)}), so the form may be partly filled. ${CHECK_THE_PAGE}`);
    return EXIT.usage;
  }
  if (!Array.isArray(res?.filled) || !Array.isArray(res?.skipped)) {
    say(`session-fill: ${flags.read} does not hold the fill script's result (filled and skipped lists), so what it filled is unknown. ${CHECK_THE_PAGE}`);
    return EXIT.usage;
  }
  const { filled } = res;
  const skipped = res.skipped.filter((x) => x && typeof x === 'object');
  const runs = got.plan.scriptRuns ?? [];
  const isCounted = runId !== null && runs.includes(runId);
  const picked = isCounted ? got.plan.scriptPicked ?? [] : scriptPicked(got.plan, filled, skipped);
  if ((runId !== null && !isCounted) || JSON.stringify(picked) !== JSON.stringify(got.plan.scriptPicked ?? [])) {
    backupOnce(got.file);
    writePlan(got.file, { ...got.plan, scriptPicked: picked, ...(runId === null ? {} : { scriptRuns: [...runs, runId] }) });
  }
  say(`session-fill: item ${item}: ${filled.length} field(s) filled by the script, ${skipped.length} left`);
  for (const x of skipped) say(x.reason === 'picker-no-match' ? `left for you: ${flat(x.label)}` : `skipped: ${flat(x.label)} (${flat(x.reason, 120)})`);
  return EXIT.ok;
}

// What the user texts about one answer: the plan field with that label takes the new value (source user, through answer's
// checks, so plan.session is marked and an earlier commit dropped), and with --save exact or --save rule --category C
// --yes the saved answer or rule changes too, with save's and rule's refusals. The answer is checked against the field
// first, so an answer the field refuses saves nothing; a refused save writes nothing either.
function changeAnswer(ctx) {
  const { flags, positionals, say } = ctx;
  const { batchId, item } = itemOf(flags, positionals);
  if (!batchId || !Number.isInteger(item) || !flags.label || flags.value === undefined) throw new UsageError('change needs <batchId> <item> --label Q --value V [--save exact | --save rule --category C --yes | --save handle --category C --yes]');
  if (flags.save !== undefined && !['exact', 'rule', 'handle'].includes(flags.save)) throw new UsageError('--save takes exact, rule or handle');
  if ((flags.save === 'rule' || flags.save === 'handle') && !flags.category) throw new UsageError(`--save ${flags.save} needs --category C`);
  const got = loadItem(ctx.paths, batchId, item);
  if (!got) {
    say(`session-fill: no plan for item ${item} of ${batchId}`);
    return EXIT.missing;
  }
  const want = flat(flags.label).toLowerCase();
  const field = (got.plan.fields ?? []).find((f) => flat(f.label).toLowerCase() === want && f.selector);
  if (!field) {
    say(`session-fill: item ${item} has no field labelled ${JSON.stringify(flat(flags.label))}; nothing changed`);
    return EXIT.refused;
  }
  const check = checkAnswer(ctx, got.plan, field, flags.value, 'user');
  if (!check.ok) {
    say(`session-fill: item ${item} (${flat(got.plan.company)}): ${check.reason}; nothing changed or saved`);
    return EXIT.refused;
  }
  if (flags.save !== undefined && questionNotRead(field)) {
    say(`session-fill: item ${item}: the read did not find the own question of ${JSON.stringify(flat(field.label))}, so no answer is saved for it; rerun without --save to answer it on this form only`);
    return EXIT.refused;
  }
  if (flags.save === 'exact') {
    const code = saveAnswer({ ...ctx, flags: { ...flags, question: field.label }, plan: got.plan });
    if (code !== EXIT.ok) return code;
  }
  if (flags.save === 'rule') {
    // The field's type and options go with the question, so a consent box reads as demographic_consent; an accept rule
    // stores accept for a ticked box or an agreeing option, and any other value is refused by the rule's own check.
    const accept = RULE_CATEGORIES[flags.category]?.answer === 'accept' && AGREES.test(flat(flags.value));
    const ruleField = { type: field.kind ?? field.type, options: field.options };
    const code = saveRule({ ...ctx, ruleField, positionals: [flags.category, accept ? 'accept' : flags.value], flags: { ...flags, question: field.label } });
    if (code !== EXIT.ok) return code;
  }
  if (flags.save === 'handle') {
    // The new answer becomes the category's fixed handling answer, only for a question of that category.
    const category = handlingCategoryOf(field.label, { type: field.kind ?? field.type });
    if (category !== flags.category) {
      say(`session-fill: ${JSON.stringify(flat(field.label))} is not a ${flags.category} question${category ? ` (it reads as ${category})` : ''}; nothing changed or saved`);
      return EXIT.refused;
    }
    const code = saveHandling({ ...ctx, positionals: [flags.category], flags: { ...flags, how: undefined } });
    if (code !== EXIT.ok) return code;
  }
  return answerItem({ ...ctx, flags: { ...flags, batchId, item, field: field.selector, source: 'user', saved: flags.save !== undefined, changed: true } });
}

// The page script the session runs in the student's Chrome with the browser's JavaScript tool to read the open form.
// Each link field reads back as its digest, which apply-gate record compares with the plan's link (the tool's output
// cannot hold a URL). With --batch-id/--item it also embeds the plan's link values, for matches: true|false.
function readScript({ paths, flags, say }) {
  if (flags.batchId === undefined && flags.item === undefined) {
    say(pageReadFormScript([]));
    return EXIT.ok;
  }
  if (!flags.batchId || !Number.isInteger(flags.item)) throw new UsageError('read-script takes --batch-id ID --item N together');
  const got = loadItem(paths, flags.batchId, flags.item);
  if (!got) {
    say(`session-fill: no plan for item ${flags.item} of ${flags.batchId}`);
    return EXIT.missing;
  }
  say(pageReadFormScript(linkChecksOf(got.plan)));
  return EXIT.ok;
}

// The page scripts of a resume upload in a dialog with no file input (lib/upload-hook.mjs).
function uploadHook({ paths, flags, say }) {
  if (flags.remove) {
    say(uploadRemoveScript());
    return EXIT.ok;
  }
  if (!flags.batchId || !Number.isInteger(flags.item)) throw new UsageError('upload-hook needs --batch-id ID --item N, or --remove');
  const got = loadItem(paths, flags.batchId, flags.item);
  if (!got) {
    say(`session-fill: no plan for item ${flags.item} of ${flags.batchId}`);
    return EXIT.missing;
  }
  // A new upload is a new choice, so an earlier confirmation of the resume no longer stands for it.
  const unconfirmed = withoutResumePicks(got.plan);
  if (unconfirmed !== got.plan) {
    backupOnce(got.file);
    writePlan(got.file, unconfirmed);
  }
  say(uploadHookScript(uploadTag(flags.batchId, flags.item)));
  return EXIT.ok;
}

// Saves a page read (the read script's JSON, saved to --read FILE) as the form read of a posting, where fill-plan looks
// for it: under --url, else under the plan URL of --batch-id/--item. Only the form's shape is kept (formReadFromPage);
// nothing the page held is saved. A read that does not parse writes nothing (exit 2).
async function importRead({ paths, flags, say, now }) {
  if (!flags.read) throw new UsageError('import-read needs --read FILE');
  const planned = !flags.url && flags.batchId && Number.isInteger(flags.item) ? loadItem(paths, flags.batchId, flags.item) : null;
  const url = flags.url ?? planned?.plan?.url;
  if (!url) throw new UsageError('import-read needs --url URL, or --batch-id ID --item N of a plan');
  // Two steps of a dialog may ask the very same questions, so only the number says which step a read is.
  const isDialog = Boolean(planned) && isDialogPlan(planned.plan);
  if (isDialog && !(flags.page >= 1)) throw new UsageError("import-read needs --page P for an Easy Apply item: the number of the dialog step that was read, 1 for the first, the same one apply-gate.mjs record takes");
  let doc;
  try {
    doc = JSON.parse(readFileSync(flags.read, 'utf8'));
  } catch (err) {
    say(`session-fill: ${flags.read} is not a JSON page read (${err.code ?? err.name}); nothing saved`);
    return EXIT.usage;
  }
  const { read, problems } = formReadFromPage(doc);
  for (const p of problems) say(`session-fill: ${p}`);
  if (!read) return EXIT.usage;
  // The saved address (pageUrl) becomes one apply-gate record accepts for this item, and an address built from the
  // read's host and path has no query, so the tab address from the tab list is required here as in record.
  if (typeof doc.url !== 'string' || !doc.url.trim()) {
    say('session-fill: the address from the tab list is required: add the tab address of this form from the tab list as url to the read file; nothing saved');
    return EXIT.usage;
  }
  // A read from another posting's form on the same ATS (same site, none of this posting's job ids in its address) would
  // become an address apply-gate record accepts for this item, so it is saved only with --yes after the student confirms
  // that address is this item's form (r8 AP-3). The address saved at the first form visit supplies the Taleo reqNo of
  // this posting's form, so a later tab with another reqNo is refused (QR2-4).
  const savedPage = savedPageUrl(paths.dataDir, { url, link: planned?.plan?.link });
  if (read.url && otherPostingForm([url, planned?.plan?.link, planned?.plan?.tab?.url], read.url, [savedPage].filter(Boolean)) && !flags.yes) {
    say(`session-fill: the read is from ${read.url}, which names none of the job ids of ${url}: it looks like another posting's form on the same site, so nothing was saved. Read the tab of this posting's form; only if the student confirms ${read.url} is this posting's form, rerun with --yes`);
    return EXIT.refused;
  }
  // Compared with the values on the page, which the form read itself does not keep.
  const onPage = Array.isArray(doc.fields) ? doc.fields.filter((f) => f && typeof f === 'object') : [];
  const picks = planned ? standingPicks(planned.plan, onPage, isDialog ? flags.page : undefined) : [];
  if (planned && picks.length < (planned.plan.scriptPicked ?? []).length) {
    backupOnce(planned.file);
    planned.plan = { ...planned.plan, scriptPicked: picks };
    writePlan(planned.file, planned.plan);
  }
  if (!read.fields.length) {
    if (!isDialog) {
      say('session-fill: a dialog with no question stands over this page, so its form was not read; nothing saved. Close the dialog with the student, then read the form again');
      return EXIT.refused;
    }
    const { plan, away } = mergeDialogStep(planned.plan, { fields: [], uploads: [] }, flags.page, { again: flags.again, last: read.submit });
    if (JSON.stringify(plan) !== JSON.stringify(planned.plan)) {
      backupOnce(planned.file);
      writePlan(planned.file, plan);
    }
    say(`session-fill: this step of the dialog asks no question, so there is nothing to add to the plan${setAside(away)}`);
    return EXIT.ok;
  }
  const file = formFieldsFile(join(paths.dataDir, FIELDS_DIR), url);
  writeAtomic(file, `${JSON.stringify({ ats: atsOf(read.url || url), url, ...(read.url && read.url !== url ? { pageUrl: read.url } : {}), form: read.form, submit: read.submit, ...(read.submitText ? { submitText: read.submitText } : {}), fields: read.fields }, null, 2)}\n`);
  say(`session-fill: saved the page read of ${read.fields.length} field(s) as the form read of ${url}${read.submit ? '' : ' (no submit button found)'}; fill-plan builds the plan's fields from it; a plan already in a batch is filled in the session from the page (session-fill.mjs answer)`);
  if (isDialog) await dialogStepIntoPlan({ paths, planned, read, item: flags.item, flags, at: now(), say });
  else if (planned && !(planned.plan.fields ?? []).length) await fieldsIntoPlan({ paths, planned, read, item: flags.item, at: now(), say });
  else if (planned) await laterPageIntoPlan({ paths, planned, read, item: flags.item, at: now(), say });
  return EXIT.ok;
}

const labelsOf = (fields) => fields.map((f) => JSON.stringify(flat(f.label) || '(unlabelled field)')).join(', ');
const setAside = (away) => (away.length ? `; this step does not show ${labelsOf(away)} now, so the answer is set aside: when the question appears, run import-read on that step with --again and it gets its answer back` : '');
const askFor = (ask, again) => (ask.length ? `; ask the student for ${labelsOf(ask)}: the same question has an answer from another step or an earlier entry, or stands more than once here, so no earlier or saved answer was used${again ? '' : '. Only when this is the same form as before (the dialog was closed, the page reloaded or you went Back) run import-read again now with --again, before any new answer, and its answers come back'}` : '');

// One step of an application dialog read into its plan (lib/dialog-steps.mjs): new questions are added and answered by code,
// and the ones the plan holds keep their answers where the step shows them now.
async function dialogStepIntoPlan({ paths, planned, read, item, flags, at, say }) {
  const { file, plan } = planned;
  const got = await planFieldsFromRead({ paths, plan, read });
  const merged = mergeDialogStep(plan, got, flags.page, { again: flags.again, last: read.submit });
  const labels = new Set(merged.added.map((f) => f.label).filter(Boolean));
  const answered = merged.added.filter((f) => !f.slot && !empty(f.value)).map((f) => f.label || f.selector);
  const left = new Set((plan.fields ?? []).map((f) => f.label).filter((l) => !merged.plan.fields.some((f) => f.label === l)));
  const next = {
    ...merged.plan,
    unknown: [...new Set([...(plan.unknown ?? []).filter((l) => !left.has(l)), ...got.unknown.filter((l) => labels.has(l))])],
    blocked: [...new Set([...(plan.blocked ?? []), ...got.blocked])],
    notes: [...new Set([...(plan.notes ?? []), ...got.notes])],
  };
  const same = (a, b) => JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
  if (['fields', 'uploads', 'away', 'unknown', 'blocked', 'notes', 'dialogStep'].every((k) => same(next[k], plan[k]))) {
    say(`session-fill: item ${item} (${flat(plan.company)}): the plan already holds every question of this step${askFor(merged.ask, flags.again)}`);
    return;
  }
  backupOnce(file);
  writePlan(file, markSession(next, answered, at));
  say(`session-fill: item ${item} (${flat(plan.company)}): added the ${merged.added.length} new field(s) of this step to the plan, ${answered.length} answered by code${merged.moved.length ? `; ${labelsOf(merged.moved)} stand at a new place on the page and keep their answers (when this is a blank form for a further entry they are wrong: run import-read again without --again)` : ''}${setAside(merged.away.filter((f) => !f.earlier))}${askFor(merged.ask, flags.again)}; run leftovers for the rest, then page-script`);
}

// The key a plan field is held by: its selector, else its label.
const fieldKeyOf = (f) => f.selector ?? (f.label ? `label:${f.label}` : null);

// A choice group the plan holds by the same selector is the same group only when both reads found its own question and
// gave it the same name: a site that reuses ids or paths across steps would otherwise fill a later page's group with
// the answer given on an earlier page, by its id alone. Two question-not-read names say nothing about the question, so
// such a group is never carried across reads.
const sameGroup = (held, f) => held.label === f.label && held.questionRead !== false && f.questionRead !== false;
const isRadio = (f) => String(f.kind ?? f.type ?? '').toLowerCase() === 'radio';

// A later page of a multi-page form (Workday or iCIMS step 2+) read into a plan that already holds the earlier pages'
// fields: each field of this read whose selector the plan does not hold is added, answered by code as fill-plan would
// (saved answers, rules, handling), and its unanswered labels join unknown. The fields the plan already holds keep their
// values, so nothing answered earlier is changed, except a choice group this read names otherwise (sameGroup): it
// replaces the held entry with no value and is asked.
async function laterPageIntoPlan({ paths, planned, read, item, at, say }) {
  const { file, plan } = planned;
  const got = await planFieldsFromRead({ paths, plan, read });
  const heldBy = new Map((plan.fields ?? []).map((f) => [fieldKeyOf(f), f]).filter(([k]) => k));
  const added = got.fields.filter((f) => !heldBy.has(fieldKeyOf(f)));
  const reread = got.fields.filter((f) => {
    const held = heldBy.get(fieldKeyOf(f));
    return held && (isRadio(f) || isRadio(held)) && !sameGroup(held, f);
  }).map(({ value, source, ...f }) => f);
  if (!added.length && !reread.length) {
    say(`session-fill: item ${item} (${flat(plan.company)}): the plan already holds every field of this read`);
    return;
  }
  backupOnce(file);
  const addedLabels = new Set(added.map((f) => f.label).filter(Boolean));
  const answered = added.filter((f) => !f.slot && !empty(f.value)).map((f) => f.label || f.selector);
  const heldUploads = new Set((plan.uploads ?? []).map((u) => u.selector));
  const rereadBy = new Map(reread.map((f) => [fieldKeyOf(f), f]));
  const fields = (plan.fields ?? []).map((f) => rereadBy.get(fieldKeyOf(f)) ?? f);
  const replaced = (plan.fields ?? []).filter((f) => rereadBy.has(fieldKeyOf(f))).map((f) => f.label);
  const stillHeld = new Set(fields.map((f) => f.label));
  const next = markSession({
    ...plan,
    fields: [...fields, ...added],
    unknown: [...new Set([...(plan.unknown ?? []).filter((l) => !replaced.includes(l) || stillHeld.has(l)), ...got.unknown.filter((l) => addedLabels.has(l)), ...reread.map((f) => f.label).filter(Boolean)])],
    blocked: [...new Set([...(plan.blocked ?? []), ...got.blocked])],
    uploads: [...(plan.uploads ?? []), ...got.uploads.filter((u) => !heldUploads.has(u.selector))],
    notes: [...new Set([...(plan.notes ?? []), ...got.notes])],
  }, answered, at);
  writePlan(file, next);
  for (const f of reread) say(`session-fill: item ${item}: "${flat(f.label)}" has the selector of a group the plan holds, but this read does not give it the same own question, so the earlier answer is dropped and it is asked`);
  say(`session-fill: item ${item} (${flat(plan.company)}): added the ${added.length} new field(s) of this page to the plan, ${answered.length} answered by code; run leftovers for the rest, then page-script`);
}

// A plan built before its form was read gets the read's fields, answered by code as fill-plan would, so letter finds the
// cover slot, page-script fills the saved answers and leftovers lists what is still blank. A plan that already has
// fields keeps them: the batch was built from those.
async function fieldsIntoPlan({ paths, planned, read, item, at, say }) {
  const { file, plan } = planned;
  const got = await planFieldsFromRead({ paths, plan, read });
  backupOnce(file);
  const answered = got.fields.filter((f) => !f.slot && !empty(f.value)).map((f) => f.label || f.selector);
  const next = markSession({ ...plan, fields: got.fields, unknown: [...new Set([...(plan.unknown ?? []), ...got.unknown])], blocked: [...new Set([...(plan.blocked ?? []), ...got.blocked])], uploads: got.uploads, notes: [...new Set([...(plan.notes ?? []), ...got.notes])] }, answered, at);
  writePlan(file, next);
  say(`session-fill: item ${item} (${flat(plan.company)}): the plan now holds the ${got.fields.length} field(s) of this read, ${answered.length} answered by code; run letter for a cover slot, draft for why-us boxes, then page-script`);
}

export const HANDLERS = { leftovers, 'saved-answers': savedAnswers, answer: (ctx) => (ctx.flags.allItems ? answerAllItems(ctx) : answerItem(ctx)), save: saveAnswer, rule: saveRule, handle: saveHandling, rules: listRules, letter, resume, draft, 'read-script': readScript, 'upload-hook': uploadHook, 'import-read': importRead, 'page-script': pageScript, 'fill-summary': fillSummary, change: changeAnswer };
export const FLAGS = { how: 'string', 'batch-id': 'string', item: 'int', field: 'string', value: 'string', source: 'string', label: 'string', kind: 'string', question: 'string', url: 'string', yes: 'boolean', read: 'string', save: 'string', category: 'string', input: 'string', merged: 'boolean', 'all-items': 'boolean', remove: 'boolean', page: 'int', again: 'boolean' };

const INPUT_KEYS = ['label', 'question', 'value', 'field', 'how'];
const INPUT_COMMANDS = ['answer', 'save', 'rule', 'handle', 'change'];

// --input FILE: the JSON object's label, question, value and field stand in for those flags (rule's value is its second
// positional). A key given both ways is refused, so it is clear which text was used.
export function withInput(command, flags, positionals) {
  if (flags.input === undefined) return { flags, positionals };
  if (!INPUT_COMMANDS.includes(command)) throw new UsageError(`--input is for ${INPUT_COMMANDS.join(', ')}`);
  let doc;
  try {
    doc = JSON.parse(readFileSync(flags.input, 'utf8'));
  } catch (err) {
    throw new UsageError(`--input ${flags.input} is not a JSON file (${err.code ?? err.name})`);
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new UsageError('--input must hold a JSON object with label, question, value or field');
  const next = { ...flags };
  for (const key of INPUT_KEYS) {
    if (doc[key] === undefined || doc[key] === null) continue;
    if (!['string', 'number', 'boolean'].includes(typeof doc[key])) throw new UsageError(`--input ${key} must be text`);
    if (command === 'rule' && key === 'value') {
      if (positionals.length !== 1) throw new UsageError('rule with --input takes only <category>; the value comes from the file');
      positionals = [positionals[0], String(doc.value)];
      continue;
    }
    if (next[key] !== undefined) throw new UsageError(`--${key} is given both as a flag and in --input`);
    next[key] = String(doc[key]);
  }
  return { flags: next, positionals };
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const parsed = parseArgs(argv, { commands: Object.keys(HANDLERS), flags: FLAGS });
  const { command } = parsed;
  const { flags, positionals } = withInput(command, parsed.flags, parsed.positionals);
  const say = deps.say ?? ((l) => console.log(l));
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  // The student's config, for the referral lookup the answer check shares with fill-plan.
  const config = ['answer', 'change'].includes(command) ? ((await loadStudentConfig({ root: paths.root })) ?? {}) : {};
  if (['leftovers', 'saved-answers', 'letter', 'resume', 'draft'].includes(command) && !flags.batchId) throw new UsageError(`${command} needs --batch-id ID`);
  if (['letter', 'resume', 'draft'].includes(command) && !Number.isInteger(flags.item)) throw new UsageError(`${command} needs --item N`);
  try {
    return await HANDLERS[command]({ paths, positionals, flags, config, say, deps, now: deps.now ?? (() => new Date().toISOString()) });
  } catch (err) {
    if (!(err instanceof ProfileParseError)) throw err;
    say(`session-fill: config/profile.yml does not parse: ${err.message}; fix it or move it aside`);
    return EXIT.missing;
  }
}

if (isMain(import.meta.url)) await runCli(() => main());
