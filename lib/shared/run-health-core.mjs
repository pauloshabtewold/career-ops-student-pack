// Shared module. Source of truth: career-ops-student-pack lib/shared/run-health-core.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// Health of the unattended runs, judged from the run ledger rows alone, so a run that never started (machine asleep,
// off or hung) shows up as a gap the next run sees. Pure: rows and the time in, problems out. Each repo passes its own
// labels (ledger file name, hourly job name, daily start hint, time zone, machine name); the personal repo also publishes the problems
// to a GitHub issue, the pack writes them into the daily digest only.

const HOUR_MS = 3600000;
// The daily run starts early in the morning; 30 h allows a late start (machine woke late) without crying wolf.
export const DAILY_STALE_H = 30;
// The hourly job ran at most about 2.5 h apart overnight in the November 2026 personal ledger; 6 h means it really stopped.
export const FRESH_STALE_H = 6;
export const GAP_H = 6;
export const GAP_WINDOW_H = 48;
export const FRESH_FAIL_RUN = 3;

const toMs = (v) => Date.parse(v);
export const whenIn = (timeZone, ms) => new Intl.DateTimeFormat('en-US', { timeZone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(ms));
const dateIn = (timeZone, ms) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));

// Only the structured parts of a daily detail cell leave the machine: the failed step names, the signal, missed dates.
export function dailyDetailParts(detail = '') {
  const parts = [];
  const failed = /failed=([a-z,]+)/.exec(detail);
  if (failed) parts.push(`step(s) failed: ${failed[1].split(',').join(', ')}`);
  const sig = /interrupted by (SIG[A-Z]+)/.exec(detail);
  if (sig) parts.push(`stopped by ${sig[1]}`);
  const missed = /missed runs: ([0-9, -]+)/.exec(detail);
  if (missed) parts.push(`caught up on missed day(s) ${missed[1].replace(/[ ,]+$/, '')}`);
  return parts;
}

function dailyProblems(daily, nowMs, labels) {
  const when = (ms) => whenIn(labels.timeZone, ms);
  const problems = [];
  // A paused day or a run skipped for another run's lock still means the schedule is alive.
  const lastDaily = daily.filter((r) => ['ok', 'paused', 'skipped'].includes(r.status)).at(-1);
  if (!lastDaily) problems.push({ code: 'daily-none', text: `No daily run is recorded in ${labels.runsFile}.` });
  else if (nowMs - toMs(lastDaily.start) > DAILY_STALE_H * HOUR_MS) {
    problems.push({ code: 'daily-stale', text: `No daily run has finished since ${when(toMs(lastDaily.start))} (it should run ${labels.dailyStart} every day).` });
  }
  const latest = daily.at(-1);
  if (latest) {
    const day = dateIn(labels.timeZone, toMs(latest.start));
    const parts = dailyDetailParts(latest.detail).filter((p) => !p.startsWith('caught up'));
    if (latest.status === 'failed' || parts.length) {
      problems.push({ code: `daily-failed:${day}`, text: `Daily run of ${day}: ${parts.length ? parts.join('; ') : 'recorded as failed'}.` });
    }
  }
  return problems;
}

function freshProblems(fresh, nowMs, labels) {
  const when = (ms) => whenIn(labels.timeZone, ms);
  const problems = [];
  // A paused schedule writes paused rows for both kinds, so a paused stretch is neither stale nor a gap.
  const lastFresh = fresh.at(-1);
  if (!lastFresh) problems.push({ code: 'fresh-none', text: `No hourly fresh scan is recorded in ${labels.runsFile}.` });
  else if (nowMs - toMs(lastFresh.start) > FRESH_STALE_H * HOUR_MS) {
    problems.push({ code: `fresh-stale:${lastFresh.start}`, text: `The hourly fresh scan has not run since ${when(toMs(lastFresh.start))} (${labels.freshJob}).` });
  }
  // The code names the first failure of the current unbroken run, so it stays the same while the run grows and the
  // issue gets one comment, not one an hour.
  let firstFail = fresh.length;
  while (firstFail > 0 && fresh[firstFail - 1].status === 'failed') firstFail--;
  if (fresh.length - firstFail >= FRESH_FAIL_RUN) {
    const first = fresh[firstFail];
    problems.push({ code: `fresh-failing:${first.start}`, text: `The hourly fresh scan has failed every run since ${when(toMs(first.start))}.` });
  }
  return problems;
}

// A past outage: the longest silence between two runs of any kind in the last 48 h. It reports itself after the
// machine comes back, then ages out of the window, so the problem clears by itself two days later.
function gapProblems(runs, nowMs, labels) {
  const recent = runs.filter((r) => nowMs - toMs(r.start) <= GAP_WINDOW_H * HOUR_MS);
  const windowStart = runs.filter((r) => nowMs - toMs(r.start) > GAP_WINDOW_H * HOUR_MS).at(-1);
  const seq = windowStart ? [windowStart, ...recent] : recent;
  let worst = null;
  for (let i = 1; i < seq.length; i++) {
    const gap = toMs(seq[i].start) - toMs(seq[i - 1].start);
    if (gap > GAP_H * HOUR_MS && (!worst || gap > worst.gap)) worst = { gap, from: seq[i - 1].start, to: seq[i].start };
  }
  if (!worst) return [];
  const when = (ms) => whenIn(labels.timeZone, ms);
  return [{ code: `gap:${worst.from}`, text: `No run of any kind from ${when(toMs(worst.from))} to ${when(toMs(worst.to))} (${Math.round(worst.gap / HOUR_MS)} h): ${labels.machine} was asleep, off or hung.` }];
}

// A connector sign-in failure in an inbox run's detail: the mail connector lost its login (expired token, revoked
// grant, signed out), so no mail is read until the user signs in again.
const INBOX_AUTH_RE = /\b(?:auth(?:entication|orization)?|sign[- ]?in|signed out|log(?:ged)? ?in|oauth|token (?:expired|revoked|invalid)|invalid[_ ]grant|unauthori[sz]ed|401|reconnect|re-?authori[sz]e)\b/i;
export const INBOX_AUTH = 'inbox-auth';

// Failed inbox runs in a row, whatever the reason (an answer that was not JSON, a time limit), before they are a problem.
export const INBOX_FAIL_RUN = 3;

// INBOX_AUTH when the newest inbox run row failed on a connector sign-in, and inbox-failing when the newest
// INBOX_FAIL_RUN or more inbox rows all failed for any reason; [] otherwise. Only the code and a fixed text leave the
// machine, never the detail cell. The failing code names the first failure of the run, so it stays the same while the
// run grows.
function inboxProblems(inbox, labels) {
  const last = inbox.at(-1);
  const problems = [];
  if (last && INBOX_AUTH_RE.test(String(last.detail ?? ''))) {
    problems.push({ code: INBOX_AUTH, text: `The inbox check could not sign in to the mail connector (${labels.runsFile}, run of ${whenIn(labels.timeZone, toMs(last.start))}); sign in to it again so replies are read.` });
  }
  let firstFail = inbox.length;
  while (firstFail > 0 && inbox[firstFail - 1].status === 'failed') firstFail--;
  if (inbox.length - firstFail >= INBOX_FAIL_RUN) {
    const first = inbox[firstFail];
    problems.push({ code: `inbox-failing:${first.start}`, text: `The inbox check has failed ${inbox.length - firstFail} runs in a row since ${whenIn(labels.timeZone, toMs(first.start))}; the digest's "inbox pass skipped" lines give the reason.` });
  }
  return problems;
}

/**
 * problems = [{ code, text }] from the ledger rows at nowMs; code and text never change while the problem lasts.
 * labels: { runsFile, freshJob, dailyStart, timeZone, machine }. fresh false skips the hourly checks, for a ledger that records
 * no hourly rows yet.
 */
export function assessRuns(rows, nowMs, labels, { fresh = true } = {}) {
  const runs = rows.filter((r) => r.start && Number.isFinite(toMs(r.start))).sort((a, b) => toMs(a.start) - toMs(b.start));
  return [
    ...dailyProblems(runs.filter((r) => r.kind === 'daily'), nowMs, labels),
    ...(fresh ? freshProblems(runs.filter((r) => r.kind === 'fresh'), nowMs, labels) : []),
    ...gapProblems(runs, nowMs, labels),
    ...inboxProblems(runs.filter((r) => r.kind === 'inbox'), labels),
  ];
}

export const fingerprint = (problems) => problems.map((p) => p.code).sort().join('|');
