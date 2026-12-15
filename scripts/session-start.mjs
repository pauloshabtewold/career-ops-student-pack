#!/usr/bin/env node
// Runs first in every Claude Code or Codex session (see AGENTS.student.md). Output is at most six lines because the
// agent reads it before anything else: update result, integrity restore, budget session and clamps, interview trigger,
// switch states. For a manual-automation student it also runs the weekly zero-token free-rule recheck (one line when
// rows came back). A sandboxed or offline agent cannot reach the pack remote, so a failed update check is one quiet
// line and never stops the rest. Once onboarding is done the last lines are the guided part: a SETUP line while setup
// is incomplete, then one line with the code-built Next/Type/Why block when lever T14 is on, or the guided pattern rule
// when it is off. A manual student also gets the zero-token after-apply due step (OA, interview, follow-up and offer
// reminders, stale close-outs, open inbox proposals) with one line counting what is due today, and one line naming any
// run-health problem the ledger shows (a failing inbox check, a failed daily run); on such a day an "up to date" update
// line gives way to them. When nothing watches LinkedIn between sessions (manual automation, or chrome_in_schedule not
// yes) and outreach waits on a reply or an accept, the first line says to run the reply and accept reads first.
// Usage: session-start.mjs [--root R]
import { join } from 'node:path';
import { readActionLog } from '../lib/action-log.mjs';
import { refreshOverride } from '../lib/agents-override.mjs';
import { parseArgs, runCli, isMain } from '../lib/args.mjs';
import { createClock } from '../lib/clock.mjs';
import { loadStudentConfig, presetProblem } from '../lib/config.mjs';
import { LockTimeoutError } from '../lib/dir-lock.mjs';
import { verifyAndRestore } from '../lib/integrity.mjs';
import { isOn, readOverrides } from '../lib/levers.mjs';
import { readProfileAnswers } from '../lib/profile-answers.mjs';
import { guidedFooter, nextStep, patternRule } from '../lib/next-step.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { runText } from '../lib/run.mjs';
import { oneLine } from '../lib/text.mjs';
import { readTsv } from '../lib/tsv.mjs';
import { closedStage, contactRecords, inviteAccepted } from '../lib/outreach-state.mjs';
import { runUpdate } from '../update.mjs';
import { pipelineState, readSetupState, setupComplete } from './setup-flow.mjs';
import { recheckLine, weeklyRecheck } from './fail-audit.mjs';
import { runAfterApply } from './after-apply.mjs';
import { readRuns } from '../lib/run-ledger.mjs';
import { assessRuns } from '../lib/shared/run-health-core.mjs';

const MAX_LINES = 6;
export const MANUAL_LINE = 'automation is manual: no daily finding runs; say "turn on scheduled discovery"';
const OFFLINE_LINE = 'update check skipped (offline)';
const UNREACHABLE_RE = /could not reach|unreachable|update check (skipped|failed)/i;
const NETWORK_CODES = new Set(['ETIMEDOUT', 'ENOTFOUND', 'ECONNREFUSED', 'ECONNRESET', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH']);
const NETWORK_RE = /unable to access|could not resolve host|could not read from remote|timed out|network is unreachable|connection (refused|reset|timed out)/i;

// Only a failure to reach the remote reads as offline. Anything else (a malformed config/plugins.yml, a plugin copy
// that cannot be written) means the safety check and plugin sync did not run while the network was fine.
function isNetworkFailure(err) {
  return NETWORK_CODES.has(err?.code) || NETWORK_RE.test(`${err?.message ?? ''} ${err?.stderr ?? ''}`);
}

// The plugin sync's routine lines (each pack plugin copied, and trusted again, on every run) say nothing the student
// acts on and would fill the line cap before a warning; a plugin whose permissions changed still prints its own line.
const ROUTINE_RE = /^plugin \S+: (copied|trusted again)$/;

// Every way of saying the remote could not be reached becomes the same single line.
function collapseOffline(lines) {
  const out = [];
  let seen = false;
  for (const line of lines) {
    if (!UNREACHABLE_RE.test(line)) out.push(line);
    else if (!seen) {
      out.push(OFFLINE_LINE);
      seen = true;
    }
  }
  return out;
}

function runBudgetSessionStart({ root, packRoot }) {
  try {
    const out = runText(process.execPath, [join(packRoot, 'scripts', 'budget.mjs'), 'session-start', '--root', root]);
    return out.split('\n').map((l) => l.trim()).filter(Boolean);
  } catch (err) {
    return [`budget session start failed: ${String(err.stderr || err.message).split('\n')[0]}`];
  }
}

// Saved answers for the unknown-question count; an unreadable profile.yml counts every question and never stops the run.
function answersOf(root) {
  if (!root) return null;
  try {
    return readProfileAnswers(root) ?? {};
  } catch {
    return null;
  }
}

// The guided tail: a SETUP line while setup is incomplete, then the pattern rule (T14 off) or the Next/Type/Why block
// (T14 on). oneLine folds the block into a single line, which sessionStart uses to stay within MAX_LINES.
export function guidedLines({ dataDir, root = null, t14On = isOn('T14'), oneLine: fold = false }) {
  const setup = readSetupState(dataDir);
  const lines = setupComplete(setup) ? [] : ['SETUP: run node student/scripts/setup-flow.mjs and follow its Next line'];
  if (!t14On) return [...lines, patternRule()];
  const block = guidedFooter(nextStep({ setup: { ...setup, installed: true, interview: true }, pipeline: pipelineState(dataDir, { answers: answersOf(root) }) }));
  return [...lines, ...(fold ? [block.join(' ')] : block)];
}

// A manual-automation student has no schedule to run daily.mjs, so the zero-token free-rule recheck runs here, at most
// once a week (data/.fail-recheck). A held pipeline lock is not waited on: the next session tries again. One line only
// when rows came back, or when it failed.
async function manualRecheck({ root, dataDir, config }) {
  try {
    const res = await weeklyRecheck({ root, dataDir, config, today: createClock({ timezone: config.timezone }).today(), lockOptions: { timeoutMs: 0 } });
    return res?.reopened ? [recheckLine(res)] : [];
  } catch (err) {
    return err instanceof LockTimeoutError ? [] : [`weekly free-rule recheck not run (${oneLine(err.message)})`];
  }
}

// Run-health codes that only mean "no schedule", which a manual student has on purpose.
const NO_SCHEDULE = /^(daily-none|daily-stale|fresh-|gap:)/;
const UP_TO_DATE = /^(pack|upstream): up to date\b/;
const DUE_ITEMS_SHOWN = 3;

// A manual student has no daily.mjs, so the zero-token after-apply due step runs here (its reminders, drafts, calendar
// files and stale close-outs are the daily run's). One line with the due-today count and the first items, every set:,
// stale: and proposal: line as it is, and one line of run-health problems that are not just the missing schedule; nothing
// when none has anything.
export async function manualDue({ root, dataDir, config, due = runAfterApply, nowMs = Date.now() }) {
  const lines = [];
  try {
    const res = await due('due', {}, { root, dataDir, config, say: () => {} });
    const items = (res?.lines ?? []).filter((l) => /^today: /.test(l)).map((l) => l.slice('today: '.length));
    if (items.length) lines.push(`due today: ${items.length} (${items.slice(0, DUE_ITEMS_SHOWN).join('; ')}${items.length > DUE_ITEMS_SHOWN ? '; ...' : ''}); say "daily run" for the full list`);
    // Every line that changed a tracker row or waits for the student shows as it is: a stale row closed as Rejected
    // (stale: ... closed as Rejected, set: #N Rejected, or a failed set-status), a stale row proposed for closing, and an
    // open inbox proposal or pending interview time (proposal:), so nothing changes or waits without a line saying so.
    lines.push(...(res?.lines ?? []).filter((l) => /^(?:set|stale|proposal): /.test(l)));
  } catch (err) {
    lines.push(`due-today check not run (${oneLine(err.message)})`);
  }
  try {
    const labels = { runsFile: 'data/student-runs.tsv', freshJob: 'the hourly schedule entry', dailyStart: 'at its scheduled time', timeZone: createClock({ timezone: config?.timezone }).timeZone, machine: 'this computer' };
    const problems = assessRuns(await readRuns(dataDir), nowMs, labels, { fresh: false }).filter((p) => !NO_SCHEDULE.test(p.code));
    if (problems.length) lines.push(`run health: ${problems.map((p) => p.text).join(' ')}`);
  } catch (err) {
    lines.push(`run health not read (${oneLine(err.message)})`);
  }
  return lines;
}

// Outreach waiting on the other side: open contacts with an invite not yet accepted, or whose last message from the
// student has no reply after it. Without scheduled reads nothing watches them between sessions, so the session reads
// replies and accepts first (the browser queue lists those reads at its top).
export const REPLY_READS_LINE = (n) => `outreach: ${n} contact(s) wait for a reply or an accept; read them first: "run my browser queue" (its LinkedIn messages and accepted invitations reads come first)`;
export async function awaitingOutreach(dataDir, nowMs = Date.now()) {
  const { rows } = await readTsv(join(dataDir, 'contacts.tsv'));
  const actions = await readActionLog(join(dataDir, 'action-log.tsv'));
  return contactRecords(rows, actions).filter((c) => {
    if (closedStage(c, nowMs)) return false;
    if (c.connects && !inviteAccepted(c)) return true;
    const lastSent = Math.max(-Infinity, ...c.messages, ...c.nudges);
    return Number.isFinite(lastSent) && lastSent > Math.max(-Infinity, ...c.replies);
  }).length;
}
const unwatched = (config) => config.automation === 'manual' || config.chrome_in_schedule !== 'yes';

export async function sessionStart({ root, packRoot, dataDir = resolvePaths({ root }).dataDir, update = runUpdate, refresh = refreshOverride, t14On, due }) {
  const lines = [];
  try {
    lines.push(...collapseOffline((await update({ root, packRoot, safetyOnly: true })).lines).filter((l) => !ROUTINE_RE.test(l)));
  } catch (err) {
    lines.push(isNetworkFailure(err) ? OFFLINE_LINE : `pack update failed: ${oneLine(err?.message) || 'unknown error'}`);
  }
  // Runs after the update step because that step can replace AGENTS.student.md. An unwritable folder costs one line.
  try {
    const res = refresh({ root, packRoot });
    if (res.line) lines.push(res.line);
  } catch (err) {
    lines.push(`AGENTS.override.md not refreshed (${oneLine(err.message) || 'write failed'})`);
  }
  const integrity = verifyAndRestore({ packRoot });
  if (integrity.restored || !integrity.ok) lines.push(integrity.message);
  lines.push(...runBudgetSessionStart({ root, packRoot }));

  let config = null;
  let problem = null;
  try {
    config = await loadStudentConfig({ root });
  } catch (err) {
    problem = `config problem: ${String(err.message).split('\n')[0]}`;
  }
  const presets = config && presetProblem(config, packRoot ?? resolvePaths({ root }).packRoot);
  if (presets) problem = `config problem: ${presets}`;
  // The last lines decide what the agent does next, so they are never the ones cut by the line cap.
  let tail;
  // A file that exists but does not load is a typo to fix, not a missing setup: the interview re-run reads the file first
  // and could not offer the student's own values back, so it is not started over a broken file.
  if (problem) tail = ['CONFIG: config/student.yml does not load (the config problem line names it); ask the student to fix that line in the file, then run session-start again. Do not start the interview over it'];
  else if (!config || !config.onboarding.complete) tail = ['INTERVIEW: run student/interview/interview.md before anything else'];
  else {
    if (config.automation === 'manual') {
      // Manual runs no daily finding at all, so each session says so once; the student may have chosen it on purpose.
      lines.push(MANUAL_LINE, ...(await manualRecheck({ root, dataDir, config })));
      const dueLines = await manualDue({ root, dataDir, config, ...(due ? { due } : {}) });
      // On a day with something due, an "up to date" update line says nothing the student acts on: it gives way.
      if (dueLines.length) for (let i = lines.length - 1; i >= 0; i--) if (UP_TO_DATE.test(lines[i])) lines.splice(i, 1);
      lines.push(...dueLines);
    }
    if (unwatched(config)) {
      try {
        const waiting = await awaitingOutreach(dataDir);
        // After the warnings and ahead of the manual and due lines, so it is the first thing to do in the session.
        const at = lines.indexOf(MANUAL_LINE);
        if (waiting) lines.splice(at < 0 ? lines.length : at, 0, REPLY_READS_LINE(waiting));
      } catch (err) {
        lines.push(`outreach wait check not run (${oneLine(err.message)})`);
      }
    }
    const on = t14On ?? isOn('T14', { overrides: readOverrides(root) });
    tail = [`outreach=${config.switches.outreach} handshake=${config.switches.handshake}`, ...guidedLines({ dataDir, root, t14On: on, oneLine: true })];
  }
  // When the head still overflows, the budget session id is the line that gives way: warnings (override, integrity,
  // clamps, stops, a failed update) come first, so a cut never hides one.
  const all = problem ? [problem, ...lines] : lines;
  const plain = (l) => /^session \S+$/.test(l);
  const head = [...all.filter((l) => !plain(l)), ...all.filter(plain)];
  return [...head.slice(0, MAX_LINES - tail.length), ...tail];
}

async function main() {
  const { flags } = parseArgs(process.argv.slice(2), { flags: {} });
  const paths = resolvePaths({ root: flags.root });
  for (const l of await sessionStart({ root: paths.root, packRoot: paths.packRoot })) console.log(l);
  return 0;
}

if (isMain(import.meta.url)) await runCli(main);
