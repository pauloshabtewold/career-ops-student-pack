// Shared module. Source of truth: career-ops-student-pack lib/shared/local-day.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// The zone a run treats as "today" and the local calendar date in it. The chain is the configured timezone, then the
// profile's location.timezone, then the machine zone; UTC is never a fallback, since the UTC date is tomorrow after 4 PM
// Pacific. profile.yml is hand-written, and a short name such as "PT" made Intl throw "Invalid time zone specified", so
// US short names map to their DST-aware zone (EST alone is a fixed offset in IANA, which would put the morning send
// window an hour off half the year), except MST, which Arizona uses all year with no DST.

export const ALIASES = Object.freeze({
  PT: 'America/Los_Angeles', PST: 'America/Los_Angeles', PDT: 'America/Los_Angeles', PACIFIC: 'America/Los_Angeles',
  MT: 'America/Denver', MDT: 'America/Denver', MOUNTAIN: 'America/Denver', MST: 'America/Phoenix',
  CT: 'America/Chicago', CST: 'America/Chicago', CDT: 'America/Chicago', CENTRAL: 'America/Chicago',
  ET: 'America/New_York', EST: 'America/New_York', EDT: 'America/New_York', EASTERN: 'America/New_York',
  AKT: 'America/Anchorage', AKST: 'America/Anchorage', AKDT: 'America/Anchorage',
  HT: 'Pacific/Honolulu', HST: 'Pacific/Honolulu',
});

export const machineZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export function isValidZone(zone) {
  if (!zone) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

// The zone to use for `raw`: an alias's IANA zone, `raw` itself when Intl accepts it, else `fallback` (the machine's
// zone by default). An empty value is not an error and also gets the fallback.
export function resolveZone(raw, fallback = machineZone()) {
  const typed = String(raw ?? '').trim();
  if (!typed) return fallback;
  const alias = ALIASES[typed.toUpperCase().replace(/\s+TIME$/, '')];
  if (alias) return alias;
  return isValidZone(typed) ? typed : fallback;
}

// The first zone of the chain that resolves: configured, then profile (each through the alias table), else machine.
export function pickZone({ configured, profile, machine = machineZone() } = {}) {
  for (const raw of [configured, profile]) {
    const zone = resolveZone(raw, '');
    if (zone) return zone;
  }
  return machine;
}

// YYYY-MM-DD of `now` in `zone`; an empty or unknown zone gets the machine zone.
export function localDay(now = new Date(), zone = machineZone()) {
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: resolveZone(zone), year: 'numeric', month: '2-digit', day: '2-digit' });
  const parts = Object.fromEntries(fmt.formatToParts(now).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}
