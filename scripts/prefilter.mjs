#!/usr/bin/env node
// Free title-only filter for untriaged Pending rows; runs before any paid triage.
// Prints 'TRIAGE: FAIL | url | 0.0/5 | Title pre-filter: <reason> (<title>)' lines for apply-triage.mjs.
// Only unambiguous rules on row data live here (title, company, location, the row's extra cells); anything that needs
// the job text is left to lib/jd-rules.mjs inside daily-triage, which runs before the model call.
// Usage: prefilter.mjs [--root R] [--data-dir D] [--today YYYY-MM-DD]
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs, runCli, isMain } from '../lib/args.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { readCycle } from '../lib/cycle-file.mjs';
import { parsePipeline, sectionRows } from '../lib/pipeline-md.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { effectiveTitleRules, loadMerged } from '../lib/presets.mjs';
import { INTERN_TITLE, NEWGRAD_TITLE } from '../lib/title-patterns.mjs';
import { anyDealbreaker, locationMismatch } from '../lib/jd-rules.mjs';
import { LEAD_TITLE, LEVEL_II_TITLE, LEVEL_III_TITLE, MANAGER_TITLE, STAFF_TITLE, unrankedTitle } from '../lib/shared/job-filters.mjs';
import { TITLE_LEVEL_RULE } from '../lib/shared/false-drop.mjs';
import { appendDrops } from '../lib/job-prefs.mjs';
import { createClock } from '../lib/clock.mjs';

// The title's level words, split by how sure they are. An explicit top-level word (Senior, Sr., Principal, Director,
// Head of, Staff before an engineering title, VP, Chief) is clear: the row fails here with no model call. Every other
// level reading (Distinguished, a manager or lead title, a professor or general counsel, a level ladder, a PhD title) is
// unclear: the row stays for triage, which sends it to the model with the reading as a hint (titleLevel).
const ABOVE_ENTRY = [
  [/\b(senior|sr\.?|principal|director|head of)\b/i, 'above entry level', true],
  // Staff and manager are read in context by the shared seniority rule: Staff Accountant, Staff Nurse, Product Manager
  // Intern and Associate Product Manager are entry roles the presets search for.
  [STAFF_TITLE, 'above entry level', true],
  // These follow "Associate" in senior titles that the early-career pattern would otherwise accept. Anchored to the start so
  // "Legal Intern, Office of the General Counsel" stays an internship; a reason of their own lets the parity harness tell
  // this pack-only rule apart from the shared one above.
  [/^\W*(?:(?:associate|assistant|deputy|executive)\s+)?(vice president|vp|chief)\b/i, 'senior title', true],
  [/\bdistinguished\b/i, 'distinguished title', false],
  [MANAGER_TITLE, 'manager title', false],
  [/^\W*(?:(?:associate|assistant|deputy|executive)\s+)?(professor|general counsel)\b/i, 'senior title', false],
  // A bare "lead" (Lead Generation Intern) is not a lead role.
  [LEAD_TITLE, 'lead role', false],
  // The shared level rule: a teacher's grade or a bare numeral (Staff Nurse III) is not a level.
  [LEVEL_III_TITLE, 'level III+', false],
];
// "Intern II" or "Co-op II" is a second work term, still entry level.
const STUDENT_TERM = /\b(intern(ship)?|co-?op|extern(ship)?|apprentice(ship)?)\b/i;
const PHD = /\bph\.?d\b/i;
const MS_OK = /\b(ms|m\.s\.|master'?s?)\b/i;
const LADDER = /\b(i|1)\s*(\/|-|or|to)\s*(ii|2)\b/i;
const TERM_RE = /(?<![A-Za-z0-9])(fall|autumn|winter|spring|summer)\s*(20\d\d)(?![A-Za-z0-9])/gi;
const YEAR_RE = /(?<![A-Za-z0-9])(20\d\d)(?![A-Za-z0-9])/g;

// Job ids catch the same posting under different URL spellings (board, embed, redirect).
export function jobIds(text) {
  const ids = [];
  const s = String(text);
  for (const m of s.matchAll(/amazon\.jobs\/(?:[a-z]{2}\/)?jobs\/(\d{6,})/gi)) ids.push(`amazon:${m[1]}`);
  for (const m of s.matchAll(/(?:gh_jid=|greenhouse\.io\/[\w-]+\/jobs\/|[?&]token=)(\d{6,})/gi)) ids.push(`gh:${m[1]}`);
  for (const m of s.matchAll(/(?:lever\.co|ashbyhq\.com)\/[\w.-]+\/([0-9a-f]{8}-[0-9a-f-]{27})/gi)) ids.push(`uuid:${m[1].toLowerCase()}`);
  for (const m of s.matchAll(/\/\/([\w-]+)\.wd\d+\.myworkdayjobs\.com\/[^\s|]*?_([A-Za-z]*-?\d+)(?:-\d{1,2})?(?=[/?#\s|]|$)/g)) ids.push(`wd:${m[1].toLowerCase()}:${m[2].toLowerCase()}`);
  return ids;
}

// The level a title reads above entry, as { reason, clear }, or null. A ladder (I/II) is still open to entry level, and
// level II with new-grad or student-term wording is entry level too. Triage (daily-triage freeRuleSplit) sends an
// unclear reading to the model as the hint 'title level'. Mirror: personal local/v2/scripts/prefilter.mjs titleLevel.
export function titleLevel(title) {
  const t = String(title ?? '');
  const ladder = LADDER.test(t);
  // The shared unrankedTitle blanks level words that name an office, a group or a client population (Principal
  // Investing, Office of the Director, Senior Living, a Chief of Staff Intern) and, in a student title, the student's
  // school year (Senior Nursing Student Extern, rising senior), a fundraising program or a team name.
  const ranked = unrankedTitle(t);
  for (const [re, reason, clear] of ABOVE_ENTRY) if (re.test(ranked) && !(reason === 'level III+' && ladder)) return { reason, clear };
  if (!ladder && LEVEL_II_TITLE.test(t) && !NEWGRAD_TITLE.test(t) && !STUDENT_TERM.test(t)) return { reason: 'level II without new-grad wording', clear: false };
  if (PHD.test(t) && !MS_OK.test(t)) return { reason: 'PhD role', clear: false };
  return null;
}

// Rows from a curated early-career list (github-lists: every source is an internship, co-op or new-grad list) need no
// early-career wording in the title.
const LIST_SRC = /^github(?::|-lists?$)/i;

// The unclear hint for a title the preset's early_career pattern does not match, or null: { rule, reason, clear: false }.
// daily-triage freeRuleSplit sends it to the model with the posting; it never drops the row.
export function earlyCareerHint(row, pattern) {
  if (!pattern || !row?.title || LIST_SRC.test(row.notes?.get?.('src') ?? '')) return null;
  return new RegExp(pattern, 'i').test(row.title) ? null : { rule: 'title level', reason: 'no early-career wording in the title', clear: false };
}

function namesOnlyOutOfCycleTerm(title, cycle) {
  const found = [...title.matchAll(TERM_RE)].map((m) => `${m[1].toLowerCase() === 'autumn' ? 'fall' : m[1].toLowerCase()} ${m[2]}`);
  if (!found.length || !cycle?.terms?.length) return false;
  const want = new Set(cycle.terms.map((t) => `${String(t.name).toLowerCase()} ${t.year}`));
  return !found.some((t) => want.has(t));
}

// A title that names engineering work: with one of these role words, a preset exclude word ("Software Engineer,
// Recruiting Platform", "Salesforce Developer") is a hint for the model, never a drop. "software" alone is not one:
// "Software Sales Intern" and "Account Executive, Software" name the employer's field, not the work.
export const ENGINEERING_TITLE = /\b(engineer(s|ing)?|developer|swe|sde|programmer)\b/i;
// A preset exclude pattern matches at the start of a word, so a stem keeps working ("pharmac": Pharmacy, recruit:
// Recruiter) while a word inside another word never matches ("hr" in "Chrome"). A start-of-word hit inside a longer
// name ("sales" in Salesforce) next to an engineering word is only a hint (excludeHint).
export function excludeMatch(patterns, title) {
  for (const p of patterns ?? []) {
    const m = new RegExp(`(?<![A-Za-z0-9])(?:${p})`, 'i').exec(String(title ?? ''));
    if (m) return m[0];
  }
  return null;
}

// Every exclude hit in the title, one per pattern that matches (same word-start rule as excludeMatch).
function excludeHits(patterns, title) {
  return (patterns ?? []).map((p) => new RegExp(`(?<![A-Za-z0-9])(?:${p})`, 'i').exec(String(title ?? ''))?.[0]).filter(Boolean);
}

// Whether a field exclude drops the title: some exclude pattern matches, and either the title names no engineering word
// or a matched exclude phrase itself contains one (a preset's "sales engineer" drops "Sales Engineer").
export function fieldExcludeDrops(patterns, title) {
  const hits = excludeHits(patterns, title);
  return hits.length > 0 && (hits.some((h) => ENGINEERING_TITLE.test(h)) || !ENGINEERING_TITLE.test(String(title ?? '')));
}

// The unclear hint for a title that names a preset exclude word next to an engineering word, or null:
// { rule, reason, clear: false }. daily-triage freeRuleSplit sends it to the model with the posting. A title the field
// exclude drops (fieldExcludeDrops) gets no hint.
export function excludeHint(row, patterns) {
  const hit = excludeMatch(patterns, row?.title);
  return hit && ENGINEERING_TITLE.test(row.title) && !fieldExcludeDrops(patterns, row.title) ? { rule: 'title exclude', reason: `title names "${hit}" (an excluded word) next to an engineering word`, clear: false } : null;
}

// A full-time new-grad title is only for a student who has a new-grad track; one that names a year names the
// graduating class, which must be a year in the cycle.
function newGradMismatch(title, config, cycle) {
  if (cycle?.phase !== 'student' || !NEWGRAD_TITLE.test(title) || INTERN_TITLE.test(title)) return null;
  if (config?.tracks?.length && !config.tracks.some((t) => t.kind === 'newgrad')) return 'new-grad role and no new-grad track';
  const years = [...title.matchAll(YEAR_RE)].map((m) => Number(m[1]));
  if (years.length && !years.some((y) => (cycle.newgrad_years ?? []).includes(y))) return 'graduation year not in cycle';
  return null;
}

// drops, when given, collects the title drops ({ row, rule: TITLE_LEVEL_RULE, reason }: a clear level word or an excluded
// title word), which main logs to filter-drops.tsv so the weekly false-drop sample can re-judge them.
export function prefilter({ pipelineText, applicationsText = '', preset: merged, config, cycle, drops = null }) {
  const doc = parsePipeline(pipelineText);
  const appliedIds = new Map();
  for (const line of applicationsText.split('\n')) {
    const num = /^\|\s*(\d+)\s*\|/.exec(line)?.[1];
    if (num && /\|\s*(Applied|Responded|Assessment|Interview|Offer|Hired|Rejected)\s*\|/.test(line)) for (const id of jobIds(line)) appliedIds.set(id, `#${num}`);
  }
  // A posting already in Processed (applied, skipped by the student, or done) is a duplicate under any URL spelling.
  for (const { row } of sectionRows(doc, 'Processed')) for (const id of jobIds(row.url)) if (!appliedIds.has(id)) appliedIds.set(id, 'Processed');
  const pending = sectionRows(doc, 'Pending');
  const rules = effectiveTitleRules(merged, config);
  const keeper = new Map();
  for (const { row } of pending) for (const id of jobIds(row.url)) if (!keeper.has(id)) keeper.set(id, row.url);

  const lines = [];
  for (const { row } of pending) {
    const { url, title } = row;
    if (!title) continue;
    const dupOfApplied = jobIds(url).map((id) => appliedIds.get(id)).find(Boolean);
    const dupOfRow = jobIds(url).map((id) => keeper.get(id)).find((k) => k && k !== url);
    // Already-applied and duplicate rows are dropped even after triage: a triaged duplicate would otherwise be ranked.
    if (row.notes.has('triage') && !dupOfApplied && !dupOfRow) continue;
    let reason = null;
    if (dupOfApplied) reason = `already applied (${dupOfApplied}) under another URL`;
    else if (dupOfRow) reason = `duplicate of ${dupOfRow} (same job id)`;
    const level = titleLevel(title);
    if (!reason && level?.clear) {
      reason = level.reason;
      drops?.push({ row, rule: TITLE_LEVEL_RULE, reason });
    }
    if (!reason) reason = newGradMismatch(title, config, cycle);
    // effectiveTitleRules leaves out the clearance and citizenship excludes for a student who is a US citizen. An exclude
    // word next to an engineering word stays for triage as a hint (excludeHint).
    // Eligibility excludes (exclude_unless_citizen: clearance, citizenship) always drop; a field exclude does not when
    // the title also names engineering work, unless the exclude phrase itself names it (fieldExcludeDrops).
    const field = merged?.title_rules?.exclude ?? [];
    const eligibility = rules.exclude.filter((p) => !field.includes(p));
    if (!reason && (excludeMatch(eligibility, title) || fieldExcludeDrops(field, title))) {
      reason = 'excluded title';
      drops?.push({ row, rule: TITLE_LEVEL_RULE, reason });
    }
    if (!reason && anyDealbreaker(config?.dealbreakers, `${title} ${row.company} ${row.location} ${(row.extra ?? []).join(' ')}`)) reason = 'dealbreaker';
    // Row data only: a remote-only student with an on-site posting is a job-text matter and stays with triage.
    if (!reason && locationMismatch(row.location, '', config?.locations ?? []) === 'location') reason = 'location not in your list';
    // A title with no early-career wording (a plain "Software Engineer") is not dropped here: triage sends it to the model
    // with the hint earlyCareerHint gives, since startups and new-grad lists post new-grad roles under plain titles.
    if (!reason && namesOnlyOutOfCycleTerm(title, cycle)) reason = 'term not in cycle';
    if (reason) lines.push(`TRIAGE: FAIL | ${url} | 0.0/5 | Title pre-filter: ${reason} (${title.replace(/[|;]/g, ',').replace(/\(/g, '[').replace(/\)/g, ']').slice(0, 80)})`);
  }
  return lines;
}

// The prefilter reason for each of rows ({ title, url, company, location }), null for a row it keeps, with the
// duplicate and already-applied checks left out (they are about the queue, not the row). Reads config/student.yml under
// root, the merged presets and <dataDir>/student-cycle.json, as main() does. The github-lists plugin runs this in a child
// process on a list's first read, so its first-run cap counts only rows that can reach Pending. A row with a pipe or a
// line break in a cell is read with them replaced, as fresh-scan's titleSplit does.
export async function firstReadReasons(rows, { root, dataDir } = {}) {
  const paths = resolvePaths({ root, dataDir });
  const config = await loadStudentConfig({ root: paths.root });
  if (!config) return rows.map(() => null);
  const cell = (s) => String(s ?? '').replace(/[|\r\n]+/g, ' ').trim();
  const text = ['# Pipeline', '', '## Pending', ...rows.map((r, i) => `- [ ] ${cell(r.url) || 'https://row.invalid/'}#row-${i} | ${cell(r.company)} | ${cell(r.title)} | ${cell(r.location) || 'unknown'}`), ''].join('\n');
  const cycleFile = join(paths.dataDir, 'student-cycle.json');
  const lines = prefilter({ pipelineText: text, preset: config.presets?.length ? loadMerged(config.presets) : null, config, cycle: existsSync(cycleFile) ? readCycle(cycleFile) : null });
  const reasons = rows.map(() => null);
  for (const line of lines) {
    const m = /^TRIAGE: FAIL \| (\S+) \| 0\.0\/5 \| Title pre-filter: (.+) \(/.exec(line);
    const at = m && /#row-(\d+)$/.exec(m[1]);
    if (at && !/^(duplicate of|already applied)/.test(m[2])) reasons[Number(at[1])] = m[2];
  }
  return reasons;
}

async function main() {
  const { flags } = parseArgs(process.argv.slice(2), { flags: {} });
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const config = await loadStudentConfig({ root: paths.root });
  if (!config) throw new Error('config/student.yml is missing: start the personalization interview first');
  const read = (name) => (existsSync(join(paths.dataDir, name)) ? readFileSync(join(paths.dataDir, name), 'utf8') : '');
  const drops = [];
  const lines = prefilter({
    pipelineText: read('pipeline.md'),
    applicationsText: read('applications.md'),
    preset: loadMerged(config.presets),
    config,
    cycle: readCycle(join(paths.dataDir, 'student-cycle.json')),
    drops,
  });
  if (drops.length) await appendDrops(paths.dataDir, flags.today ?? createClock({ timezone: config.timezone }).today(), drops);
  if (lines.length) console.log(lines.join('\n'));
  return 0;
}

if (isMain(import.meta.url)) await runCli(main);
