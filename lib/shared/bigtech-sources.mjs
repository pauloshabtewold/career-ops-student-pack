// Shared module. Source of truth: career-ops-student-pack lib/shared/bigtech-sources.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// Fetchers and parsers for big-tech careers sites no upstream scan.mjs provider reads. Both repos read the same three
// sources, so a markup change is fixed once. fetch and sleep are injected and no file is read; each host keeps its own
// filters (personal: portals.yml title_filter; pack: the preset title_rules and early_career) and staging.
// Sources (public, unauthenticated, one GET or POST per page, 1.2 s apart):
//   apple   https://jobs.apple.com/en-us/search: server-rendered results page; the JSON the page embeds
//           (window.__staticRouterHydrationData) is parsed. No robots.txt rules exist for the host.
//   amd     https://careers.amd.com/api/jobs: iCIMS Jibe JSON on a branded domain; robots.txt crawl-delay 5 s honoured.
//   tiktok  https://api.lifeattiktok.com/api/v1/public/supplier/search/job/posts: the JSON call lifeattiktok.com
//           itself makes. The api.lifeattiktok.com robots.txt has not been read (lifeattiktok.com/robots.txt covers the
//           site host, not the API host), so the pack ships TikTok off and checks that robots.txt before any opt-in.
// The apple and amd readings above were recorded by hand; a host still checks each source's ROBOTS_PROBES URL at run
// time with USER_AGENT, so a robots.txt changed since then stops that source.
// A parser that finds no data throws an Error whose message starts with its source name and a colon, so a host can
// print one FAILED line per source and still run the others.

export const SOURCES = Object.freeze(['apple', 'tiktok', 'amd']);
export const DELAY_MS = 1200;
export const AMD_DELAY_MS = 5200;
// Every request sends this User-agent, and a host's robots.txt check must use the same one, so it is exported.
export const USER_AGENT = 'career-ops-bigtech-feed';
// The URL each source's robots.txt check reads: the endpoint its fetcher calls first.
export const ROBOTS_PROBES = Object.freeze({
  apple: 'https://jobs.apple.com/en-us/search',
  tiktok: 'https://api.lifeattiktok.com/api/v1/public/supplier/search/job/posts',
  amd: 'https://careers.amd.com/api/jobs',
});
const TERM = /\b(summer|fall|autumn|winter|spring)\s*'?(20\d\d|\d\d)\b/gi;
const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Early-career title wording: the personal feed's filter, and the pack's when no preset gives an early_career pattern.
export const EARLY_TITLE = /\b(intern(ship)?s?|co-?op|new ?grad(uate)?s?|university|early[- ]career|entry[- ]level|campus|graduate|student)\b/i;

// Stale: every term the title names is outside the cycle, or a "<year> start" names a year that is no target year.
export function staleTitle(title, cycle) {
  const wanted = new Set((cycle.terms ?? []).map((t) => `${String(t.name).toLowerCase().replace('autumn', 'fall')} ${t.year}`));
  const years = new Set([...(cycle.terms ?? []).map((t) => Number(t.year)), ...(cycle.newgrad_years ?? []).map(Number)]);
  const named = [...String(title).matchAll(TERM)].map((m) => `${m[1].toLowerCase().replace('autumn', 'fall')} ${m[2].length === 2 ? `20${m[2]}` : m[2]}`);
  if (named.length && !named.some((t) => wanted.has(t))) return true;
  return [...String(title).matchAll(/\b(20\d\d)\s*start\b/gi)].some((m) => !years.has(Number(m[1])));
}

// fetch with three tries; 429 and 5xx back off. Redirects are refused so a moved endpoint fails loudly. minWaitMs is
// the shortest wait before a retry: a site with a robots.txt crawl-delay (AMD) gets it on retries too.
export function makeHttp(fetchFn = fetch, sleep = realSleep) {
  return async (url, init = {}, { tries = 3, minWaitMs = 0 } = {}) => {
    let last;
    for (let i = 0; i < tries; i++) {
      try {
        const r = await fetchFn(url, { ...init, headers: { 'user-agent': USER_AGENT, ...(init.headers ?? {}) }, redirect: 'error', signal: AbortSignal.timeout(30000) });
        if (r.ok) return r;
        last = new Error(`HTTP ${r.status} ${url}`);
        if (r.status === 429 || r.status >= 500) {
          await sleep(Math.max(minWaitMs, 3000 * (i + 1)));
          continue;
        }
        throw last;
      } catch (e) {
        last = e;
        if (/^HTTP 4/.test(e.message) && !/^HTTP 429/.test(e.message)) break;
        await sleep(Math.max(minWaitMs, 1500 * (i + 1)));
      }
    }
    throw last;
  };
}

// ---- Apple: the Students: Internships team filter narrows results; a plain search keyword barely does. Apple has no
// new-grad team (the Students team has only the Internships sub-team), so new-grad roles are read through a quoted
// phrase search, which matches few rows; the host's title rules still decide which of them are kept.
const APPLE_TEAMS = ['internships-STDNT-INTRN'];
const APPLE_SEARCHES = ['"early career"', '"new grad"'];
const APPLE_PAGES = 6;

// Every first-page search URL the Apple fetcher reads, in order: one per team, then one per phrase search.
export function appleSearchUrls(page = 1) {
  const base = 'https://jobs.apple.com/en-us/search?';
  return [
    ...APPLE_TEAMS.map((team) => `${base}team=${encodeURIComponent(team)}&sort=newest&location=united-states-USA&page=${page}`),
    ...APPLE_SEARCHES.map((q) => `${base}search=${encodeURIComponent(q)}&sort=newest&location=united-states-USA&page=${page}`),
  ];
}

export function parseAppleHydration(html) {
  const m = String(html).match(/__staticRouterHydrationData\s*=\s*JSON\.parse\(("(?:[^"\\]|\\.)*")\)/);
  if (!m) throw new Error('apple: hydration data not found (markup changed)');
  const parse = (s) => JSON.parse(JSON.parse(s));
  try {
    return parse(m[1]);
  } catch {
    // JS-only escapes: normalise and retry.
    return parse(m[1].replace(/\\x([0-9a-fA-F]{2})/g, (_, h) => `\\u00${h}`).replace(/\\'/g, "'"));
  }
}

export function appleJobs(results, byPos = new Map()) {
  if (!Array.isArray(results)) throw new Error('apple: search results not found (markup changed)');
  for (const r of results) {
    const id = String(r.positionId ?? '');
    if (!id) continue;
    const cur = byPos.get(id) ?? { id, title: r.postingTitle, slug: r.transformedPostingTitle || 'job', locs: new Set(), countries: new Set() };
    for (const l of r.locations ?? []) {
      const name = [l.name, l.countryName].filter(Boolean).join(', ');
      if (name) cur.locs.add(name);
      cur.countries.add(l.countryName ?? '');
    }
    byPos.set(id, cur);
  }
  return byPos;
}

async function fetchApple(http, sleep = realSleep) {
  const byPos = new Map();
  const searches = appleSearchUrls(1).length;
  for (let i = 0; i < searches; i++) {
    if (i > 0) await sleep(DELAY_MS);
    for (let page = 1; page <= APPLE_PAGES; page++) {
      const html = await (await http(appleSearchUrls(page)[i])).text();
      const results = parseAppleHydration(html)?.loaderData?.search?.searchResults;
      appleJobs(results, byPos);
      if (results.length < 20) break;
      await sleep(DELAY_MS);
    }
  }
  return [...byPos.values()].map((p) => ({ company: 'Apple', title: p.title, url: `https://jobs.apple.com/en-us/details/${encodeURIComponent(p.id)}/${encodeURIComponent(p.slug)}`, location: [...p.locs].join(' · '), us: [...p.countries].some((c) => /united states/i.test(c)), early: false }));
}

// ---- TikTok
const TIKTOK_QUERIES = ['intern', 'new grad', 'graduate', 'early career', 'university'];
const TIKTOK_PAGE = 100;
const TIKTOK_MAX_PAGES = 5;

export function tiktokJobs(json, byId = new Map()) {
  const list = json?.data?.job_post_list;
  if (!Array.isArray(list)) throw new Error('tiktok: job_post_list missing from the response (API changed)');
  for (const j of list) {
    if (!j?.id || byId.has(j.id)) continue;
    const city = j.city_info;
    const state = city?.parent;
    const country = state?.parent?.en_name ?? state?.en_name ?? '';
    byId.set(j.id, {
      company: 'TikTok',
      title: j.title,
      url: `https://lifeattiktok.com/search/${encodeURIComponent(j.id)}`,
      location: [city?.en_name, state?.en_name, country].filter(Boolean).join(', '),
      us: /united states/i.test(country),
      early: /intern|graduate|campus|new grad|university/i.test(`${j.recruit_type?.en_name ?? ''} ${j.job_subject?.en_name ?? ''}`),
    });
  }
  return byId;
}

async function fetchTikTok(http, sleep = realSleep) {
  const byId = new Map();
  for (const keyword of TIKTOK_QUERIES) {
    for (let page = 0; page < TIKTOK_MAX_PAGES; page++) {
      const body = JSON.stringify({ keyword, limit: TIKTOK_PAGE, offset: page * TIKTOK_PAGE, location_code_list: [], job_category_id_list: [], subject_id_list: [], recruitment_id_list: [], portal_type: 4, job_function_id_list: [], storefront_id_list: [], portal_entrance: 1 });
      const json = await (await http('https://api.lifeattiktok.com/api/v1/public/supplier/search/job/posts', { method: 'POST', headers: { 'content-type': 'application/json', 'website-path': 'tiktok' }, body })).json();
      tiktokJobs(json, byId);
      if (json.data.job_post_list.length < TIKTOK_PAGE) break;
      await sleep(DELAY_MS);
    }
    await sleep(DELAY_MS);
  }
  return [...byId.values()];
}

// ---- AMD: careers.amd.com is an iCIMS Jibe site on a branded domain (upstream providers/jibeapply.mjs accepts only
// *.jibeapply.com). Its /api/jobs JSON is public; robots.txt asks for crawl-delay: 5, honoured with AMD_DELAY_MS.
const AMD_QUERIES = ['intern', 'new grad', 'graduate', 'university'];

export function amdJobs(json, byId = new Map()) {
  if (!Array.isArray(json?.jobs)) throw new Error('amd: jobs missing from the response (API changed)');
  for (const w of json.jobs) {
    const j = w?.data;
    if (!j?.slug || byId.has(j.slug)) continue;
    byId.set(j.slug, {
      company: 'AMD',
      title: j.title,
      url: `https://careers.amd.com/careers-home/jobs/${encodeURIComponent(j.slug)}`,
      location: j.full_location || [j.city, j.state, j.country].filter(Boolean).join(', '),
      us: String(j.country_code ?? '').toUpperCase() === 'US' || /united states/i.test(j.country ?? ''),
      early: /student|intern|graduate|campus/i.test(`${j.category ?? ''} ${j.categories ?? ''}`),
    });
  }
  return byId;
}

async function fetchAMD(http, sleep = realSleep) {
  const byId = new Map();
  for (const keywords of AMD_QUERIES) {
    for (let page = 1; page <= 3; page++) {
      const json = await (await http(`https://careers.amd.com/api/jobs?limit=100&page=${page}&keywords=${encodeURIComponent(keywords)}`, {}, { minWaitMs: AMD_DELAY_MS })).json();
      amdJobs(json, byId);
      if (json.jobs.length < 100) break;
      await sleep(AMD_DELAY_MS);
    }
    await sleep(AMD_DELAY_MS);
  }
  return [...byId.values()];
}

export const FETCHERS = Object.freeze({ apple: fetchApple, tiktok: fetchTikTok, amd: fetchAMD });
