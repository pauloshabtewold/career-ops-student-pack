// Shared module. Source of truth: career-ops-student-pack lib/shared/short-links.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// Job lists that publish only tracking short links. The vanshb03 internship and new-grad lists link every row through
// go.vansh.nyc, which answers 302 to the employer posting; fetch-jd refuses a page whose final address differs from the
// one asked for (sameDocument in upstream lib/jd-page-fetch.mjs), so those rows never got job text and were kept out of every
// batch (8 on 2026-12-04). Reading the one Location header gives the posting address to fetch instead.

export const SHORT_LINK_HOSTS = Object.freeze(['go.vansh.nyc']);

const hostOf = (url) => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
};

export const isShortLink = (url) => SHORT_LINK_HOSTS.includes(hostOf(url));

// A short link that lands on an aggregator is not an employer posting, and LinkedIn pages are never fetched by code.
const REFUSED_TARGETS = ['linkedin.com', 'indeed.com', 'simplify.jobs', 'jobright.ai', 'zapply.jobs', 'ziprecruiter.com', 'glassdoor.com', 'monster.com'];
const refusedTarget = (host) => REFUSED_TARGETS.some((h) => host === h || host.endsWith(`.${h}`));

// The https address a short link points to, or null. One request with redirects off, so nothing past the short-link
// host is fetched here; a target that is itself a short link, not https, carries a user name or password, or is an
// aggregator is refused.
export async function expandShortLink(url, { fetchFn = fetch, timeoutMs = 15000 } = {}) {
  if (!isShortLink(url)) return null;
  let res;
  try {
    res = await fetchFn(url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    return null;
  }
  if (res.status < 300 || res.status >= 400) return null;
  const location = res.headers?.get?.('location');
  if (!location) return null;
  let target;
  try {
    target = new URL(location, url);
  } catch {
    return null;
  }
  if (target.protocol !== 'https:' || target.username || target.password || isShortLink(target.href) || refusedTarget(target.hostname.toLowerCase())) return null;
  return target.href;
}
