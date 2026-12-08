#!/usr/bin/env node
// The setup checklist after install, run by plain code with zero model calls: install state, interview done, resume
// built from the template and passing check-resume, automation Chrome open, the student's one-time sign-ins (LinkedIn,
// Gmail, Handshake), schedule installed (then the schedule probe records chrome_in_schedule, and an answer it could not
// give is recorded as no). It fixes what it can itself (folders, defaults, the resume build) and stops only at a step
// that is the student's: a sign-in. Every run ends with the Next/Type/Why block.
// Usage: setup-flow.mjs [--signed-in LinkedIn,Gmail,Handshake] [--slot-cmd CMD] [--root R] [--data-dir D] [--today D]
// Exit 0 always; the block says what is next.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { shownPath, staleness } from '../lib/ats-read.mjs';
import { isMain, parseArgs, runCli } from '../lib/args.mjs';
import { listBatches, readBatch } from '../lib/batch-file.mjs';
import { createClock } from '../lib/clock.mjs';
import { loadStudentConfig, writeConfigKey } from '../lib/config.mjs';
import { isOn, readOverrides } from '../lib/levers.mjs';
import { SIGN_IN_SITES, guidedFooter, nextStep } from '../lib/next-step.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { RECHECK_OFFER, probeUnsure, readProbeState, writeProbeState } from '../lib/probe-state.mjs';
import { matchQuestion, normalize, readProfileAnswers } from '../lib/profile-answers.mjs';
import { runResult } from '../lib/run.mjs';
import { bankFromCv } from '../lib/shared/bullet-bank.mjs';
import { fillCheck } from '../lib/shared/fill-check.mjs';
import { append, zeroRow } from '../lib/usage-ledger.mjs';
import { LINKEDIN_ACK_LINE, ackGiven } from '../lib/shared/linkedin-guard.mjs';

export const STATE_FILE = 'setup-state.json';
export const CACHE_FILE = '.profile-cache.json';

// Parsed setup state, or an empty sign-in map when no file exists.
// A missing or unreadable state file reads as nothing done yet, so session-start keeps going and setup-flow redoes the
// steps.
export function readSetupState(dataDir) {
  const file = join(dataDir, STATE_FILE);
  if (!existsSync(file)) return { signins: {} };
  try {
    const state = JSON.parse(readFileSync(file, 'utf8'));
    return state && typeof state === 'object' && !Array.isArray(state) ? state : { signins: {} };
  } catch {
    return { signins: {} };
  }
}

const writeState = (dataDir, state) => {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, STATE_FILE), `${JSON.stringify(state, null, 2)}\n`);
};

const sha = (text) => createHash('sha256').update(text).digest('hex');

// cv.md and profile.yml are parsed once per content hash, so later steps read the cache instead of the files (T15).
export function cachedProfile({ root, dataDir, cacheOn = true }) {
  const read = (f) => (existsSync(f) ? readFileSync(f, 'utf8') : '');
  const cv = read(join(root, 'cv.md'));
  const profile = read(join(root, 'config', 'profile.yml'));
  const key = sha(`${cv}\0${profile}`);
  const file = join(dataDir, CACHE_FILE);
  if (cacheOn && existsSync(file)) {
    const cached = JSON.parse(readFileSync(file, 'utf8'));
    if (cached.key === key) return { ...cached, fromCache: true };
  }
  const facts = { key, name: /^#\s+(.+)$/m.exec(cv)?.[1]?.trim() ?? '', sections: [...cv.matchAll(/^##\s+(.+)$/gm)].map((m) => m[1].trim()), hasProfile: Boolean(profile) };
  if (cacheOn) {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(file, `${JSON.stringify(facts)}\n`);
  }
  return { ...facts, fromCache: false };
}

// The pipeline half of the next-step state: batches waiting with their job and message counts, unknown questions (the
// count and the questions as asked), finish-yourself items.
// Unknown questions are read from the fill plans of batches still waiting for approval; with answers given, a question
// the answer bank now covers no longer counts.
export function pipelineState(dataDir, { answers = null } = {}) {
  const batches = listBatches(dataDir).map((id) => readBatch(dataDir, id)).filter(Boolean);
  const waiting = batches.filter((b) => !b.approved && b.items.length);
  // Normalized question -> the question as the form asked it, for the guided line.
  const unknown = new Map();
  for (const it of waiting.flatMap((b) => b.items)) {
    if (!it.plan || !existsSync(it.plan)) continue;
    try {
      for (const q of JSON.parse(readFileSync(it.plan, 'utf8')).unknown ?? []) {
        if (!unknown.has(normalize(q)) && (!answers || matchQuestion(answers, q) === undefined)) unknown.set(normalize(q), q);
      }
    } catch {
      // an unreadable plan adds no question
    }
  }
  const items = (kind) => waiting.filter((b) => (kind === 'apply' ? b.kind === 'apply' : b.kind !== 'apply')).reduce((n, b) => n + b.items.length, 0);
  return {
    batchesWaiting: waiting.length, jobsWaiting: items('apply'), messagesWaiting: items('outreach'), unknownQuestions: unknown.size, questions: [...unknown.values()],
    finishYourself: batches.reduce((n, b) => n + (b.finishYourself?.length ?? 0), 0),
  };
}

export const setupComplete = (state) => Boolean(state.installed && state.interview && state.resume && state.chrome && state.schedule && SIGN_IN_SITES.every((s) => state.signins?.[s]));

// Default steps. Imported on use so session-start, which reads only the state helpers, loads none of them.
function defaultDeps({ paths, config }) {
  const script = (name) => join(paths.packRoot, 'scripts', name);
  return {
    buildResume: async ({ cvFile, outDir }) => (await import('./build-resume.mjs')).buildResume({ root: paths.root, cvFile, outDir, config }),
    atsCheck: async (files) => (await import('./fill-plan.mjs')).atsCheck(files),
    // chrome.mjs open runs the browser-slot gate itself and returns at once when the automation Chrome is already up.
    chrome: async () => runResult(process.execPath, [script('chrome.mjs'), 'open', '--root', paths.root, '--data-dir', paths.dataDir], { cwd: paths.root }),
    // Only checks: installing the schedule picks a time, which is the interview's Part D answer.
    schedule: async () => scheduleStep({
      config,
      readJob: async () => (await import('./schedule.mjs')).readJob(),
      runProbe: async () => {
        const probe = join(paths.packRoot, 'tools', 'schedule-probe.mjs');
        return existsSync(probe) ? runResult(process.execPath, [probe, '--root', paths.root, '--data-dir', paths.dataDir], { cwd: paths.root }) : null;
      },
    }),
    say: (line) => console.log(line),
  };
}

// The schedule step: done when a daily job is installed. While chrome_in_schedule is not recorded yet it then runs
// tools/schedule-probe.mjs once (a one-shot scheduled job that checks whether a scheduled run reaches the automation
// Chrome and writes yes or no). Returns { code, probe } with the probe's last line, or null when it did not run.
export async function scheduleStep({ config, readJob, runProbe }) {
  if (!(await readJob())) return { code: 1, probe: null };
  if (CHROME_REACH.includes(config?.chrome_in_schedule)) return { code: 0, probe: null };
  const res = await runProbe();
  return { code: 0, probe: res ? lastLine(res) || `exit ${res.code}` : null };
}

const CHROME_REACH = ['yes', 'no'];

// After the schedule step: a chrome_in_schedule the probe could not answer (no scheduler on Linux, the probe job could
// not be installed or timed out, the automation Chrome was closed) becomes no, never stays unset, so the daily autopilot
// runs and its Chrome steps wait for a session. Returns the line to say, or null when the key was already recorded.
// The probe's own reason (lib/probe-state.mjs) stays when it ran; without one the reason is no-probe.
export async function recordChromeReach(root, dataDir = null) {
  const config = await loadStudentConfig({ root }).catch(() => null);
  if (!config || CHROME_REACH.includes(config.chrome_in_schedule)) return null;
  writeConfigKey({ root }, 'chrome_in_schedule', 'no');
  if (dataDir) {
    const reason = readProbeState(dataDir)?.reason ?? 'no-probe';
    writeProbeState(dataDir, { value: 'no', reason, date: new Date().toISOString().slice(0, 10) });
    if (probeUnsure(dataDir)) return `setup: the schedule probe could not tell whether a scheduled run reaches the automation Chrome (${reason}), so chrome_in_schedule is no for now: the daily autopilot prepares your batches and its Chrome steps wait for a session. ${RECHECK_OFFER}`;
  }
  return 'setup: the schedule probe could not tell whether a scheduled run reaches the automation Chrome, so chrome_in_schedule is no: the daily autopilot prepares your batches and its Chrome steps wait for a session';
}

const lastLine = (res) => String(res?.error || res?.stdout || res?.stderr || '').trim().split('\n').pop();

/**
 * Runs the steps in order and stops at the first one that is not done; deps { buildResume, atsCheck, chrome, schedule,
 * say } are injected by tests. Returns { lines, state, next }.
 */
export async function setupFlow({ paths: given, flags = {}, today, deps = {} }) {
  const paths = { ...resolvePaths({ root: given.root, dataDir: given.dataDir }), ...given };
  mkdirSync(paths.dataDir, { recursive: true });
  const config = await loadStudentConfig({ root: paths.root }).catch(() => null);
  const d = { ...defaultDeps({ paths, config }), ...deps };
  const lines = [];
  const say = (line) => {
    lines.push(line);
    d.say(line);
  };

  const slot = String(flags.slotCmd ?? process.env.BROWSER_SLOT_CMD ?? '').trim();
  if (config && slot && config.browser?.slot_cmd !== slot) {
    writeConfigKey({ root: paths.root }, 'browser.slot_cmd', slot);
    say('setup: browser slot command saved to config/student.yml');
  }

  const state = { signins: {}, ...readSetupState(paths.dataDir) };
  for (const site of String(flags.signedIn ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const known = SIGN_IN_SITES.find((s) => s.toLowerCase() === site.toLowerCase());
    if (known) state.signins = { ...state.signins, [known]: true };
  }

  const cvFile = join(paths.root, 'cv.md');
  const resumeDir = join(paths.dataDir, 'resume');
  const steps = [
    ['installed', async () => existsSync(join(paths.packRoot, 'scripts', 'budget.mjs'))],
    ['interview', async () => Boolean(config?.onboarding?.complete)],
    ['resume', async () => {
      // A resume older than cv.md or the code that renders it is rebuilt, never kept (lib/ats-read.mjs staleness).
      const st = staleness(join(resumeDir, 'resume.pdf'), { cv: existsSync(cvFile) ? cvFile : null });
      if (state.resume && !st.missing && !st.newer.length) return true;
      if (state.resume && !st.missing) say(`setup: your resume is older than ${st.newer.map((f) => shownPath(f, paths.root)).join(', ')}; rebuilding it`);
      if (!existsSync(cvFile)) return say('setup: resume waits for cv.md in your career-ops folder'), false;
      cachedProfile({ root: paths.root, dataDir: paths.dataDir, cacheOn: isOn('T15', { overrides: readOverrides(paths.root) }) });
      const built = await d.buildResume({ root: paths.root, cvFile, outDir: resumeDir, config });
      if (!built?.pdf || (built.code !== undefined && built.code !== 0)) return say(`setup: resume could not be built (${lastLine(built)})`), false;
      const check = await d.atsCheck({ pdf: built.pdf, html: built.html });
      if (!check?.ok) return say(`setup: resume built but failed the ATS check: ${(check?.problems ?? []).join('; ')}`), false;
      say('setup: resume built from the template and passed the ATS check');
      // A near-empty bullet bank cannot fill a page, so setup points at the guided intake; it never blocks setup.
      const cvText = readFileSync(cvFile, 'utf8');
      const gap = fillCheck({ fill: check.fill?.fill ?? null, pages: check.fill?.pages ?? 1, cvText, bank: bankFromCv(cvText) });
      if (gap.status === 'intake') say(`setup: your resume has few bullets yet, so a guided intake of ${gap.questions.length} questions fills it from your own facts; I'll ask them one at a time, approve? Type: node student/scripts/bank.mjs fill`);
      return true;
    }],
    ['chrome', async () => {
      const res = await d.chrome({ root: paths.root, dataDir: paths.dataDir });
      if (res?.code !== 0) say(`setup: automation Chrome did not open (${lastLine(res) || `exit ${res?.code}`})`);
      return res?.code === 0;
    }],
    // Sign-ins are the student's: recorded from --signed-in, never attempted.
    ['signins', async () => SIGN_IN_SITES.every((s) => state.signins[s])],
    ['schedule', async () => {
      const res = await d.schedule({ root: paths.root });
      if (res?.code !== 0) return false;
      if (res.probe) say(`setup: ${res.probe}`);
      const reach = await recordChromeReach(paths.root, paths.dataDir);
      if (reach) say(reach);
      return true;
    }],
  ];
  // Steps after the first one not done are not re-run; they keep the result saved by an earlier run.
  let stopped = false;
  for (const [name, run] of steps) {
    if (name !== 'signins') state[name] = Boolean(state[name]);
    if (stopped) continue;
    const done = await run();
    if (name !== 'signins') state[name] = done;
    stopped = !done;
  }
  writeState(paths.dataDir, state);

  const report = [['install', state.installed], ['interview', state.interview], ['resume', state.resume], ['automation Chrome', state.chrome], ...SIGN_IN_SITES.map((s) => [`sign-in ${s}`, Boolean(state.signins[s])]), ['schedule', state.schedule]];
  for (const [name, done] of report) say(`setup ${name}: ${done ? 'done' : 'not yet'}`);
  if (!ackGiven(config?.outreach?.linkedin_risk_ack)) say(`setup linkedin risk notice: not acknowledged. ${LINKEDIN_ACK_LINE}`);
  let answers = {};
  try {
    answers = readProfileAnswers(paths.root) ?? {};
  } catch (err) {
    say(`setup: config/profile.yml could not be read (${err.message}). I'll move the broken profile.yml aside and rebuild it from your answers, approve? Type: rebuild my profile. Saved answers are not counted until then.`);
  }
  const next = nextStep({ setup: state, pipeline: pipelineState(paths.dataDir, { answers }) });
  say('');
  for (const line of guidedFooter(next)) say(line);
  await append(paths.dataDir, zeroRow({ date: today, step: 'setup', feature: 'setup', rows: report.length, source: 'session' }));
  return { lines, state, next };
}

async function main() {
  const { flags } = parseArgs(process.argv.slice(2), { flags: { 'signed-in': 'string', 'slot-cmd': 'string' } });
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const today = createClock({ today: flags.today }).today();
  await setupFlow({ paths, flags, today });
  return 0;
}

if (isMain(import.meta.url)) await runCli(main);
