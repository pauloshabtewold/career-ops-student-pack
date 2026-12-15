// After-apply rating v2: the shared pieces behind open status proposals, relayed rejections, the weekly stale listing,
// pending interview times, round types, posting requirements in the prep pack, class schedules, reapply holds, the
// inbox-failing run-health problem and the Applied status-log line. All names are invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterApply, postingRequirements, prepPackText, reapplyHolds, roundType, scheduleFromClasses, thankYouDraft, verdictMissing } from '../../lib/shared/after-apply.mjs';
import { addProposals, openProposals, proposalLines, readProposals, resolveProposal, writeProposals } from '../../lib/shared/inbox-proposals.mjs';
import { INBOX_FAIL_RUN, assessRuns } from '../../lib/shared/run-health-core.mjs';
import { APPLIED_LOG_NOTE, appendAppliedLog } from '../../lib/shared/applied-row.mjs';
import { filterRows, trackerIndex } from '../../lib/shared/job-filters.mjs';
import { decideOutcome, relayNamesCompany } from '../../lib/outcome-rules.mjs';

const tmp = (t) => {
  const d = mkdtempSync(join(tmpdir(), 'after-v2-'));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  return d;
};
const NOW = Date.parse('2026-12-15T15:00:00Z');
const TZ = 'America/Chicago';

test('proposals: added once, listed every digest until accepted or dismissed, kept in a file', (t) => {
  const file = join(tmp(t), 'inbox-proposals.json');
  const item = { company: 'Fabrikam', role: 'Data Intern', num: '7', status: 'Rejected', reason: 'ATS relay, one rule', mail: 'm1' };
  const first = addProposals([], [item, { company: 'Fabrikam', status: 'Unknown' }], '2026-12-14');
  assert.equal(first.added.length, 1, 'a status outside PROPOSAL_STATUSES is not kept');
  const again = addProposals(first.list, [{ ...item, mail: 'm2' }], '2026-12-15');
  assert.equal(again.added.length, 0, 'the same open company, row and status is not listed twice');
  writeProposals(file, again.list);
  const [p] = openProposals(readProposals(file));
  const lines = proposalLines(readProposals(file), 'node scripts/inbox.mjs');
  assert.equal(lines.length, 1);
  assert.match(lines[0], new RegExp(`^proposal: open ${p.id} Fabrikam \\| Data Intern \\| #7 \\| Rejected \\(since 2026-12-14\\)`));
  assert.match(lines[0], new RegExp(`accept: node scripts/inbox.mjs accept ${p.id}, or node scripts/inbox.mjs dismiss ${p.id}$`));
  const done = resolveProposal(readProposals(file), p.id, 'dismissed', '2026-12-16');
  assert.equal(done.proposal.state, 'dismissed');
  assert.deepEqual(proposalLines(done.list, 'x'), [], 'a resolved proposal leaves the digest');
  const noRow = addProposals([], [{ company: 'Tailspin', status: 'Interview' }], '2026-12-15').list;
  assert.match(proposalLines(noRow, 'inbox')[0], /accept: inbox accept \w+ --row N/);
});

test('ATS relay: a rejection from a known relay naming one tracked company is set when the agent agrees', async () => {
  const mail = { from: 'Fabrikam Recruiting <no-reply@greenhouse.io>', subject: 'Your application to Fabrikam', snippet: 'Unfortunately we have decided to move forward with other candidates.' };
  assert.equal(relayNamesCompany(mail, 'Fabrikam'), true);
  assert.equal(relayNamesCompany({ ...mail, from: 'no-reply@greenhouse.io', subject: 'Your application' }, 'Fabrikam'), false, 'no company named');
  assert.equal(relayNamesCompany({ ...mail, from: 'Fabrikam <no-reply@jobvite.com>' }, 'Fabrikam'), false, 'not a listed relay');
  const set = await decideOutcome(mail, 'Fabrikam', { classify: async () => 'rejection' });
  assert.deepEqual([set.status, set.by], ['Rejected', 'relay']);
  const disagree = await decideOutcome(mail, 'Fabrikam', { classify: async () => 'reply' });
  assert.equal(disagree.proposal, 'Rejected', 'the agent disagreeing keeps it a proposal');
  const offer = await decideOutcome({ ...mail, snippet: 'We are pleased to extend an offer.' }, 'Fabrikam', { classify: async () => 'offer' });
  assert.equal(offer.status, undefined, 'a relay counts as the sender only for a rejection');
});

test('stale proposals list once a week, never as a due-today item', () => {
  const ctx = (store, nowMs) => ({ nowMs, tz: TZ, store, tracker: [{ num: '4', company: 'Northwind', role: 'Analyst', status: 'Applied', lastDate: '2026-08-01', fromLog: false }] });
  const first = afterApply('due', ctx(null, NOW));
  assert.ok(!first.lines.some((l) => /^today: stale/.test(l)), first.lines.join('\n'));
  assert.ok(first.lines.some((l) => /^stale: Northwind, Analyst looks stale/.test(l) && /listed again in 7 days$/.test(l)), first.lines.join('\n'));
  const next = afterApply('due', ctx(first.store, NOW + 86400000));
  assert.ok(!next.lines.some((l) => /^stale: Northwind/.test(l)), 'not listed again the next day');
  const week = afterApply('due', ctx(next.store, NOW + 7 * 86400000));
  assert.ok(week.lines.some((l) => /^stale: Northwind/.test(l)), 'listed again a week later');
});

test('a time in a later mail for an invited interview is a pending interview the owner confirms; nothing is booked', () => {
  const invited = afterApply('invite', { nowMs: NOW, tz: TZ, input: { company: 'Contoso', role: 'SWE Intern', text: 'We would like to invite you to a technical interview.' } });
  assert.equal(invited.store.interviews[0].round, 'technical');
  const res = afterApply('interview-time', { nowMs: NOW, tz: TZ, store: invited.store, input: { company: 'Contoso', text: 'Your interview is confirmed for December 18 at 2:00 PM.' } });
  assert.equal(res.store.pendingInterviews.length, 1);
  assert.equal(res.store.pendingInterviews[0].at, '2026-12-18T14:00');
  assert.equal(res.events.length, 0, 'no calendar event before confirm');
  assert.match(res.lines[0], /^proposal: interview Contoso, SWE Intern at 2026-12-18 14:00 .*say "confirm"/);
  const due = afterApply('due', { nowMs: NOW, tz: TZ, store: res.store });
  assert.ok(due.lines.some((l) => /^today: confirm interview Contoso/.test(l)), due.lines.join('\n'));
  const none = afterApply('interview-time', { nowMs: NOW, tz: TZ, store: invited.store, input: { company: 'Litware', text: 'December 18 at 2:00 PM' } });
  assert.equal(none.store.pendingInterviews.length, 0, 'no invited interview, no proposal');
});

test('prep pack: round type and the posting requirements with a prompt for each missing one', () => {
  assert.equal(roundType('a 30-minute phone screen with the recruiter'), 'phone screen');
  assert.equal(roundType('final round onsite'), 'onsite');
  assert.equal(roundType('a behavioral interview'), 'behavioral');
  assert.equal(roundType('coding interview'), 'technical');
  assert.deepEqual(verdictMissing('TRIAGE 3.8 | missing: Kubernetes / GraphQL'), ['Kubernetes', 'GraphQL']);
  const posting = 'About us\nWe build things.\nRequirements:\n- Python and SQL\n- Experience with Kubernetes\n- Clear writing\n';
  const reqs = postingRequirements(posting, ['Kubernetes', 'GraphQL']);
  assert.deepEqual(reqs.map((r) => r.state), ['met or partly', 'missing', 'met or partly', 'missing']);
  const text = prepPackText({ company: 'Contoso', role: 'SWE Intern', whenLabel: 'Fri', thankYouBy: '2026-12-19', prep: { round: 'technical', requirements: reqs } });
  assert.match(text, /Round: technical/);
  assert.match(text, /## The posting's top requirements/);
  assert.match(text, /Prepare one example/);
});

test('class timetable seeds interview and OA hours around the classes', () => {
  const plan = scheduleFromClasses('Mon Wed Fri 10:00-11:15; Tue Thu 1-2:30pm');
  assert.deepEqual(plan.interview_days, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']);
  assert.deepEqual(plan.interview_hours, ['11:30-12:45', '14:45-17:00']);
  assert.deepEqual(plan.oa_hours, ['18:00-21:00']);
  assert.equal(scheduleFromClasses('no classes here'), null);
});

test('reapply holds: a stored reapplyAfter holds the company in triage and tracker filters', () => {
  const store = { rejections: [{ company: 'Woodgrove', role: 'Analyst', reapplyAfter: '2027-03-01' }, { company: 'Old Co', reapplyAfter: '2026-01-01' }] };
  const holds = reapplyHolds(store, '2026-12-15');
  assert.deepEqual(holds, [{ company: 'Woodgrove', role: 'Analyst', until: '2027-03-01' }]);
  const index = trackerIndex([], { today: '2026-12-15', reapply: holds });
  assert.deepEqual(index.rejected.get('woodgrove'), { num: '', until: '2027-03-01', reapply: true });
  const res = filterRows([{ url: 'https://example.test/1', company: 'Woodgrove', title: 'Data Intern', location: 'Remote' }], { profile: {}, index });
  const reason = JSON.stringify(res);
  assert.match(reason, /rejected by Woodgrove; held until 2027-03-01 \(reapply cooldown\)/);
});

test('generic thank-you has no bracket placeholder', () => {
  const d = thankYouDraft({ company: 'Contoso', role: 'SWE Intern' });
  assert.doesNotMatch(`${d.subject}\n${d.body}`, /[[\]{}]/);
});

test(`run health: ${INBOX_FAIL_RUN} failed inbox runs in a row are a problem whatever the reason`, () => {
  const labels = { runsFile: 'runs.tsv', freshJob: 'x', dailyStart: 'y', timeZone: TZ, machine: 'm' };
  const row = (h, status, detail) => ({ start: `2026-12-1${h}T12:00:00Z`, kind: 'inbox', status, detail });
  const two = assessRuns([row(2, 'ok', ''), row(3, 'failed', 'not JSON'), row(4, 'failed', 'timeout')], NOW, labels, { fresh: false });
  assert.ok(!two.some((p) => /^inbox-failing/.test(p.code)));
  const three = assessRuns([row(2, 'failed', 'not JSON'), row(3, 'failed', 'timeout'), row(4, 'failed', 'exit 1')], NOW, labels, { fresh: false });
  const p = three.find((x) => /^inbox-failing/.test(x.code));
  assert.ok(p, JSON.stringify(three));
  assert.equal(p.code, 'inbox-failing:2026-12-12T12:00:00Z');
  assert.doesNotMatch(p.text, /not JSON|timeout/, 'the detail cell never leaves the machine');
});

test('a new Applied row writes one status-log line beside the tracker', (t) => {
  const dir = tmp(t);
  const tracker = join(dir, 'applications.md');
  writeFileSync(tracker, '');
  assert.equal(appendAppliedLog(tracker, 12, '2026-12-15'), true);
  assert.equal(appendAppliedLog(tracker, 'x', '2026-12-15'), false);
  assert.equal(readFileSync(join(dir, 'status-log.tsv'), 'utf8'), `12\t2026-12-15\t-\tApplied\tmanual\t${APPLIED_LOG_NOTE}\n`);
});
