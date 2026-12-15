// Where each outreach contact stands, from data/contacts.tsv (date, company, name, stage) plus the budget action log.
// Outreach is warm first: an opener with no ask, replies answered, and a referral recommended only after two exchanges
// while the company has an open posting. A no, no answer to the one follow-up, or a connection request withdrawn or never
// accepted within INVITE_WITHDRAW_DAYS ends outreach to that person. closedStage() is the one close rule; budget.mjs runs it
// too, so the drafts and the send check agree on who still holds a company.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { detailValue } from './action-log.mjs';
import { companyKey } from './company-key.mjs';
import { contactKind } from './shared/outreach-plan.mjs';

const DAY_MS = 86400000;
export const NUDGE_AFTER_DAYS = 5;
export const REFERRAL_AFTER_EXCHANGES = 2;
// The exchanges a contact needs before a referral ask. A conversation style (lib/shared/outreach-text.mjs OUTREACH_STYLES)
// may ask for more exchanges but never fewer, so a missing or lower value keeps REFERRAL_AFTER_EXCHANGES.
export const referralBar = (referralAfter) => Math.max(REFERRAL_AFTER_EXCHANGES, Number.isInteger(Number(referralAfter)) ? Number(referralAfter) : 0);
// Matches budget.mjs invite_withdraw_days: an invite pending this long is withdrawn, so the contact is over.
export const INVITE_WITHDRAW_DAYS = 21;
const SENDS = ['linkedin.connect', 'linkedin.message', 'linkedin.nudge', 'gmail.send'];
// Action rows whose --target is a person: the outreach sends and what the person did back. An apply.* row's target is an
// application url, so an application never becomes a contact.
// linkedin.connected (a connection request closed because the two were already connected) moves the contact on like an
// accept (QR1B-2).
const PERSON_ACTIONS = new Set([...SENDS, 'linkedin.accept', 'linkedin.connected', 'linkedin.reply', 'linkedin.declined', 'linkedin.withdraw']);
// An application's one follow-up goes out 7 to 10 days after its submit (G6). Missed, it stays due until day 21 tagged
// late, since a missed day (common without a schedule) should not lose it; budget.mjs reads FOLLOWUP_MAX_DAYS as the
// last day it lets one go out.
export const FOLLOWUP_MIN_DAYS = 7;
export const FOLLOWUP_ON_TIME_DAYS = 10;
export const FOLLOWUP_MAX_DAYS = 21;

// Row tests shared with budget.mjs. An email logged with --followup is an application's one follow-up (G6), never a
// contact. An email logged with --nudge is the contact's one follow-up, like linkedin.nudge; any other email is a message.
export const isAppFollowup = (r) => r.action === 'gmail.send' && detailValue(r.detail, 'followup') === '1';
export const isNudge = (r) => r.action === 'linkedin.nudge' || (r.action === 'gmail.send' && !isAppFollowup(r) && detailValue(r.detail, 'nudge') === '1');
export const isMessage = (r) => r.action === 'linkedin.message' || (r.action === 'gmail.send' && !isAppFollowup(r) && detailValue(r.detail, 'nudge') !== '1');
// A gmail.pending row is logged before a Send click. Until a gmail.send row for the same batch item confirms it, the email
// may have gone out, so it counts as that email (a message, a nudge or an application follow-up), the way budget.mjs
// counts an apply.pending row with no apply.submit as a submit. A linkedin.pending row (logged before a Connect or Send
// click, the send in its kind=) counts as that LinkedIn send the same way, so every reader sees the contact at the stage
// the click may have reached. exceptItem ("<batch>#<item>") skips the item being logged now, so the confirming send log
// is not refused by its own pending row.
const itemOf = (r) => `${detailValue(r.detail, 'batch')}#${detailValue(r.detail, 'item')}`;
const PENDING_LINKEDIN_KINDS = ['linkedin.connect', 'linkedin.message', 'linkedin.nudge'];
const sendOfPending = (r) => (r.action === 'gmail.pending' ? 'gmail.send' : r.action === 'linkedin.pending' ? detailValue(r.detail, 'kind') : null);
export function withPendingSends(rows, exceptItem = null) {
  const confirmed = new Set(rows.filter((r) => r.action === 'gmail.send' || PENDING_LINKEDIN_KINDS.includes(r.action)).map(itemOf));
  return rows.flatMap((r) => {
    if (r.action !== 'gmail.pending' && r.action !== 'linkedin.pending') return [r];
    const send = sendOfPending(r);
    const counts = (send === 'gmail.send' || PENDING_LINKEDIN_KINDS.includes(send)) && !confirmed.has(itemOf(r)) && itemOf(r) !== exceptItem;
    return counts ? [{ ...r, action: send }] : [];
  });
}
// contacts.tsv stages that can only follow an accepted invite.
const SHEET_ACCEPTED = ['accepted', 'referral-ask', 'referred'];
export const lower = (s) => String(s ?? '').trim().toLowerCase();

// The person key of the interviewer rule: the name as after-apply's samePerson reads it (control characters and runs of
// spaces cleaned, any case) and the company key, so "Acme Inc" and "Acme" are one company. Every caller asks through
// isInterviewer, so a contact found by search under another spelling of the company is known too (OU-5).
const personName = (s) => String(s ?? '').replace(/[\p{Cc}|]+/gu, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
export const interviewerKey = (name, company) => `${personName(name)}|${companyKey(company)}`;
export const isInterviewer = (set, name, company) => set.has(interviewerKey(name, company));

// The people outreach reaches only through their after-apply items, as name|companyKey keys: anyone a contacts.tsv row
// or a contact record gives type interviewer, and anyone named on an interview in the after-apply store (data/after-apply.json,
// passed as read). after-apply keeps a saved contact's own type, so a peer or recruiter who later interviews the student is
// known as an interviewer only from that store (QR1B-8). outreach-day and outreach-drafts use this one rule in both repos.
export function interviewerSet({ contactRows = [], records = [], store = null } = {}) {
  const key = interviewerKey;
  const keys = new Set([...contactRows, ...records].filter((x) => lower(x.type) === 'interviewer').map((x) => key(x.name, x.company)));
  for (const iv of store?.interviews ?? []) for (const r of iv?.interviewers ?? []) if (r?.name && iv.company) keys.add(key(r.name, iv.company));
  return keys;
}

// The after-apply store as read from the data folder, or null when it is missing or unreadable (no interview recorded).
export function readInterviewStore(dataDir) {
  try {
    return JSON.parse(readFileSync(join(dataDir, 'after-apply.json'), 'utf8'));
  } catch {
    return null;
  }
}
export const keyOf = (name, company) => `${lower(name)}|${lower(company)}`;
const msOf = (r) => (Number.isFinite(r.ms) ? r.ms : Date.parse(r.ts));

// The channel of a contact's last message: email (with its logged address) when it was a gmail.send, else LinkedIn. A
// contact's follow-up and referral ask go out the same way, so a contact the conversation ran with by email is never
// sent a LinkedIn message they may not be connected for (OU-03).
export function lastChannel(actions, name, company) {
  const mine = actions.filter((r) => isMessage(r) && !isAppFollowup(r) && lower(r.target) === lower(name) && lower(r.company) === lower(company));
  const last = mine.reduce((a, r) => (!a || msOf(r) >= msOf(a) ? r : a), null);
  return last?.action === 'gmail.send' ? { channel: 'email', email: detailValue(last.detail, 'email') ?? '' } : { channel: 'linkedin' };
}

// One record per contact (lowercased name plus company, on LinkedIn and by email alike) with the facts the stage is
// built from.
export function contactRecords(contactRows, actionRows) {
  const byKey = new Map();
  const get = (name, company) => {
    const key = keyOf(name, company);
    if (!byKey.has(key)) byKey.set(key, { name, company, sheetStage: null, sheetDate: null, sheetAccepted: false, asked: false, referred: false, connects: 0, lastConnect: -Infinity, accepts: [], withdrawn: false, messages: [], replies: [], nudges: [], declined: false });
    return byKey.get(key);
  };
  for (const r of contactRows) {
    if (!r.name || !r.company) continue;
    const c = get(r.name, r.company);
    // contacts.tsv holds one row per event, so the stage is the latest row's (by date, the later row on a tie).
    const date = String(r.date ?? '');
    if (c.sheetDate === null || date >= c.sheetDate) {
      c.sheetStage = r.stage;
      c.sheetDate = date;
    }
    if (SHEET_ACCEPTED.includes(r.stage)) c.sheetAccepted = true;
    // An ask or a referral stays on record whatever row follows it.
    if (r.stage === 'referral-ask') c.asked = true;
    if (r.stage === 'referred') c.referred = true;
    // A connect row is an invite sent outside the action log, so it holds the person and the company like a logged one.
    // A row with no readable date leaves lastConnect alone and counts as an old invite.
    if (r.stage === 'connect') {
      c.connects++;
      const ms = Date.parse(date);
      if (Number.isFinite(ms)) c.lastConnect = Math.max(c.lastConnect, ms);
    }
  }
  for (const r of withPendingSends(actionRows)) {
    if (!r.target || !r.company || isAppFollowup(r) || !PERSON_ACTIONS.has(r.action)) continue;
    const c = get(r.target, r.company);
    const ms = msOf(r);
    if (r.action === 'linkedin.connect') {
      c.connects++;
      c.lastConnect = Math.max(c.lastConnect, ms);
    }
    if (r.action === 'linkedin.accept' || r.action === 'linkedin.connected') c.accepts.push(ms);
    if (isMessage(r)) {
      c.messages.push(ms);
      // budget.mjs marks the send of an approved referral-ask item ask=1, which also covers a contact with no sheet row.
      if (detailValue(r.detail, 'ask') === '1') c.asked = true;
    }
    if (r.action === 'linkedin.reply') c.replies.push(ms);
    if (isNudge(r)) c.nudges.push(ms);
    if (r.action === 'linkedin.declined') c.declined = true;
    if (r.action === 'linkedin.withdraw') c.withdrawn = true;
  }
  return [...byKey.values()];
}

// The invite was taken: an accepted (or later) contacts.tsv row, or a logged linkedin.accept, message or reply after the
// latest connect. A message or reply counts because the two are already talking, whatever the accept log says.
export function inviteAccepted(c) {
  const after = (ms) => ms >= c.lastConnect;
  return c.sheetAccepted || c.accepts.some(after) || c.messages.some(after) || c.replies.some(after);
}

// 'declined' or 'closed' when outreach to the contact is over, else null. Acceptance is checked before the withdraw and
// ignored-invite close, so a contact who accepted or is talking keeps the company however old the connect is; otherwise a
// withdrawn invite, or one pending for inviteWithdrawDays, ends the contact and frees the company. budget.mjs passes its
// invite_withdraw_days and nudge_min_days ceilings.
export function closedStage(c, nowMs, { inviteWithdrawDays = INVITE_WITHDRAW_DAYS, nudgeAfterDays = NUDGE_AFTER_DAYS } = {}) {
  if (c.declined) return 'declined';
  const lastReply = Math.max(-Infinity, ...c.replies);
  const lastNudge = Math.max(-Infinity, ...c.nudges);
  if (lastNudge > lastReply && nowMs - lastNudge >= nudgeAfterDays * DAY_MS) return 'closed';
  if (inviteAccepted(c)) return null;
  if (c.withdrawn) return 'closed';
  return c.connects && nowMs - c.lastConnect >= inviteWithdrawDays * DAY_MS ? 'closed' : null;
}

// A connection request still pending ACCEPT_CHECK_DAYS or more days after it went out may well have been accepted: the
// accept is seen only when the accepted-invitations page is read (the linkedin-accepted read), and until then no opener is
// drafted. staleInvites lists those contacts (not accepted, not withdrawn, not closed); acceptCheckLine is the daily prompt.
export const ACCEPT_CHECK_DAYS = 2;
export const staleInvites = (records, nowMs, days = ACCEPT_CHECK_DAYS) =>
  records.filter((c) => c.connects && !c.withdrawn && !inviteAccepted(c) && !closedStage(c, nowMs) && Number.isFinite(c.lastConnect) && nowMs - c.lastConnect >= days * DAY_MS);
export const acceptCheckLine = (n) =>
  n > 0 ? `${n} connection request(s) pending more than ${ACCEPT_CHECK_DAYS} days: read your accepted invitations (say "run my browser queue" and take its linkedin-accepted item), so openers to those who accepted get drafted` : null;

// An invite pending this long, not accepted and not withdrawn, releases the company to its next-ranked contact: the
// contact stays open (a late accept still continues the conversation) but no longer holds the company's one active slot.
// It loosens contacts_active_per_company, so the default equals INVITE_WITHDRAW_DAYS (an invite holds the company until
// it is withdrawn) and only the owner's own config edit lowers it: outreach.invite_release_days, a whole number of
// RELEASE_DAYS_MIN or more (releaseDaysOf). The planner (outreach-day, oneActivePerCompany) and budget.mjs read the same
// value, so a draft the planner makes is never refused at send time for this rule.
export const INVITE_RELEASE_DAYS = 21;
export const RELEASE_DAYS_MIN = 7;
export const releaseDaysOf = (config) => {
  const v = config?.outreach?.invite_release_days;
  return Number.isInteger(v) && v >= RELEASE_DAYS_MIN ? v : INVITE_RELEASE_DAYS;
};
export const invitePendingStale = (c, nowMs, releaseDays = INVITE_RELEASE_DAYS) =>
  Boolean(c.connects) && !c.withdrawn && !inviteAccepted(c) && Number.isFinite(c.lastConnect) && nowMs - c.lastConnect >= releaseDays * DAY_MS;
// True while the contact holds their company's active slot: not closed and not an invite pending releaseDays
// (opts.releaseDays, default INVITE_RELEASE_DAYS). opts also carries closedStage's inviteWithdrawDays and nudgeAfterDays.
export const holdsCompany = (c, nowMs, opts = {}) => !closedStage(c, nowMs, opts) && !invitePendingStale(c, nowMs, opts.releaseDays ?? INVITE_RELEASE_DAYS);

// The exchanges with contact c: each reply that follows one of our messages (a message or the follow-up). Replies with
// nothing from us between them are one exchange, so a contact who answers one opener in two quick messages has had one.
export function exchanges(c) {
  const events = [...c.messages, ...c.nudges].map((ms) => [ms, false]).concat(c.replies.map((ms) => [ms, true]));
  // On the same instant our message comes first, so a reply logged with it still answers it.
  events.sort((a, b) => a[0] - b[0] || Number(a[1]) - Number(b[1]));
  let count = 0;
  let ours = false;
  for (const [, reply] of events) {
    if (!reply) ours = true;
    else if (ours) {
      count++;
      ours = false;
    }
  }
  return count;
}

// Outreach stage of contact c at nowMs; a closed stage takes precedence. referralAfter is the contact's style bar.
export function stageOf(c, nowMs, { referralAfter } = {}) {
  const closed = closedStage(c, nowMs);
  if (closed) return closed;
  if (c.referred) return 'referred';
  if (c.asked) return 'referral-asked';
  if (exchanges(c) >= referralBar(referralAfter)) return 'rapport';
  if (c.replies.length) return 'chatting';
  if (inviteAccepted(c) || c.messages.length) return 'connected';
  return 'new';
}

// True when openPostings (company names, lowercase names or company keys) holds the contact's company.
const hasPosting = (openPostings, company) => openPostings.has(company) || openPostings.has(lower(company)) || openPostings.has(companyKey(String(company ?? '')));

// The next thing to do for a contact: { stage, action } with action connect, wait, warm-opener, reply, referral-ask,
// follow-up or stop. An unanswered reply comes before an opener, so a contact who wrote first gets an answer. A styled
// contact passes its style's referralAfter, so it gets a reply instead of a referral ask until that bar is met.
export function nextAction(c, { nowMs, openPostings = new Set(), referralAfter } = {}) {
  const stage = stageOf(c, nowMs, { referralAfter });
  if (['declined', 'closed', 'referred', 'referral-asked'].includes(stage)) return { stage, action: 'stop' };
  const lastReply = Math.max(-Infinity, ...c.replies);
  const lastSent = Math.max(-Infinity, ...c.messages, ...c.nudges);
  if (stage === 'new') return { stage, action: c.connects ? 'wait' : 'connect' };
  if (lastReply > lastSent) {
    if (stage === 'rapport' && hasPosting(openPostings, c.company)) return { stage, action: 'referral-ask' };
    return { stage, action: 'reply' };
  }
  if (!c.messages.length) return { stage, action: 'warm-opener' };
  if (!c.nudges.length && !c.replies.length && nowMs - lastSent >= NUDGE_AFTER_DAYS * DAY_MS) return { stage, action: 'follow-up' };
  return { stage, action: 'wait' };
}

// A contact counts as active from their first send until they decline, go silent after the follow-up, or their invite is
// withdrawn or left unaccepted for INVITE_WITHDRAW_DAYS; an invite pending releaseDays no longer holds the company.
const isActive = (c, nowMs, releaseDays = INVITE_RELEASE_DAYS) => Boolean(c.connects || c.messages.length || c.nudges.length || c.replies.length) && !['declined', 'closed'].includes(stageOf(c, nowMs)) && !invitePendingStale(c, nowMs, releaseDays);
const OPENERS = ['connect', 'warm-opener'];

// First sign of activity for ordering openers at one company: the earliest connect or send, else never.
const firstActivity = (c) => Math.min(Number.isFinite(c.lastConnect) ? c.lastConnect : Infinity, ...c.messages, ...c.nudges, ...c.replies);

// One active contact per company (G2). A company with an active contact whose next step is not an opener (talking,
// replying, or a pending invite) gets no opener at all. Otherwise only one opener per company stays: an already-active
// contact first (earliest connect), then the first new contact. So a batch carries no draft budget.mjs would refuse.
export function oneActivePerCompany(due, contacts, nowMs, { releaseDays = INVITE_RELEASE_DAYS } = {}) {
  const openerKeys = new Set(due.filter((d) => OPENERS.includes(d.action)).map((d) => keyOf(d.name, d.company)));
  const recordOf = (d) => contacts.find((c) => keyOf(c.name, c.company) === keyOf(d.name, d.company));
  const held = new Set(contacts.filter((c) => isActive(c, nowMs, releaseDays) && !openerKeys.has(keyOf(c.name, c.company))).map((c) => lower(c.company)));
  const rank = (d) => {
    const c = recordOf(d);
    return c && isActive(c, nowMs, releaseDays) ? firstActivity(c) : Infinity;
  };
  const chosen = new Map();
  due.forEach((d, i) => {
    if (!OPENERS.includes(d.action)) return;
    const company = lower(d.company);
    if (held.has(company)) return;
    const best = chosen.get(company);
    if (!best || rank(d) < best.rank) chosen.set(company, { i, rank: rank(d) });
  });
  const keep = new Set([...chosen.values()].map((v) => v.i));
  return due.filter((d, i) => !OPENERS.includes(d.action) || keep.has(i));
}

// Sends of every outreach kind in the rolling 7 days, split by kind; an email logged as pending with no confirming send
// counts as sent (it may have gone out), and an application follow-up email is not outreach.
export function weeklySentBy(actionRows, nowMs) {
  const week = withPendingSends(actionRows).filter((r) => SENDS.includes(r.action) && !isAppFollowup(r) && msOf(r) > nowMs - 7 * DAY_MS && msOf(r) <= nowMs);
  const by = (a) => week.filter((r) => r.action === a).length;
  return { total: week.length, connects: by('linkedin.connect'), messages: by('linkedin.message') + by('linkedin.nudge'), emails: by('gmail.send') };
}

// The weekly outreach sent count for the digest.
export const weeklySent = (actionRows, nowMs) => weeklySentBy(actionRows, nowMs).total;

const SOURCED = ['posting', 'company-page', 'inbox', 'finder', 'web-sample'];
/**
 * sourcedFollowupAddress(f, { found, roleInboxes }) -> an address for an application follow-up that has none from its
 * apply rows or contacts.tsv: a recruiter at the company in contacts-found.tsv (contactKind 'recruiter') whose address came from a source (a
 * posting, the company page, the inbox, a finder or a web sample; never a guessed pattern), else the company's recruiting
 * role inbox (outreach/role-inboxes.tsv, readRoleInboxes: lowercase company -> { email }). '' when there is neither, and
 * the follow-up then asks for an address.
 */
export function sourcedFollowupAddress(f, { found = [], roleInboxes = new Map() } = {}) {
  const k = lower(f.company);
  const recruiter = found.find((r) => lower(r.company) === k && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(r.email ?? '').trim()) && SOURCED.includes(r.email_source) && contactKind({ company: r.company, headline: r.headline }) === 'recruiter');
  if (recruiter) return String(recruiter.email).trim();
  const inbox = roleInboxes instanceof Map ? roleInboxes.get(k) : roleInboxes?.[k];
  return inbox?.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(inbox.email) ? inbox.email : '';
}

// An application is the --target and --company of its apply.submit row.
const appKey = (r) => keyOf(r.target, r.company);

// Follow-ups due on submitted applications: from 7 days after the submit to FOLLOWUP_MAX_DAYS and none sent yet (G6), one
// per application; past FOLLOWUP_ON_TIME_DAYS the entry carries late: true and the batch line says so.
export function followupsDue(actionRows, nowMs) {
  const done = new Set(actionRows.filter((r) => r.action === 'apply.followup' || isAppFollowup(r)).map(appKey));
  const seen = new Set();
  const out = [];
  for (const r of actionRows) {
    if (!(r.action === 'apply.submit' || r.action === 'apply.easy_apply') || !r.target) continue;
    const key = appKey(r);
    if (done.has(key) || seen.has(key)) continue;
    const days = (nowMs - msOf(r)) / DAY_MS;
    if (days < FOLLOWUP_MIN_DAYS || days > FOLLOWUP_MAX_DAYS) continue;
    seen.add(key);
    out.push({ target: r.target, company: r.company, submitted: r.date, ...(days > FOLLOWUP_ON_TIME_DAYS ? { late: true } : {}) });
  }
  return out;
}
