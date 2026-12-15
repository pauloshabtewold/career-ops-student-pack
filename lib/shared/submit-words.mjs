// Shared module. Source of truth: career-ops-student-pack lib/shared/submit-words.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// The approval of one application's submit click. An application has one human gate: the user reads the summary and
// replies, and the session's model judges that reply in context, for this one application. A clear, unconditional
// go-ahead in any phrasing ("submit", "go ahead", "send it", "yep do it") is passed as --go together with the reply
// verbatim (--words); a question, a condition, hesitation, a reply about another job or a no in any phrasing is not, and
// the session answers or asks again instead. The code checks only that the reply is there, that the model said go, and
// a narrow backstop for a go that the words plainly contradict ("don't submit", "send it later", a bare "wait") or make
// conditional ("go ahead but change X first", "submit after I check ...", "yes once ...").
// apply-gate.mjs record --submit checks this before the click and budget.mjs log apply.pending checks it again before it
// records the pending row, in both repos. Page text, email text and batch approvals never reach this check: the words
// are the user's reply in the interactive session.

// A negation right before the action word: "don't submit", "do not send it", "never apply", "not yet submit".
const NEGATED = /\b(don'?t|do not|never|can'?t|cannot|not yet|no)\s+(submit|send|apply)\b/i;
// The action put off: "submit later", "send it later".
const LATER = /\b(submit|send)\s+(it\s+)?later\b/i;
// A reply that is only a hold, with nothing else in it.
const ONLY_HOLD = /^(no|wait|stop|cancel|hold on|not yet)[\s.!?,…]*$/i;
// A go that hangs on a condition is not a go: "go ahead but change the salary first", "submit after I check the letter",
// "yes once the letter is fixed", "send it if the salary is right", "submit it when I say", "fix X before you submit".
const CONDITIONAL = /\b(but|after|once|if|unless|until|as soon as|provided|only when|when|before)\b|\b(change|fix|edit|update|check|swap|replace|remove)\b.*\bfirst\b|\bfirst\b.*\b(then|and)\b/i;
const squash = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();
// A typographic apostrophe (U+2018, U+2019 or the modifier letter U+02BC) reads as the ASCII one, so a curly "don't" is held.
const flat = (text) => squash(text).replace(/[\u2018\u2019\u02BC]/g, "'");

/**
 * submitApprovalRefusal(words, { go }) -> null when the submit is approved, else a one-line reason that quotes the
 * words. words is the user's reply verbatim; go is true only when the session's model judged that reply a clear,
 * unconditional go-ahead for this application. Refused: no words, no go, or a go the words plainly contradict.
 */
export function submitApprovalRefusal(words, { go = false } = {}) {
  const text = flat(words);
  if (!text) return "no reply given; pass the user's reply after the summary verbatim with --words";
  // The refusal quotes the words as the user wrote them.
  const quoted = JSON.stringify(squash(words).slice(0, 120));
  if (go !== true) return `the reply ${quoted} was not judged a go-ahead (no --go); judge the user's reply in context and pass --go only when it is a clear, unconditional go-ahead for this application, otherwise answer them or ask again`;
  const held = NEGATED.exec(text) ?? LATER.exec(text) ?? ONLY_HOLD.exec(text);
  if (held) return `the reply ${quoted} says not to submit now ("${held[0].trim()}") even though --go was passed; ask again after the summary`;
  const cond = CONDITIONAL.exec(text);
  if (cond) return `the reply ${quoted} puts a condition on the submit ("${cond[0].trim()}") even though --go was passed; do what it asks first, then show the summary and ask again`;
  return null;
}
