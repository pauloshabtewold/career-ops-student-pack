#!/usr/bin/env node
// Weekly second look at judgment-based FAILs: a stronger pass re-checks recent Skipped rows whose reason was a
// judgment call (graduation window, term, experience, level, start date, clearance, contract, pay, location).
// pick [--n 20]      JSON of the newest unaudited judgment FAIL rows
// apply <results>    consumes 'AUDIT: KEEP|WRONG | url | X.X/5 | reason' lines only (any other non-blank line refuses the
//                    file, exit 2); WRONG rows return to Pending
// recheck [--n 100]  every other free-rule FAIL (closed, years, degree, never word, work mode, seniority, language, agency,
//                    citizenship, sponsorship, scam): reruns today's free rules on the row's saved job text, no model
//                    call. A row no rule fails any more returns to Pending with no verdict, so daily-triage triages it
//                    again on a fresh fetch; a row a rule still fails stays in Skipped, audited
// Mirror: personal local/v2/scripts/fail-audit.mjs.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { UsageError, parseArgs, runCli, isMain } from '../lib/args.mjs';
import { createClock } from '../lib/clock.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { LockTimeoutError, withLock } from '../lib/dir-lock.mjs';
import { appendLines, ensureSections, formatRow, getSection, parsePipeline, parseRow, rowNoteEntries, serializePipeline } from '../lib/pipeline-md.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { load as loadJd } from '../lib/jd-store.mjs';
import { WEAK_ONLY_REASON, isRisky, riskReason, riskRules } from '../lib/posting-risk.mjs';
import { appendTsv } from '../lib/tsv.mjs';
import { writeAtomic } from '../lib/tsv.mjs';
import { prefsFromConfig } from '../lib/job-prefs.mjs';
import { ruleHit } from '../lib/shared/job-filters.mjs';
import { ruleFailReason, rowHistory } from './daily-triage.mjs';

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

// requireTriage lives here and not in reasonPredicate: it reads the triage note, which the parity compare's
// output rows do not carry, so the compare cannot model it. Pick output keeps its {url, company, title, reason} shape.
// duplicateReason lives here too: it chooses which of several reason= notes on one row is judged, before the predicate runs.
export function pickRows(doc, { n = 20, requireTriage = false, duplicateReason = 'first', ...options }) {
  const sec = getSection(doc, 'Skipped');
  const isJudgment = reasonPredicate(options);
  const rows = [];
  (sec?.lines ?? []).forEach((line) => {
    const row = parseRow(line);
    if (!row || row.notes.has('audited')) return;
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

// KEEP marks the row audited=<today>; WRONG moves it back to Pending with the audit score as its triage note, unless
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
    if (v.verdict === 'KEEP') return [formatRow(row)];
    row.checkbox = ' ';
    for (const k of ['reason', 'triage']) row.notes.delete(k);
    row.notes.set('triage', v.score);
    back.push(formatRow(row));
    return [];
  });
  appendLines(doc, 'Pending', back);
  return { auditRows, returned: back.length };
}

// The fixed rules a WRONG row must still pass before it returns, with today's config, as the personal judge reruns them:
// daily-triage's ruleFailReason on the row's saved job text (data/jds). A row a fixed rule failed ('rule <name>') with
// no saved text cannot be re-checked, so it stays in Skipped: a second look never overrides a fixed rule unseen.
export function fixedRuleCheck(config, dataDir) {
  const ruleFail = ruleFailReason(config);
  return (row, reason) => {
    const text = loadJd(dataDir, row.url);
    if (text.trim()) {
      const rule = ruleFail(row, text);
      return rule ? `still fails ${rule}` : null;
    }
    return /^rule\s/i.test(reason) ? `${reason.split(':')[0]} not re-checked: no saved job text` : null;
  };
}

// A free-rule FAIL reason as daily-triage writes it (preModel, filterRows, the scam rules); recheck takes the ones the
// judgment pick leaves out.
const RULE_REASON = /^rule\s/i;
// The rules filterRows runs on a row's cells before any fetch: the work mode the location cell names, the title's level
// and the company name of an agency. A row they dropped has no saved text, and they need none to run again.
const CELL_RULE_REASON = /^rule (?:work-mode|seniority|agency: company name)\b/i;
export const RECHECK_N = 100;

// The free-rule FAILs pickRows never picks, so a rule fixed since (PRs 115 and 116 changed closed, scam, language,
// agency, years and never words) would otherwise keep its wrong drops for good. Rows with saved job text, whose rules are
// rerun on it without a fetch, and rows a cell rule dropped before any fetch, whose rule is rerun on the cells; a text
// rule's row without saved text would take a slot every week without being read. Newest first, at most n per run, like
// pick; each row checked is marked audited, so the next run reaches the older ones.
export function recheckPicks(doc, { n = RECHECK_N, hasText = () => true, duplicateReason = 'first', requireTriage, ...options } = {}) {
  const isJudgment = reasonPredicate(options);
  const rows = [];
  for (const line of getSection(doc, 'Skipped')?.lines ?? []) {
    const row = parseRow(line);
    if (!row || row.notes.has('audited')) continue;
    const reason = (duplicateReason === 'last' ? row.notes.get('reason') : rowNoteEntries(line).find(([k]) => k === 'reason')?.[1]) ?? '';
    if (!RULE_REASON.test(reason) || MECHANICAL.test(reason) || isJudgment(reason) || !(hasText(row.url) || CELL_RULE_REASON.test(reason))) continue;
    rows.push({ date: row.notes.get('triaged') ?? row.notes.get('imported') ?? '', url: row.url });
  }
  return new Set(rows.sort((a, b) => b.date.localeCompare(a.date) || a.url.localeCompare(b.url)).slice(0, n).map((r) => r.url));
}

// Reruns stillFails(row) (the free rules on the saved text, or null) on the picked rows: a pass returns the row to
// Pending with no reason and no triage note, so daily-triage triages it again and its fetch sees the posting as it is
// today; a fail stays in Skipped, audited, with the rule it fails now in the audit log.
export function recheckRules(doc, picks, today, stillFails) {
  ensureSections(doc);
  const sec = getSection(doc, 'Skipped');
  const back = [];
  const auditRows = [];
  sec.lines = sec.lines.flatMap((line) => {
    const row = parseRow(line);
    if (!row || !picks.has(row.url)) return [line];
    const rule = stillFails(row);
    const was = rowNoteEntries(line).find(([k]) => k === 'reason')?.[1] ?? '';
    row.notes.set('audited', today);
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

// Today's free rules on a row's saved job text: daily-triage's job-text and profile rules, then the scam and ghost rules
// with the row's repost history (reposts=, posted=), as daily-triage passes it. A row with no saved text gets the cell
// rules filterRows ran on it before the fetch.
export function freeRuleCheck(config, dataDir, today) {
  const ruleFail = ruleFailReason(config);
  const { profile } = prefsFromConfig(config ?? {});
  return (row) => {
    const text = loadJd(dataDir, row.url);
    if (!text.trim()) {
      const hit = ruleHit({ ...row, text: '' }, profile);
      return hit ? `rule ${hit.rule}: ${hit.reason}` : null;
    }
    const rule = ruleFail(row, text);
    if (rule) return rule;
    const risks = riskRules({ text, company: row.company, ...rowHistory(row, today) });
    return isRisky(risks) ? riskReason(risks) : null;
  };
}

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
  const { command, positionals, flags } = parseArgs(process.argv.slice(2), { commands: ['pick', 'apply', 'recheck'], flags: { n: 'int' } });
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
      result = await withLock(pipelineFile, () => {
        const doc = parsePipeline(readFileSync(pipelineFile, 'utf8'));
        const picks = recheckPicks(doc, { n: flags.n ?? RECHECK_N, hasText: (url) => Boolean(loadJd(paths.dataDir, url).trim()), ...auditOptions(config) });
        const res = recheckRules(doc, picks, today, freeRuleCheck(config, paths.dataDir, today));
        if (!flags.dryRun) writeAtomic(pipelineFile, serializePipeline(doc));
        return res;
      });
    } catch (err) {
      if (!(err instanceof LockTimeoutError)) throw err;
      console.error(`fail-audit: ${err.lockDir} is held by another process; pipeline.md left unchanged`);
      return 1;
    }
    if (!flags.dryRun && result.auditRows.length) await appendTsv(join(paths.dataDir, 'triage-audit.tsv'), AUDIT_HEADER, result.auditRows);
    console.log(JSON.stringify({ rechecked: result.auditRows.length, reopened: result.reopened, kept: result.kept }));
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
      const res = applyAudit(doc, verdicts, today, { stillFails: fixedRuleCheck(config, paths.dataDir) });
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
