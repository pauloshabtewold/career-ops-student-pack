// Job-text trim for triage prompts (lever jd_trim): the body of the requirement, eligibility, location and compensation
// sections, up to a word budget, with the first N characters as the fallback (the personal local/v2/lib/jd-trim.mjs
// rule). A heading is a markdown `#` line or a short line ending in a colon; heading lines mark sections only, so they
// neither count against the budget nor appear in the output. Benefits and company blurbs are dropped. When no section
// matches, or the kept body is shorter than MIN_BODY_WORDS (a lone short section would starve the model), the first
// fallbackChars characters go instead, cut at the word budget too; fallbackChars scales with the word budget (8
// characters a word) so a milder setting also gives more fallback text.

export const DEFAULT_WORDS = 300;
export const CHARS_PER_WORD = 8;
export const FALLBACK_CHARS = DEFAULT_WORDS * CHARS_PER_WORD;
export const MIN_BODY_WORDS = 15;
const KEEP = /\b(requirements?|qualifications?|what you('ll| will)? (need|bring)|who you are|eligib\w*|must have|minimum|basic qualifications|location|where you('ll| will)? work|compensation|salary|pay( range)?|work authori[sz]ation)\b/i;
const HEADING = /^\s*(#{1,6}\s+\S|[A-Z][A-Za-z '&/()-]{2,60}:\s*$)/;

// Cuts job text to the kept section bodies, at most `words` words; fallbackChars caps the text of a posting with no
// (or too little) kept body.
export function trimJobText(text, { words = DEFAULT_WORDS, fallbackChars = words * CHARS_PER_WORD } = {}) {
  const source = String(text ?? '');
  const body = [];
  let keep = false;
  for (const line of source.split('\n')) {
    if (HEADING.test(line)) {
      keep = KEEP.test(line);
      continue;
    }
    if (keep && line.trim()) body.push(...line.trim().split(/\s+/));
  }
  if (body.length < Math.min(MIN_BODY_WORDS, words)) {
    // Short words fit more than `words` words into fallbackChars, so the fallback is cut at the word budget as well,
    // keeping the text's own line breaks.
    const head = source.slice(0, fallbackChars);
    const seen = [...head.matchAll(/\S+/g)];
    return seen.length > words ? head.slice(0, seen[words].index).trimEnd() : head;
  }
  return body.slice(0, words).join(' ');
}
