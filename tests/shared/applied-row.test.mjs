// lib/shared/applied-row.mjs: the Applied tracker row of a confirmed submit, written only through upstream
// merge-tracker.mjs (new row) or set-status.mjs (existing row). The unit cases use a scripted run(); the last case runs
// the real upstream scripts when CAREER_OPS_UPSTREAM_DIR names a career-ops checkout. Temp folders and fake data only.
//
// Run:  node --test tests/shared/applied-row.test.mjs
//       CAREER_OPS_UPSTREAM_DIR=<career-ops checkout> node --test tests/shared/applied-row.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appliedLine, appliedTsv, canonicalStatus, mergeDecision, recordApplied, trackerStatus } from '../../lib/shared/applied-row.mjs';

const TRACKER = `# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |
|---|------|---------|------|-------|--------|-----|--------|-------|-----|
| 1 | 2026-12-01 | Acme Robotics | Software Engineer Intern | 4.2/5 | Evaluated | ❌ | \u2014 | fixture | https://boards.greenhouse.io/acme/jobs/111 |
| 2 | 2026-12-01 | Globex | Data Engineer Intern | 3.9/5 | Interview | ❌ | \u2014 | fixture | https://jobs.lever.co/globex/222 |
`;

function root() {
  const dir = mkdtempSync(join(tmpdir(), 'pack-applied-'));
  mkdirSync(join(dir, 'data'), { recursive: true });
  writeFileSync(join(dir, 'data', 'applications.md'), TRACKER);
  return dir;
}

// A scripted upstream: dry-run and merge answer with the given logs, every call is recorded with the TSV it saw.
function scripted({ dry, merge = '', reserve = '007' }) {
  const calls = [];
  const run = async (script, args) => {
    calls.push([script, ...args]);
    if (script === 'reserve-report-num.mjs') return { code: 0, stdout: args.length ? '' : `${reserve}\n`, stderr: '' };
    if (script === 'merge-tracker.mjs') return { code: 0, stdout: args.includes('--dry-run') ? dry : merge, stderr: '' };
    return { code: 0, stdout: '', stderr: '' };
  };
  return { run, calls };
}

test('appliedTsv writes a headed row with the Applied status, the N/A score sentinel and no report', () => {
  const [head, row] = appliedTsv({ num: 7, date: '2026-12-07', company: 'Initech', role: 'SDET | Intern', url: 'https://jobs.ashbyhq.com/initech/333', note: 'submitted', pdf: true }).trimEnd().split('\n');
  assert.equal(head, 'num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes\turl');
  assert.deepEqual(row.split('\t'), ['7', '2026-12-07', 'Initech', 'SDET Intern', 'Applied', 'N/A', '✅', '\u2014', 'submitted', 'https://jobs.ashbyhq.com/initech/333']);
});

test('mergeDecision reads an add, an update, a skipped re-eval and a refusal for this addition only', () => {
  const who = { file: '007-initech-applied.tsv', company: 'Initech', role: 'SDET Intern' };
  assert.deepEqual(mergeDecision('➕ Add #9: Other \u2014 Role (N/A)\n➕ Add #7: Initech \u2014 SDET Intern (N/A)', who), { kind: 'add' });
  assert.deepEqual(mergeDecision('🔄 Update: #3 Initech \u2014 SDET Intern (0→0)', who), { kind: 'existing', num: 3 });
  assert.deepEqual(mergeDecision('⏭️  Skipping 007-initech-applied.tsv: re-eval of #12 Initech \u2014 SDET Intern produced no score (N/A); keeping 4.0/5', who), { kind: 'existing', num: 12 });
  assert.equal(mergeDecision('❌ 007-initech-applied.tsv: header refused', who).kind, 'unknown');
  assert.equal(mergeDecision('➕ Add #9: Other \u2014 Role (N/A)', who).kind, 'unknown');
  assert.equal(mergeDecision('➕ Add #9: Big Initech \u2014 SDET Intern (N/A)\n➕ Add #8: Initech \u2014 SDET Intern II (N/A)', who).kind, 'unknown', 'a longer company or role is another row');
});

test('trackerStatus finds a row by # through the header labels', () => {
  assert.equal(trackerStatus(TRACKER, 1), 'Evaluated');
  assert.equal(trackerStatus(TRACKER, 2), 'Interview');
  assert.equal(trackerStatus(TRACKER, 5), null);
});

test('canonicalStatus keeps only canonical states; bold, dated or alias cells are left for a person', () => {
  assert.equal(canonicalStatus('Evaluated'), 'evaluated');
  assert.equal(canonicalStatus(''), '');
  assert.equal(canonicalStatus('**Evaluated**'), null);
  assert.equal(canonicalStatus('Applied 2026-12-01'), null);
  assert.equal(canonicalStatus('hold'), null);
});

test('other pending tracker additions stop it before anything is reserved, and a disk error is a failed result, not a throw', async () => {
  const dir = root();
  try {
    mkdirSync(join(dir, 'batch', 'tracker-additions'), { recursive: true });
    writeFileSync(join(dir, 'batch', 'tracker-additions', '005-other.tsv'), 'x');
    const up = scripted({ dry: '' });
    const res = await recordApplied({ dataRoot: dir, plan: { company: 'Initech', role: 'SDET Intern', url: 'https://jobs.ashbyhq.com/initech/333' }, date: '2026-12-07', run: up.run, env: {} });
    assert.equal(res.state, 'failed');
    assert.match(res.detail, /1 other tracker addition\(s\) wait/);
    assert.equal(up.calls.length, 0);
    rmSync(join(dir, 'batch'), { recursive: true });
    writeFileSync(join(dir, 'batch'), 'a file where the folder should be');
    const up2 = scripted({ dry: '' });
    const broken = await recordApplied({ dataRoot: dir, plan: { company: 'Initech', role: 'SDET Intern', url: 'https://jobs.ashbyhq.com/initech/333' }, date: '2026-12-07', run: up2.run, env: {} });
    assert.equal(broken.state, 'failed');
    assert.deepEqual(up2.calls.at(-1), ['reserve-report-num.mjs', '--release', '007'], 'the reservation is released');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a new posting is merged after a dry run names it an add, and the reserved number is released', async () => {
  const dir = root();
  try {
    const up = scripted({ dry: '➕ Add #7: Initech \u2014 SDET Intern (N/A)', merge: '➕ Add #7: Initech \u2014 SDET Intern (N/A)' });
    const res = await recordApplied({ dataRoot: dir, plan: { company: 'Initech', role: 'SDET Intern', url: 'https://jobs.ashbyhq.com/initech/333' }, date: '2026-12-07', note: 'n', run: up.run, env: {} });
    assert.deepEqual(res, { state: 'added', num: 7 });
    assert.deepEqual(up.calls.map((c) => c.join(' ')), ['reserve-report-num.mjs', 'merge-tracker.mjs --dry-run', 'merge-tracker.mjs', 'reserve-report-num.mjs --release 007']);
    assert.equal(appliedLine(res, { company: 'Initech', role: 'SDET Intern' }), 'tracker: added #7 Initech \u2014 SDET Intern as Applied');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('an existing Evaluated row is moved with set-status, never merged over, and the TSV is removed', async () => {
  const dir = root();
  try {
    const up = scripted({ dry: '⏭️  Skipping 007-acme-robotics-applied.tsv: re-eval of #1 Acme Robotics \u2014 Software Engineer Intern produced no score (N/A); keeping 4.2/5' });
    const res = await recordApplied({ dataRoot: dir, plan: { company: 'Acme Robotics', role: 'Software Engineer Intern', url: 'https://boards.greenhouse.io/acme/jobs/111' }, date: '2026-12-07', note: 'submitted', run: up.run, env: {} });
    assert.deepEqual(res, { state: 'set', num: 1, status: 'Evaluated' });
    assert.ok(up.calls.some((c) => c.join(' ') === 'set-status.mjs --row 1 Applied --note submitted'));
    assert.ok(!up.calls.some((c) => c.join(' ') === 'merge-tracker.mjs'), 'no real merge over an existing row');
    assert.deepEqual(readdirSync(join(dir, 'batch', 'tracker-additions')), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a row already past Applied is kept, and a failed reserve writes nothing', async () => {
  const dir = root();
  try {
    const up = scripted({ dry: '🔄 Update: #2 Globex \u2014 Data Engineer Intern (0→0)' });
    const kept = await recordApplied({ dataRoot: dir, plan: { company: 'Globex', role: 'Data Engineer Intern', url: 'https://jobs.lever.co/globex/222' }, date: '2026-12-07', run: up.run, env: {} });
    assert.deepEqual(kept, { state: 'kept', num: 2, status: 'Interview' });
    assert.ok(!up.calls.some((c) => c[0] === 'set-status.mjs'));
    const failed = await recordApplied({ dataRoot: dir, plan: { company: 'Globex', role: 'Data Engineer Intern', url: 'https://jobs.lever.co/globex/222' }, date: '2026-12-07', run: async () => ({ code: 4, stdout: '', stderr: 'lock busy' }), env: {} });
    assert.equal(failed.state, 'failed');
    const calls = [];
    const noUrl = await recordApplied({ dataRoot: dir, plan: { company: 'Globex', role: 'Data Engineer Intern' }, date: '2026-12-07', run: async (...a) => (calls.push(a), { code: 0, stdout: '', stderr: '' }), env: {} });
    assert.deepEqual([noUrl.state, calls.length], ['failed', 0], 'no posting URL: nothing reserved or written');
    assert.match(appliedLine(failed, { company: 'Globex', role: 'Data Engineer Intern' }), /not written \(reserve-report-num\.mjs exit 4: lock busy\)/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const UPSTREAM = process.env.CAREER_OPS_UPSTREAM_DIR;
test('real upstream: a new posting gets an Applied row, an Evaluated row moves to Applied, an Interview row stays', { skip: UPSTREAM && existsSync(join(UPSTREAM, 'merge-tracker.mjs')) ? false : 'CAREER_OPS_UPSTREAM_DIR not set to a career-ops checkout' }, async () => {
  const dir = root();
  const env = { ...process.env, CAREER_OPS_ROOT: dir };
  delete env.CAREER_OPS_TRACKER;
  const run = async (script, args) => {
    try { return { code: 0, stdout: execFileSync(process.execPath, [join(UPSTREAM, script), ...args], { cwd: dir, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }), stderr: '' }; }
    catch (err) { return { code: err.status ?? 1, stdout: String(err.stdout ?? ''), stderr: String(err.stderr ?? '') }; }
  };
  try {
    const added = await recordApplied({ dataRoot: dir, plan: { company: 'Initech', role: 'SDET Intern', url: 'https://jobs.ashbyhq.com/initech/333' }, date: '2026-12-07', note: 'submitted by chrome.mjs, batch b1 item 1', pdf: true, run, env });
    const set = await recordApplied({ dataRoot: dir, plan: { company: 'Acme Robotics', role: 'Software Engineer Intern', url: 'https://boards.greenhouse.io/acme/jobs/111' }, date: '2026-12-07', note: 'submitted by chrome.mjs, batch b1 item 2', run, env });
    const kept = await recordApplied({ dataRoot: dir, plan: { company: 'Globex', role: 'Data Engineer Intern', url: 'https://jobs.lever.co/globex/222' }, date: '2026-12-07', run, env });
    const text = readFileSync(join(dir, 'data', 'applications.md'), 'utf8');
    if (process.env.PROOF_FILE) writeFileSync(process.env.PROOF_FILE, `${[added, set, kept].map((r) => JSON.stringify(r)).join('\n')}\n\n${text}`);
    assert.equal(added.state, 'added');
    assert.equal(trackerStatus(text, added.num), 'Applied');
    assert.match(text, /Initech \| SDET Intern \| N\/A \| Applied/);
    assert.deepEqual(set, { state: 'set', num: 1, status: 'Evaluated' });
    assert.equal(trackerStatus(text, 1), 'Applied');
    assert.match(text, /\| 4\.2\/5 \| Applied \|/, 'the evaluated score is kept');
    assert.deepEqual(kept, { state: 'kept', num: 2, status: 'Interview' });
    assert.equal(trackerStatus(text, 2), 'Interview');
    assert.ok(!existsSync(join(dir, 'reports')) || readdirSync(join(dir, 'reports')).every((f) => !f.includes('RESERVED')), 'reservations released');
    const again = await recordApplied({ dataRoot: dir, plan: { company: 'Initech', role: 'SDET Intern', url: 'https://jobs.ashbyhq.com/initech/333' }, date: '2026-12-07', run, env });
    assert.deepEqual(again, { state: 'kept', num: added.num, status: 'Applied' }, 'a second submit of the same posting adds no row');
    // An unrelated pending evaluation TSV: nothing is merged, so it cannot rewrite another row.
    writeFileSync(join(dir, 'batch', 'tracker-additions', '050-globex.tsv'), 'num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes\n50\t2026-12-07\tGlobex\tData Engineer Intern\tEvaluated\t2.0/5\t❌\t\u2014\tre-eval\n');
    const before = readFileSync(join(dir, 'data', 'applications.md'), 'utf8');
    const held = await recordApplied({ dataRoot: dir, plan: { company: 'Hooli', role: 'QA Intern', url: 'https://jobs.lever.co/hooli/444' }, date: '2026-12-07', run, env });
    assert.equal(held.state, 'failed');
    assert.equal(readFileSync(join(dir, 'data', 'applications.md'), 'utf8'), before, 'the tracker is untouched');
    assert.ok(existsSync(join(dir, 'batch', 'tracker-additions', '050-globex.tsv')), 'the other addition still waits');
    rmSync(join(dir, 'batch', 'tracker-additions', '050-globex.tsv'));
    // A fresh data root with no tracker: the empty tracker is created, then the row merged into it.
    rmSync(join(dir, 'data', 'applications.md'));
    const fresh = await recordApplied({ dataRoot: dir, plan: { company: 'Hooli', role: 'QA Intern', url: 'https://jobs.lever.co/hooli/444' }, date: '2026-12-07', run, env });
    assert.equal(fresh.state, 'added');
    assert.match(readFileSync(join(dir, 'data', 'applications.md'), 'utf8'), /\| Hooli \| QA Intern \| N\/A \| Applied \|/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('real upstream: student/scripts/applied.mjs logs the two budget rows for an item with no approval, then its Applied row, once', { skip: UPSTREAM && existsSync(join(UPSTREAM, 'merge-tracker.mjs')) ? false : 'CAREER_OPS_UPSTREAM_DIR not set to a career-ops checkout' }, async () => {
  const dir = root();
  try {
    const dataDir = join(dir, 'data');
    const short = 'https://go.vansh.nyc/fake-initech';
    const ats = 'https://jobs.ashbyhq.com/initech/333/application';
    const { writeBatches } = await import('../../lib/batch-file.mjs');
    const [id] = writeBatches(dataDir, { date: '2026-12-07', kind: 'apply', items: [{ company: 'Initech', role: 'SDET Intern', score: 4.1, preview: 'Fake.', link: short }, { company: 'Hooli', role: 'QA Intern', score: 4.0, preview: 'Fake.', link: 'https://jobs.lever.co/hooli/444/apply' }] });
    mkdirSync(join(dataDir, 'fill-plans', id), { recursive: true });
    const manifest = join(dataDir, 'packages', '2026-12-07-initech', 'manifest.json');
    mkdirSync(join(manifest, '..'), { recursive: true });
    writeFileSync(manifest, JSON.stringify({ company: 'Initech', status: 'planned' }));
    writeFileSync(join(dataDir, 'fill-plans', id, '1.json'), JSON.stringify({ batchId: id, item: 1, company: 'Initech', role: 'SDET Intern', url: short, link: short, tab: { url: ats }, package: manifest, score: 4.1 }));
    // Item 3 is the posting tracked as Evaluated in row 1; its form page adds /application to the posting URL.
    writeFileSync(join(dataDir, 'fill-plans', id, '3.json'), JSON.stringify({ batchId: id, item: 3, company: 'Acme Robotics', role: 'Software Engineer Intern', url: 'https://boards.greenhouse.io/acme/jobs/111', tab: { url: 'https://boards.greenhouse.io/acme/jobs/111/application' }, score: 4.0 }));
    writeFileSync(join(dataDir, 'fill-plans', id, '5.json'), JSON.stringify({ batchId: id, item: 5, company: 'Hooli', role: 'Data Intern', url: 'https://www.linkedin.com/jobs/view/777', link: 'https://www.linkedin.com/jobs/view/777', tab: { url: 'https://jobs.lever.co/hooli/777/apply' }, score: 4.0 }));
    // Item 4 has only the job-list short link, as a plan from prepare does before any fill.
    writeFileSync(join(dataDir, 'fill-plans', id, '4.json'), JSON.stringify({ batchId: id, item: 4, company: 'Pied Piper', role: 'Data Intern', url: 'https://go.vansh.nyc/fake-piper', link: 'https://go.vansh.nyc/fake-piper', score: 4.0 }));
    writeFileSync(join(dataDir, 'fill-plans', id, '2.json'), JSON.stringify({ batchId: id, item: 2, company: 'Hooli', role: 'QA Intern', url: 'https://jobs.lever.co/hooli/444/apply', score: 4.0 }));
    const env = { ...process.env };
    delete env.CAREER_OPS_TRACKER;
    const node = (script, args) => {
      try { return { code: 0, out: execFileSync(process.execPath, [join(import.meta.dirname, '..', '..', 'scripts', script), ...args, '--root', UPSTREAM, '--data-dir', dataDir], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }; }
      catch (err) { return { code: err.status, out: String(err.stdout) + String(err.stderr) }; }
    };
    const approve = node('batch.mjs', ['approve', id, 'approve 1']);
    assert.equal(approve.code, 3, 'an application batch is never approved');
    const cli = (args) => node('applied.mjs', args);
    const first = cli(['--batch-id', id, '--item', '1']);
    assert.equal(first.code, 0, first.out);
    assert.match(first.out, /budget: logged apply\.pending for item 1/);
    assert.match(first.out, /budget: logged apply\.submit for item 1/);
    assert.match(first.out, /^tracker: added #3 Initech \u2014 SDET Intern as Applied$/m);
    const log = readFileSync(join(dataDir, 'action-log.tsv'), 'utf8');
    assert.equal((log.match(new RegExp(`\\tapply\\.pending\\t${short.replace(/[.]/g, '\\.')}\\tInitech\\t`, 'g')) ?? []).length, 1, log);
    assert.equal((log.match(/\tapply\.submit\t/g) ?? []).length, 1, log);
    assert.equal(JSON.parse(readFileSync(manifest, 'utf8')).status, 'sent', 'a submitted package counts toward sentCount');
    const again = cli(['--batch-id', id, '--item', '1']);
    assert.equal(again.code, 0, again.out);
    assert.match(again.out, /already logged as submitted; no new budget rows/);
    assert.match(again.out, /kept at Applied/);
    const second = cli(['--batch-id', id, '--item', '2']);
    assert.equal(second.code, 0, second.out);
    assert.match(second.out, /budget: logged apply\.pending for item 2/);
    assert.match(second.out, /budget: logged apply\.submit for item 2/);
    assert.doesNotMatch(second.out, /refused/);
    assert.match(second.out, /tracker: added #4 Hooli \u2014 QA Intern as Applied/);
    const rows2 = readFileSync(join(dataDir, 'action-log.tsv'), 'utf8').split('\n').filter((l) => l.includes(`batch=${id};item=2`));
    assert.ok(rows2.some((l) => l.includes('\tapply.pending\t') && l.includes('\tuser clicked submit\t')), rows2.join('\n'));
    const noUrl = cli(['--company', 'Acme Robotics', '--role', 'Software Engineer Intern']);
    assert.equal(noUrl.code, 1, 'no URL: refused, so a tracked posting never gets a second row');
    assert.match(noUrl.out, /names no posting URL/);
    const moved = cli(['--batch-id', id, '--item', '3']);
    assert.match(moved.out, /tracker: #1 Acme Robotics \u2014 Software Engineer Intern set to Applied \(was Evaluated\)/);
    const shortOnly = cli(['--batch-id', id, '--item', '4']);
    assert.equal(shortOnly.code, 1, shortOnly.out);
    assert.match(shortOnly.out, /holds no employer posting URL \(only a job-list short link or a job-board page\); run this again with --url/);
    assert.match(shortOnly.out, /names no posting URL/);
    const withUrl = cli(['--batch-id', id, '--item', '4', '--url', 'https://jobs.lever.co/piedpiper/555']);
    assert.match(withUrl.out, /tracker: added #5 Pied Piper \u2014 Data Intern as Applied/);
    const board = cli(['--batch-id', id, '--item', '5']);
    assert.match(board.out, /tracker: added #6 Hooli \u2014 Data Intern as Applied/);
    const byHand = cli(['--company', 'Globex', '--role', 'Test Intern', '--url', 'https://jobs.lever.co/globex/666']);
    assert.equal(byHand.code, 0, byHand.out);
    assert.match(byHand.out, /tracker: added #7 Globex \u2014 Test Intern as Applied/);
    const shortGiven = cli(['--company', 'Globex', '--role', 'Other Intern', '--url', 'https://go.vansh.nyc/fake-globex']);
    assert.equal(shortGiven.code, 1, shortGiven.out);
    assert.match(shortGiven.out, /is a job-list short link; pass the ATS page instead/);
    const text = readFileSync(join(dataDir, 'applications.md'), 'utf8');
    assert.match(text, /\| Initech \| SDET Intern \| N\/A \| Applied \|.*submitted, batch .* item 1, fit 4\.1 \| \[ashby\]/);
    assert.doesNotMatch(text, /go\.vansh\.nyc/, 'the tracker gets the employer URL');
    assert.equal(text.match(/Initech/g).length, 1);
    assert.equal(text.match(/Acme Robotics/g).length, 1, 'the form page URL never makes a second Acme row');
    assert.match(text, /\| Hooli \| Data Intern \| N\/A \| Applied \|.*\[lever\]\(https:\/\/jobs\.lever\.co\/hooli\/777\/apply\)/);
    assert.doesNotMatch(text, /linkedin\.com/, 'a job-board URL never reaches the tracker when the employer page is known');
    assert.equal(cli(['--item', '1']).code, 2);
    if (process.env.PROOF_FILE) writeFileSync(process.env.PROOF_FILE, `${first.out}\n${again.out}\n${unapproved.out}\n${moved.out}\n${shortOnly.out}\n${withUrl.out}\n${board.out}\n${byHand.out}\n${shortGiven.out}\n${log}\n${text}`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
