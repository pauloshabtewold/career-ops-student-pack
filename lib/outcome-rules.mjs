// Outcome mail rules: rejection, interview and offer phrases plus a sender-domain match to the tracked company. A row
// changes on its own only when the phrase rule and the sender domain agree; anything else is a proposal for the student.
// A row changes only when the agent class, the rule and the domain all agree. Lever T7 decides which mail the agent
// sees: off (default) every outcome-candidate mail; on, only mail the rule and the domain would set (the rest stays a
// proposal with no model call). Unclear mail is a proposal on both paths, and so is bulk mail (a newsletter or
// talent-community mail with interview or offer wording): lib/shared/after-apply.mjs bulkMail decides that.
// The assessment class: an online-assessment invite sets Assessment when the company sends it, or an OA vendor sends it
// and names the tracked company as whole words (a vendor is a relay, never the company by itself).
// plainReply is the phrase half of the Responded guard (OD-09): scripts/inbox.mjs sets Responded on a company reply only
// when this rule, a person's sender on the company's domain, an exact role match on an Applied row and the agent's
// `reply` class all agree; a receipt, auto-reply, role-mailbox sender, closure or cut-off snippet stays a proposal.
import { OA_VENDOR_DOMAINS, assessmentPhrase, bulkMail } from './shared/after-apply.mjs';
import { companyDomain } from './shared/email-address.mjs';
import { isAggregator } from './shared/likelihood.mjs';
import { linkedinApplicationUpdate } from './shared/alert-parsers.mjs';

export const OUTCOMES = Object.freeze({ rejection: 'Rejected', assessment: 'Assessment', interview: 'Interview', offer: 'Offer' });

const RULES = [
  ['offer', /\b(pleased|happy|delighted|excited) to (extend|offer)\b|\boffer letter\b|\bjob offer\b|\bformal offer\b/i],
  ['rejection', /\bregret to inform\b|\b(move|moving|proceed|proceeding) forward with (other|another)\b|\bnot (be )?(moving|selected|proceeding)\b|\bdecided not to\b|\bposition has been filled\b|\bunfortunately\b[^.]{0,60}\b(not|other candidates)\b/i],
  ['assessment', { test: (t) => assessmentPhrase(t) }],
  ['interview', /\b(invite|invitation|like) (you )?to (an |a )?(interview|phone screen|video call)\b|\bschedule (an |a |your )?(interview|call)\b|\binterview (availability|invitation)\b/i],
  // Common wording the first rule misses: "we won't be moving forward with your application", "not able to offer you a
  // position", "the role has been filled", "candidates whose experience more closely matches". It runs after the assessment and interview rules,
  // so an invite that also reads "unable to move forward with the interview" stays an invite.
  ['rejection', /\b(won['\u2019]?t|will not|wouldn['\u2019]?t|would not|cannot|can['\u2019]t|unable to|not able to)\s+(be\s+)?(moving|move|proceeding|proceed|progressing|progress|going|go)\s+forward\b|\b(not|unable|cannot|can['\u2019]t|won['\u2019]?t)\s+(be\s+)?(able\s+)?(to\s+)?(offer|extend)\s+(you\s+)?(a|an|the)\s+(position|role|offer|internship|job)\b|\bdecided\s+to\s+(move|go)\s+(forward|ahead)\s+with\s+(other|another|a different)\b|\b(position|role|opening|job|internship)\s+(has|had)\s+been\s+filled\b|\b(pursue|pursuing|proceed with|proceeding with)\s+(other|another|different)\s+(candidates?|applicants?)\b|\bcandidates?\s+whose\s+(experience|background|skills|qualifications)\s+(more\s+closely|better)\s+(match|matches|align|aligns|fit|fits)\b|\b(candidates?|applicants?)\s+(who|that)\s+(more\s+closely|better)\s+(match|matches|align|aligns|fit|fits)\b/i],
  // Invites the first interview rule misses: "move you forward to the next round of interviews", "invite you to a final
  // round interview". Checked after the rejection rules and never with a negation before it ("we won't be moving you
  // forward to the next round"), which reads as a rejection or stays unclassified.
  ['interview', { test: (t) => NEXT_ROUND.test(t ?? '') && !NOT_FORWARD.test(t ?? '') }],
];
const NEXT_ROUND = /\b(next|final|second|third|onsite|on-site)[- ]round (of )?interviews?\b|\bfinal[- ]round\b[^.]{0,40}\binterview|\bmove you (forward|ahead) to (the )?(next|final) (round|stage|step)\b/i;
const NOT_FORWARD = /\b(not|n['\u2019]t|unable|cannot|no longer)\b[^.]{0,40}\b(move|moving|advance|advancing|proceed|proceeding|forward|next round|final round)\b/i;
const CONDITIONAL = /\bif (you are |you're )?selected\b|\bshould you be selected\b|\bmay contact you\b/i;

const ADDRESS = /[^\s<>"',;:()[\]]+@([a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi;
const HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;
// Two-part public suffixes, and the reserved test domains (RFC 2606/6761), which real mail never comes from and which act
// as a suffix in fixtures (recruiting@northwindrobotics.example.com).
const TWO_PART = new Set(['co.uk', 'ac.uk', 'org.uk', 'gov.uk', 'ltd.uk', 'plc.uk', 'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au', 'co.nz', 'org.nz', 'ac.nz', 'co.jp', 'ac.jp', 'co.in', 'ac.in', 'co.kr', 'co.za', 'com.br', 'com.mx', 'com.cn', 'com.sg', 'com.hk', 'com.tw', 'com.tr', 'co.il', 'ac.il', 'com.ar', 'example.com', 'example.org', 'example.net']);
// ATS and mailbox domains send for many companies, so a company name in front of them never proves the sender.
const RELAYS = new Set(['greenhouse.io', 'greenhouse-mail.io', 'lever.co', 'ashbyhq.com', 'myworkday.com', 'workday.com', 'smartrecruiters.com', 'icims.com', 'jobvite.com', 'taleo.net', 'successfactors.com', 'bamboohr.com', 'workable.com', 'breezy.hr', 'recruitee.com', 'jazzhr.com', 'applytojob.com', 'eightfold.ai', 'paradox.ai', 'joinhandshake.com', 'linkedin.com', 'indeed.com', 'ziprecruiter.com', 'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'yahoo.com', 'icloud.com']);
const MIN_NAME = 4;
// Rejection-like wording no phrase rule needs to match. It only ever turns ATS-relayed mail into a proposal (relayHint),
// never a status change, so it may be broad.
const REJECTION_HINT = /\bunfortunately\b|\bregret\b|\bnot (be )?(moving|selected|proceeding|progressing|able|going)\b|n['\u2019]t be (moving|proceeding|progressing|going)\b|\b(other|another) (candidates?|applicants?)\b|\bfilled\b|\bdecided\b|\bdifferent direction\b|\bnot (a|the right) (fit|match)\b|\bnot to (proceed|move|continue)\b|\bno longer (considering|under consideration|being considered)\b/i;
// The ATS relays a rejection may come from and still set Rejected (a low-harm, reversible status): only when the mail
// names the tracked company as whole words in the sender's display name or the subject, the inbox step picks exactly one
// tracker row and the agent class agrees. Every other relay stays a proposal.
export const REJECTION_RELAYS = Object.freeze(['greenhouse.io', 'greenhouse-mail.io', 'lever.co', 'ashbyhq.com', 'myworkday.com', 'workday.com', 'icims.com', 'smartrecruiters.com']);

// A plain reply is a person at the company writing back with none of this: a receipt or no-reply sender, a filled or
// closed role, outcome or farewell wording the outcome rules miss, scheduling, an OA or offer word, or a question (the
// question kind in lib/mail-classify.mjs).
const NOT_PLAIN = [
  /\bautomated\b|\bdo not reply\b|\bdon't reply\b|\breceived your application\b|\bthank(s| you) for (applying|your application|your interest|submitting your application)\b|\b(taking|take) the time to apply\b|\bunsubscribe\b/i,
  /\bautomatic reply\b|\bauto-?reply\b|\bout of (the )?office\b|\bon (parental |medical |annual )?leave\b|\baway from (the office|my desk|email)\b/i,
  /^\s*auto:|\btravell?ing\b|\blimited access\b|\bout until\b/im,
  /\b(been|was|is|are) (now )?(filled|closed)\b|\bfilled the (position|role)\b|\bno longer (available|open|accepting|considering|being considered|hiring)\b|\b(cancell?ed|withdrawn|on hold)\b/i,
  /\b(paused|pausing|pause on|pause in) hiring\b|\bhiring (freeze|pause)\b|\bfreeze\b/i,
  /\bunfortunately\b|\bregret\b|\bdecision\b|\bother candidates?\b|\banother (candidate|applicant)\b|\bother applicants?\b|\bnot be (progressing|pursuing|continuing|moving)\b|\bdifferent direction\b|\b(best|good) of luck\b|\bgood luck\b|\bwish you (the best|luck|success|well)\b|\bon file\b|\bfuture (opportunities|openings|roles|positions)\b/i,
  /\bsomeone else\b|\binternal candidate\b|\b(selected|chosen|hired)\b|\ball the best\b|\bwishing you\b/i,
  /\binterview\b|\bavailability\b|\bschedul(e|ing)\b|\bcalendly\b|\bbook a (time|slot)\b|\bphone screen\b|\bcall\b|\bcalendar\b|\bzoom\b|\bmeet\b|\bchat\b/i,
  /\boffer\b|\bassessment\b|\bcoding challenge\b|\btake-?home\b/i,
  /\?|\bplease (send|provide|reply|respond|complete|fill|upload|confirm|let us know)\b/i,
  // One broad net for negative, outcome-shaped or call-shaped wording the phrases above keep missing ("won't be moving
  // forward", "not the right fit", "talk by phone"): a plain "I passed your resume on" has none of these words, and a
  // word caught here only turns a set into a proposal.
  /\bnot\b|n['\u2019]t\b|\bno\b|\bsorry\b|\bunfortunately\b|\bfit\b|\b(move|moving|go|going|went|gone) (forward|ahead) with\b|\bpursu(e|ing)\b|\bdifferent\b|\binstead\b|\bothers?\b|\bphone\b|\bcall\b|\btalk\b|\bconnect\b|\bspeak\b|\bschedule\b/i,
];
// Role mailboxes send receipts, rejections and bulk mail; a plain reply comes from a person's own address.
const ROLE_SENDER = /^(careers?|jobs?|recruiting|recruitment|talent|hr|hiring|apply|applications?|notifications?)([._+-]|$)|no-?reply|do-?not-?reply/i;
// The connector saves only the Gmail snippet (about 200 characters), so a reply whose verdict falls past the cut reads as
// plain: text this long, or text that stops mid-sentence, is never taken as a plain reply.
const SNIPPET_NEAR = 180;
const SENTENCE_END = /([.!]|[.!]["'\u201d\u2019)])$/;
// "Best, Rae": the comma and the capital keep a cut "I wanted to thank you for" from reading as a sign-off.
const SIGN_OFF = /\b(?:[Bb]est|[Tt]hanks|[Tt]hank you|[Rr]egards|[Cc]heers|[Ss]incerely),\s+[A-Z][A-Za-z.'-]*(\s+[A-Z][A-Za-z.'-]*)?$/;
const CUT = /(\.\.\.|\u2026)$/;
const bodyOf = (mail) => String(mail.text ?? mail.body ?? mail.snippet ?? '').replace(/\s+/g, ' ').trim();
const cutOff = (mail) => {
  const body = bodyOf(mail);
  return body.length >= SNIPPET_NEAR || CUT.test(body) || !(SENTENCE_END.test(body) || SIGN_OFF.test(body));
};

// The sender's domain from a strictly parsed address: the last <local@domain> in angle brackets, else the last bare
// local@domain; '' when the header holds no address (a bracket without an @ is never taken as a domain).
function domainOf(from) {
  const text = String(from ?? '');
  const bracketed = [...text.matchAll(/<([^<>]*)>/g)].map((m) => m[1].trim()).filter((v) => v.includes('@'));
  const source = bracketed.length ? bracketed.at(-1) : text;
  const all = [...source.matchAll(ADDRESS)];
  const domain = all.length ? all.at(-1)[1].toLowerCase() : '';
  return HOST.test(domain) ? domain : '';
}

// The local part of the sender address, parsed like domainOf; '' when the header holds no address.
function localOf(from) {
  const text = String(from ?? '');
  const bracketed = [...text.matchAll(/<([^<>]*)>/g)].map((m) => m[1].trim()).filter((v) => v.includes('@'));
  const all = [...(bracketed.length ? bracketed.at(-1) : text).matchAll(ADDRESS)];
  return all.length ? all.at(-1)[0].split('@')[0].toLowerCase() : '';
}

// { label, registrable } of a host: the label directly left of the public suffix and that label plus the suffix.
function registrableOf(domain) {
  const labels = domain.split('.');
  const two = labels.length >= 3 && TWO_PART.has(labels.slice(-2).join('.'));
  const size = two ? 3 : 2;
  if (labels.length < size) return { label: '', registrable: '' };
  return { label: labels.at(-size), registrable: labels.slice(-size).join('.') };
}
const compact = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const companyOf = (company) => (typeof company === 'string' ? { name: company } : (company ?? {}));
const words = (s) => String(s ?? '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

// Outcome class of a mail phrase; null for conditional wording or no matching rule.
export function phraseClass(text) {
  if (CONDITIONAL.test(text ?? '')) return null;
  return RULES.find(([, re]) => re.test(text ?? ''))?.[0] ?? null;
}

// The mail reads as a plain reply: no outcome phrase rule, no bulk or conditional wording, a person's sender address (no
// role mailbox or no-reply address), none of the NOT_PLAIN wording, and a text that is not cut off. It never proves the
// sender is the company's; domainMatches does that.
export function plainReply(mail) {
  const text = `${mail.subject ?? ''}\n${mail.text ?? mail.body ?? mail.snippet ?? ''}`;
  const local = localOf(mail.from);
  if (!local || ROLE_SENDER.test(local) || phraseClass(text) || CONDITIONAL.test(text) || bulkMail(text) || cutOff(mail)) return false;
  return !NOT_PLAIN.some((re) => re.test(text));
}

// The sender domain belongs to the company: it equals or sits under one of the company's listed domains, or its
// registrable label (the one left of the public suffix) equals the company name with spaces and punctuation removed, for
// names of at least MIN_NAME characters. A company label anywhere else (northwind.evil.com, northwind.greenhouse.io) and
// any ATS or mailbox relay never match. company is the tracked name or { name, domains }.
export function domainMatches(from, company) {
  const c = companyOf(company);
  const domain = domainOf(from);
  if (!domain || !c.name) return false;
  const { label, registrable } = registrableOf(domain);
  if (!registrable) return false;
  // The name as tracked and without a trailing legal form: "Acme Robotics Inc." matches acmerobotics.com, and "Ghostly
  // Co" still matches ghostlyco.com.
  const names = [...new Set([compact(c.name), compact(withoutLegalSuffix(c.name))])].filter((n) => n.length >= MIN_NAME);
  if (RELAYS.has(registrable) && !names.includes(compact(label))) return false;
  // A listed domain that is itself an ATS, mailbox or OA-vendor relay is never the company's.
  const listed = (c.domains ?? []).map((d) => String(d).trim().toLowerCase()).filter((d) => HOST.test(d) && !relayDomain(d));
  if (listed.some((d) => domain === d || domain.endsWith(`.${d}`))) return true;
  return names.includes(compact(label));
}

// Trailing legal-form words (Inc, LLC, Corp, Ltd, Co, ...) a tracked name may carry and a mail domain never does:
// "Acme Robotics Inc." is acmerobotics.com. At least one word is always kept.
const LEGAL_SUFFIX = new Set(['inc', 'incorporated', 'llc', 'llp', 'lp', 'ltd', 'limited', 'corp', 'corporation', 'co', 'company', 'plc', 'gmbh', 'ag']);
export function withoutLegalSuffix(name) {
  const parts = String(name ?? '').trim().split(/[\s,]+/).filter(Boolean);
  while (parts.length > 1 && LEGAL_SUFFIX.has(parts.at(-1).toLowerCase().replace(/[^a-z]/g, ''))) parts.pop();
  return parts.join(' ');
}

const relayDomain = (d) => {
  const { registrable } = registrableOf(d);
  return RELAYS.has(registrable || d) || OA_VENDOR_DOMAINS.some((v) => d === v || d.endsWith(`.${v}`));
};

/**
 * companyDomains(text) -> the employer domains named by the URLs in text (a tracker row: its URL column and notes), for
 * domainMatches' listed domains: the registrable domain of each employer-owned host (shared email-address.mjs
 * companyDomain, which already drops ATS and job-board hosts), leaving out aggregators and every ATS, mailbox and
 * OA-vendor relay. A careers site on a brand domain (metacareers.com) then matches mail from that domain without the
 * name having to equal it.
 */
export function companyDomains(text) {
  const out = new Set();
  for (const [url] of String(text ?? '').matchAll(/https?:\/\/[^\s|()<>\[\]"']+/gi)) {
    if (isAggregator(url)) continue;
    const d = companyDomain(url);
    if (d && !relayDomain(d)) out.add(d);
  }
  return [...out];
}

// The tracked company named in the text as whole words (the longest name wins), or null. A mail from another domain
// that names a tracked company can only become a proposal, so this never changes a row by itself.
export function companyInText(text, companies) {
  const hay = words(text);
  const hits = (name) => {
    const needle = words(name);
    if (!needle.length) return false;
    for (let i = 0; i + needle.length <= hay.length; i++) if (needle.every((w, k) => hay[i + k] === w)) return true;
    return false;
  };
  return companies.filter((c) => hits(c.name)).sort((x, y) => compact(y.name).length - compact(x.name).length)[0] ?? null;
}

// A rejection relayed by a known ATS that names the company in the sender's display name or the subject.
export function relayNamesCompany(mail, company) {
  const domain = domainOf(mail?.from);
  if (!domain || !REJECTION_RELAYS.includes(registrableOf(domain).registrable)) return false;
  const display = String(mail.from ?? '').replace(/<[^>]*>/g, ' ').replace(ADDRESS, ' ');
  return companyInText(`${display} ${mail.subject ?? ''}`, [companyOf(company)]) !== null;
}

// The sender is one of the ATS relays a rejection comes through (REJECTION_RELAYS).
export function relaySender(from) {
  const domain = domainOf(from);
  return Boolean(domain) && REJECTION_RELAYS.includes(registrableOf(domain).registrable);
}

// ATS-relayed mail with rejection-like wording that no phrase rule matched: never set, never dropped, always a proposal.
export const relayHint = (mail, text) => relaySender(mail?.from) && REJECTION_HINT.test(String(text ?? ''));

const underDomain = (domain, base) => Boolean(domain) && Boolean(base) && (domain === base || domain.endsWith(`.${base}`));
const vendorSender = (from) => {
  const d = domainOf(from);
  return OA_VENDOR_DOMAINS.some((v) => d === v || d.endsWith(`.${v}`));
};

/**
 * Decides one outcome-candidate mail. mail = { from, subject, snippet or text }, company = the tracked name or
 * { name, domains? }. classify(mail) is the agent classifier (async, resolves rejection|assessment|interview|offer|reply|unclear, or null
 * when the call failed); t7On picks the order. Returns { status } to apply, { proposal } for the student, or { none: true }.
 * A reply answer here only ever yields a proposal; scripts/inbox.mjs applyReply is the one path that sets Responded.
 */
export async function decideOutcome(mail, company, { t7On = false, classify = null, assessmentDomains = [] } = {}) {
  const text = `${mail.subject ?? ''} ${mail.text ?? mail.snippet ?? ''}`;
  const rule = phraseClass(text);
  const relay = rule === 'rejection' && !domainMatches(mail.from, company) && relayNamesCompany(mail, company);
  const vendor = vendorSender(mail.from) || (assessmentDomains ?? []).some((d) => underDomain(domainOf(mail.from), String(d).toLowerCase()));
  // A LinkedIn application update is relayed from linkedin.com whatever the employer, so its sender never agrees with
  // the company and its outcome stays a proposal.
  const domain = !linkedinApplicationUpdate(mail) && (domainMatches(mail.from, company) || relay || (rule === 'assessment' && vendor && companyInText(text, [companyOf(company)]) !== null));
  const hint = !rule && relayHint(mail, text) ? { proposal: OUTCOMES.rejection, kind: 'rejection', by: 'relay-hint' } : null;
  if (rule && bulkMail(text)) return { proposal: OUTCOMES[rule], kind: rule, by: 'bulk' };
  // T7 on skips the agent only for mail that stays a proposal anyway; a set always needs the agent too.
  if (t7On && !(rule && domain)) return rule ? { proposal: OUTCOMES[rule], kind: rule, by: 'rules' } : (hint ?? { none: true });
  const agent = classify ? await classify(mail) : null;
  if (rule && domain && agent === rule) return { status: OUTCOMES[rule], kind: rule, by: relay ? 'relay' : 'agreement' };
  const seen = rule ?? (OUTCOMES[agent] ? agent : null);
  return seen ? { proposal: OUTCOMES[seen], kind: seen, by: 'disagreement' } : (hint ?? { none: true });
}
