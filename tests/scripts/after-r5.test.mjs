// Round-5 after-apply fixes: interview and deadline times read with their zone label and converted to the student's
// zone, the round length from the invite, a research-note stub and a seeded story bank at the invite, ghost-closed
// companies still searched and a later invite on a ghosted row kept as a proposal, big employers ghost-closed at 60 days,
// a debrief-owed item and an OA follow-up draft, the full outcome report in the Sunday digest with the refit progress,
// the setup push-URL ask and the hourly job's push when no daily run happened for 30 hours. Fake data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runAfterApply, seedStoryBank } from '../../scripts/after-apply.mjs';
import { activeCompanies } from '../../scripts/inbox-pass.mjs';
import { main as inboxMain } from '../../scripts/inbox.mjs';
import { outcomeReportLines } from '../../scripts/outcome-report.mjs';
import { sundayNotes } from '../../scripts/daily.mjs';
import { PUSH_ENV, pushAsk, savePushUrl } from '../../scripts/setup-flow.mjs';
import { DAILY_GAP_MARKER, dailyGap } from '../../scripts/scheduled.mjs';
import { ping } from '../../lib/outreach-ping.mjs';
import { recordRun } from '../../lib/run-ledger.mjs';
import { BIG_EMPLOYERS } from '../../lib/shared/job-filters.mjs';
import { jdFileName } from '../../lib/jd-store.mjs';
import { bigEmployer, ghostClosed, interviewMinutes, parseDeadline, parseProposedTime, staleRows } from '../../lib/shared/after-apply.mjs';

const HEAD = ['| # | Date | Company | Role | Score | Status | PDF | Report | Notes |', '|---|---|---|---|---|---|---|---|---|'];
const PT = 'America/Los_Angeles';
const NOW = Date.parse('2026-12-15T17:00:00Z');
const CV = [
  '# Riley Example',
  '',
  '## Experience',
  '',
  '### Contoso Labs \u2014 Remote',
  '**Data Intern**',
  'Jun 2026 - Aug 2026',
  '- Built a Python pipeline that cut report time from 3 hours to 20 minutes',
  '- Wrote SQL dashboards used by 4 product teams',
  '',
  '## Skills',
  '- Python, SQL',
  '',
].join('\n');

function setup(t, rows = [], { cv = CV, bank = null } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'after-r5-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'data'), { recursive: true });
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Los_Angeles\npresets: []\n');
  writeFileSync(join(root, 'config', 'profile.yml'), 'candidate:\n  full_name: Riley Example\n');
  if (cv) writeFileSync(join(root, 'cv.md'), cv);
  if (bank) {
    mkdirSync(join(root, 'interview-prep'));
    writeFileSync(join(root, 'interview-prep', 'story-bank.md'), bank);
  }
  writeFileSync(join(root, 'data', 'applications.md'), [...HEAD, ...rows, ''].join('\n'));
  return { root, data: join(root, 'data') };
}
const run = (s, command, input, extra = {}) => runAfterApply(command, input, { root: s.root, dataDir: s.data, say: () => {}, config: { timezone: PT }, ...extra });

test('r5 zones: "December 18 at 2:00 PM ET" is 11:00 for a Pacific student, with the conversion shown', () => {
  const p = parseProposedTime('December 18 at 2:00 PM ET', PT, { nowMs: NOW });
  assert.deepEqual([p.date, p.time, p.conversion], ['2026-12-18', '11:00', '2:00 PM ET = 11:00 AM PT']);
  assert.equal(new Date(p.ms).toISOString(), '2026-12-18T19:00:00.000Z');
  // Other labels: the words, UTC, an IANA name, a GMT offset, the student's own zone, and none at all.
  assert.equal(parseProposedTime('Dec 18 at 10:00 am Eastern Time', PT, { nowMs: NOW }).time, '07:00');
  assert.equal(parseProposedTime('Dec 18 at 14:00 UTC', PT, { nowMs: NOW }).time, '06:00');
  assert.equal(parseProposedTime('Dec 18 at 10am Europe/Berlin', 'America/New_York', { nowMs: NOW }).conversion, '10:00 AM Europe/Berlin = 4:00 AM ET');
  assert.equal(parseProposedTime('Dec 18 at 10am GMT+1', 'UTC', { nowMs: NOW }).time, '09:00');
  assert.equal(parseProposedTime('Dec 18 at 2pm PST', PT, { nowMs: NOW }).conversion, '2:00 PM PT, your time zone');
  const own = parseProposedTime('Dec 18 at 10am your time', PT, { nowMs: NOW });
  assert.deepEqual([own.time, own.conversion], ['10:00', '']);
  assert.deepEqual([parseProposedTime('Dec 18 at 10am', PT, { nowMs: NOW }).time, parseProposedTime('Dec 18 at 10am', PT, { nowMs: NOW }).conversion], ['10:00', '']);
});

test('r5 zones: a deadline "December 20 at 11:59 PM PT" keeps its time, converted to the student zone', () => {
  const d = parseDeadline('Please complete the assessment by December 20 at 11:59 PM PT.', { received: '2026-12-15', tz: 'America/New_York' });
  assert.deepEqual([d.date, d.time, d.conversion], ['2026-12-21', '02:59', '11:59 PM PT = 2:59 AM ET on 2026-12-21']);
  const same = parseDeadline('Complete it by 12/20 at 5pm.', { received: '2026-12-15', tz: PT });
  assert.deepEqual([same.date, same.time], ['2026-12-20', '17:00']);
  // A date with no clock time keeps time null, as before.
  assert.equal(parseDeadline('Complete it by December 20.', { received: '2026-12-15', tz: PT }).time, null);
});

test('r5 length: the round length comes from the invite, never from an OA time limit or a reply window', () => {
  assert.equal(interviewMinutes('We would like to set up a 30-minute phone screen.'), 30);
  assert.equal(interviewMinutes('The interview will last 1 hour.'), 60);
  assert.equal(interviewMinutes('a one hour technical interview'), 60);
  assert.equal(interviewMinutes('a half-hour call with the recruiter'), 30);
  assert.equal(interviewMinutes('an hour and a half onsite interview'), 90);
  assert.equal(interviewMinutes('Please reply within 30 minutes.'), null);
  assert.equal(interviewMinutes('You will have 90 minutes to complete the assessment.'), null);
});

test('r5 invite: the proposal line shows the zone conversion and the 30-minute length, and confirm books 30 minutes', async (t) => {
  const s = setup(t, ['| 4 | 2026-12-01 | Woodgrove | Data Intern | 4.0/5 | Interview | no | none | |']);
  const res = await run(s, 'invite', { company: 'Woodgrove', role: 'Data Intern', text: 'We would like to invite you to a 30-minute phone screen on December 18 at 2:00 PM ET.' }, { nowMs: NOW });
  assert.ok(res.lines.some((l) => /^proposal: interview Woodgrove, Data Intern at 2026-12-18 11:00 your time \(2:00 PM ET = 11:00 AM PT\), 30 minutes/.test(l)), res.lines.join('\n'));
  const booked = await run(s, 'confirm', { company: 'Woodgrove' }, { nowMs: NOW });
  const ev = booked.events.find((e) => /^Interview:/.test(e.title));
  assert.equal(new Date(ev.start).toISOString(), '2026-12-18T19:00:00.000Z');
  assert.equal(ev.end - ev.start, 30 * 60000);
});

test('r5 prep: the invite writes a research-note stub and seeds a story bank from cv.md, so the prep pack has matched stories', async (t) => {
  const url = 'https://job-boards.greenhouse.io/woodgrove/jobs/123';
  const s = setup(t, [`| 4 | 2026-12-01 | Woodgrove | Data Intern | 4.0/5 | Interview | no | none | ${url} |`]);
  mkdirSync(join(s.data, 'jds'), { recursive: true });
  writeFileSync(join(s.data, 'jds', jdFileName(url)), 'Data Intern\n\nRequirements:\n- Python and SQL\n- Dashboards for product teams\n');
  const res = await run(s, 'invite', { company: 'Woodgrove', role: 'Data Intern', text: 'Can we find a time to talk about the Python and SQL work?' }, { nowMs: NOW });
  const stub = readFileSync(join(s.data, 'prep', 'research-woodgrove.md'), 'utf8');
  assert.match(stub, /^# Research note \(stub\): Woodgrove/);
  assert.match(stub, /- Tracker #4: Data Intern, Interview \(2026-12-01\)/);
  assert.match(stub, new RegExp(`Posting: ${url.replace(/[.]/g, '\\.')}`));
  assert.match(stub, /## To look up/);
  const bank = readFileSync(join(s.root, 'interview-prep', 'story-bank.md'), 'utf8');
  assert.match(bank, /\*\*A \(Action\):\*\* Built a Python pipeline that cut report time from 3 hours to 20 minutes/);
  assert.equal((bank.match(/^\*\*Provenance:\*\* source: cv\.md$/gm) ?? []).length, 2);
  assert.ok(res.lines.includes('story bank: 2 draft stories seeded from cv.md into interview-prep/story-bank.md; fill in each Situation, Task and Result in your own words'));
  assert.doesNotMatch(res.prep.text, /No story in interview-prep\/story-bank\.md matches/);
  assert.match(res.prep.text, /- \[Experience\] Contoso Labs \u2014 Remote: Built a Python pipeline/);
  assert.match(res.prep.text, /a stub with what to look up is in the prep folder \(research-woodgrove\.md\)/);
});

test('r5 prep: an existing story bank is never replaced, and only cv.md numbers reach a seeded story', async (t) => {
  const s = setup(t, ['| 4 | 2026-12-01 | Woodgrove | Data Intern | 4.0/5 | Interview | no | none | |'], { bank: '## Stories\n' });
  await run(s, 'invite', { company: 'Woodgrove', role: 'Data Intern', text: 'Interview?' }, { nowMs: NOW });
  assert.equal(readFileSync(join(s.root, 'interview-prep', 'story-bank.md'), 'utf8'), '## Stories\n');
  const seeded = seedStoryBank(CV, '2026-12-15');
  const numbers = (seeded.match(/\d+/g) ?? []).filter((n) => n !== '2026' && n !== '12' && n !== '15');
  for (const n of numbers) assert.ok(CV.includes(n), `${n} comes from cv.md`);
  assert.equal(seedStoryBank('# Name\n\n## Skills\n- Python\n'), '');
});

test('r5 ghosts: a ghost-closed company stays searched 120 days from its status-log close; a real rejection does not', () => {
  const tracker = [...HEAD, '| 1 | 2026-08-01 | Ghostly Co | Intern | 4/5 | Rejected | no | none | ghosted: no reply 46 days |', '| 2 | 2026-08-01 | Closed Co | Intern | 4/5 | Rejected | no | none | prior status Applied |', ''].join('\n');
  assert.deepEqual(activeCompanies(tracker, '2026-12-15', 90, { statusLog: '1\t2026-09-20\tApplied\tRejected\tauto\tghosted\n' }), ['Ghostly Co']);
  assert.deepEqual(activeCompanies(tracker, '2026-12-15', 90), []);
  assert.ok(ghostClosed('Rejected', 'prior; ghosted: no reply'));
  assert.ok(!ghostClosed('Rejected', 'prior status Applied'));
});

test('r5 ghosts: an interview mail on a ghost-closed row is a kept proposal; a real rejection stays held', async (t) => {
  const s = setup(t, ['| 1 | 2026-08-01 | Northwind Robotics | Data Intern | 4.2/5 | Rejected | no | none | ghosted: no reply 46 days |', '| 2 | 2026-08-01 | Woodgrove Bank | Analyst Intern | 4.0/5 | Rejected | no | none | prior status Applied |']);
  writeFileSync(join(s.root, 'config', 'levers.yml'), 'T7: off\n');
  const msgs = [
    { id: 'g1', from: 'Pat <pat@northwindrobotics.example.com>', subject: 'Interview', snippet: 'We would like to invite you to an interview for the Data Intern role.', date: '2026-12-14T15:00:00.000Z' },
    { id: 'g2', from: 'Sam <sam@woodgrovebank.example.com>', subject: 'Interview', snippet: 'We would like to invite you to an interview for the Analyst Intern role.', date: '2026-12-14T15:00:00.000Z' },
  ];
  writeFileSync(join(s.root, 'msgs.json'), JSON.stringify(msgs));
  const lines = [];
  const calls = [];
  await inboxMain(['--backend', 'connector', '--input', join(s.root, 'msgs.json'), '--root', s.root, '--data-dir', s.data, '--today', '2026-12-15'], { runner: async (argv) => (calls.push(argv), { code: 0, stdout: '' }), assessmentDomains: [], out: (l) => lines.push(String(l)), classify: async () => 'interview' });
  const text = lines.join('\n');
  assert.match(text, /g1 Northwind Robotics: this row was closed after no reply \(ghosted\); the mail may reopen it, accept to set the new status \(mail looks like Interview\)/);
  assert.match(text, /g2 Woodgrove Bank: status is already past this step; check by hand \(status Rejected, mail looks like Interview\)/);
  assert.equal(calls.filter((a) => a[0] === 'set-status.mjs').length, 0);
  const kept = JSON.parse(readFileSync(join(s.data, 'inbox-proposals.json'), 'utf8'));
  assert.deepEqual(kept.map((p) => [p.company, p.status]), [['Northwind Robotics', 'Interview']]);
});

test('r5 stale: a big employer Applied row waits 60 days; another company closes at 45', () => {
  assert.ok(bigEmployer('Amazon Web Services', BIG_EMPLOYERS));
  assert.ok(!bigEmployer('Metabase', BIG_EMPLOYERS));
  const rows = [{ num: '1', company: 'Google', status: 'Applied', lastDate: '2026-10-25', fromLog: true }, { num: '2', company: 'Fabrikam', status: 'Applied', lastDate: '2026-10-25', fromLog: true }];
  assert.deepEqual(staleRows(rows, { today: '2026-12-15', bigEmployers: BIG_EMPLOYERS }).map((r) => r.num), ['2']);
  assert.deepEqual(staleRows(rows, { today: '2026-12-24', bigEmployers: BIG_EMPLOYERS }).map((r) => [r.num, r.limit]), [['1', 60], ['2', 45]]);
});

test('r5 due: a debrief is owed the day after an interview with no notes; an OA submitted 7 days ago with no reply gets a follow-up draft', async (t) => {
  const s = setup(t, ['| 1 | 2026-12-01 | Woodgrove | Data Intern | 4/5 | Interview | no | none | |', '| 2 | 2026-12-01 | Litware | QA Intern | 4/5 | Assessment | no | none | |']);
  await run(s, 'interviewed', { company: 'Woodgrove', role: 'Data Intern', date: '2026-12-14' }, { today: '2026-12-14' });
  await run(s, 'oa', { company: 'Litware', role: 'QA Intern', deadline: '2026-12-10', received: '2026-12-05' }, { today: '2026-12-05' });
  await run(s, 'oa-done', { company: 'Litware', role: 'QA Intern' }, { today: '2026-12-08' });
  const due = await run(s, 'due', {}, { today: '2026-12-15' });
  assert.ok(due.lines.some((l) => /^today: debrief Woodgrove owed: one line per interviewer/.test(l)), due.lines.join('\n'));
  assert.ok(due.lines.some((l) => /^due: follow-up on the Litware, QA Intern OA drafted \(submitted 2026-12-08, no reply in 7 days\)/.test(l)), due.lines.join('\n'));
  assert.ok(readdirSync(join(s.data, 'drafts', 'after-apply')).some((f) => /litware-oa-followup\.md$/.test(f)));
  const again = await run(s, 'due', {}, { today: '2026-12-16' });
  assert.ok(!again.lines.some((l) => /debrief Woodgrove owed|follow-up on the Litware/.test(l)), again.lines.join('\n'));
  // A note given for the round means no debrief is owed.
  const s2 = setup(t, ['| 1 | 2026-12-01 | Woodgrove | Data Intern | 4/5 | Interview | no | none | |']);
  await run(s2, 'interviewed', { company: 'Woodgrove', role: 'Data Intern', date: '2026-12-14', notes: ['Pat: data pipelines'] }, { today: '2026-12-14' });
  assert.ok(!(await run(s2, 'due', {}, { today: '2026-12-15' })).lines.some((l) => /debrief Woodgrove owed/.test(l)));
});

test('r5 learning: the Sunday digest carries the full outcome report with the refit progress, not one summary line', async (t) => {
  const rows = Array.from({ length: 6 }, (_, i) => `| ${i + 1} | 2026-09-01 | Co${i} | Intern | ${i % 2 ? '4.5' : '3.0'}/5 | ${i % 3 ? 'Rejected' : 'Interview'} | no | none | src=gh-list |`);
  const s = setup(t, rows);
  const lines = outcomeReportLines({ dataDir: s.data, today: '2026-12-15' });
  assert.equal(lines[0], 'outcome report: 6 applied, 2 interviewed (33%)');
  assert.equal(lines[3], 'weight refit: 6 of 60 outcomes; weight proposals start at 60');
  assert.ok(lines.includes('by source:'));
  assert.match(lines.at(-1), /^not enough outcomes \(\d+ of 40\)$/);
  const notes = sundayNotes(s.data, '2026-12-15');
  assert.ok(notes.includes('by source:') && notes.includes('gh-list: 2/6 interviewed (33%)'), notes.join('\n'));
  assert.ok(notes.some((n) => /^weight refit: 6 of 60 outcomes/.test(n)));
});

test('r5 push: setup asks once for an optional push URL and saves it in .env, never in config', async (t) => {
  const s = setup(t);
  const said = [];
  const state = {};
  assert.ok(pushAsk({ config: { automation: 'scheduled-discovery', outreach: {} }, state, today: '2026-12-15', say: (l) => said.push(l) }));
  assert.match(said[0], /phone alerts \(optional\).*--push-url https:\/\/ntfy\.sh\/<your-topic>/);
  assert.ok(!pushAsk({ config: { automation: 'scheduled-discovery', outreach: {} }, state, today: '2026-12-16', say: (l) => said.push(l) }), 'asked once');
  assert.ok(!pushAsk({ config: { automation: 'manual', outreach: {} }, state: {}, today: '2026-12-15', say: () => {} }));
  writeFileSync(join(s.root, '.env'), 'OTHER=1\n');
  assert.ok(!savePushUrl({ root: s.root, url: 'http://insecure.example.com', say: () => {} }));
  assert.ok(savePushUrl({ root: s.root, url: 'https://push.example.com/topic-a', say: () => {} }));
  assert.ok(savePushUrl({ root: s.root, url: 'https://push.example.com/topic-b', say: () => {} }));
  assert.equal(readFileSync(join(s.root, '.env'), 'utf8'), `OTHER=1\n${PUSH_ENV}=https://push.example.com/topic-b\n`);
  const cfg = readFileSync(join(s.root, 'config', 'student.yml'), 'utf8');
  assert.match(cfg, /ping_push_url_env: CAREER_OPS_PUSH_URL/);
  assert.doesNotMatch(cfg, /push\.example\.com/);
  // A scheduled job has no shell environment: ping reads the URL from the .env beside the data folder.
  const posted = [];
  const res = await ping({ dataDir: s.data, config: { outreach: { ping: 'push', ping_push_url_env: PUSH_ENV } }, kind: 'stale-daily', line: 'x', env: {}, fetchFn: async (url, opts) => (posted.push([url, opts.body]), { ok: true }) });
  assert.ok(res.pushed);
  assert.deepEqual(posted, [['https://push.example.com/topic-b', 'career-ops: no daily run for 30 hours; the schedule may have stopped. Open a session or see your digest.']]);
});

test('r5 run health: the hourly job pushes once when no daily run started for 30 hours', async (t) => {
  const s = setup(t);
  const config = { automation: 'scheduled-discovery', outreach: { ping: 'push', ping_push_url_env: 'PING_URL' } };
  const posted = [];
  const deps = { env: { PING_URL: 'https://push.example.com/topic' }, fetch: async (url, opts) => (posted.push(opts.body), { ok: true }) };
  const last = '2026-12-14T14:00:00.000Z';
  assert.equal(await dailyGap({ dataDir: s.data, config, nowMs: Date.parse('2026-12-15T12:00:00Z'), deps }), false, 'no daily run yet: no gap');
  await recordRun(s.data, { start: last, end: '2026-12-14T14:10:00.000Z', kind: 'daily', status: 'ok' });
  assert.equal(await dailyGap({ dataDir: s.data, config, nowMs: Date.parse('2026-12-15T19:00:00Z'), deps }), false, '29 hours');
  assert.equal(await dailyGap({ dataDir: s.data, config, nowMs: Date.parse('2026-12-15T21:00:00Z'), deps }), true, '31 hours');
  assert.equal(await dailyGap({ dataDir: s.data, config, nowMs: Date.parse('2026-12-15T22:00:00Z'), deps }), false, 'once per gap');
  assert.equal(posted.length, 1);
  assert.match(posted[0], /no daily run for 30 hours/);
  assert.equal(readFileSync(join(s.data, DAILY_GAP_MARKER), 'utf8').trim(), last);
  // Without push set up, or under manual automation, nothing is sent.
  assert.equal(await dailyGap({ dataDir: s.data, config: { automation: 'scheduled-discovery', outreach: { ping: 'off' } }, nowMs: Date.parse('2026-12-17T22:00:00Z'), deps }), false);
  assert.equal(await dailyGap({ dataDir: s.data, config: { ...config, automation: 'manual' }, nowMs: Date.parse('2026-12-17T22:00:00Z'), deps }), false);
  assert.ok(existsSync(join(s.data, DAILY_GAP_MARKER)));
});
