// SYNTHETIC FIXTURE: placeholder people and employers only.
// Parity with the personal repo (2026-12-04): the LinkedIn people-page parser reads a profile link with or without "->",
// the defaults file states the triage daily default the code uses, the hourly job reads replies and, once a day inside
// the LinkedIn window, searches contacts, both only through the open read gate (chrome_in_schedule yes and a read-probe
// pass). The read runner, the preflight and every child are fakes: nothing is sent or read.
//
// Run:  node --test tests/scripts/parity-2026-12-04.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_DAILY } from '../../lib/triage-budget.mjs';
import { PACK_ROOT, makeRoot } from '../helpers/script-harness.mjs';
import { writeBatches } from '../../lib/batch-file.mjs';
import { resolvePaths } from '../../lib/paths.mjs';
import { zonedInstant } from '../../lib/clock.mjs';
import { hourly, autopilot } from '../../scripts/autopilot.mjs';
import { dueCompanies, main as contactMain, parsePeople } from '../../scripts/contact-search.mjs';
import { main as replyMain, replyQuery } from '../../scripts/reply-watch.mjs';
import { freshRun } from '../../scripts/scheduled.mjs';
import { makePack } from '../helpers/budget-harness.mjs';
import { A, ACME, EMAIL, OB, realToday } from '../helpers/outreach-harness.mjs';

const PAGE = (arrow) => ['Riley Sample • 2nd', 'University Recruiter at Example Robotics', '4 mutual connections', 'Jordan Fixture • 2nd', 'Software Engineer I at Example Robotics', 'Are these results helpful?', 'Your feedback helps us', 'Next', '', `[1] Riley Sample View Riley Sample's profile ${arrow}https://www.linkedin.com/in/riley-sample`, `[2] Jordan Fixture ${arrow}https://www.linkedin.com/in/jordan-fixture/`].join('\n');

test('parity: the people parser takes the profile link with or without "->"', () => {
  for (const arrow of ['-> ', '']) {
    const people = parsePeople(PAGE(arrow), 'Example Robotics');
    assert.deepEqual(people.map((p) => [p.name, p.profile_url]), [['Riley Sample', 'https://www.linkedin.com/in/riley-sample'], ['Jordan Fixture', 'https://www.linkedin.com/in/jordan-fixture/']], `arrow "${arrow}"`);
  }
});

test('parity: the defaults file states the triage daily default the code uses', () => {
  const text = readFileSync(join(PACK_ROOT, 'templates', 'student.defaults.yml'), 'utf8');
  assert.equal(Number(/daily rows \(default (\d+)\)/.exec(text)?.[1]), DEFAULT_DAILY);
});

// ---- Replies are read hourly and contacts once a day, through the open read gate, by the hourly job.

const ACK_LINE = 'outreach:\n  linkedin_risk_ack: "2026-12-07"\n';
const TEXT = 'Hello Contact,\n\nThanks for the chat about the campus team.\n\nBest regards,\nSam Placeholder';
const PASS = { result: 'pass', tasks: { gmail: { result: 'pass' } } };
const SENT = (email) => `ts\tdate\tsession\taction\ttarget\tcompany\tapproval\tdetail\n${new Date(Date.now() - 86400000).toISOString()}\t${realToday()}\ts1\tgmail.send\tContact Alpha\tAcme Example\tsend all\tbatch=b;item=1;email=${email}\n`;

// A pack with one outreach email already sent yesterday, so the hourly reply watch has a Gmail query.
async function emailPack({ config = 'chrome_in_schedule: "yes"\n' } = {}) {
  const p = await makePack({ config });
  writeBatches(p.dataDir, { date: OB.slice(0, 10), kind: 'outreach', items: [{ company: ACME, role: `${A} (warm-opener, email to ${EMAIL[A]})`, score: null, preview: TEXT, link: '', message: TEXT, action: 'warm-opener', channel: 'email', target: A, to: EMAIL[A], subject: 'Hello' }] });
  const { writeFileSync } = await import('node:fs');
  writeFileSync(join(p.dataDir, 'action-log.tsv'), SENT(EMAIL[A]));
  return { ...p, paths: resolvePaths({ root: p.root, dataDir: p.dataDir }) };
}

// A fake child runner (reply-watch, contact-search), a passing read probe and a passing preflight.
function fakes() {
  const children = [];
  return {
    children,
    deps: {
      runner: (cmd, args) => (children.push(args.map(String)), `reply-watch: 0 new message(s)\n`),
      probe: PASS,
      preflight: async () => ({ ok: true, at: new Date().toISOString() }),
      out: () => {},
    },
  };
}
const ran = (children, script, cmd) => children.some((a) => a[0].endsWith(script) && a[1] === cmd);

test('parity: the hourly job reads nothing with the read gate closed, and one failed preflight skips every read', async () => {
  for (const [config, probe, label] of [['chrome_in_schedule: "no"\n', PASS, 'no'], ['chrome_in_schedule: "yes"\n', null, 'no probe']]) {
    const p = await emailPack({ config });
    try {
      const f = fakes();
      const res = await hourly({ paths: p.paths, today: realToday(), deps: { ...f.deps, probe } });
      assert.deepEqual(f.children, [], `${label}: no reply-watch child`);
      assert.match(res.lines.join('\n'), /scheduled reads off: 1 read\(s\) wait for the browser queue/, label);
    } finally {
      p.cleanup();
    }
  }
  const p = await emailPack();
  try {
    const f = fakes();
    let preflights = 0;
    const res = await hourly({ paths: p.paths, today: realToday(), deps: { ...f.deps, preflight: async () => (preflights++, { ok: false, reason: 'not-connected' }) } });
    assert.equal(preflights, 1, 'one preflight for the run');
    assert.deepEqual(f.children, [], 'no reply-watch child after a failed preflight');
    assert.match(res.lines.join('\n'), /scheduled reads: 1 read\(s\) skipped \(not-connected\)/);
  } finally {
    p.cleanup();
  }
});

test('parity: the hourly reply watch reads Gmail, and LinkedIn only after the risk acknowledgement', async () => {
  for (const [config, linkedin] of [['chrome_in_schedule: "yes"\n', false], [`chrome_in_schedule: "yes"\n${ACK_LINE}`, true]]) {
    const p = await emailPack({ config });
    try {
      const f = fakes();
      const res = await hourly({ paths: p.paths, today: realToday(), deps: f.deps });
      assert.ok(ran(f.children, 'reply-watch.mjs', 'gmail'), JSON.stringify(f.children));
      assert.equal(ran(f.children, 'reply-watch.mjs', 'linkedin'), linkedin);
      if (!linkedin) assert.match(res.lines.join('\n'), /LinkedIn messages not read; LinkedIn reads .* are off until you acknowledge/);
    } finally {
      p.cleanup();
    }
  }
});

test('parity: scheduled.mjs --fresh runs the hourly job after the fresh scan', async () => {
  const calls = [];
  const r = makeRoot();
  try {
    await freshRun({ root: r.root, packRoot: PACK_ROOT, passThrough: [], dataDir: r.data, runner: (cmd, args) => (calls.push(args[0]), ''), out: () => {}, sweep: () => null });
    // The hourly feeds (scheduled.mjs hourlyFeeds: the big-tech feed every 3 hours, then the merge and the title rules)
    // come after the hourly job.
    assert.deepEqual(calls.map((c) => c.split(/[\\/]/).pop()), ['fresh-scan.mjs', 'autopilot.mjs', 'bigtech-feed.mjs', 'merge-post.mjs', 'prefilter.mjs']);
  } finally {
    r.cleanup();
  }
});

test('parity: reply-watch gmail reads only conversations with outreach addresses and runs the poll; no email went out means no read', async () => {
  const now = Date.parse('2026-12-03T16:00:00Z');
  assert.equal(replyQuery([], now), '');
  assert.equal(replyQuery([{ action: 'gmail.send', detail: 'batch=b;item=1;email=alpha@example.com', ts: '2026-12-01T15:00:00Z' }], now), 'newer_than:3d from:(alpha@example.com OR mailer-daemon OR postmaster)');
  assert.equal(replyQuery([{ action: 'gmail.send', detail: 'batch=b;item=1;email=alpha@example.com', ts: '2026-10-01T15:00:00Z' }], now), '', 'older than 30 days');
  const r = makeRoot({ config: 'chrome_in_schedule: "yes"\n' });
  try {
    const said = [];
    const none = await replyMain(['gmail', '--root', r.root, '--data-dir', r.data, '--today', '2026-12-03'], { say: (l) => said.push(l), probe: PASS, readGmail: async () => assert.fail('no read without a sent email') });
    assert.equal(none, 0);
    assert.match(said.join('\n'), /no outreach email went out in the last 30 days/);
    r.write('data/action-log.tsv', 'ts\tdate\tsession\taction\ttarget\tcompany\tapproval\tdetail\n2026-12-01T15:00:00.000Z\t2026-12-01\ts1\tgmail.send\tContact Alpha\tAcme Example\tsend all\tbatch=b;item=1;email=alpha@example.com\n');
    const queries = [];
    const out = [];
    const code = await replyMain(['gmail', '--root', r.root, '--data-dir', r.data, '--today', '2026-12-03'], {
      say: (l) => out.push(l),
      probe: PASS,
      readGmail: async ({ query }) => (queries.push(query), { ok: true, threads: 1, messages: [{ id: 'm1', date: '2026-12-03T15:00:00Z', from: 'alpha@example.com', subject: '', text: 'Please stop emailing me.' }] }),
      headless: async () => assert.fail('a stop request needs no drafting call'),
    });
    assert.equal(code, 0, out.join('\n'));
    assert.match(queries[0], /from:\(alpha@example\.com OR mailer-daemon OR postmaster\)/);
    assert.match(out.join('\n'), /1 new message\(s\), 1 from outreach contacts, 0 draft\(s\)/);
    assert.match(r.read('data/action-log.tsv'), /linkedin\.declined\tContact Alpha/, 'a stop request ends outreach to that person');
  } finally {
    r.cleanup();
  }
});

test('parity: contact-search due searches queued companies with no contact, skips recent ones, and stops at the hourly limit', async () => {
  const nowMs = Date.parse('2026-12-03T16:00:00Z');
  const queue = ['Alpha Co', 'Beta Co', 'Gamma Co', 'Delta Co', 'Epsilon Co', 'Alpha Co'].map((company) => ({ company }));
  assert.deepEqual(dueCompanies({ queue, found: [{ company: 'Beta Co' }], contactRows: [{ company: 'gamma co' }], actionRows: [{ action: 'linkedin.contact_search', company: 'Delta Co', ts: '2026-11-30T12:00:00Z' }], nowMs }), ['Alpha Co', 'Epsilon Co']);
  const r = makeRoot({ config: `chrome_in_schedule: "yes"\n${ACK_LINE}  school: "State University"\n` });
  try {
    const reads = [];
    const out = [];
    // PD-016 keeps only headlines naming the searched company as employer, so each page names the company it was read for.
    const readPage = async ({ url }) => {
      reads.push(url);
      const company = queue.find((q) => url.includes(encodeURIComponent(q.company)))?.company ?? '';
      // A recruiter and an engineer: both searched lanes are filled on page 1, so each company takes one read.
      return { ok: true, output: ['Riley Sample • 2nd', `University Recruiter at ${company}`, 'Sam Sample • 2nd', `Software Engineer at ${company}`].join('\n') };
    };
    const code = await contactMain(['due', '--root', r.root, '--data-dir', r.data, '--today', '2026-12-03'], { say: (l) => out.push(l), nowFn: () => new Date(nowMs), probe: PASS, readPage, queue: queue.slice(0, 5) });
    assert.equal(code, 0, out.join('\n'));
    assert.equal(reads.length, 3, 'three people searches an hour');
    assert.match(out.join('\n'), /3 of 5 due companies searched; stopped at Delta Co \(exit 4\)/);
    const plain = makeRoot({ config: 'chrome_in_schedule: "yes"\n' });
    try {
      const refused = await contactMain(['due', '--root', plain.root, '--data-dir', plain.data, '--today', '2026-12-03'], { say: () => {}, probe: PASS, readPage: async () => assert.fail('no read without the acknowledgement'), queue });
      assert.equal(refused, 3);
    } finally {
      plain.cleanup();
    }
  } finally {
    r.cleanup();
  }
});

test('parity: a 05:00 daily run does not search contacts; every hourly run inside the LinkedIn window does while companies are due', async () => {
  const config = `chrome_in_schedule: "yes"\n${ACK_LINE}`;
  const at = (hhmm, day = '2026-12-03') => () => zonedInstant(day, 'America/Chicago', ...hhmm.split(':').map(Number));
  const r = makeRoot({ config });
  try {
    const paths = resolvePaths({ root: r.root, dataDir: r.data });
    const calls = [];
    const runner = (cmd, args) => {
      calls.push(args.map(String));
      return String(args[0]).endsWith('rank-queue.mjs') ? '[]' : 'contact-search: 3 of 4 due companies searched\n';
    };
    const searches = () => calls.filter((a) => a[0].endsWith('contact-search.mjs') && a[1] === 'due').length;
    await autopilot({ paths, today: '2026-12-03', deps: { runner, nowFn: at('05:00'), probe: PASS, readOutcomeMail: async () => ({ mails: [] }), out: () => {} } });
    assert.equal(searches(), 0, 'the daily run never searches contacts');
    const hour = (hhmm, day) => hourly({ paths, today: day ?? '2026-12-03', deps: { runner, nowFn: at(hhmm, day), probe: PASS, preflight: async () => ({ ok: true, at: new Date().toISOString() }), out: () => {} } });
    await hour('05:00');
    await hour('07:59');
    assert.equal(searches(), 0, 'outside the LinkedIn window');
    const first = await hour('08:00');
    assert.equal(searches(), 1, `the first hourly run inside the window: ${first.lines.join(' / ')}`);
    assert.ok(first.lines.includes('contact search: 3 of 4 due companies searched'), first.lines.join('\n'));
    const ix = (script, cmd) => calls.findIndex((a) => a[0].endsWith(script) && a[1] === cmd);
    assert.ok(ix('reply-watch.mjs', 'linkedin') < ix('contact-search.mjs', 'due'), 'after the reply watch');
    await hour('09:00');
    await hour('21:59');
    assert.equal(searches(), 3, 'every hourly run inside the window while companies are due');
    await hour('21:30');
    assert.equal(searches(), 4, 'a fourth run the same day (round 7: no three-a-day cap)');
    await hour('08:30', '2026-12-04');
    assert.equal(searches(), 5, 'again the next day');
  } finally {
    r.cleanup();
  }
  for (const cfg of ['chrome_in_schedule: "yes"\n', `chrome_in_schedule: "no"\n${ACK_LINE}`]) {
    const g = makeRoot({ config: cfg });
    try {
      const calls = [];
      await hourly({ paths: resolvePaths({ root: g.root, dataDir: g.data }), today: '2026-12-03', deps: { runner: (cmd, args) => (calls.push(args.map(String)), ''), nowFn: at('12:00'), probe: PASS, preflight: async () => ({ ok: true, at: new Date().toISOString() }), out: () => {} } });
      assert.ok(!calls.some((a) => a[0].endsWith('contact-search.mjs')), cfg);
    } finally {
      g.cleanup();
    }
  }
  const closed = makeRoot({ config });
  try {
    const calls = [];
    await hourly({ paths: resolvePaths({ root: closed.root, dataDir: closed.data }), today: '2026-12-03', deps: { runner: (cmd, args) => (calls.push(args.map(String)), ''), nowFn: at('12:00'), probe: null, out: () => {} } });
    assert.ok(!calls.some((a) => a[0].endsWith('contact-search.mjs')), 'no read-probe record');
  } finally {
    closed.cleanup();
  }
});

test('parity: the shared reply-watch header says the hourly job reads replies and only drafts', () => {
  const head = readFileSync(join(PACK_ROOT, 'lib', 'shared', 'reply-watch.mjs'), 'utf8').split('\n').filter((l) => l.startsWith('//')).join(' ');
  assert.doesNotMatch(head, /15 minutes/);
  assert.match(head, /hourly scheduled job/);
  assert.match(head, /only drafts/);
});
