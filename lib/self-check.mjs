// Pre-submit self-check for each fill plan, run before the item may enter a batch. Plain code: the letter names this
// plan's company and role, repeated words, double spaces, unmatched brackets, sentence-start case, and enough overlap
// between the resume and the skills the job text names. A required field still blank is only reported (a note): the
// session asks every blank required field in one message (session-fill.mjs leftovers) and apply-gate.mjs record refuses a
// form whose required field is still empty, so it never keeps the item out. Mechanical faults are fixed once; anything
// else flags the item and keeps it out of the batch on both review orders.
import { existsSync, readFileSync } from 'node:fs';
import { SKILL_TERMS } from './fact-gate.mjs';

// Skill floor: the share of the tool and skill terms (lib/fact-gate.mjs SKILL_TERMS, three letters or more) the posting
// names that the resume also names. The whole-posting word overlap (keywordOverlap below) sits near 10% for real postings
// against a real resume, because a posting has far more unique words than a resume, so it is not the measure. Postings
// naming fewer than MIN_SKILL_TERMS skills are not judged.
export const SKILL_FLOOR = 0.25;
export const MIN_SKILL_TERMS = 3;
export const KEYWORD_FLOOR = 0.15;
const STOP = new Set('a an and are as at be by for from has have in is it of on or our that the their this to we will with you your'.split(' '));

const words = (text) => String(text ?? '').toLowerCase().match(/[a-z][a-z0-9+#.-]{2,}/g) ?? [];

// Share of job keywords (stop words ignored) present in the resume; 1 when the job text has none.
export function keywordOverlap(resumeText, jobText) {
  const job = new Set(words(jobText).filter((w) => !STOP.has(w)));
  if (!job.size) return 1;
  const resume = new Set(words(resumeText));
  return [...job].filter((w) => resume.has(w)).length / job.size;
}

const TERMS = SKILL_TERMS.filter((t) => t.length > 2);
const termRe = new Map(TERMS.map((t) => [t, new RegExp(`(?<![a-z0-9+#])${t.replace(/[+#.]/g, (c) => `\\${c}`)}(?![a-z0-9+#])`, 'i')]));

// { named, shared, share }: skill terms the job text names, how many of those the resume names, and the share (1 when
// the job names none).
export function skillOverlap(resumeText, jobText) {
  const named = TERMS.filter((t) => termRe.get(t).test(String(jobText ?? '')));
  const shared = named.filter((t) => termRe.get(t).test(String(resumeText ?? '')));
  return { named: named.length, shared: shared.length, share: named.length ? shared.length / named.length : 1 };
}

function fixText(text) {
  return String(text ?? '')
    .replace(/\b(\w+)(\s+\1\b)+/gi, '$1')
    .replace(/ {2,}/g, ' ')
    .replace(/(^|[.!?]\s+)([a-z])/g, (_, a, b) => a + b.toUpperCase());
}

function bracketsBalanced(text) {
  const pairs = { ')': '(', ']': '[', '}': '{' };
  const stack = [];
  for (const c of String(text ?? '')) {
    if ('([{'.includes(c)) stack.push(c);
    else if (pairs[c] && stack.pop() !== pairs[c]) return false;
  }
  return stack.length === 0;
}

// The letter text: plan.letter, else the file at plan.cover.
const letterOf = (plan) => plan.letter ?? (plan.cover && existsSync(plan.cover) ? readFileSync(plan.cover, 'utf8') : null);

// plan = { company, role, fields: [{ label, required, value }], letter | cover (letter file path), resumeText, jobText }
// Returns { ok, fixed, flags, notes, plan } where plan carries the fixed letter and field values.
export function check(plan, { floor = SKILL_FLOOR } = {}) {
  const flags = [];
  const fixed = [];
  const out = { ...plan, letter: letterOf(plan), fields: (plan.fields ?? []).map((f) => ({ ...f })) };
  if (out.letter) {
    const next = fixText(out.letter);
    if (next !== out.letter) fixed.push('letter spacing, repeated words or sentence case');
    out.letter = next;
    const lower = next.toLowerCase();
    if (plan.company && !lower.includes(String(plan.company).toLowerCase())) flags.push(`letter does not name the company ${plan.company}`);
    if (plan.role && !lower.includes(String(plan.role).toLowerCase())) flags.push(`letter does not name the role ${plan.role}`);
    if (!bracketsBalanced(next)) flags.push('letter has unmatched brackets');
  }
  for (const f of out.fields) {
    if (typeof f.value === 'string') {
      const next = f.value.replace(/ {2,}/g, ' ').trim();
      if (next !== f.value) fixed.push(`spacing in ${f.label}`);
      f.value = next;
    }
  }
  const notes = out.fields.filter((f) => f.required && (f.value === undefined || f.value === null || f.value === '')).map((f) => `required field empty: ${f.label}; asked in the session before the summary`);
  if (plan.resumeText && plan.jobText) {
    const skills = skillOverlap(plan.resumeText, plan.jobText);
    if (skills.named >= MIN_SKILL_TERMS && skills.share < floor) flags.push(`resume names ${skills.shared} of the ${skills.named} skills the job names (${Math.round(skills.share * 100)}%, floor ${Math.round(floor * 100)}%)`);
  }
  return { ok: flags.length === 0, fixed, flags, notes, plan: out };
}

// Review order. T8 off (default): with the reviewer on, the modes/review.md review runs on every item first, as in v0.4,
// then the checks. T8 on: the checks run first and only items they pass go to the review. A flagged item stays out of
// the batch either way. review(plan) is async and returns { ok, notes }.
export async function checkAndReview(plan, { reviewerOn = false, t8On = false, review = null } = {}) {
  const runReview = reviewerOn && review;
  if (t8On) {
    const res = check(plan);
    if (!res.ok || !runReview) return { ...res, reviewed: false };
    const rv = await review(res.plan);
    return { ...res, ok: rv.ok, flags: rv.ok ? res.flags : [...res.flags, ...(rv.notes ?? [])], flagged: rv.flagged ?? [], reviewed: true };
  }
  const rv = runReview ? await review(plan) : { ok: true, notes: [] };
  const res = check(plan);
  return { ...res, ok: res.ok && rv.ok, flags: rv.ok ? res.flags : [...res.flags, ...(rv.notes ?? [])], flagged: rv.flagged ?? [], reviewed: Boolean(runReview) };
}
