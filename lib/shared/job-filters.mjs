// Shared module. Source of truth: career-ops-student-pack lib/shared/job-filters.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// Free filters that run before any model call, so a posting the user could never take costs no tokens. Every drop keeps
// its rule and a one-line reason, which the drop log and the weekly filter report read back. Each repo passes its own
// existing rules (job-text rules for years, degree, location, closed and never keywords; scam and ghost rules; title
// prefilters) as `extraRules`, so nothing here repeats them. Rules stay conservative: a phrase that only prefers a
// qualification never drops a row. A company in process or one that rejected the user recently is a hold, not a drop:
// the row stays untriaged and comes back once the hold ends.
// Pure: takes text, rows and settings, returns new values; the repos read and write the files.

export const DROP_HEADER = ['date', 'rule', 'url', 'company', 'title', 'reason'];
// Tracker statuses that mean the user is still in a process with that company.
const ACTIVE = new Set(['responded', 'assessment', 'interview', 'offer']);
const APPLIED = new Set(['applied', 'responded', 'assessment', 'interview', 'offer', 'hired', 'rejected']);
const DAY_MS = 86400000;

const lower = (s) => String(s ?? '').toLowerCase();
const hostOf = (url) => {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
};
export const normName = (s) => lower(s).replace(/[^a-z0-9]+/g, ' ').trim();
export const companyTitleKey = (company, title) => `${normName(company)}|${normName(title)}`;
const days = (from, to) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / DAY_MS);
const sentences = (text) => String(text ?? '').split(/(?<=[.!?;])\s+|\n+/);
const oneLine = (s, n = 160) => String(s ?? '').replace(/[\t\r\n|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

// data/applications.md as rows, read by its header labels so both repos' column orders work. Cells are trimmed and the
// status loses markdown bold.
export function parseTracker(text) {
  const lines = String(text ?? '').split(/\r?\n/).filter((l) => l.trim().startsWith('|'));
  if (!lines.length) return [];
  const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  const head = cells(lines[0]).map((h) => lower(h));
  const at = (...names) => head.findIndex((h) => names.includes(h));
  const col = { num: at('#'), date: at('date'), company: at('company'), role: at('role', 'title'), status: at('status'), notes: at('notes'), url: at('url', 'link') };
  return lines.slice(1).filter((l) => !/^\|[\s|:-]+\|?$/.test(l.trim())).map(cells).filter((c) => /^\d+$/.test(c[col.num] ?? '')).map((c) => ({
    num: c[col.num],
    date: c[col.date] ?? '',
    company: c[col.company] ?? '',
    role: c[col.role] ?? '',
    status: (c[col.status] ?? '').replace(/\*/g, ''),
    notes: col.notes >= 0 ? c[col.notes] ?? '' : '',
    url: col.url >= 0 ? (/\((https?:\/\/[^)\s]+)\)/.exec(c[col.url] ?? '')?.[1] ?? c[col.url] ?? '') : '',
  }));
}

// A recruiting cycle is the 12 months from a month and day ('MM-DD', config recruiting_cycle_start). August 1 is the
// default because internship postings for the next summer open then.
export const DEFAULT_CYCLE_START = '08-01';
// Days that exist in the month; 02-29 is allowed and acts as March 1 in a non-leap year (string comparison).
export const CYCLE_START_RE = /^(?:(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d)|(?:0[13-9]|1[0-2])-30|(?:0[13578]|1[02])-31)$/;

// First day (YYYY-MM-DD) of the cycle `today` falls in; '' without a dated today, which leaves every row in the cycle.
export function cycleStart(today, start = DEFAULT_CYCLE_START) {
  if (!CYCLE_START_RE.test(start)) throw new Error(`recruiting_cycle_start expects MM-DD, not ${JSON.stringify(start)}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today ?? '')) return '';
  const year = Number(today.slice(0, 4));
  return today >= `${year}-${start}` ? `${year}-${start}` : `${year - 1}-${start}`;
}

// A tracker row with no YYYY-MM-DD date counts as this cycle: an unknown date must not reopen a title already applied to.
export const inCycle = (date, from) => !from || !/^\d{4}-\d{2}-\d{2}$/.test(date ?? '') || date >= from;

// Lookups from the tracker: postings already applied to (by company and title, so the same job on another board
// matches, and by url key), companies still in a process, and companies that rejected the user within the cooldown (a
// Rejected row whose notes say ghosted: never counts as a rejection here).
// Applied within inProcessDays counts as in process; companies in `exempt` (an explicit per-company cap) never hold.
// A big employer (BIG_EMPLOYERS, plus the user's holdExempt names) hires through separate teams per requisition, so a
// process or rejection there holds only rows with the same normalized title (heldTitles), never the whole company.
// With cycleFrom (cycleStart's day), a row dated before it blocks only its own URL: an annual posting comes back under
// the same company and title each cycle and is a new opening then.
// reapply ([{ company, role, until }], the after-apply store's rejections with their reapplyAfter date) holds a company
// until that date like a recent rejection: a big employer only for the same title (per requisition), any other company
// as a whole. An entry whose date has passed holds nothing.
export const BIG_EMPLOYERS = Object.freeze(['Google', 'Alphabet', 'Amazon', 'AWS', 'Microsoft', 'Meta', 'Apple', 'Nvidia', 'IBM', 'Intel', 'Oracle', 'Salesforce', 'Cisco', 'Adobe', 'Qualcomm', 'Capital One', 'JPMorgan Chase', 'Goldman Sachs', 'Walmart', 'Uber', 'Bloomberg', 'Tesla', 'ByteDance', 'TikTok', 'Deloitte', 'Accenture']);

export function trackerIndex(rows, { today, keyOf = normName, urlKeyOf = (u) => u, inProcessDays = 21, rejectCooldownDays = 90, exempt = new Set(), cycleFrom = '', holdExempt = [], reapply = [] } = {}) {
  const applied = new Map();
  const appliedUrls = new Map();
  const inProcess = new Map();
  const rejected = new Map();
  const heldTitles = new Map();
  const perReq = new Set([...BIG_EMPLOYERS, ...(holdExempt ?? [])].map((c) => keyOf(c)));
  for (const r of rows) {
    const status = lower(r.status);
    if (!APPLIED.has(status)) continue;
    const ct = `${keyOf(r.company)}|${normName(r.role)}`;
    if (!applied.has(ct) && inCycle(r.date, cycleFrom)) applied.set(ct, `#${r.num}`);
    if (r.url) appliedUrls.set(urlKeyOf(r.url), `#${r.num}`);
    const key = keyOf(r.company);
    if (exempt.has(key)) continue;
    const age = /^\d{4}-\d{2}-\d{2}$/.test(r.date) && today ? days(r.date, today) : null;
    const active = ACTIVE.has(status) || (status === 'applied' && age !== null && age <= inProcessDays);
    // A row closed as Rejected because the company never answered (after-apply's "ghosted:" note) is not a rejection by
    // the company, so it starts no hold.
    const coolingOff = status === 'rejected' && !isGhosted(r.notes) && age !== null && age <= rejectCooldownDays;
    if (perReq.has(key)) {
      if (active) heldTitles.set(ct, `in process with ${r.company} for this requisition (${r.status} #${r.num})`);
      else if (coolingOff) heldTitles.set(ct, `rejected by ${r.company} for this requisition (#${r.num}); held until ${addDays(r.date, rejectCooldownDays)}`);
      continue;
    }
    if (active) inProcess.set(key, `${r.status} #${r.num}`);
    if (coolingOff) rejected.set(key, { num: r.num, until: addDays(r.date, rejectCooldownDays) });
  }
  for (const h of reapply ?? []) {
    if (!h?.company || !/^\d{4}-\d{2}-\d{2}$/.test(h.until ?? '') || !(today && h.until > today)) continue;
    const key = keyOf(h.company);
    if (exempt.has(key)) continue;
    if (perReq.has(key)) {
      const ct = `${key}|${normName(h.role)}`;
      if (h.role && !heldTitles.has(ct)) heldTitles.set(ct, `rejected by ${h.company} for this requisition; held until ${h.until} (reapply cooldown)`);
      continue;
    }
    if (!(rejected.get(key)?.until >= h.until)) rejected.set(key, { num: '', until: h.until, reapply: true });
  }
  return { applied, appliedUrls, inProcess, rejected, heldTitles };
}

// A Notes cell holding a "ghosted:" note, at its start or after a "; " separator (set-status appends notes that way).
export const isGhosted = (notes) => /(^|;)\s*ghosted:/i.test(String(notes ?? ''));

const addDays = (date, n) => new Date(Date.parse(`${date}T12:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

// Listed pay in a posting: "$40-$48/hr", "$95,000 - $120,000 a year", "$120k to $140k", "$32.50 per hour". Returns
// { low, high, unit, hourlyLow, hourlyHigh } with yearly pay over 2080 hours, or null when no clear pay is stated.
const AMOUNT = String.raw`\$\s?(\d{1,3}(?:,\d{3})+|\d+(?:\.\d{1,2})?)\s*(k|K)?`;
const PAY_RE = new RegExp(`${AMOUNT}(?:\\s*(?:-|–|to)\\s*${AMOUNT})?\\s*(?:(?:usd|USD)\\s*)?(\\/\\s*(?:hr|hour|h|yr|year|annum)|per\\s+(?:hour|year|annum)|an?\\s+(?:hour|year)|hourly|annually|yearly)?`, 'g');
const toNum = (n, k) => Number(String(n).replace(/,/g, '')) * (k ? 1000 : 1);
// An amount counts as pay only near a pay word (or with its own per-hour or per-year unit) and never near a benefit word:
// tuition, relocation or a bonus is not what the job pays. An hourly figure outside 5 to 500 is not read as pay.
const PAY_WORD = /\b(pay|pays|paid|salary|salaries|compensation|wage|wages|rate|hourly|base|range|earn|stipend)\b/i;
// Twelve months or 52 weeks is a year, so a sum "for the 12-month fellowship" is still a yearly salary.
const LUMP_SUM = /^\s*(?:in total\s+)?(?:for|over|across)\s+(?:(?:the|a|an|this|your|each)\s+)?(?:(?:full|entire|whole)\s+)?(?:(?!(?:12|twelve)[- ]?months?\b|52[- ]?weeks?\b)(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)[- ]?(?:weeks?|months?)\b|(?:summer|term|semester|quarter|internship|co-?op|program(?:me)?|session|placement|season|rotation)s?\b)/i;
const NOT_PAY = /\b(tuition|relocation|relocate|sign[- ]?on|signing|bonus(?:es)?|reimburs\w*|credits?|housing|allowance|401\(?k\)?|equity|stock|fees?|referral|scholarship|loan)\b/i;
export function parsePay(text) {
  return payFigures(text)[0] ?? null;
}

// Every pay figure a posting states, in order, as parsePay reads one. A tiered or multi-location pay line ("$22-$28/hr
// in Ohio; $32-$40/hr in New York City", "$25/hr undergraduate, $40/hr graduate") names several, and the first can be a
// legal minimum the posting only cites.
export function payFigures(text) {
  return payMatches(text).map((p) => p.figure);
}

// payFigures with, for each figure, whether the posting wrote its unit ("/hr", "per year", "annually") beside it: a
// figure read as yearly only because it is large (no unit word) is a reading of the wording, not a stated fact.
function payMatches(text) {
  const all = String(text ?? '');
  const out = [];
  for (const m of all.matchAll(PAY_RE)) {
    const before = all.slice(Math.max(0, m.index - 40), m.index);
    const after = all.slice(m.index + m[0].length, m.index + m[0].length + 40);
    if (NOT_PAY.test(before.split(/[.;\n]/).at(-1)) || NOT_PAY.test(after.split(/[.;\n]/)[0])) continue;
    if (!m[5] && !PAY_WORD.test(before.split(/[.\n]/).at(-1))) continue;
    const low = toNum(m[1], m[2]);
    const high = m[3] ? toNum(m[3], m[4] ?? m[2]) : low;
    const unitWord = lower(m[5]);
    let unit = /hr|hour|\/\s*h$/.test(unitWord) ? 'hour' : /yr|year|annum|annually|yearly/.test(unitWord) ? 'year' : null;
    // With no unit word, only an amount that can only be one unit counts: a bare "$40" may be a fee or a stipend, and a
    // sum "for the full 12 weeks", "for the term" or "over the six months" is paid once for the internship, not a year.
    if (!unit) unit = low >= 20000 && !LUMP_SUM.test(after) ? 'year' : null;
    if (!unit || !(high >= low) || low <= 0) continue;
    const hourly = (v) => Math.round((unit === 'year' ? v / 2080 : v) * 100) / 100;
    if (hourly(low) < 5 || hourly(high) > 500) continue;
    out.push({ figure: { low, high, unit, hourlyLow: hourly(low), hourlyHigh: hourly(high) }, stated: Boolean(m[5]) });
  }
  return out;
}

// "Personnel" and "placement" name an agency (Express Personnel, Personnel Plus Inc, Placement Pros) when the word ends
// the name or an agency word follows it, and the name does not say it is a public body or a lab: the Office of
// Personnel Management, Navy Personnel Command, the Personnel Board of Jefferson County, Placement Labs, Personnel
// Decisions Research Institutes and Personnel Data Systems are employers. A recruiting name that names a military branch
// or a "department/bureau of" hires for itself (U.S. Army Recruiting Command, Navy Recruiting Command, Department of
// Veterans Affairs Recruitment); a staffing, talent or search name never does, whatever public word it carries
// (Government Staffing Group, Command Center Staffing, Army Staffing Solutions), and neither does a bare "bureau" or
// "command" (The Recruitment Bureau, City Staffing Partners, State Street Recruiting Group).
const STAFFING_NAME = /\b(staffing|recruit(?:ing|ment|ers?)|talent (?:solutions|partners|group|acquisition)|search (?:group|partners)|workforce solutions)\b/i;
const PERSONNEL_NAME = /\b(?:personnel|placements?)(?=[\s,.]*$|[\s,.&]+(?:services?|solutions|group|agency|agencies|partners|plus|pros|network|staffing|resources|inc|llc|ltd|corp|co)\b)/i;
const PUBLIC_BODY = /\b(office|command|board|department|dept|bureau|ministry|division|labs?|laborator(?:y|ies)|county|city|state|university|college|school|district|navy|army|air force|marine corps|administration|commission|government|federal)\b/i;
const GOV_RECRUITER = /\b(?:army|navy|air force|marine corps|coast guard|national guard)\b|\b(?:department|bureau) of\b/i;
const AGENCY_WORD = /\b(?:staffing|talent|search|workforce)\b/i;
const govRecruiter = (name) => GOV_RECRUITER.test(name) && !AGENCY_WORD.test(name);
// "Workforce Solutions <region>" is the name of a Texas public workforce board ("Workforce Solutions Greater Dallas",
// "Workforce Solutions for the Heart of Texas", "Workforce Solutions Capital Area"), unlike a firm's "Adecco Workforce
// Solutions", a bare "Workforce Solutions Group" or a firm's "Workforce Solutions International" or "Workforce Solutions
// USA": only a Texas region word or a name ending in a region noun names a board. A talent office "of" a university,
// college or hospital is that employer's own HR, and a "Research Institute" or "Innovation Lab" is a lab; "The Recruiting
// Lab" stays an agency. A staffing name is never an employer's own office ("Staffing Solutions of Texas Health System",
// "Nurse Staffing Innovation Lab"), and a recruiting name is one only as a lab ("Recruiting Innovation Lab").
const WORKFORCE_BOARD = /^workforce solutions\s+(?:for\s+the\s+)?(?:(?:greater|rural|deep|lower|middle|upper|north(?!\s+america)|south|east|west|northeast|southeast|central|coastal|golden|heart of texas|capital area|alamo|gulf coast|borderplex|panhandle|permian|texoma|concho|brazos|cameron|tarrant|dallas)\b|.*\b(?:county|area|region|valley|basin|texas)\s*$)/i;
const EMPLOYER_OFFICE = /\bof\s+(?:the\s+)?(?:[\w.&'-]+\s+){0,4}?(?:university|college|hospital|health system|medical center)\b/i;
const RESEARCH_LAB = /\b(?:innovation|research)\s+(?:labs?|laborator(?:y|ies)|institute|center|centre)\s*$/i;
const STAFFING_WORD = /\bstaffing\b/i;
const RECRUITING_WORD = /\brecruit(?:ing|ment|ers?)\b/i;
const ownEmployer = (name) => !STAFFING_WORD.test(name) && (RESEARCH_LAB.test(name) || (!RECRUITING_WORD.test(name) && (WORKFORCE_BOARD.test(name) || EMPLOYER_OFFICE.test(name))));
const agencyName = (name) => (STAFFING_NAME.test(name) && !govRecruiter(name) && !ownEmployer(name)) || (PERSONNEL_NAME.test(name) && !PUBLIC_BODY.test(name));
const AGENCY_SELF = /\b(staffing (?:agency|firm)|we are a (?:staffing|recruiting) (?:agency|firm))\b/i;
// "For one of our clients' projects" is client work a consulting firm staffs, not a hire for the client, unless a hiring
// verb leads straight into it: "We are recruiting for one of our clients' projects" fills a job for that client.
const CLIENT_ROLE = /\b(on behalf of (?:a|one of our) clients?|on behalf of our client\b(?!s)|our client,? (?:a|an|is)\b|(?:recruit(?:ing|s)?|hir(?:e|es|ing)|seek(?:s|ing)?|looking|search(?:es|ing)?) for (?:a|one of) our clients?(?=['\u2019])|for (?:a|one of) our clients?(?!['\u2019]s?\s+(?:projects?|engagements?|initiatives?|accounts?|portfolios?|campaigns?|cases?|matters?)\b)|partner(?:ing|s)? with (?:our|a) client|represent(?:ing|s)? (?:our|a) client)\b/i;
// An unnamed client is an agency's only in a sentence that fills a job for it: consulting firms staff interns on
// projects "for one of our clients" and "work on behalf of a client" too. "To find" fills a job only before a person
// ("to find a Data Analyst Intern", "to find top talent"); consultants "partner with a client to find new growth
// opportunities" or "ways to cut costs".
const HIRING_FOR = /\b(hiring|hire|seek(?:s|ing)?|looking for|recruit(?:s|ing)?|search(?:ing)? for|to fill|to find (?:(?:a|an|the|our|their|top|qualified|great|strong)\s+)?(?:[\w-]+\s+){0,3}?(?:interns?|candidates?|talent|hires?|analysts?|engineers?|developers?|associates?|assistants?|specialists?|coordinators?|managers?|professionals?|staff|employees?|people)\b|(?:has|have) an? (?:opening|immediate need|need for)|direct[- ]hire|contract[- ]to[- ]hire|(?:position|role|opening|job) is (?:for|with))\b/i;
// "Our client is a growing healthcare company located in Boston" and "our client, a Fortune 500 company" introduce the
// employer the agency hires for. Without a hiring verb the sentence must also place that employer or name an opening
// ("located in", "based in", "a position", "candidates"): consulting firms write "our client is a Fortune 500 bank;
// interns build their data models" and "our client, a top-10 insurer, relies on our analysts". A sentence that tells
// consulting work ("our interns helped our client, a global retailer, redesign its supply chain") never counts.
const CLIENT_INTRO = /\bour client(?: is|,) an?\b/i;
const CLIENT_EMPLOYER = /\b(?:located|based|headquartered) in\b|\bwith offices in\b|\b(?:position|role|opening|vacancy|vacancies|candidates?)\b/i;
const CONSULTING = /\b(staffed|projects?|engagements?|helped|help(?:s|ing)?|redesign\w*|deliver\w*|consult\w*|advis\w*|work(?:s|ed|ing)? (?:on|with|for))\b/i;
// A hiring verb fills a job for the client only when it hires for it: the client right after the hiring phrase and its
// object ("hiring a Data Analyst Intern for our client", "recruiting on behalf of one of our clients"), or the client as
// the hiring subject or partner ("Our client, a leading bank, is seeking", "partnering with our client, a Fortune 500
// company, to find"). A work verb between them makes the hire the firm's own staff for client work: "seeking an intern
// to support our client", "hiring analysts to work on behalf of a client", "a law clerk to assist in representing our
// client". Any verb in that infinitive is work ("to build dashboards", "to embed with", "to analyze data for our
// client") except one that fills the job itself ("to join", "to fill", "to be placed with"). "Our client ... is
// launching a campaign and we are looking for a PR intern" hires for the firm.
const CLIENT_WORK = /\bto\s+(?!(?:join|fill|find|hire|recruit|staff|be|start|begin)\b)[a-z]+\b|\b(?:working|supporting|assisting|serving|helping|representing|advising|consulting)\b/i;
// Between the client and a later hiring verb: an appositive, then the client or a fronted "On behalf of our client, (a
// leading insurer,) we are" as the subject, an adverb, and "looking to", "asked us to" or "retained us to": "Our client,
// a Fortune 500 manufacturer, is looking to hire", "For our client, a global bank, we are seeking", "Our client, a Big
// Four accounting firm, has asked us to find", "retained by our client, a national law firm, to recruit".
const CLIENT_SUBJECT = /^,?\s*(?:(?:an?|the)\s+)?(?:[^,;.:]{0,60}(?:,|\band\b)\s*)?(?:(?:we|i)(?:'re|\s+are|\s+am|\s+have)?\s+)?(?:(?:is|are|has|have|was|were)\s+)?(?:(?:currently|now|actively|also)\s+)?(?:looking to|(?:asked|retained|engaged) us(?:\s+to)?|to)?\s*$/i;
// Only the nearest hire on each side of a client is read, within CLIENT_GAP characters: a farther hire before it has the
// nearer one's words in between too, and CLIENT_SUBJECT is short. A sentence of thousands of hires stays linear.
const CLIENT_GAP = 200;
const CLIENT_ROLE_ALL = new RegExp(CLIENT_ROLE.source, 'gi');
const HIRING_FOR_ALL = new RegExp(HIRING_FOR.source, 'gi');
const hiresForClient = (s) => {
  const hires = [...s.matchAll(HIRING_FOR_ALL)];
  let next = 0;
  for (const c of s.matchAll(CLIENT_ROLE_ALL)) {
    while (next < hires.length && hires[next].index <= c.index) next++;
    const before = hires[next - 1];
    const after = hires[next];
    const clientEnd = c.index + c[0].length;
    if (before && clientEnd - before.index <= CLIENT_GAP && !CLIENT_WORK.test(s.slice(before.index + before[0].length, clientEnd))) return true;
    if (after && after.index - clientEnd <= CLIENT_GAP && CLIENT_SUBJECT.test(s.slice(clientEnd, after.index))) return true;
  }
  return false;
};
const clientHire = (text) => sentences(text).some((s) => CLIENT_ROLE.test(s) && (hiresForClient(s) || (CLIENT_INTRO.test(s) && CLIENT_EMPLOYER.test(s) && !CONSULTING.test(s))));
export const staffingAgency = (company, text) => (agencyName(String(company ?? '').trim()) ? `company name reads as an agency (${oneLine(company, 60)})` : AGENCY_SELF.test(text ?? '') || clientHire(text) ? 'posted by an agency for an unnamed client' : null);

const NO_SPONSOR = /\b(?:unable to|cannot|can ?not|will not|won't|does not|do not|not able to|no longer)\s+(?:provide |offer |support )?(?:visa |immigration |employment )?sponsor\w*|\bwithout (?:the need for )?(?:current or future |now or in the future )?(?:visa |employer |company )?sponsorship\b|\bno (?:visa |immigration )?sponsorship\b|\bsponsorship (?:is )?not (?:available|provided|offered)\b/i;
export const refusesSponsorship = (text) => NO_SPONSOR.test(text ?? '');
// A refusal is clear only when it is a blanket one ("We do not sponsor visas", "must be authorized to work without
// sponsorship now or in the future") and the posting names no student visa route. A refusal sentence that names one visa
// type ("unable to sponsor H-1B visas") limits it to that type, and a posting that names CPT, OPT, STEM OPT, F-1, J-1 or
// a student visa (also spelled out: "Optional Practical Training", "international students") may still take a student on
// one of them; both go to the model. CPT and OPT count only in capitals, so
// "opt in" names no route.
const NAMED_VISA = /\b(?:h-?1-?b|h1|tn|o-?1|l-?1|e-?3|green cards?|permanent residen\w*)\b/i;
const STUDENT_VISA = /\b(?:STEM\s+)?OPT\b|\bCPT\b/;
const STUDENT_ROUTE = /\b[fj]-?1\b|\bstudent visas?\b|\bstudents? on (?:an? )?(?:[fj]-?1|student|opt|cpt)\b|\b(?:optional|curricular) practical training\b|\binternational students?\b/i;
export const blanketSponsorRefusal = (text) => {
  const t = String(text ?? '');
  const refusals = sentences(t).filter((s) => NO_SPONSOR.test(s));
  return refusals.length > 0 && !refusals.some((s) => NAMED_VISA.test(s)) && !STUDENT_VISA.test(t) && !STUDENT_ROUTE.test(t);
};

// Work authorization the user may not be able to meet: a security clearance (held, eligible for or able to obtain) or US
// citizenship, asked in a sentence that does not only prefer it or say it is not needed.
const CLEARANCE_NEED = /\b(?:(?:active|current|existing)\s+)?(?:secret|top secret|ts\/sci|ts|security|government|federal|dod|public trust)\s+clearance\b|\bclearance (?:eligibility|is required|required)\b|\b(?:able|ability) to (?:obtain|maintain|hold) (?:an? )?(?:\w+ ){0,2}clearance\b|\beligib\w* (?:for|to obtain) (?:an? )?(?:\w+ ){0,2}clearance\b/i;
const CITIZEN_NEED = /\b(?:must|required to|need to|have to) be (?:an? )?u\.?s\.? citizens?\b|\bu\.?s\.? citizenship (?:is )?(?:required|is a requirement|needed|mandatory)\b|\brequires? (?:active )?u\.?s\.? citizenship\b|\bu\.?s\.? citizens? only\b|\bonly (?:open to )?u\.?s\.? citizens\b|\bopen (?:only )?to u\.?s\.? citizens\b/i;
const NOT_REQUIRED = /\b(preferred|a plus|nice to have|bonus|ideally|desired|not required)\b/i;
// A sentence that says the requirement does not apply: "does not require", "do not need to be", "no ... needed",
// "not necessary".
const NEGATED = /\b(?:do(?:es)?|will) not (?:require|need)\b|\b(?:don't|doesn't|won't) (?:require|need)\b|\bnot (?:needed|necessary)\b|\bno\b[^.;\n]{0,40}\b(?:is |are )?(?:needed|required|necessary)\b/i;
// The work-authorization requirement a posting states, as { clearance, citizen } flags.
export function workAuthNeeds(text) {
  const need = { clearance: false, citizen: false };
  // "U.S." ends no sentence.
  for (const s of String(text ?? '').split(/(?<=[.!?;])(?<!\b[A-Za-z]\.[A-Za-z]\.)\s+|\n+/)) {
    // Per clause, so "No visa sponsorship, US citizenship required" or "clearance required and does not require
    // relocation" keep the requirement while the negated clause beside it is skipped.
    for (const c of s.split(/,|\s+(?:and|but)\s+/i)) {
      if (NOT_REQUIRED.test(c) || NEGATED.test(c)) continue;
      if (CLEARANCE_NEED.test(c)) need.clearance = true;
      if (CITIZEN_NEED.test(c)) need.citizen = true;
    }
  }
  return need;
}

const LANGS = 'german|french|spanish|japanese|mandarin|chinese|korean|portuguese|italian|dutch|arabic|hindi|russian|polish|hebrew|turkish|vietnamese|cantonese|swedish|danish|norwegian|finnish|czech|greek|thai|indonesian|ukrainian';
// The requirement word and the language share a sentence part up to . ; or a line break. A comma does not end the gap,
// so a list or an aside still counts ("Must be fluent in English, Spanish, and Portuguese", "fluency (written, verbal)
// in Korean"); "Fluency in English required, Spanish a plus" asks for no Spanish because the test at the language's own
// clause below clears it.
const LANG_NEED = new RegExp(`\\b(?:fluen(?:t|cy)|native[- ](?:level|speaker)|proficien\\w*|business[- ]level|bilingual)\\b[^.;\\n]{0,40}?\\b(${LANGS})\\b|\\b(${LANGS})\\b[^.;\\n]{0,20}?\\b(?:fluency|fluent|proficiency|required|is a must)\\b`, 'gi');
// A language that is welcomed ("encouraged to apply", "is an asset", "a strong plus") or taught on the job ("we offer
// Spanish proficiency classes") is not asked for.
const PREFERRED = /\b(preferred|a plus|nice to have|bonus|ideally|desired|helpful|advantage|encouraged|welcomed?|an asset|(?:a |an )?(?:strong|big|huge|definite) plus)\b|\b(?:offer|provide)s?\b[^.;\n]{0,40}\b(?:classes|courses|lessons|training)\b/i;
// A welcome word elsewhere in the sentence does not soften a requirement its own clause states: "Fluency in Spanish
// required, and all candidates are encouraged to apply", "Must be fluent in Spanish, and we provide on-the-job
// training", "Spanish fluency required - an asset to our team". "Fluency in Spanish, while not required, is a plus"
// states none. The clause is the language's own: "Must be fluent in English and Spanish is a plus" asks for no Spanish,
// since "and" before a new subject ("and Spanish is") starts a clause; "Must be bilingual in Spanish and English" does.
// A requirement for some roles only ("required for client-facing roles - a big plus for all others") is no
// requirement of the posting.
const HARD_NEED = /\b(required|must|is a must|mandatory)\b/i;
const SOME_ROLES = /\brequired (?:for|in) (?:some |certain )?(?:[\w-]+\s+){0,2}?(?:roles|positions|teams|locations)\b/i;
// A parenthetical that names a language starts that language's own clause: "Spanish required (French not required)".
// The clause is read from a window around the language, so a sentence of thousands of words stays linear.
const ANY_LANG = new RegExp(`\\b(?:english|${LANGS})\\b`, 'i');
const LANG_PAREN = new RegExp(`\\((?=[^()]{0,120}\\b(?:english|${LANGS})\\b)`, 'i');
const CLAUSE_WINDOW = 300;
const CLAUSE_CUT = new RegExp(`,|;|\\s[-\u2013\u2014]\\s|\\s(?:and|but|while|whereas)\\s(?=[\\w/-]+\\s+(?:is|are)\\b)|${LANG_PAREN.source}`, 'gi');
const clauseAt = (whole, pos) => {
  const lo = Math.max(0, pos - CLAUSE_WINDOW);
  const s = whole.slice(lo, pos + CLAUSE_WINDOW);
  const at = pos - lo;
  let from = 0;
  for (const m of s.matchAll(CLAUSE_CUT)) {
    if (m.index >= at) return s.slice(from, m.index);
    from = m.index + m[0].length;
  }
  return s.slice(from);
};
const NOT_NEEDED = /\bnot (?:required|mandatory|a must)\b/i;
const hardClause = (c) => HARD_NEED.test(c) && !NOT_NEEDED.test(c) && !SOME_ROLES.test(c);
// The qualifier nearest after a language decides first: the first "required", "preferred" or "not required" word
// between the language and the next language or clause end, a parenthetical counting as part of the language before
// it. "Fluent English required (Spanish preferred)", "Fluent in English (required) and Spanish (preferred)" and
// "English proficiency required and Spanish proficiency is a plus" prefer Spanish; "Fluency in Spanish (required) and
// Portuguese (preferred)" requires Spanish. With no qualifier after it, the clause rules below decide.
const QUALIFIER = new RegExp(`(${NOT_NEEDED.source})|(${HARD_NEED.source})|(${PREFERRED.source})`, 'i');
// A parenthetical that names another language ends the stretch ("Must be fluent in Spanish (a plus if you also speak
// Portuguese)"). The stretch is read from a bounded window with bounded parentheticals, so an unclosed "(" in untrusted
// text costs no rescan of the rest of the sentence.
const STRETCH_END = new RegExp(`[,;.\\n]|\\b(?:english|${LANGS})\\b`, 'i');
const softAfter = (s, at, len) => {
  const rest = s.slice(at + len, at + len + CLAUSE_WINDOW).replace(/\([^()]{0,120}\)/g, (p) => (ANY_LANG.test(p) ? `,${p}` : p.replace(/[,;]/g, ' ')));
  const stretch = rest.split(STRETCH_END)[0];
  const q = QUALIFIER.exec(stretch);
  return Boolean(q) && !q[2];
};
// "Bilingual Spanish-speaking community programs" describes the people served, not a requirement, unless a hard word
// governs the clause ("Must be bilingual to serve our Spanish-speaking clients").
const SPEAKING_NOUN = /^[- ]speaking\s+(?!(?:is|are|required|preferred)\b)[a-z]/i;
// A language used as an adjective for the people or places served ("partners with our French and Italian offices",
// "serve our Korean community members") asks for no language, unless a hard word governs the clause.
const LANG_WORD = `\\b(?:english|${LANGS})\\b`;
const LANG_JOIN = String.raw`(?:\s*,\s*(?:and\s+|or\s+)?|\s+(?:and|or)\s+|\s*\/\s*)`;
// A language right after its fluency word ("Business-level Japanese client communication", "Fluent Spanish patient
// communication") is the language asked for, whatever noun follows it.
const CUE_THEN_LANG = /^(?:fluen(?:t|cy)|native[- ](?:level|speaker)|proficien\w*|business[- ]level|bilingual)(?:\s+(?:in|of|with))?\s+$/i;
const SERVED_NOUN = new RegExp(`^(?:${LANG_JOIN}${LANG_WORD})*\\s+(?:(?!(?:with|for|to|and|or|in|at|of|by|is|are)\\b)[a-z-]+\\s+)?(?:offices?|teams?|subsidiar(?:y|ies)|headquarters|branch(?:es)?|communit(?:y|ies)|markets?|clients?|customers?|patients?|families|populations?|residents?|partners?|colleagues|counterparts|affiliates?|operations|region)\\b`, 'i');
// "Must be fluent in English or Spanish", "Fluency in at least one of: Spanish, French, Portuguese, or Mandarin": a list
// of languages joined by "or" accepts any one of them. The list is read from a window around the language. A list with
// both words is read as choices: "English and Spanish or Portuguese" asks for English and one of the other two;
// "English and Spanish, or English and French" (a comma before "or" with "and" on both sides) asks for one whole pair.
const LANG_LIST = new RegExp(`${LANG_WORD}(?:${LANG_JOIN}${LANG_WORD})*`, 'gi');
const LANG_WORD_ALL = new RegExp(LANG_WORD, 'gi');
const langsOf = (part) => (part.match(LANG_WORD_ALL) ?? []).map(lower);
// Whether the user's languages (have) meet the list holding the language at `at`, so it asks for nothing more.
const orOptions = (s, at, have) => {
  const lo = Math.max(0, at - CLAUSE_WINDOW);
  for (const m of s.slice(lo, at + CLAUSE_WINDOW).matchAll(LANG_LIST)) {
    if (m.index > at - lo) break;
    if (at - lo >= m.index + m[0].length) continue;
    const list = m[0];
    if (!/\bor\b/i.test(list)) return false;
    if (!/\band\b/i.test(list)) return langsOf(list).some((l) => have.has(l));
    const pairs = list.split(/\s*,\s*or\s+/i);
    if (pairs.length > 1 && pairs.every((p) => /\band\b/i.test(p))) return pairs.some((p) => langsOf(p).every((l) => have.has(l)));
    const word = lower(s.slice(at).match(LANG_WORD_ALL)?.[0] ?? '');
    const group = list.split(/\s*,?\s*\band\s+/i).find((g) => langsOf(g).includes(word)) ?? '';
    return langsOf(group).length > 1 && langsOf(group).some((l) => have.has(l));
  }
  return false;
};
// The first language a requirement sentence asks for that the user does not speak, or null.
export function missingLanguage(text, spoken = ['english']) {
  const have = new Set(spoken.map(lower));
  // "We are a bilingual (English/French) workplace; French is not required": a language any part of the sentence calls
  // not required is not asked for. The "not required" must follow that language with no comma, semicolon or other
  // language between them, so "Spanish required, Portuguese not required" still asks for Spanish. Read once per language.
  const whole = String(text ?? '').split(/(?<=[.!?])\s+|\n+/);
  const notNeededSeen = new Map();
  const notNeeded = (lang) => {
    const key = lower(lang);
    if (!notNeededSeen.has(key)) {
      const re = new RegExp(`\\b${lang}\\b(?:(?!\\b(?:english|${LANGS})\\b)[^.!?\\n,;]){0,30}?${NOT_NEEDED.source}`, 'i');
      notNeededSeen.set(key, whole.some((w) => re.test(w)));
    }
    return notNeededSeen.get(key);
  };
  for (const s of sentences(text)) {
    let preferred = null;
    for (const m of s.matchAll(LANG_NEED)) {
      // A language is a proper noun: "an eye for polish" asks for no language.
      if (!/^[A-Z]/.test(m[1] ?? m[2])) continue;
      // The clause that holds the language, not the one where the requirement word starts.
      const at = m.index + m[0].search(new RegExp(`\\b${m[1] ?? m[2]}\\b`));
      // "Spanish not required" asks for nothing, welcome word or not.
      const clause = clauseAt(s, at);
      preferred ??= PREFERRED.test(s);
      if (NOT_NEEDED.test(clause) || (preferred && !hardClause(clause))) continue;
      const word = m[1] ?? m[2];
      const next = s.slice(at + word.length, at + word.length + 120);
      const served = SPEAKING_NOUN.test(next) || (SERVED_NOUN.test(next) && !(m[1] && CUE_THEN_LANG.test(s.slice(m.index, at))));
      if (softAfter(s, at, word.length) || notNeeded(word) || (served && !HARD_NEED.test(clause))) continue;
      if (orOptions(s, at, have)) continue;
      const lang = lower(word);
      if (!have.has(lang)) return lang;
    }
  }
  return null;
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12, spring: 5, summer: 8, fall: 12, autumn: 12, winter: 12 };
const WHEN = String.raw`(?:(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|spring|summer|fall|autumn|winter)[a-z]*\.?,?\s+)?(20\d\d)`;
const GRAD_RANGE = new RegExp(`\\bgraduat\\w*[^.;\\n]{0,40}?\\b(?:between|from)\\s+${WHEN}\\s+(?:and|to|-|–)\\s+${WHEN}`, 'i');
// A cue ("class of", "graduating in", "graduation date of"), then one date or a list of them ("December 2026 or May
// 2027", "2026, 2027 and 2028"), then an optional open end ("or later", "or after") or the end of a range ("through
// Spring 2027", "December 2026 - May 2027", "class of 2026-2027").
const DATE_LIST = String.raw`${WHEN}(?:\s*(?:,\s*(?:and\s+|or\s+)?|\/|&|\s(?:and|or)\s)\s*${WHEN})*`;
const GRAD_BY = new RegExp(String.raw`\b(?:class(?:es)? of|graduating (?<by1>in|by)|graduation (?:date )?(?<by2>in|by|of)|expected to graduate (?<by3>in|by))\s+(?<dates>${DATE_LIST})(?:(?<later>\s*,?\s*(?:or|and) (?:later|after|beyond))\b|(?:\s+(?:through|thru|until|to)\s+|(?<dash>\s*[-\u2013]\s*))(?<end>${WHEN}))?`, 'gi');
// After a dash, an earlier date, or a season of the same or an earlier year after a bare class year, is the internship
// term, not the end of a range: "Class of 2027 - Summer 2026" and "graduating in May 2027 - June 2026 start date" ask for
// the 2027 class. A season in a later year ends a range: "graduating in 2026 - Fall 2027" holds May 2027.
const SEASON = /^(?:spring|summer|fall|autumn|winter)/i;
// A season followed by "start" is the start term whatever its year: "Class of 2026 - Spring 2027 start" asks for the 2026
// class (QR3-11).
const START_AFTER = /^\s*start\b/i;
const termAfterDash = (at, end, after) =>
  ym(end.mon ?? 'dec', end.year) < ym(at.mon ?? 'jan', at.year) || (!at.mon && SEASON.test(end.mon ?? '') && (end.year <= at.year || START_AFTER.test(after)));
// "Class of 2026 Summer Analysts", "our Class of 2025 intern cohort" and "Class of 2024 analysts" name a program's own
// cohort or its alumni, not the graduation year the posting asks for: banks call the 2026 summer class the students who
// graduate in 2027.
const COHORT_AFTER = /^\s*[-\u2013]?\s*(?:summer|fall|autumn|winter|spring|intern\w*|analysts?|associates?|fellows?|cohorts?|scholars?|hires|alumni|program\w*)\b/i;
// "Students graduating in 2026 are not eligible" and "not open to students graduating in 2026" exclude those dates; the
// posting invites the rest. Read from a short window on each side, so a long posting stays linear. The date must be the
// subject of the negation: a clause break, a "but", an "eligible" or "welcome" word, or a narrower group ("students who
// already accepted a return offer", "with prior internships") between them makes it about other people, as in "Students
// graduating in 2027 are eligible, but former interns are not eligible". "Except" excludes only the graduates right
// after it ("except students graduating in 2027"), never another group ("all majors except nursing, graduating in 2027").
const EXCLUDED_AFTER = /^([^.;!?\n]{0,60}?)\b(?:(?:are|is) not eligible|ineligible|(?:will )?not be considered|need not apply|cannot apply|(?:are|is) excluded)\b/i;
// A bracketed month or season list right after the date ("graduating in 2027 (May or December) are not eligible") and
// "for any" or "for all" ("graduating in 2027 for any program") still name the same graduates.
const NOT_THE_SUBJECT = /[,:()]|\b(?:but|and|eligible|welcome|open|invited|encouraged|who|that|which|whose|with|without|if|unless|already|for(?!\s+(?:any|all|every|each)\b))\b/i;
const MONTH_WORD = String.raw`(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|spring|summer|fall|autumn|winter)[a-z]*\b\.?`;
const MONTH_LIST = new RegExp(String.raw`^\s*\(\s*${MONTH_WORD}(?:(?:\s*[,/&]\s*|\s+)(?:(?:or|and)\s+)?${MONTH_WORD})*\s*\)`, 'i');
// A bracketed list excludes the graduates of those months only: "graduating in 2027 (December) are not eligible" keeps
// a May 2027 student (QR3-7). A season covers its three months.
const MONTH_WORD_ALL = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|spring|summer|fall|autumn|winter)[a-z]*/gi;
const SEASON_MONTHS = { spring: [3, 4, 5], summer: [6, 7, 8], fall: [9, 10, 11], autumn: [9, 10, 11], winter: [12, 1, 2] };
const listMonths = (list) => [...list.matchAll(MONTH_WORD_ALL)].flatMap((w) => SEASON_MONTHS[lower(w[1])] ?? [MONTHS[lower(w[1])]]);
const EXCLUDED_BEFORE = /\b(?:not (?:open|available|eligible) (?:to|for)\b([^.;!?\n,]{0,40})|(?:except(?:ing)?|exclud\w*)(\s+(?:for\s+)?(?:(?:those|students|candidates|applicants|anyone)(?:\s+who\s+(?:are|will be))?\s+)?))$/i;
// The months an exclusion right after the date names: null for none, [] for every month of the year.
const excludedAfter = (s) => {
  const list = MONTH_LIST.exec(s);
  const m = EXCLUDED_AFTER.exec(list ? s.slice(list[0].length) : s);
  if (!m || NOT_THE_SUBJECT.test(m[1])) return null;
  return list ? listMonths(list[0]) : [];
};
const excludedBefore = (s) => {
  const m = EXCLUDED_BEFORE.exec(s);
  return Boolean(m) && !/\b(?:but|and|eligible|welcome|open)\b/i.test(m[1] ?? '');
};
const WHEN_ALL = new RegExp(WHEN, 'gi');
const ym = (mon, year) => Number(year) * 100 + (MONTHS[lower(mon).slice(0, 3)] ?? MONTHS[lower(mon)] ?? 6);
const ymText = (v) => `${Math.floor(v / 100)}-${String(v % 100).padStart(2, '0')}`;
const datesIn = (s) => [...String(s ?? '').matchAll(WHEN_ALL)].map((d) => ({ mon: d[1], year: Number(d[2]) }));
// Whether the user's graduation (YYYY-MM) falls outside the window a posting states; null when the posting states none.
// A range is inclusive, whether "between ... and ..." or "in ... through ...". "by June 2027" is an upper bound and
// "December 2026 or later" a lower bound, month-accurate when the month is named. "class of 2027" and "graduating in May
// 2027" count by year, and a list of class years or dates matches any of them. A cohort or alumni class year states no
// window, and an excluded year fails only a user graduating in it.
export function gradOutside(text, grad) {
  if (!/^\d{4}-\d{2}$/.test(grad ?? '')) return null;
  const mine = Number(grad.slice(0, 4)) * 100 + Number(grad.slice(5, 7));
  const all = String(text ?? '');
  const range = GRAD_RANGE.exec(all);
  if (range) {
    const from = ym(range[1] ?? 'jan', range[2]);
    const to = ym(range[3] ?? 'dec', range[4]);
    return mine < from || mine > to ? `graduation window ${range[2]} to ${range[4]}` : null;
  }
  const stated = [];
  const excluded = [];
  for (const m of all.matchAll(GRAD_BY)) {
    const g = m.groups;
    const end = m.index + m[0].length;
    if (COHORT_AFTER.test(all.slice(end, end + 40))) continue;
    const dates = datesIn(g.dates);
    const months = excludedAfter(all.slice(end, end + 120)) ?? (excludedBefore(all.slice(Math.max(0, m.index - 80), m.index)) ? [] : null);
    if (months) {
      excluded.push(...dates.map((d) => ({ year: d.year, months })));
      continue;
    }
    const last = g.end && !(g.dash && termAfterDash(dates[0], datesIn(g.end)[0], all.slice(end, end + 20))) ? datesIn(g.end)[0] : null;
    const kind = last ? 'range' : g.later ? 'from' : lower(g.by1 ?? g.by2 ?? g.by3) === 'by' ? 'by' : 'in';
    stated.push({ kind, at: dates[0], dates, end: last });
  }
  // An exclusion fails only the years it names; it states no window for the others.
  const year = Math.floor(mine / 100);
  if (excluded.some((e) => e.year === year && (!e.months.length || e.months.includes(mine % 100)))) return `graduating ${year} not eligible`;
  if (!stated.length) return null;
  const fits = (d) => {
    if (d.kind === 'by') return mine <= (d.at.mon ? ym(d.at.mon, d.at.year) : d.at.year * 100 + 12);
    if (d.kind === 'from') return mine >= (d.at.mon ? ym(d.at.mon, d.at.year) : d.at.year * 100 + 1);
    if (d.kind === 'range') return mine >= ym(d.at.mon ?? 'jan', d.at.year) && mine <= ym(d.end.mon ?? 'dec', d.end.year);
    return d.dates.some((x) => year === x.year);
  };
  if (stated.some(fits)) return null;
  const bound = stated.find((d) => d.kind === 'by');
  if (bound) return `graduating by ${bound.at.mon ? ymText(ym(bound.at.mon, bound.at.year)) : bound.at.year}`;
  const from = stated.find((d) => d.kind === 'from');
  if (from) return `graduating ${from.at.mon ? ymText(ym(from.at.mon, from.at.year)) : from.at.year} or later`;
  const span = stated.find((d) => d.kind === 'range');
  if (span) return `graduation window ${span.at.year} to ${span.end.year}`;
  return `graduating class ${[...new Set(stated.flatMap((d) => d.dates.map((x) => x.year)))].join(' or ')}`;
}

// Title words above the level the user targets. Only checked when the user sets maxSeniority to 'entry'.
// Words read in context: "staff" is senior only before an engineering title (Staff Accountant and Staff Nurse are entry
// roles), "manager" with student or early-career wording (associate, intern, co-op, new grad, rotational) is entry, and
// a bare "lead" (Lead Generation) is not a lead title. A nurse manager runs a hospital unit, whatever program it names.
// "University" and "graduate" count only where they name the candidate (University Graduate, graduate scheme), so a
// University Recruiting Manager or a Graduate Admissions Manager, who run programs for students, stays a manager title.
// The prefilter and the github-lists eligibility read titles by these same rules, so neither drops an entry role this keeps.
const ROLE = String.raw`(?:software |data |ml |machine learning |research |security |platform |backend |frontend |full[- ]?stack )?(?:engineer|scientist|developer|architect|designer|analyst)`;
export const STAFF_TITLE = new RegExp(`\\bstaff ${ROLE}`, 'i');
export const MANAGER_TITLE = /\bnurse manager\b|^(?!.*\b(associate|assistant|junior|jr\.?|intern(ship)?|trainee|apm|co-?op|new[ -]?grad(uate)?|university grad(uate)?|grad(uate)? (scheme|programme|rotation)|rotational)\b).*\bmanager\b/i;
export const LEAD_TITLE = new RegExp(`\\b(tech lead|team lead|technical lead(?:er)?|lead ${ROLE})\\b`, 'i');
// A level ladder counts only after an engineering or analyst word or "level", never after "grade" (Grade 4 Teacher is a
// school grade) and never as a bare numeral (Staff Nurse III, Pharmacy Technician II). A roman level may follow its
// tech role word through a separator ("SDE III", "Software Engineer, III", "Software Engineer - II", "Member of
// Technical Staff III"); a digit must follow directly, so "Software Engineer, 4 month co-op" is no level. A level that
// names a hospital unit (Level 3 NICU, Level II Trauma) is the unit's acuity, not the job's seniority. The prefilter
// fails level II without new-grad wording by LEVEL_II_TITLE. A roman numeral joined by "&" or by "-" to another roman
// numeral is a name, not a level: V&V and IV&V (verification and validation), II-VI and III-V (semiconductor materials).
const UNIT_LEVEL = String.raw`(?!\s*(?:nicu|picu|icu|trauma|nursery|neonatal|care unit)\b)`;
const TECH_ROLE = String.raw`(?:engineer|developer|analyst|scientist|programmer|administrator|sde|swe|sdet|mts|technical staff)`;
const NOT_A_LEVEL = String.raw`(?!&\w|-vi{0,3}\b)`;
const ladder = (roman, digit) => new RegExp(String.raw`\b(?:${TECH_ROLE}(?:\W{0,3}(?:${roman})${NOT_A_LEVEL}|\s*(?:${digit}))|level\s*(?:(?:${roman})${NOT_A_LEVEL}|${digit}))\b${UNIT_LEVEL}`, 'i');
export const LEVEL_III_TITLE = ladder('iii|iv|v', '3|4|5');
export const LEVEL_II_TITLE = ladder('ii', '2');
const ABOVE_ENTRY = [
  [/\b(senior|sr\.?|principal|distinguished|director|head of|vice president|vp)\b/i, 'senior title'],
  [STAFF_TITLE, 'senior title'],
  [MANAGER_TITLE, 'manager title'],
  [LEAD_TITLE, 'lead title'],
  [LEVEL_III_TITLE, 'level III+'],
];
// Level words that name an office, a group or a client population rather than the job's level: Principal Investing and
// a Principal Finance Group (a bank's own-capital desk), the Office of the Director, Senior Services, Senior Living and
// Senior Care (care for older adults), Senior Leadership (a client group). A Director of Photography or a Chief of Staff
// with student wording in the title is that internship. unrankedTitle blanks them so the level rules here and in both
// prefilters read only the words that rank the job.
// "Principal Credit Analyst" and "Principal Finance Manager" are senior bank titles, so principal before credit or
// finance is blanked only before a group noun ("Principal Finance Group") or in a title with a student word.
const NOT_A_RANK = /\bsenior(?=\s+(?:services|living|care|citizens?|centers?|housing|leadership)\b)|\bprincipal(?=\s+(?:investing|investments?|strategies|(?:finance|credit)\s+(?:group|team|desk|division)))\b|\boffice of the (?:director|chief|head)\b/gi;
const PRINCIPAL_DESK = /\bprincipal(?=\s+(?:finance|credit)\b)/gi;
const STUDENT_WORD = /\b(intern(ship)?s?|co-?ops?|extern(ship)?s?|trainee|student|fellow(ship)?|apprentice(ship)?)\b/i;
const STUDENT_ROLE_NAME = /\b(director of photography|chief of staff)\b/gi;
// In a title with a student word, "senior" can be the student's school year ("rising senior", "Senior Year Co-op",
// "Senior Undergraduate", "Senior Nursing Student Extern"), a level word can name a fundraising program ("Principal
// Gifts", "Principal Giving") or the office the student supports ("Assistant to the Director", "Executive Director
// Office"), and a level word after a separator that follows the student word names the team ("Summer Intern, Senior
// Product Analytics", "Engineering Intern - Team Lead Tools"). "Senior Intern Coordinator" and "Team Lead, Intern
// Program" keep their level: it comes before the student word.
const STUDENT_YEAR = /\brising\s+senior\b|\bsenior(?=\s+(?:year|undergrad(?:uate)?s?|standing|nursing\s+student|student\s+nurse|nurse\s+(?:extern|intern))\b)/gi;
const STUDENT_PROGRAM = /\bprincipal(?=\s+(?:gifts?|giving|donors?)\b)|\b(?:assistant|aide) to the (?:executive\s+)?(?:director|president|chief|ceo|head|vice president|vp)\b|\b(?:executive\s+)?(?:director|president|chief|ceo)(?:'s)?\s+office\b/gi;
const TEAM_TAIL = new RegExp(`(${STUDENT_WORD.source}\\s*(?:,|\\s[-\u2013\u2014]|:|\\|))(.*)$`, 'i');
const TAIL_RANK = /\b(?:senior|sr\.?|principal|lead|director|head of)\b/gi;
// A level word that starts a role after the separator ranks the job, and the student word before it names the
// department: "Early Careers & Internships - Senior Recruiter", "Co-op - Director of Engineering", "Fellowship - Senior
// Fellow", "Student Intern - Senior Software Engineer".
const TAIL_ROLE = /\b(?:(?:director|head) of\b|(?:senior|sr\.?|principal|lead|director|head)(?:\s+[\w&/-]+){0,3}?\s+(?:recruiters?|engineers?|developers?|scientists?|analysts?|designers?|architects?|managers?|directors?|fellows?|officers?|counsel|consultants?|specialists?|advisors?|associates?|accountants?|researchers?|programmers?|administrators?|coordinators?|nurses?|teachers?|instructors?|editors?|writers?|producers?|attorneys?|partners?)\b)/i;
export function unrankedTitle(title) {
  const t = String(title ?? '').replace(NOT_A_RANK, 'x');
  if (!STUDENT_WORD.test(t)) return t;
  const u = t.replace(STUDENT_ROLE_NAME, 'x').replace(PRINCIPAL_DESK, 'x').replace(STUDENT_YEAR, 'x').replace(STUDENT_PROGRAM, 'x');
  const team = TEAM_TAIL.exec(u);
  return team && !TAIL_ROLE.test(team.at(-1)) ? u.slice(0, team.index + team[1].length) + team.at(-1).replace(TAIL_RANK, 'x') : u;
}
export function seniorityAbove(title, maxSeniority) {
  if (maxSeniority !== 'entry') return null;
  const t = unrankedTitle(title);
  for (const [re, why] of ABOVE_ENTRY) if (re.test(t)) return why;
  return null;
}

// In the location cell a bare "remote" is the work mode ("Remote", "Remote - US"). In the job text it is one only where it
// describes the work: "remote patient monitoring", "remote sensing" and a "remote-first" company story name none.
const REMOTE_PLACE = /\bremote\b/i;
const REMOTE = /\b(fully remote|100% remote|work(?:ing)? from home|work(?:ing)? remotely|remote (?:role|position|job|opportunity|work|working|employees?|eligible|option|internship|co-?op|program)|(?:role|position|job|internship|co-?op|program) is (?:fully |100% )?remote|remote in the (?:us|usa|united states|uk|united kingdom)|location:?\s*remote|remote\s*(?:\(|-|–|,)\s*(?:us|usa|united states|anywhere))\b/i;
// A cell that lists an office beside remote ("New York, NY or Remote", "Remote; New York, NY", "San Francisco, CA /
// Remote (US)") or calls remote an option of an office ("Chicago, IL (Remote-friendly)") offers both modes, so it names
// no single one. A qualifier in brackets ("Remote (US/Canada)") or after a dash or comma ("Remote - US") is no office.
// A part that names only a country, a region or home work ("Remote / US", "Remote; US Only", "Remote/Home-based",
// "Remote - United States / Canada") is no office either.
const CELL_ALTERNATIVES = /\s+or\s+|[;/|]/i;
const REMOTE_OPTION = /\bremote[- ](?:friendly|eligible|optional|possible|ok|available|option)\b/i;
const NOT_AN_OFFICE = /^\s*(?:(?:us|u\.s\.?|usa|united states(?: of america)?|canada|mexico|uk|united kingdom|emea|apac|latam|americas|north america|europe|anywhere|global|worldwide|nationwide|home[- ]?based|home|work from home|wfh)(?:\s+only)?|only)\s*$/i;
const officeToo = (place) =>
  (REMOTE_OPTION.test(place) && /[a-z]{2}/i.test(place.replace(REMOTE_OPTION, ''))) ||
  place.replace(/\([^)]*\)/g, ' ').split(CELL_ALTERNATIVES).some((part) => /[a-z]{2}/i.test(part) && !REMOTE_PLACE.test(part) && !NOT_AN_OFFICE.test(part));
export const cellOffersOffice = (location) => {
  const place = String(location ?? '');
  return REMOTE_PLACE.test(place) && officeToo(place);
};
const HYBRID = /\bhybrid\b/i;
const ONSITE = /\b(on-?site|in[- ]office|in[- ]person)\b/i;
// The one work mode a posting names, or null when it names none or more than one (a mixed posting stays for the model).
export function postingMode(location, text) {
  // A negated mention ("this role is not remote") names no mode.
  const unsaid = (s) => String(s ?? '').replace(/\b(?:not|non|no)[- ](?:a |fully )?(?:remote|hybrid|on-?site)\b/gi, ' ');
  const place = unsaid(location);
  const hay = `${place}\n${unsaid(String(text ?? '').slice(0, 4000))}`;
  const found = [(REMOTE_PLACE.test(place) || REMOTE.test(hay)) && 'remote', HYBRID.test(hay) && 'hybrid', (ONSITE.test(hay) || cellOffersOffice(place)) && 'onsite'].filter(Boolean);
  return found.length === 1 ? found[0] : null;
}

// Pay is clear only when the posting states its own pay for the role as one figure or range with its unit ("Pay:
// $18/hr", "$15-$17/hr") and no sentence with a dollar figure compares it with something else: a legal minimum, "above",
// tips, a training or starting rate, a bonus or commission, "up to". With any of these the reading is the model's.
const PAY_COMPARE = /\b(minimum|above|over|more than|at least|tips?|gratuit\w*|training|bonus(?:es)?|commissions?|up to|start(?:s|ing)?|on top of|overtime)\b/i;
const statedOwnPay = (own, pays) => pays.length === 1 && pays[0].stated && !own.some((s) => /\$\s?\d/.test(s) && PAY_COMPARE.test(s));

const OTHER_PAY = /\b(full[- ]time (?:analysts?|engineers?|employees?|staff|hires?|associates?|developers?)|(?:after|upon|post[- ])(?:conversion|graduation)|return offers?|(?:national|industry|market) average|average (?:salary|pay|wage|base))\b/i;

// The free rules on one posting, in order, each hit as { rule, reason, clear }. row: { url, company, title, location,
// text }. profile: { workModes, languages, gradDate, maxSeniority, minHourly, needsSponsorship, dropAgencies, citizen,
// clearance }. citizen and clearance are true, false or unset: only false (the user says they cannot meet it) hits a
// posting that requires US citizenship or a security clearance (rule work-auth); unset keeps every row.
// clear is true only for a hit that rests on a stated fact rather than a reading of the posting's wording: a work mode
// the location cell names on its own, the posting's own pay stated as one figure or range with its unit and no
// comparison word, below the minimum (statedOwnPay), and a blanket refusal of visa sponsorship that names no student
// visa route (blanketSponsorRefusal). Every other hit (a work mode read from the job text, the title's level, a
// language, a graduation window, work authorization, an agency, any other pay reading, a refusal limited to one visa
// type or next to CPT or OPT) is unclear: it
// fails no posting by itself, and the posting goes to the model with the hit as a hint (freeRuleHint), whose verdict
// stands.
export function ruleHits(row, profile = {}) {
  const text = row.text ?? '';
  const hits = [];
  const modes = (profile.workModes ?? []).map(lower);
  if (modes.length) {
    const mode = postingMode(row.location, text);
    if (mode && !modes.includes(mode)) hits.push({ rule: 'work-mode', reason: `${mode} posting; you want ${modes.join(' or ')}`, clear: postingMode(row.location, '') === mode });
  }
  const level = seniorityAbove(row.title, profile.maxSeniority);
  if (level) hits.push({ rule: 'seniority', reason: level, clear: false });
  const lang = text ? missingLanguage(text, profile.languages ?? ['english']) : null;
  if (lang) hits.push({ rule: 'language', reason: `asks for ${lang}`, clear: false });
  const grad = text ? gradOutside(text, profile.gradDate) : null;
  if (grad) hits.push({ rule: 'grad-window', reason: grad, clear: false });
  if (text && (profile.citizen === false || profile.clearance === false)) {
    const need = workAuthNeeds(text);
    if (profile.clearance === false && need.clearance) hits.push({ rule: 'work-auth', reason: 'requires a security clearance you cannot get', clear: false });
    else if (profile.citizen === false && need.citizen) hits.push({ rule: 'work-auth', reason: 'requires US citizenship', clear: false });
  }
  const min = Number(profile.minHourly);
  if (Number.isFinite(min) && min > 0) {
    // The highest figure stated: the pay rule hits a job only when no tier, level or location it lists reaches the
    // minimum. A sentence about other pay (full-time staff, after conversion or graduation, a national average) is not
    // this job's.
    const own = sentences(text).filter((s) => !OTHER_PAY.test(s));
    const pays = payMatches(own.join('\n'));
    const top = Math.max(...pays.map((p) => p.figure.hourlyHigh));
    if (Number.isFinite(top) && top < min) hits.push({ rule: 'pay', reason: `pays up to $${top}/hr, below your minimum $${min}/hr`, clear: statedOwnPay(own, pays) });
  }
  if (profile.dropAgencies !== false) {
    const agency = staffingAgency(row.company, text);
    if (agency) hits.push({ rule: 'agency', reason: agency, clear: false });
  }
  if (profile.needsSponsorship === true && refusesSponsorship(text)) hits.push({ rule: 'sponsorship', reason: 'posting says it does not sponsor visas', clear: blanketSponsorRefusal(text) });
  return hits;
}

// The first free rule a posting hits, clear or not, as { rule, reason }, or null.
export function ruleHit(row, profile = {}) {
  const hit = ruleHits(row, profile)[0];
  return hit ? { rule: hit.rule, reason: hit.reason } : null;
}

// A posting's own closed notice, as a whole sentence or line: "This position has been filled.", "We are no longer
// accepting applications.", "This job has expired.", "The position you are looking for is no longer available." The
// sentence holds the notice and nothing else, so live boilerplate that names a fill or a close inside a longer sentence
// ("open until the position has been filled", "the vacancy is closed to applicants outside the agency", "the internship
// has been filled every summer within two weeks") is no clear notice; the closed rule's other hits go to the model.
const NOTICE_LEAD = String.raw`(?:(?:please note|note|update|unfortunately|sorry|we(?:'re|\s+are)\s+sorry|thank you for your interest)\s*[:,!-]?\s*)?`;
const NOTICE_NOUN = String.raw`(?:job|position|posting|job posting|role|internship|opening|vacancy|requisition|job opening)`;
const CLOSED_NOTICE = new RegExp(String.raw`^${NOTICE_LEAD}(?:(?:this|the)\s+${NOTICE_NOUN}(?:\s+you\s+are\s+(?:looking\s+for|trying\s+to\s+apply\s+(?:for|to)))?\s+(?:has\s+been\s+(?:filled|closed)|is\s+(?:now\s+)?(?:closed|filled)|is\s+no\s+longer\s+(?:available|open|accepting\s+applications)|has\s+expired)|(?:we\s+are\s+|we're\s+)?no\s+longer\s+accepting\s+applications(?:\s+for\s+this\s+${NOTICE_NOUN})?|applications\s+(?:are|have)\s+(?:now\s+)?closed)\s*[.!]?\s*$`, 'i');
export const closedNotice = (text) => String(text ?? '').split(/(?<=[.!?;])\s+|\n+/).some((s) => CLOSED_NOTICE.test(s.trim()));

// An explicit ask for the applicant's own money, in one sentence: pay a fee or deposit ("You must pay a $50 application
// fee", "Please send a $100 deposit to secure your spot", "A $40 training fee is required before your first day"),
// send money through a payment app or gift cards, spend a mailed check and send the rest back, or buy equipment from the
// employer's vendor or with their own money ("You must purchase your own laptop from our approved vendor"). The scam
// rule's other hits (tools, uniforms or a laptop the student buys, a chat-only contact, a free mail address, a stale
// repost) go to the model. A sentence that negates or reassures ("You will never have to pay a fee to apply",
// "Applicants do not need to pay an application fee", "You will not be asked to pay", "It is free to apply") is no ask,
// whatever else it says: if the scam rule still hits, that hit goes to the model. So is a fraud warning written as a
// condition, a report request or a third party's claim ("If you are asked to pay a fee to apply, please report it",
// "Report any recruiter who says you are required to pay a deposit").
const REASSURED = /\b(?:never|not|no|none|without)\b|n't\b|\bfree to apply\b|\bfree of charge\b|\b(?:if|should you|whenever|report|reported|scams?|fraud\w*|beware|phishing|impersonat\w*)\b|\b(?:anyone|anybody|someone|somebody|recruiters?|persons?|individuals?)\b[^.;]{0,30}\b(?:says?|tells?|claims?|asks?|requests?)\b/i;
const ASKED = String.raw`\b(?:you|applicants?|candidates?|new hires?|hires|interns?|trainees?|students?)\b[^.;]{0,30}?\b(?:must|will need to|need to|have to|are required to|is required to|will be required to|are asked to|will be asked to)\s+(?:first\s+)?`;
const AMOUNT_WORD = String.raw`(?:\$\s?\d[\d,]*(?:\.\d{2})?\s+)?`;
const FEE_NOUN = String.raw`(?:(?:non-?refundable|refundable|one[- ]time|small)\s+)?(?:(?:application|registration|processing|onboarding|training|placement|enrollment|equipment|background[- ]check|starter[- ]kit|interview|security)\s+)?(?:fee|deposit)s?\b`;
const FEE_ASK = new RegExp(String.raw`${ASKED}(?:pay|send|wire|submit)\s+(?:us\s+)?(?:an?\s+|the\s+|your\s+)?${AMOUNT_WORD}${FEE_NOUN}|^\s*(?:please\s+)?(?:pay|send|wire|submit)\s+(?:us\s+)?(?:an?\s+|the\s+|your\s+)?${AMOUNT_WORD}${FEE_NOUN}|^\s*(?:an?\s+)?${AMOUNT_WORD}${FEE_NOUN}\s+(?:of\s+\$\s?\d[\d,]*(?:\.\d{2})?\s+)?(?:is|are)\s+(?:required|due|payable)\b`, 'i');
const MONEY_APP = /\b(?:send|wire|transfer|pay)\b[^.;]{0,40}\b(?:money|funds|payment)\b[^.;]{0,40}\b(?:zelle|venmo|cash\s?app|bitcoin|btc|crypto\w*|western union|moneygram|gift cards?)\b|\b(?:buy|purchase)\s+(?:[\w$,.-]+\s+){0,3}?gift\s+cards?\b[^.;]{0,60}\b(?:send|text|email|share)\b[^.;]{0,30}\b(?:codes?|numbers|pins?|photos?|pictures?)\b/i;
const CHECK_BACK = /\b(?:deposit|cash)\s+(?:it|the\s+(?:check|cheque))\b[^.]{0,80}\b(?:send|return|wire|forward)\b[^.]{0,30}\b(?:remaining|leftover|excess|balance|rest|difference)\b/i;
const OWN_GEAR = String.raw`(?:equipment|laptops?|computers?|macbooks?|chromebooks?|tablets?|ipads?|software|starter[- ]kits?|training\s+(?:kits?|packages?|materials))`;
const GEAR_ASK = new RegExp(String.raw`${ASKED}(?:purchase|buy)\s+(?:(?:their|your|the|an?)\s+(?:own\s+)?)?(?:[\w-]+\s+){0,2}?${OWN_GEAR}\b[^.;]{0,80}\b(?:(?:our|the|an?)\s+(?:approved|designated|preferred)\s+(?:vendor|supplier)s?|(?:with|using)\s+(?:your|their)\s+own\s+(?:money|funds|card)|out of pocket|up ?front)`, 'i');
// A kit the applicant buys counts only with its price: cosmetology and trade programs ask students to buy a kit too.
const KIT_ASK = new RegExp(String.raw`${ASKED}(?:purchase|buy)\s+(?:an?\s+|the\s+|your\s+)?(?:\$\s?\d[\d,]*(?:\.\d{2})?\s+)?(?:starter|training)[- ]kit\b`, 'i');
const KIT_PRICED = /\$\s?\d[\d,]*(?:\.\d{2})?\s+(?:starter|training)[- ]kit\b|\b(?:starter|training)[- ]kit\s+for\s+\$\s?\d/i;
export const explicitPaymentAsk = (text) =>
  String(text ?? '').split(/(?<=[.!?;])\s+|\n+/).some((s) => !REASSURED.test(s) && (FEE_ASK.test(s) || MONEY_APP.test(s) || CHECK_BACK.test(s) || GEAR_ASK.test(s) || (KIT_ASK.test(s) && KIT_PRICED.test(s))));

// What an unclear hit of a repo's job-text or scam rule may mean, for the model hint: the rule names both repos give
// jdRule's and riskRules' hits.
export const FREE_RULE_NOTES = Object.freeze({
  closed: 'the text may say the posting is closed',
  years: 'it may ask for more years of experience than the job seeker has',
  degree: 'it may require a higher degree than the job seeker holds',
  'work mode': 'it may require on-site work while the job seeker wants remote work only',
  location: 'its location may be outside the places the job seeker listed',
  'never keyword': "it may name one of the job seeker's dealbreaker words",
  'must-have keyword': "it names none of the job seeker's must-have words",
  'scam-payment': 'it may ask the applicant to pay, buy something or send money',
  'scam-chat-only': 'it may give a chat app as the only way to apply or reach the employer',
  'scam-personal-email': 'it gives a free mail address next to another scam sign',
  'scam-domain': "its contact email domain does not match the company's name",
  'ghost-stale-repost': 'it has been reposted many times over two months or more',
  agency: 'the company may be a staffing agency, or the posting may be for an unnamed client',
  'title level': 'its title may be above entry level',
});
export const freeRuleNote = (rule) => FREE_RULE_NOTES[rule] ?? rule;

// The rules whose reason code builds only from fixed labels, numbers and the job seeker's own settings (a work mode, a
// level label, a language from the fixed list, graduation years, pay figures). Every other hit's reason may quote the
// posting (an agency reason quotes the company name), so the hint gives that rule's fixed note instead.
const CODE_REASON_RULES = new Set(['work-mode', 'seniority', 'language', 'grad-window', 'work-auth', 'pay', 'sponsorship', 'title level']);
// The hint the model gets for a posting with unclear free-rule hits ([{ rule, reason }]), or '' for none. It holds rule
// names and code-built reasons only, so no posting text, the company name included, reaches the prompt outside its fence.
export function freeRuleHint(hits = []) {
  const items = [...new Set(hits.map((h) => `${h.rule}: ${oneLine(CODE_REASON_RULES.has(h.rule) ? h.reason : freeRuleNote(h.rule), 120)}`))];
  return items.length ? `A free rule flagged: ${items.join('; ')}. Check whether this really applies; if it does, FAIL with that reason.` : '';
}

// Runs every free filter over rows in order. ctx: { profile, index (trackerIndex), keyOf, urlKeyOf, extraRules }.
// extraRules: [(row) => ({ rule, reason, clear }) | null], the repo's own existing rules, run after the tracker checks and
// before the rules above. A rule hit drops a row only when it is clear (ruleHits; an extra rule's hit is clear unless it
// says clear: false); a row with only unclear hits is kept, so the model reads it with the hint. Returns { kept,
// dropped: [{ row, rule, reason }], held: [{ row, rule, reason }] }.
export function filterRows(rows, { profile = {}, index = null, keyOf = normName, urlKeyOf = (u) => u, extraRules = [] } = {}) {
  const kept = [];
  const dropped = [];
  const held = [];
  const seenUrl = new Map();
  const seenCt = new Map();
  for (const row of rows) {
    const uk = urlKeyOf(row.url) ?? row.url;
    const ct = `${keyOf(row.company)}|${normName(row.title)}`;
    const drop = (rule, reason) => dropped.push({ row, rule, reason: oneLine(reason) });
    if (seenUrl.has(uk)) {
      drop('duplicate', `same posting as ${seenUrl.get(uk)}`);
      continue;
    }
    // Same company and title on another board is one opening listed twice. On the same board it is not: a hospital or
    // a large employer posts several openings under one title, and they differ in what they require. A row with no URL
    // (a needs-url alert row) names no board, so it proves neither and never knocks out the applyable copy.
    const host = hostOf(row.url);
    const twin = row.title && host ? seenCt.get(ct) : undefined;
    if (twin && hostOf(twin) !== host) {
      drop('duplicate', `same company and title as ${twin} on another board`);
      continue;
    }
    seenUrl.set(uk, row.url);
    if (row.title && host && !twin) seenCt.set(ct, row.url);
    const appliedAs = index?.appliedUrls.get(uk) ?? (row.title ? index?.applied.get(ct) : undefined);
    if (appliedAs) {
      drop('applied', `already applied (${appliedAs}), possibly on another board`);
      continue;
    }
    const key = keyOf(row.company);
    const reqHold = row.title ? index?.heldTitles?.get(ct) : undefined;
    if (reqHold) {
      held.push({ row, rule: /^rejected/.test(reqHold) ? 'rejected-recently' : 'in-process', reason: reqHold });
      continue;
    }
    if (index?.inProcess.has(key)) {
      held.push({ row, rule: 'in-process', reason: `in process with ${row.company} (${index.inProcess.get(key)})` });
      continue;
    }
    if (index?.rejected.has(key)) {
      const r = index.rejected.get(key);
      held.push({ row, rule: 'rejected-recently', reason: `rejected by ${row.company}${r.num ? ` (#${r.num})` : ''}; held until ${r.until}${r.reapply ? ' (reapply cooldown)' : ''}` });
      continue;
    }
    let hit = null;
    for (const fn of extraRules) {
      hit = fn(row);
      if (hit) break;
    }
    if (hit?.clear === false) hit = null;
    hit = hit ?? ruleHits(row, profile).find((h) => h.clear);
    if (hit) drop(hit.rule, hit.reason);
    else kept.push(row);
  }
  return { kept, dropped, held };
}

// One drop-log record per dropped or held row, for the repo's TSV writer (columns DROP_HEADER).
export const dropRecords = (date, entries) => entries.map(({ row, rule, reason }) => ({ date, rule, url: row.url, company: oneLine(row.company, 80), title: oneLine(row.title, 120), reason: oneLine(reason) }));

const HOLD_RULES = new Set(['in-process', 'rejected-recently']);
// The weekly filter report from drop-log records dated from..to (inclusive): totals, counts per rule worst first, and up
// to `examples` example lines per rule. A url is counted once per rule: a held row is logged again on every run.
export function filterReport(records, { from, to, examples = 3 } = {}) {
  const inRange = records.filter((r) => (!from || r.date >= from) && (!to || r.date <= to));
  const byRule = new Map();
  for (const r of inRange) {
    const g = byRule.get(r.rule) ?? new Map();
    if (!g.has(r.url)) g.set(r.url, r);
    byRule.set(r.rule, g);
  }
  const groups = [...byRule.entries()].map(([rule, g]) => ({ rule, count: g.size, hold: HOLD_RULES.has(rule), examples: [...g.values()].slice(0, examples) }));
  groups.sort((a, b) => b.count - a.count || a.rule.localeCompare(b.rule));
  const dropped = groups.filter((g) => !g.hold).reduce((n, g) => n + g.count, 0);
  const heldN = groups.filter((g) => g.hold).reduce((n, g) => n + g.count, 0);
  const lines = [`Filter report ${from ?? 'start'} to ${to ?? 'today'}: ${dropped} posting(s) dropped and ${heldN} held by free filters, no model calls`];
  for (const g of groups) {
    lines.push(`- ${g.rule}${g.hold ? ' (held)' : ''}: ${g.count}`);
    for (const e of g.examples) lines.push(`  - ${e.company} | ${e.title}: ${e.reason}`);
  }
  if (!groups.length) lines.push('- nothing was filtered');
  return { dropped, held: heldN, groups, lines };
}
