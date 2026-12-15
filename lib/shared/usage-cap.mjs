// Shared module. Source of truth: career-ops-student-pack lib/shared/usage-cap.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// Daily safety net on model calls and tokens. It is its own module, not part of scripts/budget.mjs, because the pack's
// compat.json budgetSha256 pins budget.mjs byte for byte and any edit there breaks the ceilings/compat-hash test. It
// takes ledger rows and settings as inputs and reads no file; each repo's headless adapter reads the ledger and writes
// the run-log lines.

// The ceiling is this constant: a config value can lower it, never raise it, because after the defaults merge a loader
// cannot tell a shipped default from a user's value. Raising the net is a code change here.
export const DEFAULT_CAP = Object.freeze({ callsPerDay: 180, tokensPerDay: 2400000, pingAt: 0.8 });

// A job needs a writing call, at most one resume repair call, at most one answer repair call, the letter's call and its
// repair call, and one review call, so it starts only with six calls left and is not held for the cap midway.
export const JOB_RESERVE_CALLS = 6;

const CONFIG_KEYS = Object.freeze([
  ['calls_per_day', 'callsPerDay'],
  ['tokens_per_day', 'tokensPerDay'],
]);

const isNumber = (v) => typeof v === 'number' && Number.isFinite(v);

// configured is the usage_cap config map ({calls_per_day, tokens_per_day}) or nothing. Each field takes the lower of
// the configured value and DEFAULT_CAP; non-numbers are ignored. clamped lists the values above the net.
export function effectiveCap(configured) {
  const cap = { ...DEFAULT_CAP };
  const clamped = [];
  for (const [key, field] of CONFIG_KEYS) {
    const value = configured?.[key];
    if (!isNumber(value)) continue;
    if (value > DEFAULT_CAP[field]) clamped.push({ key, value, limit: DEFAULT_CAP[field] });
    else cap[field] = value;
  }
  return { cap: Object.freeze(cap), clamped };
}

// Rows of code-only steps carry model 'none' and zero tokens; they are not model calls.
const isModelRow = (row) => String(row?.model ?? 'none') !== 'none';

// tokensOf is the repo's usage-ledger sum (input + cache_read + cache_write + output); an unmeasured row counts as a
// call with zero tokens, so an unmeasured runaway is still stopped by the call limit.
export function capStatus(rows, { date, cap = DEFAULT_CAP, tokensOf }) {
  let calls = 0;
  let tokens = 0;
  for (const row of rows ?? []) {
    if (row?.date !== date || !isModelRow(row)) continue;
    calls += 1;
    tokens += Number(tokensOf(row)) || 0;
  }
  const callShare = calls / cap.callsPerDay;
  const tokenShare = tokens / cap.tokensPerDay;
  return {
    date,
    calls,
    tokens,
    callShare,
    tokenShare,
    cap,
    ping: Math.max(callShare, tokenShare) >= cap.pingAt,
    stop: calls >= cap.callsPerDay || tokens >= cap.tokensPerDay,
  };
}

export const remainingCalls = (status, cap = status.cap ?? DEFAULT_CAP) => (status.stop ? 0 : Math.max(0, cap.callsPerDay - status.calls));

const LABELS = Object.freeze({
  ping: 'reached the ping share of the daily net',
  stop: 'daily net reached; model calls stop until tomorrow',
  clamp: 'configured value above the daily net was lowered to it',
});

// One line for run-log and stderr. kind is ping, stop or clamp; detail names the clamped value for a clamp line.
export function capLine(status, kind, detail = '') {
  const cap = status.cap ?? DEFAULT_CAP;
  const label = LABELS[kind] ?? kind;
  const extra = detail ? `; ${detail}` : '';
  return `usage-cap: ${label} (${status.date}: calls ${status.calls}/${cap.callsPerDay}, tokens ${status.tokens}/${cap.tokensPerDay})${extra}`;
}

// The detail text of one effectiveCap clamped entry.
export const clampDetail = ({ key, value, limit }) => `usage_cap.${key} ${value} clamped to ${limit}`;

export class UsageCapError extends Error {
  constructor(status) {
    super(capLine(status, 'stop'));
    this.name = 'UsageCapError';
    this.status = status;
  }
}
