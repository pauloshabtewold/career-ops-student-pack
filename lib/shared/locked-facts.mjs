// Shared module. Source of truth: career-ops-student-pack lib/shared/locked-facts.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// Locked facts of one reworded bullet against its source wording. Wording is free; numbers, tools, names and scope
// words are not. Always on and never a setting: a model rewrite can invent a claim, and this per-bullet check is the
// guard that lets tailoring reword at all. Numbers must match as a multiset, because dropping a number changes the
// claim too; tools, names and scope words fail only when added, because dropping one loses detail without inventing
// anything. Pure.

export const SCOPE_WORDS = Object.freeze([
  'led', 'lead', 'owned', 'managed', 'directed', 'headed', 'spearheaded', 'founded', 'architected', 'supervised',
  'oversaw', 'mentored', 'drove', 'sole', 'solely', 'single-handedly', 'entire',
]);

export const NUMBER_WORDS = Object.freeze({
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
  thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
});

// Quantity words that are not plain numbers, each locked like a number: scale and vague counts, multipliers and
// fractions, and ordinals. Each maps to one normalized token, so 'doubled' and 'twice' are the same claim.
export const QUANTITY_WORDS = Object.freeze({
  hundred: 'hundred', hundreds: 'hundred', thousand: 'thousand', thousands: 'thousand', million: 'million',
  millions: 'million', billion: 'billion', billions: 'billion', dozen: 'dozen', dozens: 'dozen',
  double: '2x', doubled: '2x', doubling: '2x', twice: '2x', triple: '3x', tripled: '3x', tripling: '3x', thrice: '3x',
  half: '1/2', halved: '1/2', halving: '1/2', quarter: '1/4',
  first: '1st', second: '2nd', third: '3rd', fourth: '4th', fifth: '5th', sixth: '6th', seventh: '7th', eighth: '8th',
  ninth: '9th', tenth: '10th',
});

// Result verbs, each locked like a scope word: a rewrite may state a result only when the source bullet states the same
// verb in some inflection ('Cut regressions' over 'Wrote tests' invents an outcome). Each entry is the verb's name and a
// pattern matching its forms.
export const RESULT_VERBS = Object.freeze([
  ['improve', /\bimprov\w*/i], ['increase', /\bincreas\w*/i], ['reduce', /\breduc\w*/i], ['decrease', /\bdecreas\w*/i],
  ['cut', /\bcut(?:s|ting)?\b/i], ['boost', /\bboost\w*/i], ['accelerate', /\baccelerat\w*/i], ['enable', /\benabl\w*/i],
  ['optimize', /\boptimi[sz]\w*/i], ['streamline', /\bstreamlin\w*/i], ['eliminate', /\beliminat\w*/i],
  ['save', /\bsav(?:e|es|ed|ing|ings)\b/i], ['grow', /\b(?:grew|grow(?:s|n|ing|th)?)\b/i], ['raise', /\brais(?:e|es|ed|ing)\b/i],
  ['lower', /\blower(?:s|ed|ing)?\b/i], ['speed up', /\b(?:sped|speed(?:s|ed|ing)?)\s+up\b/i], ['minimize', /\bminimi[sz]\w*/i],
  ['maximize', /\bmaximi[sz]\w*/i],
]);
export const resultVerbs = (text) => RESULT_VERBS.filter(([, re]) => re.test(String(text ?? ''))).map(([name]) => name);

// A scope word only counts on its own: 'co-led' is not 'led', and 'helped lead' or 'assisted in managing' is not 'lead'.
const SCOPE_QUALIFIER = /(?:\b(?:helped|helping|helps|assisted|assisting|assists|supported|supporting)\s+(?:to\s+|in\s+|with\s+)?)$/i;

// A number with optional $ and thousands separators, then an attached unit (%, x, k, M) that no letter follows.
const NUMBER = /(?<![A-Za-z0-9.])\$?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(?:\s?(%)|([xXkKmM])(?![A-Za-z]))?/g;
// Any dash or hyphen code point (U+2010, U+2011, the en dash, a soft hyphen) joins words like '-': 'co\u2011led' is
// 'co-led' for a scope word.
const HYPHEN = '\\p{Pd}\\u00AD';
// A number word counts inside a hyphenated word too: 'five-person' and 'first-place' carry a number.
const NUMBER_WORD = new RegExp(`(?<!\\p{L})(${Object.keys(NUMBER_WORDS).join('|')})(?!\\p{L})`, 'giu');
const QUANTITY_WORD = new RegExp(`(?<!\\p{L})(${Object.keys(QUANTITY_WORDS).join('|')})(?!\\p{L})`, 'giu');
// A compound number word, tens then a unit or an ordinal unit joined by any hyphen: 'thirty-five' is 35 and
// 'twenty-first' is 21st. Compounds are read and masked first, so their halves are not read again as single words.
const TENS = Object.freeze({ twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 });
const UNITS = Object.freeze({ one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 });
const ORDINAL_UNITS = Object.freeze({ first: 'st', second: 'nd', third: 'rd', fourth: 'th', fifth: 'th', sixth: 'th', seventh: 'th', eighth: 'th', ninth: 'th' });
const ORDINAL_VALUE = Object.freeze({ first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9 });
const COMPOUND_WORD = new RegExp(`(?<!\\p{L})(${Object.keys(TENS).join('|')})[${HYPHEN}](${[...Object.keys(UNITS), ...Object.keys(ORDINAL_UNITS)].join('|')})(?!\\p{L})`, 'giu');
const compoundValue = (tens, unit) => {
  const t = TENS[tens.toLowerCase()];
  const u = unit.toLowerCase();
  return u in UNITS ? String(t + UNITS[u]) : `${t + ORDINAL_VALUE[u]}${ORDINAL_UNITS[u]}`;
};
const WORD = /\p{L}[\p{L}'-]*/gu;
const NUMBER_TOKEN = /^\$?[\d,.]+(%|[xXkKmM])?$/;

// NFKC first, so fullwidth digits and letters read as their ASCII forms ('\uFF13\uFF10%' is 30%).
const fold = (text) => String(text ?? '').normalize('NFKC');

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Whole-term, case-insensitive; '/', '+', '#' and an inner '.' are part of a term, so C++ and CI/CD match whole.
const mentions = (text, term) =>
  new RegExp(`(?<![A-Za-z0-9/&+#])(?<![A-Za-z0-9]\\.)${escapeRe(term)}(?![A-Za-z0-9/&+#])(?!\\.[A-Za-z0-9])`, 'i').test(text);

// Normalized numbers: separators and $ removed, units lowercased, number words (compounds too) as digits, quantity words as their token.
function numbers(text) {
  const out = [];
  for (const m of String(text).matchAll(NUMBER)) out.push(`${m[1].replace(/,/g, '')}${m[2] ?? ''}${(m[3] ?? m[4] ?? '').toLowerCase()}`);
  const rest = String(text).replace(COMPOUND_WORD, (whole, tens, unit) => {
    out.push(compoundValue(tens, unit));
    return ' '.repeat(whole.length);
  });
  for (const m of rest.matchAll(NUMBER_WORD)) out.push(String(NUMBER_WORDS[m[1].toLowerCase()]));
  for (const m of rest.matchAll(QUANTITY_WORD)) out.push(QUANTITY_WORDS[m[1].toLowerCase()]);
  return out.sort();
}

// Whitespace tokens with surrounding punctuation cut.
const tokens = (text) => String(text).split(/\s+/).map((t) => t.replace(/^[("'[]+|[)"'\],;:!?]+$|\.$/g, '')).filter(Boolean);

// A tech-shaped token: has a digit, an inner capital, or + # . / inside; a plain number is not one.
const techShaped = (t) => !NUMBER_TOKEN.test(t) && (/\d/.test(t) || /^.+[A-Z]/.test(t) || /.[+#./]./.test(t) || /[+#]$/.test(t));

// Capitalized words after the first word, and not the word I. Only the bullet's first word is exempt: a capital after
// . ! ? or : inside a rewrite still counts, so "Built a parser: Globex adopted it" adds the name Globex.
function capitalized(text) {
  const out = [];
  let first = true;
  for (const m of String(text).matchAll(WORD)) {
    if (!first && /^\p{Lu}/u.test(m[0]) && m[0] !== 'I') out.push(m[0]);
    first = false;
  }
  return out;
}

const hasWord = (text, word) => new RegExp(`(?<![\\p{L}])${escapeRe(word)}(?![\\p{L}])`, 'iu').test(text);

// Scope words used on their own: not inside a hyphenated word ('co-led') and not after a helping verb ('helped lead').
function scopeWords(text) {
  return SCOPE_WORDS.filter((w) => [...String(text).matchAll(new RegExp(`(?<![\\p{L}${HYPHEN}])${escapeRe(w)}(?![\\p{L}${HYPHEN}])`, 'giu'))].some((m) => !SCOPE_QUALIFIER.test(String(text).slice(0, m.index))));
}

export function extractFacts(text, { vocabulary = [] } = {}) {
  const t = fold(text);
  return {
    numbers: numbers(t),
    tools: [...new Set([...vocabulary.filter((v) => mentions(t, v)), ...tokens(t).filter(techShaped)])],
    names: capitalized(t),
    scope: scopeWords(t),
  };
}

// Multiset difference a - b.
function minus(a, b) {
  const left = [...b];
  return a.filter((x) => {
    const i = left.indexOf(x);
    if (i === -1) return true;
    left.splice(i, 1);
    return false;
  });
}

/**
 * checkBullet(source, rewrite, { vocabulary, id }) -> { id, ok, problems: [{ id, kind, value }] }; kind is one of
 * number-added, number-dropped, number-changed, tool-added, name-added, scope-added, outcome-added.
 */
export function checkBullet(source, rewrite, { vocabulary = [], id = '' } = {}) {
  const src = fold(source);
  const out = fold(rewrite);
  const a = extractFacts(src, { vocabulary });
  const b = extractFacts(out, { vocabulary });
  const problems = [];
  const push = (kind, value) => problems.push({ id, kind, value });
  const dropped = minus(a.numbers, b.numbers);
  const added = minus(b.numbers, a.numbers);
  const pairs = Math.min(dropped.length, added.length);
  for (let i = 0; i < pairs; i += 1) push('number-changed', `${dropped[i]} -> ${added[i]}`);
  for (const n of dropped.slice(pairs)) push('number-dropped', n);
  for (const n of added.slice(pairs)) push('number-added', n);
  const tools = b.tools.filter((t) => !mentions(src, t));
  for (const t of tools) push('tool-added', t);
  // A word that is part of an added tool (Node of Node.js) is reported once, as the tool.
  const toolWords = new Set(tools.flatMap((t) => [t, ...t.split(/[^A-Za-z]+/)]).map((w) => w.toLowerCase()));
  for (const n of new Set(b.names)) if (!hasWord(src, n) && !toolWords.has(n.toLowerCase())) push('name-added', n);
  for (const w of b.scope) if (!a.scope.includes(w)) push('scope-added', w);
  const stated = new Set(resultVerbs(src));
  for (const v of resultVerbs(out)) if (!stated.has(v)) push('outcome-added', v);
  return { id, ok: problems.length === 0, problems };
}

// Participation qualifiers: a source bullet that says the candidate helped, assisted, supported, contributed to or took
// part in the work keeps one in its rewrite, so "Helped the team migrate X" never becomes "Migrated X".
const PARTICIPATION = /(?<![\p{L}])(?:help(?:ed|ing|s)?|assist(?:ed|ing|s)?|support(?:ed|ing|s)?|contribut(?:ed|ing|es|e)|participat(?:ed|ing|es|e)|worked\s+(?:with|alongside)|as\s+(?:a\s+)?part\s+of|co-?(?:led|wrote|authored|developed|designed|built|created))(?![\p{L}])/giu;

// "support" and "supports" count as a participation word only as a verb: after "the", "customer" or "technical", or
// before "team", "tickets" or "engineer", they name a group or a queue ("the support team"), not a share of the work.
const SUPPORT_NOUN_BEFORE = /(?:^|[^\p{L}])(?:the|a|an|our|customer|customers|technical|tech|it|user|product|desk|on-call)\s+$/iu;
const SUPPORT_NOUN_AFTER = /^\s+(?:team|teams|ticket|tickets|engineer|engineers|staff|desk|queue|queues|rotation|case|cases|request|requests|specialist|specialists|role|roles|function|org|organization)(?![\p{L}])/iu;
const participationLead = (text) => {
  const s = String(text ?? '');
  for (const m of s.matchAll(PARTICIPATION)) {
    if (/^supports?$/i.test(m[0]) && (SUPPORT_NOUN_BEFORE.test(s.slice(0, m.index)) || SUPPORT_NOUN_AFTER.test(s.slice(m.index + m[0].length)))) continue;
    return m[0];
  }
  return null;
};

// Inflation words a rewrite may use only when its source bullet does, whatever the posting says: importance, reach and
// quality adjectives that state a claim the bullet never made ("critical inventory tool", "across all services"), and
// availability, load and operations claims.
// "high-performance" stays a style word the posting may lend (round-5 decision, tests/scripts/round5-fix.test.mjs).
const INFLATION_WORDS = Object.freeze([
  ['critical', /(?<![\p{L}])(?:mission[\s-]+|business[\s-]+)?critical(?![\p{L}])/iu],
  ['company-wide', /(?<![\p{L}])company[\s-]*wide(?![\p{L}])/iu],
  ['organization-wide', /(?<![\p{L}])(?:organi[sz]ation|org|enterprise|firm)[\s-]*wide(?![\p{L}])/iu],
  ['across all', /(?<![\p{L}])across\s+(?:all|every|the\s+(?:entire\s+)?(?:company|organi[sz]ation|org))(?![\p{L}])/iu],
  ['secure', /(?<![\p{L}])secure(?![\p{L}])/iu],
  ['reliable', /(?<![\p{L}])reliabl[ey](?![\p{L}])/iu],
  // Availability, load and operations claims ("with zero downtime", "high-traffic billing service", "tooling for
  // observability").
  ['zero downtime', /(?<![\p{L}])(?:zero|no|without(?:\s+any)?)[\s-]+downtime(?![\p{L}])/iu],
  ['uptime', /(?<![\p{L}])uptime(?![\p{L}])/iu],
  ['high-traffic', /(?<![\p{L}])high[\s-]+traffic(?![\p{L}])/iu],
  ['high-volume', /(?<![\p{L}])high[\s-]+volume(?![\p{L}])/iu],
  ['large-scale', /(?<![\p{L}])large[\s-]+scale(?![\p{L}])/iu],
  ['real-time', /(?<![\p{L}])real[\s-]*time(?![\p{L}])/iu],
  ['observability', /(?<![\p{L}])observability(?![\p{L}])/iu],
]);

// Claim phrases a rewrite may use only when its source bullet does: production, scale, completeness and design ownership
// ("led" and "owned" are scope words, checked by checkBullet).
const CLAIM_PHRASES = Object.freeze([
  ['in production', /(?<![\p{L}])in\s+production(?![\p{L}])/iu], ['production-grade', /(?<![\p{L}])production[\s-]+(?:grade|ready)(?![\p{L}])/iu],
  ['at scale', /(?<![\p{L}])at\s+scale(?![\p{L}])/iu], ['end-to-end', /(?<![\p{L}])end[\s-]+to[\s-]+end(?![\p{L}])/iu],
  ['from scratch', /(?<![\p{L}])from\s+scratch(?![\p{L}])/iu], ['independently', /(?<![\p{L}])independent(?:ly)?(?![\p{L}])/iu],
  ['designed the', /(?<![\p{L}])designed\s+(?:the|our|its|their)(?![\p{L}])/iu],
]);

// The comparison forms of a word: lower case, and with a plural, past or -ing ending dropped, so "microservices" and
// "microservice", "processes" and "process", or "tested" and "testing" share a form.
const formsOfWord = (w) => {
  const l = String(w).toLowerCase();
  return [l, l.replace(/ies$/, 'y'), l.replace(/es$/, ''), l.replace(/s$/, ''), l.replace(/ed$/, ''), l.replace(/d$/, ''), l.replace(/ing$/, ''), l.replace(/ing$/, 'e')];
};
const wordForms = (text) => new Set((String(text ?? '').match(/\p{L}[\p{L}\p{N}+#-]*/gu) ?? []).flatMap(formsOfWord));

// An ordinary English word as the rewrite writes it: letters only (hyphenated parts allowed), lower case, or capitalised
// only as the bullet's first word. A tool name or a capitalised or technical term (Kafka, CI/CD, C++, gRPC, 'Terraform'
// mid-sentence) is never one.
const plainWord = (w, index) => /^\p{Ll}+(?:-\p{Ll}+)*$/u.test(w) || (index === 0 && /^\p{Lu}\p{Ll}+(?:-\p{Ll}+)*$/u.test(w));

// Words that carry a claim (scope, audience, seniority, a title, money, an award, a rank, a size, an outcome). The
// posting using one never lets a rewrite add it, however common the word is.
const CLAIM_WORD = /^(?:national|nationwide|global|globally|international|worldwide|regional|senior|junior|principal|staff|chief|head|director|management|manage|manager|lead|led|leader|leadership|owner|ownership|budget|revenue|profit|sale|sales|customer|client|user|award|winner|winning|won|best|only|first|top|largest|biggest|million|billion|thousand|hundred|enterprise|production|scale|scalable|critical|mission|executive|team|company|companywide|organization|organizational|department|increase|decrease|reduce|grew|growth|saved|saving|patent|published|certified|record)$/;
const claimWord = (part) => formsOfWord(part).some((f) => CLAIM_WORD.test(f));
// A word the posting-word rule lets through: a plain word whose every hyphen part is a common word (common, base forms)
// and none a claim word, so "collaborating" or "high-performance" pass and "national" or "senior" never do.
const styleWord = (w, index, common) => plainWord(w, index) && w.split('-').every((part) => !claimWord(part) && formsOfWord(part).some((f) => common.has(f)));

/**
 * checkClaims(source, rewrite, { posting, cv, id, common }) -> problems [{ id, kind, value }]: a participation qualifier
 * the source has and the rewrite dropped (qualifier-dropped), a claim phrase or inflation word the rewrite adds
 * (claim-added), and a word
 * of 4 or more letters the rewrite adds that the posting uses and the cv never does (posting-term-added): the prompt's
 * "only words that already appear in the resume bullets" rule, as code. posting and cv are optional; without them the
 * posting-word check is skipped. common (each repo's lib/common-words.mjs COMMON_WORDS, base forms) names the ordinary
 * English words the posting-word check lets through ("collaborating", "performance"), so mirroring the posting's plain
 * wording does not revert a bullet; a capitalised, technical or tool word is still refused.
 */
export function checkClaims(source, rewrite, { posting = '', cv = '', id = '', common = null } = {}) {
  const src = fold(source);
  const out = fold(rewrite);
  const problems = [];
  const lead = participationLead(src);
  if (lead && !participationLead(out)) problems.push({ id, kind: 'qualifier-dropped', value: lead.toLowerCase() });
  for (const [name, re] of [...CLAIM_PHRASES, ...INFLATION_WORDS]) if (re.test(out) && !re.test(src)) problems.push({ id, kind: 'claim-added', value: name });
  if (String(posting ?? '').trim()) {
    const own = wordForms(`${src}\n${fold(cv)}`);
    const post = wordForms(fold(posting));
    const seen = new Set();
    const tokens = [...String(out).matchAll(/\p{L}[\p{L}\p{N}+#-]*/gu)];
    for (const m of tokens) {
      const w = m[0];
      const forms = formsOfWord(w);
      if (w.length < 4 || seen.has(forms[0]) || forms.some((f) => own.has(f)) || !forms.some((f) => post.has(f))) continue;
      if (common && styleWord(w, String(out).slice(0, m.index).trim() === '' ? 0 : 1, common)) continue;
      seen.add(forms[0]);
      problems.push({ id, kind: 'posting-term-added', value: w });
    }
  }
  return problems;
}

const KIND_TEXT = Object.freeze({
  'number-added': 'adds the number',
  'number-dropped': 'drops the number',
  'number-changed': 'changes the number',
  'tool-added': 'adds the tool',
  'name-added': 'adds the name',
  'scope-added': 'adds the scope word',
  'outcome-added': 'adds the result verb',
  'qualifier-dropped': 'drops the participation word',
  'claim-added': 'adds the claim',
  'posting-term-added': 'adds the posting word, which the cv never uses:',
});

export const problemText = (p) => `locked-fact ${p.id}: ${p.kind} (${KIND_TEXT[p.kind] ?? p.kind} ${p.value})`;
