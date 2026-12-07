// SYNTHETIC FIXTURE: placeholder people and employers only.
// Parity with the personal repo (2026-12-04): the LinkedIn people-page parser reads a profile link with or without "->",
// the defaults file states the triage daily default the code uses, the hourly job sends approved outreach emails and
// reads replies and, once a day inside the LinkedIn window, searches contacts. Chrome, Gmail and LinkedIn are fakes: nothing is sent or read.
//
// Run:  node --test tests/scripts/parity-2026-12-04.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_DAILY } from '../../lib/triage-budget.mjs';
import { PACK_ROOT, makeRoot } from '../helpers/script-harness.mjs';
import { writeBatches } from '../../lib/batch-file.mjs';
import { resolvePaths } from '../../lib/paths.mjs';
import { zonedInstant } from '../../lib/clock.mjs';
import { DAILY_MARKER, clearDailyRun, markDailyRun } from '../../lib/run-ledger.mjs';
import { approvedEmails, hourly, autopilot } from '../../scripts/autopilot.mjs';
import { dueCompanies, main as contactMain, parsePeople } from '../../scripts/contact-search.mjs';
import { main as replyMain, replyQuery } from '../../scripts/reply-watch.mjs';
import { freshRun } from '../../scripts/scheduled.mjs';
import { makePack, readLog } from '../helpers/budget-harness.mjs';
import { A, ACME, EMAIL, OB, approve, realToday } from '../helpers/outreach-harness.mjs';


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

// ---- Approved outreach emails go out from the hourly job; replies are read hourly; contacts once a day, hourly job.


const ACK_LINE = 'outreach:\n  linkedin_risk_ack: "2026-12-07"\n';
const TEXT = 'Hello Contact,\n\nThanks for the chat about the campus team.\n\nBest regards,\nSam Placeholder';

async function emailPack({ config = 'chrome_in_schedule: "yes"\n', approved = '1' } = {}) {
  const p = await makePack({ config });
  writeBatches(p.dataDir, { date: OB.slice(0, 10), kind: 'outreach', items: [1, 2].map(() => ({ company: ACME, role: `${A} (warm-opener, email to ${EMAIL[A]})`, score: null, preview: TEXT, link: '', message: TEXT, action: 'warm-opener', channel: 'email', target: A, to: EMAIL[A], subject: 'Hello' })) });
  if (approved) approve(p, approved, { today: realToday() });
  return { ...p, paths: resolvePaths({ root: p.root, dataDir: p.dataDir }) };
}

// A fake child runner (reply-watch) and a fake browser that records every compose-and-send.
function fakes() {
  const children = [];
  const sends = [];
  return {
    children,
    sends,
    deps: {
      runner: (cmd, args) => (children.push(args.map(String)), `reply-watch: 0 new message(s)\n`),
      chromeState: async () => ({ port: 9 }),
      browser: async (port) => (sends.push(port), 'sent'),
      gmailSignedIn: async () => true,
      out: () => {},
    },
  };
}
const ran = (children, script, cmd) => children.some((a) => a[0].endsWith(script) && a[1] === cmd);

test('parity: the hourly job sends only the approved email item, once, through the gated gmail path', async () => {
  const p = await emailPack({ approved: '1' });
  try {
    const f = fakes();
    const res = await hourly({ paths: p.paths, today: realToday(), deps: f.deps });
    assert.equal(f.sends.length, 1, res.lines.join('\n'));
    const gmail = (await readLog(p)).filter((r) => r.action.startsWith('gmail.'));
    assert.deepEqual(gmail.map((r) => [r.action, /item=(\d+)/.exec(r.detail)?.[1]]), [['gmail.pending', '1'], ['gmail.send', '1']]);
    assert.ok(res.lines.includes('send approved: 1 of 1 approved email(s) sent'), res.lines.join('\n'));
    const again = await hourly({ paths: p.paths, today: realToday(), deps: f.deps });
    assert.equal(f.sends.length, 1, 'a spent item never goes twice');
    assert.ok(again.lines.includes('send approved: no approved email waiting'));
  } finally {
    p.cleanup();
  }
});

test('parity: with no approval nothing is sent', async () => {
  const p = await emailPack({ approved: '' });
  try {
    const f = fakes();
    const res = await hourly({ paths: p.paths, today: realToday(), deps: f.deps });
    assert.equal(f.sends.length, 0);
    assert.ok(res.lines.includes('send approved: no approved email waiting'));
    assert.ok(!(await readLog(p)).some((r) => r.action.startsWith('gmail.')));
  } finally {
    p.cleanup();
  }
});

test('parity: the hourly job refuses without chrome_in_schedule yes, without Chrome, and while the daily run is in progress', async () => {
  for (const [config, chromeState, label] of [['chrome_in_schedule: "no"\n', async () => ({ port: 9 }), 'no'], ['chrome_in_schedule: "yes"\n', async () => null, 'closed']]) {
    const p = await emailPack({ config });
    try {
      const f = fakes();
      const res = await hourly({ paths: p.paths, today: realToday(), deps: { ...f.deps, chromeState } });
      assert.equal(f.sends.length, 0, label);
      assert.deepEqual(f.children, [], `${label}: no reply-watch child`);
      assert.match(res.lines.join('\n'), label === 'no' ? /chrome_in_schedule is not yes/ : /the automation Chrome was not open/);
    } finally {
      p.cleanup();
    }
  }
  const p = await emailPack();
  try {
    markDailyRun(p.dataDir);
    const f = fakes();
    const res = await hourly({ paths: p.paths, today: realToday(), deps: f.deps });
    assert.equal(f.sends.length, 0, 'held back during the daily run');
    assert.match(res.lines.join('\n'), /1 approved email\(s\) wait: the daily scheduled run .* is in progress/);
    clearDailyRun(p.dataDir);
    assert.equal(existsSync(join(p.dataDir, DAILY_MARKER)), false);
    await hourly({ paths: p.paths, today: realToday(), deps: f.deps });
    assert.equal(f.sends.length, 1, 'goes on the next hourly run after the daily run');
  } finally {
    p.cleanup();
  }
});

test('parity: the hourly reply watch reads Gmail, and LinkedIn only after the risk acknowledgement', async () => {
  for (const [config, linkedin] of [['chrome_in_schedule: "yes"\n', false], [`chrome_in_schedule: "yes"\n${ACK_LINE}`, true]]) {
    const p = await emailPack({ config, approved: '' });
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
    assert.deepEqual(calls.map((c) => c.split(/[\\/]/).pop()), ['fresh-scan.mjs', 'autopilot.mjs']);
  } finally {
    r.cleanup();
  }
});

test('parity: reply-watch gmail reads only conversations with outreach addresses and runs the poll; no email went out means no read', async () => {
  const now = Date.parse('2026-12-03T16:00:00Z');
  assert.equal(replyQuery([], now), '');
  assert.equal(replyQuery([{ action: 'gmail.send', detail: 'batch=b;item=1;email=alpha@example.com', ts: '2026-12-01T15:00:00Z' }], now), 'newer_than:3d from:(alpha@example.com OR mailer-daemon OR postmaster)');
  assert.equal(replyQuery([{ action: 'gmail.send', detail: 'batch=b;item=1;email=alpha@example.com', ts: '2026-10-01T15:00:00Z' }], now), '', 'older than 30 days');
  const r = makeRoot();
  try {
    const said = [];
    const none = await replyMain(['gmail', '--root', r.root, '--data-dir', r.data, '--today', '2026-12-03'], { say: (l) => said.push(l), readReplyMail: async () => assert.fail('no read without a sent email') });
    assert.equal(none, 0);
    assert.match(said.join('\n'), /no outreach email went out in the last 30 days/);
    r.write('data/action-log.tsv', 'ts\tdate\tsession\taction\ttarget\tcompany\tapproval\tdetail\n2026-12-01T15:00:00.000Z\t2026-12-01\ts1\tgmail.send\tContact Alpha\tAcme Example\tsend all\tbatch=b;item=1;email=alpha@example.com\n');
    const queries = [];
    const out = [];
    const code = await replyMain(['gmail', '--root', r.root, '--data-dir', r.data, '--today', '2026-12-03'], {
      say: (l) => out.push(l),
      chromeState: async () => ({ port: 9 }),
      readReplyMail: async ({ query }) => (queries.push(query), [{ id: 'm1', ts: '2026-12-03T15:00:00Z', from: 'alpha@example.com', subject: '', text: 'Please stop emailing me.', channel: 'email' }]),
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
  const r = makeRoot({ config: `${ACK_LINE}  school: "State University"\n` });
  try {
    const reads = [];
    const out = [];
    const runner = (cmd, args) => {
      reads.push(args.find((a) => String(a).startsWith('https://www.linkedin.com/search/results/people/')));
      return ['Riley Sample • 2nd', 'University Recruiter'].join('\n');
    };
    const code = await contactMain(['due', '--root', r.root, '--data-dir', r.data, '--today', '2026-12-03'], { say: (l) => out.push(l), nowFn: () => new Date(nowMs), runner, queue: queue.slice(0, 5) });
    assert.equal(code, 0, out.join('\n'));
    assert.equal(reads.length, 3, 'three people searches an hour');
    assert.match(out.join('\n'), /3 of 5 due companies searched; stopped at Delta Co \(exit 4\)/);
    const plain = makeRoot();
    try {
      const refused = await contactMain(['due', '--root', plain.root, '--data-dir', plain.data, '--today', '2026-12-03'], { say: () => {}, runner: () => assert.fail('no read without the acknowledgement'), queue });
      assert.equal(refused, 3);
    } finally {
      plain.cleanup();
    }
  } finally {
    r.cleanup();
  }
});

test('parity: a 05:00 daily run does not search contacts; the first hourly run inside the LinkedIn window does, once a day', async () => {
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
    await autopilot({ paths, today: '2026-12-03', deps: { runner, nowFn: at('05:00'), chromeOpen: async () => true, readOutcomeMail: async () => ({ mails: [] }), chromeState: async () => ({ port: 9 }), out: () => {} } });
    assert.equal(searches(), 0, 'the daily run never searches contacts');
    const hour = (hhmm, day) => hourly({ paths, today: day ?? '2026-12-03', deps: { runner, nowFn: at(hhmm, day), chromeState: async () => ({ port: 9 }), browser: async () => 'sent', out: () => {} } });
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
    assert.equal(searches(), 1, 'once a day');
    await hour('08:30', '2026-12-04');
    assert.equal(searches(), 2, 'again the next day');
  } finally {
    r.cleanup();
  }
  for (const cfg of ['chrome_in_schedule: "yes"\n', `chrome_in_schedule: "no"\n${ACK_LINE}`]) {
    const g = makeRoot({ config: cfg });
    try {
      const calls = [];
      await hourly({ paths: resolvePaths({ root: g.root, dataDir: g.data }), today: '2026-12-03', deps: { runner: (cmd, args) => (calls.push(args.map(String)), ''), nowFn: at('12:00'), chromeState: async () => ({ port: 9 }), out: () => {} } });
      assert.ok(!calls.some((a) => a[0].endsWith('contact-search.mjs')), cfg);
    } finally {
      g.cleanup();
    }
  }
  const closed = makeRoot({ config });
  try {
    const calls = [];
    await hourly({ paths: resolvePaths({ root: closed.root, dataDir: closed.data }), today: '2026-12-03', deps: { runner: (cmd, args) => (calls.push(args.map(String)), ''), nowFn: at('12:00'), chromeState: async () => null, out: () => {} } });
    assert.ok(!calls.some((a) => a[0].endsWith('contact-search.mjs')), 'Chrome closed');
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

// ---- Hourly sends stop at the first failure in Chrome, so an unattended run never burns the approved items or the cap.

async function emailsPack({ n = 3, rows = [], item = () => ({}) } = {}) {
  const p = await makePack({ config: 'chrome_in_schedule: "yes"\n', rows });
  const people = [A, 'Contact Beta', 'Contact Gamma'];
  writeBatches(p.dataDir, { date: OB.slice(0, 10), kind: 'outreach', items: Array.from({ length: n }, (_, i) => ({ company: `Company ${i + 1} Example`, role: `${people[i]} (warm-opener)`, score: null, preview: TEXT, link: '', message: TEXT, action: 'warm-opener', channel: 'email', target: people[i], to: `contact${i + 1}@example.com`, subject: 'Hello', ...item(i) })) });
  approve(p, Array.from({ length: n }, (_, i) => i + 1).join(','), { today: realToday() });
  return { ...p, paths: resolvePaths({ root: p.root, dataDir: p.dataDir }) };
}
const unspent = async (p) => (await approvedEmails(p.dataDir)).map((q) => q.item);

test('parity: a failed send in Chrome (no Send button) stops the hourly run; items 2..n stay unspent', async () => {
  const p = await emailsPack();
  try {
    const opened = [];
    const res = await hourly({ paths: p.paths, today: realToday(), deps: { ...fakes().deps, browser: async (port) => (opened.push(port), 'no-button') } });
    assert.equal(opened.length, 1, 'one compose attempt, then stop');
    assert.deepEqual(await unspent(p), [2, 3], res.lines.join('\n'));
    assert.match(res.lines.join('\n'), /stopped: 2 approved email\(s\) left unspent for the next run/);
    assert.deepEqual((await readLog(p)).filter((r) => r.action.startsWith('gmail.')).map((r) => r.action), ['gmail.pending']);
  } finally {
    p.cleanup();
  }
});

test('parity: a signed-out Gmail is found before the loop and spends nothing; a sign-in page at compose stops the run', async () => {
  const p = await emailsPack();
  try {
    const res = await hourly({ paths: p.paths, today: realToday(), deps: { ...fakes().deps, gmailSignedIn: async () => false, browser: async () => assert.fail('no compose while signed out') } });
    assert.match(res.lines.join('\n'), /3 approved email\(s\) wait: blocked-on-user: Gmail shows a sign-in page/);
    assert.deepEqual(await unspent(p), [1, 2, 3]);
    assert.ok(!(await readLog(p)).some((r) => r.action.startsWith('gmail.')));
    // The page check inside the compose step: a real composeAndSend over a fake page that shows the sign-in screen.
    const page = { waitFor: () => Object.assign(Promise.resolve({}), { cancel() {} }), async send(method, params = {}) {
      if (method === 'Target.createTarget') return { targetId: 'T' };
      if (method === 'Target.attachToTarget') return { sessionId: 'S' };
      if (method === 'Page.navigate') return { loaderId: 'L' };
      if (method === 'Runtime.evaluate') return { result: { value: params.expression.includes('el.click()') ? assert.fail('no click on a sign-in page') : 'Sign in to continue to Gmail' } };
      return {};
    } };
    const again = await hourly({ paths: p.paths, today: realToday(), deps: { ...fakes().deps, browser: async (port, fn) => fn(page) } });
    assert.match(again.lines.join('\n'), /not sent: blocked-on-user: Gmail shows a sign-in page/);
    assert.deepEqual(await unspent(p), [2, 3]);
  } finally {
    p.cleanup();
  }
});

test('parity: the daily-run marker is checked before each item, so a daily run that starts mid-loop holds the rest', async () => {
  const p = await emailsPack({ n: 2 });
  try {
    const f = fakes();
    let calls = 0;
    const res = await hourly({ paths: p.paths, today: realToday(), deps: { ...f.deps, dailyRunActive: () => (calls++ < 2 ? null : { started: 'now' }) } });
    assert.equal(f.sends.length, 1, res.lines.join('\n'));
    assert.match(res.lines.join('\n'), /1 approved email\(s\) wait: the daily scheduled run \(started now\) began/);
    assert.deepEqual(await unspent(p), [2]);
  } finally {
    p.cleanup();
  }
});

test('parity: through the hourly job an item whose not_before is later waits, and the 11th email of the day is refused', async () => {
  const later = new Date(Date.now() + 3 * 3600000).toISOString();
  const p = await emailsPack({ n: 1, item: () => ({ not_before: later }) });
  try {
    const f = fakes();
    const res = await hourly({ paths: p.paths, today: realToday(), deps: f.deps });
    assert.equal(f.sends.length, 0, res.lines.join('\n'));
    assert.deepEqual(await unspent(p), [1], 'the item waits for its window, unspent');
  } finally {
    p.cleanup();
  }
  const ts = new Date().toISOString();
  const rows = Array.from({ length: 10 }, (_, i) => ({ ts, date: realToday(), session: 's0', action: 'gmail.send', target: `Earlier Person ${i}`, company: `Earlier ${i} Example`, approval: 'send all', detail: `batch=b0;item=${i + 1};email=earlier${i}@example.com` }));
  const q = await emailsPack({ n: 1, rows });
  try {
    const f = fakes();
    const res = await hourly({ paths: q.paths, today: realToday(), deps: f.deps });
    assert.equal(f.sends.length, 0, res.lines.join('\n'));
    assert.match(res.lines.join('\n'), /not sent: gmail\.send refused: .*email/i);
    assert.equal((await readLog(q)).filter((r) => r.action === 'gmail.send').length, 10, 'no 11th send');
  } finally {
    q.cleanup();
  }
});
