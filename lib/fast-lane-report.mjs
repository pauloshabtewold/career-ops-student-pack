// The 'LinkedIn last 24h' block of the fresh digest (data/digest/fresh-<today>.md): the fast-lane picks (an Easy Apply
// filler pick says the student clicks Submit application), the Easy Apply cards a student can apply to by hand on LinkedIn, the 24-hour rows held out with their reason, the lane's reply rate
// and a check that LinkedIn card ages are being read at all. The pick, hand-list and held lines and the dedup fingerprint
// come from lib/shared/fast-lane.mjs laneLines and laneFingerprint. A block is appended only when the rows it lists, and
// where it lists them, differ from the last block written today (data/fast-lane-digest.json), so an hourly run with
// nothing new adds nothing. Strong picks under two hours old send one count-only urgent push per posting per day
// (data/fast-lane-pushed.json). Zero model calls; nothing here fills, submits or sends anything but that count.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ping } from './outreach-ping.mjs';
import { parsePipeline, sectionRows } from './pipeline-md.mjs';
import { replyRates } from './reply-rates.mjs';
import { writeAtomic } from './tsv.mjs';
import { appendFreshDigest } from '../scripts/fresh-scan.mjs';
import { fastLaneSettings, laneFingerprint, laneLines, pushPicks, reasonWords } from './shared/fast-lane.mjs';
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
// The shared wording, so the pack and the personal digest list a held row the same way.
export { reasonWords };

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
 * fastLaneLines({ result, pipelineText, apps, config, today }) -> the block's lines. result is rankQueue's
 * answer with fastLane { picks, held, handList }.
 */
export const fastLaneLines = (opts) => laneBlock(opts).lines;

// { lines, keys }: the shared lane lines with the reply-rate and card-age lines after them; keys feed laneFingerprint.
function laneBlock({ result, pipelineText = '', apps = [], config = {}, today }) {
  const settings = fastLaneSettings(config.fast_lane);
  const lane = laneLines({ picks: result?.fastLane?.picks ?? [], held: result?.fastLane?.held ?? [], handList: result?.fastLane?.handList ?? [], minScore: settings.minScore });
  return { lines: [...lane.lines, laneRateLine(apps, today), ...ageCheckLines(parsePipeline(pipelineText), today)], keys: lane.keys };
}

/**
 * fastLaneReport({ paths, today, now, result, pipelineText, apps, config, deps }) -> { written, pushed, lines }.
 * deps: fetchFn and env for the push.
 */
export async function fastLaneReport({ paths, today, now = new Date(), result, pipelineText = '', apps = [], config = {}, deps = {} }) {
  const { lines, keys } = laneBlock({ result, pipelineText, apps, config, today });
  const fingerprint = laneFingerprint(keys);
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
