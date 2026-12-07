// Shared module. Source of truth: career-ops-student-pack lib/shared/linkedin-guard.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// LinkedIn guard and terms-of-service acknowledgement. Every automated LinkedIn job reads which page LinkedIn shows
// before it acts. A signed-out page pauses LinkedIn jobs until a later read shows the user signed in again. A
// checkpoint, captcha or restricted-account page stops every LinkedIn job with no retries until the owner clears it by
// hand, because pushing on past a security check is what turns a warning into a restriction. The guard state is a fold
// over action-log rows ('linkedin.guard' with detail state=<state>, and 'linkedin.guard_clear'), so each repo keeps it in
// the log it already locks and every send check can read it. Pure: no file, clock or network access.

export const GUARD_ACTION = 'linkedin.guard';
export const CLEAR_ACTION = 'linkedin.guard_clear';
// A sign-in probe that found nothing new still leaves a row, so the next probe waits its turn.
export const PROBE_ACTION = 'linkedin.guard_probe';
export const STOP_STATES = Object.freeze(['checkpoint', 'captcha', 'restricted']);
export const PAUSE_STATES = Object.freeze(['logged-out']);

// Shown once before any automated LinkedIn use; the user's acknowledgement is a date in their own config.
export const LINKEDIN_RISK_NOTICE = [
  'LinkedIn automation risk notice',
  '',
  'LinkedIn\'s User Agreement does not allow automated access to its site. Reading search results, your inbox or your',
  'accepted invitations with a script, even slowly in your own signed-in Chrome, can lead LinkedIn to show a security',
  'check, limit your account for a while, or in rare cases restrict it.',
  '',
  'What this tool does to keep the risk low: LinkedIn pages are read in your own signed-in Chrome through Claude in',
  'Chrome (or the Codex Chrome plugin), on a schedule only for the reads you turned on, and approved sends go out only in',
  'a session you start. It keeps its own small limits for searches and inbox reads, never solves a captcha, sends',
  'approved messages one at a time, and stops every LinkedIn job the moment LinkedIn shows a checkpoint, captcha or',
  'restriction page, until you clear it yourself.',
  '',
  'LinkedIn\'s help center says it does not allow browser extensions that automate activity on its site, so reading',
  'through Claude in Chrome is still automation and carries the same risk.',
  '',
  'If you would rather not take this risk, do not acknowledge: LinkedIn search and inbox reading stay off, contacts come',
  'from web search instead, and you can still send approved messages by hand.',
].join('\n');

// The digest and setup line for a user who has not acknowledged yet (every automated LinkedIn read needs it).
export const LINKEDIN_ACK_LINE = 'LinkedIn reads (the fresh search, contact search, inbox reading) are off until you acknowledge the LinkedIn risk notice: read it with linkedin-guard.mjs notice, then run linkedin-guard.mjs ack --yes';

// A date (YYYY-MM-DD) in the user's config is the one-time acknowledgement; anything else is no acknowledgement. Only a
// date on or after ACK_SINCE counts: the notice changed that day (reads moved to the user's own Chrome through Claude in
// Chrome), so an earlier acknowledgement of the old wording is asked again once.
export const ACK_SINCE = '2026-12-07';
export const ackGiven = (value) => {
  const date = String(value ?? '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && date >= ACK_SINCE;
};

const RESTRICTED = /your account (?:has been|is) (?:temporarily )?(?:restricted|limited|suspended)|we(?:'ve| have) (?:temporarily )?restricted your account|account (?:restricted|suspended)|restricted your account/i;
const CAPTCHA = /captcha|i'?m not a robot|quick security check|verify (?:that )?you(?:'re| are) (?:a )?human|arkose|funcaptcha/i;
const CHECKPOINT_TEXT = /security verification|let'?s (?:do a quick )?verif\w*|verify your identity|confirm (?:it'?s|it is) you|unusual activity|we noticed some unusual|enter the (?:code|pin) we sent/i;
const LOGGED_OUT_URL = /linkedin\.com\/(?:login|uas\/login|authwall|signup|checkpoint\/rm\/sign-in)/i;
const LOGGED_OUT_TEXT = /sign in to (?:view|see|continue|linkedin)|new to linkedin\?\s*join now|you(?:'re| are) signed out|session (?:has )?expired|welcome back[\s\S]{0,80}sign in|join now[\s\S]{0,40}sign in/i;
const SIGNED_IN = /\b(?:my network|messaging|notifications)\b/i;

// Which page LinkedIn shows: { state, evidence }. state is ok, logged-out, checkpoint, captcha, restricted or unknown.
// The stop states are tested first, so a captcha drawn on a sign-in page still stops everything. unknown changes nothing:
// a page that is neither clearly signed in nor clearly blocked is no reason to pause or resume.
// Stop wording is read only from the page frame: the title and the top of the page text, where LinkedIn's own checkpoint,
// captcha and restriction pages put it. Search results and messages further down are other people's words (a "Security
// Verification Engineer", a message saying "verify your identity"), so they never stop LinkedIn jobs. On a signed-in page
// (LinkedIn's own navigation is present) only the title counts.
export const FRAME_CHARS = 400;
export function classifyLinkedInPage({ url = '', title = '', text = '' } = {}) {
  const body = `${title}\n${text}`;
  const hit = (re, s) => re.exec(s)?.[0] ?? null;
  const top = String(text).slice(0, FRAME_CHARS);
  const frame = SIGNED_IN.test(top) ? String(title) : `${title}\n${top}`;
  const restricted = hit(RESTRICTED, frame);
  if (restricted) return { state: 'restricted', evidence: restricted };
  const captcha = hit(CAPTCHA, frame) ?? (/captcha/i.test(url) ? url : null);
  if (captcha) return { state: 'captcha', evidence: captcha };
  if (/\/checkpoint\/(?!rm\/sign-in)/i.test(url)) return { state: 'checkpoint', evidence: url };
  const checkpoint = hit(CHECKPOINT_TEXT, frame);
  if (checkpoint) return { state: 'checkpoint', evidence: checkpoint };
  if (LOGGED_OUT_URL.test(url)) return { state: 'logged-out', evidence: url };
  const out = hit(LOGGED_OUT_TEXT, body);
  if (out && !SIGNED_IN.test(body)) return { state: 'logged-out', evidence: out };
  const inside = hit(SIGNED_IN, body);
  if (inside) return { state: 'ok', evidence: inside };
  return { state: 'unknown', evidence: '' };
}

// A saved page (HTML) as the { title, text } classifyLinkedInPage reads: scripts, styles and tags removed, entities for
// the common characters decoded, whitespace folded. Good enough for the page markers above, not a general parser.
export function pageFromHtml(html = '') {
  const h = String(html);
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(h)?.[1] ?? '';
  const decode = (s) => s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;|&#x27;/g, "'");
  const text = h.replace(/<(script|style|noscript)[^>]*>[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ');
  return { title: decode(title).replace(/\s+/g, ' ').trim(), text: decode(text).replace(/\s+/g, ' ').trim() };
}

// A live read (the read runner's or the browser queue's page capture, see page-capture.mjs) starts with 'URL: <final address>' and 'TITLE: <title>' lines, so a
// redirect to /checkpoint/ or /authwall is seen; { url, title, text }, with the requested url when the lines are absent.
export function splitFrame(output = '', requested = '') {
  const lines = String(output).split('\n');
  const url = /^URL: (.*)$/.exec(lines[0] ?? '')?.[1]?.trim();
  if (url === undefined) return { url: requested, title: '', text: String(output) };
  const title = /^TITLE: (.*)$/.exec(lines[1] ?? '')?.[1]?.trim() ?? '';
  return { url: url || requested, title, text: lines.slice(title || /^TITLE:/.test(lines[1] ?? '') ? 2 : 1).join('\n') };
}

const stateOf = (row) => /(?:^|[;\s])state=([^;\s]*)/.exec(row?.detail ?? '')?.[1] ?? '';

// The guard mode from action-log rows in written order: { mode: run | paused | stopped, state, since }. A stop state
// holds until a clear row; an ok read never lifts it. A logged-out read pauses until an ok read (or a clear) follows.
export function guardMode(rows = []) {
  let mode = { mode: 'run', state: 'ok', since: null };
  for (const r of rows) {
    if (r.action === CLEAR_ACTION) mode = { mode: 'run', state: 'ok', since: r.ts ?? null };
    if (r.action !== GUARD_ACTION) continue;
    const state = stateOf(r);
    if (STOP_STATES.includes(state)) mode = { mode: 'stopped', state, since: r.ts ?? null };
    else if (mode.mode === 'stopped') continue;
    else if (PAUSE_STATES.includes(state)) mode = { mode: 'paused', state, since: r.ts ?? null };
    else if (state === 'ok') mode = { mode: 'run', state: 'ok', since: r.ts ?? null };
  }
  return mode;
}

// What a fresh read changes: { log, mode, ping }. log is true when the read moves the mode (the caller appends a guard
// row); ping is the one line to send the owner, or null. An ok read while running, or any unknown read, changes nothing.
export function guardTransition(current, verdict) {
  const state = verdict?.state ?? 'unknown';
  const cur = current?.mode ?? 'run';
  if (STOP_STATES.includes(state)) {
    if (cur === 'stopped') return { log: false, mode: 'stopped', ping: null };
    return { log: true, mode: 'stopped', ping: `LinkedIn showed a ${state} page. Every LinkedIn job has stopped and will not retry. Open LinkedIn in your own Chrome, resolve it yourself, then run the guard clear command.` };
  }
  if (cur === 'stopped') return { log: false, mode: 'stopped', ping: null };
  if (PAUSE_STATES.includes(state)) {
    if (cur === 'paused') return { log: false, mode: 'paused', ping: null };
    return { log: true, mode: 'paused', ping: 'LinkedIn is signed out in your Chrome. LinkedIn jobs are paused; sign in there and they resume on their own.' };
  }
  if (state === 'ok' && cur === 'paused') return { log: true, mode: 'run', ping: null };
  return { log: false, mode: cur, ping: null };
}

// The refusal reason for a LinkedIn job under this mode, or null when it may run.
export function guardRefusal(mode) {
  if (mode?.mode === 'stopped') return `LinkedIn guard stopped all LinkedIn jobs after a ${mode.state} page${mode.since ? ` at ${mode.since}` : ''}; the owner clears it by hand`;
  if (mode?.mode === 'paused') return `LinkedIn guard paused LinkedIn jobs: signed out${mode.since ? ` since ${mode.since}` : ''}; they resume after a signed-in read`;
  return null;
}

// While paused, a sign-in probe (one LinkedIn page read) is due every probeMinutes since the last guard or probe row. A stopped
// guard never probes: only the owner's clear lifts it.
export function probeDue(rows = [], nowMs, probeMinutes = 30) {
  const mode = guardMode(rows);
  if (mode.mode !== 'paused') return false;
  const last = Math.max(-Infinity, ...rows.filter((r) => r.action === GUARD_ACTION || r.action === PROBE_ACTION).map((r) => Date.parse(r.ts)).filter(Number.isFinite));
  return !Number.isFinite(last) || nowMs - last >= probeMinutes * 60000;
}
