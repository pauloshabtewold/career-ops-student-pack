#!/usr/bin/env node
// Builds the one ATS-safe resume from cv.md: a small markdown subset into templates/resume/resume.template.html, then a
// one-page PDF through upstream generate-pdf.mjs as a child process (the pack never imports upstream code).
// cv.md subset: "# Name", one contact line, "## Section", "### Title | Dates", "- bullet", plain paragraphs.
// After a render the CLI reads the PDF back with pdf.js and prints the line checks; a pdf.js
// problem fails the build. fill-plan's atsCheck runs the same read on every per-job render.
// Usage: build-resume.mjs [--cv FILE] [--out DIR] [--order "Education,Experience,Projects,Skills"] [--html-only] [--root R]
// The PDF render launches a headless browser, so the configured browser-slot command (BROWSER_SLOT_CMD, else
// config browser.slot_cmd) runs first; any non-zero exit means no render is spawned this time.
// Exit 0 ok, 1 render failed, 2 usage, 4 waiting for a browser slot.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { UsageError, isMain, parseArgs, runCli } from '../lib/args.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { runResult } from '../lib/run.mjs';
import { resolveSlotCommand, runSlotCommand } from './chrome.mjs';
import { readReport, readResume } from '../lib/ats-read.mjs';

const PACK_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
export const DEFAULT_ORDER = Object.freeze(['Education', 'Experience', 'Projects', 'Skills']);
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
// An email or a web address in the contact line becomes a link; anything else stays text.
const contactItem = (v) => {
  const href = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v) ? `mailto:${v}` : /^(https?:\/\/)?([\w-]+\.)+[a-z]{2,}(\/\S*)?$/i.test(v) ? (/^https?:/i.test(v) ? v : `https://${v}`) : '';
  return href ? `<a href="${esc(href)}">${esc(v)}</a>` : keepWhole(v);
};

// Parses cv.md into name, contact line and sections; HTML comments are dropped.
export function parseCv(text) {
  const lines = String(text).replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/);
  const cv = { name: '', contact: '', sections: [] };
  let section = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line === 'SYNTHETIC FIXTURE') continue;
    if (line.startsWith('# ')) cv.name = line.slice(2).trim();
    else if (line.startsWith('## ')) cv.sections.push((section = { title: line.slice(3).trim(), items: [] }));
    else if (!section && !cv.contact) cv.contact = line;
    else if (section && line.startsWith('### ')) section.items.push({ kind: 'entry', text: line.slice(4).trim() });
    else if (section && /^[-*] /.test(line)) section.items.push({ kind: 'bullet', text: line.slice(2).trim() });
    else if (section) section.items.push({ kind: 'para', text: line });
  }
  return cv;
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
    if (item.kind === 'entry') {
      // "Title | Dates": a last part that reads as dates goes to the right; the other parts stay on the left.
      const parts = item.text.split(/\s+\|\s+/);
      const dates = parts.length > 1 && DATES.test(parts.at(-1)) ? parts.pop() : '';
      const left = parts.map((p, i) => (i === 0 ? `<b>${keepWhole(p)}</b>` : keepWhole(p))).join(' | ');
      out.push(`<div class="row"><span>${left}</span>${dates ? `<span class="r">${esc(dates)}</span>` : ''}</div>`);
    } else out.push(`<p>${labeled(item.text, education)}</p>`);
  }
  flush();
  return out.join('\n');
}

// Sections in the given order first, then any others in cv.md order.
export function renderHtml(cv, order = DEFAULT_ORDER, template = readFileSync(TEMPLATE, 'utf8')) {
  const rank = (t) => {
    const i = order.findIndex((o) => o.toLowerCase() === t.toLowerCase());
    return i === -1 ? order.length : i;
  };
  const sections = [...cv.sections].sort((a, b) => rank(a.title) - rank(b.title));
  const contact = cv.contact.split(/\s*\|\s*/).map(contactItem).join(' | ');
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
// no slot command configured the render starts, as chrome.mjs open does.
export function slotRefusal({ env = process.env, config = null, runSlot = runSlotCommand } = {}) {
  const slot = resolveSlotCommand({ env, config });
  if (!slot) return null;
  const code = runSlot(slot);
  return code === 0 ? null : code;
}

// Parses the cv, writes the template HTML into outDir, and renders the PDF unless htmlOnly is set. The render runs only
// after the browser-slot gate passes; a refused slot returns code 4 (waiting) and spawns nothing.
export function buildResume({ root, cvFile, outDir, order = DEFAULT_ORDER, htmlOnly = false, runner, config = null, env = process.env, runSlot = runSlotCommand }) {
  const cv = parseCv(readFileSync(cvFile, 'utf8'));
  mkdirSync(outDir, { recursive: true });
  const html = join(outDir, 'resume.html');
  const pdf = join(outDir, 'resume.pdf');
  writeFileSync(html, renderHtml(cv, order));
  if (htmlOnly) return { code: 0, html, pdf: null };
  const refused = slotRefusal({ env, config, runSlot });
  if (refused !== null) return { code: EXIT_WAIT, html, pdf: null, error: `waiting for a browser slot (hook exit ${refused}); run this again in a few minutes` };
  const res = renderPdf({ root, html, pdf, runner });
  return { code: res.code === 0 ? 0 : 1, html, pdf, tagged: Boolean(res.tagged), taggedError: res.taggedError ?? null, error: res.code === 0 ? null : failureLine(res.stderr || res.stdout) };
}

// The line naming why a render failed: generate-pdf marks it with a cross, and warnings it printed first (an unchecked
// fact gate) would otherwise hide a page overflow from the page fit.
export function failureLine(text) {
  const lines = String(text ?? '').trim().split('\n');
  return lines.find((l) => l.startsWith('\u274C')) ?? lines[0];
}

async function main() {
  const { flags } = parseArgs(process.argv.slice(2), { flags: { cv: 'string', out: 'string', order: 'string', 'html-only': 'boolean' } });
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const cvFile = flags.cv ?? join(paths.root, 'cv.md');
  if (!existsSync(cvFile)) throw new UsageError(`no cv file at ${cvFile}`);
  const order = flags.order ? flags.order.split(',').map((s) => s.trim()).filter(Boolean) : DEFAULT_ORDER;
  const config = await loadStudentConfig({ root: paths.root }).catch(() => null);
  const res = buildResume({ root: paths.root, cvFile, outDir: flags.out ?? join(paths.dataDir, 'resume'), order, htmlOnly: Boolean(flags.htmlOnly), config });
  if (res.code === EXIT_WAIT) console.log(`build-resume: ${res.error}`);
  else console.log(res.code === 0 ? `build-resume: wrote ${res.pdf ?? res.html}` : `build-resume: PDF render failed: ${res.error}`);
  if (res.taggedError) console.log(`build-resume: kept the untagged PDF; the tagged pass failed: ${res.taggedError}`);
  if (res.code !== 0 || !res.pdf) return res.code;
  return reportRead({ pdf: res.pdf, html: res.html });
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
