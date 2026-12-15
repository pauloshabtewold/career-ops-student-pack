// Job-finding and triage review fixes of 2026-12-09 (group g3). The prefilter reads staff, manager and lead in context
// (T-30), the github-lists eligibility applies the shared seniority rule (F-05), manager titles with co-op, new grad,
// university and rotational wording are entry level (F-06), the github-lists first-run cap keeps the newest rows (F-07),
// and the fresh scan reads the portals title_filter through upstream's buildTitleFilter (F-12, FD-01). Fake companies
// and hosts, temp roots and a fixture upstream; no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prefilter, titleLevel } from '../../scripts/prefilter.mjs';
import { isEligible } from '../../plugins/github-lists/_eligibility.mjs';
import { firstRunSplit } from '../../plugins/github-lists/index.mjs';
import { seniorityAbove } from '../../lib/shared/job-filters.mjs';
import { upstreamFilter } from '../../scripts/fresh-scan.mjs';
import { runText } from '../../lib/run.mjs';
import { line, makeRoot, pipelineText, jobUrl } from '../helpers/script-harness.mjs';

const ENTRY = ['Staff Accountant', 'Audit Staff - Assurance', 'Staff Nurse - New Grad RN Residency', 'Product Manager Intern', 'Associate Product Manager',
  'Associate Marketing Manager', 'Program Manager Intern', 'Solutions Architect Intern', 'Lead Generation Intern', 'Product Manager Co-op',
  'Product Manager, New Grad', 'Technical Program Manager - University Graduate', 'Rotational Program Manager'];
const SENIOR = ['Senior Software Engineer', 'Staff Software Engineer', 'Engineering Manager', 'Nurse Manager, New Grad Program', 'Lead Data Engineer',
  'Tech Lead, Payments', 'Director of Finance', 'Software Engineer III', 'University Recruiting Manager', 'Graduate Admissions Manager',
  'Manager, University Relations', 'Graduate Program Manager'];

const CYCLE = { today: '2026-12-09', phase: 'student', terms: [], newgrad_years: [2027], internship_years: [2027], experience_ceiling_years: 1 };
const CONFIG = { dealbreakers: [], tracks: [{ kind: 'internship', graduation: '2027-05', resume_variant: 'a' }, { kind: 'newgrad', graduation: '2027-05', resume_variant: 'b' }] };
const prefilterLines = (title) => prefilter({ pipelineText: pipelineText({ pending: [line(jobUrl(1), 'Example Org', title)] }), applicationsText: '', config: CONFIG, preset: {}, cycle: CYCLE });

test('T-30 the prefilter keeps entry titles that name staff, manager or lead in an entry sense', () => {
  for (const t of ENTRY) assert.doesNotMatch(prefilterLines(t).join('\n'), /above entry level|lead role/, t);
});

// QRF-6 (2026-12-15, owner decision): the prefilter still drops the clear top-level titles (senior, staff engineer,
// director); a manager, lead or level III title is unclear now: no FAIL line, and titleLevel reads it for the triage hint.
const CLEAR_SENIOR = new Set(['Senior Software Engineer', 'Staff Software Engineer', 'Director of Finance']);
test('T-30 the prefilter still drops senior, staff-engineer and director titles; manager, lead and level titles go to triage', () => {
  for (const t of SENIOR) {
    if (CLEAR_SENIOR.has(t)) assert.match(prefilterLines(t).join('\n'), /Title pre-filter: above entry level /, t);
    else {
      assert.deepEqual(prefilterLines(t), [], t);
      assert.match(titleLevel(t)?.reason ?? '', /^(manager title|lead role|level III\+)$/, t);
      assert.equal(titleLevel(t).clear, false, t);
    }
  }
});

test('F-06 a manager title with co-op, new grad, university or rotational wording is entry level; a nurse manager is not', () => {
  for (const t of ['Product Manager Co-op', 'Product Manager, New Grad', 'Technical Program Manager - University Graduate', 'Rotational Program Manager']) assert.equal(seniorityAbove(t, 'entry'), null, t);
  assert.equal(seniorityAbove('Nurse Manager, New Grad Program', 'entry'), 'manager title');
  assert.equal(seniorityAbove('Product Manager', 'entry'), 'manager title');
});

test('F-05 the github-lists eligibility keeps entry titles and agrees with the shared seniority rule', () => {
  for (const t of [...ENTRY, ...SENIOR]) {
    const r = isEligible({ title: t, kind: 'internship' }, { cycle: CYCLE });
    assert.equal(r.reason === 'senior title', Boolean(seniorityAbove(t, 'entry')), t);
  }
  for (const t of ENTRY) assert.equal(isEligible({ title: t, kind: 'internship' }, { cycle: CYCLE }).ok, true, t);
});

test('F-07 the first-run cap keeps the newest first-read rows, in list order, and seeds the older ones', () => {
  const row = (key, date, source = 'a', isNew = true) => ({ key, date, source, isNew });
  const jobs = [row('old1', '2026-09-01'), row('undated', ''), row('old2', '2026-10-01'), row('known', '2026-08-01', 'b'), row('new1', '2026-12-01'), row('new2', '2026-12-05')];
  const { jobs: out, seeded } = firstRunSplit(jobs, { firstRead: new Set(['a']), firstMax: 2 });
  assert.deepEqual(out.map((j) => j.key), ['known', 'new1', 'new2']);
  assert.deepEqual([...seeded].sort(), ['old1', 'old2', 'undated']);
});

// A stand-in for upstream's title-keywords.mjs: 2-3 letter terms are word-anchored, longer ones are substrings.
const TITLE_KEYWORDS = `const term = (k) => { const s = String(k).toLowerCase(); return s.length <= 3 ? new RegExp('\\\\b' + s + '\\\\b') : { test: (t) => t.includes(s) }; };
export function buildTitleFilter(f) {
  const pos = (f?.positive ?? []).map(term);
  const neg = (f?.negative ?? []).map(term);
  return (title) => { const t = String(title ?? '').toLowerCase(); return (!pos.length || pos.some((r) => r.test(t))) && !neg.some((r) => r.test(t)); };
}
`;
const SCAN = 'export function buildPostingAgeFilter() { return () => true; }\n';
const JOBS = ['Pharmacy Intern', 'RN Residency', 'Software Engineering Intern', 'Registered Nurse - New Grad'].map((title, i) => ({ title, url: `https://jobs.example.com/${i}`, location: 'Austin, TX' }));

function withUpstream(files, fn) {
  const r = makeRoot();
  try {
    for (const [name, text] of Object.entries(files)) r.write(name, text);
    return fn(r.root);
  } finally {
    r.cleanup();
  }
}

test('F-12 the fresh scan reads the portals title_filter through upstream, so "rn" no longer matches inside "Intern"', () =>
  withUpstream({ 'scan.mjs': SCAN, 'title-keywords.mjs': TITLE_KEYWORDS }, (root) => {
    const neg = upstreamFilter(JOBS, { root, portalsDoc: { title_filter: { negative: ['rn'] } }, runner: runText, today: '2026-12-09' });
    assert.equal(neg.titleOk, true);
    assert.deepEqual(neg.kept.map((j) => j.title), ['Pharmacy Intern', 'Software Engineering Intern', 'Registered Nurse - New Grad']);
    assert.deepEqual(neg.dropped.map((d) => [d.row.title, d.rule, d.reason]), [['RN Residency', 'fresh-title', 'portals title_filter: a negative term matched']]);
    const pos = upstreamFilter(JOBS, { root, portalsDoc: { title_filter: { positive: ['nurse', 'rn'] } }, runner: runText, today: '2026-12-09' });
    assert.deepEqual(pos.kept.map((j) => j.title), ['RN Residency', 'Registered Nurse - New Grad']);
  }));

test('F-12 an upstream with no buildTitleFilter leaves the title_filter to the substring fallback', () =>
  withUpstream({ 'scan.mjs': SCAN }, (root) => {
    const r = upstreamFilter(JOBS, { root, portalsDoc: { title_filter: { negative: ['rn'] } }, runner: runText, today: '2026-12-09' });
    assert.equal(r.titleOk, false);
    assert.equal(r.kept.length, JOBS.length);
    assert.deepEqual(r.missing, []);
  }));
