// Shared module. Source of truth: career-ops-student-pack lib/shared/amazon-jobs.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// Job text for amazon.jobs postings. fetch-jd has no Amazon reader and the pages carry no JobPosting JSON-LD, so every
// Amazon row planned with no job text (checked 2026-12-04 on the owner's Mac). The site's own search.json answers a job
// id with the whole posting split into fields; robots.txt allows it. base_query is a text search, so only the hit whose
// id_icims equals the URL's id counts, and no hit means the text is unknown, never that the posting closed.

const HOSTS = new Set(['amazon.jobs', 'www.amazon.jobs']);
const SEARCH = 'https://www.amazon.jobs/en/search.json';

// The job id of an amazon.jobs posting URL (/en/jobs/10552937/slug, any language segment), else null.
export function amazonJobId(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || !HOSTS.has(u.hostname.toLowerCase())) return null;
  return /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?jobs\/(\d{5,})(?:\/|$)/i.exec(u.pathname)?.[1] ?? null;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
// A numeric reference outside the Unicode range (or NUL) is dropped rather than thrown on, so one bad entity never costs
// the whole posting its text.
const fromCode = (n) => (n >= 1 && n <= 0x10ffff ? String.fromCodePoint(n) : '');
const entity = (m, e) => {
  if (/^#x[0-9a-f]+$/i.test(e)) return fromCode(parseInt(e.slice(2), 16));
  if (/^#\d+$/.test(e)) return fromCode(Number(e.slice(1)));
  return ENTITIES[e.toLowerCase()] ?? m;
};
// The fields hold HTML fragments with <br/> line breaks; text keeps one line per break and drops every other tag.
const plain = (html) =>
  String(html ?? '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|li|div)>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, entity)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join('\n');

// The posting as text: title, company and location, then each section under its heading. '' when it is not found.
export function amazonJobTextFrom(body, id) {
  const job = (Array.isArray(body?.jobs) ? body.jobs : []).find((j) => String(j?.id_icims ?? '') === String(id));
  if (!job) return '';
  const sections = [
    ['Description', job.description],
    ['Basic Qualifications', job.basic_qualifications],
    ['Preferred Qualifications', job.preferred_qualifications],
  ]
    .map(([h, v]) => [h, plain(v)])
    .filter(([, v]) => v);
  if (!sections.length) return '';
  const head = [plain(job.title), [plain(job.company_name), plain(job.normalized_location || job.location)].filter(Boolean).join(' | ')].filter(Boolean);
  return [...head, ...sections.map(([h, v]) => `${h}\n${v}`)].join('\n\n');
}

// The search.json address for a job id; callers gate on it (robots.txt and the per-host gap), since it is the host asked.
export const amazonSearchUrl = (id) => `${SEARCH}?base_query=${id}&result_limit=10`;

// One search.json request for the URL's job id; '' for a URL that is not an amazon.jobs posting, a failed request, or no
// matching hit.
export async function amazonJobText(url, { fetchFn = fetch, timeoutMs = 20000 } = {}) {
  const id = amazonJobId(url);
  if (!id) return '';
  try {
    const res = await fetchFn(amazonSearchUrl(id), { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return '';
    return amazonJobTextFrom(await res.json(), id);
  } catch {
    return '';
  }
}
