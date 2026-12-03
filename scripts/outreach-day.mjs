#!/usr/bin/env node
// The daily outreach plan (plan: "Outreach on LinkedIn and email"). Outreach runs every day until every company a week
// of applications reaches has a contact, and warms the companies ranked 11 to 50 in the application queue. For each
// target company it picks contacts in order (someone the student knows, university recruiters, alumni engineers,
// early-career engineers, a hiring manager only when the posting names one; moderately weak ties first) from
// data/contacts-found.tsv (written by contact-search.mjs), and drafts:
//   - a LinkedIn connection request with no note, for a new contact (one engineer per company on LinkedIn);
//   - a same-day LinkedIn message to an accepted contact at a company applied to today (it may ask for a referral);
//   - a referral ask by job id to a contact who replied (warm-up openers asking advice stay with outreach-drafts.mjs);
//   - a first email to a university recruiter whose address was sourced (50 to 100 words, short subject, plain text,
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
import { readBatch, writeBatches } from '../lib/batch-file.mjs';
import { createClock } from '../lib/clock.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { runHeadless } from '../lib/headless.mjs';
import { readLessons } from '../lib/outreach-lessons.mjs';
import { closedStage, contactRecords, inviteAccepted, lower } from '../lib/outreach-state.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { parsePipeline } from '../lib/pipeline-md.mjs';
import { appendTsv, readTsv } from '../lib/tsv.mjs';
import { checkBullet, problemText } from '../lib/shared/locked-facts.mjs';
import { emailNotBefore, jobIdOf, linkedinKind, outreachAhead, rankContacts, splitBudget, spreadTimes, warmTargets } from '../lib/shared/outreach-plan.mjs';
import { assembleEmail, assembleLinkedIn, checkEmail, checkLinkedIn, draftPrompt, isStopRequest, messageFeatures, parseDrafts, referralLinkEmail, signature } from '../lib/shared/outreach-text.mjs';
import { SOURCES } from '../lib/shared/email-address.mjs';
import { effectiveLimits } from './budget.mjs';
import { resolveEmail } from './email-address.mjs';
import { rankQueue } from './rank-queue.mjs';

export const FOUND_FILE = 'contacts-found.tsv';
export const FOUND_HEADER = ['found', 'company', 'name', 'headline', 'degree', 'mutual', 'email', 'email_source', 'profile_url', 'timezone', 'source'];
export const FEATURES_FILE = join('outreach', 'features.tsv');
const FEATURE_HEADER = ['date', 'batch', 'item', 'company', 'target', 'channel', 'kind', 'words', 'chars', 'subject_words', 'question', 'referral_ask', 'job_id'];
const DAY_MS = 86400000;
const EMAIL_ACTIVE_DAYS = 14;
const MODEL_KINDS = new Set(['same-day', 'referral-ask', 'intro']);
// Facts the drafts may restate although the resume does not hold them: they come from the student's own records.
const IGNORED_FACT_KINDS = new Set(['number-dropped', 'scope-added']);

const first = (name) => String(name ?? '').trim().split(/\s+/)[0] ?? '';
const readIf = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : '');
const keyOf = (name, company) => `${lower(name)}|${lower(company)}`;

// The queue in rank order: --queue, else rank-queue.mjs over data/pipeline.md (n = warm_to).
async function loadQueue({ paths, config, today, actionRows, queueFile, n }) {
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
export function activeChannels(records, actionRows, nowMs) {
  const out = new Set();
  for (const c of records) {
    if (closedStage(c, nowMs)) continue;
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
async function stoppedKeys(dataDir) {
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

/**
 * planDay({ queue, found, records, contactRows, actionRows, applied, stops, config, today, nowMs, limits }) -> { jobs, skipped, ahead }
 * Pure: which contacts get which message today. jobs: [{ company, title, jobId, url, contact, channel, kind, sameDay }].
 */
export function planDay({ queue, found, records, contactRows = [], actionRows = [], applied = new Map(), stops = new Set(), config = {}, nowMs, limits }) {
  const appsPerDay = Number(config.daily_target) || 10;
  const school = config.outreach?.school || '';
  const warmFrom = config.outreach?.warm_from ?? 11;
  const warmTo = config.outreach?.warm_to ?? 50;
  const byKey = new Map(records.map((c) => [keyOf(c.name, c.company), c]));
  const companies = new Map();
  queue.forEach((r, i) => {
    const k = lower(r.company);
    if (!companies.has(k)) companies.set(k, { ...r, rank: companies.size + 1, index: i });
  });
  const todays = [...companies.values()].filter((r) => r.rank <= appsPerDay);
  const warm = warmTargets(queue, { warmFrom, warmTo });
  const warmed = new Set(records.filter((c) => !closedStage(c, nowMs)).map((c) => lower(c.company)));
  const { ahead } = outreachAhead({ queue, appsPerDay, warmed, warmFrom, horizonDays: 7 });
  const active = activeChannels(records, actionRows, nowMs);
  const referred = new Map(contactRows.filter((r) => r.stage === 'referred').map((r) => [lower(r.company), r]));
  const skipped = [];
  const jobs = [];
  const sameDayKeys = new Set(todays.map((r) => lower(r.company)));
  const posting = (r) => ({ company: r.company, title: r.title ?? '', url: r.url ?? '', jobId: jobIdOf({ url: r.url, notes: r.notes }) });

  // Existing contacts first: same-day messages and referral asks.
  for (const r of companies.values()) {
    const p = posting(r);
    const sameDay = sameDayKeys.has(lower(r.company));
    for (const c of records.filter((x) => lower(x.company) === lower(r.company))) {
      if (stops.has(keyOf(c.name, c.company)) || closedStage(c, nowMs)) continue;
      const kind = linkedinKind({ accepted: inviteAccepted(c), replied: c.replies.length > 0, messaged: c.messages.length > 0, sameDay, jobId: p.jobId });
      const sheet = c.sheetStage;
      if (kind === 'referral-ask' && !['referral-ask', 'referred'].includes(sheet)) jobs.push({ ...p, contact: { name: c.name, company: c.company }, channel: 'linkedin', kind, sameDay });
      else if (kind === 'same-day') jobs.push({ ...p, contact: { name: c.name, company: c.company }, channel: 'linkedin', kind, sameDay });
    }
  }

  // New contacts: one LinkedIn connect per company and one recruiter email per company, today's companies first.
  const targets = [...todays.map((r) => ({ ...r, sameDay: true })), ...(ahead ? [] : warm.filter((w) => !sameDayKeys.has(lower(w.company))).map((w) => ({ ...companies.get(lower(w.company)), sameDay: false })))];
  if (ahead) skipped.push({ company: '(warm-up)', reason: 'every company a week of applications reaches already has a contact' });
  for (const r of targets) {
    const p = posting(r);
    const people = found.filter((f) => lower(f.company) === lower(r.company) && !byKey.has(keyOf(f.name, f.company)) && !stops.has(keyOf(f.name, f.company)));
    const ranked = rankContacts(people.map((f) => ({ ...f, degree: Number(f.degree) || null, mutual: Number(f.mutual) || 0, known: f.source === 'known' })), { school, postingManager: r.manager ?? '' });
    const li = active.has(`${lower(r.company)}|linkedin`) ? null : ranked.find((c) => c.kind !== 'university-recruiter' || !c.email);
    const mail = active.has(`${lower(r.company)}|email`) ? null : ranked.find((c) => c.kind === 'university-recruiter' && c.email && SOURCES.includes(c.email_source));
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
    if (actionRows.some((a) => a.action === 'gmail.send' && lower(a.company) === k && /(?:^|;)kind=referral-link/.test(a.detail ?? ''))) continue;
    jobs.push({ company: ref.company, title: app.title, url: app.url, jobId, contact: recruiter, referrer: ref.name, channel: 'email', kind: 'referral-link', sameDay: false });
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
function studentFacts(paths) {
  const cv = readIf(join(paths.root, 'cv.md'));
  const digest = readIf(join(paths.root, 'article-digest.md'));
  const profile = readIf(join(paths.configDir, 'profile.yml'));
  const candidate = profile ? (yaml.load(profile)?.candidate ?? {}) : {};
  return { cv, digest, candidate, facts: [cv, digest].filter(Boolean).join('\n\n') };
}

// A sentence holds only some of the source's numbers, so a "changed" number is a number the draft added.
const asAdded = (p) => (p.kind === 'number-changed' ? { ...p, kind: 'number-added', value: p.value.split(' -> ')[1] } : p);

// Shape and fact problems of one drafted body.
export function draftProblems(job, draft, { sources, sign, mutuals = [] }) {
  const known = [job.company, job.title, job.jobId, job.contact?.name, job.contact?.headline].filter(Boolean).join('\n');
  // Sentence by sentence, so a capital at the start of a sentence is not read as a name.
  const source = `${sources}\n${known}`;
  const sentences = `${draft.subject ?? ''}\n${draft.body}`.split(/(?<=[.!?])\s+|\n+/).map((x) => x.trim()).filter(Boolean);
  const facts = [...new Set(sentences.flatMap((x) => checkBullet(source, x).problems).map(asAdded).filter((p) => !IGNORED_FACT_KINDS.has(p.kind)).map(problemText))];
  const shape = job.channel === 'email'
    ? checkEmail({ kind: job.kind, subject: draft.subject, body: draft.body, signature: sign, first: true, jobId: job.jobId, mutuals })
    : checkLinkedIn({ kind: job.kind, text: assembleLinkedIn({ first: first(job.contact.name), body: draft.body }), jobId: job.jobId, mutuals });
  return [...shape, ...facts];
}

// One model call per company for the bodies, one repair call for the drafts that failed, then hold what still fails.
async function draftCompany(group, ctx) {
  const items = group.map((j, i) => ({ ...j, id: String(i + 1) }));
  const prompt = draftPrompt({ items, facts: ctx.facts, posting: { company: group[0].company, title: group[0].title, jobId: group[0].jobId }, student: ctx.student, lessons: ctx.lessons, tag: ctx.tag() });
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
    if (flags.length) failing.push({ j, flags });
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
      const still = d ? draftProblems(j, d, ctx) : flags;
      out.set(j.id, still.length ? { ...j, flags: still } : { ...j, draft: d, flags: [] });
    }
  }
  return items.map((j) => out.get(j.id));
}

// The batch item for one finished draft.
function itemOf(j, { sign, studentName, notBefore }) {
  const base = { company: j.company, score: null, link: '', action: j.kind, channel: j.channel, target: j.contact.name, not_before: notBefore, job_id: j.jobId || '' };
  if (j.kind === 'connect') return { ...base, role: `${j.contact.name} (connect, no note)`, preview: '(connection request, no note)', message: '' };
  if (j.kind === 'referral-link') {
    const m = referralLinkEmail({ recruiterFirst: first(j.contact.name), referrer: j.referrer, title: j.title, jobId: j.jobId, company: j.company, student: sign || studentName });
    return { ...base, role: `${j.contact.name} (referral-link, email to ${j.contact.email})`, preview: m.text, message: m.text, to: j.contact.email, subject: m.subject };
  }
  if (j.channel === 'email') {
    const text = assembleEmail({ first: first(j.contact.name), body: j.draft.body, sign });
    return { ...base, role: `${j.contact.name} (${j.kind}, email to ${j.contact.email})`, preview: text, message: text, to: j.contact.email, subject: j.draft.subject };
  }
  const text = assembleLinkedIn({ first: first(j.contact.name), body: j.draft.body });
  return { ...base, role: `${j.contact.name} (${j.kind})`, preview: text, message: text };
}

export async function outreachDay({ paths, today, flags = {}, deps = {}, say = console.log }) {
  const config = (await loadStudentConfig({ root: paths.root })) ?? {};
  const nowMs = deps.nowMs ?? createClock({ today, timezone: config.timezone }).now().getTime();
  const mode = config.switches?.outreach ?? 'on';
  if (mode === 'off') {
    say('outreach-day: outreach is off; nothing drafted');
    return { ids: [], items: [], flagged: [], skipped: [] };
  }
  const actionRows = await readActionLog(join(paths.dataDir, 'action-log.tsv'));
  const { rows: contactRows } = await readTsv(join(paths.dataDir, 'contacts.tsv'));
  const { rows: found } = await readTsv(join(paths.dataDir, FOUND_FILE));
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
  const resolved = [];
  for (const f of found) {
    if (!/recruit|talent|university|campus/i.test(f.headline ?? '')) {
      resolved.push(f);
      continue;
    }
    const domain = f.email ? f.email.split('@')[1] : f.domain ?? '';
    const sourced = f.email && SOURCES.includes(f.email_source) && f.email_source !== 'pattern' ? [{ email: f.email, source: f.email_source }] : [];
    const res = domain ? await resolveEmail({ paths, config, name: f.name, domain, sourced, now: new Date(nowMs), deps: deps.email ?? {} }) : { skip: 'no domain' };
    resolved.push(res.skip ? { ...f, email: '', email_source: '', email_skip: res.skip } : { ...f, email: res.email, email_source: res.source });
  }
  const plan = planDay({ queue, found: resolved, records, contactRows, actionRows, applied: appliedPostings(paths.dataDir, actionRows), stops: await stoppedKeys(paths.dataDir), config, nowMs, limits });
  for (const s of plan.skipped) say(`outreach-day: ${s.company}: ${s.reason}`);
  const { cv, digest, candidate, facts } = studentFacts(paths);
  const studentName = String(candidate.full_name ?? '').trim() || (/^#\s+([^:\n]+)/m.exec(cv)?.[1].trim() ?? '');
  const sign = signature({ name: studentName, school: config.outreach?.school ?? '', linkedin: config.outreach?.linkedin_url ?? '' });
  const ctx = { facts, sources: [cv, digest, ...Object.values(candidate).map(String)].join('\n'), sign, student: { name: studentName, school: config.outreach?.school ?? '' }, lessons: deps.lessons ?? readLessons(paths.dataDir), tag: () => Math.random().toString(16).slice(2, 10), agent: config.agent ?? 'claude', dataDir: paths.dataDir, today, source: deps.source ?? 'session', root: paths.root, headless: deps.headless ?? runHeadless };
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
  const li = done.filter((j) => j.channel === 'linkedin');
  const slots = spreadTimes(li.length, { date: today, nowMs, timeZone: config.timezone || 'UTC', start: '09:00', end: '17:00' });
  const notBefore = new Map(li.map((j, i) => [j, slots[i]]));
  for (const j of done.filter((x) => x.channel === 'email')) notBefore.set(j, emailNotBefore({ nowMs, timeZone: j.contact.timezone || config.timezone || 'UTC', kind: j.kind }));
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
    ids = writeBatches(paths.dataDir, { date: today, kind: 'outreach', items });
  }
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
