// Apply review fixes 2026-12-09 (group g1): the gate accepts the form address import-read saved (an iCIMS login step, a
// SmartRecruiters one-click page, a Greenhouse embed), a plan with no fields gets them from the session read so a cover
// letter and the code fill follow, a text answer holding a URL is checked as a boolean instead of failing the gate,
// confirming a reworded match with T3 off keeps it waiting, the batch line's plan path is used, and leftovers drop file
// pickers and hand-offs. Fake data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeBatches } from '../../lib/batch-file.mjs';
import { FIELDS_DIR, formFieldsFile } from '../../lib/ats-fields.mjs';
import { save as saveJd } from '../../lib/jd-store.mjs';
import { addMatches, readMatches } from '../../lib/shared/form-answers.mjs';
import { compareRead, main as gateMain, savedPageUrl } from '../../scripts/apply-gate.mjs';
import { main as profileAnswers } from '../../scripts/profile-answers.mjs';
import { leftoversOf, linkChecksOf, loadItem } from '../../scripts/session-fill.mjs';
import { BATCH, PLAN, URL, sessionRoot } from '../helpers/session-fill-fixture.mjs';
import { makeRoot } from '../helpers/script-harness.mjs';
import { fakeLetterPdf } from '../helpers/tailor-stubs.mjs';

const LETTER = 'Dear hiring team at Example Robotics,\n\nI build test rigs for small robots.\n\nJordan Testwell';

test('APPLY-15 the gate accepts the address import-read saved for the form and still refuses another page', async () => {
  const posting = 'https://careers-examplerobotics.icims.com/jobs/4321/robotics-intern/job';
  const candidate = 'https://careers-examplerobotics.icims.com/jobs/4321/robotics-intern/candidate?from=login&eem=x';
  const r = makeRoot();
  try {
    const [id] = writeBatches(r.data, { date: '2026-12-09', kind: 'apply', items: [{ company: 'Example Robotics', role: 'Robotics Intern', score: 4.1, link: posting }] });
    mkdirSync(join(r.data, 'fill-plans', id), { recursive: true });
    writeFileSync(join(r.data, 'fill-plans', id, '1.json'), JSON.stringify({ batchId: id, item: 1, url: posting, link: posting, company: 'Example Robotics', role: 'Robotics Intern', fields: [{ selector: '#name', label: 'Full name', type: 'text', value: 'Jordan Testwell' }] }));
    const readFile = join(r.root, 'read.json');
    const record = async (url) => {
      writeFileSync(readFile, JSON.stringify({ url, fields: [{ selector: '#name', label: 'Full name', type: 'text', value: 'Jordan Testwell' }] }));
      const lines = [];
      const code = await gateMain(['record', '--batch-id', id, '--item', '1', '--read', readFile, '--root', r.root, '--data-dir', r.data], { say: (l) => lines.push(String(l)), env: {} });
      return { code, text: lines.join('\n') };
    };
    const before = await record(candidate);
    assert.equal(before.code, 3, before.text);
    assert.match(before.text, /not the form of this item.*import-read --read <file> --batch-id '[^']+' --item 1/);
    // What session-fill import-read writes for a read taken in that tab.
    const dir = join(r.data, FIELDS_DIR);
    mkdirSync(dir, { recursive: true });
    writeFileSync(formFieldsFile(dir, posting), JSON.stringify({ ats: 'icims', url: posting, pageUrl: candidate, form: null, submit: null, fields: [] }));
    assert.equal(savedPageUrl(r.data, { url: posting }), candidate);
    const after = await record(candidate);
    assert.equal(after.code, 0, after.text);
    const other = await record('https://careers-examplerobotics.icims.com/jobs/9999/other/candidate');
    assert.equal(other.code, 3, other.text);
    writeFileSync(formFieldsFile(dir, posting), '{ not json');
    assert.equal(savedPageUrl(r.data, { url: posting }), null, 'a broken read file gives no address');
  } finally {
    r.cleanup();
  }
});

test('APPLY-16 a plan with no fields gets them from import-read: saved answers by code, a cover slot for letter, hand-offs kept out of leftovers', async () => {
  const r = sessionRoot({ plan: (dir) => ({ ...PLAN(dir), fields: [], uploads: [], unknown: [], session: undefined }) });
  try {
    saveJd(r.dataDir, URL, 'Example Robotics builds warehouse robots and hires interns for its software team.');
    const read = {
      url: URL,
      form: '#application-form',
      submit: '#submit_app',
      submitText: 'Submit Application',
      fields: [
        { selector: '#first_name', id: 'first_name', name: 'first_name', label: 'First Name', type: 'text', required: true, value: '' },
        { selector: '#question_9', id: 'question_9', label: 'What is your favorite programming language?', type: 'text', required: false, value: '' },
        { selector: '#ssn', id: 'ssn', label: 'Social Security Number', type: 'text', required: true, value: '' },
        { selector: '#transcript', id: 'transcript', label: 'Transcript', type: 'file', required: true, files: [] },
        { selector: '#resume', id: 'resume', label: 'Resume/CV', type: 'file', required: true, files: [] },
        { selector: '#cover_letter', id: 'cover_letter', label: 'Cover Letter', type: 'file', required: false, files: [] },
      ],
    };
    const readFile = join(r.root, 'read.json');
    writeFileSync(readFile, JSON.stringify(read));
    assert.equal(await r.run(['import-read', '--read', readFile, '--batch-id', BATCH, '--item', '1']), 0, r.lines.join('\n'));
    const plan = r.read();
    assert.ok(r.lines.some((l) => /the plan now holds the \d+ field\(s\) of this read, 2 answered by code/.test(l)), r.lines.join('\n'));
    assert.equal(plan.fields.find((f) => f.selector === '#first_name').value, 'Jordan');
    assert.equal(plan.fields.find((f) => f.selector === '#question_9').value, 'Python');
    assert.deepEqual(plan.uploads, [{ selector: '#resume', path: join(r.work, 'resume.pdf') }], 'the package resume goes in the resume slot');
    assert.ok(plan.blocked.includes('Social Security Number'));
    const left = leftoversOf(plan).rows.map((row) => row.label);
    assert.ok(!left.includes('Social Security Number') && !left.includes('Transcript'), `hand-offs and file pickers are not leftovers: ${left}`);
    const script = [];
    assert.equal(await r.run(['page-script', BATCH, '1'], { say: (l) => script.push(l) }), 0);
    assert.match(script.join('\n'), /Jordan/, 'the code fill now carries the saved answers');
    const writeCover = async (opts) => {
      mkdirSync(join(opts.dataDir, 'covers'), { recursive: true });
      const path = join(opts.dataDir, 'covers', 'example-robotics.txt');
      writeFileSync(path, LETTER);
      return { path };
    };
    const deps = { writeCover, renderLetter: fakeLetterPdf, usageCapStatus: async () => ({ calls: 0, stop: false, cap: { callsPerDay: 10 } }), ensureBaseLetter: () => ({ text: 'base' }), runReview: async () => ({ verdict: 'CLEAN', reply: 'VERDICT: CLEAN', flagged: [] }) };
    assert.equal(await r.run(['letter', '--batch-id', BATCH, '--item', '1', '--today', '2026-12-09'], deps), 0, r.lines.join('\n'));
    assert.match(r.lines.at(-1), /cover letter written for "Cover Letter"/);
    // A plan that already has fields keeps them on a second read.
    const kept = r.text();
    assert.equal(await r.run(['import-read', '--read', readFile, '--batch-id', BATCH, '--item', '1']), 0);
    assert.equal(r.text(), kept, 'a plan with fields is not rebuilt');
  } finally {
    r.cleanup();
  }
});

test('APPLY-17 a text answer holding a URL gets a read check, and the boolean the read returns passes the gate', () => {
  const answer = 'See https://jordan.example.dev/projects for samples of my robotics work.';
  const plan = { fields: [{ label: 'Anything else?', selector: '#extra', type: 'textarea', value: answer }, { label: 'Full name', selector: '#name', type: 'text', value: 'Jordan Testwell' }] };
  assert.deepEqual(linkChecksOf(plan).map((c) => c.selector), ['#extra'], 'the URL inside the text gets a check');
  // The read shape the page script returns for that box (tests/shared/page-read-form.test.mjs runs it in Chrome).
  const fields = [{ selector: '#name', label: 'Full name', type: 'text', value: 'Jordan Testwell' }, { selector: '#extra', label: 'Anything else?', type: 'textarea', value: '', kind: 'url', present: true }];
  assert.equal(compareRead(plan, { url: 'x', fields: fields.map((f) => (f.selector === '#extra' ? { ...f, matches: true } : f)) }).ok, true);
  assert.equal(compareRead(plan, { url: 'x', fields: fields.map((f) => (f.selector === '#extra' ? { ...f, matches: false } : f)) }).ok, false, 'a different text still fails');
});

test('APPLY-18 confirming a reworded match with T3 off keeps it waiting; with T3 on it is saved and taken once', async () => {
  const r = makeRoot();
  try {
    r.write('config/profile.yml', 'candidate:\n  full_name: "Jordan Testwell"\n');
    const [id] = addMatches(r.data, [{ ats: 'greenhouse', label: 'Can you start work in the US without a visa?', key: 'questions.are you able to work in the us without sponsorship', saved: 'are you able to work in the us without sponsorship', url: URL, date: '2026-12-09' }]);
    const said = [];
    const run = (argv, deps = {}) => profileAnswers([...argv, '--root', r.root, '--data-dir', r.data], { out: (l) => said.push(l), ...deps });
    assert.equal(await run(['matches'], { learnedOn: false }), 0);
    assert.match(said.at(-1), /^learned maps \(T3\) are off, so a confirmation is saved only once T3 is on/, 'matches does not ask for a confirmation T3 cannot save');
    assert.equal(await run(['matches'], { learnedOn: true }), 0);
    assert.match(said.at(-1), /^confirm each once: /);
    assert.equal(await run(['confirm', id], { learnedOn: false }), 1);
    assert.match(said.at(-1), /^not saved: learned maps \(T3\) are off, so .* stays waiting/);
    assert.ok(readMatches(r.data).pending[id], 'the match is still waiting');
    assert.equal(await run(['confirm', id], { learnedOn: true }), 0);
    assert.match(said.at(-1), /^confirmed: /);
    assert.equal(readMatches(r.data).pending[id], undefined);
    assert.equal(await run(['confirm', id], { learnedOn: true }), 1, 'a match is taken once');
  } finally {
    r.cleanup();
  }
});

test('AD-07 a batch line naming a plan outside the default path loads that plan', () => {
  const r = sessionRoot();
  try {
    const elsewhere = join(r.root, 'elsewhere.json');
    writeFileSync(elsewhere, JSON.stringify({ ...r.read(), company: 'Moved Plan Co' }));
    writeFileSync(join(r.dataDir, 'batches', `${BATCH}.json`), JSON.stringify({ id: BATCH, date: '2026-12-07', kind: 'apply', items: [{ company: 'Example Robotics', role: 'Software Engineering Intern', link: URL, plan: elsewhere }] }));
    const got = loadItem({ root: r.root, dataDir: r.dataDir }, BATCH, 1);
    assert.equal(got.file, elsewhere);
    assert.equal(got.plan.company, 'Moved Plan Co');
  } finally {
    r.cleanup();
  }
});

test('AD-08 leftovers leave out hand-off labels and file pickers', () => {
  const plan = {
    company: 'Example Robotics',
    fields: [
      { selector: '#login', label: 'Account email', type: 'text', required: true },
      { selector: '#transcript', label: 'Transcript', type: 'file', required: true },
      { selector: '#q', label: 'Why robotics?', type: 'textarea', required: true },
    ],
    handoff: ['Account email'],
    unknown: [],
  };
  assert.deepEqual(leftoversOf(plan).rows.map((row) => row.label), ['Why robotics?']);
});

test('APPLY-18 a saved answer reused for another wording asks for a confirmation only when T3 can save it', async () => {
  const ITEM = ['--batch-id', BATCH, '--item', '1'];
  const SOURCE = 'saved:questions.what is your favorite programming language';
  for (const [learnedOn, want] of [[false, /learned maps \(T3\) are off, so match \S+ waits and a confirmation is saved only once T3 is on$/], [true, /confirm it once with profile-answers\.mjs confirm \S+$/]]) {
    const r = sessionRoot();
    try {
      assert.equal(await r.run(['answer', ...ITEM, '--field', '#question_3', '--value', 'Python', '--source', SOURCE], { learnedOn }), 0, r.lines.join('\n'));
      const line = r.lines.find((l) => /worded differently/.test(l));
      assert.match(line, want);
      if (!learnedOn) assert.doesNotMatch(line, /confirm it once/);
    } finally {
      r.cleanup();
    }
  }
});
