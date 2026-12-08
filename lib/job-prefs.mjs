// The student's job preferences for the shared free filters, job score and ranker (lib/shared/job-filters.mjs,
// job-score.mjs, job-rank.mjs), read from config/student.yml, plus the drop log those filters write. Every dropped or held
// posting gets one row in data/filter-drops.tsv with its reason; scripts/filter-report.mjs reads it for the weekly report.
import { join } from 'node:path';
import { DROP_HEADER, dropRecords } from './shared/job-filters.mjs';
import { appendTsv, readTsv } from './tsv.mjs';
import { companyKey } from './company-key.mjs';

export const DROP_FILE = 'filter-drops.tsv';

// Company identity from config: lib/company-key.mjs with rank.parent_companies and rank.ignore_words.
export function keyOfFromConfig(config = {}) {
  const parents = config.rank?.parent_companies ?? {};
  const ignore = (config.rank?.ignore_words ?? []).map((w) => w.toLowerCase());
  return (name) => companyKey(name, parents, ignore);
}

// The earliest graduation month across the student's tracks, or null.
const gradOf = (config) => (config.tracks ?? []).map((t) => t.graduation).filter(Boolean).sort()[0] ?? null;

// { profile } for ruleHit/filterRows, { score } for scorePosting, { soft } for rankJobs.
export function prefsFromConfig(config = {}) {
  const p = config.job_prefs ?? {};
  return {
    profile: {
      workModes: p.work_modes ?? [],
      languages: p.languages?.length ? p.languages : ['english'],
      gradDate: gradOf(config),
      maxSeniority: p.max_seniority ?? 'any',
      minHourly: p.min_hourly ?? null,
      needsSponsorship: p.needs_sponsorship === true,
      dropAgencies: p.drop_agencies !== false,
      // true, false or unset (undefined): only false drops a posting that requires it (shared ruleHit rule work-auth).
      citizen: typeof p.citizen === 'boolean' ? p.citizen : undefined,
      clearance: typeof p.clearance === 'boolean' ? p.clearance : undefined,
    },
    score: { targetHourly: p.target_hourly ?? null, gapHourly: p.estimate_gap_hourly ?? undefined, locations: config.locations ?? [] },
    soft: (p.soft ?? []).map((s) => ({ match: s.match, weight: s.weight, label: s.label ?? s.match })),
  };
}

export async function appendDrops(dataDir, date, entries) {
  if (!entries.length) return;
  await appendTsv(join(dataDir, DROP_FILE), DROP_HEADER, dropRecords(date, entries));
}

export async function readDrops(dataDir) {
  return (await readTsv(join(dataDir, DROP_FILE))).rows;
}
