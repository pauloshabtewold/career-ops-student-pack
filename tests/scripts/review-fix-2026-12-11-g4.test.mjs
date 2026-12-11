// Fifth review fixes, group g4 (2026-12-11). Each test names the review item it guards. Fake people and companies only;
// temp roots, a stub model, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkResume, reflowWraps } from '../../scripts/check-resume.mjs';
import { atsCheck } from '../../scripts/fill-plan.mjs';
import * as gate from '../../scripts/apply-gate.mjs';
import { checkSessionAnswer } from '../../lib/shared/session-answer.mjs';
import { factProblems } from '../../lib/shared/application-writing.mjs';
import { authorizationYesNo } from '../../lib/ats-fields.mjs';
import { makePdf } from '../helpers/mini-pdf.mjs';
import { makeRoot } from '../helpers/script-harness.mjs';
import { PROFILE, sessionRoot } from '../helpers/session-fill-fixture.mjs';

const ch = (code) => String.fromCodePoint(code);
const RSQUO = ch(0x2019);
const EN = ch(0x2013);
const EM = ch(0x2014);

// AP-2: a react-select combobox the form read found no options for keeps the saved text in the plan; the session picks
// the option that text means and records it with the saved source, the same match apply-gate's kept() accepts.
const AUTH = 'Are you legally authorized to work in the United States?';
const comboPlan = (dir) => ({
  batchId: '2026-12-07-apply-1', item: 1, url: 'https://job-boards.greenhouse.io/examplerobotics/jobs/7001', link: 'https://job-boards.greenhouse.io/examplerobotics/jobs/7001', company: 'Example Robotics', role: 'Software Engineering Intern',
  fields: [
    { selector: '#auth', label: AUTH, type: 'combobox', key: 'work_authorization', value: 'US citizen', source: 'saved:work_authorization' },
    { selector: '#gender', label: 'Gender', type: 'combobox', key: 'eeo.gender', value: 'decline', source: 'saved:eeo.gender' },
    { selector: '#resume', label: 'Resume', type: 'file', slot: 'resume', value: join(dir, 'resume.pdf') },
  ],
  uploads: [{ selector: '#resume', path: join(dir, 'resume.pdf') }],
  resume: join(dir, 'resume.pdf'),
  unknown: [],
  notes: [],
});
const COMBO_PROFILE = PROFILE.replace('  work_authorization: "Yes"', '  work_authorization: "US citizen"\n  eeo:\n    gender: "decline"');

test('AP-2 checkSessionAnswer takes the option a saved answer means on a combobox read with no options, never another one', () => {
  const lookup = { saved: (k) => ({ work_authorization: 'US citizen', 'eeo.gender': 'decline' }[k] ?? null), means: authorizationYesNo };
  const auth = { label: AUTH, type: 'combobox', key: 'work_authorization' };
  assert.deepEqual(checkSessionAnswer({ field: auth, value: 'Yes', source: 'saved:work_authorization', lookup }), { ok: true, value: 'Yes', source: { kind: 'saved', key: 'work_authorization' } });
  assert.equal(checkSessionAnswer({ field: auth, value: 'No', source: 'saved:work_authorization', lookup }).ok, false);
  const gender = { label: 'Gender', type: 'combobox', key: 'eeo.gender' };
  assert.equal(checkSessionAnswer({ field: gender, value: 'Decline To Self Identify', source: 'saved:eeo.gender', lookup, eeo: 'eeo.gender' }).ok, true);
  assert.equal(checkSessionAnswer({ field: gender, value: 'Female', source: 'saved:eeo.gender', lookup, eeo: 'eeo.gender' }).ok, false);
  // A text box keeps the exact match: no option to mean anything.
  assert.equal(checkSessionAnswer({ field: { label: AUTH, type: 'text', key: 'work_authorization' }, value: 'Yes', source: 'saved:work_authorization', lookup }).ok, false);
});

test('AP-2 session-fill answer records the picked option from the saved source (exit 0), and refuses a pick the answer does not mean', async () => {
  const s = sessionRoot({ plan: comboPlan, profile: COMBO_PROFILE });
  try {
    const input = (obj) => {
      const f = join(s.root, `in-${Math.random().toString(36).slice(2)}.json`);
      writeFileSync(f, JSON.stringify(obj));
      return f;
    };
    assert.equal(await s.run(['answer', '--batch-id', '2026-12-07-apply-1', '--item', '1', '--input', input({ field: '#auth', value: 'Yes' }), '--source', 'saved:work_authorization']), 0, s.lines.join('\n'));
    assert.equal(await s.run(['answer', '--batch-id', '2026-12-07-apply-1', '--item', '1', '--input', input({ field: '#gender', value: 'Decline To Self Identify' }), '--source', 'saved:eeo.gender']), 0, s.lines.join('\n'));
    const fields = Object.fromEntries(s.read().fields.map((f) => [f.selector, f]));
    assert.equal(fields['#auth'].value, 'Yes');
    assert.equal(fields['#auth'].source, 'saved:work_authorization');
    assert.equal(fields['#gender'].value, 'Decline To Self Identify');
    assert.equal(await s.run(['answer', '--batch-id', '2026-12-07-apply-1', '--item', '1', '--input', input({ field: '#auth', value: 'No' }), '--source', 'saved:work_authorization']), 3);
  } finally {
    s.cleanup();
  }
});

// AP-4: a resume in a slot that shares its label with the cover slot ("Attach") or names both is refused as itself.
test('AP-4 notPdfUpload names a non-PDF resume in a shared slot as that upload, not as the cover letter', () => {
  const plan = { fields: [{ selector: '#cover', label: 'Attach', type: 'file', slot: 'cover', value: '/p/Jane_Doe_cover_letter.pdf' }], sent: { cover: '/p/Jane_Doe_cover_letter.pdf' } };
  const attach = { fields: [{ selector: '#resume', label: 'Attach', type: 'file', files: ['Jane_Doe_resume.docx'] }, { selector: '#cover', label: 'Attach', type: 'file', files: ['Jane_Doe_cover_letter.pdf'] }] };
  assert.deepEqual(gate.notPdfUpload?.(plan, attach), { name: 'Jane_Doe_resume.docx', slot: 'Attach', letter: false });
  const combined = { fields: [{ selector: '#doc', label: 'Resume / CV or cover letter', type: 'file', files: ['Jane_Doe_resume.docx'] }] };
  assert.deepEqual(gate.notPdfUpload?.(plan, combined), { name: 'Jane_Doe_resume.docx', slot: 'Resume / CV or cover letter', letter: false });
  assert.equal(gate.letterNotPdf(plan, attach), 'Jane_Doe_resume.docx');
  // A letter that is not a PDF is still the cover letter.
  assert.equal(gate.notPdfUpload?.({ fields: [{ ...plan.fields[0], value: '/p/Jane_Doe_cover_letter.docx' }] }, { fields: [] })?.letter, true);
});

test('AP-4 record refuses that resume with a message naming the file and its slot, never the letter command', async () => {
  const s = sessionRoot({
    plan: (dir) => ({
      ...comboPlan(dir),
      fields: [
        { selector: '#resume', label: 'Attach', type: 'file', slot: 'resume', value: join(dir, 'resume.pdf') },
        { selector: '#cover', label: 'Attach', type: 'file', slot: 'cover', value: join(dir, 'Jordan_Testwell_cover_letter.pdf') },
      ],
      sent: { cover: join(dir, 'Jordan_Testwell_cover_letter.pdf') },
    }),
  });
  try {
    const read = join(s.root, 'read.json');
    writeFileSync(read, JSON.stringify({ url: 'https://job-boards.greenhouse.io/examplerobotics/jobs/7001', fields: [
      { selector: '#resume', label: 'Attach', type: 'file', files: ['Jordan_Testwell_resume.docx'] },
      { selector: '#cover', label: 'Attach', type: 'file', files: ['Jordan_Testwell_cover_letter.pdf'] },
    ] }));
    const lines = [];
    const code = await gate.main(['record', '--batch-id', '2026-12-07-apply-1', '--item', '1', '--read', read, '--root', s.root], { say: (l) => lines.push(l) });
    const text = lines.join('\n');
    assert.equal(code, 3, text);
    assert.match(text, /the upload Jordan_Testwell_resume\.docx in the "Attach" file slot is not a PDF and is not the cover letter/);
    assert.doesNotMatch(text, /cover letter upload Jordan_Testwell_resume/);
    assert.doesNotMatch(text, /session-fill\.mjs letter/);
  } finally {
    s.cleanup();
  }
});

// RS-1: generate-pdf prints straight quotes and hyphens where the HTML holds curly ones, dashes and &quot;.
const BULLET_HTML = `Built a weekly report the operations team${RSQUO}s leads read every Monday to plan carrier capacity and &quot;late&quot; pickups ${EM} cut by a fifth.`;
const BULLET_PDF = ['Built a weekly report the operations team\'s leads read every Monday to plan', 'carrier capacity and "late" pickups - cut by a fifth.'];
const RS1_HTML = '<html><body><h1>Casey Sample</h1><p>B.S. Computer Science, May 2027</p><h2>Experience</h2>' +
  `<p>Fake Intern, Example Corp, 2023-2025</p><ul><li>${BULLET_HTML}</li></ul></body></html>`;
const RS1_LINES = ['Casey Sample', 'B.S. Computer Science, May 2027', 'Experience', 'Fake Intern, Example Corp, 2023-2025', ...BULLET_PDF];

test('RS-1 reflowWraps joins a wrap whose bullet holds a curly apostrophe, &quot; or a dash the PDF prints straight', () => {
  assert.equal(reflowWraps(BULLET_PDF.join('\n'), `<li>${BULLET_HTML}</li>`), BULLET_PDF.join(' '));
  assert.equal(reflowWraps(`plan the team${RSQUO}s\nwork ${EN} daily`, '<p>plan the team\'s work - daily</p>'), `plan the team${RSQUO}s work ${EN} daily`);
  // A break the source makes is still kept.
  assert.equal(reflowWraps(BULLET_PDF.join('\n'), `<li>${BULLET_HTML.slice(0, 80)}</li><li>${BULLET_HTML.slice(80)}</li>`), BULLET_PDF.join('\n'));
});

test('RS-1 check-resume and fill-plan atsCheck pass that wrapped bullet', async () => {
  const r = makeRoot({ config: 'resume_variants: []\n' });
  try {
    writeFileSync(r.file('data/resume.pdf'), makePdf([RS1_LINES]));
    writeFileSync(r.file('data/resume.html'), RS1_HTML);
    const res = await checkResume({ pdf: r.file('data/resume.pdf'), html: r.file('data/resume.html'), variant: 'grad-a', config: { resume_variants: [{ name: 'grad-a', track: 'newgrad', graduation: '2027-05', page_limit: 1 }] } });
    assert.deepEqual(res.problems.filter((p) => p.includes('line-break')), [], res.problems.join('|'));
    const ats = await atsCheck({ pdf: r.file('data/resume.pdf'), html: r.file('data/resume.html') });
    assert.deepEqual(ats.problems.filter((p) => p.includes('line-break')), [], ats.problems.join('|'));
  } finally {
    r.cleanup();
  }
});

// RS-2: clean() turns a spaced en or em dash in the letter into ", ", so a posting title holding one is compared cleaned.
const CV = '# Jordan Testwell\n\n## Experience\n### Example Robotics\n- Built a Python scheduling tool for the robotics lab\n- Wrote SQL reports for 3 lab teams\n\n## Skills\nPython, SQL\n';
const filler = (n) => Array.from({ length: n }, () => 'work').join(' ');
const letterFor = (role, company) => [`I am applying for the ${role} role at ${company}. I want to build tools. ${filler(60)}.`, `I built a Python scheduling tool for the robotics lab and wrote SQL reports for 3 lab teams. ${filler(55)}.`, `Thank you for reading. ${filler(52)}.`];

test('RS-2 a posting title with an en or em dash passes the cover letter fact gate in one call', async (t) => {
  const { writeCover } = await import('../../scripts/cover.mjs');
  const dataDir = mkdtempSync(join(tmpdir(), 'pack-g4-rs2-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  for (const role of [`Data Intern ${EN} Summer 2026`, `Data Intern ${EM} Summer 2026`]) {
    let calls = 0;
    const headless = async () => {
      calls += 1;
      return { text: JSON.stringify({ letter: letterFor(role, 'Acme Corp') }) };
    };
    const res = await writeCover({ cv: CV, posting: `Acme Corp is hiring a ${role} to build Python tools with SQL.`, answers: {}, company: 'Acme Corp', role, presets: [], dataDir, date: '2026-12-11', headless });
    assert.equal(res.ok, true, `${role}: ${res.flags.join('|')}`);
    assert.equal(calls, 1);
    assert.match(res.text, /I am applying for the Data Intern, Summer 2026 role at Acme Corp\./);
  }
});

// FR-3: a name that is a number word hides that number only where the name itself stands.
test('FR-3 a company named "Three" or "One" still leaves "three dashboards" and "one year" checked as numbers', () => {
  const sources = ['Built a Python dashboard for the lab.'];
  assert.deepEqual(factProblems('I am applying for the Data Intern role at Three. I built three dashboards.', { sources, names: ['Three', 'Data Intern'] }).filter((p) => p.startsWith('number')), ['number 3 is in no source']);
  assert.deepEqual(factProblems('I am applying for the Data Intern role at One. I spent one year on dashboards.', { sources, names: ['One', 'Data Intern'] }).filter((p) => p.startsWith('number')), ['number 1 is in no source']);
  // The name itself still lends no number, and a name with no number word still blanks in any case.
  assert.deepEqual(factProblems('I am applying for the Data Intern role at Three.', { sources, names: ['Three', 'Data Intern'] }).filter((p) => p.startsWith('number')), []);
  assert.deepEqual(factProblems('I am applying for the data intern, summer 2027 role at Acme.', { sources, names: ['Acme', 'Data Intern, Summer 2027'] }).filter((p) => p.startsWith('number')), []);
});
