// Shared module. Source of truth: career-ops-student-pack lib/shared/url-key.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// Canonical key for matching the same posting across feeds, pipeline rows, batch items, saved job text and the triage
// cache: tracking parameters dropped, posting ids (gh_jid, jobId, jid, id) kept, host lowercased, trailing slash dropped.
// null for a value that is not an http(s) URL. One rule in both repos, so a key written by one step is found by every
// other step.
const TRACKING = Object.freeze([/^utm_/i, /^gh_src$/i, /^source$/i, /^ref$/i, /^lever-source$/i, /^lever-origin$/i, /^trk$/i, /^refId$/i, /^trackingId$/i]);

export function urlKey(url) {
  let u;
  try {
    u = new URL(String(url).trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  // gh_jid, jobId, jid and id identify the posting on several ATS hosts, so they are never dropped.
  const kept = [...u.searchParams].filter(([k]) => !TRACKING.some((re) => re.test(k)));
  kept.sort(([a, av], [b, bv]) => (a === b ? av.localeCompare(bv) : a.localeCompare(b)));
  const query = kept.length ? `?${kept.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')}` : '';
  const path = u.pathname.replace(/\/+$/, '');
  return `${u.protocol}//${u.host.toLowerCase()}${path}${query}`;
}

// One posting under two URL spellings on one board ('/uuid' and '/uuid/apply', amazon.jobs '/en/jobs/N/slug' and
// '/jobs/N', with or without 'www.') gets two urlKeys, which stay deliberately conservative. This is its id on that
// board, the host without 'www.' plus a token two distinct postings cannot share; null when the path has none. A
// Workday path carries the title and the city, both free text, so only its '_R123'/'_JR123' requisition token counts
// (a '-1'/'-2' suffix is the same requisition on another career site of the tenant). Elsewhere the token is a UUID
// segment, an all-digit segment of 5+ digits, or a segment that starts with 6+ digits then '-': a leading year
// ('2026-Summer-...') or street number ('1600-Main-St') is free text, and two requisitions sharing one would merge.
const ID_SEGMENT = /^(?:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:-|$)|(\d{5,})$|(\d{6,})-)/i;
const WORKDAY_REQ = /_([A-Za-z]*-?\d\w*?)(?:-\d{1,2})?$/;

export function postingId(url) {
  const key = urlKey(url);
  if (!key) return null;
  const u = new URL(key);
  const host = u.host.replace(/^www\./, '');
  if (host.endsWith('myworkdayjobs.com')) {
    const m = WORKDAY_REQ.exec(u.pathname);
    return m ? `${host}#${m[1].toLowerCase()}` : null;
  }
  for (const seg of u.pathname.split('/')) {
    const m = ID_SEGMENT.exec(seg);
    if (m) return `${host}#${(m[1] ?? m[2] ?? m[3]).toLowerCase()}`;
  }
  return null;
}
