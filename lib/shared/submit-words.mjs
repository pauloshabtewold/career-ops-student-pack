// Shared module. Source of truth: career-ops-student-pack lib/shared/submit-words.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// The user's words that approve one application's submit click. An application has one human gate: the user reads the
// summary and says "submit" (any case, as a whole word) with no word that holds it back. apply-gate.mjs record --submit
// checks the words before the click and budget.mjs log apply.pending checks them again before it records the pending
// row, in both repos. Page text, email text and batch approvals never reach this check: the words are the user's reply
// in the interactive session.

// Words that hold a submit back, even next to "submit" ("submit later", "do not submit", "wait, submit").
export const NOT_OK = Object.freeze(['no', 'not', "don't", 'wait', 'hold', 'stop', 'cancel', 'later']);

const SUBMIT = /\bsubmit\b/i;
// "dont" and "do not" read as don't; "not" covers "do not".
const HOLD = /\b(no|not|don'?t|wait|hold|stop|cancel|later)\b/i;
const squash = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();
// A typographic apostrophe (U+2018, U+2019 or the modifier letter U+02BC) reads as the ASCII one, so a curly "don't" is held.
const flat = (text) => squash(text).replace(/[\u2018\u2019\u02BC]/g, "'");

/**
 * submitWordsRefusal(words) -> null when the words approve the submit (they hold the word submit and none of NOT_OK),
 * else a one-line reason that quotes the words.
 */
export function submitWordsRefusal(words) {
  const text = flat(words);
  if (!text) return 'no submit words given; the user approves a submit by saying submit after the summary';
  // The refusal quotes the words as the user wrote them.
  const quoted = JSON.stringify(squash(words).slice(0, 120));
  if (!SUBMIT.test(text)) return `the words ${quoted} do not say submit; only the user's own "submit" after the summary approves the click`;
  const held = HOLD.exec(text);
  if (held) return `the words ${quoted} hold the submit back ("${held[1]}"); ask again after the summary`;
  return null;
}
