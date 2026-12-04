// Gmail in the automation Chrome: the one read and send path for both agents, with zero model calls. Sending composes one
// email only after budget.mjs check gmail.send passes for an approved batch item (and apply.followup for the same item
// when the email is an application follow-up); a refusal from either check sends nothing and never opens the browser.
// The recipient, subject and text come from the approved batch item itself, so an approval covers exactly the email the
// student saw. Every sent email and every reply read for a contact is kept in that contact's thread file
// (lib/thread-archive.mjs), and each reply read is logged as linkedin.reply so the hygiene rules see the contact answered.
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { readBatch } from './batch-file.mjs';
import { click, evaluate, navigate, openPage, readAxTree, readText, withBrowser } from './cdp.mjs';
import { resolvePaths } from './paths.mjs';
import { runResult } from './run.mjs';
import { archiveMessage } from './thread-archive.mjs';
import { append as appendLedger, zeroRow } from './usage-ledger.mjs';

export const GMAIL = 'https://mail.google.com/mail/u/0/';
export const searchUrl = (query) => `${GMAIL}#search/${encodeURIComponent(query)}`;
export const composeUrl = ({ to, subject, body }) => `${GMAIL}?view=cm&fs=1&to=${encodeURIComponent(to)}&su=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;

const SIGN_IN = /accounts\.google\.com|sign in to continue to gmail|choose an account/i;
export const SIGN_IN_LINE = 'blocked-on-user: Gmail shows a sign-in page in the automation Chrome; sign in there once';

export class SignInNeeded extends Error {
  constructor() {
    super(SIGN_IN_LINE);
    this.name = 'SignInNeeded';
  }
}

// Throws SignInNeeded on a Google sign-in page, so a signed-out Gmail is reported instead of reading as an empty search.
export async function assertSignedIn(client, sessionId) {
  if (SIGN_IN.test(String((await readText(client, sessionId)) ?? ''))) throw new SignInNeeded();
}

const closeTab = (client, targetId) => Promise.resolve(client.send('Target.closeTarget', { targetId })).catch(() => {});

// Message list rows as text, one per conversation.
export async function listMessages(client, query) {
  const { sessionId, targetId } = await openPage(client, searchUrl(query));
  try {
    return (await readAxTree(client, sessionId)).filter((n) => n.role === 'row' && n.name).map((n) => n.name);
  } finally {
    await closeTab(client, targetId);
  }
}

// The open message's body (Gmail's message body element, or the main region, or the page body) as text, plus every link
// target in it, read as text and never opened, and the message id and sender address when the page shows them.
const READ_SCRIPT = `(() => {
  const el = document.querySelector('div.a3s') || document.querySelector('[role="main"]') || document.body;
  const text = el ? String(el.innerText || el.textContent || '') : '';
  const links = el ? Array.from(el.querySelectorAll('a[href]')).map((a) => a.href || a.getAttribute('href')).filter(Boolean) : [];
  const anchors = el ? Array.from(el.querySelectorAll('a[href]')).map((a) => ({ text: String(a.innerText || a.textContent || '').trim().slice(0, 300), href: a.href || a.getAttribute('href') || '' })).filter((a) => a.href) : [];
  const subjectEl = document.querySelector('h2.hP');
  const subject = subjectEl ? String(subjectEl.innerText || subjectEl.textContent || '').trim() : '';
  const attr = (sel, name) => {
    const n = document.querySelector(sel);
    return n && typeof n.getAttribute === 'function' ? n.getAttribute(name) || '' : '';
  };
  const id = attr('[data-legacy-message-id]', 'data-legacy-message-id') || attr('[data-message-id]', 'data-message-id');
  const from = attr('span.gD[email]', 'email');
  return { text, hrefs: links, anchors, id, from, subject };
})()`;

// One message: its body text, link targets, and its message id and sender ('' when the page shows none).
export async function readMessage(client, url) {
  const { sessionId, targetId } = await openPage(client, url);
  try {
    const res = (await evaluate(client, sessionId, READ_SCRIPT)) ?? {};
    return { text: String(res.text ?? '').trim(), hrefs: [...new Set(res.hrefs ?? [])], anchors: Array.isArray(res.anchors) ? res.anchors : [], id: String(res.id ?? ''), from: String(res.from ?? ''), subject: String(res.subject ?? '') };
  } finally {
    await closeTab(client, targetId);
  }
}

// Thread ids of the conversations a search shows, read from the result rows' data-legacy-thread-id attribute. Gmail
// renders the rows after the page loads, so the script waits up to about 10 s for the first row.
const IDS_SCRIPT = (cap) => `(async () => {
  for (let i = 0; i < 20; i++) {
    const ids = Array.from(document.querySelectorAll('[data-legacy-thread-id]')).map((n) => n.getAttribute('data-legacy-thread-id')).filter(Boolean);
    if (ids.length || /no messages matched/i.test(String(document.body ? document.body.innerText : ''))) return Array.from(new Set(ids)).slice(0, ${Number(cap)});
    await new Promise((r) => setTimeout(r, 500));
  }
  return [];
})()`;

// The newest message of an open conversation: the last message element's id, the last sender address, the last body
// and the last date title, plus the message count. An earlier message (a receipt, the student's own mail) never lends
// its id or sender to the new reply.
export const THREAD_SCRIPT = `(() => {
  const all = (sel) => Array.from(document.querySelectorAll(sel));
  const last = (sel) => all(sel).pop() || null;
  const attr = (n, name) => (n && typeof n.getAttribute === 'function' ? n.getAttribute(name) || '' : '');
  const legacy = all('[data-legacy-message-id]');
  const msgs = legacy.length ? legacy : all('[data-message-id]');
  const lastMsg = msgs.length ? msgs[msgs.length - 1] : null;
  const body = last('div.a3s');
  return {
    id: attr(lastMsg, 'data-legacy-message-id') || attr(lastMsg, 'data-message-id'),
    from: attr(last('span.gD[email]'), 'email'),
    text: body ? String(body.innerText || body.textContent || '') : '',
    date: attr(last('span.g3[title]'), 'title'),
    count: msgs.length,
  };
})()`;

// The newest message of one conversation (THREAD_SCRIPT); the tab is closed either way.
export async function readThread(client, url) {
  const { sessionId, targetId } = await openPage(client, url);
  try {
    return (await evaluate(client, sessionId, THREAD_SCRIPT)) ?? {};
  } finally {
    await closeTab(client, targetId);
  }
}

export const threadUrl = (id) => `${GMAIL}#all/${encodeURIComponent(id)}`;

export async function listThreadIds(client, query, cap) {
  const { sessionId, targetId } = await openPage(client, searchUrl(query));
  try {
    await assertSignedIn(client, sessionId);
    const ids = (await evaluate(client, sessionId, IDS_SCRIPT(cap))) ?? [];
    return ids.map(String).filter((id) => /^[0-9a-f]{16,}$/i.test(id));
  } finally {
    await closeTab(client, targetId);
  }
}

// Alert mail through the automation Chrome with zero model calls: the threads a search shows (at most cap), each read
// once for its body text, link targets and link anchors, read as text and never opened. Appends one zero-token
// gmail-read ledger row. Returns messages in the inbox step's connector shape.
export async function readAlerts({ dataDir, port, query, date, cap = 50, browser = withBrowser }) {
  const messages = await browser(port, async (client) => {
    const out = [];
    for (const id of await listThreadIds(client, query, cap)) {
      const msg = await readMessage(client, threadUrl(id));
      out.push({ id: msg.id || id, from: msg.from, subject: msg.subject, snippet: '', text: msg.text, links: msg.hrefs, anchors: msg.anchors });
    }
    return out;
  });
  await appendLedger(dataDir, zeroRow({ date, step: 'gmail-read', feature: 'M13', rows: messages.length }));
  return messages;
}

function budget(paths, verb, action, { batchId, item, target, company }, runner, extra = []) {
  const args = [join(paths.packRoot, 'scripts', 'budget.mjs'), verb, action, '--batch-id', String(batchId ?? ''), '--item', String(item ?? ''), '--target', String(target ?? ''), ...(company ? ['--company', company] : []), ...extra, '--root', paths.root, '--data-dir', paths.dataDir];
  return runner(process.execPath, args, { cwd: paths.packRoot });
}

const SEND_BUTTON = '[role="button"][data-tooltip^="Send"], div[aria-label^="Send"]';
// Gmail confirmed the send: the "Message sent" notice shows, or the compose window and its Send button are gone.
const SENT_SCRIPT = `(() => {
  const text = document.body ? String(document.body.innerText || '') : '';
  return /message sent/i.test(text) || !document.querySelector(${JSON.stringify(SEND_BUTTON)});
})()`;
const CONFIRM_TRIES = 20;
const CONFIRM_WAIT_MS = 500;

// Clicks Send in a compose tab for the email and waits for Gmail to confirm it; the tab is closed either way.
// Resolves 'sent', 'no-button' (nothing was clicked) or 'unconfirmed' (clicked, but Gmail never showed it sent).
async function composeAndSend(client, email) {
  const { sessionId, targetId } = await openPage(client, 'about:blank');
  try {
    await navigate(client, sessionId, composeUrl(email));
    if (SIGN_IN.test(String((await readText(client, sessionId)) ?? ''))) return 'sign-in';
    if (!(await click(client, sessionId, SEND_BUTTON))) return 'no-button';
    for (let i = 0; i < CONFIRM_TRIES; i++) {
      await new Promise((r) => setTimeout(r, CONFIRM_WAIT_MS));
      if (await evaluate(client, sessionId, SENT_SCRIPT)) return 'sent';
    }
    return 'unconfirmed';
  } finally {
    await closeTab(client, targetId);
  }
}

const same = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();

// The approved batch item the email spends, or a refusal when the item does not match what the caller is sending: the
// item must exist, be an email, name the same target and carry a recipient; a caller's address or text that differs
// from the item is refused, not sent.
// The listed batch item, or null when the batch file is missing, unreadable or has no such item.
function listedItem(paths, email) {
  try {
    return readBatch(paths.dataDir, String(email.batchId ?? ''))?.items?.[Number(email.item) - 1] ?? null;
  } catch {
    return null;
  }
}

function approvedEmail(listed, email, who) {
  const refuse = (reason) => ({ refusal: { code: 3, sent: false, reason: `item ${email.item} of batch ${email.batchId}: ${reason}; nothing was sent` } });
  if (!listed) return refuse('no such batch item');
  if (listed.channel !== 'email') return refuse('the approved item is not an email');
  if (!same(listed.target, who.target)) return refuse(`approved for ${listed.target}, not ${who.target}`);
  if (!listed.to) return refuse('the approved item has no recipient address');
  if (email.to && !same(email.to, listed.to)) return refuse(`approved for ${listed.to}, not ${email.to}`);
  if (email.body && String(email.body).trim() !== String(listed.message ?? '').trim()) return refuse('the text differs from the approved draft');
  return { to: listed.to, subject: listed.subject ?? email.subject ?? '', body: listed.message ?? '' };
}

/**
 * Sends one approved email. email = { batchId, item, target, company, nudge?, followup?, to?, subject?, body? }. The
 * recipient, subject and text are taken from the batch item (data/batches/<batchId>.json); to and body, when given, must
 * match it. The budget checks run first (built from the caller's fields when the batch file cannot be read), then the
 * item binding. target is the contact's name: gmail.send is checked and logged with it (the address goes in --email), so the
 * outreach hygiene rules see the same person on LinkedIn and by email; nudge marks the contact's one follow-up.
 * followup = { target, company } is the application (its apply.submit target and company) when the email is that
 * application's one follow-up: gmail.send then takes the application as its target with --followup and apply.followup is
 * checked with the same item. Before the click a gmail.pending row spends the item under the action-log lock; after
 * Gmail confirms the send, gmail.send (and apply.followup) are logged.
 * Returns { code, sent, reason }: 3 when a check or the item refused, 5 when nothing was clicked or Gmail never confirmed
 * the send, 1 when the email went out but a log failed (stop and log it by hand), 0 when sent and logged.
 */
export async function sendEmail({ paths, port, email, date, runner = runResult, browser = withBrowser }) {
  const app = email.followup ?? null;
  const who = app ? { target: app.target, company: app.company } : { target: email.target, company: email.company };
  const listed = listedItem(paths, email);
  const sendExtra = ['--email', String(listed?.to || email.to || ''), ...(app ? ['--followup'] : email.nudge ? ['--nudge'] : [])];
  const checks = [['gmail.send', sendExtra], ...(app ? [['apply.followup', []]] : [])];
  for (const [action, extra] of checks) {
    const res = budget(paths, 'check', action, { ...email, ...who }, runner, extra);
    if (res.code !== 0) return { code: res.code, sent: false, reason: `${action} refused: ${(res.stdout || res.stderr).trim() || `exit ${res.code}`}` };
  }
  const approved = approvedEmail(listed, email, who);
  if (approved.refusal) return approved.refusal;
  const pending = budget(paths, 'log', 'gmail.pending', { ...email, ...who }, runner, sendExtra);
  if (pending.code !== 0) return { code: pending.code, sent: false, reason: `gmail.pending refused: ${(pending.stdout || pending.stderr).trim() || `exit ${pending.code}`}` };
  const outcome = await browser(port, (client) => composeAndSend(client, approved));
  if (outcome === 'sign-in') return { code: 5, sent: false, reason: `${SIGN_IN_LINE}; nothing was sent` };
  if (outcome === 'no-button') return { code: 5, sent: false, reason: 'the Send button was not found; nothing was sent' };
  if (outcome !== 'sent') return { code: 5, sent: false, reason: 'Send was clicked but Gmail did not confirm it; check the Sent folder before anything else' };
  const failed = [];
  for (const [action, extra] of checks) {
    const res = budget(paths, 'log', action, { ...email, ...who }, runner, extra);
    if (res.code !== 0) failed.push(`${action}: ${(res.stdout || res.stderr).trim() || `exit ${res.code}`}`);
  }
  if (email.target && email.company) archiveMessage(paths.dataDir, { name: email.target, company: email.company, direction: 'sent', channel: 'email', text: `Subject: ${approved.subject}\n\n${approved.body}` });
  await appendLedger(paths.dataDir, zeroRow({ date, step: 'gmail-send', feature: app ? 'G6' : 'M7', rows: 1, source: 'session' }));
  if (failed.length) return { code: 1, sent: true, reason: `sent but not logged: ${failed.join('; ')}` };
  return { code: 0, sent: true, reason: '' };
}

// Whether Gmail in the automation Chrome is signed in: false only when the inbox page is a Google sign-in page. A caller
// that sends several approved emails asks once first, because each send spends its item (gmail.pending) before the click.
export async function gmailSignedIn({ port, browser = withBrowser }) {
  const res = await browser(port, async (client) => {
    const { sessionId, targetId } = await openPage(client, GMAIL);
    try {
      return !SIGN_IN.test(String((await readText(client, sessionId)) ?? ''));
    } finally {
      await closeTab(client, targetId);
    }
  });
  return res !== false;
}

// Lists messages matching query through the automation Chrome and appends a zero-token gmail-read ledger row.
export async function readInbox({ dataDir, port, query, date, browser = withBrowser }) {
  const rows = await browser(port, (client) => listMessages(client, query));
  await appendLedger(dataDir, zeroRow({ date, step: 'gmail-read', feature: 'M13', rows: rows.length }));
  return rows;
}

// A Gmail message or thread id: 16 or more hex characters, or the FMfcg... thread form.
const GMAIL_ID = /^([0-9a-f]{16,}|FMfcg[A-Za-z0-9_-]+)$/i;
// Views whose first segment after the view name is a query or label, not a message: #search/<q>/<id>, #label/<l>/<id>.
const QUERY_VIEWS = ['search', 'label', 'advanced-search', 'category'];

// The message id at the end of a Gmail url fragment (#inbox/<id>, #search/<q>/<id>, #label/<l>/<id>), or ''. A search
// query or label name is never taken as an id.
export function urlMessageId(url) {
  const hash = String(url ?? '').split('#')[1];
  if (!hash) return '';
  const segs = hash.split('?')[0].split('/').filter(Boolean);
  if (segs.length < (QUERY_VIEWS.includes(segs[0]) ? 3 : 2)) return '';
  const last = decodeURIComponent(segs.at(-1));
  return GMAIL_ID.test(last) ? last : '';
}

// The key of one reply, the same however and whenever it is read: the message id the page shows, else the message id at
// the end of the url, else a hash of the normalised reply text plus the sender.
export function replyKey({ url, text, from = '', id = '' }) {
  const msgId = String(id ?? '').trim() || urlMessageId(url);
  if (msgId) return `id-${msgId.replace(/[^A-Za-z0-9_-]/g, '')}`;
  const norm = String(text ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  return `h-${createHash('sha256').update(`${norm}|${String(from ?? '').trim().toLowerCase()}`).digest('hex').slice(0, 16)}`;
}

// Reads one reply from a contact, keeps it in that contact's thread file and logs it as linkedin.reply (the one reply
// event for both channels) once per distinct reply (budget.mjs skips a reply key it already has); returns the message
// with logged: true when the log ran clean.
export async function readReply({ dataDir, paths = resolvePaths({ dataDir }), port, url, contact, date, runner = runResult, browser = withBrowser }) {
  const msg = await browser(port, (client) => readMessage(client, url));
  archiveMessage(dataDir, { name: contact.name, company: contact.company, direction: 'received', channel: 'email', text: msg.text });
  const args = [join(paths.packRoot, 'scripts', 'budget.mjs'), 'log', 'linkedin.reply', '--target', contact.name, '--company', contact.company, '--reply', replyKey({ url, text: msg.text, from: msg.from, id: msg.id }), '--root', paths.root, '--data-dir', dataDir];
  const logged = runner(process.execPath, args, { cwd: paths.packRoot });
  await appendLedger(dataDir, zeroRow({ date, step: 'gmail-read', feature: 'M7', rows: 1 }));
  return { ...msg, logged: logged.code === 0 };
}
