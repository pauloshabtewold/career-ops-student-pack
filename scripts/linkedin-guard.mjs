#!/usr/bin/env node
// The LinkedIn guard and the one-time LinkedIn risk acknowledgement. Every script that reads a LinkedIn page passes the
// page to observeLinkedIn, which classifies it (lib/shared/linkedin-guard.mjs), appends a linkedin.guard row to
// data/action-log.tsv when the mode changes, and pings the student. budget.mjs reads those rows before any LinkedIn
// action: signed out pauses LinkedIn jobs until a later read shows a signed-in page (probe reads one page every 30
// minutes while paused); a checkpoint, captcha or restricted page stops every LinkedIn job with no retries until the
// student resolves it in their own Chrome and runs clear.
// stop records a checkpoint, captcha or restricted page the agent saw itself while driving LinkedIn in Chrome.
// Usage: linkedin-guard.mjs notice | ack [--yes] | status [--json] | check --file PAGE.html [--url URL] | probe | stop --state S | clear [--yes]
//        [--root R] [--data-dir D] [--today YYYY-MM-DD]
// Exit codes: 0 ok (check: page is ok or unknown), 2 usage, 3 check or probe found a pause or stop page, or stop recorded one, 5 needs the student
// (ack or clear without --yes, or a probe with no acknowledgement), 7 probe not read (scheduled reads off, so the browser
// queue lists it, or the read runner skipped the page).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendAction, readActionLog } from '../lib/action-log.mjs';
import { UsageError, isMain, parseArgs, runCli } from '../lib/args.mjs';
import { createClock } from '../lib/clock.mjs';
import { loadStudentConfig, writeConfigKey } from '../lib/config.mjs';
import { ping } from '../lib/outreach-ping.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { readPage, readProbeRecord } from '../lib/read-runner.mjs';
import { FRAME_CAPTURE_SCRIPT } from '../lib/shared/page-capture.mjs';
import { readGateOpen } from '../lib/shared/read-runner-core.mjs';
import { CLEAR_ACTION, GUARD_ACTION, LINKEDIN_RISK_NOTICE, PROBE_ACTION, STOP_STATES, ackGiven, classifyLinkedInPage, guardMode, guardRefusal, guardTransition, pageFromHtml, probeDue } from '../lib/shared/linkedin-guard.mjs';

export const FEED_URL = 'https://www.linkedin.com/feed/';
const logFile = (paths) => join(paths.dataDir, 'action-log.tsv');
const sessionOf = (paths) => {
  try {
    return JSON.parse(readFileSync(join(paths.dataDir, '.student-session.json'), 'utf8')).id ?? 'no-session';
  } catch {
    return 'no-session';
  }
};
const mkRow = (paths, now, today, action, detail = '') => ({ ts: now.toISOString(), date: today, session: sessionOf(paths), action, target: '', company: '', approval: '', detail });

// The current guard mode for a data dir.
export async function currentMode(paths) {
  return guardMode(await readActionLog(logFile(paths)));
}

// Whether automated LinkedIn reads may run: { ok, reason }. The guard mode, then the acknowledgement.
export async function linkedinGate(paths, config) {
  const reason = guardRefusal(await currentMode(paths));
  if (reason) return { ok: false, reason };
  if (!ackGiven(config?.outreach?.linkedin_risk_ack)) return { ok: false, reason: 'LinkedIn risk notice not acknowledged (linkedin-guard.mjs notice, then ack --yes)' };
  return { ok: true, reason: '' };
}

// LinkedIn's weekly invitation limit notice. Seeing it logs a linkedin.warning row (what budget.mjs warning linkedin
// writes), so budget.mjs stops every LinkedIn action for the rest of the local day without the agent having to remember
// to log it.
export const WEEKLY_LIMIT = /\bweekly invitation limit\b|\breached the weekly limit\b|\byou(?:'|\u2019)ve reached the (?:weekly )?limit for (?:connection requests|invitations)\b|\btoo many (?:pending )?invitations\b/i;

/**
 * observeLinkedIn({ paths, config, page: { url, title, text }, now, today, deps }) -> { verdict, mode, ping, weeklyLimit }
 * Classifies one LinkedIn page and records a mode change. Callers stop their LinkedIn work unless mode is run.
 */
export async function observeLinkedIn({ paths, config = {}, page, verdict: given = null, now = new Date(), today = now.toISOString().slice(0, 10), deps = {} }) {
  const verdict = given ?? classifyLinkedInPage(page);
  const rows = await readActionLog(logFile(paths));
  const weeklyLimit = WEEKLY_LIMIT.test(String(page?.text ?? ''));
  if (weeklyLimit && !rows.some((r) => r.action === 'linkedin.warning' && r.date === today)) await appendAction(logFile(paths), mkRow(paths, now, today, 'linkedin.warning', 'reason=weekly invitation limit notice'));
  const step = guardTransition(guardMode(rows), verdict);
  if (step.log) {
    const url = String(page?.url ?? '').replace(/[;\s]/g, '').slice(0, 200);
    await appendAction(logFile(paths), mkRow(paths, now, today, GUARD_ACTION, `state=${verdict.state}${url ? `;url=${url}` : ''}`));
  }
  if (step.ping) await ping({ dataDir: paths.dataDir, root: paths.root, config, kind: 'guard', line: step.ping, now, fetchFn: deps.fetchFn, env: deps.env });
  return { verdict, mode: step.mode, ping: step.ping, weeklyLimit };
}

// A LinkedIn read the read runner skipped at a sign-in page is recorded as a signed-out page, so the guard pauses
// LinkedIn jobs as it would for the page itself.
export function pauseForSignIn({ paths, config, url = '', now = new Date(), today, deps = {} }) {
  return observeLinkedIn({ paths, config, page: { url, title: '', text: '' }, verdict: { state: 'logged-out', evidence: 'the read runner stopped at a sign-in page' }, now, ...(today ? { today } : {}), deps });
}

// A LinkedIn read the read runner skipped on a sign-in or CAPTCHA page (lib/shared/read-runner-core.mjs classifyBlock)
// carries no page text, so the guard records the state the runner saw: sign-in pauses LinkedIn jobs, a CAPTCHA stops
// them for the day with no retries. Other skip reasons change nothing. Returns observeLinkedIn's result or null.
export async function guardSkip({ paths, config = {}, reason, url = '', now = new Date(), today, deps = {} }) {
  if (reason === 'sign-in') return pauseForSignIn({ paths, config, url, now, today, deps });
  if (reason !== 'captcha') return null;
  return observeLinkedIn({ paths, config, page: { url, title: '', text: '' }, verdict: { state: 'captcha', evidence: 'the read runner stopped at a CAPTCHA page' }, now, ...(today ? { today } : {}), deps });
}

async function cmdNotice({ say }) {
  say(LINKEDIN_RISK_NOTICE);
  say('');
  say('To acknowledge once: node student/scripts/linkedin-guard.mjs ack --yes');
  return 0;
}

async function cmdAck({ paths, flags, today, config, say }) {
  if (ackGiven(config?.outreach?.linkedin_risk_ack)) {
    say(`linkedin-guard: already acknowledged on ${config.outreach.linkedin_risk_ack}`);
    return 0;
  }
  say(LINKEDIN_RISK_NOTICE);
  if (!flags.yes) {
    say('');
    say('linkedin-guard: not acknowledged. I\'ll record your acknowledgement, approve? Type: ack --yes');
    return 5;
  }
  writeConfigKey({ root: paths.root }, 'outreach.linkedin_risk_ack', today);
  say(`linkedin-guard: acknowledged on ${today}; LinkedIn contact search and inbox reading may run under their hourly limits`);
  return 0;
}

async function cmdStatus({ paths, flags, config, say }) {
  const mode = await currentMode(paths);
  const out = { mode: mode.mode, state: mode.state, since: mode.since, acknowledged: ackGiven(config?.outreach?.linkedin_risk_ack) };
  if (flags.json) say(JSON.stringify(out));
  else say(`linkedin guard: ${out.mode}${out.mode !== 'run' ? ` (${out.state} since ${out.since})` : ''}; risk notice ${out.acknowledged ? 'acknowledged' : 'not acknowledged'}`);
  return 0;
}

async function cmdCheck({ paths, flags, config, now, today, deps, say }) {
  if (!flags.file) throw new UsageError('check needs --file with a saved LinkedIn page');
  if (!existsSync(flags.file)) throw new UsageError(`no such file ${flags.file}`);
  const page = { url: flags.url ?? '', ...pageFromHtml(readFileSync(flags.file, 'utf8')) };
  const res = await observeLinkedIn({ paths, config, page, now, today, deps });
  say(`linkedin-guard: page is ${res.verdict.state}${res.verdict.evidence ? ` ("${res.verdict.evidence}")` : ''}; guard ${res.mode}`);
  if (res.ping) say(`ping: ${res.ping}`);
  return res.mode === 'run' ? 0 : 3;
}

// One signed-in check while paused, at most every 30 minutes; nothing while running or stopped.
async function cmdProbe({ paths, config, now, today, deps, say }) {
  const rows = await readActionLog(logFile(paths));
  const mode = guardMode(rows);
  if (mode.mode === 'stopped') {
    say(`linkedin-guard: stopped after a ${mode.state} page; only clear lifts it, so no probe`);
    return 3;
  }
  // The probe is an automated LinkedIn read, so it needs the acknowledgement like every other one.
  if (mode.mode === 'paused' && !ackGiven(config?.outreach?.linkedin_risk_ack)) {
    say('linkedin-guard: paused (signed out), and the risk notice is not acknowledged, so no automated probe; after you sign in, save the LinkedIn page and run linkedin-guard.mjs check --file PAGE.html, or acknowledge with linkedin-guard.mjs ack --yes');
    return 5;
  }
  if (!probeDue(rows, now.getTime())) {
    say(`linkedin-guard: ${mode.mode === 'run' ? 'running; no probe needed' : 'paused; next probe not due yet'}`);
    return 0;
  }
  if (!readGateOpen(config, deps.probe !== undefined ? deps.probe : readProbeRecord(paths))) {
    say('linkedin-guard: scheduled reads off; the sign-in probe waits for the browser queue (run my browser queue)');
    return 7;
  }
  await appendAction(logFile(paths), mkRow(paths, now, today, PROBE_ACTION));
  const res = await (deps.readPage ?? readPage)({ paths, id: 'guard', kind: 'guard', url: FEED_URL, today, say: () => {}, script: FRAME_CAPTURE_SCRIPT });
  if (!res?.ok) {
    if (res?.reason === 'sign-in') await pauseForSignIn({ paths, config, url: FEED_URL, now, today, deps });
    say(`linkedin-guard: probe could not read LinkedIn (${res?.reason ?? 'error'})`);
    return 7;
  }
  const { finishProbe } = await import('../lib/linkedin-read.mjs');
  const seen = await finishProbe({ paths, config, output: res.output, now, today, deps });
  say(`linkedin-guard: probe read ${seen.state}; guard ${seen.mode}`);
  return seen.mode === 'run' ? 0 : 3;
}

// A stop page the agent saw while it drove LinkedIn in Chrome (sending approved requests or messages, opening postings):
// recorded like a read page, so every LinkedIn job stops until clear, instead of a warning that lifts the next day.
async function cmdStop({ paths, flags, config, now, today, deps, say }) {
  const state = String(flags.state ?? '').trim();
  if (!STOP_STATES.includes(state)) throw new UsageError(`stop needs --state, one of ${STOP_STATES.join(', ')}`);
  const res = await observeLinkedIn({ paths, config, page: { url: flags.url ?? '', title: '', text: '' }, verdict: { state, evidence: 'seen by the agent in Chrome' }, now, today, deps });
  say(`linkedin-guard: recorded a ${state} page; guard ${res.mode}; every LinkedIn job stays stopped until you resolve it in your own Chrome and run clear --yes`);
  return 3;
}

async function cmdClear({ paths, flags, now, today, say }) {
  const mode = await currentMode(paths);
  if (mode.mode === 'run') {
    say('linkedin-guard: nothing to clear; LinkedIn jobs are running');
    return 0;
  }
  if (!flags.yes) {
    say(`linkedin-guard: LinkedIn jobs are ${mode.mode} after a ${mode.state} page. Clear only after you resolved it yourself in your own Chrome. Type: clear --yes`);
    return 5;
  }
  await appendAction(logFile(paths), mkRow(paths, now, today, CLEAR_ACTION, `was=${mode.state}`));
  say(`linkedin-guard: cleared; LinkedIn jobs may run again under their limits`);
  return 0;
}

const COMMANDS = { notice: cmdNotice, ack: cmdAck, status: cmdStatus, check: cmdCheck, probe: cmdProbe, stop: cmdStop, clear: cmdClear };

export async function main(argv = process.argv.slice(2), deps = {}) {
  const { command, flags } = parseArgs(argv, { commands: Object.keys(COMMANDS), flags: { yes: 'boolean', file: 'string', url: 'string', state: 'string' } });
  if (!command) throw new UsageError(`use one of ${Object.keys(COMMANDS).join(', ')}`);
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const config = (await loadStudentConfig({ root: paths.root })) ?? {};
  const clock = createClock({ today: flags.today, timezone: config.timezone, ...(deps.nowFn ? { nowFn: deps.nowFn } : {}) });
  const say = deps.say ?? ((l) => console.log(l));
  return COMMANDS[command]({ paths, flags, config, now: clock.now(), today: clock.today(), deps, say });
}

if (isMain(import.meta.url)) await runCli(() => main());
