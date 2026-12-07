#!/usr/bin/env node
// Outreach reply watch. `poll` runs by code (the schedule calls it about every 15 minutes) on the messages the Gmail
// connector, a paste or LinkedIn's notification emails hand over as a JSON file: it keeps the keys it has seen
// (data/outreach/reply-seen.json), so an old message costs nothing, and only a new reply from an outreach contact gets
// one drafting call, then a ping. Bounces go to data/outreach/bounces.tsv (the address and its pattern are not used
// again), a stop request to data/outreach/stops.tsv (no message to that person again on any channel), a referral to
// data/contacts.tsv as a referred row, an interview to data/outreach/credits.tsv with its source. A call gets proposed
// times and a prep brief, a referral a handoff kit and a thank-you, a closed posting or rejection a short thanks. Replies
// mirror the contact's tone. Every draft goes into a batch for the student's approval; nothing is sent here.
// `linkedin` reads the LinkedIn messaging page and the accepted-invitations page in the automation Chrome, after the risk
// acknowledgement, under the guard and its own hourly limit (linkedin.inbox_read); conversations where the contact wrote
// last go through the same poll, and accepted invitations are recorded in data/contacts.tsv.
// `gmail` reads the newest message of each recent Gmail conversation with an address an outreach email went to in the
// last 30 days (and delivery-failure mail) in the automation Chrome, then runs the same poll. The hourly scheduled job
// (scripts/autopilot.mjs --hourly) runs `gmail`, then `linkedin`, so replies and bounces are seen within the hour.
// Usage: reply-watch.mjs poll --input FILE.json [--dry-run] | linkedin | gmail   [--root R] [--data-dir D] [--today YYYY-MM-DD]
//   FILE.json: [{ id?, ts, from, subject, text, channel? }]
// Exit codes: 0 ok, 2 usage, 3 refused (linkedin: not acknowledged, guard, budget), 4 wait (hourly limit), 5 Gmail
// asks for a sign-in, 7 no Chrome.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendAction, detailValue, readActionLog } from '../lib/action-log.mjs';
import { UsageError, isMain, parseArgs, runCli } from '../lib/args.mjs';
import { writeBatches } from '../lib/batch-file.mjs';
import { withBrowser } from '../lib/cdp.mjs';
import { createClock } from '../lib/clock.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { SignInNeeded, listThreadIds, readThread, threadUrl } from '../lib/gmail-chrome.mjs';
import { runHeadless } from '../lib/headless.mjs';
import { readStyles } from '../lib/outreach-lessons.mjs';
import { ping } from '../lib/outreach-ping.mjs';
import { lower } from '../lib/outreach-state.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { runText } from '../lib/run.mjs';
import { appendTsv, readTsv } from '../lib/tsv.mjs';
import { append as appendLedger, zeroRow } from '../lib/usage-ledger.mjs';
import { domainOf, patternOf } from '../lib/shared/email-address.mjs';
import { emailNotBefore, jobIdOf, proposeTimes } from '../lib/shared/outreach-plan.mjs';
import { assembleEmail, assembleLinkedIn, contactNameProblem, draftPrompt, parseDrafts, signature, toneOf } from '../lib/shared/outreach-text.mjs';
import { bouncedAddress, handoffKit, inboxMessages, interviewSource, linkedinNotification, newMessages, parseAcceptedConnections, parseLinkedInInbox, prepBrief, reactionTo, replyEvent } from '../lib/shared/reply-watch.mjs';
import { evaluate } from './budget.mjs';
import { BOUNCES_FILE, splitName } from './email-address.mjs';
import { liveState } from './chrome.mjs';
import { linkedinGate, observeLinkedIn } from './linkedin-guard.mjs';
import { splitFrame } from '../lib/shared/linkedin-guard.mjs';
import { FOUND_FILE, appliedPostings, draftProblems, notAfterOf, readTemplates, recordStop, studentFacts } from './outreach-day.mjs';

export const SEEN_FILE = join('outreach', 'reply-seen.json');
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
 */
export function matchContact(m, { actionRows = [], found = [] }) {
  // A thread read from the LinkedIn messaging page names the sender in from.
  const note = m.channel === 'linkedin' ? { name: String(m.from ?? '').trim(), preview: m.text } : linkedinNotification(m);
  if (note) {
    const k = lower(note.name);
    const sent = [...actionRows].reverse().find((r) => r.action.startsWith('linkedin.') && lower(r.target) === k);
    const f = found.find((x) => lower(x.name) === k);
    const company = sent?.company ?? f?.company ?? '';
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

// One drafting call for one reply, in the contact's tone, checked like every outreach draft; held when it still fails.
// A LinkedIn reply keeps the contact's stored conversation style; reply-watch only reads the styles ledger, since a style
// starts at a first opener and this is never one.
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
    if (!flags.length) return { job, draft: { ...d, subject }, flags };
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
  const ctx = { facts, sources: [cv, digest, ...Object.values(candidate).map(String)].join('\n'), sign, student: { name: studentName, school: config.outreach?.school ?? '' }, templates: deps.templates ?? readTemplates(paths.dataDir), styles: deps.styles ?? readStyles(paths.dataDir), agent: config.agent ?? 'claude', dataDir: paths.dataDir, today, source: deps.source ?? 'scheduled', root: paths.root, headless: deps.headless ?? runHeadless };
  const applied = appliedPostings(paths.dataDir, actionRows);
  const items = [];
  const notes = [];
  let replies = 0;
  for (const m of fresh) {
    seen.add(m.key);
    const event = replyEvent(m);
    if (event === 'bounce') {
      const addr = bouncedAddress(m.text);
      if (addr && !dryRun) {
        const sentTo = actionRows.find((r) => r.action === 'gmail.send' && (r.detail ?? '').toLowerCase().includes(`email=${addr}`));
        await appendTsv(join(paths.dataDir, BOUNCES_FILE), ['date', 'email', 'domain', 'pattern'], [{ date: today, email: addr, domain: domainOf(addr), pattern: patternOf(addr, splitName(sentTo?.target)) ?? '' }]);
      }
      notes.push(`bounce from ${addr || 'an unknown address'}: not used again`);
      continue;
    }
    const who = matchContact(m, { actionRows, found });
    if (!who) continue;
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
      const times = proposeTimes({ nowMs: now.getTime(), timeZone: config.timezone || 'UTC' });
      extra.push(`Times to offer (${config.timezone || 'UTC'}): ${times.join(', ')}`);
      if (!dryRun) {
        mkdirSync(join(paths.dataDir, 'outreach', 'prep'), { recursive: true });
        writeFileSync(join(paths.dataDir, 'outreach', 'prep', `${today}-${lower(who.company).replace(/[^a-z0-9]+/g, '-')}.md`), `${prepBrief({ contact: who, company: who.company, title: posting.title, jobId: posting.jobId, lastReply: who.text })}\n`);
      }
    }
    if (event === 'referral-made') extra.push(handoffKit({ student: studentName, title: posting.title, company: who.company, jobId: posting.jobId, url: posting.url, blurbLines: cv.split('\n').filter((l) => /^\s*-\s/.test(l)).slice(0, 3).map((l) => l.replace(/^\s*-\s*/, '')) }));
    if (reaction.closePosting) notes.push(`${who.company}: the posting is closed; set its status (set-status.mjs) and send no referral ask for it`);
    if (event === 'rejection') notes.push(`${who.company}: rejection; record the outcome and keep the recruiter warm`);
    if (!reaction.draft) {
      notes.push(`${who.name} at ${who.company}: ${reaction.note}`);
      continue;
    }
    if (dryRun) {
      notes.push(`${who.name} at ${who.company}: ${event}; would draft a ${reaction.draft}`);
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
    const notBefore = who.channel === 'email' ? emailNotBefore({ nowMs: now.getTime(), timeZone: config.timezone || 'UTC', kind }) : now.toISOString();
    items.push({ company: who.company, role: `${who.name} (${event} ${kind}${who.channel === 'email' ? `, email to ${who.email}` : ''})`, score: null, preview: [text, ...extra].join('\n\n'), link: '', message: text, action: kind === 'reply' ? 'reply' : kind, channel: who.channel, target: who.name, not_before: notBefore, ...(res.job.style ? { style: res.job.style } : {}), ...(who.channel === 'email' ? { to: who.email, subject: res.draft.subject, ...(kind === 'reply' || kind === 'thanks' || kind === 'invite-reply' ? {} : { not_after: notAfterOf(notBefore) }) } : {}) });
  }
  if (!dryRun) writeSeen(paths.dataDir, seen);
  for (const n of notes) say(`reply-watch: ${n}`);
  const ids = !dryRun && items.length ? writeBatches(paths.dataDir, { date: today, kind: 'outreach', items }) : [];
  if (items.length) await ping({ dataDir: paths.dataDir, config, kind: 'reply', line: `${items.length} outreach repl${items.length === 1 ? 'y' : 'ies'} drafted in ${ids.join(', ')}`, count: items.length, fetchFn: deps.fetchFn, env: deps.env, now });
  say(`reply-watch: ${fresh.length} new message(s), ${replies} from outreach contacts, ${items.length} draft(s)${ids.length ? ` in ${ids.join(', ')}` : ''}`);
  return { new: fresh.length, replies, drafts: items.length, ids, notes };
}

// People on the connections page who had a connection request from the student and no accepted row yet get one
// (data/contacts.tsv stage accepted), so outreach-drafts sees the accept and drafts the warm opener.
export async function recordAccepted(paths, people, today) {
  const { rows } = await readTsv(join(paths.dataDir, 'contacts.tsv'));
  const actions = await readActionLog(join(paths.dataDir, 'action-log.tsv'));
  const add = [];
  for (const p of people) {
    const k = lower(p.name);
    const invited = actions.find((r) => r.action === 'linkedin.connect' && lower(r.target) === k) ?? rows.find((r) => lower(r.name) === k && r.stage === 'connect');
    if (!invited || rows.some((r) => lower(r.name) === k && r.stage === 'accepted') || add.some((a) => lower(a.name) === k)) continue;
    add.push({ date: today, company: invited.company, name: invited.target ?? invited.name, stage: 'accepted' });
  }
  if (add.length) await appendTsv(join(paths.dataDir, 'contacts.tsv'), ['date', 'company', 'name', 'stage'], add);
  return add.length;
}

async function cmdPoll({ paths, config, flags, now, today, deps, say }) {
  if (!flags.input) throw new UsageError('poll needs --input with the messages as JSON');
  await poll({ paths, config, today, now, input: flags.input, dryRun: Boolean(flags.dryRun), deps, say });
  return 0;
}

// The LinkedIn messaging page and the connections page (accepted invitations), each one read under the hourly limit.
async function cmdLinkedin({ paths, config, now, today, deps, say }) {
  const gate = await linkedinGate(paths, config);
  if (!gate.ok) {
    say(`reply-watch: ${gate.reason}; LinkedIn notification emails in Gmail stay the backup (poll --input)`);
    return 3;
  }
  const runner = deps.runner ?? runText;
  const dir = join(paths.dataDir, 'outreach');
  mkdirSync(dir, { recursive: true });
  for (const [name, url] of [['messages', MESSAGING_URL], ['accepted', ACCEPTED_URL]]) {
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
    let text;
    try {
      text = String(runner(process.execPath, [join(paths.packRoot, 'scripts', 'chrome.mjs'), 'read', url, '--frame', '--root', paths.root, '--data-dir', paths.dataDir], { cwd: paths.root, timeout: 120000 }) ?? '');
    } catch (err) {
      say(`reply-watch: LinkedIn page not read (${String(err?.stdout ?? err?.message ?? err).split('\n')[0]})`);
      return 7;
    }
    const page = splitFrame(text, url);
    text = page.text;
    const seen = await observeLinkedIn({ paths, config, page, now, today, deps });
    if (seen.mode !== 'run') {
      say(`reply-watch: LinkedIn showed a ${seen.verdict.state} page; LinkedIn jobs are ${seen.mode}`);
      return 3;
    }
    const file = join(dir, `linkedin-${name}-${today}.txt`);
    writeFileSync(file, text);
    if (name === 'messages') {
      const threads = parseLinkedInInbox(text);
      writeFileSync(join(dir, `linkedin-threads-${today}.json`), `${JSON.stringify(threads, null, 2)}\n`);
      say(`reply-watch: ${threads.length} LinkedIn conversation(s) read`);
      await poll({ paths, config, today, now, messages: inboxMessages(threads, now.toISOString()), deps, say });
    } else {
      say(`reply-watch: ${await recordAccepted(paths, parseAcceptedConnections(text), today)} accepted invitation(s) recorded`);
    }
  }
  return 0;
}

// At most this many conversations are opened per run; the poll's seen keys make a conversation read again cost no call.
export const REPLY_MAIL_CAP = 10;
const SENT_WINDOW_DAYS = 30;

// The Gmail search for outreach replies: conversations from an address an outreach email went to in the last 30 days,
// and delivery-failure mail, from the last 3 days. '' when no outreach email went out, so nothing is read.
export function replyQuery(actionRows, nowMs) {
  const since = nowMs - SENT_WINDOW_DAYS * 86400000;
  const addrs = [...new Set(actionRows.filter((r) => r.action === 'gmail.send' && detailValue(r.detail, 'followup') !== '1' && (r.ms ?? Date.parse(r.ts)) >= since).map((r) => String(detailValue(r.detail, 'email') ?? '').toLowerCase()).filter((a) => /^[^\s@()"]+@[^\s@()"]+\.[a-z]{2,}$/i.test(a)))];
  return addrs.length ? `newer_than:3d from:(${[...addrs, 'mailer-daemon', 'postmaster'].join(' OR ')})` : '';
}

// The newest message of each conversation the search shows (at most cap), as poll messages. The id is Gmail's message
// id, else the thread id and message count, so the same message has the same key on every run.
export async function readReplyMail({ port, query, cap = REPLY_MAIL_CAP, now = new Date(), browser = withBrowser }) {
  return browser(port, async (client) => {
    const out = [];
    for (const id of await listThreadIds(client, query, cap)) {
      const msg = await readThread(client, threadUrl(id)).catch(() => null);
      if (!msg?.text) continue;
      const when = Date.parse(String(msg.date ?? ''));
      out.push({ id: msg.id || `t-${id}-${msg.count ?? 0}`, ts: Number.isNaN(when) ? now.toISOString() : new Date(when).toISOString(), from: String(msg.from ?? ''), subject: '', text: String(msg.text), channel: 'email' });
    }
    return out;
  });
}

// Replies and bounces by email, read in the automation Chrome with no model call, then the same poll (one drafting call
// per new reply from an outreach contact; drafts go into a batch, nothing is sent here).
async function cmdGmail({ paths, config, now, today, deps, say }) {
  const actionRows = await readActionLog(join(paths.dataDir, 'action-log.tsv'));
  const query = replyQuery(actionRows, now.getTime());
  if (!query) {
    say('reply-watch: no outreach email went out in the last 30 days; no Gmail read');
    return 0;
  }
  const live = await (deps.chromeState ?? (() => liveState(paths.dataDir)))();
  if (!live?.port) {
    say('reply-watch: the automation Chrome is not running; Gmail replies are read on the next run');
    return 7;
  }
  let messages;
  try {
    messages = await (deps.readReplyMail ?? readReplyMail)({ port: live.port, query, now, ...(deps.browser ? { browser: deps.browser } : {}) });
  } catch (err) {
    if (err instanceof SignInNeeded) {
      say(`reply-watch: ${err.message}`);
      return 5;
    }
    throw err;
  }
  await appendLedger(paths.dataDir, zeroRow({ date: today, step: 'gmail-read', feature: 'P4', rows: messages.length }));
  say(`reply-watch: ${messages.length} Gmail conversation(s) read`);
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
