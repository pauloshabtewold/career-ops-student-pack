// scripts/outreach-day.mjs: today's companies and the warm-up companies ranked 11 to 50 get contacts in lane order; a new
// LinkedIn contact gets a connection request with no note, an accepted contact at a company applied to today a same-day
// message naming the role but never the job id, a contact who replied a referral ask by job id, a university recruiter
// with a sourced address an intro email on their weekday morning, and a referral after applying a referral-link email. Drafts that fail
// the shape or fact checks are asked for once more, then held. Nothing is sent. Synthetic people and companies only.
//
// Run:  node --test tests/scripts/outreach-day.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { serializeTsv } from '../../lib/tsv.mjs';
import { FOUND_FILE, FOUND_HEADER, outreachDay, planDay, readTemplates } from '../../scripts/outreach-day.mjs';
import { DEFAULT_TEMPLATES, draftPrompt, hasFirstMessageAsk, parseTemplates } from '../../lib/shared/outreach-text.mjs';
import { makeRoot } from '../helpers/script-harness.mjs';

const TODAY = '2026-12-03';
const NOW = Date.parse('2026-12-03T14:00:00Z');
const CV = '# Sam Placeholder\n\nState University, B.S. Computer Science, 2027\n\n## Experience\n\n### Example Labs\n**Software Engineering Intern**\nJune 2026 - August 2026\n- Built a Python service that cut report time by 40 percent\n';
const queue = Array.from({ length: 15 }, (_, i) => ({ company: `Co${i + 1} Example`, title: 'Software Engineering Intern', url: `https://boards.greenhouse.io/co${i + 1}/jobs/40${String(i).padStart(5, '0')}` }));
const found = (rows) => serializeTsv(FOUND_HEADER, rows.map((r) => ({ found: TODAY, degree: '2', mutual: '3', email: '', email_source: '', profile_url: '', timezone: '', source: 'linkedin', ...r })));

function setup({ contacts = [], actions = [], foundRows, config = '' } = {}) {
  const r = makeRoot({ config: `daily_target: 2\noutreach:\n  school: "State University"\n  linkedin_url: "https://www.linkedin.com/in/sam-placeholder"\n${config}` });
  r.write('cv.md', CV);
  writeFileSync(join(r.data, FOUND_FILE), found(foundRows ?? [
    { company: 'Co1 Example', name: 'Riley Sample', headline: 'University Recruiter at Co1 Example', email: 'riley.sample@co1.example.com', email_source: 'posting' },
    { company: 'Co1 Example', name: 'Morgan Mock', headline: 'Software Engineer I' },
    { company: 'Co1 Example', name: 'Casey Stub', headline: 'Senior Staff Engineer' },
    { company: 'Co12 Example', name: 'Jordan Fixture', headline: 'Software Engineer, State University alum' },
  ]));
  if (contacts.length) writeFileSync(join(r.data, 'contacts.tsv'), serializeTsv(['date', 'company', 'name', 'stage'], contacts));
  if (actions.length) writeFileSync(join(r.data, 'action-log.tsv'), serializeTsv(['ts', 'date', 'session', 'action', 'target', 'company', 'approval', 'detail'], actions));
  return { r, paths: { root: r.root, dataDir: r.data, configDir: join(r.root, 'config'), packRoot: '' } };
}

const mx = { resolveMx: async () => [{ exchange: 'mx.example.com', priority: 10 }], env: {} };
const INTRO = 'I am a computer science student at State University, and I am applying for the Software Engineering Intern role, job id JOBID. Last summer at Example Labs I built a Python service that cut report time by 40 percent, and I would like to bring that kind of work to your team. Could you tell me what the team looks for in interns, or whether there is a good time for a short call this month?';
// A fake drafting call: reads the ids and kinds from the prompt and writes a body for each.
function fakeHeadless({ bad = false } = {}) {
  const calls = [];
  const fn = async ({ prompt, step }) => {
    calls.push({ prompt, step });
    const jobId = /Job id: (\S+)/.exec(prompt)?.[1] ?? '';
    const drafts = [...prompt.matchAll(/- id (\d+): (linkedin|email) (\S+)/g)].map(([, id, , kind]) => ({
      id,
      subject: kind === 'intro' ? 'State University student, Software Engineering Intern' : '',
      body: bad && calls.length === 1 ? 'I led a team of 12 at Globex Example. https://example.com/x' : kind === 'intro' ? INTRO.replace('JOBID', jobId) : kind === 'same-day' ? 'I applied today for the Software Engineering Intern role. What do you enjoy most about the team?' : `Thank you for the advice. Would you be comfortable referring me for job id ${jobId}?`,
    }));
    return { text: JSON.stringify({ drafts }) };
  };
  return { fn, calls };
}

test('a full day: connect with no note, recruiter email in the morning, one per company per channel, all batched', async () => {
  const { r, paths } = setup();
  const lines = [];
  try {
    const h = fakeHeadless();
    const res = await outreachDay({ paths, today: TODAY, deps: { verify: false, queue, headless: h.fn, nowMs: NOW, email: mx, lessons: '' }, say: (l) => lines.push(l) });
    const byTarget = Object.fromEntries(res.items.map((it) => [it.target, it]));
    assert.equal(byTarget['Morgan Mock'].action, 'connect');
    assert.equal(byTarget['Morgan Mock'].message, '', 'connection requests carry no note');
    assert.equal(byTarget['Casey Stub'], undefined, 'senior staff is not a lane');
    assert.equal(byTarget['Riley Sample'].channel, 'email');
    assert.equal(byTarget['Riley Sample'].to, 'riley.sample@co1.example.com');
    assert.match(byTarget['Riley Sample'].message, /^Hi Riley,/);
    assert.match(byTarget['Riley Sample'].message, /linkedin\.com\/in\/sam-placeholder/);
    assert.equal(byTarget['Riley Sample'].not_before, '2026-12-03T14:30:00.000Z', '08:30 in the student zone (no recipient zone)');
    assert.equal(byTarget['Jordan Fixture'].action, 'connect', 'warm-up company ranked 12');
    assert.ok(res.items.every((it) => it.not_before), 'every item is scheduled');
    assert.equal(res.ids.length, 1);
    const batch = JSON.parse(readFileSync(join(r.data, 'batches', `${res.ids[0]}.json`), 'utf8'));
    assert.equal(batch.approved, null, 'waits for the student');
    assert.equal(h.calls.length, 1, 'one drafting call for the one company with a written message');
    assert.match(readFileSync(join(r.data, 'outreach', 'features.tsv'), 'utf8'), /email\tintro/);
  } finally {
    r.cleanup();
  }
});

test('same-day message to an accepted contact names the role but not the job id; a referral ask after two exchanges names it', async () => {
  const contacts = [{ date: '2026-11-20', company: 'Co2 Example', name: 'Avery Example', stage: 'accepted' }, { date: '2026-11-20', company: 'Co13 Example', name: 'Quinn Example', stage: 'accepted' }];
  const actions = [
    { ts: '2026-11-22T15:00:00Z', date: '2026-11-22', session: 's', action: 'linkedin.message', target: 'Quinn Example', company: 'Co13 Example', approval: 'send all', detail: '' },
    { ts: '2026-11-23T15:00:00Z', date: '2026-11-23', session: 's', action: 'linkedin.reply', target: 'Quinn Example', company: 'Co13 Example', approval: '', detail: '' },
    { ts: '2026-11-25T15:00:00Z', date: '2026-11-25', session: 's', action: 'linkedin.message', target: 'Quinn Example', company: 'Co13 Example', approval: 'send all', detail: '' },
    { ts: '2026-11-26T15:00:00Z', date: '2026-11-26', session: 's', action: 'linkedin.reply', target: 'Quinn Example', company: 'Co13 Example', approval: '', detail: '' },
  ];
  const { r, paths } = setup({ contacts, actions, foundRows: [] });
  try {
    const res = await outreachDay({ paths, today: TODAY, deps: { verify: false, queue, headless: fakeHeadless().fn, nowMs: NOW, email: mx, lessons: '' }, say: () => {} });
    const sameDay = res.items.find((it) => it.target === 'Avery Example');
    assert.equal(sameDay.action, 'same-day');
    assert.match(sameDay.message, /Software Engineering Intern/);
    assert.doesNotMatch(sameDay.message, /4000001/, 'a same-day message leaves out the job id');
    assert.doesNotMatch(sameDay.message, /refer/i, 'a first message carries no referral ask');
    const ask = res.items.find((it) => it.target === 'Quinn Example');
    assert.equal(ask.action, 'referral-ask');
    assert.match(ask.message, /4000012/);
  } finally {
    r.cleanup();
  }
});

test('one reply is not enough for a referral ask: outreach-state needs two exchanges', async () => {
  const contacts = [{ date: '2026-11-20', company: 'Co13 Example', name: 'Quinn Example', stage: 'accepted' }];
  const actions = [
    { ts: '2026-11-25T15:00:00Z', date: '2026-11-25', session: 's', action: 'linkedin.message', target: 'Quinn Example', company: 'Co13 Example', approval: 'send all', detail: '' },
    { ts: '2026-11-26T15:00:00Z', date: '2026-11-26', session: 's', action: 'linkedin.reply', target: 'Quinn Example', company: 'Co13 Example', approval: '', detail: '' },
  ];
  const { r, paths } = setup({ contacts, actions, foundRows: [] });
  try {
    const res = await outreachDay({ paths, today: TODAY, deps: { verify: false, queue, headless: fakeHeadless().fn, nowMs: NOW, email: mx, lessons: '' }, say: () => {} });
    assert.equal(res.items.find((it) => it.target === 'Quinn Example' && it.action === 'referral-ask'), undefined, JSON.stringify(res.items.map((i) => [i.target, i.action])));
  } finally {
    r.cleanup();
  }
});

test('a draft that invents facts or carries a link is asked for once more, then held', async () => {
  const { r, paths } = setup();
  try {
    const h = fakeHeadless({ bad: true });
    const res = await outreachDay({ paths, today: TODAY, deps: { verify: false, queue, headless: h.fn, nowMs: NOW, email: mx, lessons: '' }, say: () => {} });
    assert.equal(h.calls.length, 2, 'one repair call');
    assert.match(h.calls[1].prompt, /broke the rules/);
    assert.ok(res.items.find((it) => it.target === 'Riley Sample'), 'the repaired draft is batched');
    const always = async () => ({ text: JSON.stringify({ drafts: [{ id: '1', subject: 'Hi', body: 'I led a team of 12 at Globex Example.' }] }) });
    const { r: r2, paths: p2 } = setup();
    try {
      const res2 = await outreachDay({ paths: p2, today: TODAY, deps: { verify: false, queue, headless: always, nowMs: NOW, email: mx, lessons: '' }, say: () => {} });
      assert.equal(res2.items.find((it) => it.target === 'Riley Sample'), undefined);
      assert.match(res2.flagged[0].flags.join(' '), /locked-fact|words/);
    } finally {
      r2.cleanup();
    }
  } finally {
    r.cleanup();
  }
});

test('an address without a source is never used; a domain with no mail server is skipped', async () => {
  const rows = [{ company: 'Co1 Example', name: 'Riley Sample', headline: 'University Recruiter', email: 'riley@co1.example.com', email_source: '' }];
  const { r, paths } = setup({ foundRows: rows });
  try {
    const res = await outreachDay({ paths, today: TODAY, deps: { verify: false, queue, headless: fakeHeadless().fn, nowMs: NOW, email: mx, lessons: '' }, say: () => {} });
    assert.equal(res.items.filter((it) => it.channel === 'email').length, 0);
    assert.equal(res.items.find((it) => it.target === 'Riley Sample')?.action, 'connect', 'the recruiter is reached on LinkedIn instead');
  } finally {
    r.cleanup();
  }
  const sourced = [{ company: 'Co1 Example', name: 'Riley Sample', headline: 'University Recruiter', email: 'riley@co1.example.com', email_source: 'posting' }];
  const { r: r2, paths: p2 } = setup({ foundRows: sourced });
  try {
    const noMx = { resolveMx: async () => { throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' }); }, env: {} };
    const res = await outreachDay({ paths: p2, today: TODAY, deps: { verify: false, queue, headless: fakeHeadless().fn, nowMs: NOW, email: noMx, lessons: '' }, say: () => {} });
    assert.equal(res.items.filter((it) => it.channel === 'email').length, 0);
  } finally {
    r2.cleanup();
  }
});

test('a referral after applying drafts a code-written email asking the recruiter to link it by job id', async () => {
  const { r, paths } = setup({
    contacts: [{ date: '2026-12-01', company: 'Co3 Example', name: 'Avery Example', stage: 'referred' }],
    actions: [{ ts: '2026-11-28T15:00:00Z', date: '2026-11-28', session: 's', action: 'apply.submit', target: '', company: 'Co3 Example', approval: '', detail: 'batch=2026-11-28-apply-1;item=1' }],
    foundRows: [{ company: 'Co3 Example', name: 'Riley Sample', headline: 'Campus Recruiter', email: 'riley@co3.example.com', email_source: 'company-page' }],
  });
  try {
    mkdirSync(join(r.data, 'batches'), { recursive: true });
    writeFileSync(join(r.data, 'batches', '2026-11-28-apply-1.json'), JSON.stringify({ id: '2026-11-28-apply-1', items: [{ company: 'Co3 Example', role: 'Software Engineering Intern', link: 'https://boards.greenhouse.io/co3/jobs/4012345' }] }));
    const h = fakeHeadless();
    const res = await outreachDay({ paths, today: TODAY, deps: { verify: false, queue: queue.slice(3), headless: h.fn, nowMs: NOW, email: mx, lessons: '' }, say: () => {} });
    const link = res.items.find((it) => it.action === 'referral-link');
    assert.ok(link, JSON.stringify(res.items.map((i) => i.action)));
    assert.match(link.message, /job ID 4012345/);
    assert.match(link.message, /Avery Example/);
    assert.equal(link.to, 'riley@co3.example.com');
  } finally {
    r.cleanup();
  }
});

test('planDay: connects split half today, half warm-up; warm-up stops once a week ahead', () => {
  const people = queue.map((q, i) => ({ company: q.company, name: `Person ${i + 1}`, headline: 'Software Engineer I', degree: '2', mutual: '2' }));
  const plan = planDay({ queue, found: people, records: [], config: { daily_target: 2 }, nowMs: NOW, limits: { connect: 4, message: 10, email: 10 } });
  const connects = plan.jobs.filter((j) => j.kind === 'connect');
  assert.equal(connects.length, 4);
  assert.equal(connects.filter((j) => j.sameDay).length, 2);
  const warmed = queue.map((q) => ({ name: 'x', company: q.company, sheetStage: 'accepted', sheetAccepted: true, connects: 1, lastConnect: NOW - 86400000, accepts: [], withdrawn: false, messages: [], replies: [], nudges: [], declined: false }));
  const ahead = planDay({ queue, found: people, records: warmed, config: { daily_target: 2 }, nowMs: NOW, limits: { connect: 4, message: 10, email: 10 } });
  assert.equal(ahead.ahead, true);
  assert.equal(ahead.jobs.filter((j) => j.kind === 'connect').length, 0, 'every company already has an active LinkedIn contact');
});

test('outreach off drafts nothing', async () => {
  const { r, paths } = setup({ config: 'switches:\n  outreach: "off"\n' });
  try {
    const res = await outreachDay({ paths, today: TODAY, deps: { verify: false, queue, headless: async () => assert.fail('no call'), nowMs: NOW, email: mx }, say: () => {} });
    assert.equal(res.items.length, 0);
  } finally {
    r.cleanup();
  }
});

// Approved templates (owner rule, 2026-12-07): defaults ship in the shared module; the student's data-folder file
// replaces a kind.
test('templates: the prompt carries the template for each kind it drafts, and a user file replaces a default', async () => {
  const items = [{ id: '1', channel: 'linkedin', kind: 'same-day', contact: { name: 'Avery Example' } }, { id: '2', channel: 'email', kind: 'intro', contact: { name: 'Riley Example' } }];
  const prompt = draftPrompt({ items, posting: { company: 'Co2 Example', title: 'Intern', jobId: '4000002' }, templates: DEFAULT_TEMPLATES, tag: 't' });
  assert.ok(prompt.includes(DEFAULT_TEMPLATES['same-day']) && prompt.includes(DEFAULT_TEMPLATES.intro));
  assert.ok(!prompt.includes(DEFAULT_TEMPLATES['referral-ask']), 'only the kinds being drafted');
  for (const k of ['same-day', 'intro', 'reply']) assert.equal(hasFirstMessageAsk(DEFAULT_TEMPLATES[k]), false, k);
  assert.deepEqual(Object.keys(parseTemplates('## advice\nnot read by any drafter\n')), [], 'a kind with no default is skipped');
  assert.deepEqual(parseTemplates('# mine\n## same-day\n<!-- a note -->\nHi there, {role}?\n## nonsense\nx\n## intro\n\n'), { 'same-day': 'Hi there, {role}?' });
  const contacts = [{ date: '2026-11-20', company: 'Co2 Example', name: 'Avery Example', stage: 'accepted' }];
  const { r, paths } = setup({ contacts, foundRows: [] });
  try {
    writeFileSync(join(r.data, 'outreach-templates.md'), '## same-day\nMy own same-day shape, {role} ({job id}). What is your team like?\n');
    const own = readTemplates(r.data);
    assert.equal(own['same-day'], 'My own same-day shape, {role} ({job id}). What is your team like?');
    assert.equal(own.intro, DEFAULT_TEMPLATES.intro, 'other kinds keep the default');
    const seen = [];
    const fn = async (a) => { seen.push(a.prompt); return fakeHeadless().fn(a); };
    await outreachDay({ paths, today: TODAY, deps: { verify: false, queue, headless: fn, nowMs: NOW, email: mx, lessons: '' }, say: () => {} });
    assert.ok(seen.some((pr) => pr.includes('My own same-day shape')), 'outreach-day reads the templates file');
  } finally {
    r.cleanup();
  }
});
