// Confirms an aggregator-only posting at the employer, or rejects it. An aggregator link is only a pointer:
// it is usable when the same role is found on the employer's public Greenhouse, Lever or Ashby board, and the
// employer URL then replaces it. Only public GETs go out, at most four in flight, and never to a forbidden host.
import { join } from 'node:path';
import { LIMITS, hostOf, isForbiddenHost } from './_limits.mjs';
import { appendStats } from './_io.mjs';

// Hosts whose links route to a vendor posting; rows on them are resolved at the employer or dropped.
// Keep in step with isAggregatorHref in _parsers.mjs.
const AGGREGATORS = ['zapply.jobs', 'simplify.jobs', 'jobright.ai', 'trylitos.com', 'useno.app'];
const UNRESOLVED_HEADER = ['date', 'company', 'title', 'source'];
const BOARD_URL = {
  greenhouse: (slug) => `https://boards-api.greenhouse.io/v1/boards/${slug}/jobs`,
  lever: (slug) => `https://api.lever.co/v0/postings/${slug}?mode=json`,
  ashby: (slug) => `https://api.ashbyhq.com/posting-api/job-board/${slug}`,
};
const NOISE = /\b(20\d\d|summer|fall|winter|spring|autumn|usa|us|u s|remote|hybrid|onsite|full time|fulltime|part time|new grad|new graduate|graduate)\b/g;
const LEVEL = new Set(['intern', 'internship', 'coop', 'senior', 'sr', 'staff', 'lead', 'principal', 'manager', 'director', 'i', 'ii', 'iii', 'iv', 'v', '1', '2', '3', '4', '5', 'junior', 'jr', 'associate']);
const CORP = /\b(inc|incorporated|llc|ltd|limited|corp|corporation|co|company|plc|gmbh|lp|group|holdings|technologies|technology|labs)\b/g;
// Five hops covers aggregator -> tracker -> employer chains; longer chains are treated as no answer.
const MAX_REDIRECT_HOPS = 5;
const NO_DATA = Object.freeze({ finalUrl: null, body: null });
export const DEFERRED = 'deferred: time budget reached';
const ZAPPLY_PATH = /^\/l\/d\/(greenhouse|ashby|lever)-(.+)-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d+)\/?$/i;

function nextHop(res, current) {
  const location = res.headers?.get?.('location');
  if (!location) return null;
  try {
    return new URL(location, current).href;
  } catch {
    return null;
  }
}

export function classifyUrl(url) {
  const host = hostOf(url);
  if (isForbiddenHost(host)) return 'forbidden';
  return AGGREGATORS.some((a) => host === a || host.endsWith(`.${a}`)) ? 'aggregator' : 'employer';
}

export function normTitle(t) {
  return t
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(NOISE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Longest common block of x and y as { best, bi, bj }, where bi and bj are the end offsets of the block.
function longestBlock(x, y) {
  let best = 0;
  let bi = 0;
  let bj = 0;
  const prev = new Array(y.length + 1).fill(0);
  for (let i = 1; i <= x.length; i++) {
    for (let j = y.length; j >= 1; j--) {
      prev[j] = x[i - 1] === y[j - 1] ? prev[j - 1] + 1 : 0;
      if (prev[j] <= best) continue;
      best = prev[j];
      bi = i;
      bj = j;
    }
  }
  return { best, bi, bj };
}

function matchedChars(x, y) {
  if (!x.length || !y.length) return 0;
  const { best, bi, bj } = longestBlock(x, y);
  if (!best) return 0;
  return best + matchedChars(x.slice(0, bi - best), y.slice(0, bj - best)) + matchedChars(x.slice(bi), y.slice(bj));
}

// Ratio of matched characters from recursive longest-common-block matching, the measure the Python original used.
export function seqRatio(a, b) {
  return a.length + b.length ? (2 * matchedChars(a, b)) / (a.length + b.length) : 1;
}

// Strict: equal after noise removal, or near-equal with identical level tokens ("Engineer II" never matches "Engineer").
export function titlesMatch(a, b) {
  const na = normTitle(a);
  const nb = normTitle(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const lv = (s) => [...new Set(s.split(' ').filter((w) => LEVEL.has(w)))].sort().join(',');
  return lv(na) === lv(nb) && seqRatio(na, nb) >= 0.93;
}

export function slugGuesses(company) {
  const base = company.toLowerCase().replace(/&/g, ' and ').replace(/\([^)]*\)/g, ' ').replace(/[.'\u2019]/g, '');
  const words = base.replace(/[^a-z0-9]+/g, ' ').split(' ').filter(Boolean);
  const stripped = base.replace(CORP, ' ').replace(/[^a-z0-9]+/g, ' ').split(' ').filter(Boolean);
  const out = [];
  for (const ws of [stripped, words]) {
    if (!ws.length) continue;
    for (const s of [ws.join(''), ws.join('-')]) if (!out.includes(s)) out.push(s);
  }
  return out.slice(0, 4);
}

const LOC_STOP = new Set(['us', 'usa', 'united', 'states', 'remote', 'and', 'or']);
const locTokens = (s) => new Set(s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter((w) => w && !LOC_STOP.has(w)));
export function locOverlap(a, b) {
  const tb = locTokens(b);
  return [...locTokens(a)].some((t) => tb.has(t));
}

// The cities a location names, for the guessed-board check: each place of a list ("New York, NY; Austin, TX") read up
// to its first comma, with work-mode, country, state-code and filler words dropped ("Hybrid - Chicago, IL" is chicago,
// "Austin TX" is austin, "Remote in USA" and "Multiple Locations" name none). A few metro names everyone abbreviates
// map to their cities, so "NYC" is new york and "Bay Area" (bay, once "area" is dropped) the bay cities. Whole city names are compared, so a shared
// state code ("Dallas, TX" and "Austin, TX") or a word inside another name ("York, PA" in "New York, NY") never fits.
// Short forms are spelled out first ("St. Louis" is saint louis, "Ft. Worth" fort worth, "Mt. Laurel" mount laurel), a
// Workday-style "US-NY-New York" is read as its city, and the five boroughs are new york (QR2-9).
const BAY_AREA = ['san francisco', 'oakland', 'san jose', 'berkeley', 'palo alto', 'mountain view', 'sunnyvale', 'menlo park', 'redwood city', 'cupertino', 'fremont', 'san mateo', 'south san francisco'];
const CITY_ALIAS = new Map([
  ['nyc', ['new york']], ['new york city', ['new york']], ['manhattan', ['new york']], ['sf', BAY_AREA], ['san fran', ['san francisco']],
  ['bay', BAY_AREA], ['sf bay', BAY_AREA], ['san francisco bay', BAY_AREA], ['silicon valley', BAY_AREA],
  ['la', ['los angeles']], ['dc', ['washington']], ['washington dc', ['washington']], ['washington d c', ['washington']], ['philly', ['philadelphia']],
  ['brooklyn', ['new york']], ['queens', ['new york']], ['bronx', ['new york']], ['the bronx', ['new york']], ['staten island', ['new york']],
]);
const SHORT_WORD = new Map([['st', 'saint'], ['ft', 'fort'], ['mt', 'mount']]);
// "US-NY-New York", "USA-TX-Fort Worth": a country code, a state code, then the city.
const CODED_PLACE = /^\s*[a-z]{2,3}-([a-z]{2})-([^-]+)$/;
const STATE_CODES = new Set('al ak az ar ca co ct de dc fl ga hi id il in ia ks ky la me md ma mi mn ms mo mt ne nv nh nj nm ny nc nd oh ok or pa ri sc sd tn tx ut vt va wa wv wi wy'.split(' '));
const PLACE_FILLER = new Set(['hq', 'headquarters', 'remote', 'hybrid', 'onsite', 'on', 'site', 'office', 'in', 'person', 'multiple', 'various', 'several', 'location', 'locations', 'area', 'greater', 'metro', 'metropolitan', 'region', 'us', 'usa', 'u', 's', 'united', 'states', 'america', 'anywhere', 'nationwide', 'flexible', 'only', 'based', 'work', 'from', 'home']);
function citiesIn(s) {
  const out = new Set();
  for (const raw of String(s ?? '').toLowerCase().replace(/\([^)]*\)/g, ' ').split(/[;|/]|\s+or\s+|\s+and\s+/)) {
    const coded = CODED_PLACE.exec(raw);
    const place = coded && STATE_CODES.has(coded[1]) ? coded[2] : raw.split(',')[0];
    // The trailing state code goes before the short forms are spelled out, so "Bozeman MT" is Montana, not mount (QR3-10).
    const words = place.replace(/[^a-z]+/g, ' ').split(' ').filter((w) => w && !PLACE_FILLER.has(w));
    if (words.length > 1 && STATE_CODES.has(words.at(-1))) words.pop();
    for (let i = 0; i < words.length; i++) words[i] = SHORT_WORD.get(words[i]) ?? words[i];
    const city = words.join(' ');
    if (!city || (words.length === 1 && STATE_CODES.has(city) && !CITY_ALIAS.has(city))) continue;
    for (const c of CITY_ALIAS.get(city) ?? [city]) out.add(c);
  }
  return out;
}

// Whether a board posting's location can be the one the row names. A posting with no location, or a row that names no
// city (empty, "United States", "Hybrid", "Multiple Locations"), proves nothing either way, except that a remote row
// needs a remote posting. A posting that names no city fits unless it is remote and the row names a city. Otherwise
// the two must share a city.
export function locationFits(loc, location) {
  if (!String(loc ?? '').trim() || !String(location ?? '').trim()) return true;
  const rowCities = citiesIn(location);
  if (!rowCities.size) return !/\bremote\b/i.test(location) || /\bremote\b/i.test(loc);
  const boardCities = citiesIn(loc);
  if (!boardCities.size) return !/\bremote\b/i.test(loc);
  return [...boardCities].some((c) => rowCities.has(c));
}

// guessed: the board was found by a slug guessed from the company name, so it may be another company of the same name
// (a one-word name like Mercury). A title match alone is then not enough: a posting whose location does not fit the
// row's is declined (FD-4), even when it is the only match.
export function pickPosting(candidates, title, location, { guessed = false } = {}) {
  let hits = candidates.filter((j) => j.url && titlesMatch(j.title, title));
  if (guessed) hits = hits.filter((j) => locationFits(j.loc, location));
  if (hits.length > 1 && location) {
    const near = hits.filter((j) => locOverlap(j.loc, location));
    hits = near.length ? near : hits;
  }
  return hits.length === 1 ? hits[0] : null;
}

// The further places a board lists beside a posting's own, as text; one that names nothing reads as "unknown".
const furtherPlaces = (list) => (Array.isArray(list) ? list : []).map((l) => {
  if (typeof l === 'string') return l;
  const address = l?.address?.postalAddress ?? {};
  return l?.location || [address.addressLocality, address.addressRegion, address.addressCountry].filter(Boolean).join(', ') || 'unknown';
});

// Counting gate: at most `limit` tasks run at once; waiting tasks start in arrival order.
export function createGate(limit) {
  let active = 0;
  const waiting = [];
  const state = { maxActive: 0 };
  const release = () => {
    active--;
    const next = waiting.shift();
    if (next) next();
  };
  const run = async (fn) => {
    if (active >= limit) await new Promise((resolve) => waiting.push(resolve));
    active++;
    state.maxActive = Math.max(state.maxActive, active);
    try {
      return await fn();
    } finally {
      release();
    }
  };
  return { run, state };
}

/**
 * fetch(url) must return a Response-like object (ctx.fetch). sleep(ms) is injectable for tests.
 * Returns resolve(row) -> { url, how, loc?, more? }, with url null when the posting was not confirmed; loc and more are
 * the posting's location and further places, when a board was read. After `deadline` (epoch ms)
 * no further request is made, so a row that is not an employer link is left unconfirmed.
 */
export function createResolver({ fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), limits = LIMITS, deadline = Infinity }) {
  const gate = createGate(limits.aggregator_in_flight);
  // Next free request time per host. A slot is reserved before waiting so concurrent requests to one host still end up
  // request_gap_ms apart; api.lever.co asks for a Crawl-delay of 1 s, which the 1200 ms gap covers.
  const nextSlot = new Map();
  // Requests given up because their turn came after the deadline; a search that lost any is deferred, not a miss.
  let cutOff = 0;

  // 404 is the normal answer to a wrong slug guess, so every failure is "no data", not an error.
  // A fetch that honours redirect: 'manual' (the personal github-feed pluginFetch, a test stub) hands each 3xx back, and
  // the hop is checked against the forbidden hosts here before it is requested. The upstream plugin host's ctx.fetch
  // follows every hop itself (refusing a hop outside the manifest's allowedHosts) and answers with the final response,
  // so the final address is that response's url; reading only the address asked for would leave a zapply link that
  // landed on boards.greenhouse.io looking like the aggregator, and path a in resolve() could never succeed (LS-2).
  async function get(url, asJson) {
    return gate.run(async () => {
      if (Date.now() > deadline) {
        cutOff++;
        return NO_DATA;
      }
      let current = url;
      for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
        if (isForbiddenHost(hostOf(current))) return NO_DATA;
        await sleep(limits.resolver_pause_ms);
        const host = hostOf(current);
        const slot = Math.max(Date.now(), nextSlot.get(host) ?? 0);
        // A request whose turn comes after the deadline is not queued: waiting for it would run the plugin past the
        // upstream host's 15 s limit, and the host then keeps none of the run's rows.
        if (slot >= deadline) {
          cutOff++;
          return NO_DATA;
        }
        nextSlot.set(host, slot + limits.request_gap_ms);
        if (slot > Date.now()) await sleep(slot - Date.now());
        let res;
        try {
          res = await fetch(current, { headers: { 'User-Agent': 'career-ops-student-pack' }, redirect: 'manual', timeoutMs: Math.max(500, deadline - Date.now()) });
        } catch {
          return NO_DATA;
        }
        if (res.status >= 300 && res.status < 400) {
          current = nextHop(res, current);
          if (!current) return NO_DATA;
          continue;
        }
        if (!res.ok) return NO_DATA;
        try {
          const finalUrl = typeof res.url === 'string' && /^https?:\/\//i.test(res.url) ? res.url : current;
          if (isForbiddenHost(hostOf(finalUrl))) return NO_DATA;
          return { finalUrl, body: asJson ? await res.json() : null };
        } catch {
          return NO_DATA;
        }
      }
      return NO_DATA;
    });
  }

  async function board(kind, slug) {
    const { body: d } = await get(BOARD_URL[kind](slug), true);
    let jobs = null;
    if (kind === 'greenhouse' && d?.jobs) jobs = d.jobs.map((j) => ({ title: j.title ?? '', url: j.absolute_url ?? '', loc: j.location?.name ?? '', id: String(j.id ?? '') }));
    else if (kind === 'lever' && Array.isArray(d)) jobs = d.map((j) => ({ title: j.text ?? '', url: j.hostedUrl ?? '', loc: j.categories?.location ?? '', more: furtherPlaces(j.categories?.allLocations), id: String(j.id ?? '') }));
    else if (kind === 'ashby' && d?.jobs) jobs = d.jobs.filter((j) => j.isListed !== false).map((j) => ({ title: j.title ?? '', url: j.jobUrl ?? '', loc: j.location ?? '', more: furtherPlaces(j.secondaryLocations), id: String(j.id ?? '') }));
    return jobs;
  }

  async function resolve({ company, title, location = '', url }) {
    const kind = classifyUrl(url);
    if (kind === 'forbidden') return { url: null, how: 'forbidden host: never fetched' };
    if (kind === 'employer') return { url, how: 'employer link' };

    // a. zapply redirects to the employer apply page; the other aggregators render client-side and are never requested
    if (hostOf(url).endsWith('zapply.jobs')) {
      const { finalUrl } = await get(url, false);
      if (finalUrl && classifyUrl(finalUrl) === 'employer' && new URL(finalUrl).pathname.replace(/\//g, '').length > 3) {
        return { url: finalUrl, how: 'redirect' };
      }
    }
    // b. a zapply path names the ATS and job id; the id must exist on that board with the same title
    const m = hostOf(url).endsWith('zapply.jobs') ? ZAPPLY_PATH.exec(new URL(url).pathname) : null;
    if (m) {
      const jobs = (await board(m[1].toLowerCase(), m[2].toLowerCase())) ?? [];
      const hit = jobs.find((j) => j.id === m[3] && j.url);
      if (hit && titlesMatch(hit.title, title)) return { url: hit.url, how: `zapply-id+${m[1].toLowerCase()}`, loc: hit.loc, more: hit.more ?? [] };
    }
    return findAtEmployer({ company, title, location });
  }

  // c. public board APIs by company-name slug, matched on a strict title
  async function findAtEmployer({ company, title, location = '' }) {
    const cutOffBefore = cutOff;
    for (const slug of slugGuesses(company)) {
      for (const k of ['greenhouse', 'lever', 'ashby']) {
        const jobs = await board(k, slug);
        if (!jobs) continue;
        const hit = pickPosting(jobs, title, location, { guessed: true });
        if (hit) return { url: hit.url, how: `board-${k}`, loc: hit.loc, more: hit.more ?? [] };
      }
    }
    // A search the deadline cut short proves nothing about the employer, so it is deferred rather than reported as a miss.
    return Date.now() > deadline || cutOff > cutOffBefore ? { url: null, how: DEFERRED } : { url: null, how: 'not found at employer' };
  }

  return { resolve, findAtEmployer, gate };
}

// Looks for one role on the employer's own public board. The inbox step passes a fetch that checks robots.txt first.
export function findAtEmployer(row, options) {
  return createResolver(options).findAtEmployer(row);
}

/**
 * Employer-ATS rows pass through, aggregator rows come back with the employer posting url, and forbidden or
 * unresolved rows are dropped and appended to <dataRoot>/student-agg-unresolved.tsv unless dryRun is set. Rows the
 * deadline cut off are dropped too but not recorded as unresolved; onDeferred(count) reports how many there were.
 */
export async function resolveAggregator(rows, { fetch, sleep, dataRoot, today, dryRun = false, deadline, onDeferred = () => {} }) {
  const resolver = createResolver({ fetch, sleep, deadline });
  const verdicts = await Promise.all(rows.map((row) => resolver.resolve(row)));
  const out = [];
  const unresolved = [];
  let deferred = 0;
  rows.forEach((row, i) => {
    const { url, how, loc, more } = verdicts[i];
    if (url) out.push({ ...row, url, ...(loc === undefined ? {} : { loc, more }) });
    else if (how === DEFERRED) deferred++;
    else unresolved.push({ date: today, company: row.company, title: row.title, source: row.source || how });
  });
  if (!dryRun && dataRoot) await appendStats(join(dataRoot, 'student-agg-unresolved.tsv'), UNRESOLVED_HEADER, unresolved);
  if (deferred) onDeferred(deferred);
  return out;
}
