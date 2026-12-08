// Shared module. Source of truth: career-ops-student-pack lib/shared/resume-read.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// Line-structure checks on a resume PDF as a reader extracts it, against the HTML it was rendered from. The other
// text-layer checks look at words; these look at which line each piece lands on, which is what an ATS that reads by
// line sees. Found 2026-12-07 on a resume macOS PDFKit read with the Education dates moved to the end of the page, a
// heading glued to the contact line, two skill lines merged and a first bullet joined to its role line, while every
// word-level check passed. Pure: callers pass extracted lines (pdf.js content-stream order, or PDFKit's layout read)
// and the HTML text; nothing here reads a file.

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', bull: '\u2022', ndash: '-', mdash: '-' };
const decode = (s) => String(s).replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, e) => {
  if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
  return ENTITIES[e.toLowerCase()] ?? m;
});
// Inline tags (b, i, a, span) sit inside words and punctuation ("end-to-end</span>,"), so they go without a space; a
// line break is a space.
const textOf = (html) => decode(String(html).replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
// Comparison form: lowercase, one space, ASCII hyphens, no leading bullet glyph. A rendered bullet (an inline
// pseudo-element or a literal &bull;) is part of the line in the text layer but not of the source text.
export const norm = (s) => String(s ?? '').replace(/[\u200b\u00ad]/g, '').replace(/[\u2010-\u2015\u2212]/g, '-').replace(/\s+/g, ' ').trim().replace(/^(?:[\u2022\u25cf\u00b7*-]|&bull;)\s*/, '').toLowerCase();

/**
 * The structure the PDF should keep, from the HTML the builder rendered: section headings (h2), two-cell rows (a div
 * whose class has "row", the right cell a span with class "r"), labeled lines (<p><b>Label:</b> ...) and the first
 * bullet of each list, in document order, each with its section.
 * @returns {{ headings: string[], rows: {left: string, right: string, section: string}[], blocks: {kind: 'label'|'bullet', text: string, section: string}[] }}
 */
export function htmlStructure(html) {
  const body = String(html ?? '').replace(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, ' ');
  const out = { headings: [], rows: [], blocks: [] };
  let section = '';
  const re = /<h2\b[^>]*>([\s\S]*?)<\/h2>|<div\b[^>]*class="[^"]*\brow\b[^"]*"[^>]*>([\s\S]*?)<\/div>|<p\b[^>]*>\s*<b>([^<]{1,60}?:)\s*<\/b>|<ul\b[^>]*>\s*<li\b[^>]*>([\s\S]*?)<\/li>/gi;
  for (const m of body.matchAll(re)) {
    if (m[1] !== undefined) {
      section = textOf(m[1]);
      out.headings.push(section);
    } else if (m[2] !== undefined) {
      const at = m[2].search(/<span\b[^>]*class="[^"]*\br\b[^"]*"/i);
      const left = textOf(at < 0 ? m[2] : m[2].slice(0, at));
      const right = at < 0 ? '' : textOf(m[2].slice(at));
      if (left && right) out.rows.push({ left, right, section });
    } else if (m[3] !== undefined) out.blocks.push({ kind: 'label', text: textOf(m[3]), section });
    else if (m[4] !== undefined) {
      const text = textOf(m[4]).replace(/^\u2022\s*/, '');
      if (text) out.blocks.push({ kind: 'bullet', text, section });
    }
  }
  return out;
}

// The opening words of a block, enough to find its line without depending on where the page wraps it.
const opening = (text, words = 5) => norm(text).split(' ').slice(0, words).join(' ');

/**
 * Lines from pdf.js text items in content-stream order. A new line starts after an item pdf.js marks hasEOL, or when the
 * next item sits on another baseline (more than half its height away). Items on one baseline separated by a gap get a
 * space, so a left cell and its right-aligned date read as one line with a space between them.
 * @param {{str: string, x: number, y: number, w?: number, h?: number, hasEOL?: boolean}[]} items one page's items
 */
export function itemsToLines(items) {
  const lines = [];
  let cur = null;
  let prev = null;
  for (const it of items ?? []) {
    const str = String(it.str ?? '');
    const newLine = !cur || prev.hasEOL || Math.abs(it.y - prev.y) > Math.max(1, (it.h || prev.h || 10) / 2);
    if (newLine) {
      if (cur !== null) lines.push(cur);
      cur = str;
    } else {
      const gap = it.x - (prev.x + (prev.w ?? 0));
      const spaced = /\s$/.test(cur) || /^\s/.test(str) || !str;
      cur += !spaced && gap > Math.max(0.5, (it.h || 10) * 0.15) ? ` ${str}` : str;
    }
    prev = it;
    if (!str && it.hasEOL) prev = { ...it, hasEOL: true };
  }
  if (cur !== null) lines.push(cur);
  return lines.map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

const clip = (s, n = 70) => (s.length > n ? `${s.slice(0, n - 3)}...` : s);

// heading-own-line: each section heading is a line by itself.
function headingProblems(lines, headings, unchecked) {
  const out = [];
  for (const h of headings) {
    const key = norm(h);
    if (lines.some((l) => l === key)) continue;
    const where = lines.find((l) => l.includes(key));
    // A heading the PDF writer rewrote (smart quotes, symbols) is not found at all: unchecked, not a misread.
    if (!where) {
      unchecked.count += 1;
      continue;
    }
    out.push(`heading-own-line: heading "${h}" does not start its own line; read as "${clip(where)}"`);
  }
  return out;
}

// block-not-merged: each labeled line and each list's first bullet starts a line; one that only appears inside another
// line was joined to the line above.
function blockProblems(lines, blocks, unchecked) {
  const out = [];
  for (const b of blocks) {
    const key = opening(b.text, b.kind === 'label' ? 8 : 5);
    if (!key || lines.some((l) => l.startsWith(key))) continue;
    const where = lines.find((l) => l.includes(key));
    if (!where) {
      unchecked.count += 1;
      continue;
    }
    const what = b.kind === 'label' ? `skill line "${b.text}"` : `first bullet "${clip(b.text, 40)}"`;
    out.push(`block-not-merged: ${what} is joined to the line before it; read as "${clip(where)}"`);
  }
  return out;
}

// date-attached: each right cell (dates, place, link) reads on its left cell's line, or as the very next line; never
// somewhere later on the page. A left cell is found where a line starts with it (a short name such as "Meta" also
// occurs inside other lines), in order, so a left text used twice finds its own line. A left cell that wraps keeps
// its continuation lines, and pdf.js writes the right cell after them.
function rowProblems(lines, rows, headings, unchecked) {
  const out = [];
  const isHeading = (l) => headings.some((h) => l === norm(h));
  const headingAt = (i) => {
    for (let k = i; k >= 0; k--) if (isHeading(lines[k])) return lines[k];
    return '';
  };
  const startsWord = (l, key) => l.startsWith(key) && !/[a-z0-9]/.test(l.charAt(key.length));
  let cursor = 0;
  for (const r of rows) {
    const left = opening(r.left, 4);
    const full = norm(r.left);
    const right = norm(r.right);
    const withoutRight = (l) => (l.endsWith(right) ? l.slice(0, -right.length).trim() : l);
    // The row's own line holds the whole left cell, or (wrapped) a first part of it; a bullet that only opens with the
    // same word ("Google's team ...") is neither. The opening-words match is the fallback for a reworded left cell.
    const own = (l) => l === full || l.startsWith(`${full} ${right}`) || (startsWord(l, left) && full.startsWith(withoutRight(l)));
    let i = lines.findIndex((l, k) => k >= cursor && own(l));
    if (i < 0) i = lines.findIndex((l, k) => k >= cursor && startsWord(l, left));
    if (i < 0) i = lines.findIndex((l) => startsWord(l, left));
    if (i < 0) {
      unchecked.count += 1;
      continue;
    }
    cursor = i + 1;
    let j = i;
    while (j + 1 < lines.length && !isHeading(lines[j + 1]) && withoutRight(lines[j + 1]) && full.includes(withoutRight(lines[j + 1]))) j++;
    const span = lines.slice(i, j + 1);
    const tail = span.join(' ').slice(left.length);
    if (tail.includes(right) || (lines[j + 1] ?? '').startsWith(right)) continue;
    const found = lines.findIndex((l, k) => (k < i || k > j) && l.includes(right));
    const later = found > j ? headingAt(found) : '';
    const where = found < 0 ? 'missing from the text' : later && later !== headingAt(i) ? `read after the ${later.toUpperCase()} heading` : `read on line ${found + 1}, away from its line ${i + 1}`;
    out.push(`date-attached: "${r.right}" is not on the line of "${clip(r.left, 40)}" (${where})`);
  }
  return out;
}

/**
 * Problems (blocking for the reader that produced them) and warnings in extracted lines against the HTML structure.
 * @param {string[]} rawLines the reader's lines, in reading order
 * @param {ReturnType<typeof htmlStructure>} structure
 * @returns {{ problems: string[], warnings: string[] }}
 */
export function lineProblems(rawLines, structure) {
  const lines = (rawLines ?? []).map(norm).filter(Boolean);
  const unchecked = { count: 0 };
  const problems = [...headingProblems(lines, structure.headings, unchecked), ...blockProblems(lines, structure.blocks, unchecked), ...rowProblems(lines, structure.rows, structure.headings, unchecked)];
  // stray-punct-line: a line that opens with ", " or "; " means a reader broke a list inside a phrase ("C++" / ", Java").
  const warnings = (rawLines ?? []).map((l) => String(l).trim()).filter((l) => /^[,;]\s/.test(l)).slice(0, 3).map((l) => `stray-punct-line: a line starts with punctuation: "${clip(l, 50)}"`);
  // A row or block whose opening words appear nowhere could not be checked; say so rather than pass it silently.
  if (unchecked.count) warnings.push(`unchecked: ${unchecked.count} row(s) or line(s) not found in the text, so their placement was not checked`);
  return { problems, warnings };
}

/**
 * The source files newer than a built file, oldest-first order kept. A PDF older than its cv or the code that renders
 * it shows stale wording or layout. sources are { path, mtimeMs } for files that exist.
 * @returns {string[]} paths of newer sources
 */
export function newerSources(builtMtimeMs, sources) {
  return (sources ?? []).filter((s) => Number.isFinite(s?.mtimeMs) && s.mtimeMs > builtMtimeMs).map((s) => s.path);
}
