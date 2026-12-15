#!/usr/bin/env node
// Resume guard, run before any upload: the variant's PDF must fit its page limit, carry a text layer that shows the
// source's email and phone with spaces between words and uses ASCII hyphens in date ranges (applicant-tracking
// parsers drop other dashes and read run-together words as one), and
// the HTML or markdown source it was rendered from must show the variant's graduation month and year. The
// lib/ats-text.mjs checks (reading order, mid-sentence breaks, split words, broken hyphenated tokens, single column) run
// too, and each failure line names its check. The line checks (lib/ats-read.mjs) read the PDF with pdf.js in
// content-stream order: each date stays on its row and each heading, skill line and first bullet starts its own line, or
// the check fails (macOS PDFKit is not run in the pack; the tagged PDF pass covers it). A PDF older
// than its cv (--cv, else a cv.md beside the PDF, else the career-ops folder's cv.md) or the code that renders it is
// stale and fails, naming the newer file.
// With --posting FILE (the saved job text), the posting's requirement terms the cv never names are printed as one note
// to add to cv.md if true (lib/fact-gate.mjs requirementTerms, lib/shared/resume-checks.mjs softChecks postingTerms);
// the note never fails the check. Mirror: personal local/v2/scripts/check-resume.mjs keywordGapNotes.
// Usage: check-resume.mjs --pdf FILE --html FILE --variant NAME [--cv FILE] [--posting FILE] [--root R]
// Exit 0 ok, 1 mismatch (one line per problem), 2 usage or unknown variant.
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { UsageError, parseArgs, runCli, isMain } from '../lib/args.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { atsTextProblems, htmlSections } from '../lib/ats-text.mjs';
import { extractPdfText } from '../lib/pdf-text.mjs';
import { readResume, shownPath, staleness } from '../lib/ats-read.mjs';
import { atsChars, softChecks } from '../lib/shared/resume-checks.mjs';
import { requirementTerms } from '../lib/fact-gate.mjs';
import { PACKAGES_DIR } from '../lib/shared/app-package.mjs';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// Counts page objects without a PDF library. Pages hidden in compressed object streams fall back to the page
// tree's /Count, which every PDF writer emits.
export function countPdfPages(buffer) {
  const text = buffer.toString('latin1');
  const direct = [...text.matchAll(/\/Type\s*\/Page(?![A-Za-z])/g)].length;
  if (direct > 0) return direct;
  const counts = [...text.matchAll(/\/Type\s*\/Pages\b[^>]*?\/Count\s+(\d+)/g)].map((m) => Number(m[1]));
  return counts.length ? Math.max(...counts) : 0;
}

export function mentionsGraduation(sourceText, graduation) {
  const [year, month] = graduation.split('-');
  const name = MONTHS[Number(month) - 1];
  const flat = sourceText.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
  const forms = [`${name} ${year}`, `${name.slice(0, 3)}.? ${year}`, `${month}/${year}`];
  return forms.some((f) => new RegExp(`\\b${f}\\b`, 'i').test(flat));
}

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,}/i;
const PHONE = /(?:\+\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]?\d{3}[\s.-]?\d{4}/;
// U+2010 to U+2015, minus sign, small and fullwidth hyphen-minus.
const DATE_PART = '(?:(?:19|20)\\d{2}|\\d{1,2}\\/\\d{2,4})';
const BAD_RANGE = new RegExp(`${DATE_PART}\\s*[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]\\s*(?:${DATE_PART}|present|current|now|[a-z]{3,9}\\.?\\s+(?:19|20)\\d{2})`, 'i');

// Visible words of the HTML or markdown source, lowercased, in reading order. Style and script bodies are not words.
export function sourceWords(sourceText) {
  const flat = sourceText.replace(/<(style|script)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ');
  return flat.toLowerCase().match(/[a-z]+/g) ?? [];
}

const GLUE_HINT =
  'ATS parsers read run-together text as one word; re-render with real spaces (no letter-spacing, word-spacing or text-align: justify on body text, a font that has a space glyph) and check again';

// Glued words: a text layer with no spaces between words (a common result of per-glyph positioning) reads as
// "SoftwareEngineerIntern". Two signals, either one fails:
// 1. Source pairs: of the adjacent source word pairs (3+ letters each) whose letters appear in the PDF text, at
//    least 5 and 30% appear only joined ("ab", never "a b"). Columns and reordering make a pair absent, not glued.
// 2. Without a usable source: 2 or more letter runs of 25+ characters, which no resume word reaches.
export function gluedWords(pdfText, words = []) {
  const flat = ` ${pdfText.toLowerCase().replace(/\s+/g, ' ')} `;
  let present = 0;
  const glued = [];
  for (let i = 0; i + 1 < words.length; i++) {
    const [a, b] = [words[i], words[i + 1]];
    if (a.length < 3 || b.length < 3) continue;
    const spaced = flat.includes(`${a} ${b}`);
    const joined = flat.includes(`${a}${b}`);
    if (!spaced && !joined) continue;
    present++;
    if (joined && !spaced) glued.push(`${a}${b}`);
  }
  if (present >= 5 && glued.length >= 5 && glued.length / present >= 0.3) return [...new Set(glued)].slice(0, 2);
  const runs = pdfText.match(/[A-Za-z]{25,}/g) ?? [];
  return runs.length >= 2 ? runs.slice(0, 2) : [];
}

export function sourceContacts(sourceText) {
  const flat = sourceText.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&#64;/g, '@');
  return { email: flat.match(EMAIL)?.[0] ?? null, phone: flat.match(PHONE)?.[0] ?? null };
}

// Problems found in a PDF text layer against the source's email and phone.
export function textLayerProblems(pdfText, { email, phone }, words = []) {
  if (!pdfText.trim()) return ['PDF has no text layer (image-only); export it with selectable text'];
  const problems = [];
  if (email && !pdfText.replace(/\s+/g, '').toLowerCase().includes(email.toLowerCase())) problems.push(`email ${email} is not text in the PDF`);
  if (phone && !pdfText.replace(/\D/g, '').includes(phone.replace(/\D/g, '').slice(-10))) problems.push(`phone ${phone} is not text in the PDF`);
  const bad = pdfText.match(BAD_RANGE);
  if (bad) problems.push(`date range "${bad[0]}" uses a non-ASCII dash; use an ASCII hyphen (-)`);
  const glued = gluedWords(pdfText, words);
  if (glued.length) problems.push(`PDF text runs words together (${glued.map((g) => `"${g}"`).join(', ')}); ${GLUE_HINT}`);
  return problems;
}

// The HTML entities a resume source holds (build-resume's esc() writes &amp; &lt; &gt; &quot;), decoded to their text.
const NAMED_ENTITY = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decodeEntities = (s) => String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] !== '#') return NAMED_ENTITY[e.toLowerCase()] ?? m;
  const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
});

// pdf.js ends every visual line with a newline, so a sentence the page simply wraps would read as a mid-sentence break.
// Two text-layer lines are joined back when the source carries them as one run of text inside one block element (the
// end of the first line followed by the start of the next); a break the source itself makes is kept and still fails.
export function reflowWraps(pdfText, html) {
  const flat = (x) => String(x).replace(/\s+/g, ' ').trim();
  // Both sides are compared as the PDF prints them: generate-pdf rewrites dashes, quotes, arrows, the middle dot and
  // bullet glyph, currency signs and more before printing (shared atsChars), and the HTML still holds them and entities.
  const key = (x) => flat(atsChars(x));
  const blocks = String(html).replace(/<(style|script)\b[\s\S]*?<\/\1>/gi, ' ').split(/<\/?(?:p|li|div|h[1-6]|ul|br)\b[^>]*>/i)
    .map((b) => key(decodeEntities(b.replace(/<[^>]+>/g, ''))))
    .filter(Boolean);
  const out = [];
  for (const line of String(pdfText).split('\n')) {
    const prev = out.at(-1);
    const seam = prev === undefined ? '' : `${key(prev).slice(-40)} ${key(line).slice(0, 40)}`;
    if (prev !== undefined && flat(prev) && flat(line) && blocks.some((b) => b.includes(seam))) out[out.length - 1] = `${flat(prev)} ${flat(line)}`;
    else out.push(line);
  }
  return out.join('\n');
}

// The cv a PDF was built from: cv, else a cv.md beside the PDF (a per-job copy), else <root>/cv.md; null if none.
export function cvSource(pdf, cv, root) {
  if (cv) return cv;
  for (const f of [join(dirname(pdf), 'cv.md'), root && join(root, 'cv.md')].filter(Boolean)) if (existsSync(f)) return f;
  return null;
}

// A prepared application's resume: the file a package's manifest.json names (lib/shared/app-package.mjs savePackage). It
// is a copy of the tailored PDF the plan already checked, so a later change to the render code (build-resume.mjs, the
// template) does not make it stale: the checks below read this exact file, and build-resume rebuilds only the base
// resume, never this copy. A cv.md newer than it still does, and the fix named then is a fresh prepare of the job.
export function isPackageResume(pdf) {
  const manifest = join(dirname(pdf), 'manifest.json');
  if (basename(dirname(dirname(pdf))) !== PACKAGES_DIR || !existsSync(manifest)) return false;
  try {
    const named = JSON.parse(readFileSync(manifest, 'utf8'))?.files?.resume;
    return typeof named === 'string' && basename(named) === basename(pdf);
  } catch {
    // An unreadable manifest names no file, so the PDF is judged as any other resume.
    return false;
  }
}

// pdf and html are file paths; config carries resume_variants. notes collects non-blocking lines (read warnings).
export async function checkResume({ pdf, html, variant, config, cv, root, readers, notes = [] }) {
  const spec = (config.resume_variants ?? []).find((v) => v.name === variant);
  if (!spec) return { code: 2, problems: [`unknown resume variant ${variant}`] };
  const problems = [];
  let pdfkit = null;
  const pkg = isPackageResume(pdf);
  for (const f of staleness(pdf, { cv: cvSource(pdf, cv, root), ...(pkg ? { code: [] } : {}) }).newer) problems.push(`stale: PDF is older than ${shownPath(f, root)}; ${pkg ? `prepare this job again (fill-plan.mjs) to rebuild its package resume: node student/scripts/fill-plan.mjs --again "${pdf}"` : 'rebuild it with build-resume.mjs before use'}`);
  const buffer = readFileSync(pdf);
  const source = readFileSync(html, 'utf8');
  const pages = countPdfPages(buffer);
  if (pages > spec.page_limit) problems.push(`PDF has ${pages} pages, limit is ${spec.page_limit}`);
  try {
    const text = await extractPdfText(buffer);
    problems.push(...textLayerProblems(text, sourceContacts(source), sourceWords(source)));
    if (text.trim()) {
      problems.push(...atsTextProblems(reflowWraps(text, source), { sections: htmlSections(source), sourceText: source, words: sourceWords(source), glued: false }));
      const read = await readResume({ pdf, html: source, readers });
      problems.push(...read.pdfjs.problems.map((p) => `ats-read: ${p}`));
      for (const w of read.pdfjs.warnings) notes.push(`note: ats-read warning (pdf.js): ${w}`);
      for (const p of [...read.pdfkit.problems, ...read.pdfkit.warnings]) notes.push(`note: ats-read (PDFKit, not blocking): ${p}`);
      pdfkit = read.pdfkit.ran ? (read.pdfkit.problems.length ? `PDFKit read: ${read.pdfkit.problems.length} problem(s), see notes` : 'PDFKit read: OK') : `PDFKit read: ${read.pdfkit.note}`;
    }
  } catch (err) {
    problems.push(`PDF text layer could not be read: ${err.message}`);
  }
  if (!mentionsGraduation(source, spec.graduation)) problems.push(`source does not show graduation ${spec.graduation} for variant ${variant}`);
  return { code: problems.length ? 1 : 0, problems, pages, ...(pdfkit ? { pdfkit } : {}) };
}

// The keyword gap note of a posting against the cv text: [] when every requirement term is named, else one line.
export function keywordGapNotes(cvText, postingText) {
  return softChecks(cvText, postingText, {}, { postingTerms: requirementTerms(postingText) }).filter((n) => n.startsWith('posting asks for ')).map((n) => `note: ${n}`);
}

async function main() {
  const { flags } = parseArgs(process.argv.slice(2), { flags: { pdf: 'string', html: 'string', variant: 'string', cv: 'string', posting: 'string' } });
  if (!flags.pdf || !flags.html || !flags.variant) throw new UsageError('usage: check-resume.mjs --pdf FILE --html FILE --variant NAME [--cv FILE] [--posting FILE]');
  for (const f of [flags.pdf, flags.html, ...(flags.posting ? [flags.posting] : [])]) if (!existsSync(f)) throw new UsageError(`no such file ${f}`);
  const { root } = resolvePaths({ root: flags.root });
  const config = await loadStudentConfig({ root });
  if (!config) throw new UsageError('config/student.yml is missing');
  const notes = [];
  if (flags.posting) {
    const cvFile = cvSource(flags.pdf, flags.cv, root);
    if (cvFile && existsSync(cvFile)) notes.push(...keywordGapNotes(readFileSync(cvFile, 'utf8'), readFileSync(flags.posting, 'utf8')));
  }
  const res = await checkResume({ pdf: flags.pdf, html: flags.html, variant: flags.variant, config, cv: flags.cv, root, notes });
  for (const n of notes) console.log(n);
  if (res.code === 0) console.log(`check-resume: OK ${flags.variant} (${res.pages} page${res.pages === 1 ? '' : 's'}${res.pdfkit ? `, ${res.pdfkit}` : ''})`);
  else for (const p of res.problems) console.log(`check-resume: ${p}`);
  return res.code;
}

if (isMain(import.meta.url)) await runCli(main);
