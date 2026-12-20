// Public job-board readers for Greenhouse, Lever, Ashby, Workday, SmartRecruiters, Workable and Recruitee: each employer
// publishes its open postings as JSON, so an hourly scan reads them with plain HTTP and no model. Requests go through
// lib/robots.mjs politeFetch (robots.txt, the pack's request gap). Shapes follow plugins/github-lists/_resolve.mjs
// board() for the first three and the request shapes of upstream's workday, smartrecruiters, workable and recruitee
// providers for the rest; upstream providers are not imported, because their plain fetch would skip robots.txt and the
// request gap.

import { usOnlyLocation } from './jd-rules.mjs';

// Lever postings per page and the most pages one read takes (2,000 postings); a board past that is read in part.
export const LEVER_PAGE = 100;
export const LEVER_MAX_PAGES = 20;
export const BOARD_API = Object.freeze({
  greenhouse: (slug) => `https://boards-api.greenhouse.io/v1/boards/${slug}/jobs`,
  // Paged: a big board's one-shot answer (full descriptions) runs past the 5 MB body cap.
  lever: (slug, page = 0) => `https://api.lever.co/v0/postings/${slug}?mode=json&limit=${LEVER_PAGE}&skip=${page * LEVER_PAGE}`,
  ashby: (slug) => `https://api.ashbyhq.com/posting-api/job-board/${slug}`,
  // Workday's slug is "<tenant host>/<site>"; the CXS list endpoint is POSTed one page at a time.
  workday: (slug) => {
    const [host, site] = slug.split('/');
    return `https://${host}/wday/cxs/${host.split('.')[0]}/${site}/jobs`;
  },
  smartrecruiters: (slug, page = 0) => `https://api.smartrecruiters.com/v1/companies/${slug}/postings?limit=${PAGE_SIZE.smartrecruiters}&offset=${page * PAGE_SIZE.smartrecruiters}&status=PUBLIC`,
  workable: (slug) => `https://apply.workable.com/api/v1/widget/accounts/${slug}`,
  recruitee: (slug) => `https://${slug}.recruitee.com/api/offers/`,
});

// Boards that answer one page at a time. A Workday board costs one POST per page, so the hourly scan caps how many it
// reads per run (scripts/fresh-scan.mjs) and how many pages it reads per board.
export const MULTI_PAGE_KINDS = Object.freeze(['workday', 'smartrecruiters']);
export const MAX_PAGES = Object.freeze({ workday: 2, smartrecruiters: 2 });
const PAGE_SIZE = Object.freeze({ workday: 20, smartrecruiters: 100 });

const SLUG = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const WORKDAY_LOCALE = /^[a-z]{2}-[A-Z]{2}$/;
const BOARD_HOST = [
  ['greenhouse', /^(?:job-boards|boards)\.greenhouse\.io$/, (p) => p[0]],
  ['lever', /^jobs\.(?:eu\.)?lever\.co$/, (p) => p[0]],
  ['ashby', /^jobs\.ashbyhq\.com$/, (p) => p[0]],
  ['workday', /^[\w-]+\.wd[\w-]*\.myworkdayjobs\.com$/, (p, host) => {
    const site = WORKDAY_LOCALE.test(p[0] ?? '') ? p[1] : p[0];
    return site && site !== 'wday' && SLUG.test(site) ? `${host}/${site}` : null;
  }],
  ['smartrecruiters', /^(?:careers|jobs)\.smartrecruiters\.com$/, (p) => (SLUG.test(p[0] ?? '') ? p[0] : null)],
  ['workable', /^apply\.workable\.com$/, (p) => (SLUG.test(p[0] ?? '') && !['api', 'j'].includes(p[0]) ? p[0] : null)],
  ['recruitee', /^[a-z0-9][a-z0-9-]*\.recruitee\.com$/, (_p, host) => (host.startsWith('www.') ? null : host.split('.')[0])],
];

export const BOARD_KINDS = Object.freeze(BOARD_HOST.map(([kind]) => kind));

// { kind, slug } for a careers URL on one of the supported hosts, else null.
export function boardOf(careersUrl) {
  let u;
  try {
    u = new URL(careersUrl);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  const parts = u.pathname.split('/').filter(Boolean);
  for (const [kind, re, slugOf] of BOARD_HOST) {
    if (!re.test(host)) continue;
    const slug = slugOf(parts, host);
    if (slug) return { kind, slug };
  }
  return null;
}

const DAY_MS = 86400000;

const iso = (v) => {
  const ms = typeof v === 'number' ? v : Date.parse(v ?? '');
  return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : '';
};

// Workday lists give only "Posted Today", "Posted Yesterday" or "Posted N Days Ago". "Posted 30+ Days Ago" proves the
// posting is at least 30 days old, so it dates as 30 days back: an age limit of 30 days or less then drops it.
export function workdayPosted(label, today) {
  const base = Date.parse(`${today}T12:00:00Z`);
  if (!label || !Number.isFinite(base)) return '';
  if (/posted\s+today/i.test(label)) return iso(base);
  if (/posted\s+yesterday/i.test(label)) return iso(base - DAY_MS);
  const m = /posted\s+(\d+)(\+?)\s*days?/i.exec(label);
  return m ? iso(base - Number(m[1]) * DAY_MS) : '';
}

// Workday location shaping, as upstream providers/workday.mjs does it, so the hourly rows reach upstream's location
// filter in the same shape the daily scan's rows do: a "Fully Remote" posting keeps " · Remote" on its place, and an
// empty place falls back to the /job/<place>/ path segment. A "53 Locations" count is not a place: the row takes the
// path place when the URL names one and is marked check=location (the places need one detail GET each, so triage
// confirms them), the personal rule.
const MULTI_LOCATION_PLACEHOLDER = /^\s*\d+\s+locations?\s*$/i;
export const isLocationPlaceholder = (text) => MULTI_LOCATION_PLACEHOLDER.test(String(text ?? '').replace(/\s*·\s*remote\s*$/i, ''));
export const workdayPathPlace = (externalPath) => {
  const m = /\/job\/([^/]+)\//.exec(String(externalPath ?? ''));
  if (!m) return '';
  try {
    return decodeURIComponent(m[1]).replace(/-/g, ' ');
  } catch {
    return m[1].replace(/-/g, ' ');
  }
};
const withFullyRemote = (text, remoteType) => {
  const fully = typeof remoteType === 'string' && remoteType.trim().toLowerCase() === 'fully remote';
  if (!fully || /remote/i.test(text)) return text;
  return text ? `${text} · Remote` : 'Remote';
};
// True when a Workday row's location cell is only the city its link names (workdayPathPlace), as both scans write it when
// the board gives no location text.
export const isLinkPlace = ({ url, location } = {}) => {
  const bare = (text) => String(text ?? '').replace(/\s*\u00b7\s*remote\s*$/i, '').replace(/\s+/g, ' ').trim().toLowerCase();
  return /^https?:\/\/[^/]+\.myworkday(?:jobs|site)\.com\//i.test(url ?? '') && bare(location) !== '' && bare(location) === bare(workdayPathPlace(url));
};
/**
 * answerLocation(row or plan) -> the location a question about the posting's country is answered from: the cell when it
 * holds the whole of it, else ''. A row marked check=location or places=partial (scripts/rank-queue.mjs), or a Workday
 * row with the city of its link, names one place of a list it does not give. Every reader of a plan's location for an
 * answer goes through here; the location itself stays on an Easy Apply plan for the location rule.
 */
export const answerLocation = (row) => (row?.check === 'location' || row?.places === 'partial' || isLinkPlace(row ?? {}) ? '' : row?.location ?? '');
/**
 * hidesPlaces(posting, cell) -> true when a row whose location cell is `cell` must be marked places=partial because the
 * same posting, read somewhere else, is in more places than the cell says. posting is a board job or a pipeline row
 * (places and check as fields or notes). A posting that names no place says nothing.
 */
export function hidesPlaces(posting, cell) {
  const noted = (key) => posting[key] ?? posting.notes?.get(key);
  const where = String(posting.location ?? '').trim();
  if (noted('places') === 'partial' || noted('check') === 'location' || isLinkPlace(posting)) return true;
  return !/^(?:unknown|-*)$/i.test(where) && usOnlyLocation(cell) && !usOnlyLocation(where);
}
/**
 * lookupMark(hit, cell) -> { places: 'partial' } when the posting an employer lookup found hides places from the row's
 * cell, or names no place at all, else {}. hit = { url, loc, more (the board's further places), places, check }; one with
 * no loc was not read from a board, so nothing is known.
 */
export function lookupMark({ url, loc, more = [], places, check }, cell) {
  if (loc === undefined) return {};
  const location = [loc, ...more].filter(Boolean).join(' \u00b7 ');
  return !location || hidesPlaces({ url, location, places, check }, cell) ? { places: 'partial' } : {};
}
export function workdayLocation(j) {
  const pathPlace = workdayPathPlace(j?.externalPath);
  const text = j?.locationsText || pathPlace;
  if (MULTI_LOCATION_PLACEHOLDER.test(text)) return withFullyRemote(pathPlace, j?.remoteType);
  return withFullyRemote(text, j?.remoteType);
}

// The closing day a board row names, when its API sets one (Recruitee close_at, a deadline field on the others), the
// personal DEADLINE_KEYS list; '' when it names none, so no closes= note is written for it.
const DEADLINE_KEYS = ['close_at', 'closes_at', 'closing_date', 'application_deadline', 'applicationDeadline', 'deadline', 'expirationDate', 'endDate'];
export const deadlineOf = (j) => DEADLINE_KEYS.map((k) => iso(j?.[k])).find(Boolean) ?? '';
const withCloses = (row, closes) => (closes ? { ...row, closes } : row);
// A board flag that says the posting is remote is added to its place, so a Remote allow entry matches.
const remoteTagged = (where, remote) => [where, remote ? 'Remote' : ''].filter(Boolean).join(', ');

const place = (...parts) => parts.filter((p) => typeof p === 'string' && p.trim()).join(', ');

// One place of a board's location list as text: a plain string, or its name, city and country in the field names the
// boards use. An entry that names nothing reads as "unknown", so it still counts as a place.
const placeText = (l) => {
  if (typeof l === 'string') return l;
  const address = l?.address?.postalAddress ?? {};
  const name = l?.name || l?.location || place(l?.city ?? address.addressLocality, l?.region ?? l?.state ?? address.addressRegion);
  return place(name, l?.country ?? address.addressCountry) || 'unknown';
};

/**
 * withMorePlaces(row, list) -> the row, marked places 'partial' when the board lists a further place and the row's
 * location and the list together do not name US places alone. The location stays the board's own first place, which the
 * location filter, triage and the duplicate rules read; the mark only tells rank-queue and fill-plan that the cell is not
 * the whole list, so a question about the job's country is asked.
 */
const withMorePlaces = (row, list) => {
  const further = (Array.isArray(list) ? list : []).map(placeText).filter((p) => p.trim() && p.trim() !== row.location.trim());
  return further.length && !usOnlyLocation([row.location, ...further].join(' \u00b7 ')) ? { ...row, places: 'partial' } : row;
};

// Normalizes a board API body of the given kind into rows with company, title, location, url and posted (and closes
// when the board names a closing day). opts: { slug (Workday builds posting URLs from it), today (Workday's relative
// dates count back from it) }. Returns null for an unexpected shape.
export function parseBoard(kind, body, company, { slug = '', today = '' } = {}) {
  if (kind === 'greenhouse' && Array.isArray(body?.jobs)) {
    return body.jobs.map((j) => ({ company, title: j.title ?? '', location: j.location?.name ?? '', url: j.absolute_url ?? '', posted: iso(j.first_published ?? j.updated_at) }));
  }
  if (kind === 'lever' && Array.isArray(body)) {
    return body.map((j) => withMorePlaces({ company, title: j.text ?? '', location: j.categories?.location ?? '', url: j.hostedUrl ?? '', posted: iso(j.createdAt) }, j.categories?.allLocations));
  }
  if (kind === 'ashby' && Array.isArray(body?.jobs)) {
    return body.jobs.filter((j) => j.isListed !== false).map((j) => withMorePlaces({ company, title: j.title ?? '', location: j.location ?? '', url: j.jobUrl ?? '', posted: iso(j.publishedAt) }, j.secondaryLocations));
  }
  if (kind === 'workday' && Array.isArray(body?.jobPostings)) {
    const [host, site] = slug.split('/');
    return body.jobPostings.map((j) => {
      const row = { company, title: j.title ?? '', location: workdayLocation(j), url: j.externalPath ? `https://${host}/${site}${j.externalPath}` : '', posted: workdayPosted(j.postedOn, today) };
      // A city read from the link alone may be one of several, like the count's.
      const fromLink = !j.locationsText && row.location ? { places: 'partial' } : {};
      return withCloses(isLocationPlaceholder(j.locationsText) ? { ...row, check: 'location' } : { ...row, ...fromLink }, deadlineOf(j));
    });
  }
  if (kind === 'smartrecruiters' && Array.isArray(body?.content)) {
    return body.content.map((j) => {
      const loc = j.location ?? {};
      const row = { company, title: j.name ?? '', location: remoteTagged(loc.fullLocation || place(loc.city, loc.region, loc.country), loc.remote && !/remote/i.test(loc.fullLocation ?? '')), url: j.id ? `https://jobs.smartrecruiters.com/${slug}/${j.id}` : '', posted: iso(j.releasedDate) };
      return withCloses(row, deadlineOf(j));
    });
  }
  if (kind === 'workable' && Array.isArray(body?.jobs)) {
    // A posting in several places comes as one entry per place under one link, and only the first is queued.
    const urlOf = (j) => j.shortlink || j.url || '';
    const byUrl = Map.groupBy(body.jobs, urlOf);
    return body.jobs.map((j) => {
      const row = { company, title: j.title ?? '', location: remoteTagged(place(j.city, j.state, j.country), j.telecommuting), url: urlOf(j), posted: iso(j.published_on ?? j.created_at) };
      const entries = row.url ? byUrl.get(row.url) : [j];
      return withCloses(withMorePlaces(row, entries.flatMap((e) => [...(e === j ? [] : [{ city: e.city, state: e.state, country: e.country }]), ...(Array.isArray(e.locations) ? e.locations : [])])), deadlineOf(j));
    });
  }
  if (kind === 'recruitee' && Array.isArray(body?.offers)) {
    return body.offers.map((j) => {
      const row = { company, title: j.title ?? '', location: j.location || remoteTagged(place(j.city, j.country), j.remote), url: j.careers_url || j.url || '', posted: iso(j.published_at ?? j.created_at) };
      return withCloses(withMorePlaces(row, j.locations), deadlineOf(j));
    });
  }
  return null;
}

// The Workday search text. A big employer's board lists thousands of postings newest first, and 2 pages of 20 with an
// empty search held almost no internships; Workday's search reads OR between terms.
export const EARLY_CAREER_SEARCH = 'intern OR internship OR new grad OR university OR entry level';

// One page request: the URL and, for Workday, the POST that asks for that page with searchText.
function pageRequest(kind, slug, page, searchText = '') {
  const url = BOARD_API[kind](slug, page);
  if (kind !== 'workday') return { url };
  const body = JSON.stringify({ limit: PAGE_SIZE.workday, offset: page * PAGE_SIZE.workday, searchText, appliedFacets: {} });
  return { url, init: { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body } };
}

// Whether another page exists after `page`, from the board's total and the page just read.
function morePages(kind, body, page, rows) {
  if (kind === 'lever') return rows >= LEVER_PAGE && page + 1 < LEVER_MAX_PAGES;
  if (!MULTI_PAGE_KINDS.includes(kind) || page + 1 >= MAX_PAGES[kind] || rows < PAGE_SIZE[kind]) return false;
  const total = Number(kind === 'workday' ? body?.total : body?.totalFound);
  return !Number.isFinite(total) || (page + 1) * PAGE_SIZE[kind] < total;
}

// The body cap of one board answer: a board API answer over it is refused, so an oversize answer never sits whole in
// memory (the personal cap).
export const MAX_BODY_BYTES = 5 * 1024 * 1024;

// The parsed JSON of one board answer, read chunk by chunk and stopped at maxBytes. A Response-like object with no body
// stream (a test double) is read through text(), or json() when it has no text().
async function cappedJson(res, label, maxBytes) {
  const tooBig = () => new Error(`${label}: body over the ${Math.round(maxBytes / 1024 / 1024)} MB cap; not read`);
  if (Number(res.headers?.get?.('content-length')) > maxBytes) {
    await res.body?.cancel?.().catch(() => {});
    throw tooBig();
  }
  if (res.body?.getReader) {
    const reader = res.body.getReader();
    const chunks = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => {});
        throw tooBig();
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8'));
  }
  if (typeof res.text === 'function') {
    const text = await res.text();
    if (Buffer.byteLength(text) > maxBytes) throw tooBig();
    return JSON.parse(text);
  }
  return res.json();
}

// Reads one board (every page up to MAX_PAGES); throws with the board named so the caller can list the failure and go
// on. Redirects are not followed (board APIs answer directly, so a redirect is a moved or retired board) and an answer
// over maxBytes is refused. opts.today dates Workday's relative posted labels. A Workday board is searched with
// EARLY_CAREER_SEARCH first; when that finds nothing, one page with an empty search is read, so an employer whose
// early-career titles use other words is still seen.
export async function readBoard(board, fetchFn, opts = {}) {
  if (board.kind !== 'workday') return readPages(board, fetchFn, opts, '', Infinity);
  const early = await readPages(board, fetchFn, opts, EARLY_CAREER_SEARCH, Infinity);
  return early.length ? early : readPages(board, fetchFn, opts, '', 1);
}

async function readPages({ kind, slug, company }, fetchFn, { today = '', maxBytes = MAX_BODY_BYTES } = {}, searchText, maxPages) {
  const jobs = [];
  const label = `${kind} board ${slug}`;
  for (let page = 0; page < maxPages; page++) {
    const { url, init } = pageRequest(kind, slug, page, searchText);
    const res = await fetchFn(url, { ...(init ?? {}), redirect: 'manual' });
    if ((res.status >= 300 && res.status < 400) || res.type === 'opaqueredirect') throw new Error(`${label} answered a redirect (${res.status}); not followed`);
    if (!res.ok) throw new Error(`${label} answered ${res.status}`);
    const body = await cappedJson(res, label, maxBytes);
    const rows = parseBoard(kind, body, company, { slug, today });
    if (!rows) throw new Error(`${kind} board ${slug} returned an unexpected shape`);
    jobs.push(...rows);
    if (!morePages(kind, body, page, rows.length)) break;
  }
  return jobs.filter((j) => j.title && j.url);
}
