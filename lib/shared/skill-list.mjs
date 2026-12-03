// Shared module. Source of truth: career-ops-student-pack lib/shared/skill-list.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// The skill, build and resume-addition list. It is made every 50 submitted applications and on request, from the jobs
// ranked into the queue since the last list, and only once at least 15 such postings exist: a list over a handful of
// postings is too noisy to act on. A posting the user applied to counts double, because those are the jobs the user
// actually wants. Pure: each repo passes its own posting texts, requirement-phrase reader and suggestion map; this
// module reads no file and makes no model call.

export const EVERY_SUBMITTED = 50;
export const MIN_POSTINGS = 15;
export const APPLIED_WEIGHT = 2;
export const MAX_ITEMS = 10;

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** mentions(text, phrase) -> the phrase appears as a whole word or phrase, case-blind ("c++" and "ci/cd" included). */
export const mentions = (text, phrase) => new RegExp(`(^|[^a-z0-9+#])${escapeRe(String(phrase).toLowerCase())}([^a-z0-9+#]|$)`, 'i').test(String(text ?? '').toLowerCase());

/**
 * listDue({ submitted, state }) -> { due, since, next }: due once the submitted-application count has grown by
 * EVERY_SUBMITTED since the last list (state.submitted_at_list, 0 when no list was made yet).
 */
export function listDue({ submitted, state = {} }) {
  const at = Number.isInteger(state?.submitted_at_list) ? state.submitted_at_list : 0;
  const n = Number.isInteger(submitted) ? submitted : 0;
  return { due: n - at >= EVERY_SUBMITTED, since: n - at, next: at + EVERY_SUBMITTED };
}

const COUNTED_MAX = 5000;

/**
 * nextState({ submitted, date, at, counted, state }) -> the state to save after a list was made: the submitted count,
 * the date, the time it was made (ms) and the keys of every posting counted so far (the last COUNTED_MAX), so a jd file
 * saved again later is not counted twice.
 */
export function nextState({ submitted, date, at = null, counted = [], state = {} }) {
  const keys = [...new Set([...(Array.isArray(state?.counted) ? state.counted : []), ...counted.filter(Boolean)])].slice(-COUNTED_MAX);
  return {
    submitted_at_list: Number.isInteger(submitted) ? submitted : 0,
    last_list_date: date,
    ...(Number.isFinite(at) ? { last_list_at: at } : {}),
    ...(keys.length ? { counted: keys } : {}),
  };
}

/**
 * eligiblePostings(postings, state) -> postings ranked into the queue after the last list (all when none was made).
 * A posting is { text, applied, date, at?, key? }: at (ms) is compared with state.last_list_at when both exist, so a
 * posting saved later on the list day still counts; otherwise its date must be after state.last_list_date. A posting
 * whose key an earlier list counted is left out.
 */
export function eligiblePostings(postings, state = {}) {
  const since = typeof state?.last_list_date === 'string' ? state.last_list_date : '';
  const sinceAt = Number.isFinite(state?.last_list_at) ? state.last_list_at : null;
  const counted = new Set(Array.isArray(state?.counted) ? state.counted : []);
  const after = (p) => (sinceAt !== null && Number.isFinite(p.at) ? p.at > sinceAt : !since || String(p.date ?? '') > since);
  return (postings ?? []).filter((p) => p && String(p.text ?? '').trim() && !(p.key && counted.has(p.key)) && after(p));
}

/**
 * buildSkillList({ postings, resumeText, bankText, skillsText, phrasesOf, suggestionOf, minPostings }) ->
 * { ok, reason?, postings, applied, learn, build, add }.
 * postings: [{ text, applied, date }] already filtered to the window (eligiblePostings). phrasesOf(text) -> requirement
 * phrases of one posting (each repo's reader); suggestionOf(phrase) -> a thing to build or do, or null.
 * learn: phrases the resume and the bank never mention, by weight (applied postings count APPLIED_WEIGHT).
 * build: the suggestions for the top learn phrases. add: phrases the postings want that a banked bullet already shows
 * but the resume's Skills text (skillsText) does not list: a resume addition backed by the user's own bullet.
 */
export function buildSkillList({ postings, resumeText = '', bankText = '', skillsText = '', phrasesOf, suggestionOf = () => null, minPostings = MIN_POSTINGS }) {
  const list = postings ?? [];
  const applied = list.filter((p) => p.applied).length;
  if (list.length < minPostings) {
    return { ok: false, reason: `only ${list.length} posting(s) ranked into the queue since the last list; the list needs at least ${minPostings}`, postings: list.length, applied, learn: [], build: [], add: [] };
  }
  const tally = new Map();
  for (const p of list) {
    const weight = p.applied ? APPLIED_WEIGHT : 1;
    for (const phrase of new Set((phrasesOf(p.text) ?? []).map((x) => String(x).toLowerCase().trim()).filter(Boolean))) {
      const t = tally.get(phrase) ?? { phrase, weight: 0, postings: 0, applied: 0 };
      t.weight += weight;
      t.postings += 1;
      if (p.applied) t.applied += 1;
      tally.set(phrase, t);
    }
  }
  const ranked = [...tally.values()].filter((t) => t.postings >= 2).sort((a, b) => b.weight - a.weight || b.postings - a.postings || a.phrase.localeCompare(b.phrase));
  const learn = ranked.filter((t) => !mentions(resumeText, t.phrase) && !mentions(bankText, t.phrase)).slice(0, MAX_ITEMS).map((t) => ({ ...t, suggestion: suggestionOf(t.phrase) }));
  const build = [...new Set(learn.map((t) => t.suggestion).filter(Boolean))].slice(0, 5);
  const add = ranked.filter((t) => mentions(bankText, t.phrase) && !mentions(skillsText, t.phrase)).slice(0, MAX_ITEMS);
  return { ok: true, postings: list.length, applied, learn, build, add };
}

/** renderSkillList(list, { trigger }) -> plain markdown lines for the digest or the terminal. */
export function renderSkillList(list, { trigger = 'on request' } = {}) {
  if (!list.ok) return [`Skill list (${trigger}): not made: ${list.reason}.`];
  const out = [`Skill list (${trigger}): from ${list.postings} posting(s) ranked into the queue, ${list.applied} applied (counted double).`];
  out.push('Skills to learn:');
  if (!list.learn.length) out.push('  - none: every requirement seen in 2 or more postings is already on your resume or in your bullet bank');
  for (const t of list.learn) out.push(`  - ${t.phrase} (weight ${t.weight}: ${t.postings} posting(s), ${t.applied} applied)`);
  out.push('Things to build:');
  if (!list.build.length) out.push('  - none');
  for (const b of list.build) out.push(`  - ${b}`);
  out.push('Resume additions (a bullet in your bank already shows these; add them to your Skills line):');
  if (!list.add.length) out.push('  - none');
  for (const t of list.add) out.push(`  - ${t.phrase} (in ${t.postings} posting(s))`);
  return out;
}
