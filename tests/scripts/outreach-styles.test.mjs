// Conversation styles in the drafting scripts: outreach-day draws a style at a same-day opener and records it once the
// opener is batched, outreach-drafts adds one Style line after the Task line of a warm opener, reply-watch reads a stored
// style without recording one, and a stored style outlives a narrowed active set. Stub drafting calls only; synthetic
// people and companies; nothing is sent.
//
// Run:  node --test tests/scripts/outreach-styles.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { STATE_FILE, STYLES_FILE, readStyles, recordStyles } from '../../lib/outreach-lessons.mjs';
import { resolvePaths } from '../../lib/paths.mjs';
import { serializeTsv } from '../../lib/tsv.mjs';
import { OUTREACH_STYLES, STYLE_IDS, styleGuidance } from '../../lib/shared/outreach-text.mjs';
import { FOUND_FILE, FOUND_HEADER, outreachDay } from '../../scripts/outreach-day.mjs';
import { draftPrompt, outreachDrafts } from '../../scripts/outreach-drafts.mjs';
import { outreachState } from '../../scripts/outreach-state.mjs';
import { main as replyWatch } from '../../scripts/reply-watch.mjs';
import { makeRoot } from '../helpers/script-harness.mjs';

const TODAY = '2026-12-03';
const NOW = Date.parse('2026-12-03T14:00:00Z');
const CV = '# Sam Placeholder\n\nState University, B.S. Computer Science, 2027\n\n## Experience\n\n### Example Labs\n**Software Engineering Intern**\nJune 2026 - August 2026\n- Built a Python service that cut report time by 40 percent\n';
const LOG = ['ts', 'date', 'session', 'action', 'target', 'company', 'approval', 'detail'];
const act = (date, action, target, company) => ({ ts: `${date}T15:00:00Z`, date, session: 's', action, target, company, approval: action.startsWith('linkedin.message') ? 'send all' : '', detail: '' });
const queue = Array.from({ length: 15 }, (_, i) => ({ company: `Co${i + 1} Example`, title: 'Software Engineering Intern', url: `https://boards.greenhouse.io/co${i + 1}/jobs/40${String(i).padStart(5, '0')}` }));
const mx = { resolveMx: async () => [{ exchange: 'mx.example.com', priority: 10 }], env: {} };
const AVERY = { date: '2026-11-20', company: 'Co2 Example', name: 'Avery Example', stage: 'accepted' };

function setup({ contacts = [], actions = [], foundRows = [], contactHeader = ['date', 'company', 'name', 'stage'] } = {}) {
  const r = makeRoot({ config: 'daily_target: 2\noutreach:\n  school: "State University"\n  linkedin_url: "https://www.linkedin.com/in/sam-placeholder"\n' });
  r.write('cv.md', CV);
  writeFileSync(join(r.data, FOUND_FILE), serializeTsv(FOUND_HEADER, foundRows.map((f) => ({ found: TODAY, degree: '2', mutual: '3', email: '', email_source: '', profile_url: '', timezone: '', source: 'linkedin', ...f }))));
  if (contacts.length) writeFileSync(join(r.data, 'contacts.tsv'), serializeTsv(contactHeader, contacts));
  if (actions.length) writeFileSync(join(r.data, 'action-log.tsv'), serializeTsv(LOG, actions));
  return { r, paths: { root: r.root, dataDir: r.data, configDir: join(r.root, 'config'), packRoot: '' } };
}
const ledgerRows = (r) => (r.exists(`data/${STYLES_FILE}`) ? r.read(`data/${STYLES_FILE}`).trim().split('\n').slice(1) : []);
function writeLedger(r, rows) {
  mkdirSync(join(r.data, 'outreach'), { recursive: true });
  r.write(`data/${STYLES_FILE}`, `${['date\tname\tcompany\tstyle', ...rows].join('\n')}\n`);
}

const INTRO = 'I am a computer science student at State University, and I am applying for the Software Engineering Intern role, job id JOBID. Last summer at Example Labs I built a Python service that cut report time by 40 percent, and I would like to bring that kind of work to your team. Could you tell me what the team looks for in interns, or whether there is a good time for a short call this month?';
// outreach-day's drafting call: a body per id and kind in the prompt; bad writes an invented fact every time.
function dayHeadless({ bad = false } = {}) {
  const prompts = [];
  const fn = async ({ prompt }) => {
    prompts.push(prompt);
    const jobId = /Job id: (\S+)/.exec(prompt)?.[1] ?? '';
    const drafts = [...prompt.matchAll(/- id (\d+): (linkedin|email) (\S+)/g)].map(([, id, , kind]) => ({
      id,
      subject: kind === 'intro' ? 'State University student, Software Engineering Intern' : '',
      body: bad ? 'I led a team of 12 at Globex Example.' : kind === 'intro' ? INTRO.replace('JOBID', jobId) : kind === 'same-day' ? 'I applied today for the Software Engineering Intern role. What do you enjoy most about the team?' : `Thank you for the advice. Would you be comfortable referring me for job id ${jobId}?`,
    }));
    return { text: JSON.stringify({ drafts }) };
  };
  return { fn, prompts };
}
const day = (paths, h, extra = {}, flags = {}) => outreachDay({ paths, today: TODAY, flags, deps: { verify: false, queue, headless: h.fn, nowMs: NOW, email: mx, lessons: '', ...extra }, say: () => {} });

// outreach-drafts' calls: a clean body for every drafting step, an empty verdict for the claim check.
function draftsHeadless() {
  const prompts = [];
  const fn = async (opts) => {
    prompts.push({ step: opts.step, prompt: String(opts.prompt) });
    return { text: opts.step === 'outreach-verify' ? JSON.stringify({ unsupported: [] }) : 'Thanks for connecting. How did you get started on your team?', model: 'sonnet', usage: null };
  };
  return { fn, prompts };
}
const DRAFTS_DAY = '2026-03-10';
const BLAKE = 'Blake Example';
const ACME = 'Acme Example';
const accepted = (role = '') => setup({
  contacts: [{ date: '2026-03-07', company: ACME, name: BLAKE, stage: 'accepted', ...(role ? { role } : {}) }],
  actions: [act('2026-03-04', 'linkedin.connect', BLAKE, ACME), act('2026-03-07', 'linkedin.accept', BLAKE, ACME)],
  contactHeader: role ? ['date', 'company', 'name', 'stage', 'role'] : ['date', 'company', 'name', 'stage'],
});
const drafts = (paths, h, extra = {}) => outreachDrafts({ paths: resolvePaths({ root: paths.root, dataDir: paths.dataDir }), today: DRAFTS_DAY, replies: [], deps: { headless: h.fn, nowMs: Date.parse('2026-03-10T15:00:00Z'), t5On: false, lessons: '', ...extra }, say: () => {} });
const linesAfterTask = (prompt) => {
  const lines = prompt.split('\n');
  const at = lines.findIndex((l) => l.startsWith('Task: '));
  return lines.slice(at + 1);
};

// M-002-S1
test('M-002-S1-gprg a same-day opener to an accepted contact with no message carries a style, its prompt the style block, and one ledger row', async () => {
  const { r, paths } = setup({ contacts: [AVERY], foundRows: [{ company: 'Co1 Example', name: 'Morgan Mock', headline: 'Software Engineer I' }] });
  try {
    const h = dayHeadless();
    const res = await day(paths, h);
    const item = res.items.find((it) => it.target === 'Avery Example');
    assert.equal(item.action, 'same-day');
    assert.ok(STYLE_IDS.includes(item.style), `style field: ${item.style}`);
    const prompt = h.prompts.find((p) => p.includes('Avery Example'));
    assert.ok(prompt.includes('Conversation style by draft'), 'the style block is in the prompt');
    assert.ok(prompt.includes(`: ${OUTREACH_STYLES[item.style].opener}`), 'with the opener guidance of the drawn style');
    assert.deepEqual(ledgerRows(r), [`${TODAY}\tAvery Example\tCo2 Example\t${item.style}`]);
    const connect = res.items.find((it) => it.target === 'Morgan Mock');
    assert.equal(connect.action, 'connect');
    assert.equal('style' in connect, false, 'a connect item carries no style');
  } finally {
    r.cleanup();
  }
});

// M-002-S2
test('M-002-S2-gprg a warm opener gets one Style line right after the Task line; reply-watch uses a stored style and records none', async () => {
  const { r, paths } = accepted();
  try {
    const h = draftsHeadless();
    await drafts(paths, h);
    const warm = h.prompts.find((p) => p.step === 'outreach-warm-opener');
    const style = readStyles(r.data).get(`${BLAKE.toLowerCase()}|${ACME.toLowerCase()}`)?.style;
    assert.ok(STYLE_IDS.includes(style), 'the drawn style is recorded once the draft is batched');
    assert.equal(linesAfterTask(warm.prompt)[0], `Style: ${styleGuidance(style, 'warm-opener')}`);
    assert.equal(warm.prompt.split('\nStyle: ').length, 2, 'one Style line');
    for (const v of h.prompts.filter((p) => p.step === 'outreach-verify')) assert.doesNotMatch(v.prompt, /^Style: /m, 'the claim check never sees the style');
  } finally {
    r.cleanup();
  }

  const rw = makeRoot({ config: 'outreach:\n  school: "State University"\n' });
  try {
    rw.write('cv.md', CV);
    writeFileSync(join(rw.data, 'action-log.tsv'), serializeTsv(LOG, [act('2026-12-01', 'linkedin.message', 'Jordan Fixture', 'Example Robotics')]));
    writeLedger(rw, ['2026-11-30\tJordan Fixture\tExample Robotics\tlong-rapport']);
    const input = join(rw.root, 'inbox.json');
    writeFileSync(input, JSON.stringify([{ id: 'm1', ts: '2026-12-03T14:00:00Z', channel: 'linkedin', from: 'Jordan Fixture', subject: '', text: 'Good to hear from you. What are you studying these days?' }]));
    const prompts = [];
    const headless = async ({ prompt }) => {
      prompts.push(prompt);
      return { text: JSON.stringify({ drafts: [{ id: '1', subject: '', body: 'Computer science at State University. How did you get into robotics?' }] }) };
    };
    const code = await replyWatch(['poll', '--input', input, '--root', rw.root, '--data-dir', rw.data, '--today', '2026-12-03'], { verify: false, say: () => {}, nowFn: () => new Date('2026-12-03T15:00:00Z'), headless });
    assert.equal(code, 0);
    assert.equal(prompts.length, 1);
    assert.ok(prompts[0].includes(`- id 1: ${OUTREACH_STYLES['long-rapport'].reply}`), 'the stored style reaches the reply prompt');
    const batch = JSON.parse(readFileSync(join(rw.data, 'batches', '2026-12-03-outreach-1.json'), 'utf8'));
    assert.equal(batch.items[0].style, 'long-rapport');
    assert.deepEqual(ledgerRows(rw), ['2026-11-30\tJordan Fixture\tExample Robotics\tlong-rapport'], 'reply-watch adds no ledger row');
  } finally {
    rw.cleanup();
  }
});

// M-002-S5
test('M-002-S5-gprg an earlier message keeps a contact unstyled, a stored style outlives narrowing, and the T5 path draws none', async () => {
  // A contact messaged six days ago with no answer is due a follow-up: no stored style, so none is drawn.
  const late = setup({
    contacts: [{ date: '2026-03-01', company: ACME, name: BLAKE, stage: 'accepted' }],
    actions: [act('2026-03-01', 'linkedin.connect', BLAKE, ACME), act('2026-03-02', 'linkedin.accept', BLAKE, ACME), act('2026-03-04', 'linkedin.message', BLAKE, ACME)],
  });
  try {
    const h = draftsHeadless();
    await drafts(late.paths, h);
    const follow = h.prompts.find((p) => p.step === 'outreach-follow-up');
    assert.ok(follow, 'a follow-up is drafted');
    assert.doesNotMatch(follow.prompt, /^Style: /m);
    assert.deepEqual(ledgerRows(late.r), []);
  } finally {
    late.r.cleanup();
  }

  const { r, paths } = setup({ contacts: [AVERY] });
  try {
    writeLedger(r, ['2026-11-25\tAvery Example\tCo2 Example\tcommon-ground']);
    r.write(`data/${STATE_FILE}`, JSON.stringify({ lastRun: '2026-11-29', styles: { active: ['short-call'], decided: '2026-11-29', metric: 'reply' } }));
    const h = dayHeadless();
    const res = await day(paths, h);
    assert.equal(res.items.find((it) => it.target === 'Avery Example').style, 'common-ground', 'the stored style stays');
    assert.ok(h.prompts[0].includes(OUTREACH_STYLES['common-ground'].opener));
    assert.equal(ledgerRows(r).length, 1, 'no second row');
  } finally {
    r.cleanup();
  }

  const t5 = accepted('Software Engineer');
  try {
    const h = draftsHeadless();
    await drafts(t5.paths, h, { t5On: true });
    const warm = h.prompts.find((p) => p.step === 'outreach-warm-opener');
    assert.match(warm.prompt, /The body already opens with this sentence code writes/, 'the T5 path applies');
    assert.doesNotMatch(warm.prompt, /^Style: /m);
    const items = JSON.parse(readFileSync(join(t5.r.data, 'batches', `${DRAFTS_DAY}-outreach-1.json`), 'utf8')).items;
    assert.equal('style' in items[0], false);
    assert.deepEqual(ledgerRows(t5.r), []);
  } finally {
    t5.r.cleanup();
  }
});

// M-002-S6
test('M-002-S6-gprg a held draft and a dry run record no style, and a contact never gets a second ledger row', async () => {
  const held = setup({ contacts: [AVERY] });
  try {
    const res = await day(held.paths, dayHeadless({ bad: true }));
    assert.equal(res.flagged.length, 1, 'the same-day draft is held');
    assert.deepEqual(ledgerRows(held.r), []);
  } finally {
    held.r.cleanup();
  }
  const dry = setup({ contacts: [AVERY] });
  try {
    await day(dry.paths, dayHeadless(), {}, { dryRun: true });
    assert.deepEqual(ledgerRows(dry.r), []);
  } finally {
    dry.r.cleanup();
  }
  const twice = setup({ contacts: [AVERY] });
  try {
    await day(twice.paths, dayHeadless());
    await day(twice.paths, dayHeadless());
    assert.equal(ledgerRows(twice.r).length, 1);
    const row = { date: TODAY, name: 'AVERY EXAMPLE', company: 'co2 example', style: 'short-call' };
    assert.equal(await recordStyles(twice.r.data, [row, row]), 0, 'an existing contact, in any case, is not written again');
    assert.equal(ledgerRows(twice.r).length, 1);
  } finally {
    twice.r.cleanup();
  }
});

// M-002-S8
test('M-002-S8-gprg email items carry no style and the outreach-drafts text before the Task line is the same styled or not', async () => {
  const { r, paths } = setup({ contacts: [AVERY], foundRows: [{ company: 'Co1 Example', name: 'Riley Sample', headline: 'University Recruiter at Co1 Example', email: 'riley.sample@co1.example.com', email_source: 'posting' }] });
  try {
    const h = dayHeadless();
    const res = await day(paths, h);
    const mail = res.items.find((it) => it.channel === 'email');
    assert.ok(mail, 'an intro email is drafted');
    assert.equal('style' in mail, false);
  } finally {
    r.cleanup();
  }
  const base = { cv: CV, contact: { name: BLAKE, company: ACME }, roundTag: 'aaaa1111', tag: 'bbbb2222' };
  const before = (p) => p.slice(0, p.indexOf('\nTask: '));
  for (const action of ['warm-opener', 'follow-up', 'reply', 'referral-ask']) {
    const plain = draftPrompt({ ...base, action, replyText: action === 'reply' ? 'What are you studying?' : '' });
    const styled = draftPrompt({ ...base, action, replyText: action === 'reply' ? 'What are you studying?' : '', style: 'long-rapport' });
    assert.equal(before(styled), before(plain), action);
    assert.equal(draftPrompt({ ...base, action, replyText: action === 'reply' ? 'What are you studying?' : '', style: '' }), plain, `${action}: no style, same prompt`);
  }
});

// M-002-S4: the style's referral bar reaches both call sites, outreach-day planDay and outreach-state, read from the
// ledger on disk. Quinn has had two exchanges, the last reply unanswered, and Co13 has an open posting.
test('M-002-S4-gprg a long-rapport contact at two exchanges gets a reply from outreach-state and no referral ask from outreach-day; unstyled gets the ask', async () => {
  const QUINN = { date: '2026-11-20', company: 'Co13 Example', name: 'Quinn Example', stage: 'accepted' };
  const talk = [
    act('2026-11-22', 'linkedin.message', 'Quinn Example', 'Co13 Example'),
    act('2026-11-23', 'linkedin.reply', 'Quinn Example', 'Co13 Example'),
    act('2026-11-25', 'linkedin.message', 'Quinn Example', 'Co13 Example'),
    act('2026-11-26', 'linkedin.reply', 'Quinn Example', 'Co13 Example'),
  ];
  for (const styled of [true, false]) {
    const { r, paths } = setup({ contacts: [QUINN], actions: talk });
    try {
      r.write('data/pipeline.md', '# Pipeline\n\n## Pending\n- [ ] https://boards.greenhouse.io/co13/jobs/4000012 | Co13 Example | Software Engineering Intern | Remote\n');
      if (styled) writeLedger(r, ['2026-11-22\tQuinn Example\tCo13 Example\tlong-rapport']);
      const st = await outreachState(r.data, NOW, { styles: readStyles(r.data) });
      const quinn = st.due.find((d) => d.name === 'Quinn Example');
      const res = await day(paths, dayHeadless());
      const asks = res.items.filter((it) => it.target === 'Quinn Example' && it.action === 'referral-ask');
      if (styled) {
        assert.equal(quinn?.action, 'reply', JSON.stringify(st.due));
        assert.equal(quinn.style, 'long-rapport');
        assert.equal(asks.length, 0, JSON.stringify(res.items.map((i) => [i.target, i.action])));
      } else {
        assert.equal(quinn?.action, 'referral-ask', JSON.stringify(st.due));
        assert.equal(quinn.style, '');
        assert.equal(asks.length, 1, JSON.stringify(res.items.map((i) => [i.target, i.action])));
      }
    } finally {
      r.cleanup();
    }
  }
});
