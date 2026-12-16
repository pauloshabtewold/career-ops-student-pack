#!/usr/bin/env node
// The Sunday false-drop sample: how often a clear free rule drops a posting the student would plausibly be screened in
// for. Reads data/filter-drops.tsv rows of the last 7 days whose rule is a clear free rule (a jd-* job-text rule, or the
// shared work-mode, pay or sponsorship rule, the hits freeRuleSplit fails without a model call), samples up to 10 spread
// across rules (seeded by the date, so a rerun picks the same rows), loads each posting's saved job text (lib/jd-store.mjs)
// and asks the configured triage agent in one call, at daily-triage's standard tier (tierFor: sonnet, never opus),
// whether the student would plausibly be screened in. The bank and every posting are fenced as data. Writes
// data/false-drop-sample.tsv and puts one disagreement line per rule in today's digest; a failed call writes no rate
// and one digest warning line. Mirror: personal local/v2/scripts/false-drop-sample.mjs.
// The sampling, the prompt and the answer reader are lib/shared/false-drop.mjs, shared with the personal sample.
// Usage: false-drop-sample.mjs [--root R] [--data-dir D] [--today YYYY-MM-DD] [--days N] [--n N]
import { join } from 'node:path';
import { isMain, parseArgs, runCli } from '../lib/args.mjs';
import { createClock } from '../lib/clock.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { runHeadless } from '../lib/headless.mjs';
import { load as loadJd } from '../lib/jd-store.mjs';
import { prefsFromConfig, readDrops } from '../lib/job-prefs.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { SAMPLE_FILE, SAMPLE_HEADER, SAMPLE_MAX, parseAnswers, pickSample, ruleLines, samplePrompt, sampleText } from '../lib/shared/false-drop.mjs';
import { trimJobText } from '../lib/shared/job-score.mjs';
import { writeTsvAtomic } from '../lib/tsv.mjs';
import { appendDigestLines } from '../lib/triage-budget.mjs';
import { levelKey, resolveTriageAgent, tierFor, triageBank } from './daily-triage.mjs';

const POSTING_CHARS = 4000;
const HEADING = 'False-drop sample';

// { status: 'ok'|'none'|'failed', lines, results }; the lines also go to today's digest. The model call goes to the
// configured triage agent (claude or codex) at tierFor(config, 'standard'), which is sonnet for every spend tier.
// deps: { headless, readDrops, loadJd, bank, agentPath }.
export async function falseDropSample({ root, dataDir, packRoot, config, today, days = 7, max = SAMPLE_MAX, deps = {} }) {
  const done = (status, lines, results = []) => {
    appendDigestLines({ dataDir, today, heading: HEADING, lines });
    return { status, lines, results };
  };
  const records = await (deps.readDrops ?? readDrops)(dataDir);
  const loadText = deps.loadJd ?? ((url) => loadJd(dataDir, url));
  // A title drop (prefilter, made before any fetch) is judged on its title and company (sampleText).
  const rows = pickSample(records, { today, days, max: max * 3 }).map((r) => ({ ...r, text: sampleText(r, loadText(r.url)) })).filter((r) => r.text.trim()).slice(0, max);
  if (!rows.length) return done('none', ['false-drop sample: no clear-rule drop with saved job text this week']);
  const prefs = prefsFromConfig(config);
  const bank = deps.bank ?? triageBank(root, dataDir, prefs.score, levelKey(config, prefs));
  const { configured, file } = resolveTriageAgent({ config, agent: null, agentPath: deps.agentPath ?? null, claude: null, platform: process.platform });
  if (!file) return done('failed', [`warning: false-drop sample skipped: ${configured} was not found; no rate this week`]);
  let reply;
  try {
    reply = await (deps.headless ?? runHeadless)({ agent: configured, agentPath: file, prompt: samplePrompt(bank, rows.map((r) => ({ ...r, text: trimJobText(r.text, POSTING_CHARS) })), { who: 'student' }), packRoot, dataDir, date: today, rows: rows.length, source: 'scheduled', step: 'false-drop', feature: 'M1', ...tierFor(config, 'standard'), tempPrefix: `false-drop-${configured}-` });
  } catch (e) {
    return done('failed', [`warning: false-drop sample: the ${configured} call failed (${String(e.message ?? e).split('\n')[0]}); no rate this week`]);
  }
  const answers = parseAnswers(reply?.text, rows.length);
  const results = rows.flatMap((r, i) => (answers.has(i + 1) ? [{ date: today, rule: r.rule, url: r.url, company: r.company, title: r.title, ...answers.get(i + 1) }] : []));
  if (!results.length) return done('failed', [`warning: false-drop sample: the ${configured} reply had no answer line; no rate this week`]);
  writeTsvAtomic(join(dataDir, SAMPLE_FILE), SAMPLE_HEADER, results);
  return done('ok', ruleLines(results), results);
}

async function main() {
  const { flags } = parseArgs(process.argv.slice(2), { flags: { days: 'int', n: 'int' } });
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const config = await loadStudentConfig({ root: paths.root });
  if (!config) throw new Error('config/student.yml is missing: start the personalization interview first');
  const today = createClock({ today: flags.today, timezone: config.timezone }).today();
  const res = await falseDropSample({ root: paths.root, dataDir: paths.dataDir, packRoot: paths.packRoot, config, today, days: flags.days ?? 7, max: Math.min(flags.n ?? SAMPLE_MAX, SAMPLE_MAX) });
  for (const line of res.lines) console.log(line);
  return 0;
}

if (isMain(import.meta.url)) await runCli(main);
