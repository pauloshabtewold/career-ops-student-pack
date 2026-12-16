// Round-2 review fixes (2026-12-15): Software Development Engineer titles are engineer contacts; the company website
// behind an ATS posting needs a domain label equal to the company key; a salary answered from the posted range gets its
// own check line in the apply summary; the Applied status-log line never runs into a last line with no newline; the
// LinkedIn follow-up fallback waits for outreach on; the invite release is outreach.invite_release_days (default 21) and
// the planner and budget.mjs agree; the ATS-relay rejection end to end through inbox; the interview-time proposal and its
// confirm; manual session start shows stale, set and proposal lines; the claim check runs with an injected runner; the
// student's own address is never an email sample; propose-only inbox runs keep their proposals. Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { contactKind } from '../../lib/shared/outreach-plan.mjs';
import { websiteDomain } from '../../lib/shared/email-address.mjs';
import { APPLIED_LOG_NOTE, appendAppliedLog } from '../../lib/shared/applied-row.mjs';
import { PROPOSALS_FILE, readProposals } from '../../lib/shared/inbox-proposals.mjs';
import { INVITE_RELEASE_DAYS, holdsCompany, oneActivePerCompany, releaseDaysOf } from '../../lib/outreach-state.mjs';
import { summaryLines } from '../../scripts/apply-gate.mjs';
import { outreachRefusal } from '../../scripts/budget.mjs';
import { outreachDrafts } from '../../scripts/outreach-drafts.mjs';
import { FOUND_FILE, FOUND_HEADER, outreachDay, planDay } from '../../scripts/outreach-day.mjs';
import { runAfterApply } from '../../scripts/after-apply.mjs';
import { main as inboxMain } from '../../scripts/inbox.mjs';
import { manualDue } from '../../scripts/session-start.mjs';
import { SAMPLES_FILE, harvestSamples } from '../../scripts/email-address.mjs';
import { resolvePaths } from '../../lib/paths.mjs';
import { serializeTsv } from '../../lib/tsv.mjs';
import { makeRoot } from '../helpers/script-harness.mjs';
import { contact, writeContacts } from '../helpers/outreach-harness.mjs';

const DAY_MS = 86400000;
const NOW = Date.parse('2026-12-03T16:00:00Z');
const HEAD = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n';

function root(t, config = '') {
  const r = makeRoot({ config });
  t.after(() => r.cleanup());
  return r;
}

test('r2fix 1: Software Development Engineer titles (II, in Test) and SDE are engineer contacts; a sales engineer is not', () => {
  for (const headline of ['Software Development Engineer', 'Software Development Engineer II', 'Software Development Engineer in Test', 'SDE II at Example Retail', 'SDE']) {
    assert.equal(contactKind({ headline, company: 'Example Retail' }), 'early-career-engineer', headline);
  }
  assert.equal(contactKind({ headline: 'Senior Software Development Engineer', company: 'Example Retail' }), 'senior-engineer', 'a senior engineer is a fallback lane after peers (round 3)');
  assert.equal(contactKind({ headline: 'Sales Engineer', company: 'Example Retail' }), null);
});

test('r2fix 2: the website domain label must equal the company key; no prefix, substring or fuzzy match', () => {
  assert.equal(websiteDomain('Partners: https://openai.com/about', 'Open Systems Inc'), null);
  assert.equal(websiteDomain('We use https://databricks.com and https://www.datadoghq.com', 'Data Corp'), null);
  assert.equal(websiteDomain('Visit www.snow.com', 'Snowflake'), null);
  assert.equal(websiteDomain('Member of https://robotics.org', 'Acme Robotics'), null);
  assert.equal(websiteDomain('Served by https://cloudflare.com', 'Cloud Kitchens'), null);
  assert.equal(websiteDomain('Learn more at https://www.snowflake.com/en/about', 'Snowflake'), 'snowflake.com');
  assert.equal(websiteDomain('https://www.snowflake.com', 'Snowflake Inc.'), 'snowflake.com', 'a legal suffix is dropped from the key');
  assert.equal(websiteDomain('https://open-systems.example', 'Open Systems Inc'), 'open-systems.example', 'every name word joined');
  assert.equal(websiteDomain('acme-careers.example', 'Acme', { listed: true }), 'acme-careers.example', 'a website listed for the company is taken as is');
});

test('r2fix 3: a salary answered from the posted range is its own check line, not an answer from rules or saved files', () => {
  const plan = { company: 'Example', role: 'Engineer', fields: [{ label: 'Desired salary', selector: '#sal', value: '$100,000 - $140,000', source: 'posted' }, { label: 'City', selector: '#city', value: 'Austin', source: 'profile' }] };
  const lines = summaryLines({ plan, read: { fields: [] } });
  assert.ok(lines.includes("- check: answered from the posting's range (no pay target on file): Desired salary"), lines.join('\n'));
  const files = lines.find((l) => l.startsWith('- answers from rules or your saved files:'));
  assert.doesNotMatch(files, /Desired salary/);
  assert.match(files, /City/);
  assert.ok(lines.indexOf("- check: answered from the posting's range (no pay target on file): Desired salary") < lines.indexOf('Submit?'));
  const none = summaryLines({ plan: { ...plan, fields: [plan.fields[1]] }, read: { fields: [] } });
  assert.ok(!none.some((l) => l.startsWith('- check: answered from')), 'no line without a posted-range answer');
});

test('r2fix 4: the Applied status-log line gets a newline first when the ledger lacks one; the file is only appended to', (t) => {
  const r = root(t);
  const tracker = join(r.data, 'applications.md');
  writeFileSync(tracker, HEAD);
  const log = join(r.data, 'status-log.tsv');
  writeFileSync(log, '3\t2026-12-01\tEvaluated\tApplied\tmanual\tnote');
  assert.equal(appendAppliedLog(tracker, 12, '2026-12-15'), true);
  assert.equal(readFileSync(log, 'utf8'), `3\t2026-12-01\tEvaluated\tApplied\tmanual\tnote\n12\t2026-12-15\t-\tApplied\tmanual\t${APPLIED_LOG_NOTE}\n`);
  assert.equal(appendAppliedLog(tracker, 13, '2026-12-15'), true);
  assert.equal(readFileSync(log, 'utf8').split('\n').filter(Boolean).length, 3, 'no blank line when the ledger already ends in one');
});

test('r2fix 5: the LinkedIn follow-up fallback is drafted only while outreach is on; at drafts or off it needs an address', async (t) => {
  for (const mode of ['on', 'drafts', 'off']) {
    const r = root(t, `switches:\n  outreach: "${mode}"\n`);
    writeContacts(r.data, [contact('2026-12-01', 'Acme Example', 'Contact Alpha', 'connect'), contact('2026-12-02', 'Acme Example', 'Contact Alpha', 'accepted')]);
    const f = { target: 'https://boards.greenhouse.io/acme/jobs/4000001', company: 'Acme Example', submitted: '2026-12-01' };
    const steps = [];
    const headless = async (o) => (steps.push(o.step), { text: o.step === 'outreach-verify' ? '{"unsupported": []}' : 'I would be glad to share more about my Python work if it helps.' });
    const res = await outreachDrafts({ paths: resolvePaths({ root: r.root, dataDir: r.data }), today: '2026-12-15', deps: { headless, state: { due: [], followups: [f] }, t6On: false, nowMs: Date.parse('2026-12-15T16:00:00Z') }, say: () => {} });
    if (mode === 'on') {
      assert.deepEqual(res.needsAddress, []);
      const batch = JSON.parse(readFileSync(join(r.data, 'batches', `${res.ids[0]}.json`), 'utf8'));
      assert.deepEqual(batch.items.map((i) => [i.action, i.channel, i.target]), [['application-follow-up', 'linkedin', 'Contact Alpha']]);
    } else {
      assert.deepEqual(res.needsAddress.map((n) => n.company), ['Acme Example'], mode);
      assert.deepEqual(res.ids, [], `${mode}: nothing batched`);
      assert.deepEqual(steps, [], `${mode}: no draft written`);
    }
  }
});

test('r2fix 6: the invite release is outreach.invite_release_days, 21 by default; the planner and budget.mjs agree at 7 and at 21', () => {
  assert.equal(INVITE_RELEASE_DAYS, 21);
  assert.equal(releaseDaysOf({}), 21);
  assert.equal(releaseDaysOf({ outreach: { invite_release_days: 7 } }), 7);
  assert.equal(releaseDaysOf({ outreach: { invite_release_days: 3 } }), 21, 'below the floor of 7 is ignored');
  const pending = { name: 'Pat Example', company: 'Co1 Example', connects: 1, lastConnect: NOW - 8 * DAY_MS, accepts: [], messages: [], nudges: [], replies: [], sheetAccepted: false };
  assert.equal(holdsCompany(pending, NOW), true, 'by default an 8-day invite holds the company');
  assert.equal(holdsCompany(pending, NOW, { releaseDays: 7 }), false);
  const queue = [{ company: 'Co1 Example', title: 'Software Engineering Intern', url: 'https://boards.greenhouse.io/co1/jobs/4000001' }];
  const found = [{ company: 'Co1 Example', name: 'Pat Example', headline: 'Software Engineer I', degree: '2', mutual: '1' }, { company: 'Co1 Example', name: 'Riley Next', headline: 'Software Engineer I', degree: '2', mutual: '1' }];
  const plan = (config) => planDay({ queue, found, records: [pending], config: { daily_target: 2, ...config }, nowMs: NOW, limits: { connect: 4, message: 10, email: 10 } }).jobs.map((j) => [j.contact.name, j.kind]);
  assert.deepEqual(plan({}), [], 'default: the pending invite still holds the company');
  assert.deepEqual(plan({ outreach: { invite_release_days: 7 } }), [['Riley Next', 'connect']]);
  const history = [{ ts: new Date(NOW - 8 * DAY_MS).toISOString(), date: '2026-11-25', action: 'linkedin.connect', target: 'Pat Example', company: 'Co1 Example', approval: '', detail: '' }];
  const check = (config) => outreachRefusal({ action: 'linkedin.connect', args: { target: 'Riley Next', company: 'Co1 Example' }, history, config: { timezone: 'America/Chicago', ...config }, now: new Date(NOW) });
  assert.match(check({}).reason, /already has an active contact \(Pat Example\)/, 'default: budget refuses the second contact');
  assert.equal(check({ outreach: { invite_release_days: 7 } }), null, 'at 7 budget passes the contact the planner drafted');
  const due = [{ name: 'Riley Next', company: 'Co1 Example', action: 'connect' }];
  assert.deepEqual(oneActivePerCompany(due, [pending], NOW), [], 'outreach-state due holds the company by default');
  assert.deepEqual(oneActivePerCompany(due, [pending], NOW, { releaseDays: 7 }), due);
});

async function inbox(r, messages, flags = []) {
  const input = join(r.root, 'msgs.json');
  writeFileSync(input, JSON.stringify(messages));
  const calls = [];
  const lines = [];
  const runner = async (argv) => (calls.push(argv), { code: 0, stdout: '', stderr: '' });
  const code = await inboxMain(['--backend', 'connector', '--input', input, '--root', r.root, '--data-dir', r.data, '--today', '2026-12-15', '--classify-outcomes', ...flags], { runner, classify: async () => 'rejection', assessmentDomains: [], out: (l) => lines.push(String(l)) });
  return { code, lines, sets: calls.filter((c) => c[0] === 'set-status.mjs') };
}
const RELAY = { id: 'g-1', from: 'Fabrikam Recruiting <no-reply@greenhouse.io>', subject: 'Your application to Fabrikam', snippet: 'Unfortunately we have decided to move forward with other candidates.', date: '2026-12-14T15:00:00.000Z' };
const appRow = (n, role, status) => `| ${n} | 2026-12-0${n} | Fabrikam | ${role} | 4.0/5 | ${status} | no | none | |\n`;

test('r2fix 7: an ATS-relayed rejection sets Rejected through inbox only when one tracker row is in play', async (t) => {
  const one = root(t);
  one.write('data/applications.md', HEAD + appRow(1, 'Data Intern', 'Applied'));
  const set = await inbox(one, [RELAY]);
  assert.equal(set.code, 0);
  assert.deepEqual(set.sets.map((c) => c.slice(0, 4)), [['set-status.mjs', '--row', '1', 'Rejected']], set.lines.join('\n'));
  assert.match(set.sets[0][5], /prior status Applied/);

  const closedToo = root(t);
  closedToo.write('data/applications.md', HEAD + appRow(1, 'Data Intern', 'Applied') + appRow(2, 'Analyst Intern', 'Rejected'));
  assert.deepEqual((await inbox(closedToo, [RELAY])).sets.map((c) => c[2]), ['1'], 'a closed row is not in play');

  const two = root(t);
  two.write('data/applications.md', HEAD + appRow(1, 'Data Intern', 'Applied') + appRow(2, 'Analyst Intern', 'Applied'));
  const held = await inbox(two, [RELAY]);
  assert.deepEqual(held.sets, [], 'two open rows: no status set');
  assert.ok(held.lines.some((l) => /^- g-1 Fabrikam: .*looks like Rejected/.test(l)), held.lines.join('\n'));
  assert.equal(readProposals(join(two.data, PROPOSALS_FILE)).filter((p) => p.state === 'open' && p.status === 'Rejected').length, 1);

  const unnamed = root(t);
  unnamed.write('data/applications.md', HEAD + appRow(1, 'Data Intern', 'Applied'));
  const quiet = await inbox(unnamed, [{ ...RELAY, from: 'no-reply@greenhouse.io', subject: 'Your application' }]);
  assert.deepEqual(quiet.sets, [], 'a relay that names no company sets nothing');
});

test('r2fix 7: a propose-only inbox run keeps its proposals; a dry run keeps none', async (t) => {
  const r = root(t);
  r.write('data/applications.md', HEAD + appRow(1, 'Data Intern', 'Applied'));
  const res = await inbox(r, [RELAY], ['--propose-only']);
  assert.deepEqual(res.sets, []);
  assert.deepEqual(readProposals(join(r.data, PROPOSALS_FILE)).map((p) => [p.company, p.status, p.num]), [['Fabrikam', 'Rejected', '1']], res.lines.join('\n'));
  const dry = root(t);
  dry.write('data/applications.md', HEAD + appRow(1, 'Data Intern', 'Applied'));
  await inbox(dry, [RELAY], ['--dry-run']);
  assert.equal(existsSync(join(dry.data, PROPOSALS_FILE)), false);
});

test('r2fix 7: an interview time read from later mail waits as a proposal; confirm books it once', async (t) => {
  const r = root(t);
  r.write('data/applications.md', `${HEAD}| 1 | 2026-12-01 | Contoso | SWE Intern | 4.0/5 | Interview | - | - | |\n`);
  const opts = { root: r.root, dataDir: r.data, today: '2026-12-15', say: () => {}, runner: async () => ({ code: 0, stdout: '', stderr: '' }) };
  await runAfterApply('invite', { company: 'Contoso', role: 'SWE Intern', text: 'We would like to invite you to a technical interview.' }, opts);
  const time = await runAfterApply('interview-time', { company: 'Contoso', text: 'Your interview is confirmed for December 18 at 2:00 PM.' }, opts);
  assert.match(time.lines[0], /^proposal: interview Contoso, SWE Intern at 2026-12-18 14:00 .*say "confirm"/);
  assert.equal(time.events.length, 0, 'nothing booked before confirm');
  const store = () => JSON.parse(readFileSync(join(r.data, 'after-apply.json'), 'utf8'));
  assert.equal(store().pendingInterviews.length, 1);
  const confirmed = await runAfterApply('confirm', {}, opts);
  assert.match(confirmed.lines[0], /^interview: Contoso on Friday, December 18, 2:00 PM/);
  assert.equal(confirmed.events.length, 1);
  assert.deepEqual(store().pendingInterviews, []);
  assert.deepEqual(store().interviews.map((i) => [i.state, i.at]), [['scheduled', '2026-12-18T20:00:00.000Z']]);
  assert.deepEqual((await runAfterApply('confirm', {}, opts)).lines, ['confirm: no pending interview to confirm']);
});

test('r2fix 8: a manual session start shows stale close-outs, set lines and proposals as they are, after the due-today line', async (t) => {
  const r = root(t);
  const due = async () => ({ lines: ['today: oa Contoso due today', 'stale: Northwind, Analyst closed as Rejected, ghosted (Applied 46 days)', 'set: #4 Rejected', 'proposal: open ab12cd34 Fabrikam | #3 | Rejected (since 2026-12-14): ATS relay; accept: node scripts/inbox.mjs accept ab12cd34, or node scripts/inbox.mjs dismiss ab12cd34', 'reminder: not shown here'] });
  const lines = await manualDue({ root: r.root, dataDir: r.data, config: { timezone: 'America/Chicago' }, due, nowMs: Date.parse('2026-12-15T12:00:00Z') });
  assert.deepEqual(lines, [
    'due today: 1 (oa Contoso due today); say "daily run" for the full list',
    'stale: Northwind, Analyst closed as Rejected, ghosted (Applied 46 days)',
    'set: #4 Rejected',
    'proposal: open ab12cd34 Fabrikam | #3 | Rejected (since 2026-12-14): ATS relay; accept: node scripts/inbox.mjs accept ab12cd34, or node scripts/inbox.mjs dismiss ab12cd34',
  ]);
});

const CV = '# Sam Placeholder\n\nState University, B.S. Computer Science, 2027\n\n## Experience\n\n### Example Labs\n**Software Engineering Intern**\nJune 2026 - August 2026\n- Built a Python service that cut report time by 40 percent\n';
const SAME_DAY = 'I applied today for the Software Engineering Intern role. What do you enjoy most about the team?';

test('r2fix 10: with an injected runner and no verify the claim check still runs; verify false turns it off', async (t) => {
  for (const verify of [undefined, false]) {
    const r = root(t, 'daily_target: 2\noutreach:\n  school: "State University"\n');
    r.write('cv.md', CV);
    writeFileSync(join(r.data, FOUND_FILE), serializeTsv(FOUND_HEADER, [{ found: '2026-12-03', company: 'Co1 Example', name: 'Morgan Mock', headline: 'Software Engineer I', degree: '1', mutual: '3', email: '', email_source: '', profile_url: '', timezone: '', source: 'known' }]));
    const queue = [{ company: 'Co1 Example', title: 'Software Engineering Intern', url: 'https://boards.greenhouse.io/co1/jobs/4000001' }];
    const steps = [];
    const headless = async ({ prompt, step }) => {
      steps.push(step);
      if (step === 'outreach-verify') return { text: '{"unsupported": []}' };
      return { text: JSON.stringify({ drafts: [...prompt.matchAll(/- id (\d+): (linkedin|email) (\S+)/g)].map(([, id]) => ({ id, subject: '', body: SAME_DAY })) }) };
    };
    const paths = { root: r.root, dataDir: r.data, configDir: join(r.root, 'config'), packRoot: '' };
    await outreachDay({ paths, today: '2026-12-03', deps: { queue, headless, nowMs: NOW, email: { resolveMx: async () => [], env: {} }, lessons: '', ...(verify === false ? { verify } : {}) }, say: () => {} });
    if (verify === false) assert.ok(!steps.includes('outreach-verify'), steps.join(','));
    else assert.ok(steps.includes('outreach-verify'), `the claim check ran through the injected runner: ${steps.join(',')}`);
  }
});

test("r2fix 10: the student's own address is never kept as an email sample", async (t) => {
  const r = root(t);
  const paths = { root: r.root, dataDir: r.data };
  const text = 'Sam Placeholder <sam.placeholder@example.com>\nRiley Sample <riley.sample@example.com>';
  assert.equal(await harvestSamples({ paths, text, source: 'inbox', today: '2026-12-15', own: ['Sam.Placeholder@example.com', undefined] }), 1);
  const saved = readFileSync(join(r.data, SAMPLES_FILE), 'utf8');
  assert.match(saved, /riley\.sample@example\.com/);
  assert.doesNotMatch(saved, /sam\.placeholder/);
});
