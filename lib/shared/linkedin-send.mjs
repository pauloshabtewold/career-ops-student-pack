// Shared module. Source of truth: career-ops-student-pack lib/shared/linkedin-send.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// Approved LinkedIn sends made by an agent (Claude or Codex) in the user's own Chrome. There is no automated sender: the
// agent clicks, and scripts/linkedin-send.mjs gates every click around it. These are the pure parts both repos share:
// which send kind a batch item is, whether an item may go out as approved, which profile it goes to, the steps the
// agent follows, and the checks of the page text the agent saved before and after its click. Pure: no file, clock,
// network or browser access.

// The budget.mjs send kind of a LinkedIn batch item: a connection request, the contact's one follow-up, or a message
// (an opener, a reply, a referral ask). null for an item that is not on LinkedIn.
export function sendKind(item) {
  if (item?.channel !== 'linkedin') return null;
  if (item.action === 'connect') return 'linkedin.connect';
  if (item.action === 'follow-up') return 'linkedin.nudge';
  return 'linkedin.message';
}

// The approved text of an item: the message, or a connection request's note ('' for a request with no note).
export const approvedText = (item) => String(item?.message ?? '').trim();

const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
export const sameName = (a, b) => norm(a) !== '' && norm(a) === norm(b);

// Why this item cannot go out as approved, or null. A connection request carries a note only while the user's
// connect_notes switch is on; a message needs its approved text.
export function itemProblem(item, { notesOn = false } = {}) {
  const kind = sendKind(item);
  if (!kind) return 'the approved item is not a LinkedIn item';
  if (!String(item.target ?? '').trim() || !String(item.company ?? '').trim()) return 'the approved item names no person or company';
  if (kind === 'linkedin.connect' && approvedText(item) && !notesOn) return 'the approved connection request has a note, and connection notes are off; it goes with no note only after a new draft';
  if (kind !== 'linkedin.connect' && !approvedText(item)) return 'the approved message has no text';
  return null;
}

// The canonical https://www.linkedin.com/in/<slug>/ address of a profile link, or '' for anything else.
export function profileUrl(url) {
  const m = /^(?:https?:\/\/)?(?:[a-z]{2,3}\.|www\.)?linkedin\.com\/in\/([^/?#\s]+)/i.exec(String(url ?? '').trim());
  if (!m) return '';
  let slug;
  try {
    slug = decodeURIComponent(m[1]);
  } catch {
    return '';
  }
  return /^[\p{L}\p{N}_-]{3,100}$/u.test(slug) ? `https://www.linkedin.com/in/${slug.toLowerCase()}/` : '';
}

// The one profile the item goes to: { url } or { problem }. Candidates are the item's own profile_url and the url of
// every contact row (name and company the same as the item's) the caller passes, as { name, company, url }. Exactly one
// distinct profile must remain: none means it is sent by hand, two means the approval does not say which person.
export function profileFor(item, contacts = []) {
  const urls = new Set();
  if (item?.profile_url) urls.add(profileUrl(item.profile_url));
  for (const c of contacts) if (sameName(c.name, item?.target) && sameName(c.company, item?.company)) urls.add(profileUrl(c.url));
  urls.delete('');
  if (urls.size === 1) return { url: [...urls][0] };
  if (!urls.size) return { problem: `no LinkedIn profile link is saved for ${item?.target} at ${item?.company}; add it with contact-search.mjs add --profile-url, or send this one by hand` };
  return { problem: `${urls.size} different LinkedIn profiles are saved for ${item?.target} at ${item?.company} (${[...urls].join(', ')}); keep one, then send` };
}

// How far into the page text the person's name must appear (LinkedIn's navigation comes first, then the profile card),
// and how much text after the name is the card itself: its controls sit there, while the same words further down
// belong to other people ("People also viewed" lists Connect and Message buttons of its own).
export const NAME_CHARS = 3000;
export const CARD_CHARS = 800;
// The profile card's controls as page text shows them: Pending (an invitation already out), Connect, Message. "Invitation
// sent" counts only with the person's name after it (sentConfirmed), since the toast can be about someone else.
const PENDING = /\bpending\b/i;
const CONNECT = /\bconnect\b/i;
const MESSAGE = /\bmessage\b/i;
// The card's buttons sit on lines of their own, made only of control words and degree badges ("Connect Message",
// "· 1st Message More"); the headline is a line of prose. For a message, Connect is read on those control lines only, so
// a 1st-degree contact whose headline says "Let's connect" or whose employer is "Verizon Connect" is not refused as a
// 2nd-degree card (OU-7). That never lets a message reach a stranger: it still needs the 1st badge and no 2nd or 3rd
// badge on the card. Pending is read on those control lines for both kinds, so a headline such as "Patent pending sensor
// work" or "security clearance pending" refuses neither (OU-4). A connection request keeps reading Connect on the whole
// card.
const CONTROL_WORD = /^(?:[·•+]|1st|2nd|3rd\+?|connect|message|more|pending|follow|following)$/i;
const controlLines = (card) => card.split('\n').filter((l) => {
  const words = l.trim().split(/\s+/).filter(Boolean);
  return words.length > 0 && words.every((w) => CONTROL_WORD.test(w));
}).join('\n');
// InMail wording on the card's own message control. LinkedIn's navigation shows "Try Premium" to every free account, so
// generic upsell text is not read and the test runs on the card only (OU-3).
const INMAIL = /\binmail\b|(?:send (?:a )?)?message with premium|upgrade to send/i;
// A 1st-degree connection's card says so next to the name ("· 1st", or "1st degree connection"). A 3rd-degree Open
// Profile card also has Message (a free InMail) and may show no InMail word, so a message needs this badge on the card,
// not only Message. A bare "1st" is not enough: a headline can say "1st-gen CS student" or "1st place HackMIT". A 2nd or
// 3rd badge on the card refuses even when a 1st appears elsewhere on it.
const FIRST_DEGREE = /[·•]\s*1st\b(?!-)|\b1st degree connection\b/i;
const OTHER_DEGREE = /[·•]\s*(?:2nd|3rd)\b|\b(?:2nd|3rd\+?) degree connection\b/i;

// A line that starts the next section of a profile page: the card ends there, so a sidebar's buttons that fall inside
// CARD_CHARS still never count as the person's own.
const SECTION = /^\s*(?:about|activity|experience|education|featured|highlights|skills|licenses|projects|recommendations|interests|people also viewed|people you may know|more profiles for you|explore premium profiles)\b/im;

// The profile card: the page text from the person's name (within the first NAME_CHARS) up to the first section heading,
// at most CARD_CHARS, or null when the name is not there.
export function profileCard(page, name) {
  const text = String(page?.text ?? '');
  const who = String(name ?? '').trim().toLowerCase();
  const at = text.slice(0, NAME_CHARS).toLowerCase().indexOf(who);
  if (!who || at < 0) return null;
  const card = text.slice(at, at + CARD_CHARS);
  const body = card.slice(who.length);
  const end = body.search(SECTION);
  return end < 0 ? card : card.slice(0, who.length + end);
}

// Whether the profile page the agent read before its click may take this send: null, or the reason it may not. The
// person's name must be near the top (the profile is theirs), a connection request needs Connect on the card and no
// Pending invitation, and a message needs Message and the 1st-degree marker on the card and no InMail or Premium message
// control on it (only a 1st-degree contact gets a message from this path).
export function profileProblem(kind, page, name) {
  const card = profileCard(page, name);
  if (card === null) return `the page does not show ${name} near the top; open their own profile and read it again`;
  if (kind === 'linkedin.connect') {
    if (PENDING.test(controlLines(card))) return 'an invitation to this person is already pending; nothing to send';
    if (!CONNECT.test(card)) return 'the profile card shows no Connect control (already connected, or Connect is under More: open More and read the page again)';
    return null;
  }
  if (INMAIL.test(card)) return 'the profile card offers InMail or a Premium message, so this person is not a 1st-degree connection; send nothing';
  if (CONNECT.test(controlLines(card)) || PENDING.test(controlLines(card))) return 'the profile card shows Connect or Pending, so this person is not a 1st-degree connection yet; send nothing';
  if (!MESSAGE.test(card)) return 'the profile card shows no Message control; send nothing';
  if (OTHER_DEGREE.test(card)) return 'the profile card shows a 2nd or 3rd degree badge, so this person is not a 1st-degree connection; send nothing';
  if (!FIRST_DEGREE.test(card)) return 'the profile card does not mark this person as a 1st-degree connection ("1st" by the name); send nothing';
  return null;
}

// Whether the address Chrome shows is the saved profile. The same canonical address is; so is a redirect from a saved
// member-id link (/in/ACoAA..., the form a search result can list) to the person's own address, when the page shows that
// person's card near the top: LinkedIn lands a member-id link on the vanity address, so the two never read the same (OU-2).
// A saved vanity address that differs from the page's is never taken: a renamed profile and another person look alike.
const MEMBER_ID = /^https:\/\/www\.linkedin\.com\/in\/acoa[\w-]+\/$/;
export function sameProfile(saved, page, name) {
  const shown = profileUrl(page?.url);
  if (!shown || !saved) return false;
  if (shown === saved) return true;
  return MEMBER_ID.test(saved) && !MEMBER_ID.test(shown) && profileCard(page, name) !== null;
}

// Whether a connection request the profile page refused is closed for good: the card shows no Connect control and marks
// the person as a 1st-degree connection (no 2nd or 3rd badge), so the two are already connected and there is nothing left
// to send. Any other refusal may clear (Connect under More, an invitation still out, the wrong page), so the item is only
// skipped for the day (AI-2).
export function alreadyConnected(kind, page, name) {
  const card = profileCard(page, name);
  return kind === 'linkedin.connect' && card !== null && !CONNECT.test(card) && FIRST_DEGREE.test(card) && !OTHER_DEGREE.test(card);
}

// Whether the page the agent read after its click shows the send went out: a connection request shows Pending or
// "Invitation sent" on the card, a message shows its approved text on the page. Page text cannot tell a sent message
// from the same words still in the message box, so the steps have the agent read the page only after Send.
export function sentConfirmed(kind, page, name, text) {
  const who = norm(name);
  if (kind === 'linkedin.connect') {
    const card = profileCard(page, name);
    // LinkedIn's toast names the person ("Invitation sent to Contact Alpha"); a bare "Invitation sent" elsewhere could be
    // about someone else in a sidebar.
    // Pending on a control line, as profileProblem reads it: "Patent pending" in the headline confirms nothing.
    return PENDING.test(controlLines(card ?? '')) || (who !== '' && norm(page?.text).includes(`invitation sent to ${who}`));
  }
  return who !== '' && norm(text) !== '' && norm(page?.text).includes(who) && norm(page?.text).includes(norm(text));
}

// The steps the agent follows in the user's Chrome for one item, after linkedin-send.mjs pending passed. stopCmd is the
// guard stop command in this repo's layout, doneCmd the done command with this item's ids.
export function sendSteps({ kind, url, name, text, stopCmd, doneCmd }) {
  const steps = [`Stay on ${url} (${name}'s profile). Before every click, read the page: a CAPTCHA, a security check, a "verify it's you" page or a restricted-account notice means stop at once, run ${stopCmd} --state captcha|checkpoint|restricted, and click nothing more on LinkedIn.`];
  if (kind === 'linkedin.connect') {
    steps.push('Click Connect on the profile card (under More when it is not shown).');
    steps.push(text ? `Click "Add a note", type exactly this note, then Send:\n${text}` : 'In the dialog click "Send without a note". Never add a note.');
    steps.push('If LinkedIn asks for their email address or how you know them, close the dialog and send nothing.');
  } else {
    steps.push('Click Message on the profile card. If it opens InMail, a Premium offer or a message request, close it and send nothing.');
    steps.push(`Type exactly this text in the message box, check it reads the same, then click Send:\n${text}`);
  }
  steps.push(`Read the page again and save its text to a file, then run ${doneCmd} --page-file <that file>.`);
  return steps.map((s, i) => `${i + 1}. ${s}`);
}
