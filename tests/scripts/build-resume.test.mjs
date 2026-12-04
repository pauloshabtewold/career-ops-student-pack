// scripts/build-resume.mjs renders templates/resume/sample-cv.md into the template HTML and a PDF; the PDF step runs
// through an injected runner (no browser, no upstream call) that writes a text-layer PDF from the rendered HTML, the way
// a correct render lays the text out. lib/ats-text.mjs checks then run on the extracted text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extractPdfText } from '../../lib/pdf-text.mjs';
import { makePdf } from '../helpers/mini-pdf.mjs';
import { PACK_ROOT } from '../helpers/script-harness.mjs';

const passed = (r) => (Array.isArray(r) ? r.length === 0 : r === true || r?.ok === true);
const decode = (s) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ');

// Visible text of an HTML document, one line per block element.
function htmlLines(html) {
  const body = html.replace(/<head[\s\S]*?<\/head>/i, '').replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<script[\s\S]*?<\/script>/gi, '');
  return decode(body.replace(/<\/(h[1-6]|p|li|div|section|header|tr)>|<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' '))
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

// M-002-S7-osdr
test('M-002-S7-osdr build-resume renders sample-cv.md and check-resume passes reading order and line-break checks', async () => {
  const { parseCv, renderHtml, renderPdf, DEFAULT_ORDER } = await import('../../scripts/build-resume.mjs');
  const { readingOrder, midSentenceBreaks, splitWords, htmlSections } = await import('../../lib/ats-text.mjs');
  assert.deepEqual([...DEFAULT_ORDER], ['Education', 'Experience', 'Projects', 'Skills']);

  const dir = mkdtempSync(join(tmpdir(), 'pack-build-resume-'));
  try {
    const cv = parseCv(readFileSync(join(PACK_ROOT, 'templates', 'resume', 'sample-cv.md'), 'utf8'));
    const html = renderHtml(cv);
    assert.deepEqual(htmlSections(html), ['Education', 'Experience', 'Projects', 'Skills']);
    const htmlFile = join(dir, 'resume.html');
    const pdfFile = join(dir, 'resume.pdf');
    writeFileSync(htmlFile, html);

    const calls = [];
    const runner = (cmd, args = [], opts = {}) => {
      calls.push({ cmd, args, opts });
      writeFileSync(pdfFile, makePdf([htmlLines(html)]));
      return { code: 0, stdout: '', stderr: '', error: null };
    };
    await renderPdf({ root: dir, html: htmlFile, pdf: pdfFile, runner });
    assert.equal(calls.length, 2, 'one PDF render, then the tagged pass');
    assert.equal(calls[0].cmd, process.execPath, 'generate-pdf runs as a node child process');
    assert.ok(calls[0].args.some((a) => /generate-pdf\.mjs$/.test(String(a))), calls[0].args.join(' '));
    assert.equal(calls[1].cmd, process.execPath, 'the tagged pass is a node child process too');
    assert.deepEqual(calls[1].args.slice(0, 2), ['--input-type=module', '-e']);
    assert.match(calls[1].args[2], /tagged: true/);
    assert.deepEqual(calls[1].args.slice(3, 5), [htmlFile, pdfFile]);
    assert.equal(calls[1].opts.cwd, dir, 'it runs in the upstream root, where playwright resolves');

    const text = await extractPdfText(readFileSync(pdfFile));
    const words = htmlLines(html).join(' ').split(/\s+/).filter((w) => /^[A-Za-z]{4,}$/.test(w));
    assert.ok(passed(readingOrder(text, htmlSections(html))), 'reading order matches the HTML section order');
    assert.ok(passed(midSentenceBreaks(text)), 'no line break inside a sentence');
    assert.ok(passed(splitWords(text, words)), 'no split words');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('build-resume renders the reference layout: linked contact items, dates on the right, bold labels, no table or float', async () => {
  const { parseCv, renderHtml } = await import('../../scripts/build-resume.mjs');
  const cv = parseCv('# A Person\n\nme@example.edu | 555-0100 | linkedin.com/in/a-person\n\n## Education\n\n### Example U | Aug 2023-May 2027\n- Coursework: databases\n\n## Experience\n\n### Intern, Acme | Remote | Jun 2025-Aug 2025\n- Did a thing: carefully\n\n## Projects\n\n### Planner\n- Built it\n\n## Skills\n\n- **Languages:** Python, SQL\n');
  const html = renderHtml(cv);
  const body = html.slice(html.indexOf('<body>'));
  assert.ok(body.includes('<a href="mailto:me@example.edu">me@example.edu</a> | <span class="nowrap">555-0100</span> | <a href="https://linkedin.com/in/a-person">'), 'contact links');
  assert.ok(body.includes('<div class="row"><span><b>Example U</b></span><span class="r">Aug 2023-May 2027</span></div>'), 'dates on the right');
  assert.ok(body.includes('<p><b>Coursework:</b> databases</p>'), 'education detail is a plain line with a bold label');
  assert.ok(body.includes('<span><b>Intern, Acme</b> | Remote</span><span class="r">Jun 2025-Aug 2025</span>'), 'middle parts stay left');
  assert.ok(body.includes('<li>&bull; Did a thing: carefully</li>'), 'a later colon is not a label');
  assert.ok(body.includes('<div class="row"><span><b>Planner</b></span></div>'), 'no dates, no right cell');
  assert.ok(body.includes('<li>&bull; <b>Languages:</b> Python, SQL</li>'), 'markdown bold label');
  assert.ok(!/<table|float\s*:|column-count|columns\s*:/i.test(html), 'single column, no table or float');
  assert.match(html, /font-size: 10pt/);
  assert.match(html, /border-bottom: 0\.75pt solid #000/);
});

test('build-resume adds no punctuation: a bold lead without a colon stays plain, bare domains link, plain dotted text does not', async () => {
  const { parseCv, renderHtml } = await import('../../scripts/build-resume.mjs');
  const html = renderHtml(parseCv("# A\n\nme@example.edu | jordan.dev | B.S. | San Jose, CA\n\n## Experience\n\n### Intern | 2025\n- **Dean's List** every semester\n- **Tools:** **Git**\n"));
  assert.ok(html.includes("<li>&bull; Dean's List every semester</li>"), 'no colon invented');
  assert.ok(html.includes('<li>&bull; <b>Tools:</b> Git</li>'), 'no stray asterisks');
  assert.ok(html.includes('<a href="https://jordan.dev">jordan.dev</a>'), 'bare domain links');
  assert.ok(html.includes(' | B.S. | San Jose, CA</p>'), 'plain items stay text');
});

test('renderPdf skips the tagged pass when generate-pdf fails, and a failed tagged pass keeps the render ok', async () => {
  const { renderPdf } = await import('../../scripts/build-resume.mjs');
  const calls = [];
  const failed = renderPdf({ root: '/r', html: 'a.html', pdf: 'a.pdf', runner: (...a) => (calls.push(a), { code: 1, stdout: '', stderr: 'too long' }) });
  assert.equal(calls.length, 1, 'no tagged pass after a failed render');
  assert.equal(failed.code, 1);
  let n = 0;
  const kept = renderPdf({ root: '/r', html: 'a.html', pdf: 'a.pdf', runner: () => (n++ === 0 ? { code: 0, stdout: '', stderr: '' } : { code: 3, stdout: '', stderr: '' }) });
  assert.equal(kept.code, 0, 'the generate-pdf result stands');
  assert.equal(kept.tagged, false);
  assert.equal(kept.taggedError, null, 'exit 3 is a normal keep');
  n = 0;
  const broke = renderPdf({ root: '/r', html: 'a.html', pdf: 'a.pdf', runner: () => (n++ === 0 ? { code: 0, stdout: '', stderr: '' } : { code: 1, stdout: '', stderr: "Cannot find package 'playwright'\nmore" }) });
  assert.equal(broke.code, 0);
  assert.equal(broke.taggedError, "Cannot find package 'playwright'");
});

test('the tagged-pass child script parses as an ES module', async () => {
  const { TAGGED_SCRIPT } = await import('../../scripts/build-resume.mjs');
  const { spawnSync } = await import('node:child_process');
  const dir = mkdtempSync(join(tmpdir(), 'pack-tagged-'));
  try {
    const file = join(dir, 'tagged.mjs');
    writeFileSync(file, TAGGED_SCRIPT);
    const r = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(TAGGED_SCRIPT, /tagged: true/);
    assert.match(TAGGED_SCRIPT, /javaScriptEnabled: false/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
