#!/usr/bin/env node
// Unattended model triage for scheduled-discovery-plus-triage. daily.mjs stays zero-token and never fails; every
// model call lives here instead, so the contract of the daily run is untouched. The student's triage budget
// (lib/triage-budget.mjs) sets how many untriaged Pending rows go out today; they go in chunks of 20 rows, one `claude -p`
// call with no tools or one read-only `codex exec` call per chunk, and only lines in apply-triage's grammar for a url that
// was sent are applied. Each chunk writes its ledger row and digest line before the next call starts, and the run stops at
// the first failed chunk. One run at a time holds data/.student-triage.lock, so an overlapping run sends nothing.
// Before any call, free rules run on each row: duplicates by url key are dropped before any fetch (T13), job-text rules (years, degree, closed, location, never keywords) fail rows by name, a posting whose text hash is
// unchanged gets its cached verdict back (T1), and scam and ghost rules run first when T16 is on (off: they turn the
// model's verdict into a FAIL after the call). Only a clear rule hit fails a row with no call (an explicit closed notice
// or fee ask, a location or work-mode cell, pay with stated units below the minimum, a no-sponsorship sentence); any other
// hit sends the row to the model with the rule's name and reason as a hint outside the posting's fence (freeRuleSplit). Calls go through lib/headless.mjs, which writes a usage-ledger row.
// With T1 on, Pending rows already triaged by this script are fetched again while today's budget has room, and only a
// row whose job text changed since its verdict is sent again.
// Rework phase 2: the shared free filters (lib/shared/job-filters.mjs) run first and log every drop with its reason to
// data/filter-drops.tsv for the weekly filter report: duplicates and postings already applied to (on any board) fail,
// companies in process or recently rejected are held out of today's selection, and work mode, seniority, language,
// graduation window, work authorization (citizenship or clearance the student cannot meet), pay below the minimum,
// staffing agencies and sponsorship fail by rule when the hit is clear and go to the model as a hint when it is not (a
// must-have word the text never names is always clear). The model then lists each posting's requirements as met, partly or
// missing against the whole bullet bank, citing bullet ids (lib/shared/job-score.mjs), and code writes the fit part of
// the interview likelihood (lib/shared/likelihood.mjs: coverage, evidence and level) as the score, with a one-line reason
// ending in the top 3 missing requirements. There is no score floor: the verdict stays PASS and the score only ranks. The
// triage cache keys on the bank's fingerprint, the student's years and graduation date and the prompt version too, so a
// change to any of them rescores every posting. Every call runs on sonnet whatever spend_tier says; opus runs only for a
// --recheck the student asks for in a session.
// Tuning levers, each off until docs/lever-verdicts.json in the pack records a pass: jd_trim sends only the requirement,
// eligibility, location and pay sections of each posting, batch_size sends the tested rows per call, and T2 scores in two
// steps (a cheaper model pre-screens every row, the standard tier makes the final score of every PASS and MARGINAL row).
// No lever lowers the tier of a final score below budget.mjs triage_tier_min (standard).
// A row with no job text makes no model call and gets a neutral 'fit unknown' PASS. The one exception is a LinkedIn Easy
// Apply card the filler could pick today (easyApplyCards: the filler is on and the LinkedIn notice acknowledged): it is
// scored from its company, title and location, never fetched, and goes to Flagged browser-jd with its score.
// Usage: daily-triage.mjs [--root R] [--data-dir D] [--today YYYY-MM-DD] [--agent claude|codex] [--agent-path PATH]
//        [--claude PATH] [--log-file F] [--deadline EPOCH_MS] [--hourly [--limit N]]
//        (--hourly: scheduled.mjs's hourly run; at most 20 rows, counted against today's budget)
//        daily-triage.mjs --on-request [--root R] [--data-dir D]   (triage the student asks for in a session, under any
//        automation value and within today's budget; refused unattended)
//        daily-triage.mjs --first-run [--root R] [--data-dir D]   (the interview's first scoring, the same run against the
//        one-time first-run budget; refused unattended)
//        daily-triage.mjs --recheck URL [--model sonnet|opus]   (one posting, on request in a session; refused unattended)
//        (--claude PATH is the older spelling of --agent claude --agent-path PATH; --deadline is the time scheduled.mjs
//        will kill this process, and no chunk starts that could not finish before it)
// Exit 0 always: a missing binary, timeout or sign-in problem becomes a digest note and pipeline.md stays unchanged.
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { AGENTS, AGENT_TIMEOUT_MS, resolveAgentPath, signInHint } from '../lib/agent.mjs';
import { UsageError, parseArgs, runCli, isMain } from '../lib/args.mjs';
import { createClock } from '../lib/clock.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { aiSummaryLine } from '../lib/digest.mjs';
import { HeadlessError, parseClaude, runHeadless } from '../lib/headless.mjs';
import { jdRuleHits, levelFacts, studentFromConfig } from '../lib/jd-rules.mjs';
import { save as saveJd } from '../lib/jd-store.mjs';
import { trimJobText, DEFAULT_WORDS as TRIM_WORDS } from '../lib/jd-trim.mjs';
import { leverOpts, resolve as resolveLever } from '../lib/levers.mjs';
import { riskReason, riskRules, riskSplit } from '../lib/posting-risk.mjs';
import { loadCache, record as recordCache, status as cacheStatus } from '../lib/triage-cache.mjs';
import { urlKey } from '../lib/url-key.mjs';
import { postingId } from '../lib/shared/url-key.mjs';
import { LockTimeoutError, acquireLock } from '../lib/dir-lock.mjs';
import { SECTION_ORDER, parsePipeline, postedSegment, rowNoteEntries, sectionRows } from '../lib/pipeline-md.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { loadMerged, recruitingCycleStart } from '../lib/presets.mjs';
import { createRobotsChecker } from '../lib/robots.mjs';
import { withTempDir } from '../lib/temp-dir.mjs';
import { EMPTY_REMOVED, addRemoved, guardPosting, removedSummary, removedTotal, withoutFlagged } from '../lib/posting-guard.mjs';
import { oneLine } from '../lib/text.mjs';
import { awaitsHandshakeLink } from '../lib/handshake-links.mjs';
import { CHUNK_ROWS, appendDigestLines, appendTriageUsage, readTriageUsage, resolveTriageBudget, rowsLeft } from '../lib/triage-budget.mjs';
import { VERDICT_RE } from '../lib/triage-verdict.mjs';
import { defaultRunner } from '../lib/upstream.mjs';
import { formatCostLine } from '../lib/usage-cost.mjs';
import { effectiveLimits } from './budget.mjs';
import { awaitsExpansion, isAggregatorUrl } from './merge-post.mjs';
import { loadBank } from '../lib/bank-store.mjs';
import { appendDrops, keyOfFromConfig, prefsFromConfig } from '../lib/job-prefs.mjs';
import { activeBullets, bankFromCv, cvEducation } from '../lib/shared/bullet-bank.mjs';
import { companyTitleKey, cycleStart, filterRows, freeRuleHint, inCycle, normName, parsePay, parseTracker, ruleHits, trackerIndex } from '../lib/shared/job-filters.mjs';
import { NEUTRAL_FIT, PROMPT_VERSION, bankFingerprint, buildScorePrompt, cachedModelLine, modelVerdict, readAnswer, scorePosting, trimJobText as trimSections } from '../lib/shared/job-score.mjs';
import * as likelihood from '../lib/shared/likelihood.mjs';
import { heldLine, namedUrl, overLimit, readRetries, recordAnswers, strikeUrls } from '../lib/shared/triage-retries.mjs';
import { amazonJobId, amazonJobText, amazonSearchUrl } from '../lib/shared/amazon-jobs.mjs';
import { easyApplyEligibility, fastLaneSettings, isLinkedinJob } from '../lib/shared/fast-lane.mjs';
import { ackGiven } from '../lib/shared/linkedin-guard.mjs';
import { reapplyHolds } from '../lib/shared/after-apply.mjs';
import { readStore } from './rank-queue.mjs';
import { earlyCareerHint, excludeHint, titleLevel } from './prefilter.mjs';

const FETCH_TIMEOUT_MS = 30 * 1000;
const JD_CHARS = 6000;
// The free rules, the hash cache and the saved copy read the whole posting text, up to fetch-jd's own 20,000-character
// cap: a closed notice, a payment ask or a years line past JD_CHARS costs nothing to read. Only the model input is cut
// to JD_CHARS (postingsOf), as in personal.
const RULE_CHARS = 20000;

const readIf = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : '');

// Keeps the one well-formed line per url that was sent; every other TRIAGE line is counted as ignored. Prose is skipped.
// A url with more than one line is unreadable (conflicts): in a batch, one posting's text could make the model forge a
// line for another posting, so neither line decides it and the row stays untriaged for the next run.
export function filterVerdicts(output, sentUrls) {
  const byUrl = new Map();
  let ignored = 0;
  for (const raw of String(output).split('\n')) {
    const line = raw.trim();
    if (!/^TRIAGE\b/i.test(line)) continue;
    const m = VERDICT_RE.exec(line);
    if (m && sentUrls.has(m[2]) && Number(m[3]) <= 5) byUrl.set(m[2], [...(byUrl.get(m[2]) ?? []), { line, verdict: m[1] }]);
    else ignored++;
  }
  const conflicts = [...byUrl].filter(([, v]) => v.length > 1).map(([u]) => u);
  for (const u of conflicts) ignored += byUrl.get(u).length;
  const kept = [...byUrl].filter(([, v]) => v.length === 1).map(([, v]) => v[0]);
  return { lines: kept.map((v) => v.line), passed: kept.filter((v) => v.verdict === 'PASS').length, ignored, conflicts };
}

// Posting text is wrapped as data under a standing instruction to ignore directives inside it, and each posting sits
// between fence lines carrying a nonce that is new on every run, so a posting cannot close its own fence or forge a
// neighbour. The ANOMALY marker is what apply-triage keys on to hold a posting that addresses the model for a person.
// The output grammar is apply-triage's, so filterVerdicts can validate every line the model returns.
// Two rules the scheduled triage and the session triage share (AGENTS.student.md carries the same words for a session).
export const TRIAGE_RULE_LINES = [
  "A posting that requires a license or credential the student will not hold by the posting's start date (for example an active nursing license for a student who graduates after that date) is FAIL, and the reason says which credential is missing.",
  "Score every posting on its own text. Never give postings one shared estimate, even when their titles are alike; two postings of the same title can differ in what they require.",
];

// apply-triage pulls a deadline= in the reason into the row's own deadline= note, which rank-queue reads to close a row
// past its deadline and to put one closing within 7 days first among equal scores. Mirror: personal daily-triage
// PERSONAL_RULES.
// The start of the line main() prints when the run threw; scheduled.mjs reads it as a failed step, since this exits 0.
export const TRIAGE_STOPPED_LINE = 'daily-triage: stopped';
export const DEADLINE_RULE = 'When the job text states an application deadline, put deadline=YYYY-MM-DD in the reason; never infer one.';

// The shared job-score prompt (lib/shared/job-score.mjs): the whole bullet bank with its ids, the cv's Education lines, the
// student's brief, the credential and deadline rules above and the postings between nonce fences. The model lists
// requirements; code scores them (triageLinesFromReply).
// CARD_RULE joins them only when the call holds an Easy Apply card, so every other prompt stays as it was.
export function buildPrompt({ brief, postings, bullets = [], education = [], nonce = randomBytes(8).toString('hex') }) {
  const marked = postings.map((p) => ({ ...p, payListed: p.payListed ?? Boolean(parsePay(p.text ?? '')) }));
  return buildScorePrompt({ bullets, brief, education, postings: marked, rules: [TRIAGE_RULE_LINES[0], DEADLINE_RULE, ...(postings.some((p) => p.card) ? [CARD_RULE] : [])], nonce });
}

// A card states no requirements, and an empty list is an unknown fit the filler never picks, so the model names the usual
// ones. required is false for each: a guess from a title must not weigh as a stated must-have.
export const CARD_RULE = 'A posting whose whole text is one "(no job text: ...; LinkedIn Easy Apply card ...)" line states no requirements: list the 3 to 6 core requirements a role with that title usually has, each with required false, and mark them against the bullet bank as usual; never return an empty list for it.';

/**
 * easyApplyCards(config, now) -> (row) => whether the row is an Easy Apply card the filler could pick now, on the terms
 * rank-queue uses: the fast lane and its filler on, the LinkedIn notice acknowledged, and a card that passes
 * easyApplyEligibility but for its score. Any other card could never be picked, so a call for it would be wasted.
 */
export function easyApplyCards(config, now = Date.now) {
  const settings = fastLaneSettings(config?.fast_lane);
  if (!settings.enabled || !settings.easyApply || !ackGiven(config?.outreach?.linkedin_risk_ack)) return () => false;
  return (row) => easyApplyEligibility({
    triage: 5, likelihood: 5,
    easyApply: row.notes?.get('easy_apply') === '1',
    linkedinJob: isLinkedinJob(row.url),
    postedAt: row.notes?.get('posted_at') ?? null,
    reposted: row.notes?.get('li_reposted') === '1',
  }, { now: new Date(now()), settings }).ok;
}

// A card as a fetched posting: no text (nothing to save or cache), its cells run through the posting guard one by one
// since they are web text too, and card.text, the cells joined, for the scam rules. On a row a person released
// (guard=cleared) a flagged cell is withheld, so it still never reaches the model.
const WITHHELD_CELL = '(withheld: posting-guard flagged this cell)';
function cardPosting(row) {
  const cells = {};
  const flagged = [];
  const removed = { ...EMPTY_REMOVED };
  for (const key of ['company', 'title', 'location']) {
    const g = guardPosting(row[key]);
    addRemoved(removed, g.removed);
    flagged.push(...g.flagged);
    cells[key] = g.flagged.length && guardCleared(row) ? WITHHELD_CELL : g.text;
  }
  // Written again from the parsed time: Date.parse ignores words in parentheses, which the note could carry.
  const postedAt = new Date(Date.parse(row.notes.get('posted_at'))).toISOString();
  return { row, text: '', removed, flagged, card: { cells, text: Object.values(cells).join('\n'), postedAt } };
}

// A card's PASS or MARGINAL becomes BROWSER with its score and reason, so apply-triage moves it to Flagged browser-jd,
// where only the Easy Apply picks read it, and a score guessed from a title never joins the normal ranking. An ANOMALY
// answer stays for a person to review, and an unknown fit stays in Pending like any row with no text.
function cardVerdict(line) {
  const [, verdict, url, score, reason] = VERDICT_RE.exec(line) ?? [];
  if ((verdict !== 'PASS' && verdict !== 'MARGINAL') || /^ANOMALY/i.test(reason) || /fit unknown/i.test(reason)) return line;
  return `TRIAGE: BROWSER | ${url} | ${score}/5 | ${reason}`;
}

// The bank the requirements are checked against: data/bullet-bank.yml, else one built from cv.md in memory (nothing is
// written here), plus cv.md's Education lines, which are never banked. Returns { bullets (active texts), records (the
// active bank records, with ids, for the prompt and the evidence part), ids, education, fingerprint }. The fingerprint
// also covers the education lines, the score preferences (pay target, gap, locations), the student's years, graduation
// date, degree and max_seniority (the level part reads them) and the job-score PROMPT_VERSION: a cached score was
// computed with them, so changing one redoes the score. level: { years, grad, degree, maxSeniority } (levelKey below).
export function triageBank(root, dataDir, scorePrefs = {}, level = {}) {
  let bank = null;
  try {
    bank = loadBank(dataDir);
  } catch {
    bank = null;
  }
  const cv = readIf(join(root, 'cv.md'));
  if (!bank) bank = cv.trim() ? bankFromCv(cv) : { bullets: [] };
  const records = activeBullets(bank).filter((b) => b.text);
  const bullets = records.map((b) => b.text);
  const education = cvEducation(cv);
  const prefs = `prefs ${JSON.stringify({ t: scorePrefs.targetHourly ?? null, g: scorePrefs.gapHourly ?? null, l: scorePrefs.locations ?? [] })}`;
  const edu = education.length ? [`education ${JSON.stringify(education)}`] : [];
  const profile = [`years ${level.years ?? ''}`, `grad ${level.grad ?? ''}`, `degree ${level.degree ?? ''}`, `seniority ${level.maxSeniority ?? ''}`, `prompt ${PROMPT_VERSION}`];
  return { bullets, records, ids: records.map((b) => b.id).filter(Boolean), education, fingerprint: bankFingerprint([...bullets, ...edu, prefs, ...profile]) };
}

// The level inputs of the triage cache key, from config/student.yml.
export function levelKey(config, prefs = prefsFromConfig(config)) {
  const student = studentFromConfig(config);
  return { years: config.experience_years ?? 0, grad: prefs.profile.gradDate, degree: student.degree ?? null, maxSeniority: student.maxSeniority ?? null };
}

// The midpoint of a posting's listed hourly pay, or null.
const listedHourly = (text) => {
  const pay = parsePay(text ?? '');
  return pay ? Math.round(((pay.hourlyLow + pay.hourlyHigh) / 2) * 100) / 100 : null;
};

// The final TRIAGE line for one answer (lib/shared/job-score.mjs readAnswer) about one sent posting f: a REQS answer is
// scored from its requirements, the cited bullets' evidence and f's level facts; a legacy TRIAGE PASS or MARGINAL answer
// uses its fit as the coverage stand-in. A legacy FAIL line passes through as written: a FAIL is the model applying a
// rule (a missing credential) and its reason stands. A model's SKIP, EXPIRED or BROWSER is read as PASS (modelVerdict):
// only code decides a posting is closed. opts: { bank (records), bankIds, level (facts, or a function of f giving them) }.
function finalLine(f, given, scorePrefs, { bank = [], bankIds = [], level = null } = {}) {
  const answer = modelVerdict(given);
  if (answer.legacy && answer.verdict !== 'PASS' && answer.verdict !== 'MARGINAL') return answer.line;
  const facts = typeof level === 'function' ? level(f) : level;
  return scorePosting({ url: f.row.url, location: f.row.location, text: f.text ?? '', listedHourly: listedHourly(f.text) }, answer, { ...scorePrefs, likelihood, bank, bankIds, level: facts }).line;
}

/**
 * triageLinesFromReply(reply, { open, bankIds, bank, level, scorePrefs }) -> the reply with every answer about a sent
 * posting (open: [{ row, text }]) turned into its final TRIAGE line, the one REQS-to-TRIAGE conversion every caller of
 * the triage prompt runs before reading TRIAGE lines (tools/quality-baseline.mjs and tools/lever-ab.mjs too). A url's
 * REQS line beats its TRIAGE line; a TRIAGE-only answer is scored as a legacy answer; two deciding lines for one url both
 * stay, so the reader sees the conflict. A REQS line that does not parse, or names a url that was not sent, becomes an
 * unreadable TRIAGE line the readers count as ignored, so a url with no readable line gets no verdict and is held. Prose
 * passes through.
 */
export function triageLinesFromReply(reply, { open = [], bankIds = [], bank = [], level = null, scorePrefs = {} } = {}) {
  const lines = String(reply ?? '').split('\n');
  const byUrl = new Map(open.map((f) => [f.row?.url ?? f.url, f.row ? f : { row: f, text: f.text ?? '' }]));
  const answers = lines.map((l) => readAnswer(l));
  const withReqs = new Set(answers.filter((a) => a && !a.legacy).map((a) => a.url));
  const out = [];
  lines.forEach((raw, i) => {
    const a = answers[i];
    if (!a) {
      // The url stays on the line, so the posting's own unreadable answer counts as a strike (triage-retries).
      out.push(/^\s*REQS\b/i.test(raw) ? `TRIAGE: unreadable REQS line${namedUrl(raw) ? ` for ${namedUrl(raw)}` : ''}` : raw);
      return;
    }
    if (a.legacy && withReqs.has(a.url)) return;
    const f = byUrl.get(a.url);
    if (!f) out.push(a.legacy ? raw : `TRIAGE: unreadable REQS line for an unsent url ${a.url}`);
    else out.push(finalLine(f, a, scorePrefs, { bank, bankIds, level }));
  });
  return out.join('\n');
}

// Hosts whose postings fetch-jd reads from the ATS's public JSON API (upstream liveness-api.mjs JD_TEXT_API_ATS). Since
// career-ops 1.40.0 fetch-jd falls back to a plain GET of the posting page on every other host, so those go through
// robots.txt first.
const ATS_API_HOSTS = [
  /^(job-boards|boards)\.greenhouse\.io$/,
  /^jobs\.(eu\.)?lever\.co$/,
  /^jobs\.ashbyhq\.com$/,
  /^apply\.workable\.com$/,
  /^jobs\.smartrecruiters\.com$/,
  /^[\w-]+\.wd[\w-]*\.myworkdayjobs\.com$/,
];
const hostOf = (url) => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
};
const isAtsApiHost = (url) => ATS_API_HOSTS.some((re) => re.test(hostOf(url)));

// Returns mayFetch(url): true when fetch-jd may fetch the url now. A public ATS host always may. Any other host must pass
// robots.txt (an unreachable robots.txt refuses, as lib/robots.mjs decides), and calls to one host start at least the
// longer of the pack's request gap and the host's Crawl-delay apart.
export function createFetchGate({ robots, sleep, now, gapMs }) {
  const lastByHost = new Map();
  return async (url) => {
    if (isAtsApiHost(url)) return true;
    const verdict = await robots.check(url);
    if (!verdict.allowed) return false;
    const host = hostOf(url);
    const wait = (lastByHost.get(host) ?? -Infinity) + Math.max(gapMs, (verdict.crawlDelay ?? 0) * 1000) - now();
    if (wait > 0) await sleep(wait);
    lastByHost.set(host, now());
    return true;
  };
}

// fetch-jd exits 3 and prints `CLOSED_POSTING <evidence>` when the posting's own data says it is closed (career-ops 1.40.0).
const CLOSED_EXIT = 3;
const CLOSED_RE = /^CLOSED_POSTING\b\s*([\s\S]*)$/;

// A local:jds/<file> row: one plain file name directly in the career-ops jds/ folder, so no reference reaches a file
// outside it. A link is not followed: the text sent to the model is a file that lies in jds/ itself. '' when there is none.
const LOCAL_JD = /^local:jds\/([\w-][\w.-]*)$/;
function localJobText(root, url) {
  const name = LOCAL_JD.exec(url)?.[1];
  if (!name) return '';
  const dir = join(root, 'jds');
  const file = join(dir, name);
  try {
    if (!lstatSync(file).isFile() || dirname(realpathSync(file)) !== realpathSync(dir)) return '';
    return readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

// A refused or failed fetch gives empty text and the posting is judged on title and company alone; a closed posting
// carries `closed` (its evidence) instead. The text goes through the posting guard (lib/posting-guard.mjs) first and is
// then cut to RULE_CHARS, so a hidden or disguised line past the cut still counts as a flag; the prompt cuts it again.
// amazon.jobs has no reader in fetch-jd and no JSON-LD, so its posting text comes from the site's search.json instead.
export async function fetchPosting({ root, row, runner, mayFetch, amazon = amazonJobText }) {
  const none = { text: '', removed: { ...EMPTY_REMOVED }, flagged: [] };
  if (row.url.startsWith('local:')) {
    const { text, removed, flagged } = guardPosting(localJobText(root, row.url));
    return { text: text.slice(0, RULE_CHARS), removed, flagged };
  }
  // A job-alert row waiting for its employer posting (needs-url:<key>, merge-post alertKey) has no page to fetch.
  if (!/^https?:\/\//i.test(row.url)) return none;
  const amazonId = amazonJobId(row.url);
  if (!(await mayFetch(amazonId ? amazonSearchUrl(amazonId) : row.url))) return none;
  if (amazonId) {
    const raw = await amazon(row.url);
    if (!raw) return none;
    const { text, removed, flagged } = guardPosting(raw);
    return { text: text.slice(0, RULE_CHARS), removed, flagged };
  }
  try {
    const raw = runner(process.execPath, [join(root, 'fetch-jd.mjs'), row.url], { cwd: root, timeout: FETCH_TIMEOUT_MS });
    const { text, removed, flagged } = guardPosting(String(raw));
    return { text: text.slice(0, RULE_CHARS), removed, flagged };
  } catch (err) {
    const closed = err?.status === CLOSED_EXIT ? CLOSED_RE.exec(String(err.stdout ?? '').trim()) : null;
    return closed ? { ...none, closed: closed[1] } : none;
  }
}

// The evidence is posting text, so it is cut to one line and loses the pipe that would split the verdict line.
const expiredLine = (url, evidence) => `TRIAGE: EXPIRED | ${url} | 0.0 | ${oneLine(`posting closed: ${evidence}`.replace(/\|/g, '/'), GUARD_REASON_CHARS)}`;

// A posting the guard flagged never keeps a plain verdict: a PASS or MARGINAL line gets an `ANOMALY:` reason quoting the
// flagged line(s), which apply-triage already holds for a person (PASS becomes ANOMALY, counted MARGINAL). The score and
// verdict word are the model's; FAIL stays FAIL. Returns the lines and how many were PASS before. Daily triage holds a
// flagged posting before the call instead (preModel), so this serves the one-posting --recheck.
const GUARD_REASON_CHARS = 160;
const anomalyReason = (flags) => oneLine(`ANOMALY: posting text addresses the reader: ${flags.map((f) => `"${f}"`).join(' / ').replace(/\|/g, '/')}`, GUARD_REASON_CHARS);
// guard=cleared is the note flagged.mjs resolve leaves on a row a person read and released after the guard held it:
// from then on no guard flag holds that row again, the one they cleared or any a later edit of the posting adds. The
// flagged lines are still dropped from the text (withoutFlagged), so a one-line injection never reaches the model.
export const guardCleared = (row) => row.notes?.get('guard') === 'cleared';
// The same release covers a model ANOMALY: a cleared row's ANOMALY line, fresh from the model or back from the T1 cache,
// keeps its score and reason without the marker apply-triage keys on, so the row the student released is not sent back
// to Flagged (and on to Skipped after 14 days). Mirror: personal local/v2/scripts/daily-triage.mjs releasedVerdict.
export const releasedVerdict = (line, row) => (guardCleared(row) ? String(line).replace(/^(TRIAGE:\s*\w+\s*\|\s*\S+\s*\|\s*[\d.]+(?:\/5)?\s*\|\s*)ANOMALY:\s*/i, '$1') : line);
export function holdFlagged(lines, flagsByUrl) {
  let passed = 0;
  const out = lines.map((line) => {
    const m = VERDICT_RE.exec(line);
    const flags = m && flagsByUrl.get(m[2]);
    if (!flags?.length || m[1] === 'FAIL' || m[1] === 'SKIP' || m[1] === 'EXPIRED' || m[1] === 'BROWSER') return line;
    if (m[1] === 'PASS') passed++;
    return `TRIAGE: ${m[1]} | ${m[2]} | ${m[3]} | ${anomalyReason(flags)}`;
  });
  return { lines: out, passed };
}

// No tools are granted, so posting text cannot make the model act; the prompt travels on stdin and the call runs in an
// empty temp folder so the career-ops folder's CLAUDE.md is not loaded into every chunk. lib/headless.mjs holds that
// lockdown (--setting-sources project --strict-mcp-config and the CLAUDE.md exclusion for claude; the disabled features,
// read-only sandbox and -o answer file for codex) and records the real usage of the call in the ledger.
// Exit 127, or a shell's "No such file or directory", means the agent never ran (a missing interpreter or a moved
// install), which signing in cannot fix.
const cannotStart = (err) => err.status === 127 || /No such file or directory/i.test(String(err.stderr ?? ''));
const startFailure = (configured, err) => `${configured} could not start (${oneLine(err.stderr) || oneLine(err.message)}); check that node and ${configured} are still installed, then reinstall ${configured} or fix its install`;

// One digest reason per way a codex call fails. Exit 2 is a usage error and an unknown --disable name exits 1 with
// "Unknown feature flag" (codex-cli 0.166); signing in fixes neither.
function codexFailure(err) {
  if (err.noAnswer) return 'codex wrote no answer';
  if (cannotStart(err)) return startFailure('codex', err);
  if (err.code === 'ETIMEDOUT') return 'codex timed out after 15 minutes';
  const stderr = String(err.stderr ?? '');
  const first = oneLine(stderr.split('\n').find((l) => l.trim()) ?? '') || oneLine(err.message) || 'failed';
  const usage = err.status === 2 || /unknown feature flag/i.test(stderr);
  return usage ? `codex failed (${first}); update codex or the pack` : `codex failed (${first}); ${signInHint('codex')}`;
}

const EARLY = /\b(intern|interns|internship|internships|new grad|new graduate|new-grad|entry[- ]level|university|early[- ]career|co-?op|class of 20\d\d)\b/i;
const rowDate = (row) => row.notes.get('imported') ?? row.notes.get('posted') ?? '';
// The pick order (mirror: personal local/v2/scripts/daily-triage.mjs pickOrder): rows imported today first, so a backlog
// larger than the budget never starves the day's own rows; then early-career titles, then github-lists rows, then the
// rest, each group newest first by imported=/posted= and later file position.
export function pickOrder(rows, today = null) {
  const group = (r) => (EARLY.test(r.title) ? 0 : /^github-lists?$/i.test(r.notes.get('src') ?? '') ? 1 : 2);
  const fresh = (r) => (today && r.notes.get('imported') === today ? 0 : 1);
  return rows.map((r, i) => ({ r, i })).sort((a, b) => fresh(a.r) - fresh(b.r) || group(a.r) - group(b.r) || rowDate(b.r).localeCompare(rowDate(a.r)) || b.i - a.i).map((x) => x.r);
}

// The first `limit` Pending rows that have a title and no triage= note yet, in pickOrder; Infinity selects all of them.
export function selectUntriagedRows(dataDir, limit, today = null) {
  const rows = sectionRows(parsePipeline(readIf(join(dataDir, 'pipeline.md')) || '# Pipeline\n'), 'Pending')
    .map(({ row }) => row)
    .filter((row) => !row.notes.has('triage') && row.title);
  return pickOrder(rows, today).slice(0, limit);
}

// Pending rows this script triaged before (their url key is in the triage cache), up to `limit`: each is fetched again
// and sent only when its job text changed (T1).
export function selectRecheckRows(dataDir, cache, limit) {
  if (limit <= 0) return [];
  return sectionRows(parsePipeline(readIf(join(dataDir, 'pipeline.md')) || '# Pipeline\n'), 'Pending')
    .map(({ row }) => row)
    .filter((row) => row.notes.has('triage') && row.title && cache.has(urlKey(row.url) ?? row.url))
    .slice(0, limit);
}

// Hands the kept verdict lines to apply-triage.mjs. Returns null on success, else the one-line reason it failed.
function runApplyTriage({ lines, root, dataDir, packRoot, runner }) {
  try {
    return withTempDir('daily-triage-', (tmp) => {
      const file = join(tmp, 'verdicts.txt');
      writeFileSync(file, `${lines.join('\n')}\n`);
      runner(process.execPath, [join(packRoot, 'scripts', 'apply-triage.mjs'), file, '--root', root, '--data-dir', dataDir], { cwd: root, timeout: FETCH_TIMEOUT_MS });
      return null;
    });
  } catch (err) {
    return oneLine(err.stderr || err.message) || 'failed';
  }
}

// A schedule installed for one agent keeps passing that agent's path after config changes; only the configured agent
// runs, and the digest says to reinstall. A legacy claude path only fits when claude is the configured agent.
export function resolveTriageAgent({ config, agent, agentPath, claude, platform }) {
  const configured = config.agent ?? 'claude';
  const changed = Boolean(agent) && agent !== configured;
  const hint = changed ? [`agent changed to ${configured} since the schedule was installed; run node student/scripts/schedule.mjs install again to switch it. I'll reinstall the schedule for you, approve? Type: reinstall my schedule`] : [];
  const file = (changed ? null : agentPath) ?? (configured === 'claude' ? claude : null) ?? resolveAgentPath(configured, { platform });
  return { configured, hint, file };
}

// The model of one call: sonnet for every spend_tier, so no unattended call runs on opus; premium only raises the effort
// to high (codex effort, and the claude effort hint). Tier 'prescreen' is T2's first pass (haiku, codex low effort); it
// never makes a final score for a top or borderline row, so triage_tier_min (standard) still holds for every final score.
// A premium student's pre-screen runs at the standard tier (never below triage_tier_min). The one opus path is the
// re-check a student asks for in a session (recheckPosting below), never this function.
export function tierFor(config, tier = 'standard') {
  if (config.spend_tier === 'premium') return tier === 'prescreen' ? { model: 'sonnet', effort: 'medium', allowTop: false } : { model: 'sonnet', effort: 'high', allowTop: false };
  if (tier === 'prescreen') return { model: 'haiku', effort: 'low', allowTop: false };
  return { model: 'sonnet', effort: 'medium', allowTop: false };
}

// One call to the configured agent at the tier tierFor names. Only the pre-screen is a bulk step (lever T12); a final
// score keeps its tier's effort. A HeadlessError is unwrapped so the failure reasons below see the agent's own exit
// status and stderr.
async function callAgent({ configured, file, config, prompt, packRoot, runner, platform, dataDir, today, rows, tier = 'standard', source = 'scheduled' }) {
  try {
    const res = await runHeadless({
      agent: configured, agentPath: file, prompt, runner, platform, packRoot, dataDir, date: today, rows, source,
      step: tier === 'prescreen' ? 'triage-prescreen' : 'triage', feature: 'M1', ...tierFor(config, tier), bulk: tier === 'prescreen', tempPrefix: `daily-triage-${configured}-`,
    });
    if (configured === 'codex' && !res.text.trim()) throw Object.assign(new Error('codex wrote no answer'), { noAnswer: true });
    return res.text;
  } catch (err) {
    throw err instanceof HeadlessError && err.cause ? err.cause : err;
  }
}

const ruleLine = (url, reason) => `TRIAGE: FAIL | ${url} | 0.0 | ${oneLine(reason.replace(/\|/g, '/'), GUARD_REASON_CHARS)}`;

// Rows sharing a url key with an earlier row are dropped before any fetch (T13) and get a FAIL line naming the row they
// repeat, so they are not selected again tomorrow. Company plus title is matched after this by the shared filters
// (freeFilters), which also catch a posting already applied to on another board.
export function dedupeRows(rows) {
  const seen = new Map();
  const keep = [];
  const dupes = [];
  for (const row of rows) {
    const key = urlKey(row.url) ?? row.url;
    if (seen.has(key)) dupes.push(ruleLine(row.url, `duplicate of ${seen.get(key)} (same posting)`));
    else {
      seen.set(key, row.url);
      keep.push(row);
    }
  }
  return { keep, dupes };
}

// Ported from personal's daily-triage knownPostings/knownDuplicates: merge-post keeps every Pending row and lets a
// staged row through unless it repeats a twin it can see, so the twin already triaged, flagged, skipped, processed or in
// the tracker is caught here, before a model call, not by a second triage of one opening.
const DEAD_RE = /\bexpired=|\bexpired\b|\bclosed\b|\b404\b/i;
// Company+title, or null when the company is unknown: a card whose company was not captured never merges on a common title.
const knownKey = (company, title) => (normName(company) && normName(company) !== 'unknown' && title ? companyTitleKey(company, title) : null);
const siteOf = (url) => {
  try {
    return new URL(urlKey(url) ?? '').hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};
// A job board or alert host names no employer board, as merge-post's boardOf: a twin there never knocks out the
// employer row, or the employer row queued next to a Flagged aggregator row is lost when that row expires.
const boardOf = (url) => (isAggregatorUrl(url) ? '' : siteOf(url));
// The shared filterRows rule: the same company and title on another employer board is one opening listed twice; on the
// same board it is another opening (two reqs of one title) unless both carry one posting id (two spellings of one URL),
// and a twin with no employer board proves neither.
const samePosting = (a, b) => (urlKey(a) ?? a) === (urlKey(b) ?? b) || (postingId(a) !== null && postingId(a) === postingId(b));
export const isTwinOf = (twin, url) => twin !== url && (samePosting(twin, url) || (Boolean(boardOf(twin)) && Boolean(siteOf(url)) && boardOf(twin) !== siteOf(url)));

// A Skipped row failed as a duplicate is the copy, not the original: counted, it would fail the original once a fixed
// rule reopened it (fail-audit recheck), as a duplicate of its own copy, and both would be lost.
const DUPLICATE_REASON = /^(?:(?:rule\s+)?duplicate\b|Title pre-filter:\s*duplicate\b)/i;

// company+title -> urls of every posting known outside the untriaged batch: triaged Pending, Flagged, Skipped and
// Processed rows, and every tracker row of the current recruiting cycle (its number when it has no URL). An expired,
// closed or 404 pipeline row is left out, so a live repost of its title under a new URL is scored, and so is a row
// failed as a duplicate. A tracker row dated
// before cycleFrom is left out too: its title reopens in a new cycle, and its own URL is still caught by merge-post and
// the shared applied-URL rule.
export function knownPostings(pipelineText, applicationsText = '', { cycleFrom = '' } = {}) {
  const known = new Map();
  const add = (key, url) => key && known.set(key, [...(known.get(key) ?? []), url]);
  const doc = parsePipeline(pipelineText || '# Pipeline\n');
  for (const name of SECTION_ORDER) {
    for (const { line, row } of sectionRows(doc, name)) {
      if (name === 'Pending' && !row.notes.has('triage')) continue;
      if (DEAD_RE.test(line) || DUPLICATE_REASON.test(rowNoteEntries(line).find(([k]) => k === 'reason')?.[1] ?? '')) continue;
      add(knownKey(row.company, row.title), row.url);
    }
  }
  for (const r of parseTracker(applicationsText)) if (inCycle(r.date, cycleFrom)) add(knownKey(r.company, r.role), /^https?:\/\//.test(r.url) ? r.url : `tracker #${r.num}`);
  return known;
}

// Untriaged rows that repeat a known posting (its url under another spelling, or its company+title on another employer
// board) get a FAIL duplicate line and no model call; dropped holds the same rows for the drop log.
export function knownDuplicates(rows, known) {
  const lines = [];
  const rest = [];
  const dropped = [];
  for (const r of rows) {
    const key = knownKey(r.company, r.title);
    const twin = key ? (known.get(key) ?? []).find((u) => isTwinOf(u, r.url)) : undefined;
    if (twin) {
      lines.push(ruleLine(r.url, `duplicate of ${twin}`));
      dropped.push({ row: r, rule: 'duplicate', reason: `duplicate of ${twin}` });
    } else rest.push(r);
  }
  return { lines, rest, dropped };
}

// The ghost rule's inputs from a row's notes: reposts= (fresh-scan's repost count) and the title's age in days, from
// title_since= (the title's earliest scan date) or else posted=. A row without them, such as an alert-mail or Handshake
// row, gives 0 for each.
export function rowHistory(row, today) {
  const reposts = Number(row.notes?.get('reposts'));
  const posted = Date.parse(`${row.notes?.get('title_since') ?? row.notes?.get('posted') ?? (postedSegment(row) || '')}T00:00:00Z`);
  const now = Date.parse(`${today ?? ''}T00:00:00Z`);
  const ageDays = Number.isFinite(posted) && Number.isFinite(now) ? Math.max(0, Math.round((now - posted) / 86400000)) : 0;
  return { repostCount: Number.isInteger(reposts) && reposts > 0 ? reposts : 0, ageDays };
}

// The cache is keyed by url key, so a cached verdict may name another spelling of this row's url (with or without
// ?gh_src=); apply-triage matches the raw url, so the line names this row's url or the row would never be triaged.
export const withUrl = (line, url) => String(line).replace(/^(TRIAGE:\s*\w+\s*\|\s*)\S+/, (_, head) => `${head}${url}`);

// The free rules on one posting split by how sure they are (Mirror: personal local/v2/scripts/daily-triage.mjs
// freeRuleSplit): the job-text rules (jdRuleHits: closed, years, degree, location, never and must-have words) and the
// shared rules (ruleHits: work mode, seniority, language, grad window, work authorization, pay, agency, sponsorship), plus
// the prefilter's unclear title level (titleLevel) as a hint only.
// fail is the first clear hit, which fails the posting with no model call: { reason (the FAIL reason), rule and
// dropReason (the drop log's) }; with none, hints holds every unclear hit, which goes to the model with the posting.
// text '' runs only the rules on the row's own cells.
export function freeRuleSplit(row, text, { student = {}, profile = null, earlyCareer = null, titleExclude = [] } = {}) {
  const jd = text ? jdRuleHits({ text, location: row.location }, student) : [];
  const jdClear = jd.find((h) => h.clear);
  if (jdClear) return { fail: { reason: `rule ${jdClear.rule}`, rule: `jd-${jdClear.rule}`, dropReason: `rule ${jdClear.rule}` }, hints: [] };
  const shared = profile ? ruleHits({ ...row, text: text ?? '' }, profile) : [];
  const sharedClear = shared.find((h) => h.clear);
  if (sharedClear) return { fail: { reason: `rule ${sharedClear.rule}: ${sharedClear.reason}`, rule: sharedClear.rule, dropReason: sharedClear.reason }, hints: [] };
  // A title level the prefilter left to triage (a manager or lead title, a level ladder, a PhD title) rides along as a
  // hint, unless the shared seniority rule already flagged the title.
  const level = titleLevel(row.title);
  const title = level && !level.clear && !shared.some((h) => h.rule === 'seniority') ? [{ rule: 'title level', reason: level.reason, clear: false }] : [];
  // A title the preset's early_career pattern misses (earlyCareer) is a hint too, never a drop (earlyCareerHint).
  const early = title.length ? null : earlyCareerHint(row, earlyCareer);
  // A preset exclude word next to an engineering word, which the prefilter kept for triage (excludeHint).
  const excluded = excludeHint(row, titleExclude);
  return { fail: null, hints: [...jd, ...shared, ...title, ...(early ? [early] : []), ...(excluded ? [excluded] : [])] };
}

// The text the triage cache keys a posting on: its job text, plus the free-rule hint it was sent with, so a verdict the
// model gave without a hint is not reused once a rule flags the posting (and the other way round).
export const cacheText = (text, hint = '') => (hint ? `${text}\n\n${hint}` : text);

// Free rules on fetched postings: job-text rules, the posting guard, the text-hash cache (T1) and, with T16 on, scam
// rules. Only a clear hit (freeRuleSplit, riskSplit) fails a posting with no call; an unclear one rides on the posting
// as `hint` (freeRuleHint) into the model's prompt, and the model's verdict stands. Returns the lines decided without a
// call, the postings still to send, and clear risk hits to apply after the call when T16 is off. A recheck row (already
// triaged) with no text, an unchanged text or a guard flag keeps its verdict and gets no line. A posting the guard
// flagged is held for a person (a PASS 0.0 line with an `ANOMALY:` reason, which apply-triage sends to Flagged) before
// any call, so no model call is paid for a row that is held anyway; a row a person released (guardCleared) is sent
// without the flagged lines. An Easy Apply card (cardPosting) has no text: the guard and the scam rules read its cells.
export function preModel(open, { student, cache, t1On, t16On, recheck = new Set(), today = null, profile = null, bank = null, earlyCareer = null, titleExclude = [] }) {
  const decided = [];
  const send = [];
  const riskAfter = new Map();
  const drops = [];
  for (let f of open) {
    const again = recheck.has(f.row.url);
    if (again && !f.text) continue;
    const free = freeRuleSplit(f.row, f.text ?? '', { student, profile, earlyCareer, titleExclude });
    if (free.fail) {
      decided.push(ruleLine(f.row.url, free.fail.reason));
      drops.push({ row: f.row, rule: free.fail.rule, reason: free.fail.dropReason });
      continue;
    }
    if (f.flagged?.length && !guardCleared(f.row)) {
      if (!again) decided.push(`TRIAGE: PASS | ${f.row.url} | 0.0 | ${anomalyReason(f.flagged)}`);
      continue;
    }
    if (f.flagged?.length) f = { ...f, text: withoutFlagged(f.text, f.flagged), flagged: [] };
    // No job text: no model call, so no requirement list is invented for it; the neutral fit marks it fit unknown and
    // rank-queue ranks it below every scored row.
    if (!f.text?.trim() && !f.card) {
      if (!again) decided.push(`TRIAGE: PASS | ${f.row.url} | ${NEUTRAL_FIT.toFixed(1)} | ${FIT_UNKNOWN_REASON}`);
      continue;
    }
    const readText = f.card ? f.card.text : f.text;
    const risks = readText ? riskRules({ text: readText, company: f.card ? f.card.cells.company : f.row.company, ...rowHistory(f.row, today) }) : [];
    const risk = riskSplit(risks, readText);
    // A hint can quote the row's title, so a card's hints are read from the cells the model gets.
    const hints = f.card ? freeRuleSplit({ ...f.row, ...f.card.cells }, '', { student, profile, earlyCareer, titleExclude }).hints : free.hints;
    const hint = freeRuleHint([...hints, ...risk.hits]);
    const cached = t1On && f.text ? cacheStatus(cache, f.row.url, cacheText(f.text, hint), bank) : { state: 'new' };
    if (cached.state === 'unchanged') {
      // A verdict cached before modelVerdict existed may be a model SKIP, EXPIRED or BROWSER; it is read as PASS too.
      if (!again) decided.push(releasedVerdict(cachedModelLine(withUrl(cached.verdict, f.row.url)), f.row));
      continue;
    }
    if (risk.clear && t16On) {
      decided.push(ruleLine(f.row.url, riskReason(risks)));
      drops.push({ row: f.row, rule: 'scam-or-ghost', reason: riskReason(risks) });
      continue;
    }
    if (risk.clear) riskAfter.set(f.row.url, risks);
    send.push(hint ? { ...f, hint } : f);
  }
  return { decided, send, riskAfter, drops };
}

// The clear free rules preModel fails a posting on before any model call (freeRuleSplit: the job-text rules and the
// shared rules), as one check with the given config: the FAIL reason preModel would write for this posting, or null. An
// unclear hit gives null: triage sends that posting to the model. fail-audit apply runs it before it returns a WRONG row,
// so a person's or model's second look never overrides a clear rule, and recheck runs it to reopen a row only unclear
// rules failed. Mirror: personal local/v2/scripts/daily-triage.mjs ruleFailReason.
export function ruleFailReason(config) {
  const student = studentFromConfig(config ?? {});
  const { profile } = prefsFromConfig(config ?? {});
  return (row, text) => freeRuleSplit(row, text, { student, profile }).fail?.reason ?? null;
}

// T16 off: a clear posting-risk hit (riskSplit) turns the model's verdict for that url into a FAIL naming rule scam; an
// unclear one went to the model as a hint, and the model's verdict stands.
export function applyRiskAfter(lines, riskAfter) {
  return lines.map((line) => {
    const m = VERDICT_RE.exec(line);
    const risks = m && riskAfter.get(m[2]);
    return risks ? ruleLine(m[2], riskReason(risks)) : line;
  });
}

// The one-line digest reason for a failed call.
function agentFailure(configured, err) {
  if (configured === 'codex') return codexFailure(err);
  if (cannotStart(err)) return startFailure('claude', err);
  // A usage-limit or sign-in reply can arrive as is_error JSON on stdout with a non-zero exit; its text is the reason.
  const reported = err?.stdout ? parseClaude(String(err.stdout)).error : undefined;
  const reason = oneLine(reported) || oneLine(err.stderr) || (err.code === 'ETIMEDOUT' ? 'claude timed out after 15 minutes' : oneLine(err.message)) || 'claude failed';
  return `${reason}; ${signInHint('claude')}; the scheduled call ignores your Claude settings (--setting-sources project --strict-mcp-config in an empty folder): see docs/usage-cost.md`;
}

// Why today's run sends nothing, or null when it may send rows. A failed scheduled chunk ends the day's scheduled
// triage so a sign-in or timeout failure is not repeated by every rerun; its rows go out again on a later day. It does
// not stop triage the student asks for in a session (source session): that is the documented re-run after the student
// fixed the sign-in or saw the digest say the scheduled triage was skipped.
// A first-run source reads the one-time first-run budget and every first-run row sent so far, in place of today's daily budget.
function budgetGate({ config, dataDir, today, source = 'scheduled' }) {
  const firstRun = source === 'first-run';
  const { daily: dailyBudget, firstRun: firstBudget, calibration } = resolveTriageBudget(config);
  const usage = readTriageUsage(dataDir, today);
  if (firstRun) {
    const left = rowsLeft(firstBudget, usage.firstRun);
    const stop = firstBudget === 0 ? 'first-run triage off (first-run budget 0)' : left === 0 ? `first-run triage: budget of ${firstBudget} rows already used (${usage.firstRun} sent); the daily run scores the rest` : null;
    return { daily: firstBudget, calibration, left, stop };
  }
  const daily = dailyBudget;
  const left = rowsLeft(daily, usage.today);
  let stop = null;
  if (daily === 0) stop = 'daily triage off (triage budget 0)';
  else if (usage.stoppedToday && source === 'scheduled') stop = 'daily triage stopped earlier today after a failure; the next run is tomorrow';
  else if (left === 0) stop = `daily triage: budget of ${daily} rows already used today (${usage.today} sent); the next run is tomorrow`;
  return { daily, calibration, left, stop };
}

// How many agent calls today's budget allows, for the child timeout in scheduled.mjs. 0 when triage is off or stopped.
// With T2 on each chunk makes two calls (the pre-screen and the standard-tier re-check).
export function plannedChunks({ config, dataDir, today, levers = leverOpts() }) {
  const { left, stop } = budgetGate({ config, dataDir, today });
  if (stop) return 0;
  const chunks = Math.ceil(Math.min(left, selectUntriagedRows(dataDir, Infinity).length) / chunkRows(levers));
  return resolveLever('T2', levers).on ? chunks * 2 : chunks;
}

// Rows per agent call: the batch_size lever's tested value when it passed, else CHUNK_ROWS.
export function chunkRows(levers = leverOpts()) {
  const n = Number(resolveLever('batch_size', levers).value);
  return resolveLever('batch_size', levers).on && Number.isInteger(n) && n > 0 ? n : CHUNK_ROWS;
}

// The job text one posting sends to the model: trimmed to `words` with jd_trim on, else the section-aware trim to
// JD_CHARS (lib/shared/job-score.mjs trimJobText keeps the requirement sections of a long posting).
export const modelText = (text, words = null) => (words && text ? trimJobText(text, { words }) : trimSections(String(text ?? ''), JD_CHARS));
export const FIT_UNKNOWN_REASON = 'fit unknown (no job text)';
// The most rows one hourly run sends; they count against triage_budget.daily through the same ledger.
export const HOURLY_LIMIT = 20;

// Words of job text sent per posting with jd_trim on, or null when the lever is off (the text is cut at JD_CHARS only).
export function trimWords(levers = leverOpts()) {
  const r = resolveLever('jd_trim', levers);
  const n = Number(r.value);
  return r.on ? (Number.isInteger(n) && n > 0 ? n : TRIM_WORDS) : null;
}

const MINUTE_MS = 60 * 1000;
// Worst case per chunk is one agent call at its timeout plus a full chunk of fetches at theirs; 10 minutes of margin cover
// apply-triage and startup, and the cap keeps the child inside run_lock_hours so a later run is not locked out.
// WORST_CHUNK_MS is the same worst case for one chunk: daily-triage stops starting chunks that could not end by its deadline.
export const WORST_CHUNK_MS = AGENT_TIMEOUT_MS + CHUNK_ROWS * FETCH_TIMEOUT_MS;
// A chunk larger than CHUNK_ROWS (batch_size) adds its extra fetches; T2 adds its second agent call.
const worstChunkMs = (rows, levers) => WORST_CHUNK_MS + Math.max(0, rows - CHUNK_ROWS) * FETCH_TIMEOUT_MS + (resolveLever('T2', levers).on ? AGENT_TIMEOUT_MS : 0);
export function triageChildTimeoutMs({ chunks, runLockHours }) {
  const wanted = chunks * (AGENT_TIMEOUT_MS + CHUNK_ROWS * FETCH_TIMEOUT_MS) + 10 * MINUTE_MS;
  // A tight run_lock_hours must still give a whole, positive timeout: 0 would mean no limit and a negative or fractional
  // value makes execFileSync throw before it starts the child.
  return Math.max(10 * MINUTE_MS, Math.floor(Math.min(Math.max(60 * MINUTE_MS, wanted), runLockHours * 60 * MINUTE_MS - 30 * MINUTE_MS)));
}

// One chunk: fetch, one agent call, apply. A call that started has spent tokens whether it worked or not, so its rows go
// in the ledger as sent (a spawn error or an agent that could not start spent none). A closed posting is not sent: it
// gets an EXPIRED line applied with the model's verdicts, and a chunk of closed postings only makes no call at all.
// Fetches run one at a time so the same-host gap holds. Returns the counts and `sent` (rows sent to the agent), or a
// failure { kind, reason }.
// Fetches the chunk's postings and runs the free rules; returns the rows still bound for the model and the lines decided
// without one.
// The guarded text of each fetched posting is kept in data/jds (lib/jd-store.mjs), where fill-plan reads it for the
// tailored resume and the cover letter instead of fetching the posting again.
// The merged presets' early_career pattern, or null with no presets.
const earlyCareerOf = (config) => (config?.presets?.length ? (loadMerged(config.presets)?.early_career ?? null) : null);
const titleExcludeOf = (config) => (config?.presets?.length ? (loadMerged(config.presets)?.title_rules?.exclude ?? []) : []);

async function prepareChunk({ chunk, config, root, dataDir, runner, mayFetch, cache, recheck, today, levers, bank, isCard }) {
  const fetched = [];
  for (const row of chunk) fetched.push(isCard(row) ? cardPosting(row) : { row, ...(await fetchPosting({ root, row, runner, mayFetch })) });
  // The saved copy leaves out the lines the guard flagged; the row still carries them for the hold below.
  for (const f of fetched) if (f.text?.trim() && dataDir) saveJd(dataDir, f.row.url, f.flagged?.length ? withoutFlagged(f.text, f.flagged) : f.text);
  const closed = fetched.filter((f) => f.closed !== undefined).map((f) => expiredLine(f.row.url, f.closed));
  const pre = preModel(fetched.filter((f) => f.closed === undefined), { student: studentFromConfig(config), cache, t1On: resolveLever('T1', levers).on, t16On: resolveLever('T16', levers).on, recheck, today, profile: prefsFromConfig(config).profile, bank: bank?.fingerprint ?? null, earlyCareer: earlyCareerOf(config), titleExclude: titleExcludeOf(config) });
  const closedDrops = fetched.filter((f) => f.closed !== undefined).map((f) => ({ row: f.row, rule: 'closed', reason: 'posting closed' }));
  if (dataDir) await appendDrops(dataDir, today, [...closedDrops, ...pre.drops]);
  const guard = { removed: fetched.reduce((acc, f) => addRemoved(acc, f.removed), {}), flagged: fetched.filter((f) => f.flagged.length).length };
  return { pre, open: pre.send, expired: [...closed, ...pre.decided], guard };
}

// Applies the verdicts and, when that worked, caches each sent row's verdict by its job-text hash.
async function finishChunk({ expired, open, lines, passed, ignored, guard, apply, record, dataDir, today, bank }) {
  const reason = apply([...lines, ...expired]);
  await record(reason ? 'failed' : 'ok');
  if (reason) return { failure: { kind: 'apply', reason }, sent: open.length };
  const byUrl = new Map(lines.map((l) => [VERDICT_RE.exec(l)?.[2], l]));
  await recordCache(dataDir, open.filter((f) => f.text && byUrl.has(f.row.url)).map((f) => ({ url: f.row.url, text: cacheText(f.text, f.hint), verdict: byUrl.get(f.row.url), bank: bank?.fingerprint ?? '' })), today);
  return { triaged: lines.length + expired.length, passed, ignored, guard, sent: open.length };
}

// Per-url count of unreadable answers (lib/shared/triage-retries.mjs); null without a data dir (no store to keep).
const retriesFile = (dataDir) => (dataDir ? join(dataDir, 'triage-retries.json') : null);

async function triageChunk({ chunk, configured, file, config, root, dataDir, packRoot, today, runner, platform, mayFetch, cache, recheck, levers, bank, isCard, source = 'scheduled' }) {
  const prepared = await prepareChunk({ chunk, config, root, dataDir, runner, mayFetch, cache, recheck, today, levers, bank, isCard });
  const { pre, guard } = prepared;
  // A posting whose answer was unreadable on UNREADABLE_LIMIT runs gets a held line (Flagged, for a person) and no call.
  // A recheck row keeps its verdict and a row a person released from Flagged (guard=cleared) is sent again.
  const retries = retriesFile(dataDir) ? readRetries(retriesFile(dataDir)) : {};
  const held = (f) => !recheck?.has(f.row.url) && !guardCleared(f.row) && overLimit(retries, f.row.url);
  const open = prepared.open.filter((f) => !held(f));
  const expired = [...prepared.expired, ...prepared.open.filter(held).map((f) => heldLine(f.row.url, retries))];
  // A chunk of unchanged rechecks decides nothing, so apply-triage is not started for it.
  const apply = (lines) => (lines.length ? runApplyTriage({ lines, root, dataDir, packRoot, runner }) : null);
  if (!open.length) {
    const reason = apply(expired);
    return reason ? { failure: { kind: 'apply', reason }, sent: 0 } : { triaged: expired.length, passed: 0, ignored: 0, guard, sent: 0 };
  }
  const words = trimWords(levers);
  const cardText = (card) => `(no job text: score from company, title and location only; LinkedIn Easy Apply card posted ${card.postedAt})`;
  const bodyOf = ({ row, text, card }) => (card
    ? { ...card.cells, payListed: false, text: cardText(card), card: true }
    : { company: row.company, title: row.title, location: row.location, payListed: Boolean(parsePay(text ?? '')), text: modelText(text, words) });
  const postingsOf = (list) => list.map((f) => ({ url: f.row.url, ...bodyOf(f), ...(f.hint ? { hint: f.hint } : {}) }));
  const brief = readIf(join(root, 'modes', '_brief.md'));
  const twoStep = resolveLever('T2', levers).on;
  const student = studentFromConfig(config);
  const convert = { open, bank: bank?.records ?? [], bankIds: bank?.ids ?? [], level: (f) => levelFacts({ text: f.text ?? '', title: f.row.title }, student), scorePrefs: prefsFromConfig(config).score };
  // Each reply is turned into final TRIAGE lines (triageLinesFromReply) before any reader sees it.
  // The token ledger knows only scheduled and session; a first-run call is a session call there.
  const callSource = source === 'first-run' ? 'session' : source;
  const call = async (list, tier) => triageLinesFromReply(await callAgent({ configured, file, config, prompt: buildPrompt({ brief, bullets: bank?.records ?? bank?.bullets ?? [], education: bank?.education ?? [], postings: postingsOf(list) }), packRoot, runner, platform, dataDir, today, rows: list.length, tier, source: callSource }), convert);
  const record = (outcome) => appendTriageUsage(dataDir, { date: today, source, rows: open.length, outcome });
  let output;
  try {
    output = await call(open, twoStep ? 'prescreen' : 'standard');
  } catch (err) {
    // An empty answer spent the call but is not a sign-in or timeout failure, so it must not end the day's scheduled triage.
    const sent = err.code !== 'ENOENT' && !cannotStart(err);
    if (sent) await record(err.noAnswer ? 'ok' : 'failed');
    return { failure: { kind: 'call', reason: agentFailure(configured, err) }, sent: sent ? open.length : 0 };
  }
  const kept = filterVerdicts(output, new Set(open.map((f) => f.row.url)));
  const { ignored } = kept;
  // Strikes come from this first answer (a failed standard-tier re-check is the call's failure, not the posting's), only
  // where the answer for that posting was bad (lib/shared/triage-retries.mjs strikeUrls); recheck rows never count.
  if (retriesFile(dataDir)) {
    const read = kept.lines.map((l) => VERDICT_RE.exec(l)?.[2]).filter(Boolean);
    const unreadable = String(output).split('\n').map((l) => /^TRIAGE: unreadable REQS line for (\S+)$/.exec(l.trim())?.[1] ?? (VERDICT_RE.test(l.trim()) ? '' : namedUrl(l))).filter(Boolean);
    const sent = open.map((f) => f.row.url).filter((u) => !recheck?.has(u));
    recordAnswers(retriesFile(dataDir), { read, strikes: strikeUrls({ sent, read, unreadable, conflicts: kept.conflicts }), today });
  }
  // Two lines for one url may be a line forged from another posting's text: counted with the flagged postings, left untriaged.
  guard.flagged += kept.conflicts.length;
  const scored = twoStep ? await finalScores({ lines: kept.lines, open, call }) : kept.lines;
  const sentOf = new Map(open.map((f) => [f.row.url, f]));
  const lines = applyRiskAfter(scored, pre.riskAfter).map((l) => {
    const f = sentOf.get(VERDICT_RE.exec(l)?.[2]);
    if (!f) return l;
    const released = releasedVerdict(l, f.row);
    return f.card ? cardVerdict(released) : released;
  });
  // PASS verdicts are counted after applyRiskAfter turned risky ones into FAIL.
  const passed = lines.filter((l) => VERDICT_RE.exec(l)?.[1] === 'PASS').length;
  // A refusal, limit or login message arrives as prose with exit 0; counting it as a good chunk would send every later chunk too.
  if (!lines.length) {
    await record('failed');
    const reason = !kept.lines.length && kept.conflicts.length ? `${configured} gave more than one verdict line for ${kept.conflicts.length} posting(s) and none for the rest; they stay untriaged` : kept.lines.length ? `the standard-tier re-check scored none of the ${kept.lines.length} pre-screened top or borderline rows; they stay untriaged` : `${configured} answered with no verdict lines (${oneLine(output) || 'empty answer'})`;
    return { failure: { kind: 'call', reason }, sent: open.length };
  }
  return finishChunk({ expired, open, lines, passed, ignored, guard, apply, record, dataDir, today, bank });
}

/**
 * The free-rule split and the scoring call daily triage makes, for a caller that re-judges rows outside a triage run
 * (fail-audit judge): judgeSplit(row, text) is freeRuleSplit with this config's rules, and score(open) sends
 * [{ row, text, hint? }] in one call at the standard tier (sonnet, never opus) on the configured agent and returns its
 * final TRIAGE lines. A failed call throws, with the agent's own error.
 */
export function triageScorer({ config, root, dataDir, packRoot, today, runner = defaultRunner, platform = process.platform, agentPath = null, source = 'scheduled' }) {
  const { configured, file } = resolveTriageAgent({ config, agent: null, agentPath, claude: null, platform });
  const prefs = prefsFromConfig(config);
  const student = studentFromConfig(config);
  const bank = triageBank(root, dataDir, prefs.score, levelKey(config, prefs));
  const rules = { student, profile: prefs.profile, earlyCareer: earlyCareerOf(config), titleExclude: titleExcludeOf(config) };
  const brief = readIf(join(root, 'modes', '_brief.md'));
  const score = async (open) => {
    const postings = open.map(({ row, text, hint }) => ({ url: row.url, company: row.company, title: row.title, location: row.location, payListed: Boolean(parsePay(text ?? '')), text: modelText(text), ...(hint ? { hint } : {}) }));
    const convert = { open, bank: bank.records, bankIds: bank.ids, level: (f) => levelFacts({ text: f.text ?? '', title: f.row.title }, student), scorePrefs: prefs.score };
    const reply = await callAgent({ configured, file, config, prompt: buildPrompt({ brief, bullets: bank.records, education: bank.education, postings }), packRoot, runner, platform, dataDir, today, rows: open.length, tier: 'standard', source });
    return triageLinesFromReply(reply, convert);
  };
  return { configured, file, judgeSplit: (row, text) => freeRuleSplit(row, text, rules), score };
}

// Chunks run one after another; the digest gets a progress line after each so a parent kill keeps the counts so far.
// A chunk that could not finish before the deadline is not started: killing the process mid-call would lose the
// chunk's ledger row while its agent call kept spending.
async function runChunks({ chunks, note, deadline, now, ...ctx }) {
  const run = { triaged: 0, passed: 0, ignored: 0, sent: 0, failure: null, timeLimit: null };
  for (const [i, chunk] of chunks.entries()) {
    if (deadline !== null && now() + worstChunkMs(chunk.length, ctx.levers) > deadline) {
      run.timeLimit = { chunk: i + 1, rowsLeft: chunks.slice(i).reduce((n, c) => n + c.length, 0) };
      break;
    }
    const result = await triageChunk({ chunk, ...ctx });
    run.sent += result.sent;
    if (result.failure) {
      run.failure = { ...result.failure, chunk: i + 1, rowsLeft: chunks.slice(i).reduce((n, c) => n + c.length, 0) };
      break;
    }
    for (const k of ['triaged', 'passed', 'ignored']) run[k] += result[k];
    const cleaned = removedTotal(result.guard.removed);
    const guardLine = cleaned || result.guard.flagged ? [`daily triage posting guard: changed ${cleaned}${cleaned ? ` (${removedSummary(result.guard.removed)})` : ''}, flagged ${result.guard.flagged} posting(s)`] : [];
    note([`daily triage chunk ${i + 1} of ${chunks.length}: triaged ${result.triaged}, passed ${result.passed}, ignored ${result.ignored}`, ...guardLine]);
  }
  return run;
}

const failureText = ({ kind, reason }) => (kind === 'apply' ? `could not apply its verdicts: ${reason}` : reason);

const topOrBorderline = (line) => {
  const m = VERDICT_RE.exec(line);
  return Boolean(m && (m[1] === 'PASS' || m[1] === 'MARGINAL'));
};

// T2's two halves, shared with tools/lever-ab.mjs so the A/B measures the shipped procedure: the urls of the PASS and
// MARGINAL pre-screen lines (sent again, alone, to the standard tier), and the merge that keeps FAIL lines, takes the
// standard tier's line for each re-checked url and drops a re-checked url it did not score.
export const recheckUrls = (lines) => new Set(lines.filter(topOrBorderline).map((l) => VERDICT_RE.exec(l)[2]));
export const mergeRecheck = (lines, byUrl) => lines.map((l) => (topOrBorderline(l) ? byUrl.get(VERDICT_RE.exec(l)[2]) : l)).filter(Boolean);

// T2: after the cheap pre-screen of all rows, the standard tier makes the final score of every PASS and MARGINAL row, so
// the standard model sees only the rows whose verdict matters most. A top or borderline row the standard tier did not
// score (a failed or partial re-check) has no final score and stays untriaged for a later run; FAIL lines stand.
async function finalScores({ lines, open, call }) {
  const urls = recheckUrls(lines);
  if (!urls.size) return lines;
  let byUrl = new Map();
  try {
    const second = filterVerdicts(await call(open.filter((f) => urls.has(f.row.url)), 'standard'), urls);
    byUrl = new Map(second.lines.map((l) => [VERDICT_RE.exec(l)[2], l]));
  } catch {
    // byUrl stays empty: every top or borderline row waits for a later run, and the re-check's ledger row is written.
  }
  return mergeRecheck(lines, byUrl);
}

// The rows sent per run are the student's own triage budget (lib/triage-budget.mjs): 100 unless the student chose another
// number or "all", minus the rows already sent today. `deadline` is an epoch-ms time (null for none) that a chunk must be
// able to finish before; `now` is the clock it is compared with.
// `robots` (a lib/robots.mjs checker) and `sleep` serve the robots.txt check and same-host gap before each fetch-jd call.
// onRequest is triage the student asks for in a session (modes/daily-run.md "Triage on request"): it runs under any
// automation value, on the same budget, tier and line form as the scheduled run, so session and scheduled scores share
// one scale, and its ledger rows say session. It is refused inside the scheduled run or a headless batch.
// firstRun is the interview's first scoring (interview/interview.md): the same run as onRequest, against the one-time
// first-run budget, with ledger rows that say first-run, so the first top 10 is on the scale every later day uses.
export async function dailyTriage({ root, dataDir, packRoot, today, runner = defaultRunner, agent = null, agentPath = null, claude = null, platform = process.platform, say = () => {}, deadline = null, now = Date.now, robots = createRobotsChecker(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), onRequest = false, firstRun = false, limit = null, env = process.env, feedback = null }) {
  const asked = onRequest || firstRun;
  if (asked && unattended(env)) {
    say(ON_REQUEST_REFUSAL);
    return { ran: false };
  }
  const config = await loadStudentConfig({ root });
  if (!asked && config?.automation !== 'scheduled-discovery-plus-triage') {
    say('daily-triage: automation is not scheduled-discovery-plus-triage; nothing to do');
    return { ran: false };
  }
  const { configured, hint, file } = resolveTriageAgent({ config, agent, agentPath, claude, platform });
  // The agent-changed hint is written once, with the first line of the run.
  let pendingHint = hint;
  const note = (lines) => {
    const all = [...pendingHint, ...lines];
    pendingHint = [];
    appendDigestLines({ dataDir, today, heading: 'Daily triage', lines: all });
    for (const l of all) say(l);
  };
  // Ledger rows are written after each chunk's call returns, so a second run started now would re-select the rows of a
  // chunk in flight and send them twice. The lock holds for the whole run; a stale lock from a dead process is reclaimed.
  mkdirSync(dataDir, { recursive: true });
  let lock;
  try {
    lock = await acquireLock(join(dataDir, '.student-triage'), { timeoutMs: 0 });
  } catch (err) {
    if (!(err instanceof LockTimeoutError)) throw err;
    note(['daily triage: another triage is running; skipped']);
    return { ran: false };
  }
  let result;
  try {
    const mayFetch = createFetchGate({ robots, sleep, now, gapMs: effectiveLimits(config).values.request_gap_ms });
    const levers = leverOpts(packRoot, root);
    result = await triageToday({ config, configured, file, note, root, dataDir, packRoot, today, runner, platform, deadline, now, mayFetch, levers, limit, source: firstRun ? 'first-run' : onRequest ? 'session' : 'scheduled' });
  } finally {
    lock.release();
  }
  // A student whose automation runs no scheduled triage gets the weekly false-drop sample and fail-audit re-judge here,
  // after a triage they asked for, when each is due (scripts/weekly-feedback.mjs); the scheduled run does both otherwise.
  // The steps write their own digest lines, so they are only printed here.
  if (onRequest && result?.ran && config?.automation !== 'scheduled-discovery-plus-triage') {
    const run = feedback ?? (await import('./weekly-feedback.mjs')).weeklyFeedback;
    const fb = await run({ root, dataDir, packRoot, config, today, agentPath: agentPath ?? claude ?? null });
    for (const l of fb.lines) say(l);
  }
  return result;
}

// The free filters before any fetch: T13's url duplicates, then the shared filters with the tracker (company and title
// duplicates, already applied on any board, in-process and recently rejected companies held) and the title, location and
// company-name rules. Held rows stay untriaged and out of today's selection, so they spend no budget. Returns the rows
// to fetch (at most `left`), FAIL lines for the dropped rows and the drop-log entries. A Handshake search row noted
// check=url waits the same way, out of the selection with no verdict, until it carries the posting's own link
// (waitingUrl counts them).
export function freeFilters({ config, root, dataDir, today, left, levers }) {
  const untriaged = selectUntriagedRows(dataDir, Infinity, today);
  // A list short link no merge has expanded yet waits for the next merge, so it is not judged on its title alone (FD-1).
  const all = untriaged.filter((row) => !awaitsHandshakeLink(row) && !awaitsExpansion(row));
  const t13 = resolveLever('T13', levers).on ? dedupeRows(all) : { keep: all, dupes: [] };
  const keyOf = keyOfFromConfig(config);
  const exempt = new Set(Object.keys(config.rank?.company_caps ?? {}).map(keyOf));
  const cycleFrom = cycleStart(today, recruitingCycleStart(config));
  const index = trackerIndex(parseTracker(readIf(join(dataDir, 'applications.md'))), { today, keyOf, urlKeyOf: (u) => urlKey(u) ?? u, exempt, cycleFrom, holdExempt: config.rank?.hold_exempt ?? [], reapply: reapplyHolds(readStore(dataDir), today) });
  const { profile } = prefsFromConfig(config);
  const known = knownDuplicates(t13.keep, knownPostings(readIf(join(dataDir, 'pipeline.md')), readIf(join(dataDir, 'applications.md')), { cycleFrom }));
  const res = filterRows(known.rest, { profile, index, keyOf, urlKeyOf: (u) => urlKey(u) ?? u });
  const keep = res.kept.slice(0, Math.max(0, left));
  const failLines = [...t13.dupes, ...known.lines, ...res.dropped.map((d) => ruleLine(d.row.url, `rule ${d.rule}: ${d.reason}`))];
  const t13Drops = t13.dupes.map((l) => {
    const m = VERDICT_RE.exec(l);
    const row = all.find((r) => r.url === m?.[2]) ?? { url: m?.[2] ?? '', company: '', title: '' };
    return { row, rule: 'duplicate', reason: m?.[4] ?? 'duplicate' };
  });
  return { keep, selected: keep, failLines, drops: [...t13Drops, ...known.dropped, ...res.dropped, ...res.held], heldCount: res.held.length, waitingUrl: untriaged.length - all.length };
}

async function triageToday({ config, configured, file, note, root, dataDir, packRoot, today, runner, platform, deadline, now, mayFetch, levers, limit = null, source }) {
  const firstRun = source === 'first-run';
  const gate = budgetGate({ config, dataDir, today, source });
  const { daily, calibration, stop } = gate;
  // An hourly run (--limit) sends at most `limit` rows, still inside today's budget.
  const left = Number.isInteger(limit) && limit > 0 ? Math.min(gate.left, limit) : gate.left;
  // Rows sent come from the ledger after this run's chunks are written to it.
  const costLine = (rows) => {
    const usage = readTriageUsage(dataDir, today);
    const sent = firstRun ? `${usage.firstRun} first-run rows sent (counted against the first-run budget of ${daily})` : `${usage.today} rows sent today (counted against the budget of ${daily})`;
    return `daily triage cost: ${sent}; ${formatCostLine({ agent: configured, plan: config.plan, rows, spendTier: config.spend_tier, calibration })}`;
  };
  if (stop) {
    note([stop]);
    return { ran: false };
  }
  const pre = freeFilters({ config, root, dataDir, today, left, levers });
  const { keep, selected } = pre;
  const dupes = pre.failLines;
  if (pre.drops.length) await appendDrops(dataDir, today, pre.drops);
  if (dupes.length) {
    const reason = runApplyTriage({ lines: dupes, root, dataDir, packRoot, runner });
    note([reason ? `daily triage could not apply duplicate lines: ${reason}` : `daily triage: ${dupes.length} row(s) failed by free filters before any fetch (duplicates, already applied, hard preferences)`]);
  }
  if (pre.heldCount) note([`daily triage: ${pre.heldCount} row(s) held at companies you are in process with or were recently rejected by`]);
  if (pre.waitingUrl) note([`daily triage: ${pre.waitingUrl} Handshake row(s) noted check=url wait for their own joinhandshake.com/jobs/<id> link; open the search and put the posting's link on the row`]);
  const cache = await loadCache(dataDir);
  const rechecks = resolveLever('T1', levers).on && limit === null ? selectRecheckRows(dataDir, cache, left - selected.length) : [];
  const rows = [...keep, ...rechecks];
  if (!rows.length) {
    note(['daily triage: triaged 0, passed 0, ignored 0 (no untriaged Pending rows)', costLine(0)]);
    return { ran: true, triaged: 0 };
  }
  if (!file) {
    note([`daily triage skipped: ${configured} was not found; install it and ${signInHint(configured)}, then I'll reinstall the schedule (node student/scripts/schedule.mjs install), approve? Type: reinstall my schedule`]);
    return { ran: false };
  }
  const size = chunkRows(levers);
  const chunks = Array.from({ length: Math.ceil(rows.length / size) }, (_, i) => rows.slice(i * size, (i + 1) * size));
  const recheck = new Set(rechecks.map((r) => r.url));
  const prefs = prefsFromConfig(config);
  const bank = triageBank(root, dataDir, prefs.score, levelKey(config, prefs));
  const run = await runChunks({ chunks, note, deadline, now, configured, file, config, root, dataDir, packRoot, today, runner, platform, mayFetch, cache, recheck, levers, bank, isCard: easyApplyCards(config, now), source });
  const { failure } = run;
  if (failure && failure.chunk === 1) {
    note([failure.kind === 'apply' ? `daily triage ${failureText(failure)}` : `daily triage skipped: ${failureText(failure)}`]);
    return { ran: false };
  }
  const summary = `daily triage: triaged ${run.triaged}, passed ${run.passed}, ignored ${run.ignored}`;
  const stopped = failure ? [`daily triage stopped at chunk ${failure.chunk} of ${chunks.length}: ${failureText(failure)}; ${failure.rowsLeft} rows wait for a later day`] : [];
  const late = run.timeLimit ? [`daily triage stopped at chunk ${run.timeLimit.chunk} of ${chunks.length}: not enough time left before the time limit of this run; ${run.timeLimit.rowsLeft} rows wait for a later day`] : [];
  note([summary, ...stopped, ...late, costLine(run.sent)]);
  await digestSummaryLine({ configured, file, config, packRoot, runner, platform, dataDir, today, levers });
  return { ran: true, triaged: run.triaged, passed: run.passed, ignored: run.ignored };
}

// T9 (off until its verdict) runs here because daily.mjs makes no model call; lib/digest.mjs builds the line.
async function digestSummaryLine({ configured, file, config, packRoot, runner, platform, dataDir, today, levers }) {
  if (!resolveLever('T9', levers).on) return;
  const digestText = readIf(join(dataDir, 'digest', `student-${today}.md`));
  const line = await aiSummaryLine({ digestText, levers, agent: configured, agentPath: file, runner, platform, packRoot, dataDir, date: today, ...tierFor(config) });
  if (line) appendDigestLines({ dataDir, today, heading: 'Summary', lines: [line] });
}

export const RECHECK_MODELS = Object.freeze(['sonnet', 'opus']);
export const RECHECK_REFUSAL = 'daily-triage --recheck runs only when you ask for it in a session, never inside the scheduled run or a headless batch; nothing was sent';
export const ON_REQUEST_REFUSAL = 'daily-triage --on-request and --first-run run only when you ask for triage in a session, never inside the scheduled run or a headless batch; nothing was sent';

// True inside the scheduled run (scheduled.mjs sets CAREER_OPS_SCHEDULED=1) or a headless batch (CAREER_OPS_HEADLESS=1,
// or a Claude Code print-mode/SDK run, CLAUDE_CODE_ENTRYPOINT sdk-*): the on-demand re-check is refused there.
export function unattended(env = process.env) {
  return env.CAREER_OPS_SCHEDULED === '1' || env.CAREER_OPS_HEADLESS === '1' || /^sdk/i.test(env.CLAUDE_CODE_ENTRYPOINT ?? '');
}

/**
 * recheckPosting({ root, dataDir, packRoot, url, model, today, env, ... }) -> { ran, line?, reason? }: re-scores one
 * posting the student asks about in a session, on sonnet or (--model opus) opus. It is the one path that passes
 * allowTop, so opus never runs anywhere else; inside the scheduled run or a headless batch it is refused before any
 * fetch or call. The posting must be a Pending or Flagged row of data/pipeline.md; the new verdict goes through
 * apply-triage like any other, and the triage cache is left as it was.
 */
export async function recheckPosting({ root, dataDir, packRoot, url, model = 'sonnet', today, env = process.env, runner = defaultRunner, platform = process.platform, agent = null, agentPath = null, robots = createRobotsChecker(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now, say = () => {} }) {
  if (!RECHECK_MODELS.includes(model)) throw new UsageError(`--model expects ${RECHECK_MODELS.join(' or ')} for --recheck, got "${model}"`);
  if (unattended(env)) {
    say(RECHECK_REFUSAL);
    return { ran: false, reason: 'unattended' };
  }
  const config = await loadStudentConfig({ root });
  if (!config) throw new UsageError('config/student.yml is missing: start the personalization interview first');
  const doc = parsePipeline(readIf(join(dataDir, 'pipeline.md')) || '# Pipeline\n');
  const row = [...sectionRows(doc, 'Pending'), ...sectionRows(doc, 'Flagged')].map((r) => r.row).find((r) => r.url === url);
  if (!row) {
    say(`daily-triage --recheck: ${url} is not a Pending or Flagged row of data/pipeline.md; nothing was sent`);
    return { ran: false, reason: 'no row' };
  }
  const { configured, file } = resolveTriageAgent({ config, agent, agentPath, claude: null, platform });
  if (!file) {
    say(`daily-triage --recheck: ${configured} was not found; install it and ${signInHint(configured)}`);
    return { ran: false, reason: 'no agent' };
  }
  const mayFetch = createFetchGate({ robots, sleep, now, gapMs: effectiveLimits(config).values.request_gap_ms });
  const fetched = { row, ...(await fetchPosting({ root, row, runner, mayFetch })) };
  const prefs = prefsFromConfig(config);
  const bank = triageBank(root, dataDir, prefs.score, levelKey(config, prefs));
  const student = studentFromConfig(config);
  const prompt = buildPrompt({ brief: readIf(join(root, 'modes', '_brief.md')), bullets: bank.records, education: bank.education, postings: [{ url: row.url, company: row.company, title: row.title, location: row.location, text: modelText(fetched.text) }] });
  const opus = model === 'opus';
  const res = await runHeadless({ agent: configured, agentPath: file, prompt, runner, platform, packRoot, dataDir, date: today, rows: 1, step: 'triage-recheck', feature: 'M1', model, effort: opus ? 'high' : 'medium', allowTop: opus, source: 'session', tempPrefix: `daily-triage-recheck-${configured}-` });
  const text = triageLinesFromReply(res.text, { open: [fetched], bank: bank.records, bankIds: bank.ids, level: (f) => levelFacts({ text: f.text ?? '', title: f.row.title }, student), scorePrefs: prefs.score });
  const kept = filterVerdicts(text, new Set([row.url]));
  if (!kept.lines.length) {
    say(`daily-triage --recheck: ${configured} gave no readable answer for ${url}; the row keeps its verdict`);
    return { ran: true, reason: 'unreadable' };
  }
  const line = holdFlagged(kept.lines, new Map(fetched.flagged.length && !guardCleared(row) ? [[row.url, fetched.flagged]] : [])).lines[0];
  const failed = runApplyTriage({ lines: [line], root, dataDir, packRoot, runner });
  say(failed ? `daily-triage --recheck: could not apply the verdict: ${failed}` : `daily-triage --recheck (${model}): ${line}`);
  return { ran: true, line };
}

async function main() {
  const { flags } = parseArgs(process.argv.slice(2), { flags: { agent: 'string', 'agent-path': 'string', claude: 'string', 'log-file': 'string', deadline: 'int', recheck: 'string', model: 'string', 'on-request': 'boolean', 'first-run': 'boolean', hourly: 'boolean', limit: 'int' } });
  if (flags.agent && !AGENTS.includes(flags.agent)) throw new UsageError(`--agent expects ${AGENTS.join(' or ')}, got "${flags.agent}"`);
  if (flags.model && !flags.recheck) throw new UsageError('--model applies only to --recheck URL; the scheduled triage always runs on sonnet');
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  if (flags.recheck) {
    // A deadline means scheduled.mjs started this process: the re-check is never part of the scheduled run.
    const env = flags.deadline ? { ...process.env, CAREER_OPS_SCHEDULED: '1' } : process.env;
    const config = await loadStudentConfig({ root: paths.root });
    const today = createClock({ today: flags.today, timezone: config?.timezone }).today();
    await recheckPosting({ root: paths.root, dataDir: paths.dataDir, packRoot: paths.packRoot, url: flags.recheck, model: flags.model ?? 'sonnet', today, env, agent: flags.agent ?? (flags.claude ? 'claude' : null), agentPath: flags.agentPath ?? flags.claude ?? null, say: console.log });
    return 0;
  }
  if (flags.logFile) mkdirSync(dirname(flags.logFile), { recursive: true });
  const say = (line) => {
    console.log(line);
    if (flags.logFile) appendFileSync(flags.logFile, `${line}\n`);
  };
  try {
    const config = await loadStudentConfig({ root: paths.root });
    const today = createClock({ today: flags.today, timezone: config?.timezone }).today();
    // A deadline means scheduled.mjs started this process, so it is never a session request.
    const env = flags.deadline ? { ...process.env, CAREER_OPS_SCHEDULED: '1' } : process.env;
    await dailyTriage({ root: paths.root, dataDir: paths.dataDir, packRoot: paths.packRoot, today, agent: flags.agent ?? (flags.claude ? 'claude' : null), agentPath: flags.agentPath ?? flags.claude ?? null, deadline: flags.deadline ?? null, onRequest: Boolean(flags.onRequest), firstRun: Boolean(flags.firstRun), limit: flags.hourly ? Math.min(flags.limit ?? HOURLY_LIMIT, HOURLY_LIMIT) : flags.limit ?? null, env, say });
  } catch (err) {
    if (err instanceof UsageError) throw err;
    say(`${TRIAGE_STOPPED_LINE} (${oneLine(err.message)})`);
  }
  return 0;
}

if (isMain(import.meta.url)) await runCli(main);
