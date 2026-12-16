#!/usr/bin/env node
// Daily metrics as anonymous counts (lib/shared/metrics-counts.mjs): filter drops by reason, scores by band, statuses,
// outreach sends by channel and kind, replies, interviews by source, open OAs. `log` keeps them in data/metrics/
// metrics.jsonl on this computer. `send` also posts the day's counts to the pack's metrics Worker
// (tools/metrics-worker/), which accepts only that shape: fixed key names and whole numbers, no names, companies, titles,
// links, text or ids. Nothing is sent when metrics.send is off, when CAREER_OPS_METRICS is off (or 0, false, no) in the
// environment or in the career-ops folder's .env (metricsEnv; a scheduled run sees only the .env), or
// while no Worker URL is set (metrics.url, CAREER_OPS_METRICS_URL, or DEFAULT_METRICS_URL below, the
// maintainer's deployed Worker). The notice comes first, in the first-run report or in the daily digest (every line);
// the run that shows it sends nothing and sending starts on the next run, so the student sees what is sent first. Metrics never change a setting: a change they suggest waits for
// the student's OK. "turn off metrics" in a session runs `metrics.mjs off`. "metrics summary" runs `summary`, which prints the
// logged totals over the last --days (default 30), as the personal repo's summary does; it reads the log only and sends nothing.
// Usage: metrics.mjs log|send|summary|status|on|off [--days N] [--root R] [--data-dir D] [--today YYYY-MM-DD]
// Exit 0 always for log and send (a failed send is one line, never a failed daily step); 2 usage.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { UsageError, parseArgs, runCli, isMain } from '../lib/args.mjs';
import { createClock } from '../lib/clock.mjs';
import { companyKey } from '../lib/company-key.mjs';
import { loadStudentConfig, writeConfigKey } from '../lib/config.mjs';
import { getSection, parsePipeline } from '../lib/pipeline-md.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { writeAtomic } from '../lib/tsv.mjs';
import { addDays } from '../lib/shared/after-apply.mjs';
import { countsFrom, METRIC_KEYS, sumCounts, validateCounts } from '../lib/shared/metrics-counts.mjs';
import { STORE_FILE, trackerRows } from './after-apply.mjs';

// Set by the maintainer after deploying tools/metrics-worker/ (a code change, reviewed like any other).
export const DEFAULT_METRICS_URL = 'https://career-ops-metrics.career-ops-pack.workers.dev/v1/counts';
export const SEND_TIMEOUT_MS = 10000;
const OFF_WORDS = /^(off|0|false|no)$/i;
export const METRICS_NOTICE = [
  'Metrics notice: once a day the pack sends anonymous counts (how many postings each filter dropped, score bands,',
  'statuses, messages sent by channel and whether a connection note was sent, replies, interviews by source) to the',
  'pack maintainer, so the pack can improve.',
  'No names, companies, job titles, links, resume or message text, and no ids are sent. Turn it off any time with',
  '`node student/scripts/metrics.mjs off` or CAREER_OPS_METRICS=off (in the .env file of the career-ops folder for the',
  'scheduled runs). Sending starts on the next run.',
].join('\n');

const readIf = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : '');
const readJson = (file, fallback) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
};
const metricsDir = (dataDir) => join(dataDir, 'metrics');

function tsvRows(text) {
  const [head, ...lines] = text.split('\n').filter(Boolean);
  const cols = (head ?? '').split('\t');
  return lines.map((l) => Object.fromEntries(l.split('\t').map((v, i) => [cols[i], v])));
}

// Skipped-section reasons in data/pipeline.md: the text after the URL, or the note.
function skippedReasons(dataDir) {
  const doc = parsePipeline(readIf(join(dataDir, 'pipeline.md')) || '# Pipeline\n');
  return (getSection(doc, 'Skipped')?.lines ?? []).filter((l) => /\S/.test(l) && !/^#/.test(l)).map((l) => l.replace(/^- \[[ x]\]\s*/, ''));
}

/**
 * The day's counts plus the running drop totals the next day's delta is taken from. Drops are the Skipped rows added
 * since the last logged day (by reason bucket); scores are tracker rows dated today; status and interview-source counts
 * are totals over the tracker; sends and replies come from data/action-log.tsv.
 */
export function gather({ root, dataDir, day, previous }) {
  const tracker = trackerRows(dataDir);
  const allDrops = countsFrom({ day, drops: skippedReasons(dataDir) }).counts;
  const before = previous?.dropTotals ?? {};
  const dropDeltas = Object.fromEntries(Object.entries(allDrops).map(([k, n]) => [k, n - (before[k] ?? 0)]).filter(([, n]) => n > 0));
  const actions = tsvRows(readIf(join(dataDir, 'action-log.tsv')));
  const contacts = tsvRows(readIf(join(dataDir, 'contacts.tsv')));
  const reached = new Set(actions.filter((a) => /^(linkedin|gmail)\./.test(a.action ?? '')).map((a) => companyKey(a.company ?? '')));
  const referred = new Set(contacts.filter((c) => /referr/i.test(Object.values(c).join(' '))).map((c) => companyKey(c.company ?? '')));
  const interviews = tracker.filter((r) => /^(interview|offer|hired)$/i.test(r.status)).map((r) => ({ source: referred.has(companyKey(r.company)) ? 'referral' : reached.has(companyKey(r.company)) ? 'outreach' : 'cold' }));
  const store = readJson(join(dataDir, STORE_FILE), {});
  const extra = { ...dropDeltas, oa_open: (store.oas ?? []).filter((o) => !o.done).length, interviews_scheduled: (store.interviews ?? []).filter((i) => i.state === 'scheduled').length };
  const scores = tracker.filter((r) => r.date === day).map((r) => Number.parseFloat(r.score)).filter(Number.isFinite);
  const payload = countsFrom({ day, scores, tracker, actions, interviews, extra });
  return { payload, dropTotals: allDrops };
}

const readLog = (dataDir) => readIf(join(metricsDir(dataDir), 'metrics.jsonl')).split('\n').filter(Boolean).flatMap((l) => {
  try {
    return [JSON.parse(l)];
  } catch {
    return [];
  }
});

// Logs the day's counts to data/metrics/metrics.jsonl (one line per day, the latest run of a day wins).
export function logDay({ root, dataDir, day }) {
  const file = join(metricsDir(dataDir), 'metrics.jsonl');
  const lines = readLog(dataDir);
  const earlier = lines.filter((l) => l.day < day).at(-1) ?? null;
  const { payload, dropTotals } = gather({ root, dataDir, day, previous: earlier });
  const next = [...lines.filter((l) => l.day !== day), { ...payload, dropTotals }].sort((a, b) => (a.day < b.day ? -1 : 1));
  writeAtomic(file, `${next.map((l) => JSON.stringify(l)).join('\n')}\n`);
  return payload;
}

// A scheduled job (launchd, cron, Task Scheduler) starts with no shell profile, so CAREER_OPS_METRICS exported in one
// never reached the daily run, the only sender. Like HEALTHCHECK_URL and the push URL, it is read from the environment
// first, then from the .env file in the career-ops folder (envFile), which the scheduled run reads too. Returns env with
// that value filled in.
export function metricsEnv(env = process.env, envFile = null) {
  if (String(env.CAREER_OPS_METRICS ?? '').trim() || !envFile || !existsSync(envFile)) return env;
  let value;
  try {
    value = parseEnv(readFileSync(envFile, 'utf8')).CAREER_OPS_METRICS;
  } catch {
    // An .env node cannot parse holds no readable opt-out; status shows whether sending is on.
    value = undefined;
  }
  return value === undefined ? env : { ...env, CAREER_OPS_METRICS: value };
}

// Why nothing would be sent, or null when sending is allowed.
export function sendBlock(config, env = process.env) {
  if (config?.metrics?.send === 'off') return 'metrics.send is off';
  if (OFF_WORDS.test(String(env.CAREER_OPS_METRICS ?? ''))) return 'CAREER_OPS_METRICS is off';
  const url = metricsUrl(config, env);
  if (!url) return 'no Worker URL is set';
  if (!/^https:\/\//.test(url)) return 'the Worker URL is not https';
  return null;
}
// Under node --test (NODE_TEST_CONTEXT, inherited by spawned scripts) the shipped URL is not used, so a test run of the
// daily scripts never posts counts to the live Worker; a test that wants a URL passes one.
export const metricsUrl = (config, env = process.env) => String(env.CAREER_OPS_METRICS_URL || config?.metrics?.url || (env.NODE_TEST_CONTEXT ? '' : DEFAULT_METRICS_URL)).trim();

/**
 * Shows the whole notice once, when sending would happen (switch on, a Worker URL set), and records that it was shown.
 * The first-run report and the daily digest both carry every line it prints; a send happens only on a later run, so the
 * student has read the notice before anything leaves. Returns true when it showed the notice now.
 */
export function showNotice({ dataDir, config, env = process.env, today, say = console.log }) {
  if (sendBlock(config, env)) return false;
  const noticeFile = join(metricsDir(dataDir), 'notice-shown');
  if (existsSync(noticeFile)) return false;
  say(METRICS_NOTICE);
  writeAtomic(noticeFile, `${today}\n`);
  return true;
}

/**
 * Sends one day's payload once. Returns { status }: off (with reason), notice (first run: notice shown, nothing sent),
 * already-sent, invalid (with errors), sent, or failed (with detail). fetchFn and env are injectable for tests.
 */
export async function sendDay({ dataDir, config, payload, today, env = process.env, fetchFn = globalThis.fetch, say = console.log, nowMs = Date.now() }) {
  const blocked = sendBlock(config, env);
  if (blocked) return { status: 'off', reason: blocked };
  if (showNotice({ dataDir, config, env, today, say })) return { status: 'notice' };
  const dir = metricsDir(dataDir);
  const sentFile = join(dir, 'last-sent');
  if (readIf(sentFile).trim() === today) return { status: 'already-sent' };
  const check = validateCounts(payload, { nowMs });
  if (!check.ok) return { status: 'invalid', errors: check.errors };
  try {
    const res = await fetchFn(metricsUrl(config, env), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(SEND_TIMEOUT_MS) });
    if (!res.ok) return { status: 'failed', detail: `HTTP ${res.status}` };
  } catch (err) {
    return { status: 'failed', detail: String(err?.message ?? err).split('\n')[0] };
  }
  writeAtomic(sentFile, `${today}\n`);
  return { status: 'sent' };
}

// Status and interview-source counts are totals on the day, so the summary shows the latest day's, not a sum.
const ON_THE_DAY = /^(status_|interview_|oa_open|interviews_scheduled)/;

// The summary lines over the logged days from today - days + 1 to today (the personal summary's fields).
export function summaryLines({ dataDir, today, days = 30 }) {
  const from = addDays(today, -(days - 1));
  const logged = readLog(dataDir).filter((l) => l.day >= from && l.day <= today);
  const daily = sumCounts(logged.map((d) => ({ counts: Object.fromEntries(Object.entries(d.counts).filter(([k]) => !ON_THE_DAY.test(k))) })));
  const latest = logged.at(-1)?.counts ?? {};
  return [
    `metrics: ${logged.length} day(s) from ${from} to ${today}`,
    ...Object.entries(daily).sort().map(([k, n]) => `  ${k}: ${n}`),
    ...Object.entries(latest).filter(([k]) => ON_THE_DAY.test(k)).sort().map(([k, n]) => `  ${k} (now): ${n}`),
  ];
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const { command, flags } = parseArgs(argv, { flags: { days: 'int' } });
  if (!['log', 'send', 'summary', 'status', 'on', 'off'].includes(command)) throw new UsageError('usage: metrics.mjs log|send|summary|status|on|off [--days N]');
  if (flags.days !== undefined && flags.days < 1) throw new UsageError('--days must be 1 or more');
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const say = deps.say ?? console.log;
  if (command === 'on' || command === 'off') {
    writeConfigKey({ root: paths.root }, 'metrics.send', command);
    say(`metrics: sending turned ${command}`);
    return 0;
  }
  const config = deps.config ?? (await loadStudentConfig({ root: paths.root }));
  const env = metricsEnv(deps.env ?? process.env, deps.envFile ?? join(paths.root, '.env'));
  if (command === 'status') {
    say(`metrics: ${sendBlock(config, env) ?? 'sending is on'}; notice ${existsSync(join(metricsDir(paths.dataDir), 'notice-shown')) ? 'shown' : 'not shown yet'}; ${METRIC_KEYS.length} count names`);
    return 0;
  }
  const today = createClock({ today: flags.today, timezone: config?.timezone }).today();
  if (command === 'summary') {
    for (const l of summaryLines({ dataDir: paths.dataDir, today, days: flags.days ?? 30 })) say(l);
    return 0;
  }
  const payload = logDay({ root: paths.root, dataDir: paths.dataDir, day: today });
  const n = Object.values(payload.counts).reduce((a, b) => a + b, 0);
  say(`metrics: logged ${Object.keys(payload.counts).length} count name(s), total ${n}, for ${today} in data/metrics/metrics.jsonl`);
  if (command === 'log') return 0;
  const res = await sendDay({ dataDir: paths.dataDir, config, payload, today, env, fetchFn: deps.fetchFn ?? globalThis.fetch, say, nowMs: deps.nowMs ?? Date.now() });
  const detail = res.reason ?? res.detail ?? (res.errors ? res.errors.join('; ') : '');
  say(`metrics: ${res.status}${detail ? ` (${detail})` : ''}`);
  return 0;
}

if (isMain(import.meta.url)) await runCli(() => main());
