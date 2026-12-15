// Fix-all 2026-12-08, group G1 (pack side): ISS-01 the apply gate accepts the Lever and Ashby form route, ISS-03 a Claude
// result marked is_error is a failed call, DIF-029 the zone chain config, then profile, then machine, and DIF-011 the
// shared posting key. Synthetic plans, reads and people only; no browser, network or agent CLI runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { main as gateMain } from '../../scripts/apply-gate.mjs';
import { planRow } from '../../scripts/fill-plan.mjs';
import { FOUND_FILE, FOUND_HEADER, outreachDay } from '../../scripts/outreach-day.mjs';
import { main as replyWatchMain } from '../../scripts/reply-watch.mjs';
import { runHealthLines } from '../../scripts/daily.mjs';
import { writeBatches } from '../../lib/batch-file.mjs';
import { createClock } from '../../lib/clock.mjs';
import { loadStudentConfig } from '../../lib/config.mjs';
import { HeadlessError, runHeadless } from '../../lib/headless.mjs';
import { serializeTsv } from '../../lib/tsv.mjs';
import { urlKey } from '../../lib/url-key.mjs';
import { formUrlOf } from '../../lib/shared/form-url.mjs';
import { localDay, pickZone } from '../../lib/shared/local-day.mjs';
import { makeRoot } from '../helpers/script-harness.mjs';

const ENV = { CAREER_OPS_SCHEDULED: '', CAREER_OPS_HEADLESS: '' };
const LEVER = 'https://jobs.lever.co/examplerobotics/0a1b2c3d-1111-2222-3333-444455556666';
const ASHBY = 'https://jobs.ashbyhq.com/examplelabs/9f8e7d6c-aaaa-bbbb-cccc-ddddeeeeffff';
const GREENHOUSE = 'https://boards.greenhouse.io/examplerobotics/jobs/8101';

// One batch item with a one-field plan at `url`; tab is written only when given, as fill-plan did before ISS-01.
function gateSetup(url, { tab } = {}) {
  const r = makeRoot();
  const [id] = writeBatches(r.data, { date: '2026-12-08', kind: 'apply', items: [{ company: 'Example Robotics', role: 'Software Engineering Intern', score: 4.2, preview: 'Fake preview.', link: url }] });
  mkdirSync(join(r.data, 'fill-plans', id), { recursive: true });
  writeFileSync(join(r.data, 'fill-plans', id, '1.json'), JSON.stringify({
    batchId: id, item: 1, url, link: url, ...(tab ? { tab: { url: tab } } : {}), company: 'Example Robotics', role: 'Software Engineering Intern', score: 4.2,
    fields: [{ selector: '#name', label: 'Full name', kind: 'text', value: 'Jordan Testwell', source: 'profile:candidate.full_name' }],
  }));
  const readFile = join(r.root, 'read.json');
  const record = async (pageUrl) => {
    writeFileSync(readFile, JSON.stringify({ url: pageUrl, fields: [{ selector: '#name', label: 'Full name', type: 'text', required: true, value: 'Jordan Testwell' }] }));
    const lines = [];
    const code = await gateMain(['record', '--batch-id', id, '--item', '1', '--read', readFile, '--root', r.root, '--data-dir', r.data], { say: (l) => lines.push(String(l)), env: ENV });
    return { code, text: lines.join('\n') };
  };
  return { r, record };
}

test('ISS-01 a read at the Lever /apply route of a plan with tab.url passes apply-gate record', async () => {
  const g = gateSetup(LEVER, { tab: formUrlOf(LEVER) });
  try {
    const res = await g.record(`${LEVER}/apply`);
    assert.equal(res.code, 0, res.text);
    assert.doesNotMatch(res.text, /not the form of this item/);
  } finally {
    g.r.cleanup();
  }
});

test('ISS-01 fill-plan writes plan.tab.url as the Ashby /application URL for an Ashby posting', async () => {
  const r = makeRoot();
  try {
    const plan = await planRow({ url: ASHBY, company: 'Example Labs', title: 'Software Engineering Intern', jobText: 'Fake posting text.' }, {
      root: r.root, dataDir: r.data, today: '2026-12-08', answers: {}, candidate: {}, cv: '', form: { url: ASHBY, fields: [], form: '#app', submit: null },
    });
    assert.deepEqual(plan.tab, { url: `${ASHBY}/application` });
    assert.equal(plan.url, ASHBY, 'the posting URL stays the plan url');
  } finally {
    r.cleanup();
  }
});

test('ISS-01 a plan saved with no tab field passes a read taken at formUrlOf(plan.url)', async () => {
  const g = gateSetup(LEVER);
  try {
    const res = await g.record(formUrlOf(LEVER));
    assert.equal(res.code, 0, res.text);
  } finally {
    g.r.cleanup();
  }
});

test("ISS-01 a read from another company's Lever form on the same host is refused and names the expected form URL", async () => {
  const g = gateSetup(LEVER, { tab: formUrlOf(LEVER) });
  try {
    const res = await g.record('https://jobs.lever.co/othercompany/9999/apply');
    assert.notEqual(res.code, 0);
    assert.match(res.text, /not the form of this item/);
    assert.ok(res.text.includes(`expected ${LEVER}/apply`), res.text);
  } finally {
    g.r.cleanup();
  }
});

test('ISS-01 keep: a Greenhouse plan read at its posting URL keeps passing apply-gate record', async () => {
  const g = gateSetup(GREENHOUSE, { tab: GREENHOUSE });
  try {
    const res = await g.record(GREENHOUSE);
    assert.equal(res.code, 0, res.text);
  } finally {
    g.r.cleanup();
  }
});

test('ISS-03 a Claude result with is_error true makes runHeadless throw and the usage ledger logs the call as failed', async () => {
  const r = makeRoot();
  try {
    const stdout = JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: 'Claude AI usage limit reached|1765000000', usage: { input_tokens: 12, output_tokens: 0 } });
    await assert.rejects(
      runHeadless({ agent: 'claude', model: 'sonnet', prompt: 'Fake prompt.', step: 'triage', feature: 'M1', dataDir: r.data, date: '2026-12-08', runner: () => stdout, agentPath: '/fake/bin/claude', platform: 'darwin' }),
      (err) => err instanceof HeadlessError && /reported an error: Claude AI usage limit reached/.test(err.message),
    );
    const ledger = readFileSync(join(r.data, 'usage-ledger.tsv'), 'utf8').trim().split('\n');
    assert.equal(ledger.length, 2, 'header plus one row');
    assert.match(ledger[1], /\(failed\)/);
    assert.match(ledger[1], /\t12\t/, 'the usage the failed call reported is kept');
  } finally {
    r.cleanup();
  }
});

test('ISS-03 keep: a normal result returns its text', async () => {
  const stdout = JSON.stringify({ type: 'result', is_error: false, result: 'Fake answer.', usage: { input_tokens: 1, output_tokens: 1 } });
  const res = await runHeadless({ agent: 'claude', model: 'sonnet', prompt: 'Fake prompt.', step: 'triage', feature: 'M1', runner: () => stdout, agentPath: '/fake/bin/claude', platform: 'darwin' });
  assert.equal(res.text, 'Fake answer.');
});

// A root whose student.yml has no timezone and whose profile.yml gives `profileZone`.
function zoneRoot(profileZone, config = '') {
  const r = makeRoot();
  r.write('config/student.yml', config);
  if (profileZone !== undefined) r.write('config/profile.yml', `location:\n  timezone: "${profileZone}"\n`);
  return r;
}

test('DIF-029 localDay picks the configured zone, then the profile zone through the alias table, then the machine zone', () => {
  assert.equal(pickZone({ configured: 'America/New_York', profile: 'PT', machine: 'UTC' }), 'America/New_York');
  assert.equal(pickZone({ configured: '', profile: 'PT', machine: 'UTC' }), 'America/Los_Angeles');
  assert.equal(pickZone({ configured: '', profile: 'not a zone', machine: 'Europe/Berlin' }), 'Europe/Berlin');
  assert.equal(localDay(new Date('2026-12-09T01:30:00Z'), 'America/Los_Angeles'), '2026-12-08', '17:30 Pacific is still the 8th');
});

test('DIF-029 loadStudentConfig resolves the profile zone when the config has none, and leaves student.yml as it was', async () => {
  const r = zoneRoot('PT', 'daily_target: 2\n');
  try {
    const cfg = await loadStudentConfig({ root: r.root });
    assert.equal(cfg.timezone, 'America/Los_Angeles');
    assert.equal(createClock({ timezone: cfg.timezone }).timeZone, 'America/Los_Angeles', 'the clock run-health labels read');
    assert.equal(r.read('config/student.yml'), 'daily_target: 2\n', 'the resolved zone is never written back');
    const own = zoneRoot('PT', 'timezone: America/Chicago\n');
    assert.equal((await loadStudentConfig({ root: own.root })).timezone, 'America/Chicago', 'the configured zone wins');
    own.cleanup();
    const none = zoneRoot(undefined, '');
    assert.equal((await loadStudentConfig({ root: none.root })).timezone, '', 'no zone anywhere: the clock takes the machine zone');
    none.cleanup();
  } finally {
    r.cleanup();
  }
});

test('DIF-029 daily run-health labels use the profile zone when the config has none, not UTC', async () => {
  const r = zoneRoot('PT', 'daily_target: 2\n');
  try {
    const config = await loadStudentConfig({ root: r.root });
    // A daily run that last finished 03:00 UTC on the 8th (7:00 PM Pacific on the 7th), judged two days later.
    r.write('data/student-runs.tsv', 'start\tend\tkind\tstatus\n2026-12-08T03:00:00Z\t2026-12-08T03:10:00Z\tdaily\tok\n');
    const lines = await runHealthLines({ dataDir: r.data, config, nowMs: Date.parse('2026-12-10T12:00:00Z') });
    const stale = lines.find((l) => l.includes('No daily run has finished since'));
    assert.ok(stale, `a stale-daily line: ${lines.join(' / ')}`);
    assert.match(stale, /Dec 7, 7:00\s?PM/, 'the time is shown in Pacific time');
    assert.doesNotMatch(stale, /Dec 8, 3:00\s?AM/, 'not in UTC');
  } finally {
    r.cleanup();
  }
});

test('DIF-029 reply-watch offers call times in the profile zone when the config has no zone', async () => {
  const r = zoneRoot('PT', 'outreach:\n  school: "State University"\n');
  try {
    r.write('cv.md', '# Sam Placeholder\n\n- Built a Python service that cut report time by 40 percent\n');
    writeFileSync(join(r.data, 'action-log.tsv'), serializeTsv(['ts', 'date', 'session', 'action', 'target', 'company', 'approval', 'detail'], [
      { ts: '2026-12-01T15:00:00Z', date: '2026-12-01', session: 's', action: 'gmail.send', target: 'Riley Sample', company: 'Example Robotics', approval: 'send all', detail: 'email=riley.sample@example.com;batch=b1;item=1' },
    ]));
    const input = join(r.root, 'inbox.json');
    writeFileSync(input, JSON.stringify([{ id: 'm1', ts: '2026-12-03T14:00:00Z', from: 'Riley Sample <riley.sample@example.com>', subject: 'Re: hello', text: 'Happy to chat! Want to hop on a quick call next week?' }]));
    const headless = async () => ({ text: JSON.stringify({ drafts: [{ id: '1', subject: 'Re: thanks', body: 'Thank you so much for writing back. A short call next week would be great, and I can work around your schedule.' }] }) });
    const lines = [];
    const code = await replyWatchMain(['poll', '--input', input, '--root', r.root, '--data-dir', r.data, '--today', '2026-12-03'], { verify: false, say: (l) => lines.push(l), nowFn: () => new Date('2026-12-03T15:00:00Z'), headless });
    assert.equal(code, 0, lines.join('\n'));
    const batch = JSON.parse(readFileSync(join(r.data, 'batches', '2026-12-03-outreach-1.json'), 'utf8'));
    assert.match(batch.items[0].preview, /Times to offer \(America\/Los_Angeles\)/);
  } finally {
    r.cleanup();
  }
});

test('DIF-029 outreach-day schedules a recruiter email at 08:30 in the profile zone when the config has no zone', async () => {
  const r = zoneRoot('PT', 'daily_target: 2\noutreach:\n  school: "State University"\n  linkedin_url: "https://www.linkedin.com/in/sam-placeholder"\n');
  try {
    r.write('cv.md', '# Sam Placeholder\n\nState University, B.S. Computer Science, 2027\n\n## Experience\n\n### Example Labs\n**Software Engineering Intern**\nJune 2026 - August 2026\n- Built a Python service that cut report time by 40 percent\n');
    writeFileSync(join(r.data, FOUND_FILE), serializeTsv(FOUND_HEADER, [{ found: '2026-12-03', company: 'Co1 Example', name: 'Riley Sample', headline: 'University Recruiter at Co1 Example', degree: '2', mutual: '3', email: 'riley.sample@co1.example.com', email_source: 'posting', profile_url: '', timezone: '', source: 'linkedin' }]));
    const queue = [{ company: 'Co1 Example', title: 'Software Engineering Intern', url: 'https://boards.greenhouse.io/co1/jobs/4000001' }];
    const headless = async ({ prompt }) => ({ text: JSON.stringify({ drafts: [...prompt.matchAll(/- id (\d+): (linkedin|email) (\S+)/g)].map(([, id]) => ({ id, subject: 'State University student, Software Engineering Intern', body: 'I am a computer science student at State University, and I am applying for the Software Engineering Intern role, job id 4000001. Last summer at Example Labs I built a Python service that cut report time by 40 percent, and I would like to bring that kind of work to your team. Could you tell me what the team looks for in interns, or whether there is a good time for a short call this month?' })) }) });
    const paths = { root: r.root, dataDir: r.data, configDir: join(r.root, 'config'), packRoot: '' };
    const email = { resolveMx: async () => [{ exchange: 'mx.example.com', priority: 10 }], env: {} };
    const res = await outreachDay({ paths, today: '2026-12-03', deps: { verify: false, queue, headless, nowMs: Date.parse('2026-12-03T14:00:00Z'), email, lessons: '' }, say: () => {} });
    const riley = res.items.find((it) => it.target === 'Riley Sample');
    assert.ok(riley, JSON.stringify(res.items));
    assert.equal(riley.not_before, '2026-12-03T16:30:00.000Z', '08:30 Pacific, not 08:30 UTC');
  } finally {
    r.cleanup();
  }
});

test('DIF-011 two postings that differ only by a query job id keep two keys while trk, refId, trackingId and lever-origin are dropped', () => {
  assert.notEqual(urlKey('https://careers.example.com/job?jobId=101'), urlKey('https://careers.example.com/job?jobId=102'));
  const base = 'https://jobs.lever.co/examplerobotics/0a1b2c3d';
  for (const p of ['trk=feed', 'refId=abc', 'trackingId=xyz', 'lever-origin=applied']) assert.equal(urlKey(`${base}?${p}`), urlKey(base), p);
  assert.equal(urlKey('https://Jobs.Apple.com/en-us/details/1/x/?a=1'), 'https://jobs.apple.com/en-us/details/1/x?a=1');
});

test('DIF-011 lib/url-key.mjs and lib/shared/url-key.mjs give one key', async () => {
  const shared = await import('../../lib/shared/url-key.mjs');
  const url = 'https://boards.greenhouse.io/x/jobs/1?gh_jid=1&utm_source=feed';
  assert.equal(urlKey(url), shared.urlKey(url));
  assert.equal(urlKey(url), 'https://boards.greenhouse.io/x/jobs/1?gh_jid=1', 'the posting id stays, the tracking parameter goes');
});
