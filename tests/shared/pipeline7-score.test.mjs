// Pipeline 7 finding and triage scoring (shared modules): likelihood weights with the early-career part, the fixed
// unknown-age freshness, the metric rule, fit-unknown rows last in a tier, the opt-in role mix, per-requisition holds
// at big employers, section-aware job text trimming and the alert-mail read cap. Fixture rows and fake companies only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WEIGHTS, earlyPart, evidencePart, freshnessPart, likelihood } from '../../lib/shared/likelihood.mjs';
import { rankJobs } from '../../lib/shared/job-rank.mjs';
import { BIG_EMPLOYERS, filterRows, parseTracker, trackerIndex } from '../../lib/shared/job-filters.mjs';
import { trimJobText } from '../../lib/shared/job-score.mjs';
import { GMAIL_ALERT_CAP, GMAIL_CAP } from '../../lib/shared/read-runner-core.mjs';
import { DEFAULT_CAP } from '../../scripts/alert-mail.mjs';

const part = (value) => ({ value, known: true });
// A row's rank-time likelihood: the cached fit, the early part from the title and freshness from its age.
const score = ({ fit = 4, title = 'Software Engineer', ageDays = null, reposts = 0 } = {}) =>
  likelihood({ fit: part(fit), early: earlyPart({ title }), freshness: freshnessPart({ ageDays, reposts }) }).value;

test('M-001-AC1 likelihood with the PD-003 weights ranks a 2-day posting above an equal-fit 40-day posting by at least 0.7', () => {
  assert.deepEqual({ ...WEIGHTS }, { coverage: 0.3, evidence: 0.1, level: 0.1, early: 0.15, freshness: 0.25, history: 0.1, network: 0 });
  const fresh = score({ ageDays: 2 });
  const old = score({ ageDays: 40 });
  assert.ok(fresh - old >= 0.7, `2-day ${fresh} vs 40-day ${old}`);
});

test('M-001-AC2 an undated employer-board row gets freshness 3, scoring below a dated 2-day row and above a dated 40-day row', () => {
  assert.deepEqual(freshnessPart({ ageDays: null }), { value: 3, known: true });
  const undated = score({ ageDays: null });
  // The part is not dropped: with it dropped the likelihood would be the fit and early parts alone.
  const dropped = likelihood({ fit: part(4), early: earlyPart({ title: 'Software Engineer' }) }).value;
  assert.notEqual(undated, dropped);
  assert.ok(undated < score({ ageDays: 2 }), 'below the 2-day row');
  assert.ok(undated > score({ ageDays: 40 }), 'above the 40-day row');
});

test('M-001-AC3 earlyPart gives 5 to intern, new grad, entry-level, university and class-of wording and 3 to an unlabelled role', () => {
  for (const title of ['Software Engineering Intern', 'New Grad Software Engineer', 'Entry-Level Data Analyst', 'University Graduate, Backend', 'Early Career Engineer', 'Co-op, Firmware']) {
    assert.deepEqual(earlyPart({ title }), { value: 5, known: true }, title);
  }
  assert.deepEqual(earlyPart({ title: 'Software Engineer', text: 'Open to the class of 2027.' }), { value: 5, known: true });
  assert.deepEqual(earlyPart({ title: 'Software Engineer', text: 'Build services.' }), { value: 3, known: true });
  assert.equal(earlyPart({}).known, false, 'no title and no text leaves the part unknown');
});

test('M-001-AC4 a bullet is metric-bearing only for a percent, a dollar amount or a 2+ digit number', () => {
  const plain = evidencePart([{ text: 'Wrote services in Python' }]).value;
  assert.equal(plain, 2);
  for (const text of ['Cut load time 35%', 'Saved $2k a month', 'Onboarded 120 users']) {
    assert.equal(evidencePart([{ text }]).value, 3.5, text);
  }
  for (const text of ['Ported tools to Java 8', 'Rewrote scripts in Python 3']) {
    assert.equal(evidencePart([{ text }]).value, 2, text);
  }
});

const r = (n, company, score, extra = {}) => ({ url: `https://jobs.example.com/${String(n).padStart(2, '0')}`, company, key: company.toLowerCase(), title: 'Software Engineer', location: 'Remote', score, ageDays: null, ...extra });
const urls = (rows) => rows.map((x) => Number(x.url.slice(-2)));

test('M-001-AC5 rankJobs puts a fit-unknown no-text row below every scored row of its tier and keeps referral then warm first', () => {
  const rows = [r(1, 'A', 4.9, { fitUnknown: true }), r(2, 'B', 2.6), r(3, 'C', 3.4), r(4, 'D', 3.0, { warm: true }), r(5, 'E', 2.5, { referral: true }), r(6, 'F', 4.8, { warm: true, fitUnknown: true })];
  const { picks } = rankJobs(rows, { n: 10 });
  assert.deepEqual(urls(picks), [5, 4, 6, 3, 2, 1]);
  assert.match(picks.at(-1).why, /fit unknown \(no job text\)/);
});

test('M-001-AC6 rankJobs with roleMix unset applies no role-type cap; roleMix 0.5 caps each type at 5 of 10', () => {
  const software = Array.from({ length: 8 }, (_, i) => r(i + 1, `S${i + 1}`, 5 - i / 10));
  const data = Array.from({ length: 6 }, (_, i) => r(i + 20, `D${i + 1}`, 3 - i / 10, { title: 'Data Analyst' }));
  const rows = [...software, ...data];
  const off = rankJobs(rows, { n: 10 }).picks;
  assert.deepEqual(urls(off), [1, 2, 3, 4, 5, 6, 7, 8, 20, 21], 'score order, 8 software rows');
  const on = rankJobs(rows, { n: 10, roleMix: 0.5 }).picks;
  assert.deepEqual(urls(on), [1, 2, 3, 4, 5, 20, 21, 22, 23, 24], 'five of each role type');
});

const TRACKER = [
  '| # | Date | Company | Role | Score | Status | Notes |',
  '|---|------|---------|------|-------|--------|-------|',
  '| 1 | 2026-12-01 | Google | Software Engineering Intern | 4.1/5 | Interview | |',
  '| 2 | 2026-12-01 | Fakeco Labs | Data Intern | 4.0/5 | Interview | |',
  '| 3 | 2026-12-01 | Studio Kestrel | Backend Intern | 4.0/5 | Interview | |',
].join('\n');
const TODAY = '2026-12-15';
const job = (n, company, title) => ({ url: `https://jobs.example.com/${n}`, company, title, location: 'Remote', text: '' });

test('M-001-AC7 trackerIndex holds a BIG_EMPLOYERS company only for the same normalized title and a non-listed company for every title', () => {
  assert.ok(BIG_EMPLOYERS.includes('Google'));
  const idx = trackerIndex(parseTracker(TRACKER), { today: TODAY, holdExempt: ['Studio Kestrel'] });
  assert.ok(!idx.inProcess.has('google'), 'no company-wide hold at a big employer');
  assert.ok(!idx.inProcess.has('studio kestrel'), 'no company-wide hold at a hold_exempt company');
  assert.ok(idx.inProcess.has('fakeco labs'), 'an unlisted company holds company-wide');
  assert.match(idx.heldTitles.get('google|software engineering intern'), /for this requisition/);
  const rows = [job(1, 'Google', 'Software Engineering Intern - Summer'), job(2, 'Google', 'Hardware Engineering Intern'), job(3, 'Studio Kestrel', 'Frontend Intern'), job(4, 'Fakeco Labs', 'Platform Intern')];
  // Row 1 has a different normalized title from the held requisition, so it stays.
  const res = filterRows(rows, { index: idx });
  assert.deepEqual(res.kept.map((k) => k.url).sort(), [rows[0].url, rows[1].url, rows[2].url].sort());
  assert.equal(res.held.length, 1);
  assert.equal(res.held[0].row.company, 'Fakeco Labs');
});

const filler = (label, n) => Array.from({ length: n }, (_, i) => `${label} line ${i} ${'x'.repeat(60)}`).join('\n');

test('M-001-AC8 trimJobText keeps requirement and qualification sections first within 6000 characters; short text passes unchanged', () => {
  const text = ['About the company', filler('about', 90), 'Responsibilities', filler('duty', 20), 'Minimum Qualifications', 'Python and SQL', 'REQ-MARK-1', 'Preferred Qualifications', 'Kafka', 'REQ-MARK-2'].join('\n');
  assert.ok(text.length > 6000);
  const out = trimJobText(text);
  assert.ok(out.length <= 6000);
  assert.ok(out.startsWith('Minimum Qualifications'), out.slice(0, 60));
  assert.ok(out.includes('REQ-MARK-1') && out.includes('REQ-MARK-2'), 'both qualification sections survive the cut');
  assert.ok(out.indexOf('Responsibilities') > out.indexOf('REQ-MARK-2'), 'responsibilities come after requirements');
  const short = 'About\nWe build things.\nRequirements\nGo';
  assert.equal(trimJobText(short), short);
});

test('M-001-AC9 trimJobText on text with no section headings returns the 6000-character head', () => {
  const text = filler('plain', 200);
  assert.ok(text.length > 6000);
  assert.equal(trimJobText(text), text.slice(0, 6000));
});

test('M-001-AC10 GMAIL_ALERT_CAP is 25, the alert-mail read uses it and the general Gmail cap stays 10', () => {
  assert.equal(GMAIL_ALERT_CAP, 25);
  assert.equal(GMAIL_CAP, 10);
  assert.equal(DEFAULT_CAP, GMAIL_ALERT_CAP);
});
