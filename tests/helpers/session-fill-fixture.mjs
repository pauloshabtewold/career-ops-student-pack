// A temp career-ops root for the session-fill tests: config/profile.yml, cv.md, one apply batch and its item plan, all
// fake data. root() returns { root, dataDir, planFile, run(argv), lines, read(), cleanup }.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../../scripts/session-fill.mjs';

export const BATCH = '2026-12-07-apply-1';
export const URL = 'https://job-boards.greenhouse.io/examplerobotics/jobs/7001';
export const PROFILE = [
  'candidate:',
  '  full_name: "Jordan Testwell"',
  '  email: "jordan.testwell@example.com"',
  '  phone: "555-0100"',
  'application_answers:',
  '  work_authorization: "Yes"',
  '  questions:',
  '    "what is your favorite programming language": "Python"',
  '  rules:',
  '    relatives: "No"',
  '',
].join('\n');
export const CV = '# Jordan Testwell\n\n## Education\nB.S. Computer Science, Example State University, May 2027\n\n## Skills\nPython, SQL\n';

export const PLAN = (dir) => ({
  batchId: BATCH, item: 1, url: URL, link: URL, company: 'Example Robotics', role: 'Software Engineering Intern',
  fields: [
    { selector: '#first_name', label: 'First Name', type: 'text', key: 'candidate.first_name', value: 'Jordan' },
    { selector: '#question_1', label: 'Are you authorized to work in the US?', type: 'combobox', options: ['Yes', 'No'], required: true },
    { selector: '#question_2', label: 'Do you have relatives employed at Example Robotics?', type: 'combobox', options: ['Yes', 'No'], required: true },
    { selector: '#question_3', label: 'Which programming language do you like best?', type: 'text' },
    { selector: '#question_4', label: 'Citizenship Status', type: 'combobox', options: ['U.S. Citizen', 'Permanent Resident', 'Other'], required: true },
    { selector: '#school', label: 'School', type: 'text' },
    { selector: '#resume', label: 'Resume', type: 'file', slot: 'resume', value: join(dir, 'resume.pdf') },
  ],
  uploads: [{ selector: '#resume', path: join(dir, 'resume.pdf') }],
  resume: join(dir, 'resume.pdf'),
  unknown: ['Are you authorized to work in the US?', 'Do you have relatives employed at Example Robotics?', 'Which programming language do you like best?', 'Citizenship Status', 'School'],
  notes: [],
  session: { changed: true, at: '2026-12-06T10:00:00.000Z', fields: ['First Name'], commit: { approvedAt: '2026-12-06T11:00:00.000Z' } },
});

export function sessionRoot({ plan = PLAN, profile = PROFILE, cv = CV, contacts = null } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'pack-session-fill-'));
  const dataDir = join(root, 'data');
  const work = join(dataDir, 'fill-plans', `${BATCH}-work`, '1');
  mkdirSync(work, { recursive: true });
  mkdirSync(join(dataDir, 'batches'), { recursive: true });
  mkdirSync(join(dataDir, 'fill-plans', BATCH), { recursive: true });
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'profile.yml'), profile);
  writeFileSync(join(root, 'cv.md'), cv);
  writeFileSync(join(work, 'resume.pdf'), '%PDF-1.4\n%%EOF\n');
  if (contacts !== null) writeFileSync(join(dataDir, 'contacts.tsv'), contacts);
  const planFile = join(dataDir, 'fill-plans', BATCH, '1.json');
  writeFileSync(planFile, `${JSON.stringify(plan(work), null, 2)}\n`);
  writeFileSync(join(dataDir, 'batches', `${BATCH}.json`), `${JSON.stringify({ id: BATCH, date: '2026-12-07', kind: 'apply', items: [{ company: 'Example Robotics', role: 'Software Engineering Intern', link: URL, plan: planFile }] }, null, 2)}\n`);
  const lines = [];
  let clock = 0;
  const run = (argv, deps = {}) => main([...argv, '--root', root], { say: (l) => lines.push(l), now: () => `2026-12-07T12:00:0${clock++}.000Z`, ...deps });
  return { root, dataDir, work, planFile, run, lines, read: () => JSON.parse(readFileSync(planFile, 'utf8')), text: () => readFileSync(planFile, 'utf8'), cleanup: () => rmSync(root, { recursive: true, force: true }) };
}
