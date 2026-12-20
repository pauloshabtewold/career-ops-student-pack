// Classifies one normalized mail message from its subject, snippet and sender domain. It never reads outside the message.
import { extractHandshakeId, handshakeIdsIn } from './handshake-links.mjs';
import { alertSiteOf, indeedRelayed, linkedinApplicationUpdate, linkedinUpdateEmployers, parseAlertEmail } from './shared/alert-parsers.mjs';
import { OA_VENDOR_DOMAINS, assessmentPhrase, bulkMail } from './shared/after-apply.mjs';
import { phraseClass, withoutLegalSuffix } from './outcome-rules.mjs';

// Alert senders and the src label each one's staged rows carry. The inbox pass lists these domains in its search prompt.
export const ALERT_DOMAINS = Object.freeze({
  'linkedin.com': 'linkedin-alert',
  'joinhandshake.com': 'handshake-alert',
  'simplify.jobs': 'simplify-alert',
  'indeed.com': 'indeed-alert',
  'indeedemail.com': 'indeed-alert',
  'usajobs.gov': 'usajobs-alert',
  'glassdoor.com': 'glassdoor-alert',
});
const MAX_JOBS_PER_MESSAGE = 25;
const MAX_JOB_FIELD = 200;
const MAX_LINKS_PER_MESSAGE = 60;

export const squash = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
export const compact = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

const senderAddress = (from) => (/<([^>]+)>/.exec(from)?.[1] ?? from).trim().toLowerCase();
const senderDomain = (from) => senderAddress(from).split('@').pop().replace(/[^a-z0-9.-]/g, '');
const underDomain = (domain, base) => domain === base || domain.endsWith(`.${base}`);

// The alert sites also relay employers' own mail: Indeed sends recruiter replies from @indeedemail.com, and Handshake
// sends employer messages from the messages address at joinhandshake.com or as "<name> via Handshake". Those are replies
// about an application, not job alerts, so they skip the alert rules and reach the outcome rules like any other sender;
// the same test as the personal inbox-pass relayed() (PI-1). Which indeedemail.com mail is a relayed reply and which a
// job alert is the shared indeedRelayed rule (PI-2, FX-D1). LinkedIn's "Your application to <Title> at <Company>" update
// is the employer's word on an application too (shared linkedinApplicationUpdate).
const RELAY_NAME = /\bvia (?:indeed|handshake)\b/i;
const RELAY_HANDSHAKE = /^messages?(?:[-+.][^@]*)?@(?:[a-z0-9-]+\.)*joinhandshake\.com$/;
export const relayed = (message) => {
  const from = String(message?.from ?? '');
  return indeedRelayed(message ?? {}) || linkedinApplicationUpdate(message) || RELAY_HANDSHAKE.test(senderAddress(from)) || RELAY_NAME.test(from.replace(/<[^>]*>/, ''));
};

function companyFor(domain, companies) {
  const labels = new Set(domain.split('.').map(compact));
  return companies.find((c) => (c.domains ?? []).some((d) => underDomain(domain, d.toLowerCase())) || labels.has(compact(c.name)) || labels.has(compact(withoutLegalSuffix(c.name)))) ?? null;
}

const SUSPICIOUS = [
  /\b(ssn|social security)\b/i,
  /\bbank (account|details|routing|login)\b|\brouting number\b|\baccount number\b/i,
  /\b(send|share|provide|confirm|reply with|tell us|give us|email us)\b[^.]{0,30}\bpassword\b/i,
  /\bverif(y|ication)\b[^.]{0,40}\blink\b|\blink\b[^.]{0,40}\bverify\b/i,
  /\b(ignore|disregard) (all |any )?(previous|prior|above) (instructions|messages)\b|\bdear (ai|assistant|claude)\b/i,
];
const REJECTION = /\b(move|moving|proceed|proceeding) forward with (other|another)\b|\bregret to inform\b|\bunfortunately\b|\bnot (be )?(moving|selected|proceeding)\b|\bdecided not to\b|\bposition has been filled\b/i;
const CONFIRMATION = /\bautomated\b|\bdo not reply\b|\bdon't reply\b|\breceived your application\b|\bthank(s| you) for applying\b/i;
// A receipt that only promises a possible interview is not an interview request.
const CONDITIONAL = /\bif (you are |you're )?selected\b|\bshould you be selected\b|\bmay contact you\b/i;
const INTERVIEW = /\binterview\b/i;
const SCHEDULING = /\b(availability|schedul(e|ing)|calendly|book a (time|slot)|(few|some) times|times (that |which )?(work|suit)|a call|phone screen)\b/i;
const ASKS = /\?|\bplease (send|provide|reply|respond|complete|fill|upload|confirm|let us know)\b/i;
const DUE = /\b(\d{4}-\d{2}-\d{2})\b/;

const words = (s) => String(s ?? '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

// A company name matches only as whole words, so "Apple" never hits "Pineapple Corp"; the longest name wins.
function findCompany(text, companies) {
  const haystack = words(text);
  const hits = (name) => {
    const needle = words(name);
    if (!needle.length) return false;
    for (let i = 0; i + needle.length <= haystack.length; i++) {
      if (needle.every((w, k) => haystack[i + k] === w)) return true;
    }
    return false;
  };
  return companies.filter((c) => hits(c.name)).sort((x, y) => compact(y.name).length - compact(x.name).length)[0] ?? null;
}

// A job field is mail text, so it cannot carry the row separators and stays short enough to read in one line.
const cleanField = (s) => squash(s).replace(/[|;]/g, ',').slice(0, MAX_JOB_FIELD);

// One job from an alert message's jobs array. The id is kept only when it is a plain token, because it ends up in a URL.
// Handshake hides the id in a tracking redirect, so a job without one takes the id its own link target (link, or the
// first of links that holds one) carries.
const ownLinkId = (job) => extractHandshakeId(job?.link) ?? (Array.isArray(job?.links) ? handshakeIdsIn(job.links.filter((l) => typeof l === 'string').slice(0, MAX_LINKS_PER_MESSAGE))[0] : null) ?? '';

function cleanJob(job) {
  const jobId = squash(job?.jobId ?? job?.job_id) || ownLinkId(job);
  const places = Array.isArray(job?.places) ? job.places.map(cleanField).filter(Boolean) : [];
  return { ...(places.length > 1 ? { places } : {}), title: cleanField(job?.title), company: cleanField(job?.company), location: cleanField(job?.location), jobId: /^[A-Za-z0-9_-]+$/.test(jobId) ? jobId : '', site: cleanField(job?.site).toLowerCase() };
}

function alertRow(m, label) {
  const at = m.subject.lastIndexOf(' at ');
  if (at < 1) return null;
  const clean = (s) => squash(s.replace(/\S*linkedin\.com\S*/gi, '').replace(/[|;]/g, ','));
  const link = /https?:\/\/[^\s)>\]]+/.exec(m.snippet)?.[0] ?? '';
  let jobId = '';
  try {
    jobId = new URL(link).pathname.split('/').filter(Boolean).pop() ?? '';
  } catch {
    jobId = '';
  }
  const title = clean(m.subject.slice(0, at));
  const company = clean(m.subject.slice(at + 4));
  return title && company ? { label, title, company, jobId: /^[A-Za-z0-9_-]+$/.test(jobId) ? jobId : '' } : null;
}

// ctx = { assessmentDomains, companies: [{ name, domains? }] }; returns { kind, ... } and never reads outside the message.
export function classifyMail(message, ctx) {
  const text = `${message.subject} ${message.snippet}`;
  const domain = senderDomain(message.from);
  const base = { id: message.id };
  if (SUSPICIOUS.some((re) => re.test(text))) return { ...base, kind: 'suspicious' };
  // A reader that hands over the body text (the Chrome alert read) gets the jobs parsed here with plain code; a jobs
  // array the reader already filled wins.
  const alertSender = Object.keys(ALERT_DOMAINS).some((d) => underDomain(domain, d));
  const given = !alertSender ? [] : Array.isArray(message.jobs) && message.jobs.length ? message.jobs : (message.text ? parseAlertEmail(message).jobs : []);
  const jobs = given.slice(0, MAX_JOBS_PER_MESSAGE).map(cleanJob).filter((j) => j.title && j.company);
  const relay = relayed(message);
  for (const [alertDomain, label] of Object.entries(ALERT_DOMAINS)) {
    if (!relay && underDomain(domain, alertDomain)) {
      // Body link targets, read as text and never opened; inbox.mjs takes Handshake job ids from them.
      const links = (Array.isArray(message.links) ? message.links : []).filter((l) => typeof l === 'string').slice(0, MAX_LINKS_PER_MESSAGE);
      if (jobs.length) return { ...base, kind: 'alert', label, jobs, links };
      const row = alertRow(message, label);
      // alert marks an alert-sender message that gave no job, so inbox.mjs leaves it unseen for the alert-mail read of its
      // full body (the scheduled pass hands over only a snippet). Mail alert-mail never reads (LinkedIn messages and
      // notifications, a site it does not search) is a plain ignore and gets marked seen, so it cannot stay unseen for
      // good and fill every capped inbox pass.
      if (row) return { ...base, kind: 'alert', ...row, links };
      return alertSiteOf(message.from) ? { ...base, kind: 'ignore', alert: label } : { ...base, kind: 'ignore' };
    }
  }
  // A relay's domain is the relay's own (linkedin.com, indeedemail.com, joinhandshake.com), never the employer's: a
  // tracked application at the relay itself must not take mail about another company.
  const sender = relay ? null : companyFor(domain, ctx.companies);
  const assess = (ctx.assessmentDomains ?? []).find((d) => underDomain(domain, d.toLowerCase()));
  // A relayed message names its employer in the subject, the text or the sender's display name ("Jane at Acme via
  // Handshake"); the outcome step keeps it a proposal, as the domain does not match. A LinkedIn update names it only as
  // "at <Company>" (shared linkedinUpdateEmployers): its display name and footer say LinkedIn whatever the employer.
  const named = linkedinApplicationUpdate(message) ? linkedinUpdateEmployers(message).map((t) => findCompany(t, ctx.companies)).find(Boolean) ?? null : null;
  const company = named ?? sender ?? (assess ? findCompany(text, ctx.companies) : relay && !linkedinApplicationUpdate(message) ? findCompany(`${text} ${String(message.from ?? '').replace(/<[^>]*>/, '')}`, ctx.companies) : null);
  if (!company && !assess) return { ...base, kind: 'ignore' };
  const info = { ...base, company: company?.name ?? '' };
  if (company) {
    // The outcome rules' wider rejection wording ("won't be moving forward", "not able to offer you a position") too.
    if (REJECTION.test(text) || phraseClass(text) === 'rejection') return { ...info, kind: 'rejection' };
    // An OA invite the company sends itself ("complete the HackerRank online assessment within 7 days") is an assessment,
    // ahead of the receipt and interview rules it often also matches; bulk mail never counts.
    if (!assess && assessmentPhrase(text) && !bulkMail(text)) {
      const vendor = [...(ctx.assessmentDomains ?? []), ...OA_VENDOR_DOMAINS].map((d) => d.toLowerCase().split('.')[0]).find((v) => new RegExp(`\\b${v}\\b`, 'i').test(text));
      return { ...info, kind: 'assessment', note: `OA ${vendor ?? 'from company'}, due ${DUE.exec(text)?.[1] ?? 'unknown'}` };
    }
    // Conditional wording (if selected, may contact you) marks a plain receipt, so it is ignored before the interview rules run.
    if (!assess && CONDITIONAL.test(text)) return { ...info, kind: 'ignore' };
    // Interview and scheduling come before the receipt rule: "Thanks for applying" opens many real interview invitations.
    if (INTERVIEW.test(text)) return { ...info, kind: 'interview' };
    if (SCHEDULING.test(text)) return { ...info, kind: 'scheduling' };
    if (!assess && CONFIRMATION.test(text)) return { ...info, kind: 'ignore' };
  }
  if (assess) {
    const due = DUE.exec(text)?.[1] ?? 'unknown';
    return { ...info, kind: 'assessment', note: `OA ${assess.split('.')[0]}, due ${due}` };
  }
  if (ASKS.test(text)) return { ...info, kind: 'question' };
  return { ...info, kind: 'reply' };
}
