// The 'LinkedIn last 24h' block of the fresh digest (data/digest/fresh-<today>.md): the fast-lane picks, the Easy Apply
// cards a student can apply to by hand on LinkedIn, the 24-hour rows held out with their reason, the lane's reply rate
// and a check that LinkedIn card ages are being read at all. A block is appended only when its lines differ from the
// last block written today (data/fast-lane-digest.json), so an hourly run with nothing new adds nothing. Strong picks
// under two hours old send one count-only urgent push per posting per day (data/fast-lane-pushed.json). Zero model
// calls; nothing here fills, submits or sends anything but that count.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { keyOfFromConfig } from './job-prefs.mjs';
import { ping } from './outreach-ping.mjs';
import { parsePipeline, sectionRows } from './pipeline-md.mjs';
import { replyRates } from './reply-rates.mjs';
import { writeAtomic } from './tsv.mjs';
import { effectiveLimits } from '../scripts/budget.mjs';
import { appendFreshDigest } from '../scripts/fresh-scan.mjs';
import { ageHours, fastLaneSettings, pushPicks } from './shared/fast-lane.mjs';
import { parseTracker, trackerIndex } from './shared/job-filters.mjs';
import { MIN_GROUP } from './shared/likelihood.mjs';

export const DIGEST_STATE_FILE = 'fast-lane-digest.json';
export const PUSHED_FILE = 'fast-lane-pushed.json';
export const HEADING = 'LinkedIn last 24h';
const LINKEDIN_JOB = /^https:\/\/([a-z0-9-]+\.)*linkedin\.com\/jobs\/view\//i;

const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};
const hoursText = (h) => (h < 1 ? `${Math.floor(h * 60)}m` : `${Math.floor(h)}h`);
const fixed = (n) => (Number.isFinite(Number(n)) ? Number(n).toFixed(1) : '?');

/** reasonWords(reason, minScore, likelihood) -> the plain words a held row is listed with. */
export function reasonWords(reason, minScore, likelihood) {
  const words = {
    'not-at-employer': 'not confirmed at the employer yet',
    'below-floor': `below the ${fixed(minScore)} floor (${fixed(likelihood)})`,
    'cap reached': 'cap reached',
    'easy apply cap reached': 'easy apply cap reached',
    'filler off': 'filler off',
    'company cap reached': 'company cap reached for today',
    'company in process': 'held company (you are in process there)',
    anomaly: 'held for your review (the posting text addressed the AI)',
    'fit-unknown': 'fit unknown (no job text)',
    reposted: 'reposted (not a new opening)',
    'not-pass': 'not a triage PASS',
  };
  return words[reason] ?? reason;
}

const numeric = (v) => v !== undefined && v !== null && v !== '' && Number.isFinite(Number(v));
const noteText = (row) => [...row.notes.values()].join(' ');

/**
 * handList({ rows, picks, settings, now, inProcess, keyOf, perCompany }) -> the Easy Apply cards still on linkedin.com that
 * pass the Easy Apply rules (numeric triage at or above the floor, no ANOMALY or flag=review, a known fit, not reposted,
 * posted within the window, no in-process company, the per-company cap counting the picks), not picked.
 */
export function handList({ rows, picks = [], settings, now, inProcess = new Map(), keyOf, perCompany = 2 }) {
  const used = new Map();
  for (const p of picks) used.set(keyOf(p.company), (used.get(keyOf(p.company)) ?? 0) + 1);
  const picked = new Set(picks.map((p) => p.url));
  const out = [];
  for (const row of rows) {
    const h = ageHours(row.notes.get('posted_at'), now);
    const ok = LINKEDIN_JOB.test(row.url) && row.notes.get('easy_apply') === '1' && numeric(row.notes.get('triage')) && Number(row.notes.get('triage')) >= settings.minScore
      && !/\bANOMALY\b/.test(noteText(row)) && row.notes.get('flag') !== 'review' && !/fit unknown/i.test(String(row.notes.get('reason') ?? ''))
      && row.notes.get('li_reposted') !== '1' && h !== null && h <= settings.windowHours && !picked.has(row.url);
    const key = keyOf(row.company);
    if (!ok || inProcess.has(key) || (used.get(key) ?? 0) >= perCompany) continue;
    used.set(key, (used.get(key) ?? 0) + 1);
    out.push({ company: row.company, title: row.title, url: row.url, ageHours: h });
  }
  return out;
}

/**
 * The lane's reply-rate line, fast24 against every other application. apps are the tracker rows as rank-queue.mjs
 * trackerApps reads them (lane from the lane= note); the caller passes them, since rank-queue.mjs loads this module.
 */
export function laneRateLine(apps, today) {
  const { lane } = replyRates(apps, { today });
  const pct = (v) => (typeof v === 'number' ? `${Math.round(v * 100)}%` : `needs ${MIN_GROUP} mature applications`);
  return `fast-lane reply rate: ${pct(lane.fast24)} (other applications: ${pct(lane.other)})`;
}

// LinkedIn rows imported today and how many carried a card age, so a parser break never reads as 'none qualified'.
function ageCheckLines(doc, today) {
  const rows = ['Pending', 'Flagged', 'Skipped', 'Processed'].flatMap((s) => sectionRows(doc, s).map(({ row }) => row)).filter((r) => LINKEDIN_JOB.test(String(r.url ?? '')) && r.notes.get('imported') === today);
  const aged = rows.filter((r) => r.notes.has('posted_at') || r.notes.get('li_reposted') === '1').length;
  const lines = [`LinkedIn rows imported today: ${rows.length}, with a card age: ${aged}`];
  if (rows.length && !aged) lines.push('card ages could not be read; the fast lane is empty until the LinkedIn card parser is fixed');
  return lines;
}

/**
 * fastLaneLines({ result, pipelineText, applicationsText, apps, config, today, now }) -> the block's lines. result is rankQueue's
 * answer with fastLane { picks, held }.
 */
export function fastLaneLines({ result, pipelineText = '', applicationsText = '', apps = [], config = {}, today, now }) {
  const settings = fastLaneSettings(config.fast_lane);
  const picks = result?.fastLane?.picks ?? [];
  const held = result?.fastLane?.held ?? [];
  const doc = parsePipeline(pipelineText);
  const keyOf = keyOfFromConfig(config);
  const index = trackerIndex(parseTracker(applicationsText), { today, keyOf });
  const rows = ['Pending', 'Flagged'].flatMap((s) => sectionRows(doc, s).map(({ row }) => row));
  const hand = handList({ rows, picks, settings, now, inProcess: index.inProcess, keyOf, perCompany: effectiveLimits(config).values.per_company_per_day });
  const lines = [
    ...picks.map((p) => `${p.company} | ${p.title} | posted ${hoursText(p.ageHours)} ago | likelihood ${fixed(p.likelihood)} | ${p.url}`),
    ...hand.map((h) => `apply by hand on LinkedIn (not confirmed at the employer): ${h.company} | ${h.title} | posted ${hoursText(h.ageHours)} ago | ${h.url}`),
    ...held.map((h) => `held: ${h.company} | ${h.title}: ${reasonWords(h.reason, settings.minScore, h.likelihood)}`),
  ];
  if (!lines.length) lines.push('none qualified: no LinkedIn posting of the last 24 hours passed the fast lane');
  return [...lines, laneRateLine(apps, today), ...ageCheckLines(doc, today)];
}

/**
 * fastLaneReport({ paths, today, now, result, pipelineText, applicationsText, apps, config, deps }) -> { written, pushed, lines }.
 * deps: fetchFn and env for the push.
 */
export async function fastLaneReport({ paths, today, now = new Date(), result, pipelineText = '', applicationsText = '', apps = [], config = {}, deps = {} }) {
  const lines = fastLaneLines({ result, pipelineText, applicationsText, apps, config, today, now });
  const fingerprint = createHash('sha256').update(lines.join('\n')).digest('hex');
  const stateFile = join(paths.dataDir, DIGEST_STATE_FILE);
  const last = readJson(stateFile);
  let written = false;
  if (last?.day !== today || last?.fingerprint !== fingerprint) {
    appendFreshDigest({ dataDir: paths.dataDir, today, lines: [`${HEADING}:`, ...lines] });
    writeAtomic(stateFile, `${JSON.stringify({ day: today, fingerprint })}\n`);
    written = true;
  }
  const pushed = await pushNew({ paths, today, now, config, picks: pushPicks(result?.fastLane?.picks ?? [], fastLaneSettings(config.fast_lane)), deps });
  return { written, pushed, lines };
}

// One urgent push per posting per local day, count only, and only when outreach.ping is push.
async function pushNew({ paths, today, now, config, picks, deps }) {
  if (config?.outreach?.ping !== 'push') return 0;
  const file = join(paths.dataDir, PUSHED_FILE);
  const state = readJson(file);
  const done = new Set(state?.day === today && Array.isArray(state.urls) ? state.urls : []);
  const fresh = picks.filter((p) => !done.has(p.url));
  if (!fresh.length) return 0;
  await ping({ dataDir: paths.dataDir, root: paths.root, config, kind: 'urgent', line: `fast: ${fresh.length} strong new job(s) posted in the last 2 hours`, fast: fresh.length, ...(deps.fetchFn ? { fetchFn: deps.fetchFn } : {}), ...(deps.env ? { env: deps.env } : {}), now });
  writeAtomic(file, `${JSON.stringify({ day: today, urls: [...done, ...fresh.map((p) => p.url)] })}\n`);
  return fresh.length;
}
