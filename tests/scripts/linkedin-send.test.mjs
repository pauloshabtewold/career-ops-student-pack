// Approved LinkedIn sends made by an agent in the student's own Chrome: linkedin-send.mjs pending spends only an approved,
// unspent item after the guard and the page checks, done logs it only when the page shows the send, and every refusal
// leaves the action log without a pending or send row. budget.mjs runs for real on a scratch pack; no browser is reached.
// Synthetic names and example links only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeBatches } from '../../lib/batch-file.mjs';
import { serializeTsv } from '../../lib/tsv.mjs';
import { main } from '../../scripts/linkedin-send.mjs';
import { FOUND_FILE, FOUND_HEADER } from '../../scripts/outreach-day.mjs';
import { DAY, makePack, readLog } from '../helpers/budget-harness.mjs';
import { A, ACME, B, C, GLOBEX, OB, approve, contact, writeContacts } from '../helpers/outreach-harness.mjs';

const slug = (name) => name.toLowerCase().replace(/[^a-z]+/g, '-');
const URL_OF = (name) => `https://www.linkedin.com/in/example-${slug(name)}/`;
const OPENER = 'Hi Beta, your talk on campus hiring was great, and I would love to hear how your team runs it.';
const ITEMS = [
  { company: ACME, role: `${A} (connect, no note)`, action: 'connect', channel: 'linkedin', target: A, message: '', score: null, link: '' },
  { company: GLOBEX, role: `${B} (warm-opener)`, action: 'warm-opener', channel: 'linkedin', target: B, message: OPENER, score: null, link: '' },
  { company: 'Initech Example', role: `${C} (connect)`, action: 'connect', channel: 'linkedin', target: C, message: 'Hi Gamma, fellow Python fan here.', score: null, link: '' },
];

async function pack(items = '1,2,3') {
  const p = await makePack({ config: 'outreach:\n  linkedin_risk_ack: "2026-12-07"\n' });
  const [id] = writeBatches(p.dataDir, { date: DAY, kind: 'outreach', items: ITEMS });
  assert.equal(id, OB);
  writeContacts(p.dataDir, [contact('2026-02-20', GLOBEX, B, 'connect'), contact('2026-02-22', GLOBEX, B, 'accepted')]);
  const found = [A, B, C].map((name, i) => ({ found: '2026-02-01', company: ITEMS[i].company, name, headline: 'Engineer', degree: name === B ? '1' : '2', mutual: '0', email: '', email_source: '', profile_url: URL_OF(name), timezone: '', source: 'web' }));
  writeFileSync(join(p.dataDir, FOUND_FILE), serializeTsv(FOUND_HEADER, found));
  if (items) approve(p, items);
  return p;
}

const profilePage = (name, card) => `Home My Network Jobs Messaging Notifications\n${name}\nEngineer at Somewhere\n${card}\nAbout\nPeople also viewed\nSam Other Connect\nPat Other Message`;
function page(p, tag, text) {
  const file = join(p.root, `page-${tag}.txt`);
  writeFileSync(file, text);
  return file;
}
async function cli(p, args) {
  const said = [];
  const code = await main([...args, '--root', p.root, '--data-dir', p.dataDir, '--today', DAY], { say: (l) => said.push(String(l)), fetchFn: async () => ({ ok: true }) });
  return { code, text: said.join('\n') };
}
const ids = (n) => ['--batch-id', OB, '--item', String(n)];
const actions = async (p) => (await readLog(p)).map((r) => r.action);

test('an approved connection request: next asks for the pending count, pending spends the item once, done logs it', async () => {
  const p = await pack('1');
  try {
    const ask = await cli(p, ['next']);
    assert.equal(ask.code, 3, ask.text);
    assert.match(ask.text, /--pending <count>/);
    const next = await cli(p, ['next', '--pending', '40']);
    assert.equal(next.code, 0, next.text);
    assert.match(next.text, new RegExp(`profile: ${URL_OF(A)}`));
    const before = page(p, 'a', profilePage(A, 'Connect Message More'));
    const pend = await cli(p, ['pending', ...ids(1), '--url', URL_OF(A), '--page-file', before, '--pending', '40']);
    assert.equal(pend.code, 0, pend.text);
    assert.match(pend.text, /Send without a note/);
    const row = (await readLog(p)).find((r) => r.action === 'linkedin.pending');
    assert.match(row.detail, /kind=linkedin\.connect;next_allowed=/);
    const again = await cli(p, ['pending', ...ids(1), '--url', URL_OF(A), '--page-file', before, '--pending', '40']);
    assert.equal(again.code, 3, `a spent item is refused: ${again.text}`);
    const done = await cli(p, ['done', ...ids(1), '--page-file', page(p, 'a2', profilePage(A, 'Pending More'))]);
    assert.equal(done.code, 0, done.text);
    assert.deepEqual((await actions(p)).filter((a) => a.startsWith('linkedin.')), ['linkedin.pending', 'linkedin.connect']);
  } finally {
    p.cleanup();
  }
});

test('a message to an accepted contact: done logs it and keeps the text in the thread file', async () => {
  const p = await pack('2');
  try {
    const pend = await cli(p, ['pending', ...ids(2), '--url', URL_OF(B), '--page-file', page(p, 'b', profilePage(B, '· 1st Message More'))]);
    assert.equal(pend.code, 0, pend.text);
    const done = await cli(p, ['done', ...ids(2), '--page-file', page(p, 'b2', `Messaging\n${B}\n${OPENER}\nWrite a message`)]);
    assert.equal(done.code, 0, done.text);
    assert.ok((await actions(p)).includes('linkedin.message'));
    const thread = join(p.dataDir, 'threads', `${slug(B)}-${slug(GLOBEX)}.txt`);
    assert.ok(existsSync(thread), 'thread file written');
    assert.match(readFileSync(thread, 'utf8'), /campus hiring/);
  } finally {
    p.cleanup();
  }
});

test('refusals leave no pending row: unapproved, a note while notes are off, wrong profile, InMail', async () => {
  const p = await pack('2,3');
  try {
    const cases = [
      { n: 1, url: URL_OF(A), text: profilePage(A, 'Connect'), extra: ['--pending', '10'], why: /no unused logged approval/ },
      { n: 3, url: URL_OF(C), text: profilePage(C, 'Connect'), extra: ['--pending', '10'], why: /connection notes are off/ },
      { n: 2, url: URL_OF('Sam Other'), text: profilePage(B, 'Message'), extra: [], why: /not the saved profile/ },
      { n: 2, url: URL_OF(B), text: profilePage(B, 'Message Try Premium to send InMail'), extra: [], why: /not a 1st-degree/ },
    ];
    for (const c of cases) {
      const res = await cli(p, ['pending', ...ids(c.n), '--url', c.url, '--page-file', page(p, `case${c.n}`, c.text), ...c.extra]);
      assert.equal(res.code, 3, res.text);
      assert.match(res.text, c.why);
    }
    assert.ok(!(await actions(p)).includes('linkedin.pending'));
  } finally {
    p.cleanup();
  }
});

test('a CAPTCHA page stops every LinkedIn job: pending records the guard stop and clicks nothing', async () => {
  const p = await pack('2');
  try {
    const res = await cli(p, ['pending', ...ids(2), '--url', URL_OF(B), '--page-file', page(p, 'cap', 'Quick security check\nLet us know you are not a robot')]);
    assert.equal(res.code, 3, res.text);
    const log = await readLog(p);
    assert.ok(log.some((r) => r.action === 'linkedin.guard' && /state=captcha/.test(r.detail)), 'guard stop recorded');
    assert.ok(!log.some((r) => r.action === 'linkedin.pending'));
  } finally {
    p.cleanup();
  }
});

test('an unconfirmed click keeps the item spent, and the LinkedIn gap makes the next send wait', async () => {
  const p = await pack('1,2');
  try {
    const before = page(p, 'a', profilePage(A, 'Connect More'));
    assert.equal((await cli(p, ['pending', ...ids(1), '--url', URL_OF(A), '--page-file', before, '--pending', '40'])).code, 0);
    const done = await cli(p, ['done', ...ids(1), '--page-file', before]);
    assert.equal(done.code, 5, done.text);
    assert.ok(!(await actions(p)).includes('linkedin.connect'));
    const next = await cli(p, ['next']);
    assert.equal(next.code, 4, `the gap after the pending click: ${next.text}`);
    assert.match(next.text, /item 2 .* waits/);
  } finally {
    p.cleanup();
  }
});

test('a stop page at done records the stop and tells the agent to touch nothing; a send log for another person is refused', async () => {
  const p = await pack('2');
  try {
    assert.equal((await cli(p, ['pending', ...ids(2), '--url', URL_OF(B), '--page-file', page(p, 'b', profilePage(B, '· 1st Message More'))])).code, 0);
    const { spawnSync } = await import('node:child_process');
    const wrong = spawnSync(process.execPath, [join(process.cwd(), 'scripts', 'budget.mjs'), 'log', 'linkedin.message', ...ids(2), '--target', A, '--company', ACME, '--approval', 'send 2', '--root', p.root, '--data-dir', p.dataDir, '--today', DAY], { encoding: 'utf8' });
    assert.equal(wrong.status, 3, wrong.stdout + wrong.stderr);
    assert.match(wrong.stdout, new RegExp(`linkedin\\.pending row is for ${B}`));
    const done = await cli(p, ['done', ...ids(2), '--page-file', page(p, 'cap', 'Quick security check\nLet us know you are not a robot')]);
    assert.equal(done.code, 5, done.text);
    assert.match(done.text, /Touch nothing on LinkedIn/);
    const log = await readLog(p);
    assert.ok(log.some((r) => r.action === 'linkedin.guard' && /state=captcha/.test(r.detail)), 'guard stop recorded');
    assert.ok(!log.some((r) => r.action === 'linkedin.message'));
  } finally {
    p.cleanup();
  }
});

test('next keeps looking past a connection request that needs the pending count', async () => {
  const p = await pack('1,2');
  try {
    const res = await cli(p, ['next']);
    assert.equal(res.code, 0, res.text);
    assert.match(res.text, /--pending <count>/);
    assert.match(res.text, new RegExp(`next is item 2 .*${B}`));
  } finally {
    p.cleanup();
  }
});
