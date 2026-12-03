// Shared module. Source of truth: career-ops-student-pack lib/shared/bank-suggest.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// Sorting AI bullet suggestions after the user adds a bullet. A suggestion that only rewords facts already in the bank
// (same numbers, tools, names and scope words as its entry's bullets) goes in active, because rewording needs no OK. A
// suggestion that adds any fact, names an entry the bank does not have, or quotes a basis the bank does not hold stays
// pending until the user approves it. The locked-facts check decides, so the rule is the same one tailoring uses.
import { createHash } from 'node:crypto';

// ---- Copied verbatim from bullet-bank.mjs (exports dropped, only the helpers this file uses): shared modules import
// only node: builtins, so each file carries what it needs. Change them in bullet-bank.mjs first, then copy them here
// unchanged; tests/shared/copied-blocks.test.mjs compares every copied declaration with its source.
const sha256 = (text) => createHash('sha256').update(String(text)).digest('hex');

const normalizeText = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

const bulletId = (section, entry, text) => `b${sha256(`${section}|${entry}|${normalizeText(text)}`).slice(0, 10)}`;

const activeBullets = (bank) => (bank?.bullets ?? []).filter((b) => b.status === 'active');
// ---- End of the copied block.

// ---- Copied verbatim from locked-facts.mjs (exports dropped), for the same reason. Change it there first.
const SCOPE_WORDS = Object.freeze([
  'led', 'lead', 'owned', 'managed', 'directed', 'headed', 'spearheaded', 'founded', 'architected', 'supervised',
  'oversaw', 'mentored', 'drove', 'sole', 'solely', 'single-handedly', 'entire',
]);

const NUMBER_WORDS = Object.freeze({
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
  thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
});

const QUANTITY_WORDS = Object.freeze({
  hundred: 'hundred', hundreds: 'hundred', thousand: 'thousand', thousands: 'thousand', million: 'million',
  millions: 'million', billion: 'billion', billions: 'billion', dozen: 'dozen', dozens: 'dozen',
  double: '2x', doubled: '2x', doubling: '2x', twice: '2x', triple: '3x', tripled: '3x', tripling: '3x', thrice: '3x',
  half: '1/2', halved: '1/2', halving: '1/2', quarter: '1/4',
  first: '1st', second: '2nd', third: '3rd', fourth: '4th', fifth: '5th', sixth: '6th', seventh: '7th', eighth: '8th',
  ninth: '9th', tenth: '10th',
});

const SCOPE_QUALIFIER = /(?:\b(?:helped|helping|helps|assisted|assisting|assists|supported|supporting)\s+(?:to\s+|in\s+|with\s+)?)$/i;

const NUMBER = /(?<![A-Za-z0-9.])\$?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(?:\s?(%)|([xXkKmM])(?![A-Za-z]))?/g;

const HYPHEN = '\\p{Pd}\\u00AD';

const NUMBER_WORD = new RegExp(`(?<!\\p{L})(${Object.keys(NUMBER_WORDS).join('|')})(?!\\p{L})`, 'giu');

const QUANTITY_WORD = new RegExp(`(?<!\\p{L})(${Object.keys(QUANTITY_WORDS).join('|')})(?!\\p{L})`, 'giu');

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

const fold = (text) => String(text ?? '').normalize('NFKC');

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const mentions = (text, term) =>
  new RegExp(`(?<![A-Za-z0-9/&+#])(?<![A-Za-z0-9]\\.)${escapeRe(term)}(?![A-Za-z0-9/&+#])(?!\\.[A-Za-z0-9])`, 'i').test(text);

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

const tokens = (text) => String(text).split(/\s+/).map((t) => t.replace(/^[("'[]+|[)"'\],;:!?]+$|\.$/g, '')).filter(Boolean);

const techShaped = (t) => !NUMBER_TOKEN.test(t) && (/\d/.test(t) || /^.+[A-Z]/.test(t) || /.[+#./]./.test(t) || /[+#]$/.test(t));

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

function scopeWords(text) {
  return SCOPE_WORDS.filter((w) => [...String(text).matchAll(new RegExp(`(?<![\\p{L}${HYPHEN}])${escapeRe(w)}(?![\\p{L}${HYPHEN}])`, 'giu'))].some((m) => !SCOPE_QUALIFIER.test(String(text).slice(0, m.index))));
}

function extractFacts(text, { vocabulary = [] } = {}) {
  const t = fold(text);
  return {
    numbers: numbers(t),
    tools: [...new Set([...vocabulary.filter((v) => mentions(t, v)), ...tokens(t).filter(techShaped)])],
    names: capitalized(t),
    scope: scopeWords(t),
  };
}

function minus(a, b) {
  const left = [...b];
  return a.filter((x) => {
    const i = left.indexOf(x);
    if (i === -1) return true;
    left.splice(i, 1);
    return false;
  });
}

function checkBullet(source, rewrite, { vocabulary = [], id = '' } = {}) {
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
  return { id, ok: problems.length === 0, problems };
}
// ---- End of the copied block.

// What a suggestion is: reword (only facts its entry already has) or new-fact (needs the user's OK).
export const REWORD = 'reword';
export const NEW_FACT = 'new-fact';

const sectionOf = (bank, entry) => (bank?.bullets ?? []).find((b) => b.entry === entry)?.section;

/**
 * classifySuggestion(bank, suggestion, { vocabulary }) -> { kind, problems }: REWORD when the entry exists and the
 * suggestion adds nothing the entry's active bullets lack; NEW_FACT otherwise, with the locked-fact problems (or the
 * reason) that made it one.
 */
export function classifySuggestion(bank, suggestion, { vocabulary = [] } = {}) {
  const entry = String(suggestion?.entry ?? '');
  const own = activeBullets(bank).filter((b) => b.entry === entry);
  if (!own.length) return { kind: NEW_FACT, problems: [{ kind: 'entry-unknown', value: entry }] };
  const basis = normalizeText(suggestion?.basis);
  if (basis && !own.some((b) => normalizeText(b.text).includes(basis) || basis.includes(normalizeText(b.text)))) {
    return { kind: NEW_FACT, problems: [{ kind: 'basis-not-banked', value: basis }] };
  }
  const source = own.map((b) => b.text).join(' ');
  const check = checkBullet(source, String(suggestion?.text ?? ''), { vocabulary });
  // A reword may leave out a number the entry's other bullets carry; only facts the suggestion adds need an OK.
  const added = check.problems.filter((p) => p.kind !== 'number-dropped');
  return added.length ? { kind: NEW_FACT, problems: added } : { kind: REWORD, problems: [] };
}

/**
 * storeSuggestions(bank, suggestions, { today, vocabulary }) -> { bank, active, pending }: rewording suggestions are
 * stored active as ai-approved with auto: reword (the tailoring may use them at once); new-fact suggestions are stored
 * pending as ai-suggested, exactly as bullet-bank addSuggestions does. A suggestion already in the bank is skipped.
 */
export function storeSuggestions(bank, suggestions, { today, vocabulary = [] } = {}) {
  const bullets = [...(bank?.bullets ?? [])];
  const active = [];
  const pending = [];
  for (const s of suggestions ?? []) {
    const text = normalizeText(s?.text);
    if (!text) continue;
    const entry = String(s.entry ?? '');
    const section = s.section ?? sectionOf(bank, entry) ?? '';
    const id = bulletId(section, entry, text);
    if (bullets.some((b) => b.id === id)) continue;
    const { kind } = classifySuggestion(bank, { ...s, text }, { vocabulary });
    const basis = s.basis ? { basis: String(s.basis) } : {};
    if (kind === REWORD) {
      bullets.push({ id, section, entry, text, source: { kind: 'ai-approved', date: today, auto: REWORD, ...basis }, status: 'active' });
      active.push(id);
    } else {
      bullets.push({ id, section, entry, text, source: { kind: 'ai-suggested', date: today, ...basis }, status: 'pending' });
      pending.push(id);
    }
  }
  return { bank: { ...bank, bullets }, active, pending };
}

/** focusLine(entry) -> the prompt line that points the suggest call at the entry the user just added to. */
export const focusLine = (entry) => `The user just added a bullet under "${entry}". Suggest first for that entry: other bullets that reword or split what its bullets already say.`;
