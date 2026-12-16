#!/usr/bin/env node
// Builds the one ATS-safe resume from cv.md: a small markdown subset into templates/resume/resume.template.html, then a
// one-page PDF through upstream generate-pdf.mjs as a child process (the pack never imports upstream code).
// cv.md subset: "# Name" (a "CV -- " prefix is cut), contact as one "a | b | c" line or "**Label:** value" lines,
// "## Section", "- bullet", plain paragraphs, and entries in either of two forms:
// - the upstream cv.md layout (examples/cv-example.md, what onboarding writes): "### Org -- Location" (an em or en dash
//   works too), then a "**Title** (extra)" line and a dates line, and in Projects "- **Name** (stack) -- link" lines;
//   rendered as in the personal resume: the org bold with its location on the right, the title italic with its dates on
//   the right (an Education degree plain, with its GPA), a project "Name | stack" with its link on the right;
// - the short form "### Title | Dates": a last part that reads as dates, or as a link, goes to the right.
// A right-hand cell is a flex sibling of the left one, so text order stays left then right on one line.
// The render goes to resume.draft.pdf; promoteResume moves it over resume.pdf only after its read passes (the CLI's
// pdf.js read here, setup's and fill-plan's ATS check), so a failed build never leaves a new-looking resume.pdf that the
// freshness gate (lib/ats-read.mjs staleness) would take as current.
// Section order: --order, else the primary preset's (resume.skills_second puts Skills right after Education: resumeOrder),
// else DEFAULT_ORDER.
// --letter FILE --out FILE.pdf renders a cover letter text file to a PDF instead (renderLetter), framed by the
// config/profile.yml name, contact line and today's date (letterHeader).
// Usage: build-resume.mjs [--cv FILE] [--out DIR] [--order "Education,Experience,Projects,Skills"] [--html-only] [--root R]
//        build-resume.mjs --letter FILE.txt --out FILE.pdf [--root R]
// The PDF render launches a headless browser, so the configured browser-slot command (BROWSER_SLOT_CMD, else
// config browser.slot_cmd) runs first; any non-zero exit means no render is spawned this time.
// Exit 0 ok, 1 render or read failed, 2 usage, 4 waiting for a browser slot.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { UsageError, isMain, parseArgs, runCli } from '../lib/args.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { runResult } from '../lib/run.mjs';
import { resolveSlotCommand, runSlotCommand } from '../lib/browser-slot.mjs';
import { readReport, readResume } from '../lib/ats-read.mjs';
import { letterHtml } from '../lib/shared/app-package.mjs';
import * as yaml from 'js-yaml';
import { createClock } from '../lib/clock.mjs';
import { loadMerged } from '../lib/presets.mjs';

const PACK_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
export const DEFAULT_ORDER = Object.freeze(['Education', 'Experience', 'Projects', 'Skills']);
export const SKILLS_SECOND_ORDER = Object.freeze(['Education', 'Skills', 'Experience', 'Projects']);

// The section order of the student's resume: SKILLS_SECOND_ORDER when the primary preset sets resume.skills_second
// (software-cs), else DEFAULT_ORDER. A preset that cannot be read keeps DEFAULT_ORDER.
export function resumeOrder(config, opts = {}) {
  if (!config?.presets?.length) return DEFAULT_ORDER;
  try {
    return loadMerged(config.presets, opts)?.resume?.skills_second === true ? SKILLS_SECOND_ORDER : DEFAULT_ORDER;
  } catch {
    return DEFAULT_ORDER;
  }
}

// "2026-12-15" as "December 15, 2026".
const longDate = (day) => new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', year: 'numeric', month: 'long', day: 'numeric' });

// The letter's header from config/profile.yml: the candidate's full name, email, phone, LinkedIn and GitHub (an empty
// field is left out, never a placeholder) and today's date in the student's time zone. null without a name, so a
// profile with no name renders the body only.
export function letterHeader(root, { config = null, profile = null, today = null } = {}) {
  let doc = profile;
  if (!doc) {
    const file = join(resolvePaths({ root }).configDir, 'profile.yml');
    try {
      doc = existsSync(file) ? yaml.load(readFileSync(file, 'utf8')) ?? {} : {};
    } catch {
      doc = {};
    }
  }
  const candidate = doc?.candidate && typeof doc.candidate === 'object' ? doc.candidate : {};
  const field = (v) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');
  const name = field(candidate.full_name);
  if (!name) return null;
  const day = today ?? createClock({ timezone: config?.timezone }).today();
  return { name, email: field(candidate.email), phone: field(candidate.phone), links: [field(candidate.linkedin), field(candidate.github)].filter(Boolean), date: longDate(day) };
}
const TEMPLATE = join(PACK_ROOT, 'templates', 'resume', 'resume.template.html');

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// Hyphenated tokens and date ranges stay on one line, so a parser never reads "2023-" and "2027" as two tokens.
const keepWhole = (s) => esc(s).replace(/\b[A-Za-z0-9]+(?:-[A-Za-z0-9]+)+\b/g, (t) => `<span class="nowrap">${t}</span>`);
// "**Languages:** Python" -> bold label, as in the reference layout. A plain "Coursework: databases" label counts only
// in Education (plain), where detail lines are label lines; elsewhere "Did X: then Y" is a sentence.
const labeled = (s, plain = false) => {
  const m = /^\*\*([^*]{1,40}?)(?::\*\*|\*\*:)\s*(.*)$/.exec(s) ?? (plain ? /^([A-Z][A-Za-z &/]{0,30}):\s+(.*)$/.exec(s) : null);
  return m ? `<b>${esc(m[1])}:</b> ${keepWhole(m[2].replace(/\*\*/g, ''))}` : keepWhole(s.replace(/\*\*/g, ''));
};
const DATES = /\b(19|20)\d{2}\b|\bPresent\b/i;
const WEB = /^(https?:\/\/)?([\w-]+\.)+[a-z]{2,}(\/\S*)?$/i;
// An email or a web address becomes a link; anything else stays text.
const linkOf = (v) => {
  const href = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v) ? `mailto:${v}` : WEB.test(v) ? (/^https?:/i.test(v) ? v : `https://${v}`) : '';
  return href ? `<a href="${esc(href)}">${esc(v)}</a>` : keepWhole(v);
};
// The org line's separator: two or more hyphens, an em dash or an en dash, with spaces around it.
const ORG_SEP = /\s+(?:-{2,}|\u2014|\u2013)\s+/;

// Parses cv.md into name, contact items and sections; HTML comments are dropped.
export function parseCv(text) {
  const lines = String(text).replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/);
  const cv = { name: '', contact: [], sections: [] };
  let section = null;
  let org = null;
  let pending = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line === 'SYNTHETIC FIXTURE') continue;
    const projects = /project/i.test(section?.title ?? '');
    if (line.startsWith('# ')) cv.name = line.slice(2).replace(/^CV\s*-+\s*/i, '').trim();
    else if (line.startsWith('## ')) {
      cv.sections.push((section = { title: line.slice(3).trim(), items: [] }));
      org = null;
      pending = null;
    } else if (!section) {
      const m = /^\*\*([^*]+):\*\*\s*(.+)$/.exec(line);
      if (m) cv.contact.push(m[2].trim());
      else if (!cv.contact.length) cv.contact.push(...line.split(/\s*\|\s*/).filter(Boolean));
    } else if (line.startsWith('### ')) {
      const head = line.slice(4).trim();
      // A " | " part marks the short form, whose dates may hold the same dash ("Jun 2025 -- Aug 2025").
      const [name, ...place] = /\s\|\s/.test(head) ? [head] : head.split(ORG_SEP);
      org = place.length ? { name: name.trim(), place: place.join(', ').trim() } : null;
      if (org) section.items.push({ kind: 'org', ...org });
      else section.items.push({ kind: 'entry', text: head });
    } else if (org && /^\*\*[^*]+\*\*/.test(line) && !/^\*\*[^*]+:\*\*/.test(line)) {
      const m = /^\*\*([^*]+)\*\*\s*(?:\(([^)]*)\))?\s*(.*)$/.exec(line);
      // A title line that carries its own dates ("**Intern** Jun 2025 - Aug 2025") needs no dates line.
      if (m[3] && DATES.test(m[3])) section.items.push({ kind: 'role', role: m[1].trim(), extra: (m[2] ?? '').trim(), dates: m[3].trim() });
      else pending = { role: m[1].trim(), extra: (m[2] ?? '').trim() };
    } else if (pending && DATES.test(line) && !/^[-*] /.test(line)) {
      section.items.push({ kind: 'role', ...pending, dates: line });
      pending = null;
    } else if (projects && /^[-*] \*\*[^*]+\*\*/.test(line) && !/^[-*] \*\*[^*]+?(?::\*\*|\*\*:)/.test(line)) {
      const m = /^[-*] \*\*([^*]+)\*\*\s*(?:\(([^)]*)\))?\s*(?:(?:-{2,}|\u2014|\u2013)\s*(.*))?$/.exec(line);
      if (m) section.items.push({ kind: 'project', name: m[1].trim(), stack: (m[2] ?? '').trim(), link: (m[3] ?? '').trim() });
      else section.items.push({ kind: 'bullet', text: line.slice(2).trim() });
    } else if (/^[-*] /.test(line)) section.items.push({ kind: 'bullet', text: line.slice(2).trim() });
    else {
      if (pending) section.items.push({ kind: 'role', ...pending, dates: '' });
      pending = null;
      section.items.push({ kind: 'para', text: line });
    }
  }
  return cv;
}

const row = (left, right, cls = 'row') => `<div class="${cls}"><span>${left}</span>${right ? `<span class="r">${right}</span>` : ''}</div>`;
// "Acme (Contract via Example Staffing)" -> bold name, plain parenthetical, as in the personal resume.
const orgName = (name) => {
  const m = /^(.*?)\s*(\([^)]*\))\s*$/.exec(name);
  return m ? `<b>${keepWhole(m[1])}</b> ${keepWhole(m[2])}` : `<b>${keepWhole(name)}</b>`;
};
// A project's link cell: the bare address, shown and linked.
const projectLink = (link) => (WEB.test(link) ? linkOf(link) : keepWhole(link));

function roleHtml(item, education) {
  const right = item.dates ? `<span class="nowrap">${esc(item.dates)}</span>` : '';
  if (education) {
    const gpa = item.extra ? `, ${item.extra.replace(/^GPA\s*:?\s*/i, 'GPA ')}` : '';
    return row(`${keepWhole(item.role)}${esc(gpa)}`, right);
  }
  return row(`<i>${keepWhole(item.extra ? `${item.role} (${item.extra})` : item.role)}</i>`, right);
}

function renderSection(section) {
  const education = /education/i.test(section.title);
  const out = [`<h2>${esc(section.title)}</h2>`];
  let list = [];
  const flush = () => {
    if (list.length) out.push(`<ul>${list.join('')}</ul>`);
    list = [];
  };
  for (const item of section.items) {
    // Education detail lines (degree, coursework) read as plain lines under the school, as in the reference layout.
    if (item.kind === 'bullet' && !education) {
      list.push(`<li>&bull; ${labeled(item.text)}</li>`);
      continue;
    }
    flush();
    if (item.kind === 'org') out.push(row(orgName(item.name), keepWhole(item.place), 'row org'));
    else if (item.kind === 'role') out.push(roleHtml(item, education));
    else if (item.kind === 'project') {
      const left = [`<b>${keepWhole(item.name)}</b>`, ...(item.stack ? [keepWhole(item.stack)] : [])].join(' | ');
      out.push(row(left, item.link && projectLink(item.link), 'row org'));
    } else if (item.kind === 'entry') {
      // "Title | Dates": a last part that reads as dates (or as a link) goes to the right; the other parts stay left.
      const parts = item.text.split(/\s+\|\s+/);
      const last = parts.length > 1 ? parts.at(-1) : '';
      const right = DATES.test(last) ? esc(parts.pop()) : WEB.test(last) ? linkOf(parts.pop()) : '';
      const left = parts.map((p, i) => (i === 0 ? `<b>${keepWhole(p)}</b>` : keepWhole(p))).join(' | ');
      out.push(row(left, right));
    } else out.push(`<p>${labeled(item.text, education)}</p>`);
  }
  flush();
  return out.join('\n');
}

// A section that introduces the candidate leads, as on most resumes.
const LEAD_SECTION = /^(?:(?:professional|career)\s+)?(?:summary|objective|profile)$/i;
const wordsOf = (t) => t.toLowerCase().split(/[^a-z0-9+#]+/).filter(Boolean);

// A summary first unless the order names it, then sections in the given order, then any others in cv.md order. A title
// matches an order entry exactly, else when it holds the entry's words, so "Work Experience" and "Technical Skills" rank
// as Experience and Skills instead of falling to the end.
export function rankSections(sections, order = DEFAULT_ORDER) {
  const rank = (t) => {
    const exact = order.findIndex((o) => o.toLowerCase() === t.toLowerCase());
    if (exact !== -1) return exact;
    const have = new Set(wordsOf(t));
    const i = order.findIndex((o) => wordsOf(o).every((w) => have.has(w)));
    if (i !== -1) return i;
    return LEAD_SECTION.test(t.trim()) ? -1 : order.length;
  };
  return [...sections].sort((a, b) => rank(a.title) - rank(b.title));
}

export function renderHtml(cv, order = DEFAULT_ORDER, template = readFileSync(TEMPLATE, 'utf8')) {
  const sections = rankSections(cv.sections, order);
  const contact = cv.contact.map(linkOf).join(' | ');
  return template.replace(/\{\{name\}\}/g, esc(cv.name)).replace('{{contact}}', contact).replace('{{sections}}', sections.map(renderSection).join('\n'));
}

// The tagged pass, run as a child in the upstream root so `playwright` resolves from upstream's install (the pack
// never imports it). A tagged PDF carries reading order, so readers such as macOS PDFKit keep a right-aligned date on
// its school or role line instead of collecting every date at the end of the page. It renders the same HTML with the
// same @page rule generate-pdf injects, then keeps the tagged file only when it is one page and its words equal the
// generate-pdf file's words. It applies generate-pdf's common ATS character rewrites (dashes, smart quotes) first;
// any other difference keeps the generate-pdf file.
// argv: html, pdf, unpdf module URL. Exit 0 replaced, 3 kept (pages or words differ), anything else a render error.
// One string per line, so lint-imports reads the child source as data, which it is: it runs only through child_process.
export const TAGGED_SCRIPT = [
  `import { readFileSync, renameSync, rmSync } from 'node:fs';`,
  `import { chromium } from 'playwright';`,
  `const [html, pdf, unpdfUrl] = process.argv.slice(1);`,
  `const { getDocumentProxy, extractText } = await import(unpdfUrl);`,
  `const tmp = pdf + '.tagged.pdf';`,
  `const page = '<style>@page { size: letter; margin: var(--page-margin, 0.6in); }</style>';`,
  `// generate-pdf's ATS character rewrites that a cv commonly has, on text only (style and script blocks are skipped, as`,
  `// generate-pdf masks them); any rewrite it does beyond these fails the word check below.`,
  `const ats = (t) => t.replace(/[\\u2013\\u2014]/g, '-').replace(/[\\u201C-\\u201F]/g, '"').replace(/[\\u2018-\\u201B]/g, "'")`,
  `  .replace(/\\u2026/g, '...').replace(/[\\u200B-\\u200D\\u2060\\uFEFF]/g, '').replace(/\\u00A0/g, ' ');`,
  `const src = readFileSync(html, 'utf8').split(/(<(?:style|script)\\b[\\s\\S]*?<\\/(?:style|script)>)/i)`,
  `  .map((part, i) => (i % 2 ? part : part.replace(/>([^<]*)</g, (m, t) => '>' + ats(t) + '<'))).join('');`,
  `const read = async (f) => extractText(await getDocumentProxy(new Uint8Array(readFileSync(f))), { mergePages: true });`,
  `const words = (t) => t.split(/\\s+/).filter(Boolean).sort().join(' ');`,
  `let kept = false;`,
  `try {`,
  `  const browser = await chromium.launch();`,
  `  try {`,
  `    // JavaScript off and no network, as generate-pdf renders: the page is static text and system fonts.`,
  `    const ctx = await browser.newContext({ javaScriptEnabled: false });`,
  `    await ctx.route('**/*', (r) => r.abort());`,
  `    const p = await ctx.newPage();`,
  `    await p.setContent(src.includes('</head>') ? src.replace('</head>', page + '</head>') : page + src, { waitUntil: 'load' });`,
  `    await p.pdf({ path: tmp, printBackground: true, margin: { top: '0', right: '0', bottom: '0', left: '0' }, preferCSSPageSize: true, tagged: true });`,
  `  } finally {`,
  `    await browser.close();`,
  `  }`,
  `  const [a, b] = [await read(pdf), await read(tmp)];`,
  `  kept = b.totalPages !== 1 || words(a.text) !== words(b.text);`,
  `  if (!kept) renameSync(tmp, pdf);`,
  `} finally {`,
  `  rmSync(tmp, { force: true });`,
  `}`,
  `if (kept) process.exit(3);`,
].join('\n');

// Renders html to a one-page letter PDF through generate-pdf.mjs with strict page checking, then swaps in the tagged
// copy when it matches (TAGGED_SCRIPT). A failed tagged pass never fails the render: the generate-pdf file stays, and
// taggedError carries the reason when the pass broke (exit 3, a mismatch, is a normal keep and carries none).
export function renderPdf({ root, html, pdf, runner = runResult }) {
  const res = runner(process.execPath, [join(root, 'generate-pdf.mjs'), html, pdf, '--format=letter', '--max-pages=1', '--strict-pages'], { cwd: root, timeout: 120 * 1000 });
  if (res.code !== 0) return res;
  let tag;
  try {
    tag = runner(process.execPath, ['--input-type=module', '-e', TAGGED_SCRIPT, html, pdf, import.meta.resolve('unpdf')], { cwd: root, timeout: 120 * 1000 });
  } catch (err) {
    tag = { code: 1, stderr: String(err?.message ?? err) };
  }
  const broke = tag.code !== 0 && tag.code !== 3;
  return { ...res, tagged: tag.code === 0, taggedError: broke ? (String(tag.stderr || tag.stdout || '').trim().split('\n')[0] || `exit ${tag.code}`) : null };
}

export const EXIT_WAIT = 4;

// The browser-slot gate before any PDF render: null when the render may start, else the slot command's exit code. With
// no slot command configured the render starts.
export function slotRefusal({ env = process.env, config = null, runSlot = runSlotCommand } = {}) {
  const slot = resolveSlotCommand({ env, config });
  if (!slot) return null;
  const code = runSlot(slot);
  return code === 0 ? null : code;
}

// Parses the cv, writes the template HTML into outDir, and renders the PDF unless htmlOnly is set. The render runs only
// after the browser-slot gate passes; a refused slot returns code 4 (waiting) and spawns nothing. pdf is the draft
// render (resume.draft.pdf) and final the resume.pdf it replaces once its read passes (promoteResume); a failed render
// leaves no draft behind.
export function buildResume({ root, cvFile, outDir, order = null, htmlOnly = false, runner, config = null, env = process.env, runSlot = runSlotCommand }) {
  order = order ?? resumeOrder(config, { root });
  const cv = parseCv(readFileSync(cvFile, 'utf8'));
  mkdirSync(outDir, { recursive: true });
  const html = join(outDir, 'resume.html');
  const final = join(outDir, 'resume.pdf');
  const pdf = join(outDir, 'resume.draft.pdf');
  writeFileSync(html, renderHtml(cv, order));
  if (htmlOnly) return { code: 0, html, pdf: null };
  const refused = slotRefusal({ env, config, runSlot });
  if (refused !== null) return { code: EXIT_WAIT, html, pdf: null, error: `waiting for a browser slot (hook exit ${refused}); run this again in a few minutes` };
  const res = renderPdf({ root, html, pdf, runner });
  if (res.code !== 0) rmSync(pdf, { force: true });
  return { code: res.code === 0 ? 0 : 1, html, pdf, final, tagged: Boolean(res.tagged), taggedError: res.taggedError ?? null, error: res.code === 0 ? null : failureLine(res.stderr || res.stdout) };
}

// The cover letter upload as a PDF: the letter's text file (lib/shared/app-package.mjs letterHtml) rendered through the
// same slot gate and generate-pdf render as the resume, so every letter a form receives is a PDF. The letter already
// passed cover.mjs's fact gate, which also grounds the posting's company and role names; generate-pdf's cv gate reads
// cv.md alone and would refuse those names, so it is skipped for the letter. The render goes to a side file and replaces
// pdf only once it passed. Returns { code, pdf, error }: code 4 waiting for a browser slot, 1 a failed render.
export function renderLetter({ root, letter, pdf, runner = runResult, config = null, env = process.env, runSlot = runSlotCommand, header = undefined }) {
  const html = pdf.replace(/\.pdf$/i, '') + '.html';
  mkdirSync(dirname(pdf), { recursive: true });
  writeFileSync(html, letterHtml(readFileSync(letter, 'utf8'), header === undefined ? letterHeader(root, { config }) : header));
  const refused = slotRefusal({ env, config, runSlot });
  if (refused !== null) return { code: EXIT_WAIT, pdf: null, error: `waiting for a browser slot (hook exit ${refused}); run this again in a few minutes` };
  const draft = pdf.replace(/\.pdf$/i, '') + '.draft.pdf';
  const res = runner(process.execPath, [join(root, 'generate-pdf.mjs'), html, draft, '--format=letter', '--max-pages=1', '--strict-pages', '--kind=cover', '--skip-fact-check'], { cwd: root, timeout: 120 * 1000 });
  if (res.code !== 0 || !existsSync(draft)) {
    rmSync(draft, { force: true });
    return { code: 1, pdf: null, error: failureLine(res.stderr || res.stdout) || `generate-pdf exit ${res.code}` };
  }
  renameSync(draft, pdf);
  return { code: 0, pdf, error: null };
}

// A draft whose read passed replaces resume.pdf; returns the build with pdf naming the promoted file. A build with no
// draft (a test double that wrote resume.pdf itself) is returned as it is.
export function promoteResume(built) {
  if (!built?.pdf || !built.final || built.pdf === built.final || !existsSync(built.pdf)) return built;
  renameSync(built.pdf, built.final);
  return { ...built, pdf: built.final };
}

// A draft whose read failed is removed, so the previous resume.pdf (if any) stays the current one.
export function discardResume(built) {
  if (built?.pdf && built.final && built.pdf !== built.final) rmSync(built.pdf, { force: true });
}

// The line naming why a render failed: generate-pdf marks it with a cross, and warnings it printed first (an unchecked
// fact gate) would otherwise hide a page overflow from the page fit.
export function failureLine(text) {
  const lines = String(text ?? '').trim().split('\n');
  return lines.find((l) => l.startsWith('\u274C')) ?? lines[0];
}

async function main() {
  const { flags } = parseArgs(process.argv.slice(2), { flags: { cv: 'string', out: 'string', order: 'string', 'html-only': 'boolean', letter: 'string' } });
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const config = await loadStudentConfig({ root: paths.root }).catch(() => null);
  if (flags.letter) {
    if (!flags.out || !/\.pdf$/i.test(flags.out)) throw new UsageError('--letter needs --out FILE.pdf');
    if (!existsSync(flags.letter)) throw new UsageError(`no letter file at ${flags.letter}`);
    const res = renderLetter({ root: paths.root, letter: flags.letter, pdf: flags.out, config });
    console.log(res.code === 0 ? `build-resume: wrote ${res.pdf}` : res.code === EXIT_WAIT ? `build-resume: ${res.error}` : `build-resume: cover letter PDF render failed: ${res.error}`);
    return res.code;
  }
  const cvFile = flags.cv ?? join(paths.root, 'cv.md');
  if (!existsSync(cvFile)) throw new UsageError(`no cv file at ${cvFile}`);
  const order = flags.order ? flags.order.split(',').map((s) => s.trim()).filter(Boolean) : resumeOrder(config, { root: paths.root });
  const res = buildResume({ root: paths.root, cvFile, outDir: flags.out ?? join(paths.dataDir, 'resume'), order, htmlOnly: Boolean(flags.htmlOnly), config });
  if (res.code === EXIT_WAIT) console.log(`build-resume: ${res.error}`);
  else if (res.code !== 0) console.log(`build-resume: PDF render failed: ${res.error}`);
  else if (!res.pdf) console.log(`build-resume: wrote ${res.html}`);
  if (res.taggedError) console.log(`build-resume: kept the untagged PDF; the tagged pass failed: ${res.taggedError}`);
  if (res.code !== 0 || !res.pdf) return res.code;
  const code = await reportRead({ pdf: res.pdf, html: res.html });
  if (code !== 0) {
    discardResume(res);
    console.log(`build-resume: kept ${existsSync(res.final) ? 'the previous' : 'no'} PDF at ${res.final}`);
    return code;
  }
  promoteResume(res);
  console.log(`build-resume: wrote ${res.final}`);
  return 0;
}

// The two-reader read of a fresh render (lib/ats-read.mjs), printed. A pdf.js problem means the render is wrong: exit 1.
export async function reportRead({ pdf, html, read = readResume, say = console.log }) {
  const r = await read({ pdf, html: readFileSync(html, 'utf8') });
  for (const l of readReport(r, { withLines: true })) say(`build-resume: ${l}`);
  // An unread PDF is not a pass: nothing then shows its reading order is right.
  if (!r.pdfjs.ran) {
    say(`build-resume: ATS read failed: pdf.js could not read the PDF (${r.pdfjs.note})`);
    return 1;
  }
  if (!r.pdfjs.problems.length) return 0;
  say(`build-resume: ATS read failed (pdf.js content order): ${r.pdfjs.problems[0]}`);
  return 1;
}

if (isMain(import.meta.url)) await runCli(main);
