// Shared module. Source of truth: career-ops-student-pack lib/shared/search-rotation.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// Rotation over the LinkedIn saved searches the hourly fresh scan reads. The scan still reads one page per hour in total
// (each repo's budget.mjs allows one linkedin.fresh_search per clock hour); rotation only decides which search that one
// page comes from, so three to five searches share the hour instead of one search taking every read. It takes settings
// and the saved state as inputs and reads no file.

export const MAX_SEARCHES = 5;
// LinkedIn's experience-level filter: 1 is internship, 2 is entry level.
const LEVELS = new Set([1, 2]);

const enc = encodeURIComponent;
const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

// One past-hour search URL. skipRedirect=true: since 2026-11 LinkedIn redirects /jobs/search/ to the AI
// /jobs/search-results/ page, which drops the past-hour and location filters and renders cards with no /jobs/view
// anchors, so a scan found 0 cards. LinkedIn says it is retiring classic search, so a 0-card read later means this page
// is gone too.
export function linkedinSearchUrl({ keywords, location = '', level = 1 }) {
  const lvl = LEVELS.has(Number(level)) ? Number(level) : 1;
  return `https://www.linkedin.com/jobs/search/?keywords=${enc(clean(keywords))}&location=${enc(clean(location))}&f_E=${lvl}&f_TPR=r3600&sortBy=DD&skipRedirect=true`;
}

// The saved searches as { keywords, location, level, key }: entries without keywords dropped, duplicates (same
// keywords, location and level, case-insensitive) kept once, at most MAX_SEARCHES in the given order.
export function normalizeSearches(list, { location = '', level = 1 } = {}) {
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const entry = typeof raw === 'string' ? { keywords: raw } : (raw ?? {});
    const keywords = clean(entry.keywords);
    if (!keywords) continue;
    const s = { keywords, location: clean(entry.location ?? location), level: LEVELS.has(Number(entry.level)) ? Number(entry.level) : (LEVELS.has(Number(level)) ? Number(level) : 1) };
    s.key = `${s.keywords}|${s.location}|${s.level}`.toLowerCase();
    if (!out.some((o) => o.key === s.key)) out.push(s);
    if (out.length === MAX_SEARCHES) break;
  }
  return out;
}

// The search whose turn it is: the one never read, else the one read longest ago (state.lastRead maps key to ISO time).
// Ties keep list order, so a fresh state reads the list from the top. Returns { index, search, url } or null with no
// searches. A search removed from the list simply drops out; one added is read next.
export function pickSearch(searches, state = {}) {
  if (!searches.length) return null;
  const last = state?.lastRead ?? {};
  let best = 0;
  for (let i = 1; i < searches.length; i++) {
    const a = last[searches[i].key] ?? '';
    const b = last[searches[best].key] ?? '';
    if (a < b) best = i;
  }
  return { index: best, search: searches[best], url: linkedinSearchUrl(searches[best]) };
}

// The state after the given search was read at `at` (a Date or ISO string). Keys of searches no longer configured are
// dropped, so the state never grows past the list.
export function markRead(state, search, at, searches = [search]) {
  const iso = at instanceof Date ? at.toISOString() : String(at);
  const keep = new Set(searches.map((s) => s.key));
  const lastRead = Object.fromEntries(Object.entries(state?.lastRead ?? {}).filter(([k]) => keep.has(k)));
  lastRead[search.key] = iso;
  return { lastRead };
}
