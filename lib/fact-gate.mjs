// Invented-fact gate for drafted letters and messages, built to fail closed. A model can write a fluent line about a
// skill or a metric the student never had, and the posting is where most such lines come from, so the posting grounds
// nothing about the student. Checks, all whole-word (token or phrase boundary, never substring) after removing invisible
// characters and trademark signs, NFKC, digits of any script read as ASCII digits, and case folding:
// - Risk words: skill-like terms that cv.md and the answers lack: every known-tech term, every proper term of the posting
//   (capitalized inside a sentence, or opening a prose sentence, and not a common word), and every term in the posting's
//   requirement sections (Requirements, Qualifications, Skills, Preferred, You have, Nice to have ...) or in a sentence
//   with requirement wording (experience with, a plus, preferred). Generic narrative words of the posting (inventory,
//   campaigns, clinicians) are not risk words. A risk word anywhere in the letter is flagged, whatever the subject, clause
//   or sentence ("Your team uses Tableau" is flagged when the cv lacks Tableau). A posting word on the common-word list is
//   not a risk word unless it is known tech, or unless the posting capitalizes it mid-sentence in a form that is not itself
//   common (Looker, Planner, Teams): such a word is flagged wherever the letter capitalizes it. camelCase and joined tool
//   names (PowerBI, dbtCloud) are split.
// - The posting's own company (sources.company, else the first organization the posting names) passes only in fixed
//   honest frames (Dear <Company>, apply to / join / bring ... to <Company>, and the cover fixture's "the kind of work
//   <Company> describes"); cover.mjs writes "your team" instead of the name, so any other sentence naming the company
//   fails closed. The role title passes only in fixed contexts (the <role> role/position/opening, apply for the <role>,
//   apply to <Company> as a <role>, a wish to join, work or bring something as the <role>); anywhere else they must be
//   in cv.md or the answers.
//   A first-person experience claim (I worked/interned/was/know/use ...) turns those contexts off unless an apply, join
//   or wish word stands between the claim and the name, so "I interned at Acme" and "I held the <role> position" need
//   the cv.
// - Quantities (digits, number words, fractions, multipliers in any inflection, durations, ranks, ordinals, ranges)
//   must appear in cv.md or the answers as the same expression or its numeric equivalent.
// - A run of capitalized words inside a sentence (an organization) must appear in cv.md or the answers. The first word
//   of a sentence counts as a name too unless its lowercase form is a common word ("Google hired me" is checked, "Last
//   summer" is not).
// - A word mixing scripts (Latin with Cyrillic) or built of look-alike non-Latin letters is flagged.
// - "your team / your work / your product" with a first-person past work verb or membership in one clause, "your team /
//   you" as the subject of hired, brought me on, mentored or gave me an offer, and "an offer from your team" are flagged:
//   cover.mjs's first drafts say "your team" in place of the company name, so that wording must not carry a work claim.
//   Its company-only repair asks for no reference to the employer at all, and repairEmployerProblems lists the new
//   sentences of the reply that still refer to it.
// The check is plain code so it costs no tokens and never drifts.
import { COMMON_WORDS } from './common-words.mjs';
import { aliasKey } from './shared/resume-checks.mjs';

// Tool and skill terms checked in any case, even when the posting does not name them.
export const SKILL_TERMS = Object.freeze([
  'python', 'java', 'javascript', 'typescript', 'c++', 'c#', 'go', 'golang', 'rust', 'sql', 'r', 'matlab', 'excel', 'tableau',
  'power bi', 'looker', 'snowflake', 'react', 'node', 'aws', 'azure', 'gcp', 'docker', 'kubernetes', 'k8s', 'spark',
  'pyspark', 'hadoop', 'pandas', 'numpy', 'scikit-learn', 'tensorflow', 'pytorch', 'keras', 'salesforce', 'sap', 'stata',
  'spss', 'sas', 'figma', 'git', 'github', 'gitlab', 'linux', 'html', 'css', 'swift', 'kotlin', 'epic', 'cerner', 'dbt',
  'airflow', 'postgresql', 'postgres', 'mysql', 'mongodb', 'redis', 'kafka', 'bigquery', 'redshift', 'databricks', 'jira',
  'ai', 'ml', 'llm', 'nlp', 'etl', 'api', 'graphql', 'vba', 'quickbooks', 'hubspot', 'jenkins', 'terraform', 'php', 'ruby',
  'rails', 'scala', 'julia', 'perl', 'django', 'flask', 'angular', 'vue', 'solidworks', 'autocad', 'labview', 'arduino',
  'machine learning', 'deep learning', 'computer vision', 'google analytics', 'power automate', 'sharepoint', 'alteryx',
]);

// Known-tech terms written with a slash, which tokens split into single letters (A/B, CI/CD); matched as written.
const SLASH_TERMS = Object.freeze(['a/b', 'ci/cd'].map((t) => ({ text: t.toUpperCase(), re: new RegExp(`(?<![\\p{L}\\p{N}])${t.replace('/', '\\s*/\\s*')}(?![\\p{L}\\p{N}])`, 'iu') })));

// Known-tech terms that are also plain English words ("I'd go further", "a spark of interest", "I excel at"). They count as
// tech only in tech casing (Go, React, R; a capital counts even at a sentence's start, so the check fails closed) or
// within two words of a tech context word (go code, services in go, components with react, node.js).
const AMBIGUOUS_TECH = new Set(['go', 'r', 'rust', 'swift', 'spark', 'react', 'epic', 'node', 'excel', 'sap', 'ruby', 'rails', 'flask', 'julia', 'angular']);
const TECH_CONTEXT = new Set(['lang', 'language', 'languages', 'code', 'coding', 'service', 'services', 'framework', 'frameworks', 'programming', 'script', 'scripts', 'scripting', 'developer', 'developers', 'library', 'libraries', 'js', 'app', 'apps', 'component', 'components', 'backend', 'frontend', 'api', 'apis', 'server', 'servers', 'codebase']);

// True when an ambiguous term at token index i of the sentence's tokens is written as tech.
function usedAsTech(tokens, i, sentence) {
  const t = tokens[i];
  for (const d of [-2, -1, 1, 2]) if (TECH_CONTEXT.has(tokens[i + d]?.lower)) return true;
  if (sentence.slice(t.index + t.text.length).startsWith('.js')) return true;
  return /^\p{Lu}/u.test(t.text);
}

// Words that open a sentence or a letter, or name a day or month, and break a run of capitalized words.
const RUN_BREAK = new Set(
  "i i'm i've i'd i'll dear hello hi hiring manager managers team sincerely regards best thank thanks yours monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december".split(' '),
);

const flatten = (v) => (v === null || v === undefined ? '' : typeof v === 'object' ? Object.values(v).map(flatten).join(' ') : String(v));
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Invisible characters (soft hyphen, zero-width space and joiners, word joiner, BOM and the other default-ignorable
// code points) split a word without showing; they are removed before anything is read.
const INVISIBLE = /\p{Default_Ignorable_Code_Point}/gu;
export const stripInvisible = (s) => String(s ?? '').replace(INVISIBLE, '');
// Trademark, registered and copyright signs are dropped; NFKC would turn them into letters (Tableau(TM) -> TableauTM).
const MARKS = /[\u2122\u00ae\u00a9\u2120]/g;
// A decimal digit of any script becomes its ASCII digit. Unicode keeps each script's digits as one run starting at zero.
function asciiDigit(d) {
  if (d >= '0' && d <= '9') return d;
  let zero = d.codePointAt(0);
  while (/\p{Nd}/u.test(String.fromCodePoint(zero - 1))) zero -= 1;
  return String((d.codePointAt(0) - zero) % 10);
}
const norm = (s) => stripInvisible(s).replace(MARKS, '').normalize('NFKC').replace(/\p{Nd}/gu, asciiDigit).replace(/[\u2018\u2019\u02bc]/g, "'");

// Tokens: letters and digits, with a trailing ++ or # kept (c++, c#); hyphens, dots and apostrophes split.
const TOKEN_RE = /[\p{L}\p{N}]+(?:\+\+|#)?/gu;
const tokensOf = (s) => [...String(s).matchAll(TOKEN_RE)].map((m) => ({ text: m[0], lower: m[0].toLowerCase(), index: m.index }));
const phraseKey = (s) => ` ${tokensOf(s.toLowerCase()).map((t) => t.lower).join(' ')} `;

// Inflected forms reduced to candidate base forms (reports -> report, forecasting -> forecast, findings -> find, used and
// using -> use, doing -> do).
function formsOf(w) {
  const out = new Set([w]);
  const add = (s) => s.length >= 2 && out.add(s);
  const strip = (v) => {
    if (v.endsWith('ies')) add(`${v.slice(0, -3)}y`);
    if (v.endsWith('es')) add(v.slice(0, -2));
    if (v.endsWith('s') && !v.endsWith('ss')) add(v.slice(0, -1));
    for (const suf of ['ing', 'ed', 'er', 'est']) {
      if (v.length >= suf.length + 2 && v.endsWith(suf)) {
        const stem = v.slice(0, -suf.length);
        add(stem);
        add(`${stem}e`);
        if (/([b-df-hj-np-tv-z])\1$/.test(stem)) add(stem.slice(0, -1));
        if (stem.endsWith('i')) add(`${stem.slice(0, -1)}y`);
      }
    }
    if (v.endsWith('ly') && v.length > 5) add(v.slice(0, -2));
  };
  strip(w);
  for (const v of [...out]) if (v !== w) strip(v);
  return out;
}
const isCommon = (lower) => [...formsOf(lower)].some((f) => COMMON_WORDS.has(f));

// Number words with their values; vague counts (few, several) are not quantities.
const NUMBER_WORDS = Object.freeze({
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30,
  forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100, thousand: 1000, million: 1000000,
  dozen: 12, couple: 2, pair: 2, dozens: null, hundreds: null, thousands: null, millions: null,
});
const ORDINALS = Object.freeze({
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10, eleventh: 11,
  twelfth: 12, twentieth: 20, hundredth: 100,
});
const NUMBER_WORD = Object.keys(NUMBER_WORDS).join('|');
const ORDINAL = `${Object.keys(ORDINALS).join('|')}|\\d+(?:st|nd|rd|th)`;
const TIME_UNIT = 'years?|yrs|months?|semesters?|terms?|quarters?|summers?|weeks?|days?|hours?';
// True when the own text gives the value n with the same time unit (3 years, three years, 3-year).
function timeGrounded(own, n, unit) {
  const base = unit === 'yrs' ? 'year' : unit.replace(/s$/, '');
  const values = [n, ...Object.keys(NUMBER_WORDS).filter((w) => NUMBER_WORDS[w] === n)].map(String).map(escapeRe).join('|');
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${values})\\+?[\\s-]+(?:${base}s?${base === 'year' ? '|yrs' : ''})(?![\\p{L}\\p{N}])`, 'u').test(own.lower);
}
const UNIT = 'years?|yrs|months?|semesters?|terms?|quarters?|summers?|weeks?|days?|hours?|projects?|dashboards?|reports?|teams?|people|clients?|customers?|users?|students?|members?|apps?|tools?|models?|courses?|classes?|internships?|jobs?|roles?|awards?|times';
// Equivalent spellings of fractions and multipliers, as regex sources; the verbs match in every inflection.
const EQUIVALENTS = [
  'half|halve[sd]?|halving|1/2|50%',
  'third|1/3|33%',
  'quarter|1/4|25%',
  'twice|doubl(?:e[sd]?|ing)|2x|two times|2 times|twofold',
  'thrice|tripl(?:e[sd]?|ing)|3x|three times|3 times|threefold',
  'quadrupl(?:e[sd]?|ing)|4x|four times|4 times|fourfold',
  'number one|no\\.\\s*1|#\\s*1',
];
// Look-alike letters from Cyrillic and Greek that pass for Latin ones.
const CONFUSABLE = /^[\u0430\u0435\u043e\u0440\u0441\u0443\u0445\u0456\u0458\u0455\u0410\u0412\u0415\u041a\u041c\u041d\u041e\u0420\u0421\u0422\u0423\u0425\u0406\u0408\u0405\u03bf\u03b1\u03b5\u03b9\u03ba\u03bd\u03c1\u03c4\u03c5\u03c7\u0391\u0392\u0395\u0396\u0397\u0399\u039a\u039c\u039d\u039f\u03a1\u03a4\u03a5\u03a7]+$/u;

// Where a period ends a sentence. It does not when it closes a short title (St., Dr., Mr.), when it sits inside a name
// the caller knows (the company, the role, a name the CV writes with initials: J.P. Morgan, T. Rowe Price, A. O. Smith),
// or when it closes a run of single letters with periods (U.S., J.P., e.l.f.) and the next word is not capitalized ("the
// U.S. and Canada"). A run of initials before a capitalized word that is not such a name ends the sentence ("work in the
// U.S. My report ...", "my B.S. Building dashboards ..."), and so does one letter alone ("in Excel and R. Python ...").
// A line break always ends one. Each test reads at most 40 characters before the period, so a long text stays linear.
const SENTENCE_GAP = /(?<=[.!?:])\s+|\n+/gu;
const TITLE_END = /(?:^|[^\p{L}])(?:[Ss]t|[Dd]r|[Mm]rs?|[Mm]s|[Mm]t|[Jj]r|[Ss]r|[Pp]rof)\.$/u;
const INITIALS_END = /(?:^|[^\p{L}\p{N}.'\u2019])(?:\p{L}\.){2,}$/u;
// A name written with initials: one to four letters with periods and the capitalized word after them (U.S. Bank,
// T. Rowe, A. O. Smith, B.S. Computer), each one once and at most 50 of them, so a long CV stays cheap to split.
const INITIAL_NAME = /(?<![\p{L}\p{N}.'\u2019])(?:\p{L}\.[ \t]?){1,4}\p{Lu}[\p{L}\p{M}'\u2019-]*(?![\p{L}\p{M}\p{N}.'\u2019-])/gu;
const initialNames = (text) => [...new Set([...String(text ?? '').matchAll(INITIAL_NAME)].map((m) => m[0]))].slice(0, 50);
// The [start, end) spans of text that the names with a period in them cover, in any case and with any whitespace between
// their words.
function nameSpans(text, names) {
  return names.flatMap((n) => {
    const words = String(n ?? '').trim().split(/\s+/).filter(Boolean);
    if (!words.length || !String(n).includes('.')) return [];
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${words.map(escapeRe).join('\\s+')}(?![\\p{L}\\p{N}])`, 'giu');
    return [...text.matchAll(re)].map((m) => [m.index, m.index + m[0].length]);
  });
}
// 'initials' when the sentence ends at a run of initials, so the caller can still read the initials and the next word as
// one possible name (QR1B-1).
function periodEnds(text, at, gap, spans) {
  if (spans.some(([start, end]) => start < at && end > at)) return false;
  const before = text.slice(Math.max(0, at - 40), at);
  if (TITLE_END.test(before)) return false;
  if (INITIALS_END.test(before)) return /^\p{Lu}/u.test(text.slice(at + gap.length, at + gap.length + 1)) ? 'initials' : false;
  return true;
}
// Words that open a sentence and never continue a name: pronouns, determiners, prepositions, conjunctions, auxiliaries,
// a few time words ("in the U.S. My report", "the U.S. In 2025 I ...") and common letter openers ("the U.S. However,",
// "the U.S. Happy to share more", "the U.S. Feel free to reach out") (QR2-3).
const INITIAL_OPENERS = new Set('i my me we our us you your he his she her it its they their them this that these those the a an some many most all each every both any no one two three after before during in on at as with for from since while when because although though if outside over through today now then also and but so yet or nor there here what why how last next this thank thanks please being having is are was were be been do does did have has had will would can could should may might must not however overall happy feel glad excited eager grateful hope thrilled besides moreover furthermore therefore meanwhile instead still otherwise again'.split(' '));
const NEXT_WORD = /^\p{Lu}[\p{L}\p{M}'\u2019-]*/u;
// The sentences of text; names are the names known to the caller, kept whole (see above). Each split made at a run of
// initials is pushed to cuts as { initials, word } ("U.S." and "Express"), with whether a lowercase word or a comma
// follows the word and whether "in the" comes before the initials.
function sentencesOf(text, names = [], cuts = null) {
  const s = String(text);
  const spans = nameSpans(s, names);
  const out = [];
  let start = 0;
  for (const m of s.matchAll(SENTENCE_GAP)) {
    const ends = s[m.index - 1] !== '.' || m[0].includes('\n') || periodEnds(s, m.index, m[0], spans);
    if (!ends) continue;
    if (ends === 'initials' && cuts) {
      const initials = s.slice(Math.max(0, m.index - 40), m.index).match(/(?:\p{L}\.){2,}$/u)[0];
      const rest = s.slice(m.index + m[0].length, m.index + m[0].length + 60);
      const word = NEXT_WORD.exec(rest)[0];
      const lead = s.slice(Math.max(0, m.index - initials.length - 40), m.index - initials.length);
      cuts.push({ initials, word, lowerNext: /^\s+\p{Ll}/u.test(rest.slice(word.length)), commaNext: rest.slice(word.length).startsWith(','), inThe: /(?:^|[^\p{L}])in\s+the\s+$/iu.test(lead) });
    }
    out.push(s.slice(start, m.index));
    start = m.index + m[0].length;
  }
  out.push(s.slice(start));
  return out.filter((x) => x.trim());
}

// Grounding sources built once per check: cv.md plus the answers.
function ownIndex(text) {
  const lower = text.toLowerCase();
  const tokens = tokensOf(lower).map((t) => t.lower);
  const forms = new Set(tokens.flatMap((t) => [...formsOf(t)]));
  const numbers = new Set([...lower.matchAll(/\d[\d,]*(?:\.\d+)?/g)].map((m) => m[0].replace(/,/g, '')));
  const phrases = ` ${tokens.join(' ')} `;
  const folded = ` ${tokens.map(foldPlural).join(' ')} `;
  const hasFolded = (p) => folded.includes(` ${tokensOf(p.toLowerCase()).map((t) => foldPlural(t.lower)).join(' ')} `);
  return { lower, tokens: new Set(tokens), forms, numbers, phrases, hasPhrase: (p) => phrases.includes(phraseKey(p)), hasFolded };
}
// A plural noun read as its singular (APIs -> api, services -> service), so "REST APIs" is grounded by "REST API".
const foldPlural = (t) => (t.length > 3 && t.endsWith('s') && !t.endsWith('ss') ? t.slice(0, -1) : t);

const B = '(?<![\\p{L}\\p{N}])';
const E = '(?![\\p{L}\\p{N}])';
const wordIn = (lower, w) => new RegExp(`${B}${escapeRe(w)}${E}`, 'u').test(lower);

// True when the own text says the value n with a word or digits (3, three).
function ownHasValue(own, n) {
  if (n === null || n === undefined) return false;
  if (own.numbers.has(String(n))) return true;
  return Object.entries(NUMBER_WORDS).some(([w, v]) => v === n && own.tokens.has(w));
}

// Ordinal uses that say nothing about the student: "at first", "First, ...", "my first choice", "for the first time",
// "your first-year cohort" (the employer's program).
const ORDINAL_NOT_CLAIM = new RegExp(
  `${B}(?:your\\s+(?:first|second|third)-year\\s+(?:cohort|class|program|programme|residency|residents?|nurses?|associates?|analysts?|interns?|hires?)|at\\s+first|first\\s+of\\s+all|first\\s+and\\s+foremost|first[\\s-]?hand|(?:my|our|your)?\\s*first\\s+choice|first\\s+steps?|(?:for\\s+)?the\\s+first\\s+time|in\\s+the\\s+first\\s+place|^\\s*one\\s+day(?=\\s*,?\\s+(?:i|we)(?![\\p{L}]))|second\\s+(?:look|opinion|nature))${E}|^\\s*(?:first|second|third|fourth|fifth)(?=\\s*,)`,
  'gu',
);

// Quantity expressions in a masked sentence, each { text, grounded(own) }. Matched spans are blanked so a later pattern
// never reports the same words twice.
function quantitiesIn(sentence) {
  let s = sentence.toLowerCase();
  const out = [];
  const take = (re, make) => {
    s = s.replace(re, (...m) => {
      const q = make(...m);
      if (q) out.push(q);
      return ' '.repeat(m[0].length);
    });
  };
  const durationQ = (text, n, unit) => ({
    text,
    grounded: (own) => wordIn(own.lower, text) || new RegExp(`${B}(?:${n === 1 ? 'a|an|one|1' : [n, ...Object.keys(NUMBER_WORDS).filter((w) => NUMBER_WORDS[w] === n)].join('|')})[\\s-]+${unit}s?${E}`, 'u').test(own.lower),
  });
  take(ORDINAL_NOT_CLAIM, () => null);
  // Ranges: 2-3 years, 2 to 3. A time unit after the range is part of it (reported as the numbers only).
  take(new RegExp(`${B}(\\d[\\d,]*(?:\\.\\d+)?)\\s*(?:-|\\u2013|to)\\s*(\\d[\\d,]*(?:\\.\\d+)?)${E}(?:\\s+(?:${TIME_UNIT})${E})?`, 'gu'), (m, a, b) => ({
    text: m.replace(/\s+\p{L}+$/u, '').trim(),
    grounded: (own) => new RegExp(`${B}${escapeRe(a)}\\s*(?:-|\\u2013|to)\\s*${escapeRe(b)}${E}`, 'u').test(own.lower),
  }));
  // Rank claims: top tenth, top 5%, top three, number one, no. 1.
  take(new RegExp(`${B}top\\s+((?:\\d[\\d,]*(?:\\.\\d+)?%?)|${NUMBER_WORD}|${ORDINAL}|half|thirds?|quarters?|fifths?|tenths?)${E}`, 'gu'), (m, inner) => ({
    text: m,
    grounded: (own) => wordIn(own.lower, m) || quantitiesIn(inner).every((q) => q.grounded(own)),
  }));
  take(new RegExp(`${B}(?:number\\s+one|no\\.\\s*1)${E}|#\\s*1${E}`, 'gu'), (m) => equivalentQ(m));
  take(new RegExp(`${B}half\\s+a\\s+decade${E}`, 'gu'), (m) => durationQ(m, 5, 'year'));
  take(new RegExp(`${B}(?:a|an|one)\\s+(year|month|semester)\\s+and\\s+a\\s+half${E}`, 'gu'), (m) => ({ text: m, grounded: (own) => wordIn(own.lower, m) }));
  take(new RegExp(`${B}(?:a|an|one|1)\\s+decade${E}|${B}decades?${E}`, 'gu'), (m) => (/^decades$/.test(m) ? { text: m, grounded: (own) => wordIn(own.lower, m) } : durationQ(m, 10, 'year')));
  take(new RegExp(`${B}(?:a|an|one)\\s+(year|month|semester|quarter|term|week)${E}`, 'gu'), (m, unit) => durationQ(m, 1, unit));
  take(new RegExp(`${B}(?:a|an)\\s+(day|hour|fortnight)${E}(?!-to-)`, 'gu'), (m, unit) => durationQ(m, 1, unit));
  // Fractions and multipliers; double/triple/quadruple/halve count in every inflection and position, except the
  // non-quantity phrases double-check, double click and double major.
  take(new RegExp(`${B}(?:(?:a|one|by\\s+a|by\\s+one|two)\\s+)(third|quarter|fifth|tenth)s?${E}`, 'gu'), (m) => equivalentQ(m));
  take(new RegExp(`${B}(?:(?:double|triple)[\\s-]+(?:check|checks|checked|checking|click|clicks|clicked|clicking|majors?|majored|majoring))${E}`, 'gu'), () => null);
  take(new RegExp(`${B}(half|halve[sd]?|halving|twice|thrice|doubl(?:e[sd]?|ing)|tripl(?:e[sd]?|ing)|quadrupl(?:e[sd]?|ing)|\\d+x|(?:two|three|four|five|ten|\\d+)fold)${E}`, 'gu'), (m) => equivalentQ(m));
  // Ranks: ranked second, first place, third-year.
  take(new RegExp(`${B}(?:ranked|placed|finished|came|took|won|earned|named)\\s+(?:in\\s+)?(?:the\\s+)?(${ORDINAL})${E}`, 'gu'), (m, o) => ordinalQ(m, o));
  take(new RegExp(`${B}(${ORDINAL})[\\s-]+(?:place|prize|overall|runner-up|year|in\\s+(?:my|the|our)\\s+class)${E}`, 'gu'), (m, o) => ordinalQ(m, o));
  // Any other ordinal is a claim (the first intern to ship, the very first analyst).
  take(new RegExp(`${B}(${ORDINAL})${E}`, 'gu'), (m, o) => ordinalQ(m, o));
  // Digits and percentages. A number before a time unit is grounded only by the same number of the same unit (3 years
  // is not grounded by 3 teams).
  take(new RegExp(`\\$?\\d[\\d,]*(?:\\.\\d+)?%?(?:[\\s-]+(${TIME_UNIT})${E})?`, 'gu'), (m, unit) => {
    const text = m.replace(/[\s-]+\p{L}+$/u, '');
    const n = text.replace(/[$,%]/g, '');
    if (unit) return { text, grounded: (own) => timeGrounded(own, Number(n), unit) };
    return { text, grounded: (own) => own.numbers.has(n) || ownHasValue(own, Number(n)) };
  });
  // Number words; "one" counts only before a unit ("one year", not "one of").
  take(new RegExp(`${B}(${NUMBER_WORD})${E}(\\s+(?:${UNIT})${E})?`, 'gu'), (m, w, unit) => {
    if (w === 'one' && !unit) return null;
    const timeUnit = unit && new RegExp(`^\\s+(${TIME_UNIT})$`, 'u').exec(unit)?.[1];
    if (timeUnit && NUMBER_WORDS[w] !== null) return { text: w, grounded: (own) => timeGrounded(own, NUMBER_WORDS[w], timeUnit) };
    return { text: w, grounded: (own) => own.tokens.has(w) || ownHasValue(own, NUMBER_WORDS[w]) };
  });
  // A count of years with no number (years of, several years of, for years, spent years, several years' experience,
  // years working with) needs the phrase or a span of two or more years in the cv; every form but "years of" counts only
  // in a first-person sentence.
  const firstPerson = FIRST_PERSON.test(s);
  const vague = '(?:several|many|a\\s+few|few|multiple|numerous|countless|some)\\s+';
  take(new RegExp(`${B}(?:${vague})?years(?:\\s+of|'\\s+experience|\\s+(?:experience|working|building|using|writing|doing|in|with))${E}|${B}(?:for|spent)\\s+(?:${vague})?years${E}`, 'gu'), (m) => (!/^(?:\S+\s+)*years\s+of$/.test(m) && !firstPerson ? null : {
    text: m,
    grounded: (own) => wordIn(own.lower, m) || new RegExp(`${B}(?:[2-9]|\\d\\d+|two|three|four|five|six|seven|eight|nine|ten|several|many)\\+?[\\s-]+(?:years|yrs)${E}`, 'u').test(own.lower),
  }));
  return out;
}

// A fraction or multiplier grounded by any equivalent spelling in the own text.
function equivalentQ(text) {
  const key = text.replace(/^(?:a|one|by\s+a|by\s+one|two)\s+/, '').replace(/s$/, '');
  const group = EQUIVALENTS.find((g) => new RegExp(`^(?:${g})$`, 'u').test(key) || new RegExp(`^(?:${g})$`, 'u').test(text)) ?? escapeRe(text);
  return { text, grounded: (own) => new RegExp(`${B}(?:${group})${E}`, 'u').test(own.lower) || wordIn(own.lower, text) };
}

function ordinalQ(text, o) {
  const n = ORDINALS[o] ?? Number.parseInt(o, 10);
  const suffix = n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th';
  const words = Object.keys(ORDINALS).filter((w) => ORDINALS[w] === n);
  return { text, grounded: (own) => [`${n}${suffix}`, ...words].some((w) => wordIn(own.lower, w)) };
}

// Words that mix Latin with another script, or are built only of look-alike Cyrillic or Greek letters.
function spoofedWords(text) {
  const out = [];
  for (const m of text.matchAll(/\p{L}+/gu)) {
    const w = m[0];
    const latin = /\p{Script=Latin}/u.test(w);
    const other = /[^\p{Script=Latin}]/u.test(w);
    if ((latin && other) || (!latin && CONFUSABLE.test(w))) out.push(w);
  }
  return out;
}

// First-person experience claims: I worked / interned / was / know / use ..., with optional adverbs between.
const CLAIM_ADVERB = 'have|has|had|already|also|currently|still|recently|previously|once|regularly|often|now|just|even|been|personally|actually|both|all|then|later|first|proudly';
const CLAIM_VERB = 'am|are|was|were|been|know|knows|use|uses|write|writes|build|builds|work|works|run|runs|lead|leads|manage|manages|own|owns|maintain|maintains|teach|teaches|intern|interns|hold|holds|serve|serves|code|develop|develops|support|supports|analyze|analyse|built|wrote|written|led|ran|made|took|taken|got|won|spent|sent|kept|brought|gave|knew|known|met|began|begun|grew|drove|found|sold|paid|set|put|cut|became|came|went|left|taught|held|did|done|had|saw|seen|fed|bought|caught|dealt|rode|spoke|stood|understood|sat|wore';
const CLAIM_RE = new RegExp(`(?<![\\p{L}'])(?:i|we)(?:'m|'re|(?:'ve|'d)?(?:\\s+(?:${CLAIM_ADVERB}))*\\s+(?:${CLAIM_VERB}|\\p{L}*[a-df-z]ed))(?![\\p{L}])`, 'gu');
// The sentences of text holding a first-person experience claim. A why-us answer must also speak about the company from
// a quoted posting fact, so its caller grounds only these sentences in the cv.
export const claimSentences = (text) => String(text ?? '').split(/(?<=[.!?;])\s+|\n+/).filter((s) => new RegExp(CLAIM_RE.source, 'u').test(norm(s).toLowerCase()));
// Apply, join and wish words: after one of these the name is the target, not a past employer or a tool.
const FRAME_RE = /(?<![\p{L}])(?:apply|applying|applied|application|join|joining|interview\p{L}*|would|'d|could|can|will|hope\p{L}*|lov\p{L}*|like|eager|excit\p{L}*|glad|keen|want\p{L}*|wish\p{L}*|chance|opportunity|ready|forward|interest\p{L}*|inspir\p{L}*|impress\p{L}*|drawn|attract\p{L}*|admir\p{L}*|thrill\p{L}*|delight\p{L}*|plan|planning|aim|aiming|seek|seeking)(?![\p{L}])/gu;
// Clause breaks after the name.
const CLAUSE_BREAK = /(?<![\p{L}])(?:and|but|because|so|while|since|although|though|where|who|which|when)(?![\p{L}])|[;]/u;
// A where/who clause right after the name or its short noun phrase belongs to the name ("Acme, where I interned",
// "Acme's analytics team, where I volunteered"); its text runs to the next comma or semicolon.
const RELATIVE_AFTER = /^(?:'s)?(?:\s+[\p{L}-]+){0,3}?\s*,?\s+(?:where|who)(?![\p{L}])([^,;]*)/u;
// Clause breaks for the claim scope of posting bullet terms.
const CLAIM_CLAUSE_BREAK = /[,;]|(?<![\p{L}])(?:and|but|because|so|while)(?![\p{L}])/u;
// The company as employer of the writer: hired me, trained me, paid me.
const EMPLOYED_ME = /(?<![\p{L}])(?:hired|employed|trained|mentored|paid|promoted|recruited|onboarded|supervised)\s+(?:me|us)(?![\p{L}])/u;
const MY_WORK_AT = /(?<![\p{L}])my\s+(?:[\p{L}-]+\s+)?(?:internship|job|work|role|time|summer|position|experience|manager|employer|team|supervisor|boss|colleagues|coworkers)\s+(?:at|with|for|from)\s+(?:the\s+)?$/u;

// Owned-experience slots: "my <up to three words> experience|rotation|internship ..." claims those words as the
// student's own past, with or without a claim verb ("I would bring my Telemetry experience").
const EXPERIENCE_NOUN = '(?:experience|rotations?|internships?|work|background|shifts?|units?|training)';
const OWNED_SLOT = new RegExp(`(?<![\\p{L}])my\\s+((?:[\\p{L}\\p{N}'/-]+\\s+){1,3}?)${EXPERIENCE_NOUN}(?![\\p{L}])`, 'gu');
const ownedTokens = (s) => [...String(s).toLowerCase().matchAll(OWNED_SLOT)].flatMap((m) => tokensOf(m[1]).map((t) => t.lower));
// True when the run org stands where an employer, site or past post would: after my/at/from/with (up to three words
// between) or before an experience noun.
function experienceSlot(sentence, org) {
  const at = sentence.indexOf(org);
  if (at < 0) return true;
  const before = sentence.slice(0, at).toLowerCase();
  const after = sentence.slice(at + org.length).toLowerCase();
  return /(?:^|[^\p{L}])(?:my|at|from|with)\s+(?:[\p{L}'-]+\s+){0,3}$/u.test(before) || new RegExp(`^[\\s,]+${EXPERIENCE_NOUN}(?![\\p{L}])`, 'u').test(after);
}

const lastEnd = (re, s) => {
  let end = -1;
  for (const m of s.matchAll(re)) end = m.index + m[0].length;
  return end;
};

// True when the name at index stands in a first-person experience claim with no apply, join or wish word between the
// claim and the name ("I interned at Acme", "At Acme, I built ...", "I held the <role> position").
function experienceClaim(lower, index, length) {
  const before = lower.slice(0, index);
  if (MY_WORK_AT.test(before)) return true;
  // The adjacent relative clause counts even after an apply or wish word; a wish inside it ("where I could grow") ends it.
  const relative = RELATIVE_AFTER.exec(lower.slice(index + length))?.[1].split(FRAME_RE)[0];
  if (relative && (lastEnd(CLAIM_RE, relative) >= 0 || EMPLOYED_ME.test(relative))) return true;
  const claimEnd = lastEnd(CLAIM_RE, before);
  if (lastEnd(FRAME_RE, before) > claimEnd) return false;
  if (claimEnd >= 0) return true;
  const clause = lower.slice(index + length).split(CLAUSE_BREAK)[0];
  return lastEnd(CLAIM_RE, clause) >= 0 || EMPLOYED_ME.test(clause);
}

// True when name stands in a first-person experience claim in a sentence of text ("I interned at Acme"); a why-us
// answer may name the company next to a wish ("I would bring the same care to Acme") but never as a past employer.
export function claimsName(text, name) {
  const n = norm(String(name ?? '')).toLowerCase().trim();
  if (!n) return false;
  const re = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(n)}(?![\\p{L}\\p{N}])`, 'gu');
  return String(text ?? '').split(/(?<=[.!?;])\s+|\n+/).some((s) => {
    const lower = norm(s).toLowerCase();
    return [...lower.matchAll(re)].some((m) => experienceClaim(lower, m.index, m[0].length));
  });
}

const ROLE_AFTER = /^\s+(?:role|position|opening|internship|job|program|posting)(?![\p{L}])/u;
const WISH = '(?:would|could|will|\'d|hope|hoping|love|like|eager|excited|glad|keen|want|wanting|wish|chance|opportunity|ready|look\\s+forward)';
const WISH_VERB = '(?:join|work|start|begin|serve|contribute|grow|bring|help|support|do|be|become|learn)';
// A wish ends at a semicolon, since, because or but, and at a comma or "and" whose segment holds a real claim ("and last
// summer I worked as", "building on my summer as"). Empty segments (an Oxford comma) and segments with no claim ("my
// SQL, Excel, and Python skills to Acme as", "and grow as", "growing as an analyst") do not end it.
const WISH_HARD_BREAK = /;|(?<![\p{L}])(?:since|because|but)(?![\p{L}])/u;
const WISH_SOFT_BREAK = /,|(?<![\p{L}])and(?![\p{L}])/u;
function wishTail(before) {
  const parts = before.split(WISH_HARD_BREAK).at(-1).split(WISH_SOFT_BREAK).filter((p, k, all) => k === all.length - 1 || /\p{L}/u.test(p));
  const ends = (p) => lastEnd(CLAIM_RE, p) >= 0 || /(?<![\p{L}])my\s+(?:[\p{L}-]+\s+){0,2}?(?:summer|time|internship|job|role|work|year|years)\s+as(?![\p{L}])/u.test(p);
  let i = parts.length - 1;
  while (i > 0 && !ends(parts[i])) i -= 1;
  return parts.slice(i).join(' ');
}
// "continue to work as", "keep working as", "return as" say the role is already held.
const ROLE_HELD = /(?<![\p{L}])(?:continu\p{L}*|keep\p{L}*|remain\p{L}*|return\p{L}*|resum\p{L}*|still|again|stay\p{L}*|back)(?![\p{L}])/u;

// True when the name at index in lower stands as a name in an allowed context.
// The target company passes only in the fixed honest frames the cover base and prompt use; every other
// mention needs the cv like any other organization. The tailored paragraph says "your team" instead of the name
// (cover.mjs), so a sentence that names the company is either one of these frames or fails:
// - "Dear <Company>";
// - an apply frame: "I am applying (for the <role> role) to/at <Company>", "I am excited to apply to <Company>";
// - a wish frame: "I want / hope / would love / would like / would be glad / am excited / am eager to join, work at,
//   contribute to, or bring ... to <Company>", and "I look forward to joining ... <Company>";
// - the locked cover fixture's comparison, alone in its clause: ", the kind of work <Company> describes (for this role)."
// The frame holds no first-person word besides its own I, except "my/our <skills, experience ...>" in the object of
// "bring ... to" ("bring my Excel skills to"); the role span is at most four words. After the name only a fixed ending
// may follow: "as a <role>", "<role> role", "hiring team" or "team". No word saying the role is already held (again,
// keep, continue, still, remain, return, resume, stay, back, rejoin, there, rehire, alumni, boomerang) stands anywhere
// in the sentence, the apply frame's role slot holds no former, previous, prior, ex-, old, same or original, and
// neither does you, your, yours or yourself outside "for your <role> role" and "thank you": a sentence that names the company and says "your" has already
// broken the prompt's rule ("Having interned on your data team, I want to join <Company>"). Other text before the
// frame's I is left to the other checks.
const OK_ADVERB = '(?:really|also|truly|especially|genuinely|very|greatly|deeply|so|particularly|definitely)';
const FRAME_SUBJECT = `(?:^|[^\\p{L}'])(?:i|we)`;
const FRAME_WISH = `(?:\\s+(?:${OK_ADVERB}\\s+)*(?:want|hope)|(?:'d|\\s+(?:${OK_ADVERB}\\s+)*would)\\s+(?:${OK_ADVERB}\\s+)*(?:love|like|be\\s+(?:glad|happy|excited|thrilled))|(?:'m|'re|\\s+(?:am|are))\\s+(?:${OK_ADVERB}\\s+)*(?:excited|eager|keen))\\s+to\\s+`;
const FRAME_ROLE = '(?:for\\s+(?:the|this|your)\\s+(?<role>(?:[\\p{L}-]+\\s+){0,4}?)(?:role|position|opening|internship|job)\\s+)?';
// Words in the apply frame's role slot that say the role was held before ("the former intern position").
const ROLE_SLOT_HELD = /(?<![\p{L}])(?:former|previous|prior|old|same|original|ex)(?![\p{L}])/u;
const FRAME_END = '\\s+(?:the\\s+)?$';
const COMPANY_FRAMES = [
  new RegExp(`(?:^|[^\\p{L}\\p{N}])dear${FRAME_END}`, 'u'),
  new RegExp(`${FRAME_SUBJECT}(?:'m|'re|\\s+am|\\s+are)?\\s+(?:${OK_ADVERB}\\s+)*(?:applying|apply)\\s+${FRAME_ROLE}(?:to|at|with)${FRAME_END}`, 'u'),
  new RegExp(`${FRAME_SUBJECT}${FRAME_WISH}(?:apply\\s+${FRAME_ROLE}(?:to|at|with)|join|work\\s+(?:at|with|for)|contribute\\s+to|bring\\s+(?<object>[^;.!?]{1,160}?)\\s+to)${FRAME_END}`, 'u'),
  new RegExp(`${FRAME_SUBJECT}(?:\\s+look|(?:'m|'re|\\s+(?:am|are))\\s+looking)\\s+forward\\s+to\\s+(?:joining|working\\s+(?:at|with|for)|contributing\\s+to|bringing\\s+(?<object>[^;.!?]{1,160}?)\\s+to)${FRAME_END}`, 'u'),
];
// The only first-person words the object of "bring ... to" may hold: my or our before a skill noun.
const BRING_OWN = /(?<![\p{L}])(?:my|our)\s+(?:[\p{L}-]+\s+){0,2}?(?:skills?|experience|care|training|background|knowledge|strengths?|habits?|attention|curiosity|energy|work\s+ethic)(?![\p{L}])/gu;
const FRAME_TAIL = /^(?:\s+as\s+(?:an?|the)?\s*|\s+(?:role|position|opening|internship|job)|\s+hiring\s+team|\s+team)?\s*[.!?,]?\s*$/u;
const YOUR_OUTSIDE_ROLE = (lower) => /(?<![\p{L}])(?:you|your|yours|yourself|yourselves)(?![\p{L}])/u.test(lower.replace(/(?<![\p{L}])for\s+your\s+(?:[\p{L}-]+\s+){0,4}?(?:role|position|opening|internship|job)(?![\p{L}])/gu, ' ').replace(/(?<![\p{L}])thank\s+you(?![\p{L}])/gu, ' '));
const KIND_OF_WORK_BEFORE = /(?:^|[,;:\u2013\u2014(]|\s-)\s*the\s+kind\s+of\s+work\s+$/u;
const KIND_OF_WORK_AFTER = /^\s+describes?(?:\s+(?:for|in)\s+(?:this|the|its|your)\s+(?:role|posting|position|opening))?\s*[.!?]?\s*$/u;
const FRAME_FIRST_PERSON = /(?<![\p{L}\p{N}'])(?:i|me|my|mine|myself|we|us|our|ours)(?![\p{L}])/u;
const ROLE_HELD_IN_FRAME = /(?<![\p{L}])(?:again|keep\p{L}*|continu\p{L}*|still|remain\p{L}*|return\p{L}*|resum\p{L}*|stay\p{L}*|back|rejoin\p{L}*|there|re-?hire\p{L}*|alum\p{L}*|boomerang\p{L}*)(?![\p{L}])/u;
function targetCompanyAllowed(lower, index, length) {
  const before = lower.slice(0, index);
  const after = lower.slice(index + length);
  if (ROLE_HELD_IN_FRAME.test(before) || ROLE_HELD_IN_FRAME.test(after) || YOUR_OUTSIDE_ROLE(lower)) return false;
  if (KIND_OF_WORK_BEFORE.test(before) && KIND_OF_WORK_AFTER.test(after)) return true;
  const frame = COMPANY_FRAMES.map((re) => re.exec(before)).find(Boolean);
  if (!frame || !FRAME_TAIL.test(after) || ROLE_SLOT_HELD.test(frame.groups?.role ?? '')) return false;
  // The frame's own I is allowed; besides it, only "my/our <skill noun>" inside the bring object.
  const object = frame.groups?.object ?? '';
  const rest = frame[0].replace(/^[^\p{L}']/u, '').replace(/^(?:i|we)/u, '').replace(object, ' ');
  return !FRAME_FIRST_PERSON.test(rest) && !FRAME_FIRST_PERSON.test(object.replace(BRING_OWN, ' '));
}

// The company a posting names first ("Initrode Labs is hiring ..."), used when the caller passes none.
function postingCompany(postingText) {
  const first = sentencesOf(postingText)[0] ?? '';
  return organizationsIn(first, () => true)[0] ?? '';
}

// company is the posting's own company: "apply to <Company> as a <role>" names the role it applies for.
function roleAllowed(lower, index, length, company = '') {
  const before = lower.slice(0, index);
  const after = lower.slice(index + length);
  if (/(?:^|[^\p{L}])the\s+$/u.test(before) && ROLE_AFTER.test(after)) return !experienceClaim(lower, index, length);
  // "the <Company> <role> role": the role is masked before the company, so the company still stands between.
  if (company && ROLE_AFTER.test(after) && new RegExp(`(?:^|[^\\p{L}])the\\s+${escapeRe(company.toLowerCase())}\\s+$`, 'u').test(before)) return !experienceClaim(lower, index, length);
  if (/(?:^|[^\p{L}])(?:apply|applying|applied|application)\s+(?:for|to)\s+(?:the\s+|an?\s+|this\s+|your\s+)?$/u.test(before)) return true;
  if (/(?:^|[^\p{L}])(?:apply|applying)\s+as\s+(?:an?\s+|the\s+)?$/u.test(before)) return true;
  if (company && new RegExp(`(?:^|[^\\p{L}])(?:apply|applying)\\s+(?:to|at|with)\\s+(?:the\\s+)?${escapeRe(company.toLowerCase())}\\s+as\\s+(?:an?\\s+|the\\s+)?$`, 'u').test(before)) return true;
  const tail = wishTail(before);
  const wish = new RegExp(`(?:^|[^\\p{L}])${WISH}(?![\\p{L}])[^.;]{0,40}?(?:\\bto\\s+)?${WISH_VERB}(?![\\p{L}])[^.;]{0,80}?\\s+as\\s+(?:an?\\s+|the\\s+|your\\s+)?$`, 'u').exec(tail);
  return Boolean(wish) && !ROLE_HELD.test(wish[0]);
}

// Job-title nouns. After "as a/an/the/their" in a first-person sentence, "served/worked/interned/was hired as", "worked at
// <Company> as", "my role/title/position was" or "in my role as", "I am/was a/an" or "I was the" (not before an ordinal:
// "I was the very first analyst" is a quantity), and before internship/job/position/role in "my <title> internship", a
// phrase ending in one of these (with its modifiers) is a title the cv must hold.
const TITLE_NOUN = /^(?:analyst|engineer|developer|lead|manager|intern|associate|coordinator|specialist|scientist|consultant|assistant|director|administrator|designer|architect|technician|officer|supervisor|researcher|representative|programmer|strategist|trainee|apprentice|advisor|adviser|accountant|auditor|executive)s?$/;
const TITLE_TRIGGER = new RegExp(`(?<![\\p{L}'])(?:(?:(?:served|serve|serving|worked|working|interned|interning|employed|hired(?:\\s+me)?|started|joined|promoted)(?:\\s+(?:at|for|with)\\s+[^,.;]{1,60}?)?\\s+as|(?:my|the)\\s+(?:job\\s+)?(?:role|title|position|job)\\s+(?:was|is|as))(?:\\s+(?:a|an|the|my|their|its|his|her|our))?|as\\s+(?:a|an|the|their|its|his|her|our)|i\\s+was\\s+the(?!\\s+(?:\\p{L}+\\s+)?(?:${ORDINAL})(?![\\p{L}\\p{N}]))|(?:i\\s+(?:am|was)|i'm)\\s+(?:currently\\s+|also\\s+|now\\s+)?(?:a|an))\\s+`, 'gu');
const MY_TITLE_JOB = /(?<![\p{L}'])my\s+((?:[\p{L}-]+\s+){1,4})(?=(?:internship|job|position|role)(?![\p{L}]))/gu;
const FIRST_PERSON = /(?<![\p{L}'])(?:i|i'm|i've|i'd|me|my|we|our|us)(?![\p{L}])/u;
const TITLE_STOP = new Set('at for of in on with to from and or but who where which that during last this since when while because so i we my our by under'.split(' '));
// Leading modifiers that say nothing about the title itself (a summer intern is an intern).
const TITLE_FILLER = new Set(['summer', 'former', 'recent', 'new', 'current', 'part', 'full', 'time', 'temporary', 'seasonal', 'remote', 'unpaid', 'paid']);
// A wish, not a claim: an aspiring or future analyst.
const TITLE_WISH = new Set(['aspiring', 'future', 'prospective', 'budding', 'would', 'hiring']);
// "As an intern on your team, I would ...": a title before your team or the masked company in a wish sentence is the
// target role.
const TARGET_AFTER = /^\s+(?:on|at|with|for|in|to|joining)\s+(?:your(?![\p{L}])|\s{2,})/u;
const TEAM_LED = /(?<![\p{L}])(?:i|we)\s+(?:\p{L}+ly\s+)?(led|managed|supervised|headed|ran|coordinated)\s+(?:(?:a|the|my|our)\s+)?(?:[\p{L}-]+\s+){0,2}?(?:team|group|crew|squad|staff)s?(?![\p{L}])/u;

// Title claims in a masked sentence the own text does not hold, as written in the letter.
function titleClaims(sentence, own) {
  const lower = sentence.toLowerCase();
  const out = [];
  if (!FIRST_PERSON.test(lower)) return out;
  const spans = [
    ...[...lower.matchAll(TITLE_TRIGGER)].map((m) => [m.index + m[0].length, sentence.length]),
    ...[...lower.matchAll(MY_TITLE_JOB)].map((m) => [m.index + m[0].length - m[1].length, m.index + m[0].length]),
  ];
  for (const [start, end] of spans) {
    const rest = sentence.slice(start, end).split(/[,.;:!?()"]/)[0];
    const toks = [];
    for (const t of tokensOf(rest)) {
      if (TITLE_STOP.has(t.lower) || toks.length >= 6) break;
      toks.push(t);
    }
    let last = -1;
    toks.forEach((t, i) => { if (TITLE_NOUN.test(t.lower)) last = i; });
    if (last < 0) continue;
    let phrase = toks.slice(0, last + 1);
    if (phrase.some((t) => TITLE_WISH.has(t.lower))) continue;
    while (phrase.length > 1 && TITLE_FILLER.has(phrase[0].lower)) phrase = phrase.slice(1);
    const at = start + phrase[0].index;
    const text = sentence.slice(at, start + phrase.at(-1).index + phrase.at(-1).text.length);
    if (roleAllowed(lower, at, text.length)) continue;
    if (TARGET_AFTER.test(lower.slice(at + text.length)) && lastEnd(FRAME_RE, lower) >= 0) continue;
    const key = phrase.map((t) => t.lower).join(' ');
    if (own.hasPhrase(key) || own.hasPhrase(key.replace(/s$/, '')) || own.hasPhrase(`${key}s`)) continue;
    out.push(text);
  }
  const team = TEAM_LED.exec(lower);
  if (team && !new RegExp(`${B}${team[1]}${E}[^.;\\n]{0,40}${B}(?:team|group|crew|squad|staff)`, 'u').test(own.lower)) out.push(sentence.slice(team.index, team.index + team[0].length).replace(/^(?:i|we)\s+/i, ''));
  return out;
}

// Masks each occurrence of name in sentence; returns the masked sentence and whether any occurrence stood outside its
// allowed contexts.
function maskName(sentence, name, allowed) {
  if (!name) return { masked: sentence, outside: false };
  const re = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(name)}(?![\\p{L}\\p{N}])`, 'giu');
  let outside = false;
  const lower = sentence.toLowerCase();
  const masked = sentence.replace(re, (m, index) => {
    if (!allowed(lower, index, m.length)) outside = true;
    return ' '.repeat(m.length);
  });
  return { masked, outside };
}

// Two more honest frames for the target company, checked in check(), which knows the cv and the letter's company fact:
// - "<Company>'s <noun phrase>" when the sentence carries the already-checked company fact (sources.companyFact: at least
//   three of its content words, or all of them when it has fewer) and is an admiration or interest sentence: "I admire /
//   respect / am drawn to / am interested in", whose subject I is its only first-person word, with no internship,
//   project, team, worked or built wording, and no past work, membership, employer or held-role wording
//   ("<Company>'s payments infrastructure for small banks is work I admire");
// - "I (can / will / would) bring <x> to <Company>" when every content word of <x> is in the cv ("I bring Python
//   experience to <Company>."), with nothing after the name; a tool the cv lacks keeps it failing.
const FACT_WORD = /^\p{L}[\p{L}\p{N}-]{3,}$/u;
function factWordsOf(fact, company) {
  const skip = new Set(tokensOf(String(company ?? '').toLowerCase()).map((t) => t.lower));
  return [...new Set(tokensOf(norm(String(fact ?? '')).toLowerCase()).map((t) => t.lower).filter((w) => FACT_WORD.test(w) && !skip.has(w)))];
}
const ADMIRE_FRAME = /(?<![\p{L}\p{N}'])i(?:\s+(?:really|truly|greatly|deeply|genuinely|especially|particularly))?(?:\s+admire|\s+respect|(?:\s+am|'m)\s+(?:(?:really|especially|particularly)\s+)?(?:drawn\s+to|interested\s+in))(?![\p{L}])/u;
const POSSESSIVE_WORK_WORD = /(?<![\p{L}])(?:intern\p{L}*|project\p{L}*|teams?|team-?mates?|worked|working|built|wrote|written|maintained|contribut\p{L}*|colleagues?|manager|mentor\p{L}*|summer|on-site|onsite)(?![\p{L}])/u;
function possessiveFactAllowed(lower, index, length, factWords) {
  if (!factWords.length || !/^'s(?![\p{L}])/u.test(lower.slice(index + length))) return false;
  if (ROLE_HELD_IN_FRAME.test(lower) || YOUR_OUTSIDE_ROLE(lower) || EMPLOYED_ME.test(lower) || PAST_WORK.test(lower) || WAS_ON.test(lower) || experienceClaim(lower, index, length)) return false;
  // Only an admiration or interest sentence: its one subject I is the only first-person word, and no work wording.
  const admire = ADMIRE_FRAME.exec(lower);
  if (!admire || FRAME_FIRST_PERSON.test(lower.slice(0, admire.index) + ' ' + lower.slice(admire.index + admire[0].length)) || POSSESSIVE_WORK_WORD.test(lower)) return false;
  const words = new Set(tokensOf(lower).map((t) => t.lower));
  return factWords.filter((w) => words.has(w)).length >= Math.min(3, factWords.length);
}
const BRING_PLAIN = new RegExp(`${FRAME_SUBJECT}(?:'ll|'d|\\s+(?:can|could|will|would))?\\s+(?:${OK_ADVERB}\\s+)*bring\\s+(?<object>[^;.!?]{1,160}?)\\s+to${FRAME_END}`, 'u');
const BRING_FILLER = new Set(['my', 'our', 'the', 'a', 'an', 'and', 'or', 'of', 'in', 'with', 'strong', 'solid', 'practical', 'experience', 'skills', 'skill', 'background', 'knowledge', 'training']);
function bringSkillAllowed(lower, index, length, ownForms) {
  const before = lower.slice(0, index);
  const after = lower.slice(index + length);
  if (ROLE_HELD_IN_FRAME.test(before) || ROLE_HELD_IN_FRAME.test(after) || YOUR_OUTSIDE_ROLE(lower)) return false;
  const frame = BRING_PLAIN.exec(before);
  if (!frame || !/^\s*[.!?]?\s*$/u.test(after)) return false;
  // The sentence is the frame alone with I as its subject: no "we", no clause before it ("After interning on ..., I
  // bring"), and no work wording anywhere, so nothing but cv skills rides on the company name.
  if (!/^[^\p{L}\p{N}]*i(?![\p{L}])/u.test(frame[0]) || /[\p{L}\p{N}]/u.test(before.slice(0, frame.index)) || POSSESSIVE_WORK_WORD.test(lower) || PAST_WORK.test(lower)) return false;
  const words = tokensOf(frame.groups.object).map((t) => t.lower).filter((w) => !BRING_FILLER.has(w));
  return words.length > 0 && words.every((w) => [...formsOf(w)].some((f) => ownForms.has(f)));
}

// The sentences of text that name the target company outside the allowed frames, matched as the whole name in any case
// with any run of whitespace between its words, and split as check() splits (sentencesOf, with the company kept whole);
// cover.mjs quotes them back to its repair call.
const namesCompanyOutside = (sentence, company) => {
  const lower = sentence.toLowerCase().replace(/[\u2018\u2019\u02bc]/g, "'");
  const re = new RegExp(`(?<![\\p{L}\\p{N}])${company.split(/\s+/).map(escapeRe).join('\\s+')}(?![\\p{L}\\p{N}])`, 'giu');
  return [...sentence.matchAll(re)].some((m) => !targetCompanyAllowed(lower, m.index, m[0].length));
};
export function companyOutsideSentences(text, company) {
  const name = typeof company === 'string' ? stripInvisible(company).trim() : '';
  if (!name) return [];
  return sentencesOf(stripInvisible(text), [name]).filter((s) => namesCompanyOutside(s, name));
}

// The company-only repair of cover.mjs asks for each quoted sentence rewritten with no reference to the employer or its
// people, or deleted. Draft sentences the reply keeps word for word, in their original relative order, are kept; every
// other sentence of the reply is new, a moved one included. A new sentence is refused when it points at the employer
// (you, your, yours, u, y'all, they, them, their, theirs, there, here, this / that / these / those company / team / firm
// / org / organization / group / office, "the" and up to three words before one of those nouns, the company name in any
// case, or any distinctive word of it), since it could carry a work claim at the employer that no rule above catches
// ("My time on your team taught me a lot", "They hired me last summer"). It is also refused when one of its content
// words is in neither the CV nor a draft sentence that passed, so a claim with the employer left out ("I interned last
// summer") still needs its words in the CV. Text is NFKC-normalized with curly quotes made straight before matching.
const EMPLOYER_NOUN = '(?:company|companies|teams?|firms?|orgs?|organi[sz]ations?|groups?|offices?)';
const EMPLOYER_REFERENCE = new RegExp(`(?<![\\p{L}\\p{N}])(?:you|your|yours|u|y'all|yall|they|them|their|theirs|there|here|(?:this|that|these|those)\\s+${EMPLOYER_NOUN}|the\\s+(?:[\\p{L}\\p{N}'-]+\\s+){0,3}?${EMPLOYER_NOUN})(?![\\p{L}\\p{N}])`, 'iu');
// Grammar words a rewrite may use without the CV holding them: articles, prepositions, pronouns, auxiliaries and common
// connectives. Kept short on purpose, since every word added here is one a new sentence can bring in unchecked.
const REPAIR_STOPWORDS = new Set('the and but nor yet for from with into onto over under about after before during than via per out off also then too not very just because while when where how all each both more most some any such own same other only this that these those who whom which what mine myself ours his her hers its are was were been being have has had does did will would can could shall should may might must'.split(' '));
const repairText = (text) => stripInvisible(String(text ?? '')).normalize('NFKC').replace(/[\u2018\u2019\u02bc]/g, "'").replace(/[\u201c\u201d]/g, '"');
const contentWords = (sentence) => (sentence.toLowerCase().match(/\p{L}+/gu) ?? []).filter((w) => w.length >= 3 && !REPAIR_STOPWORDS.has(w));
// Indexes of after[] kept from before[]: a longest common subsequence, so kept sentences stay in their draft order.
function keptInOrder(before, after) {
  const table = Array.from({ length: before.length + 1 }, () => new Array(after.length + 1).fill(0));
  for (let i = before.length - 1; i >= 0; i--) for (let j = after.length - 1; j >= 0; j--) table[i][j] = before[i] === after[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
  const kept = new Set();
  for (let i = 0, j = 0; i < before.length && j < after.length;) {
    if (before[i] === after[j]) {
      kept.add(j);
      i++;
      j++;
    } else if (table[i + 1][j] >= table[i][j + 1]) i++;
    else j++;
  }
  return kept;
}
export function repairEmployerProblems(draft, reply, company, sources = {}) {
  const name = typeof company === 'string' ? repairText(company).trim() : '';
  const words = name.split(/\s+/).filter(Boolean);
  const wordRe = (w) => new RegExp(`(?<![\\p{L}\\p{N}])${w}(?![\\p{L}\\p{N}])`, 'iu');
  const nameRes = words.length ? [wordRe(words.map(escapeRe).join('\\s+'))] : [];
  for (const w of words) if (w.length >= 3 && !COMMON_WORDS.has(w.toLowerCase())) nameRes.push(wordRe(escapeRe(w)));
  const draftText = repairText(draft);
  const before = sentencesOf(draftText, [name]).map((s) => s.trim());
  const after = sentencesOf(repairText(reply), [name]).map((s) => s.trim());
  const kept = keptInOrder(before, after);
  const flagged = new Set(name ? companyOutsideSentences(draftText, name).map((s) => s.trim()) : []);
  const vocabulary = new Set([repairText(sources?.cv), ...before.filter((s) => !flagged.has(s))].flatMap(contentWords));
  return after.filter((_, j) => !kept.has(j)).flatMap((s) => {
    if (EMPLOYER_REFERENCE.test(s) || nameRes.some((re) => re.test(s))) return [`cover repair: a rewritten sentence still refers to the employer: ${JSON.stringify(s)}`];
    const unknown = [...new Set(contentWords(s).filter((w) => !vocabulary.has(w)))];
    return unknown.length ? [`cover repair: a rewritten sentence uses words absent from the CV (${unknown.join(', ')}): ${JSON.stringify(s)}`] : [];
  });
}

// "your team / your work / your product ..." with a first-person past-tense work verb in the same clause claims work for
// the employer through the prompt's own "your team" wording ("I contributed to your work on the churn model", "Your
// team's platform is something I helped maintain", "I was on your data team", "I currently maintain your pipeline").
// Up to two words may stand between "your" and the noun. Verbs of noticing, trying or wanting are not work.
const YOUR_THING = /(?<![\p{L}])your\s+(?:[\p{L}\p{N}-]+\s+){0,2}?(?:team|teams|work|product|products|project|projects|platform|platforms|tool|tools|dashboard|dashboards|pipeline|pipelines|app|apps|model|models|codebase|code|service|services|system|systems|data|analytics|report|reports|stack|group|department|company|release)(?:'s)?(?![\p{L}])/u;
const PAST_WORK = /(?<![\p{L}'])(?:i|we)(?:'ve|'d|\s+have|\s+had)?\s+(?:\p{L}+ly\s+)?(?!(?:noticed|learned|learnt|read|admired|enjoyed|loved|liked|followed|wanted|hoped|appreciated|watched|heard|saw|seen|been|was|were|excited|interested|impressed|inspired|drawn|applied|researched|studied|explored|visited|used|tried|discovered|downloaded|attended|found|signed|received)(?![\p{L}]))(?:\p{L}*[a-df-z]ed|built|wrote|written|ran|led|made|kept|drove|did|done|grew|held|taught|helped|fixed|shipped|maintained|spent|took|taken|began|begun|joined|worked|maintain|maintains|work|works|run|runs|own|owns|lead|leads|support|supports|manage|manages|build|builds)(?![\p{L}])/u;
// Membership: "I was on your data team", "I have been part of your team", "I was an intern on your team".
const WAS_ON = /(?<![\p{L}'])(?:i|we)(?:'ve|\s+have|\s+had)?\s+(?:\p{L}+ly\s+)?(?:was|were|been)\s+(?:an?\s+[\p{L}-]+\s+)?(?:on|with|part\s+of|in)(?![\p{L}])/u;
// Employer as subject: "your team hired me", "your engineers mentored me", "you brought me on as an intern", "your team
// gave me a return offer", and "a return offer from your team".
const YOUR_PEOPLE = String.raw`(?:you|your\s+(?:[\p{L}\p{N}-]+\s+){0,2}?(?:team|teams|group|department|company|engineers|engineering|managers|manager|mentors|mentor|staff|people|recruiters|recruiter|leads|lead|leadership|founders|founder|org|organization))(?![\p{L}])`;
const EMPLOYER_PAST = new RegExp(`(?<![\\p{L}'])${YOUR_PEOPLE}(?:'s)?\\s+(?:\\p{L}+ly\\s+)?(?:(?:have|had)\\s+)?(?:(?:hired|employed|onboarded|mentored|trained|supervised|promoted|recruited|brought|took)\\s+me|(?:gave|offered)\\s+me\\s+(?:an?\\s+|the\\s+)?(?:[\\p{L}-]+\\s+)?(?:offer|internship|job|position|role|contract))(?![\\p{L}])|(?<![\\p{L}])offers?\\s+(?:\\p{L}+\\s+)?from\\s+${YOUR_PEOPLE}`, 'u');
const YOUR_CLAIM_BREAK = /[,;:()\u2013\u2014]|(?<![\p{L}])(?:and|but|because|so|while|since|although|though|where|who|which|when|like|unlike|than|similar\s+to)(?![\p{L}])/u;
function yourWorkClaim(sentence) {
  for (const piece of sentence.toLowerCase().split(YOUR_CLAIM_BREAK)) {
    const thing = YOUR_THING.exec(piece);
    if (thing && (PAST_WORK.test(piece) || WAS_ON.test(piece))) return thing[0].replace(/'s$/, '');
    const employer = EMPLOYER_PAST.exec(piece);
    if (employer) return employer[0];
  }
  return '';
}

// "their team / their dashboard ..." in a first-person work claim, or "they hired me", in a letter that names the
// target company: the pronoun carries the claim across sentences ("I want to join <Company>. I maintained their
// dashboard."), so it is read as the company.
const THEIR_THING = new RegExp(YOUR_THING.source.replace('your\\s+', 'their\\s+'), 'u');
const THEY_HIRED = /(?<![\p{L}'])(?:they|them)\s+(?:\p{L}+ly\s+)?(?:(?:have|had)\s+)?(?:hired|employed|onboarded|mentored|trained|supervised|promoted|recruited|brought|took)\s+me(?![\p{L}])/u;
function theirWorkClaim(sentence) {
  for (const piece of sentence.toLowerCase().split(YOUR_CLAIM_BREAK)) {
    const thing = THEIR_THING.exec(piece);
    if (thing && (PAST_WORK.test(piece) || WAS_ON.test(piece))) return thing[0].replace(/'s$/, '');
    const hired = THEY_HIRED.exec(piece);
    if (hired) return hired[0];
  }
  return '';
}

// Runs of capitalized words; punctuation and run-break words end a run. The sentence's first word starts a run only
// when isName says so (its lowercase form is not a common word).
function organizationsIn(sentence, isName) {
  const out = [];
  const words = sentence.trim().split(/\s+/);
  const firstAt = words.findIndex((raw) => /[\p{L}\p{N}]/u.test(raw));
  let run = [];
  const flush = () => {
    if (run.length) out.push(run.join(' '));
    run = [];
  };
  words.forEach((raw, i) => {
    const w = raw.replace(/^[("'[]+/, '').replace(/(?:'s)?[)"',.;:!?\]]*$/, '');
    const capital = /^\p{Lu}[\p{L}\p{N}&.+#-]*$/u.test(w) && !RUN_BREAK.has(w.toLowerCase());
    if (capital && (i !== firstAt || isName(w))) run.push(w);
    else flush();
    if (/[,;:)"!?]$|[^.]\.$/.test(raw)) flush();
  });
  flush();
  return out;
}

// Inserts a space at camelCase joins (PowerBI -> Power BI, dbtCloud -> dbt Cloud) in every token keep() rejects.
const splitCamel = (s, keep) => s.replace(TOKEN_RE, (t) => (keep(t.toLowerCase()) ? t : t.replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2').replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2')));
// Words that may follow a tool name inside one joined token (dbtcloud, snowflakedb).
const COMPOUND_REST = new Set(['db', 'cloud', 'server', 'desktop', 'online', 'studio', 'pro', 'core', 'lake', 'hub', 'sql', 'ql', 'js']);

// Requirement section headers in any case, with markdown marks and a trailing colon stripped (Requirements, Job
// Requirements, Minimum Qualifications, Technical Skills, Must have, Nice to have, What you bring, Who we're looking for,
// Your profile, The ideal candidate ...) and requirement wording in any sentence (experience with, a plus, preferred).
const REQ_HEADER = /^(?:the\s+)?(?:(?:basic|minimum|required|preferred|desired|key|bonus|additional|technical|job|position|candidate|your|ideal)\s+)*(?:requirements?|qualifications?|skills?(?:\s+(?:and|&)\s+(?:experience|qualifications?|abilities))?|experience|preferred|nice[\s-]+to[\s-]+haves?|must[\s-]+haves?|bonus(?:\s+points)?|education|profile|candidate|(?:what\s+)?you(?:'ll)?\s+(?:have|bring|need|might\s+be\s+a\s+fit\s+if\s+you)|what\s+(?:we(?:'re|\s+are)?\s+)?look(?:ing)?\s+for|who\s+(?:you\s+are|we(?:'re|\s+are)\s+looking\s+for)|about\s+you|you\s+might\s+be\s+a\s+fit(?:\s+if\s+you)?)(?![\p{L}])/iu;
const REQ_WORDING = /(?<![\p{L}])(?:experience\s+(?:with|in|using)|familiar(?:ity)?\s+with|proficien\p{L}*|knowledge\s+of|a\s+plus|preferred|required|nice\s+to\s+have|must\s+have|certificat\p{L}*)(?![\p{L}])/iu;
const BULLET = /^\s*(?:[-*\u2022\u25cf\u25aa\u25e6\u2013\u2014]|\d+[.)])\s+/u;
// A preferred section header (Preferred Qualifications, Nice to have, Bonus points, Desired skills, Pluses) and preferred
// wording in a clause ("a plus", "nice to have", "ideally"): the terms there are wished for, not required. An
// "Additional Requirements" header is required, and "plus" names a preferred header only as the header itself ("Plus",
// "Pluses", "A big plus"), never inside a longer one.
const PREF_HEADER = /(?<![\p{L}])(?:preferred|desired|desirable|bonus|nice[\s-]+to[\s-]+haves?|optional|ideally)(?![\p{L}])|^(?:(?:a\s+)?(?:big\s+)?plus(?:es)?)$/iu;
const PREF_WORDING = /(?<![\p{L}])(?:a\s+plus|is\s+a\s+bonus|nice\s+to\s+have|preferred|ideally|desirable|bonus\s+points?)(?![\p{L}])/iu;
// Words of a requirement line that are never a skill to add: degree names and fields, and generic words ("BS in
// Computer Science or a related field").
const TERM_STOP = new Set(['bs', 'ba', 'bsc', 'ms', 'msc', 'ma', 'mba', 'phd', 'mph', 'bachelor', 'bachelors', 'master', 'masters', 'degree', 'degrees', 'diploma', 'computer', 'science', 'sciences', 'engineering', 'mathematics', 'math', 'maths', 'physics', 'statistics', 'economics', 'field', 'fields', 'related', 'equivalent', 'university', 'college', 'school', 'gpa', 'us', 'usa', 'u.s', 'cs', 'ee', 'ce', 'stem', 'it', 'eeo', 'ada', 'intern', 'interns', 'internship', 'junior', 'senior', 'new', 'grad', 'graduate', 'graduates', 'graduation', 'english', 'spring', 'summer', 'fall', 'winter', 'apis']);
// Multiword software concepts a requirement line names in plain words, with the spelling the note shows. REST is matched
// in capitals only ("the rest of the team" is not REST).
const CONCEPT_TERMS = Object.freeze([
  ['distributed systems', /(?<![\p{L}])distributed\s+(?:systems?|computing)(?![\p{L}])/iu],
  ['microservices', /(?<![\p{L}])micro-?services?(?![\p{L}])/iu],
  ['REST', /(?<![\p{L}])(?:REST(?:ful)?|[Rr]est[Ff]ul)(?![\p{L}])/u],
  ['unit testing', /(?<![\p{L}])unit[\s-]+test(?:s|ing|ed)?(?![\p{L}])/iu],
  ['object-oriented programming', /(?<![\p{L}])(?:object[\s-]+oriented(?:\s+(?:programming|design))?|OOP)(?![\p{L}])/iu],
  ['data structures', /(?<![\p{L}])data\s+structures?(?![\p{L}])/iu],
  ['system design', /(?<![\p{L}])systems?\s+design(?![\p{L}])/iu],
  ['algorithms', /(?<![\p{L}])algorithms?(?![\p{L}])/iu],
  ['version control', /(?<![\p{L}])version\s+control(?![\p{L}])/iu],
]);
// What joins two terms as alternatives ("Java or Go", "Python, Java, or Go", "AWS/GCP"), or a plain list comma.
const OR_GAP = /^\s*(?:,\s*)?(?:or|and\/or)\s+(?:the\s+|a\s+)?$|^\s*\/\s*$/iu;
const COMMA_GAP = /^\s*,\s*$/u;

// The posting's sentences, each { text, requirement, bulletLead }: requirement when it stands in a requirement section
// (from its header to the next header or to the first prose line after the section's bullets) or uses requirement
// wording; bullet when it stands on a bullet line; bulletLead when it opens one.
function postingSentences(postingText) {
  const out = [];
  let inReq = false;
  // In a preferred section (Preferred Qualifications, Nice to have, Bonus): its terms are wished for, not required.
  let inPref = false;
  let bullets = false;
  for (const rawLine of postingText.split(/\n+/)) {
    const bullet = BULLET.test(rawLine);
    let line = rawLine.replace(BULLET, '').trim();
    if (!line) continue;
    // A markdown header (## Requirements, **Requirements:**) is read without its marks; any short one starts a section.
    const plain = line.replace(/^[#*_\s]+/, '').replace(/[*_\s]+$/, '');
    const header = bullet ? null : /^([^:.!?]{1,60}):\s*(.*)$/.exec(plain);
    if (header && header[1].trim().split(/\s+/).length <= 8) {
      inReq = REQ_HEADER.test(header[1].trim());
      inPref = inReq && PREF_HEADER.test(header[1].trim());
      bullets = false;
      line = header[2];
    } else if (!bullet && plain.split(/\s+/).length <= 6 && !/[.!?]$/.test(plain) && (plain !== line || REQ_HEADER.test(plain))) {
      inReq = REQ_HEADER.test(plain);
      inPref = inReq && PREF_HEADER.test(plain);
      bullets = false;
      if (inReq) continue;
    } else if (bullet) bullets = true;
    else if (inReq && bullets) inReq = false;
    // Clauses split at a semicolon each carry their own preferred wording: in "Java required; Go preferred" only Go is.
    sentencesOf(line).forEach((sentence, k) => {
      const requirement = inReq || REQ_WORDING.test(sentence);
      sentence.split(/;\s*/).filter((c) => c.trim()).forEach((text, j) => out.push({ text, requirement, preferred: (inReq && inPref) || PREF_WORDING.test(text), bullet, bulletLead: bullet && k === 0 && j === 0 }));
    });
  }
  return out;
}

// The requirement terms of a posting, for the keyword-gap note (shared/resume-checks.mjs softChecks postingTerms): in
// the sentences postingSentences marks as requirements, every SKILL_TERMS term (an ambiguous one such as Go or R only
// when usedAsTech reads it as tech), every CONCEPT_TERMS concept (distributed systems, microservices, REST) and every
// other term written as a name (a capital or inner capital: gRPC, Kafka) that is no common word and no degree or generic
// word (TERM_STOP: BS, Computer, Science). Each term is { term, required, alts }: required unless every sentence naming
// it is preferred (a Preferred or Nice to have section, or "a plus" wording), alts the other terms it is offered with as
// an alternative ("Java or Go": met when the cv names either). Returned in the posting's own spelling, required terms
// first, then first use first, each term once (one per alias group).
export function postingTermGroups(postingText) {
  const text = norm(postingText);
  const out = new Map();
  const add = (term, { required, alts }) => {
    const key = aliasKey(term);
    const had = out.get(key);
    if (!had) out.set(key, { term, required, alts: new Set(alts) });
    else {
      had.required = had.required || required;
      for (const a of alts) had.alts.add(a);
    }
  };
  const phrases = SKILL_TERMS.filter((t) => /\s/.test(t));
  for (const ps of postingSentences(text)) {
    if (!ps.requirement) continue;
    const hits = [];
    const hit = (term, index, length) => {
      if (TERM_STOP.has(String(term).toLowerCase())) return;
      if (hits.some((h) => index < h.index + h.length && h.index < index + length)) return;
      hits.push({ term, index, length });
    };
    for (const [name, re] of CONCEPT_TERMS) {
      const m = re.exec(ps.text);
      if (m) hit(name, m.index, m[0].length);
    }
    for (const p of phrases) {
      const m = new RegExp(`(?<![\\p{L}\\p{N}])${p.replace(/\s+/g, '\\s+')}(?![\\p{L}\\p{N}])`, 'iu').exec(ps.text);
      if (m) hit(m[0], m.index, m[0].length);
    }
    for (const t of SLASH_TERMS) {
      const m = t.re.exec(ps.text);
      if (m) hit(t.text, m.index, m[0].length);
    }
    const tokens = tokensOf(ps.text);
    tokens.forEach((t, i) => {
      const lower = t.lower;
      if (/^\d/.test(lower)) return;
      if (SKILL_TERMS.includes(lower)) {
        if ((!AMBIGUOUS_TECH.has(lower) && lower.length > 1) || usedAsTech(tokens, i, ps.text)) hit(t.text, t.index, t.text.length);
        return;
      }
      const named = /\p{Lu}/u.test(t.text.slice(1)) || (/^\p{Lu}/u.test(t.text) && (i > 0 || !ps.bulletLead));
      if (named && lower.length > 1 && !COMMON_WORDS.has(lower) && ![...formsOf(lower)].some((f) => COMMON_WORDS.has(f))) hit(t.text, t.index, t.text.length);
    });
    hits.sort((a, b) => a.index - b.index);
    // Runs of terms joined by "or", "/" or a list comma; a run with an "or" or "/" in it offers its terms as alternatives.
    const runs = [];
    let run = [];
    let joins = [];
    hits.forEach((h, k) => {
      const gap = k ? ps.text.slice(hits[k - 1].index + hits[k - 1].length, h.index) : null;
      if (k && (OR_GAP.test(gap) || COMMA_GAP.test(gap))) {
        run.push(h);
        joins.push(OR_GAP.test(gap));
      } else {
        if (run.length) runs.push({ run, or: joins.some(Boolean) });
        run = [h];
        joins = [];
      }
    });
    if (run.length) runs.push({ run, or: joins.some(Boolean) });
    const required = !ps.preferred;
    for (const r of runs) for (const h of r.run) add(h.term, { required, alts: r.or ? r.run.filter((x) => x !== h).map((x) => x.term) : [] });
  }
  const all = [...out.values()].map((v) => ({ term: v.term, required: v.required, alts: [...v.alts].filter((a) => aliasKey(a) !== aliasKey(v.term)) }));
  return [...all.filter((v) => v.required), ...all.filter((v) => !v.required)];
}

// The requirement terms as plain strings (postingTermGroups' order: required first), for callers that need only names.
export const requirementTerms = (postingText) => postingTermGroups(postingText).map((g) => g.term);

// sources = { cv, answers, posting, company?, role?, extra? } where company and role (and extra, older callers) are the
// target names. Returns the unsupported items, empty when the draft passes.
export function check(text, sources = {}) {
  const ownText = norm([sources.cv, flatten(sources.answers)].join('\n'));
  const own = ownIndex(ownText);
  const ownCased = new Set(tokensOf(ownText).map((t) => t.text));
  const postingText = norm(sources.posting);
  const posting = postingText.toLowerCase();
  const name = (v) => (typeof v === 'string' ? norm(v).trim() : '');
  const company = name(sources.company) || postingCompany(postingText);
  const role = name(sources.role);
  const extras = [sources.extra].flat().map(name).filter(Boolean);

  const tech = SKILL_TERMS.filter((t) => !own.hasPhrase(t));
  const techTokens = new Set(tech.filter((t) => !/\s|-/.test(t)));
  const techPhrases = tech.filter((t) => /\s|-/.test(t));
  // Joined spellings of tool phrases (powerbi, scikitlearn) are tool tokens too.
  for (const p of techPhrases) techTokens.add(p.replace(/[\s-]+/g, ''));
  const allTechTokens = new Set(SKILL_TERMS.filter((t) => !/\s|-/.test(t)));
  const keepWhole = (lower) => allTechTokens.has(lower) || own.tokens.has(lower);
  const compoundTech = (lower) => {
    if (keepWhole(lower)) return null;
    for (const t of techTokens) {
      if (t.length < 3 || AMBIGUOUS_TECH.has(t) || !lower.startsWith(t) || lower === t) continue;
      const rest = lower.slice(t.length);
      if (COMPOUND_REST.has(rest) || COMMON_WORDS.has(rest) || techTokens.has(rest)) return t;
    }
    return null;
  };

  const companyTokens = new Set(tokensOf(company.toLowerCase()).map((t) => t.lower));
  const nameTokens = new Set([...companyTokens, ...tokensOf(role.toLowerCase()).map((t) => t.lower)]);
  // Target vocabulary: words of the role title and of sources.target (the field words of the student's preset or
  // profile), not company words or known tech. They name the job the student wants (RN, Med/Surg, residency, backend), so
  // they are risk words only inside a first-person claim clause or an owned-experience slot (my ICU rotation). The
  // posting's own lines are not target vocabulary: they name sites, units, teams and products the student may never
  // have worked with.
  const targetText = norm([role, ...extras, ...[sources.target].flat().filter((v) => typeof v === 'string')].join('\n'));
  const targetForms = new Set(tokensOf(targetText.toLowerCase()).map((t) => t.lower).filter((w) => !companyTokens.has(w) && !allTechTokens.has(w)).flatMap((w) => [...formsOf(w)]));
  const isTarget = (lower) => !allTechTokens.has(lower) && [...formsOf(lower)].some((f) => targetForms.has(f));
  const risk = new Set();
  // Capitalized posting words whose stem is common but whose exact form is not (Looker, Planner, Teams): product names.
  const capRisk = new Set();
  // Other terms of any posting bullet (responsibilities too): risk words only inside a first-person claim clause.
  const claimRisk = new Set();
  for (const ps of postingSentences(postingText)) {
    tokensOf(ps.text).forEach((t, i) => {
      const lower = t.lower;
      if (/^\d/.test(lower) || NUMBER_WORDS[lower] !== undefined || ORDINALS[lower] !== undefined) return;
      const forms = [...formsOf(lower)];
      const common = forms.some((f) => COMMON_WORDS.has(f));
      const capital = /^\p{Lu}/u.test(t.text);
      // A capitalized product name is grounded only by the same capitalized form in the cv (Teams, not "3 teams").
      if (common && i > 0 && capital && !COMMON_WORDS.has(lower) && !ownCased.has(t.text) && !nameTokens.has(lower)) capRisk.add(lower);
      // Words of the company name are plain words outside the name (public transit, a credit union); maskName checks the
      // whole name.
      if (common || (companyTokens.has(lower) && !ps.requirement) || forms.some((f) => own.forms.has(f))) return;
      // A proper term: capitalized inside a sentence, or opening a prose sentence (a bullet opens with a plain verb).
      const proper = capital && lower.length > 1 && (i > 0 || !ps.bulletLead);
      if (isTarget(lower)) claimRisk.add(lower);
      else if (ps.requirement || proper) risk.add(lower);
      else if (ps.bullet && lower.length > 1) claimRisk.add(lower);
    });
  }
  const isRisk = (t) => techTokens.has(t.lower) || [...formsOf(t.lower)].some((f) => risk.has(f)) || (/^\p{Lu}/u.test(t.text) && capRisk.has(t.lower));
  // Tokens of the clauses that make a first-person claim with no apply or wish word ("I ran regression analysis").
  const claimTokens = (s) => new Set(s.split(CLAIM_CLAUSE_BREAK).filter((c) => {
    const lower = c.toLowerCase();
    return lastEnd(CLAIM_RE, lower) >= 0 && lastEnd(FRAME_RE, lower) < 0;
  }).flatMap((c) => tokensOf(c).map((t) => t.lower)));
  // The first word of a sentence is a name unless it is a common word, a number or ordinal, or grounded by the cv.
  const isName = (w) => {
    const toks = tokensOf(w.toLowerCase());
    return toks.some((t) => !isCommon(t.lower) && NUMBER_WORDS[t.lower] === undefined && ORDINALS[t.lower] === undefined && ![...formsOf(t.lower)].some((f) => own.forms.has(f)));
  };

  const missing = new Map();
  const add = (item) => missing.set(item.toLowerCase(), missing.get(item.toLowerCase()) ?? item);
  for (const w of spoofedWords(norm(text))) add(w);
  const cuts = [];
  const sentences = sentencesOf(norm(text), [company, role, ...extras, ...initialNames(ownText)], cuts);
  // A sentence split at initials before a capitalized common word ("I interned at U.S. Express", "my B.S. Award") would
  // let that word pass as a sentence opener, so the initials and the word are checked as one name, unless the word reads
  // as an opener: a function word ("U.S. My report"), an -ing word before a lowercase word ("B.S. Building a report"), or
  // a verb form the CV grounds, a word a comma follows ("U.S. However,"), an -ly adverb ("B.S. Recently I built"), or a
  // word the CV grounds after a place ("in the U.S. Data work is what I enjoy") (QR2-3). A word that is not common is
  // checked as a name in its own sentence already. Only cv.md and the answers ground the pair: a posting that names it
  // as a client or partner says nothing about the student's experience there, and the posting's own company or role
  // written with initials is kept whole by sentencesOf, so maskName checks its frame (QR2-1).
  for (const { initials, word, lowerNext, commaNext, inThe } of cuts) {
    const lower = word.toLowerCase();
    if (!isCommon(lower) || INITIAL_OPENERS.has(lower) || commaNext || /ly$/.test(lower)) continue;
    if (/(?:ing|ed)$/.test(lower) && [...formsOf(lower)].some((f) => f !== lower && own.forms.has(f))) continue;
    if (/ing$/.test(lower) && lowerNext) continue;
    if (inThe && lowerNext && [...formsOf(lower)].some((f) => own.forms.has(f))) continue;
    const pair = `${initials} ${word}`;
    if (missing.has(pair.toLowerCase())) continue;
    if (!own.hasPhrase(pair)) add(pair);
  }
  const factWords = factWordsOf(sources.companyFact, company);
  const companyOk = (l, i, len) => targetCompanyAllowed(l, i, len) || possessiveFactAllowed(l, i, len, factWords) || bringSkillAllowed(l, i, len, own.forms);
  const namesTarget = Boolean(company) && new RegExp(`(?<![\\p{L}\\p{N}])${company.split(/\s+/).map(escapeRe).join('\\s+')}(?![\\p{L}\\p{N}])`, 'iu').test(norm(text));
  for (const raw of sentences) {
    let sentence = raw;
    for (const [n, allowed] of [[role, (l, i, len) => roleAllowed(l, i, len, company)], [company, companyOk], ...extras.map((e) => [e, roleAllowed])]) {
      const { masked, outside } = maskName(sentence, n, allowed);
      if (outside && !own.hasPhrase(n)) add(n);
      sentence = masked;
    }
    const yours = yourWorkClaim(sentence);
    if (yours) add(yours);
    const theirs = namesTarget ? theirWorkClaim(sentence) : '';
    if (theirs) add(theirs);
    for (const q of quantitiesIn(sentence)) if (!q.grounded(own)) add(q.text);
    for (const t of titleClaims(sentence, own)) add(t);
    for (const t of SLASH_TERMS) if (t.re.test(sentence) && !t.re.test(own.lower)) add(t.text);
    const split = splitCamel(sentence, keepWhole);
    // An unsupported organization is reported once, not again word by word.
    const inOrg = new Set();
    const claimed = claimTokens(split);
    const wishSentence = lastEnd(FRAME_RE, sentence.toLowerCase()) >= 0 && !EMPLOYED_ME.test(sentence.toLowerCase());
    for (const org of organizationsIn(sentence, isName)) {
      if (own.hasPhrase(org) || own.hasFolded(org)) continue;
      // A run of target words in a wish or apply sentence, outside a claim clause and outside an experience slot (my, at,
      // from or with before it; experience, rotation, internship ... after it), names the wanted job ("glad to join as an
      // RN"), not an employer or a past post.
      if (wishSentence && !experienceSlot(sentence, org) && tokensOf(org).every((t) => isTarget(t.lower) && !claimed.has(t.lower))) continue;
      add(org);
      for (const t of tokensOf(`${org} ${splitCamel(org, keepWhole)}`)) inOrg.add(t.lower);
    }
    const keys = [phraseKey(sentence), phraseKey(split)];
    for (const p of techPhrases) {
      if (!keys.some((k) => k.includes(phraseKey(p)))) continue;
      if (!tokensOf(p).every((t) => inOrg.has(t.lower))) add(p);
    }
    const tokens = tokensOf(split);
    const inClaim = claimRisk.size ? new Set([...claimTokens(split), ...ownedTokens(split)]) : new Set();
    const claimRisky = (t) => inClaim.has(t.lower) && [...formsOf(t.lower)].some((f) => claimRisk.has(f));
    tokens.forEach((t, i) => {
      if (!(isRisk(t) || claimRisky(t)) || inOrg.has(t.lower)) return;
      if (AMBIGUOUS_TECH.has(t.lower) && !usedAsTech(tokens, i, split)) return;
      add(t.text);
    });
    for (const t of tokensOf(sentence)) {
      if (inOrg.has(t.lower)) continue;
      // A camelCase token was checked word by word above; here only as written (a posting word kept whole).
      if (t.text !== splitCamel(t.text, keepWhole) ? isRisk(t) : compoundTech(t.lower)) add(t.text);
    }
  }
  return [...missing.values()];
}

// The flagged items worth naming back to the model in a retry: grammar and common words are dropped, quantities kept.
export function retryTerms(items) {
  return items.filter((x) => {
    const toks = tokensOf(norm(x).toLowerCase());
    return quantitiesIn(norm(x)).length > 0 || toks.some((t) => !isCommon(t.lower));
  });
}
