// build-resume runs the browser-slot command before any generate-pdf spawn: exit 0 renders, exit 1 or 2 returns 4
// (waiting) and spawns nothing. Fake slot commands and a recording runner; no browser runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('M-002 build-resume spawns generate-pdf only after the slot command exits 0; exit 1 or 2 waits with code 4', async () => {
  const { buildResume, EXIT_WAIT } = await import('../../scripts/build-resume.mjs');
  assert.equal(EXIT_WAIT, 4);
  const dir = mkdtempSync(join(tmpdir(), 'pack-pdf-slot-'));
  try {
    writeFileSync(join(dir, 'cv.md'), '# Casey Sample\n\n## Education\nB.S. Fake Studies, Example State University, May 2027\n');
    for (const [slotExit, want, spawns] of [[0, 0, 2], [1, 4, 0], [2, 4, 0]]) {
      const calls = [];
      const runner = (...a) => (calls.push(a), { code: 0, stdout: '', stderr: '' });
      const seen = [];
      const runSlot = (cmd) => (seen.push(cmd), slotExit);
      const res = buildResume({ root: dir, cvFile: join(dir, 'cv.md'), outDir: join(dir, 'out'), env: { BROWSER_SLOT_CMD: 'fake-slot' }, runner, runSlot });
      assert.deepEqual(seen, ['fake-slot']);
      assert.equal(res.code, want, `slot exit ${slotExit}`);
      assert.equal(calls.length, spawns, `slot exit ${slotExit}: generate-pdf and tagged-pass spawns`);
      if (want === 4) assert.match(res.error, /waiting for a browser slot/);
    }
    const fromConfig = [];
    buildResume({ root: dir, cvFile: join(dir, 'cv.md'), outDir: join(dir, 'out'), env: {}, config: { browser: { slot_cmd: 'cfg-slot' } }, runner: () => ({ code: 0 }), runSlot: (c) => (fromConfig.push(c), 1) });
    assert.deepEqual(fromConfig, ['cfg-slot'], 'config browser.slot_cmd is the fallback');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M-002 build-resume CLI exits 4 with one waiting line when the slot command refuses', async () => {
  const { spawnSync } = await import('node:child_process');
  const { PACK_ROOT } = await import('../helpers/script-harness.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'pack-pdf-slot-cli-'));
  try {
    writeFileSync(join(dir, 'cv.md'), '# Casey Sample\n\n## Education\nB.S. Fake Studies, Example State University, May 2027\n');
    const r = spawnSync(process.execPath, [join(PACK_ROOT, 'scripts', 'build-resume.mjs'), '--cv', join(dir, 'cv.md'), '--out', join(dir, 'out'), '--root', dir], { env: { ...process.env, BROWSER_SLOT_CMD: 'false' }, encoding: 'utf8' });
    assert.equal(r.status, 4, r.stdout + r.stderr);
    assert.equal(r.stdout.trim().split('\n').length, 1);
    assert.match(r.stdout, /waiting for a browser slot/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// renderLetter: the cover letter upload as a PDF from the letter text, behind the same slot gate, through generate-pdf
// with the cover kind and the cv fact gate skipped (the letter passed cover.mjs's own gate).
test('renderLetter renders the letter text to a PDF through generate-pdf --kind=cover after the slot gate; a refused slot spawns nothing and returns 4; a failed render leaves no PDF', async () => {
  const { renderLetter, EXIT_WAIT } = await import('../../scripts/build-resume.mjs');
  const { existsSync, readFileSync } = await import('node:fs');
  const dir = mkdtempSync(join(tmpdir(), 'pack-letter-pdf-'));
  try {
    const letter = join(dir, 'k.txt');
    writeFileSync(letter, 'Dear team at A&B,\n\nI built <x> tools.\n\nCasey Sample\n');
    const calls = [];
    const runner = (cmd, args) => (calls.push(args), writeFileSync(args[2], '%PDF-1.4 fake'), { code: 0, stdout: '', stderr: '' });
    const ok = renderLetter({ root: dir, letter, pdf: join(dir, 'k.pdf'), runner, env: { BROWSER_SLOT_CMD: 'fake-slot' }, runSlot: () => 0 });
    assert.equal(ok.code, 0, ok.error);
    assert.equal(calls.length, 1);
    assert.ok(calls[0][0].endsWith('generate-pdf.mjs') && calls[0].includes('--kind=cover') && calls[0].includes('--skip-fact-check'));
    assert.equal(readFileSync(ok.pdf, 'utf8'), '%PDF-1.4 fake');
    assert.match(readFileSync(join(dir, 'k.html'), 'utf8'), /<p>Dear team at A&amp;B,<\/p>\n<p>I built &lt;x&gt; tools\.<\/p>\n<p>Casey Sample<\/p>/);
    const busy = [];
    const waited = renderLetter({ root: dir, letter, pdf: join(dir, 'w.pdf'), runner: (...a) => (busy.push(a), { code: 0 }), env: { BROWSER_SLOT_CMD: 'fake-slot' }, runSlot: () => 1 });
    assert.equal(waited.code, EXIT_WAIT);
    assert.equal(busy.length, 0);
    const failed = renderLetter({ root: dir, letter, pdf: join(dir, 'f.pdf'), runner: () => ({ code: 1, stdout: '', stderr: '❌ Cover letter is 2 pages' }), env: {} });
    assert.equal(failed.code, 1);
    assert.match(failed.error, /2 pages/);
    assert.ok(!existsSync(join(dir, 'f.pdf')) && !existsSync(join(dir, 'f.draft.pdf')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
