// Ingest hook: GitHub job lists -> postings that fit the student's cycle.
// Reads student-github-sources.json (registry) and student-cycle.json from ctx.dataRoot; ctx.preset, when given,
// carries early_career and title_rules. The plugin runs
// as a hashed copy in plugins.local/, so everything it needs lives in this directory.
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LIMITS } from './_limits.mjs';
import { appendStats, loadSeededKeys, loadSidecarKeys, readJson, readTsvRows, upsertSidecar, urlKey, writeJsonAtomic } from './_io.mjs';
import { parseSource } from './_parsers.mjs';
import { isEligible } from './_eligibility.mjs';
import { resolveAggregator } from './_resolve.mjs';
import { upstreamAdmit } from './_admit.mjs';

const STATS_HEADER = ['date', 'name', 'fetched', 'eligible', 'unique_new', 'parse_errors', 'failed', 'deferred', 'already_queued'];
// The upstream host abandons an ingest hook after 15 s and then keeps nothing, so the plugin stops requesting at 11 s and
// returns what it has. Lists never read go first (research-added ones before the rest), then failed lists, then lists with
// deferred rows, then the least recently read, so every list is read within a few runs.
const HOST_BUDGET_MS = 11000;
// While another list is still unread or failed, one list may spend at most this long resolving aggregator rows, so a list with
// many rows left over cannot take the whole budget and starve the lists behind it.
const RESOLVE_CAP_MS = 3000;
const REAL_SLEEP = (ms) => new Promise((r) => setTimeout(r, ms));
// A list never fully read before holds its whole backlog, so all such lists together return at most this many new rows
// in one run; the rest are kept in the sidecar as seeded and never returned, so a first run cannot flood Pending.
export const FIRST_RUN_MAX = 200;
// A key=value token, so merge-post's key=value notes parsing never reads it as part of the company.
export const seededNote = (today) => `seeded=${today}`;

export function rawUrl(source) {
  return `https://raw.githubusercontent.com/${source.repo}/${source.branch || 'HEAD'}/${source.path}`;
}

// 429 and 5xx back off 3000 ms times the attempt number; three attempts, then the source counts as failed. Upstream
// ctx.fetch throws on any non-2xx with err.status set, so a 4xx other than 429 is final and ends the loop at once.
// timeoutMs keeps one request from running past the host budget; upstream reads no other abort option.
const isFinalStatus = (status) => status >= 400 && status < 500 && status !== 429;
export async function fetchListText(ctx, url, sleep, deadline = Infinity) {
  return (await fetchList(ctx, url, sleep, deadline)).text;
}

// A conditional GET: validators { etag, last_modified } from the list's last full read go out as If-None-Match and
// If-Modified-Since, and a 304 answer (a status, or a thrown error with status 304 from a ctx.fetch that throws on any
// non-2xx) returns { notModified: true } with no body read. Otherwise { text, etag, lastModified } of the answer.
const header = (res, name) => String(res?.headers?.get?.(name) ?? '');
export async function fetchList(ctx, url, sleep, deadline = Infinity, validators = null) {
  const conditional = {
    ...(validators?.etag ? { 'If-None-Match': validators.etag } : {}),
    ...(validators?.last_modified ? { 'If-Modified-Since': validators.last_modified } : {}),
  };
  let lastError = new Error('no attempt made');
  for (let attempt = 1; attempt <= LIMITS.max_attempts; attempt++) {
    try {
      const res = await ctx.fetch(url, { headers: { 'User-Agent': 'career-ops-student-pack', ...conditional }, timeoutMs: Math.max(500, deadline - Date.now()), maxBytes: LIMITS.max_list_bytes });
      if (res.status === 304) return { notModified: true };
      if (res.ok) return { text: await res.text(), etag: header(res, 'etag'), lastModified: header(res, 'last-modified') };
      lastError = new Error(`HTTP ${res.status}`);
      if (isFinalStatus(res.status)) break;
    } catch (err) {
      if (err?.status === 304) return { notModified: true };
      lastError = err;
      if (isFinalStatus(err?.status)) break;
    }
    if (attempt < LIMITS.max_attempts) {
      const wait = LIMITS.backoff_ms_per_attempt * attempt;
      // A retry that would start after the budget ends is not made: waiting past it costs the whole run its rows.
      if (Date.now() + wait >= deadline) break;
      await sleep(wait);
    }
  }
  throw lastError;
}

// A list whose rows were all taken in a full read earlier today (last_ingest today) is asked for again conditionally,
// so an hourly read of an unchanged list costs one 304 and no parse. The first read of a day is always a full one, so
// a changed cycle, filter or a deferred row is read again at least daily.
export const conditionalValidators = (source, today) =>
  source.last_ingest === today && (source.etag || source.last_modified) ? { etag: source.etag ?? '', last_modified: source.last_modified ?? '' } : null;

async function fetchSource(ctx, source, stat, env) {
  try {
    const got = await fetchList(ctx, rawUrl(source), env.sleep, env.deadline, conditionalValidators(source, env.today));
    if (got.notModified) {
      source.last_read = env.today;
      ctx.log?.(`github-lists: ${source.name} unchanged (304)`);
      return { notModified: true };
    }
    const { text } = got;
    if (got.etag) source.etag = got.etag;
    else delete source.etag;
    if (got.lastModified) source.last_modified = got.lastModified;
    else delete source.last_modified;
    const hash = createHash('sha256').update(text).digest('hex');
    const parsed = parseSource(text, { format: source.format, kind: source.kind, field_map: source.field_map, today: env.today });
    return { hash, parsed };
  } catch (err) {
    stat.failed = 1;
    // last_attempt moves a broken source behind the lists that were read, without touching failed_parses retirement.
    source.last_attempt = env.today;
    source.failed_parses = Number(source.failed_parses ?? 0) + 1;
    ctx.log?.(`github-lists: ${source.name} failed: ${err.message}`);
    return null;
  }
}

function collectUnique(resolved, source, stat, env, acc) {
  for (const row of resolved) {
    const key = urlKey(row.url);
    if (!key) continue;
    // Already in the queue: another list added it earlier in this run, or it is in the sidecar from an earlier run.
    // A row seeded by an earlier first read was marked seen without being queued, so it stays out.
    if (acc.seen.has(key) || env.seeded.has(key)) {
      stat.already_queued++;
      continue;
    }
    acc.seen.add(key);
    if (env.known.has(key)) stat.already_queued++;
    if (!env.known.has(key)) stat.unique_new++;
    acc.jobs.push({ title: row.title, url: row.url, company: row.company, location: row.location, date: row.date, key, source: source.name, isNew: !env.known.has(key) });
    acc.sidecarRows.push({ url: row.url, src: `github:${source.name}`, imported: env.today, extid: row.extid ?? '', notes: row.company ? `company=${row.company}` : '' });
  }
}

async function ingestSource(ctx, source, env, acc, capResolve = false) {
  const stat = { date: env.today, name: source.name, fetched: 0, eligible: 0, unique_new: 0, parse_errors: 0, failed: 0, deferred: 0, already_queued: 0 };
  const fetched = await fetchSource(ctx, source, stat, env);
  if (!fetched || fetched.notModified) return stat;
  const { hash, parsed } = fetched;
  source.failed_parses = 0;
  // A read that worked ends the failed state, so a last_attempt dated by an older release (UTC) cannot keep the list in the retry group.
  delete source.last_attempt;
  // last_read marks any successful read, including one whose rows the budget deferred, so that source stops outranking
  // lists that were never read.
  source.last_read = env.today;
  if (hash !== source.last_hash) source.last_push = env.today;
  source.last_push ??= env.today;
  source.last_hash = hash;
  stat.fetched = parsed.rows.length;
  stat.parse_errors = parsed.parseErrors;
  const { cycle, titleRules, earlyCareer } = env;
  const eligible = parsed.rows
    .filter((row) => isEligible(row, { cycle, titleRules, earlyCareer }).ok)
    .map((row) => ({ ...row, source: source.name }));
  stat.eligible = eligible.length;
  let deferred = 0;
  const deadline = capResolve ? Math.min(env.deadline, Date.now() + env.resolveCapMs) : env.deadline;
  const resolved = await resolveAggregator(eligible, { fetch: ctx.fetch, sleep: env.sleep, dataRoot: env.dataDir, today: env.today, dryRun: ctx.dryRun, deadline, onDeferred: (n) => { deferred = n; } });
  // A source with rows the time budget cut off keeps its old last_ingest; its last_read still moves it behind unread lists.
  stat.deferred = deferred;
  if (deferred) ctx.log?.(`github-lists: ${source.name}: ${deferred} row(s) deferred, time budget reached`);
  else source.last_ingest = env.today;
  collectUnique(resolved, source, stat, env, acc);
  return stat;
}

// The upstream host passes neither ctx.preset nor ctx.config, so a real run reads the rules apply-answers wrote into the
// registry (already folded through effectiveTitleRules). A caller that does pass a preset gets the same folding here,
// because this directory is a self-contained copy and cannot import the pack's lib.
function titleRulesFor(ctx, registry) {
  const rules = ctx.preset?.title_rules;
  if (!rules) return { include: registry.rules?.include ?? [], exclude: registry.rules?.exclude ?? [] };
  const citizen = ctx.config?.us_citizen === true;
  return { include: rules.include ?? [], exclude: [...(rules.exclude ?? []), ...(citizen ? [] : (rules.exclude_unless_citizen ?? []))] };
}

// The upstream host passes the career-ops root as ctx.dataRoot, while the pack keeps its files in <root>/data. A caller
// that passes the data directory itself (the tests) is used as given.
function studentDataDir(dataRoot) {
  const nested = join(dataRoot, 'data');
  return existsSync(join(nested, 'student-github-sources.json')) ? nested : dataRoot;
}

// Dates are local, the same convention first-run.mjs, daily.mjs and the upstream host use. The pack passes its own date in
// STUDENT_TODAY so a configured timezone gives one date everywhere.
export function localDate(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function runDate(ctx) {
  if (ctx.today) return ctx.today;
  const pinned = process.env.STUDENT_TODAY;
  return /^\d{4}-\d{2}-\d{2}$/.test(pinned ?? '') ? pinned : localDate();
}

// The jobs to return, in list order: every row of a list read in full before, and the newest firstMax new rows from
// first-read lists, so a list kept oldest first still offers its recent postings. Undated rows rank after dated ones and
// equal dates keep list order. seeded holds the url keys of the first-read rows left out. admitted, when given, holds the
// url keys the upstream gate would admit and the pack's prefilter would keep: only those count against firstMax, and the others are returned unseeded, so
// the host drops them now and judges them again on a later run (a widened filter brings them back).
const isoDay = (date) => (/^\d{4}-\d{2}-\d{2}/.test(String(date ?? '')) ? String(date).slice(0, 10) : '');
// dropped, when given, holds the url keys the pack's own prefilter rules would drop: they are not counted either, and
// they are seeded, not returned, because the host's gate admits them and they would only reach Pending for prefilter to
// skip. dropped is also returned on its own (a subset of seeded), for the log line.
export function firstRunSplit(jobs, { firstRead, firstMax, admitted = null, dropped = new Set() }) {
  const isFirst = (j) => j.isNew && firstRead.has(j.source);
  const first = jobs.filter((j) => isFirst(j) && (!admitted || admitted.has(j.key)) && !dropped.has(j.key));
  const kept = new Set([...first].sort((a, b) => isoDay(b.date).localeCompare(isoDay(a.date))).slice(0, firstMax).map((j) => j.key));
  const prefiltered = new Set(jobs.filter((j) => isFirst(j) && dropped.has(j.key)).map((j) => j.key));
  const seeded = new Set([...first.filter((j) => !kept.has(j.key)).map((j) => j.key), ...prefiltered]);
  return { jobs: jobs.filter((j) => !seeded.has(j.key)), seeded, dropped: prefiltered };
}

// The cap for this run: ctx.firstRunMax (tests), else STUDENT_FIRST_RUN_MAX, which the pack's backfill sets to
// backfill.first_run because the upstream host passes no option to a hook, else FIRST_RUN_MAX.
export function firstRunMax(ctx) {
  if (Number.isInteger(ctx.firstRunMax) && ctx.firstRunMax >= 0) return ctx.firstRunMax;
  const fromEnv = process.env.STUDENT_FIRST_RUN_MAX;
  return /^\d+$/.test(fromEnv ?? '') ? Number(fromEnv) : FIRST_RUN_MAX;
}

// { admitted, dropped } for the first-read new rows (_admit.mjs): admitted holds the url keys the upstream gate would
// admit, or is null when the cap counts every row (the cap does not bind, or the gate could not be read, logged);
// dropped holds the keys of admitted rows the pack's prefilter would drop ('prefilter: ' verdicts). ctx.admit replaces
// the gate in tests.
function admittedKeys(ctx, jobs, { firstRead, firstMax, dataDir }) {
  const none = { admitted: null, dropped: new Set() };
  const first = jobs.filter((j) => j.isNew && firstRead.has(j.source));
  if (first.length <= firstMax) return none;
  const verdicts = (ctx.admit ?? upstreamAdmit)(first.map(({ title, url, company, location }) => ({ title, url, company, location })), { dataDir, log: ctx.log });
  if (!Array.isArray(verdicts) || verdicts.length !== first.length) {
    ctx.log?.('github-lists: the upstream filters could not be read, so the first-run cap counts every new row');
    return none;
  }
  const own = (v) => typeof v === 'string' && v.startsWith('prefilter: ');
  return { admitted: new Set(first.filter((_, i) => !verdicts[i] || own(verdicts[i])).map((j) => j.key)), dropped: new Set(first.filter((_, i) => own(verdicts[i])).map((j) => j.key)) };
}

// A list row whose aggregator link resolveAggregator could not match to an employer posting is appended to
// student-agg-unresolved.tsv. The resolver found no employer page for it, which AGENTS.md's aggregator rule 4 keeps
// UNCONFIRMED, not gone (rule 3's "stale" needs the employer's own board read and the role missing from it), so the
// note says reason=unconfirmed, and the run's new ones are staged as needs-url rows with their list as src; merge-post
// moves them to Flagged (flag=needs-url), where flagged.mjs keeps looking for the employer posting. A row is staged the first time the file records it (a list re-reads
// it every run); a list's first read stages none of its backlog, as its resolved older rows are seeded and not queued.
const UNRESOLVED_FILE = 'student-agg-unresolved.tsv';
const unresolvedKey = (r) => [r.company, r.title, r.source].map((v) => String(v ?? '').trim().toLowerCase()).join('|');
const stagingCell = (v) => String(v ?? '').replace(/[|\n\r]+/g, ' ').replace(/;/g, ',').trim();
export function unresolvedStaging(before, after, { today, firstRead = new Set() }) {
  const seen = new Set(before.map(unresolvedKey));
  const rows = [];
  let firstReadRows = 0;
  for (const r of after) {
    const key = unresolvedKey(r);
    if (!r.company || !r.title || seen.has(key)) continue;
    seen.add(key);
    if (firstRead.has(r.source)) {
      firstReadRows++;
      continue;
    }
    rows.push(`- [ ] needs-url | ${stagingCell(r.company)} | ${stagingCell(r.title)} | unknown | note: src=github:${stagingCell(r.source).replace(/\s+/g, '-')}; reason=unconfirmed, employer page not found by the resolver; imported=${today}`);
  }
  return { rows, firstReadRows };
}

export default {
  async ingest(ctx) {
    const sleep = ctx.sleep ?? REAL_SLEEP;
    const today = runDate(ctx);
    const dataDir = studentDataDir(ctx.dataRoot);
    const registry = readJson(join(dataDir, 'student-github-sources.json'));
    const cycle = readJson(join(dataDir, 'student-cycle.json'));
    if (!registry || !cycle) {
      ctx.log?.('github-lists: registry or cycle file missing; run the personalization interview first');
      return [];
    }
    const sidecarFile = join(dataDir, 'student-rows.tsv');
    const deadline = Date.now() + (ctx.budgetMs ?? HOST_BUDGET_MS);
    const env = { deadline, resolveCapMs: ctx.resolveCapMs ?? RESOLVE_CAP_MS, sleep, today, dataDir, cycle, titleRules: titleRulesFor(ctx, registry), earlyCareer: ctx.preset?.early_career ?? registry.rules?.early_career, known: loadSidecarKeys(sidecarFile), seeded: loadSeededKeys(sidecarFile) };
    const acc = { seen: new Set(), jobs: [], sidecarRows: [] };
    const unresolvedFile = join(dataDir, UNRESOLVED_FILE);
    const unresolvedBefore = readTsvRows(unresolvedFile);
    const stats = [];

    const sources = (registry.sources ?? []).filter((s) => s.status === 'active' || s.status === 'trial');
    // Taken before the reads, which set last_ingest on a list read in full.
    const firstRead = new Set(sources.filter((s) => !s.last_ingest).map((s) => s.name));
    // Order: research-added lists nobody has touched, other untouched lists, lists whose last attempt failed, lists with rows
    // the time budget deferred, then lists already fully read; inside a tier the least recently touched goes first and
    // equal ones keep their registry position. A failed list is retried before deferred ones so one broken or slow list
    // is never starved by lists that only have leftovers.
    const lastRead = (x) => [x.last_ingest, x.last_read].map((d) => String(d ?? '')).sort().at(-1);
    const lastTouched = (x) => [lastRead(x), String(x.last_attempt ?? '')].sort().at(-1);
    const failed = (x) => Boolean(x.last_attempt && String(x.last_attempt) >= lastRead(x));
    const deferredLeft = (x) => Boolean(x.last_read) && String(x.last_ingest ?? '') < String(x.last_read);
    const tier = (x) => (!lastTouched(x) ? (x.notes === 'research' ? 0 : 1) : failed(x) ? 2 : deferredLeft(x) ? 3 : 4);
    const order = [...sources].sort((x, y) => tier(x) - tier(y) || lastTouched(x).localeCompare(lastTouched(y)));
    for (const [i, source] of order.entries()) {
      if (Date.now() > deadline) {
        ctx.log?.(`github-lists: time budget reached; ${order.length - i} source(s) wait for the next run`);
        break;
      }
      if (i > 0) await sleep(LIMITS.request_gap_ms);
      stats.push(await ingestSource(ctx, source, env, acc, order.slice(i + 1).some((x) => tier(x) <= 2)));
    }

    for (const source of sources) {
      const stat = stats.find((t) => t.name === source.name);
      if (stat && !stat.failed) source.last_unique = stat.unique_new > 0 ? today : (source.last_unique ?? today);
    }

    const firstMax = firstRunMax(ctx);
    const { admitted, dropped: prefilterDrops } = admittedKeys(ctx, acc.jobs, { firstRead, firstMax, dataDir });
    const { jobs, seeded, dropped } = firstRunSplit(acc.jobs, { firstRead, firstMax, admitted, dropped: prefilterDrops });
    if (seeded.size) {
      const lists = [...new Set(acc.jobs.filter((j) => seeded.has(j.key)).map((j) => j.source))].join(', ');
      ctx.log?.(`github-lists: first read of ${lists}, ${seeded.size - dropped.size} older row(s) marked seen and not queued (at most ${firstMax} new rows from first reads per run, counted over the rows your filters keep)${dropped.size ? `; ${dropped.size} row(s) the pack's prefilter rules drop marked seen, not queued or counted` : ''}`);
      for (const row of acc.sidecarRows) if (seeded.has(urlKey(row.url))) row.notes = [row.notes, seededNote(today)].filter(Boolean).join('; ');
    }

    if (!ctx.dryRun) {
      writeJsonAtomic(join(dataDir, 'student-github-sources.json'), registry);
      await appendStats(join(dataDir, 'student-github-stats.tsv'), STATS_HEADER, stats);
      await upsertSidecar(sidecarFile, acc.sidecarRows);
      const unresolved = unresolvedStaging(unresolvedBefore, readTsvRows(unresolvedFile).slice(unresolvedBefore.length), { today, firstRead });
      if (unresolved.rows.length) {
        const stagingFile = join(dataDir, 'pipeline.staging.md');
        const have = existsSync(stagingFile) ? readFileSync(stagingFile, 'utf8') : '';
        appendFileSync(stagingFile, `${have && !have.endsWith('\n') ? '\n' : ''}${unresolved.rows.join('\n')}\n`);
      }
      if (unresolved.rows.length || unresolved.firstReadRows) ctx.log?.(`github-lists: ${unresolved.rows.length} row(s) with no employer posting found sent to Flagged as needs-url${unresolved.firstReadRows ? `; ${unresolved.firstReadRows} first-read backlog row(s) with none not staged` : ''}`);
    }
    return jobs.map(({ title, url, company, location }) => ({ title, url, company, location }));
  },
};
