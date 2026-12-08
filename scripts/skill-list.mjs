#!/usr/bin/env node
// The skill, build and resume-addition list (lib/shared/skill-list.mjs), on request ("skill list" in AGENTS.student.md).
// The daily run makes the same list on its own every 50 submitted applications; both read the postings ranked into the queue (pipeline.md Pending and
// Processed rows with a triage of 3.5 or more and saved job text) since the last list, with applied ones counted double,
// and both need at least 15 such postings. No model call. The request also prints a 'missing in postings' section: the
// MISSING_TOP requirement texts daily triage found missing from the bullet bank most often (the missing= notes of Pending
// rows and of Processed rows, where applied rows go). It only reads: cv.md and the bank are never written.
// Usage: skill-list.mjs [--root R] [--data-dir D] [--today YYYY-MM-DD]
// Exit 0 (a list too small to make says why and still exits 0).
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMain, parseArgs, runCli } from '../lib/args.mjs';
import { readActionLog } from '../lib/action-log.mjs';
import { loadBank } from '../lib/bank-store.mjs';
import { createClock } from '../lib/clock.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { parsePipeline, sectionRows } from '../lib/pipeline-md.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { cvVocabulary } from '../lib/shared/bullet-bank.mjs';
import { factBullets } from '../lib/shared/fill-check.mjs';
import { buildSkillList, eligiblePostings, listDue, nextState, renderSkillList } from '../lib/shared/skill-list.mjs';
import { SUGGESTIONS, requirementPhrases } from '../lib/skill-gap.mjs';
import { urlKey } from '../lib/url-key.mjs';

export const STATE_FILE = 'skill-list.json';
const SEND_ACTIONS = new Set(['apply.submit', 'apply.easy_apply']);
// On the triage fit scale (the triage= note, 0-5), as before it: 3.5 or more is worth queueing.
export const QUEUE_MIN = 3.5;
export const MISSING_TOP = 10;

const readIf = (f) => (existsSync(f) ? readFileSync(f, 'utf8') : '');

export function readState(dataDir) {
  try {
    const s = JSON.parse(readIf(join(dataDir, STATE_FILE)) || '{}');
    return s && typeof s === 'object' && !Array.isArray(s) ? s : {};
  } catch {
    return {};
  }
}

const writeState = (dataDir, state) => writeFileSync(join(dataDir, STATE_FILE), `${JSON.stringify(state)}\n`);

// Postings ranked into the queue: { text, applied, date, key }; date is when the job text was saved and key the posting's
// URL key, so a list counts each posting once.
export function queuePostings(dataDir, appliedKeys = new Set()) {
  const doc = parsePipeline(readIf(join(dataDir, 'pipeline.md')) || '# Pipeline\n');
  const out = [];
  for (const { row } of [...sectionRows(doc, 'Pending'), ...sectionRows(doc, 'Processed')]) {
    const jd = row.notes.get('jd');
    if (!jd || !(Number(row.notes.get('triage')) >= QUEUE_MIN)) continue;
    const file = join(dataDir, 'jds', jd);
    if (!existsSync(file)) continue;
    const at = statSync(file).mtimeMs;
    const key = urlKey(row.url);
    out.push({ text: readFileSync(file, 'utf8'), applied: appliedKeys.has(key), date: new Date(at).toISOString().slice(0, 10), key });
  }
  return out;
}

/**
 * missingInPostings(dataDir) -> [{ text, count }]: the MISSING_TOP most frequent requirement texts in the missing= notes of
 * Pending and Processed rows, most frequent first (ties alphabetical). Texts compare case-blind; the first spelling is kept.
 */
export function missingInPostings(dataDir) {
  const doc = parsePipeline(readIf(join(dataDir, 'pipeline.md')) || '# Pipeline\n');
  const counts = new Map();
  for (const { row } of [...sectionRows(doc, 'Pending'), ...sectionRows(doc, 'Processed')]) {
    for (const text of String(row.notes.get('missing') ?? '').split(/\s+\/\s+/).map((t) => t.trim()).filter(Boolean)) {
      const key = text.toLowerCase();
      const c = counts.get(key) ?? { text, count: 0 };
      c.count++;
      counts.set(key, c);
    }
  }
  return [...counts.values()].sort((a, b) => b.count - a.count || a.text.localeCompare(b.text)).slice(0, MISSING_TOP);
}

export function missingLines(items) {
  if (!items.length) return [];
  return ['Missing in postings (requirements your bullet bank does not back, most frequent first):', ...items.map((m) => `  - ${m.text} (${m.count} posting${m.count === 1 ? '' : 's'})`)];
}

const listInput = (root, dataDir, postings) => {
  const cv = readIf(join(root, 'cv.md'));
  return {
    postings,
    resumeText: cv,
    // Facts only (cv, user, approved): an ai-reword alternate is AI wording, so it never shows a skill as the user's.
    bankText: factBullets(loadBank(dataDir)).map((b) => b.text).join('\n'),
    skillsText: cvVocabulary(cv).join(', '),
    phrasesOf: requirementPhrases,
    suggestionOf: (p) => SUGGESTIONS[p] ?? null,
  };
};

/**
 * skillList({ root, dataDir, today, trigger }) -> { made, lines, list, submitted }. trigger 'request' makes the list now
 * (if 15 postings exist); trigger 'auto' makes it only when 50 more applications were submitted since the last list.
 * A made list moves the state (data/skill-list.json) forward; a list too small to make leaves it unchanged.
 */
export async function skillList({ root, dataDir, today, trigger = 'request' }) {
  const actions = (await readActionLog(join(dataDir, 'action-log.tsv')).catch(() => [])).filter((r) => SEND_ACTIONS.has(r.action));
  // One application per target: a send logged twice (the browser's own row and a manual log) counts once.
  const submitted = new Set(actions.map((r) => urlKey(r.target) || `${r.ts}|${r.target}`)).size;
  const state = readState(dataDir);
  const due = listDue({ submitted, state });
  if (trigger === 'auto' && !due.due) return { made: false, lines: [], list: null, submitted };
  const applied = new Set(actions.map((r) => urlKey(r.target)).filter(Boolean));
  const queue = queuePostings(dataDir, applied);
  const postings = eligiblePostings(queue, state);
  const list = buildSkillList(listInput(root, dataDir, postings));
  // A due list still short of postings is retried each day; the digest says nothing until it can be made.
  if (trigger === 'auto' && !list.ok) return { made: false, lines: [], list, submitted };
  const lines = [...renderSkillList(list, { trigger: trigger === 'auto' ? `${submitted} submitted applications` : 'on request' }), ...missingLines(missingInPostings(dataDir))];
  // Every queue posting is recorded, not only the eligible ones: a state from before counted keys judged the rest by
  // date, and without their keys the next list would count them again.
  if (list.ok) writeState(dataDir, nextState({ submitted, date: today, counted: queue.map((p) => p.key), state }));
  return { made: list.ok, lines, list, submitted };
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const { flags } = parseArgs(argv, { flags: {} });
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const config = (await loadStudentConfig({ root: paths.root })) ?? {};
  const today = flags.today ?? createClock({ timezone: config.timezone }).today();
  const res = await skillList({ root: paths.root, dataDir: paths.dataDir, today, trigger: 'request' });
  for (const l of res.lines) (deps.say ?? console.log)(l);
  return 0;
}

if (isMain(import.meta.url)) await runCli(() => main());
