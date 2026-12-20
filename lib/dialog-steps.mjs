// The questions of an application dialog (the Easy Apply filler) in a fill plan. The dialog numbers its fields with a
// counter, so a field's id, and with it its selector, names another field once the dialog or the page was opened again.
// A question is therefore known by its step, its label and its kind; the selector is only where it stands now. A step is
// known by its page number (import-read --page, the number record takes): two steps may ask the very same questions.
// The resume is never a question here: every tailored resume has the same file name, so only apply-gate's resume rows
// and the student's confirmation settle it, and that confirmation holds for one opening of the dialog.
import { basename } from 'node:path';

export const isDialogPlan = (plan) => plan?.via === 'easy-apply';

// The plan field a student's confirmation is kept under when no step shows which resume the application sends.
export const RESUME_AS_SHOWN = 'resume-as-shown';
// The same for another upload (the letter) whose file input its step no longer shows.
export const UPLOAD_AS_SHOWN = 'upload-as-shown';

const squash = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const kindOf = (f) => squash(f.kind ?? f.type ?? 'text').toLowerCase();
const hasValue = (v) => v !== undefined && v !== null && squash(v) !== '';

// The plan holds a label cut to this length (page-read-form.mjs), the page's own read holds it whole.
const LABEL_CHARS = 500;

/** questionOf(label) -> the label as compared between two reads: lower case, with no required mark or colon at its end. */
export const questionOf = (label) => squash(label).slice(0, LABEL_CHARS).toLowerCase().replace(/[\s*:]+$/, '');

// A field the page names nowhere carries its selector as its label in the plan.
const isUnnamed = (f) => !squash(f.label) || f.label === f.selector;

/**
 * isSameField(planned, shown) -> whether a field of the read is the planned one by selector. The selector alone never says
 * so for a question, since it may name another field by now; a file field is known by it, because the plan names an
 * upload by its file and the gate compares the file itself.
 */
export const isSameField = (p, f) => Boolean(p.selector) && f.selector === p.selector
  && (kindOf(p) === 'file' ? kindOf(f) === 'file' : isUnnamed(p) ? isUnnamed(f) : questionOf(p.label) === questionOf(f.label));

/**
 * isAskedAgain(away, shown) -> whether a field of the read asks the question set aside (plan.away). Its kind does not
 * count when it has a label, since a question may come back as another kind of field.
 */
export const isAskedAgain = (a, f) => (isUnnamed(a) ? isUnnamed(f) && kindOf(a) === kindOf(f) : questionOf(a.label) === questionOf(f.label));

/**
 * fillableNow(plan, field) -> whether the fill may type the field on the step the dialog shows. A dialog shows one step
 * at a time, and the selectors of the other steps may name this step's fields by now, so only the fields of the step
 * read last are filled.
 */
export const fillableNow = (plan, f) => !isDialogPlan(plan) || plan.dialogStep === undefined || f.step === plan.dialogStep;

const isResumeName = (plan, v) => Boolean(plan.resume) && basename(squash(v)) === basename(plan.resume);

/** isResumePick(plan, field) -> true for a plan radio that holds the resume's file name: a confirmation, never a value to fill. */
export const isResumePick = (plan, f) => kindOf(f) === 'radio' && isResumeName(plan, f.value);

// A radio group whose every choice is a document name is the dialog's list of stored resumes.
const isFileChoice = (f) => kindOf(f) === 'radio' && Array.isArray(f.options) && f.options.length > 0 && f.options.every((o) => /\.(pdf|docx?|rtf|odt|txt)$/i.test(squash(o)));

/** withoutResumePicks(plan) -> the plan without the student's resume confirmations, for a dialog that is read or uploaded to again. */
export function withoutResumePicks(plan) {
  const isPick = (f) => f.selector === UPLOAD_AS_SHOWN || isResumePick(plan, f) || isFileChoice(f) || (kindOf(f) === 'file' && /^user\b/.test(squash(f.source)) && isResumeName(plan, f.value));
  const fields = (plan.fields ?? []).filter((f) => !isPick(f));
  return fields.length === (plan.fields ?? []).length ? plan : { ...plan, fields };
}

// What a read says about where a field stands; everything else on a held field (its answer, its source) stays.
const PLACE_KEYS = ['selector', 'name', 'id', 'options', 'required', 'maxlength', 'frame', 'shadow', 'widget', 'automation'];
const placedAt = (held, now) => ({
  ...Object.fromEntries(Object.entries(held).filter(([k]) => !PLACE_KEYS.includes(k))),
  ...Object.fromEntries(PLACE_KEYS.filter((k) => now[k] !== undefined).map((k) => [k, now[k]])),
});

// Pairs the held fields of one question with the fields the read shows for it: by selector when the plan holds every
// selector shown, else in order. null when there are more of one than of the other, since a selector that still matches
// may have moved by one.
function pairs(held, shown) {
  if (held.length !== shown.length) return null;
  const bySelector = shown.map((s) => held.find((h) => h.selector && h.selector === s.selector));
  if (bySelector.every(Boolean)) return shown.map((s, i) => [bySelector[i], s]);
  return shown.map((s, i) => [held[i], s]);
}

/**
 * mergeDialogStep(plan, got, page, { again, last }) -> { plan, added, moved, away, ask }: the plan with the fields of one
 * dialog step (got, from planFieldsFromRead; page is the step's number) merged in. The page alone never says whether a
 * form at new selectors is the one answered before (a reopened dialog) or a further entry of it (a second job), so the
 * caller says it: again for the same form, last for the step that holds Submit application. It works by:
 * 1. dropping the resume confirmations and the list of stored resumes, which the resume rows of the gate settle;
 * 2. with again, moving each question the plan holds for this step to where the read shows it, one set aside included
 *    (moved). Fields of one label whose number changed cannot be told apart and are asked again. Without again nothing
 *    the step held counts, not even at the same selector, since a form cleared for a further entry may keep its ids. An
 *    upload always moves, since the plan and not the entry says which file it is;
 * 3. adding the rest as new fields. A question the plan holds an answer for elsewhere (another step, an earlier entry), or
 *    that stands twice on the step, is left to the student (ask), since a saved answer was given for one of them only;
 * 4. setting aside (plan.away) an answer or an upload of this step, or of a step past the last one, the read does not
 *    show: the question may hang on another answer that is still blank after a reopen, so it is never deleted, and the
 *    gate compares it when a read shows it. An earlier entry (earlier) was replaced by new questions, so it is only
 *    named. A question with no answer just leaves;
 * 5. taking the selector off any field of another step whose selector now names a field of this one, and keeping this step
 *    as the plan's dialogStep, the only one the fill may type on (fillableNow).
 */
export function mergeDialogStep(plan, got, page, { again = false, last = false } = {}) {
  const base = withoutResumePicks(plan);
  const held = base.fields ?? [];
  const aside = base.away ?? [];
  const idOf = (f) => `${kindOf(f)}|${isUnnamed(f) ? '' : questionOf(f.label)}`;
  const pathOf = (f) => (kindOf(f) === 'file' ? f.path ?? (base.uploads ?? []).find((u) => f.selector && u.selector === f.selector)?.path : undefined);

  const read = got.fields.filter((f) => !isFileChoice(f));
  const isQuestion = (f) => kindOf(f) !== 'file';
  // Once a question of the entry on screen has its answer, the answers of an earlier entry stay out of it.
  const isUnderWay = held.some((h) => h.step === page && isQuestion(h) && hasValue(h.value));
  const movedTo = new Map();
  const earlier = new Set();
  for (const id of new Set(read.map(idOf))) {
    const now = read.filter((f) => idOf(f) === id);
    const isSame = again || !isQuestion(now[0]);
    const stands = (h) => Boolean(h.selector) && now.some((s) => s.selector === h.selector);
    const live = held.filter((f) => idOf(f) === id && (isSame ? f.step === undefined || f.step === page : f.step === undefined && stands(f)));
    const back = isSame ? aside.filter((f) => idOf(f) === id && f.step === page && !(f.earlier && isUnderWay)) : [];
    const isInPlace = live.length === now.length && live.every(stands);
    const isBack = back.length === now.length && live.every((f) => !hasValue(f.value) && !pathOf(f));
    const own = isBack ? back : isInPlace ? live : [...live, ...back];
    const found = own.length ? pairs(own, now) : [];
    for (const [from, to] of found ?? []) movedTo.set(from, to);
    // Fields that cannot be told apart are asked again, so what they held is an earlier entry: named, never typed again.
    for (const f of [...live, ...back]) if (!movedTo.has(f) && !isInPlace) earlier.add(f);
  }
  if (!again) for (const f of [...held, ...aside]) if (f.step === page && isQuestion(f)) earlier.add(f);
  // Only a field that holds its own answer is settled. What code answered for another one was given for the question as
  // the plan holds it elsewhere, or for one of several fields that ask the same.
  const keepsAnswer = new Set([...movedTo].filter(([from]) => hasValue(from.value)).map(([, to]) => to));
  const asksSame = (a, f) => a !== f && isQuestion(a) && !isUnnamed(a) && isAskedAgain(a, f);
  const ask = read.filter((f) => isQuestion(f) && !keepsAnswer.has(f) && !isUnnamed(f)
    && ([...held, ...aside].some((h) => hasValue(h.value) && asksSame(h, f)) || (hasValue(f.value) && read.some((o) => asksSame(o, f)))));
  const blank = ({ value: _v, source: _s, reusedFrom: _r, ...f }) => f;
  const shown = new Map(read.map((f) => [f, ask.includes(f) ? blank(f) : f]));

  const taken = new Set(got.fields.map((f) => f.selector).filter(Boolean));
  const placed = new Set(movedTo.values());
  const added = read.filter((f) => !placed.has(f)).map((f) => ({ ...shown.get(f), step: page }));
  const keep = [];
  const away = [];
  for (const f of [...held, ...aside.filter((a) => movedTo.has(a))]) {
    const to = movedTo.get(f);
    const path = pathOf(f);
    const isTaken = Boolean(f.selector) && taken.has(f.selector);
    if (to) {
      const { path: _p, earlier: _e, ...rest } = f;
      keep.push({ ...(hasValue(f.value) ? placedAt(rest, to) : { ...rest, ...shown.get(to) }), ...(isUnnamed(f) ? { label: to.label } : {}), step: page });
    } else if (f.step === page || earlier.has(f) || (last && f.step > page) || (path && isTaken)) {
      // An upload stands on its selector, so one whose selector names another field now is set aside too.
      if (hasValue(f.value) || path) away.push({ ...f, selector: null, step: f.step ?? page, ...(isUnnamed(f) ? { label: '' } : {}), ...(path ? { path } : {}), ...(earlier.has(f) ? { earlier: true } : {}) });
    } else keep.push(isTaken ? { ...f, selector: null } : f);
  }
  const fields = [...keep, ...added];
  // An upload stands on its file field's selector, so the list follows the fields.
  const paths = new Map([...(base.uploads ?? []), ...got.uploads].map((u) => [u.selector, u]));
  for (const [from, to] of movedTo) if (kindOf(to) === 'file' && pathOf(from) && !got.uploads.some((u) => u.selector === to.selector)) paths.set(to.selector, { ...paths.get(from.selector), path: pathOf(from), selector: to.selector });
  const uploads = fields.filter((f) => kindOf(f) === 'file' && f.selector && paths.has(f.selector)).map((f) => paths.get(f.selector));
  const moved = [...movedTo].filter(([from, to]) => from.selector !== to.selector && hasValue(from.value)).map(([, to]) => to);
  const { away: _, ...rest } = base;
  const allAway = [...aside.filter((f) => !movedTo.has(f)).map((f) => (earlier.has(f) ? { ...f, earlier: true } : f)), ...away]
    .filter((f) => !(f.path && uploads.some((u) => u.path === f.path)));
  return { plan: { ...rest, fields, uploads, ...(allAway.length ? { away: allAway } : {}), dialogStep: page }, added, moved, away, ask };
}
