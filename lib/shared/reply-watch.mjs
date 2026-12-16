// Shared module. Source of truth: career-ops-student-pack lib/shared/reply-watch.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// The reply watch: the hourly scheduled job reads the inbox (Gmail, then LinkedIn messages) by code with no model call.
// Only a message not seen before from an outreach contact (or a LinkedIn message-notification email standing in for one)
// gets one model call for its draft answer, then one ping to the user. It only drafts: answers go into a batch for the
// user's approval and nothing is sent from here. The ping goes to the user only: an email whose recipient must equal the user's
// own address, or a phone push that carries counts and no names. Events in a reply (a stop request, a closed posting, a
// rejection, an interview, a referral made, a call request, a bounce) decide what outreach does next; any change to
// tactics the logs suggest is only proposed. Pure: callers read the inbox and write the files.

// One key per message: the provider id when there is one, else sender, subject and a body prefix.
export function messageKey(m) {
  if (m?.id) return `id:${m.id}`;
  return `h:${String(m?.from ?? '').toLowerCase()}|${String(m?.subject ?? '').trim().toLowerCase()}|${String(m?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 120).toLowerCase()}`;
}

// Messages whose key is not in seen (a Set of keys), oldest first, each once.
export function newMessages(messages = [], seen = new Set()) {
  const out = [];
  const keys = new Set(seen);
  for (const m of [...messages].sort((a, b) => Date.parse(a.ts ?? 0) - Date.parse(b.ts ?? 0))) {
    const k = messageKey(m);
    if (keys.has(k)) continue;
    keys.add(k);
    out.push({ ...m, key: k });
  }
  return out;
}

// LinkedIn's message-notification email ("<Name> sent you a message" / "New message from <Name>"): { name, preview },
// or null for any other email. This is the backup when the LinkedIn inbox cannot be read in Chrome.
export function linkedinNotification({ from = '', subject = '', text = '' } = {}) {
  // The sender is LinkedIn by display name or domain; a spoof costs at most one draft the student still reviews.
  if (!/linkedin/i.test(from)) return null;
  const m = /^(?:new message from\s+)?(.+?)(?:\s+(?:sent you a (?:new )?message|just messaged you))?\s*$/i.exec(String(subject).trim());
  const named = /sent you a (?:new )?message|just messaged you|^new message from/i.test(subject);
  if (!named || !m) return null;
  const name = m[1].replace(/^new message from\s+/i, '').trim();
  return name ? { name, preview: ownText(text).replace(/\s+/g, ' ').trim().slice(0, 280) } : null;
}

// LinkedIn's invitation-accepted email ("<Name> accepted your invitation", "<Name> has accepted your invitation to
// connect"): { name }, or null for any other email. The inbox pass hands it to the poll, which records the accept the way
// the accepted-invitations page read does, so an accept advances to the opener without the Chrome read.
// The sender address must be on linkedin.com: a display name alone ("LinkedIn" <x@example.com>) records no accept.
export const LINKEDIN_SENDER = /@(?:[\w-]+\.)*linkedin\.com>?\s*$/i;
export function linkedinAccepted({ from = '', subject = '' } = {}) {
  if (!LINKEDIN_SENDER.test(String(from).trim())) return null;
  const m = /^(.+?)\s+(?:has\s+)?accepted your invitation\b/i.exec(String(subject).trim());
  const name = m?.[1].trim() ?? '';
  return name && PERSON.test(name) ? { name } : null;
}

// The words the person wrote in this message: quoted history ("> " lines, "On ... wrote:", a forwarded or original
// message block) and mail footers (unsubscribe and help links, "You are receiving", a signature dash line, copyright and
// company address lines) are cut, so a stop or an ask is read only from what they said now.
const HISTORY = /^(?:on\s.{0,200}\bwrote:\s*$|-{2,}\s*(?:original|forwarded) message|from:\s.+@|begin forwarded message|_{5,}\s*$)/i;
const FOOTER = /^(?:--\s*$|you(?:'re| are)? receiv|this (?:e-?mail|message) was (?:sent|intended)|to stop receiving|unsubscribe\b.{0,40}$|.*\bunsubscribe\s*[·|•]|.*[·|•]\s*unsubscribe\b|(?:help|privacy|terms)\s*[·|•]|©|\(c\)\s*\d{4}|linkedin corporation|sent from my\s|view (?:the )?(?:message|conversation) on linkedin|reply on linkedin)/i;
export function ownText(text) {
  const out = [];
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (HISTORY.test(line) || FOOTER.test(line)) break;
    if (line.startsWith('>')) continue;
    out.push(raw);
  }
  return out.join('\n').trim();
}

// Stop requests are honored on every channel: no message after one. The one stop rule for outreach; it reads the
// person's own words (ownText), so a footer's unsubscribe link or a quoted earlier message never counts. A bare
// "unsubscribe" is a footer word, not a request; "unsubscribe me" is a request.
const STOP = /\b(?:unsubscribe me|stop (?:messaging|contacting|emailing|reaching out|sending me)|(?:don'?t|do not) (?:contact|message|email|reach out to) me|remove me|take me off|no more (?:emails|messages)|not interested(?=[,.!]|\s*$|\s+(?:thanks|thank you|at this time|in (?:this|connecting|being contacted|hearing))))/i;
export const isStopRequest = (text) => STOP.test(ownText(text));

const BOUNCE_FROM = /mailer-daemon|postmaster|mail delivery (?:subsystem|system)/i;
const BOUNCE_SUBJECT = /delivery status notification|undeliverable|undelivered mail|delivery (?:has )?failed|returned mail|address not found/i;
// Up to three describing words may sit before the person ("other qualified candidates", "another intern candidate", "a
// different, more experienced candidate"), and a student, intern, profile or hire is a person too (QR3-5).
const PERSON_NOUN = String.raw`(?:(?:[\w-]+,?\s+){0,3}?(?:candidates?|applicants?|persons?|people|finalists?|individuals?|students?|interns?|profiles?|hires?|direction)\b)`;
const OTHER_PERSON = String.raw`(?:another(?:\s+${PERSON_NOUN}|(?=\s*(?:[.,;!?]|$)))|others\b|other\s+${PERSON_NOUN}|a different,?\s+${PERSON_NOUN}|someone)`;
const RULES = [
  // Not when the closure itself is asked: "The intern role has been filled? I thought it was open" asks about the posting
  // and closes nothing (FX-3). A closure followed by a question in the same sentence still closes it ("The position has
  // been filled, but would you like to hear about other roles?"), so only the phrase itself is read (QR1B-4).
  ['posting-closed', /\b(?:position|role|req(?:uisition)?|job|posting) (?:has been|was|is now|is) (?:filled|closed|no longer (?:open|available))|no longer (?:hiring|accepting applications) for|(?:has|have) been filled\b/i, { notAsked: true }],
  // "Unfortunately, we" counts only with a decision after it: "Unfortunately, we're slammed this week" is no rejection (OU-3).
  // The decisions are the usual rejection wordings: decided or chosen to, will not (be able to) move, offer or proceed,
  // moving or going forward with other candidates, selected or hired someone else, filled the position (QR1B-1). "Another"
  // and "a different" count only for a person or a direction: "proceeding with a different interview format", "moving
  // forward with a different schedule" and "went with another vendor" are scheduling news (QR2-7).
  ['rejection', new RegExp(String.raw`\b(?:not (?:be )?moving forward|decided to (?:move forward|proceed) with other|will not be (?:moving|proceeding)|unfortunately,? we(?:'ve|'re|'ll| have| are| will)? (?:(?:have |'ve )?(?:decided|chosen to|chose to)|(?:won'?t|will not|cannot|can'?t|are unable to|'re unable to|are not able to|'re not able to)(?: be able to| be)? (?:mov|proceed|offer|extend|advanc)\w*|(?:be )?(?:moving|going|proceeding|went|gone|moved) (?:forward |ahead |on )?with ${OTHER_PERSON}|(?:have |'ve )?(?:selected|chosen|chose|hired|filled) (?:${OTHER_PERSON}|the (?:position|role)))|regret to inform|not selected)\b`, 'i')],
  ['interview', /\b(?:schedule (?:an? |the )?(?:interview|call|phone screen|chat)|interview (?:invitation|invite|request)|invite you to (?:an? )?interview|next (?:step|round) (?:is|would be) an? interview|availability for (?:an? )?(?:interview|phone screen))\b/i],
  // A first-person referral counts in a sentence that ends in a question ("I just referred you, can you let me know if you
  // get the email?"); only a question or condition about the referral itself ("Should I put in a referral for you?",
  // "Is your referral in?", "let me know once your referral is in") is no referral (OU-3, QR1B-2), and neither is one
  // offered on a condition ("Before I put in a referral for you, can you send me your resume?", QR2-6). After "before",
  // a past referral is made ("Before I referred you, I checked the req", "right before I submitted a referral for you
  // this morning") unless the sentence wants something first ("before I submitted a referral for you I'd want to see
  // your resume", QR3-12).
  ['referral-made', /\b(?:(?<!\b(?:should|shall|can|could|may|might|would|will|do|did|if|once|when|after|before|until|till|unless|whether)\s+)i(?:'ve| have)? (?:just )?(?:referred|submitted a referral for|put in a referral for) you|(?<=\bbefore\s+)i (?:referred|submitted a referral for) you(?![^.?!]{0,60}\b(?:i['\u2019]d|i would|i want|want to|could you|can you)\b)|you should (?:get|receive) an email from (?:our )?(?:system|workday|greenhouse))\b/i],
  ['referral-made', /\b(?<!\b(?:if|whether|once|when|after|before|until|till|unless)\s+(?:your|the|my|a)\s+)referral (?:is )?(?:in|submitted|sent)\b/i, { statementsOnly: true }],
  ['call', /\b(?:hop on a (?:quick )?call|happy to (?:chat|talk|jump on a call)|grab (?:a )?(?:coffee|time)|(?:15|20|30)[- ]min(?:ute)? (?:call|chat)|set up a (?:call|chat|time)|send (?:me )?(?:some )?times)\b/i],
  ['thanks', /^\s*(?:thanks|thank you|thx|appreciate it)[.!\s]*(?:\n|$)/i],
];

// A referral is made only when the contact says so: a question ("Is your referral in?") or a condition ("let me know
// once your referral is in", in the rule itself) is not a referral, and taking it for one writes a referred mark for good
// (OU-3). The text with its questions left out, for the bare "referral is in" rule and the posting-closed rule.
const statements = (text) => String(text ?? '').split(/(?<=[.!?\n])/).filter((s) => !/\?\s*$/.test(s)).join(' ');
// True when re matches text somewhere it is not asked: the match is not followed by "?" and its clause (back to the last
// sentence mark or comma, at most 200 characters) does not open with an interrogative ("Is the role closed?"). A modal
// that opens the clause, or whether or if at most two words before the match, asks too ("Could you check whether the
// role is closed", "Can you confirm the position was filled"), and so does a match whose own clause runs on to a "?"
// with no comma or conjunction between ("the role was closed I think?"). A clause break before the "?" keeps the closure
// stated ("The position has been filled, but would you like ...?") (QR2-6).
const ASKED_OPEN = /^\s*(?:has|have|is|was|were|are|did|does|do|could|can|would|will|should|may)\b|\b(?:whether|if)\s+(?:\S+\s+){0,2}$/i;
const CLAUSE_BREAK = /[,;:]|\b(?:but|so|and|though|although)\b/i;
function statedMatch(re, text) {
  const s = String(text ?? '');
  for (const m of s.matchAll(new RegExp(re.source, `${re.flags.replace('g', '')}g`))) {
    const tail = /^[^.!?\n]*[.!?\n]?/.exec(s.slice(m.index + m[0].length, m.index + m[0].length + 200))[0];
    if (tail.endsWith('?') && !CLAUSE_BREAK.test(tail)) continue;
    const clause = s.slice(Math.max(0, m.index - 200), m.index).split(/[.!?;,\n]/).pop();
    if (ASKED_OPEN.test(clause)) continue;
    return true;
  }
  return false;
}

// The event in a reply: bounce, stop, posting-closed, rejection, interview, referral-made, call, question, thanks or
// other. The first rule that matches wins, in the order above (a stop beats everything else in the same message).
export function replyEvent({ from = '', subject = '', text = '' } = {}) {
  if (BOUNCE_FROM.test(from) || BOUNCE_SUBJECT.test(subject)) return 'bounce';
  // A LinkedIn notification email carries the message in its preview; its subject only names the sender.
  const note = linkedinNotification({ from, subject, text });
  const own = note ? note.preview : ownText(text);
  if (isStopRequest(own)) return 'stop';
  const body = note ? own : `${subject}\n${own}`;
  for (const [event, re, opts] of RULES) if (opts?.notAsked ? statedMatch(re, body) : re.test(opts?.statementsOnly ? statements(body) : body)) return event;
  return /\?/.test(own) ? 'question' : 'other';
}

// The address a bounce report says failed, read from its text, or ''.
export function bouncedAddress(text) {
  return /(?:to|address|recipient)[^\n@]{0,40}?([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})/i.exec(String(text ?? ''))?.[1]?.toLowerCase() ?? /([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})/i.exec(String(text ?? ''))?.[1]?.toLowerCase() ?? '';
}

// What outreach does after an event, as plain steps the caller carries out. draft names the reply draft kind (null for
// no draft); stop ends outreach to the person; the rest are flags for the caller's records.
export function reactionTo(event) {
  switch (event) {
    case 'stop':
      return { draft: null, stop: true, note: 'stop request: no more messages to this person on any channel' };
    case 'bounce':
      return { draft: null, stop: true, note: 'bounce: address and its pattern are not used again' };
    case 'posting-closed':
      return { draft: 'thanks', stop: false, closePosting: true, note: 'posting closed: no referral ask for it; thank them and keep in touch' };
    case 'rejection':
      return { draft: 'thanks', stop: false, keepWarm: true, note: 'rejection: thank them, ask for feedback once, keep the recruiter warm' };
    case 'interview':
      return { draft: 'invite-reply', stop: false, creditInterview: true, updateReferrer: true, note: 'interview: answer at once, credit the source, update the referrer' };
    case 'referral-made':
      return { draft: 'thanks', stop: false, thankWithinDay: true, note: 'referral made: thank them within a day and keep them updated' };
    case 'call':
      return { draft: 'reply', stop: false, proposeTimes: true, prepBrief: true, note: 'call: propose times and write a short prep brief' };
    case 'thanks':
      return { draft: null, stop: false, note: 'thanks only: no reply needed' };
    default:
      return { draft: 'reply', stop: false, note: 'answer what they wrote' };
  }
}

/**
 * pingFor({ channel, ownAddress, to, count, kind }) -> { channel, to, subject, body } or throws.
 * email-self: the recipient must be the user's own address (case-insensitive); anything else throws, so a ping can never
 * reach a contact. push: the body carries only the count; no names, companies or text from the reply. kind 'due' is the
 * morning count of items due today ('N career-ops items are due today.'); any other kind is the reply ping.
 */
export function pingFor({ channel, ownAddress = '', to = ownAddress, count = 1, kind = 'reply' }) {
  const n = Math.max(0, Math.floor(count));
  const body = kind === 'due'
    ? `${n} career-ops item${n === 1 ? ' is' : 's are'} due today.`
    : `${n} new outreach repl${n === 1 ? 'y has a' : 'ies have'} draft${n === 1 ? '' : 's'} waiting for your OK.`;
  if (channel === 'email-self') {
    const own = String(ownAddress ?? '').trim().toLowerCase();
    if (!own || String(to ?? '').trim().toLowerCase() !== own) throw new Error('an email ping goes only to your own address');
    return { channel, to: own, subject: kind === 'due' ? 'career-ops: items due today' : 'Outreach: new reply draft', body };
  }
  if (channel === 'push') return { channel, to: '', subject: 'career-ops', body };
  throw new Error(`unknown ping channel ${channel}`);
}

// Where an interview came from, for the credit log: referral, outreach-email, outreach-linkedin or cold. rows are the
// action-log rows for that company; a referral wins, then the latest outreach channel before the interview.
export function interviewSource(rows = [], { referred = false } = {}) {
  if (referred) return 'referral';
  const sends = rows.filter((r) => ['linkedin.message', 'linkedin.connect', 'linkedin.nudge', 'gmail.send'].includes(r.action) && !/(?:^|;)followup=1/.test(r.detail ?? ''));
  if (!sends.length) return 'cold';
  return sends.at(-1).action === 'gmail.send' ? 'outreach-email' : 'outreach-linkedin';
}

// A short call prep brief, built by code from records only: who, where they work, the role, what they said, and the
// questions to ask. No model call and no new facts.
export function prepBrief({ contact = {}, company = '', title = '', jobId = '', lastReply = '', questions = [] }) {
  return [
    `# Call prep: ${contact.name ?? 'contact'} (${company})`,
    '',
    `- Who: ${contact.name ?? ''}${contact.headline ? `, ${contact.headline}` : ''}`,
    title ? `- Role: ${title}${jobId ? ` (job ID ${jobId})` : ''}` : '',
    lastReply ? `- They wrote: "${String(lastReply).replace(/\s+/g, ' ').trim().slice(0, 300)}"` : '',
    '- Goal: learn how the team works and what they look for; ask for a referral only if the talk goes well and a role is open.',
    '- Questions to ask:',
    ...(questions.length ? questions : ['What does a good first year on your team look like?', 'What do strong new hires do differently?', 'Is there anything you would want to see from me before referring someone?']).map((q) => `  - ${q}`),
  ].filter(Boolean).join('\n');
}

// A handoff kit that makes referring easy: the job link and id, and a short blurb the referrer can paste, built from
// lines the caller takes from the user's own files.
export function handoffKit({ student = '', title = '', company = '', jobId = '', url = '', blurbLines = [] }) {
  return [
    `Referral kit for ${student}`,
    `Role: ${title} at ${company}${jobId ? `, job ID ${jobId}` : ''}`,
    url ? `Posting: ${url}` : '',
    '',
    'Short blurb you can paste:',
    ...blurbLines.slice(0, 3).map((l) => `- ${String(l).trim()}`),
  ].filter((l) => l !== null && l !== undefined).join('\n').replace(/\n{3,}/g, '\n\n');
}

// Page text of saved HTML with block elements on their own lines, the way the browser's innerText reads a page, so a
// saved LinkedIn page and a live read parse the same.
export function htmlLines(html = '') {
  const decode = (s) => s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;|&#x27;/g, "'");
  const text = String(html)
    .replace(/<(script|style|noscript|head)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?(?:p|div|li|ul|ol|h[1-6]|section|article|header|footer|main|nav|span class="line"|time)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  return decode(text).split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
}

const PERSON = /^[\p{Lu}][\p{L}'.-]*(?: [\p{Lu}][\p{L}'.-]*){1,3}$/u;
const WHEN = /^(?:\d{1,2}:\d{2}\s?[AP]M|Today|Yesterday|(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)(?:day|sday|nesday|rsday|urday)?|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* \d{1,2}(?:, \d{4})?)$/;

/**
 * parseLinkedInInbox(text) -> [{ name, when, from: 'them' | 'me', preview }]
 * Conversations on the LinkedIn messaging page: a person's name, the time of the last message, then its preview, which
 * starts "You:" when the user wrote last and with the other person's first name (or nothing) when they did.
 */
export function parseLinkedInInbox(text = '') {
  const lines = String(text).split('\n').map((l) => l.trim()).filter(Boolean);
  const out = [];
  for (let i = 1; i < lines.length - 1; i++) {
    if (!WHEN.test(lines[i]) || !PERSON.test(lines[i - 1])) continue;
    const name = lines[i - 1];
    const snippet = lines[i + 1];
    const mine = /^You:\s*/i.exec(snippet);
    const theirs = new RegExp(`^${name.split(' ')[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:\\s*`).exec(snippet);
    out.push({ name, when: lines[i], from: mine ? 'me' : 'them', preview: snippet.slice((mine ?? theirs)?.[0].length ?? 0).trim().slice(0, 500) });
  }
  return out;
}

/**
 * parseAcceptedConnections(text) -> [{ name, headline, connected }]
 * People on the LinkedIn connections page: a name, a headline, then "Connected on <date>" or "Connected <n> <unit> ago".
 */
export function parseAcceptedConnections(text = '') {
  const lines = String(text).split('\n').map((l) => l.trim()).filter(Boolean);
  const out = [];
  for (let i = 2; i < lines.length; i++) {
    const m = /^Connected (?:on (.+)|(\d+ \w+ ago))$/.exec(lines[i]);
    if (!m || !PERSON.test(lines[i - 2])) continue;
    out.push({ name: lines[i - 2], headline: lines[i - 1], connected: (m[1] ?? m[2]).trim() });
  }
  return out;
}

// Inbox threads whose last message is from the other person, as messages the reply watch reads (channel linkedin, the
// sender's name in from). The key is sender plus preview, so the same last message is never drafted for twice.
export function inboxMessages(threads = [], ts = '') {
  return threads.filter((t) => t.from === 'them' && t.preview).map((t) => ({ ts, from: t.name, subject: '', text: t.preview, channel: 'linkedin' }));
}
