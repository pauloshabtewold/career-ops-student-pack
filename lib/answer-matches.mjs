// Reworded questions waiting for the student's one-time confirmation, in data/answer-matches.json. fill-plan adds the
// matches the writing call proposed (a new form question that asks the same thing as a saved answer); the student
// confirms or rejects each once with profile-answers.mjs, and a confirmed match becomes a learned field map (T3). EEO and
// sensitive questions never reach this file. The store rules are lib/shared/form-answers.mjs proposeMatches/takeMatch.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { proposeMatches, takeMatch } from './shared/form-answers.mjs';
import { writeAtomic } from './tsv.mjs';

export const MATCHES_FILE = 'answer-matches.json';

export function readMatches(dataDir) {
  const file = join(dataDir, MATCHES_FILE);
  if (!existsSync(file)) return { pending: {}, rejected: [] };
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return { pending: {}, rejected: [] };
  }
}

const save = (dataDir, store) => writeAtomic(join(dataDir, MATCHES_FILE), `${JSON.stringify(store, null, 2)}\n`);

// Adds proposed matches; returns the new ids (already pending or rejected ones are skipped).
export function addMatches(dataDir, entries) {
  const { store, added } = proposeMatches(readMatches(dataDir), entries);
  if (added.length) save(dataDir, store);
  return added;
}

// Takes one pending match off the list (remembering a rejection); returns its entry or null.
export function resolveMatch(dataDir, id, { reject = false } = {}) {
  const { store, entry } = takeMatch(readMatches(dataDir), id, { reject });
  if (entry) save(dataDir, store);
  return entry;
}
