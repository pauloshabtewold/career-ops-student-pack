// Shared module. Source of truth: career-ops-student-pack lib/shared/triage-retries.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
// Unreadable triage answers, counted per posting url, so a posting that keeps breaking the model's answer is not paid
// for every day. A row with no readable verdict stays untriaged for the next run (a SKIP on a parse failure would drop a
// good posting); after UNREADABLE_LIMIT runs on different days it gets a held line instead of another paid call: the
// ANOMALY: reason sends it to Flagged for a person, and the ranker never picks a row whose notes carry ANOMALY.
// Each repo picks the store file.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const UNREADABLE_LIMIT = 3;

// { url: { count, last } }; a missing or unreadable file is an empty store, so a bad file never stops triage.
export function readRetries(file) {
  if (!existsSync(file)) return {};
  try {
    const doc = JSON.parse(readFileSync(file, 'utf8'));
    return doc && typeof doc === 'object' && !Array.isArray(doc) ? doc : {};
  } catch {
    return {};
  }
}

// An entry untouched for PRUNE_DAYS is dropped on write: its posting was triaged, held, expired or left the pipeline.
export const PRUNE_DAYS = 60;
const dayMs = (d) => Date.parse(`${d}T12:00:00Z`);
export function pruneRetries(store, today) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today ?? '')) return store;
  for (const [url, v] of Object.entries(store)) if (!(dayMs(today) - dayMs(v?.last ?? '') <= PRUNE_DAYS * 86400000)) delete store[url];
  return store;
}

// A strike needs evidence that the answer for this posting, not the call, was bad: a line the reply gave for its url that
// did not read (unreadable), or no line for it while the same reply read other postings (missing). A url that got two
// lines (a possible forgery from another posting's text) and a reply with no readable line at all count for nobody.
export function strikeUrls({ sent = [], read = [], unreadable = [], conflicts = [] }) {
  const readSet = new Set(read);
  const skip = new Set(conflicts);
  const named = new Set(unreadable);
  return sent.filter((u) => !readSet.has(u) && !skip.has(u) && (named.has(u) || readSet.size > 0));
}

// One store update for a finished call: clears the urls read, counts the strikes, prunes old entries and writes only on
// a change. today is the local day.
export function recordAnswers(file, { read = [], strikes = [], today }) {
  const store = readRetries(file);
  const before = JSON.stringify(store);
  pruneRetries(noteUnreadable(clearRetries(store, read), strikes, today), today);
  if (JSON.stringify(store) !== before) writeRetries(file, store);
}

export function writeRetries(file, store) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
}

// Counts one unreadable answer per url per day: a session rerun on the same day is not a second strike.
export function noteUnreadable(store, urls, today) {
  for (const url of urls) {
    const prev = store[url] ?? { count: 0, last: '' };
    if (prev.last === today) continue;
    store[url] = { count: prev.count + 1, last: today };
  }
  return store;
}

// A url that got a readable verdict starts again from zero.
export function clearRetries(store, urls) {
  for (const url of urls) delete store[url];
  return store;
}

// The url an unparsed answer line names ('REQS: <url> | ...' or 'TRIAGE: <verdict> | <url> | ...'), or ''.
export const namedUrl = (line) => /^\s*(?:REQS:\s*|TRIAGE:\s*\w+\s*\|\s*)(https?:\/\/[^\s|]+)/i.exec(String(line))?.[1] ?? '';

export const overLimit = (store, url, limit = UNREADABLE_LIMIT) => (store[url]?.count ?? 0) >= limit;

export const heldLine = (url, store) => `TRIAGE: PASS | ${url} | 0.0/5 | ANOMALY: the triage answer for this posting was unreadable on ${store[url]?.count ?? UNREADABLE_LIMIT} runs; held for a person instead of another paid call`;
