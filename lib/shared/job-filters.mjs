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
// matches, and by url key), companies still in a process, and companies that rejected the user within the cooldown.
// Applied within inProcessDays counts as in process; companies in `exempt` (an explicit per-company cap) never hold.
// With cycleFrom (cycleStart's day), a row dated before it blocks only its own URL: an annual posting comes back under
// the same company and title each cycle and is a new opening then.
export function trackerIndex(rows, { today, keyOf = normName, urlKeyOf = (u) => u, inProcessDays = 21, rejectCooldownDays = 90, exempt = new Set(), cycleFrom = '' } = {}) {
  const applied = new Map();
  const appliedUrls = new Map();
  const inProcess = new Map();
  const rejected = new Map();
  for (const r of rows) {
    const status = lower(r.status);
    if (!APPLIED.has(status)) continue;
    const ct = `${keyOf(r.company)}|${normName(r.role)}`;
    if (!applied.has(ct) && inCycle(r.date, cycleFrom)) applied.set(ct, `#${r.num}`);
    if (r.url) appliedUrls.set(urlKeyOf(r.url), `#${r.num}`);
    const key = keyOf(r.company);
    if (exempt.has(key)) continue;
    const age = /^\d{4}-\d{2}-\d{2}$/.test(r.date) && today ? days(r.date, today) : null;
    if (ACTIVE.has(status) || (status === 'applied' && age !== null && age <= inProcessDays)) inProcess.set(key, `${r.status} #${r.num}`);
    if (status === 'rejected' && age !== null && age <= rejectCooldownDays) rejected.set(key, { num: r.num, until: addDays(r.date, rejectCooldownDays) });
  }
  return { applied, appliedUrls, inProcess, rejected };
}

const addDays = (date, n) => new Date(Date.parse(`${date}T12:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

// Listed pay in a posting: "$40-$48/hr", "$95,000 - $120,000 a year", "$120k to $140k", "$32.50 per hour". Returns
// { low, high, unit, hourlyLow, hourlyHigh } with yearly pay over 2080 hours, or null when no clear pay is stated.
const AMOUNT = String.raw`\$\s?(\d{1,3}(?:,\d{3})+|\d+(?:\.\d{1,2})?)\s*(k|K)?`;
const PAY_RE = new RegExp(`${AMOUNT}(?:\\s*(?:-|–|to)\\s*${AMOUNT})?\\s*(?:(?:usd|USD)\\s*)?(\\/\\s*(?:hr|hour|h|yr|year|annum)|per\\s+(?:hour|year|annum)|an?\\s+(?:hour|year)|hourly|annually|yearly)?`, 'g');
const toNum = (n, k) => Number(String(n).replace(/,/g, '')) * (k ? 1000 : 1);
// An amount counts as pay only near a pay word (or with its own per-hour or per-year unit) and never near a benefit word:
// tuition, relocation or a bonus is not what the job pays. An hourly figure outside 5 to 500 is not read as pay.
const PAY_WORD = /\b(pay|pays|paid|salary|salaries|compensation|wage|wages|rate|hourly|base|range|earn|stipend)\b/i;
const NOT_PAY = /\b(tuition|relocation|relocate|sign[- ]?on|signing|bonus(?:es)?|reimburs\w*|credits?|housing|allowance|401\(?k\)?|equity|stock|fees?|referral|scholarship|loan)\b/i;
export function parsePay(text) {
  const all = String(text ?? '');
  for (const m of all.matchAll(PAY_RE)) {
    const before = all.slice(Math.max(0, m.index - 40), m.index);
    const after = all.slice(m.index + m[0].length, m.index + m[0].length + 40);
    if (NOT_PAY.test(before.split(/[.;\n]/).at(-1)) || NOT_PAY.test(after.split(/[.;\n]/)[0])) continue;
    if (!m[5] && !PAY_WORD.test(before.split(/[.\n]/).at(-1))) continue;
    const low = toNum(m[1], m[2]);
    const high = m[3] ? toNum(m[3], m[4] ?? m[2]) : low;
    const unitWord = lower(m[5]);
    let unit = /hr|hour|\/\s*h$/.test(unitWord) ? 'hour' : /yr|year|annum|annually|yearly/.test(unitWord) ? 'year' : null;
    // With no unit word, only an amount that can only be one unit counts: a bare "$40" may be a fee or a stipend.
    if (!unit) unit = low >= 20000 ? 'year' : null;
    if (!unit || !(high >= low) || low <= 0) continue;
    const hourly = (v) => Math.round((unit === 'year' ? v / 2080 : v) * 100) / 100;
    if (hourly(low) < 5 || hourly(high) > 500) continue;
    return { low, high, unit, hourlyLow: hourly(low), hourlyHigh: hourly(high) };
  }
  return null;
}

const STAFFING_NAME = /\b(staffing|recruit(?:ing|ment|ers?)|personnel|talent (?:solutions|partners|group|acquisition)|search (?:group|partners)|workforce solutions|placement)\b/i;
const STAFFING_TEXT = /\b(on behalf of (?:a|one of our) clients?|on behalf of our client\b(?!s)|our client,? (?:a|an|is)\b|for (?:a|one of) our clients?|staffing (?:agency|firm)|we are a (?:staffing|recruiting) (?:agency|firm))\b/i;
export const staffingAgency = (company, text) => (STAFFING_NAME.test(company ?? '') ? `company name reads as an agency (${oneLine(company, 60)})` : STAFFING_TEXT.test(text ?? '') ? 'posted by an agency for an unnamed client' : null);

const NO_SPONSOR = /\b(?:unable to|cannot|can ?not|will not|won't|does not|do not|not able to|no longer)\s+(?:provide |offer |support )?(?:visa |immigration |employment )?sponsor\w*|\bwithout (?:the need for )?(?:current or future |now or in the future )?(?:visa |employer |company )?sponsorship\b|\bno (?:visa |immigration )?sponsorship\b|\bsponsorship (?:is )?not (?:available|provided|offered)\b/i;
export const refusesSponsorship = (text) => NO_SPONSOR.test(text ?? '');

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
const LANG_NEED = new RegExp(`\\b(?:fluen(?:t|cy)|native[- ](?:level|speaker)|proficien\\w*|business[- ]level|bilingual)\\b[^.;\\n]{0,40}?\\b(${LANGS})\\b|\\b(${LANGS})\\b[^.;\\n]{0,20}?\\b(?:fluency|fluent|proficiency|required|is a must)\\b`, 'gi');
const PREFERRED = /\b(preferred|a plus|nice to have|bonus|ideally|desired|helpful|advantage)\b/i;
const sentences = (text) => String(text ?? '').split(/(?<=[.!?;])\s+|\n+/);
// The first language a requirement sentence asks for that the user does not speak, or null.
export function missingLanguage(text, spoken = ['english']) {
  const have = new Set(spoken.map(lower));
  for (const s of sentences(text)) {
    if (PREFERRED.test(s)) continue;
    for (const m of s.matchAll(LANG_NEED)) {
      // A language is a proper noun: "an eye for polish" asks for no language.
      if (!/^[A-Z]/.test(m[1] ?? m[2])) continue;
      const lang = lower(m[1] ?? m[2]);
      if (!have.has(lang)) return lang;
    }
  }
  return null;
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12, spring: 5, summer: 8, fall: 12, autumn: 12, winter: 12 };
const WHEN = String.raw`(?:(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|spring|summer|fall|autumn|winter)[a-z]*\.?,?\s+)?(20\d\d)`;
const GRAD_RANGE = new RegExp(`\\bgraduat\\w*[^.;\\n]{0,40}?\\b(?:between|from)\\s+${WHEN}\\s+(?:and|to|-|–)\\s+${WHEN}`, 'i');
const GRAD_BY = new RegExp(`\\b(?:class of|graduating (?:in|by)|graduation (?:date )?(?:in|by|of)|expected to graduate (?:in|by))\\s+${WHEN}`, 'gi');
const ym = (mon, year) => Number(year) * 100 + (MONTHS[lower(mon).slice(0, 3)] ?? MONTHS[lower(mon)] ?? 6);
// Whether the user's graduation (YYYY-MM) falls outside the window a posting states; null when the posting states none.
// A range is inclusive; "by June 2027" is an upper bound by month; "class of 2027" and "graduating in May 2027" count by year.
export function gradOutside(text, grad) {
  if (!/^\d{4}-\d{2}$/.test(grad ?? '')) return null;
  const mine = Number(grad.slice(0, 4)) * 100 + Number(grad.slice(5, 7));
  const range = GRAD_RANGE.exec(String(text ?? ''));
  if (range) {
    const from = ym(range[1] ?? 'jan', range[2]);
    const to = ym(range[3] ?? 'dec', range[4]);
    return mine < from || mine > to ? `graduation window ${range[2]} to ${range[4]}` : null;
  }
  // "by <date>" is an upper bound, month-accurate when the month is named; "class of" and "in" match by year.
  const stated = [...String(text ?? '').matchAll(GRAD_BY)].map((m) => ({ by: /\bby\s+(?:[a-z]+\.?,?\s+)?20\d\d$/i.test(m[0]), mon: m[1], year: Number(m[2]) }));
  if (!stated.length) return null;
  const fits = (d) => (d.by ? mine <= (d.mon ? ym(d.mon, d.year) : d.year * 100 + 12) : Math.floor(mine / 100) === d.year);
  if (stated.some(fits)) return null;
  const bound = stated.find((d) => d.by);
  if (bound) return `graduating by ${bound.mon ? `${bound.year}-${String(ym(bound.mon, bound.year) % 100).padStart(2, '0')}` : bound.year}`;
  return `graduating class ${[...new Set(stated.map((d) => d.year))].join(' or ')}`;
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
export function seniorityAbove(title, maxSeniority) {
  if (maxSeniority !== 'entry') return null;
  for (const [re, why] of ABOVE_ENTRY) if (re.test(title ?? '')) return why;
  return null;
}

const REMOTE = /\b(fully remote|100% remote|remote[- ]first|work from home|remote)\b/i;
const HYBRID = /\bhybrid\b/i;
const ONSITE = /\b(on-?site|in[- ]office|in office|in person)\b/i;
// The one work mode a posting names, or null when it names none or more than one (a mixed posting stays for the model).
export function postingMode(location, text) {
  // A negated mention ("this role is not remote") names no mode.
  const hay = `${location ?? ''}\n${String(text ?? '').slice(0, 4000)}`.replace(/\b(?:not|non|no)[- ](?:a |fully )?(?:remote|hybrid|on-?site)\b/gi, ' ');
  const found = [REMOTE.test(hay) && 'remote', HYBRID.test(hay) && 'hybrid', ONSITE.test(hay) && 'onsite'].filter(Boolean);
  return found.length === 1 ? found[0] : null;
}

// The free rules on one posting, in order; the first hit wins. row: { url, company, title, location, text }.
// profile: { workModes, languages, gradDate, maxSeniority, minHourly, needsSponsorship, dropAgencies, citizen, clearance }.
// citizen and clearance are true, false or unset: only false (the user says they cannot meet it) drops a posting that
// requires US citizenship or a security clearance (rule work-auth); unset keeps every row.
export function ruleHit(row, profile = {}) {
  const text = row.text ?? '';
  const modes = (profile.workModes ?? []).map(lower);
  if (modes.length) {
    const mode = postingMode(row.location, text);
    if (mode && !modes.includes(mode)) return { rule: 'work-mode', reason: `${mode} posting; you want ${modes.join(' or ')}` };
  }
  const level = seniorityAbove(row.title, profile.maxSeniority);
  if (level) return { rule: 'seniority', reason: level };
  const lang = text ? missingLanguage(text, profile.languages ?? ['english']) : null;
  if (lang) return { rule: 'language', reason: `asks for ${lang}` };
  const grad = text ? gradOutside(text, profile.gradDate) : null;
  if (grad) return { rule: 'grad-window', reason: grad };
  if (text && (profile.citizen === false || profile.clearance === false)) {
    const need = workAuthNeeds(text);
    if (profile.clearance === false && need.clearance) return { rule: 'work-auth', reason: 'requires a security clearance you cannot get' };
    if (profile.citizen === false && need.citizen) return { rule: 'work-auth', reason: 'requires US citizenship' };
  }
  const min = Number(profile.minHourly);
  if (Number.isFinite(min) && min > 0) {
    const pay = parsePay(text);
    if (pay && pay.hourlyHigh < min) return { rule: 'pay', reason: `pays up to $${pay.hourlyHigh}/hr, below your minimum $${min}/hr` };
  }
  if (profile.dropAgencies !== false) {
    const agency = staffingAgency(row.company, text);
    if (agency) return { rule: 'agency', reason: agency };
  }
  if (profile.needsSponsorship === true && refusesSponsorship(text)) return { rule: 'sponsorship', reason: 'posting says it does not sponsor visas' };
  return null;
}

// Runs every free filter over rows in order. ctx: { profile, index (trackerIndex), keyOf, urlKeyOf, extraRules }.
// extraRules: [(row) => ({ rule, reason }) | null], the repo's own existing rules, run after the tracker checks and
// before the rules above. Returns { kept, dropped: [{ row, rule, reason }], held: [{ row, rule, reason }] }.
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
    if (index?.inProcess.has(key)) {
      held.push({ row, rule: 'in-process', reason: `in process with ${row.company} (${index.inProcess.get(key)})` });
      continue;
    }
    if (index?.rejected.has(key)) {
      const r = index.rejected.get(key);
      held.push({ row, rule: 'rejected-recently', reason: `rejected by ${row.company} (#${r.num}); held until ${r.until}` });
      continue;
    }
    let hit = null;
    for (const fn of extraRules) {
      hit = fn(row);
      if (hit) break;
    }
    hit = hit ?? ruleHit(row, profile);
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
