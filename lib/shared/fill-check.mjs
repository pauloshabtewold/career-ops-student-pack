// Shared module. Source of truth: career-ops-student-pack lib/shared/fill-check.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// Bullet bank fill check. A tailored resume that fills less than about 90% of its page looks unfinished, and the only
// honest way to fill it is with more of the user's own facts. So a short page produces targeted questions for the
// user (never invented content), a near-empty bank produces the guided intake, and a Relevant Coursework line may fill
// the gap, built only from courses the user named. Pure: takes text, the bank object and the measured fill.
// ---- Copied verbatim from bullet-bank.mjs (exports dropped, only the helpers this file uses): shared modules import
// only node: builtins, so each file carries what it needs. Change them in bullet-bank.mjs first, then copy them here
// unchanged; tests/shared/copied-blocks.test.mjs compares every copied declaration with its source.
const TOP_BULLET = /^[-*]\s+/;

const SUB_BULLET = /^\s+[-*]\s+/;

const PROJECT_HEADER = /^[-*]\s+\*\*([^*]+)\*\*/;

const SKILL_LABEL = /^(?:\*\*[^*]+?:\*\*|\*\*[^*]+?\*\*:|[A-Z][\w &/+-]{0,40}:)\s*/;

const CURRENT = /\b(present|current|now)\b/i;

const normalizeText = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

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

const activeBullets = (bank) => (bank?.bullets ?? []).filter((b) => b.status === 'active');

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

// The bank's distinct facts: active cv, user and approved bullets, one per entry and wording. An ai-reword is another
// wording of a bullet already counted, so it adds nothing to the page, the questions or the intake count.
const FACT_KINDS = new Set(['cv', 'user', 'ai-approved']);
export function factBullets(bank) {
  const seen = new Set();
  return activeBullets(bank).filter((b) => {
    const k = `${b.entry}|${String(b.text ?? '').replace(/\s+/g, ' ').trim().toLowerCase()}`;
    if (!FACT_KINDS.has(b.source?.kind) || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// Below this share of the printable height the page looks unfinished (the same bar as resume-checks FILL_MIN).
export const FILL_TARGET = 0.9;
// Printed lines on one letter page of the v2 resume look; a bullet runs about 1.5 lines.
export const LINES_PER_PAGE = 54;
export const LINES_PER_BULLET = 1.5;
// Fewer active work and project bullets than this is a near-empty bank: questions about thin entries cannot fill a
// page, so the user gets the guided intake instead.
export const INTAKE_MIN_BULLETS = 4;
export const MAX_QUESTIONS = 8;
export const COURSEWORK_LABEL = 'Relevant Coursework';

const COURSEWORK = /\b(relevant\s+)?(coursework|courses)\b/i;
const DIGIT = /\d/;

/** missingBullets(fill) -> bullets that would bring a page at fill up to FILL_TARGET (0 when already there). */
export function missingBullets(fill) {
  if (typeof fill !== 'number' || !Number.isFinite(fill) || fill >= FILL_TARGET) return 0;
  return Math.max(1, Math.ceil(((FILL_TARGET - fill) * LINES_PER_PAGE) / LINES_PER_BULLET));
}

/** userCoursework(bank) -> the course names the user stated (bank.coursework), in order, without duplicates. */
export function userCoursework(bank) {
  const seen = new Set();
  const out = [];
  for (const c of bank?.coursework ?? []) {
    const name = normalizeText(typeof c === 'string' ? c : c?.name);
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    out.push(name);
  }
  return out;
}

/**
 * addCoursework(bank, names, { today }) -> { bank, added }: courses the user named, each tagged with the date they
 * said it. Comma or semicolon separated text is split; a course already listed is kept once.
 */
export function addCoursework(bank, names, { today }) {
  const list = (Array.isArray(names) ? names : String(names ?? '').split(/[,;]/)).map(normalizeText).filter(Boolean);
  const known = new Set(userCoursework(bank).map((n) => n.toLowerCase()));
  const added = [];
  const coursework = [...(bank?.coursework ?? [])];
  for (const name of list) {
    if (known.has(name.toLowerCase())) continue;
    known.add(name.toLowerCase());
    coursework.push({ name, source: { kind: 'user', date: today } });
    added.push(name);
  }
  return { bank: { ...bank, coursework }, added };
}

const hasCoursework = (cvText) => parseResume(cvText).sections.some((s) => s.kind === 'education' && s.lines.some((l) => COURSEWORK.test(l)));

/**
 * insertCoursework(cvText, courses) -> cv text with a "- Relevant Coursework: a, b" line as the last line of the first
 * Education section; unchanged when there is no Education section, no course, or a coursework line already.
 */
export function insertCoursework(cvText, courses) {
  const names = (courses ?? []).map(normalizeText).filter(Boolean);
  if (!names.length || hasCoursework(cvText)) return cvText;
  const lines = String(cvText).split('\n');
  const start = lines.findIndex((l) => l.startsWith('## ') && sectionKind(l.slice(3).trim()) === 'education');
  if (start === -1) return cvText;
  let end = lines.findIndex((l, i) => i > start && l.startsWith('## '));
  if (end === -1) end = lines.length;
  let last = end - 1;
  while (last > start && !lines[last].trim()) last -= 1;
  lines.splice(last + 1, 0, `- ${COURSEWORK_LABEL}: ${names.join(', ')}`);
  return lines.join('\n');
}

/**
 * intakeQuestions(cvText) -> the guided intake for a near-empty bank, one question per step, in resume section order:
 * education and courses, each job or role, projects, skills, then activities. Each asks for facts only the user has.
 */
export function intakeQuestions(cvText) {
  const parsed = parseResume(cvText);
  const out = [];
  const edu = parsed.sections.find((s) => s.kind === 'education');
  out.push(edu
    ? 'Education: which 4-6 courses fit the jobs you want, and any honors, GPA (if 3.0 or higher) or study abroad?'
    : 'Education: your school, degree, major and expected graduation month, plus 4-6 courses that fit the jobs you want.');
  const jobs = parsed.sections.filter((s) => s.kind === 'work').flatMap((s) => s.entries.filter((e) => e.title || e.bullets.length));
  for (const e of jobs) {
    const name = e.title || normalizeText(e.bullets[0]?.text).slice(0, 60);
    out.push(`${name}: list 2-3 things you did there. For each: what you worked on, the tool or method you used, and the result (a number if you have one).`);
  }
  if (!jobs.length) out.push('Work: any job, internship, research, TA or volunteer role? For each: where, your title, the months, and 2-3 things you did.');
  out.push(parsed.sections.some((s) => s.kind === 'projects' && s.entries.length)
    ? 'Projects: for each project, what did you build, with what tools, and what came out of it (users, speed, a grade, an award)?'
    : 'Projects: 1-3 class, club, hackathon or personal projects. For each: what you built, the tools, and the result.');
  out.push('Skills: which tools, languages, lab methods or certifications have you actually used, and where?');
  out.push('Activities: clubs, leadership roles, competitions or volunteering worth a line, with your role and dates?');
  return out;
}

const entriesOf = (parsed) => parsed.sections.filter((s) => s.kind === 'work' || s.kind === 'projects').flatMap((s) => s.entries.filter((e) => e.title).map((e) => ({ ...e, section: s })));

/**
 * fillQuestions(cvText, bank, n) -> at most n targeted questions, most useful first: entries with the fewest bullets,
 * bullets without a number, skills no bullet shows, a missing Projects section, a missing coursework line. Every
 * question asks the user for a fact; none proposes one.
 */
export function fillQuestions(cvText, bank, n = MAX_QUESTIONS) {
  const parsed = parseResume(cvText);
  const out = [];
  // Bullets the user added or approved count with the cv's own: they are what the tailored resume can use.
  const cvTexts = new Set(entriesOf(parsed).flatMap((e) => e.bullets.map((b) => `${e.title}|${b.text.replace(/\s+/g, ' ').trim().toLowerCase()}`)));
  const added = factBullets(bank).filter((b) => b.source?.kind !== 'cv' && !cvTexts.has(`${b.entry}|${b.text.replace(/\s+/g, ' ').trim().toLowerCase()}`));
  const countOf = (e) => e.bullets.length + added.filter((b) => b.entry === e.title).length;
  const entries = entriesOf(parsed).sort((a, b) => countOf(a) - countOf(b));
  for (const e of entries.filter((x) => countOf(x) <= 2)) {
    const n = countOf(e);
    out.push(`${e.title}: ${n === 1 ? 'one bullet' : `${n} bullets`}. What else did you do there? Name the task, the tool or method, and the result.`);
  }
  for (const b of factBullets(bank).filter((x) => !DIGIT.test(x.text)).slice(0, 3)) {
    out.push(`${b.entry || b.section}: "${b.text}" has no number. How many, how much, how fast or how often? Say none if there is no figure you can stand behind.`);
  }
  const bulletText = [...entries.flatMap((e) => e.bullets.map((b) => b.text)), ...factBullets(bank).map((b) => String(b.text ?? ''))].join('\n').toLowerCase();
  const unused = cvVocabulary(cvText).filter((v) => !bulletText.includes(v.toLowerCase())).slice(0, 2);
  for (const v of unused) out.push(`Skills lists ${v}, and no bullet shows it. Where did you use ${v}, and what came of it?`);
  if (!parsed.sections.some((s) => s.kind === 'projects')) out.push('No Projects section. Any class, club, hackathon or personal project worth a line?');
  if (!hasCoursework(cvText) && !userCoursework(bank).length) out.push('No coursework line under Education. Which 4-6 courses fit the roles you apply to?');
  return [...new Set(out)].slice(0, Math.max(0, n));
}

/**
 * fillCheck({ fill, pages, cvText, bank }) -> { status, missing, questions, coursework }.
 * status: intake (near-empty bank: guided intake questions), short (one page under FILL_TARGET: targeted questions),
 * unmeasured (no fill reading), ok. missing: bullets the page needs. coursework: { courses, text } when the user's own
 * courses can fill the gap (the resume has no coursework line yet), else null.
 */
export function fillCheck({ fill = null, pages = 1, cvText, bank }) {
  const banked = factBullets(bank).length;
  const courses = userCoursework(bank);
  const coursework = courses.length && !hasCoursework(cvText) ? { courses, text: insertCoursework(cvText, courses) } : null;
  if (banked < INTAKE_MIN_BULLETS) return { status: 'intake', missing: Math.max(missingBullets(fill), INTAKE_MIN_BULLETS - banked), questions: intakeQuestions(cvText), coursework };
  if (typeof fill !== 'number' || !Number.isFinite(fill)) return { status: 'unmeasured', missing: 0, questions: [], coursework: null };
  if (pages !== 1 || fill >= FILL_TARGET) return { status: 'ok', missing: 0, questions: [], coursework: null };
  const missing = missingBullets(fill);
  return { status: 'short', missing, questions: fillQuestions(cvText, bank, Math.min(MAX_QUESTIONS, Math.max(3, missing + 1))), coursework };
}
