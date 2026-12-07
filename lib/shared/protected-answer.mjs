// Shared module. Source of truth: career-ops-student-pack lib/shared/protected-answer.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// A protected question outside the EEO block (Citizenship Status and the rest of PROTECTED_Q with no EEO key) is filled
// by code only from an exact answer already in the profile: the saved answer for that exact normalized question, or
// for a citizenship-status label its saved general key. No substring, token-overlap, reworded-match or rule lookup
// reaches it. Health, medical, accommodation, disability, sexual or gender identity and pregnancy questions
// (NEVER_STORED_Q) are reused the same way: only from an answer the user saved for that exact question, and a rule never
// answers any of them. Reads only; nothing here saves. Values are returned, never logged or put in errors.

// ---- Copied verbatim from form-answers.mjs (exports dropped, only the helpers this file uses): shared modules import
// only node: builtins, so each file carries what it needs. Change them in form-answers.mjs first, then copy them here
// unchanged; tests/shared/copied-blocks.test.mjs compares every copied declaration with its source.
const norm = (text) => String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();

const PROTECTED_Q = /\b(gender|sex|sexual|sexuality|transgender|lgbt\w*|queer|race|racial|ethnic\w*|hispanic|latin[oax]|disabilit\w*|disabled|veteran|military status|accommodat\w*|health|medical|pronouns?|age|religion|religious|faith|national origin|nationality|ancestry|caste|citizenship status)\b/;

const isProtectedQuestion = (label) => PROTECTED_Q.test(norm(label));
// ---- End of the copied block.

export const PROTECTED_GENERAL_KEYS = Object.freeze({ citizenship: Object.freeze(['citizenship_status', 'citizenship', 'us_citizen']) });

export const NEVER_STORED_Q = /\b(health|medical|accommodat\w*|disabilit\w*|disabled|lgbt\w*|queer|sexual|sexuality|gender identity|transgender|pregnan\w*)\b/;

const CITIZENSHIP_LABELS = new Set(['citizenship status', 'us citizenship status', 'u s citizenship status']);

// 'citizenship' only for the whole label "Citizenship Status" (optionally "What is your", "Please select your",
// "Please indicate your" or "Your" first); a reworded label such as "country of citizenship" or "dual citizenship"
// asks something else and gets null.
export function protectedGeneralKey(label) {
  const text = norm(label).replace(/^(what is your|please select your|please indicate your|your) /, '');
  return CITIZENSHIP_LABELS.has(text) ? 'citizenship' : null;
}

// Every protected question reuses an exact saved answer; NEVER_STORED_Q stays exported for the callers that name these
// categories, but no longer blocks reuse of the user's own exact answer.
export const canReuseProtected = (label) => isProtectedQuestion(label);

const readValue = (v) => (typeof v === 'boolean' ? (v ? 'Yes' : 'No') : typeof v === 'number' ? String(v) : typeof v === 'string' && v.trim() ? v.trim() : null);

/**
 * savedProtectedAnswer(label, answers, { eeo }) -> { key, value } from an exact saved answer, or null. answers is the
 * profile's application_answers map; eeo is the caller's EEO key for the label (any key means the EEO path owns it).
 */
export function savedProtectedAnswer(label, answers, { eeo = null } = {}) {
  if (!isProtectedQuestion(label) || eeo || !canReuseProtected(label)) return null;
  const want = norm(label);
  for (const [k, v] of Object.entries(answers?.questions ?? {})) {
    const value = readValue(v);
    if (norm(k) === want && value !== null) return { key: `questions.${k}`, value };
  }
  const general = protectedGeneralKey(label);
  if (!general) return null;
  for (const k of PROTECTED_GENERAL_KEYS[general]) {
    const value = readValue(answers?.[k]);
    if (value !== null) return { key: k, value };
  }
  for (const k of PROTECTED_GENERAL_KEYS[general]) {
    const value = readValue(answers?.general_answers?.[k]);
    if (value !== null) return { key: `general_answers.${k}`, value };
  }
  return null;
}
