#!/usr/bin/env node
// Hard budget ceilings for LinkedIn, Handshake, applications, unattended runs and discovery.
// CEILINGS is frozen and nothing reads the environment: config limits can only tighten a ceiling, and every
// clamp of a looser value is logged. compat.json carries this file's SHA-256 (scripts/compat-hash.mjs).
// Model-usage triage is not a ceiling here: the student owns that budget (lib/triage-budget.mjs).
// Every outreach send kind (LinkedIn sends, emails and application follow-ups) also needs its item in a batch the
// student approved: `log batch.approve` records the approval in the student's words, and a check of an outreach send
// passes only for a listed item not yet sent by any kind (approvedItem). Applications have one human gate instead: the
// student's reply after the summary, judged a go-ahead by the session's model (apply-gate.mjs record --submit --go),
// which `log apply.pending` checks with the shared submitApprovalRefusal and records as the pending row's approval, with
// go=1 in its detail. `log apply.blocked` releases a pending row
// whose click the site refused or never confirmed: that item stops counting against the daily caps, and the student
// clicks Submit themselves or comes back to it later (applied.mjs then logs a fresh pending row and the submit), or
// gives it up: `log apply.dropped` (apply-gate.mjs drop) ends a blocked item's wait without a submit.
// apply-gate.mjs, the only caller that leads to a click, refuses both inside the scheduled run or a headless batch. Outreach hygiene (one active contact per company, one
// first message per person, nothing after a no or an unanswered follow-up) uses closedStage() from lib/outreach-state.mjs,
// the same close rule outreach-state due follows. One active contact per company counts per channel (LinkedIn and email),
// so a recruiter email and one engineer on LinkedIn can run at once. Every LinkedIn action first passes the LinkedIn guard
// (lib/shared/linkedin-guard.mjs over linkedin.guard rows): signed out pauses them, a checkpoint, captcha or restricted
// page stops them until the owner clears it. Contact search and inbox reads also need the one-time LinkedIn risk
// acknowledgement (outreach.linkedin_risk_ack) and keep their own hourly limits. An approved item scheduled for later
// (not_before) waits (exit 4) until its time, and one past its expires time (an interviewer intro after the round
// started) is refused, as is an intro written for a round the after-apply store now shows at another time.
// Interviewers: an item whose batch line carries interviewer=1 and whose target is an interviewer recorded for that
// company in data/after-apply.json skips contacts_per_company and the one-active-contact-per-company rule, so every member
// of a panel gets a thank-you and a connect request; a thank-you to them also does not count their pre-interview intro as
// an unanswered first message (the round was their answer). Approval, the text rails, the daily caps, the LinkedIn gap
// and every other hygiene rule still apply, and interviewer=1 on a target the store does not hold changes nothing.
// Exit codes: 0 ok, 2 usage, 3 refused, 4 wait, 5 needs the user.
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { parseArgs, runCli, UsageError, isMain } from '../lib/args.mjs';
import { createClock } from '../lib/clock.mjs';
import { parseConfig, clampsOf, tightenLimit, ConfigError, deepFreeze } from '../lib/config.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { loadMerged } from '../lib/presets.mjs';
import { LOG_HEADER, appendAction, readActionLog, detailValue } from '../lib/action-log.mjs';
import { withLock } from '../lib/dir-lock.mjs';
import { readBatch } from '../lib/batch-file.mjs';
import { FOLLOWUP_MAX_DAYS, FOLLOWUP_MIN_DAYS, contactRecords, holdsCompany, isAppFollowup, isMessage, isNudge, lower, releaseDaysOf, withPendingSends } from '../lib/outreach-state.mjs';
import { appendTsv, escapeCell, readTsv } from '../lib/tsv.mjs';
import { companyKey } from '../lib/company-key.mjs';
import { ackGiven, guardMode, guardRefusal } from '../lib/shared/linkedin-guard.mjs';
import { submitApprovalRefusal } from '../lib/shared/submit-words.mjs';

const entry = (value, unit, tighten, period) => ({ value, unit, tighten, period });
const down = (value, unit, period) => entry(value, unit, 'down', period);
const up = (value, unit, period) => entry(value, unit, 'up', period);

export const CEILINGS = deepFreeze({
  // LinkedIn
  connect_per_day: down(20, 'count', 'day'),
  connect_per_rolling_7d: down(100, 'count', 'rolling-7d'),
  pending_invites_max: down(200, 'count', 'standing'),
  message_per_day: down(10, 'count', 'day'),
  profile_view_per_day: down(60, 'count', 'day'),
  search_page_per_session: down(8, 'count', 'session'),
  gap_min_s: up(45, 'seconds', 'action'),
  gap_max_s: down(120, 'seconds', 'action'),
  window_start: up('08:00', 'time', 'day'),
  window_end: down('22:00', 'time', 'day'),
  contacts_per_company: down(3, 'count', 'company'),
  // Counted per channel: one active LinkedIn contact and one active email contact per company.
  contacts_active_per_company: down(1, 'count', 'company'),
  first_message_per_target: down(1, 'count', 'target'),
  nudge_per_target: down(1, 'count', 'target'),
  nudge_min_days: up(5, 'days', 'target'),
  notes_free_per_rolling_7d: down(2, 'count', 'rolling-7d'),
  note_len_free: down(200, 'chars', 'note'),
  note_len_premium: down(300, 'chars', 'note'),
  opener_len: down(299, 'chars', 'message'),
  invite_withdraw_days: down(21, 'days', 'invite'),
  rounds_per_day: down(1, 'count', 'day'),
  linkedin_fresh_search_per_hour: down(1, 'count', 'hour'),
  // LinkedIn reads (scheduled through the read runner, or begun from the browser queue), each under its own hourly limit
  // (phase 4 outreach).
  linkedin_contact_search_per_hour: down(3, 'count', 'hour'),
  linkedin_inbox_read_per_hour: down(2, 'count', 'hour'),
  // The once-a-day LinkedIn last-24-hours catch-up (owner decision 2026-12-16): one page per saved search, at most five
  // searches plus one retry, each read at least 90 s after any other fresh or catch-up read. Catch-up reads are their own
  // kind, so linkedin_fresh_search_per_hour never counts them and never has to loosen.
  linkedin_fast_lane_reads_per_day: down(6, 'count', 'day'),
  fast_lane_read_gap_s: up(90, 'seconds', 'action'),
  // Email
  email_per_day: down(10, 'count', 'day'),
  // Applications
  submit_per_day: down(10, 'count', 'day'),
  first_week_submit_per_session: down(3, 'count', 'session'),
  first_week_days: down(7, 'days', 'once'),
  batch_size: down(3, 'count', 'batch'),
  approval_batch_max: down(10, 'count', 'batch'),
  easy_apply_per_day: down(12, 'count', 'day'),
  // The fixed spacing between two Easy Apply jobs (the fast-lane Easy Apply filler, owner decision 2026-12-16).
  easy_apply_gap_s: up(300, 'seconds', 'action'),
  per_company_per_day: down(2, 'count', 'day'),
  jd_browser_per_session: down(10, 'count', 'session'),
  tracks_per_company: down(1, 'count', 'company'),
  // Handshake
  pages_per_search_per_session: down(4, 'count', 'search'),
  // Unattended
  run_lock_hours: down(12, 'hours', 'run'),
  apply_session_lock_hours: down(6, 'hours', 'run'),
  snapshots_kept: down(7, 'count', 'run'),
  inbox_lookback_days: down(2, 'days', 'run'),
  notifications_per_run: down(5, 'count', 'run'),
  triage_audit_weekly: down(20, 'count', 'week'),
  liveness_batch: down(50, 'count', 'run'),
  // Only tightens, like every ceiling: lever T2's cheaper pre-screen makes no final score for a top or borderline row,
  // so it runs under this floor, and no lever verdict lowers it.
  triage_tier_min: up('standard', 'tier', 'run'),
  // Discovery
  request_gap_ms: up(1200, 'ms', 'request'),
  crawl_delay_cap_s: up(5, 'seconds', 'request'),
  backoff_ms_per_attempt: up(3000, 'ms', 'attempt'),
  pages_per_site_search: down(5, 'count', 'search'),
  aggregator_in_flight: down(4, 'count', 'run'),
  github_discovery_period: entry('monthly', 'period', 'up', 'run'),
  github_new_trials_per_run: down(3, 'count', 'run'),
  github_min_active_per_kind: up(2, 'count', 'run'),
  github_push_window_days: down(14, 'days', 'run'),
  github_retire_days: down(30, 'days', 'run'),
  github_failed_parses: down(3, 'count', 'run'),
  never_fetch_hosts: entry(['linkedin.com'], 'hosts', 'up', 'always'),
});

const DAY_MS = 86400000;
const LINKEDIN_SENDS = ['linkedin.connect', 'linkedin.message', 'linkedin.nudge'];
const CHECKABLE = [
  ...LINKEDIN_SENDS,
  'linkedin.profile_view',
  'linkedin.search_page',
  'linkedin.withdraw',
  'linkedin.fresh_search',
  'linkedin.fast_lane_read',
  'linkedin.contact_search',
  'linkedin.inbox_read',
  'handshake.page',
  'apply.submit',
  'apply.easy_apply',
  'apply.followup',
  'gmail.send',
  'apply.jd_browser',
];
// Events recorded as they happen; they are not budgeted and carry no gap.
// linkedin.reply and linkedin.declined record what a contact did, so hygiene rules can stop after a no or a silence.
// apply.pending is logged by apply-gate.mjs record --submit right before a session's submit click (or by applied.mjs after
// a click the student made), and gmail.pending by scripts/mail-send.mjs pending right before a Send click, so an item
// stays used even when the send log after the click fails.
// linkedin.pending --kind <send kind> is logged by scripts/linkedin-send.mjs right before the agent clicks Connect or Send
// in the student's own Chrome: the same compare-and-set, and it counts as that send until the send is logged.
// apply.blocked releases an apply.pending row whose click the site refused (logged by apply-gate.mjs blocked);
// apply.dropped ends the wait of such a blocked item the student gave up on (logged by apply-gate.mjs drop).
// linkedin.skipped and linkedin.closed are logged by scripts/linkedin-send.mjs pending when the profile page refused an
// item: skipped keeps it out of linkedin-send next for the rest of that day, so the items behind it go; closed ends it
// for good (a connection request to someone already a 1st-degree connection), so it counts as used like a send (AI-2).
// linkedin.connected is logged with that close: the person is a connection already, so outreach-state reads it like an
// accept, but no request was sent or accepted (QR1B-2).
const OBSERVED = ['apply.form_ok', 'linkedin.accept', 'linkedin.connected', 'linkedin.reply', 'linkedin.declined', 'apply.track-confirm', 'apply.policy', 'batch.approve', 'apply.pending', 'apply.blocked', 'apply.dropped', 'gmail.pending', 'linkedin.pending', 'linkedin.skipped', 'linkedin.closed', 'outreach.withdrawn'];
const PENDING = ['apply.pending', 'gmail.pending', 'linkedin.pending'];
// outreach.withdrawn (batch.mjs withdraw) takes an approved outreach item back before it is sent, so it counts as used
// too: linkedin-send, mail-send and the browser queue pass over it (r8 AI-3).
const CLOSED = ['linkedin.closed', 'outreach.withdrawn'];
// Send kinds. The outreach ones need a logged, unused approved batch item; a follow-up is checked as apply.followup and
// as its channel (gmail.send with --followup) with the same batch item, and both checks run before either is logged.
// The apply ones need the student's reply, judged a go (--go), on the pending row instead (no batch approval).
const APPLY_SENDS = ['apply.submit', 'apply.easy_apply'];
const SEND_KINDS = [...APPLY_SENDS, ...LINKEDIN_SENDS, 'gmail.send', 'apply.followup'];
const APPROVAL_RE = /^(send|submit) (all|\d+(,\s*\d+)*)$/;
// apply.submit carries --batch-id and --item instead of approval words; its approval is the pending row's go-ahead reply.
const NEEDS_APPROVAL = [...LINKEDIN_SENDS];
const EXIT = { ok: 0, refused: 3, wait: 4, 'needs-user': 5 };

// Easy Apply happens on LinkedIn, so it shares LinkedIn's window, gap and warning stop, and so does opening a LinkedIn
// posting in the browser (apply.jd_browser with --target on linkedin.com): a guard stop or pause blocks it too.
const LINKEDIN_URL = /(?:^|\/\/|\.)linkedin\.com\b/i;
const groupOf = (action, args = {}) => (action.startsWith('linkedin.') || action === 'apply.easy_apply' || (action === 'apply.jd_browser' && LINKEDIN_URL.test(String(args.target ?? ''))) ? 'linkedin' : action.startsWith('handshake.') ? 'handshake' : null);
const toMinutes = (hhmm) => {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + m;
};

// Effective limits: a configured value may only tighten its ceiling (tightenLimit in lib/config.mjs, which parseConfig
// applies to a loaded file already). Each value that does not apply as configured is reported as a clamp.
export function effectiveLimits(config = {}) {
  const configured = { ...(config.limits ?? {}) };
  const values = Object.fromEntries(Object.entries(CEILINGS).map(([k, e]) => [k, e.value]));
  const clamps = [];
  for (const [key, cfg] of Object.entries(configured)) {
    const res = cfg === undefined ? null : tightenLimit(key, cfg);
    if (!res) continue;
    values[key] = res.value;
    if (res.clamp) clamps.push({ key, ...res.clamp });
  }
  return { values, clamps };
}

// Random gap between LinkedIn actions, drawn uniformly in [gap_min_s, gap_max_s] by the given rng at log time.
export function drawGapMs(config, rng) {
  const { values } = effectiveLimits(config);
  const max = Math.max(values.gap_max_s, values.gap_min_s);
  return Math.round((values.gap_min_s + rng() * (max - values.gap_min_s)) * 1000);
}

// An unconfirmed linkedin.pending row (no send row for its item yet) read as the send it stands for, so the caps, the gap
// and the hygiene rules count a click whose log never ran; the item checked or logged now (exceptItem) is left out.
const itemKeyOf = (r) => `${detailValue(r.detail, 'batch')}#${detailValue(r.detail, 'item')}`;
export function withLinkedInPending(rows, exceptItem = null) {
  const sent = new Set(rows.filter((r) => LINKEDIN_SENDS.includes(r.action)).map(itemKeyOf));
  return rows.flatMap((r) => {
    if (r.action !== 'linkedin.pending') return [r];
    const kind = detailValue(r.detail, 'kind');
    if (sent.has(itemKeyOf(r)) || itemKeyOf(r) === exceptItem || !LINKEDIN_SENDS.includes(kind)) return [];
    return [{ ...r, action: kind }];
  });
}

const result = (status, reason, extra = {}) => ({ status, reason, remaining: null, earliest: null, ...extra });

function makeContext({ action, args, history, contacts = [], config, session, now, interviewer = null }) {
  const { values: L } = effectiveLimits(config);
  const local = createClock({ timezone: config.timezone }).localTime(now);
  const nowMs = now.getTime();
  // A gmail.pending row with no gmail.send counts as that email for every rule, except the item checked or logged now.
  const current = `${args.batchId}#${args.item}`;
  const rows = withPendingSends(withLinkedInPending(history, current), current).map((r) => ({ ...r, ms: r.ms ?? Date.parse(r.ts) }));
  const remainingFrom = [];
  const refuse = (reason, extra = {}) => result('refused', reason, { period: 'day', ...extra });
  const cap = (limit, used, what) => {
    if (used >= limit) return refuse(`${what}: ${used} of ${limit} used`);
    remainingFrom.push(limit - used - 1);
    return null;
  };
  return {
    action, args, config, session, L, local, nowMs, rows, contacts, remainingFrom, refuse, cap, interviewer,
    group: groupOf(action, args),
    count: (pred) => rows.filter(pred).length,
    isToday: (r) => r.date === local.date,
    inWeek: (r) => r.ms > nowMs - 7 * DAY_MS && r.ms <= nowMs,
  };
}

// Outreach drafts or off stops every outreach send, LinkedIn and email alike. An application follow-up email
// (gmail.send --followup) belongs to the apply side and is left alone.
function switchRefusal({ group, config, action, args, refuse }) {
  const switches = config.switches ?? {};
  if (group === 'handshake' && switches.handshake === 'off') return refuse('handshake is switched off', { period: 'day' });
  const outreachSend = LINKEDIN_SENDS.includes(action) || (action === 'gmail.send' && !args.followup);
  if (outreachSend && switches.outreach !== undefined && switches.outreach !== 'on') {
    return refuse(`outreach is ${switches.outreach}; sends are disabled`);
  }
  return null;
}

function warningRefusal({ group, rows, isToday, refuse }) {
  if (group && rows.some((r) => r.action === `${group}.warning` && isToday(r))) {
    return refuse(`${group} warning logged today; no ${group} actions until the next local day`, { scope: group });
  }
  return null;
}

function priorRefusal({ action, group, rows, session, isToday, refuse }) {
  const prior = rows.find(
    (r) => r.action === 'budget.refusal' && (r.target === action || r.target === group) && (detailValue(r.detail, 'period') === 'session' ? r.session === session : isToday(r)),
  );
  if (!prior) return null;
  const why = /reason=(.*)$/.exec(prior.detail ?? '')?.[1] ?? 'earlier refusal';
  return refuse(`${action} already refused in this period: ${why}`, { repeat: true, period: detailValue(prior.detail, 'period') ?? 'day' });
}

// A log of apply.easy_apply records a click that already happened (applied.mjs logs it after the click), so a click at
// 21:59 whose log lands at 22:00 is still logged rather than refused.
function windowRefusal({ action, args, group, local, refuse }) {
  if (group !== 'linkedin' || (action === 'apply.easy_apply' && args.recheck)) return null;
  const mins = local.hour * 60 + local.minute;
  if (mins < toMinutes(CEILINGS.window_start.value) || mins >= toMinutes(CEILINGS.window_end.value)) {
    return refuse('outside the LinkedIn window of 08:00 to 22:00 local time', { scope: 'linkedin' });
  }
  return null;
}

// Every automated LinkedIn read needs the one-time LinkedIn risk acknowledgement before it runs (plan reading,
// lead decision 2026-12-03: the hourly fresh-search read too, not only the Phase 4 reads; the owner accepted the
// LinkedIn account risk 2026-12-03).
const ACK_ACTIONS = ['linkedin.fresh_search', 'linkedin.fast_lane_read', 'linkedin.contact_search', 'linkedin.inbox_read'];

// The LinkedIn guard first: a stopped or paused guard refuses every LinkedIn action without a refusal row, so the guard
// rows stay the one record of why and a sign-in lifts a pause at once. Then the acknowledgement for automated reads.
function guardPreflight({ group, action, rows, config, refuse }) {
  if (group !== 'linkedin') return null;
  const reason = guardRefusal(guardMode(rows));
  if (reason) return refuse(reason, { unlogged: true, scope: 'linkedin' });
  if (ACK_ACTIONS.includes(action) && !ackGiven(config.outreach?.linkedin_risk_ack)) {
    return refuse('LinkedIn risk notice not acknowledged; read it with linkedin-guard.mjs notice, then linkedin-guard.mjs ack --yes', { unlogged: true });
  }
  return null;
}

const PREFLIGHT = [switchRefusal, guardPreflight, warningRefusal, priorRefusal, windowRefusal];

function pendingRefusal({ args, L, refuse }) {
  if (typeof args.pending !== 'number') return refuse('pending invite count missing; pass --pending');
  if (args.pending > L.pending_invites_max) return refuse(`${args.pending} pending invites exceed ${L.pending_invites_max}`, { period: 'standing' });
  return null;
}

function noteRule({ args, config, L, refuse, cap, inWeek }, connects) {
  if (!(args.length > 0)) return null;
  const tier = config.linkedin_tier === 'premium' && args.tier !== 'free' ? 'premium' : 'free';
  const limit = tier === 'premium' ? L.note_len_premium : L.note_len_free;
  if (args.length > limit) return refuse(`note of ${args.length} characters exceeds ${limit} on the ${tier} tier`);
  if (tier !== 'free') return null;
  const notes = connects.filter((r) => inWeek(r) && Number(detailValue(r.detail, 'note')) > 0).length;
  return cap(L.notes_free_per_rolling_7d, notes, 'connection notes in the rolling 7 days');
}

function connectRule(ctx) {
  const { args, L, rows, isToday, inWeek, cap } = ctx;
  const connects = rows.filter((r) => r.action === 'linkedin.connect');
  const pending = args.recheck ? null : pendingRefusal(ctx);
  if (pending) return pending;
  const stop =
    cap(L.connect_per_day, connects.filter(isToday).length, 'connect requests today') ||
    cap(L.connect_per_rolling_7d, connects.filter(inWeek).length, 'connect requests in the rolling 7 days') ||
    (ctx.interviewer ? null : companyCap(rows, args, L.contacts_per_company, cap)) ||
    hygieneRefusal(ctx, 'linkedin.connect');
  return stop || noteRule(ctx, connects);
}

// Email is outreach too: a gmail.send is keyed by the contact's name (--target, with the address in --email), and one sent
// with --nudge is that contact's one follow-up, so the hygiene rules below see both channels as one person. One sent with
// --followup is an application's one follow-up (G6): it is no outreach contact, and the person rules never see it.
const OUTREACH_SENDS = [...LINKEDIN_SENDS, 'gmail.send'];
// A person is their lowercased name plus lowercased company, the key lib/outreach-state.mjs uses. A check without
// --company matches the name at any company, so leaving the flag out never opens a second message.
const sameCompany = (company) => (r) => !lower(company) || lower(r.company) === lower(company);
const personRows = (rows, target, company) => rows.filter((r) => !isAppFollowup(r) && lower(r.target) === lower(target) && sameCompany(company)(r));
const personSheet = (contacts, target, company) => contacts.filter((r) => lower(r.name) === lower(target) && sameCompany(company)(r));

// Outreach hygiene, per person, so a refusal is unlogged and other contacts stay open: a contact who said no or stayed
// silent after the one follow-up is never messaged again, one person gets one first message, nobody is invited twice, and
// a company has at most contacts_active_per_company contacts in progress at a time.
function hygieneRefusal(ctx, action) {
  const { args, L, rows, contacts, nowMs, refuse } = ctx;
  if (!args.target) return null;
  const mine = personRows(rows, args.target, args.company);
  if (mine.some((r) => r.action === 'linkedin.declined')) return refuse(`${args.target} declined; no more messages`, { unlogged: true });
  const lastReply = Math.max(-Infinity, ...mine.filter((r) => r.action === 'linkedin.reply').map((r) => r.ms));
  const nudge = Math.max(-Infinity, ...mine.filter(isNudge).map((r) => r.ms));
  if (nudge > lastReply && nowMs - nudge >= L.nudge_min_days * DAY_MS) return refuse(`${args.target} did not answer the follow-up; outreach to them has stopped`, { unlogged: true });
  // Once invited, never again: a connect in the action log or a contacts.tsv connect row refuses a second request to the
  // same person whatever their stage (declined, withdrawn, ignored or accepted).
  const sheetConnect = personSheet(contacts, args.target, args.company).some((r) => r.stage === 'connect');
  if (action === 'linkedin.connect' && (sheetConnect || mine.some((r) => r.action === 'linkedin.connect'))) {
    return refuse(`${args.target} already had a connection request; never invite the same person twice`, { unlogged: true });
  }
  // A thank-you to a recorded interviewer follows the round itself, so their pre-interview intro is no unanswered first
  // message.
  if ((action === 'linkedin.message' || action === 'gmail.send') && ctx.interviewer?.action !== 'thanks') {
    const firsts = mine.filter(isMessage).length;
    if (lastReply === -Infinity && firsts >= L.first_message_per_target) return refuse(`${args.target} already has a first message with no reply`, { unlogged: true });
  }
  return activeCompanyRefusal(ctx);
}

// A contact is active from the first send on either channel, or a contacts.tsv connect row, until closedStage() from
// lib/outreach-state.mjs ends them or their invite has been pending outreach.invite_release_days (holdsCompany with
// releaseDaysOf(config), the value outreach-day's planner reads too). Each contact is built from their contacts.tsv rows and action-log rows together, so an
// invite or accept recorded only in the sheet counts here too.
// The limit counts per channel: an email contact never holds the company's LinkedIn slot, and the reverse. A contacts.tsv
// connect row is a LinkedIn contact.
const channelOf = (action) => (action === 'gmail.send' ? 'email' : 'linkedin');
function activeCompanyRefusal({ action, args, config, L, rows, contacts, nowMs, refuse, interviewer }) {
  if (!args.company || interviewer) return null;
  const atCompany = (r) => lower(r.company) === lower(args.company);
  const channel = channelOf(action);
  const sends = rows.filter((r) => OUTREACH_SENDS.includes(r.action) && !isAppFollowup(r) && atCompany(r) && channelOf(r.action) === channel);
  const sheet = channel === 'linkedin' ? contacts.filter((r) => r.stage === 'connect' && atCompany(r)).map((r) => r.name) : [];
  const names = [...sends.map((r) => r.target), ...sheet];
  const others = [...new Map(names.filter(Boolean).map((t) => [lower(t), t])).entries()].filter(([k]) => k !== lower(args.target)).map(([, t]) => t);
  const open = (t) => {
    const [contact] = contactRecords(personSheet(contacts, t, args.company), personRows(rows, t, args.company));
    return contact && holdsCompany(contact, nowMs, { inviteWithdrawDays: L.invite_withdraw_days, nudgeAfterDays: L.nudge_min_days, releaseDays: releaseDaysOf(config) });
  };
  const active = others.filter(open);
  return active.length >= L.contacts_active_per_company ? refuse(`${args.company} already has an active contact (${active[0]}) on ${channel}; one per channel at a time`, { unlogged: true }) : null;
}

function messageRule(ctx) {
  const { args, L, rows, count, isToday, refuse, cap } = ctx;
  const stop = cap(L.message_per_day, count((r) => r.action === 'linkedin.message' && isToday(r)), 'messages today') || (ctx.interviewer ? null : companyCap(rows, args, L.contacts_per_company, cap)) || hygieneRefusal(ctx, 'linkedin.message');
  if (stop) return stop;
  const first = !rows.some((r) => r.action === 'linkedin.message' && r.target === args.target);
  return first && args.length > L.opener_len ? refuse(`first message of ${args.length} characters exceeds ${L.opener_len}`) : null;
}

// One follow-up per submitted application, 7 to 10 days after its apply.submit. An application is the --target (and,
// when given, --company) of its apply.submit row.
function followupRule({ args, rows, nowMs, refuse }) {
  if (!args.target) return refuse('target missing; pass --target with the application url', { unlogged: true });
  const app = (r) => lower(r.target) === lower(args.target) && sameCompany(args.company)(r);
  const submit = Math.min(Infinity, ...rows.filter((r) => (r.action === 'apply.submit' || r.action === 'apply.easy_apply') && app(r)).map((r) => r.ms));
  if (submit === Infinity) return refuse(`no logged submit for ${args.target}`, { unlogged: true });
  // Only apply.followup rows count here: its gmail.send --followup twin is logged first for the same send.
  if (rows.some((r) => r.action === 'apply.followup' && app(r))) return refuse(`${args.target} already had its one follow-up`, { unlogged: true });
  const days = (nowMs - submit) / DAY_MS;
  if (days < FOLLOWUP_MIN_DAYS) return refuse(`follow-up is due ${FOLLOWUP_MIN_DAYS} days after the submit; ${Math.floor(days)} have passed`, { unlogged: true });
  if (days > FOLLOWUP_MAX_DAYS) return refuse(`the follow-up window closed ${FOLLOWUP_MAX_DAYS} days after the submit`, { unlogged: true });
  return null;
}

// A nudge follows up an earlier message to the same person, so a nudge with no first message is refused, and it keeps
// the one-active-contact-per-company rule like any other send.
function nudgeRule(ctx) {
  const { args, L, rows, nowMs, refuse, cap } = ctx;
  const mine = personRows(rows, args.target, args.company);
  if (mine.some((r) => r.action === 'linkedin.declined')) return refuse(`${args.target} declined; no more messages`, { unlogged: true });
  const stop = cap(L.nudge_per_target, mine.filter(isNudge).length, 'nudges to this target') || companyCap(rows, args, L.contacts_per_company, cap);
  if (stop) return stop;
  const lastMsg = Math.max(-Infinity, ...mine.filter(isMessage).map((r) => r.ms));
  if (lastMsg === -Infinity) return refuse(`${args.target} has no first message to follow up`, { unlogged: true });
  if (nowMs - lastMsg < L.nudge_min_days * DAY_MS) return refuse(`last message to this target is under ${L.nudge_min_days} days old`);
  return activeCompanyRefusal(ctx);
}

// Addresses logged on emails to contacts who declined.
function declinedEmails(rows) {
  const declined = new Set(rows.filter((r) => r.action === 'linkedin.declined').map((r) => `${lower(r.target)}|${lower(r.company)}`));
  return new Set(rows.filter((r) => r.action === 'gmail.send' && !isAppFollowup(r) && declined.has(`${lower(r.target)}|${lower(r.company)}`)).map((r) => lower(detailValue(r.detail, 'email'))).filter(Boolean));
}

// An email: --followup makes it an application's one follow-up (the apply.followup rules: a logged submit, 7 to 10 days
// after it, once per application; no person rules), --nudge a contact's one follow-up (nudge rules), anything else a
// message to a contact (hygiene rules). No email goes to an address logged for a contact who declined.
function gmailRule(ctx) {
  const { args, L, rows, refuse, cap, count, isToday } = ctx;
  if (args.email && declinedEmails(rows).has(lower(args.email))) return refuse(`${args.email} belongs to a contact who declined; no more messages`, { unlogged: true });
  // The daily email cap is for outreach: an application follow-up, or an answer to someone who already wrote back (an
  // interview invite, a thank-you), neither counts nor is held back by it (plan reading, lead decision 2026-12-03: the
  // cap is part of outreach email, and those are not cold outreach).
  const repliedBefore = (r, ms) => rows.some((x) => x.action === 'linkedin.reply' && lower(x.target) === lower(r.target) && sameCompany(r.company)(x) && x.ms <= ms);
  const outreachEmail = (r) => r.action === 'gmail.send' && !isAppFollowup(r) && !repliedBefore(r, r.ms);
  if (!args.followup && !repliedBefore({ target: args.target, company: args.company }, ctx.nowMs)) {
    const daily = cap(L.email_per_day, count((r) => outreachEmail(r) && isToday(r)), 'outreach emails today');
    if (daily) return daily;
  }
  if (args.followup) {
    const app = (r) => lower(r.target) === lower(args.target) && sameCompany(args.company)(r);
    if (rows.some((r) => isAppFollowup(r) && app(r))) return refuse(`${args.target} already had its follow-up email`, { unlogged: true });
    return followupRule(ctx);
  }
  if (!args.target) return refuse('target missing; pass --target with the contact name and --email with the address', { unlogged: true });
  return args.nudge ? nudgeRule(ctx) : hygieneRefusal(ctx, 'gmail.send');
}

function sessionCap({ cap }, limit, used, what) {
  const stop = cap(limit, used, what);
  if (stop) stop.period = 'session';
  return stop;
}

function handshakePageRule(ctx) {
  const { action, args, L, session, count, refuse } = ctx;
  if (!args.search) return refuse('search id missing; pass --search');
  const used = count((r) => r.action === action && r.session === session && (detailValue(r.detail, 'search') ?? r.target) === args.search);
  return sessionCap(ctx, L.pages_per_search_per_session, used, 'handshake pages for this search');
}

const HOUR_MS = 3600000;
const FRESH_SPACING_MS = 50 * 60000;

// A read with its own hourly limit (contact search, inbox read) waits, never refuses: the limit frees up within the hour,
// and a refusal row would stop the read for the rest of the day. A limit of 0 is never freed, so it refuses, unlogged: the
// read works again as soon as the student raises the limit.
const noHourlyRead = (key, { L, refuse }) => (L[key] > 0 ? null : refuse(`${key} is set to ${L[key]}; no read`, { unlogged: true }));
const hourlyRead = (key) => (ctx) => {
  const { action, L, rows, nowMs } = ctx;
  const off = noHourlyRead(key, ctx);
  if (off) return off;
  const recent = rows.filter((r) => r.action === action && r.ms > nowMs - HOUR_MS && r.ms <= nowMs).map((r) => r.ms).sort((a, b) => a - b);
  if (recent.length < L[key]) return null;
  const earliest = new Date(recent[recent.length - L[key]] + HOUR_MS).toISOString();
  return result('wait', `${action}: ${recent.length} of ${L[key]} in the last hour; earliest ${earliest}`, { earliest });
};

// One past-hour saved-search page per local clock hour, and at least 50 minutes after the last read. The hourly scan
// waits up to 10 minutes of jitter inside its own clock hour, so its reads land 50 to 70 minutes apart; a rolling 60
// minutes would refuse about a third of them. The count per clock hour, and so per day, is unchanged.
function freshSearchRule(ctx) {
  const { action, L, rows, nowMs, config, local } = ctx;
  const off = noHourlyRead('linkedin_fresh_search_per_hour', ctx);
  if (off) return off;
  const clock = createClock({ timezone: config.timezone });
  const hourOf = (ms) => {
    const t = clock.localTime(new Date(ms));
    return `${t.date}T${t.hour}`;
  };
  const reads = rows.filter((r) => r.action === action).map((r) => r.ms).sort((a, b) => a - b);
  const thisHour = reads.filter((ms) => hourOf(ms) === `${local.date}T${local.hour}`);
  const spaced = reads.filter((ms) => ms > nowMs - FRESH_SPACING_MS);
  const limit = L.linkedin_fresh_search_per_hour;
  if (thisHour.length < limit && spaced.length < limit) return null;
  const nextHour = nowMs - (nowMs % 60000) + (60 - local.minute) * 60000;
  const afterSpacing = spaced.length >= limit ? spaced[spaced.length - limit] + FRESH_SPACING_MS : 0;
  const earliest = new Date(Math.max(thisHour.length >= limit ? nextHour : 0, afterSpacing)).toISOString();
  return result('wait', `fresh search: ${Math.max(thisHour.length, spaced.length)} of ${limit} this hour; earliest ${earliest}`, { earliest });
}

// The LinkedIn last-24-hours catch-up: linkedin_fast_lane_reads_per_day pages a local day, and each one at least
// fast_lane_read_gap_s after the last fresh or catch-up read, so the catch-up never reads pages back to back. The window,
// the warning stop, the guard and the acknowledgement are the PREFLIGHT checks every LinkedIn read passes.
const FAST_LANE_SPACED = ['linkedin.fresh_search', 'linkedin.fast_lane_read'];
function fastLaneReadRule({ action, L, rows, nowMs, isToday, refuse }) {
  const used = rows.filter((r) => r.action === action && isToday(r)).length;
  if (used >= L.linkedin_fast_lane_reads_per_day) return refuse(`linkedin_fast_lane_reads_per_day: ${used} of ${L.linkedin_fast_lane_reads_per_day} LinkedIn fast-lane reads today`);
  const gapMs = L.fast_lane_read_gap_s * 1000;
  const last = Math.max(-Infinity, ...rows.filter((r) => FAST_LANE_SPACED.includes(r.action)).map((r) => r.ms).filter(Number.isFinite));
  if (last > nowMs - gapMs) {
    const earliest = new Date(last + gapMs).toISOString();
    return result('wait', `fast_lane_read_gap_s: the last LinkedIn read was ${Math.round((nowMs - last) / 1000)} s ago; earliest ${earliest}`, { earliest });
  }
  return null;
}

// Easy Apply keeps its own daily cap on top of every submit rule. It also counts inside submit_per_day: every submit,
// Easy Apply included, has an apply.pending row (apply-gate.mjs record --submit, or applied.mjs), and submitRows counts a
// pending row that has no apply.submit. A --score is recorded with the submit; apply-gate.mjs passes the fill plan's
// score to its apply.submit check.
// A fast-lane filler item (args.filler: its batch item has kind easy-apply) is also held to fast_lane.easy_apply_per_day,
// never above limits.easy_apply_per_day (loadStudentConfig merges the template's 5 under the student's value), which also
// counts the unconfirmed clicks of other items (fillerCapRefusal). log apply.pending re-checks both under the lock. After the
// caps, a check of a filler item waits a fixed easy_apply_gap_s after the newest apply.easy_apply row, or apply.pending
// row of kind apply.easy_apply for another item. The value is fixed, never drawn, and it is the filler's only pacing: a
// filler item takes no random LinkedIn gap (logAllowed, gapOrOk). The log after the click (args.recheck) never waits,
// since the click already happened. An Easy Apply posting the student applies to by hand keeps the caps and the
// LinkedIn gap every LinkedIn action takes.
function easyApplyRule(ctx) {
  const { action, args, L, count, isToday, cap } = ctx;
  const scored = typeof args.score === 'number' ? ctx : { ...ctx, args: { ...args, recheck: true } };
  const used = count((r) => r.action === action && isToday(r));
  return cap(L.easy_apply_per_day, used, 'Easy Apply submits today') || (args.filler ? fillerCapRefusal(ctx) : null) || (args.filler && !args.recheck ? easyApplyGap(ctx) : null) || submitRules(scored);
}

// The filler's own daily cap over today's Easy Apply jobs: each apply.easy_apply row, and each apply.pending row of that
// kind no send row confirmed and no apply.blocked row released, except the item checked or logged now.
function fillerCapRefusal({ args, config, L, rows, isToday, cap }) {
  const filler = Number(config.fast_lane?.easy_apply_per_day);
  if (!Number.isFinite(filler) || filler < 0) return null;
  const confirmed = new Set(rows.filter((r) => r.action === 'apply.easy_apply').map(itemKey));
  const released = releasedPending(rows);
  const current = `${args.batchId}#${args.item}`;
  const unconfirmed = (r) => r.action === 'apply.pending' && detailValue(r.detail, 'kind') === 'apply.easy_apply' && !released.has(r) && !confirmed.has(itemKey(r)) && itemKey(r) !== current;
  const used = rows.filter((r) => isToday(r) && (r.action === 'apply.easy_apply' || unconfirmed(r))).length;
  return cap(Math.min(L.easy_apply_per_day, Math.floor(filler)), used, 'Easy Apply filler jobs today (fast_lane.easy_apply_per_day)');
}

function easyApplyGap({ args, L, rows, nowMs }) {
  const current = `${args.batchId}#${args.item}`;
  const easy = (r) => r.action === 'apply.easy_apply' || (r.action === 'apply.pending' && detailValue(r.detail, 'kind') === 'apply.easy_apply' && itemKeyOf(r) !== current);
  const last = Math.max(-Infinity, ...rows.filter(easy).map((r) => r.ms).filter(Number.isFinite));
  const gapMs = L.easy_apply_gap_s * 1000;
  if (!(last > nowMs - gapMs)) return null;
  const earliest = new Date(last + gapMs).toISOString();
  return result('wait', `easy_apply_gap_s: the last Easy Apply job was ${Math.round((nowMs - last) / 1000)} s ago; earliest ${earliest}`, { earliest });
}

const ACTION_RULES = {
  'linkedin.connect': connectRule,
  'linkedin.message': messageRule,
  'linkedin.nudge': nudgeRule,
  'linkedin.profile_view': (c) => c.cap(c.L.profile_view_per_day, c.count((r) => r.action === c.action && c.isToday(r)), 'profile views today'),
  'linkedin.search_page': (c) => sessionCap(c, c.L.search_page_per_session, c.count((r) => r.action === c.action && r.session === c.session), 'search pages this session'),
  'handshake.page': handshakePageRule,
  'apply.jd_browser': (c) => sessionCap(c, c.L.jd_browser_per_session, c.count((r) => r.action === c.action && r.session === c.session), 'browser job descriptions this session'),
  'apply.submit': submitRules,
  'linkedin.fresh_search': freshSearchRule,
  'linkedin.fast_lane_read': fastLaneReadRule,
  'linkedin.contact_search': hourlyRead('linkedin_contact_search_per_hour'),
  'linkedin.inbox_read': hourlyRead('linkedin_inbox_read_per_hour'),
  'apply.easy_apply': easyApplyRule,
  'apply.followup': followupRule,
  'gmail.send': gmailRule,
};

// A fast-lane filler item shares LinkedIn's window and warning stop but not its random gap: easy_apply_gap_s is its only
// pacing. Every other LinkedIn action, a hand Easy Apply included, waits for the LinkedIn gap.
function gapOrOk({ action, args, group, rows, nowMs, remainingFrom }) {
  if (group === 'linkedin' && !(action === 'apply.easy_apply' && args.filler)) {
    const next = Math.max(-Infinity, ...rows.filter((r) => groupOf(r.action) === 'linkedin').map((r) => Date.parse(detailValue(r.detail, 'next_allowed') ?? '')).filter(Number.isFinite));
    if (next > nowMs) return result('wait', `LinkedIn gap not elapsed; earliest ${new Date(next).toISOString()}`, { earliest: new Date(next).toISOString() });
  }
  return result('ok', 'within budget', { remaining: remainingFrom.length ? Math.min(...remainingFrom) : null });
}

const listOf = (text) => String(text ?? '').split(',').map((n) => Number(n.trim())).filter(Number.isInteger);

// True only when a logged batch.approve for batchId lists item and no send, pending or closed row was logged yet for that
// batch-id and item. One function serves every send kind, so an approval is spent once in total, across kinds.
export function approvedItem(rows, batchId, item) {
  if (!batchId || !Number.isInteger(item)) return false;
  const approved = rows.some((r) => r.action === 'batch.approve' && detailValue(r.detail, 'batch') === batchId && listOf(detailValue(r.detail, 'items')).includes(item));
  const used = rows.some((r) => (SEND_KINDS.includes(r.action) || PENDING.includes(r.action) || CLOSED.includes(r.action)) && detailValue(r.detail, 'batch') === batchId && Number(detailValue(r.detail, 'item')) === item);
  return approved && !used;
}

// A missing approval refuses this one item only: it is marked unlogged so it does not write a budget.refusal row that
// would stop every other approved item for the rest of the day. batch is the stored batch (data/batches/<id>.json) when
// it exists: an item that names a target is spent only on that target, so an approval for one person never sends to another.
// A second referral ask to the same person waits for a new reply: a send or pending row for this target after their
// last logged reply whose batch item was a referral-ask refuses this one. batchOf(id) reads a stored batch.
function repeatAskRefusal({ listed, args, history, batchOf, refuse }) {
  if (listed.action !== 'referral-ask' || !batchOf) return null;
  const mine = history.filter((r) => lower(r.target) === lower(args.target) && sameCompany(args.company)(r));
  const lastReply = Math.max(-Infinity, ...mine.filter((r) => r.action === 'linkedin.reply').map((r) => r.ms ?? Date.parse(r.ts)));
  const askedSince = mine.some((r) => (SEND_KINDS.includes(r.action) || PENDING.includes(r.action)) && (r.ms ?? Date.parse(r.ts)) > lastReply && batchOf(detailValue(r.detail, 'batch'))?.items?.[Number(detailValue(r.detail, 'item')) - 1]?.action === 'referral-ask');
  return askedSince ? refuse(`${args.target} already has a referral ask with no reply since; wait for a new reply before asking again`) : null;
}

// An item with a send window (not_before to not_after, a morning email) goes only inside that window on some day: before
// it, or after it, the check waits for the next window start (the same clock time on a later weekday).
function windowWait({ listed, args, now, interviewer = null }) {
  // An item with an absolute expiry (an interviewer intro expires at the round's start) is never sent after it, nor once
  // its round has moved.
  const expires = Date.parse(listed.expires ?? '');
  if (now && Number.isFinite(expires) && now.getTime() >= expires) return result('refused', `item ${args.item} of batch ${args.batchId} expired at ${listed.expires}; it no longer applies`, { period: 'day', unlogged: true });
  const moved = movedIntroRefusal({ listed, args, interviewer });
  if (moved) return moved;
  const at = Date.parse(listed.not_before ?? '');
  const until = Date.parse(listed.not_after ?? '');
  if (!now || !Number.isFinite(at)) return null;
  const nowMs = now.getTime();
  if (at > nowMs) return result('wait', `item ${args.item} of batch ${args.batchId} is scheduled for ${listed.not_before}`, { earliest: new Date(at).toISOString() });
  if (!Number.isFinite(until) || until <= at) return null;
  for (let k = 0; k < 14; k++) {
    const start = at + k * DAY_MS;
    if (k > 0 && [0, 6].includes(new Date(start).getUTCDay())) continue;
    if (nowMs < start) return result('wait', `item ${args.item} of batch ${args.batchId} missed its send window; next window opens ${new Date(start).toISOString()}`, { earliest: new Date(start).toISOString() });
    if (nowMs <= until + k * DAY_MS) return null;
  }
  return result('refused', `item ${args.item} of batch ${args.batchId} missed its send window for two weeks; draft it again`, { period: 'day', unlogged: true });
}

// An interviewer intro written for a round that has since moved (or is no longer scheduled) is refused, even with an
// old approval: its day and expiry belong to the old time. interviewer is interviewerItem()'s answer.
function movedIntroRefusal({ listed, args, interviewer }) {
  if (listed?.action !== 'intro' || !interviewer || !listed.expires) return null;
  if (interviewer.roundAt && Date.parse(interviewer.roundAt) === Date.parse(listed.expires)) return null;
  const now = interviewer.roundAt ? `the interview is now at ${interviewer.roundAt}` : 'the interview is no longer scheduled';
  return result('refused', `item ${args.item} of batch ${args.batchId} is an intro for the round at ${listed.expires}; ${now}, so it no longer applies`, { period: 'day', unlogged: true });
}

// An application item checked before its click: a batch item with no submit row and no live pending row. Its approval is
// the student's go-ahead reply (--go), checked when the pending row is logged, never a batch approval.
function applyItemRefusal({ action, args, history, batch, refuse }) {
  if (!args.batchId || !Number.isInteger(args.item)) return refuse(`${action} needs --batch-id and --item of a batch item`);
  if (batch && !batch.items?.[args.item - 1]) return refuse(`batch ${args.batchId} has no item ${args.item}`);
  return itemSpent(history, `${args.batchId}#${args.item}`) ? refuse(`item ${args.item} of batch ${args.batchId} is already submitted or mid-submit`) : null;
}

// The refusal of an outreach send with no unused approval: a blocked-on-user line naming the approve command.
const noApproval = (batchId, item) => `blocked-on-user: item ${item} of batch ${batchId} has no unused logged approval; approve it with node student/scripts/batch.mjs approve ${batchId} "<the student's words>"`;

function approvalRefusal({ action, args = {}, history = [], batch = null, batchOf = null, now = null, interviewer = null }) {
  if (!SEND_KINDS.includes(action) || args.recheck) return null;
  const refuse = (reason) => result('refused', reason, { period: 'day', unlogged: true });
  if (APPLY_SENDS.includes(action)) return applyItemRefusal({ action, args, history, batch, refuse });
  if (!args.batchId || !Number.isInteger(args.item)) return refuse(`${action} needs --batch-id and --item from an approved batch`);
  if (!approvedItem(history, args.batchId, args.item)) return refuse(noApproval(args.batchId, args.item));
  if (!batch) return null;
  const listed = batch.items?.[args.item - 1];
  if (!listed) return refuse(`batch ${args.batchId} has no item ${args.item}`);
  if (listed.target && lower(listed.target) !== lower(args.target)) return refuse(`item ${args.item} of batch ${args.batchId} was approved for ${listed.target}, not ${args.target ?? '(no target)'}`);
  const again = repeatAskRefusal({ listed, args, history, batchOf, refuse });
  if (again) return again;
  // Sends are spread through the day and emails go on the recipient's weekday morning: an item scheduled for later waits.
  return windowWait({ listed, args, now, interviewer });
}

// The CLI check: a send kind first needs its approved, unused batch item (bound to its target), then the ceilings decide.
// evaluate() stays the ceiling decision alone.
export function evaluateCheck(opts) {
  return approvalRefusal(opts) ?? evaluate(opts);
}

/**
 * The LinkedIn guard, the warning stop, the caps and the hygiene rules of one outreach send, with no approval, switch,
 * window, gap or pending-invite count, for outreach-drafts.mjs planRound: a draft this refuses would be refused at send
 * time, so it is not drafted. Returns the refusal result, or null when the send would pass.
 */
export function outreachRefusal({ action, args = {}, history = [], contacts = [], config = {}, now }) {
  const ctx = makeContext({ action, args: { ...args, recheck: true }, history, contacts, config, session: '', now });
  return guardPreflight(ctx) || warningRefusal(ctx) || ACTION_RULES[action](ctx) || null;
}

/**
 * Decides one action. history is the action-log rows, contacts the data/contacts.tsv rows; gaps are drawn at log time, not
 * here. interviewer is interviewerItem()'s answer for the item checked: { action } when it is a recorded interviewer's
 * item, else null.
 */
export function evaluate({ action, args = {}, history = [], contacts = [], config = {}, session = '', now = createClock({ timezone: config.timezone }).now(), interviewer = null }) {
  const ctx = makeContext({ action, args, history, contacts, config, session, now, interviewer });
  if (!CHECKABLE.includes(action)) return ctx.refuse(`unknown action ${action}`);
  for (const check of PREFLIGHT) {
    const refusal = check(ctx);
    if (refusal) return refusal;
  }
  return ACTION_RULES[action]?.(ctx) || gapOrOk(ctx);
}

// { action, roundAt } when item args.item of batch carries interviewer=1, names args.target, and the target is an
// interviewer recorded for args.company in the after-apply store; else null. roundAt is the start of that interview
// (the item's job role when it names one) while it is scheduled, else ''. store is data/after-apply.json as read.
export function interviewerItem({ batch, args = {}, store }) {
  const listed = batch?.items?.[(args.item ?? 0) - 1];
  if (!listed || String(listed.interviewer) !== '1' || !args.target || !args.company) return null;
  if (lower(listed.target) !== lower(args.target) || companyKey(listed.company) !== companyKey(args.company)) return null;
  const recorded = (store?.interviews ?? []).filter((iv) => companyKey(iv.company) === companyKey(args.company) && (iv.interviewers ?? []).some((r) => lower(r.name) === lower(args.target)));
  if (!recorded.length) return null;
  const round = recorded.find((iv) => listed.job == null || lower(iv.role ?? '') === lower(listed.job)) ?? null;
  return { action: listed.action ?? null, roundAt: round?.state === 'scheduled' ? (round.at ?? '') : '' };
}

function readStore(dataDir) {
  try {
    return JSON.parse(readFileSync(join(dataDir, 'after-apply.json'), 'utf8'));
  } catch {
    return null;
  }
}
const interviewerOf = (paths, flags, args) => (flags.batchId && Number.isInteger(flags.item) ? interviewerItem({ batch: readBatch(paths.dataDir, flags.batchId), args, store: readStore(paths.dataDir) }) : null);

function companyCap(rows, args, limit, cap) {
  if (!args.company) return null;
  const contacted = new Set(
    rows.filter((r) => LINKEDIN_SENDS.includes(r.action) && r.company === args.company).map((r) => r.target),
  );
  if (contacted.has(args.target)) return null;
  return cap(limit, contacted.size, `targets contacted at ${args.company}`);
}

// A submit is an apply.submit row, or an apply.pending row with no apply.submit for its batch item: a click whose log
// never ran still counts against every submit cap. A pending row an apply.blocked row released (the site refused the
// click) does not count. The item being checked or logged now is not counted twice.
const itemKey = (r) => `${detailValue(r.detail, 'batch')}#${detailValue(r.detail, 'item')}`;

// The apply.pending rows a later apply.blocked row for the same item released, as a Set of those row objects.
export function releasedPending(rows) {
  const lastBlocked = new Map();
  rows.forEach((r, i) => {
    if (r.action === 'apply.blocked') lastBlocked.set(itemKey(r), i);
  });
  return new Set(rows.filter((r, i) => r.action === 'apply.pending' && (lastBlocked.get(itemKey(r)) ?? -1) > i));
}

// Whether an application item is spent: a submit row, or a pending row no apply.blocked row released.
export function itemSpent(rows, key) {
  const released = releasedPending(rows);
  return rows.some((r) => itemKey(r) === key && (APPLY_SENDS.includes(r.action) || (r.action === 'apply.pending' && !released.has(r))));
}

// A submit click usually gets its submit, blocked or dropped row within minutes; one still alone after this long means
// the session stopped after the click, so the item counts as sent while the tracker never got its Applied row.
export const STALE_PENDING_HOURS = 3;

/**
 * unconfirmedSubmits(rows, nowMs, hours) -> the apply.pending rows older than hours with no later apply.submit,
 * apply.easy_apply, apply.blocked or apply.dropped row for the same item. Only reported: whether the click went through is
 * the student's to say, so nothing is marked Applied here.
 */
export function unconfirmedSubmits(rows, nowMs, hours = STALE_PENDING_HOURS) {
  const ends = ['apply.submit', 'apply.easy_apply', 'apply.blocked', 'apply.dropped'];
  return rows.filter((r, i) => r.action === 'apply.pending' && Number.isFinite(r.ms) && nowMs - r.ms >= hours * HOUR_MS && !rows.slice(i + 1).some((l) => ends.includes(l.action) && itemKey(l) === itemKey(r)));
}

// One line per unconfirmed submit click, telling the student how to close it.
export function unconfirmedSubmitLines(rows, nowMs, hours = STALE_PENDING_HOURS) {
  return unconfirmedSubmits(rows, nowMs, hours).map((r) => {
    const batch = detailValue(r.detail, 'batch');
    const item = detailValue(r.detail, 'item');
    return `unconfirmed submit click: ${r.company || 'item'} (batch ${batch} item ${item}), clicked ${r.ts}, never confirmed: it counts as sent but the tracker has no Applied row. If it went through, say "submitted" (node student/scripts/applied.mjs --batch-id ${batch} --item ${item}); if not, mark it blocked (node student/scripts/apply-gate.mjs blocked --batch-id ${batch} --item ${item} --reason '<what the page showed>') and then drop it or submit it yourself`;
  });
}

function submitRows(rows, args) {
  const logged = new Set(rows.filter((r) => r.action === 'apply.submit').map(itemKey));
  const released = releasedPending(rows);
  const current = `${args.batchId}#${args.item}`;
  return rows.filter((r) => r.action === 'apply.submit' || (r.action === 'apply.pending' && !released.has(r) && !logged.has(itemKey(r)) && itemKey(r) !== current));
}

// One employer under any spelling ("Example Robotics, Inc." and "example robotics"): companyKey, else the trimmed name.
const employerKey = (name) => companyKey(name) || String(name ?? '').trim().toLowerCase();

function submitRules({ rows, args, config, L, session, nowMs, isToday, cap, refuse }) {
  const submits = submitRows(rows, args);
  const company = employerKey(args.company);
  const sameCompany = submits.filter((r) => employerKey(r.company) === company);
  if (args.batch > L.batch_size) return refuse(`batch of ${args.batch} exceeds ${L.batch_size}`);
  // The score is recorded, never a gate: scores only rank until outcomes calibrate them (rework phase 2).
  if (!args.recheck && typeof args.score !== 'number') return refuse('score missing; pass --score');
  const stop =
    cap(L.submit_per_day, submits.filter(isToday).length, 'submits today') ||
    cap(L.per_company_per_day, sameCompany.filter(isToday).length, `submits to ${args.company} today`);
  if (stop) return stop;
  const first = Math.min(Infinity, ...submits.map((r) => r.ms));
  if (nowMs - first < L.first_week_days * DAY_MS) {
    const inSession = submits.filter((r) => r.session === session).length;
    if (inSession >= L.first_week_submit_per_session) {
      return { ...refuse(`first week: ${inSession} of ${L.first_week_submit_per_session} submits used this session`), period: 'session' };
    }
  }
  for (const p of config.employer_policies ?? []) {
    if (employerKey(p.company) !== company) continue;
    const used = sameCompany.filter((r) => r.ms > nowMs - p.period_days * DAY_MS).length;
    if (used >= p.max) return refuse(`employer policy allows ${p.max} per ${p.period_days} days at ${p.company}`);
  }
  if (args.track && sameCompany.length) {
    const track = sameTrack(args.track);
    const existing = [...new Set(sameCompany.map((r) => detailValue(r.detail, 'track')).filter(Boolean))];
    const confirmed = rows.some((r) => r.action === 'apply.track-confirm' && employerKey(r.company) === company && sameTrack(detailValue(r.detail, 'track')) === track);
    if (existing.length && !existing.some((t) => sameTrack(t) === track) && !confirmed) {
      return { status: 'needs-user', reason: `${args.company} already has track ${existing.join(', ')}; I'll record ${args.company} as ${args.track}, approve? Type: confirm ${args.company} track ${args.track} (then budget.mjs log apply.track-confirm --company "${args.company}" --track ${args.track})`, remaining: null, earliest: null };
    }
  }
  return null;
}

// The v0.4 apply loop logged --track internship or newgrad; rank-queue now writes intern or fulltime for the same tracks.
const LEGACY_TRACKS = Object.freeze({ internship: 'intern', newgrad: 'fulltime' });
export const sameTrack = (track) => {
  const t = String(track ?? '').trim().toLowerCase();
  return LEGACY_TRACKS[t] ?? t;
};

// ---------------------------------------------------------------------------------------------------------
// CLI

// --batch is the integer fill-session size; --batch-id names an approval batch and --item its numbered line.
// --email is the address of a gmail.send whose --target is the contact's name; --nudge marks that email as the contact's
// follow-up; --followup marks it as an application's follow-up, with the application as --target.
const FLAGS = { reply: 'string', target: 'string', company: 'string', approval: 'string', track: 'string', length: 'int', batch: 'int', score: 'string', search: 'string', pending: 'int', tier: 'string', kind: 'string', 'batch-id': 'string', item: 'int', items: 'string', email: 'string', nudge: 'boolean', followup: 'boolean', commit: 'string', reason: 'string', 'user-clicked': 'boolean', go: 'boolean' };
const COMMANDS = ['check', 'log', 'session-start', 'status', 'warning', 'due-withdrawals'];
// Outreach sends name the person and the company, so the hygiene rules never run on half a key. An application
// follow-up email (gmail.send --followup) names the application and needs no company.
const NEEDS_PERSON = [...LINKEDIN_SENDS, 'gmail.send', 'gmail.pending', 'linkedin.pending'];

function sessionFile(dataDir) {
  return join(dataDir, '.student-session.json');
}
export function readSession(dataDir) {
  const file = sessionFile(dataDir);
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
}

function loadConfig(paths) {
  const defaults = readFileSync(join(paths.packRoot, 'templates', 'student.defaults.yml'), 'utf8');
  const file = join(paths.configDir, 'student.yml');
  const parsed = parseConfig(existsSync(file) ? readFileSync(file, 'utf8') : '', defaults);
  const config = { ...parsed, clamps: clampsOf(parsed) };
  try {
    config.employer_policies = loadMerged(config.presets ?? [], { root: paths.root, dataDir: paths.dataDir })?.employer_policies ?? [];
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    config.employer_policies = [];
  }
  return config;
}

function argsFrom(flags, recheck = false) {
  let score;
  if (flags.score !== undefined) {
    score = Number(flags.score);
    if (!Number.isFinite(score)) throw new UsageError(`--score expects a number, got "${flags.score}"`);
  }
  return { target: flags.target, company: flags.company, track: flags.track, length: flags.length, batch: flags.batch, score, search: flags.search, pending: flags.pending, tier: flags.tier, batchId: flags.batchId, item: flags.item, email: flags.email, nudge: Boolean(flags.nudge), followup: Boolean(flags.followup), recheck };
}

async function logClamps(file, config, clock, session, history) {
  const rows = config.clamps.map((c) => ({ target: c.key, detail: `${c.key}=${c.configured};ceiling=${c.applied}` }));
  const fresh = rows.filter((c) => !history.some((r) => r.action === 'budget.clamp' && r.target === c.target && r.detail === c.detail));
  const ts = clock.now();
  const out = fresh.map((c) => ({ ts: ts.toISOString(), date: clock.today(), session, action: 'budget.clamp', company: '', approval: '', ...c }));
  await appendAction(file, out);
  return out;
}

function describe(res, clock) {
  if (res.status === 'wait') {
    const t = new Date(res.earliest);
    const p = clock.localTime(t);
    const secs = String(t.getUTCSeconds()).padStart(2, '0');
    return `wait: earliest allowed ${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}:${secs} local (${res.earliest})`;
  }
  return `${res.status}: ${res.reason}${res.status === 'ok' && res.remaining !== null ? ` (${res.remaining} left)` : ''}`;
}

async function cmdWarning({ positionals, write, mkRow }) {
  const which = positionals[0];
  if (!['linkedin', 'handshake'].includes(which)) throw new UsageError('warning expects linkedin or handshake');
  await write([mkRow(`${which}.warning`)]);
  console.log(`warning logged: no ${which} actions until the next local day`);
  return 0;
}

async function cmdDueWithdrawals({ clock, history, flags }) {
  const cutoff = clock.now().getTime() - CEILINGS.invite_withdraw_days.value * DAY_MS;
  const closed = new Set(history.filter((r) => r.action === 'linkedin.accept' || r.action === 'linkedin.connected' || r.action === 'linkedin.withdraw').map((r) => r.target));
  const due = history.filter((r) => r.action === 'linkedin.connect' && r.ms < cutoff && !closed.has(r.target));
  if (flags.json) console.log(JSON.stringify(due.map((r) => ({ target: r.target, company: r.company, ts: r.ts }))));
  else if (!due.length) console.log('no withdrawals due');
  else for (const r of due) console.log(`${r.target}\t${r.company}\t${r.date}`);
  return 0;
}

async function cmdSessionStart({ paths, file, config, clock, sess, history, flags }) {
  const id = randomUUID().slice(0, 8);
  const previous = sess?.started ? Date.parse(sess.started) : undefined;
  if (!flags.dryRun) await logClamps(file, config, clock, id, history);
  const rows = await readActionLog(file);
  const clampRows = rows.filter((r) => r.action === 'budget.clamp' && (previous === undefined || r.ms >= previous));
  const stops = rows.filter((r) => r.date === clock.today() && (r.action.endsWith('.warning') || r.action === 'budget.refusal'));
  if (!flags.dryRun) {
    mkdirSync(paths.dataDir, { recursive: true });
    writeFileSync(sessionFile(paths.dataDir), `${JSON.stringify({ id, started: clock.now().toISOString() })}\n`);
  }
  console.log(`session ${id}`);
  for (const r of clampRows) console.log(`clamp: ${r.detail.replace(';', ' (')})`);
  for (const r of stops) console.log(`stop: ${r.action === 'budget.refusal' ? `${r.target} refused today` : `${r.action} logged today`}`);
  return 0;
}

async function cmdStatus({ clock, history, session, flags }) {
  const today = clock.today();
  const week = clock.now().getTime() - 7 * DAY_MS;
  const n = (pred) => history.filter(pred).length;
  const st = {
    session,
    connects_today: n((r) => r.action === 'linkedin.connect' && r.date === today),
    connects_rolling_7d: n((r) => r.action === 'linkedin.connect' && r.ms > week),
    messages_today: n((r) => r.action === 'linkedin.message' && r.date === today),
    profile_views_today: n((r) => r.action === 'linkedin.profile_view' && r.date === today),
    submits_today: n((r) => (r.action === 'apply.submit' || r.action === 'apply.easy_apply') && r.date === today),
    warnings_today: history.filter((r) => r.date === today && r.action.endsWith('.warning')).map((r) => r.action),
    refusals_today: history.filter((r) => r.date === today && r.action === 'budget.refusal').map((r) => r.target),
    // Submit clicks never confirmed, blocked or dropped: each counts as sent while the tracker has no Applied row.
    unconfirmed_submits: unconfirmedSubmitLines(history, clock.now().getTime()),
  };
  if (flags.json) console.log(JSON.stringify(st));
  else for (const [k, v] of Object.entries(st)) console.log(`${k}: ${Array.isArray(v) ? v.join(', ') || 'none' : v}`);
  return 0;
}

function actionFrom({ command, positionals, flags }) {
  const action = positionals[0];
  if (!action || (!CHECKABLE.includes(action) && !(command === 'log' && OBSERVED.includes(action)))) {
    throw new UsageError(`unknown action ${action ?? '(none)'}`);
  }
  if (positionals.length > 1) throw new UsageError('too many arguments');
  if (command === 'log' && NEEDS_APPROVAL.includes(action) && !APPROVAL_RE.test(flags.approval ?? '')) {
    throw new UsageError(`${action} needs --approval like "send all" or "submit 1,2"`);
  }
  if (command === 'log' && SEND_KINDS.includes(action) && (!flags.batchId || !Number.isInteger(flags.item))) {
    throw new UsageError(`${action} needs --batch-id and --item of the approved batch item`);
  }
  if (NEEDS_PERSON.includes(action) && !(action.startsWith('gmail.') && flags.followup)) {
    if (!String(flags.target ?? '').trim() || !String(flags.company ?? '').trim()) throw new UsageError(`${action} needs --target with the contact's name and --company`);
  }
  return action;
}

// The send (or the pending row, email or LinkedIn) of an approved referral-ask item. Its log row carries ask=1 and the send adds
// a referral-ask row to contacts.tsv, so outreach-state stops recommending a second ask once the contact replies again
// (repeatAskRefusal only holds while no reply came since), and the rank-queue hold and the style stats see the ask.
const isAskItem = ({ flags, paths }, action) => ['linkedin.message', 'linkedin.pending', 'gmail.send', 'gmail.pending'].includes(action) && Boolean(flags.batchId) && readBatch(paths.dataDir, flags.batchId)?.items?.[flags.item - 1]?.action === 'referral-ask';
// The send (or pending row) of an approved referral-link email carries kind=referral-link, which outreach-day planDay
// reads to stop redrafting that email once it went out.
const isReferralLinkItem = ({ flags, paths }, action) => ['gmail.send', 'gmail.pending'].includes(action) && Boolean(flags.batchId) && readBatch(paths.dataDir, flags.batchId)?.items?.[flags.item - 1]?.action === 'referral-link';

async function logAllowed({ action, now, env, res, overCap = null, filler = false }) {
  const { flags, config, write, mkRow, rng } = env;
  const ask = isAskItem(env, action);
  const details = [];
  // A filler item's Easy Apply row carries no random next_allowed: the fixed easy_apply_gap_s is the filler's only pacing.
  if (groupOf(action) === 'linkedin' && !(action === 'apply.easy_apply' && filler)) {
    if (flags.length > 0 && action === 'linkedin.connect') details.push(`note=${flags.length}`);
    details.push(`next_allowed=${new Date(now.getTime() + drawGapMs(config, rng)).toISOString()}`);
  }
  if (flags.track) details.push(`track=${flags.track}`);
  if (flags.batchId) details.push(`batch=${flags.batchId}`);
  if (Number.isInteger(flags.item)) details.push(`item=${flags.item}`);
  if (flags.email) details.push(`email=${flags.email}`);
  if (flags.nudge) details.push('nudge=1');
  if (flags.followup) details.push('followup=1');
  if (ask) details.push('ask=1');
  if (isReferralLinkItem(env, action)) details.push('kind=referral-link');
  const searchId = flags.search ?? flags.target ?? '';
  if (action === 'handshake.page') details.push(`search=${searchId}`);
  if (overCap) details.push('over_cap=yes');
  await write([
    mkRow(action, {
      target: action === 'handshake.page' || action === 'linkedin.search_page' ? searchId : flags.target ?? '',
      company: flags.company ?? '',
      approval: flags.approval ?? '',
      detail: details.join(';'),
    }),
  ]);
  if (ask && !flags.dryRun) await appendTsv(join(env.paths.dataDir, 'contacts.tsv'), ['date', 'company', 'name', 'stage'], [{ date: env.clock.today(), company: flags.company ?? '', name: flags.target ?? '', stage: 'referral-ask' }]);
  console.log(flags.json ? JSON.stringify(res) : `logged ${action}${overCap ? overCapNote(overCap) : ''}`);
  return 0;
}

async function cmdCheckLog(env) {
  const { command, flags, paths, file, config, clock, session, history, write, mkRow } = env;
  const action = actionFrom(env);
  const fresh = flags.dryRun ? [] : await logClamps(file, config, clock, session, history);
  const all = [...history, ...fresh.map((r) => ({ ...r, ms: Date.parse(r.ts) }))];
  const now = clock.now();

  if (command === 'log' && action === 'batch.approve') return logBatchApprove(env);
  if (command === 'log' && action === 'apply.form_ok') return logFormOk({ ...env, history: all });
  if (command === 'log' && action === 'apply.pending') return logPending(env);
  if (command === 'log' && action === 'apply.blocked') return logBlocked(env);
  if (command === 'log' && action === 'apply.dropped') return logDropped(env);
  if (command === 'log' && action === 'outreach.withdrawn') return logWithdrawn(env);
  if (command === 'log' && action === 'gmail.pending') return logGmailPending(env);
  if (command === 'log' && action === 'linkedin.pending') return logLinkedInPending(env);
  // A LinkedIn send logged after its linkedin.pending row: the click already happened under the full check, so only the
  // pairing is checked (a re-check could refuse a send that went out, a click at 21:59 logged at 22:00 for one).
  // A send with no pending row (one the student made by hand) still goes through the full check below, so it counts.
  const paired = command === 'log' && LINKEDIN_SENDS.includes(action) ? history.find((r) => r.action === 'linkedin.pending' && itemKeyOf(r) === `${flags.batchId}#${flags.item}`) : null;
  if (paired) {
    if (history.some((r) => r.action === action && itemKeyOf(r) === itemKeyOf(paired))) {
      console.log(`refused: ${action} for item ${flags.item} of ${flags.batchId} is already logged`);
      return EXIT.refused;
    }
    if (detailValue(paired.detail, 'kind') !== action) {
      console.log(`refused: ${action} for item ${flags.item} of ${flags.batchId} does not match its linkedin.pending row (${detailValue(paired.detail, 'kind')})`);
      return EXIT.refused;
    }
    // The send row must name the person the click was checked for, so the counts per target stay true.
    const same = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();
    if (!same(paired.target, flags.target) || !same(paired.company, flags.company)) {
      console.log(`refused: ${action} for item ${flags.item} of ${flags.batchId} names ${flags.target} at ${flags.company}, but its linkedin.pending row is for ${paired.target} at ${paired.company}`);
      return EXIT.refused;
    }
    return logAllowed({ action, now, env, res: result('ok', 'logged after its linkedin.pending click') });
  }
  // An email logged after its gmail.pending row (scripts/mail-send.mjs done): the same reasoning, since the switch, a
  // decline or the follow-up window can change between the click and the log. Only the item and the person are checked.
  const mailed = command === 'log' && ['gmail.send', 'apply.followup'].includes(action) ? history.find((r) => r.action === 'gmail.pending' && itemKeyOf(r) === `${flags.batchId}#${flags.item}`) : null;
  if (mailed) {
    if (history.some((r) => r.action === action && itemKeyOf(r) === itemKeyOf(mailed))) {
      console.log(`refused: ${action} for item ${flags.item} of ${flags.batchId} is already logged`);
      return EXIT.refused;
    }
    if (lower(mailed.target) !== lower(flags.target)) {
      console.log(`refused: ${action} for item ${flags.item} of ${flags.batchId} names ${flags.target}, but its gmail.pending row is for ${mailed.target}`);
      return EXIT.refused;
    }
    return logAllowed({ action, now, env, res: result('ok', 'logged after its gmail.pending click') });
  }
  if (command === 'log' && (action === 'linkedin.fresh_search' || action === 'linkedin.fast_lane_read')) return logFreshSearch(env, action);
  if (command === 'log' && OBSERVED.includes(action)) {
    // A reply logged with --reply (its message id or text hash) is logged once per contact, so reading it again adds nothing.
    const replyKey = action === 'linkedin.reply' && flags.reply ? String(flags.reply).replace(/[;=\s]/g, '') : '';
    const same = (r) => r.action === action && lower(r.target) === lower(flags.target) && lower(r.company) === lower(flags.company) && detailValue(r.detail, 'reply') === replyKey;
    if (replyKey && history.some(same)) {
      console.log(`${action} already logged for this reply`);
      return 0;
    }
    const detail = [flags.track && `track=${flags.track}`, flags.batchId && `batch=${flags.batchId}`, Number.isInteger(flags.item) && `item=${flags.item}`, replyKey && `reply=${replyKey}`].filter(Boolean).join(';');
    await write([mkRow(action, { target: flags.target ?? '', company: flags.company ?? '', detail })]);
    console.log(`logged ${action}`);
    return 0;
  }

  const { rows: contacts } = await readTsv(join(paths.dataDir, 'contacts.tsv'));
  const batch = command === 'check' && SEND_KINDS.includes(action) && flags.batchId ? readBatch(paths.dataDir, flags.batchId) : null;
  // A fast-lane filler item (its batch item has kind easy-apply): its check waits easy_apply_gap_s, and neither its check
  // nor its log takes the random LinkedIn gap.
  const fillerBatch = action === 'apply.easy_apply' && flags.batchId ? (batch ?? readBatch(paths.dataDir, flags.batchId)) : null;
  const filler = fillerBatch?.items?.[flags.item - 1]?.kind === 'easy-apply';
  const checkArgs = { ...argsFrom(flags, command === 'log'), filler };
  const res = evaluateCheck({ action, args: checkArgs, history: all, contacts, config, session, now, batch, batchOf: (id) => (id ? readBatch(paths.dataDir, id) : null), interviewer: SEND_KINDS.includes(action) ? interviewerOf(paths, flags, checkArgs) : null });
  // The send row of a submit the student clicked themselves (applied.mjs) is logged past a cap, like its pending row.
  if (command === 'log' && res.status === 'refused' && flags.userClicked && APPLY_SENDS.includes(action)) return logAllowed({ action, now, env, res, overCap: res.reason, filler });
  if (res.status === 'refused' && !res.repeat && !res.unlogged) {
    const scope = res.scope ?? action;
    await write([mkRow('budget.refusal', { target: scope, detail: `period=${res.period ?? 'day'};reason=${res.reason}` })]);
  }
  if (command === 'check' || res.status !== 'ok') {
    console.log(flags.json ? JSON.stringify(res) : describe(res, clock));
    return EXIT[res.status];
  }
  return logAllowed({ action, now, env, res, filler });
}

// A pending row is a compare-and-set under the action-log lock, logged right before a click: the fresh rows must still
// hold an approved, unused item and the action's own check (check(rows) returns a refusal result or null) must still
// pass, so the item is spent before the click and two clicks of one item (a retry after a timeout, a scheduled run beside
// a session) never both happen.
// gate(rows) returns the refusal line of an item that may not be spent, or null; by default the item needs an unused
// logged batch approval (outreach). approval is the text for the row's approval column.
const approvalGate = (flags) => (rows) => (approvedItem(rows, flags.batchId, flags.item) ? null : `refused: ${noApproval(flags.batchId, flags.item)}`);
// overCap: a check refusal is logged with over_cap=yes instead of refusing (a submit the student already clicked).
async function logPendingRow({ flags, file, mkRow, clock }, action, check, detail, { gate = approvalGate(flags), approval = '', overCap = false } = {}) {
  if (!flags.batchId || !Number.isInteger(flags.item)) throw new UsageError(`${action} needs --batch-id and --item of the approved batch item`);
  if (flags.dryRun) {
    console.log(`logged ${action} (dry run)`);
    return 0;
  }
  mkdirSync(dirname(file), { recursive: true });
  return withLock(file, async () => {
    const rows = await readActionLog(file);
    const gated = gate(rows);
    if (gated) {
      console.log(gated);
      return EXIT.refused;
    }
    const stop = await check(rows);
    if (stop && !overCap) {
      console.log(describe(stop, clock));
      return EXIT[stop.status];
    }
    const row = mkRow(action, { target: flags.target ?? '', company: flags.company ?? '', approval, detail: [...detail, stop && 'over_cap=yes'].filter(Boolean).join(';') });
    if (!existsSync(file) || statSync(file).size === 0) writeFileSync(file, `${LOG_HEADER.join('\t')}\n`);
    appendFileSync(file, `${LOG_HEADER.map((h) => escapeCell(row[h])).join('\t')}\n`);
    console.log(`logged ${action}${stop ? overCapNote(stop.reason) : ''}`);
    return 0;
  });
}

const overCapNote = (reason) => ` (over cap: ${reason}; the student clicked Submit themselves, so it is logged with over_cap=yes)`;

// apply.pending, logged right before the submit click: the student's reply (--approval) and the model's judgment that it
// is a go-ahead (--go) must pass the shared submitApprovalRefusal, the item must not be submitted or mid-submit already, and the daily submit ceiling must still
// allow one more, so two submits of different items never both pass the last daily slot. --kind names the send kind
// (apply.submit by default, apply.easy_apply for Easy Apply). An item with an apply.blocked or apply.dropped row is
// refused: the session never clicks it again, and only applied.mjs, after the student clicked Submit themselves, passes
// --user-clicked; their own click is the approval there, so --user-clicked needs no --go.
function logPending(env) {
  const { flags, paths, config, session, clock } = env;
  const kind = flags.kind ?? 'apply.submit';
  if (!APPLY_SENDS.includes(kind)) throw new UsageError(`apply.pending --kind must be one of ${APPLY_SENDS.join(', ')}`);
  const words = submitApprovalRefusal(flags.approval, { go: Boolean(flags.go || flags.userClicked) });
  if (words) {
    console.log(`refused: blocked-on-user: apply.pending for item ${flags.item} of batch ${flags.batchId}: ${words}`);
    return EXIT.refused;
  }
  const key = `${flags.batchId}#${flags.item}`;
  const gate = (rows) => {
    if (itemSpent(rows, key)) return `refused: item ${flags.item} of batch ${flags.batchId} is already submitted or mid-submit`;
    if (!flags.userClicked && rows.some((r) => r.action === 'apply.blocked' && itemKey(r) === key)) return `refused: item ${flags.item} of batch ${flags.batchId} is blocked: the site refused the session's submit click, so the student clicks Submit themselves and says "submitted" (applied.mjs); do not click Submit`;
    // A dropped item (apply-gate.mjs drop, blocked first or not) is never clicked by the session either (QR1B-4).
    const dropped = rows.find((r) => r.action === 'apply.dropped' && itemKey(r) === key);
    if (!flags.userClicked && dropped) return `refused: item ${flags.item} of batch ${flags.batchId} is dropped (${dropped.approval ?? ''}): the student is not applying, so the session neither fills nor submits it; if they submit it themselves after all, they say "submitted" (applied.mjs); do not click Submit`;
    return null;
  };
  // The daily, per-company and Easy Apply caps are re-checked on the fresh rows under the lock, so two sessions never
  // both take the last slot of any of them. A submit the student clicked themselves (--user-clicked) is logged past a
  // cap with over_cap=yes: the cap stops the session's clicks, never the record of one that already went out.
  // A session's Easy Apply click also re-checks what check apply.easy_apply ran: the LinkedIn window, and for a filler item
  // its own daily cap and the easy_apply_gap_s wait (exit 4).
  const sessionEasy = kind === 'apply.easy_apply' && !flags.userClicked;
  const check = (rows) => {
    const now = clock.now();
    const ctx = makeContext({ action: 'apply.submit', args: argsFrom(flags, true), history: rows, config, session, now });
    const easyCtx = sessionEasy ? makeContext({ action: kind, args: argsFrom(flags), history: rows, config, session, now }) : null;
    const filler = sessionEasy && readBatch(paths.dataDir, flags.batchId)?.items?.[flags.item - 1]?.kind === 'easy-apply';
    const today = submitRows(ctx.rows, ctx.args).filter(ctx.isToday);
    const company = employerKey(flags.company);
    const sameCompany = today.filter((r) => employerKey(r.company) === company);
    const easy = today.filter((r) => r.action === 'apply.pending' && detailValue(r.detail, 'kind') === 'apply.easy_apply');
    return (
      (easyCtx && windowRefusal(easyCtx)) ||
      ctx.cap(ctx.L.submit_per_day, today.length, 'submits today') ||
      (company ? ctx.cap(ctx.L.per_company_per_day, sameCompany.length, `submits to ${flags.company} today`) : null) ||
      (kind === 'apply.easy_apply' ? ctx.cap(ctx.L.easy_apply_per_day, easy.length, 'Easy Apply submits today') : null) ||
      (filler ? fillerCapRefusal(easyCtx) || easyApplyGap(easyCtx) : null)
    );
  };
  return logPendingRow(env, 'apply.pending', check, [flags.track && `track=${flags.track}`, `batch=${flags.batchId}`, `item=${flags.item}`, `kind=${kind}`, flags.go && 'go=1'], { gate, approval: String(flags.approval).replace(/\s+/g, ' ').trim(), overCap: Boolean(flags.userClicked) });
}

// apply.blocked, logged by apply-gate.mjs blocked when the site refused the submit click or showed no confirmation: the
// item needs a pending row that no send row and no earlier apply.blocked row follows. The released item stops counting
// against the daily caps; the student clicks Submit themselves (then applied.mjs) or comes back to it later. The reason
// goes in the row's free-text approval column.
async function logBlocked({ flags, file, mkRow }) {
  if (!flags.batchId || !Number.isInteger(flags.item)) throw new UsageError('apply.blocked needs --batch-id and --item of the application item');
  if (flags.dryRun) {
    console.log('logged apply.blocked (dry run)');
    return 0;
  }
  mkdirSync(dirname(file), { recursive: true });
  return withLock(file, async () => {
    const rows = await readActionLog(file);
    const key = `${flags.batchId}#${flags.item}`;
    const released = releasedPending(rows);
    const mine = rows.filter((r) => itemKey(r) === key);
    if (mine.some((r) => APPLY_SENDS.includes(r.action))) {
      console.log(`refused: item ${flags.item} of batch ${flags.batchId} is already logged as submitted; nothing to release`);
      return EXIT.refused;
    }
    if (!mine.some((r) => r.action === 'apply.pending' && !released.has(r))) {
      console.log(`refused: item ${flags.item} of batch ${flags.batchId} has no apply.pending row to release${mine.some((r) => r.action === 'apply.blocked') ? ' (it is already blocked)' : ''}`);
      return EXIT.refused;
    }
    const reason = String(flags.reason ?? '').replace(/[;=\t\r\n]+/g, ' ').trim().slice(0, 200);
    const row = mkRow('apply.blocked', { target: flags.target ?? '', company: flags.company ?? '', detail: [`batch=${flags.batchId}`, `item=${flags.item}`].join(';'), approval: reason });
    if (!existsSync(file) || statSync(file).size === 0) writeFileSync(file, `${LOG_HEADER.join('\t')}\n`);
    appendFileSync(file, `${LOG_HEADER.map((h) => escapeCell(row[h])).join('\t')}\n`);
    console.log(`logged apply.blocked ${flags.batchId}: item ${flags.item}`);
    return 0;
  });
}

// apply.dropped, logged by apply-gate.mjs drop when the student decides not to finish an application they have not
// submitted (the posting closed, they changed their mind), blocked or never filled: the item needs no send row, no
// earlier apply.dropped row and no submit click still in flight (a pending row no blocked row released: that click may
// have gone through, so it is checked first). It ends the item's wait in the fill list and its line in the blocked list;
// the item stays unspent and its posting is still not prepared again. The reason goes in the row's free-text approval
// column.
async function logDropped({ flags, file, mkRow }) {
  if (!flags.batchId || !Number.isInteger(flags.item)) throw new UsageError('apply.dropped needs --batch-id and --item of the application item');
  if (flags.dryRun) {
    console.log('logged apply.dropped (dry run)');
    return 0;
  }
  mkdirSync(dirname(file), { recursive: true });
  return withLock(file, async () => {
    const rows = await readActionLog(file);
    const key = `${flags.batchId}#${flags.item}`;
    const mine = rows.filter((r) => itemKey(r) === key);
    const refuse = (why) => {
      console.log(`refused: item ${flags.item} of batch ${flags.batchId} ${why}; nothing to drop`);
      return EXIT.refused;
    };
    if (mine.some((r) => APPLY_SENDS.includes(r.action))) return refuse('is already logged as submitted');
    if (mine.some((r) => r.action === 'apply.dropped')) return refuse('is already dropped');
    const released = releasedPending(rows);
    if (mine.some((r) => r.action === 'apply.pending' && !released.has(r))) return refuse('has a submit click that was never confirmed or marked blocked; check whether it went through first');
    const reason = String(flags.reason ?? '').replace(/[;=\t\r\n]+/g, ' ').trim().slice(0, 200);
    const row = mkRow('apply.dropped', { target: flags.target ?? '', company: flags.company ?? '', detail: [`batch=${flags.batchId}`, `item=${flags.item}`].join(';'), approval: reason });
    if (!existsSync(file) || statSync(file).size === 0) writeFileSync(file, `${LOG_HEADER.join('\t')}\n`);
    appendFileSync(file, `${LOG_HEADER.map((h) => escapeCell(row[h])).join('\t')}\n`);
    console.log(`logged apply.dropped ${flags.batchId}: item ${flags.item}`);
    return 0;
  });
}

// outreach.withdrawn, logged by batch.mjs withdraw when the student takes an outreach item back before it goes out
// ("don't send this one"): the item needs no send row, no send click still in flight (a pending row: that message may
// have gone out, so it is checked first) and no earlier withdrawal. Approved or not, approvedItem never offers it again.
async function logWithdrawn({ flags, file, mkRow }) {
  if (!flags.batchId || !Number.isInteger(flags.item)) throw new UsageError('outreach.withdrawn needs --batch-id and --item of the outreach item');
  if (flags.dryRun) {
    console.log('logged outreach.withdrawn (dry run)');
    return 0;
  }
  mkdirSync(dirname(file), { recursive: true });
  return withLock(file, async () => {
    const rows = await readActionLog(file);
    const key = `${flags.batchId}#${flags.item}`;
    const mine = rows.filter((r) => itemKey(r) === key);
    const refuse = (why) => {
      console.log(`refused: item ${flags.item} of batch ${flags.batchId} ${why}`);
      return EXIT.refused;
    };
    if (mine.some((r) => SEND_KINDS.includes(r.action))) return refuse('is already sent; nothing to withdraw');
    if (mine.some((r) => PENDING.includes(r.action))) return refuse('has a send click that was never confirmed; check whether it went out first');
    if (mine.some((r) => r.action === 'outreach.withdrawn')) return refuse('is already withdrawn');
    const row = mkRow('outreach.withdrawn', { target: flags.target ?? '', company: flags.company ?? '', detail: [`batch=${flags.batchId}`, `item=${flags.item}`].join(';'), approval: '' });
    if (!existsSync(file) || statSync(file).size === 0) writeFileSync(file, `${LOG_HEADER.join('\t')}\n`);
    appendFileSync(file, `${LOG_HEADER.map((h) => escapeCell(row[h])).join('\t')}\n`);
    console.log(`logged outreach.withdrawn ${flags.batchId}: item ${flags.item}`);
    return 0;
  });
}

// gmail.pending, logged by scripts/mail-send.mjs pending before the Send click: gmail.send must still pass.
function logGmailPending(env) {
  const { flags, paths, config, session, clock } = env;
  const check = async (rows) => {
    const { rows: contacts } = await readTsv(join(paths.dataDir, 'contacts.tsv'));
    const args = argsFrom(flags, true);
    const res = evaluate({ action: 'gmail.send', args, history: rows, contacts, config, session, now: clock.now(), interviewer: interviewerOf(paths, flags, args) });
    return res.status === 'ok' ? null : res;
  };
  return logPendingRow(env, 'gmail.pending', check, [`batch=${flags.batchId}`, `item=${flags.item}`, flags.email && `email=${flags.email}`, flags.nudge && 'nudge=1', flags.followup && 'followup=1', isAskItem(env, 'gmail.pending') && 'ask=1', isReferralLinkItem(env, 'gmail.pending') && 'kind=referral-link']);
}

// linkedin.pending, logged by scripts/linkedin-send.mjs before the agent's Connect or Send click: the full check of its
// send kind (the approval bound to its target, the item's window, the caps, the hygiene rules and the gap) must still
// pass on the fresh rows. It carries the next LinkedIn gap, so the next send waits from the click.
function logLinkedInPending(env) {
  const { flags, paths, config, session, clock, rng } = env;
  if (!LINKEDIN_SENDS.includes(flags.kind)) throw new UsageError(`linkedin.pending needs --kind, one of ${LINKEDIN_SENDS.join(', ')}`);
  const check = async (rows) => {
    const { rows: contacts } = await readTsv(join(paths.dataDir, 'contacts.tsv'));
    const args = argsFrom(flags);
    const res = evaluateCheck({ action: flags.kind, args, history: rows, contacts, config, session, now: clock.now(), batch: readBatch(paths.dataDir, flags.batchId), batchOf: (id) => (id ? readBatch(paths.dataDir, id) : null), interviewer: interviewerOf(paths, flags, args) });
    return res.status === 'ok' ? null : res;
  };
  const note = flags.kind === 'linkedin.connect' && flags.length > 0 ? `note=${flags.length}` : '';
  // ask=1 like gmail.pending: an unconfirmed click may have sent the referral ask, and withPendingSends keeps the detail,
  // so outreach-state reads it as asked and recommends no second ask after the next reply.
  return logPendingRow(env, 'linkedin.pending', check, [`batch=${flags.batchId}`, `item=${flags.item}`, `kind=${flags.kind}`, note, isAskItem(env, 'linkedin.pending') && 'ask=1', `next_allowed=${new Date(clock.now().getTime() + drawGapMs(config, rng)).toISOString()}`]);
}

// linkedin.fresh_search is logged before the page read, as a compare-and-set under the action-log lock: the fresh rows
// must still allow one more read this hour, so a read that fails or times out still counts and a session read beside the
// hourly one never both pass. linkedin.fast_lane_read is logged the same way against its daily cap and fixed gap; its
// next_allowed is that fixed gap, with no random draw.
async function logFreshSearch({ flags, file, mkRow, config, session, clock, rng }, action = 'linkedin.fresh_search') {
  if (flags.dryRun) {
    console.log(`logged ${action} (dry run)`);
    return 0;
  }
  mkdirSync(dirname(file), { recursive: true });
  return withLock(file, async () => {
    const rows = await readActionLog(file);
    const now = clock.now();
    const res = evaluateCheck({ action, args: argsFrom(flags, true), history: rows, config, session, now });
    if (res.status !== 'ok') {
      console.log(flags.json ? JSON.stringify(res) : describe(res, clock));
      return EXIT[res.status];
    }
    const gapMs = action === 'linkedin.fast_lane_read' ? effectiveLimits(config).values.fast_lane_read_gap_s * 1000 : drawGapMs(config, rng);
    const row = mkRow(action, { target: flags.target ?? '', detail: `next_allowed=${new Date(now.getTime() + gapMs).toISOString()}` });
    if (!existsSync(file) || statSync(file).size === 0) writeFileSync(file, `${LOG_HEADER.join('\t')}\n`);
    appendFileSync(file, `${LOG_HEADER.map((h) => escapeCell(row[h])).join('\t')}\n`);
    console.log(flags.json ? JSON.stringify(res) : `logged ${action}`);
    return 0;
  });
}

// The student's approval of one batch: the batch id, the approved item numbers and their own words.
async function logBatchApprove({ flags, config, write, mkRow }) {
  const items = listOf(flags.items);
  if (!flags.batchId || !items.length || !String(flags.approval ?? '').trim()) {
    throw new UsageError('batch.approve needs --batch-id, --items like "1,2,4" and --approval with the student\'s words');
  }
  const { values } = effectiveLimits(config);
  if (items.length > values.approval_batch_max) {
    console.log(`refused: ${items.length} items exceed approval_batch_max of ${values.approval_batch_max}`);
    return EXIT.refused;
  }
  const detail = `batch=${flags.batchId};items=${items.join(',')}`;
  await write([mkRow('batch.approve', { approval: flags.approval, detail })]);
  console.log(`logged batch.approve ${flags.batchId}: items ${items.join(',')}`);
  return 0;
}

// The student's OK on a form finished in a session, bound to its commit hash, for an item of an approval no send has spent
// yet; it spends nothing. Its only logger was the retired chrome.mjs ok; the action stays so older logs still read.
async function logFormOk({ flags, history, write, mkRow }) {
  const commit = String(flags.commit ?? '').replace(/[;=\s]/g, '');
  if (!flags.batchId || !Number.isInteger(flags.item) || !commit || !String(flags.approval ?? '').trim()) {
    throw new UsageError('apply.form_ok needs --batch-id, --item, --commit and --approval with the student\'s words');
  }
  if (!approvedItem(history, flags.batchId, flags.item)) {
    console.log(`refused: item ${flags.item} of batch ${flags.batchId} has no unspent approval`);
    return EXIT.refused;
  }
  await write([mkRow('apply.form_ok', { target: flags.target ?? '', company: flags.company ?? '', approval: flags.approval, detail: `batch=${flags.batchId};item=${flags.item};commit=${commit}` })]);
  console.log(`logged apply.form_ok ${flags.batchId}: item ${flags.item}, commit ${commit}`);
  return 0;
}

const COMMAND_HANDLERS = { warning: cmdWarning, 'due-withdrawals': cmdDueWithdrawals, 'session-start': cmdSessionStart, status: cmdStatus };

export async function main({ rng = Math.random } = {}) {
  const { command, positionals, flags } = parseArgs(process.argv.slice(2), { commands: COMMANDS, flags: FLAGS });
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const file = join(paths.dataDir, 'action-log.tsv');
  let config;
  try {
    config = loadConfig(paths);
  } catch (err) {
    if (err instanceof ConfigError) throw new UsageError(err.message);
    throw err;
  }
  const clock = createClock({ today: flags.today, timezone: config.timezone });
  const sess = readSession(paths.dataDir);
  const session = sess?.id ?? 'no-session';
  const history = await readActionLog(file);
  const mkRow = (action, o = {}) => ({ ts: clock.now().toISOString(), date: clock.today(), session, action, target: '', company: '', approval: '', detail: '', ...o });
  const write = (rows) => (flags.dryRun ? Promise.resolve() : appendAction(file, rows));
  const env = { command, positionals, flags, paths, file, config, clock, sess, session, history, mkRow, write, rng };
  return (COMMAND_HANDLERS[command] ?? cmdCheckLog)(env);
}

if (isMain(import.meta.url)) await runCli(main);
