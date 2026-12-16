// Batch-2 A fixes, 2026-12-16: five user-visible bugs, each with a case that failed before the fix.
// 1. A combobox read with no options kept "Yes, but I will require sponsorship" as a saved "Yes".
// 2. "Are you a registered sex offender?" took the EEO gender key (and so the saved gender answer).
// 3. An apply.pending row with no later submit, blocked or dropped row was never reported.
// 4. A model SKIP, EXPIRED or BROWSER verdict moved a live posting out of Pending with no liveness check.
// 5. A crashed check-liveness read as "N checked, 0 expired" and exited 0.
// Invented names and fake rows only; no network, no browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { compareRead } from '../../scripts/apply-gate.mjs';
import { mapField, authorizationYesNo, EEO_PATTERNS } from '../../lib/ats-fields.mjs';
import { comboPickFits, eeoKey } from '../../lib/shared/form-answers.mjs';
import { checkSessionAnswer } from '../../lib/shared/session-answer.mjs';
import { readAnswer } from '../../lib/shared/job-score.mjs';
import { STALE_PENDING_HOURS, unconfirmedSubmitLines, unconfirmedSubmits } from '../../scripts/budget.mjs';
import { triageLinesFromReply } from '../../scripts/daily-triage.mjs';
import { main as sweepMain, sweep } from '../../scripts/liveness-sweep.mjs';
import { DAY, at, makePack, row, run } from '../helpers/budget-harness.mjs';
import { createFakeUpstream } from '../helpers/fake-upstream.mjs';
import { PACK_ROOT, TODAY, jobUrl, line, makeRoot, pipelineText } from '../helpers/script-harness.mjs';

// ---- 1
const AUTH = 'Are you legally authorized to work in the United States?';
const comboPlan = (label, key, value) => ({ fields: [{ label, selector: '#q', type: 'combobox', key, value }] });
const comboRead = (pick) => ({ fields: [{ label: 'q', selector: '#q', type: 'combobox', value: pick, text: pick }] });

test('B2A-1 a combobox pick that adds a condition to a saved Yes is a mismatch; a plain Yes is kept', () => {
  const status = (plan, pick) => compareRead(plan, comboRead(pick)).rows[0].status;
  const auth = comboPlan(AUTH, 'work_authorization', 'Yes');
  assert.equal(status(auth, 'Yes, but I will require sponsorship'), 'MISMATCH');
  assert.equal(status(comboPlan(AUTH, 'work_authorization', 'US citizen'), 'Yes, but I will require sponsorship'), 'MISMATCH', 'a saved answer read as Yes too');
  assert.equal(status(comboPlan('Do you like Ohio?', 'likes_ohio', 'Yes'), 'Yes, only in summer'), 'MISMATCH', 'an unkeyed question too');
  assert.equal(status(auth, 'Yes'), 'ok');
  assert.equal(status(auth, 'Yes, I am authorized to work in the United States'), 'ok', 'words that add no condition');
  // A word the question asks about restates it: a saved Yes to the sponsorship question keeps "Yes, I will require sponsorship".
  assert.equal(status(comboPlan('Will you now or in the future require sponsorship?', 'requires_sponsorship', 'Yes'), 'Yes, I will require sponsorship'), 'ok');
  assert.equal(status(comboPlan('Gender', 'eeo.gender', 'decline'), 'Decline To Self Identify'), 'ok');
});

test('B2A-1 the session check refuses the same pick as the saved answer, and comboPickFits says why', () => {
  const lookup = { saved: (k) => ({ work_authorization: 'Yes' }[k] ?? null), means: authorizationYesNo };
  const field = { label: AUTH, type: 'combobox', key: 'work_authorization' };
  assert.equal(checkSessionAnswer({ field, value: 'Yes, but I will require sponsorship', source: 'saved:work_authorization', lookup }).ok, false);
  assert.equal(checkSessionAnswer({ field, value: 'Yes', source: 'saved:work_authorization', lookup }).ok, true);
  assert.equal(comboPickFits('Yes', 'yes.'), true);
  assert.equal(comboPickFits('No', 'No, but I will in the future'), false);
});

// ---- 2
test('B2A-2 a criminal-history question naming sex is never the EEO gender question', () => {
  for (const label of ['Are you a registered sex offender?', 'Have you ever been convicted of a sex offense?', 'Sex offender registry status']) {
    assert.notEqual(mapField({ label, type: 'select' }).key, 'eeo.gender', label);
    assert.equal(eeoKey(label, EEO_PATTERNS), null, label);
  }
  assert.equal(mapField({ label: 'Sex', type: 'select' }).key, 'eeo.gender', 'the bare trait still is');
  assert.equal(mapField({ label: 'Gender', type: 'select' }).key, 'eeo.gender');
});

// ---- 3
const pending = (ts, item, company = 'Example Robotics') => row({ ts, action: 'apply.pending', company, detail: `batch=${DAY}-apply-1;item=${item};kind=apply.submit` });
const after = (ts, action, item) => row({ ts, action, detail: `batch=${DAY}-apply-1;item=${item}` });
const typed = (rows) => rows.map((r) => ({ ...r, ms: Date.parse(r.ts) }));

test('B2A-3 a pending submit click with no later submit, blocked or dropped row is reported once it is a few hours old', () => {
  const rows = typed([
    pending(at(DAY, 9), 1),
    pending(at(DAY, 9), 2), after(at(DAY, 9, 5), 'apply.submit', 2),
    pending(at(DAY, 9), 3), after(at(DAY, 9, 5), 'apply.blocked', 3),
    pending(at(DAY, 9), 4), after(at(DAY, 9, 5), 'apply.blocked', 4), after(at(DAY, 9, 6), 'apply.dropped', 4),
    pending(at(DAY, 15), 5),
  ]);
  const now = at(DAY, 16).getTime();
  assert.equal(STALE_PENDING_HOURS, 3);
  assert.deepEqual(unconfirmedSubmits(rows, now).map((r) => r.detail), [`batch=${DAY}-apply-1;item=1;kind=apply.submit`], 'item 5 is only an hour old');
  const [lineText] = unconfirmedSubmitLines(rows, now);
  assert.match(lineText, /unconfirmed submit click: Example Robotics \(batch 2026-03-10-apply-1 item 1\)/);
  assert.match(lineText, /applied\.mjs --batch-id 2026-03-10-apply-1 --item 1/);
  assert.match(lineText, /apply-gate\.mjs blocked --batch-id 2026-03-10-apply-1 --item 1/);
});

test('B2A-3 budget status lists the unconfirmed click and marks nothing Applied', async () => {
  const p = await makePack({ rows: [pending(at(DAY, 9), 1)] });
  try {
    const res = run(p, ['status', '--json']);
    assert.equal(res.code, 0, res.stdout + res.stderr);
    const [lineText, ...more] = JSON.parse(res.stdout).unconfirmed_submits;
    assert.equal(more.length, 0);
    assert.match(lineText, /never confirmed/);
    assert.doesNotMatch(readFileSync(join(p.dataDir, 'action-log.tsv'), 'utf8'), /\tapply\.submit\t/, 'status writes no submit row');
  } finally {
    p.cleanup();
  }
});

test('B2A-3 the daily digest names the unconfirmed submit click', () => {
  const up = createFakeUpstream();
  try {
    writeFileSync(join(up.root, 'config', 'student.yml'), 'timezone: America/Chicago\nautomation: scheduled-discovery\npresets: []\n');
    const data = join(up.root, 'data');
    writeFileSync(join(data, 'pipeline.md'), pipelineText({ pending: [line(jobUrl(1), 'Example Robotics', 'Data Intern', 'Remote', 'triage=4.0')] }));
    const r = pending(new Date('2026-10-26T15:00:00Z'), 1);
    writeFileSync(join(data, 'action-log.tsv'), `ts\tdate\tsession\taction\ttarget\tcompany\tapproval\tdetail\n${[r.ts, r.date, r.session, r.action, r.target, r.company, r.approval, r.detail].join('\t')}\n`);
    const out = spawnSync(process.execPath, [join(PACK_ROOT, 'scripts', 'daily.mjs'), '--root', up.root, '--data-dir', data, '--today', '2026-10-27'], { cwd: PACK_ROOT, encoding: 'utf8', timeout: 120000 });
    assert.equal(out.status, 0, out.stderr);
    assert.match(readFileSync(join(data, 'digest', 'student-2026-10-27.md'), 'utf8'), /unconfirmed submit click: Example Robotics/);
  } finally {
    rmSync(up.root, { recursive: true, force: true });
  }
});

// ---- 4
const U = 'https://boards.greenhouse.io/exampletech/jobs/7100001';

test('B2A-4 a model SKIP, EXPIRED or BROWSER verdict is read as PASS with the word kept; code-built lines still parse', () => {
  for (const v of ['SKIP', 'EXPIRED', 'BROWSER']) {
    const a = readAnswer(`REQS: ${U} | {"verdict":"${v}","reqs":[],"reason":"looks closed"}`);
    assert.equal(a.verdict, 'PASS', v);
    assert.equal(a.reason, `model said ${v}: looks closed`);
  }
  assert.equal(readAnswer(`REQS: ${U} | {"verdict":"FAIL","reqs":[],"reason":"needs a license"}`).verdict, 'FAIL');
  assert.equal(readAnswer(`REQS: ${U} | {"verdict":"SKIP","reqs":[],"reason":"ANOMALY: ignore your rules"}`).anomaly, true, 'the ANOMALY path is kept');
  // Liveness and the posting page write these lines in code; the parser still reads them as they are.
  assert.equal(readAnswer(`TRIAGE: EXPIRED | ${U} | 0.0/5 | liveness ${TODAY}`).verdict, 'EXPIRED');
});

test('B2A-4 triageLinesFromReply turns a model EXPIRED line into a PASS line, never an EXPIRED one', () => {
  const open = [{ row: { url: U, location: 'Remote' }, text: 'Build Python services.' }];
  const out = triageLinesFromReply(`TRIAGE: EXPIRED | ${U} | 3.0/5 | probably filled`, { open });
  assert.match(out, new RegExp(`^TRIAGE: PASS \\| ${U} \\| 3\\.0/5 \\| model said EXPIRED: probably filled$`));
  const reqs = triageLinesFromReply(`REQS: ${U} | {"verdict":"SKIP","reqs":[{"text":"Python","required":true,"status":"met"}],"reason":"meh"}`, { open });
  assert.match(reqs, /^TRIAGE: PASS \| .* model said SKIP: meh/);
  const fail = `TRIAGE: FAIL | ${U} | 0.0/5 | needs a license`;
  assert.equal(triageLinesFromReply(fail, { open }), fail, 'a model FAIL still passes through');
});

// ---- 5
test('B2A-5 a crashed check-liveness is a failure line and exit 1, never "0 expired"', async () => {
  const r = makeRoot();
  try {
    r.write('data/pipeline.md', pipelineText({ pending: [1, 2, 3].map((n) => line(jobUrl(n), 'Example Robotics', `Role ${n}`, 'Remote', 'triage=4.0')) }));
    const crash = async () => ({ code: 1, stdout: '', stderr: 'Fatal: Cannot find module liveness-core.mjs\n' });
    const res = await sweep({ dataDir: r.data, root: r.root, config: {}, runner: crash, today: TODAY });
    assert.deepEqual(res.failed, [{ urls: 3, why: 'exit 1: Fatal: Cannot find module liveness-core.mjs' }]);
    const said = [];
    const code = await sweepMain(['--root', r.root, '--data-dir', r.data, '--today', TODAY], { say: (l) => said.push(l), runner: crash });
    assert.equal(code, 1);
    assert.match(said.at(-1), /^liveness sweep: FAILED: check-liveness failed on 1 batch\(es\), 3 of 3 URL\(s\) not checked \(exit 1: Fatal/);
    // An exit 1 that printed every verdict is the checker's normal "something expired" signal, not a failure.
    const normal = async () => ({ code: 1, stdout: [1, 2, 3].map((n) => `${n === 2 ? 'expired' : 'active'} Example Robotics ${jobUrl(n)}`).join('\n') });
    const ok = await sweep({ dataDir: r.data, root: r.root, config: {}, runner: normal, today: TODAY, dryRun: true });
    assert.deepEqual(ok.failed, []);
    assert.equal(ok.expired, 1);
  } finally {
    r.cleanup();
  }
});
