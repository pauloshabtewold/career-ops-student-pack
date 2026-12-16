#!/usr/bin/env node
// Prints the job-alert setup steps for the student's field as one numbered batch: LinkedIn, Handshake, Simplify and
// Indeed searches prefilled from the archetypes and locations, plus a USAJOBS search for a preset that lists one (policy
// and cybersecurity students). The pack never
// logs in to these sites or searches them; the student presses the button, and the daily inbox pass reads the alert mail.
// Makes no network request. It also prints the LinkedIn past-hour saved search (f_TPR=r3600) to set the alert on; the
// hourly fresh scan reads the same searches in turn, each looking back to its own last read, and the steps for LinkedIn's instant job alert, whose mail the inbox step reads.
// Usage: alert-plan.mjs [--root R] [--data-dir D]
// Exit 0 after the plan, 1 when the interview has not written config/student.yml.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs, runCli, isMain } from '../lib/args.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { loadMerged } from '../lib/presets.mjs';
import { linkedinSearchUrl, normalizeSearches } from '../lib/shared/search-rotation.mjs';

const enc = encodeURIComponent;
const TRACK_WORD = { internship: 'intern', coop: 'intern', newgrad: 'new grad' };
// LinkedIn's experience-level filter: 1 is internship, 2 is entry level.
const LINKEDIN_LEVEL = { internship: 1, coop: 1, newgrad: 2 };

// One URL per track kind; a site-specific preset search replaces the archetype query for every track.
function queryFor(archetype, kind, override) {
  return override ?? `${archetype} ${TRACK_WORD[kind] ?? 'intern'}`;
}

// The saved searches the hourly fresh scan rotates through (lib/shared/search-rotation.mjs): linkedin_searches from the
// config, else one per role archetype and track kind (at most 5 in all) for the first location. Each derived search
// carries the experience level of its own track kind, so a new-grad track is not searched at the internship level.
export function savedSearches({ config, archetypes }) {
  const kinds = [...new Set((config.tracks ?? []).map((t) => t.kind))];
  const first = kinds[0] ?? 'internship';
  const given = (config.linkedin_searches ?? []).filter((s) => String(s ?? '').trim());
  const list = given.length
    ? given
    : (archetypes.length ? archetypes : ['entry level']).flatMap((a) => (kinds.length ? kinds : [first]).map((kind) => ({ keywords: queryFor(a, kind), level: LINKEDIN_LEVEL[kind] ?? 1 })));
  return normalizeSearches(list, { location: config.locations?.[0] ?? '', level: LINKEDIN_LEVEL[first] ?? 1 });
}

// The first saved search's past-hour URL, the one a fresh rotation reads first.
export function freshSearchUrl({ config, archetypes }) {
  return linkedinSearchUrl(savedSearches({ config, archetypes })[0]);
}

export const INSTANT_ALERT_STEPS = Object.freeze([
  'open the past-hour search above in your own Chrome (run my browser queue)',
  'press Set alert, then choose Instant (not Daily) and Email, so a new posting arrives within the hour',
  'the inbox step reads the alert mail; nothing else on LinkedIn changes',
]);

// Role archetypes from interview-answers.json; empty when absent.
export function readArchetypes(dataDir) {
  const file = join(dataDir, 'interview-answers.json');
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')).archetypes ?? []) : [];
}

export function alertPlan({ config, archetypes, merged }) {
  const kinds = [...new Set((config.tracks ?? []).map((t) => t.kind))];
  const tracks = kinds.length ? kinds : ['internship'];
  const archetype = archetypes[0] ?? 'entry level';
  const loc = config.locations?.[0] ?? '';
  const alerts = merged?.sources.alerts ?? [];
  const searchFor = (site) => alerts.find((a) => a.site === site && a.search)?.search;
  const urls = (build, site) => [...new Set(tracks.map((kind) => build(queryFor(archetype, kind, searchFor(site)), kind)))];
  const items = [
    {
      site: 'linkedin',
      title: 'LinkedIn job alert',
      purpose: 'LinkedIn emails you new postings that match your search every day.',
      recommended: true,
      reason: 'alert emails cover every field, including employers with no readable board',
      urls: urls((q, kind) => `https://www.linkedin.com/jobs/search/?keywords=${enc(q)}&location=${enc(loc)}&f_E=${LINKEDIN_LEVEL[kind] ?? 1}`, 'linkedin'),
      button: 'Set alert',
    },
    {
      site: 'handshake',
      title: 'Handshake saved search',
      purpose: 'Handshake emails you new postings from employers recruiting at your school.',
      recommended: true,
      reason: 'it holds campus-only postings that no public list carries',
      urls: urls((q) => `https://app.joinhandshake.com/job-search?query=${enc(q)}`, 'handshake'),
      button: 'Save search, then turn on email alerts',
    },
    {
      site: 'simplify',
      title: 'Simplify saved search',
      purpose: 'Simplify emails you new postings and tracks the ones you apply to.',
      recommended: false,
      reason: 'strongest for software, data and business; needs a free account you create yourself',
      urls: urls((q) => `https://simplify.jobs/jobs?query=${enc(q)}`, 'simplify'),
      button: 'Save search, then turn on email alerts',
    },
    {
      site: 'indeed',
      title: 'Indeed email alert',
      purpose: 'Indeed emails you new postings from a very wide set of employers.',
      recommended: false,
      reason: 'wide coverage but more noise, so add it only if the first alerts leave gaps',
      urls: urls((q) => `https://www.indeed.com/jobs?q=${enc(q)}&l=${enc(loc)}`, 'indeed'),
      button: 'Get new jobs by email',
    },
  ];
  items.push({
    site: 'glassdoor',
    title: 'Glassdoor job alert',
    purpose: 'Glassdoor emails you new postings by city, including hospitals, clinics and engineering firms.',
    recommended: Boolean(searchFor('glassdoor')),
    reason: 'strong for health and engineering employers that do not use a public board; the inbox step reads its alert mail',
    urls: urls((q) => `https://www.glassdoor.com/Job/jobs.htm?sc.keyword=${enc(q)}&locKeyword=${enc(loc)}`, 'glassdoor'),
    button: 'Create job alert',
  });
  // Any preset with a USAJOBS alert (policy-government, cybersecurity) gets the saved search, with that preset's query.
  if ((config.presets ?? []).includes('policy-government') || alerts.some((a) => a.site === 'usajobs')) {
    items.push({
      site: 'usajobs',
      title: 'USAJOBS saved search',
      purpose: 'USAJOBS emails you new federal postings, including Pathways programs for students and recent graduates.',
      recommended: true,
      reason: 'federal roles are not on the public lists or boards the pack reads',
      urls: urls((q) => `https://www.usajobs.gov/search/results/?k=${enc(q)}`, 'usajobs'),
      button: 'Save this search',
    });
  }
  const handled = new Set(items.map((i) => i.site));
  const upcoming = alerts.filter((a) => !handled.has(a.site)).map((a) => ({ name: a.name, how: a.how, tag: 'upcoming' }));
  return { items: items.map((item, i) => ({ n: i + 1, ...item })), upcoming };
}

export function formatPlan({ items, upcoming }) {
  const lines = [];
  for (const it of items) {
    lines.push(`${it.n}. ${it.title} (${it.recommended ? 'recommended' : 'optional'}): ${it.purpose}`, `   why: ${it.reason}`);
    lines.push(...it.urls.map((u) => `   open: ${u}`), `   then press: ${it.button}`);
  }
  if (upcoming.length) lines.push('', 'Upcoming and check by hand:', ...upcoming.map((u) => `- ${u.name} (upcoming): ${u.how}`));
  return lines;
}

async function main() {
  const { flags } = parseArgs(process.argv.slice(2));
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const config = await loadStudentConfig({ root: paths.root });
  if (!config) {
    console.log('INTERVIEW: run student/interview/interview.md before anything else');
    return 1;
  }
  const archetypes = readArchetypes(paths.dataDir);
  const plan = alertPlan({ config, archetypes, merged: loadMerged(config.presets ?? [], { root: paths.root }) });
  console.log(formatPlan(plan).join('\n'));
  const searches = savedSearches({ config, archetypes });
  console.log(['', `Fresh LinkedIn jobs (past hour, one page an hour through Claude in Chrome, rotating through ${searches.length} saved search(es)):`, ...searches.map((x) => `   open: ${linkedinSearchUrl(x)}`), ...INSTANT_ALERT_STEPS.map((s, i) => `   ${i + 1}. ${s}`)].join('\n'));
  return 0;
}

if (isMain(import.meta.url)) await runCli(main);
