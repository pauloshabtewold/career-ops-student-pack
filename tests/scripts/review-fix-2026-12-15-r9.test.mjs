// Follow-up to the ninth review (2026-12-15), pack side. Each test pins one behaviour the review asked for: frames that
// never hold a field (captcha, analytics, chat, hidden, outside the form) no longer refuse record and show as a warning
// line; a saved answer reaches another wording only when it is the same question (no skill, school, company, place or
// yes/no-kind crossing) and the summary names the wording it came from; RunAtLoad does no second daily run; a ghosted
// close holds nothing; the hourly triage and the false-drop sample get the recorded agent path; a why-us question with
// no tie gets a draft; the hourly skip line reaches the digest once a day; a same-line greeting backs no praise; the
// software-cs preset carries at least 30 big early-career employers. Fake companies only; temp roots, no model, no
// network.
//
// Run:  node --test --test-concurrency=1 tests/scripts/review-fix-2026-12-15-r9.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeBatches } from '../../lib/batch-file.mjs';
import { findSavedByCanonical, groupKeyOf, mergeLeftovers, savedKeyFits } from '../../lib/shared/form-answers.mjs';
import { formReadFromPage } from '../../lib/shared/page-read-form.mjs';
import { parseTracker, trackerIndex } from '../../lib/shared/job-filters.mjs';
import { verifierFlags } from '../../lib/shared/outreach-text.mjs';
import { loadPreset } from '../../lib/presets.mjs';
import { recordRun } from '../../lib/run-ledger.mjs';
import { main as gateMain, summaryLines } from '../../scripts/apply-gate.mjs';
import { formNeeds, resolveFields } from '../../scripts/fill-plan.mjs';
import { contactFacts } from '../../scripts/outreach-drafts.mjs';
import { buildFreshPlist, buildFreshTaskScript } from '../../scripts/schedule.mjs';
import { SKIP_LINE_MARKER, freshRun, hourlyTriage, scheduledRun } from '../../scripts/scheduled.mjs';
import { TRIAGE_STOPPED_LINE } from '../../scripts/daily-triage.mjs';
import { PACK_ROOT, makeRoot } from '../helpers/script-harness.mjs';

const TODAY = '2026-12-15';
const POSTING = 'https://jobs.lever.co/examplerobotics/abc';

// ---- 3. frames that hold no field

function gateRoot(t) {
  const r = makeRoot();
  t.after(r.cleanup);
  const [id] = writeBatches(r.data, { date: TODAY, kind: 'apply', items: [{ company: 'Example Robotics', role: 'Data Intern', score: 4.1, link: POSTING }] });
  mkdirSync(join(r.data, 'fill-plans', id), { recursive: true });
  writeFileSync(join(r.data, 'fill-plans', id, '1.json'), JSON.stringify({ batchId: id, item: 1, url: POSTING, link: POSTING, tab: { url: `${POSTING}/apply` }, company: 'Example Robotics', role: 'Data Intern', fields: [{ selector: '#name', label: 'Full name', type: 'text', value: 'Jordan Testwell' }] }));
  const readFile = join(r.root, 'read.json');
  const record = async (extra) => {
    writeFileSync(readFile, JSON.stringify({ url: `${POSTING}/apply`, form: '#application_form', submit: '#submit_app', submitText: 'Submit application', fields: [{ selector: '#name', label: 'Full name', type: 'text', value: 'Jordan Testwell' }], ...extra }));
    const lines = [];
    const code = await gateMain(['record', '--batch-id', id, '--item', '1', '--read', readFile, '--root', r.root, '--data-dir', r.data], { say: (l) => lines.push(String(l)), env: {} });
    return { code, text: lines.join('\n') };
  };
  return { record };
}

test('r9-3 record passes a read whose only cross-site frames are skipped widgets and prints them as a warning line', async (t) => {
  const { record } = gateRoot(t);
  const res = await record({ skippedFrames: [{ host: 'www.google.com', frame: [0], why: 'widget' }, { host: 'widget.intercom.io', frame: [1], why: 'widget' }, { host: 'ads.example.net', frame: [2], why: 'hidden' }] });
  assert.equal(res.code, 0, res.text);
  assert.match(res.text, /apply-gate: warning: 3 frame\(s\) from another site were not read and hold no planned field: www\.google\.com \(widget\), widget\.intercom\.io \(widget\), ads\.example\.net \(hidden\)/);
  assert.match(res.text, /Submit\?/);
});

test('r9-3 a visible frame inside the form from another site still refuses record', async (t) => {
  const { record } = gateRoot(t);
  const res = await record({ unreadFrames: [{ host: 'forms.example.net', frame: [0] }] });
  assert.equal(res.code, 3, res.text);
  assert.match(res.text, /1 frame\(s\) from another site it could not read \(forms\.example\.net\)/);
});

test('r9-3 formReadFromPage keeps skippedFrames with their reason', () => {
  const { read } = formReadFromPage({ url: POSTING, fields: [{ selector: '#a', label: 'A' }], skippedFrames: [{ host: 'js.hcaptcha.com', frame: [2], why: 'widget' }] });
  assert.deepEqual(read.skippedFrames, [{ host: 'js.hcaptcha.com', frame: [2], why: 'widget' }]);
});

// ---- 4. canonical reuse

test('r9-4 years of experience never crosses skills, and school matches only a name-asking wording', () => {
  const saved = [{ question: 'how many years of java experience do you have', value: '0' }, { question: 'how many years of professional experience do you have', value: '1' }];
  assert.equal(findSavedByCanonical(saved, 'How many years of Python experience do you have?'), null);
  assert.equal(findSavedByCanonical(saved, 'How many years of experience do you have with Python?'), null);
  assert.deepEqual(findSavedByCanonical(saved, 'Years of relevant experience'), saved[1], 'a generic wording still reaches the generic saved answer, never the Java one');
  assert.equal(findSavedByCanonical([{ question: 'what university do you attend', value: 'Example State University' }], 'Did you attend a university in the United States?'), null);
  assert.deepEqual(findSavedByCanonical([{ question: 'what university do you attend', value: 'Example State University' }], 'School name'), { question: 'what university do you attend', value: 'Example State University' });
});

test('r9-4 a yes/no question never takes the answer of an open one of the same key, and a yes/no field takes only yes or no', () => {
  assert.equal(findSavedByCanonical([{ question: 'are you willing to travel', value: 'Yes' }], 'What percentage of travel are you comfortable with?'), null);
  assert.equal(findSavedByCanonical([{ question: 'what percentage of travel are you comfortable with', value: 'Up to 25%' }], 'Are you willing to travel?'), null);
  assert.equal(findSavedByCanonical([{ question: 'what is your earliest start date', value: 'May 2027' }], 'Earliest start date', { type: 'radio', options: ['Yes', 'No'] }), null);
  assert.deepEqual(findSavedByCanonical([{ question: 'are you willing to travel', value: 'Yes' }], 'Would you be willing to travel?', { type: 'radio', options: ['Yes', 'No'] }), { question: 'are you willing to travel', value: 'Yes' });
});

test('r9-4 company- and place-specific facts are never reused for another company, country, place or clearance kind', () => {
  assert.equal(findSavedByCanonical([{ question: 'have you ever worked for initech', value: 'Yes' }], 'Have you ever worked for Globex?'), null);
  assert.equal(findSavedByCanonical([{ question: 'do you have relatives employed at initech', value: 'No' }], 'Do you have relatives employed at Globex?'), null);
  const us = [{ question: 'are you legally authorized to work in the united states', value: 'Yes' }];
  assert.deepEqual(findSavedByCanonical(us, 'Are you authorized to work in the US?'), us[0]);
  assert.equal(findSavedByCanonical(us, 'Are you authorized to work in the UK?'), null);
  assert.equal(findSavedByCanonical([{ question: 'are you able to commute to nyc', value: 'Yes' }], 'Are you able to commute to Seattle?'), null);
  assert.equal(findSavedByCanonical([{ question: 'are you willing to relocate to austin', value: 'Yes' }], 'Are you willing to relocate to Denver?'), null);
  assert.equal(findSavedByCanonical([{ question: 'are you eligible to obtain a security clearance', value: 'Yes' }], 'Do you hold an active security clearance?'), null);
  assert.equal(savedKeyFits('work_auth', 'Are you authorized to work in the UK?', 'are you legally authorized to work in the united states'), false);
  assert.equal(savedKeyFits('previously_employed', 'Have you ever worked for Globex?', 'have you ever worked for initech'), false);
  // Leftovers: a company-specific question is never merged across items, and a place question only with the same place.
  assert.equal(groupKeyOf({ label: 'Have you previously worked for this company?', offer: 'saved' }), null);
  assert.notEqual(groupKeyOf({ label: 'Are you authorized to work in the US?', offer: 'saved' }), groupKeyOf({ label: 'Are you authorized to work in the UK?', offer: 'saved' }));
  const row = (label) => ({ label, kind: 'text', offer: 'saved' });
  const merged = mergeLeftovers([{ item: 1, rows: [row('Are you authorized to work in the US?')] }, { item: 2, rows: [row('Are you authorized to work in the UK?')] }, { item: 3, rows: [row('Are you legally authorized to work in the United States?')] }]);
  assert.deepEqual(merged.groups.map((g) => [g.key, g.items]), [['work_auth', [1, 3]], ['work_auth', [2]]]);
});

test('r9-4 a reused answer carries the saved wording and the summary names it', () => {
  const ctx = { answers: { questions: { 'are you legally authorized to work in the united states': 'Yes' } }, candidate: {}, comp: {} };
  const res = resolveFields({ url: `${POSTING}/apply`, fields: [{ label: 'Do you have the right to work in the United States?', name: 'auth', type: 'text' }] }, ctx);
  const f = res.fields.find((x) => x.name === 'auth');
  assert.deepEqual([f.value, f.source, f.reusedFrom], ['Yes', 'saved:work_auth', 'are you legally authorized to work in the united states']);
  const lines = summaryLines({ plan: { company: 'Example Robotics', role: 'Data Intern', fields: [{ ...f, selector: '#auth' }] }, read: { fields: [] } });
  assert.ok(lines.includes('- answers from rules or your saved files: Do you have the right to work in the United States? (reused from: are you legally authorized to work in the united states)'), lines.join('\n'));
  assert.ok(lines.some((l) => l.startsWith('- unusual: ') && l.includes('answers reused from a saved question worded differently: Do you have the right to work in the United States?')), lines.join('\n'));
});

// ---- 5. RunAtLoad does no second daily run

test('r9-5 a daily run that already finished ok today returns at once; a failed one runs again', async (t) => {
  const r = makeRoot({ config: 'automation: scheduled-discovery\n' });
  t.after(r.cleanup);
  const started = [];
  const runner = (cmd, args) => (started.push(args[0]), '');
  const run = async () => {
    const lines = [];
    await scheduledRun({ root: r.root, packRoot: PACK_ROOT, passThrough: [], agent: 'claude', agentPath: '/opt/sample/bin/claude', today: TODAY, runner, out: (l) => lines.push(String(l)) });
    return lines.join('\n');
  };
  await recordRun(r.data, { start: `${TODAY}T15:00:00.000Z`, end: `${TODAY}T15:10:00.000Z`, kind: 'daily', status: 'failed' });
  await run();
  assert.ok(started.some((p) => p.endsWith('daily.mjs')), 'a failed run today does not count');
  started.length = 0;
  await recordRun(r.data, { start: `${TODAY}T16:00:00.000Z`, end: `${TODAY}T16:10:00.000Z`, kind: 'daily', status: 'ok' });
  const text = await run();
  assert.deepEqual(started, [], 'no child starts');
  assert.match(text, /scheduled: the daily run already finished today/);
});

test('r9-5 a daily run whose triage failed runs once more that day; the retry makes the day done', async (t) => {
  const r = makeRoot({ config: 'automation: scheduled-discovery-plus-triage\n' });
  t.after(r.cleanup);
  // scheduledRun stamps its run rows with the real clock; pin it to TODAY (the test passed only on that date before).
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(`${TODAY}T18:00:00Z`) });
  const started = [];
  const runner = (cmd, args) => {
    started.push(args[0]);
    return args[0].endsWith('daily-triage.mjs') ? `${TRIAGE_STOPPED_LINE} (test)` : '';
  };
  const run = async () => {
    const lines = [];
    await scheduledRun({ root: r.root, packRoot: PACK_ROOT, passThrough: [], agent: 'claude', agentPath: '/opt/sample/bin/claude', today: TODAY, runner, out: (l) => lines.push(String(l)), falseDrop: async () => ({ lines: [], status: 'ok' }) });
    return lines.join('\n');
  };
  // An older four-column ledger with an ok run that had a failed step recorded nowhere gets the detail column first.
  writeFileSync(join(r.data, 'student-runs.tsv'), `start\tend\tkind\tstatus\n${TODAY}T01:00:00.000Z\t${TODAY}T01:10:00.000Z\tdaily\tfailed\n`);
  await recordRun(r.data, { start: `${TODAY}T15:00:00.000Z`, end: `${TODAY}T15:10:00.000Z`, kind: 'daily', status: 'ok', detail: 'failed=daily-triage' });
  assert.match(readFileSync(join(r.data, 'student-runs.tsv'), 'utf8').split('\n')[0], /^start\tend\tkind\tstatus\tdetail$/);
  await run();
  assert.ok(started.some((p) => p.endsWith('daily.mjs')), 'an ok run with a failed step does not make the day done');
  started.length = 0;
  const text = await run();
  assert.deepEqual(started, [], 'the second ok run of the day was the one retry');
  assert.match(text, /scheduled: the daily run already finished today/);
});

test('r9-5 the scheduled run records its failed step in the ledger detail; a clean run records none', async (t) => {
  const r = makeRoot({ config: 'automation: scheduled-discovery-plus-triage\n' });
  t.after(r.cleanup);
  let fail = true;
  const runner = (cmd, args) => (args[0].endsWith('daily-triage.mjs') && fail ? `${TRIAGE_STOPPED_LINE} (test)` : '');
  const go = () => scheduledRun({ root: r.root, packRoot: PACK_ROOT, passThrough: [], agent: 'claude', agentPath: '/opt/sample/bin/claude', today: TODAY, runner, out: () => {}, falseDrop: async () => ({ lines: [], status: 'ok' }) });
  await go();
  const rows = () => readFileSync(join(r.data, 'student-runs.tsv'), 'utf8').replace(/\n$/, '').split('\n').slice(1).map((l) => l.split('\t'));
  assert.deepEqual(rows().map((c) => [c[2], c[3], c[4]]), [['daily', 'ok', 'failed=daily-triage']]);
  fail = false;
  await go();
  assert.deepEqual(rows().at(-1).slice(2), ['daily', 'ok', '']);
});

// ---- 6. ghosted closes hold nothing

test('r9-6 a Rejected row with a ghosted: note starts no company hold; a real rejection still does', () => {
  const tracker = [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|------|---------|------|-------|--------|-----|--------|-------|',
    '| 1 | 2026-11-01 | Ghostco Example | Data Intern | 4.0/5 | Rejected | x | - | ghosted: no reply 45 days (Applied, limit 45) |',
    '| 2 | 2026-11-01 | Laterco Example | Data Intern | 4.0/5 | Rejected | x | - | referral asked; ghosted: no reply 45 days (Applied, limit 45) |',
    '| 3 | 2026-11-01 | Noco Example | Data Intern | 4.0/5 | Rejected | x | - | rejection email |',
  ].join('\n');
  const idx = trackerIndex(parseTracker(tracker), { today: TODAY });
  assert.equal(idx.rejected.has('ghostco example'), false);
  assert.equal(idx.rejected.has('laterco example'), false);
  assert.equal(idx.rejected.has('noco example'), true);
});

// ---- 7. the recorded agent path reaches the hourly triage, the false-drop sample and the fresh plist

test('r9-7 the fresh plist and the Windows hourly task carry the recorded agent path', () => {
  const xml = buildFreshPlist({ nodePath: '/opt/example/node', root: '/Users/sample/career-ops', agent: 'claude', agentPath: '/opt/sample/bin/claude' });
  assert.match(xml, /<string>--agent<\/string>\s*<string>claude<\/string>\s*<string>--agent-path<\/string>\s*<string>\/opt\/sample\/bin\/claude<\/string>/);
  assert.doesNotMatch(buildFreshPlist({ nodePath: '/opt/example/node', root: '/Users/sample/career-ops' }), /--agent/);
  assert.match(buildFreshTaskScript({ nodePath: 'C:\\node\\node.exe', root: 'C:\\co', agent: 'claude', agentPath: 'C:\\tools\\claude.exe' }), /--agent claude --agent-path "C:\\tools\\claude\.exe"/);
});

test('r9-7 the hourly triage child gets the agent flags freshRun was started with', async (t) => {
  const r = makeRoot({ config: 'automation: scheduled-discovery-plus-triage\n' });
  t.after(r.cleanup);
  const calls = [];
  const runner = (cmd, args) => {
    calls.push(args);
    return args[0].endsWith('fresh-scan.mjs') ? 'fresh-scan: 3 new row(s)\n' : '';
  };
  await freshRun({ root: r.root, packRoot: PACK_ROOT, passThrough: [], agent: 'claude', agentPath: '/opt/sample/bin/claude', dataDir: r.data, runner, out: () => {}, sweep: () => null });
  const triage = calls.find((a) => a[0].endsWith('daily-triage.mjs'));
  assert.ok(triage, JSON.stringify(calls));
  assert.deepEqual(triage.slice(triage.indexOf('--agent'), triage.indexOf('--agent') + 4), ['--agent', 'claude', '--agent-path', '/opt/sample/bin/claude']);
});

test('r9-7 the Sunday false-drop sample gets the recorded agent path', async (t) => {
  const r = makeRoot({ config: 'automation: scheduled-discovery-plus-triage\n' });
  t.after(r.cleanup);
  const seen = [];
  const falseDrop = async (opts) => (seen.push(opts.deps), { status: 'none', lines: [] });
  await scheduledRun({ root: r.root, packRoot: PACK_ROOT, passThrough: [], agent: 'claude', agentPath: '/opt/sample/bin/claude', today: '2026-12-13', runner: () => '', out: () => {}, falseDrop });
  assert.deepEqual(seen, [{ agentPath: '/opt/sample/bin/claude' }]);
});

// ---- 8. a why-us question with no tie gets a draft

test('r9-8 formNeeds sends a why-us question to the writing call when the student has no personal tie', () => {
  const needs = formNeeds([{ label: 'Why do you want to work at Example Robotics?', type: 'textarea', selector: '#why' }], { answers: {} });
  assert.deepEqual(needs.noTie, []);
  assert.deepEqual(needs.questions.map((q) => [q.label, q.kind]), [['Why do you want to work at Example Robotics?', 'why-us']]);
});

// ---- 9. the hourly skip line reaches the digest once a day

test('r9-9 the hourly triage skip line is written to the digest once a day', async (t) => {
  const r = makeRoot();
  t.after(r.cleanup);
  const load = async () => ({ automation: 'scheduled-discovery' });
  for (let i = 0; i < 3; i += 1) await hourlyTriage({ added: 2, root: r.root, dataDir: r.data, child: () => {}, out: () => {}, load, today: TODAY });
  const digest = readFileSync(join(r.data, 'digest', `student-${TODAY}.md`), 'utf8');
  assert.equal(digest.split('\n').filter((l) => l.includes('hourly triage skipped')).length, 1, digest);
  assert.equal(readFileSync(join(r.data, SKIP_LINE_MARKER), 'utf8').trim(), TODAY);
  await hourlyTriage({ added: 2, root: r.root, dataDir: r.data, child: () => {}, out: () => {}, load, today: '2026-12-16' });
  assert.equal(readFileSync(join(r.data, 'digest', 'student-2026-12-16.md'), 'utf8').split('\n').filter((l) => l.includes('hourly triage skipped')).length, 1);
});

// ---- 11. a same-line greeting backs no praise; the contact's name is no fact

test('r9-11 verifierFlags treats a same-line greeting as its own sentence, and contactFacts leaves the name out', () => {
  const flags = verifierFlags('Hi Carl, your posts on vector search are great. I would like to connect.', 'Carl Example\nWayne Example');
  assert.equal(flags.length, 1);
  assert.match(flags[0], /"your posts on vector search are great\."/);
  assert.deepEqual(verifierFlags('Hi Carl, I build Python tools and would like to connect.', 'Wayne Example'), []);
  assert.equal(contactFacts({ contact: { name: 'Carl Example', company: 'Wayne Example', headline: 'Engineer' } }), 'Wayne Example\nEngineer');
});

// ---- 12. big early-career employers in software-cs

test('r9-12 software-cs carries at least 30 big early-career employers (Workday, Eightfold or an upstream provider)', () => {
  const big = loadPreset('software-cs').seed_employers.filter((e) => /\.myworkdayjobs\.com\/|\.eightfold\.ai\/|amazon\.jobs/.test(e.careers_url) || ['google', 'ibm'].includes(e.provider));
  assert.ok(big.length >= 30, `${big.length} big employers`);
  assert.ok(big.every((e) => e.enabled !== false || /myworkdayjobs/.test(e.careers_url)), 'only an unverifiable Workday board may ship disabled');
});
