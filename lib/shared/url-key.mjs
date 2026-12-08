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
