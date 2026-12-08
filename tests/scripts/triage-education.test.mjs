// The triage scorer sees the cv's Education section. Education is never banked, so before this the model read only the
// bullet bank and called a listed degree missing (a nursing student's BSN came back as "no BSN"). Fake people only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cvEducation } from '../../lib/shared/bullet-bank.mjs';
import { buildScorePrompt } from '../../lib/shared/job-score.mjs';
import { buildPrompt, dailyTriage, triageBank } from '../../scripts/daily-triage.mjs';
import { args, jobUrl, line, makeRunner, makeTriageRoot, PLUS } from '../helpers/triage-harness.mjs';

const CV = [
  '# Sam Placeholder',
  '',
  '## Education',
  '',
  '### Example State University',
  'Bachelor of Science in Nursing (BSN), expected May 2027',
  '',
  '## Experience',
  '',
  '### Example Clinic',
  '- Took vitals for 20 patients a shift',
  '',
].join('\n');

test('cvEducation returns the Education and credential sections and nothing else', () => {
  assert.deepEqual(cvEducation(CV), ['Education:', '### Example State University', 'Bachelor of Science in Nursing (BSN), expected May 2027']);
  assert.deepEqual(cvEducation('# X\n\n## Experience\n\n- Did a thing\n'), []);
  const lic = `${CV}\n## Licenses & Certifications\n\n- BLS (American Heart Association)\n\n## Skills\n\n- CNA certificate\n`;
  assert.deepEqual(cvEducation(lic).slice(3), ['Licenses & Certifications:', '- BLS (American Heart Association)'], 'a credentials section is read; Skills is not');
});

test('the score prompt carries an Education section, or says the cv has none', () => {
  const posting = { url: jobUrl(1), company: 'Example Health', title: 'RN Resident', text: 'BSN required.' };
  const p = buildScorePrompt({ bullets: ['Took vitals'], education: ['Bachelor of Science in Nursing (BSN)'], postings: [posting], nonce: 'n1' });
  assert.match(p, /## Education and credentials\nBachelor of Science in Nursing \(BSN\)\n/);
  // M-002: the REQS prompt leaves a listed credential out of the requirement list instead of calling it missing.
  assert.match(p, /list it as missing only when the section lacks it/);
  assert.match(p, /^REQS: <url> \| /m);
  assert.ok(p.indexOf('## Education and credentials') < p.indexOf('## Postings'), 'education sits outside the posting fences');
  assert.match(buildScorePrompt({ bullets: [], postings: [posting], nonce: 'n1' }), /## Education and credentials\n\(no Education section in the CV\)/);
  assert.match(buildPrompt({ brief: 'rules', education: ['BSN, expected May 2027'], postings: [posting], nonce: 'n2' }), /## Education and credentials\nBSN, expected May 2027\n/);
});

test('triageBank reads Education from cv.md even when a saved bank exists, and the cache key follows it', () => {
  const root = mkdtempSync(join(tmpdir(), 'tri-edu-'));
  try {
    const data = join(root, 'data');
    mkdirSync(data, { recursive: true });
    writeFileSync(join(root, 'cv.md'), CV);
    writeFileSync(join(data, 'bullet-bank.yml'), 'version: 1\nbullets:\n  - id: b1\n    section: Experience\n    entry: Example Clinic\n    text: Took vitals for 20 patients a shift\n    source:\n      kind: cv\n    status: active\n');
    const a = triageBank(root, data);
    assert.deepEqual(a.bullets, ['Took vitals for 20 patients a shift'], 'the saved bank is used for bullets');
    assert.match(a.education.join('\n'), /BSN/);
    writeFileSync(join(root, 'cv.md'), CV.replace('expected May 2027', 'expected May 2028'));
    assert.notEqual(triageBank(root, data).fingerprint, a.fingerprint, 'a changed Education section rescores');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the daily triage call sends the Education lines to the model', async () => {
  const r = makeTriageRoot({ config: PLUS, pending: [line(jobUrl(1), 'Example Health', 'RN Resident', 'Remote', 'src=handshake')] });
  try {
    writeFileSync(r.file('cv.md'), CV);
    const { runner, calls } = makeRunner(r);
    await dailyTriage({ ...args(r), runner });
    assert.equal(calls.claude.length, 1);
    assert.match(calls.claude[0].opts.input, /## Education and credentials\nEducation:\n### Example State University\nBachelor of Science in Nursing \(BSN\), expected May 2027\n/);
  } finally {
    r.cleanup();
  }
});
