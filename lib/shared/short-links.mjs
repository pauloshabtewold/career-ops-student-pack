// Shared module. Source of truth: career-ops-student-pack lib/shared/short-links.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// Job lists that publish only tracking short links. The vanshb03 internship and new-grad lists link every row through
// go.vansh.nyc, which answers 302 to the employer posting; fetch-jd refuses a page whose final address differs from the
// one asked for (sameDocument in upstream lib/jd-page-fetch.mjs), so those rows never got job text and were kept out of every
// batch (8 on 2026-12-04). Reading the one Location header gives the posting address to fetch instead. The same
// check drops a posting whose own site moves it to a new address, as amazon.jobs does when a title slug changes
// (/jobs/10552937/...-internship-... to /jobs/10552937/...-intern-...); samePostingRedirect accepts that move only when
// the host and the numeric job id stay the same.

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

// Where a short link points: { url } for the https address, else { url: null, refused }. refused is true when the
// short-link host answered with a target this code will not use (another short link, not https, a user name or password,
// an aggregator), false when there was no answer to read (a fetch error, a timeout, a status other than 3xx, no Location
// or one that does not parse).
// A caller that stops after a run of failed expansions counts only refused: false, because a refused target says nothing
// about whether the short-link host is up. One request with redirects off, so nothing past the short-link host is fetched.
export async function resolveShortLink(url, { fetchFn = fetch, timeoutMs = 15000 } = {}) {
  const none = { url: null, refused: false };
  if (!isShortLink(url)) return none;
  let res;
  try {
    res = await fetchFn(url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    return none;
  }
  if (res.status < 300 || res.status >= 400) return none;
  const location = res.headers?.get?.('location');
  if (!location) return none;
  let target;
  try {
    target = new URL(location, url);
  } catch {
    // A Location that does not parse is no usable answer, so it counts toward the caller's failure run like no answer.
    return none;
  }
  if (target.protocol !== 'https:' || target.username || target.password || isShortLink(target.href) || refusedTarget(target.hostname.toLowerCase())) return { url: null, refused: true };
  return { url: target.href, refused: false };
}

// The https address a short link points to, or null (resolveShortLink without the reason).
export async function expandShortLink(url, opts = {}) {
  return (await resolveShortLink(url, opts)).url;
}

const bareHost = (host) => host.toLowerCase().replace(/^www\./, '');
// The last run of five or more digits in a path: the job id on amazon.jobs-style paths (/en/jobs/10552937/slug). Taking
// the last one keeps a tenant number earlier in the path from matching a move to that tenant's listing page.
const jobId = (path) => (path.match(/\d{5,}/g) ?? []).at(-1) ?? null;
// fetch-jd refuses private and local addresses; this lookup runs after fetch-jd read nothing, so it refuses them too.
const localHost = (host) => /^\[|^\d+\.\d+\.\d+\.\d+$|^localhost$|\.(localhost|local|internal)$/i.test(host);

// The address a posting redirects to when it is the same posting moved on its own site: same host and port (www. aside),
// and the same job id (jobId) in both paths. One request with redirects off; null for anything else.
export async function samePostingRedirect(url, { fetchFn = fetch, timeoutMs = 15000 } = {}) {
  let from;
  try {
    from = new URL(url);
  } catch {
    return null;
  }
  if (from.protocol !== 'https:' || from.username || from.password || isShortLink(url) || localHost(from.hostname) || refusedTarget(from.hostname.toLowerCase())) return null;
  const id = jobId(from.pathname);
  if (!id) return null;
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
  if (target.protocol !== 'https:' || target.username || target.password || target.port !== from.port || bareHost(target.hostname) !== bareHost(from.hostname)) return null;
  if (target.href === from.href || jobId(target.pathname) !== id) return null;
  return target.href;
}
