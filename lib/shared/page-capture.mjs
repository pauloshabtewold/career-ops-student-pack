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

// The transport every page script here uses. Claude in Chrome's javascript_tool has two limits that a plain
// `return JSON.stringify(capture)` runs into (both seen live on 2026-12-17): it does not await a returned Promise (it
// relays {}), and it cuts a result off at 1000 characters, adding "[TRUNCATED]". So each script is chunked: its first
// run starts the work in the page, keeps the serialized result in page state and returns PENDING at once; a run while
// the work goes on returns PENDING again; then each run returns the next part as an envelope
// {"r":<read nonce>,"c":<capture id>,"part":k,"of":n,"d":<slice>}, sized so the envelope stays under 900 characters and
// under 1000 UTF-8 bytes whatever the escaping (each character is costed at its JSON-escaped length, a non-ASCII one at
// 6, and a surrogate pair is never split). The reader runs the same script until it has part n of n
// (read-runner-core.mjs pagePrompt) and assembleParts puts the parts back together.
// - A capture belongs to the address it started on (without the query, which LinkedIn rewrites on a results page with
//   no new document; with the fragment, which is how Gmail opens a conversation). On another address the short form
//   hands out nothing (DONE) and the full script drops the old capture and starts a fresh one, so the parts of one Gmail
//   conversation never reach the reader of the next.
// - After the last part the short form answers DONE on the capture's own address for as long as the page lives, so an
//   extra short-form run never starts a second capture. The full script on the capture's full address, query included,
//   hands the parts out again from part 1 with the same capture id, so a session that lost a part reruns the full
//   script and saves every part again; reading is idempotent, and assembleParts counts a part that came again with the
//   same text once. After a query-only move (a new LinkedIn search in the same document) the full script starts a fresh
//   capture of the page now shown instead, so one search's finished capture is never handed out for another. A fill
//   (once) never runs twice in one page load whatever the address: after its last part the full script hands its parts
//   out again, and the short form answers DONE.
// - The state lives in a closure reached through one window property named after the read's nonce (r), defined
//   non-writable and non-configurable on the first run. The read runner makes a new random nonce for every read and pins
//   the script that carries it, and assembleParts with that nonce refuses a part carrying another. That stops parts of
//   an earlier read or another tab, and state a page planted as plain data. It does not stop a page that patched a
//   built-in before the read: javascript_tool runs in the page's own JS world, so a page script that replaced
//   Object.getOwnPropertyDescriptor, Object.defineProperty, JSON.stringify or the DOM getters at load sees the slot name
//   (and so the nonce) the moment the script calls it, and can return a whole forged capture, its host included. A
//   still-running page script can also call the step itself after the first run (a lost part, which the reader names).
//   None of this can be closed from inside the page, since the page ran first. So nothing a capture says about where it
//   came from is trusted: the read runner takes the tab's address from the "Tab Context" footer Claude in Chrome adds
//   to every javascript_tool result, outside the page (lib/read-runner.mjs runRead), and the parsers' shape checks treat
//   the capture's content as untrusted data. A printed interactive script (STATIC_NONCE) has a nonce anyone can read in
//   this file.
export const PENDING = '{"pending":true}';
export const DONE = '{"done":true}';
export const PART_COST = 800;
// The nonce of the module's printed scripts (CAPTURE_SCRIPT and the rest), which a session reruns byte for byte; the
// read runner never uses it (scriptFor).
export const STATIC_NONCE = '0000000000000000';
export const NONCE = /^[0-9a-f]{16}$/;
// The run budget of a reader beyond the parts: PENDING runs while the work goes on.
export const PENDING_RUNS = 8;

const lit = (v) => JSON.stringify(v);
const slotOf = (nonce) => `__careerOpsRead_${nonce}`;
// The text of an expression giving the transport for nonce: the holder already on the page, or a new one defined once.
const holder = (nonce) => `(() => {
    const slot = ${lit(slotOf(nonce))};
    const own = Object.getOwnPropertyDescriptor(window, slot);
    if (own) return own.value;
    const runs = {};
    const where = () => String(location.href).replace(/\\?[^#]*/, '');
    const split = (s) => {
      const parts = [];
      let cur = '';
      let cost = 0;
      for (let i = 0; i < s.length; i++) {
        let ch = s[i];
        const code = s.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdbff && i + 1 < s.length) ch += s[++i];
        const c = code < 0x80 ? JSON.stringify(ch).length - 2 : 6 * ch.length;
        if (cost + c > ${PART_COST} && cur) {
          parts.push(cur);
          cur = '';
          cost = 0;
        }
        cur += ch;
        cost += c;
      }
      parts.push(cur);
      return parts;
    };
    const step = (key, start, once) => {
      let run = runs[key];
      if (run && !once && run.where !== where()) {
        if (!start) return ${lit(DONE)};
        run = null;
      }
      if (run && !once && start && run.state === 'sent' && run.href !== String(location.href)) run = null;
      if (!run) {
        if (!start) return ${lit(DONE)};
        const next = { state: 'running', c: Math.random().toString(36).slice(2, 10), where: where(), href: String(location.href), parts: null, sent: 0 };
        runs[key] = next;
        Promise.resolve().then(start).then((v) => (typeof v === 'string' ? v : JSON.stringify(v)), (err) => JSON.stringify({ error: String((err && err.message) || err) })).then((text) => {
          next.parts = split(String(text));
          next.state = 'ready';
        });
        return ${lit(PENDING)};
      }
      if (run.state === 'running') return ${lit(PENDING)};
      if (run.state === 'sent') {
        if (!once && !start) return ${lit(DONE)};
        run.sent = 0;
        run.state = 'ready';
      }
      const k = run.sent;
      run.sent += 1;
      if (run.sent >= run.parts.length) run.state = 'sent';
      return JSON.stringify({ r: ${lit(nonce)}, c: run.c, part: k + 1, of: run.parts.length, d: run.parts[k] });
    };
    const made = Object.freeze({ step });
    Object.defineProperty(window, slot, { value: made });
    return made;
  })()`;
// The full script: finds or defines the transport and runs one step of key with the work. body is the text of an async
// function that returns a string or a JSON-able value; once marks a fill, which never runs twice in a page load.
export const chunkedScript = (key, body, { nonce = STATIC_NONCE, once = false } = {}) => `(() => {
  const transport = ${holder(nonce)};
  return transport.step(${lit(key)}, async () => {
${body}
  }${once ? ', true' : ''});
})()`;
// The short form of a chunked script, for every run after the first: the same step without the work, so each run sends
// a few dozen characters instead of the whole script. Before the full script ran it returns DONE.
export const nextScript = (key, nonce = STATIC_NONCE) => `(()=>{const h=Object.getOwnPropertyDescriptor(window,${lit(slotOf(nonce))});return h&&h.value?h.value.step(${lit(key)}):${lit(DONE)}})()`;

const ENVELOPE_ID = /^[a-z0-9]{1,16}$/;
const parseValue = (text) => {
  try {
    return JSON.parse(String(text));
  } catch {
    return undefined;
  }
};
// Whether a script result is PENDING rather than a part or a page.
export function isPending(text) {
  const v = parseValue(text);
  return Boolean(v) && typeof v === 'object' && v.pending === true && Object.keys(v).length === 1;
}
const isDone = (v) => Boolean(v) && typeof v === 'object' && v.done === true && Object.keys(v).length === 1;
const isEnvelope = (v) => Boolean(v) && typeof v === 'object' && typeof v.r === 'string' && NONCE.test(v.r) && typeof v.c === 'string' && ENVELOPE_ID.test(v.c)
  && Number.isInteger(v.part) && Number.isInteger(v.of) && v.part >= 1 && v.of >= 1 && v.part <= v.of && typeof v.d === 'string';

// The results of one script's runs, in call order, put back together: { texts, problem, missing }. texts holds each
// capture whose parts all came, in the order its first part came; PENDING and DONE are skipped; a plain JSON object (a
// reader or a test that returns the whole result at once) is a capture of its own. A part that came again with the same
// text counts once (a fill hands its parts out again on a rerun). problem names the first thing that makes the results
// unusable, or is null: a result cut off by the tool ("[TRUNCATED]"), a result that is neither a part nor JSON, a part
// that came twice with different text, or, given the read's nonce, a part of another read. missing names the first
// capture with a part missing, or is null: a capture the reader left early is named, never dropped in silence.
// incomplete lists every such capture as { missing, of, head, blocked, tab }, of being its part count and head its part 1
// text or null, and tab, given tabs (the Tab Context footer address of each value, in the same order), the address of
// the capture's first result, or null; so a reader that uses every capture (a Gmail read) can name each one it lost and tell a long one from
// one left early. A result Claude in Chrome's output filter withheld ("[BLOCKED: ...]", see QUERY_FREE) is not a
// problem: it stands for the part that run would have handed out, the one after the part before it (part 1 after
// PENDING, and after the last part, where the full script hands the parts out again). A later run that hands that part
// out fills it, but the prompts never rerun a script for a blocked part (the filter withheld it on purpose, review-capfix-4
// S1); a part still missing is named as blocked (blocked: true), never as a page that did not load. A part 1 withheld
// before any part of its capture came has no capture id; a PENDING (a script starting a read: the next conversation of
// a Gmail read, or a fresh capture) closes it as a capture of its own, with of and head null, in call order, so it is
// never put on the next capture. A DONE does not close it: the full form run after a DONE hands the parts out again
// from part 1, under the same capture id.
// A result that is neither is named with its first NOT_JSON_CHARS characters, whitespace folded, so the cause shows.
export const NOT_JSON_CHARS = 120;
const BLOCKED = /^\s*\[BLOCKED\b/;
export function assembleParts(values, { nonce = null, tabs = [] } = {}) {
  const groups = new Map();
  const order = [];
  // The last part seen ({ g, part }), or null after a PENDING or DONE; blockedFirst: a blocked part 1 whose capture
  // id is not known yet.
  let last = null;
  // blockedFirst is false, or { tab } of the first blocked result.
  let blockedFirst = false;
  const closeBlockedFirst = () => {
    if (blockedFirst) order.push({ blockedFirst });
    blockedFirst = false;
  };
  for (const [i, raw] of values.entries()) {
    const text = String(raw ?? '');
    const tab = typeof tabs[i] === 'string' ? tabs[i] : null;
    if (BLOCKED.test(text)) {
      if (!last) blockedFirst = blockedFirst || { tab };
      else {
        const part = last.part >= last.g.of ? 1 : last.part + 1;
        last.g.blocked.add(part);
        last = { g: last.g, part };
      }
      continue;
    }
    const v = parseValue(text);
    if (v === undefined) {
      const problem = text.includes('[TRUNCATED]') ? 'javascript_tool cut a result off ([TRUNCATED])' : `a script result is not JSON: ${JSON.stringify(text.replace(/\s+/g, ' ').slice(0, NOT_JSON_CHARS))}`;
      return { texts: [], problem, missing: null, incomplete: [] };
    }
    if (isDone(v)) {
      last = null;
      continue;
    }
    if (Boolean(v) && typeof v === 'object' && v.pending === true && Object.keys(v).length === 1) {
      last = null;
      closeBlockedFirst();
      continue;
    }
    if (!isEnvelope(v)) {
      if (nonce && Boolean(v) && typeof v === 'object' && Object.hasOwn(v, 'part')) return { texts: [], problem: 'a part is not in this read\'s shape', missing: null, incomplete: [] };
      order.push({ whole: text });
      continue;
    }
    if (nonce && v.r !== nonce) return { texts: [], problem: 'a part came from another read', missing: null, incomplete: [] };
    const id = `${v.r}:${v.c}`;
    let g = groups.get(id);
    if (!g) {
      g = { of: v.of, parts: new Map(), blocked: new Set(), tab: blockedFirst ? blockedFirst.tab : tab };
      groups.set(id, g);
      order.push({ id });
    }
    if (blockedFirst) g.blocked.add(1);
    blockedFirst = false;
    last = { g, part: v.part };
    if (g.of !== v.of) return { texts: [], problem: `capture ${v.c} changed its part count`, missing: null, incomplete: [] };
    if (g.parts.has(v.part)) {
      if (g.parts.get(v.part) !== v.d) return { texts: [], problem: `part ${v.part} of ${v.of} came twice with different text`, missing: null, incomplete: [] };
      continue;
    }
    g.parts.set(v.part, v.d);
  }
  closeBlockedFirst();
  const texts = [];
  const incomplete = [];
  for (const o of order) {
    if (o.blockedFirst) {
      incomplete.push({ missing: 'blocked by the browser tool\'s filter, part 1', of: null, head: null, blocked: true, tab: o.blockedFirst.tab });
      continue;
    }
    if (o.whole !== undefined) {
      texts.push(o.whole);
      continue;
    }
    const g = groups.get(o.id);
    const gap = Array.from({ length: g.of }, (_, i) => i + 1).find((k) => !g.parts.has(k));
    if (gap !== undefined) {
      const blocked = g.blocked.has(gap);
      incomplete.push({ missing: blocked ? `blocked by the browser tool's filter, part ${gap} of ${g.of}` : `part ${gap} of ${g.of} is missing`, of: g.of, head: g.parts.get(1) ?? null, blocked, tab: g.tab });
      continue;
    }
    texts.push(Array.from({ length: g.of }, (_, i) => g.parts.get(i + 1)).join(''));
  }
  return { texts, problem: null, missing: incomplete[0]?.missing ?? null, incomplete };
}

// QUERY_FREE: the page scripts send an address as host and path, never its query. Claude in Chrome's own output filter
// withholds a javascript_tool result that holds query-string data ("[BLOCKED: Cookie/query string data]", seen live on
// the LinkedIn jobs page on 2026-12-17, whose address carries the search), and that filter is a privacy control the
// reads respect. The reads do not need the query: a LinkedIn profile, thread or posting is named in its path, and a
// LinkedIn query is tracking or the search the read itself opened. The Gmail thread script still keeps a link's
// non-tracking parameters (an Indeed jk), so a part of an alert digest can be blocked; assembleParts names that part.
// The apply form read (page-read-form.mjs) follows the same rule: host and path segments, no query.
//
// The one page read: where the page is, title, the visible text with each line's whitespace collapsed, and the https
// links. javascript_tool output that holds a URL can be blocked, so the script returns no URL: the page as host, path
// and an https flag, each link as host and path; parseCapture rebuilds the addresses. Every part costs the reader a
// model turn (about 2 s live), so the capture is bounded well below the parse caps: CAPTURE_TEXT_CHARS of text and
// CAPTURE_LINKS distinct links, each with CAPTURE_LINK_TEXT of text and CAPTURE_PATH_CHARS of path. No query is sent,
// of the page or of a link (QUERY_FREE above).
export const CAPTURE_TEXT_CHARS = 16000;
export const CAPTURE_LINKS = 120;
export const CAPTURE_LINK_TEXT = 80;
export const CAPTURE_PATH_CHARS = 200;
const CAPTURE_BODY = `  const clip = (s, n) => String(s || '').slice(0, n);
  const fold = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
  const body = document.body ? document.body.innerText : '';
  const text = String(body).split('\\n').map(fold).join('\\n').slice(0, ${CAPTURE_TEXT_CHARS});
  const links = [];
  const seen = new Set();
  for (const a of document.querySelectorAll('a[href]')) {
    if (links.length >= ${CAPTURE_LINKS}) break;
    if (a.protocol !== 'https:') continue;
    const path = clip(a.pathname, ${CAPTURE_PATH_CHARS});
    if (seen.has(a.host + path)) continue;
    seen.add(a.host + path);
    links.push({ text: clip(fold(a.innerText || a.getAttribute('aria-label')), ${CAPTURE_LINK_TEXT}), host: a.host, path });
  }
  return JSON.stringify({ host: location.host, path: location.pathname, secure: location.protocol === 'https:', title: fold(document.title), text, links });`;
export const captureScript = (nonce) => chunkedScript('page-capture', CAPTURE_BODY, { nonce });
export const CAPTURE_SCRIPT = captureScript(STATIC_NONCE);

// The LinkedIn guard's sign-in probe reads only whether the page is signed in, signed out or a stop page, which
// linkedin-guard.mjs classifyLinkedInPage tells from the address, the title and the top of the text. So it reads the
// first FRAME_SCRIPT_CHARS of text and no links: about 3 parts where the whole feed would take a hundred.
export const FRAME_SCRIPT_CHARS = 2000;
const FRAME_BODY = `  const fold = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
  const body = document.body ? document.body.innerText : '';
  const text = String(body).split('\\n').map(fold).filter(Boolean).join('\\n').slice(0, ${FRAME_SCRIPT_CHARS});
  return JSON.stringify({ host: location.host, path: location.pathname, secure: location.protocol === 'https:', title: fold(document.title), text, links: [] });`;
export const frameCaptureScript = (nonce) => chunkedScript('page-frame', FRAME_BODY, { nonce });
export const FRAME_CAPTURE_SCRIPT = frameCaptureScript(STATIC_NONCE);

// The LinkedIn job-search read: the results list renders its cards lazily as it scrolls, so this script scrolls the
// list (its nearest scrollable ancestor, else the page) one screen at a time, at most JOBS_SCROLL_MAX times and only
// while each scroll brings new /jobs/view/ cards, waiting JOBS_SCROLL_WAIT_MS after each. Scrolling reads; it clicks
// nothing. Every part costs the reader a model turn, so the capture is compact rather than the whole page: the first
// JOBS_FRAME_CHARS of the page text (what the LinkedIn guard reads to tell a sign-in or checkpoint page), then one block
// per card, at most JOBS_CARD_MAX, of the card's own lines (title, company, location, age, Easy Apply), at most
// JOBS_CARD_LINES of JOBS_LINE_CHARS each; the links are each card's job link and its company link, path only (no
// tracking query). fresh-scan.mjs linkedinJobs reads this the same way as a whole page. cards is the distinct job ids
// on the page, scrolls the scrolls made.
export const JOBS_SCROLL_MAX = 4;
export const JOBS_SCROLL_WAIT_MS = 800;
export const JOBS_FRAME_CHARS = 400;
export const JOBS_CARD_MAX = 40;
export const JOBS_CARD_LINES = 8;
export const JOBS_LINE_CHARS = 100;
const JOBS_BODY = `  const clip = (s, n) => String(s || '').slice(0, n);
  const fold = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
  const jobId = (a) => {
    const m = /\\/jobs\\/view\\/(?:[^/?#]*-)?(\\d+)/.exec(a.pathname);
    return m ? m[1] : null;
  };
  const cards = () => {
    const ids = new Set();
    for (const a of document.querySelectorAll('a[href*="/jobs/view/"]')) {
      const id = jobId(a);
      if (id) ids.add(id);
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
  const lines = (el) => String((el && el.innerText) || '').split('\\n').map(fold).filter(Boolean);
  const frame = lines(document.body).join('\\n').slice(0, ${JOBS_FRAME_CHARS});
  const blocks = [];
  const links = [];
  const ids = new Set();
  const linkOf = (a) => ({ text: clip(fold(a.innerText || a.getAttribute('aria-label')), ${JOBS_LINE_CHARS}), host: a.host, path: a.pathname });
  for (const a of document.querySelectorAll('a[href*="/jobs/view/"]')) {
    const id = jobId(a);
    if (!id || ids.has(id) || a.protocol !== 'https:') continue;
    if (ids.size >= ${JOBS_CARD_MAX}) break;
    ids.add(id);
    const card = (a.closest && a.closest('li, [data-job-id], [data-occludable-job-id]')) || a.parentElement || a;
    blocks.push(lines(card).slice(0, ${JOBS_CARD_LINES}).map((l) => clip(l, ${JOBS_LINE_CHARS})).join('\\n'));
    links.push(linkOf(a));
    const co = card.querySelector ? card.querySelector('a[href*="/company/"]') : null;
    if (co && co.protocol === 'https:') links.push(linkOf(co));
  }
  const text = [frame, ...blocks].join('\\n\\n');
  return JSON.stringify({ host: location.host, path: location.pathname, secure: location.protocol === 'https:', title: fold(document.title), text, links, cards: cards(), scrolls });`;
export const linkedinJobsCaptureScript = (nonce) => chunkedScript('linkedin-jobs-capture', JOBS_BODY, { nonce });
export const LINKEDIN_JOBS_CAPTURE_SCRIPT = linkedinJobsCaptureScript(STATIC_NONCE);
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
const GMAIL_LIST_BODY = `  const S = ${S};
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
  return JSON.stringify({ listFound, rows });`;
export const gmailListScript = (nonce) => chunkedScript('gmail-list', GMAIL_LIST_BODY, { nonce });
export const GMAIL_LIST_SCRIPT = gmailListScript(STATIC_NONCE);

// One open conversation: each message's id, sender, date, text and https link targets (copied, never opened), with the
// page host and each link as host and path rather than a URL (see CAPTURE_SCRIPT). Every part costs the reader a model
// turn and an alert read opens up to GMAIL_ALERT_CAP conversations, so the script sends less than the parse caps allow:
// the last GMAIL_SCRIPT_MESSAGES messages (the newest, which a reply read is after), GMAIL_SCRIPT_TEXT of text each, and
// at most GMAIL_SCRIPT_LINKS distinct links each. A message that had more text or more distinct links than that carries
// cut: true, so a large alert digest whose later jobs were left out is named rather than read as complete. A link drops the query parameters TRACKING_PARAM names (an alert
// digest links each job three times with about 400 characters of tracking), and keeps every other parameter, so a job
// id in the query (Indeed jk, Glassdoor jobListingId, LinkedIn currentJobId) survives for alert-parsers.mjs.
export const GMAIL_SCRIPT_MESSAGES = 8;
export const GMAIL_SCRIPT_TEXT = 6000;
export const GMAIL_SCRIPT_LINKS = 40;
export const GMAIL_PATH_CHARS = 300;
export const TRACKING_PARAM = /^(utm_.*|trk.*|tracking.*|refId|lipi|mid(Token|Sig)|eid|otpToken|loid|ssid|fmid|qd|rd|tk|alid|bb|mcid)$/i;
const GMAIL_THREAD_BODY = `  const S = ${S};
  const fold = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
  const TRACKING = ${TRACKING_PARAM};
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
  const query = (search) => {
    const kept = String(search || '').replace(/^\\?/, '').split('&').filter((p) => p && !TRACKING.test(p.split('=')[0]));
    return kept.length ? '?' + kept.join('&') : '';
  };
  const selector = S.messageIdAttrs.map((a) => '[' + a + ']').join(', ');
  const messages = [];
  for (const m of [...document.querySelectorAll(selector)].slice(-${GMAIL_SCRIPT_MESSAGES})) {
    const sender = m.querySelector(S.messageSender);
    const date = m.querySelector(S.messageDate);
    const body = m.querySelector(S.messageBody) || m;
    const all = String(body.innerText || '');
    let cut = all.length > ${GMAIL_SCRIPT_TEXT};
    const links = [];
    const seen = new Set();
    for (const a of body.querySelectorAll('a[href]')) {
      if (a.protocol !== 'https:') continue;
      const path = String(a.pathname + query(a.search)).slice(0, ${GMAIL_PATH_CHARS});
      if (seen.has(a.host + path)) continue;
      if (links.length >= ${GMAIL_SCRIPT_LINKS}) {
        cut = true;
        break;
      }
      seen.add(a.host + path);
      links.push({ host: a.host, path });
    }
    const message = {
      id: attrOf(m, S.messageIdAttrs),
      from: fold(sender ? (sender.getAttribute('email') || sender.textContent) : ''),
      date: fold(date ? (date.getAttribute('title') || date.textContent) : ''),
      text: all.slice(0, ${GMAIL_SCRIPT_TEXT}),
      links,
    };
    if (cut) message.cut = true;
    messages.push(message);
  }
  return JSON.stringify({ host: location.host, threadId: threadIdOf(), messages });`;
export const gmailThreadScript = (nonce) => chunkedScript('gmail-thread', GMAIL_THREAD_BODY, { nonce });
export const GMAIL_THREAD_SCRIPT = gmailThreadScript(STATIC_NONCE);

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

// { url, threadId, messages } with only plain-token message ids, capped text and https links only; a message the script
// cut at its size limits keeps cut: true. url is '' when the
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
      ...(m.cut === true ? { cut: true } : {}),
    }));
  const url = typeof value?.url === 'string' ? value.url : hostPathUrl(value?.host, '/');
  return { url, threadId: plainId(value?.threadId) ?? '', messages };
}

// The run cap for a script whose serialized result is at most maxChars characters: JSON escaping adds about a tenth
// to page text (newlines, quotes), so a quarter is allowed, plus the PENDING runs.
const runCapFor = (maxChars) => Math.ceil((1.25 * maxChars) / PART_COST) + PENDING_RUNS;
// The most text a link of the capture scripts adds: its own text and path cap plus host and keys.
const LINK_KEYS_CHARS = 80;
// Each script kind: its key, its builder and the most runs a reader may spend on it (its parts at its output caps,
// plus PENDING_RUNS). A Gmail conversation is costed at one message, an alert digest's size; a longer conversation can
// need more runs than its cap. The reader stops at the cap, and the read runner skips that one conversation by name
// (lib/read-runner.mjs readGmail) and keeps the others.
const KINDS = [
  { template: CAPTURE_SCRIPT, key: 'page-capture', build: captureScript, runs: runCapFor(CAPTURE_TEXT_CHARS + CAPTURE_LINKS * (CAPTURE_LINK_TEXT + CAPTURE_PATH_CHARS + LINK_KEYS_CHARS)) },
  { template: FRAME_CAPTURE_SCRIPT, key: 'page-frame', build: frameCaptureScript, runs: runCapFor(FRAME_SCRIPT_CHARS + 600) },
  { template: LINKEDIN_JOBS_CAPTURE_SCRIPT, key: 'linkedin-jobs-capture', build: linkedinJobsCaptureScript, runs: runCapFor(JOBS_FRAME_CHARS + JOBS_CARD_MAX * JOBS_CARD_LINES * (JOBS_LINE_CHARS + 1) + 2 * JOBS_CARD_MAX * (JOBS_LINE_CHARS + LINK_KEYS_CHARS + 100)) },
  { template: GMAIL_LIST_SCRIPT, key: 'gmail-list', build: gmailListScript, runs: runCapFor(GMAIL_LIST_ROWS * 600) },
  { template: GMAIL_THREAD_SCRIPT, key: 'gmail-thread', build: gmailThreadScript, runs: runCapFor(GMAIL_SCRIPT_TEXT + GMAIL_SCRIPT_LINKS * (GMAIL_PATH_CHARS + LINK_KEYS_CHARS)) },
];
const kindOf = (script) => KINDS.find((k) => k.template === script) ?? null;
export const runCap = (script) => kindOf(script)?.runs ?? PENDING_RUNS + 1;
// The printed scripts (STATIC_NONCE) of every kind: the read gate's script hash is taken over these
// (lib/read-runner.mjs READ_SCRIPTS_HASH), so a probe pass covers only the scripts it ran.
export const READ_SCRIPTS = Object.freeze(KINDS.map((k) => k.template));
// One read's copy of a printed script: { script, next, runs, nonce } carrying nonce, or null for a script that is no kind here.
// The read runner calls it with a new random nonce per read.
export function scriptFor(template, nonce) {
  const kind = kindOf(template);
  if (!kind || !NONCE.test(String(nonce))) return null;
  return { script: kind.build(nonce), next: nextScript(kind.key, nonce), runs: kind.runs, nonce };
}

// A capture an interactive session saved to a file: every result the script returned, one per line (or a JSON array of
// them), or one whole JSON result. { text, problem }: text is the last complete capture in the file, so a file that
// also holds an earlier attempt's incomplete parts still gives the attempt that finished; with none complete, the
// problem names the missing part.
export function assembleSaved(fileText) {
  const whole = String(fileText ?? '').trim();
  const value = parseValue(whole);
  let values;
  if (Array.isArray(value)) values = value.map((v) => (typeof v === 'string' ? v : JSON.stringify(v)));
  else if (value !== undefined) values = [whole];
  else values = whole.split('\n').map((l) => l.trim()).filter(Boolean);
  const { texts, problem, missing } = assembleParts(values);
  if (problem) return { text: null, problem };
  if (texts.length) return { text: texts.at(-1), problem: null };
  if (missing) return { text: null, problem: missing };
  return { text: null, problem: 'no part was saved, only {"pending":true} or {"done":true}: the script was still running' };
}

// The short form of each printed page script (nextScript), or null for a script with none.
export const nextScriptFor = (script) => {
  const kind = kindOf(script);
  return kind ? nextScript(kind.key) : null;
};
