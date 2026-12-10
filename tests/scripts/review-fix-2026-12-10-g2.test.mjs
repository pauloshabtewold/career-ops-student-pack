// Fourth review fixes, group g2-apply (2026-12-10). Each test names the review item it guards.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { checkResume, reflowWraps } from '../../scripts/check-resume.mjs';
import { atsCheck } from '../../scripts/fill-plan.mjs';
import { makePdf } from '../helpers/mini-pdf.mjs';
import { makeRoot } from '../helpers/script-harness.mjs';

const CONFIG = { resume_variants: [{ name: 'grad-a', track: 'newgrad', graduation: '2027-05', page_limit: 1 }] };
const BULLET = 'Built a weekly shipment report that the operations team reads every Monday to plan carrier capacity, which cut late pickups by a fifth.';
const HTML =
  '<html><body><h1>Casey Sample</h1><p>B.S. Computer Science, May 2027</p><h2>Experience</h2>' +
  `<p>Fake Intern, Example Corp, 2023-2025</p><ul><li>${BULLET}</li></ul></body></html>`;
// The text layer a browser-rendered PDF gives: a newline at the visual wrap inside the one bullet.
const WRAPPED = ['Casey Sample', 'B.S. Computer Science, May 2027', 'Experience', 'Fake Intern, Example Corp, 2023-2025',
  'Built a weekly shipment report that the operations team reads every Monday to plan carrier', 'capacity, which cut late pickups by a fifth.'];

async function withResume(lines, html, fn) {
  const r = makeRoot({ config: 'resume_variants: []\n' });
  try {
    writeFileSync(r.file('data/resume.pdf'), makePdf([lines]));
    writeFileSync(r.file('data/resume.html'), html);
    return await fn(r.file('data/resume.pdf'), r.file('data/resume.html'));
  } finally {
    r.cleanup();
  }
}

test('PD-01 a bullet the page wraps onto two lines passes check-resume and fill-plan atsCheck', async () => {
  await withResume(WRAPPED, HTML, async (pdf, html) => {
    const res = await checkResume({ pdf, html, variant: 'grad-a', config: CONFIG });
    assert.deepEqual(res.problems.filter((p) => p.includes('line-break')), [], res.problems.join('|'));
    const ats = await atsCheck({ pdf, html });
    assert.deepEqual(ats.problems.filter((p) => p.includes('line-break')), [], ats.problems.join('|'));
  });
});

test('PD-01 a break the source itself makes (two blocks) still fails the mid-sentence check', async () => {
  const split = HTML.replace(`<li>${BULLET}</li>`, '<li>Built a weekly shipment report that the operations team reads every Monday to plan carrier</li><li>capacity, which cut late pickups by a fifth.</li>');
  await withResume(WRAPPED, split, async (pdf, html) => {
    const res = await checkResume({ pdf, html, variant: 'grad-a', config: CONFIG });
    assert.ok(res.problems.some((p) => p.includes('line-break')), res.problems.join('|'));
    const ats = await atsCheck({ pdf, html });
    assert.ok(ats.problems.some((p) => p.includes('line-break')), ats.problems.join('|'));
  });
});

test('PD-01 reflowWraps joins only lines the source holds as one run of text', () => {
  assert.equal(reflowWraps('Monday to plan carrier\ncapacity, which cut', `<li>${BULLET}</li>`), 'Monday to plan carrier capacity, which cut');
  assert.equal(reflowWraps('Built a real-\ntime dashboard', '<p>Built a real-time dashboard</p>'), 'Built a real-\ntime dashboard');
});
