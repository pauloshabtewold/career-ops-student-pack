// Shared module. Source of truth: career-ops-student-pack lib/shared/mail-send.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// Approved emails sent by an agent (Claude or Codex) in the user's own Chrome, through Gmail on the web. There is no
// automated sender: the agent clicks Send, and scripts/mail-send.mjs gates the click around it. These are the pure parts
// both repos share: whether an item may go out as approved, the Gmail links the agent opens, the steps it follows, and
// the checks of the page text it saved before and after its click. Pure: no file, clock, network or browser access.

export const GMAIL = 'https://mail.google.com/mail/u/0/';
// A Google sign-in or account chooser instead of Gmail: sign-ins are the user's, so the agent stops.
export const SIGN_IN = /accounts\.google\.com|sign in to continue to gmail|choose an account|verify it'?s you/i;

const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
const ADDRESS = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

// The approved email of a batch item: { to, subject, body }, all straight from the item the user approved.
export const approvedMail = (item) => ({ to: String(item?.to ?? '').trim(), subject: String(item?.subject ?? '').trim(), body: String(item?.message ?? '').trim() });

// Why this item cannot go out as approved, or null: it must be an email item that names a person, one plain address,
// a subject and its text.
export function mailProblem(item) {
  if (item?.channel !== 'email') return 'the approved item is not an email';
  const m = approvedMail(item);
  if (!String(item.target ?? '').trim()) return 'the approved email names no person';
  if (!ADDRESS.test(m.to)) return 'the approved email has no single plain recipient address';
  if (!m.subject) return 'the approved email has no subject';
  if (!m.body) return 'the approved email has no text';
  return null;
}

// A Gmail compose window with the approved recipient, subject and text already filled in.
export const composeLink = ({ to, subject, body }) => `${GMAIL}?view=cm&fs=1&to=${encodeURIComponent(to)}&su=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
// The Sent folder narrowed to this email, where the agent checks it went out.
export const sentLink = ({ to, subject }) => `${GMAIL}#search/${encodeURIComponent(`in:sent to:${to} subject:"${subject.replace(/"/g, '')}"`)}`;

const onGmail = (url) => String(url ?? '').startsWith(GMAIL) || /^https:\/\/mail\.google\.com\//.test(String(url ?? ''));

// Whether the Gmail page the agent read before its click may take this send: null, or the reason it may not.
export function pageProblem(page) {
  if (!onGmail(page?.url)) return `Chrome shows ${page?.url || 'no address'}, not Gmail (${GMAIL})`;
  if (SIGN_IN.test(String(page?.text ?? ''))) return 'Gmail shows a sign-in page; the user signs in, then run this again';
  return null;
}

// How much of the start of the text must show: Gmail's Sent list shows the subject and the first words of the body.
export const BODY_START_CHARS = 40;

// Whether the page the agent read after its click shows this email went out: the Sent folder (or the sent message)
// shows its subject, the start of its text, and its address or the person's name. A "Message sent" notice names no
// email, the compose window shows the same fields before Send, and the Sent search box holds the address and subject
// even when nothing matched, so none of those count: the compose page and an empty search are refused, and the search
// query is taken out of the text before it is read.
export function mailSent(page, mail, name) {
  const url = String(page?.url ?? '');
  if (!onGmail(url) || /[?&]view=cm\b/.test(url) || SIGN_IN.test(String(page?.text ?? ''))) return false;
  const raw = String(page?.text ?? '');
  if (/no messages matched your search/i.test(raw)) return false;
  const query = norm(`in:sent to:${mail.to} subject:"${String(mail.subject ?? '').replace(/"/g, '')}"`);
  const text = norm(raw).split(query).join(' ');
  const start = norm(mail.body).slice(0, BODY_START_CHARS);
  if (!norm(mail.subject) || !start || !text.includes(norm(mail.subject)) || !text.includes(start)) return false;
  return text.includes(norm(mail.to)) || (norm(name) !== '' && text.includes(norm(name)));
}

// The steps the agent follows after mail-send.mjs pending spent the item.
export function mailSteps({ mail, name, doneCmd }) {
  return [
    `1. Open ${composeLink(mail)} in Chrome. A Google sign-in or "verify it's you" page means stop: click nothing and tell the user to sign in. If the account shown is not the user's job-search Gmail, close the window, send nothing and tell the user.`,
    `2. Check the compose window: To is exactly ${mail.to} (${name}) and nobody else, the subject reads "${mail.subject}", and the text is exactly the approved text below (a signature Gmail adds under it may stay). Anything else different: close the window without sending, skip step 4 and tell the user; the item stays spent.`,
    `3. Click Send once. Never add a recipient, a CC, a BCC or an attachment, and never edit the text.`,
    `4. Open ${sentLink(mail)}, wait until the email shows in the list, read the page and save its text to a file, then run ${doneCmd} --url "<the address Chrome shows>" --page-file <that file>.`,
    'Approved text:',
    mail.body,
  ];
}

const field = (detail, key) => new RegExp(`(?:^|[;\\s])${key}=([^;\\s]*)`).exec(String(detail ?? ''))?.[1];

// The email spent today by a gmail.pending row that no gmail.send confirmed, as { batch, item }, or null. Such a row is
// left by a send the Sent page did not confirm, a compose window that did not match, or a send whose log failed: Gmail may
// be in a broken state (wrong account, compose not filling), so sending stops at that email until done confirms it or the
// day ends, and a broken state never repeats over the rest of the batch. rows are action-log rows ({ action, date,
// detail }); date is today's local date.
export function unconfirmedMail(rows, date) {
  const key = (r) => `${field(r.detail, 'batch')}#${field(r.detail, 'item')}`;
  const sent = new Set((rows ?? []).filter((r) => r.action === 'gmail.send').map(key));
  const open = (rows ?? []).find((r) => r.action === 'gmail.pending' && r.date === date && !sent.has(key(r)));
  return open ? { batch: field(open.detail, 'batch') ?? '', item: Number(field(open.detail, 'item')) } : null;
}
