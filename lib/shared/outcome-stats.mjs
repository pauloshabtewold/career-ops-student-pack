// Shared module. Source of truth: career-ops-student-pack lib/shared/outcome-stats.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// The pure half of the outcome report both repos print (personal local/v2/scripts/outcome-report.mjs, pack
// scripts/outcome-report.mjs): applied rows with their outcome from the tracker rows and the status ledger text, the
// interview rate by any field, the verdict on whether fit bands predict interviews, the logistic refit that proposes
// weights only, and the report lines. Reading the tracker and the ledger stays in each script.

// A row counts as interviewed once its status reached Interview, Offer or Hired; it has an outcome then, or once it was
// rejected or discarded, or once OUTCOME_DAYS passed since it was applied.
const INTERVIEWED = new Set(['interview', 'offer', 'hired']);
const CLOSED = new Set(['rejected', 'discarded']);
const APPLIED_ON = new Set(['applied', 'responded', 'assessment', 'interview', 'offer', 'hired', 'rejected']);
export const OUTCOME_DAYS = 30;
export const REFIT_MIN = 60;
export const VERDICT_MIN = 40;
// The scored bands from lowest to highest, for the verdict's rank order.
const BAND_ORDER = ['under 3.0', '3.0-3.4', '3.5-3.9', '4.0-4.4', '4.5+'];
const REFIT_STEPS = 3000;
const REFIT_RATE = 0.1;

// A row closed as Rejected because the company never answered carries after-apply's "ghosted:" note (job-filters.mjs
// isGhosted reads it the same way); the report counts it apart from a rejection the company sent.
const GHOSTED = /(^|;)\s*ghosted:/i;
const tag = (notes, key) => new RegExp(`\\b${key}=([^\\s;|,]+)`, 'i').exec(String(notes ?? ''))?.[1] ?? null;
const days = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
const real = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d ?? ''));

/** fitBand(score) -> the score bucket a row falls in ('unscored' when it has none). */
export function fitBand(score) {
  const n = Number(String(score ?? '').split('/')[0]);
  if (!Number.isFinite(n) || n <= 0) return 'unscored';
  if (n < 3) return 'under 3.0';
  if (n < 3.5) return '3.0-3.4';
  if (n < 4) return '3.5-3.9';
  if (n < 4.5) return '4.0-4.4';
  return '4.5+';
}

/** ageBand(n) -> the posted-to-applied bucket ('unknown' without a posting date). */
export const ageBand = (n) => (n === null ? 'unknown' : n <= 2 ? '0-2 days' : n <= 7 ? '3-7 days' : n <= 21 ? '8-21 days' : '22+ days');

// The pipeline stages in order. A row's furthest stage is the latest of these its current status or any status-log move
// reached, so a row that reached Interview and was then rejected still counts as answered (and as interviewed).
export const STAGES = Object.freeze(['applied', 'responded', 'assessment', 'interview', 'offer', 'hired']);

/** reachedStates(statusLog) -> Map tracker # -> the lowercase statuses the status ledger moved that row to. */
export function reachedStates(statusLog = '') {
  const reached = new Map();
  for (const line of String(statusLog ?? '').split('\n')) {
    const [num, , , to] = line.split('\t');
    if (/^\d+$/.test(num ?? '') && to) reached.set(num, [...(reached.get(num) ?? []), String(to).trim().toLowerCase()]);
  }
  return reached;
}

/**
 * furthestStage(status, reached) -> the furthest of STAGES among the current status and the reached statuses, or null
 * when none of them is a stage (a row never applied). A Rejected row that once reached Interview gives 'interview'; a
 * Rejected row with no ledger history gives 'applied' (it was sent and got no answer the ledger knows of).
 */
export function furthestStage(status, reached = []) {
  const states = [String(status ?? '').trim().toLowerCase(), ...(reached ?? [])];
  const best = Math.max(-1, ...states.map((x) => STAGES.indexOf(x)));
  if (best >= 0) return STAGES[best];
  return states.includes('rejected') ? 'applied' : null;
}

/**
 * outcomeRows(tracker, statusLog, today) -> the applied rows, each { num, source, band, ageDays, variant, interviewed,
 * replied, stage, done, rejected, ghosted }: rejected is a Rejected row the company closed, ghosted one closed as
 * Rejected after no answer (a "ghosted:" note), never both; stage is the furthest stage (furthestStage), interviewed and replied read from it, so a status
 * the ledger moved the row through counts; done once it has an outcome.
 */
export function outcomeRows(tracker, statusLog = '', today) {
  const reached = reachedStates(statusLog);
  return tracker.filter((r) => APPLIED_ON.has(String(r.status).toLowerCase()) || (reached.get(r.num) ?? []).includes('applied')).map((r) => {
    const states = [String(r.status).toLowerCase(), ...(reached.get(r.num) ?? [])];
    const posted = tag(r.notes, 'posted');
    const ageDays = real(posted) && real(r.date) ? Math.max(0, days(posted, r.date)) : null;
    const interviewed = states.some((s) => INTERVIEWED.has(s));
    const stage = furthestStage(r.status, reached.get(r.num)) ?? 'applied';
    const replied = STAGES.indexOf(stage) >= 1;
    const done = interviewed || states.some((s) => CLOSED.has(s)) || (real(r.date) && days(r.date, today) >= OUTCOME_DAYS);
    const closedRejected = String(r.status).trim().toLowerCase() === 'rejected';
    const ghosted = closedRejected && GHOSTED.test(String(r.notes ?? ''));
    return { num: r.num, score: Number(String(r.score).split('/')[0]) || null, source: tag(r.notes, 'src') ?? tag(r.notes, 'source') ?? 'unknown', band: fitBand(r.score), ageDays, age: ageBand(ageDays), variant: tag(r.notes, 'variant') ?? 'unknown', interviewed, replied, stage, done, rejected: closedRejected && !ghosted, ghosted };
  });
}

// Interview rate per value of one field: [{ value, applied, interviewed, rate }], largest group first.
export function rateBy(rows, field) {
  const groups = new Map();
  for (const r of rows) {
    const g = groups.get(r[field]) ?? { value: r[field], applied: 0, interviewed: 0 };
    g.applied += 1;
    if (r.interviewed) g.interviewed += 1;
    groups.set(r[field], g);
  }
  return [...groups.values()].map((g) => ({ ...g, rate: g.applied ? g.interviewed / g.applied : 0 })).sort((a, b) => b.applied - a.applied || String(a.value).localeCompare(String(b.value)));
}

/**
 * refit(rows) -> { n, weights: { intercept, score, age } } from a logistic regression of interviewed on fit score and
 * posting age (days, unknown at the mean) over rows with an outcome, by batch gradient descent with a fixed step count;
 * null below REFIT_MIN outcomes. Features are standardized, so a weight is per standard deviation.
 */
export function refit(rows) {
  const done = rows.filter((r) => r.done && r.score !== null);
  if (done.length < REFIT_MIN) return null;
  const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const sd = (xs, m) => Math.sqrt(mean(xs.map((x) => (x - m) ** 2))) || 1;
  const ages = done.map((r) => r.ageDays).filter((x) => x !== null);
  const ageMean = ages.length ? mean(ages) : 0;
  const raw = done.map((r) => [r.score, r.ageDays ?? ageMean]);
  const m = [0, 1].map((j) => mean(raw.map((x) => x[j])));
  const s = [0, 1].map((j) => sd(raw.map((x) => x[j]), m[j]));
  const X = raw.map((x) => x.map((v, j) => (v - m[j]) / s[j]));
  const y = done.map((r) => (r.interviewed ? 1 : 0));
  let w = [0, 0, 0];
  for (let step = 0; step < REFIT_STEPS; step += 1) {
    const grad = [0, 0, 0];
    X.forEach((x, i) => {
      const p = 1 / (1 + Math.exp(-(w[0] + w[1] * x[0] + w[2] * x[1])));
      const e = p - y[i];
      grad[0] += e;
      grad[1] += e * x[0];
      grad[2] += e * x[1];
    });
    w = w.map((v, j) => v - (REFIT_RATE * grad[j]) / X.length);
  }
  const round = (v) => Math.round(v * 1000) / 1000;
  return { n: done.length, weights: { intercept: round(w[0]), score: round(w[1]), age: round(w[2]) } };
}

/**
 * verdict(rows) -> { n, predicts } over rows with an outcome and a score, or { n, predicts: null } below VERDICT_MIN.
 * predicts is true when, over every pair of scored fit bands, the higher band has the higher interview rate more often
 * than the lower one does (rank agreement between fit band and interview rate); a tie counts for neither.
 */
export function verdict(rows) {
  const done = rows.filter((r) => r.done && r.band !== 'unscored');
  if (done.length < VERDICT_MIN) return { n: done.length, predicts: null };
  const rate = new Map(rateBy(done, 'band').map((g) => [g.value, g.rate]));
  const bands = BAND_ORDER.filter((b) => rate.has(b));
  let agree = 0;
  let disagree = 0;
  for (let i = 0; i < bands.length; i += 1) {
    for (let j = i + 1; j < bands.length; j += 1) {
      const d = rate.get(bands[j]) - rate.get(bands[i]);
      if (d > 0) agree += 1;
      else if (d < 0) disagree += 1;
    }
  }
  return { n: done.length, predicts: agree > disagree };
}

const pct = (r) => `${Math.round(r * 100)}%`;
const block = (title, list) => [`${title}:`, ...list.map((g) => `  ${g.value}: ${g.interviewed}/${g.applied} interviewed (${pct(g.rate)})`)];

/**
 * refitProgress(rows, refitCommand) -> one line on the weight refit for a report run without --refit: 'N of 60 outcomes'
 * below REFIT_MIN, else the command that prints the proposed weights (a proposal only; nothing changes a weight).
 */
export function refitProgress(rows, refitCommand) {
  const n = rows.filter((r) => r.done && r.score !== null).length;
  return n < REFIT_MIN
    ? `weight refit: ${n} of ${REFIT_MIN} outcomes; weight proposals start at ${REFIT_MIN}`
    : `weight refit: ${n} outcomes, enough for a proposal; print the proposed weights with: ${refitCommand} (a proposal only: nothing changes a weight)`;
}

/**
 * reportLines(rows, { refitResult, verdictLine, refitCommand }) -> the printed report. verdictLine adds the 'your scores
 * predict interviews' verdict (or 'not enough outcomes') the pack prints; refitResult is refit()'s result when --refit was
 * asked; refitCommand (a run without --refit) adds the refitProgress line after the closed line, so a digest that keeps
 * only the first lines still shows it.
 */
export function reportLines(rows, { refitResult, verdictLine = false, refitCommand = '' } = {}) {
  const verdictText = (v) => (v.predicts === null ? `not enough outcomes (${v.n} of ${VERDICT_MIN})` : `your scores predict interviews: ${v.predicts ? 'yes' : 'no'} (${v.n} outcomes)`);
  if (!rows.length) return ['outcome report: no applied rows yet', ...(verdictLine ? [verdictText({ n: 0, predicts: null })] : [])];
  const interviewed = rows.filter((r) => r.interviewed).length;
  const replied = rows.filter((r) => r.replied).length;
  const stageCounts = STAGES.map((st) => `${st} ${rows.filter((r) => r.stage === st).length}`).join(', ');
  const lines = [`outcome report: ${rows.length} applied, ${interviewed} interviewed (${pct(interviewed / rows.length)})`, `furthest stage reached: ${replied} answered (${pct(replied / rows.length)}); ${stageCounts}`, `closed: ${rows.filter((r) => r.rejected).length} rejected by the company, ${rows.filter((r) => r.ghosted).length} closed after no answer (ghosted)`, ...(refitCommand && refitResult === undefined ? [refitProgress(rows, refitCommand)] : []), ...block('by source', rateBy(rows, 'source')), ...block('by fit band', rateBy(rows, 'band')), ...block('by days from posting to applying', rateBy(rows, 'age')), ...block('by resume variant', rateBy(rows, 'variant'))];
  if (verdictLine) lines.push(verdictText(verdict(rows)));
  if (refitResult === null) lines.push(`refit: needs ${REFIT_MIN} applications with an outcome; ${rows.filter((r) => r.done).length} so far`);
  else if (refitResult) lines.push(`refit (proposed weights only, nothing changed; ${refitResult.n} outcomes): intercept ${refitResult.weights.intercept}, fit score ${refitResult.weights.score}, posting age ${refitResult.weights.age}`);
  return lines;
}
