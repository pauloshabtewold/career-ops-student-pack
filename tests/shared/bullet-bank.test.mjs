// SYNTHETIC FIXTURE data only: invented people, schools and employers.
// lib/shared/bullet-bank.mjs: the bullet bank built from cv.md (both cv layouts), sync after cv edits, user bullets,
// suggestions and approve, insertion of bank bullets into the cv, questions, and stable ids.
// Pure module: cv text and bank objects in, bank objects out; no file is read except the pack resume fixture.
//
// Shape rulings used below (the spec leaves them open):
// - a bullet's kind is read from source.kind (falling back to a top-level kind);
// - section is the section title or its kind (work|projects); line numbers are 1-based;
// - addUserBullet may return the bank or {bank}.
//
// Run:  node --test --test-concurrency=1 tests/shared/bullet-bank.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  activeBullets,
  addSuggestions,
  addUserBullet,
  approve,
  bankFromCv,
  bankQuestions,
  insertBankBullets,
  syncBank,
} from '../../lib/shared/bullet-bank.mjs';

const TODAY = '2026-11-30';
const DASH = '\u2014';
const PACK_CV = readFileSync(new URL('../fixtures/resumes/cs.md', import.meta.url), 'utf8');

// Personal layout, mirroring local/v2/tests/fixtures/live/cv.md line for line.
const PERSONAL_CV = [
  '# Test Person',
  '',
  '**Email:** test.person@example.com',
  '**Phone:** 555-0100',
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
const MENTORED = 'Mentored two new interns on code review.';

const expectedId = (section, entry, text) =>
  `b${createHash('sha256').update(`${section}|${entry}|${String(text).replace(/\s+/g, ' ').trim()}`).digest('hex').slice(0, 10)}`;
const kindOf = (b) => b?.source?.kind ?? b?.kind;
const bankOf = (r) => (Array.isArray(r?.bullets) ? r : r?.bank);
const bullets = (bank) => bank?.bullets ?? [];
const byText = (bank, text) => bullets(bank).find((b) => b.text === text);

function assertCvBullet(b, { text, line, sections, entry }) {
  assert.ok(b, `bullet "${text}" is in the bank`);
  assert.equal(b.text, text);
  assert.deepEqual(b.source, { kind: 'cv', line });
  assert.equal(b.status, 'active');
  assert.ok(sections.includes(b.section), `section ${JSON.stringify(b.section)} is one of ${JSON.stringify(sections)}`);
  if (entry instanceof RegExp) assert.match(b.entry, entry);
  else assert.equal(b.entry, entry);
  assert.equal(b.id, expectedId(b.section, b.entry, b.text));
}

// M-002-S1-vuak
test('M-002-S1-vuak normal: bankFromCv on the personal layout returns both work bullets and the indented project bullet with id, section, entry and source kind cv and line', () => {
  const bank = bankFromCv(PERSONAL_CV);
  assert.equal(bank?.version, 1);
  assert.match(String(bank?.cv_sha256), /^[0-9a-f]{64}$/);
  assert.deepEqual(bullets(bank).map((b) => b.text), [PIPELINE, DASHBOARDS, TRAILMAP]);
  const work = ['Work Experience', 'work'];
  assertCvBullet(byText(bank, PIPELINE), { text: PIPELINE, line: 20, sections: work, entry: /^Acme Robotics/ });
  assertCvBullet(byText(bank, DASHBOARDS), { text: DASHBOARDS, line: 21, sections: work, entry: /^Acme Robotics/ });
  assertCvBullet(byText(bank, TRAILMAP), { text: TRAILMAP, line: 26, sections: ['Projects', 'projects'], entry: 'Trailmap' });
});

// M-002-S1-vuak
test('M-002-S1-vuak normal: bankFromCv on the pack resume fixture returns the entry-less experience and project bullets with source kind cv and line', () => {
  const bank = bankFromCv(PACK_CV);
  const exp = 'Example Robotics Co, software intern: wrote unit tests for a telemetry service.';
  const proj = 'Built a course scheduler web app with a REST API.';
  assert.deepEqual(bullets(bank).map((b) => b.text), [exp, proj]);
  assertCvBullet(byText(bank, exp), { text: exp, line: 14, sections: ['Experience', 'work'], entry: '' });
  assertCvBullet(byText(bank, proj), { text: proj, line: 18, sections: ['Projects', 'projects'], entry: '' });
});

// M-002-S1-vuak
test('M-002-S1-vuak stable ids: the same bullet keeps its id when lines move, and ids are unique', () => {
  const a = bankFromCv(PERSONAL_CV);
  const b = bankFromCv(`\n\n${PERSONAL_CV}`);
  const ids = bullets(a).map((x) => x.id);
  assert.equal(ids.length, 3);
  assert.equal(new Set(ids).size, 3, 'ids are unique');
  assert.deepEqual(bullets(b).map((x) => x.id), ids, 'ids do not depend on line numbers');
  assert.deepEqual(bullets(b).map((x) => x.source?.line), [22, 23, 28], 'lines follow the cv');
});

// M-002-S2-vuak
test('M-002-S2-vuak normal: syncBank after one cv bullet is added and one removed adds the new bullet active, marks the removed one removed-from-cv and keeps the user bullet active', () => {
  const base = bankFromCv(PERSONAL_CV);
  const acme = byText(base, PIPELINE);
  assert.ok(acme, 'base bank has the pipeline bullet');
  const withUser = bankOf(addUserBullet(base, { section: acme.section, entry: acme.entry, text: MENTORED, today: TODAY }));
  const added = 'Added CSV export to the support dashboard for 12 agents.';
  const edited = PERSONAL_CV.replace(`- ${DASHBOARDS}\n`, `- ${added}\n`);
  assert.notEqual(edited, PERSONAL_CV);
  const removedId = byText(base, DASHBOARDS).id;
  const addedId = expectedId(acme.section, acme.entry, added);

  const r = syncBank(withUser, edited);
  assert.equal(r?.added?.length, 1, JSON.stringify(r?.added));
  assert.equal(r?.removed?.length, 1, JSON.stringify(r?.removed));
  assert.ok(JSON.stringify(r.added).includes(addedId), 'added names the new bullet');
  assert.ok(JSON.stringify(r.removed).includes(removedId), 'removed names the dropped bullet');

  const nb = byText(r.bank, added);
  assert.equal(nb?.id, addedId);
  assert.equal(nb?.status, 'active');
  assert.equal(kindOf(nb), 'cv');
  const gone = bullets(r.bank).find((b) => b.id === removedId);
  assert.equal(gone?.status, 'removed-from-cv', 'the removed cv bullet stays in the bank, marked');
  const user = byText(r.bank, MENTORED);
  assert.equal(kindOf(user), 'user');
  assert.equal(user?.status, 'active', 'user bullets survive a sync');
  assert.equal(byText(r.bank, PIPELINE)?.status, 'active');
  assert.notEqual(r.bank.cv_sha256, base.cv_sha256, 'cv_sha256 follows the edited cv');
});

// M-002-S2-vuak
test('M-002-S2-vuak syncBank on an unchanged cv adds and removes nothing', () => {
  const base = bankFromCv(PERSONAL_CV);
  const r = syncBank(base, PERSONAL_CV);
  assert.deepEqual(r?.added, []);
  assert.deepEqual(r?.removed, []);
  assert.deepEqual(r?.bank, base);
});

// M-002-S4-vuak
test('M-002-S4-vuak normal: addSuggestions stores pending ai-suggested bullets and approve turns one into active ai-approved dated that day', () => {
  const base = bankFromCv(PERSONAL_CV);
  const entry = byText(base, PIPELINE)?.entry;
  const s1 = 'Documented the pipeline setup for new interns.';
  const s2 = 'Reviewed pull requests for the dashboard team.';
  const pending = bankOf(addSuggestions(base, [{ entry, text: s1, basis: 'cv line 20' }, { entry, text: s2, basis: 'cv line 21' }], { today: '2026-11-29' }));
  for (const t of [s1, s2]) {
    const b = byText(pending, t);
    assert.equal(b?.status, 'pending', `${t} is pending`);
    assert.equal(kindOf(b), 'ai-suggested');
  }
  const id = byText(pending, s1).id;
  const r = approve(pending, id, { today: TODAY });
  const ok = byText(r?.bank, s1);
  assert.equal(ok?.status, 'active');
  assert.equal(kindOf(ok), 'ai-approved');
  assert.ok(JSON.stringify(ok).includes(TODAY), `approved bullet carries ${TODAY}: ${JSON.stringify(ok)}`);
  assert.equal(byText(r.bank, s2)?.status, 'pending', 'the other suggestion stays pending');
});

// M-002-S5-vuak
test('M-002-S5-vuak error: approve with an id the bank lacks throws naming that id', () => {
  const base = bankFromCv(PERSONAL_CV);
  assert.equal(bullets(base).length, 3, 'bank was built');
  assert.throws(() => approve(base, 'b0000000000', { today: TODAY }), (err) => err instanceof Error && err.message.includes('b0000000000'));
});

// M-002-S4-vuak
test('M-002-S4-vuak insertBankBullets appends an active user bullet under its entry and leaves pending suggestions out', () => {
  const base = bankFromCv(PERSONAL_CV);
  const acme = byText(base, PIPELINE);
  assert.ok(acme, 'base bank has the pipeline bullet');
  const withUser = bankOf(addUserBullet(base, { section: acme.section, entry: acme.entry, text: MENTORED, today: TODAY }));
  const pendingText = 'Led the migration of every dashboard to a new framework.';
  const bank = bankOf(addSuggestions(withUser, [{ entry: acme.entry, text: pendingText, basis: 'guess' }], { today: TODAY }));
  const out = insertBankBullets(PERSONAL_CV, bank);
  const lines = String(out).split('\n');
  const at = (pred) => lines.findIndex(pred);
  const user = at((l) => l.trim() === `- ${MENTORED}`);
  assert.ok(user > at((l) => l === `- ${DASHBOARDS}`), `user bullet follows the Acme bullets:\n${out}`);
  assert.ok(user < at((l) => l === '## Projects'), 'user bullet stays inside the Acme entry');
  assert.ok(!String(out).includes(pendingText), 'pending suggestions are not inserted');
  for (const l of PERSONAL_CV.split('\n').filter(Boolean)) assert.ok(lines.includes(l), `cv line kept: ${l}`);
});

// M-002-S9-vuak
test('M-002-S9-vuak normal: bankQuestions lists the bullets with no number and the entry with one bullet, and returns their ids as asked', () => {
  const bank = bankFromCv(PERSONAL_CV);
  const q = bankQuestions(bank, PERSONAL_CV, { today: TODAY });
  const text = JSON.stringify(q?.questions ?? null);
  assert.ok(text.includes(DASHBOARDS), `asks about the dashboards bullet: ${text}`);
  assert.ok(text.includes(TRAILMAP), 'asks about the project bullet');
  assert.ok(!text.includes(PIPELINE), 'a bullet with a number is not asked about');
  assert.ok(text.includes('Trailmap'), 'the one-bullet entry is named');
  const ids = [byText(bank, DASHBOARDS)?.id, byText(bank, TRAILMAP)?.id].sort();
  assert.deepEqual([...(q?.asked ?? [])].sort(), ids);
});

// M-002-S9-vuak
test('M-002-S9-vuak bankQuestions asks for coursework when Education has none and for projects when the cv has no Projects section', () => {
  const noProjects = PACK_CV.replace(/## Projects\n\n- Built a course scheduler web app with a REST API\.\n\n/, '');
  assert.notEqual(noProjects, PACK_CV);
  const q = bankQuestions(bankFromCv(noProjects), noProjects, { today: TODAY });
  const text = JSON.stringify(q?.questions ?? null);
  assert.match(text, /coursework/i);
  assert.match(text, /project/i);
});

// M-002 (likelihood evidence recency): a bullet of a current entry carries current: true into the bank; a bank written
// before the field existed still loads and syncs, its bullets reading as not current.
test('M-002 current flag: bullets of a current entry are marked current, older banks without the field still load', () => {
  const cv = ['# Sam Sample', '', '## Experience', '', '### Fabrikam Labs', 'Data Intern | Jun 2026 - Present', '- Built a dashboard used by 12 analysts', '', '### Contoso', 'Tutor | 2024 - 2025', '- Tutored 30 students in algebra', ''].join('\n');
  const bank = bankFromCv(cv);
  const byText = (b, t) => b.bullets.find((x) => x.text.startsWith(t));
  assert.equal(byText(bank, 'Built').current, true);
  assert.equal('current' in byText(bank, 'Tutored'), false, 'a past entry carries no current field');
  const old = { ...bank, cv_sha256: 'stale', bullets: bank.bullets.map((b) => Object.fromEntries(Object.entries(b).filter(([k]) => k !== 'current'))) };
  assert.equal(activeBullets(old).length, 2, 'a bank without the field loads');
  const synced = syncBank(old, cv).bank;
  assert.equal(byText(synced, 'Built').current, true, 'sync adds the flag');
  const later = syncBank(synced, cv.replace('Jun 2026 - Present', 'Jun 2026 - Aug 2026')).bank;
  assert.equal('current' in byText(later, 'Built'), false, 'sync drops the flag when the entry ends');
});
