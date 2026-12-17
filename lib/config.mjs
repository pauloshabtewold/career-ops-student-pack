// config/student.yml loader: defaults deep-merged under the student's file, then validated.
// Unknown keys fail loudly because a typo in a limit or switch name must not silently do nothing.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as yaml from 'js-yaml';
import { CEILINGS } from '../scripts/budget.mjs';
import { resolvePaths } from './paths.mjs';
import { CYCLE_START_RE } from './shared/job-filters.mjs';
import { pickZone } from './shared/local-day.mjs';
import { PLAN_IDS } from './usage-cost.mjs';

export class ConfigError extends Error {
  constructor(path, message) {
    super(`config ${path}: ${message}`);
    this.name = 'ConfigError';
    this.path = path;
  }
}

const YM = /^\d{4}-(0[1-9]|1[0-2])$/;
const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
const WINDOW = /^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/;
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const str = { t: 'string' };
const bool = { t: 'boolean' };
const int = (min = 0) => ({ t: 'int', min });
const num = { t: 'number' };
const positive = { t: 'positive' };
// A row budget: a whole number of 0 or more, or the string "all".
const count = { t: 'count' };
const enm = (...v) => ({ t: 'enum', v });
// A number from min to max (a whole number with whole true).
const range = (min, max, whole = false) => ({ t: 'range', min, max, whole });
const list = (item) => ({ t: 'array', item });
const obj = (props) => ({ t: 'object', props });

const SCHEMA = obj({
  onboarding: obj({ complete: bool }),
  presets: list(str),
  tracks: list(obj({ kind: enm('internship', 'coop', 'newgrad'), graduation: { t: 'pattern', re: YM }, resume_variant: str })),
  experience_years: int(0),
  // The student's degree level for the free degree rule; unset turns that rule off.
  degree: enm('bachelor', 'master', 'doctorate', 'unset'),
  us_citizen: bool,
  timezone: { t: 'timezone' },
  locations: list(str),
  // Metros the shared table (lib/shared/metros.mjs) lacks for the location rule: metro name -> list of its cities.
  metro_extra: { t: 'listMap' },
  // submission is a retired key (2026-12-11: the agent clicks Submit after the student's yes); older configs still load.
  switches: obj({ outreach: enm('on', 'drafts', 'off'), handshake: enm('on', 'off'), submission: enm('user', 'agent') }),
  automation: enm('manual', 'scheduled-discovery', 'scheduled-discovery-plus-triage'),
  // The day setup-flow asked its one question about the closed finding gates; '' until asked.
  finding_gates_asked: { t: 'pattern', re: /^(\d{4}-\d{2}-\d{2})?$/ },
  // The day setup-flow offered, once, to turn on mailbox.schedule; '' until offered.
  mailbox_schedule_asked: { t: 'pattern', re: /^(\d{4}-\d{2}-\d{2})?$/ },
  agent: enm('claude', 'codex'),
  spend_tier: enm('standard', 'premium'),
  daily_target: int(1),
  // Legacy key from before rework phase 2: still read so an older config/student.yml loads, but nothing uses it.
  score_floor: num,
  linkedin_tier: enm('free', 'premium'),
  // Legacy key: the reviewer always runs (modes/review.md). Still read so an older config/student.yml loads, but nothing
  // uses it; a reviewer: off line prints one note per process.
  reviewer: enm('on', 'off'),
  research_cache_days: int(1),
  // Daily model-call safety net (lib/shared/usage-cap.mjs); a value above its DEFAULT_CAP is clamped to it.
  usage_cap: obj({ calls_per_day: int(1), tokens_per_day: int(1) }),
  // Per-job resume tailoring settings, changed by plain request.
  resume: obj({ wording: enm('technical', 'balanced'), verb_repeat_max: int(1), gpa_min: num, max_drops: int(0), links: list(str) }),
  limits: { t: 'numberMap' },
  triage_budget: obj({ daily: count, first_run: count, measured_pct_per_100_rows: positive, measured_window: enm('5-hour', 'weekly') }),
  plan: enm(...PLAN_IDS),
  resume_variants: list(obj({ name: str, track: str, graduation: { t: 'pattern', re: YM }, page_limit: int(1) })),
  mailbox: obj({ backend: enm('connector', 'paste', 'gmail-plugin'), schedule: enm('on', 'off') }),
  schedule: obj({ time: { t: 'pattern', re: HM } }),
  recruiting_cycle_start: { t: 'pattern', re: CYCLE_START_RE },
  rank: obj({
    weights: { t: 'numberMap' },
    metros: list(str),
    marquee: list(str),
    parent_companies: { t: 'any' },
    company_caps: { t: 'intMap', min: 0 },
    intern_only: list(str),
    one_track_per_company: bool,
    ignore_words: list({ t: 'pattern', re: /^[A-Za-z0-9]+$/ }),
    easy_apply_hosts: list({ t: 'pattern', re: /^[A-Za-z0-9.-]+$/ }),
    contacts_format: enm('stage', 'status-notes'),
    metro_match: enm('word', 'substring'),
    hold_on_pending_connect: bool,
    role_mix: num,
    hold_exempt: list(str),
  }),
  // Job preferences for the free filters and the job score (lib/job-prefs.mjs). Hard ones drop a posting with a logged
  // reason; target_hourly and the location list feed the score; soft ones only nudge the rank.
  job_prefs: obj({
    work_modes: list(enm('remote', 'hybrid', 'onsite')),
    languages: list(str),
    max_seniority: enm('entry', 'any'),
    min_hourly: num,
    target_hourly: num,
    estimate_gap_hourly: num,
    needs_sponsorship: bool,
    // Unset by default. false drops postings that require US citizenship or a security clearance (rule work-auth). Not
    // us_citizen: its default false would drop those rows for every student.
    citizen: bool,
    clearance: bool,
    drop_agencies: bool,
    soft: list(obj({ match: { t: 'regex' }, weight: num, label: str })),
  }),
  dealbreakers: list({ t: 'regex' }),
  // Words or phrases a posting's job text must name at least one of (whole words, case-insensitive); empty turns the
  // must-have rule off (lib/jd-rules.mjs).
  must_have: list(str),
  judgment_keywords: list(str),
  audit: obj({ exclude_reasons: list({ t: 'regex' }), require_triage: bool, keyword_match: enm('word', 'substring'), duplicate_reason: enm('first', 'last') }),
  // yes turns on scheduled reads in the student's own Chrome through Claude in Chrome; they only run once
  // tools/read-probe.mjs has written a pass read probe (lib/shared/read-runner-core.mjs readGateOpen). Setup records no.
  chrome_in_schedule: enm('yes', 'no', 'unset'),
  // LinkedIn saved searches the hourly scan rotates through (at most 5, one page per hour in total); empty derives them
  // from the archetypes.
  linkedin_searches: list(str),
  // LinkedIn last-24-hours fast lane (scripts/rank-queue.mjs, lib/shared/fast-lane.mjs): on/off, the likelihood floor on
  // 0-5, picks a day inside the daily cap (at most 10), and the phone push for strong picks under push_max_age_hours old.
  fast_lane: obj({ enabled: enm(true, false, 'on', 'off'), min_score: range(0, 5), per_day: range(0, 10, true), push_min_score: range(0, 5), push_max_age_hours: range(0.5, 24), easy_apply: enm(true, false, 'on', 'off'), easy_apply_per_day: range(0, 12, true) }),
  // Open postings the first hourly scan of a board adds (newest first); the rest are only marked seen.
  fresh_first_scan: int(1),
  // Multi-page boards (Workday, SmartRecruiters) one hourly scan reads, in turn (scripts/fresh-scan.mjs MULTI_PAGE_CAP).
  fresh_multi_page_boards: int(0),
  // Weekly ATS sweep: auto_add puts boards that pass the audit with 2 or more matches into portals.yml on their own. The
  // 25-a-week cap is AUTO_ADD_WEEKLY_CAP in lib/shared/board-proposals.mjs, not a key, so no setting can raise it.
  ats_sweep: obj({ auto_add: bool }),
  // TikTok in scripts/bigtech-feed.mjs; off until the api.lifeattiktok.com robots.txt reading is recorded.
  bigtech_feed: obj({ tiktok: bool }),
  // scripts/backfill.mjs caps for its one-shot run: new github-lists rows from first-read lists, postings per new board,
  // days of alert mail.
  backfill: obj({ first_run: int(1), first_scan: int(1), alert_days: int(1) }),
  // slot_cmd lives in config because launchd, Task Scheduler and Codex shells never see the student's shell variables.
  browser: obj({ slot_cmd: str }),
  // After applying (lib/shared/after-apply.mjs): preferred OA and interview hours, buffers, follow-up timing, days per
  // status before a process is closed as Discarded (0 never closes it), how many stale rows one run may close (more are all
  // proposed) and the reapply cooldown after a rejection.
  after_apply: obj({
    oa_hours: list({ t: 'window' }),
    oa_days: list(enm(...WEEKDAYS)),
    oa_minutes: int(15),
    interview_days: list(enm(...WEEKDAYS)),
    interview_hours: list({ t: 'window' }),
    interview_minutes: int(15),
    buffer_minutes: int(30),
    followup_first_days: int(7),
    followup_gap_days: int(3),
    followup_max_extra: int(0),
    stale_days: { t: 'intMap', min: 0 },
    stale_max_per_run: int(0),
    reapply_cooldown_days: int(0),
  }),
  // Anonymous daily counts to the metrics Worker (scripts/metrics.mjs). off sends nothing; url empty uses the pack's Worker.
  metrics: obj({ send: enm('on', 'off'), url: str }),
  // Outreach targeting and the reply watch. linkedin_risk_ack is the date the student acknowledged the LinkedIn risk
  // notice ('' keeps automated LinkedIn reads off); the *_env keys hold environment variable NAMES, never a key or URL.
  outreach: obj({
    linkedin_risk_ack: { t: 'pattern', re: /^(\d{4}-\d{2}-\d{2})?$/ },
    connect_notes: enm('on', 'off'),
    school: str,
    warm_from: int(1),
    warm_to: int(1),
    // Days a pending, unaccepted invite holds its company before the next contact may start there (7 or more; 21 by
    // default, when the invite is withdrawn anyway). Lowering it loosens contacts_active_per_company: the student's own edit.
    invite_release_days: int(7),
    linkedin_name: str,
    linkedin_url: str,
    email_finder_key_env: { t: 'pattern', re: /^([A-Z_][A-Z0-9_]*)?$/ },
    ping: enm('off', 'email-self', 'push'),
    // Empty, or the student's own address; ping email-self with it empty keeps the ping in pings.md only.
    ping_address: { t: 'pattern', re: /^([^\s@]+@[^\s@]+\.[^\s@]+)?$/ },
    ping_push_url_env: { t: 'pattern', re: /^([A-Z_][A-Z0-9_]*)?$/ },
  }),
});

function check(node, value, path) {
  const fail = (m) => {
    throw new ConfigError(path || '(root)', m);
  };
  switch (node.t) {
    case 'string':
      if (typeof value !== 'string') fail('expected a string');
      break;
    case 'boolean':
      if (typeof value !== 'boolean') fail('expected true or false');
      break;
    case 'int':
      if (!Number.isInteger(value) || value < node.min) fail(`expected an integer >= ${node.min}`);
      break;
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) fail('expected a number');
      break;
    case 'range':
      if (typeof value !== 'number' || !Number.isFinite(value) || (node.whole && !Number.isInteger(value)) || value < node.min || value > node.max) fail(`expected ${node.whole ? 'a whole number' : 'a number'} from ${node.min} to ${node.max}`);
      break;
    case 'positive':
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) fail('expected a number above 0');
      break;
    case 'count':
      if (value !== 'all' && !(Number.isInteger(value) && value >= 0)) fail('expected a whole number of 0 or more, or "all"');
      break;
    case 'enum':
      if (!node.v.includes(value)) fail(`expected one of ${node.v.join(', ')}`);
      break;
    case 'pattern':
      if (typeof value !== 'string' || !node.re.test(value)) fail('value has the wrong format');
      break;
    // An HH:MM-HH:MM window whose end is after its start.
    case 'window':
      if (typeof value !== 'string' || !WINDOW.test(value) || value.slice(6) <= value.slice(0, 5)) fail('expected a window such as 18:00-21:00');
      break;
    case 'timezone':
      if (value !== '') {
        try {
          new Intl.DateTimeFormat('en-US', { timeZone: value });
        } catch {
          fail('expected an IANA time zone such as America/Chicago');
        }
      }
      break;
    case 'regex':
      try {
        new RegExp(value);
      } catch {
        fail('expected a valid regular expression');
      }
      break;
    case 'numberMap':
      if (!value || typeof value !== 'object' || Array.isArray(value)) fail('expected a map of numbers');
      for (const [k, v] of Object.entries(value)) check(num, v, `${path}.${k}`);
      break;
    // Keys are free-form (company names), so only the values are checked; min 0 lets a cap of 0 block a company outright.
    case 'intMap':
      if (!value || typeof value !== 'object' || Array.isArray(value)) fail('expected a map of whole numbers');
      for (const [k, v] of Object.entries(value)) check(int(node.min), v, `${path}.${k}`);
      break;
    // Keys are free-form (metro names); each value is a list of strings.
    case 'listMap':
      if (!value || typeof value !== 'object' || Array.isArray(value)) fail('expected a map of lists');
      for (const [k, v] of Object.entries(value)) check(list(str), v, `${path}.${k}`);
      break;
    case 'array':
      if (!Array.isArray(value)) fail('expected a list');
      value.forEach((v, i) => check(node.item, v, `${path}[${i}]`));
      break;
    case 'object':
      if (!value || typeof value !== 'object' || Array.isArray(value)) fail('expected a map');
      for (const k of Object.keys(value)) {
        if (!node.props[k]) throw new ConfigError(path ? `${path}.${k}` : k, 'unknown key');
        check(node.props[k], value[k], path ? `${path}.${k}` : k);
      }
      break;
    default:
      break;
  }
}

// A student may lower a connect limit (0 stops connects) or raise one up to its budget.mjs ceiling; loadStudentConfig
// clamps anything above, and budget.mjs logs that clamp as a budget.clamp row.
const CONNECT_LIMITS = ['connect_per_day', 'connect_per_rolling_7d'];

export function validateConfig(cfg) {
  check(SCHEMA, cfg, '');
  return cfg;
}

// The config with each connect limit above its budget.mjs ceiling lowered to the ceiling.
function clampConnectLimits(cfg) {
  const limits = cfg.limits ?? {};
  const over = CONNECT_LIMITS.filter((k) => typeof limits[k] === 'number' && limits[k] > CEILINGS[k].value);
  if (!over.length) return cfg;
  return deepFreeze({ ...cfg, limits: { ...limits, ...Object.fromEntries(over.map((k) => [k, CEILINGS[k].value])) } });
}

export function deepMerge(base, over) {
  if (over === undefined) return base;
  const plain = (x) => x && typeof x === 'object' && !Array.isArray(x);
  if (!plain(base) || !plain(over)) return over;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = deepMerge(base[k], v);
  return out;
}

export function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

// Retired keys a config written before their retirement may still carry: removed before validation, so the old file
// loads and nothing can read them.
export const LEGACY_KEYS = Object.freeze([['browser', 'automation_profile']]);

function stripLegacy(doc) {
  for (const path of LEGACY_KEYS) {
    const parent = path.slice(0, -1).reduce((node, k) => (node && typeof node === 'object' ? node[k] : undefined), doc);
    if (parent && typeof parent === 'object' && !Array.isArray(parent)) delete parent[path.at(-1)];
  }
  return doc;
}

let reviewerNoted = false;
function noteIgnoredReviewer(given) {
  if (given?.reviewer !== 'off' || reviewerNoted) return;
  reviewerNoted = true;
  console.error('config reviewer: ignored, the reviewer always runs');
}

export function parseConfig(text, defaultsText) {
  // js-yaml 5 throws on an empty document, and an empty student.yml is a valid "all defaults" file.
  const read = (s) => (s.trim() ? yaml.load(s) ?? {} : {});
  const defaults = read(defaultsText);
  const given = stripLegacy(read(text));
  const merged = deepMerge(defaults, given);
  validateConfig(merged);
  noteIgnoredReviewer(given);
  return deepFreeze(merged);
}

// config/profile.yml location.timezone, or '' when the profile is missing, has none or does not parse (the profile's own
// reader, lib/profile-answers.mjs, reports a parse error; the zone only falls through to the machine zone).
function profileZone(configDir) {
  const file = join(configDir, 'profile.yml');
  if (!existsSync(file)) return '';
  let doc;
  try {
    doc = yaml.load(readFileSync(file, 'utf8'));
  } catch {
    return '';
  }
  return String(doc?.location?.timezone ?? '');
}

// The returned timezone is the zone the clock uses: the config's own timezone, else the profile's through the alias
// table, else '' so createClock takes the machine zone; UTC is never a fallback. It is derived on load only, like the
// legacy keys above: writeConfigKey and every writer keep the file's text as it was.
function withZone(cfg, configDir) {
  const zone = pickZone({ configured: cfg.timezone, profile: profileZone(configDir), machine: '' });
  return zone === (cfg.timezone ?? '') ? cfg : deepFreeze({ ...cfg, timezone: zone });
}

// The config problem for a presets id that names no shipped presets/<id>.yml (a typo such as software_cs), or null.
// session-start reports it as one config problem line; without it each step that reads a preset fails on a raw
// file-not-found and that preset's feeds are dropped. The loader itself still accepts the id, so a step that can go on
// without the preset (first-run --queue) keeps working.
export function presetProblem(cfg, packRoot) {
  for (const id of cfg?.presets ?? []) {
    if (/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) && id !== 'owners' && existsSync(join(packRoot, 'presets', `${id}.yml`))) continue;
    const known = existsSync(join(packRoot, 'presets')) ? readdirSync(join(packRoot, 'presets')).filter((f) => f.endsWith('.yml') && f !== 'OWNERS.yml').map((f) => f.slice(0, -4)).sort() : [];
    return new ConfigError('presets', `unknown preset "${id}" (no presets/${id}.yml)${known.length ? `; known: ${known.join(', ')}` : ''}`).message;
  }
  return null;
}

// Returns null when config/student.yml is missing: that is the interview trigger.
export async function loadStudentConfig(opts = {}) {
  const { packRoot, configDir } = resolvePaths(opts);
  const file = join(configDir, 'student.yml');
  if (!existsSync(file)) return null;
  const defaults = readFileSync(join(packRoot, 'templates', 'student.defaults.yml'), 'utf8');
  return withZone(clampConnectLimits(parseConfig(readFileSync(file, 'utf8'), defaults)), configDir);
}

// Sets one key (dotted for a nested key such as browser.slot_cmd) in config/student.yml and validates the result over
// the defaults before writing, so a probe or the setup flow can never leave a file the loader rejects.
export function writeConfigKey(opts, dotted, value) {
  const { packRoot, configDir } = resolvePaths(opts);
  const file = join(configDir, 'student.yml');
  const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const doc = (text.trim() ? yaml.load(text) : null) ?? {};
  const parts = dotted.split('.');
  let node = doc;
  for (const p of parts.slice(0, -1)) node = node[p] && typeof node[p] === 'object' ? node[p] : (node[p] = {});
  node[parts.at(-1)] = value;
  const out = yaml.dump(doc, { lineWidth: 120 });
  parseConfig(out, readFileSync(join(packRoot, 'templates', 'student.defaults.yml'), 'utf8'));
  mkdirSync(configDir, { recursive: true });
  writeFileSync(file, out);
}
