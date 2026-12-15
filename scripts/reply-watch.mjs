#!/usr/bin/env node
// Outreach reply watch. `poll` runs by code (the schedule calls it about every 15 minutes) on the messages the Gmail
// connector, a paste or LinkedIn's notification emails hand over as a JSON file: it keeps the keys it has seen
// (data/outreach/reply-seen.json), so an old message costs nothing, and only a new reply from an outreach contact gets
// one drafting call, then a ping. Bounces go to data/outreach/bounces.tsv (the address and its pattern are not used
// again), a stop request to data/outreach/stops.tsv (no message to that person again on any channel), a referral to
// data/contacts.tsv as a referred row, an interview to data/outreach/credits.tsv with its source. A call gets proposed
// times and a prep brief, a referral a handoff kit and a thank-you, a closed posting or rejection a short thanks. Replies
// mirror the contact's tone. Every draft goes into a batch for the student's approval; nothing is sent here.
// `linkedin` reads the LinkedIn messaging page and the accepted-invitations page through the read runner
// (lib/read-runner.mjs readPage, Claude in Chrome in the student's own Chrome), after the risk acknowledgement, under the
// guard and its own hourly limit (linkedin.inbox_read); lib/linkedin-read.mjs finishMessages hands conversations where
// the contact wrote last to the same poll, and finishAccepted records accepted invitations in data/contacts.tsv.
// `gmail` reads the newest messages of recent Gmail conversations with an address an outreach email went to in the last
// 30 days (and delivery-failure mail) through readGmail, then runs the same poll. Both run only while the read gate is
// open (readGateOpen; gmail also needs the probe's gmail task); with it closed they exit 7 and the browser queue lists
// the read. The hourly scheduled job
// (scripts/autopilot.mjs --hourly) runs `gmail`, then `linkedin`, so replies and bounces are seen within the hour.
// Usage: reply-watch.mjs poll --input FILE.json [--dry-run] | linkedin | gmail   [--root R] [--data-dir D] [--today YYYY-MM-DD]
//   FILE.json: [{ id?, ts, from, subject, text, channel? }]
// Exit codes: 0 ok, 2 usage, 3 refused (linkedin: not acknowledged, guard, budget), 4 wait (hourly limit), 7 not read
// (scheduled reads off, or the read runner skipped the page; the browser queue lists the read).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendAction, detailValue, readActionLog } from '../lib/action-log.mjs';
import { UsageError, isMain, parseArgs, runCli } from '../lib/args.mjs';
import { writeBatches } from '../lib/batch-file.mjs';
import { createClock } from '../lib/clock.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { runHeadless } from '../lib/headless.mjs';
import { readStyles } from '../lib/outreach-lessons.mjs';
import { ping } from '../lib/outreach-ping.mjs';
import { contactRecords, interviewerSet, inviteAccepted, isInterviewer, lower, readInterviewStore } from '../lib/outreach-state.mjs';
import { domainMatches } from '../lib/outcome-rules.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { readGmail, readPage, readProbeRecord } from '../lib/read-runner.mjs';
import { readGateOpen } from '../lib/shared/read-runner-core.mjs';
import { appendTsv, readTsv } from '../lib/tsv.mjs';
import { domainOf, patternOf } from '../lib/shared/email-address.mjs';
import { emailNotBefore, jobIdOf, proposeTimes } from '../lib/shared/outreach-plan.mjs';
import { assembleEmail, assembleLinkedIn, contactNameProblem, draftPrompt, parseDrafts, signature, toneOf } from '../lib/shared/outreach-text.mjs';
import { bouncedAddress, handoffKit, interviewSource, linkedinAccepted, linkedinNotification, newMessages, prepBrief, reactionTo, replyEvent } from '../lib/shared/reply-watch.mjs';
import { evaluate } from './budget.mjs';
import { BOUNCES_FILE, harvestInbox, harvestSamples, ownAddresses, splitName } from './email-address.mjs';
import { guardSkip, linkedinGate } from './linkedin-guard.mjs';
import { FOUND_FILE, appliedPostings, draftProblems, notAfterOf, readTemplates, recordStop, studentFacts } from './outreach-day.mjs';
import { draftAgent, unsupportedFlag, verifierAgent, verifyClaims } from './outreach-drafts.mjs';
import { outreachState } from './outreach-state.mjs';
import { trackerCompanies } from './inbox.mjs';
import { append as appendLedger, runSource, zeroRow } from '../lib/usage-ledger.mjs';
import { companyKey } from '../lib/company-key.mjs';

export const SEEN_FILE = join('outreach', 'reply-seen.json');
// The rows of a LinkedIn message the owner sent or may have sent (an unconfirmed click).
const OUTBOUND_LINKEDIN = ['linkedin.connect', 'linkedin.message', 'linkedin.nudge', 'linkedin.pending'];
export const INBOX_ACTION = 'linkedin.inbox_read';
const MESSAGING_URL = 'https://www.linkedin.com/messaging/';
const ACCEPTED_URL = 'https://www.linkedin.com/mynetwork/invite-connect/connections/';
const SEEN_KEEP = 2000;
const emailIn = (from) => /<?([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})>?/i.exec(String(from ?? ''))?.[1]?.toLowerCase() ?? '';
const first = (name) => String(name ?? '').trim().split(/\s+/)[0] ?? '';

function readSeen(dataDir) {
  try {
    return new Set(JSON.parse(readFileSync(join(dataDir, SEEN_FILE), 'utf8')));
  } catch {
    return new Set();
  }
}
function writeSeen(dataDir, seen) {
  mkdirSync(join(dataDir, 'outreach'), { recursive: true });
  writeFileSync(join(dataDir, SEEN_FILE), `${JSON.stringify([...seen].slice(-SEEN_KEEP))}\n`);
}

/**
 * matchContact(message, { actionRows, found }) -> { name, company, channel, email, headline } | null
 * An email reply matches the address an outreach email went to (gmail.send email=) or a found contact's address; a LinkedIn
 * notification email matches by the sender's name. Anything else is not an outreach reply and is left to inbox.mjs.
 * A LinkedIn sender whose name belongs to contacts at more than one company is returned as { name, ambiguous: [companies] }
 * instead: the message names no company, so a guess would log the reply, and draft the answer, for the wrong person.
 */
export function matchContact(m, { actionRows = [], found = [] }) {
  // A thread read from the LinkedIn messaging page names the sender in from.
  const note = m.channel === 'linkedin' ? { name: String(m.from ?? '').trim(), preview: m.text } : linkedinNotification(m);
  if (note) {
    const k = lower(note.name);
    const keyOf = (company) => companyKey(company) || lower(company);
    const named = actionRows.filter((r) => r.action.startsWith('linkedin.') && lower(r.target) === k && r.company);
    const foundNamed = found.filter((x) => lower(x.name) === k && x.company);
    // found.tsv also holds people a search turned up and nobody wrote to; a namesake there must not hide the reply of the
    // person who was actually written to, so a send decides the company and found.tsv counts only when there is none.
    const sends = named.filter((r) => OUTBOUND_LINKEDIN.includes(r.action));
    const pool = sends.length ? sends : named.length ? named : foundNamed;
    const companies = new Map(pool.map((r) => [keyOf(r.company), r.company]));
    if (companies.size > 1) return { name: note.name, ambiguous: [...companies.values()] };
    const company = (pool === foundNamed ? pool[0] : pool.at(-1))?.company ?? '';
    const f = foundNamed.find((x) => keyOf(x.company) === keyOf(company));
    return company ? { name: note.name, company, channel: 'linkedin', email: '', headline: f?.headline ?? '', text: note.preview } : null;
  }
  const addr = emailIn(m.from);
  if (!addr) return null;
  const sent = [...actionRows].reverse().find((r) => r.action === 'gmail.send' && (/(?:^|;)email=([^;]*)/.exec(r.detail ?? '')?.[1] ?? '').toLowerCase() === addr);
  const f = found.find((x) => lower(x.email) === addr);
  if (!sent && !f) return null;
  return { name: sent?.target ?? f?.name, company: sent?.company ?? f?.company, channel: 'email', email: addr, headline: f?.headline ?? '', text: m.text };
}

// What a contact did, in the action log budget.mjs and outreach-state read: every matched reply is a linkedin.reply
// (once per message key, the same detail budget.mjs log --reply writes), and a stop is also a linkedin.declined, so no
// nudge, follow-up or second message passes the send check and outreach-drafts drafts nothing more for that person.
async function logObserved({ paths, actionRows, now, today }, action, who, key = '') {
  const k = String(key).replace(/[;=\s]/g, '');
  const same = (r) => r.action === action && lower(r.target) === lower(who.name) && lower(r.company) === lower(who.company) && (action !== 'linkedin.reply' || detailValue(r.detail, 'reply') === k);
  if (actionRows.some(same)) return;
  const row = { ts: now.toISOString(), date: today, session: 'reply-watch', action, target: who.name, company: who.company, approval: '', detail: k && action === 'linkedin.reply' ? `reply=${k}` : '' };
  await appendAction(join(paths.dataDir, 'action-log.tsv'), row);
  actionRows.push({ ...row, ms: now.getTime() });
}

const DRAFT_KIND = { thanks: 'thanks', 'invite-reply': 'invite-reply', reply: 'reply' };

// outreach-state's due referral ask for this contact (with the channel it goes on), else undefined. An interviewer never
// gets one: outreach-day and outreach-drafts drop interviewers from their due contacts (QR1B-8), so an ask said to be
// coming would never be drafted and the reply would go unanswered; their reply is drafted here like any other (OU-4).
const askDue = async (dataDir, who, now, contactRows) => {
  if (isInterviewer(interviewerSet({ contactRows, store: readInterviewStore(dataDir) }), who.name, who.company)) return undefined;
  return (await outreachState(dataDir, now)).due.find((d) => d.action === 'referral-ask' && lower(d.name) === lower(who.name) && lower(d.company) === lower(who.company));
};

// One drafting call for one reply, in the contact's tone, checked like every outreach draft; held when it still fails.
// A LinkedIn reply keeps the contact's stored conversation style; reply-watch only reads the styles ledger, since a style
// starts at a first opener and this is never one.
// The clock's zone (config timezone, else the profile's, else the machine's; lib/config.mjs resolves the first two), so
// offered times and send windows are the student's local hours, never UTC.
const zoneOf = (config) => createClock({ timezone: config?.timezone }).timeZone;

async function draftReply({ who, kind, posting, ctx }) {
  const style = who.channel === 'linkedin' ? (ctx.styles?.get(`${lower(who.name)}|${lower(who.company)}`)?.style ?? '') : '';
  const item = { id: '1', channel: who.channel, kind: who.channel === 'linkedin' && kind === 'invite-reply' ? 'reply' : kind, contact: { name: who.name, headline: who.headline }, replyText: who.text, ...(style ? { style } : {}) };
  const job = { ...item, company: who.company, title: posting.title, jobId: posting.jobId };
  const prompt = draftPrompt({ items: [item], facts: ctx.facts, posting: { company: who.company, title: posting.title, jobId: posting.jobId }, student: ctx.student, tone: toneOf(who.text), templates: ctx.templates, tag: Math.random().toString(16).slice(2, 10) });
  let flags = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    let d;
    try {
      const res = await ctx.headless({ agent: ctx.agent, prompt: attempt ? `${prompt}\n\nYour last draft broke these rules: ${flags.join('; ')}. Write it again.` : prompt, step: 'reply-watch', feature: 'P4', dataDir: ctx.dataDir, date: ctx.today, source: ctx.source, root: ctx.root });
      d = parseDrafts(res.text).drafts[0];
    } catch (err) {
      return { job, flags: [`the drafting call failed (${String(err?.message ?? err).split('\n')[0]})`] };
    }
    if (!d) {
      flags = ['no draft returned'];
      continue;
    }
    const subject = who.channel === 'email' ? d.subject || `Re: ${posting.title || who.company}`.slice(0, 60) : '';
    flags = draftProblems({ ...job, kind: item.kind }, { ...d, subject }, ctx).filter((f) => !/first email carries no link/.test(f));
    if (flags.length) continue;
    // The claim check outreach-drafts runs (verifyClaims) on the text as sent; unsupported claims get the second
    // attempt, a failed check holds the reply.
    if (!ctx.verify) return { job, draft: { ...d, subject }, flags };
    const text = who.channel === 'email' ? assembleEmail({ first: first(who.name), body: d.body, sign: ctx.sign }) : assembleLinkedIn({ first: first(who.name), body: d.body });
    const body = String(d.body ?? '');
    const res = await ctx.verify({ contact: { name: who.name, company: who.company }, title: posting.title, replyText: who.text, draft: text, frame: text.split('\n').filter((l) => l.trim() && !body.includes(l.trim())) });
    if (res.flag) return { job, flags: [res.flag] };
    if (!res.claims.length) return { job, draft: { ...d, subject }, flags: [] };
    flags = [unsupportedFlag(res.claims)];
  }
  return { job, flags };
}

export async function poll({ paths, config, today, now, input, messages: given = null, dryRun = false, deps = {}, say = console.log }) {
  let messages = given;
  if (!messages) {
    if (!existsSync(input)) throw new UsageError(`no such file ${input}`);
    messages = JSON.parse(readFileSync(input, 'utf8'));
    if (!Array.isArray(messages)) throw new UsageError('--input must hold a JSON list of messages');
  }
  // The session start reads this mark: replies were checked, so it does not ask again for REPLY_CHECK_HOURS.
  if (!dryRun) {
    mkdirSync(paths.dataDir, { recursive: true });
    writeFileSync(join(paths.dataDir, REPLY_POLL_MARK), `${(now instanceof Date ? now : new Date()).getTime()}\n`);
  }
  const seen = readSeen(paths.dataDir);
  const fresh = newMessages(messages, seen);
  if (!fresh.length) {
    say('reply-watch: no new messages');
    return { new: 0, drafts: 0, ids: [] };
  }
  const actionRows = await readActionLog(join(paths.dataDir, 'action-log.tsv'));
  const { rows: found } = await readTsv(join(paths.dataDir, FOUND_FILE));
  const { rows: contactRows } = await readTsv(join(paths.dataDir, 'contacts.tsv'));
  // The same fact source as outreach-day: cv.md, article-digest.md and the profile candidate block.
  const { cv, digest, candidate, facts } = studentFacts({ ...paths, configDir: paths.configDir ?? join(paths.root, 'config') });
  const studentName = String(candidate.full_name ?? '').trim() || (/^#\s+([^:\n]+)/m.exec(cv)?.[1].trim() ?? '');
  const sign = signature({ name: studentName, school: config.outreach?.school ?? '', linkedin: config.outreach?.linkedin_url ?? '' });
  const ctx = { facts, sources: [cv, digest, ...Object.values(candidate).map(String)].join('\n'), sign, student: { name: studentName, school: config.outreach?.school ?? '' }, templates: deps.templates ?? readTemplates(paths.dataDir), styles: deps.styles ?? readStyles(paths.dataDir), agent: deps.agent ?? draftAgent(config, (l) => say(l.replace(/^outreach-drafts:/, 'reply-watch:'))), dataDir: paths.dataDir, today, source: deps.source ?? runSource(), root: paths.root, headless: deps.headless ?? runHeadless };
  // Every reply draft that passes the rails goes through the claim check outreach-drafts runs (verifyClaims, the drafting
  // agent: Claude at Sonnet, else codex). With an injected runner (deps.headless) and no deps.verify the
  // check still runs, through that runner; only an explicit deps.verify of false (or null) turns it off.
  ctx.verify = deps.verify === false || deps.verify === null ? null : deps.verify ? deps.verify : (v) => verifyClaims({ ...v, cv, digest, agent: verifierAgent(ctx.agent, deps.resolveAgentPath), dataDir: paths.dataDir, root: paths.root, date: today, source: ctx.source, headless: ctx.headless });
  const applied = appliedPostings(paths.dataDir, actionRows);
  const appsFile = join(paths.dataDir, 'applications.md');
  const tracked = trackerCompanies(existsSync(appsFile) ? readFileSync(appsFile, 'utf8') : '');
  const items = [];
  const notes = [];
  let replies = 0;
  for (const m of fresh) {
    seen.add(m.key);
    const event = replyEvent(m);
    // A real address in an inbox email (the sender line or a signature, next to a name, on an employer domain) is kept as
    // a sample, so the domain's pattern can be learned without a manual sample.
    if (event !== 'bounce' && m.channel !== 'linkedin' && !dryRun) await harvestSamples({ paths, text: `${m.from ?? ''}\n${m.text ?? ''}`, source: 'inbox', today, own: [candidate.email, config.outreach?.ping_address] });
    if (event === 'bounce') {
      const addr = bouncedAddress(m.text);
      if (addr && !dryRun) {
        const sentTo = actionRows.find((r) => r.action === 'gmail.send' && (r.detail ?? '').toLowerCase().includes(`email=${addr}`));
        await appendTsv(join(paths.dataDir, BOUNCES_FILE), ['date', 'email', 'domain', 'pattern'], [{ date: today, email: addr, domain: domainOf(addr), pattern: patternOf(addr, splitName(sentTo?.target)) ?? '' }]);
      }
      notes.push(`bounce from ${addr || 'an unknown address'}: not used again`);
      continue;
    }
    // LinkedIn's "accepted your invitation" email records the accept the way the accepted-invitations page read does.
    const accepted = linkedinAccepted(m);
    if (accepted) {
      if (!dryRun && (await recordAccepted(paths, [accepted], today))) notes.push(`${accepted.name} accepted your LinkedIn invitation (notification email)`);
      continue;
    }
    const who = matchContact(m, { actionRows, found });
    if (!who) continue;
    if (who.ambiguous) {
      // Left unseen so every later read shows it again: a scheduled run keeps only the exit code, and a stop request
      // marked seen here would never be read again.
      seen.delete(m.key);
      notes.push(`LinkedIn reply from ${who.name}: that name was written to at ${who.ambiguous.join(' and ')}, so it is not logged or drafted and stays unread; read it yourself`);
      continue;
    }
    replies++;
    const log = { paths, actionRows, now, today };
    if (!dryRun) await logObserved(log, 'linkedin.reply', who, m.key);
    const reaction = reactionTo(event);
    const history = actionRows.filter((r) => lower(r.company) === lower(who.company));
    const app = applied.get(lower(who.company));
    const posting = { title: app?.title ?? '', url: app?.url ?? '', jobId: jobIdOf({ url: app?.url ?? '' }) };
    if (reaction.stop) {
      if (!dryRun) {
        await recordStop(paths.dataDir, { name: who.name, company: who.company, date: today });
        await logObserved(log, 'linkedin.declined', who);
      }
      notes.push(`${who.name} at ${who.company} asked to stop: no more messages on any channel`);
      continue;
    }
    if (!dryRun && event === 'referral-made') await appendTsv(join(paths.dataDir, 'contacts.tsv'), ['date', 'company', 'name', 'stage'], [{ date: today, company: who.company, name: who.name, stage: 'referred' }]);
    if (!dryRun && reaction.creditInterview) {
      const referred = contactRows.some((r) => lower(r.company) === lower(who.company) && r.stage === 'referred');
      await appendTsv(join(paths.dataDir, 'outreach', 'credits.tsv'), ['date', 'company', 'contact', 'source'], [{ date: today, company: who.company, contact: who.name, source: interviewSource(history, { referred }) }]);
    }
    const extra = [];
    if (reaction.proposeTimes) {
      const times = proposeTimes({ nowMs: now.getTime(), timeZone: zoneOf(config) });
      extra.push(`Times to offer (${zoneOf(config)}): ${times.join(', ')}`);
      if (!dryRun) {
        mkdirSync(join(paths.dataDir, 'outreach', 'prep'), { recursive: true });
        writeFileSync(join(paths.dataDir, 'outreach', 'prep', `${today}-${lower(who.company).replace(/[^a-z0-9]+/g, '-')}.md`), `${prepBrief({ contact: who, company: who.company, title: posting.title, jobId: posting.jobId, lastReply: who.text })}\n`);
      }
    }
    if (event === 'referral-made') extra.push(handoffKit({ student: studentName, title: posting.title, company: who.company, jobId: posting.jobId, url: posting.url, blurbLines: cv.split('\n').filter((l) => /^\s*-\s/.test(l)).slice(0, 3).map((l) => l.replace(/^\s*-\s*/, '')) }));
    if (reaction.closePosting) notes.push(`${who.company}: the posting is closed; set its status (set-status.mjs) and send no referral ask for it`);
    if (event === 'rejection') notes.push(`${who.company}: rejection; record the outcome and keep the recruiter warm`);
    // An interview invite mailed from a tracked company's own address is outcome mail: the inbox step answers it, and
    // after-apply drafts the reply with three times to offer. A second reply drafted here would put two answers to one
    // invite up for approval (OU-6), so this one is left to the inbox step.
    if (event === 'interview' && who.channel === 'email' && tracked.some((c) => domainMatches(m.from, c))) {
      notes.push(`${who.name} at ${who.company}: interview invite; the inbox step answers it (after-apply drafts the reply with times), so no second reply is drafted here`);
      continue;
    }
    if (!reaction.draft) {
      notes.push(`${who.name} at ${who.company}: ${reaction.note}`);
      continue;
    }
    if (dryRun) {
      notes.push(`${who.name} at ${who.company}: ${event}; would draft a ${reaction.draft}`);
      continue;
    }
    // With this reply logged, outreach-state may now recommend the referral ask. A no-ask reply drafted here would take
    // that turn (once it is sent, no ask is due) or race the ask outreach-day drafts, so the outreach round drafts the
    // ask instead; the ask is the answer to this reply, on the channel of the contact's last message (email for a
    // contact the conversation ran with by email). A call request still gets its times now.
    const ask = reaction.draft === 'reply' && !reaction.proposeTimes ? await askDue(paths.dataDir, who, now, contactRows) : undefined;
    if (ask) {
      notes.push(`${who.name} at ${who.company}: outreach-state recommends the referral ask now; the next outreach round drafts it ${ask.channel === 'email' ? 'by email' : 'on LinkedIn'} as the answer to this reply, so no separate reply is drafted`);
      continue;
    }
    const badName = contactNameProblem(who.name);
    if (badName) {
      notes.push(`a reply at ${who.company}: ${badName}`);
      continue;
    }
    const res = await draftReply({ who, kind: DRAFT_KIND[reaction.draft] ?? 'reply', posting, ctx });
    if (res.flags.length) {
      notes.push(`${who.name} at ${who.company}: reply draft held: ${res.flags.join('; ')}`);
      continue;
    }
    const text = who.channel === 'email' ? assembleEmail({ first: first(who.name), body: res.draft.body, sign }) : assembleLinkedIn({ first: first(who.name), body: res.draft.body });
    const kind = res.job.kind;
    const notBefore = who.channel === 'email' ? emailNotBefore({ nowMs: now.getTime(), timeZone: zoneOf(config), kind }) : now.toISOString();
    items.push({ company: who.company, role: `${who.name} (${event} ${kind}${who.channel === 'email' ? `, email to ${who.email}` : ''})`, score: null, preview: [text, ...extra].join('\n\n'), link: '', message: text, action: kind === 'reply' ? 'reply' : kind, channel: who.channel, target: who.name, not_before: notBefore, ...(res.job.style ? { style: res.job.style } : {}), ...(who.channel === 'email' ? { to: who.email, subject: res.draft.subject, ...(kind === 'reply' || kind === 'thanks' || kind === 'invite-reply' ? {} : { not_after: notAfterOf(notBefore) }) } : {}) });
  }
  if (!dryRun) writeSeen(paths.dataDir, seen);
  for (const n of notes) say(`reply-watch: ${n}`);
  const ids = !dryRun && items.length ? writeBatches(paths.dataDir, { date: today, kind: 'outreach', items }) : [];
  if (items.length) await ping({ dataDir: paths.dataDir, root: paths.root, config, kind: 'reply', line: `${items.length} outreach repl${items.length === 1 ? 'y' : 'ies'} drafted in ${ids.join(', ')}`, count: items.length, fetchFn: deps.fetchFn, env: deps.env, now });
  say(`reply-watch: ${fresh.length} new message(s), ${replies} from outreach contacts, ${items.length} draft(s)${ids.length ? ` in ${ids.join(', ')}` : ''}`);
  return { new: fresh.length, replies, drafts: items.length, ids, notes };
}

// People on the connections page matched to a sent connection request (a logged linkedin.connect or a contacts.tsv
// connect row) that is not accepted yet get an accepted row (data/contacts.tsv stage accepted), so outreach-drafts sees
// the accept and drafts the warm opener. The match is the contact record (lib/outreach-state.mjs), so an invite already
// taken, or a namesake with no sent request, records nothing.
export async function recordAccepted(paths, people, today) {
  const { rows } = await readTsv(join(paths.dataDir, 'contacts.tsv'));
  const actions = await readActionLog(join(paths.dataDir, 'action-log.tsv'));
  const records = contactRecords(rows, actions);
  const add = [];
  for (const p of people) {
    const k = lower(p.name);
    const invited = records.find((c) => lower(c.name) === k && c.connects > 0 && !inviteAccepted(c));
    if (!invited || add.some((a) => lower(a.name) === k)) continue;
    add.push({ date: today, company: invited.company, name: invited.name, stage: 'accepted' });
  }
  if (add.length) await appendTsv(join(paths.dataDir, 'contacts.tsv'), ['date', 'company', 'name', 'stage'], add);
  return add.length;
}

async function cmdPoll({ paths, config, flags, now, today, deps, say }) {
  if (!flags.input) throw new UsageError('poll needs --input with the messages as JSON');
  await poll({ paths, config, today, now, input: flags.input, dryRun: Boolean(flags.dryRun), deps, say });
  return 0;
}

export const READS_OFF_REFUSAL = 'scheduled reads off; the browser queue lists this read';
const gateOpen = (paths, config, deps, task) => readGateOpen(config, deps.probe !== undefined ? deps.probe : readProbeRecord(paths), task);

// The LinkedIn messaging page and the connections page (accepted invitations), each one read under the hourly limit.
async function cmdLinkedin({ paths, config, now, today, deps, say }) {
  const gate = await linkedinGate(paths, config);
  if (!gate.ok) {
    say(`reply-watch: ${gate.reason}; LinkedIn notification emails in Gmail stay the backup (poll --input)`);
    return 3;
  }
  if (!gateOpen(paths, config, deps, 'page')) {
    say(`reply-watch: ${READS_OFF_REFUSAL}`);
    return 7;
  }
  const { finishAccepted, finishMessages } = await import('../lib/linkedin-read.mjs');
  for (const [name, id, url] of [['messages', 'linkedin-messages', MESSAGING_URL], ['accepted', 'linkedin-accepted', ACCEPTED_URL]]) {
    const history = await readActionLog(join(paths.dataDir, 'action-log.tsv'));
    const verdict = evaluate({ action: INBOX_ACTION, args: { target: name }, history, config, session: 'reply-watch', now });
    if (verdict.status === 'wait') {
      say(`reply-watch: hourly LinkedIn inbox limit; earliest ${verdict.earliest}`);
      return 4;
    }
    if (verdict.status !== 'ok') {
      say(`reply-watch: ${verdict.reason}`);
      return 3;
    }
    await appendAction(join(paths.dataDir, 'action-log.tsv'), { ts: now.toISOString(), date: today, session: 'reply-watch', action: INBOX_ACTION, target: name, company: '', approval: '', detail: '' });
    const res = await (deps.readPage ?? readPage)({ paths, id, kind: 'replies', url, today, say: () => {} });
    if (!res?.ok) {
      await guardSkip({ paths, config, reason: res?.reason, url, now, today, deps });
      say(`reply-watch: LinkedIn page not read (skipped: ${res?.reason ?? 'error'}; the browser queue lists it)`);
      return 7;
    }
    const done = name === 'messages'
      ? await finishMessages({ paths, config, output: res.output, now, today, deps, say })
      : await finishAccepted({ paths, config, output: res.output, now, today, deps });
    if (done.mode !== 'run') {
      say(`reply-watch: LinkedIn showed a ${done.state} page; LinkedIn jobs are ${done.mode}`);
      return 3;
    }
    say(name === 'messages' ? `reply-watch: ${done.read} LinkedIn conversation(s) read` : `reply-watch: ${done.recorded} accepted invitation(s) recorded`);
  }
  return 0;
}

// At most this many conversations are opened per run; the poll's seen keys make a conversation read again cost no call.
export const REPLY_MAIL_CAP = 10;
const SENT_WINDOW_DAYS = 30;

// The Gmail search for outreach replies: conversations from an address an outreach email went to in the last 30 days,
// and delivery-failure mail, from the last 3 days. '' when no outreach email went out, so nothing is read.
export function replyQuery(actionRows, nowMs) {
  const addrs = outreachAddresses(actionRows, nowMs);
  return addrs.length ? `newer_than:3d from:(${[...addrs, 'mailer-daemon', 'postmaster'].join(' OR ')})` : '';
}

// The addresses an outreach email (a follow-up aside) went to in the last SENT_WINDOW_DAYS days, lowercase, once each.
export function outreachAddresses(actionRows, nowMs) {
  const since = nowMs - SENT_WINDOW_DAYS * 86400000;
  return [...new Set(actionRows.filter((r) => r.action === 'gmail.send' && detailValue(r.detail, 'followup') !== '1' && (r.ms ?? Date.parse(r.ts)) >= since).map((r) => String(detailValue(r.detail, 'email') ?? '').toLowerCase()).filter((a) => /^[^\s@()"]+@[^\s@()"]+\.[a-z]{2,}$/i.test(a)))];
}

/**
 * inboxReplies(messages, actionRows, now) -> the daily inbox pass's messages ({ id, from, subject, snippet, excerpt,
 * date }) that are the poll's to read, as poll messages: mail from an address an outreach email went to
 * (outreachAddresses), and LinkedIn's new-message and invitation-accepted notification emails (linkedinNotification,
 * linkedinAccepted). The text is the excerpt the pass copied from the body, else the snippet. Reading them here lets
 * replies get drafts and accepts move to the opener every day without the Chrome read; nothing is sent.
 */
export function inboxReplies(messages, actionRows, now = new Date()) {
  const addrs = new Set(outreachAddresses(actionRows, now.getTime()));
  const asMail = (m) => ({ from: String(m?.from ?? ''), subject: String(m?.subject ?? ''), text: String(m?.excerpt || m?.snippet || '') });
  const picked = (messages ?? []).filter((m) => m?.id && (linkedinNotification(asMail(m)) || linkedinAccepted(asMail(m)) || addrs.has(emailIn(m.from))));
  return replyMessages(picked.map((m) => ({ id: m.id, date: m.date, ...asMail(m), text: asMail(m).text || String(m.subject ?? '') })), now);
}

// readGmail messages as poll messages: the Gmail message id is the key, so the same message has the same key on every
// run; a message with no id gets one from its sender, date and subject, so two such messages never share a key. The
// subject is kept. A message with no text is dropped.
export function replyMessages(messages, now = new Date()) {
  return messages.filter((m) => m?.text).map((m) => {
    const when = Date.parse(String(m.date ?? ''));
    const subject = String(m.subject ?? '');
    const id = String(m.id ?? '').trim() || `noid:${lower(m.from)}|${String(m.date ?? '')}|${subject}`;
    return { id, ts: Number.isNaN(when) ? now.toISOString() : new Date(when).toISOString(), from: String(m.from ?? ''), subject, text: String(m.text), channel: 'email' };
  });
}

// Replies and bounces by email, read through readGmail, then the same poll (one drafting call per new reply from an
// outreach contact; drafts go into a batch, nothing is sent here).
// The reply mail this read already holds goes through the inbox harvester too (scripts/email-address.mjs harvestInbox:
// address pattern samples and recruiting role inboxes from mail on a company's own domain), so address learning does not
// wait for the inbox pass. The companies are the tracker's and those an outreach email went to. No network call; a
// failed harvest is one line and the poll goes on.
export const REPLY_POLL_MARK = '.reply-watch-last-poll';
export async function harvestReplies({ paths, config, messages, actionRows = [], today, say = () => {} }) {
  try {
    const apps = join(paths.dataDir, 'applications.md');
    const tracked = existsSync(apps) ? trackerCompanies(readFileSync(apps, 'utf8')).map((c) => c.name) : [];
    const companies = [...new Set([...tracked, ...actionRows.filter((r) => r.action === 'gmail.send' && r.company).map((r) => r.company)])];
    return await harvestInbox({ paths, messages: messages.filter((m) => m.channel !== 'linkedin'), companies, today, own: ownAddresses(paths, config ?? {}) });
  } catch (err) {
    say(`reply-watch: address harvest skipped (${String(err?.message ?? err).split('\n')[0]})`);
    return 0;
  }
}

async function cmdGmail({ paths, config, now, today, deps, say }) {
  const actionRows = await readActionLog(join(paths.dataDir, 'action-log.tsv'));
  const query = replyQuery(actionRows, now.getTime());
  if (!query) {
    say('reply-watch: no outreach email went out in the last 30 days; no Gmail read');
    return 0;
  }
  if (!gateOpen(paths, config, deps, 'gmail')) {
    say(`reply-watch: ${READS_OFF_REFUSAL}`);
    return 7;
  }
  const res = await (deps.readGmail ?? readGmail)({ paths, id: 'replies-gmail', kind: 'replies', query, cap: REPLY_MAIL_CAP, today, say: () => {} });
  if (!res?.ok) {
    say(`reply-watch: Gmail replies not read (skipped: ${res?.reason ?? 'error'}; the browser queue lists it)`);
    return 7;
  }
  const messages = replyMessages(res.messages ?? [], now);
  say(`reply-watch: ${messages.length} Gmail message(s) read`);
  await harvestReplies({ paths, config, messages, actionRows, today, say });
  // One ledger row per Gmail read (no model call here; drafting calls write their own rows).
  await appendLedger(paths.dataDir, zeroRow({ date: today, step: 'gmail-read', feature: 'M7', rows: messages.length }));
  await poll({ paths, config, today, now, messages, deps, say });
  return 0;
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const { command, flags } = parseArgs(argv, { commands: ['poll', 'linkedin', 'gmail'], flags: { input: 'string', 'dry-run': 'boolean' } });
  if (!command) throw new UsageError('use poll, linkedin or gmail');
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const config = (await loadStudentConfig({ root: paths.root })) ?? {};
  const clock = createClock({ today: flags.today, timezone: config.timezone, ...(deps.nowFn ? { nowFn: deps.nowFn } : {}) });
  const say = deps.say ?? ((l) => console.log(l));
  const args = { paths, config, flags, now: clock.now(), today: clock.today(), deps, say };
  return { poll: cmdPoll, linkedin: cmdLinkedin, gmail: cmdGmail }[command](args);
}

if (isMain(import.meta.url)) await runCli(() => main());
