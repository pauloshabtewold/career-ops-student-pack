// Shared module. Source of truth: career-ops-student-pack lib/shared/github-discovery.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// The limits and the retire and promote rules of the monthly GitHub list discovery (pack scripts/discover-github-lists.mjs
// and personal local/v2/scripts/discover-github-lists.mjs), so both repos retire and promote lists alike. Pure: it takes
// the registry and dates as inputs and reads no file.

// Values mirror the discovery rows of the pack's scripts/budget.mjs CEILINGS; a pack test asserts they agree.
export const DISCOVERY = Object.freeze({
  max_search_calls: 10,
  search_gap_ms: 6000,
  probe_gap_ms: 1200,
  max_new_trials: 3,
  min_active_per_kind: 2,
  push_window_days: 14,
  retire_days: 30,
  failed_parses: 3,
});

const DAY_MS = 86400000;
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);

// Retire and promote decisions for sources already in the registry. Changes the sources in place and returns one event
// { name, action: retired|promoted|kept, reason } per decision.
export function maintain(registry, today) {
  const events = [];
  const activeOfKind = (kind) => registry.sources.filter((s) => s.status === 'active' && s.kind === kind).length;
  for (const s of registry.sources) {
    if (s.status !== 'active' && s.status !== 'trial') continue;
    const age = daysBetween(s.added ?? today, today);
    const quietFor = (date) => daysBetween(date, today);
    const stalePush = Boolean(s.last_push) && quietFor(s.last_push) > DISCOVERY.retire_days;
    const noUnique = Boolean(s.last_unique) && quietFor(s.last_unique) > DISCOVERY.retire_days;
    const failing = Number(s.failed_parses ?? 0) >= DISCOVERY.failed_parses;
    if (stalePush || noUnique || failing) {
      const reason = failing ? `${DISCOVERY.failed_parses} failed parses` : stalePush ? 'no push in 30 days' : 'no unique rows in 30 days';
      if (s.status === 'active' && activeOfKind(s.kind) <= DISCOVERY.min_active_per_kind) {
        events.push({ name: s.name, action: 'kept', reason: `${reason}, but fewer than ${DISCOVERY.min_active_per_kind} active ${s.kind} lists would remain` });
        continue;
      }
      s.status = 'retired';
      s.notes = `retired ${today}: ${reason}`;
      events.push({ name: s.name, action: 'retired', reason });
    } else if (s.status === 'trial' && age >= DISCOVERY.retire_days && s.last_unique) {
      s.status = 'active';
      events.push({ name: s.name, action: 'promoted', reason: 'unique rows within 30 days' });
    }
  }
  return events;
}

// One search query per search term and cycle year, at most DISCOVERY.max_search_calls.
export function buildQueries({ searchTerms, cycle }) {
  const years = [...new Set([...cycle.internship_years, ...cycle.newgrad_years])];
  const queries = [];
  for (const term of searchTerms) for (const y of years) queries.push(`${term} ${y}`);
  return queries.slice(0, DISCOVERY.max_search_calls);
}
