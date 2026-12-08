// Shared module. Source of truth: career-ops-student-pack lib/shared/likelihood.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// Interview likelihood on a 0-5 scale: six parts, each scored 0-5, combined with the one WEIGHTS constant below.
// Coverage, evidence and level are the fit part, scored at triage from the posting, the bullet bank and the profile, and
// cached with the verdict; freshness, network and history change daily, so the ranker adds them at rank time. A part with
// no data (no contacts file, fewer than 5 applications in a reply-rate group, no posted date, no bank) is left out and the
// remaining weights renormalize, so the score stays on 0-5 (Mirror: job-score.mjs combine). A requirement counts as met
// only when it cites a bullet id that exists in the active bank: an uncited claim counts missing, so nothing is
// fabricated. Pay and location are not parts: they are filters and tie-breakers. Pure: each repo passes its facts in.

export const WEIGHTS = Object.freeze({ coverage: 0.35, evidence: 0.15, level: 0.2, freshness: 0.1, network: 0.1, history: 0.1 });
export const FIT_PARTS = Object.freeze(['coverage', 'evidence', 'level']);
export const RANK_PARTS = Object.freeze(['freshness', 'network', 'history']);
// The reply-rate floor both repos use: a group with fewer applications has no rate.
export const MIN_GROUP = 5;

const STATUS_VALUE = Object.freeze({ met: 1, partly: 0.5, missing: 0 });
const DEGREE_RANK = Object.freeze({ bachelor: 1, master: 2, doctorate: 3 });
const UNKNOWN = Object.freeze({ value: null, known: false });

const round1 = (n) => Math.round(n * 10) / 10;
const clamp5 = (n) => Math.max(0, Math.min(5, n));
const known = (value) => ({ value: clamp5(value), known: true });
const finite = (n) => typeof n === 'number' && Number.isFinite(n);

/**
 * coveragePart(reqs, bankIds) -> { value, known, missing, cited }. reqs: [{ text, required, status, bullet }]; bankIds:
 * the active bank's bullet ids (array or Set). met scores 1, partly 0.5, missing 0; a required requirement weighs twice a
 * preferred one; met or partly without a bullet id in the bank counts missing. missing lists the missing requirement
 * texts, required first; cited the bank ids that backed a met or partly requirement. Empty reqs or an empty bank leave
 * the part unknown.
 */
export function coveragePart(reqs, bankIds) {
  const ids = bankIds instanceof Set ? bankIds : new Set(bankIds ?? []);
  const list = (Array.isArray(reqs) ? reqs : []).filter((r) => r && String(r.text ?? '').trim());
  if (!list.length || !ids.size) return { ...UNKNOWN, missing: [], cited: [] };
  let sum = 0;
  let weight = 0;
  const missing = [];
  const cited = [];
  for (const r of list) {
    const w = r.required === false ? 1 : 2;
    const status = String(r.status ?? '').toLowerCase();
    const backed = (status === 'met' || status === 'partly') && ids.has(String(r.bullet ?? ''));
    const v = backed ? STATUS_VALUE[status] : 0;
    if (backed) cited.push(String(r.bullet));
    else missing.push({ text: String(r.text).trim(), required: r.required !== false });
    sum += w * v;
    weight += w;
  }
  const order = [...missing.filter((m) => m.required), ...missing.filter((m) => !m.required)].map((m) => m.text);
  return { ...known((5 * sum) / weight), missing: order, cited: [...new Set(cited)] };
}

const METRIC = /\d|%|\$/;
const SHIPPED = /\b(shipped|launched|built|deployed|released|delivered|published|used by|in production|adopted|served)\b/i;
// One cited bullet 0-5: a plain claim 2, a number or metric +1.5, a shipped or used result +1, a current entry +0.5.
const bulletStrength = (b) => clamp5(2 + (METRIC.test(b?.text ?? '') ? 1.5 : 0) + (SHIPPED.test(b?.text ?? '') ? 1 : 0) + (b?.current === true ? 0.5 : 0));

/** evidencePart(citedBullets) -> { value, known }: the mean strength of the bank records a requirement cited; none is unknown. */
export function evidencePart(citedBullets) {
  const list = (citedBullets ?? []).filter((b) => b && String(b.text ?? '').trim());
  if (!list.length) return { ...UNKNOWN };
  return known(list.reduce((n, b) => n + bulletStrength(b), 0) / list.length);
}

/**
 * levelPart(facts) -> { value, known }. facts: { ownYears, requiredYears, degree, requiredDegree, seniorityAbove }.
 * Known whenever facts are passed: a posting that states no years, no degree and no senior title scores 5. Each year asked
 * above the user's own costs 1.5 (own + 2 is already a hard gate), a degree above the user's 2, a senior title 2.
 */
export function levelPart(facts) {
  if (!facts || typeof facts !== 'object') return { ...UNKNOWN };
  let v = 5;
  const own = finite(facts.ownYears) ? facts.ownYears : 0;
  if (finite(facts.requiredYears) && facts.requiredYears > own) v -= 1.5 * (facts.requiredYears - own);
  if (DEGREE_RANK[facts.requiredDegree] && DEGREE_RANK[facts.degree] && DEGREE_RANK[facts.requiredDegree] > DEGREE_RANK[facts.degree]) v -= 2;
  if (facts.seniorityAbove) v -= 2;
  return known(v);
}

/**
 * freshnessPart({ ageDays, reposts, ghost, aggregator }) -> { value, known }. Known with a posted age, a repost count or
 * an aggregator page: 5 up to 3 days old, falling to 1 past 45 (3 when the age is not known). Each repost costs 0.5 (at
 * most 1.5), a likely ghost 1, and an aggregator page 1 against the same posting on the employer board or ATS, dated or
 * not. An employer-board posting with no posted date and no reposts leaves it unknown. There is no competition source (no applicant counts), so age and source stand for it.
 */
export function freshnessPart({ ageDays = null, reposts = 0, ghost = false, aggregator = false } = {}) {
  const dated = finite(ageDays) && ageDays >= 0;
  const repostCount = Math.max(0, Number(reposts) || 0);
  if (!dated && !repostCount && !aggregator) return { ...UNKNOWN };
  const age = !dated ? 3 : ageDays <= 3 ? 5 : ageDays <= 7 ? 4.5 : ageDays <= 14 ? 4 : ageDays <= 30 ? 3 : ageDays <= 45 ? 2 : 1;
  const repost = Math.min(1.5, 0.5 * repostCount);
  return known(age - repost - (ghost ? 1 : 0) - (aggregator ? 1 : 0));
}

// Job boards that re-list other employers' postings. A posting on one of them is often stale or filled, so the
// freshness part scores it below the same posting on the employer's own board or ATS.
export const AGGREGATOR_HOSTS = Object.freeze(['linkedin.com', 'indeed.com', 'glassdoor.com', 'ziprecruiter.com', 'monster.com', 'simplyhired.com', 'careerbuilder.com', 'dice.com', 'builtin.com', 'simplify.jobs', 'jobright.ai', 'zapply.jobs', 'wellfound.com', 'talent.com', 'adzuna.com', 'jooble.org', 'lensa.com', 'snagajob.com', 'themuse.com', 'getwork.com']);
/** isAggregator(url) -> true when the url's host is an aggregator in AGGREGATOR_HOSTS or a subdomain of one. */
export function isAggregator(url) {
  let host = '';
  try {
    host = new URL(String(url ?? '')).hostname.toLowerCase();
  } catch {
    return false;
  }
  return AGGREGATOR_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}

const NETWORK = Object.freeze({ referral: 5, warm: 3.5, none: 2 });
/** networkPart(tier) -> { value, known }: referral 5, warm 3.5, none 2; no tier (no contacts data) is unknown. */
export function networkPart(tier) {
  return Object.hasOwn(NETWORK, tier) ? known(NETWORK[tier]) : { ...UNKNOWN };
}

/**
 * historyPart({ rate, baseRate, n }) -> { value, known }: the reply rate of the row's group against the user's overall
 * rate, 2.5 at par and 5 at double. Known only with MIN_GROUP or more applications in the group and both rates.
 */
export function historyPart({ rate = null, baseRate = null, n = 0 } = {}) {
  if (!(Number(n) >= MIN_GROUP) || !finite(rate) || !finite(baseRate)) return { ...UNKNOWN };
  if (baseRate <= 0) return known(rate > 0 ? 5 : 2.5);
  return known(2.5 * (rate / baseRate));
}

// The weighted mean of the known parts among names, renormalized over their weights. A `fit` part (the cached triage fit,
// already a mean of coverage, evidence and level) stands for those three with their summed weight.
function combine(parts, names) {
  const terms = [];
  const fitStandsIn = names.includes('coverage') && parts?.fit?.known === true && finite(parts.fit.value);
  if (fitStandsIn) terms.push([FIT_PARTS.reduce((n, k) => n + WEIGHTS[k], 0), clamp5(parts.fit.value)]);
  for (const name of names) {
    if (fitStandsIn && FIT_PARTS.includes(name)) continue;
    const p = parts?.[name];
    if (p?.known === true && finite(p.value)) terms.push([WEIGHTS[name], clamp5(p.value)]);
  }
  const total = terms.reduce((n, [w]) => n + w, 0);
  if (!total) return { value: null, known: false };
  return { value: round1(terms.reduce((n, [w, v]) => n + w * v, 0) / total), known: true };
}

/**
 * fitScore({ coverage, evidence, level }) -> { value, known }: the triage fit over the known fit parts, or
 * { value: null, known: false } when none is known. A legacy TRIAGE answer passes its fit as a coverage stand-in
 * ({ value, known: true, standIn: true }) with evidence unknown, so it uses the same weights and renormalization.
 */
export const fitScore = (parts) => combine(parts, FIT_PARTS);

/**
 * likelihood(parts) -> { value, known }: all six parts (or `fit` for the three fit parts plus freshness, network and
 * history) combined with WEIGHTS, unknown parts dropped and the rest renormalized, rounded to one decimal.
 */
export const likelihood = (parts) => combine(parts, [...FIT_PARTS, ...RANK_PARTS]);
