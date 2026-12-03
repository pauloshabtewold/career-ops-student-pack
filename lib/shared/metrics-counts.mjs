// Shared module. Source of truth: career-ops-student-pack lib/shared/metrics-counts.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// Daily metrics as plain counts: filter drops by reason, triage scores by band, applications and their statuses,
// outreach messages by channel and kind, replies, and interviews by source. Personal logs them locally; the pack also
// sends them, anonymous, to a small Worker (tools/metrics-worker/), which checks them with the same validateCounts. A
// payload carries only fixed key names and whole numbers: no company, title, name, URL, text or identifier, so nothing in
// it can point back to a person.

export const METRICS_VERSION = 1;

export const DROP_REASONS = Object.freeze(['duplicate', 'applied', 'in_process', 'preference', 'location', 'experience', 'degree', 'pay', 'agency', 'sponsorship', 'closed', 'scam', 'other']);
export const STATUSES = Object.freeze(['evaluated', 'applied', 'responded', 'assessment', 'interview', 'offer', 'hired', 'rejected', 'discarded', 'skip']);
export const SOURCES = Object.freeze(['referral', 'outreach', 'cold']);

export const METRIC_KEYS = Object.freeze([
  ...DROP_REASONS.map((r) => `drop_${r}`),
  'score_1', 'score_2', 'score_3', 'score_4', 'score_5',
  'applications_new',
  ...STATUSES.map((s) => `status_${s}`),
  'msg_linkedin_connect', 'msg_linkedin_message', 'msg_linkedin_nudge', 'msg_email', 'msg_email_followup', 'msg_replies',
  // Message features the action log records: a connection request with a note, and a note of 150 characters or more.
  'msg_linkedin_connect_note', 'msg_linkedin_note_long',
  ...SOURCES.map((s) => `interview_${s}`),
  'oa_open', 'interviews_scheduled',
]);
const KEY_SET = new Set(METRIC_KEYS);
// A student's daily counts stay far below this; a higher number is a bad or hostile report.
export const MAX_COUNT = 5000;
// Days the Worker accepts around today (UTC): a late send of the last two days, or a time zone a day ahead.
export const DAY_WINDOW = Object.freeze({ before: 2, after: 1 });
export const MAX_BYTES = 4096;

// Free-text drop reasons (pre-filter lines, triage FAIL notes, jd-rules) to one fixed bucket.
const BUCKETS = [
  ['duplicate', /\bduplicate|already (seen|listed|in (the )?pipeline)|same (posting|job)\b/i],
  ['applied', /\balready applied|applied (before|elsewhere|on another)/i],
  ['in_process', /\bin process|interviewing|recently rejected|rejected you|cooldown/i],
  ['location', /\blocation|on-?site|relocat|outside (the )?(target|allowed)|remote only|metro\b/i],
  ['experience', /\b(years|senior|staff|principal|lead role|level (ii|iii|iv)|above entry|seniority|graduat\w*)\b/i],
  ['degree', /\bdegree|phd|master'?s|bachelor/i],
  ['pay', /\bpay|salary|comp(ensation)?\b|unpaid|below (your )?minimum/i],
  ['agency', /\bagency|staffing|recruit(ing|ment) firm|third[- ]party/i],
  ['sponsorship', /\bsponsor|citizen|clearance|visa|work authori/i],
  ['closed', /\bclosed|expired|no longer|filled|dead (posting|link)/i],
  ['scam', /\bscam|ghost|fraud|suspicious|anomaly/i],
  ['preference', /\bdealbreaker|never|keyword|preference|work mode|field|not a fit|outside .*roles?/i],
];
export const dropBucket = (reason) => BUCKETS.find(([, re]) => re.test(String(reason ?? '')))?.[0] ?? 'other';

const bump = (counts, key, n = 1) => {
  if (KEY_SET.has(key)) counts[key] = (counts[key] ?? 0) + n;
};

/**
 * One day's counts from records each repo already keeps. inputs: { day, drops: [reason text], scores: [number],
 * tracker: [{ date, status }], actions: [{ date, action, detail }], interviews: [{ source }], extra: { key: n } }.
 * scores and drops are that day's; tracker is every row (status counts are a snapshot, applications_new counts rows dated
 * day); actions are filtered to day here. Returns { v, day, counts } with zero counts left out.
 */
export function countsFrom({ day, drops = [], scores = [], tracker = [], actions = [], interviews = [], extra = {} }) {
  const counts = {};
  for (const r of drops) bump(counts, `drop_${dropBucket(r)}`);
  for (const s of scores) if (Number.isFinite(s)) bump(counts, `score_${Math.min(5, Math.max(1, Math.round(s)))}`);
  for (const row of tracker) {
    if (row.date === day) bump(counts, 'applications_new');
    bump(counts, `status_${String(row.status ?? '').trim().toLowerCase()}`);
  }
  for (const a of actions) {
    if (a.date !== day) continue;
    const detail = String(a.detail ?? '');
    if (a.action === 'linkedin.connect') {
      bump(counts, 'msg_linkedin_connect');
      const note = Number(/(?:^|[;\s])note=(\d+)\b/.exec(detail)?.[1] ?? 0);
      if (note > 0) bump(counts, 'msg_linkedin_connect_note');
      if (note >= 150) bump(counts, 'msg_linkedin_note_long');
    }
    else if (a.action === 'linkedin.message') bump(counts, 'msg_linkedin_message');
    else if (a.action === 'linkedin.nudge') bump(counts, 'msg_linkedin_nudge');
    else if (a.action === 'gmail.send') bump(counts, /(^|[;\s])followup=1\b/.test(detail) ? 'msg_email_followup' : 'msg_email');
    else if (a.action === 'linkedin.reply' || a.action === 'gmail.reply') bump(counts, 'msg_replies');
  }
  for (const i of interviews) bump(counts, `interview_${SOURCES.includes(i.source) ? i.source : 'cold'}`);
  for (const [k, n] of Object.entries(extra)) if (Number.isInteger(n) && n > 0) bump(counts, k, n);
  return { v: METRICS_VERSION, day, counts };
}

const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const realDay = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

/**
 * Strict check of one payload, used by the sender before it sends and by the Worker on arrival: exactly the keys v, day
 * and counts; v is METRICS_VERSION; day a real date within DAY_WINDOW of nowMs's UTC date; counts a non-empty map of known
 * keys to whole numbers from 0 to MAX_COUNT; the JSON at most MAX_BYTES. Returns { ok, errors }.
 */
export function validateCounts(payload, { nowMs = Date.now() } = {}) {
  const errors = [];
  if (!isPlain(payload)) return { ok: false, errors: ['payload must be a JSON object'] };
  let size = Infinity;
  try {
    size = new TextEncoder().encode(JSON.stringify(payload)).length;
  } catch {
    errors.push('payload is not serializable');
  }
  if (size > MAX_BYTES) errors.push(`payload over ${MAX_BYTES} bytes`);
  for (const k of Object.keys(payload)) if (!['v', 'day', 'counts'].includes(k)) errors.push(`unknown field ${k}`);
  if (payload.v !== METRICS_VERSION) errors.push(`v must be ${METRICS_VERSION}`);
  if (!realDay(payload.day)) errors.push('day must be a real YYYY-MM-DD date');
  else {
    const offset = Math.round((Date.parse(`${payload.day}T00:00:00Z`) - Date.parse(`${new Date(nowMs).toISOString().slice(0, 10)}T00:00:00Z`)) / 86400000);
    if (offset < -DAY_WINDOW.before || offset > DAY_WINDOW.after) errors.push(`day must be within ${DAY_WINDOW.before} days before and ${DAY_WINDOW.after} day after today`);
  }
  if (!isPlain(payload.counts)) errors.push('counts must be an object');
  else {
    const entries = Object.entries(payload.counts);
    if (!entries.length) errors.push('counts is empty');
    for (const [k, n] of entries) {
      if (!KEY_SET.has(k)) errors.push(`unknown count ${k.slice(0, 40)}`);
      else if (!Number.isInteger(n) || n < 0 || n > MAX_COUNT) errors.push(`count ${k} must be a whole number from 0 to ${MAX_COUNT}`);
    }
  }
  return { ok: errors.length === 0, errors };
}

// Totals over several daily payloads, for a local summary.
export function sumCounts(payloads) {
  const total = {};
  for (const p of payloads) for (const [k, n] of Object.entries(p?.counts ?? {})) if (KEY_SET.has(k) && Number.isInteger(n)) total[k] = (total[k] ?? 0) + n;
  return total;
}
