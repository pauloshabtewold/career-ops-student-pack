// M-004 review fixes: a nudge needs an earlier message and keeps the one-active-contact rule (M1), due connects and
// contact follow-ups become batch items (M2), outreach drafts or off stops email outreach and drafting (S1), outreach
// sends need --target and --company (S2), gmail.send --followup runs the follow-up rules and skips a declined address
// (S3), an approved item is bound to its target, address and text (S4), sendEmail spends the item before the click and
// reports a failed log (S5), a connect limit of 0 is a valid lowering (S6), and a first message that asks for a
// referral is flagged (S7). Scratch packs, synthetic contacts, example.com addresses, fake browsers and a fake headless
// runner only: no real browser, model, Gmail or LinkedIn.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeBatches, listBatches, readBatch } from '../../lib/batch-file.mjs';
import { loadStudentConfig } from '../../lib/config.mjs';
import { resolvePaths } from '../../lib/paths.mjs';
import { runResult } from '../../lib/run.mjs';
import { appendTsv, serializeTsv } from '../../lib/tsv.mjs';
import { draftJobs, outreachDrafts } from '../../scripts/outreach-drafts.mjs';
import { outreachState } from '../../scripts/outreach-state.mjs';
import { DAY, LOG_HEADER, at, shiftDate, liRow, row, makePack, readLog, run } from '../helpers/budget-harness.mjs';
import { makeRoot } from '../helpers/script-harness.mjs';
import { A, B, C, ACME, GLOBEX, EMAIL, OB, CONTACT_HEADER, approve, contact, emailCheck, nudgeCheck, realToday, out } from '../helpers/outreach-harness.mjs';

const ago = (days, hour = 12, today = DAY) => at(shiftDate(today, -days), hour, 0);
const li = (days, action, target, company = ACME) => liRow({ ts: ago(days), action, target, company });
const CV = '# Sample Student\n\nSynthetic fixture resume.\n\nB.S. in Information Systems, expected May 2027.\n\nSkills: Python, SQL, Excel.\n';
// Fix 10: the model writes the body as prose and a separate verifier call (step outreach-verify) answers
// {"unsupported": [...]}; CLEAN is the body, which code places after the greeting unchanged.
const CLEAN = 'Thanks for connecting. How did you choose your field?';
const VERDICT_OK = '{"unsupported": []}';
const isVerify = (opts) => opts?.step === 'outreach-verify';

async function withPack(rows, fn, { config = '', items = '1,2,3', today = DAY } = {}) {
  const p = await makePack({ rows, config });
  try {
    approve(p, items, { today });
    return await fn(p);
  } finally {
    p.cleanup();
  }
}

// M1
test('M1 a nudge to a new contact with no earlier message, by email or LinkedIn, at a company with an active one exits 3', async () => {
  await withPack([li(1, 'linkedin.message', A)], async (p) => {
    const email = emailCheck(p, B, ACME, 1, { extra: ['--nudge'] });
    assert.equal(email.code, 3, `gmail.send --nudge to a new contact: ${out(email)}`);
    const nudge = nudgeCheck(p, B, ACME, 2);
    assert.equal(nudge.code, 3, `linkedin.nudge to a new contact: ${out(nudge)}`);
  });
  await withPack([], async (p) => {
    const r = nudgeCheck(p, C, GLOBEX, 1);
    assert.equal(r.code, 3, `a nudge with no first message: ${out(r)}`);
    assert.match(out(r), /no first message/);
  });
  await withPack([li(6, 'linkedin.message', C, GLOBEX)], async (p) => {
    assert.equal(nudgeCheck(p, C, GLOBEX, 1).code, 0, 'a nudge 6 days after the first message still passes');
  });
});

// M2
test('M2 a due connect and a due contact follow-up each become a batch item with action, channel and target', async () => {
  const due = [
    { name: A, company: ACME, action: 'connect' },
    { name: B, company: GLOBEX, action: 'follow-up', channel: 'email', email: EMAIL[B] },
    { name: C, company: 'Initech Example', action: 'follow-up', channel: 'linkedin' },
  ];
  const noted = draftJobs({ due, followups: [], t6On: false, noteSlots: 1, noteChars: 200 });
  assert.deepEqual(noted.map((j) => j.action), ['connect', 'follow-up', 'follow-up']);
  assert.equal(noted[0].noteChars, 200, 'a note under the free tier limit while notes are left');
  assert.equal(noted[1].channel, 'email');
  assert.equal(noted[1].to, EMAIL[B], 'an email follow-up carries the address');
  assert.equal(noted[2].channel, 'linkedin');
  assert.equal(draftJobs({ due, followups: [], t6On: false, noteSlots: 0, noteChars: 200 })[0].noteChars, 0, 'no notes left: an empty note');

  const r = makeRoot();
  try {
    r.write('cv.md', CV);
    r.write('data/contacts.tsv', serializeTsv(CONTACT_HEADER, [contact(shiftDate(DAY, -1), ACME, A, 'new'), contact(shiftDate(DAY, -9), GLOBEX, B, 'accepted')]));
    await appendTsv(r.file('data/action-log.tsv'), LOG_HEADER, [
      li(10, 'linkedin.connect', B, GLOBEX),
      li(9, 'linkedin.accept', B, GLOBEX),
      row({ ts: ago(6), action: 'gmail.send', target: B, company: GLOBEX, detail: `email=${EMAIL[B]};batch=2026-03-04-outreach-1;item=1` }),
      li(2, 'linkedin.connect', 'Contact Delta', 'Hooli Example'),
      li(2, 'linkedin.connect', 'Contact Epsilon', 'Umbrella Example'),
    ].map((x) => (x.action === 'linkedin.connect' && x.target !== B ? { ...x, detail: `note=120;${x.detail}` } : x)));
    let calls = 0;
    const headless = async (opts) => {
      if (isVerify(opts)) return { text: VERDICT_OK, model: 'sonnet', usage: null };
      calls += 1;
      return { text: CLEAN, model: 'sonnet', usage: null };
    };
    const res = await outreachDrafts({ paths: resolvePaths({ root: r.root, dataDir: r.data }), today: DAY, deps: { headless, t6On: false }, say: () => {} });
    const items = res.ids.flatMap((id) => readBatch(r.data, id).items);
    const connect = items.find((it) => it.action === 'connect');
    assert.ok(connect, `a connect item: ${JSON.stringify(items)}`);
    assert.equal(connect.target, A);
    assert.equal(connect.channel, 'linkedin');
    assert.equal(connect.message, '', 'two notes used this week on the free tier: the connect has no note');
    const follow = items.find((it) => it.action === 'follow-up');
    assert.ok(follow, `a follow-up item: ${JSON.stringify(items)}`);
    assert.equal(follow.target, B);
    assert.equal(follow.channel, 'email', 'the follow-up goes out on the channel of the last message');
    assert.equal(follow.to, EMAIL[B]);
    assert.equal(calls, 1, 'the empty-note connect makes no model call');
  } finally {
    r.cleanup();
  }
});

// S1
test('S1 with outreach at drafts or off gmail.send exits 3, an application follow-up email is left alone, and the drafter writes no batch', async () => {
  for (const mode of ['drafts', 'off']) {
    await withPack([], async (p) => {
      const r = emailCheck(p, C, GLOBEX, 1);
      assert.equal(r.code, 3, `${mode}: ${out(r)}`);
      assert.match(out(r), new RegExp(`outreach is ${mode}`));
    }, { config: `switches:\n  outreach: ${mode}\n` });
  }
  const submit = [
    row({ ts: ago(8), action: 'apply.pending', target: 'ex-role-1', company: ACME, detail: 'batch=2026-03-02-apply-1;item=1' }),
    row({ ts: ago(8), action: 'apply.submit', target: 'ex-role-1', company: ACME, detail: 'batch=2026-03-02-apply-1;item=1' }),
  ];
  await withPack(submit, async (p) => {
    const r = run(p, ['check', 'gmail.send', '--target', 'ex-role-1', '--company', ACME, '--email', 'jobs@example.com', '--followup', '--batch-id', OB, '--item', '1']);
    assert.equal(r.code, 0, `an application follow-up with outreach off: ${out(r)}`);
  }, { config: 'switches:\n  outreach: "off"\n' });

  for (const mode of ['drafts', 'off']) {
    const r = makeRoot({ config: `switches:\n  outreach: "${mode}"\n` });
    try {
      r.write('cv.md', CV);
      const state = { due: [{ name: C, company: GLOBEX, action: 'warm-opener' }], followups: [] };
      const headless = async (opts) => ({ text: isVerify(opts) ? VERDICT_OK : CLEAN, model: 'sonnet', usage: null });
      const res = await outreachDrafts({ paths: resolvePaths({ root: r.root, dataDir: r.data }), today: DAY, deps: { headless, state, t6On: false }, say: () => {} });
      assert.deepEqual(listBatches(r.data), [], `${mode}: no batch is written`);
      const file = join(r.data, 'outreach', `drafts-${DAY}.md`);
      if (mode === 'drafts') {
        assert.equal(res.draftsFile, file);
        // Fix 8: code writes the greeting ("Hi <first name>," and a blank line), so the count is of the message as sent.
        const sent = `Hi ${C.split(' ')[0]},\n\n${CLEAN}`;
        assert.match(readFileSync(file, 'utf8'), new RegExp(`1\\. ${C} \\| ${GLOBEX} \\| warm-opener \\| ${sent.length} chars\\n\\n${sent}`));
      } else {
        assert.equal(existsSync(file), false, 'off: nothing drafted');
        assert.equal(res.ready, 0);
      }
    } finally {
      r.cleanup();
    }
  }
});

// S2
test('S2 outreach send checks without --company or --target exit 2', async () => {
  await withPack([li(2, 'linkedin.message', A)], async (p) => {
    const noCompany = run(p, ['check', 'gmail.send', '--target', B, '--email', EMAIL[B], '--batch-id', OB, '--item', '1']);
    assert.equal(noCompany.code, 2, `gmail.send without --company: ${out(noCompany)}`);
    for (const action of ['linkedin.connect', 'linkedin.message', 'linkedin.nudge']) {
      const noTarget = run(p, ['check', action, '--company', ACME, '--pending', '5', '--batch-id', OB, '--item', '1']);
      assert.equal(noTarget.code, 2, `${action} without --target: ${out(noTarget)}`);
      const bare = run(p, ['check', action, '--target', B, '--pending', '5', '--batch-id', OB, '--item', '1']);
      assert.equal(bare.code, 2, `${action} without --company: ${out(bare)}`);
    }
    // Phase 4 (owner decision 2026-11-29): one active contact per company per channel, so an email next to an active
    // LinkedIn contact passes the active-company rule; a second contact on the same channel is still refused.
    const withCompany = emailCheck(p, B, ACME, 1);
    assert.equal(withCompany.code, 0, `with --company an email beside an active LinkedIn contact passes: ${out(withCompany)}`);
    const sameChannel = run(p, ['check', 'linkedin.message', '--target', B, '--company', ACME, '--length', '100', '--batch-id', OB, '--item', '1']);
    assert.equal(sameChannel.code, 3, `with --company a second LinkedIn contact is refused: ${out(sameChannel)}`);
    assert.match(out(sameChannel), /already has an active contact \(.*\) on linkedin/);
  });
});

// S3
test('S3 gmail.send --followup needs a logged submit in the 7 to 10 day window and never goes to a declined contact address', async () => {
  const followup = (p, extra = []) => run(p, ['check', 'gmail.send', '--target', 'ex-role-1', '--company', ACME, '--email', 'jobs@example.com', '--followup', '--batch-id', OB, '--item', '1', ...extra]);
  await withPack([], async (p) => {
    const r = followup(p);
    assert.equal(r.code, 3, `no logged submit: ${out(r)}`);
    assert.match(out(r), /no logged submit/);
  });
  const submit = (days) => [row({ ts: ago(days), action: 'apply.submit', target: 'ex-role-1', company: ACME, detail: 'batch=2026-02-20-apply-1;item=1' })];
  await withPack(submit(3), async (p) => assert.equal(followup(p).code, 3, 'day 3 is too early'));
  await withPack(submit(8), async (p) => assert.equal(followup(p).code, 0, 'day 8 passes'));
  const declined = [
    ...submit(8),
    row({ ts: ago(12), action: 'gmail.send', target: B, company: ACME, detail: `email=${EMAIL[B]};batch=2026-02-26-outreach-1;item=1` }),
    li(10, 'linkedin.declined', B),
  ];
  await withPack(declined, async (p) => {
    const r = run(p, ['check', 'gmail.send', '--target', 'ex-role-1', '--company', ACME, '--email', EMAIL[B].toUpperCase(), '--followup', '--batch-id', OB, '--item', '1']);
    assert.equal(r.code, 3, `the address of a contact who declined: ${out(r)}`);
    assert.match(out(r), /declined/);
  });
});

test('S6 limits.connect_per_day 0 is a valid lowering: status and apply.submit still run and connects are refused', async () => {
  const p = await makePack({ config: 'limits:\n  connect_per_day: 0\n' });
  try {
    approve(p, '1,2');
    assert.equal((await loadStudentConfig({ root: p.root })).limits.connect_per_day, 0);
    const status = run(p, ['status']);
    assert.equal(status.code, 0, out(status));
    const submit = run(p, ['check', 'apply.submit', '--company', ACME, '--score', '4', '--batch', '1', '--batch-id', OB, '--item', '1']);
    assert.equal(submit.code, 0, out(submit));
    const connect = run(p, ['check', 'linkedin.connect', '--target', C, '--company', GLOBEX, '--pending', '5', '--batch-id', OB, '--item', '2']);
    assert.equal(connect.code, 3, out(connect));
  } finally {
    p.cleanup();
  }
});

// S7
test('S7 a warm opener that asks for a referral is flagged and kept out of the batch', async () => {
  const r = makeRoot();
  try {
    r.write('cv.md', CV);
    const state = { due: [{ name: C, company: GLOBEX, action: 'warm-opener' }, { name: A, company: ACME, action: 'warm-opener' }], followups: [] };
    const referral = 'Thanks for connecting. Would you be open to a referral for the role on your team?';
    const headless = async (opts) => ({ text: isVerify(opts) ? VERDICT_OK : String(opts.prompt).includes(GLOBEX) ? referral : CLEAN, model: 'sonnet', usage: null });
    const said = [];
    const res = await outreachDrafts({ paths: resolvePaths({ root: r.root, dataDir: r.data }), today: DAY, deps: { headless, state, t6On: false }, say: (s) => said.push(s) });
    const batches = JSON.stringify(listBatches(r.data).map((id) => readBatch(r.data, id)));
    assert.ok(!batches.includes(GLOBEX), `the referral ask is kept out: ${batches}`);
    assert.ok(batches.includes(ACME), 'the clean opener is batched');
    assert.match(JSON.stringify(res.flagged), /asks for a referral in a first message/);
    assert.ok(said.some((s) => s.includes(C) && /flagged/.test(s)));
  } finally {
    r.cleanup();
  }
});

// The outreach-state due list gives a contact follow-up the channel and address of the last message.
test('M2 outreach-state due carries the channel of the last message on a contact follow-up', async () => {
  const p = await makePack({
    rows: [li(10, 'linkedin.connect', B, GLOBEX), li(9, 'linkedin.accept', B, GLOBEX), row({ ts: ago(6), action: 'gmail.send', target: B, company: GLOBEX, detail: `email=${EMAIL[B]};batch=b;item=1` })],
  });
  try {
    const st = await outreachState(p.dataDir, at(DAY, 12).getTime());
    const f = st.due.find((d) => d.action === 'follow-up');
    assert.deepEqual({ name: f?.name, channel: f?.channel, email: f?.email }, { name: B, channel: 'email', email: EMAIL[B] });
  } finally {
    p.cleanup();
  }
});

// Fix round 2b: an application follow-up reaches a batch only with an address.
const FOLLOW_STATE = { due: [], followups: [{ target: 'https://jobs.example.com/acme/1', company: ACME, submitted: shiftDate(DAY, -8) }] };
// An application follow-up gets its prose body; any contact draft in the same round gets CLEAN; the verifier passes.
const followHeadless = async (opts) => ({ text: isVerify(opts) ? VERDICT_OK : String(opts.prompt).includes('\nApplication: ') ? 'The role looks like a great match for practical work.' : CLEAN, model: 'sonnet', usage: null });

test('2b a recruiter email in contacts.tsv lands on the application follow-up item', async () => {
  const r = makeRoot();
  try {
    r.write('cv.md', CV);
    r.write('data/contacts.tsv', serializeTsv(['date', 'company', 'name', 'stage', 'role', 'email'], [
      { date: shiftDate(DAY, -5), company: ACME, name: 'Contact Recruiter', stage: 'accepted', role: 'Campus Recruiter', email: 'recruiter@example.com' },
      { date: shiftDate(DAY, -5), company: ACME, name: 'Contact No', stage: 'declined', role: 'Hiring Manager', email: 'no@example.com' },
    ]));
    const res = await outreachDrafts({ paths: resolvePaths({ root: r.root, dataDir: r.data }), today: DAY, deps: { headless: followHeadless, state: FOLLOW_STATE, t6On: false }, say: () => {} });
    const items = res.ids.flatMap((id) => readBatch(r.data, id).items);
    assert.equal(items.length, 1, JSON.stringify(items));
    assert.equal(items[0].action, 'application-follow-up');
    assert.equal(items[0].to, 'recruiter@example.com');
    assert.match(items[0].role, /email to recruiter@example\.com/, 'the student sees the address on the batch line');
    assert.deepEqual(res.needsAddress, []);
  } finally {
    r.cleanup();
  }
});

test('2b a follow-up with no address is not batched and is listed under needs an address with the guided prompt', async () => {
  const r = makeRoot();
  try {
    r.write('cv.md', CV);
    const said = [];
    const res = await outreachDrafts({ paths: resolvePaths({ root: r.root, dataDir: r.data }), today: DAY, deps: { headless: followHeadless, state: FOLLOW_STATE, t6On: false }, say: (s) => said.push(s) });
    assert.deepEqual(listBatches(r.data), [], 'no batch holds an item with no address');
    assert.equal(res.needsAddress.length, 1);
    const text = said.join('\n');
    assert.match(text, /needs an address/);
    assert.match(text, new RegExp(`Type: follow up with ${ACME} at <email>`));
    assert.match(text, /^Next: /m);
    assert.match(text, /^Why: /m);
  } finally {
    r.cleanup();
  }
});

test('2b --followup-to adds the follow-up to today\'s batch with that address, and the CLI rejects a bad address', async () => {
  const { addFollowupTo } = await import('../../scripts/outreach-drafts.mjs');
  const r = makeRoot();
  try {
    r.write('cv.md', CV);
    const paths = resolvePaths({ root: r.root, dataDir: r.data });
    const [open] = writeBatches(r.data, { date: DAY, kind: 'outreach', items: [{ company: GLOBEX, role: `${C} (warm-opener)`, score: null, preview: CLEAN, link: '', message: CLEAN, action: 'warm-opener', channel: 'linkedin', target: C }] });
    const res = await addFollowupTo({ paths, today: DAY, which: ACME, email: 'jobs@example.com', deps: { headless: followHeadless, state: FOLLOW_STATE }, say: () => {} });
    assert.deepEqual(res, { id: open, item: 2 });
    const item = readBatch(r.data, open).items[1];
    assert.equal(item.to, 'jobs@example.com');
    assert.equal(item.target, FOLLOW_STATE.followups[0].target);
    assert.equal(readBatch(r.data, open).approved, null, 'still waits for approval');
    await assert.rejects(addFollowupTo({ paths, today: DAY, which: 'Nobody Example', email: 'x@example.com', deps: { headless: followHeadless, state: FOLLOW_STATE }, say: () => {} }), /no application follow-up is due/);
    await assert.rejects(addFollowupTo({ paths, today: DAY, which: ACME, email: 'not-an-address', deps: { headless: followHeadless, state: FOLLOW_STATE }, say: () => {} }), /email address/);
  } finally {
    r.cleanup();
  }
});

test('R3 with outreach at drafts or off the application follow-up is still batched and --followup-to still adds one', async () => {
  const { addFollowupTo } = await import('../../scripts/outreach-drafts.mjs');
  for (const mode of ['drafts', 'off']) {
    const r = makeRoot({ config: `switches:\n  outreach: "${mode}"\n` });
    try {
      r.write('cv.md', CV);
      r.write('data/contacts.tsv', serializeTsv(['date', 'company', 'name', 'stage', 'role', 'email'], [{ date: shiftDate(DAY, -5), company: ACME, name: 'Contact Recruiter', stage: 'accepted', role: 'Technical Recruiter', email: 'recruiter@example.com' }]));
      const state = { due: [{ name: C, company: GLOBEX, action: 'warm-opener' }], followups: FOLLOW_STATE.followups };
      const res = await outreachDrafts({ paths: resolvePaths({ root: r.root, dataDir: r.data }), today: DAY, deps: { headless: followHeadless, state, t6On: false }, say: () => {} });
      const items = res.ids.flatMap((id) => readBatch(r.data, id).items);
      assert.deepEqual(items.map((it) => it.action), ['application-follow-up'], `${mode}: only the follow-up is batched: ${JSON.stringify(items)}`);
      assert.equal(items[0].to, 'recruiter@example.com');
      const file = join(r.data, 'outreach', `drafts-${DAY}.md`);
      if (mode === 'drafts') assert.match(readFileSync(file, 'utf8'), new RegExp(`${C} \\| ${GLOBEX} \\| warm-opener`), 'contact drafts go to the file');
      else assert.equal(existsSync(file), false, 'off: no contact outreach drafted');
      const added = await addFollowupTo({ paths: resolvePaths({ root: r.root, dataDir: r.data }), today: DAY, which: ACME, email: 'jobs@example.com', deps: { headless: followHeadless, state: FOLLOW_STATE }, say: () => {} });
      assert.ok(added.id, `${mode}: --followup-to adds an item`);
    } finally {
      r.cleanup();
    }
  }
});
