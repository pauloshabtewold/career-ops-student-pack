// Shared module. Source of truth: career-ops-student-pack lib/shared/alert-parsers.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// Job-alert mail from LinkedIn, Indeed, Handshake and Glassdoor into postings, with plain code and no model call. A
// message is what a mail reader hands over: { from, subject, text, links, anchors }, where text is the body as text,
// links the body's link targets in order and anchors, when the reader has them, [{ text, href }] for each link. Mail is
// data: nothing in it is followed, opened or obeyed; the parser only copies strings out of it, cleaned so they cannot
// break a pipeline row.
//
// Each sender lays out a job as a few short lines. LinkedIn, Indeed and Handshake put the title first and the company
// under it; Glassdoor puts the company above the title. The job id sits in the job link (sometimes inside a tracking
// redirect, percent-encoded or base64). With anchors, the link text names the title, so the id and the title pair up
// exactly. Without them, jobs are read as blocks of lines and ids are paired by position only when the counts agree,
// because a wrong pairing would send the student to someone else's posting.

export const MAX_JOBS = 25;
const MAX_FIELD = 200;
const MAX_DEPTH = 3;

// Sender domains per site. A subdomain counts (e.g. mail.glassdoor.com).
export const ALERT_SITES = Object.freeze({
  linkedin: Object.freeze(['linkedin.com']),
  indeed: Object.freeze(['indeed.com', 'indeedemail.com']),
  handshake: Object.freeze(['joinhandshake.com']),
  glassdoor: Object.freeze(['glassdoor.com']),
});

// LinkedIn addresses for messages, invitations and notifications. They share linkedin.com with the job alerts, and the
// daily outreach makes LinkedIn send them every day; left in the alert search they fill the read cap before the alerts
// do. Listed senders are kept out of the search and are never an alert site.
export const NON_ALERT_SENDERS = Object.freeze([
  'invitations@linkedin.com',
  'messages-noreply@linkedin.com',
  'messaging-digest-noreply@linkedin.com',
  'notifications-noreply@linkedin.com',
  'hit-reply@linkedin.com',
  'inmail-hit-reply@linkedin.com',
  'editors-noreply@linkedin.com',
  'news@linkedin.com',
  'security-noreply@linkedin.com',
]);

// One Gmail search for every alert sender newer than `days` days, without the senders above.
export function alertSearchQuery(days) {
  return `newer_than:${days}d from:(${Object.values(ALERT_SITES).flat().join(' OR ')}) -from:(${NON_ALERT_SENDERS.join(' OR ')})`;
}

const ID_RULES = Object.freeze({
  linkedin: [/linkedin\.com\/(?:comm\/)?jobs\/view\/(?:[^/?#\s]*-)?(\d{6,})/i, /[?&]currentJobId=(\d{6,})/i],
  indeed: [/[?&](?:jk|vjk)=([0-9a-f]{16})\b/i],
  handshake: [/joinhandshake\.com\/(?:stu\/)?(?:jobs|job-search|postings)\/(\d+)/i],
  glassdoor: [/[?&](?:jobListingId|jl)=(\d{6,})/i],
});

// The posting's own page on the alert site, built from the id alone so no tracking parameter survives.
export const CANONICAL = Object.freeze({
  linkedin: (id) => `https://www.linkedin.com/jobs/view/${id}/`,
  indeed: (id) => `https://www.indeed.com/viewjob?jk=${id}`,
  handshake: (id) => `https://app.joinhandshake.com/jobs/${id}`,
  glassdoor: (id) => `https://www.glassdoor.com/partner/jobListing.htm?jobListingId=${id}`,
});

const senderAddress = (from) => (/<([^>]+)>/.exec(String(from ?? ''))?.[1] ?? String(from ?? '')).trim().toLowerCase();
const senderDomain = (from) => senderAddress(from).split('@').pop().replace(/[^a-z0-9.-]/g, '');
const under = (domain, base) => domain === base || domain.endsWith(`.${base}`);

// The alert site whose domain sent the message, or null (also for a listed non-alert sender).
export function alertSiteOf(from) {
  const domain = senderDomain(from);
  if (!domain || NON_ALERT_SENDERS.includes(senderAddress(from))) return null;
  for (const [site, domains] of Object.entries(ALERT_SITES)) if (domains.some((d) => under(domain, d))) return site;
  return null;
}

const tryDecode = (s) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

// base64 and base64url segments long enough to hold a URL; decoded text counts only when it is printable.
function base64Candidates(text) {
  const out = [];
  for (const m of String(text).matchAll(/[A-Za-z0-9_-]{24,}={0,2}/g)) {
    const decoded = Buffer.from(m[0].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    if (/^[\x20-\x7e]+$/.test(decoded)) out.push(decoded);
  }
  return out;
}

// The job id one link target carries for a site, or ''. Tracking redirects are read through percent and base64 layers.
export function jobIdFrom(site, href, depth = 0) {
  const rules = ID_RULES[site];
  if (!rules || !href || depth > MAX_DEPTH) return '';
  const text = String(href);
  for (const form of [text, tryDecode(text), tryDecode(tryDecode(text))]) {
    for (const re of rules) {
      const m = re.exec(form);
      if (m) return m[1];
    }
  }
  for (const decoded of base64Candidates(tryDecode(text))) {
    const id = jobIdFrom(site, decoded, depth + 1);
    if (id) return id;
  }
  return '';
}

// LinkedIn sends the employer's update on an Easy Apply application (often a rejection) from a linkedin.com address,
// with the subject "Your application to <Title> at <Company>". It is mail about the user's application, not a job alert:
// read as an alert its rejection was never recorded and its subject became a Pending row. Both repos send it to the
// outcome rules like other company mail, and parseAlertEmail reads no jobs from it.
const LINKEDIN_APPLICATION_SUBJECT = /^\s*your application to \S.* at \S/i;
export function linkedinApplicationUpdate(message) {
  const domain = senderDomain(message?.from);
  return under(domain, 'linkedin.com') && LINKEDIN_APPLICATION_SUBJECT.test(String(message?.subject ?? '').slice(0, 300));
}

// The places a LinkedIn application update names its employer, in the order to read them: the subject's "at <Company>",
// then each "at <Company>" in the snippet or body. [] for any other mail. The sender domain is LinkedIn's own, so it
// never names the employer: a tracked application at LinkedIn itself must not take an update about another company.
export function linkedinUpdateEmployers(message) {
  if (!linkedinApplicationUpdate(message)) return [];
  const subject = String(message.subject ?? '').slice(0, 300);
  const found = [subject.slice(subject.toLowerCase().lastIndexOf(' at ') + 4)];
  const body = [message.snippet, message.text, message.body].filter((t) => typeof t === 'string').join('\n').slice(0, 2000);
  for (const m of body.matchAll(/\bat ([^\n.,;:!?]{2,80})/g)) found.push(m[1]);
  return found.map((t) => t.trim()).filter(Boolean);
}

// Indeed sends its job alerts and recruiters' relayed replies from one domain, indeedemail.com, so the address alone
// cannot tell them apart (PI-2, FX-D1). A reply-<id>@ address is always a relayed reply, and so is a message whose subject
// or snippet reads as a message about the user's application (an interview request, "thanks for applying", "your
// application", a reply): the mail reader fills a jobs array and links for every message from the job alert search, a
// relay included, so they prove nothing for such a message (QR1B-7). Alert copy reads like that too ("New jobs similar to
// your application", "Schedule an interview directly from Indeed", "book a call with the hiring team"), so an alert-list
// subject is never read this way, the subject is read for a message about the application, and the snippet only for an
// ask made of the user ("would you be available for a phone screen", "we'd like to invite you to interview") (QR2-10).
// A count of new messages is no alert list ("You have 1 new message from Acme Corp"), and "schedule your interview",
// "regarding your application" and "sent you a message" in the snippet are about the application (QR3-6).
// Alert copy in the subject or snippet ("Schedule an interview directly from Indeed", "Acme is hiring a Data Analyst",
// "Jobs for you") with neither of those signals is a job alert even when the message carries no jobs or links: the mail
// reader may leave them out of an alert whose copy reads like an interview request, and an empty jobs list must not
// turn it into a relay, which is marked seen and its jobs never staged (AI-1). Alert copy is Indeed's own wording only:
// "is hiring", "instant interview", "apply now" and "easily apply" are words an employer's relayed message uses too, so
// they are no alert signal, and a snippet that names "your application", an assessment to complete or a next step
// reads as a message about the application (QR1B-5). Indeed's own alert copy that names them is not: "because of your
// recent application to ...", "your Indeed application profile", "complete an Excel assessment before you apply"
// (QR2-10). Any other address there is a job alert only when the message has an alert's shape: a jobs array the mail reader filled or a link holding an Indeed job id
// (jk or vjk) in its links, anchors or text. Jobs parsed from the body do not count: the block parser reads any two-line paragraph of a
// reply ("Thanks for applying ...", "We would like to schedule an interview ...") as a job. Both repos route Indeed mail
// by this one rule.
const INDEED_RELAY_DOMAIN = /@(?:[a-z0-9-]+\.)*indeedemail\.com$/;
const INDEED_REPLY = /^reply-[^@]*@/;
const ALERT_SUBJECT = /\b(?:new jobs?|\d+\s+(?:new|more)\b(?!\s+messages?\b)|more new|jobs? (?:similar|based on|like|matching|for you|near you)|similar to your|hiring now|recommended (?:jobs?|for you))\b/i;
const APPLICATION_SUBJECT = /^\s*re:|\b(?:interview (?:request|invitation|invite)|wants to (?:interview|talk to|speak with|chat with|meet) you|your (?:[\w-]+\s+){0,5}?application|regarding your|(?:sent|replied to) you|new message from|message from (?:the )?(?:employer|recruiter|hiring))\b/i;
const APPLICATION_SNIPPET = /\b(?:(?<!\b(?:similar to|based on|like|matching|for|because of) )your (?:[\w-]+\s+){0,3}?application(?!\s+profile\b)|complete (?:the|an|your) (?:[\w-]+\s+)?assessment(?!\s+before you apply\b)|moved? you (?:to|forward to) the next (?:step|round|stage)|selected to move forward|invite you to (?:an? )?interview|wants to interview you|(?:available|availability) for (?:an? |the )?(?:phone screen|interview|call)|(?:schedule|set up|book) (?:an? |the |your )?(?:interview|phone screen|call|chat) with you|thanks? (?:you )?for (?:applying|your (?:application|interest))|(?:an? |the )phone screen|schedule your (?:interview|call)|regarding your application|sent you a message)\b/i;
const ALERT_COPY = /\b(?:directly from indeed|hiring event|(?:new|more) jobs?|jobs? (?:similar|based on|like|matching|for you|near you)|recommended (?:jobs?|for you))\b/i;
const MAX_RELAY_LINKS = 60;
export function indeedRelayed(message) {
  const address = senderAddress(message?.from);
  if (!INDEED_RELAY_DOMAIN.test(address)) return false;
  if (INDEED_REPLY.test(address)) return true;
  const subject = String(message.subject ?? '').slice(0, 300);
  const snippet = String(message.snippet ?? '').slice(0, 600);
  if (!ALERT_SUBJECT.test(subject) && (APPLICATION_SUBJECT.test(subject) || APPLICATION_SNIPPET.test(snippet))) return true;
  if (ALERT_SUBJECT.test(subject) || ALERT_COPY.test(subject) || ALERT_COPY.test(snippet)) return false;
  if (Array.isArray(message.jobs) && message.jobs.length) return false;
  const links = [
    ...(Array.isArray(message.links) ? message.links : []),
    ...(Array.isArray(message.anchors) ? message.anchors.map((a) => a?.href) : []),
    ...(String(message.text ?? '').match(/https?:\/\/\S+/g) ?? []),
  ].filter((l) => typeof l === 'string').slice(0, MAX_RELAY_LINKS);
  return !links.some((l) => jobIdFrom('indeed', l));
}

// Lines that are never a title, company or location: badges, buttons, pay, ratings, ages, counts, footers.
const NOISE = [
  /^(apply( now)?|easy apply|easily apply|quick apply|apply with (your )?(resume|profile).*|view (the )?job|view details|save( job)?|see (all|more)( \d+)?( new)? jobs?.*|see more|show more)$/i,
  /^(actively (recruiting|hiring)|be an early applicant|early applicant|promoted|new|new to you|responsive employer|urgently hiring|hiring multiple candidates|top applicant|in network|viewed|featured|sponsored|verified|recently posted)$/i,
  /^\d+\+?\s+(applicants?|connections?|alumni|school alumni).*$/i,
  /\b(alumni|connections?|people you know) (work|works) here\b/i,
  /^\$|\$\s?\d|\b\d+(\.\d+)?k\b.*\b(year|yr|hour|hr|est)|\b(per|an|a) (hour|year)\b|\(employer est\.?\)|\(glassdoor est\.?\)/i,
  /^(\d(\.\d)?\s*)?(★|\*)+\s*$|^\d\.\d$/,
  /^(\d+\s*(m|h|d|w|mo|min|mins|hour|hours|day|days|week|weeks|month|months)\+?( ago)?|today|yesterday|just (now|posted)|posted .*|\d+\+? days? ago|reposted .*)$/i,
];

// Header and footer lines. A phrase that never sits in a job title or company name may match anywhere in the line; a
// word that can (Privacy Analyst Intern, Help Center Operations Associate, Copyright Licensing Intern, New Jobs Program
// Coordinator, Sentinel Based Ventures) counts only in the shape a footer gives it: a line made of footer links alone
// (Privacy Policy | Help Center), "Copyright" followed by a year, a job count ("3 new jobs"), or a line that starts with
// "sent to" or "(jobs) based on your". A real job dropped here is lost for good, because the message is marked seen.
const HEADER_ANYWHERE = /job alert|jobs? (for you|match|matching|that match|near|recommended)|recommended (for you|jobs)|your (saved )?search|unsubscribe|manage (your )?(job )?alerts|notification settings|you are receiving|you received this|this (email|message) was|©|all rights reserved|download the app|get the app|view in browser|top job picks|jobs you may be interested in|\b(our|read the|see the|view the|visit the) (privacy|help center)\b/i;
// A footer line is footer links alone, in any separator ("Privacy Policy | Help Center", "Privacy Policy, Terms of
// Use", "Privacy and Terms", "Privacy Notice and Cookie Policy", "Privacy Policy Terms of Service" once spaces are
// squashed), optionally after the site's name ("Indeed Help Center").
const FOOTER_WORD = String.raw`(?:privacy(?: policy| statement| notice| center| settings)?|help(?: center)?|terms(?: (?:of (?:use|service)|and conditions))?|user agreement|cookie(?:s| policy)|accessibility|contact us|about)`;
const FOOTER_LINE = new RegExp(String.raw`^(?:(?:linkedin|indeed|glassdoor|handshake|ziprecruiter)\s+)?${FOOTER_WORD}(?:\s*(?:[|·•,&]|\band\b)?\s*${FOOTER_WORD})*$`, 'i');
const FOOTER_SHAPED = /^copyright\s+(\(c\)\s*)?(19|20)\d\d\b|^\d+\+? new jobs?\b|\b(are|see|view|with|has|have|found)\s+\d+\+? new jobs?\b|^new jobs? (for|in|near|from|at|that|matching|posted for|similar to)\b|^sent (to|from)\b|^(jobs? |roles? )?based on your\b|^learn why we included this\b/i;
const footerLinks = (line) => FOOTER_LINE.test(line);
const HEADER = { test: (line) => HEADER_ANYWHERE.test(line) || FOOTER_SHAPED.test(line) || footerLinks(String(line).trim()) };

const PLACE = /,\s*[A-Z]{2}\b|,\s*[A-Z][a-z]+|\bU\.?S\.?A?\.?$/;
const WORK_MODE = /\b(remote|hybrid|on-?site|united states|anywhere|nationwide)\b/i;
const LOCATIONISH = { test: (s) => PLACE.test(s) || WORK_MODE.test(s) };
// Job-type words Handshake and Indeed put beside the location.
const JOB_TYPE = /^(internship|intern|full[- ]time|part[- ]time|job|co-?op|fellowship|on-campus|contract|temporary|seasonal|entry level|new grad|apprenticeship)$/i;

// What a line says about the job beside its place.
const PERK = /^(?:(?:un)?paid(?: (?:internship|position|role))?|benefits)$/i;

const squash = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const cleanField = (s) => squash(s).replace(/[|;]/g, ',').slice(0, MAX_FIELD);
const isNoise = (line) => !line || NOISE.some((re) => re.test(line));
// A company line may end with its rating ("Acme 4.1", "Acme 4.1 ★").
const stripRating = (line) => line.replace(/\s+\d\.\d\s*(★|\*)?\s*$/, '').replace(/\s*(★|\*)+\s*$/, '').trim();

// Splits a "Company · Location" or "Company - Location" line when its right side reads as a location.
function splitPair(line) {
  for (const sep of [' · ', ' • ', ' | ', ' - ', ' – ']) {
    const at = line.indexOf(sep);
    if (at > 0) {
      const left = line.slice(0, at).trim();
      const right = line.slice(at + sep.length).trim();
      if (LOCATIONISH.test(right)) return { left, right };
    }
  }
  return null;
}

// A "Internship · Seattle, WA" line: { location, places }, location the first part that reads as a place, or '' when none
// does, and places every part that may name one ("Internship · Seattle, WA · London"), so the caller can tell that the
// location is not all of them. null for a line with no job type in it.
function locationOfTyped(line) {
  const parts = line.split(/\s+[·•|]\s+/).map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2 || !parts.some((p) => JOB_TYPE.test(p))) return null;
  const places = parts.filter((p) => !JOB_TYPE.test(p) && !PERK.test(p) && !isNoise(p));
  const location = places.find((p) => LOCATIONISH.test(p)) ?? '';
  return { location, places: location ? places : [] };
}

function readLocation(line) {
  return (line && locationOfTyped(line)) || { location: LOCATIONISH.test(line ?? '') ? line : '', places: [] };
}

// Company and location for the title at index i of the cleaned lines (noise already removed).
function around(site, lines, i) {
  if (site === 'glassdoor') {
    const company = i > 0 && !HEADER.test(lines[i - 1]) ? stripRating(lines[i - 1]) : '';
    return { company, ...readLocation(lines[i + 1]) };
  }
  const next = lines[i + 1] ?? '';
  const pair = splitPair(next);
  // "Acme - London, UK · Seattle, WA" splits at its last place, which leaves the first one beside the company.
  if (pair) return { company: stripRating(pair.left), location: pair.right, places: [splitPair(pair.left)?.right, pair.right].filter(Boolean) };
  const typed = locationOfTyped(next);
  if (typed !== null) return { company: '', ...typed };
  return { company: next && !HEADER.test(next) ? stripRating(next) : '', ...readLocation(lines[i + 2]) };
}

// places is set only when the mail names more than the one place location holds.
const withPlaces = (j, places) => {
  const all = [...new Set([j.location, ...places].map(cleanField).filter(Boolean))];
  return all.length > 1 ? { ...j, places: all } : j;
};

function job(site, { title, company, location, places = [], id }) {
  const jobId = /^[A-Za-z0-9_-]+$/.test(id ?? '') ? id : '';
  return withPlaces({ site, title: cleanField(title), company: cleanField(company), location: cleanField(location), jobId, url: jobId ? CANONICAL[site](jobId) : '' }, places);
}

const cleanLines = (text) => String(text ?? '').split(/\r?\n/).map(squash).filter((l) => !isNoise(l));

// Distinct job ids in link order.
function idsIn(site, links) {
  const seen = [];
  for (const href of links) {
    const id = jobIdFrom(site, href);
    if (id && !seen.includes(id)) seen.push(id);
  }
  return seen;
}

// With anchors: the first non-noise link text for each job id is its title; company and location come from the lines
// around that title in the body text.
function fromAnchors(site, text, anchors) {
  const lines = cleanLines(text);
  const titles = [];
  for (const a of anchors) {
    const id = jobIdFrom(site, a?.href);
    const title = squash(a?.text);
    if (!id || titles.some((t) => t.id === id) || isNoise(title) || HEADER.test(title) || title.length < 3) continue;
    titles.push({ id, title });
  }
  let from = 0;
  return titles.map(({ id, title }) => {
    let i = lines.indexOf(title, from);
    if (i === -1) i = lines.indexOf(title);
    if (i !== -1) from = i + 1;
    const near = i === -1 ? { company: '', location: '' } : around(site, lines, i);
    return job(site, { title, ...near, id });
  });
}

// Without anchors: blank-line blocks of two or more non-noise lines are jobs; a block whose first line reads like a
// header or footer is skipped. Ids pair by position only when there is exactly one per job.
function fromBlocks(site, text, links) {
  const blocks = String(text ?? '').split(/\r?\n\s*\r?\n/).map(cleanLines).filter((b) => b.length >= 2 && !HEADER.test(b[0]));
  const found = blocks.map((b) => {
    const t = site === 'glassdoor' ? 1 : 0;
    const near = around(site, b, t);
    return { title: b[t], ...near };
  }).filter((j) => j.title && j.company && !HEADER.test(j.title));
  const ids = idsIn(site, links);
  const paired = ids.length === found.length;
  return found.map((j, k) => job(site, { ...j, id: paired ? ids[k] : '' }));
}

/**
 * Parses one alert message. Returns { site, jobs, ids } where site is null for a sender that is not an alert site, a
 * reply Indeed relayed (indeedRelayed) or a LinkedIn application update (linkedinApplicationUpdate),
 * jobs is at most MAX_JOBS postings { site, title, company, location, jobId, url } with a title and a company (and places,
 * every place the mail names for the job, when location holds only the first of them), and ids
 * is how many distinct job ids the links carried (a count above jobs.length means some jobs could not be read).
 */
export function parseAlertEmail(message) {
  const site = alertSiteOf(message?.from);
  if (!site || indeedRelayed(message) || linkedinApplicationUpdate(message)) return { site: null, jobs: [], ids: 0 };
  const links = (Array.isArray(message.links) ? message.links : []).filter((l) => typeof l === 'string');
  const anchors = (Array.isArray(message.anchors) ? message.anchors : []).filter((a) => a && typeof a.href === 'string');
  const allLinks = [...links, ...anchors.map((a) => a.href)];
  const viaAnchors = anchors.length ? fromAnchors(site, message.text, anchors) : [];
  const jobs = (viaAnchors.some((j) => j.company) ? viaAnchors : fromBlocks(site, message.text, allLinks)).filter((j) => j.title && j.company);
  const unique = [];
  for (const j of jobs) {
    const key = j.jobId || `${j.company.toLowerCase()}|${j.title.toLowerCase()}`;
    const at = unique.findIndex((u) => (u.jobId || `${u.company.toLowerCase()}|${u.title.toLowerCase()}`) === key);
    if (at === -1) unique.push(j);
    else unique[at] = withPlaces(unique[at], [...(unique[at].places ?? []), j.location, ...(j.places ?? [])]);
  }
  return { site, jobs: unique.slice(0, MAX_JOBS), ids: idsIn(site, allLinks).length };
}
