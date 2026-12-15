// Shared module. Source of truth: career-ops-student-pack lib/shared/page-capture.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// The in-page scripts a Claude in Chrome read runs with javascript_tool, and the parsers for what they return. The
// scripts are fixed strings so the read runner's stream audit can pin javascript_tool to exactly these and nothing
// else. What comes back was relayed by an agent from a web page, so every parser treats it as untrusted data: shape
// checked, capped again and filtered, never followed as instructions. Pure: no file, clock or network access.

// Caps for one page capture: enough for a LinkedIn search page or a long posting, small enough to keep one read's
// token cost bounded.
export const TEXT_CAP = 60000;
export const LINK_CAP = 400;
export const LINK_TEXT_CAP = 200;

// Message and thread ids reach file names and the digest, so only a plain token is kept (the inbox pass's rule).
export const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

// The one page read: where the page is, title, the visible text with each line's whitespace collapsed, and the https
// links. javascript_tool output that holds a URL can be blocked, so the script returns no URL: the page as host, path
// and an https flag, each link as host and path (both paths with their query); parseCapture rebuilds the addresses.
export const CAPTURE_SCRIPT = `(() => {
  const clip = (s, n) => String(s || '').slice(0, n);
  const fold = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
  const body = document.body ? document.body.innerText : '';
  const text = String(body).split('\\n').map(fold).join('\\n').slice(0, ${TEXT_CAP});
  const links = [];
  for (const a of document.querySelectorAll('a[href]')) {
    if (links.length >= ${LINK_CAP}) break;
    if (a.protocol === 'https:') links.push({ text: clip(fold(a.innerText || a.getAttribute('aria-label')), ${LINK_TEXT_CAP}), host: a.host, path: a.pathname + a.search });
  }
  return JSON.stringify({ host: location.host, path: location.pathname + location.search, secure: location.protocol === 'https:', title: fold(document.title), text, links });
})()`;

// The LinkedIn job-search read: the results list renders its cards lazily as it scrolls, so this script scrolls the
// list (its nearest scrollable ancestor, else the page) one screen at a time, at most JOBS_SCROLL_MAX times and only
// while each scroll brings new /jobs/view/ cards, waiting JOBS_SCROLL_WAIT_MS after each; then it captures the page the
// way CAPTURE_SCRIPT does, plus cards (the distinct job ids linked) and scrolls. Scrolling reads; it clicks nothing. The
// script returns a Promise, which javascript_tool awaits (page-read-form.mjs's picker plans do the same).
export const JOBS_SCROLL_MAX = 4;
export const JOBS_SCROLL_WAIT_MS = 800;
export const LINKEDIN_JOBS_CAPTURE_SCRIPT = `(async () => {
  const clip = (s, n) => String(s || '').slice(0, n);
  const fold = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
  const cards = () => {
    const ids = new Set();
    for (const a of document.querySelectorAll('a[href*="/jobs/view/"]')) {
      const m = /\\/jobs\\/view\\/(\\d+)/.exec(a.pathname);
      if (m) ids.add(m[1]);
    }
    return ids.size;
  };
  const scrollable = (el) => el.scrollHeight > el.clientHeight + 10 && /(auto|scroll)/.test(getComputedStyle(el).overflowY);
  let list = document.querySelector('a[href*="/jobs/view/"]');
  while (list && list !== document.body && !scrollable(list)) list = list.parentElement;
  const scroller = list && list !== document.body ? list : (document.scrollingElement || document.documentElement);
  let seen = cards();
  let scrolls = 0;
  for (let i = 0; i < ${JOBS_SCROLL_MAX}; i++) {
    scroller.scrollTop += Math.max(scroller.clientHeight, 400);
    scrolls += 1;
    await new Promise((r) => setTimeout(r, ${JOBS_SCROLL_WAIT_MS}));
    const now = cards();
    if (now <= seen) break;
    seen = now;
  }
  const body = document.body ? document.body.innerText : '';
  const text = String(body).split('\\n').map(fold).join('\\n').slice(0, ${TEXT_CAP});
  const links = [];
  for (const a of document.querySelectorAll('a[href]')) {
    if (links.length >= ${LINK_CAP}) break;
    if (a.protocol === 'https:') links.push({ text: clip(fold(a.innerText || a.getAttribute('aria-label')), ${LINK_TEXT_CAP}), host: a.host, path: a.pathname + a.search });
  }
  return JSON.stringify({ host: location.host, path: location.pathname + location.search, secure: location.protocol === 'https:', title: fold(document.title), text, links, cards: cards(), scrolls });
})()`;

// A loopback http page is the read probe's own mock page; every real read is https.
const allowedUrl = (value) => {
  try {
    const u = new URL(String(value));
    return u.protocol === 'https:' || (u.protocol === 'http:' && u.hostname === '127.0.0.1');
  } catch {
    return false;
  }
};
const httpsLink = (value) => {
  try {
    return new URL(String(value)).protocol === 'https:';
  } catch {
    return false;
  }
};
const HOST = /^[A-Za-z0-9.-]+(?::\d{1,5})?$/;
// An https address from a host and a path the scripts returned, or '' when either is not that shape.
const hostPathUrl = (host, path, scheme = 'https') => (typeof host === 'string' && HOST.test(host) && typeof path === 'string' && path.startsWith('/') && !path.startsWith('//') ? `${scheme}://${host}${path}` : '');
// A link as the scripts return it ({ host, path }) or as an older capture held it (an href string or { href }).
const linkHref = (l) => (typeof l === 'string' ? l : typeof l?.href === 'string' ? l.href : hostPathUrl(l?.host, l?.path));
// The page address: { host, path, secure } from the capture script (http only for the probe's 127.0.0.1 page), or an
// older capture's url.
const pageUrl = (value) => {
  if (typeof value.url === 'string') return value.url;
  const loopback = typeof value.host === 'string' && value.host.split(':')[0] === '127.0.0.1';
  return hostPathUrl(value.host, value.path, value.secure === true ? 'https' : loopback ? 'http' : 'none');
};

const parseJson = (text, what) => {
  try {
    return JSON.parse(String(text));
  } catch {
    throw new Error(`${what} is not JSON`);
  }
};

// { url, title, text, links, cards?, scrolls? } from a capture script's result string (cards and scrolls only from
// LINKEDIN_JOBS_CAPTURE_SCRIPT); throws an Error naming the problem.
export function parseCapture(text) {
  const value = parseJson(text, 'page capture');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('page capture is not an object');
  const url = pageUrl(value);
  if (!url) throw new Error('page capture has no url');
  if (!allowedUrl(url)) throw new Error('page capture url is not https');
  const links = (Array.isArray(value.links) ? value.links : [])
    .filter((l) => l && httpsLink(linkHref(l)))
    .slice(0, LINK_CAP)
    .map((l) => ({ text: String(l.text ?? '').slice(0, LINK_TEXT_CAP), href: linkHref(l) }));
  const count = (n) => (Number.isInteger(n) && n >= 0 ? Math.min(n, LINK_CAP) : null);
  const extra = Object.fromEntries([['cards', count(value.cards)], ['scrolls', count(value.scrolls)]].filter(([, v]) => v !== null));
  return { url, title: String(value.title ?? ''), text: String(value.text ?? '').slice(0, TEXT_CAP), links, ...extra };
}

// The text shape the page parsers read: 'URL:' and 'TITLE:' frame lines (linkedin-guard splitFrame), the page text,
// then one '[n] <text> <href>' line per link under 'Links:'.
export function readOutputFromCapture(capture) {
  const head = `URL: ${capture.url}\nTITLE: ${String(capture.title ?? '').replace(/\s+/g, ' ')}\n${capture.text ?? ''}`;
  const links = capture.links ?? [];
  if (!links.length) return head;
  return `${head}\n\nLinks:\n${links.map((l, i) => `[${i + 1}] ${l.text || '(no text)'} ${l.href}`).join('\n')}`;
}

// Every Gmail selector the two Gmail scripts use, in one place, so a Gmail page change is one edit here.
export const GMAIL_SELECTORS = Object.freeze({
  main: 'div[role="main"]',
  row: 'tr.zA',
  threadIdAttrs: Object.freeze(['data-legacy-thread-id', 'data-thread-id']),
  rowSender: '.yW span[email], .yX span[email], .yW span',
  rowSubject: '.bog',
  rowDate: '.xW span[title], .xW span',
  messageIdAttrs: Object.freeze(['data-legacy-message-id', 'data-message-id']),
  messageSender: '.gD',
  messageDate: '.g3',
  messageBody: '.a3s',
});
export const GMAIL_LIST_ROWS = 50;
export const GMAIL_THREAD_MESSAGES = 20;
export const GMAIL_TEXT_CAP = 20000;
export const GMAIL_LINK_CAP = 100;

const S = JSON.stringify(GMAIL_SELECTORS);

// The search result list: listFound says Gmail's list area was on the page, so an empty search is told from a page
// that never loaded. Gmail's id attributes carry prefixes ('#thread-f:', '#msg-f:') the scripts strip.
export const GMAIL_LIST_SCRIPT = `(() => {
  const S = ${S};
  const fold = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
  const idOf = (el, attrs) => {
    for (const a of attrs) {
      const hit = el.matches('[' + a + ']') ? el : el.querySelector('[' + a + ']');
      if (hit) return String(hit.getAttribute(a) || '').replace(/^#?(thread|msg)-[a-z]:/, '');
    }
    return '';
  };
  const listFound = Boolean(document.querySelector(S.main));
  const rows = [];
  for (const row of document.querySelectorAll(S.row)) {
    if (rows.length >= ${GMAIL_LIST_ROWS}) break;
    const sender = row.querySelector(S.rowSender);
    const date = row.querySelector(S.rowDate);
    rows.push({
      threadId: idOf(row, S.threadIdAttrs),
      from: fold(sender ? (sender.getAttribute('email') || sender.textContent) : ''),
      subject: fold(row.querySelector(S.rowSubject) ? row.querySelector(S.rowSubject).textContent : ''),
      date: fold(date ? (date.getAttribute('title') || date.textContent) : ''),
    });
  }
  return JSON.stringify({ listFound, rows });
})()`;

// One open conversation: each message's id, sender, date, capped text and https link targets (copied, never opened),
// with the page host and each link as host and path rather than a URL (see CAPTURE_SCRIPT).
export const GMAIL_THREAD_SCRIPT = `(() => {
  const S = ${S};
  const fold = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
  const attrOf = (el, attrs) => {
    for (const a of attrs) if (el.hasAttribute(a)) return String(el.getAttribute(a) || '').replace(/^#?(thread|msg)-[a-z]:/, '');
    return '';
  };
  const threadIdOf = () => {
    for (const a of S.threadIdAttrs) {
      const hit = document.querySelector('[' + a + ']');
      if (hit) return String(hit.getAttribute(a) || '').replace(/^#?(thread|msg)-[a-z]:/, '');
    }
    return '';
  };
  const selector = S.messageIdAttrs.map((a) => '[' + a + ']').join(', ');
  const messages = [];
  for (const m of document.querySelectorAll(selector)) {
    if (messages.length >= ${GMAIL_THREAD_MESSAGES}) break;
    const sender = m.querySelector(S.messageSender);
    const date = m.querySelector(S.messageDate);
    const body = m.querySelector(S.messageBody) || m;
    const links = [];
    for (const a of body.querySelectorAll('a[href]')) {
      if (links.length >= ${GMAIL_LINK_CAP}) break;
      if (a.protocol === 'https:') links.push({ host: a.host, path: a.pathname + a.search });
    }
    messages.push({
      id: attrOf(m, S.messageIdAttrs),
      from: fold(sender ? (sender.getAttribute('email') || sender.textContent) : ''),
      date: fold(date ? (date.getAttribute('title') || date.textContent) : ''),
      text: String(body.innerText || '').slice(0, ${GMAIL_TEXT_CAP}),
      links,
    });
  }
  return JSON.stringify({ host: location.host, threadId: threadIdOf(), messages });
})()`;

const plainId = (value) => (typeof value === 'string' && SAFE_ID.test(value) ? value : null);

// { listFound, rows } with only plain-token thread ids, at most GMAIL_LIST_ROWS rows.
export function parseGmailList(text) {
  const value = parseJson(text, 'Gmail list');
  const rows = (Array.isArray(value?.rows) ? value.rows : [])
    .filter((r) => plainId(r?.threadId))
    .slice(0, GMAIL_LIST_ROWS)
    .map((r) => ({ threadId: r.threadId, from: String(r.from ?? '').slice(0, 300), subject: String(r.subject ?? '').slice(0, 500), date: String(r.date ?? '').slice(0, 100) }));
  return { listFound: value?.listFound === true, rows };
}

// { url, threadId, messages } with only plain-token message ids, capped text and https links only. url is '' when the
// script returned no host-shaped host (about:blank, for one), and the runner treats that as another host.
export function parseGmailThread(text) {
  const value = parseJson(text, 'Gmail thread');
  const messages = (Array.isArray(value?.messages) ? value.messages : [])
    .filter((m) => plainId(m?.id))
    .slice(0, GMAIL_THREAD_MESSAGES)
    .map((m) => ({
      id: m.id,
      from: String(m.from ?? '').slice(0, 300),
      date: String(m.date ?? '').slice(0, 100),
      text: String(m.text ?? '').slice(0, GMAIL_TEXT_CAP),
      links: (Array.isArray(m.links) ? m.links : []).map(linkHref).filter(httpsLink).slice(0, GMAIL_LINK_CAP),
    }));
  const url = typeof value?.url === 'string' ? value.url : hostPathUrl(value?.host, '/');
  return { url, threadId: plainId(value?.threadId) ?? '', messages };
}
