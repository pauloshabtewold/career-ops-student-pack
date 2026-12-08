// Line check of a rendered resume and the freshness gate, used by build-resume, check-resume, fill-plan's atsCheck and
// setup-flow. The reader is pdf.js in content-stream order (lib/pdf-text.mjs extractPdfLines), the order an ATS reading
// the PDF's text stream sees; the checks are lib/shared/resume-read.mjs. A PDF older than its cv or the code that
// renders it is stale. Port of career-ops-personal local/v2/lib/ats-read.mjs without its macOS PDFKit reader.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { htmlStructure, lineProblems, newerSources } from './shared/resume-read.mjs';
import { extractPdfLines } from './pdf-text.mjs';

const PACK_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
// The code a resume PDF is rendered by: a change to either changes the PDF, so a PDF older than one is stale.
export const RESUME_CODE = Object.freeze([join(PACK_ROOT, 'scripts', 'build-resume.mjs'), join(PACK_ROOT, 'templates', 'resume', 'resume.template.html')]);

// The pack is Node-only on every OS (scripts/lint-files.mjs), so macOS PDFKit's read, which the personal repo runs
// through a Mac-only tool, is not run here; the tagged PDF pass in build-resume is what keeps that reader's order.
export const PDFKIT_NOTE = 'not run: the pack reads with pdf.js only';
const noPdfkit = async () => ({ ran: false, note: PDFKIT_NOTE });

// pdf.js lines of a PDF file; { ran: false, note } when unpdf is missing or the file does not parse.
export async function pdfjsLines(pdf) {
  try {
    return { ran: true, lines: (await extractPdfLines(readFileSync(pdf))).lines };
  } catch (err) {
    return { ran: false, note: `not run: ${String(err.message ?? err).split('\n')[0]}` };
  }
}

/**
 * Both readers on one PDF against the HTML it was rendered from. Each reader result is { ran, note?, lines?, problems,
 * warnings }. readers is injectable for tests.
 */
export async function readResume({ pdf, html, readers = {} }) {
  const structure = htmlStructure(html);
  const one = async (read) => {
    const r = await read(pdf);
    return r.ran ? { ...r, ...lineProblems(r.lines, structure) } : { ...r, problems: [], warnings: [] };
  };
  return { pdfjs: await one(readers.pdfjs ?? pdfjsLines), pdfkit: await one(readers.pdfkit ?? noPdfkit) };
}

// One status line per reader, then its problems and warnings indented. withLines adds the extracted lines of a failing
// reader, so the student can see what the reader saw.
export function readReport(result, { withLines = false } = {}) {
  const out = [];
  for (const [name, r] of [['pdf.js', result.pdfjs], ['PDFKit', result.pdfkit]]) {
    if (!r.ran) out.push(`ATS read (${name}): ${r.note}`);
    else out.push(`ATS read (${name}): ${r.problems.length ? `FAIL, ${r.problems.length} problem(s)` : 'OK'}${r.warnings.length ? `, ${r.warnings.length} warning(s)` : ''}`);
    for (const p of [...(r.problems ?? []), ...(r.warnings ?? [])]) out.push(`  - ${p}`);
    if (withLines && r.ran && r.problems.length) out.push(`  ${name} lines:`, ...r.lines.filter((l) => l.trim()).map((l) => `    | ${l}`));
  }
  return out;
}

// A source path as a person reads it: relative to the data root or the repo when inside one, else absolute.
export function shownPath(file, root) {
  for (const base of [root, PACK_ROOT].filter(Boolean)) {
    const rel = relative(base, file);
    if (rel && !rel.startsWith('..') && !isAbsolute(rel)) return rel;
  }
  return file;
}

const mtime = (f) => (existsSync(f) ? statSync(f).mtimeMs : NaN);

/**
 * Whether a resume PDF is missing or older than its sources: the cv it was built from (when known) and RESUME_CODE.
 * @returns {{ missing: boolean, newer: string[] }}
 */
export function staleness(pdf, { cv = null, code = RESUME_CODE } = {}) {
  if (!existsSync(pdf)) return { missing: true, newer: [] };
  const sources = [cv, ...code].filter(Boolean).filter(existsSync).map((path) => ({ path, mtimeMs: mtime(path) }));
  return { missing: false, newer: newerSources(mtime(pdf), sources) };
}
