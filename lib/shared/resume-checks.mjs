// Shared module. Source of truth: career-ops-student-pack lib/shared/resume-checks.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// Soft resume checks: notes shown with a plan, never a flag and never a reason to hold a job. Hard checks (locked facts,
// render, ATS read-back) live elsewhere. Page fill is measured from the rendered PDF's text positions, because personal
// renders through a child process with no browser page to measure; both repos already read the PDF with unpdf. Pure.

// ---- Copied verbatim from bullet-bank.mjs (exports dropped, only the helpers this file uses): shared modules import
// only node: builtins, so each file carries what it needs. Change them in bullet-bank.mjs first, then copy them here
// unchanged; tests/shared/copied-blocks.test.mjs compares every copied declaration with its source.
const TOP_BULLET = /^[-*]\s+/;

const SUB_BULLET = /^\s+[-*]\s+/;

const PROJECT_HEADER = /^[-*]\s+\*\*([^*]+)\*\*/;

// A skill line's label: '**Label:**', '**Label**:' or a short capitalized plain 'Label:'.
const SKILL_LABEL = /^(?:\*\*[^*]+?:\*\*|\*\*[^*]+?\*\*:|[A-Z][\w &/+-]{0,40}:)\s*/;

const CURRENT = /\b(present|current|now)\b/i;

const bulletText = (line) => String(line).replace(/^\s*[-*]\s+/, '').trim();

function sectionKind(title) {
  if (/experience|employment|work history/i.test(title)) return 'work';
  if (/project/i.test(title)) return 'projects';
  if (/skill/i.test(title)) return 'skills';
  if (/education/i.test(title)) return 'education';
  return 'other';
}

// end is the 1-based line of the entry's last header line: an entry with no bullets yet gets its first one after it.
const newEntry = (title, headerLine, lineNo) => ({ title, headerLines: headerLine === undefined ? [] : [headerLine], current: false, bullets: [], start: lineNo, end: lineNo });

function finishEntry(entry) {
  if (entry) entry.current = entry.headerLines.some((l) => CURRENT.test(l));
}

// One parsed line inside a work or projects section. line numbers are 1-based.
function addBulletLine(section, raw, lineNo) {
  const bare = raw.trimEnd();
  let entry = section.entries.at(-1);
  if (bare.startsWith('### ')) {
    finishEntry(entry);
    section.entries.push(newEntry(bare.slice(4).trim(), bare, lineNo));
    return;
  }
  const project = section.kind === 'projects' && !SUB_BULLET.test(bare) ? PROJECT_HEADER.exec(bare) : null;
  if (project) {
    finishEntry(entry);
    section.entries.push({ ...newEntry(project[1].trim(), bare, lineNo), project: true });
    return;
  }
  const lastBullet = entry?.bullets.at(-1);
  if (SUB_BULLET.test(bare)) {
    // A sub-bullet under a project header is that project's bullet; under a work bullet it moves with that bullet.
    if (entry && entry.project) entry.bullets.push({ text: bulletText(bare), line: lineNo, subLines: [] });
    else if (lastBullet) lastBullet.subLines.push(lineNo);
    return;
  }
  if (TOP_BULLET.test(bare)) {
    if (!entry || entry.project) {
      finishEntry(entry);
      entry = newEntry('');
      section.entries.push(entry);
    }
    entry.bullets.push({ text: bulletText(bare), line: lineNo, subLines: [] });
    return;
  }
  if (bare.trim() && entry && !entry.bullets.length) {
    entry.headerLines.push(bare);
    entry.end = lineNo;
  }
}

/**
 * parseResume(cvText) -> { contactLines, sections: [{ title, kind, lines, entries: [{ title, headerLines, current,
 * bullets: [{ text, line, subLines }], project? }] }] }. Only work and projects sections get entries; lines keeps every
 * section line; subLines are the line numbers indented under a work bullet that move with it.
 */
function parseResume(cvText) {
  const contactLines = [];
  const sections = [];
  String(cvText ?? '').split('\n').forEach((raw, i) => {
    const bare = raw.trimEnd();
    if (bare.startsWith('## ')) {
      finishEntry(sections.at(-1)?.entries.at(-1));
      const title = bare.slice(3).trim();
      sections.push({ title, kind: sectionKind(title), lines: [], entries: [] });
      return;
    }
    const section = sections.at(-1);
    if (!section) {
      if (bare.trim()) contactLines.push(bare);
      return;
    }
    section.lines.push(bare);
    if (section.kind !== 'work' && section.kind !== 'projects') return;
    addBulletLine(section, raw, i + 1);
  });
  finishEntry(sections.at(-1)?.entries.at(-1));
  return { contactLines, sections };
}

// Comma items of a skill line; a comma inside parentheses stays inside its item.
function splitItems(text) {
  const items = [];
  let depth = 0;
  let cur = '';
  for (const ch of text) {
    if (ch === '(') depth += 1;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) {
      items.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) items.push(cur.trim());
  return items;
}

/**
 * cvVocabulary(cvText) -> the skill items of the cv's skills sections: comma items (a comma inside parentheses stays in
 * its item), each slash part of a slash item, the item without its parenthetical and the comma parts inside it.
 */
function cvVocabulary(cvText) {
  const out = new Set();
  const add = (t) => {
    const v = String(t).replace(/\.$/, '').trim();
    if (v) out.add(v);
  };
  for (const s of parseResume(cvText).sections.filter((x) => x.kind === 'skills')) {
    for (const line of s.lines) {
      const body = bulletText(line).replace(SKILL_LABEL, '').trim();
      if (!body || body.startsWith('#')) continue;
      for (const item of splitItems(body)) {
        const paren = /^(.*?)\s*\(([^)]*)\)\s*$/.exec(item);
        const base = paren ? paren[1] : item;
        add(base);
        if (paren) splitItems(paren[2]).forEach(add);
        if (base.includes('/')) base.split('/').forEach(add);
      }
    }
  }
  return [...out];
}
// ---- End of the copied block.

// Below this share of the printable height the page looks unfinished; above 1.0 it ran onto a second page.
export const FILL_MIN = 0.9;

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const mentions = (text, term) =>
  new RegExp(`(?<![A-Za-z0-9/&+#])(?<![A-Za-z0-9]\\.)${escapeRe(term)}(?![A-Za-z0-9/&+#])(?!\\.[A-Za-z0-9])`, 'i').test(String(text ?? ''));

// A term of one or two letters (Go, C, R) must match its case, so "go" or "a C-suite" in a cv does not count; so must an
// all-capitals term that is also an English word (REST: "the rest of the team" is not REST).
const CASED_TERMS = new Set(['REST', 'OOP']);
const namesOne = (text, term) =>
  new RegExp(`(?<![A-Za-z0-9/&+#])(?<![A-Za-z0-9]\\.)${escapeRe(term)}(?![A-Za-z0-9/&+#])(?!\\.[A-Za-z0-9])`, String(term).trim().length <= 2 || CASED_TERMS.has(String(term).trim()) ? '' : 'i').test(String(text ?? ''));

// Spellings of one skill: a resume that names any of them names the term, so "JS" in a posting is not reported missing
// from a resume that says "JavaScript". The first spelling is the group's key. A spelling of two letters or fewer is
// matched case-sensitively (namesOne), so "Go" and "TS" do not match the words "go" and "ts".
const TERM_ALIASES = [
  ['JavaScript', 'JS'],
  ['TypeScript', 'TS'],
  ['PostgreSQL', 'Postgres', 'Postgre'],
  ['Kubernetes', 'k8s', 'K8s'],
  ['Go', 'Golang'],
  ['Node.js', 'NodeJS', 'Node'],
  ['AWS', 'Amazon Web Services'],
  ['GCP', 'Google Cloud', 'Google Cloud Platform'],
  ['CI/CD', 'CICD', 'CI CD', 'CI-CD', 'continuous integration'],
  ['microservices', 'microservice', 'micro-services', 'micro-service'],
  ['distributed systems', 'distributed system', 'distributed computing'],
  ['REST', 'RESTful', 'REST API', 'REST APIs'],
  ['unit testing', 'unit tests', 'unit test', 'unit-tested', 'unit tested', 'unit-testing'],
  ['object-oriented programming', 'object-oriented', 'object oriented', 'object-oriented design', 'OOP'],
  ['data structures', 'data structure'],
  ['system design', 'systems design'],
  ['algorithms', 'algorithm'],
];
const aliasGroup = (term) => {
  const t = String(term ?? '').trim();
  const lower = t.toLowerCase();
  return TERM_ALIASES.find((g) => g.some((a) => (a.length <= 2 ? a === t : a.toLowerCase() === lower))) ?? null;
};
// termAliases(term) -> every spelling of term (term alone when it has no alias group).
export const termAliases = (term) => aliasGroup(term) ?? [String(term ?? '').trim()];
// aliasKey(term) -> one lower-case key per alias group, so two spellings of one skill count once.
export const aliasKey = (term) => (aliasGroup(term)?.[0] ?? String(term ?? '').trim()).toLowerCase();
export const namesTerm = (text, term) => termAliases(term).some((a) => namesOne(text, a));
export const POSTING_TERMS_MAX = 8;
// Required terms are never cut at POSTING_TERMS_MAX; this bound only keeps a runaway posting from flooding the note.
export const REQUIRED_TERMS_MAX = 20;

/**
 * keywordGap(cvText, postingTerms) -> { required: [label], preferred: [label] }: the posting terms (postingTermGroups:
 * { term, required, alts }, or plain strings, read as required) the cv never names under any spelling. A term offered
 * with alternatives ("Java or Go") is met when the cv names any of them, and listed once as "Java or Go" when it names
 * none. Required terms are all kept (up to REQUIRED_TERMS_MAX); preferred ones fill what is left of POSTING_TERMS_MAX.
 */
export function keywordGap(cvText, postingTerms = []) {
  const seen = new Set();
  const required = [];
  const preferred = [];
  for (const raw of postingTerms) {
    const g = typeof raw === 'string' ? { term: raw, required: true, alts: [] } : { term: String(raw?.term ?? ''), required: raw?.required !== false, alts: Array.isArray(raw?.alts) ? raw.alts.map(String) : [] };
    const term = g.term.trim();
    if (!term || seen.has(aliasKey(term))) continue;
    const group = [term, ...g.alts.filter((a) => a.trim())];
    for (const t of group) seen.add(aliasKey(t));
    if (group.some((t) => namesTerm(cvText, t))) continue;
    (g.required ? required : preferred).push(group.join(' or '));
  }
  return { required: required.slice(0, REQUIRED_TERMS_MAX), preferred: preferred.slice(0, Math.max(0, POSTING_TERMS_MAX - required.length)) };
}

/**
 * keywordQuestions(gap) -> one question per missing required term, for the user to answer ("add if true"); a term is
 * never added to the resume or cv.md by code.
 */
export const keywordQuestions = (gap) => (gap?.required ?? []).map((t) => `The posting requires ${t}. Have you used it (a class, project, job or club)? If true, add a line naming it to cv.md (bank.mjs add for a bullet); if not, leave it off.`);

/**
 * keywordReport(cvText, resumeText, postingTerms) -> { missing, questions, leftOut }. missing is keywordGap against cv.md
 * (the student's own record), and questions asks "have you used it?" only about those; leftOut names the required terms
 * cv.md has that the tailored resume lost to the page fit, a separate note and never a question.
 */
export function keywordReport(cvText, resumeText, postingTerms = []) {
  const fromCv = keywordGap(cvText, postingTerms);
  const fromResume = keywordGap(resumeText, postingTerms);
  const missing = new Set(fromCv.required);
  return { missing: fromCv.required, questions: keywordQuestions(fromCv), leftOut: fromResume.required.filter((t) => !missing.has(t)) };
}

/**
 * keywordGapsAcross(lists) -> [{ term, jobs }]: the required posting terms cv.md never names, one list per prepared job
 * (keywordReport's missing, the batch item's resumeMissing), merged by alias group so each term is asked once with the
 * number of jobs that require it; most-required first, ties alphabetical. "Java or Go" and "Go or Java" are one term.
 */
export function keywordGapsAcross(lists = []) {
  const merged = new Map();
  for (const list of lists) {
    const seen = new Set();
    for (const raw of Array.isArray(list) ? list : []) {
      const term = String(raw ?? '').trim();
      if (!term) continue;
      const key = [...new Set(term.split(/\s+or\s+/i).map(aliasKey))].sort().join('|');
      if (seen.has(key)) continue;
      seen.add(key);
      const had = merged.get(key) ?? { term, jobs: 0 };
      had.jobs += 1;
      merged.set(key, had);
    }
  }
  return [...merged.values()].sort((a, b) => b.jobs - a.jobs || a.term.localeCompare(b.term));
}

/**
 * keywordGapLines(gaps, total) -> one line per merged term (keywordGapsAcross), each asked once before the session: a
 * term goes into cv.md only if true, never by code.
 */
export const keywordGapLines = (gaps = [], total = 0) => gaps.map((g) => `- ${g.term}: required by ${g.jobs} of ${total} job${total === 1 ? '' : 's'} here. Have you used it (a class, project, job or club)? If true, add a line naming it to cv.md before the session; if not, leave it off.`);

/**
 * requiredCarrier(postingTerms) -> carries(text): the alias keys of the posting's required terms (postingTermGroups
 * shape) a bullet names, for resume-tailor's page fit so the last bullet naming a required term drops last.
 */
export function requiredCarrier(postingTerms = []) {
  const groups = postingTerms
    .map((raw) => (typeof raw === 'string' ? { term: raw, required: true, alts: [] } : { term: String(raw?.term ?? ''), required: raw?.required !== false, alts: Array.isArray(raw?.alts) ? raw.alts.map(String) : [] }))
    .filter((g) => g.required && g.term.trim())
    .map((g) => ({ key: aliasKey(g.term), terms: [g.term, ...g.alts].map((t) => t.trim()).filter(Boolean) }));
  return (text) => groups.filter((g) => g.terms.some((t) => namesTerm(text, t))).map((g) => g.key);
}

const PRESENT = /^(build|builds|develop|develops|design|designs|lead|leads|manage|manages|create|creates|write|writes|implement|implements|maintain|maintains|own|owns|drive|drives|work|works|run|runs|test|tests|support|supports)$/i;
const SUMMARY = /^(summary|objective|profile|professional summary|career objective)$/i;
const GPA = /\bGPA\b[^0-9]{0,6}([0-4]\.\d{1,2})|([0-4]\.\d{1,2})\s*\/?\s*(?:4\.0)?\s*GPA\b/i;

const bulletsOf = (parsed) => parsed.sections.flatMap((s) => s.entries.flatMap((e) => e.bullets.map((b) => ({ ...b, entry: e }))));
const firstWord = (text) => (/^[A-Za-z][A-Za-z'-]*/.exec(text)?.[0] ?? '').toLowerCase();

// Counted case-blind, named as the first bullet wrote it.
function verbNotes(bullets, max) {
  const counts = new Map();
  for (const b of bullets) {
    const w = firstWord(b.text);
    if (!w) continue;
    const seen = counts.get(w);
    counts.set(w, { word: seen?.word ?? /^[A-Za-z][A-Za-z'-]*/.exec(b.text)[0], n: (seen?.n ?? 0) + 1 });
  }
  return [...counts.values()].filter((c) => c.n > max).map((c) => `verb repeat: "${c.word}" opens ${c.n} bullets (at most ${max})`);
}

function tenseNotes(bullets) {
  return bullets
    .filter((b) => !b.entry.current && b.entry.headerLines.length && (PRESENT.test(firstWord(b.text)) || /ing$/.test(firstWord(b.text))))
    .map((b) => `tense: "${b.text.slice(0, 60)}" is under an ended role; use past tense`);
}

/**
 * softChecks(cvText, posting, settings, { vocabulary, postingTerms }) -> notes (strings). settings: { verb_repeat_max,
 * gpa_min, links }. postingTerms are the terms of the posting's requirement lines (the caller extracts them, plain
 * strings or postingTermGroups' { term, required, alts }); those the cv never names give a note to add to cv.md only if
 * true (keywordGap: every required term, then the nice-to-have ones up to POSTING_TERMS_MAX). Without postingTerms,
 * vocabulary is the tool list matched against the posting; the skill-use check reads the cv's own Skills items.
 */
export function softChecks(cvText, posting, settings = {}, { vocabulary = [], postingTerms = null } = {}) {
  const parsed = parseResume(cvText);
  const bullets = bulletsOf(parsed);
  const allBullets = bullets.map((b) => b.text).join('\n');
  const notes = [];
  if (Array.isArray(postingTerms)) {
    // Plain strings keep the one capped note; terms from postingTermGroups list every missing required term first, then
    // the nice-to-have ones in their own note.
    const grouped = postingTerms.some((t) => t && typeof t === 'object');
    const gap = keywordGap(cvText, postingTerms);
    const absent = grouped ? gap.required : gap.required.slice(0, POSTING_TERMS_MAX);
    if (absent.length) notes.push(`posting asks for ${absent.join(', ')}; add to cv.md if true`);
    if (gap.preferred.length) notes.push(`posting would also like ${gap.preferred.join(', ')} (nice to have); add to cv.md if true`);
  } else {
    const missing = vocabulary.filter((v) => mentions(posting, v) && !mentions(cvText, v));
    if (missing.length) notes.push(`keyword coverage: the posting names ${missing.slice(0, 5).join(', ')} and the resume does not`);
  }
  notes.push(...verbNotes(bullets, Number.isInteger(settings.verb_repeat_max) ? settings.verb_repeat_max : 2));
  notes.push(...tenseNotes(bullets));
  const unused = cvVocabulary(cvText).filter((v) => !mentions(allBullets, v));
  if (unused.length) notes.push(`skills without a bullet: ${unused.slice(0, 5).join(', ')}${unused.length > 5 ? ` and ${unused.length - 5} more` : ''}`);
  const noNumber = bullets.filter((b) => !/\d/.test(b.text)).length;
  if (noNumber) notes.push(`bullets without a number: ${noNumber} of ${bullets.length}`);
  const gpa = GPA.exec(cvText);
  const value = gpa ? Number(gpa[1] ?? gpa[2]) : null;
  if (value !== null && typeof settings.gpa_min === 'number' && value < settings.gpa_min) notes.push(`GPA ${value} is shown and is below ${settings.gpa_min}; consider leaving it off`);
  const summary = parsed.sections.find((s) => SUMMARY.test(s.title));
  if (summary) notes.push(`a ${summary.title} section takes space a student resume rarely needs`);
  const contact = parsed.contactLines.join(' ').toLowerCase();
  for (const host of settings.links ?? []) if (!contact.includes(String(host).toLowerCase())) notes.push(`contact line has no ${host} link`);
  return notes;
}

/**
 * pageFill(layout) -> { fill, pages } or null with no text: fill = (top text y - lowest text y) / (page height - 2 x top
 * margin) on the first page, margins assumed symmetric; a second page means the resume overflowed.
 */
export function pageFill(layout) {
  const page = layout?.pages?.[0];
  if (!page?.items?.length) return null;
  const top = Math.max(...page.items.map((i) => i.y + (i.h ?? 0)));
  const low = Math.min(...page.items.map((i) => i.y));
  const printable = page.height - 2 * (page.height - top);
  return { fill: printable > 0 ? (top - low) / printable : 1, pages: layout.pages.length };
}

const flat = (s) => String(s).replace(/\s+/g, ' ').trim();

const cp = (...codes) => String.fromCodePoint(...codes);
const MIDDOT = cp(0xb7);

/**
 * atsChars(text) -> text as upstream generate-pdf.mjs prints it: its normalizeTextForATS character rewrites (sanitizeText),
 * one copy for both repos' check-resume, so the PDF text and the HTML it came from are compared in one form. Em and en
 * dash to "-", curly quotes to straight ones, the ellipsis to "...", zero-width characters dropped, a no-break space to a
 * space, the right and left arrows to " to " and " from ", the up and down arrows to a space, a middle dot (not the one
 * inside a Catalan "l.l") and a bullet glyph to " | ", the euro sign to "EUR " and the pound sign to "GBP ". Built from
 * code points so this file holds none of those characters. Its markdown rewrites drop characters too: **bold** and
 * _italic_ (cv.md writes titles as _Game Title_) print without their marks, so they come off here as well, under the
 * same rule (both underscores on a word boundary, a path or snake_case name and an email address kept). personal
 * local/v2/tests pins it to generate-pdf's output.
 */
export function atsChars(text) {
  return String(text ?? '')
    .replace(new RegExp(`[${cp(0x2014, 0x2013)}]`, 'g'), '-')
    .replace(new RegExp(`[${cp(0x201c, 0x201d, 0x201e, 0x201f)}]`, 'g'), '"')
    .replace(new RegExp(`[${cp(0x2018, 0x2019, 0x201a, 0x201b)}]`, 'g'), "'")
    .replace(new RegExp(cp(0x2026), 'g'), '...')
    .replace(new RegExp(`[${cp(0x200b, 0x200c, 0x200d, 0x2060, 0xfeff)}]`, 'g'), '')
    .replace(new RegExp(cp(0xa0), 'g'), ' ')
    .replace(new RegExp(`\\s*${cp(0x2192)}\\s*`, 'g'), ' to ')
    .replace(new RegExp(`\\s*${cp(0x2190)}\\s*`, 'g'), ' from ')
    .replace(new RegExp(`\\s*[${cp(0x2191, 0x2193)}]\\s*`, 'g'), ' ')
    .replace(new RegExp(`\\s*${MIDDOT}\\s*`, 'g'), (m, at, all) => (m === MIDDOT && /[lL]/.test(all[at - 1] ?? '') && /[lL]/.test(all[at + 1] ?? '') ? m : ' | '))
    .replace(new RegExp(`\\s*${cp(0x2022)}\\s*`, 'g'), ' | ')
    .replace(new RegExp(cp(0x20ac), 'g'), 'EUR ')
    .replace(new RegExp(cp(0xa3), 'g'), 'GBP ')
    .replace(/\*\*([^*]+?)\*\*/g, '$1')
    .replace(/(?<![\p{L}\p{N}_/\\])_(?=[^_\s])([^_\n]*?[^_\s])_(?![\p{L}\p{N}_/\\])/gu, (match, inner, at, whole) => {
      const word = /\S*$/.exec(whole.slice(0, at))[0] + /^\S*/.exec(whole.slice(at))[0];
      return word.includes('@') && !inner.includes('@') ? match : inner;
    });
}

// The text of each block element of the HTML a resume was rendered from (p, li, div, headings), entities decoded.
export function htmlBlocks(html) {
  return String(html ?? '')
    .replace(/<(style|script)\b[\s\S]*?<\/\1>/gi, ' ')
    .split(/<\/?(?:p|li|div|h[1-6]|ul|br|header|section)\b[^>]*>/i)
    .map((b) => flat(b.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&bull;/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>')))
    .filter(Boolean);
}

/**
 * shortWrapLines(pdfText, html) -> PDF text lines of one or two words that continue the previous line inside one source
 * block: a wrap that leaves a near-empty line. A block that is itself one or two words is a real line, not a wrap.
 */
export function shortWrapLines(pdfText, html) {
  const blocks = htmlBlocks(html);
  const lines = String(pdfText ?? '').split('\n').map(flat);
  const out = [];
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    const words = line.split(' ').filter(Boolean).length;
    if (!line || words > 2 || !lines[i - 1] || blocks.includes(line)) continue;
    const seam = `${lines[i - 1].slice(-40)} ${line}`;
    if (blocks.some((b) => b.endsWith(seam) || b.includes(`${seam} `))) out.push(line);
  }
  return out;
}

