// The sweep counts only postings the host's level check passes, so a board is never proposed on senior postings alone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SENIOR_TITLE, proposeBoards } from '../../lib/shared/board-proposals.mjs';

const offer = (company, slug, title) => ({ company, title, url: `https://boards.greenhouse.io/${slug}/jobs/${title.length}`, location: 'Remote, US', source: 'greenhouse' });
const offers = [
  offer('Acme', 'acme', 'Senior Data Scientist'),
  offer('Acme', 'acme', 'Staff Data Scientist'),
  offer('Beta', 'beta', 'Data Science Intern'),
  offer('Beta', 'beta', 'Senior Data Scientist'),
  offer('Beta', 'beta', 'New Grad Data Scientist'),
];
const earlyOnly = (t) => !SENIOR_TITLE.test(t) && /\b(intern|new grad)\b/i.test(t);

test('with titleOk, a board whose matching postings are all senior is not proposed', () => {
  const props = proposeBoards({ offers, titleOk: earlyOnly });
  assert.deepEqual(props.map((p) => [p.company, p.matches]), [['Beta', 2]]);
  assert.ok(!props[0].titles.some((t) => /senior/i.test(t)), 'sample titles leave the senior posting out');
});

test('without titleOk every posting counts, as before', () => {
  const props = proposeBoards({ offers });
  assert.deepEqual(props.map((p) => [p.company, p.matches]), [['Beta', 3], ['Acme', 2]]);
});

test('SENIOR_TITLE catches common senior wording and leaves entry titles alone', () => {
  for (const t of ['Senior Engineer', 'Sr. Analyst', 'Staff SWE', 'Principal PM', 'Engineering Manager', 'Tech Lead', 'Software Engineer II', 'Director, Finance']) assert.ok(SENIOR_TITLE.test(t), t);
  for (const t of ['Software Engineer Intern', 'New Grad Analyst', 'Leading Edge Co-op', 'Finance Associate', 'Investment Banking Analyst']) assert.ok(!SENIOR_TITLE.test(t), t);
});
