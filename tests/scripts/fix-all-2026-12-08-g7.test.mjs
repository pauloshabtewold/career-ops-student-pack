// Fix-all 2026-12-08, group G7 (pack side): ISS-39 and DIF-052 letter files are named by the posting URL's hash, and
// DIF-050 the letter prompt carries the Writing Rules section of modes/_custom.md when there is one, DIF-053 the company
// is named only in the honest frames, and DIF-056 the skill overlap with its 25% floor. Synthetic text only; the model
// call is a stub that records its prompt.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { check as factCheck } from '../../lib/fact-gate.mjs';
import { SKILL_FLOOR, check as selfCheck, skillOverlap } from '../../lib/self-check.mjs';
import { COMPANY_FRAME_RULE, coverPath, writeCover, writingRules } from '../../scripts/cover.mjs';
import { makeRoot } from '../helpers/script-harness.mjs';

const CV = '# Jordan Testwell\n\n## Experience\n\n- Built a synthetic dashboard in Python for a fake club.\n';

test('ISS-39 DIF-052 two postings with the same company and role get two letter files that differ by the URL hash', () => {
  const a = coverPath('/d', 'Example Robotics', 'Software Intern', 'https://jobs.lever.co/example/1111');
  const b = coverPath('/d', 'Example Robotics', 'Software Intern', 'https://jobs.lever.co/example/2222');
  assert.notEqual(a, b);
  assert.match(basename(a), /^Example-Robotics-Software-Intern-[0-9a-f]{10}\.txt$/);
  assert.equal(coverPath('/d', 'Example Robotics', 'Software Intern', 'https://jobs.lever.co/example/1111?utm_source=x'), a, 'tracking codes do not change the name');
  assert.equal(basename(coverPath('/d', 'Example Robotics', 'Software Intern')), 'Example-Robotics-Software-Intern.txt');
});

async function promptOf(rules) {
  const r = makeRoot();
  try {
    const prompts = [];
    await writeCover({ cv: CV, posting: 'Fake posting text.', answers: {}, company: 'Example Robotics', role: 'Software Intern', dataDir: r.data, date: '2026-12-08', baseLetter: 'Dear {company},\n\n{paragraph}\n\n{signature}', callsLeft: 1, rules, headless: async ({ prompt }) => { prompts.push(prompt); return { text: '' }; } });
    return prompts[0];
  } finally {
    r.cleanup();
  }
}

test('DIF-050 the letter prompt carries the Writing Rules section of modes/_custom.md, and without it the prompt is unchanged', async () => {
  const r = makeRoot();
  try {
    mkdirSync(join(r.root, 'modes'), { recursive: true });
    writeFileSync(join(r.root, 'modes', '_custom.md'), '# House rules\n\n## Writing Rules\n\n- Never use the word passionate.\n\n## Other\n\n- Not a writing rule.\n');
    const rules = writingRules(r.root);
    assert.equal(rules, '## Writing Rules\n\n- Never use the word passionate.');
    const without = await promptOf('');
    const withRules = await promptOf(rules);
    assert.equal(withRules, `${rules}\n\n${without}`);
    assert.equal(writingRules(join(r.root, 'missing')), '');
  } finally {
    r.cleanup();
  }
});

const FACT_CV = '# Jordan Sample\n## Experience\n- Operations Intern, Example Logistics (June 2025 - August 2025): wrote SQL queries\n## Skills\nPython, SQL, Excel\n';
const FACT_SRC = { cv: FACT_CV, answers: {}, company: 'Lakeview Credit Union', role: 'Finance Intern', posting: 'Finance Intern\nLakeview Credit Union serves members across the state.' };

test('DIF-053 the company is named only in an honest frame; anywhere else the name fails closed', () => {
  assert.deepEqual(factCheck('I am applying for the Finance Intern role at Lakeview Credit Union.', FACT_SRC), []);
  assert.deepEqual(factCheck("Lakeview Credit Union's focus on its members is what draws me to the Finance Intern position.", FACT_SRC), ['Lakeview Credit Union']);
  assert.deepEqual(factCheck('I interned at Lakeview Credit Union last summer.', FACT_SRC), ['Lakeview Credit Union']);
  // The letter prompt states the same rule, so the writer and the gate agree.
  assert.match(COMPANY_FRAME_RULE('Lakeview Credit Union', 'Finance Intern'), /Lakeview Credit Union/);
});

test('DIF-056 the skill overlap with its 25% floor flags a resume that names few of the skills the job names', () => {
  const cv = 'Python, SQL and Excel; built dashboards.';
  const misfit = selfCheck({ company: 'Example Robotics', role: 'Intern', fields: [], resumeText: cv, jobText: 'We need Salesforce, SAP, Hadoop, Kotlin and Jenkins experience.' });
  assert.equal(SKILL_FLOOR, 0.25);
  assert.ok(misfit.flags.some((f) => /resume names 0 of the \d+ skills the job names/.test(f)), JSON.stringify(misfit.flags));
  const fit = selfCheck({ company: 'Example Robotics', role: 'Intern', fields: [], resumeText: cv, jobText: 'We use Python, SQL, Excel and Tableau.' });
  assert.ok(skillOverlap(cv, 'We use Python, SQL, Excel and Tableau.').share >= SKILL_FLOOR);
  assert.deepEqual(fit.flags, []);
});
