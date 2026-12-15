// Shared module. Source of truth: career-ops-student-pack lib/shared/search-rotation.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// Rotation over the LinkedIn saved searches the hourly fresh scan reads. The scan still reads one page per hour in total
// (each repo's budget.mjs allows one linkedin.fresh_search per clock hour); rotation only decides which search that one
// page comes from, so three to five searches share the hour instead of one search taking every read. It takes settings
// and the saved state as inputs and reads no file.

export const MAX_SEARCHES = 5;
export const HOUR_S = 3600;
export const MAX_WINDOW_S = 86400;
// Overlap added to the gap since the last read: the read itself waits up to 10 minutes of jitter, and LinkedIn can list
// a posting a few minutes after its time stamp. A card seen twice is dropped by the seen file.
export const OVERLAP_S = 600;
// LinkedIn's experience-level filter: 1 is internship, 2 is entry level.
const LEVELS = new Set([1, 2]);

const enc = encodeURIComponent;
const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

// One search URL; windowS (default one hour, capped at a day) is the f_TPR look-back. skipRedirect=true: since 2026-11 LinkedIn redirects /jobs/search/ to the AI
// /jobs/search-results/ page, which drops the past-hour and location filters and renders cards with no /jobs/view
// anchors, so a scan found 0 cards. LinkedIn says it is retiring classic search, so a 0-card read later means this page
// is gone too.
export function linkedinSearchUrl({ keywords, location = '', level = 1, windowS = HOUR_S }) {
  const lvl = LEVELS.has(Number(level)) ? Number(level) : 1;
  const win = Math.min(MAX_WINDOW_S, Math.max(HOUR_S, Math.ceil(Number(windowS)) || HOUR_S));
  return `https://www.linkedin.com/jobs/search/?keywords=${enc(clean(keywords))}&location=${enc(clean(location))}&f_E=${lvl}&f_TPR=r${win}&sortBy=DD&skipRedirect=true`;
}

// How far back a search must look so that no posting since its last good read is missed: a search read once every N
// hours with a fixed past-hour window would be blind for N-1 hours in N. The start is state.lastOk (the last read whose
// page loaded), not state.lastRead, which a failed read also moves; a state saved before lastOk existed has only
// lastRead, read as good. Never read well (or an unreadable time): one full rotation, N hours. Always at least an hour
// and at most a day.
export function searchWindow(search, state, count, now = new Date()) {
  const good = state?.lastOk ?? state?.lastRead ?? {};
  const last = Date.parse(good[search.key] ?? '');
  const raw = Number.isFinite(last) ? (now.getTime() - last) / 1000 + OVERLAP_S : HOUR_S * Math.max(1, count);
  return Math.min(MAX_WINDOW_S, Math.max(HOUR_S, Math.ceil(raw)));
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
// Ties keep list order, so a fresh state reads the list from the top. Returns { index, search, windowS, url } or null
// with no searches; the URL looks back windowS (searchWindow at `now`). A search removed from the list simply drops
// out; one added is read next.
export function pickSearch(searches, state = {}, now = new Date()) {
  if (!searches.length) return null;
  const last = state?.lastRead ?? {};
  let best = 0;
  for (let i = 1; i < searches.length; i++) {
    const a = last[searches[i].key] ?? '';
    const b = last[searches[best].key] ?? '';
    if (a < b) best = i;
  }
  const windowS = searchWindow(searches[best], state, searches.length, now);
  return { index: best, search: searches[best], windowS, url: linkedinSearchUrl({ ...searches[best], windowS }) };
}

// The state after the given search was read at `at` (a Date or ISO string), whether or not its page loaded: the read
// spent the hour, so the turn moves, while lastOk stays where it was. A state from before lastOk existed starts lastOk
// from its lastRead, so its windows do not jump to a full rotation. Keys of searches no longer configured are dropped,
// so the state never grows past the list.
export function markRead(state, search, at, searches = [search]) {
  const kept = keepOnly(searches);
  return { lastRead: { ...kept(state?.lastRead), [search.key]: isoOf(at) }, lastOk: kept(state?.lastOk ?? state?.lastRead), ...(state?.zeroRuns ? { zeroRuns: kept(state.zeroRuns) } : {}) };
}

// The state after the given search was read at `at` and its page loaded: the next window for that search starts here.
export function markOk(state, search, at, searches = [search]) {
  const next = markRead(state, search, at, searches);
  return { ...next, lastOk: { ...next.lastOk, [search.key]: isoOf(at) } };
}

const isoOf = (at) => (at instanceof Date ? at.toISOString() : String(at));
const keepOnly = (searches) => {
  const keep = new Set(searches.map((s) => s.key));
  return (m) => Object.fromEntries(Object.entries(m ?? {}).filter(([k]) => keep.has(k)));
};

// ---- Broken-page watch. LinkedIn says it is retiring the classic search page this module reads. A page that loaded
// (the LinkedIn guard let it through) with no job card and no "no matching jobs" notice counts against its search, and a
// page with a card or that notice resets the count. ZERO_CARD_RUNS such pages in a row mark the search's feed as broken,
// so a host warns in its feed health instead of reading nothing in silence.
export const ZERO_CARD_RUNS = 3;
const NO_RESULTS = /\bno matching jobs\b|\bno jobs found\b|\bno results found\b/i;

/** markCards(state, search, cards, pageText, searches) -> the state with the search's zero-card count moved. */
export function markCards(state, search, cards, pageText = '', searches = [search]) {
  const kept = keepOnly(searches)(state?.zeroRuns);
  const empty = !(Number(cards) > 0) && !NO_RESULTS.test(String(pageText ?? ''));
  return { ...state, zeroRuns: { ...kept, [search.key]: empty ? (Number(kept[search.key]) || 0) + 1 : 0 } };
}

/**
 * brokenSearches(state) -> [{ key, keywords, runs }] for each search whose last ZERO_CARD_RUNS or more loaded pages held
 * no job card. keywords is the first part of the search key (normalizeSearches: keywords|location|level, lower case).
 */
export function brokenSearches(state) {
  return Object.entries(state?.zeroRuns ?? {})
    .filter(([, n]) => Number(n) >= ZERO_CARD_RUNS)
    .map(([key, n]) => ({ key, keywords: key.split('|')[0], runs: Number(n) }));
}

// ---- Overflow: a page whose every card was new may have cut off more postings of that look-back. The next hourly read
// then takes the next page of the same search instead of the rotation's next pick, so the hourly ceiling stays one page.
export const PAGE_SIZE = 25;
// An overflow page older than this is not read: the rotation's own look-back has covered it by then.
export const OVERFLOW_MAX_AGE_MS = 2 * HOUR_S * 1000;

/** pageOverflowed({ read, added }) -> true when a page held cards and every one of them was new. */
export const pageOverflowed = ({ read = 0, added = 0 } = {}) => read > 0 && added >= read;

/** nextPageUrl(url) -> the same search one page further on (LinkedIn's start= offset moves by PAGE_SIZE). */
export function nextPageUrl(url) {
  const u = new URL(url);
  u.searchParams.set('start', String((Number(u.searchParams.get('start')) || 0) + PAGE_SIZE));
  return u.toString();
}

/** overflowPick(saved, now) -> { url, windowS, overflow: true } for a saved overflow { url, windowS, at } still fresh, else null. */
export function overflowPick(saved, now = new Date()) {
  const at = Date.parse(saved?.at ?? '');
  if (!saved?.url || !Number.isFinite(at) || now.getTime() - at > OVERFLOW_MAX_AGE_MS || now.getTime() < at) return null;
  return { url: nextPageUrl(saved.url), windowS: saved.windowS ?? null, overflow: true, at: now.toISOString() };
}
