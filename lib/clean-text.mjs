// Writing-rule cleanup for every letter and message the pack drafts: straight quotes, no em or en dashes, none of the
// stock phrases that make a letter read as generated, single spaces. The typography characters are built from code
// points so this file passes scripts/lint-files.mjs.
const ch = (code) => String.fromCodePoint(code);
const EM = ch(0x2014);
const EN = ch(0x2013);
const SINGLE = new RegExp(`[${ch(0x2018)}${ch(0x2019)}]`, 'g');
const DOUBLE = new RegExp(`[${ch(0x201c)}${ch(0x201d)}]`, 'g');

// Stock phrases that make a letter read as generated, each with a plain rewrite that keeps the sentence whole: deleting
// one mid-sentence left broken or changed sentences ("I am passionate about X" read "I am X") that still passed the fact
// gate. An empty rewrite marks a closing line that is dropped only when it stands as its own sentence; inside a longer
// sentence it stays as written and stockPhrases() names it, so the caller can flag it. "I am confident that" is the one
// opener whose removal always leaves a whole clause.
const REWRITES = Object.freeze([
  ['I am writing to express my interest in', 'I am applying for'],
  ['I am excited to apply for', 'I am applying for'],
  ['I am thrilled to', 'I am glad to'],
  ['I believe I would be a great fit', 'I would be a good match'],
  ['I am confident that', null],
  ['Thank you for your time and consideration', ''],
  ['I look forward to hearing from you', ''],
  ['passionate about', 'interested in'],
  ['dynamic team', 'team'],
  ['fast-paced environment', 'fast-moving team'],
  ['leverage my skills', 'use my skills'],
  ['hit the ground running', 'start contributing quickly'],
  ['I am eager to', 'I want to'],
  ['aligns with my', 'fits my'],
  ['I would welcome the opportunity', 'I would like the chance'],
  // The resume voice gate's banned phrases (shared/resume-tailor.mjs VOICE_BANNED), longer forms first.
  ["in today's fast-paced world", 'today'],
  ['results-oriented', 'focused on results'],
  ['results-driven', 'focused on results'],
  ['proven track record', 'record'],
  ['demonstrated ability to', 'ability to'],
  ['leveraged', 'used'],
  ['leveraging', 'using'],
  ['leverage', 'use'],
  ['spearheaded', 'led'],
  ['spearheading', 'leading'],
  ['spearhead', 'lead'],
  ['facilitated', 'ran'],
  ['facilitating', 'running'],
  ['synergies', 'shared work'],
  ['synergy', 'shared work'],
  ['cutting-edge', 'modern'],
  ['cutting edge', 'modern'],
  ['best practices', 'sound practices'],
  ['significant impact', 'real effect'],
  ['measurable impact', 'clear effect'],
  ['orchestrated', 'coordinated'],
  ['championed', 'pushed for'],
  ['utilized', 'used'],
  ['delve', 'dig'],
  ['tapestry', 'mix'],
  ['pivotal', 'key'],
]);
export const STOCK_PHRASES = Object.freeze(REWRITES.map(([phrase]) => phrase));

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Code (fenced blocks and backtick spans) and URLs are set aside before the cleanup and put back unchanged after it.
const OPEN = ch(0xe000);
const CLOSE = ch(0xe001);
const VERBATIM = /```[\s\S]*?```|`[^`\n]+`|\bhttps?:\/\/[^\s<>"')\]]+/g;
const SLOT = new RegExp(`${OPEN}(\\d+)${CLOSE}`, 'g');

// Normalizes typographic quotes to straight quotes and replaces dashes per the rule below; code and URLs are untouched.
export function clean(text) {
  const kept = [];
  const masked = String(text ?? '').replace(VERBATIM, (m) => `${OPEN}${kept.push(m) - 1}${CLOSE}`);
  return tidy(masked).replace(SLOT, (_, i) => kept[Number(i)]);
}

function tidy(text) {
  let out = text.replace(SINGLE, "'").replace(DOUBLE, '"');
  // A dash that closes a range (a number or amount on the left; a number, amount, month or "present" on the right) becomes
  // a hyphen, so an amount range or "2019 to present" stays a range; anywhere else it is a clause break and becomes a comma.
  out = out.replace(RANGE_DASH, '$1$2-');
  // An unspaced en dash between two capitalized words joins two names (Python\u2013Go, Boston\u2013NYC), so it is a hyphen
  // too; between lowercase words it stays a clause break.
  out = out.replace(JOIN_DASH, '-');
  out = out.replace(new RegExp(`\\s*[${EM}${EN}]\\s*`, 'g'), ', ');
  for (const [phrase, plain] of REWRITES) {
    if (plain === null) out = out.replace(new RegExp(`(?<![\\p{L}])${escape(phrase)}(?:\\s*[.!](?=\\s|$)|\\s+|$)`, 'gimu'), '');
    else if (plain) out = out.replace(phraseRe(phrase), (m) => (/^\p{Lu}/u.test(m) ? plain[0].toUpperCase() + plain.slice(1) : plain));
    else out = out.replace(new RegExp(`(^|[.!?]\\s+)${escape(phrase)}[ \\t]*(?:[.!](?=\\s|$)|$)`, 'gimu'), '$1');
  }
  return out
    .replace(/ {2,}/g, ' ')
    .replace(/ +([,.;:!?])/g, '$1')
    .replace(/,{2,}/g, ',')
    .replace(/^[ \t]+|[ \t]+$/gm, '')
    .replace(/(^|[.!?]\s+)([a-z])/g, (_, a, b) => a + b.toUpperCase());
}

const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const phraseRe = (phrase) => new RegExp(`(?<![\\p{L}])${escape(phrase)}(?![\\p{L}])`, 'giu');
// The end word must be whole and close the clause or lead into a number, so a dash before "now I run it" stays a clause break.
// A month name on the left closes a range only into a month, a year or an end word (Jan \u2013 Mar 2025, May \u2013 2026),
// since "May \u2013 3 weeks" and "may \u2014 2 times" are clause breaks and "may" is also a verb.
const RANGE_END = `(?:present|now|today|current|${MONTH})\\b(?=[ \\t]*(?:[\\d.,;:!?)]|\\r?\\n|$))`;
const RANGE_DASH = new RegExp(`(\\d[%A-Za-z+]*)\\s*[${EM}${EN}]\\s*(?=[$${ch(0x20ac)}${ch(0xa3)}]?\\d|${RANGE_END})|(\\b${MONTH})\\s*[${EM}${EN}]\\s*(?=\\d{4}\\b|${RANGE_END})`, 'gi');

const JOIN_DASH = new RegExp(`(?<=\\p{Lu}[\\p{L}\\p{N}]*)${EN}(?=\\p{Lu})`, 'gu');

// The stock phrases a cleaned text still holds: a closing line kept inside a longer sentence, never rewritten.
export const stockPhrases = (text) => STOCK_PHRASES.filter((p) => phraseRe(p).test(String(text ?? '')));
