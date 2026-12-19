#!/usr/bin/env node
// Settings by plain request (modes/settings.md): the student says "make my bullets more technical" or "10 applications a
// day is too many" and the matching config/student.yml key changes. The rules live in lib/shared/settings-change.mjs:
// a safety limit lowers by request and a raise is refused (raising one is a deliberate edit of config/student.yml by the
// student), and the locked-facts check is never a setting. Every write goes through writeConfigKey, which validates
// the whole file first.
// Usage: settings.mjs show | set <name> <value> | request "<words>"  [--root R]
// Exit 0 set, unchanged or shown; 2 usage, unknown setting or invalid value; 3 refused; 5 the value is missing (ask).
import { join } from 'node:path';
import { appendAction, readActionLog } from '../lib/action-log.mjs';
import { isMain, parseArgs, runCli, UsageError } from '../lib/args.mjs';
import { createClock } from '../lib/clock.mjs';
import { loadStudentConfig, writeConfigKey } from '../lib/config.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { DEFAULT_CAP, effectiveCap } from '../lib/shared/usage-cap.mjs';
import { findSetting, parseRequest, planChange } from '../lib/shared/settings-change.mjs';
import { CEILINGS, effectiveLimits, readSession } from './budget.mjs';
import { FAST_LANE_DEFAULTS, fastLaneSettings } from '../lib/shared/fast-lane.mjs';

export const EXIT = Object.freeze({ ok: 0, usage: 2, refused: 3, ask: 5 });
const FILE = 'config/student.yml';
const down = (key) => ({ tighten: 'down', ceiling: CEILINGS[key].value });

// What a student can change by asking. applications_per_day writes the planned count and the submit cap together, so
// the plan never lists more jobs than the cap lets through.
export const CATALOG = Object.freeze([
  { name: 'applications_per_day', keys: ['daily_target', 'limits.submit_per_day'], type: 'int', min: 1, safety: down('submit_per_day'), aliases: ['applications a day', 'applications per day', 'apps a day', 'applications each day', 'jobs a day', 'submits a day'], what: 'applications planned and submitted per day' },
  { name: 'connects_per_day', keys: ['limits.connect_per_day'], type: 'int', min: 0, safety: down('connect_per_day'), aliases: ['connection requests a day', 'connects a day', 'connections a day'], what: 'LinkedIn connection requests per day' },
  { name: 'connects_per_week', keys: ['limits.connect_per_rolling_7d'], type: 'int', min: 0, safety: down('connect_per_rolling_7d'), aliases: ['connection requests a week', 'connects a week', 'connections a week'], what: 'LinkedIn connection requests per rolling 7 days' },
  { name: 'messages_per_day', keys: ['limits.message_per_day'], type: 'int', min: 0, safety: down('message_per_day'), aliases: ['messages a day', 'linkedin messages'], what: 'LinkedIn messages per day' },
  { name: 'model_calls_per_day', keys: ['usage_cap.calls_per_day'], type: 'int', min: 1, safety: { tighten: 'down', ceiling: DEFAULT_CAP.callsPerDay }, aliases: ['model calls', 'usage cap', 'calls a day'], what: 'daily safety net on model calls' },
  { name: 'model_tokens_per_day', keys: ['usage_cap.tokens_per_day'], type: 'int', min: 1, safety: { tighten: 'down', ceiling: DEFAULT_CAP.tokensPerDay }, aliases: ['tokens a day', 'token cap'], what: 'daily safety net on model tokens' },
  { name: 'resume_wording', keys: ['resume.wording'], type: 'enum', values: ['balanced', 'technical'], aliases: ['technical', 'wording', 'jargon'], what: 'how technical the tailored bullets read' },
  { name: 'verb_repeat_max', keys: ['resume.verb_repeat_max'], type: 'int', min: 1, max: 5, aliases: ['same verb', 'verb repeat', 'verbs'], what: 'times one opening verb may repeat' },
  { name: 'gpa_min', keys: ['resume.gpa_min'], type: 'number', min: 0, max: 4, aliases: ['gpa'], what: 'a GPA below this is noted as worth leaving off' },
  { name: 'max_drops', keys: ['resume.max_drops'], type: 'int', min: 0, max: 6, aliases: ['bullets left out', 'drop bullets', 'leave out'], what: 'most bullets the page fit may leave out' },
  { name: 'resume_links', keys: ['resume.links'], type: 'list', aliases: ['links', 'contact line'], what: 'hosts the contact line should show' },
  { name: 'easy_apply_per_day', keys: ['limits.easy_apply_per_day'], type: 'int', min: 0, safety: down('easy_apply_per_day'), aliases: ['easy apply', 'easy applies a day'], what: 'LinkedIn Easy Apply submissions per day' },
  { name: 'school', keys: ['outreach.school'], type: 'text', aliases: ['my school', 'university', 'college'], what: 'your school, OR\'d into the LinkedIn contact search for the alumni lane ("none" clears it)' },
  { name: 'fast_lane', keys: ['fast_lane.enabled'], type: 'enum', values: ['off', 'on'], aliases: ['fast lane', '24 hour mode', 'last 24 hours', 'linkedin last 24 hours'], what: 'the LinkedIn last-24-hours fast lane (newest strong LinkedIn postings first in the daily list)' },
  { name: 'fast_lane_min_score', keys: ['fast_lane.min_score'], type: 'number', min: 0, max: 5, aliases: ['fast lane floor', 'fast lane score', 'fast lane minimum', 'fast lane min score'], what: 'the likelihood (0-5) a fast-lane pick needs' },
  { name: 'fast_lane_per_day', keys: ['fast_lane.per_day'], type: 'int', min: 0, safety: { tighten: 'down', ceiling: FAST_LANE_DEFAULTS.perDayMax }, aliases: ['fast lane per day', 'fast lane a day', 'fast lane jobs a day'], what: 'fast-lane picks per day, inside the daily application count' },
  { name: 'fast_lane_easy_apply', keys: ['fast_lane.easy_apply'], type: 'enum', values: ['off', 'on'], aliases: ['easy apply filling', 'fill easy apply', 'easy apply filler'], what: 'the Easy Apply filler of the fast lane (fills LinkedIn Easy Apply in your Chrome; you click Submit application)' },
  { name: 'fast_lane_easy_apply_per_day', keys: ['fast_lane.easy_apply_per_day'], type: 'int', min: 0, safety: { tighten: 'down', ceiling: FAST_LANE_DEFAULTS.easyApplyPerDayMax }, aliases: ['easy apply per day', 'easy apply a day', 'easy apply jobs a day'], what: 'Easy Apply filler jobs per day, inside the fast-lane picks' },
  { name: 'contacts_per_company', keys: ['limits.contacts_per_company'], type: 'int', min: 0, safety: down('contacts_per_company'), aliases: ['contacts per company', 'contacts at a company', 'people per company'], what: 'outreach contacts per company' },
]);

// The LinkedIn terms warning templates/student.defaults.yml carries on fast_lane.easy_apply, printed when it is switched on.
export const EASY_APPLY_WARNING = "warning: filling LinkedIn Easy Apply with an agent is against LinkedIn's User Agreement and can get your account restricted; you click Submit application yourself, 5 a day at most by default, 5 minutes apart";

const get = (obj, dotted) => dotted.split('.').reduce((n, k) => (n && typeof n === 'object' ? n[k] : undefined), obj);

// The value in force: for a limit the effective (clamped) value, and applications_per_day is the lower of its two keys.
export function currentOf(config, entry) {
  if (entry.name === 'applications_per_day') return Math.min(config.daily_target ?? 10, effectiveLimits(config).values.submit_per_day);
  if (entry.keys[0].startsWith('limits.')) return effectiveLimits(config).values[entry.keys[0].slice(7)];
  // The usage cap in force, so an unset key still compares against the net the code applies.
  if (entry.keys[0] === 'usage_cap.calls_per_day') return effectiveCap(config.usage_cap ?? {}).cap.callsPerDay;
  if (entry.keys[0] === 'usage_cap.tokens_per_day') return effectiveCap(config.usage_cap ?? {}).cap.tokensPerDay;
  // The fast lane's values in force, defaults included, with on/off read the way the lane reads them.
  if (entry.name === 'fast_lane') return fastLaneSettings(config.fast_lane).enabled ? 'on' : 'off';
  if (entry.name === 'fast_lane_min_score') return fastLaneSettings(config.fast_lane).minScore;
  if (entry.name === 'fast_lane_per_day') return fastLaneSettings(config.fast_lane).perDay;
  if (entry.name === 'fast_lane_easy_apply') return fastLaneSettings(config.fast_lane).easyApply ? 'on' : 'off';
  if (entry.name === 'fast_lane_easy_apply_per_day') return fastLaneSettings(config.fast_lane).easyApplyPerDay;
  return get(config, entry.keys[0]);
}

// Records a refused change in data/action-log.tsv, once a day per distinct refusal. The action is settings.refusal, never
// budget.refusal, which would stop the named action for the day. Best effort: the refusal stands when the log cannot be
// written.
async function logRefusal({ paths, config, flags }, target, detail) {
  try {
    const file = join(paths.dataDir, 'action-log.tsv');
    const clock = createClock({ today: flags.today, timezone: config.timezone });
    const row = { ts: clock.now().toISOString(), date: clock.today(), session: readSession(paths.dataDir)?.id ?? 'no-session', action: 'settings.refusal', target, company: '', approval: '', detail };
    const same = (r) => ['date', 'action', 'target', 'detail'].every((k) => r[k] === row[k]);
    if (!(await readActionLog(file)).some(same)) await appendAction(file, row);
  } catch (err) {
    console.error(`settings: refusal not logged (${err.code ?? err.message})`);
  }
  return EXIT.refused;
}

async function apply(env, entry, value, say) {
  const { paths, config } = env;
  const plan = planChange({ entry, current: currentOf(config, entry), value, file: FILE });
  say(`settings: ${plan.message}`);
  if (plan.action === 'refused') return logRefusal(env, entry.name, `asked=${plan.value};ceiling=${entry.safety.ceiling}`);
  if (plan.action === 'invalid') return EXIT.usage;
  if (plan.action === 'set') for (const key of entry.keys) writeConfigKey({ root: paths.root }, key, plan.value);
  if (plan.action === 'set' && entry.name === 'fast_lane_easy_apply' && plan.value === 'on') say(`settings: ${EASY_APPLY_WARNING}`);
  return EXIT.ok;
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const { command, positionals, flags } = parseArgs(argv, { commands: ['show', 'set', 'request'], flags: {} });
  const say = deps.say ?? console.log;
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const config = await loadStudentConfig({ root: paths.root });
  if (!config) throw new UsageError(`no ${FILE}; run the setup interview first`);
  const env = { paths, config, flags };
  if (command === 'show') {
    for (const e of CATALOG) say(`${e.name} = ${JSON.stringify(currentOf(config, e))}  (${e.what}; ${e.keys.join(', ')}${e.safety ? `; safety limit, lower by request, at most ${e.safety.ceiling}` : ''})`);
    say('locked facts: always on; not a setting');
    return EXIT.ok;
  }
  if (command === 'set') {
    const [name, ...rest] = positionals;
    if (name === 'reviewer') {
      say('settings: the reviewer always runs; there is no reviewer setting');
      return EXIT.usage;
    }
    const entry = CATALOG.find((e) => e.name === name);
    if (!entry || !rest.length) throw new UsageError(`usage: settings.mjs set <name> <value>; names: ${CATALOG.map((e) => e.name).join(', ')}`);
    return apply(env, entry, rest.join(' '), say);
  }
  const words = positionals.join(' ');
  if (!words) throw new UsageError('usage: settings.mjs request "<words>"');
  const req = parseRequest(words, CATALOG, (e) => currentOf(config, e));
  if (req.refusal) {
    say(`settings: ${req.refusal}`);
    return logRefusal(env, 'locked-facts', 'not a setting');
  }
  if (!req.entry) {
    say(`settings: no setting matches "${words}"; the settings are ${CATALOG.map((e) => e.name).join(', ')} (node student/scripts/settings.mjs show)`);
    return EXIT.usage;
  }
  if (req.value === null) {
    const now = currentOf(config, req.entry);
    say(`settings: ${req.entry.name} is ${JSON.stringify(now)} (${req.entry.what}). ${req.direction === 'down' ? 'Lower it to what?' : req.direction === 'up' ? 'Raise it to what?' : 'What should it be?'} Then: node student/scripts/settings.mjs set ${req.entry.name} <value>`);
    return EXIT.ask;
  }
  return apply(env, findSetting(CATALOG, req.entry.name), req.value, say);
}

if (isMain(import.meta.url)) await runCli(() => main());
