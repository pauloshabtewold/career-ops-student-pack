#!/usr/bin/env node
// Weekly second look at judgment-based FAILs: a stronger pass re-checks recent Skipped rows whose reason was a
// judgment call (graduation window, term, experience, level, start date, clearance, contract, pay, location).
// pick [--n 20]      JSON of the newest unaudited judgment FAIL rows
// apply <results>    consumes 'AUDIT: KEEP|WRONG | url | X.X/5 | reason' lines only (any other non-blank line refuses the
//                    file, exit 2); WRONG rows return to Pending
// recheck [--n 100]  every other free-rule FAIL (closed, years, degree, never word, work mode, seniority, language, agency,
//                    citizenship, sponsorship, scam): reruns today's clear free rules on the row's saved job text, no
//                    model call. A row no clear rule fails returns to Pending with no verdict, so daily-triage triages it
//                    again on a fresh fetch (an unclear hit goes to the model as a hint); a row a clear rule still fails
//                    stays in Skipped, audited. A FAIL whose rule can never be clear is reopened, saved text or not. Title pre-filter
//                    drops (other than duplicates and already applied) get the prefilter's own row rule again.
//                    --weekly runs it only when 7 days have passed since the last weekly run (data/.fail-recheck):
//                    daily.mjs runs it that way on every daily run, and session-start for a manual-automation student
// Mirror: personal local/v2/scripts/fail-audit.mjs.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { UsageError, parseArgs, runCli, isMain } from '../lib/args.mjs';
import { createClock } from '../lib/clock.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { LockTimeoutError, withLock } from '../lib/dir-lock.mjs';
import { appendLines, ensureSections, formatRow, getSection, parsePipeline, parseRow, rowNoteEntries, serializePipeline } from '../lib/pipeline-md.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { load as loadJd } from '../lib/jd-store.mjs';
import { WEAK_ONLY_REASON, riskReason, riskRules, riskSplit } from '../lib/posting-risk.mjs';
import { appendTsv } from '../lib/tsv.mjs';
import { writeAtomic } from '../lib/tsv.mjs';
import { prefsFromConfig } from '../lib/job-prefs.mjs';
import { ruleHits } from '../lib/shared/job-filters.mjs';
import { loadMerged } from '../lib/presets.mjs';
import { ruleFailReason, rowHistory } from './daily-triage.mjs';
import { passNotes, splitMissing } from './apply-triage.mjs';
import { firstReadReasons } from './prefilter.mjs';

export const DEFAULT_JUDGMENT_KEYWORDS = ['grad', 'graduation', 'term', 'experience', 'level', 'start', 'clearance', 'contract', 'pay', 'location'];
const AUDIT_HEADER = ['date', 'url', 'verdict', 'score', 'reason'];
const AUDIT_RE = /^AUDIT:\s*(KEEP|WRONG)\s*\|\s*(\S+)\s*\|\s*([\d.]+)(?:\/5)?\s*\|\s*(.*)$/;

// 'word' anchors each keyword at a word start; 'substring' matches it anywhere in the reason.
export function judgmentPattern(keywords, match = 'word') {
  const anchor = match === 'substring' ? '' : '\\b';
  return new RegExp(`${anchor}(${keywords.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'i');
}

// Whether a Skipped row's reason is a judgment call worth a second look. Shared with tools/parity-compare.mjs so the
// parity explanation applies exactly what pickRows applies. Mechanical title filters are not judgment calls, so this
// always rejects them; no config key re-enables them. excludeReasons only narrow the set. A reason that named only weak
// scam rules (lib/posting-risk.mjs WEAK_ONLY_REASON) is re-checked too: those rules no longer fail a posting alone. Any
// other scam FAIL stays out, even where a keyword matches inside a rule name ('pay' in scam-payment): the scam rules are
// deterministic and not a judgment call.
// Duplicate and already-applied FAILs are mechanical too: a second look would put the same job in the queue twice.
// Keywords match the reason's words only, never a URL inside it ("duplicate of ...?gh_src=paylink", startco.com).
const MECHANICAL = /^(Title pre-filter|(rule\s+)?duplicate\b|(rule\s+)?already applied\b|rule applied\b)/i;
const withoutUrls = (reason) => String(reason).replace(/\bhttps?:\/\/\S+/gi, ' ');
export function reasonPredicate({ keywords = DEFAULT_JUDGMENT_KEYWORDS, keywordMatch = 'word', excludeReasons = [] } = {}) {
  const re = judgmentPattern(keywords, keywordMatch);
  const excluded = excludeReasons.map((p) => new RegExp(p, 'i'));
  return (reason) => Boolean(reason) && !MECHANICAL.test(reason) && (WEAK_ONLY_REASON.test(reason) || (!/^rule scam:/i.test(reason) && re.test(withoutUrls(reason)))) && !excluded.some((x) => x.test(reason));
}

// The pick options for a loaded config; tools/parity.mjs hands the same object to compareFailAudit.
// Strict true so a stray truthy value never narrows the pick; an empty judgment_keywords list falls back to the defaults.
export function auditOptions(config) {
  return {
    keywords: config?.judgment_keywords?.length ? config.judgment_keywords : DEFAULT_JUDGMENT_KEYWORDS,
    keywordMatch: config?.audit?.keyword_match ?? 'word',
    excludeReasons: config?.audit?.exclude_reasons ?? [],
    requireTriage: config?.audit?.require_triage === true,
    // Default first: the career-ops baseline judges the first reason=, so the shared predicate sees the same text on both sides.
    duplicateReason: config?.audit?.duplicate_reason ?? 'first',
  };
}

// A row the judgment audit has looked at. recheck marks the rows it reads with audited= too, and with rules=<version>
// (ruleVersion below): a row recheck sent back to Pending that triage then failed on a judgment reason has not had the
// second look yet, so a rules= note means the audited= is recheck's, not the audit's. applyAudit drops rules= when the
// audit reads the row.
const isAudited = (row) => row.notes.has('audited') && !row.notes.has('rules');

// requireTriage lives here and not in reasonPredicate: it reads the triage note, which the parity compare's
// output rows do not carry, so the compare cannot model it. Pick output keeps its {url, company, title, reason} shape.
// duplicateReason lives here too: it chooses which of several reason= notes on one row is judged, before the predicate runs.
export function pickRows(doc, { n = 20, requireTriage = false, duplicateReason = 'first', ...options }) {
  const sec = getSection(doc, 'Skipped');
  const isJudgment = reasonPredicate(options);
  const rows = [];
  (sec?.lines ?? []).forEach((line) => {
    const row = parseRow(line);
    if (!row || isAudited(row)) return;
    // last: the Map already holds the last duplicate. first: the Map cannot give it, so read the ordered pairs.
    const reason = (duplicateReason === 'last' ? row.notes.get('reason') : rowNoteEntries(line).find(([k]) => k === 'reason')?.[1]) ?? '';
    if (!isJudgment(reason)) return;
    const triage = Number(row.notes.get('triage'));
    if (requireTriage && !(Number.isFinite(triage) && triage > 0)) return;
    const date = row.notes.get('triaged') ?? row.notes.get('imported') ?? '';
    rows.push({ date, url: row.url, company: row.company, title: row.title, reason });
  });
  // Newest first by the triaged= (else imported=) date. Ties break on url so repeated picks are stable.
  return rows.sort((a, b) => b.date.localeCompare(a.date) || a.url.localeCompare(b.url)).slice(0, n).map(({ date, ...r }) => r);
}

// KEEP marks the row audited=<today>; WRONG moves it back to Pending with the audit score as its triage note and the
// notes apply-triage gives a PASS (deadline=, missing=, check= from the reason, for rank-queue), unless
// stillFails(row, reason) names a fixed rule the row still fails: then it stays in Skipped as a KEEP with that reason.
export function applyAudit(doc, verdicts, today, { stillFails = () => null } = {}) {
  ensureSections(doc);
  const sec = getSection(doc, 'Skipped');
  const back = [];
  const auditRows = [];
  sec.lines = sec.lines.flatMap((line) => {
    const row = parseRow(line);
    let v = row && verdicts.get(row.url);
    if (!v) return [line];
    const rule = v.verdict === 'WRONG' ? stillFails(row, row.notes.get('reason') ?? '') : null;
    if (rule) v = { verdict: 'KEEP', score: '0.0', reason: rule.replace(/[|;\n]/g, ',') };
    auditRows.push({ date: today, url: row.url, verdict: v.verdict, score: v.score, reason: v.reason });
    row.notes.set('audited', today);
    row.notes.delete('rules');
    if (v.verdict === 'KEEP') return [formatRow(row)];
    row.checkbox = ' ';
    for (const k of ['reason', 'triage']) row.notes.delete(k);
    passNotes(row, { score: v.score, ...splitMissing(v.reason) });
    back.push(formatRow(row));
    return [];
  });
  appendLines(doc, 'Pending', back);
  return { auditRows, returned: back.length };
}

// The clear rules a WRONG row must still pass before it returns, with today's config, as the personal judge reruns them:
// daily-triage's ruleFailReason and then the clear scam rules (riskSplit, with the row's repost history) on the row's
// saved job text (data/jds). An unclear hit never keeps a WRONG row: the second look is the model's or a person's read
// of exactly what that hit only suspects. Triage runs the scam rules only on a posting no other rule failed, so a row
// another rule dropped was never checked for them. A row a cell rule dropped before any fetch (work mode, seniority,
// agency name) has no saved text and needs none: its rule is rerun on the cells, so a fixed rule lets it return. A row
// another rule that can be clear failed ('rule <name>') with no saved text cannot be re-checked, so it stays in Skipped:
// a second look never overrides a clear rule unseen. One whose rule can never be clear (UNCLEAR_REASON) returns.
export function fixedRuleCheck(config, dataDir, today = null) {
  const free = freeRuleCheck(config, dataDir, today);
  return (row, reason) => {
    if (!loadJd(dataDir, row.url).trim() && !CELL_RULE_REASON.test(reason)) return /^rule\s/i.test(reason) && !UNCLEAR_REASON.test(reason) ? `${reason.split(':')[0]} not re-checked: no saved job text` : null;
    const rule = free(row);
    return rule ? `still fails ${rule}` : null;
  };
}

// A free-rule FAIL reason as daily-triage writes it (preModel, filterRows, the scam rules); recheck takes the ones the
// judgment pick leaves out.
const RULE_REASON = /^rule\s/i;
// The rules filterRows runs on a row's cells before any fetch: the work mode the location cell names, the title's level
// and the company name of an agency. A row they dropped has no saved text, and they need none to run again.
const CELL_RULE_REASON = /^rule (?:work-mode|seniority|agency: company name)\b/i;
// A free-rule FAIL reason whose rule is never clear now (lib/jd-rules.mjs jdRuleHits, shared ruleHits, riskSplit): years,
// degree, an on-site requirement read from the text, a dealbreaker word, seniority, language, grad window, work
// authorization, agency, and a scam reason without scam-payment. Such a FAIL was written before unclear hits went to
// the model; recheck reopens it, saved text or not, and judgment keywords in it ("grad", "level", "clearance") do not
// leave it to the judgment pick. Mirror: personal local/v2/scripts/fail-audit.mjs UNCLEAR_REASON.
export const UNCLEAR_REASON = /^rule (?:(?:years|degree|work mode|never keyword|seniority|language|grad-window|work-auth|agency)\b|scam: (?!.*\bscam-payment\b))/i;
// A prefilter drop on the row's own cells (title level, PhD, cycle year or term, excluded title, dealbreaker, location,
// early-career title). Its duplicate and already-applied drops are about the queue, not the row, and stay out.
const PREFILTER_REASON = /^Title pre-filter:(?!\s*(?:duplicate|already applied)\b)/i;
export const RECHECK_N = 100;
// The weekly recheck mark: the date of the last --weekly run.
export const RECHECK_MARK = '.fail-recheck';
const WEEK_DAYS = 7;

// The files whose code decides a free FAIL: the shared filters and the metro table the location rule reads, the job-text
// rules, the scam rules, the prefilter, the title patterns and preset title rules it reads, daily-triage's
// ruleFailReason and the rank profile (lib/job-prefs.mjs).
export const RULE_FILES = ['../lib/shared/job-filters.mjs', '../lib/shared/metros.mjs', '../lib/jd-rules.mjs', '../lib/posting-risk.mjs', '../lib/title-patterns.mjs', '../lib/presets.mjs', '../lib/job-prefs.mjs', './prefilter.mjs', './daily-triage.mjs'].map((f) => fileURLToPath(new URL(f, import.meta.url)));
// The config keys the free rules read (studentFromConfig, the prefilter and the preset title rules); job_prefs goes in as
// the rule profile prefsFromConfig builds from it, so its ranking-only keys (soft, target_hourly) change no version. The
// rest (switches, onboarding, schedule) changes no rule.
const RULE_CONFIG_KEYS = ['experience_years', 'degree', 'locations', 'dealbreakers', 'must_have', 'metro_extra', 'tracks', 'presets', 'us_citizen'];
// The cycle fields the prefilter reads; computed_at and today change on every monthly cycle step without changing a rule.
const CYCLE_SKIP = new Set(['computed_at', 'today']);

// The version of the free rules a row was rechecked against: a hash of the rule code and of the rule inputs only, the
// config keys above, the merged presets and the cycle without its dates. recheck reads a row again once this changes (a
// pack update that fixes a rule, a new location in the config), so a row kept once is not kept for good. A version that
// changed with every cycle rewrite or config edit sent recheck back to the same newest rows each time.
export function ruleVersion(config, dataDir) {
  const hash = createHash('sha256');
  for (const file of RULE_FILES) hash.update(existsSync(file) ? readFileSync(file) : '');
  hash.update(JSON.stringify([...RULE_CONFIG_KEYS.map((k) => [k, config?.[k] ?? null]), ['profile', prefsFromConfig(config ?? {}).profile]]));
  try {
    hash.update(JSON.stringify(config?.presets?.length ? loadMerged(config.presets) : null));
  } catch {
    hash.update('presets unreadable');
  }
  const cycleFile = join(dataDir, 'student-cycle.json');
  try {
    const cycle = existsSync(cycleFile) ? JSON.parse(readFileSync(cycleFile, 'utf8')) : null;
    hash.update(JSON.stringify(cycle && typeof cycle === 'object' ? Object.entries(cycle).filter(([k]) => !CYCLE_SKIP.has(k)) : cycle));
  } catch {
    hash.update('cycle unreadable');
  }
  return hash.digest('hex').slice(0, 12);
}

// The free-rule FAILs pickRows never picks, so a rule fixed since (PRs 115 and 116 changed closed, scam, language,
// agency, years and never words) would otherwise keep its wrong drops for good. Rows with saved job text, whose rules are
// rerun on it without a fetch, and rows a cell rule dropped before any fetch, whose rule is rerun on the cells; a text
// rule's row without saved text would take a slot every week without being read. At most n per run: rows recheck has
// never read (no rules=) first, newest first like pick, then rows read under an older version, the longest unread first
// (audited= oldest first), so every row is reached in turn even when the version changes every week. Each row checked
// is marked rules=<version>, and a row is read again only once the version changes. Without a version (an older caller)
// an audited row is skipped, as before. Title pre-filter drops are taken too: the prefilter's own row rule is rerun on
// their cells. A FAIL whose rule is never clear (UNCLEAR_REASON) is taken too, saved text or not and judgment keyword or
// not: triage now sends such a row to the model with a hint. Mirror: personal local/v2/scripts/fail-audit.mjs recheckPicks.
export function recheckPicks(doc, { n = RECHECK_N, hasText = () => true, version = null, duplicateReason = 'first', requireTriage, ...options } = {}) {
  const isJudgment = reasonPredicate(options);
  const rows = [];
  for (const line of getSection(doc, 'Skipped')?.lines ?? []) {
    const row = parseRow(line);
    if (!row || (version ? row.notes.get('rules') === version : row.notes.has('audited'))) continue;
    const reason = (duplicateReason === 'last' ? row.notes.get('reason') : rowNoteEntries(line).find(([k]) => k === 'reason')?.[1]) ?? '';
    const unclear = UNCLEAR_REASON.test(reason) && !WEAK_ONLY_REASON.test(reason);
    const ruleRow = unclear || (RULE_REASON.test(reason) && !MECHANICAL.test(reason) && !isJudgment(reason) && (hasText(row.url) || CELL_RULE_REASON.test(reason)));
    if (!ruleRow && !PREFILTER_REASON.test(reason)) continue;
    const read = row.notes.has('rules') ? row.notes.get('audited') ?? '' : null;
    rows.push({ read, date: row.notes.get('triaged') ?? row.notes.get('imported') ?? '', url: row.url });
  }
  const order = (a, b) => (b.read === null) - (a.read === null) || (a.read ?? '').localeCompare(b.read ?? '') || b.date.localeCompare(a.date) || a.url.localeCompare(b.url);
  return new Set(rows.sort(order).slice(0, n).map((r) => r.url));
}

// Reruns stillFails(row, reason) (the free rules on the saved text, or null) on the picked rows: a pass returns the row
// to Pending with no reason and no triage note, so daily-triage triages it again and its fetch sees the posting as it is
// today; a fail stays in Skipped, audited, with the rule it fails now in the audit log. Both carry rules=<version> when
// a version is given.
export function recheckRules(doc, picks, today, stillFails, version = null) {
  ensureSections(doc);
  const sec = getSection(doc, 'Skipped');
  const back = [];
  const auditRows = [];
  sec.lines = sec.lines.flatMap((line) => {
    const row = parseRow(line);
    if (!row || !picks.has(row.url)) return [line];
    const was = rowNoteEntries(line).find(([k]) => k === 'reason')?.[1] ?? '';
    const rule = stillFails(row, was);
    row.notes.set('audited', today);
    if (version) row.notes.set('rules', version);
    auditRows.push({ date: today, url: row.url, verdict: rule ? 'KEEP' : 'REOPEN', score: rule ? '0.0' : '', reason: (rule ? `still fails ${rule}` : `free rules pass now (was ${was})`).replace(/[|;\n\t]/g, ',') });
    if (rule) return [formatRow(row)];
    row.checkbox = ' ';
    for (const k of ['reason', 'triage']) row.notes.delete(k);
    back.push(formatRow(row));
    return [];
  });
  appendLines(doc, 'Pending', back);
  return { auditRows, reopened: back.length, kept: auditRows.length - back.length };
}

// Today's clear free rules on a row's saved job text: daily-triage's job-text and profile rules, then the clear scam
// rules with the row's repost history (reposts=, posted=), as daily-triage passes it. An unclear hit gives null, so the
// row returns to triage, where the model reads it with the hint. A row with no saved text gets the clear cell rules
// filterRows ran on it before the fetch. A Title pre-filter drop gets the prefilter's own row rule from
// prefilterReasons (url -> reason or null, from prefilterRecheck), as the prefilter would label it today.
export function freeRuleCheck(config, dataDir, today, prefilterReasons = new Map()) {
  const ruleFail = ruleFailReason(config);
  const { profile } = prefsFromConfig(config ?? {});
  return (row, was = '') => {
    if (PREFILTER_REASON.test(was)) {
      const why = prefilterReasons.get(row.url);
      return why ? `Title pre-filter: ${why}` : null;
    }
    const text = loadJd(dataDir, row.url);
    if (!text.trim()) {
      const hit = ruleHits({ ...row, text: '' }, profile).find((h) => h.clear);
      return hit ? `rule ${hit.rule}: ${hit.reason}` : null;
    }
    const rule = ruleFail(row, text);
    if (rule) return rule;
    const risks = riskRules({ text, company: row.company, ...rowHistory(row, today) });
    return riskSplit(risks, text).clear ? riskReason(risks) : null;
  };
}

// The prefilter's own row rule for the picked rows that it dropped: url -> today's reason, or null when it keeps them.
export async function prefilterRecheck(doc, picks, { root, dataDir }) {
  const rows = [];
  for (const line of getSection(doc, 'Skipped')?.lines ?? []) {
    const row = parseRow(line);
    const was = row ? rowNoteEntries(line).find(([k]) => k === 'reason')?.[1] ?? '' : '';
    if (row && picks.has(row.url) && PREFILTER_REASON.test(was)) rows.push(row);
  }
  if (!rows.length) return new Map();
  const reasons = await firstReadReasons(rows, { root, dataDir });
  return new Map(rows.map((r, i) => [r.url, reasons[i]]));
}

// One recheck under the pipeline lock: { rechecked, reopened, kept }, with the audit rows appended to
// data/triage-audit.tsv unless dryRun. Throws LockTimeoutError when the pipeline is locked.
export async function runRecheck({ root, dataDir, config, today, n = RECHECK_N, dryRun = false, lockOptions = {} }) {
  const pipelineFile = join(dataDir, 'pipeline.md');
  const version = ruleVersion(config, dataDir);
  const result = await withLock(pipelineFile, async () => {
    const doc = parsePipeline(readFileSync(pipelineFile, 'utf8'));
    const picks = recheckPicks(doc, { n, version, hasText: (url) => Boolean(loadJd(dataDir, url).trim()), ...auditOptions(config) });
    const prefilterReasons = await prefilterRecheck(doc, picks, { root, dataDir });
    const res = recheckRules(doc, picks, today, freeRuleCheck(config, dataDir, today, prefilterReasons), version);
    if (!dryRun) writeAtomic(pipelineFile, serializePipeline(doc));
    return res;
  }, lockOptions);
  if (!dryRun && result.auditRows.length) await appendTsv(join(dataDir, 'triage-audit.tsv'), AUDIT_HEADER, result.auditRows);
  return { rechecked: result.auditRows.length, reopened: result.reopened, kept: result.kept };
}

// Whether the weekly recheck is due: never run, or WEEK_DAYS or more since the date in data/.fail-recheck.
export function recheckDue(dataDir, today) {
  const file = join(dataDir, RECHECK_MARK);
  const last = existsSync(file) ? Date.parse(`${readFileSync(file, 'utf8').trim()}T00:00:00Z`) : NaN;
  const now = Date.parse(`${today}T00:00:00Z`);
  return !Number.isFinite(last) || !Number.isFinite(now) || now - last >= WEEK_DAYS * 86400000;
}

// The zero-token recheck once a week, for daily.mjs and session-start: null when it is not due or there is no
// pipeline yet, else runRecheck's counts. The mark is written only after a run that read the pipeline, so a locked
// pipeline is tried again on the next call.
export async function weeklyRecheck({ root, dataDir, config, today, dryRun = false, lockOptions = {} }) {
  if (!existsSync(join(dataDir, 'pipeline.md')) || !recheckDue(dataDir, today)) return null;
  const res = await runRecheck({ root, dataDir, config, today, dryRun, lockOptions });
  // A dry run writes nothing, the mark included: a mark from a dry run would skip the real weekly run for 7 days.
  if (!dryRun) writeFileSync(join(dataDir, RECHECK_MARK), `${today}\n`);
  return res;
}

// The digest or session line for a weekly result.
export const recheckLine = (res) => `weekly free-rule recheck: ${res.rechecked} skipped row(s) read again, ${res.reopened} back in Pending for triage`;

export const AUDIT_FORMAT = 'AUDIT: KEEP|WRONG | <url> | <score>/5 | <reason>';
export const FORMAT_HINT = `fail-audit: write one line per row you re-read to a results file, nothing else: ${AUDIT_FORMAT} (KEEP: the FAIL was right; WRONG: it was wrong, with your 0.0-5.0 score), then run fail-audit.mjs apply <results.txt>`;

// verdicts by url, plus the 1-based numbers of the non-blank lines that are not in AUDIT_FORMAT.
export function parseAudit(text) {
  const verdicts = new Map();
  const bad = [];
  String(text).split('\n').forEach((line, i) => {
    const m = AUDIT_RE.exec(line.trim());
    if (m) verdicts.set(m[2], { verdict: m[1], score: Number(m[3]).toFixed(1), reason: m[4].replace(/[|;\n]/g, ',').trim() });
    else if (line.trim()) bad.push(i + 1);
  });
  return { verdicts, bad };
}

async function main() {
  const { command, positionals, flags } = parseArgs(process.argv.slice(2), { commands: ['pick', 'apply', 'recheck'], flags: { n: 'int', weekly: 'boolean' } });
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const config = await loadStudentConfig({ root: paths.root });
  const pipelineFile = join(paths.dataDir, 'pipeline.md');
  const today = createClock({ today: flags.today, timezone: config?.timezone }).today();
  if (command === 'pick') {
    console.log(JSON.stringify(pickRows(parsePipeline(readFileSync(pipelineFile, 'utf8')), { n: flags.n ?? 20, ...auditOptions(config) }), null, 2));
    // stderr, so stdout stays plain JSON for a caller that parses it.
    console.error(FORMAT_HINT);
    return 0;
  }
  if (command === 'recheck') {
    let result;
    try {
      result = flags.weekly
        ? await weeklyRecheck({ root: paths.root, dataDir: paths.dataDir, config, today, dryRun: flags.dryRun })
        : await runRecheck({ root: paths.root, dataDir: paths.dataDir, config, today, n: flags.n ?? RECHECK_N, dryRun: flags.dryRun });
    } catch (err) {
      if (!(err instanceof LockTimeoutError)) throw err;
      console.error(`fail-audit: ${err.lockDir} is held by another process; pipeline.md left unchanged`);
      return 1;
    }
    console.log(result ? JSON.stringify(result) : 'fail-audit: weekly recheck not due (or no pipeline yet)');
    return 0;
  }
  if (positionals.length !== 1) throw new UsageError('usage: fail-audit.mjs apply <results.txt>');
  // A line in another shape would otherwise be skipped without a word, leaving a wrongly failed row in Skipped while
  // the step looks done; the whole file is refused so no verdict is half applied.
  const { verdicts, bad } = parseAudit(readFileSync(positionals[0], 'utf8'));
  if (bad.length) throw new UsageError(`fail-audit: line(s) ${bad.join(', ')} of ${positionals[0]} are not in the format ${AUDIT_FORMAT}; pipeline.md left unchanged. Rewrite them and run apply again`);
  let result;
  try {
    result = await withLock(pipelineFile, () => {
      const doc = parsePipeline(readFileSync(pipelineFile, 'utf8'));
      const res = applyAudit(doc, verdicts, today, { stillFails: fixedRuleCheck(config, paths.dataDir, today) });
      if (!flags.dryRun) writeAtomic(pipelineFile, serializePipeline(doc));
      return res;
    });
  } catch (err) {
    if (!(err instanceof LockTimeoutError)) throw err;
    console.error(`fail-audit: ${err.lockDir} is held by another process; pipeline.md left unchanged`);
    return 1;
  }
  if (!flags.dryRun && result.auditRows.length) {
    await appendTsv(join(paths.dataDir, 'triage-audit.tsv'), AUDIT_HEADER, result.auditRows);
  }
  console.log(JSON.stringify({ audited: result.auditRows.length, returned: result.returned }));
  return 0;
}

if (isMain(import.meta.url)) await runCli(main);
