// Shared module. Source of truth: career-ops-student-pack lib/shared/schedule-parity.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// The schedule of both repos as data: every scheduled step with its cadence and the names each repo gives it. Prose
// parity decays; each repo's schedule test (pack tests/shared/schedule-parity.test.mjs, personal
// local/v2/tests/scripts/schedule-parity-personal.p10.mjs) checks that, per compared cadence, the union of its names here
// equals its real step list, so a step added to one repo fails a test until this table says what the other repo does. One step can
// carry several names in a repo (pack 'reply watch' runs Gmail and LinkedIn; personal names them apart), so the names
// are arrays. Steps are not renamed to match: feed-health logs and existing tests read the present names. An empty array
// carries the differs-on-purpose reason. Runner wrappers (scheduled.mjs starting daily.mjs) are not steps.
// Within the daily, monthly and sunday rows the table order is the run order both repos keep: the monthly steps before
// the feeds (that day's feeds use the new cycle), the inbox pass before triage (alert rows it stages are triaged the same
// day) and verify-pipeline after the ingest. Cadences 'digest' and 'on-demand' are documentation rows the schedule tests
// skip. The tests read every step with the read gate open (chrome_in_schedule yes and a pass read probe), so the
// scheduled reads are in the real step lists; nothing scheduled submits or sends.

export const COMPARED_CADENCES = Object.freeze(['hourly', 'daily', 'sunday', 'monthly', 'weekly']);

const row = (step, cadence, pack, personal, reason = '') => Object.freeze({ step, cadence, pack: Object.freeze(pack), personal: Object.freeze(personal), reason });

export const SCHEDULE = Object.freeze([
  row('fresh-scan', 'hourly', ['fresh-scan.mjs'], ['fresh-scan']),
  row('reply-watch', 'hourly', ['reply watch'], ['reply-watch gmail', 'reply-watch linkedin']),
  row('contact-search', 'hourly', ['contact search'], ['contact-search due']),
  row('hourly feeds', 'hourly', ['bigtech-feed.mjs', 'alert-mail.mjs', 'merge-post.mjs', 'prefilter.mjs'], ['bigtech-feed', 'alert-mail', 'merge-staging', 'prefilter'], 'big-tech feed and job-alert mail every 3 hours (alert mail only with mailbox.schedule on and the Gmail read gate open), then the merge and the free title rules'),
  row('fast lane', 'hourly', ['fast-lane-resolve.mjs', 'rank-queue.mjs'], [], 'personal runs the LinkedIn 24h catch-up, the employer lookup and the fast-lane digest inside its fresh step (run detail fast_lane= and fast_lane_resolved=), not as named steps'),
  row('ats-sweep', 'weekly', ['ats-sweep'], ['ats-sweep'], 'started detached by the hourly job once 7 days have passed'),
  row('snapshot', 'daily', ['snapshot'], ['snapshots']),
  row('cycle', 'monthly', ['cycle'], ['monthly-cycle']),
  row('discover-github-lists', 'monthly', ['discover-github-lists'], ['monthly-github-lists']),
  row('audit-portals', 'monthly', ['audit-portals'], ['monthly-audit-portals']),
  row('github lists', 'daily', ['github-lists'], ['github-feed']),
  row('gov feeds', 'daily', ['nyc-jobs', 'usajobs'], ['gov-feed']),
  row('bigtech', 'daily', ['bigtech-feed'], ['bigtech-feed']),
  row('scan', 'daily', ['scan'], ['scan']),
  row('alert-mail', 'daily', ['alert-mail'], ['alert-mail']),
  row('feed-health', 'daily', [], ['feed-health'], 'the pack folds feed health into the digest through lib/feed-health.mjs'),
  row('merge', 'daily', ['merge-post'], ['merge-staging']),
  row('inbox', 'daily', ['inbox-pass.mjs'], ['inbox-pass']),
  row('prefilter+triage', 'daily', ['prefilter+triage', 'daily-triage.mjs'], ['prefilter', 'daily-triage']),
  row('zero-model ranking', 'daily', [], ['look-at'], 'the pack builds the zero-model top 10 inside its digest summary (scripts/daily.mjs lookAtFact); personal runs it as a daily step; both only while model triage is off'),
  row('flagged auto-resolve', 'daily', ['flagged-auto-resolve'], ['flagged-auto-resolve']),
  row('liveness top check', 'daily', ['liveness-top'], ['liveness-top']),
  row('verify-pipeline', 'daily', ['verify-pipeline'], ['verify-pipeline']),
  row('autopilot prepare', 'daily', ['autopilot.mjs'], ['autopilot prepare']),
  row('after-apply', 'daily', ['after-apply'], ['after-apply']),
  row('metrics', 'daily', ['metrics'], ['metrics'], 'the pack sends per-student metrics while personal only logs them'),
  row('liveness-sweep', 'sunday', ['liveness-sweep'], ['liveness-sweep']),
  row('lookalike', 'sunday', ['lookalike'], ['lookalike']),
  row('fail-audit recheck', 'sunday', [], ['fail-recheck'], 'the pack runs the zero-model recheck in process inside daily.mjs (recheckWeekly), not as a named step; both catch up a missed Sunday from a 7-day mark'),
  row('outcome report', 'sunday', [], ['outcome-report'], 'the pack prints the outcome report when the student asks; personal puts it in the Sunday digest'),
  row('run-health', 'digest', ['## Run health', 'scheduled.mjs --check'], ['- run health:', 'run-health.mjs --check'], 'both write the checks into the digest and have a check command; personal also keeps a GitHub issue'),
  row('filter report', 'digest', ['filter report'], [], 'gap: personal has no filter report section'),
  row('research-sources', 'on-demand', ['research-sources.mjs'], ['research-sources']),
  row('backfill', 'on-demand', ['backfill.mjs'], ['backfill']),
  row('browser-queue', 'on-demand', ['browser-queue.mjs'], ['browser-queue']),
  row('read-probe', 'on-demand', ['read-probe.mjs'], ['read-probe']),
]);

// The union of one repo's names ('pack' or 'personal') for a cadence.
export function stepsFor(repo, cadence) {
  if (repo !== 'pack' && repo !== 'personal') throw new Error(`stepsFor: unknown repo ${repo}`);
  return new Set(SCHEDULE.filter((r) => r.cadence === cadence).flatMap((r) => r[repo]));
}
