// Public job-board readers for Greenhouse, Lever, Ashby, Workday, SmartRecruiters, Workable and Recruitee: each employer
// publishes its open postings as JSON, so an hourly scan reads them with plain HTTP and no model. Requests go through
// lib/robots.mjs politeFetch (robots.txt, the pack's request gap). Shapes follow plugins/github-lists/_resolve.mjs
// board() for the first three and the request shapes of upstream's workday, smartrecruiters, workable and recruitee
// providers for the rest; upstream providers are not imported, because their plain fetch would skip robots.txt and the
// request gap.

export const BOARD_API = Object.freeze({
  greenhouse: (slug) => `https://boards-api.greenhouse.io/v1/boards/${slug}/jobs`,
  lever: (slug) => `https://api.lever.co/v0/postings/${slug}?mode=json`,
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
// filter in the same shape the daily scan's rows do: a "Fully Remote" posting keeps " · Remote" on its place, a "53
// Locations" count is not a place (the URL's location hint decides instead), and an empty place falls back to the
// /job/<place>/ path segment.
const MULTI_LOCATION_PLACEHOLDER = /^\s*\d+\s+locations?\s*$/i;
const workdayPathPlace = (externalPath) => {
  const m = /\/job\/([^/]+)\//.exec(String(externalPath ?? ''));
  if (!m) return '';
  try {
    return decodeURIComponent(m[1]).replace(/-/g, ' ');
  } catch {
    return m[1].replace(/-/g, ' ');
  }
};
export function workdayLocation(j) {
  const fully = typeof j?.remoteType === 'string' && j.remoteType.trim().toLowerCase() === 'fully remote';
  const text = j?.locationsText || workdayPathPlace(j?.externalPath);
  if (MULTI_LOCATION_PLACEHOLDER.test(text)) return fully ? 'Remote' : '';
  if (!fully || /remote/i.test(text)) return text;
  return text ? `${text} · Remote` : 'Remote';
}

// The closing day a board row carries in one of the named fields, or '' when it carries none.
const closesOf = (j, fields) => fields.map((f) => iso(j?.[f])).find(Boolean) ?? '';
const withCloses = (row, closes) => (closes ? { ...row, closes } : row);

const place = (...parts) => parts.filter((p) => typeof p === 'string' && p.trim()).join(', ');

// Normalizes a board API body of the given kind into rows with company, title, location, url and posted (and closes
// when the board names a closing day). opts: { slug (Workday builds posting URLs from it), today (Workday's relative
// dates count back from it) }. Returns null for an unexpected shape.
export function parseBoard(kind, body, company, { slug = '', today = '' } = {}) {
  if (kind === 'greenhouse' && Array.isArray(body?.jobs)) {
    return body.jobs.map((j) => ({ company, title: j.title ?? '', location: j.location?.name ?? '', url: j.absolute_url ?? '', posted: iso(j.first_published ?? j.updated_at) }));
  }
  if (kind === 'lever' && Array.isArray(body)) {
    return body.map((j) => ({ company, title: j.text ?? '', location: j.categories?.location ?? '', url: j.hostedUrl ?? '', posted: iso(j.createdAt) }));
  }
  if (kind === 'ashby' && Array.isArray(body?.jobs)) {
    return body.jobs.filter((j) => j.isListed !== false).map((j) => ({ company, title: j.title ?? '', location: j.location ?? '', url: j.jobUrl ?? '', posted: iso(j.publishedAt) }));
  }
  if (kind === 'workday' && Array.isArray(body?.jobPostings)) {
    const [host, site] = slug.split('/');
    return body.jobPostings.map((j) => ({ company, title: j.title ?? '', location: workdayLocation(j), url: j.externalPath ? `https://${host}/${site}${j.externalPath}` : '', posted: workdayPosted(j.postedOn, today) }));
  }
  if (kind === 'smartrecruiters' && Array.isArray(body?.content)) {
    return body.content.map((j) => {
      const loc = j.location ?? {};
      const row = { company, title: j.name ?? '', location: loc.fullLocation || place(loc.city, loc.region, loc.country), url: j.id ? `https://jobs.smartrecruiters.com/${slug}/${j.id}` : '', posted: iso(j.releasedDate) };
      return withCloses(row, closesOf(j, ['applicationDeadline', 'expirationDate']));
    });
  }
  if (kind === 'workable' && Array.isArray(body?.jobs)) {
    return body.jobs.map((j) => ({ company, title: j.title ?? '', location: place(j.city, j.state, j.country), url: j.shortlink || j.url || '', posted: iso(j.published_on ?? j.created_at) }));
  }
  if (kind === 'recruitee' && Array.isArray(body?.offers)) {
    return body.offers.map((j) => {
      const row = { company, title: j.title ?? '', location: j.location || place(j.city, j.country), url: j.careers_url || j.url || '', posted: iso(j.published_at) };
      return withCloses(row, closesOf(j, ['close_at', 'deadline']));
    });
  }
  return null;
}

// One page request: the URL and, for Workday, the POST that asks for that page.
function pageRequest(kind, slug, page) {
  const url = BOARD_API[kind](slug, page);
  if (kind !== 'workday') return { url };
  const body = JSON.stringify({ limit: PAGE_SIZE.workday, offset: page * PAGE_SIZE.workday, searchText: '', appliedFacets: {} });
  return { url, init: { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body } };
}

// Whether another page exists after `page`, from the board's total and the page just read.
function morePages(kind, body, page, rows) {
  if (!MULTI_PAGE_KINDS.includes(kind) || page + 1 >= MAX_PAGES[kind] || rows < PAGE_SIZE[kind]) return false;
  const total = Number(kind === 'workday' ? body?.total : body?.totalFound);
  return !Number.isFinite(total) || (page + 1) * PAGE_SIZE[kind] < total;
}

// Reads one board (every page up to MAX_PAGES); throws with the board named so the caller can list the failure and go
// on. opts.today dates Workday's relative posted labels.
export async function readBoard({ kind, slug, company }, fetchFn, { today = '' } = {}) {
  const jobs = [];
  for (let page = 0; ; page++) {
    const { url, init } = pageRequest(kind, slug, page);
    const res = await (init ? fetchFn(url, init) : fetchFn(url));
    if (!res.ok) throw new Error(`${kind} board ${slug} answered ${res.status}`);
    const body = await res.json();
    const rows = parseBoard(kind, body, company, { slug, today });
    if (!rows) throw new Error(`${kind} board ${slug} returned an unexpected shape`);
    jobs.push(...rows);
    if (!morePages(kind, body, page, rows.length)) break;
  }
  return jobs.filter((j) => j.title && j.url);
}
