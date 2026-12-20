#!/usr/bin/env node
// The setup checklist after install, run by plain code with zero model calls: install state, interview done, resume
// built from the template and passing check-resume, the browser extension set up (Claude in Chrome, or the Codex Chrome
// plugin, in the student's own Chrome; confirmed with --browser-ready, never opened or probed here), the student's
// one-time sign-ins in that Chrome (LinkedIn, Gmail, Handshake), schedule installed (or, for automation: manual, no job
// needed; once a job is installed an unset chrome_in_schedule is
// recorded as no: scheduled reads stay off until tools/read-probe.mjs passes). It fixes what it can itself (folders,
// defaults, the resume build) and stops only at a step that is the student's: the extension or a sign-in. Every run ends
// with the Next/Type/Why block.
// A sign-in the student skipped (interview Part A allows "skip" for each; recorded as skipped in
// data/interview-answers.json, or later with --skip-signin) counts as settled, so setup can still complete.
// Once the schedule step is done it asks, once, for the class timetable; --classes "Mon Wed 10:00-11:15; Tue Thu 1-2:30pm"
// seeds after_apply.interview_days, interview_hours and oa_hours around it (lib/shared/after-apply.mjs
// scheduleFromClasses), only for the keys config/student.yml does not set yet.
// Once the schedule is installed it also asks, once, whether the student wants phone alerts (optional): --push-url
// https://ntfy.sh/<topic> puts the URL in .env as CAREER_OPS_PUSH_URL (never in config/student.yml, which names only the
// variable) and turns outreach.ping to push, so OA and invite alerts, failed runs and a daily run missing for 30 hours
// reach the phone as counts only.
// The schedule step depends only on install and interview, never on the browser extension, sign-ins or resume check.
// Once a job is installed it offers once, default no, to turn on mailbox.schedule; --mailbox-schedule on|off records the
// answer, and mail is never read by the schedule without that on.
// Usage: setup-flow.mjs [--browser-ready] [--signed-in LinkedIn,Gmail,Handshake] [--skip-signin Handshake] [--slot-cmd CMD]
//        [--classes "TIMETABLE"] [--push-url https://...] [--mailbox-schedule on|off] [--root R] [--data-dir D] [--today D]
// Exit 0 always; the block says what is next.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { shownPath, staleness } from '../lib/ats-read.mjs';
import { isMain, parseArgs, runCli } from '../lib/args.mjs';
import { listBatches, openFinishYourself, readBatch, unsubmittedItems } from '../lib/batch-file.mjs';
import { createClock } from '../lib/clock.mjs';
import { loadStudentConfig, writeConfigKey } from '../lib/config.mjs';
import { isOn, readOverrides } from '../lib/levers.mjs';
import { SIGN_IN_SITES, guidedFooter, nextStep } from '../lib/next-step.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { answerLocation } from '../lib/ats-boards.mjs';
import { savedPostingAnswer } from '../lib/ats-fields.mjs';
import { cvAnswers, matchQuestion, normalize, readProfileAnswers } from '../lib/profile-answers.mjs';
import { bankFromCv } from '../lib/shared/bullet-bank.mjs';
import { fillCheck } from '../lib/shared/fill-check.mjs';
import { append, zeroRow } from '../lib/usage-ledger.mjs';
import { LINKEDIN_ACK_LINE, ackGiven } from '../lib/shared/linkedin-guard.mjs';
import { scheduleFromClasses } from '../lib/shared/after-apply.mjs';
import { pushSetUp } from '../lib/outreach-ping.mjs';
import * as yaml from 'js-yaml';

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

// The pipeline half of the next-step state: outreach batches waiting for approval with their message counts, the
// application items still to fill in a session (no approval: each goes only after the student says submit at its
// summary), unknown questions (the count and the questions as asked), finish-yourself items.
// Unknown questions are read from the fill plans of the items still to fill; with answers given, a question the answer
// bank now covers no longer counts.
export function pipelineState(dataDir, { answers = null } = {}) {
  const batches = listBatches(dataDir).map((id) => readBatch(dataDir, id)).filter(Boolean);
  const rows = actionRowsSync(dataDir);
  const waiting = batches.filter((b) => b.kind !== 'apply' && !b.approved && b.items.length);
  const toFill = batches.flatMap((b) => unsubmittedItems(b, rows).map((n) => b.items[n - 1]));
  // Normalized question -> the question as the form asked it, for the guided line.
  const unknown = new Map();
  for (const it of [...toFill, ...waiting.flatMap((b) => b.items)]) {
    if (!it.plan || !existsSync(it.plan)) continue;
    try {
      const plan = JSON.parse(readFileSync(it.plan, 'utf8'));
      for (const q of plan.unknown ?? []) {
        if (!unknown.has(normalize(q)) && (!answers || (matchQuestion(answers, q) ?? savedPostingAnswer(answers, q, answerLocation(plan))) === undefined)) unknown.set(normalize(q), q);
      }
    } catch {
      // an unreadable plan adds no question
    }
  }
  return {
    batchesWaiting: waiting.length, jobsWaiting: toFill.length, messagesWaiting: waiting.reduce((n, b) => n + b.items.length, 0), unknownQuestions: unknown.size, questions: [...unknown.values()],
    // Only the entries not yet submitted or dropped, one per job (r8 AP-4): a job the student finished and said
    // "submitted" about, or dropped, stops counting.
    finishYourself: openFinishYourself(batches, rows).length,
  };
}

// The action log rows (action and detail are all pipelineState reads), read synchronously; [] when there is no log.
function actionRowsSync(dataDir) {
  const file = join(dataDir, 'action-log.tsv');
  if (!existsSync(file)) return [];
  const [head = '', ...lines] = readFileSync(file, 'utf8').split('\n').filter(Boolean);
  const cols = head.split('\t');
  return lines.map((line) => Object.fromEntries(line.split('\t').map((v, i) => [cols[i], v])));
}

// A sign-in is settled when it is done (true) or the student skipped it ('skipped').
const settled = (value) => value === true || value === 'skipped';
export const setupComplete = (state) => Boolean(state.installed && state.interview && state.resume && state.chrome && state.schedule && SIGN_IN_SITES.every((s) => settled(state.signins?.[s])));

// The sign-ins the interview recorded as skipped (data/interview-answers.json signins: gmail, linkedin, handshake are
// ok, skipped or failed), as SIGN_IN_SITES names; none when the file is missing or unreadable.
function skippedInInterview(dataDir) {
  try {
    const signins = JSON.parse(readFileSync(join(dataDir, 'interview-answers.json'), 'utf8'))?.signins ?? {};
    return SIGN_IN_SITES.filter((s) => signins[s.toLowerCase()] === 'skipped');
  } catch {
    return [];
  }
}

// Whether the interview recorded an automation choice (data/interview-answers.json automation). A student who never
// answered still has the shipped 'manual' default, which runs no daily finding at all.
function interviewChoseAutomation(dataDir) {
  return Boolean(interviewAnswers(dataDir).automation);
}

// data/interview-answers.json, or {} when it is missing or unreadable.
function interviewAnswers(dataDir) {
  try {
    return JSON.parse(readFileSync(join(dataDir, 'interview-answers.json'), 'utf8')) ?? {};
  } catch {
    return {};
  }
}

// The finding gates a student may leave closed: each keeps one source of new postings off until the student opens it.
export const FINDING_GATES = Object.freeze([
  { name: 'Gmail alert reading', closed: (c) => c?.mailbox?.schedule !== 'on', how: 'say "settings" and set mailbox.schedule to on' },
  { name: 'LinkedIn job search', closed: (c) => !ackGiven(c?.outreach?.linkedin_risk_ack), how: 'read the LinkedIn risk notice and acknowledge it (node student/scripts/linkedin-guard.mjs ack)' },
]);

/**
 * findingGatesAsk({ config, root, today, say }) -> whether it asked. One question naming each closed gate and how to open
 * it, then finding_gates_asked=<today>; nothing when every gate is open or the question was asked before. It never
 * opens a gate: that stays the student's answer.
 */
export function findingGatesAsk({ config, root, today, say, except = [] }) {
  const closed = FINDING_GATES.filter((g) => g.closed(config) && !except.includes(g.name));
  if (!config || !closed.length || config.finding_gates_asked) return false;
  say(`setup: ${closed.length} way(s) of finding jobs are off. Open any? ${closed.map((g) => `${g.name}: ${g.how}`).join('; ')}. I ask this once.`);
  writeConfigKey({ root }, 'finding_gates_asked', today);
  return true;
}

/**
 * mailboxAsk({ config, root, dataDir, today, say }) -> whether it offered. One plain offer, default no, to turn on
 * mailbox.schedule so the scheduled runs read job-alert mail, then mailbox_schedule_asked=<today>; nothing when it is
 * already on or was offered before, when the mail path is not the connector (saveMailboxSchedule would refuse a yes), or
 * when the interview already recorded an inbox_schedule answer (data/interview-answers.json). It never turns the
 * schedule on: only the student's answer (--mailbox-schedule on) does.
 */
export function mailboxAsk({ config, root, dataDir, today, say }) {
  if (!config || config.mailbox?.schedule === 'on' || config.mailbox_schedule_asked) return false;
  if ((config.mailbox?.backend ?? 'connector') !== 'connector') return false;
  if (dataDir && interviewAnswers(dataDir).inbox_schedule !== undefined) return false;
  say('setup: read your job-alert mail on a schedule? Off unless you say yes; with it on, the daily and hourly runs read job-alert emails in your Gmail with read-only tools and add those jobs to your queue. Type: node student/scripts/setup-flow.mjs --mailbox-schedule on (or off to keep it off)');
  writeConfigKey({ root }, 'mailbox_schedule_asked', today);
  return true;
}

/**
 * saveMailboxSchedule({ root, config, value, today, say }) -> true when saved. Records the student's answer to the
 * mailbox offer: off keeps mail unread by the schedule; on is refused while automation is manual or the mail path is
 * not the connector, the same conditions as inboxSchedule in interview/apply-answers.mjs.
 */
export function saveMailboxSchedule({ root, config, value, today, say }) {
  const v = String(value ?? '').trim().toLowerCase();
  if (v !== 'on' && v !== 'off') {
    say('setup: --mailbox-schedule takes on or off; nothing saved');
    return false;
  }
  if (v === 'on' && (config.automation ?? 'manual') === 'manual') {
    say('setup: mailbox.schedule stays off: automation is manual, so nothing would start the scheduled mail read');
    return false;
  }
  if (v === 'on' && (config.mailbox?.backend ?? 'connector') !== 'connector') {
    say(`setup: mailbox.schedule stays off: the mail path is ${config.mailbox.backend} and the scheduled read uses the Gmail connector`);
    return false;
  }
  writeConfigKey({ root }, 'mailbox.schedule', v);
  writeConfigKey({ root }, 'mailbox_schedule_asked', today);
  say(v === 'on' ? 'setup: mailbox.schedule is on: the scheduled runs read job-alert mail with Gmail read tools only (the hourly read also waits for the Gmail read check)' : 'setup: mailbox.schedule is off: the schedule never reads your mail; say "check my inbox" in a session to read it');
  return true;
}

// Default steps. Imported on use so session-start, which reads only the state helpers, loads none of them.
/**
 * schoolAsk({ config, root, state, today, say }) -> whether it asked. One optional question for the alumni lane of the
 * LinkedIn contact search, proposing the school cv.md's Education names, then state.school_asked=<today> (setup-state.json),
 * so a skip is never asked again. Nothing when outreach.school is set or the question was asked before. The answer is
 * saved with settings.mjs set school; nothing is written here but the asked date.
 */
export function schoolAsk({ config, root, state, today, say }) {
  if (!config || String(config.outreach?.school ?? '').trim() || state.school_asked) return false;
  const proposed = cvAnswers(root).school ?? '';
  say(`setup: school for alumni search, optional: say it or skip${proposed ? ` (your resume names ${proposed})` : ''}. Type: node student/scripts/settings.mjs set school "<school>"`);
  state.school_asked = today;
  return true;
}

// The after_apply keys the student's own config/student.yml sets (a default never counts as set).
function ownAfterApply(root) {
  try {
    const file = join(resolvePaths({ root }).configDir, 'student.yml');
    const doc = existsSync(file) ? yaml.load(readFileSync(file, 'utf8')) : null;
    return doc?.after_apply && typeof doc.after_apply === 'object' ? doc.after_apply : {};
  } catch {
    return {};
  }
}
const CLASS_KEYS = ['interview_days', 'interview_hours', 'oa_hours'];

/**
 * seedClassSchedule({ root, text, say }) -> the keys written. Reads the timetable with scheduleFromClasses and writes each
 * of after_apply.interview_days, interview_hours and oa_hours the student's config does not set yet; a key already set
 * is kept (settings changes it).
 */
export function seedClassSchedule({ root, text, say }) {
  const plan = scheduleFromClasses(text);
  if (!plan) {
    say('setup: no day with a class time found; write it like "Mon Wed 10:00-11:15; Tue Thu 1-2:30pm"');
    return [];
  }
  const own = ownAfterApply(root);
  const written = [];
  for (const key of CLASS_KEYS) {
    if (!plan[key] || own[key] !== undefined) continue;
    writeConfigKey({ root }, `after_apply.${key}`, plan[key]);
    written.push(`${key} ${plan[key].join(', ')}`);
  }
  say(written.length ? `setup: from your ${plan.classes} class time(s): ${written.join('; ')}` : 'setup: your interview and OA hours are already set, or no free window was found; nothing changed');
  return written;
}

/**
 * classScheduleAsk({ config, root, state, today, say }) -> whether it asked. One optional question for the class
 * timetable, so interview slots and OA blocks avoid classes, then state.classes_asked=<today>; nothing when the student's
 * config already sets interview_hours and oa_hours or the question was asked before.
 */
export function classScheduleAsk({ config, root, state, today, say }) {
  if (!config || state.classes_asked) return false;
  const own = ownAfterApply(root);
  if (own.interview_hours !== undefined && own.oa_hours !== undefined) return false;
  say('setup: when are your classes? Interview times and OA work blocks are then offered around them; optional, say them or skip. Type: node student/scripts/setup-flow.mjs --classes "Mon Wed 10:00-11:15; Tue Thu 1-2:30pm"');
  state.classes_asked = today;
  return true;
}

// The environment variable that holds the push URL, in the career-ops folder's .env (lib/outreach-ping.mjs reads it there
// when the scheduled job's environment does not carry it).
export const PUSH_ENV = 'CAREER_OPS_PUSH_URL';

/**
 * pushAsk({ config, state, today, say }) -> whether it asked. One optional question for a phone push URL once a schedule
 * runs, then state.push_asked=<today>; nothing when push is already set up, automation is manual or it was asked before.
 */
export function pushAsk({ config, state, today, say }) {
  if (!config || state.push_asked || pushSetUp(config) || config.automation === 'manual') return false;
  say(`setup: phone alerts (optional): a short push when an online assessment or an interview invite arrives, a scheduled run fails, or no daily run has happened for 30 hours; it carries counts only, never a name or a company. Install the free ntfy app, subscribe to a topic name only you know, then type: node student/scripts/setup-flow.mjs --push-url https://ntfy.sh/<your-topic>. Or skip it and read the digest instead.`);
  state.push_asked = today;
  return true;
}

/**
 * savePushUrl({ root, url, say }) -> true when saved. An https URL goes into <root>/.env as CAREER_OPS_PUSH_URL (an
 * existing line is replaced, other lines kept); config/student.yml gets only the variable's name
 * (outreach.ping_push_url_env) and outreach.ping: push. Anything else is refused with a line.
 */
export function savePushUrl({ root, url, say }) {
  const text = String(url ?? '').trim();
  let ok = false;
  try {
    ok = new URL(text).protocol === 'https:' && !/\s/.test(text);
  } catch {
    ok = false;
  }
  if (!ok) {
    say('setup: the push URL must be one https address, such as https://ntfy.sh/<your-topic>; nothing saved');
    return false;
  }
  const envFile = join(root, '.env');
  const before = (existsSync(envFile) ? readFileSync(envFile, 'utf8') : '').replace(/\s+$/, '');
  const kept = before ? before.split('\n').filter((l) => !new RegExp(`^\\s*(?:export\\s+)?${PUSH_ENV}\\s*=`).test(l)) : [];
  writeFileSync(envFile, `${[...kept, `${PUSH_ENV}=${text}`].join('\n')}\n`, { mode: 0o600 });
  writeConfigKey({ root }, 'outreach.ping_push_url_env', PUSH_ENV);
  writeConfigKey({ root }, 'outreach.ping', 'push');
  say(`setup: phone alerts on; the URL is in .env as ${PUSH_ENV} (config/student.yml names only the variable), and every push carries counts only`);
  return true;
}

function defaultDeps({ paths, config }) {
  return {
    buildResume: async ({ cvFile, outDir }) => (await import('./build-resume.mjs')).buildResume({ root: paths.root, cvFile, outDir, config }),
    atsCheck: async (files) => (await import('./fill-plan.mjs')).atsCheck(files),
    // Only checks: installing the schedule picks a time, which is the interview's Part D answer.
    schedule: async () => scheduleStep({ readJob: async () => (await import('./schedule.mjs')).readJob() }),
    say: (line) => console.log(line),
    permissions: async (lines) => (await import('../setup.mjs')).claudeSettings({ root: paths.root, packRoot: paths.packRoot, lines }),
  };
}

// The schedule step: done when a daily job is installed. It runs no probe: scheduled reads open only after
// tools/read-probe.mjs passes on the student's machine.
export async function scheduleStep({ readJob }) {
  return { code: (await readJob()) ? 0 : 1 };
}

const CHROME_REACH = ['yes', 'no'];

// After the schedule step: an unset chrome_in_schedule becomes no, never stays unset, so the daily autopilot runs and
// the scheduled reads stay off until the read probe passes and the student sets yes. Returns the line to say, or null
// when the key was already recorded.
export async function recordChromeReach(root) {
  const config = await loadStudentConfig({ root }).catch(() => null);
  if (!config || CHROME_REACH.includes(config.chrome_in_schedule)) return null;
  writeConfigKey({ root }, 'chrome_in_schedule', 'no');
  return 'setup: chrome_in_schedule is no: the daily autopilot prepares your batches and the browser steps wait for "run my browser queue"; scheduled reads turn on after tools/read-probe.mjs passes (docs/browser.md)';
}

const lastLine = (res) => String(res?.error || res?.stdout || res?.stderr || '').trim().split('\n').pop();

/**
 * Runs the steps in order and stops at the first one that is not done; deps { buildResume, atsCheck, schedule, say }
 * are injected by tests. The browser step is done once the student passed --browser-ready (state.chrome keeps it). The key stays named `chrome`
 * because setup-state.json on student machines and setupComplete already read it; renaming it would reset finished setups.
 * Returns { lines, state, next }.
 */
export async function setupFlow({ paths: given, flags = {}, today, deps = {} }) {
  const paths = { ...resolvePaths({ root: given.root, dataDir: given.dataDir }), ...given };
  mkdirSync(paths.dataDir, { recursive: true });
  let config = null;
  let problem = null;
  try {
    config = await loadStudentConfig({ root: paths.root });
  } catch (err) {
    problem = String(err.message).split('\n')[0];
  }
  const d = { ...defaultDeps({ paths, config }), ...deps };
  const lines = [];
  const say = (line) => {
    lines.push(line);
    d.say(line);
  };
  // A file that exists but does not load is a typo to fix, not a missing setup, as session-start says: the interview
  // re-run reads the file first and could not offer the student's own values back, so setup stops here and writes no
  // step result over it.
  if (problem) {
    say(`config problem: ${problem}`);
    say('setup: config/student.yml does not load, so setup stops here; fix the line the config problem names, then run setup again. The setup interview is not started over a broken file');
    const next = { step: 'fix the line in config/student.yml that the config problem names', prompt: 'done, check again', why: "the file holds your setup answers, so a new setup interview would start from blank ones. Once it loads, I'll run setup again, approve?" };
    say('');
    for (const line of guidedFooter(next)) say(line);
    return { lines, state: readSetupState(paths.dataDir), next };
  }

  const slot = String(flags.slotCmd ?? process.env.BROWSER_SLOT_CMD ?? '').trim();
  if (config && slot && config.browser?.slot_cmd !== slot) {
    writeConfigKey({ root: paths.root }, 'browser.slot_cmd', slot);
    say('setup: browser slot command saved to config/student.yml');
  }
  if (config && String(flags.classes ?? '').trim()) seedClassSchedule({ root: paths.root, text: flags.classes, say });
  if (config && String(flags.pushUrl ?? '').trim() && savePushUrl({ root: paths.root, url: flags.pushUrl, say })) config = await loadStudentConfig({ root: paths.root });
  else if (!config && String(flags.pushUrl ?? '').trim()) say('setup: the push URL was not saved: config/student.yml does not exist yet; finish setup, then run it again with --push-url');
  if (config && String(flags.mailboxSchedule ?? '').trim() && saveMailboxSchedule({ root: paths.root, config, value: flags.mailboxSchedule, today, say })) config = await loadStudentConfig({ root: paths.root });

  // New pack permissions merge into an existing .claude/settings.local.json, keeping every entry the student has there
  // (setup.mjs writes a missing file).
  if (existsSync(join(paths.root, '.claude', 'settings.local.json'))) {
    const merged = [];
    await d.permissions(merged);
    for (const l of merged.filter((x) => x.startsWith('done:'))) say(`setup: ${l.slice(6)}`);
  }

  const state = { signins: {}, ...readSetupState(paths.dataDir) };
  const sites = (list) => String(list ?? '').split(',').map((s) => s.trim()).filter(Boolean).map((site) => SIGN_IN_SITES.find((s) => s.toLowerCase() === site.toLowerCase())).filter(Boolean);
  // A skip never replaces a sign-in already done; a later --signed-in replaces a skip.
  for (const known of [...skippedInInterview(paths.dataDir), ...sites(flags.skipSignin)]) if (state.signins[known] !== true) state.signins = { ...state.signins, [known]: 'skipped' };
  for (const known of sites(flags.signedIn)) state.signins = { ...state.signins, [known]: true };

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
      // Only a resume that passed the check replaces resume.pdf, so a failed one is never marked fresh on the next run.
      const { discardResume, promoteResume } = await import('./build-resume.mjs');
      if (!check?.ok) return discardResume(built), say(`setup: resume built but failed the ATS check: ${(check?.problems ?? []).join('; ')}`), false;
      promoteResume(built);
      say('setup: resume built from the template and passed the ATS check');
      // A near-empty bullet bank cannot fill a page, so setup points at the guided intake; it never blocks setup.
      const cvText = readFileSync(cvFile, 'utf8');
      const gap = fillCheck({ fill: check.fill?.fill ?? null, pages: check.fill?.pages ?? 1, cvText, bank: bankFromCv(cvText) });
      if (gap.status === 'intake') say(`setup: your resume has few bullets yet, so a guided intake of ${gap.questions.length} questions fills it from your own facts; I'll ask them one at a time, approve? Type: node student/scripts/bank.mjs fill`);
      return true;
    }],
    // The extension is the student's to install and sign in: recorded from --browser-ready, never opened here.
    ['chrome', async () => {
      if (state.chrome || flags.browserReady) return true;
      say('setup: install Claude in Chrome (or the Codex Chrome plugin) in your own Chrome, signed in to your Claude account, then tell me (docs/browser.md)');
      return false;
    }],
    // Sign-ins are the student's, in their own Chrome: recorded from --signed-in (or skipped), never attempted.
    ['signins', async () => SIGN_IN_SITES.every((s) => settled(state.signins[s]))],
    ['schedule', async () => {
      // Discovery reads public boards with zero model calls, so a student who never chose gets it instead of nothing;
      // an explicit interview answer (manual included) is never changed.
      if (config && config.automation === 'manual' && !interviewChoseAutomation(paths.dataDir)) {
        writeConfigKey({ root: paths.root }, 'automation', 'scheduled-discovery');
        config = { ...config, automation: 'scheduled-discovery' };
        say('setup: automation set to scheduled-discovery (daily job finding, no model calls); say "automation manual" to turn it off');
      }
      const res = await d.schedule({ root: paths.root });
      if (res?.code !== 0) {
        // A manual student installs no job (interview Part D step 3), so a missing job is the expected end state; without
        // this, setup never completes and every session start repeats the SETUP line.
        if (config?.automation !== 'manual') return false;
        say('setup: automation is manual, so no schedule is installed; runs happen when you ask in a session');
        classScheduleAsk({ config, root: paths.root, state, today, say });
        return true;
      }
      const reach = await recordChromeReach(paths.root);
      if (reach) say(reach);
      // The Gmail gate has its own offer, so the finding-gates question names only the others.
      mailboxAsk({ config, root: paths.root, dataDir: paths.dataDir, today, say });
      findingGatesAsk({ config, root: paths.root, today, say, except: ['Gmail alert reading'] });
      schoolAsk({ config, root: paths.root, state, today, say });
      classScheduleAsk({ config, root: paths.root, state, today, say });
      pushAsk({ config, state, today, say });
      return true;
    }],
  ];
  // Steps after the first one not done are not re-run; they keep the result saved by an earlier run. The schedule step
  // is its own: zero-model discovery needs no browser, sign-in or resume, so it runs once install and interview are done,
  // whatever the steps before it returned, and its result stops nothing.
  const ownNeeds = { schedule: ['installed', 'interview'] };
  let stopped = false;
  for (const [name, run] of steps) {
    if (name !== 'signins') state[name] = Boolean(state[name]);
    const needs = ownNeeds[name];
    if (needs ? !needs.every((n) => state[n]) : stopped) continue;
    const done = await run();
    if (name !== 'signins') state[name] = done;
    if (!needs) stopped = !done;
  }
  writeState(paths.dataDir, state);

  const report = [['install', state.installed], ['interview', state.interview], ['resume', state.resume], ['browser extension', state.chrome], ...SIGN_IN_SITES.map((s) => [`sign-in ${s}`, state.signins[s] === 'skipped' ? 'skipped' : state.signins[s] === true]), ['schedule', state.schedule]];
  for (const [name, done] of report) say(`setup ${name}${name.startsWith('sign-in') ? ' in your own Chrome' : ''}: ${done === 'skipped' ? 'skipped' : done ? 'done' : 'not yet'}`);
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
  const { flags } = parseArgs(process.argv.slice(2), { flags: { 'browser-ready': 'boolean', 'signed-in': 'string', 'skip-signin': 'string', 'slot-cmd': 'string', classes: 'string', 'push-url': 'string', 'mailbox-schedule': 'string' } });
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const today = createClock({ today: flags.today }).today();
  await setupFlow({ paths, flags, today });
  return 0;
}

if (isMain(import.meta.url)) await runCli(main);
