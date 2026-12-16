// Shared module. Source of truth: career-ops-student-pack lib/shared/settings-change.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// Settings change by plain request ("make my bullets more technical", "10 applications a day is too many"). Each repo
// passes its own catalog: the setting names, the config keys they write, their values, and for a safety limit its
// direction and code ceiling. The rules are the same in both repos: a safety limit can be lowered by request, but
// raising one is refused here, because a raise is a deliberate config edit the user makes by hand. The locked-facts
// check is never a setting. Pure: no file is read or written here; each repo's settings script owns the config write.

export const LOCKED_FACTS_REFUSAL = 'The locked-facts check is not a setting. Numbers, tools, employers, titles, dates and scope in your resume, letters and answers always trace to your own files; that cannot be turned off or loosened.';
const LOCKED = /\b(locked[- ]?facts?|fact[- ]?(check|gate)s?|(invent|make up|fabricate|embellish|inflate)\w*|(add|use)\s+numbers?\s+i\s+(never|didn'?t))\b/i;

/** isLockedFactsRequest(text) -> the request touches the locked-facts check (never a setting). */
export const isLockedFactsRequest = (text) => LOCKED.test(String(text ?? ''));

const DOWN_WORDS = /\b(too many|too much|too high|too often|fewer|less|lower|reduce|cut|decrease|slow down|plainer|simpler)\b/i;
const UP_WORDS = /\b(too few|too little|too low|more|raise|increase|higher|bump|faster)\b/i;
// "don't make it more technical", "do not lower": the request says what not to do, so nothing is guessed.
const NEGATION = /\b(don'?t|do not|never|no longer|stop|not)\b/i;
const TARGET = /\b(?:to|make it|set it to|only|at most|max(?:imum)?|cap(?:ped)? at|limit(?:ed)? to|down to|up to)\s+(\d+(?:\.\d+)?)/i;

/** catalogProblems(catalog) -> problems with a catalog (empty when every entry is well formed). */
export function catalogProblems(catalog) {
  const out = [];
  for (const e of catalog ?? []) {
    if (!e?.name || !Array.isArray(e.keys) || !e.keys.length) out.push(`${e?.name ?? '?'}: needs a name and keys`);
    if (!['int', 'number', 'enum', 'list', 'text'].includes(e?.type)) out.push(`${e?.name}: type must be int, number, enum, list or text`);
    if (e?.type === 'enum' && !(Array.isArray(e.values) && e.values.length > 1)) out.push(`${e?.name}: an enum needs 2 or more values`);
    if (e?.safety && !(e.safety.tighten === 'down' && typeof e.safety.ceiling === 'number')) out.push(`${e?.name}: safety needs tighten down and a numeric ceiling`);
  }
  return out;
}

/** findSetting(catalog, text) -> the entry named by text (its name or the longest alias found in it), or null. */
export function findSetting(catalog, text) {
  const t = String(text ?? '').toLowerCase();
  const exact = (catalog ?? []).find((e) => e.name === t.trim());
  if (exact) return exact;
  let best = null;
  for (const e of catalog ?? []) for (const a of e.aliases ?? []) if (t.includes(a.toLowerCase()) && (!best || a.length > best.len)) best = { e, len: a.length };
  return best?.e ?? null;
}

// A text setting takes the words as given (one line, at most TEXT_MAX characters); "none", "clear" or "-" empties it.
const TEXT_MAX = 120;
function coerce(entry, raw) {
  if (entry.type === 'text') {
    const t = String(raw ?? '').replace(/\s+/g, ' ').trim();
    if (t.length > TEXT_MAX) return { ok: false, why: `must be ${TEXT_MAX} characters or fewer` };
    return { ok: true, value: /^(none|clear|-)$/i.test(t) ? '' : t };
  }
  if (entry.type === 'enum') return entry.values.includes(raw) ? { ok: true, value: raw } : { ok: false, why: `must be one of ${entry.values.join(', ')}` };
  if (entry.type === 'list') return Array.isArray(raw) ? { ok: true, value: raw } : { ok: true, value: String(raw).split(',').map((x) => x.trim()).filter(Boolean) };
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return { ok: false, why: 'must be a number' };
  if (entry.type === 'int' && !Number.isInteger(n)) return { ok: false, why: 'must be a whole number' };
  if (typeof entry.min === 'number' && n < entry.min) return { ok: false, why: `must be ${entry.min} or more` };
  if (typeof entry.max === 'number' && n > entry.max) return { ok: false, why: `must be ${entry.max} or less` };
  return { ok: true, value: n };
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * planChange({ entry, current, value, file }) -> { action: set | unchanged | refused | invalid, value, message }.
 * A safety limit (entry.safety = { tighten: 'down', ceiling }) may only go down by request. A raise is refused, naming
 * the file the user can edit by hand, and a value above the code ceiling is refused even there, since the loader would
 * clamp it back. Every limit the catalogs carry is a maximum.
 */
export function planChange({ entry, current, value, file = 'the config file' }) {
  const c = coerce(entry, value);
  if (!c.ok) return { action: 'invalid', value, message: `${entry.name} ${c.why}` };
  const v = c.value;
  if (same(v, current)) return { action: 'unchanged', value: v, message: `${entry.name} is already ${JSON.stringify(v)}` };
  const s = entry.safety;
  if (s) {
    if (v > s.ceiling) return { action: 'refused', value: v, message: `${entry.name} cannot go above its safety ceiling ${s.ceiling}; that ceiling is in code, not in config` };
    const looser = typeof current === 'number' && v > current;
    if (looser) return { action: 'refused', value: v, message: `${entry.name} is a safety limit: lowering it works by request, but raising it from ${current} to ${v} is a deliberate config edit. If you mean it, edit ${entry.keys.join(' and ')} in ${file} yourself (at most ${s.ceiling}).` };
  }
  return { action: 'set', value: v, message: `${entry.name}: ${JSON.stringify(current)} -> ${JSON.stringify(v)}` };
}

/**
 * parseRequest(text, catalog, currentOf) -> { refusal } for a locked-facts request, { entry: null } when no setting
 * matches, else { entry, direction (down | up | null), value (the target, or null when the user must say it) }.
 * A number after "to", "make it", "only" or "at most" is the target; a lone number with no direction word is too. A
 * number said with "too many" is the current value, not a target, so the value stays null and the mode asks.
 * For an enum the direction walks the entry's ordered values (entry.values runs from "less" to "more"), and when the
 * text names several values the first one named wins ("turn the reviewer on, it's off" means on). A negated request
 * ("don't make my bullets more technical") finds the setting but leaves direction and value null, so the mode asks.
 */
export function parseRequest(text, catalog, currentOf = () => undefined) {
  const t = String(text ?? '');
  if (isLockedFactsRequest(t)) return { refusal: LOCKED_FACTS_REFUSAL };
  const entry = findSetting(catalog, t);
  if (!entry) return { entry: null, direction: null, value: null };
  if (NEGATION.test(t)) return { entry, direction: null, value: null, current: currentOf(entry) };
  const down = DOWN_WORDS.test(t);
  const up = !down && UP_WORDS.test(t);
  const direction = down ? 'down' : up ? 'up' : null;
  if (entry.type === 'enum') {
    const plain = t.replace(/\b(more|less)\s+\w+/gi, '');
    const at = (v) => plain.search(new RegExp(`\\b${v}\\b`, 'i'));
    const named = entry.values.filter((v) => at(v) !== -1).sort((a, b) => at(a) - at(b))[0];
    if (named) return { entry, direction, value: named };
    if (!direction) return { entry, direction, value: null };
    return { entry, direction, value: direction === 'up' ? entry.values.at(-1) : entry.values[0] };
  }
  const target = TARGET.exec(t)?.[1];
  if (target !== undefined) return { entry, direction, value: Number(target) };
  const nums = [...t.matchAll(/\b\d+(?:\.\d+)?\b/g)].map((m) => Number(m[0]));
  if (!direction && nums.length === 1) return { entry, direction, value: nums[0] };
  return { entry, direction, value: null, current: currentOf(entry) };
}
