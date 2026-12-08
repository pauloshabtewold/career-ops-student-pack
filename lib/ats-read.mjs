// Two-reader line check of a rendered resume and the freshness gate, used by build-resume, check-resume, fill-plan's
// atsCheck and setup-flow. Reader 1 is pdf.js in content-stream order (lib/pdf-text.mjs extractPdfLines): it runs everywhere
// and a failure there means the render itself is wrong. Reader 2 is macOS PDFKit's layout read through osascript, the
// reader local/ats-text-check.mjs and Preview use; it guesses columns page-wide, so its result shifts with wording, and a
// failure there is reported but never blocks (the tagged PDF pass in build-resume is what keeps PDFKit's order). The
// checks themselves are lib/shared/resume-read.mjs. A PDF older than its cv or the code that renders it is stale.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { htmlStructure, lineProblems, newerSources } from './shared/resume-read.mjs';
import { extractPdfLines } from './pdf-text.mjs';

const PACK_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
// The code a resume PDF is rendered by: a change to either changes the PDF, so a PDF older than one is stale.
export const RESUME_CODE = Object.freeze([join(PACK_ROOT, 'scripts', 'build-resume.mjs'), join(PACK_ROOT, 'templates', 'resume', 'resume.template.html')]);
export const NOT_MAC = 'not run: not macOS';

// PDFKit's text of a PDF, one visual line per line; { ran: false, note } off macOS or when osascript cannot open it.
export function pdfkitLines(pdf, { platform = process.platform, exec = execFileSync } = {}) {
  if (platform !== 'darwin') return { ran: false, note: NOT_MAC };
  const js = `ObjC.import('PDFKit'); var d=$.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(${JSON.stringify(resolve(pdf))}));
    d.isNil() ? 'null' : JSON.stringify({pages: Number(d.pageCount), text: d.string.isNil() ? '' : d.string.js})`;
  let out;
  try {
    out = String(exec('osascript', ['-l', 'JavaScript', '-e', js], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 })).trim();
  } catch (err) {
    return { ran: false, note: `not run: osascript failed (${String(err.message ?? err).split('\n')[0]})` };
  }
  if (!out || out === 'null') return { ran: false, note: 'not run: PDFKit could not open the PDF' };
  return { ran: true, lines: JSON.parse(out).text.split(/\r?\n/) };
}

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
  return { pdfjs: await one(readers.pdfjs ?? pdfjsLines), pdfkit: await one(readers.pdfkit ?? ((p) => pdfkitLines(p))) };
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
  for (const base of [root, PACK_ROOT].filter(Boolean)) if (file.startsWith(`${base}/`)) return relative(base, file);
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
