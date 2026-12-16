#!/usr/bin/env node
// The daily outreach plan (plan: "Outreach on LinkedIn and email"). Outreach runs every day until every company a week
// of applications reaches has a contact, and warms the companies ranked 11 to 50 in the application queue. For each
// target company it picks contacts in order (someone the student knows, university recruiters, alumni engineers,
// early-career engineers, a hiring manager only when the posting names one; moderately weak ties first) from
// data/contacts-found.tsv (written by contact-search.mjs), and drafts:
//   - a LinkedIn connection request with no note, for a new contact (one engineer per company on LinkedIn);
//   - a same-day LinkedIn warm opener to an accepted contact at a company applied to today (role title, no job id, no ask);
//   - a referral ask by job id once outreach-state recommends it (two exchanges; warm-up openers asking advice stay
//     with outreach-drafts.mjs);
//   - a first email to a university or technical recruiter whose address was sourced (50 to 100 words, short subject, plain text,
//     no link or attachment, only the LinkedIn URL in the signature), on the recipient's weekday morning;
//   - an email asking the recruiter to link a referral that came after the application, by job id (code-written).
// The LinkedIn daily budget goes half to today's applications and half to warm-up; LinkedIn sends are spread through the
// day and emails get the recipient's morning (not_before on each item; budget.mjs makes an approved item wait for it).
// The model writes bodies only, one call per company, from cv.md and article-digest.md; code checks the shape
// (lib/shared/outreach-text.mjs) and the facts (lib/shared/locked-facts.mjs) and asks once more, then holds the draft.
// Every item goes into a batch in data/batches/ for the student's approval; this script sends nothing.
// Usage: outreach-day.mjs [--queue FILE.json] [--dry-run] [--source session|scheduled] [--root R] [--data-dir D] [--today YYYY-MM-DD] [--json]
//   --queue: a JSON list of { company, title, url, notes?, posted_days? } in queue order (default: rank-queue.mjs).
// Exit codes: 0 done (also when nothing was due), 2 usage.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as yaml from 'js-yaml';
import { readActionLog } from '../lib/action-log.mjs';
import { UsageError, isMain, parseArgs, runCli } from '../lib/args.mjs';
import { listBatches, readBatch, writeBatches } from '../lib/batch-file.mjs';
import { createClock } from '../lib/clock.mjs';
import { companyKey } from '../lib/company-key.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { runHeadless } from '../lib/headless.mjs';
import { readActiveStyles, readLessons, readStyles, recordStyles } from '../lib/outreach-lessons.mjs';
import { closedStage, contactRecords, holdsCompany, interviewerSet, isInterviewer, inviteAccepted, lastChannel, lower, releaseDaysOf, nextAction, readInterviewStore, withPendingSends } from '../lib/outreach-state.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { parsePipeline } from '../lib/pipeline-md.mjs';
import { load as loadJd } from '../lib/jd-store.mjs';
import { appendTsv, readTsv } from '../lib/tsv.mjs';
import { checkBullet, problemText } from '../lib/shared/locked-facts.mjs';
import { resolveZone } from '../lib/shared/local-day.mjs';
import { emailNotBefore, jobIdOf, linkedinKind, outreachAhead, pickStyle, rankContacts, schoolFromCv, splitBudget, spreadTimes, warmTargets } from '../lib/shared/outreach-plan.mjs';
import { DEFAULT_TEMPLATES, OUTREACH_STYLES, STYLE_IDS, TEMPLATES_FILE, assembleEmail, assembleLinkedIn, checkEmail, checkLinkedIn, contactNameProblem, draftPrompt, messageFeatures, parseDrafts, parseTemplates, referralAskFrame, referralLinkEmail, signature } from '../lib/shared/outreach-text.mjs';
import { isStopRequest } from '../lib/shared/reply-watch.mjs';
import { ONE_SAMPLE_NOTE, SOURCES, companyDomain, websiteDomain } from '../lib/shared/email-address.mjs';
import { effectiveLimits } from './budget.mjs';
import { harvestRoleInboxes, harvestSamples, readRoleInboxes, resolveEmail } from './email-address.mjs';
import { checkFlags, draftAgent, unsupportedFlag, verifierAgent, verifyClaims } from './outreach-drafts.mjs';
import { rankQueue } from './rank-queue.mjs';
import { cacheKey } from './research-cache.mjs';
import { runSource } from '../lib/usage-ledger.mjs';

export const FOUND_FILE = 'contacts-found.tsv';
// The lanes an intro email may go to: a university recruiter first (rankContacts order), then a technical recruiter or
// talent acquisition partner. Their addresses pass the same rules (sourced, or a proven pattern on a domain with MX).
export const INTRO_EMAIL_LANES = new Set(['university-recruiter', 'recruiter']);
// The contact name of a recruiting role inbox taken as an intro target (planDay roleInboxes); its email is greeted
// "Hi there" (greetName), and its batch line says it is a shared inbox.
export const ROLE_INBOX_NAME = 'Recruiting Team';
const greetName = (contact) => (contact?.roleInbox ? '' : first(contact?.name));
// domain is the employer's mail domain (companyDomain of its careers URL, or its portals.yml entry), which an address
// for a found person is resolved on.
// school is set on a person the alumni search found (the school searched), so contactKind files them in the alumni lane;
// a file written before the column existed reads '' there.
export const FOUND_HEADER = ['found', 'company', 'name', 'headline', 'degree', 'mutual', 'email', 'email_source', 'profile_url', 'timezone', 'source', 'domain', 'school'];
export const FEATURES_FILE = join('outreach', 'features.tsv');
const FEATURE_HEADER = ['date', 'batch', 'item', 'company', 'target', 'channel', 'kind', 'words', 'chars', 'subject_words', 'question', 'referral_ask', 'job_id'];
const DAY_MS = 86400000;
const EMAIL_ACTIVE_DAYS = 14;
const MODEL_KINDS = new Set(['same-day', 'advice', 'referral-ask', 'intro']);
// A sentence that restates only some of the student's numbers is fine. Scope words (led, owned, managed) are a claim about
// the student only in a first-person sentence; "your team leads the platform" is about the reader.
const IGNORED_FACT_KINDS = new Set(['number-dropped']);
const FIRST_PERSON = /\b(?:i|i'm|i've|i'd|i'll|me|my|mine|we|our)\b/i;
// The send window of a morning email: it goes between not_before and this many hours later (budget.mjs waits otherwise).
export const EMAIL_WINDOW_HOURS = 2;
export const notAfterOf = (notBefore) => (Number.isFinite(Date.parse(notBefore ?? '')) ? new Date(Date.parse(notBefore) + EMAIL_WINDOW_HOURS * 3600000).toISOString() : '');

// People with an item on an outreach batch still waiting for approval: they get no second draft while it waits.
export function waitingKeys(dataDir) {
  const keys = new Set();
  for (const id of listBatches(dataDir)) {
    const b = readBatch(dataDir, id);
    if (b?.kind !== 'outreach' || b.approved) continue;
    for (const it of b.items ?? []) keys.add(keyOf(it.target, it.company));
  }
  return keys;
}

const first = (name) => String(name ?? '').trim().split(/\s+/)[0] ?? '';
const readIf = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : '');
const keyOf = (name, company) => `${lower(name)}|${lower(company)}`;

// The queue in rank order: --queue, else rank-queue.mjs over data/pipeline.md (n = warm_to).
export async function loadQueue({ paths, config, today, actionRows, queueFile, n }) {
  if (queueFile) {
    const list = JSON.parse(readFileSync(queueFile, 'utf8'));
    if (!Array.isArray(list)) throw new UsageError('--queue must hold a JSON list');
    return list.filter((r) => r?.company);
  }
  const read = (name) => readIf(join(paths.dataDir, name));
  const res = rankQueue({ doc: parsePipeline(read('pipeline.md')), config, today, actionRows, contactsText: read('contacts.tsv'), connectionsText: read('Connections.csv'), applicationsText: read('applications.md'), sidecarText: read('student-rows.tsv'), n });
  return res.picks;
}

// Companies with an active contact per channel: "company|linkedin" for a LinkedIn contact still open, "company|email" for
// an email in the last two weeks to someone whose outreach is not closed.
export function activeChannels(records, actionRows, nowMs, { releaseDays } = {}) {
  const out = new Set();
  for (const c of records) {
    if (!holdsCompany(c, nowMs, { releaseDays })) continue;
    if (c.connects || c.messages.length || inviteAccepted(c)) out.add(`${lower(c.company)}|linkedin`);
  }
  for (const r of actionRows) {
    if (r.action !== 'gmail.send' || !r.company) continue;
    const ms = Number.isFinite(r.ms) ? r.ms : Date.parse(r.ts);
    if (nowMs - ms < EMAIL_ACTIVE_DAYS * DAY_MS) out.add(`${lower(r.company)}|email`);
  }
  return out;
}

// Names that asked to stop, on any channel (data/outreach/stops.tsv, written by reply-watch.mjs).
export async function stoppedKeys(dataDir) {
  const { rows } = await readTsv(join(dataDir, 'outreach', 'stops.tsv'));
  return new Set(rows.map((r) => keyOf(r.name, r.company)));
}

// Companies applied to (apply.submit rows) with the posting link from the approved batch, for the referral-link email.
export function appliedPostings(dataDir, actionRows) {
  const out = new Map();
  for (const r of actionRows) {
    if (r.action !== 'apply.submit' || !r.company) continue;
    const batch = /(?:^|;)batch=([^;]*)/.exec(r.detail ?? '')?.[1];
    const item = Number(/(?:^|;)item=(\d+)/.exec(r.detail ?? '')?.[1]);
    const listed = batch ? readBatch(dataDir, batch)?.items?.[item - 1] : null;
    out.set(lower(r.company), { date: r.date, url: listed?.link ?? listed?.url ?? '', title: listed?.title ?? listed?.role ?? '' });
  }
  return out;
}

// The approved templates: the shipped defaults, replaced kind by kind by the user's own outreach-templates.md in the
// data folder when it exists.
export function readTemplates(dataDir) {
  const file = join(dataDir, TEMPLATES_FILE);
  return { ...DEFAULT_TEMPLATES, ...(existsSync(file) ? parseTemplates(readFileSync(file, 'utf8')) : {}) };
}

/**
 * companyDomains({ portalsFile, queue, jdText? }) -> Map(lowercased company -> mail domain) from the queue rows' careers or
 * posting URL (companyDomain: employer-owned hosts only), else the company website the saved posting text names
 * (jdText(row), websiteDomain), and portals.yml tracked_companies (domain, else companyDomain(careers_url), else the
 * website entry).
 */
export function companyDomains({ portalsFile, queue = [], jdText = null }) {
  const out = new Map();
  let portals = {};
  try {
    portals = yaml.load(readFileSync(portalsFile, 'utf8')) ?? {};
  } catch {
    portals = {};
  }
  for (const e of Array.isArray(portals.tracked_companies) ? portals.tracked_companies : []) {
    const site = String(e?.website ?? e?.url ?? '').trim();
    const d = String(e?.domain ?? '').trim().toLowerCase() || companyDomain(e?.careers_url) || (site ? websiteDomain(site, e?.name, { listed: true }) : null);
    if (e?.name && d && !out.has(lower(e.name))) out.set(lower(e.name), d);
  }
  for (const q of queue) {
    // An ATS careers host names no employer domain; then the company website the posting names stands in.
    const d = companyDomain(q.careers_url ?? q.url) || (jdText ? websiteDomain(jdText(q), q.company) : null);
    if (q.company && d) out.set(lower(q.company), d);
    else if (q.company && !out.has(lower(q.company))) {
      const site = websiteDomain(String(q.website ?? ''), q.company);
      if (site) out.set(lower(q.company), site);
    }
  }
  return out;
}

/**
 * harvestCompanyText({ paths, queue, domains, jdText, pageText, today }) -> samples added. Real addresses printed next to
 * a person's name in the saved posting text (source posting) and the cached company research note (source company-page)
 * of each queued company with a known mail domain go to outreach/email-samples.tsv (email-address.mjs harvestSamples);
 * only addresses on that domain are kept.
 */
export async function harvestCompanyText({ paths, queue = [], domains, jdText, pageText, today }) {
  let added = 0;
  const done = new Set();
  for (const q of queue) {
    const domain = domains.get(lower(q.company));
    if (!domain) continue;
    if (q.url) added += await harvestSamples({ paths, text: jdText(q), source: 'posting', url: q.url, domain, today });
    if (done.has(lower(q.company))) continue;
    done.add(lower(q.company));
    added += await harvestSamples({ paths, text: pageText(q.company), source: 'company-page', domain, today });
  }
  // The recruiting role inboxes the same texts print on the company's domain (email-address.mjs harvestRoleInboxes).
  const seen = new Set();
  for (const q of queue) {
    const domain = domains.get(lower(q.company));
    if (!domain) continue;
    if (q.url) await harvestRoleInboxes({ paths, company: q.company, text: jdText(q), source: 'posting', url: q.url, domain, today });
    if (seen.has(lower(q.company))) continue;
    seen.add(lower(q.company));
    await harvestRoleInboxes({ paths, company: q.company, text: pageText(q.company), source: 'company-page', domain, today });
  }
  return added;
}

// The cached research note for a company (data/research/<key>.md, research-cache.mjs), or ''.
function researchNote(dataDir, company) {
  try {
    return readIf(join(dataDir, 'research', `${cacheKey(company)}.md`));
  } catch {
    return '';
  }
}

// One CSV line split on commas outside double quotes, with "" read as a quote.
function csvCells(line) {
  const cells = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted && ch === '"' && line[i + 1] === '"') {
      cur += '"';
      i += 1;
    } else if (ch === '"') quoted = !quoted;
    else if (ch === ',' && !quoted) {
      cells.push(cur);
      cur = '';
    } else cur += ch;
  }
  cells.push(cur);
  return cells.map((c) => c.trim());
}

// The queued company a connection's employer names: the same company key (lib/company-key.mjs drops Inc, LLC, Corp and
// the like), else a queued company whose every key word appears in the employer's key ("Amazon.com Services LLC" is
// Amazon). Whole words only, so Meta never matches Metabase.
function queuedCompany(keyed, employer) {
  const key = companyKey(employer);
  if (!key) return null;
  const words = new Set(key.split(' '));
  return keyed.find((q) => q.key === key)?.company ?? keyed.find((q) => q.key && q.key.split(' ').every((w) => words.has(w)))?.company ?? null;
}

/**
 * connectionContacts(csvText, queue) -> contacts-found rows (source known, degree 1) for every connection in a LinkedIn
 * Connections.csv export whose Company is a queued company by company key or key words (queuedCompany), named with the
 * queued company. The CSV is only read.
 */
export function connectionContacts(csvText, queue = []) {
  const lines = String(csvText ?? '').split(/\r?\n/);
  const at = lines.findIndex((l) => /^First Name,/i.test(l));
  if (at < 0) return [];
  const cols = csvCells(lines[at]).map((c) => c.toLowerCase());
  const col = (name) => cols.indexOf(name);
  const keyed = queue.filter((q) => q?.company).map((q) => ({ company: q.company, key: companyKey(q.company) }));
  const out = [];
  for (const l of lines.slice(at + 1)) {
    const c = csvCells(l);
    const company = queuedCompany(keyed, c[col('company')]);
    const name = [c[col('first name')], c[col('last name')]].filter(Boolean).join(' ').trim();
    if (!company || !name) continue;
    const position = c[col('position')] ?? '';
    out.push({ company, name, headline: position ? `${position} at ${company}` : company, degree: '1', mutual: '', email: '', email_source: '', profile_url: c[col('url')] ?? '', timezone: '', source: 'known', domain: '', school: '' });
  }
  return out;
}

/**
 * planDay({ queue, found, records, contactRows, actionRows, interviewStore, applied, stops, config, today, nowMs, limits, styles?, roleInboxes? }) -> { jobs, skipped, ahead }
 * roleInboxes (readRoleInboxes: lowercase company -> { email, source }) gives the recruiter lane's intro email a target
 * when no recruiter's own address is known: the company's recruiting role inbox, marked roleInbox (greeted as a team).
 * Pure: which contacts get which message today. jobs: [{ company, title, jobId, url, contact, channel, kind, sameDay }].
 * styles ({ assigned: readStyles(), active: readActiveStyles() }) adds the conversation style: a same-day opener to a
 * contact never messaged draws one (style and newStyle), a referral ask keeps the stored one and waits for that style's
 * referral bar. Without styles no job carries a style.
 */
export function planDay({ queue, found, records, contactRows = [], actionRows = [], interviewStore = null, applied = new Map(), stops = new Set(), waiting = new Set(), config = {}, nowMs, limits, styles = null, roleInboxes = new Map() }) {
  const appsPerDay = Number(config.daily_target) || 10;
  const school = config.outreach?.school || '';
  const warmFrom = config.outreach?.warm_from ?? 11;
  const warmTo = config.outreach?.warm_to ?? 50;
  // The invite release the owner set (outreach.invite_release_days), the value budget.mjs reads too.
  const releaseDays = releaseDaysOf(config);
  const byKey = new Map(records.map((c) => [keyOf(c.name, c.company), c]));
  const companies = new Map();
  queue.forEach((r, i) => {
    const k = lower(r.company);
    if (!companies.has(k)) companies.set(k, { ...r, rank: companies.size + 1, index: i });
  });
  const todays = [...companies.values()].filter((r) => r.rank <= appsPerDay);
  const warm = warmTargets(queue, { warmFrom, warmTo });
  const warmed = new Set(records.filter((c) => holdsCompany(c, nowMs, { releaseDays })).map((c) => lower(c.company)));
  const { ahead } = outreachAhead({ queue, appsPerDay, warmed, warmFrom, horizonDays: 7 });
  const active = activeChannels(records, actionRows, nowMs, { releaseDays });
  const referred = new Map(contactRows.filter((r) => r.stage === 'referred').map((r) => [lower(r.company), r]));
  const skipped = [];
  const jobs = [];
  const sameDayKeys = new Set(todays.map((r) => lower(r.company)));
  const posting = (r) => ({ company: r.company, title: r.title ?? '', url: r.url ?? '', jobId: jobIdOf({ url: r.url, notes: r.notes }) });

  // Interviewers are reached only through their after-apply items (outreach-drafts draftItems), never with a same-day
  // message or a referral ask mid-process, the same rule outreach-drafts applies to its due contacts (OU-2): type
  // interviewer on a contact row or record, or named on an interview in the after-apply store (QR1B-8).
  const interviewers = interviewerSet({ contactRows, records, store: interviewStore });

  // Existing contacts first: same-day messages and referral asks.
  for (const r of companies.values()) {
    const p = posting(r);
    const sameDay = sameDayKeys.has(lower(r.company));
    for (const c of records.filter((x) => lower(x.company) === lower(r.company))) {
      const key = keyOf(c.name, c.company);
      if (stops.has(key) || waiting.has(key) || closedStage(c, nowMs) || isInterviewer(interviewers, c.name, c.company)) continue;
      const stored = styles?.assigned.get(key)?.style ?? '';
      // A referral ask only when outreach-state recommends one: two exchanges (rapport), or more under the contact's style,
      // their reply unanswered, an open posting.
      const askReady = nextAction(c, { nowMs, openPostings: new Set([lower(r.company)]), referralAfter: OUTREACH_STYLES[stored]?.referralAfter }).action === 'referral-ask';
      const kind = linkedinKind({ accepted: inviteAccepted(c), replied: askReady, messaged: c.messages.length > 0, sameDay, jobId: p.jobId });
      const sheet = c.sheetStage;
      if (kind === 'referral-ask' && !['referral-ask', 'referred'].includes(sheet)) {
        // The ask goes on the channel of the contact's last message (lib/outreach-state.mjs lastChannel): a contact the
        // conversation ran with by email is asked by email, since linkedin-send refuses a message to someone who is not
        // a connection. Styles are LinkedIn only, so an email ask carries none.
        // An unconfirmed pending send may have gone out, so it counts as sent here as in outreach-state (FR-4).
        const via = lastChannel(withPendingSends(actionRows), c.name, c.company);
        if (via.channel === 'email' && !via.email) skipped.push({ company: r.company, reason: `referral ask to ${c.name} waits: their last email carries no logged address` });
        else if (via.channel === 'email') jobs.push({ ...p, contact: { name: c.name, company: c.company, email: via.email }, channel: 'email', kind, sameDay });
        else jobs.push({ ...p, contact: { name: c.name, company: c.company }, channel: 'linkedin', kind, sameDay, ...(stored ? { style: stored } : {}) });
      } else if (kind === 'same-day') {
        const pick = styles ? pickStyle({ key, assigned: styles.assigned, active: styles.active, all: STYLE_IDS, messaged: c.messages.length > 0 || c.replies.length > 0, explore: 0 }) : { style: '' };
        jobs.push({ ...p, contact: { name: c.name, company: c.company }, channel: 'linkedin', kind, sameDay, ...(pick.style ? { style: pick.style, newStyle: pick.isNew } : {}) });
      }
    }
  }

  // New contacts: one LinkedIn connect per company and one recruiter email per company, today's companies first.
  const targets = [...todays.map((r) => ({ ...r, sameDay: true })), ...(ahead ? [] : warm.filter((w) => !sameDayKeys.has(lower(w.company))).map((w) => ({ ...companies.get(lower(w.company)), sameDay: false })))];
  // With no queue rows past warm_from there is nothing to warm, so the line would claim contacts that do not exist.
  if (ahead && warm.length) skipped.push({ company: '(warm-up)', reason: `every warm-up company (rank ${warmFrom} and below) a week of applications reaches already has a contact` });
  for (const r of targets) {
    const p = posting(r);
    // An interviewer found by search is no new contact either, under any spelling of the company (OU-5).
    const people = found.filter((f) => lower(f.company) === lower(r.company) && !byKey.has(keyOf(f.name, f.company)) && !stops.has(keyOf(f.name, f.company)) && !waiting.has(keyOf(f.name, f.company)) && !isInterviewer(interviewers, f.name, f.company));
    const ranked = rankContacts(people.map((f) => ({ ...f, degree: Number(f.degree) || null, mutual: Number(f.mutual) || 0, known: f.source === 'known' })), { school, postingManager: r.manager ?? '', postingTitle: r.title ?? '' });
    // A 1st-degree contact (a search result or a Connections.csv connection) is already a connection: linkedin-send
    // refuses a connect to them, so the first one gets an opener message instead (same-day for a company applied to
    // today, else an advice opener), and that replaces the connect at this company; the others are named in a skip line.
    const linkedinLane = (c) => !INTRO_EMAIL_LANES.has(c.kind) || !c.email;
    const connected = active.has(`${lower(r.company)}|linkedin`) ? [] : ranked.filter((c) => linkedinLane(c) && c.degree === 1);
    const openTo = connected[0] ?? null;
    if (openTo) jobs.push({ ...p, contact: openTo, channel: 'linkedin', kind: r.sameDay ? 'same-day' : 'advice', sameDay: r.sameDay });
    for (const c of connected.slice(1)) skipped.push({ company: r.company, reason: `${c.name} is already a 1st-degree connection; ${openTo.name} gets today's opener at this company` });
    const li = active.has(`${lower(r.company)}|linkedin`) || openTo ? null : ranked.find((c) => linkedinLane(c) && c.degree !== 1);
    // An address counts when it was sourced, or built from a domain pattern that resolveEmail proved (two samples, or one clear name-shaped sample marked
    // ONE_SAMPLE_NOTE; MX, bounce watch).
    const usable = (c) => c.email && (SOURCES.includes(c.email_source) || c.email_source === 'pattern');
    const personMail = active.has(`${lower(r.company)}|email`) ? null : ranked.find((c) => INTRO_EMAIL_LANES.has(c.kind) && usable(c));
    // No recruiter's own address: the company's sourced recruiting role inbox (campus@, recruiting@ ...) takes the intro,
    // unless that inbox was written to before or asked to stop.
    const inbox = personMail || active.has(`${lower(r.company)}|email`) ? null : roleInboxes.get(lower(r.company));
    const inboxKey = keyOf(ROLE_INBOX_NAME, r.company);
    const mail = personMail ?? (inbox && !byKey.has(inboxKey) && !stops.has(inboxKey) && !waiting.has(inboxKey) ? { name: ROLE_INBOX_NAME, company: r.company, headline: `${r.company} recruiting team (shared inbox)`, email: inbox.email, email_source: inbox.source, kind: 'university-recruiter', roleInbox: true } : null);
    if (!mail && !active.has(`${lower(r.company)}|email`)) for (const c of ranked.filter((x) => INTRO_EMAIL_LANES.has(x.kind) && x.email_skip)) skipped.push({ company: r.company, reason: `no email for ${c.name}: ${c.email_skip}` });
    if (li) jobs.push({ ...p, contact: li, channel: 'linkedin', kind: 'connect', sameDay: r.sameDay });
    if (mail) jobs.push({ ...p, contact: mail, channel: 'email', kind: 'intro', sameDay: r.sameDay });
    if (!li && !mail && !ranked.length) skipped.push({ company: r.company, reason: people.length ? 'no contact in the five lanes' : 'no contacts found yet (run contact-search.mjs)' });
  }

  // A referral that came after the application: ask the recruiter to link it, by job id.
  for (const [k, ref] of referred) {
    const app = applied.get(k);
    if (!app || String(app.date ?? '') > String(ref.date ?? '')) continue;
    const jobId = jobIdOf({ url: app.url });
    const recruiter = found.find((f) => lower(f.company) === k && f.email && SOURCES.includes(f.email_source) && /recruit|talent|university|campus/i.test(f.headline ?? ''));
    if (!jobId || !recruiter) {
      skipped.push({ company: ref.company, reason: !jobId ? 'referral after applying, but the posting has no job id' : 'referral after applying, but no sourced recruiter address' });
      continue;
    }
    // An unconfirmed gmail.pending row may already have been clicked, so it counts as sent.
    if (actionRows.some((a) => ['gmail.send', 'gmail.pending'].includes(a.action) && lower(a.company) === k && /(?:^|;)kind=referral-link/.test(a.detail ?? ''))) continue;
    if (waiting.has(keyOf(recruiter.name, recruiter.company))) continue;
    jobs.push({ company: ref.company, title: app.title, url: app.url, jobId, contact: recruiter, referrer: ref.name, channel: 'email', kind: 'referral-link', sameDay: false });
  }

  // One first message per company per day on each channel: one new person on LinkedIn (a connect) and one by email (a
  // recruiter intro) at a company, and none on a channel where someone new there was already contacted today. A same-day
  // opener goes to a contact who already accepted, so it is no first message to the company (budget.mjs treats an
  // accepted contact as not new, as the personal planner does) and never waits behind a connect.
  const today = createClock({ timezone: config.timezone }).localTime(new Date(nowMs)).date;
  const opener = (a) => ['linkedin.connect', 'linkedin.message'].includes(a.action) || (a.action === 'gmail.send' && !/(?:^|;)followup=1/.test(a.detail ?? ''));
  const dayOf = (a) => String(a.date ?? a.ts ?? '').slice(0, 10);
  const channelOf = (a) => (a.action === 'gmail.send' ? 'email' : 'linkedin');
  const newToday = new Set(actionRows.filter((a) => opener(a) && dayOf(a) === today && !actionRows.some((b) => opener(b) && lower(b.target) === lower(a.target) && lower(b.company) === lower(a.company) && dayOf(b) < today)).map((a) => `${lower(a.company)}|${channelOf(a)}`));
  const firstKinds = new Set(['connect', 'intro']);
  for (const j of jobs.filter((x) => firstKinds.has(x.kind))) {
    const k = `${lower(j.company)}|${j.channel}`;
    if (!newToday.has(k)) {
      newToday.add(k);
      continue;
    }
    jobs.splice(jobs.indexOf(j), 1);
    skipped.push({ company: j.company, reason: `${j.kind} to ${j.contact.name} waits: one first message per company per day` });
  }

  // Budgets: LinkedIn connects split half today's applications, half warm-up; messages and emails by their own limits.
  const connects = jobs.filter((j) => j.kind === 'connect');
  const split = splitBudget(limits.connect, connects.filter((j) => j.sameDay).length);
  const keep = new Set([...connects.filter((j) => j.sameDay).slice(0, split.sameDay), ...connects.filter((j) => !j.sameDay).slice(0, split.warmup)]);
  const messages = jobs.filter((j) => j.channel === 'linkedin' && j.kind !== 'connect').slice(0, limits.message);
  const emails = jobs.filter((j) => j.channel === 'email').slice(0, limits.email);
  const chosen = jobs.filter((j) => keep.has(j) || messages.includes(j) || emails.includes(j));
  for (const j of jobs.filter((x) => !chosen.includes(x))) skipped.push({ company: j.company, reason: `${j.kind} to ${j.contact.name} is over today's budget` });
  return { jobs: chosen, skipped, ahead };
}

// The student's facts for the prompt and the fact check: cv.md, article-digest.md and the profile candidate block.
export function studentFacts(paths) {
  const cv = readIf(join(paths.root, 'cv.md'));
  const digest = readIf(join(paths.root, 'article-digest.md'));
  const profile = readIf(join(paths.configDir, 'profile.yml'));
  const candidate = profile ? (yaml.load(profile)?.candidate ?? {}) : {};
  return { cv, digest, candidate, facts: [cv, digest].filter(Boolean).join('\n\n') };
}

// A sentence holds only some of the source's numbers, so a "changed" number is a number the draft added.
const asAdded = (p) => (p.kind === 'number-changed' ? { ...p, kind: 'number-added', value: p.value.split(' -> ')[1] } : p);

// Shape and fact problems of one drafted body. Facts are checked against the student's own records plus what code wrote
// (company, title, job id) and the contact's name; never the contact's headline or any web text, which would let a
// stranger's words pass as facts about the student.
export function draftProblems(job, draft, { sources, sign, mutuals = [] }) {
  const known = [job.company, job.title, job.jobId, job.contact?.name].filter(Boolean).join('\n');
  // Sentence by sentence, so a capital at the start of a sentence is not read as a name.
  const source = `${sources}\n${known}`;
  const sentences = `${draft.subject ?? ''}\n${draft.body}`.split(/(?<=[.!?])\s+|\n+/).map((x) => x.trim()).filter(Boolean);
  // A scope or result word counts only in a sentence about the student (first person): "your team shipped" says nothing
  // about them, and holding it as an added fact kept good drafts out of the batch (the personal filter).
  const kept = (x) => (p) => !IGNORED_FACT_KINDS.has(p.kind) && ((p.kind !== 'scope-added' && p.kind !== 'outcome-added') || FIRST_PERSON.test(x));
  const facts = [...new Set(sentences.flatMap((x) => checkBullet(source, x).problems.map(asAdded).filter(kept(x))).map(problemText))];
  const shape = job.channel === 'email'
    ? checkEmail({ kind: job.kind, subject: draft.subject, body: draft.body, signature: sign, first: true, jobId: job.jobId, role: job.title, company: job.company, mutuals })
    : checkLinkedIn({ kind: job.kind, text: linkedInText(job, draft.body), jobId: job.jobId, role: job.title, company: job.company, mutuals });
  return [...shape, ...facts];
}

// A LinkedIn message as sent: a referral ask in the shared referral-ask frame, every other kind in the plain one.
const linkedInText = (job, body) => (job.kind === 'referral-ask' ? referralAskFrame : assembleLinkedIn)({ first: first(job.contact.name), body });

// The final text of a draft as the batch item carries it.
const finalText = (j, d, ctx) => (j.channel === 'email' ? assembleEmail({ first: greetName(j.contact), body: d.body, sign: ctx.sign }) : linkedInText(j, d.body));

// The claim gate (outreach-drafts.mjs verifyClaims, the verifier outreach-drafts runs) on a draft that passed the rails:
// { hold } when the check failed or did not answer, { flags } with the unsupported claims (empty when none). Without
// ctx.verify no claim check runs.
async function claimCheck(j, d, ctx) {
  if (!ctx.verify) return { flags: [] };
  const text = finalText(j, d, ctx);
  const body = String(d.body ?? '');
  const frame = text.split('\n').filter((l) => l.trim() && !body.includes(l.trim()));
  const res = await ctx.verify({ contact: j.contact, title: j.title, draft: text, frame });
  if (res.flag) return { hold: res.flag };
  return { flags: res.claims.length ? [unsupportedFlag(res.claims)] : [] };
}

// One model call per company for the bodies, one repair call for the drafts that failed (the rails or the claim check),
// then hold what still fails.
async function draftCompany(all, ctx) {
  const bad = all.filter((j) => contactNameProblem(j.contact?.name));
  const group = all.filter((j) => !bad.includes(j));
  const held = bad.map((j) => ({ ...j, flags: [contactNameProblem(j.contact?.name)] }));
  if (!group.length) return held;
  return [...held, ...(await draftGroup(group, ctx))];
}

async function draftGroup(group, ctx) {
  const items = group.map((j, i) => ({ ...j, id: String(i + 1) }));
  const prompt = draftPrompt({ items, facts: ctx.facts, posting: { company: group[0].company, title: group[0].title, jobId: group[0].jobId }, student: ctx.student, lessons: ctx.lessons, templates: ctx.templates, tag: ctx.tag() });
  const call = async (text, step) => parseDrafts((await ctx.headless({ agent: ctx.agent, prompt: text, step, feature: 'P4', dataDir: ctx.dataDir, date: ctx.today, source: ctx.source, root: ctx.root })).text).drafts;
  const out = new Map();
  let drafts;
  try {
    drafts = await call(prompt, 'outreach-day');
  } catch (err) {
    return items.map((j) => ({ ...j, flags: [`the drafting call failed (${String(err?.message ?? err).split('\n')[0]}), so the draft is held`] }));
  }
  const failing = [];
  for (const j of items) {
    const d = drafts.find((x) => x.id === j.id);
    const flags = d ? draftProblems(j, d, ctx) : ['no draft returned'];
    if (flags.length) {
      failing.push({ j, flags });
      continue;
    }
    // A draft that passes the rails goes to the claim check; unsupported claims get the one repair, a failed check holds.
    const claims = await claimCheck(j, d, ctx);
    if (claims.hold) out.set(j.id, { ...j, flags: [claims.hold] });
    else if (claims.flags.length) failing.push({ j, flags: claims.flags });
    else out.set(j.id, { ...j, draft: d, flags: [] });
  }
  if (failing.length) {
    const repair = `${prompt}\n\nThese drafts broke the rules; write only them again, keeping every rule and using only USER-FACTS:\n${failing.map(({ j, flags }) => `- id ${j.id}: ${flags.join('; ')}`).join('\n')}`;
    let again = [];
    try {
      again = await call(repair, 'outreach-day');
    } catch {
      again = [];
    }
    for (const { j, flags } of failing) {
      const d = again.find((x) => x.id === j.id);
      const rails = d ? draftProblems(j, d, ctx) : flags;
      const checked = rails.length ? { flags: rails } : await claimCheck(j, d, ctx);
      const still = checked.hold ? [checked.hold] : checked.flags;
      out.set(j.id, still.length ? { ...j, flags: still } : { ...j, draft: d, flags: [] });
    }
  }
  return items.map((j) => out.get(j.id));
}

// The batch item for one finished draft.
function itemOf(j, { sign, studentName, notBefore }) {
  const base = { company: j.company, score: null, link: '', action: j.kind, channel: j.channel, target: j.contact.name, not_before: notBefore, job_id: j.jobId || '', ...(j.style ? { style: j.style } : {}) };
  if (j.kind === 'connect') return { ...base, role: `${j.contact.name} (connect, no note)`, preview: '(connection request, no note)', message: '' };
  if (j.kind === 'referral-link') {
    const m = referralLinkEmail({ recruiterFirst: first(j.contact.name), referrer: j.referrer, title: j.title, jobId: j.jobId, company: j.company, student: sign || studentName });
    return { ...base, role: `${j.contact.name} (referral-link, email to ${j.contact.email})`, preview: m.text, message: m.text, to: j.contact.email, subject: m.subject, not_after: notAfterOf(notBefore) };
  }
  if (j.channel === 'email') {
    const text = assembleEmail({ first: greetName(j.contact), body: j.draft.body, sign });
    return { ...base, role: `${j.contact.name} (${j.kind}, email to ${j.contact.email}${j.contact.roleInbox ? '; shared recruiting inbox' : ''}${j.contact.email_note ? `; ${j.contact.email_note}` : ''})`, preview: text, message: text, to: j.contact.email, subject: j.draft.subject, not_after: notAfterOf(notBefore) };
  }
  const text = linkedInText(j, j.draft.body);
  return { ...base, role: `${j.contact.name} (${j.kind})`, preview: text, message: text };
}

export async function outreachDay({ paths, today, flags = {}, deps = {}, say = console.log }) {
  const config = (await loadStudentConfig({ root: paths.root })) ?? {};
  const clock = createClock({ today, timezone: config.timezone });
  // The clock's zone (config, else profile, else machine; never UTC) spreads the sends over the student's own day.
  const zone = clock.timeZone;
  const nowMs = deps.nowMs ?? clock.now().getTime();
  const mode = config.switches?.outreach ?? 'on';
  if (mode === 'off') {
    say('outreach-day: outreach is off; nothing drafted');
    return { ids: [], items: [], flagged: [], skipped: [] };
  }
  const actionRows = await readActionLog(join(paths.dataDir, 'action-log.tsv'));
  const { rows: contactRows } = await readTsv(join(paths.dataDir, 'contacts.tsv'));
  const { rows: searched } = await readTsv(join(paths.dataDir, FOUND_FILE));
  const { values: L } = effectiveLimits(config);
  const isToday = (r) => r.date === today;
  const sentToday = (pred) => actionRows.filter((r) => isToday(r) && pred(r)).length;
  const limits = {
    connect: Math.max(0, L.connect_per_day - sentToday((r) => r.action === 'linkedin.connect')),
    message: Math.max(0, L.message_per_day - sentToday((r) => r.action === 'linkedin.message')),
    email: Math.max(0, L.email_per_day - sentToday((r) => r.action === 'gmail.send')),
  };
  const queue = deps.queue ?? (await loadQueue({ paths, config, today, actionRows, queueFile: flags.queue, n: config.outreach?.warm_to ?? 50 }));
  const records = contactRecords(contactRows, actionRows);
  // An address is used only when it was sourced or a two-sample pattern holds, and the domain has a mail server.
  // Only recruiters at those companies are resolved, once per name and domain; a dry run never calls the paid finder.
  // Queued companies, plus companies where a referral came in (the referral-link email goes to their recruiter).
  const queued = new Set([...queue.map((q) => lower(q.company)), ...contactRows.filter((c) => c.stage === 'referred').map((c) => lower(c.company))]);
  // The student's own connections at queued companies (data/Connections.csv, the file rank-queue already reads) join the
  // found contacts as known, first-degree people.
  const found = [...searched, ...connectionContacts(readIf(join(paths.dataDir, 'Connections.csv')), queue).filter((c) => !searched.some((f) => lower(f.name) === lower(c.name) && lower(f.company) === lower(c.company)))];
  const resolved = [];
  const seenEmail = new Map();
  // The employer's mail domain per company: the found row's own, else companyDomain of the queued careers URL, else its
  // portals.yml entry (domain, or companyDomain of careers_url). Follow-ups resolve addresses on the same domain.
  const jdText = (q) => (q.url ? loadJd(paths.dataDir, q.url) : '');
  const domains = companyDomains({ portalsFile: paths.portalsFile, queue, jdText });
  // Addresses already printed in saved posting text or a cached company page teach the domain's pattern.
  if (!flags.dryRun) await harvestCompanyText({ paths, queue, domains, jdText, pageText: (company) => researchNote(paths.dataDir, company), today });
  for (const f0 of found) {
    const f = { ...f0, domain: f0.domain || domains.get(lower(f0.company)) || '' };
    if (!/recruit|talent|university|campus/i.test(f.headline ?? '') || !queued.has(lower(f.company))) {
      resolved.push(/recruit|talent|university|campus/i.test(f.headline ?? '') ? { ...f, email: '', email_source: '' } : f);
      continue;
    }
    const domain = f.email ? f.email.split('@')[1] : f.domain ?? '';
    const sourced = f.email && SOURCES.includes(f.email_source) && f.email_source !== 'pattern' ? [{ email: f.email, source: f.email_source }] : [];
    const k = `${lower(f.name)}|${lower(domain)}`;
    if (!seenEmail.has(k)) seenEmail.set(k, domain ? await resolveEmail({ paths, config, name: f.name, domain, sourced, now: new Date(nowMs), noFinder: Boolean(flags.dryRun), deps: deps.email ?? {} }) : { skip: 'no domain' });
    const res = seenEmail.get(k);
    resolved.push(res.skip ? { ...f, email: '', email_source: '', email_skip: res.skip } : { ...f, email: res.email, email_source: res.source, ...(res.samples === 1 ? { email_note: ONE_SAMPLE_NOTE } : {}) });
  }
  const styles = deps.styles ?? { assigned: readStyles(paths.dataDir), active: readActiveStyles(paths.dataDir) };
  // The alumni lane uses outreach.school, else the school cv.md's Education names (read here, never saved).
  const school = String(config.outreach?.school ?? '').trim() || schoolFromCv(readIf(join(paths.root, 'cv.md')));
  const plan = planDay({ queue, found: resolved, records, contactRows, actionRows, interviewStore: readInterviewStore(paths.dataDir), applied: appliedPostings(paths.dataDir, actionRows), stops: await stoppedKeys(paths.dataDir), waiting: waitingKeys(paths.dataDir), config: { ...config, outreach: { ...(config.outreach ?? {}), school } }, nowMs, limits, styles, roleInboxes: deps.roleInboxes ?? (await readRoleInboxes(paths.dataDir)) });
  for (const s of plan.skipped) say(`outreach-day: ${s.company}: ${s.reason}`);
  const { cv, digest, candidate, facts } = studentFacts(paths);
  const studentName = String(candidate.full_name ?? '').trim() || (/^#\s+([^:\n]+)/m.exec(cv)?.[1].trim() ?? '');
  const sign = signature({ name: studentName, school: config.outreach?.school ?? '', linkedin: config.outreach?.linkedin_url ?? '' });
  const ctx = { facts, sources: [cv, digest, ...Object.values(candidate).map(String)].join('\n'), sign, student: { name: studentName, school: config.outreach?.school ?? '' }, lessons: deps.lessons ?? readLessons(paths.dataDir), templates: deps.templates ?? readTemplates(paths.dataDir), tag: () => Math.random().toString(16).slice(2, 10), agent: deps.agent ?? draftAgent(config, (l) => say(l.replace(/^outreach-drafts:/, 'outreach-day:'))), dataDir: paths.dataDir, today, source: deps.source ?? runSource(), root: paths.root, headless: deps.headless ?? runHeadless };
  // Every draft that passes the rails goes through the claim check outreach-drafts runs (verifyClaims, same agent as the
  // drafting: Claude at Sonnet, else codex). With an injected runner (deps.headless) and no deps.verify the check
  // runs through that runner; only an explicit deps.verify of false (or null) turns it off.
  // The claim check runs on Claude whenever it is there (verifierAgent), even when drafting fell back to codex.
  ctx.verifyAgent = deps.verifyAgent ?? verifierAgent(ctx.agent, deps.resolveAgentPath);
  ctx.verify = deps.verify === false || deps.verify === null ? null : deps.verify ? deps.verify : (v) => verifyClaims({ ...v, cv, digest, agent: ctx.verifyAgent, dataDir: paths.dataDir, root: paths.root, date: today, source: ctx.source, headless: ctx.headless });
  const needModel = plan.jobs.filter((j) => MODEL_KINDS.has(j.kind));
  const byCompany = new Map();
  for (const j of needModel) byCompany.set(lower(j.company), [...(byCompany.get(lower(j.company)) ?? []), j]);
  const drafted = [];
  if (!flags.dryRun) for (const group of byCompany.values()) drafted.push(...(await draftCompany(group, ctx)));
  const done = [...plan.jobs.filter((j) => !MODEL_KINDS.has(j.kind)), ...drafted.filter((j) => !j.flags.length)];
  const flagged = drafted.filter((j) => j.flags.length);
  for (const j of flagged) say(`outreach-day: ${j.contact.name} at ${j.company} (${j.kind}): held: ${j.flags.join('; ')}`);
  if (flags.dryRun) {
    for (const j of plan.jobs) say(`outreach-day: would draft ${j.kind} (${j.channel}) to ${j.contact.name} at ${j.company}${j.jobId ? `, job ${j.jobId}` : ''}`);
    return { ids: [], items: [], flagged: [], skipped: plan.skipped, planned: plan.jobs.length };
  }
  // LinkedIn sends spread through the day; emails on the recipient's weekday morning (thanks and invite replies go now).
  // A contact's zone is typed by hand (contact-search --timezone): an alias such as "PT" resolves, and one Intl rejects
  // falls back to the student's zone instead of ending the whole run.
  const li = done.filter((j) => j.channel === 'linkedin');
  const slots = spreadTimes(li.length, { date: today, nowMs, timeZone: zone, start: '09:00', end: '17:00' });
  const notBefore = new Map(li.map((j, i) => [j, slots[i]]));
  for (const j of done.filter((x) => x.channel === 'email')) notBefore.set(j, emailNotBefore({ nowMs, timeZone: resolveZone(j.contact.timezone, zone), kind: j.kind }));
  const items = done.map((j) => itemOf(j, { sign, studentName, notBefore: notBefore.get(j) }));
  let ids = [];
  let draftsFile;
  if (mode === 'drafts') {
    const dir = join(paths.dataDir, 'outreach');
    mkdirSync(dir, { recursive: true });
    draftsFile = join(dir, `day-${today}.md`);
    writeFileSync(draftsFile, [`# Outreach day ${today}`, '', ...items.flatMap((it, i) => [`${i + 1}. ${it.role} | ${it.company} | not before ${it.not_before}`, '', it.message || it.preview, ''])].join('\n'));
    say(`outreach-day: outreach is drafts; ${items.length} item(s) in ${draftsFile}, none batched`);
  } else if (items.length) {
    ids = writeBatches(paths.dataDir, { date: today, kind: 'outreach', items, flags: ctx.verify ? checkFlags(ctx.agent, ctx.verifyAgent) : [] });
  }
  // A drawn style is kept only once its opener reached the student's batch or drafts file; a held draft or a dry run
  // records nothing, and the same deterministic draw comes back next run.
  await recordStyles(paths.dataDir, done.filter((j) => j.newStyle).map((j) => ({ date: today, name: j.contact.name, company: j.company, style: j.style })));
  // Message features, so tactics can be compared later; changing a tactic waits for the student's OK.
  const featureRows = items.filter((it) => it.message).map((it, i) => ({ date: today, batch: ids[Math.floor(i / 10)] ?? '', item: '', company: it.company, target: it.target, ...messageFeatures({ channel: it.channel, kind: it.action, subject: it.subject ?? '', body: it.message, jobId: it.job_id }) }));
  if (featureRows.length) await appendTsv(join(paths.dataDir, FEATURES_FILE), FEATURE_HEADER, featureRows);
  say(`outreach-day: ${items.length} item(s)${ids.length ? ` in ${ids.join(', ')}` : ''}; ${flagged.length} held; nothing is sent until you approve`);
  return { ids, items, flagged: flagged.map((j) => ({ name: j.contact.name, company: j.company, kind: j.kind, flags: j.flags })), skipped: plan.skipped, ...(draftsFile ? { draftsFile } : {}) };
}

// A stop request in a pasted reply is recorded so no draft goes to that person again on any channel.
export async function recordStop(dataDir, { name, company, date }) {
  await appendTsv(join(dataDir, 'outreach', 'stops.tsv'), ['date', 'name', 'company'], [{ date, name, company }]);
}
export { isStopRequest };

export async function main(argv = process.argv.slice(2), deps = {}) {
  const { flags } = parseArgs(argv, { flags: { queue: 'string', 'dry-run': 'boolean', source: 'string' } });
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const config = (await loadStudentConfig({ root: paths.root })) ?? {};
  const today = createClock({ today: flags.today, timezone: config.timezone }).today();
  const say = deps.say ?? ((l) => console.log(l));
  const res = await outreachDay({ paths, today, flags: { queue: flags.queue, dryRun: flags.dryRun }, deps: { source: flags.source, ...deps }, say });
  if (flags.json) say(JSON.stringify(res));
  return 0;
}

if (isMain(import.meta.url)) await runCli(() => main());
