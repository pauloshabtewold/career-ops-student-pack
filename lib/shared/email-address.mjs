// Shared module. Source of truth: career-ops-student-pack lib/shared/email-address.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// Email addresses are used only when sourced, never guessed. A sourced address is one printed in the posting or on the
// company's own page, found in the user's inbox, or returned by the optional finder (its key is read from an environment
// variable whose NAME the user configures; the key itself never enters a file). An address built from a pattern is used
// only when at least two real addresses on that domain match the same pattern, or when the domain's one real address
// follows a clear name pattern (first.last, flast, firstlast, first_last or first; marked ONE_SAMPLE_NOTE so the user
// sees the risk before approving); then the domain must have a mail server
// (a free MX lookup), the optional verifier must not reject it, and the first send per pattern is watched for a bounce
// before the next one. Anything unclear is skipped. Pure apart from the injected resolveMx and fetch.

export const SOURCES = Object.freeze(['posting', 'company-page', 'inbox', 'finder', 'web-sample']);
// Exact addresses for the contact count from these sources; a web sample only teaches a domain's pattern.
const DIRECT_SOURCES = new Set(['posting', 'company-page', 'inbox', 'finder']);
export const MIN_PATTERN_SAMPLES = 2;
// Days after the first send on a pattern with no bounce before the pattern counts as proven.
export const BOUNCE_WATCH_DAYS = 2;

const DAY_MS = 86400000;
const EMAIL = /^[a-z0-9._%+-]+@([a-z0-9-]+\.)+[a-z]{2,}$/i;
const clean = (s) => String(s ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z]/g, '');

export const isEmail = (s) => EMAIL.test(String(s ?? '').trim());
export const domainOf = (s) => String(s ?? '').trim().toLowerCase().split('@')[1] ?? '';

// Job boards and ATS hosts that serve many employers' postings: their domain is never the employer's mail domain.
const NOT_EMPLOYER = /(^|\.)(greenhouse\.io|lever\.co|ashbyhq\.com|myworkdayjobs\.com|myworkdaysite\.com|workday\.com|smartrecruiters\.com|icims\.com|jobvite\.com|taleo\.net|successfactors\.(com|eu)|bamboohr\.com|workable\.com|breezy\.hr|recruitee\.com|jazzhr\.com|applytojob\.com|eightfold\.ai|paradox\.ai|oraclecloud\.com|dayforcehcm\.com|rippling\.com|ultipro\.com|ukg\.net|paylocity\.com|adp\.com|teamtailor\.com|gem\.com|dover\.com|avature\.net|csod\.com|brassring\.com|pinpointhq\.com|applicantpro\.com|paycomonline\.(com|net)|hrmdirect\.com|trinethire\.com|personio\.(de|com)|sapsf\.(com|eu)|freshteam\.com|zohorecruit\.com|recruiterbox\.com|comeet\.(com|co)|clearcompany\.com|isolvedhire\.com|peopleadmin\.com|governmentjobs\.com|phenompeople\.com|jibeapply\.com|wellfound\.com|joinhandshake\.com|linkedin\.com|indeed\.com|glassdoor\.com|ziprecruiter\.com|simplyhired\.com|monster\.com|dice\.com|builtin\.com|ycombinator\.com|github\.com|google\.com)$/i;
// Second-level labels under which a registrable domain takes three labels (example.co.uk).
const SECOND_LEVEL = new Set(['co', 'com', 'ac', 'org', 'net', 'gov', 'edu']);

/**
 * companyDomain(url) -> the registrable domain of an employer-owned careers host ("careers.acme.com" -> "acme.com",
 * "jobs.acme.co.uk" -> "acme.co.uk"), with careers., jobs. and www. dropped; null for an ATS or job-board host, an IP
 * address or a URL that does not parse. It names the domain only: an address on it still comes from a sourced address
 * or the two-sample pattern rule.
 */
export function companyDomain(url) {
  let host;
  try {
    host = new URL(String(url ?? '')).hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return null;
  }
  if (!host || /^[\d.]+$/.test(host) || host.includes(':') || NOT_EMPLOYER.test(host)) return null;
  const labels = host.replace(/^(?:(?:careers|jobs|www)\.)+/, '').split('.');
  if (labels.length < 2) return null;
  const take = labels.length >= 3 && labels.at(-1).length === 2 && SECOND_LEVEL.has(labels.at(-2)) ? 3 : 2;
  return labels.slice(-take).join('.');
}

// Local-part builders, in the order a tie is broken (first.last is the most common corporate pattern).
export const PATTERNS = Object.freeze({
  'first.last': (f, l) => `${f}.${l}`,
  firstlast: (f, l) => `${f}${l}`,
  'f.last': (f, l) => `${f[0]}.${l}`,
  flast: (f, l) => `${f[0]}${l}`,
  first_last: (f, l) => `${f}_${l}`,
  firstl: (f, l) => `${f}${l[0]}`,
  first: (f) => f,
  last: (f, l) => l,
});

// The first pattern whose local part equals the address's, or null.
export function patternOf(email, { first, last }) {
  const local = String(email ?? '').trim().toLowerCase().split('@')[0];
  const [f, l] = [clean(first), clean(last)];
  if (!f || !l) return null;
  return Object.keys(PATTERNS).find((p) => PATTERNS[p](f, l) === local) ?? null;
}

export function applyPattern(pattern, { first, last }, domain) {
  const [f, l] = [clean(first), clean(last)];
  if (!PATTERNS[pattern] || !f || !l || !domain) return null;
  return `${PATTERNS[pattern](f, l)}@${String(domain).toLowerCase()}`;
}

// The domain's pattern from real sample addresses [{ email, first, last }]: { pattern, count } when at least
// MIN_PATTERN_SAMPLES distinct addresses on that domain match one pattern and no other pattern has as many; else
// { pattern: null, reason }.
export function learnPattern(samples = [], domain) {
  const d = String(domain ?? '').toLowerCase();
  const seen = new Set();
  const counts = new Map();
  for (const s of samples) {
    const email = String(s?.email ?? '').trim().toLowerCase();
    if (!isEmail(email) || domainOf(email) !== d || seen.has(email)) continue;
    seen.add(email);
    const p = patternOf(email, s);
    if (p) counts.set(p, (counts.get(p) ?? 0) + 1);
  }
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  if (!ranked.length || ranked[0][1] < MIN_PATTERN_SAMPLES) return { pattern: null, reason: `fewer than ${MIN_PATTERN_SAMPLES} real addresses on ${d} share a pattern` };
  if (ranked[1] && ranked[1][1] === ranked[0][1]) return { pattern: null, reason: `${d} addresses split between ${ranked[0][0]} and ${ranked[1][0]}` };
  return { pattern: ranked[0][0], count: ranked[0][1] };
}

// A single real address teaches a pattern only through one of these clear name shapes.
export const ONE_SAMPLE_PATTERNS = Object.freeze(['first.last', 'flast', 'firstlast', 'first_last', 'first']);
// The note an address built from a single sample carries into the approval batch.
export const ONE_SAMPLE_NOTE = 'pattern from 1 sample';

// The domain's pattern from its single real address: { pattern, count: 1 } when exactly one distinct address on the
// domain matches a pattern, that pattern is one of ONE_SAMPLE_PATTERNS for the person named on the sample, and no other
// address on the domain matches a different pattern; else null.
export function singleSamplePattern(samples = [], domain) {
  const d = String(domain ?? '').toLowerCase();
  const hits = new Map();
  for (const s of samples) {
    const email = String(s?.email ?? '').trim().toLowerCase();
    if (!isEmail(email) || domainOf(email) !== d || hits.has(email)) continue;
    const p = patternOf(email, s);
    if (p) hits.set(email, p);
  }
  if (hits.size !== 1) return null;
  const [pattern] = hits.values();
  return ONE_SAMPLE_PATTERNS.includes(pattern) ? { pattern, count: 1 } : null;
}

// Free mail-server check: { ok, hosts, reason }. resolveMx is node:dns/promises resolveMx (or a stub in tests).
export async function mxCheck(domain, { resolveMx }) {
  const d = String(domain ?? '').trim().toLowerCase();
  if (!/^([a-z0-9-]+\.)+[a-z]{2,}$/.test(d)) return { ok: false, hosts: [], reason: `not a domain: ${domain}` };
  try {
    const records = (await resolveMx(d)) ?? [];
    const hosts = records.filter((r) => r?.exchange && r.exchange !== '.').sort((a, b) => a.priority - b.priority).map((r) => r.exchange);
    return hosts.length ? { ok: true, hosts, reason: 'mail server found' } : { ok: false, hosts: [], reason: `${d} has no mail server` };
  } catch (err) {
    return { ok: false, hosts: [], reason: `${d} MX lookup failed (${err?.code ?? err?.message ?? err})` };
  }
}

// State of a pattern on a domain from logged sends [{ email, pattern, ms }] and bounces [{ email, ms }]:
// bounced (a send on it bounced: never use it again), watching (its first send is under BOUNCE_WATCH_DAYS old: hold the
// next), proven, or unproven (no send yet: one send allowed, then watched).
export function patternWatch({ domain, pattern, sends = [], bounces = [], nowMs }) {
  const d = String(domain ?? '').toLowerCase();
  const mine = sends.filter((s) => s.pattern === pattern && domainOf(s.email) === d);
  if (!mine.length) return 'unproven';
  const sent = new Set(mine.map((s) => String(s.email).toLowerCase()));
  if (bounces.some((b) => sent.has(String(b.email ?? '').toLowerCase()))) return 'bounced';
  const first = Math.min(...mine.map((s) => s.ms));
  return nowMs - first < BOUNCE_WATCH_DAYS * DAY_MS ? 'watching' : 'proven';
}

/**
 * chooseAddress({ contact: { first, last }, domain, sourced: [{ email, source }], samples, mx, verify, watch })
 * -> { email, source, pattern?, samples? } or { skip: reason }. samples is 1 when the pattern came from a single sample
 * (singleSamplePattern); callers show ONE_SAMPLE_NOTE with such an address.
 * sourced holds exact addresses for this contact; samples are real addresses on the domain (any person) to learn the
 * pattern from; mx is the mxCheck result for the domain; verify is null when no finder key is set, else the verifier's
 * answer for the built address ('valid', 'invalid', 'accept_all' or 'unknown'); watch is patternWatch's answer.
 */
export function chooseAddress({ contact = {}, domain = '', sourced = [], samples = [], mx = null, verify = null, watch = 'unproven' }) {
  const d = String(domain ?? '').toLowerCase();
  if (!mx?.ok) return { skip: mx?.reason ?? `no mail-server check for ${d}` };
  const direct = sourced.find((s) => DIRECT_SOURCES.has(s?.source) && isEmail(s.email) && domainOf(s.email) === d);
  if (direct) return { email: direct.email.trim().toLowerCase(), source: direct.source };
  const strict = learnPattern(samples, d);
  const single = strict.pattern ? null : singleSamplePattern(samples, d);
  const learned = single ?? strict;
  if (!learned.pattern) return { skip: learned.reason };
  const email = applyPattern(learned.pattern, contact, d);
  if (!email) return { skip: 'contact has no usable first and last name' };
  if (watch === 'bounced') return { skip: `pattern ${learned.pattern} on ${d} bounced before` };
  if (watch === 'watching') return { skip: `first send on pattern ${learned.pattern} at ${d} is still being watched for a bounce` };
  if (verify !== null && verify !== 'valid') return { skip: `verifier answered ${verify} for ${email}` };
  return { email, source: 'pattern', pattern: learned.pattern, ...(single ? { samples: 1 } : {}) };
}

// Optional finder (Hunter's public API). key comes from process.env[<name the user configured>]; it is passed in, never
// stored. Each returns null on any failure, so a missing or broken key degrades to the free path.
export async function finderVerify(email, { key, fetchFn }) {
  if (!key) return null;
  try {
    const res = await fetchFn(`https://api.hunter.io/v2/email-verifier?email=${encodeURIComponent(email)}&api_key=${encodeURIComponent(key)}`);
    if (!res.ok) return null;
    const status = (await res.json())?.data?.status;
    return ['valid', 'invalid', 'accept_all'].includes(status) ? status : 'unknown';
  } catch {
    return null;
  }
}
export async function finderSamples(domain, { key, fetchFn, limit = 10 }) {
  if (!key) return null;
  try {
    const res = await fetchFn(`https://api.hunter.io/v2/domain-search?domain=${encodeURIComponent(domain)}&limit=${limit}&api_key=${encodeURIComponent(key)}`);
    if (!res.ok) return null;
    const emails = (await res.json())?.data?.emails ?? [];
    return emails.filter((e) => e?.value && e.first_name && e.last_name).map((e) => ({ email: e.value, first: e.first_name, last: e.last_name, source: 'finder' }));
  } catch {
    return null;
  }
}

// ---- Sample harvest: real addresses printed next to a person's name in text the system already has (a posting, a
// company page, an inbox message). They only teach a domain's pattern (learnPattern needs MIN_PATTERN_SAMPLES,
// singleSamplePattern a clear name shape), or count as that person's sourced address; nothing here builds or guesses
// an address.
const WEBMAIL = /(^|\.)(gmail|googlemail|yahoo|ymail|outlook|hotmail|live|msn|icloud|me|mac|aol|proton|protonmail|pm|gmx|mail|zoho|yandex|qq|163|comcast|verizon|att)\.[a-z.]+$/i;
// Shared mailboxes: no person's pattern.
const ROLE_LOCAL = /^(?:careers?|jobs?|recruit\w*|talent\w*|hr|hiring|apply|applications?|info|contact|no-?reply|do-?not-?reply|notifications?|support|help|hello|team|admin|privacy|accommodations?|people|university|campus|students?|internships?|press|media|sales|office|mail|webmaster|ta)$/i;
const NAMED_ADDRESS = /([A-Z][\p{L}'\u2019-]+(?:\s+[A-Z][\p{L}'\u2019.-]*){1,3})\s*(?:<|\(|\[|,|:|\s[-\u2013\u2014|]|\s(?:at|via|email|e-mail|Email)\s)?\s*(?:mailto:)?([A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})/gu;

/** employerMailDomain(email) -> true when the address can belong to an employer: not webmail, not a job board or ATS. */
export const employerMailDomain = (email) => {
  const d = domainOf(email);
  return Boolean(d) && !WEBMAIL.test(d) && !NOT_EMPLOYER.test(d);
};

/**
 * samplesFromText(text, { source, url, domain }) -> [{ email, first, last, source, url }] for each address printed right
 * after a person's name ("Jane Doe <jane.doe@example.com>", "Jane Doe (jdoe@example.com)", "Jane Doe, jane.doe@example.com",
 * "reach Jane Doe at jane@example.com"), kept only when its local part follows one of PATTERNS for that name, so the name
 * and the address belong together. Shared mailboxes, webmail, job-board and ATS domains are left out; with domain set,
 * only addresses on that domain are kept. source is posting, company-page or inbox. One row per address.
 */
export function samplesFromText(text, { source, url = '', domain = '' } = {}) {
  if (!DIRECT_SOURCES.has(source) || source === 'finder') return [];
  const want = String(domain ?? '').trim().toLowerCase();
  const out = new Map();
  for (const m of String(text ?? '').matchAll(NAMED_ADDRESS)) {
    const email = m[2].toLowerCase().replace(/\.$/, '');
    if (!isEmail(email) || out.has(email) || ROLE_LOCAL.test(email.split('@')[0]) || !employerMailDomain(email)) continue;
    if (want && domainOf(email) !== want) continue;
    const words = m[1].trim().split(/\s+/).map((w) => w.replace(/[.,]$/, '')).filter((w) => w.length > 1);
    // The name is the last two to four capitalised words before the address; try the closest pair first.
    for (let i = words.length - 2; i >= 0; i--) {
      const first = words[i];
      const last = words.at(-1);
      if (patternOf(email, { first, last })) {
        out.set(email, { email, first, last, source, url });
        break;
      }
    }
  }
  return [...out.values()];
}

// The words a recruiting team's shared inbox is made of (campus@, recruiting@, university-recruiting@,
// early.careers@, newgrad-hiring@); at least one CORE word must appear, so careers@, jobs@, hr@ or info@ never count.
const RECRUITING_INBOX_WORDS = new Set(['campus', 'university', 'univ', 'universityrecruiting', 'campusrecruiting', 'recruiting', 'recruitment', 'recruiter', 'recruiters', 'recruit', 'talent', 'acquisition', 'ta', 'early', 'careers', 'career', 'earlycareers', 'earlytalent', 'internships', 'internship', 'interns', 'intern', 'students', 'student', 'grad', 'grads', 'graduate', 'graduates', 'newgrad', 'newgrads', 'new', 'hiring', 'team', 'programs', 'program', 'us', 'na']);
const RECRUITING_INBOX_CORE = new Set(['campus', 'university', 'univ', 'universityrecruiting', 'campusrecruiting', 'recruiting', 'recruitment', 'recruiter', 'recruiters', 'recruit', 'talent', 'earlycareers', 'earlytalent', 'internships', 'internship', 'interns', 'newgrad', 'newgrads', 'graduates']);

/** recruitingInbox(email) -> true when the address is a recruiting team's shared inbox (RECRUITING_INBOX_WORDS). */
export function recruitingInbox(email) {
  if (!isEmail(email)) return false;
  const words = String(email).toLowerCase().split('@')[0].split(/[._+-]+/).filter(Boolean);
  return words.length > 0 && words.every((w) => RECRUITING_INBOX_WORDS.has(w)) && words.some((w) => RECRUITING_INBOX_CORE.has(w));
}

/**
 * roleInboxesFromText(text, { domain }) -> the recruiting role inboxes (recruitingInbox: campus@, recruiting@,
 * university-recruiting@ ...) printed in text on an employer domain, lowercase, once each, in order. With domain set only
 * addresses on that domain or a subdomain of it are kept, so a posting or the company's own page or mail can name only its
 * own inbox. Such an inbox is a sourced address of the company's recruiting team: an intro target for the recruiter lane
 * when no recruiter's own address is known, marked as a shared inbox, never a pattern sample.
 */
export function roleInboxesFromText(text, { domain = '' } = {}) {
  const want = String(domain ?? '').trim().toLowerCase();
  const out = [];
  for (const m of String(text ?? '').matchAll(/(?:mailto:)?([A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})/g)) {
    const email = m[1].toLowerCase().replace(/\.$/, '');
    if (out.includes(email) || !recruitingInbox(email) || !employerMailDomain(email)) continue;
    const d = domainOf(email);
    if (want && d !== want && !d.endsWith(`.${want}`)) continue;
    out.push(email);
  }
  return out;
}

// Legal-form words dropped from a company name before it is compared with a domain label.
const LEGAL_SUFFIX = new Set(['inc', 'incorporated', 'llc', 'llp', 'lp', 'ltd', 'limited', 'corp', 'corporation', 'co', 'company', 'plc', 'gmbh', 'ag', 'sa', 'bv', 'pty']);
/**
 * websiteDomain(text, company, { listed }) -> the mail domain of the company's own website named in text (a posting, or a
 * queue row's website value): the registrable domain (companyDomain) of the first URL or www. host whose registrable
 * label equals the company key (every name word joined, legal-form words such as Inc, Corp, LLC or Ltd dropped). No
 * prefix, substring or fuzzy match: "Snowflake" takes snowflake.com and never snow.com, "Data Corp" never datadoghq.com.
 * listed: text is the exact website the owner listed for this company (portals.yml), whose domain is taken as is.
 * null when none matches. Used when the careers host is an ATS, which names no employer domain.
 */
export function websiteDomain(text, company, { listed = false } = {}) {
  if (listed) {
    const site = String(text ?? '').trim();
    return site ? companyDomain(/^https?:/i.test(site) ? site : `https://${site}`) : null;
  }
  const key = String(company ?? '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w && !LEGAL_SUFFIX.has(w)).join('');
  if (!key) return null;
  for (const m of String(text ?? '').matchAll(/\b(?:https?:\/\/|www\.)[^\s<>()"'\],;]+/gi)) {
    const d = companyDomain(/^https?:/i.test(m[0]) ? m[0] : `https://${m[0]}`);
    if (d && d.split('.')[0].replace(/[^a-z0-9]/g, '') === key) return d;
  }
  return null;
}
