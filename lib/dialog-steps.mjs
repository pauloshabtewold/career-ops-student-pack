// The questions of an application dialog (the Easy Apply filler) in a fill plan. The dialog numbers its fields with a
// counter, so a field's id, and with it its selector, names another field once the dialog or the page was opened again.
// A question is therefore known by its step, its label and its kind; the selector is only where it stands now.
// The resume is never a question here: every tailored resume has the same file name, so only apply-gate's resume rows
// and the student's confirmation settle it, and that confirmation holds for one opening of the dialog.
import { basename } from 'node:path';

export const isDialogPlan = (plan) => plan?.via === 'easy-apply';

// The plan field a student's confirmation is kept under when no step shows which resume the application sends.
export const RESUME_AS_SHOWN = 'resume-as-shown';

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
  const isPick = (f) => isResumePick(plan, f) || isFileChoice(f) || (kindOf(f) === 'file' && /^user\b/.test(squash(f.source)) && isResumeName(plan, f.value));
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
 * mergeDialogStep(plan, got) -> { plan, added, moved, gone }: the plan with the fields of one dialog step (got, from
 * planFieldsFromRead) merged in. It works by:
 * 1. dropping the resume confirmations and the list of stored resumes, which the resume rows of the gate settle;
 * 2. moving each question the plan holds for this step (known by the step's first question, or when a new first question
 *    appeared by its unchanged place) to where the read shows it, its answer kept; several fields of one question that cannot be told apart are asked again instead;
 * 3. adding the rest as new fields;
 * 4. dropping a question of this step the page no longer asks (it hung on another answer);
 * 5. taking the selector off any field of another step whose selector now names a field of this one, and keeping this step
 *    as the plan's dialogStep, the only one the fill may type on (fillableNow).
 */
export function mergeDialogStep(plan, got) {
  const base = withoutResumePicks(plan);
  const held = base.fields ?? [];
  const shown = got.fields.filter((f) => !isFileChoice(f));
  const idOf = (f) => `${kindOf(f)}|${isUnnamed(f) ? '' : questionOf(f.label)}`;
  const step = shown.length ? idOf(shown[0]) : '';

  const movedTo = new Map();
  const dropped = new Set();
  for (const id of new Set(shown.map(idOf))) {
    const now = shown.filter((f) => idOf(f) === id);
    const same = held.filter((f) => idOf(f) === id);
    const ofStep = same.filter((f) => f.step === undefined || f.step === step);
    const own = ofStep.length ? ofStep : same.filter((f) => f.selector && now.some((s) => s.selector === f.selector));
    const found = own.length ? pairs(own, now) : [];
    if (found === null) for (const f of own) dropped.add(f);
    else for (const [from, to] of found) movedTo.set(from, to);
  }

  const gone = step ? held.filter((f) => f.step === step && !movedTo.has(f) && !dropped.has(f)) : [];
  const taken = new Set(got.fields.map((f) => f.selector).filter(Boolean));
  const placed = new Set(movedTo.values());
  const added = shown.filter((f) => !placed.has(f)).map((f) => ({ ...f, step }));
  const keep = held.filter((f) => !dropped.has(f) && !gone.includes(f)).map((f) => {
    const to = movedTo.get(f);
    if (to) return { ...(hasValue(f.value) ? placedAt(f, to) : { ...f, ...to }), ...(isUnnamed(f) ? { label: to.label } : {}), step };
    return f.selector && taken.has(f.selector) ? { ...f, selector: null } : f;
  });
  const fields = [...keep, ...added];
  // An upload stands on its file field's selector, so the list follows the fields.
  const paths = new Map([...(base.uploads ?? []), ...got.uploads].map((u) => [u.selector, u]));
  for (const [from, to] of movedTo) if (kindOf(to) === 'file' && paths.has(from.selector) && !got.uploads.some((u) => u.selector === to.selector)) paths.set(to.selector, { ...paths.get(from.selector), selector: to.selector });
  const uploads = fields.filter((f) => kindOf(f) === 'file' && f.selector && paths.has(f.selector)).map((f) => paths.get(f.selector));
  const moved = [...movedTo].filter(([from, to]) => from.selector !== to.selector).length;
  return { plan: { ...base, fields, uploads, dialogStep: step }, added, moved, gone };
}
