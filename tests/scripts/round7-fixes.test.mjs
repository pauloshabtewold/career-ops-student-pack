// Round-7 fixes from the round-6 ratings: a work-mode prefix before a place ("Hybrid - Jersey City, NJ") keeps its metro,
// more standard Workday and iCIMS ids map to answered keys, a job with no read form still gets a checked letter, the
// letter gate's two new company frames and its cross-sentence "their" claim, the availability and load claim words, the
// weekly feedback after an on-request triage, and the Sunday picks line. Every person, company and link is fake.
//
// Run:  node --test tests/scripts/round7-fixes.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mapField } from '../../lib/ats-fields.mjs';
import { check } from '../../lib/fact-gate.mjs';
import { locationMismatch } from '../../lib/jd-rules.mjs';
import { metroOf } from '../../lib/shared/metros.mjs';
import { checkClaims } from '../../lib/shared/locked-facts.mjs';
import { checkRewrites } from '../../lib/shared/resume-tailor.mjs';
import { formNeeds } from '../../scripts/fill-plan.mjs';
import { picksReport } from '../../scripts/filter-report.mjs';
import { FALSE_DROP_MARK, FAIL_AUDIT_MARK, weeklyFeedback } from '../../scripts/weekly-feedback.mjs';
import { dailyTriage } from '../../scripts/daily-triage.mjs';
import { makeRoot } from '../helpers/script-harness.mjs';
import { args, makeRunner, makeTriageRoot, sentUrls, untriaged, verdict } from '../helpers/triage-harness.mjs';

test('r7 a work-mode word and separators before a place keep its metro', () => {
  assert.equal(metroOf('Hybrid - Jersey City, NJ'), metroOf('Jersey City, NJ'));
  assert.equal(metroOf(' - Jersey City, NJ'), metroOf('Jersey City, NJ'));
  assert.equal(metroOf('On-site: Jersey City, NJ'), metroOf('Jersey City, NJ'));
  assert.ok(metroOf('Jersey City, NJ'));
  assert.equal(locationMismatch('Hybrid - Jersey City, NJ', '', ['New York, NY']), null, 'a New York student keeps a Jersey City row');
  assert.equal(locationMismatch('Hybrid - Austin, TX', '', ['New York, NY']), 'location', 'another metro still fails');
});

test('r7 more standard Workday automation ids and iCIMS ids map to keys the plan answers', () => {
  const wd = (automation, label = 'x') => mapField({ label, automation, type: 'text' }, { ats: 'workday' }).key;
  assert.equal(wd('formField-name--legalName--firstName'), 'candidate.first_name');
  assert.equal(wd('formField-legalName--lastName'), 'candidate.last_name');
  assert.equal(wd('formField-phoneNumber--phoneNumber'), 'candidate.phone');
  assert.equal(wd('formField-address--addressLine1'), 'address_line1');
  assert.equal(wd('formField-address--city'), 'city');
  assert.equal(wd('formField-address--countryRegion'), 'state');
  assert.equal(wd('formField-address--postalCode'), 'postal_code');
  assert.equal(wd('sourcePrompt'), 'how_did_you_hear');
  assert.equal(wd('formField-education--school'), 'school');
  assert.equal(wd('formField-education--degree'), 'degree');
  assert.equal(wd('formField-education--fieldOfStudy'), 'major');
  assert.equal(wd('formField-candidateIsPreviousWorker'), null, 'previous-worker is company-specific: left to the rules');
  const ic = (name, id = '') => mapField({ label: 'x', name, id, type: 'text' }, { ats: 'icims' }).key;
  assert.equal(ic('-1_PersonProfileFields.FirstName'), 'candidate.first_name', 'the form-row prefix names nothing');
  assert.equal(ic('', '-1_PersonProfileFields.Email'), 'candidate.email');
  assert.equal(ic('PersonProfileFields.AddressStreet1'), 'address_line1');
  assert.equal(ic('-1_PersonProfileFields.AddressCity'), 'city');
  assert.equal(ic('AddressState'), 'state');
  assert.equal(ic('AddressZip'), 'postal_code');
  assert.equal(mapField({ label: 'x', name: '-1_PersonProfileFields.FirstName', type: 'text' }, { ats: 'greenhouse' }).key, null, 'the prefix is dropped on iCIMS only');
});

test('r7 formNeeds: no read form but job text in hand gives a default letter that is not required', () => {
  const unread = formNeeds([], { jobText: 'Example Robotics builds warehouse robots.' });
  assert.ok(unread.letter, 'a letter is planned');
  assert.equal(unread.coverRequired, false);
  assert.equal(unread.coverField, undefined);
  assert.equal(formNeeds([], {}).letter, null, 'no job text: no letter');
  assert.equal(formNeeds([{ label: 'First name', key: 'candidate.first_name', value: 'A' }], { jobText: 'x' }).letter, null, 'a read form with no cover slot still gets none');
});

const CV = '# Jordan Testwell\n## Experience\n### Example Robotics\n- Built a Python dashboard for payments data used by 5 analysts\n## Skills\nPython, SQL\n';
const POSTING = 'Initech is hiring a Software Engineer Intern. Initech builds payments infrastructure for small banks. Requirements: Python, SQL.';
const SRC = { cv: CV, answers: {}, posting: POSTING, company: 'Initech', role: 'Software Engineer Intern', companyFact: 'builds payments infrastructure for small banks' };

test('r7 letter gate: "<Company>\'s ..." passes with the checked company fact and no work claim', () => {
  assert.deepEqual(check("Initech's payments infrastructure for small banks is work I admire.", SRC), []);
  assert.deepEqual(check("Initech's payments infrastructure for small banks is work I admire.", { ...SRC, companyFact: '' }), ['Initech'], 'no checked fact: still refused');
  assert.deepEqual(check("I admire Initech's work on payments.", SRC), ['Initech'], 'one shared word is not the fact');
  assert.deepEqual(check("I maintained Initech's payments infrastructure for small banks.", SRC), ['Initech'], 'a past-work claim is refused');
  assert.deepEqual(check("I was on Initech's payments infrastructure team for small banks.", SRC), ['Initech']);
});

const POSSESSIVE_LEAKS = [
  "My internship on Initech's payments infrastructure for small banks taught me a lot.",
  "Interning on Initech's payments infrastructure for small banks taught me Python.",
  "Initech's payments infrastructure for small banks was my summer project.",
  "Initech's payments infrastructure for small banks is what my internship team maintained.",
  "Initech's payments infrastructure for small banks used my dashboard.",
  "I admire Initech's payments infrastructure for small banks, which my team used.",
  "I admire Initech's payments infrastructure for small banks from my internship.",
  "I respect Initech's payments infrastructure for small banks that we built.",
  "Initech's payments infrastructure for small banks is impressive.",
];

test('r7 letter gate: the possessive frame passes only in an admiration or interest sentence', () => {
  for (const s of POSSESSIVE_LEAKS) assert.ok(check(s, SRC).includes('Initech'), `must be refused: ${s}`);
  assert.deepEqual(check("I admire Initech's payments infrastructure for small banks.", SRC), []);
  assert.deepEqual(check("I am drawn to Initech's payments infrastructure for small banks.", SRC), []);
  assert.deepEqual(check("I'm interested in Initech's payments infrastructure for small banks.", SRC), []);
});

test('r7 letter gate: "bring <cv skill> to <Company>" passes; a skill the cv lacks does not', () => {
  assert.deepEqual(check('I bring Python experience to Initech.', SRC), []);
  assert.deepEqual(check('I would bring my SQL skills to Initech.', SRC), []);
  assert.ok(check('I bring Kafka experience to Initech.', SRC).includes('Initech'));
  assert.ok(check('I bring Python experience back to Initech.', SRC).includes('Initech'), 'a held-role word is refused');
  assert.ok(check('We bring Python experience to Initech.', SRC).includes('Initech'), 'only I may be the subject');
  assert.ok(check('After interning on the payments team, I bring Python experience to Initech.', SRC).includes('Initech'), 'no clause before the frame');
  assert.ok(check('Having built Python tools, I bring Python experience to Initech.', SRC).includes('Initech'), 'no work wording');
});

test('r7 letter gate: a claim carried across sentences by "their" is refused', () => {
  assert.deepEqual(check('I want to join Initech. I maintained their dashboard.', SRC), ['their dashboard']);
  assert.deepEqual(check('I want to join Initech. They mentored me.', SRC), ['they mentored me']);
  assert.deepEqual(check('I want to join Initech.', SRC), []);
  assert.deepEqual(check('I built a Python dashboard so they could track payments.', SRC), [], 'a "they" with no work claim on the company passes');
});

test('r7 availability, load and operations words pass only when the source bullet has them', () => {
  const src = 'Built a billing service in Python for 3 teams';
  const added = (out) => checkClaims(src, out).filter((p) => p.kind === 'claim-added').map((p) => p.value);
  assert.deepEqual(added(`${src} with zero downtime`), ['zero downtime']);
  assert.deepEqual(added(`${src} with no downtime`), ['zero downtime']);
  assert.deepEqual(added('Built a high-traffic billing service in Python for 3 teams'), ['high-traffic']);
  assert.deepEqual(added('Built a high volume billing service in Python for 3 teams'), ['high-volume']);
  assert.deepEqual(added('Built a large-scale billing service in Python for 3 teams'), ['large-scale']);
  assert.deepEqual(added('Built a real-time billing service in Python for 3 teams'), ['real-time']);
  assert.deepEqual(added(`${src} and tooling for observability`), ['observability']);
  assert.deepEqual(added(`${src} at 99.9% uptime`), ['uptime']);
  const kept = 'Built a real-time dashboard with zero downtime and observability';
  assert.deepEqual(checkClaims(kept, kept), []);
  // The verbatim copy in resume-tailor.mjs refuses the same rewrite.
  const id = 'b1';
  const res = checkRewrites([{ id, text: 'Built a high-traffic billing service in Python for 3 teams' }], new Map([[id, { id, text: src }]]));
  assert.equal(res.passed.has(id), false);
  assert.ok(JSON.stringify(res.failed).includes('high-traffic'));
});

test('r7 weekly feedback runs each step when due, writes its mark, and skips it until 7 days later', async () => {
  const r = makeRoot();
  try {
    const calls = [];
    const step = (name, status = 'ok') => async (o) => (calls.push([name, o.today, o.deps.agentPath]), { status, lines: [`${name} line`] });
    const run = (today, fd = step('drop'), judge = step('judge')) => weeklyFeedback({ root: r.root, dataDir: r.data, packRoot: r.root, config: {}, today, agentPath: '/opt/sample/bin/claude', falseDrop: fd, judge });
    assert.deepEqual((await run('2026-12-09')).lines, [], 'no mark and not a Sunday: nothing is due');
    const sunday = await run('2026-12-13');
    assert.deepEqual(sunday.lines, ['drop line', 'judge line']);
    assert.deepEqual(calls, [['drop', '2026-12-13', '/opt/sample/bin/claude'], ['judge', '2026-12-13', '/opt/sample/bin/claude']]);
    assert.equal(readFileSync(join(r.data, FALSE_DROP_MARK), 'utf8').trim(), '2026-12-13');
    assert.equal(readFileSync(join(r.data, FAIL_AUDIT_MARK), 'utf8').trim(), '2026-12-13');
    assert.deepEqual((await run('2026-12-16')).lines, [], 'three days later nothing is due');
    const failed = await run('2026-12-21', step('drop', 'failed'), async () => {
      throw new Error('agent missing');
    });
    assert.deepEqual(failed.failed.map((f) => f.name), ['false-drop-sample', 'fail-audit']);
    assert.equal(readFileSync(join(r.data, FALSE_DROP_MARK), 'utf8').trim(), '2026-12-13', 'a failed step keeps its old mark');
  } finally {
    r.cleanup();
  }
});

test('r7 an on-request triage runs the weekly feedback for a manual student, never for a scheduled one', async () => {
  for (const [config, expected] of [['automation: manual\n', 1], ['automation: scheduled-discovery-plus-triage\n', 0]]) {
    const r = makeTriageRoot({ config, pending: untriaged(1) });
    try {
      const seen = [];
      const feedback = async (o) => (seen.push(o), { lines: ['fail audit: no judgment FAIL to re-judge this week'], failed: [] });
      const said = [];
      const session = makeRunner(r, { claude: (_a, o) => [...sentUrls(o.input)].map((u) => verdict('PASS', u)).join('\n') });
      await dailyTriage({ ...args(r), runner: session.runner, onRequest: true, env: { CAREER_OPS_SCHEDULED: '', CAREER_OPS_HEADLESS: '' }, feedback, say: (l) => said.push(l) });
      assert.equal(seen.length, expected, config);
      if (expected) {
        assert.equal(seen[0].agentPath, '/opt/sample/bin/claude');
        assert.ok(said.includes('fail audit: no judgment FAIL to re-judge this week'));
      }
    } finally {
      r.cleanup();
    }
  }
});

test('r7 the Sunday picks line counts the week\'s application picks applied and dropped by fit bucket', async () => {
  const r = makeRoot();
  try {
    mkdirSync(join(r.data, 'batches'), { recursive: true });
    const item = (score, n) => ({ company: 'Example Robotics', role: 'Intern', score, link: `https://jobs.example.com/${n}` });
    writeFileSync(join(r.data, 'batches', '2026-12-09-apply-1.json'), JSON.stringify({ id: '2026-12-09-apply-1', kind: 'apply', items: [item(4.3, 1), item(4.1, 2), item(3.6, 3), item(2.5, 4), item(undefined, 5)] }));
    writeFileSync(join(r.data, 'batches', '2026-11-20-apply-1.json'), JSON.stringify({ id: '2026-11-20-apply-1', kind: 'apply', items: [item(4.5, 9)] }));
    writeFileSync(join(r.data, 'batches', '2026-12-10-outreach-1.json'), JSON.stringify({ id: '2026-12-10-outreach-1', kind: 'outreach', items: [item(4.5, 8)] }));
    const row = (action, n) => ['2026-12-10T15:00:00.000Z', '2026-12-10', 's1', action, `https://jobs.example.com/${n}`, 'Example Robotics', '', `batch=2026-12-09-apply-1;item=${n}`].join('\t');
    writeFileSync(join(r.data, 'action-log.tsv'), ['ts\tdate\tsession\taction\ttarget\tcompany\tapproval\tdetail', row('apply.submit', 1), row('apply.dropped', 2), row('apply.dropped', 4), ''].join('\n'));
    const res = await picksReport({ dataDir: r.data, today: '2026-12-13' });
    assert.deepEqual(res.lines, ['picks this week by fit: 4.0+ 2 picked, 1 applied, 1 dropped; 3.5-3.9 1 picked, 0 applied, 0 dropped; under 3.0 1 picked, 0 applied, 1 dropped; no score 1 picked, 0 applied, 0 dropped']);
    assert.deepEqual((await picksReport({ dataDir: r.data, today: '2026-12-30' })).lines, [], 'no picks in the window: no line');
  } finally {
    r.cleanup();
  }
});
