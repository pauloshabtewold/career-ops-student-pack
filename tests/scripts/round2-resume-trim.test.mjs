// Round 2 (tailoring call): a long posting that opens with company text reaches the tailoring call with its requirement
// section first (the shared trimJobText), not cut off by a 6,000-character head slice. Fakes only; fake data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fillPlans } from '../../scripts/fill-plan.mjs';
import { PACK_ROOT } from '../helpers/script-harness.mjs';
import { echoReply, fakeLetterPdf } from '../helpers/tailor-stubs.mjs';

const CV = '# Jordan Testwell\n\njordan.testwell@example.com | 555-0100\n\n## Education\nB.S. Computer Science, Example State University, May 2027\n\n## Experience\n- Software Intern, Example Robotics, Jun 2025 - Aug 2025: built a Python scheduling tool\n\n## Skills\nPython, SQL\n';
const BLURB = Array.from({ length: 120 }, (_, i) => `Example Robotics has a long company story, part ${i + 1}, about its history and values.`).join('\n');
const POSTING = `About us\n${BLURB}\n\nRequirements\n- Experience writing Python services for warehouse robots\n- Coursework in data structures\n`;

test('the tailoring prompt carries the requirement section of a long posting', async () => {
  assert.ok(POSTING.indexOf('Requirements') > 6000, 'the requirements start past the old 6,000-character cut');
  const root = mkdtempSync(join(tmpdir(), 'pack-r2-trim-'));
  try {
    const dataDir = join(root, 'data');
    mkdirSync(dataDir);
    mkdirSync(join(root, 'config'));
    writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Chicago\nonboarding:\n  complete: true\n');
    writeFileSync(join(root, 'config', 'profile.yml'), 'candidate:\n  full_name: "Jordan Testwell"\n  email: "jordan.testwell@example.com"\n');
    writeFileSync(join(root, 'cv.md'), CV);
    const prompts = [];
    const deps = {
      fieldsFor: () => [{ label: 'Email', name: 'email', type: 'email', required: true }, { label: 'Resume/CV', name: 'resume', type: 'file', required: true }],
      headless: async (opts) => {
        if (opts.step === 'tailor-resume') {
          prompts.push(opts.prompt);
          return { text: echoReply(opts.prompt), usage: null, model: 'sonnet' };
        }
        return { text: opts.step === 'review' ? 'VERDICT: CLEAN' : '', usage: null, model: 'sonnet' };
      },
      buildResume: async (opts) => {
        mkdirSync(opts.outDir, { recursive: true });
        writeFileSync(join(opts.outDir, 'resume.html'), '<html></html>');
        writeFileSync(join(opts.outDir, 'resume.pdf'), '%PDF-1.4\n%%EOF\n');
        return { code: 0, html: join(opts.outDir, 'resume.html'), pdf: join(opts.outDir, 'resume.pdf') };
      },
      atsCheck: async () => ({ ok: true, problems: [] }),
      renderLetter: fakeLetterPdf,
    };
    const row = { url: 'https://boards.greenhouse.io/examplerobotics/jobs/7101', company: 'Example Robotics', role: 'Software Engineering Intern', score: 3.6, track: 'swe-intern', jobText: POSTING };
    await fillPlans({ paths: { root, dataDir, packRoot: PACK_ROOT }, rows: [row], today: '2026-11-03', deps, say: () => {} });
    assert.ok(prompts.length >= 1, 'a tailoring call was made');
    assert.ok(prompts[0].includes('warehouse robots'), 'the requirement line reaches the tailoring call');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
