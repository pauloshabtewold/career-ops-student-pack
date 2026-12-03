// SYNTHETIC FIXTURE data only: invented people, schools and employers.
// scripts/bank.mjs: the bullet bank CLI (sync|list|add|questions|suggest|approve) over a temp data dir and a fixture
// cv.md. The model call in suggest is a stub passed as deps.headless; nothing touches the network.
//
// Shape rulings used below (the spec leaves them open): a bullet's kind is read from source.kind (falling back to a
// top-level kind); "dated today" means the bullet record carries the --today date.
//
// Run:  node --test --test-concurrency=1 tests/scripts/bank.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as yaml from 'js-yaml';
import { main } from '../../scripts/bank.mjs';
import { makeRoot, runScript } from '../helpers/script-harness.mjs';

const TODAY = '2026-11-30';
const DASH = '\u2014';
const PACK_CV = readFileSync(new URL('../fixtures/resumes/cs.md', import.meta.url), 'utf8');
const PERSONAL_CV = [
  '# Test Person',
  '',
  '**Email:** test.person@example.com',
  '',
  '## Education',
  '',
  `### Example State University ${DASH} Exampleville, CA`,
  '**B.S. Computer Science**',
  'Sep 2025 - Dec 2027',
  '',
  '## Technical Skills',
  '- **Languages:** Python, React, PostgreSQL, Docker',
  '',
  '## Work Experience',
  '',
  `### Acme Robotics ${DASH} San Jose, CA`,
  '**Software Engineering Intern**',
  'Jun 2025 - Sep 2025',
  '- Built a Python data pipeline that cut report time by 40%.',
  '- Wrote React dashboards backed by PostgreSQL for the support team.',
  '',
  '## Projects',
  '',
  '- **Trailmap** (React, PostgreSQL, Docker)',
  '  - Built a React app backed by PostgreSQL and deployed it with Docker.',
  '',
].join('\n');
const PIPELINE = 'Built a Python data pipeline that cut report time by 40%.';
const DASHBOARDS = 'Wrote React dashboards backed by PostgreSQL for the support team.';
const TRAILMAP = 'Built a React app backed by PostgreSQL and deployed it with Docker.';

const kindOf = (b) => b?.source?.kind ?? b?.kind;
const bankPath = (r) => join(r.data, 'bullet-bank.yml');
const readBank = (r) => yaml.load(readFileSync(bankPath(r), 'utf8'));
const byText = (bank, text) => (bank?.bullets ?? []).find((b) => b.text === text);

function withRoot(cv, fn) {
  const r = makeRoot({ config: 'agent: claude\n' });
  r.write('cv.md', cv);
  return Promise.resolve(fn(r)).finally(() => r.cleanup());
}

// M-002-S3-vuak
test('M-002-S3-vuak edge: bank sync twice on an unchanged cv leaves bullet-bank.yml byte-identical', () => withRoot(PACK_CV, (r) => {
  const first = runScript('bank', ['sync'], r, { today: TODAY });
  assert.equal(first.code, 0, first.stderr);
  assert.ok(existsSync(bankPath(r)), 'sync writes data/bullet-bank.yml');
  const before = readFileSync(bankPath(r));
  assert.equal((readBank(r)?.bullets ?? []).length, 2, 'one bank bullet per cv bullet');
  const second = runScript('bank', ['sync'], r, { today: '2026-12-01' });
  assert.equal(second.code, 0, second.stderr);
  assert.ok(readFileSync(bankPath(r)).equals(before), 'second sync leaves the file byte-identical');
}));

// M-002-S4-vuak
test('M-002-S4-vuak normal: bank add stores a user bullet dated today, bank suggest stores pending ai-suggested bullets and bank approve makes one active ai-approved', () => withRoot(PERSONAL_CV, async (r) => {
  assert.equal(runScript('bank', ['sync'], r, { today: TODAY }).code, 0);
  assert.ok(existsSync(bankPath(r)), 'sync writes data/bullet-bank.yml');
  const acme = byText(readBank(r), PIPELINE);
  assert.ok(acme, 'synced bank holds the Acme bullet');

  const userText = 'Mentored two new interns on code review.';
  const add = runScript('bank', ['add', '--entry', acme.entry, '--section', acme.section, '--text', userText, '--no-suggest'], r, { today: '2026-11-28' });
  assert.equal(add.code, 0, add.stderr);
  const user = byText(readBank(r), userText);
  assert.equal(kindOf(user), 'user');
  assert.equal(user?.status, 'active');
  assert.ok(JSON.stringify(user).includes('2026-11-28'), `user bullet dated today: ${JSON.stringify(user)}`);

  const s1 = 'Documented the pipeline setup for new interns.';
  const s2 = 'Reviewed pull requests for the dashboard team.';
  const calls = [];
  const printed = [];
  const say = (l) => printed.push(String(l));
  const headless = async (opts) => {
    calls.push(opts);
    return { text: JSON.stringify({ suggestions: [{ entry: acme.entry, text: s1, basis: 'cv line 19' }, { entry: acme.entry, text: s2, basis: 'cv line 20' }] }), model: 'sonnet', usage: null };
  };
  const code = await main(['suggest', '--root', r.root, '--data-dir', r.data, '--today', '2026-11-29'], { headless, out: say, say });
  assert.equal(code, 0, printed.join('\n'));
  assert.equal(calls.length, 1, 'one model call');
  assert.equal(calls[0].step, 'bank-suggest');
  assert.equal(calls[0].feature, 'B1');
  const afterSuggest = readBank(r);
  for (const t of [s1, s2]) {
    const b = byText(afterSuggest, t);
    assert.equal(b?.status, 'pending', `${t} is pending`);
    assert.equal(kindOf(b), 'ai-suggested');
  }
  assert.equal(byText(afterSuggest, userText)?.status, 'active', 'the user bullet is kept');

  const id = byText(afterSuggest, s1).id;
  const ok = runScript('bank', ['approve', id], r, { today: TODAY });
  assert.equal(ok.code, 0, ok.stderr);
  const approved = byText(readBank(r), s1);
  assert.equal(approved?.status, 'active');
  assert.equal(kindOf(approved), 'ai-approved');
  assert.ok(JSON.stringify(approved).includes(TODAY), `approved bullet dated today: ${JSON.stringify(approved)}`);
  assert.equal(byText(readBank(r), s2)?.status, 'pending', 'the other suggestion stays pending');
}));

// M-002-S5-vuak
test('M-002-S5-vuak error: bank approve with an unknown id exits 2 naming the id and leaves the bank file unchanged', () => withRoot(PERSONAL_CV, (r) => {
  assert.equal(runScript('bank', ['sync'], r, { today: TODAY }).code, 0);
  assert.ok(existsSync(bankPath(r)), 'bank exists before approve');
  const before = readFileSync(bankPath(r));
  const res = runScript('bank', ['approve', 'b0000000000'], r, { today: TODAY });
  assert.equal(res.code, 2, res.stdout + res.stderr);
  assert.ok((res.stdout + res.stderr).includes('b0000000000'), `output names the id: ${res.stdout}${res.stderr}`);
  assert.ok(readFileSync(bankPath(r)).equals(before), 'bank file unchanged');
}));

// M-002-S9-vuak
test('M-002-S9-vuak normal: bank questions lists the bullets with no number on the first run only', () => withRoot(PERSONAL_CV, (r) => {
  const first = runScript('bank', ['questions'], r, { today: TODAY });
  assert.equal(first.code, 0, first.stderr);
  assert.ok(first.stdout.includes(DASHBOARDS), `first run lists the dashboards bullet:\n${first.stdout}`);
  assert.ok(first.stdout.includes(TRAILMAP), 'first run lists the project bullet');
  assert.ok(!first.stdout.includes(PIPELINE), 'a bullet with a number is not listed');
  const second = runScript('bank', ['questions'], r, { today: '2026-12-01' });
  assert.equal(second.code, 0, second.stderr);
  assert.ok(!second.stdout.includes(DASHBOARDS), `second run does not list it again:\n${second.stdout}`);
  assert.ok(!second.stdout.includes(TRAILMAP), 'second run does not list the project bullet again');
}));

// P1X: the AI suggests right after the student adds a bullet; rewording goes in, a new fact waits for an OK.
test('P1X-B2 add runs one suggest call focused on that entry with its bullets; a reword is an ai-reword alternate, a new fact pending', () => withRoot(PERSONAL_CV, async (r) => {
  const calls = [];
  const printed = [];
  const say = (l) => printed.push(String(l));
  const acmeEntry = `Acme Robotics ${DASH} San Jose, CA`;
  const reword = 'Cut report time by 40% with a Python data pipeline.';
  const newFact = 'Built a Python data pipeline used by 30 analysts.';
  const headless = async (opts) => {
    calls.push(opts);
    return { text: JSON.stringify({ suggestions: [{ entry: acmeEntry, text: reword, basis: PIPELINE }, { entry: acmeEntry, text: newFact, basis: PIPELINE }] }), model: 'sonnet', usage: null };
  };
  const code = await main(['add', '--entry', acmeEntry, '--text', 'Paired with the QA team on release checks.', '--root', r.root, '--data-dir', r.data, '--today', TODAY], { headless, say });
  assert.equal(code, 0, printed.join('\n'));
  assert.equal(calls.length, 1, 'one suggest call right after the add');
  assert.match(calls[0].prompt, /just added a bullet under "Acme Robotics/);
  assert.match(calls[0].prompt, /<<<BULLETS[\s\S]*Paired with the QA team on release checks\.[\s\S]*BULLETS>>>/, 'the prompt carries the bullet just added');
  assert.equal(byText(readBank(r), reword)?.status, 'active');
  assert.equal(byText(readBank(r), reword)?.source?.kind, 'ai-reword');
  assert.equal(byText(readBank(r), reword)?.source?.alternateOf, byText(readBank(r), PIPELINE)?.id);
  assert.equal(byText(readBank(r), newFact)?.status, 'pending');
  assert.ok(printed.some((l) => /1 reword\(s\).*alternate wordings.*; 1 suggestion\(s\) that add a fact stored pending/.test(l)), printed.join('\n'));
  const failing = async () => { throw new Error('usage-cap: daily net reached'); };
  const again = await main(['add', '--entry', acmeEntry, '--text', 'Wrote the release notes.', '--root', r.root, '--data-dir', r.data, '--today', TODAY], { headless: failing, say });
  assert.equal(again, 0, 'a failed suggest after an add keeps the add');
  assert.equal(byText(readBank(r), 'Wrote the release notes.')?.status, 'active');
}));

test('P1X-B2 a shortened job name is filed under its one entry; common wording is free, a listed skill is not; an unmatched job is printed unattached', () => withRoot(PERSONAL_CV, async (r) => {
  const printed = [];
  const say = (l) => printed.push(String(l));
  const acmeEntry = `Acme Robotics ${DASH} San Jose, CA`;
  const reword = 'Cut report time by 40% with a clear Python data pipeline.';
  const stray = 'Wrote unit tests for a payments service.';
  const fieldSkill = 'Cut report time by 40% with a Python data pipeline using statistics.';
  const headless = async () => ({ text: JSON.stringify({ suggestions: [{ entry: 'Acme Robotics', text: reword, basis: PIPELINE }, { entry: 'Nowhere Inc', text: stray }, { entry: 'Acme Robotics', text: fieldSkill, basis: PIPELINE }] }), model: 'stub', usage: null });
  const code = await main(['add', '--entry', acmeEntry, '--text', 'Paired with the QA team on release checks.', '--root', r.root, '--data-dir', r.data, '--today', TODAY], { headless, say });
  assert.equal(code, 0, printed.join('\n'));
  const b = byText(readBank(r), reword);
  assert.deepEqual([b?.entry, b?.status, b?.source?.kind], [acmeEntry, 'active', 'ai-reword']);
  const s = byText(readBank(r), stray);
  assert.equal(s?.status, 'pending');
  assert.ok(printed.some((l) => l.includes(s.id) && /unattached/.test(l)), printed.join('\n'));
  assert.equal(byText(readBank(r), fieldSkill)?.status, 'pending', 'a field skill from the skill list is a new tool');
}));

test('P1X-B1 fill: a short page lists targeted questions; coursework the student named is offered for the gap', () => withRoot(PERSONAL_CV, async (r) => {
  const printed = [];
  const say = (l) => printed.push(String(l));
  await main(['add', '--entry', `Acme Robotics ${DASH} San Jose, CA`, '--text', 'Paired with the QA team on release checks.', '--no-suggest', '--root', r.root, '--data-dir', r.data, '--today', TODAY], { say });
  assert.equal(await main(['fill', '--fill', '0.95', '--root', r.root, '--data-dir', r.data, '--today', TODAY], { say }), 0);
  assert.match(printed.at(-1), /full enough/);
  printed.length = 0;
  assert.equal(await main(['coursework', '--text', 'Data Structures, Operating Systems', '--root', r.root, '--data-dir', r.data, '--today', TODAY], { say }), 0);
  assert.deepEqual(readBank(r).coursework.map((c) => c.name), ['Data Structures', 'Operating Systems']);
  printed.length = 0;
  assert.equal(await main(['fill', '--fill', '0.70', '--root', r.root, '--data-dir', r.data, '--today', TODAY], { say }), 0);
  assert.match(printed[0], /page fill 0\.70 is under 0\.90/);
  assert.ok(printed.some((l) => /^\d+\. Trailmap: one bullet/.test(l)), printed.join('\n'));
  assert.match(printed.at(-1), /Relevant Coursework: Data Structures, Operating Systems/);
}));

test('P1X-B1 fill: a near-empty bank gets the guided intake', () => withRoot(PACK_CV, async (r) => {
  const printed = [];
  assert.equal(await main(['fill', '--root', r.root, '--data-dir', r.data, '--today', TODAY], { say: (l) => printed.push(String(l)) }), 0);
  assert.match(printed[0], /nearly empty .* guided intake/);
  assert.match(printed[1], /^1\. Education: which 4-6 courses/);
}));
