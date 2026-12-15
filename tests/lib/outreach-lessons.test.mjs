// SYNTHETIC FIXTURE: placeholder people, companies and threads only.
// Weekly outreach lessons (decisions 34(b)): the weekly trigger, plain-code rates with no model, one call over only new
// or changed threads (at most 12), no call when nothing is new, the 'outreach-lessons' ledger row, the off switch, and
// lessons read into the drafting prefix only, never into the verifier's prompt or its known-true block. Every model call
// goes through a fake runner; no real agent is reached.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runHeadless } from '../../lib/headless.mjs';
import { LESSONS_FILE, MAX_THREADS, STATE_FILE, STYLES_FILE, lessonsDue, outreachStats, readActiveStyles, readLessons, readStyles, recordStyles, statsLines, styleStats, weeklyLessons } from '../../lib/outreach-lessons.mjs';
import { STYLE_IDS } from '../../lib/shared/outreach-text.mjs';
import { archiveMessage } from '../../lib/thread-archive.mjs';
import { read as readLedger } from '../../lib/usage-ledger.mjs';
import { makeRoot } from '../helpers/script-harness.mjs';
import { blockIn, knownIn, roundFor, ALICE, APP } from '../helpers/outreach-verify-harness.mjs';

const SUNDAY = '2026-11-22';
const ts = (date, hh = '15') => `${date}T${hh}:00:00.000Z`;
const act = (action, target, company, date, detail = '') => ({ ts: ts(date), date, session: 's1', action, target, company, approval: '', detail });

// A fake claude runner behind the real runHeadless, so the ledger row is the one runHeadless writes.
function fakeHeadless(reply = '- Short openers with one question got more replies.\n- Follow up once after five days.') {
  const calls = [];
  const headless = (opts) => runHeadless({ ...opts, agentPath: '/fake/claude', platform: 'linux', runner: (cmd, args, o) => {
    calls.push({ prompt: String(o.input ?? ''), step: opts.step });
    return JSON.stringify({ result: reply, usage: { input_tokens: 900, output_tokens: 40 }, modelUsage: { 'claude-sonnet': {} } });
  } });
  return { headless, calls };
}

function threads(r, n, { from = 1 } = {}) {
  for (let i = from; i < from + n; i++) {
    archiveMessage(r.data, { name: `Contact ${i}`, company: `Company ${i} Example`, direction: 'sent', channel: 'linkedin', text: `Hello ${i}, short opener with one question?`, ts: ts('2026-11-10') });
    if (i % 2) archiveMessage(r.data, { name: `Contact ${i}`, company: `Company ${i} Example`, direction: 'received', channel: 'linkedin', text: 'Thanks, happy to chat.', ts: ts('2026-11-11') });
  }
}

const run = (r, opts) => weeklyLessons({ dataDir: r.data, root: r.root, today: SUNDAY, agent: 'claude', ...opts });

test('the lessons run on a Sunday, or on the first run after a missed Sunday, and once only', () => {
  assert.equal(lessonsDue(SUNDAY, null), true, 'a first run is due');
  assert.equal(lessonsDue(SUNDAY, '2026-11-15'), true, 'the Sunday run is due');
  assert.equal(lessonsDue(SUNDAY, SUNDAY), false, 'not twice on one Sunday');
  assert.equal(lessonsDue('2026-11-24', SUNDAY), false, 'not on the Tuesday after a Sunday run');
  assert.equal(lessonsDue('2026-11-24', '2026-11-20'), true, 'the Tuesday after a missed Sunday is due');
  assert.equal(lessonsDue('2026-11-20', '2026-11-15'), false, 'a weekday with no missed Sunday is not due');
});

test('reply and referral rates per opener and follow-up kind come from plain code with no model call', () => {
  const rows = [
    act('linkedin.connect', 'Ann A', 'Acme Example', '2026-11-01', 'note=120'),
    act('linkedin.reply', 'Ann A', 'Acme Example', '2026-11-03'),
    act('linkedin.connect', 'Ben B', 'Globex Example', '2026-11-01'),
    act('linkedin.message', 'Cat C', 'Initech Example', '2026-11-01'),
    act('linkedin.nudge', 'Cat C', 'Initech Example', '2026-11-07'),
    act('linkedin.reply', 'Cat C', 'Initech Example', '2026-11-08'),
    act('gmail.send', 'Hiring team', 'Umbrella Example', '2026-11-02', 'followup=1'),
  ];
  const stats = outreachStats({ actionRows: rows, contactRows: [{ name: 'Ann A', company: 'Acme Example', stage: 'referred' }] });
  assert.deepEqual(stats.openers['connect with note'], { sent: 1, replied: 1, referred: 1 });
  assert.deepEqual(stats.openers['connect without note'], { sent: 1, replied: 0, referred: 0 });
  assert.deepEqual(stats.openers['linkedin message'], { sent: 1, replied: 1, referred: 0 });
  assert.deepEqual(stats.followups['linkedin follow-up'], { sent: 1, replied: 1 });
  assert.equal(stats.openers.email, undefined, 'an application follow-up is apply-side and not counted');
  assert.match(statsLines(stats).join('\n'), /connect with note: 1 sent, 1 replied \(100%\), 1 referral\(s\) \(100%\)/);
});

test('one call reads only the new threads, at most 12, and writes the lessons file and an outreach-lessons ledger row', async () => {
  const r = makeRoot();
  try {
    threads(r, 15);
    const { headless, calls } = fakeHeadless();
    const res = await run(r, { headless });
    assert.equal(calls.length, 1, 'one model call');
    assert.equal(res.threads, MAX_THREADS);
    assert.equal((calls[0].prompt.match(/<<<THREAD-[0-9a-f]+>>>/g) ?? []).length, MAX_THREADS, 'at most 12 threads in the call');
    assert.ok(!calls[0].prompt.includes('# Thread:'), 'threads are trimmed to the messages');
    const ledger = await readLedger(r.data);
    assert.deepEqual(ledger.filter((row) => row.step === 'outreach-lessons').map((row) => [row.feature, row.input, row.output]), [['G4', '900', '40']]);
    assert.match(readFileSync(join(r.data, LESSONS_FILE), 'utf8'), /## Rates[\s\S]*## Lessons\n- Short openers/);
    assert.match(readLessons(r.data), /^- Short openers with one question got more replies\.\n- Follow up once/);

    // The next week reads only the 3 threads left over plus one already read that changed.
    const read = Number(/Hello (\d+),/.exec(calls[0].prompt)[1]);
    archiveMessage(r.data, { name: `Contact ${read}`, company: `Company ${read} Example`, direction: 'received', channel: 'linkedin', text: 'Can you send your resume?', ts: ts('2026-11-25') });
    const next = fakeHeadless();
    await weeklyLessons({ dataDir: r.data, root: r.root, today: '2026-11-29', headless: next.headless });
    assert.equal(next.calls.length, 1);
    assert.equal((next.calls[0].prompt.match(/<<<THREAD-[0-9a-f]+>>>/g) ?? []).length, 4, 'only the new and changed threads');
  } finally {
    r.cleanup();
  }
});

test('with no new or changed thread there is no call; the rates are still updated', async () => {
  const r = makeRoot();
  try {
    threads(r, 2);
    const first = fakeHeadless();
    await run(r, { headless: first.headless });
    assert.equal(first.calls.length, 1);
    const again = fakeHeadless();
    const res = await weeklyLessons({ dataDir: r.data, root: r.root, today: '2026-11-29', headless: again.headless });
    assert.equal(again.calls.length, 0, 'nothing new: no model call');
    assert.equal(res.called, false);
    assert.match(res.line, /no model call/);
    assert.match(readLessons(r.data), /Short openers/, 'the earlier lessons stay');
    const empty = makeRoot();
    try {
      const none = fakeHeadless();
      await run(empty, { headless: none.headless });
      assert.equal(none.calls.length, 0, 'no threads at all: no call');
    } finally {
      empty.cleanup();
    }
  } finally {
    r.cleanup();
  }
});

test('outreach_lessons: off in config/levers.yml makes no call and writes no lessons', async () => {
  const r = makeRoot();
  try {
    threads(r, 3);
    r.write('config/levers.yml', 'outreach_lessons: off\n');
    const { headless, calls } = fakeHeadless();
    const res = await run(r, { headless });
    assert.equal(calls.length, 0);
    assert.equal(res.ran, false);
    assert.equal(existsSync(join(r.data, LESSONS_FILE)), false);
  } finally {
    r.cleanup();
  }
});

test('the lessons reach the drafting prompt prefix only, never the verifier prompt or its known-true block', async () => {
  const lessons = '## Lessons\n- Keep openers under three sentences and ask one question.\n';
  for (const job of [ALICE, APP]) {
    const out = await roundFor(job, { drafts: ['I would like to hear how your team works.'], extraFiles: { [`data/${LESSONS_FILE}`]: `# Outreach lessons\n\n${lessons}` } });
    assert.ok(out.drafting.length >= 1 && out.verifies.length >= 1, `${job.action}: drafted and verified`);
    for (const d of out.drafting) {
      const block = blockIn(d.prompt, 'LESSONS');
      assert.match(block ?? '', /Keep openers under three sentences/, `${job.action}: the drafting prompt holds the lessons`);
      assert.ok(d.prompt.indexOf('<<<LESSONS-') < d.prompt.indexOf('RESUME (cv.md'), 'the lessons sit in the fixed prefix, before the resume');
    }
    for (const v of out.verifies) {
      assert.ok(!/Keep openers under three sentences|STYLE LESSONS/.test(v.prompt), `${job.action}: the verifier never sees the lessons`);
      assert.ok(!/Keep openers/.test(knownIn(v.prompt) ?? ''), 'the known-true block never holds a lesson');
    }
  }
});

// Conversation styles: 15 contacts per style first messaged 30 days before SUNDAY; replied is how many of them answered.
const STYLE_START = '2026-10-23';
function styledFixture(r, replied = { 'warm-direct': 8, 'short-call': 1, 'long-rapport': 7, 'common-ground': 6 }) {
  mkdirSync(join(r.data, 'outreach'), { recursive: true });
  const ledger = ['date\tname\tcompany\tstyle'];
  const actionRows = [];
  for (const style of STYLE_IDS) {
    for (let i = 1; i <= 15; i++) {
      const name = `Contact ${style} ${i}`;
      const company = `Co ${style} ${i} Example`;
      ledger.push(`${STYLE_START}\t${name}\t${company}\t${style}`);
      actionRows.push(act('linkedin.message', name, company, STYLE_START));
      if (i <= replied[style]) actionRows.push(act('linkedin.reply', name, company, '2026-10-25'));
    }
  }
  r.write(`data/${STYLES_FILE}`, `${ledger.join('\n')}\n`);
  return { actionRows, contactRows: [] };
}
const stateOf = (r) => JSON.parse(r.read(`data/${STATE_FILE}`));

// M-002-S3
// Round 2 replaces PD-013 (every style active) with a two-arm tournament: two styles are active at a time, the winner on
// reply rate stays and the loser returns to the waiting pool for a later turn; no style is ever removed for good for one
// student.
test('M-002-S3-gprg a styles ledger adds a Styles section before Lessons, runs a two-arm test and adds a styles summary; readLessons stays lessons only', async () => {
  const r = makeRoot();
  try {
    // Round 4: at 15 accepted per arm a 2x reply-rate gap decides early (STYLE_EARLY_*), so the arms here are within it.
    const { actionRows, contactRows } = styledFixture(r, { 'warm-direct': 8, 'short-call': 5, 'long-rapport': 7, 'common-ground': 6 });
    r.write(`data/${LESSONS_FILE}`, '# Outreach lessons (2026-11-15)\n\n## Lessons\n- Keep openers short.\n');
    const { headless, calls } = fakeHeadless();
    const res = await run(r, { headless, actionRows, contactRows });
    assert.equal(calls.length, 0, 'no thread: no model call');
    const text = r.read(`data/${LESSONS_FILE}`);
    assert.ok(text.indexOf('## Styles') >= 0 && text.indexOf('## Styles') < text.indexOf('## Lessons'), text);
    assert.match(text, /^- short-call: 15 reached, 15 accepted, 5 replied \(33% of accepted\), 0 asked, 0 referred \(0%\); in test$/m);
    assert.match(text, /^- warm-direct: 15 reached, 15 accepted, 8 replied \(53% of accepted\), 0 asked, 0 referred \(0%\); in test$/m);
    assert.match(text, /^- long-rapport: .*; waiting$/m, 'a style outside the two arms waits its turn');
    assert.equal(readLessons(r.data), '- Keep openers short.', 'no style line reaches the drafting prompt');
    assert.deepEqual(stateOf(r).styles, { active: STYLE_IDS.slice(0, 2), retired: [], decided: SUNDAY, metric: null });
    assert.deepEqual(readActiveStyles(r.data), STYLE_IDS.slice(0, 2));
    assert.match(res.line, /; styles: test warm-direct vs short-call; it decides at 30 accepted contacts per arm and 21 days \(warm-direct 15\/30, short-call 15\/30\)$/);
  } finally {
    r.cleanup();
  }
});

// M-002-S3: before 21 days the summary says narrowing waits and every style stays in rotation.
test('M-002-S3-gprg before three weeks the styles summary keeps the two arms and counts accepted contacts per arm', async () => {
  const r = makeRoot();
  try {
    mkdirSync(join(r.data, 'outreach'), { recursive: true });
    r.write(`data/${STYLES_FILE}`, 'date\tname\tcompany\tstyle\n2026-11-15\tAvery Example\tCo1 Example\tcommon-ground\n');
    const res = await run(r, { headless: fakeHeadless().headless, actionRows: [act('linkedin.message', 'Avery Example', 'Co1 Example', '2026-11-16')] });
    assert.match(res.line, /; styles: test warm-direct vs short-call; it decides at 30 accepted contacts per arm and 21 days \(warm-direct 0\/30, short-call 0\/30; 14 day\(s\) left\)$/);
    assert.deepEqual(stateOf(r).styles.active, STYLE_IDS.slice(0, 2));
    assert.equal(stateOf(r).styles.metric, null);
  } finally {
    r.cleanup();
  }
});

// M-002-S7
test('M-002-S7-gprg a missing or unparsable state starts the first two styles; the lever off scores nothing; no ledger writes no styles; unknown styles are skipped', async () => {
  const r = makeRoot();
  try {
    assert.deepEqual(readActiveStyles(r.data), STYLE_IDS.slice(0, 2), 'no state file');
    r.write(`data/${STATE_FILE}`, '{not json');
    assert.deepEqual(readActiveStyles(r.data), STYLE_IDS.slice(0, 2), 'unparsable state file');
    r.write(`data/${STATE_FILE}`, JSON.stringify({ styles: { active: ['retired-style'] } }));
    assert.deepEqual(readActiveStyles(r.data), STYLE_IDS.slice(0, 2), 'no known id saved');

    const noLedger = await run(r, { headless: fakeHeadless().headless });
    assert.doesNotMatch(noLedger.line, /styles:/);
    assert.doesNotMatch(r.read(`data/${LESSONS_FILE}`), /## Styles/);
    assert.equal('styles' in stateOf(r), false, 'no styles key without a ledger');

    mkdirSync(join(r.data, 'outreach'), { recursive: true });
    r.write(`data/${STYLES_FILE}`, 'date\tname\tcompany\tstyle\n');
    const empty = await weeklyLessons({ dataDir: r.data, root: r.root, today: '2026-11-29', headless: fakeHeadless().headless });
    assert.doesNotMatch(empty.line, /styles:/, 'a header-only ledger is empty');
    assert.equal('styles' in stateOf(r), false);

    r.write(`data/${STYLES_FILE}`, 'date\tname\tcompany\tstyle\n2026-11-01\tAvery Example\tCo1 Example\tretired-style\n2026-11-01\tBlake Example\tCo2 Example\tshort-call\n2026-11-02\tblake example\tco2 example\tlong-rapport\n');
    const ledger = readStyles(r.data);
    assert.deepEqual([...ledger.keys()], ['blake example|co2 example'], 'unknown style skipped; first row per contact wins');
    assert.equal(ledger.get('blake example|co2 example').style, 'short-call');
    const stats = styleStats({ assignments: ledger, actionRows: [act('linkedin.message', 'Avery Example', 'Co1 Example', '2026-11-02')], today: SUNDAY });
    assert.equal(Object.values(stats).reduce((n, o) => n + o.exposed, 0), 0, 'the retired-style contact is not counted');
    assert.equal(stats['short-call'].assigned, 1);

    const off = makeRoot();
    try {
      styledFixture(off);
      off.write('config/levers.yml', 'outreach_lessons: off\n');
      const saved = JSON.stringify({ lastRun: '2026-11-01', styles: { active: ['warm-direct'], decided: '2026-11-01', metric: 'reply' } });
      off.write(`data/${STATE_FILE}`, saved);
      const res = await run(off, { headless: fakeHeadless().headless });
      assert.equal(res.ran, false);
      assert.equal(off.read(`data/${STATE_FILE}`), saved, 'the saved active set is untouched');
      assert.deepEqual(readActiveStyles(off.data), ['warm-direct', 'short-call'], 'the saved arm stays first; the pair is filled to two arms');
    } finally {
      off.cleanup();
    }
  } finally {
    r.cleanup();
  }
});

// M-002-S6: appendTsv writes a cell starting with = + - or @ with a leading quote; readStyles reads it back as written.
test('M-002-S6-gprg a name or company starting with - or @ reads back under its own key and gets no second ledger row', async () => {
  const r = makeRoot();
  try {
    const row = { date: SUNDAY, name: '-Ann Example', company: '@Co Example', style: 'short-call' };
    assert.equal(await recordStyles(r.data, [row]), 1);
    assert.match(r.read(`data/${STYLES_FILE}`), /\t'-Ann Example\t'@Co Example\t/, 'the ledger cells are quoted against spreadsheet formulas');
    assert.equal(readStyles(r.data).get('-ann example|@co example')?.style, 'short-call');
    // contacts.tsv and action-log.tsv rows written through appendTsv keep the quote, so their key carries it too.
    assert.equal(readStyles(r.data).get("'-ann example|'@co example")?.style, 'short-call', 'the quoted key as other readers build it');
    assert.equal(await recordStyles(r.data, [{ ...row, name: "'-Ann Example", company: "'@Co Example", style: 'long-rapport' }]), 0, 'the quoted form adds no row');
    assert.equal(await recordStyles(r.data, [{ ...row, style: 'long-rapport' }]), 0, 'a second run adds no row');
    assert.equal(r.read(`data/${STYLES_FILE}`).trim().split('\n').length, 2);
  } finally {
    r.cleanup();
  }
});
