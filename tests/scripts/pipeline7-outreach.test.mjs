// Pipeline 7, pack outreach (M-013): one combined lane query per company with the student's school OR'd in (or one
// 'alumni lane skipped' line when none is set), at most 2 contact-search reads per company per local day under the
// unchanged hourly limit, styles never narrowed by the pack, drafting on Claude Sonnet whenever the claude CLI is there
// (else the configured codex agent, said in one line), company domains on found rows and openers for 1st-degree
// contacts, and one optional setup question for the school. Synthetic people and companies; every model call is a stub.
//
// Run:  node --test tests/scripts/pipeline7-outreach.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runHeadless } from '../../lib/headless.mjs';
import { STATE_FILE, STYLES_FILE, readActiveStyles, weeklyLessons } from '../../lib/outreach-lessons.mjs';
import { resolvePaths } from '../../lib/paths.mjs';
import { catalogProblems, findSetting } from '../../lib/shared/settings-change.mjs';
import { STYLE_IDS } from '../../lib/shared/outreach-text.mjs';
import { laneSearch } from '../../lib/shared/outreach-plan.mjs';
import { serializeTsv } from '../../lib/tsv.mjs';
import { CEILINGS } from '../../scripts/budget.mjs';
import { COMPANY_READS_PER_DAY, NO_SCHOOL_LINE, READS_FILE, main as contactSearch } from '../../scripts/contact-search.mjs';
import { CODEX_DRAFTING_LINE, draftAgent, outreachDrafts } from '../../scripts/outreach-drafts.mjs';
import { companyDomains, connectionContacts, planDay } from '../../scripts/outreach-day.mjs';
import { CATALOG } from '../../scripts/settings.mjs';
import { schoolAsk } from '../../scripts/setup-flow.mjs';
import { makeRoot } from '../helpers/script-harness.mjs';
import { CV, DAY, PROFILE } from '../helpers/outreach-verify-harness.mjs';

const OPEN = 'chrome_in_schedule: "yes"\n';
const ACK = (school) => `outreach:\n  linkedin_risk_ack: "2026-12-07"\n${school === null ? '' : `  school: "${school}"\n`}`;
const PASS = { result: 'pass' };
const LIVE = (company) => ['Riley Sample • 2nd', `University Recruiter at ${company}`, '4 mutual connections', 'https://www.linkedin.com/in/riley-sample-ex/'].join('\n');
const NOBODY = (company) => ['Pat Elsewhere • 3rd+', `Engineering Manager at Other ${company}`].join('\n');
const cli = async (r, argv, deps = {}) => {
  const lines = [];
  const code = await contactSearch([...argv, '--root', r.root, '--data-dir', r.data, '--today', '2026-12-03'], { say: (l) => lines.push(l), nowFn: () => new Date('2026-12-03T16:00:00Z'), ...deps });
  return { code, out: lines.join('\n') };
};
const keywordsOf = (url) => new URL(url).searchParams.get('keywords');

// M-013-S1 / AC1
test('M-013-AC1 the people search for a company is one lane query with the school OR\'d into the keywords', async () => {
  const withSchool = keywordsOf(laneSearch('Example Robotics', { school: 'State University' }));
  assert.match(withSchool, /"university recruiter" OR .*"State University"/i);
  assert.match(withSchool, /"Example Robotics"$/);
  const faceted = new URL(laneSearch('Example Robotics', { school: 'State University', companyId: '12345' }));
  assert.equal(faceted.searchParams.get('currentCompany'), '["12345"]');
  assert.match(faceted.searchParams.get('keywords'), /"State University"/);
  const r = makeRoot({ config: `${OPEN}${ACK('State University')}` });
  try {
    const urls = [];
    // Page 1 fills both searched lanes (a recruiter and an engineer), so no page 2 is read (nextLaneRead).
    const readPage = async ({ url }) => {
      urls.push(url);
      return { ok: true, output: [LIVE('Example Robotics'), 'Sam Sample • 2nd', 'Software Engineer at Example Robotics'].join('\n') };
    };
    const res = await cli(r, ['due'], { probe: PASS, queue: [{ company: 'Example Robotics' }], readPage });
    assert.equal(res.code, 0, res.out);
    assert.equal(urls.length, 1, 'one combined query, page 2 not needed');
    assert.match(keywordsOf(urls[0]), /"State University"/);
    assert.ok(!res.out.includes(NO_SCHOOL_LINE));
  } finally {
    r.cleanup();
  }
});

// M-013-S5 / AC5
test("M-013-AC5 an empty outreach.school leaves the school out of the lane query and prints 'alumni lane skipped: no school set'", async () => {
  assert.equal(NO_SCHOOL_LINE, 'alumni lane skipped: no school set');
  const r = makeRoot({ config: `${OPEN}${ACK(null)}` });
  try {
    const urls = [];
    const readPage = async ({ url }) => {
      urls.push(url);
      return { ok: true, output: LIVE('Example Robotics') };
    };
    const res = await cli(r, ['due'], { probe: PASS, queue: [{ company: 'Example Robotics' }], readPage });
    assert.equal(res.code, 0, res.out);
    assert.match(res.out, /contact-search: alumni lane skipped: no school set/);
    assert.equal(keywordsOf(urls[0]), keywordsOf(laneSearch('Example Robotics', { school: '' })));
    assert.doesNotMatch(keywordsOf(urls[0]), /State University/);
  } finally {
    r.cleanup();
  }
});

// M-013-S7 / AC8
test('M-013-AC8 a company gets at most 2 contact-search reads a local day; a third is refused and the hourly limit stays 3', async () => {
  assert.equal(COMPANY_READS_PER_DAY, 2);
  assert.equal(CEILINGS.linkedin_contact_search_per_hour.value, 3);
  assert.equal(CEILINGS.linkedin_contact_search_per_hour.period, 'hour');
  const r = makeRoot({ config: `${OPEN}${ACK('State University')}` });
  try {
    const urls = [];
    const readPage = async ({ url }) => {
      urls.push(url);
      return { ok: true, output: NOBODY('Example Robotics') };
    };
    const first = await cli(r, ['due'], { probe: PASS, queue: [{ company: 'Example Robotics' }], readPage });
    assert.equal(first.code, 0, first.out);
    assert.equal(urls.length, 2, 'page 1 had nobody in a lane, so page 2 was read, and no more');
    assert.equal(new URL(urls[1]).searchParams.get('page'), '2');
    assert.equal(r.read(`data/${READS_FILE}`).trim().split('\n').length, 3, 'header and two reads');
  } finally {
    r.cleanup();
  }
  // The same refusal through the scheduled run when the day's two reads were already spent.
  const s = makeRoot({ config: `${OPEN}${ACK('State University')}` });
  try {
    s.write(`data/${READS_FILE}`, 'date\tcompany\tpage\n2026-12-03\tExample Robotics\t1\n2026-12-03\tExample Robotics\t2\n');
    const res = await cli(s, ['due'], { probe: PASS, queue: [{ company: 'Example Robotics' }], readPage: async () => assert.fail('no third read today') });
    assert.match(res.out, /Example Robotics already had 2 people-search reads today; next read tomorrow/);
  } finally {
    s.cleanup();
  }
});

// M-013-S2 / AC2
test('M-013-AC2 the pack never removes a style for good: with a clear leader after three weeks and 40 contacts each the loser rotates back to the pool', async () => {
  const r = makeRoot();
  try {
    mkdirSync(join(r.data, 'outreach'), { recursive: true });
    const start = '2026-10-23';
    const replied = { 'warm-direct': 30, 'short-call': 1, 'long-rapport': 10, 'common-ground': 8 };
    const ledger = ['date\tname\tcompany\tstyle'];
    const actionRows = [];
    const act = (action, target, company, date) => ({ ts: `${date}T15:00:00.000Z`, date, session: 's1', action, target, company, approval: '', detail: '' });
    for (const style of STYLE_IDS) {
      for (let i = 1; i <= 40; i++) {
        const name = `Contact ${style} ${i}`;
        const company = `Co ${style} ${i} Example`;
        ledger.push(`${start}\t${name}\t${company}\t${style}`);
        actionRows.push(act('linkedin.message', name, company, start));
        if (i <= replied[style]) actionRows.push(act('linkedin.reply', name, company, '2026-10-25'));
      }
    }
    r.write(`data/${STYLES_FILE}`, `${ledger.join('\n')}\n`);
    const res = await weeklyLessons({ dataDir: r.data, root: r.root, today: '2026-11-22', agent: 'claude', actionRows, contactRows: [], headless: async () => assert.fail('no thread: no model call') });
    const state = JSON.parse(r.read(`data/${STATE_FILE}`));
    // warm-direct (30/40 replied) beats short-call (1/40); short-call is not retired, so it can enter again later.
    assert.deepEqual(state.styles.retired, [], 'no style is removed for good');
    assert.deepEqual(state.styles.active, ['warm-direct', 'long-rapport'], 'the winner stays, the next style enters');
    assert.deepEqual(readActiveStyles(r.data), ['warm-direct', 'long-rapport']);
    assert.equal(state.styles.metric, 'reply-accepted');
    assert.match(res.line, /warm-direct beat short-call on reply rate of accepted contacts \(75% vs 3%\); short-call goes back to the pool; long-rapport enters/);
  } finally {
    r.cleanup();
  }
});

// The drafting stub behind the real runHeadless (claude) or answering directly (codex): it records each call and replies
// with an empty verifier verdict or a short body.
function draftingRoot() {
  const r = makeRoot({ config: 'agent: codex\noutreach:\n  connect_notes: "on"\n' });
  r.write('cv.md', CV);
  r.write('config/profile.yml', PROFILE);
  r.write('data/contacts.tsv', serializeTsv(['date', 'company', 'name', 'stage', 'role'], []));
  r.write('data/pipeline.md', '# Pipeline\n\n## Pending\n\n');
  return r;
}
const BODY = 'Hi {first_name}, I am a computer science student and would value your view on the team. Would you share one thing you wish you knew as a new engineer?';
const reply = (step) => (step === 'outreach-verify' ? '{"unsupported": []}' : BODY);
const STATE = { due: [{ name: 'Alice Alpha', company: 'Acme Example', action: 'warm-opener' }], followups: [] };

// M-013-S3 / AC3
test('M-013-AC3 outreach drafting runs on Claude Sonnet when the claude CLI is available, even with agent codex', async () => {
  assert.equal(draftAgent({ agent: 'codex' }, () => {}, (a) => (a === 'claude' ? '/fake/claude' : '/fake/codex')), 'claude');
  const r = draftingRoot();
  try {
    const calls = [];
    const headless = (opts) => runHeadless({ ...opts, agentPath: `/fake/${opts.agent}`, platform: 'linux', runner: (cmd, args) => {
      calls.push({ agent: opts.agent, args: args.join(' ') });
      return JSON.stringify({ result: reply(opts.step), usage: { input_tokens: 100, output_tokens: 20 }, modelUsage: { 'claude-sonnet': {} } });
    } });
    const said = [];
    await outreachDrafts({ paths: resolvePaths({ root: r.root, dataDir: r.data }), today: DAY, replies: [], deps: { headless, state: STATE, t6On: false, resolveAgentPath: (a) => `/fake/${a}` }, say: (l) => said.push(String(l)) });
    assert.ok(calls.length >= 1);
    for (const c of calls) {
      assert.equal(c.agent, 'claude');
      assert.match(c.args, /--model sonnet\b/);
    }
    assert.ok(!said.some((l) => l.includes(CODEX_DRAFTING_LINE)));
  } finally {
    r.cleanup();
  }
});

// M-013-S6 / AC6
test("M-013-AC6 with Claude unavailable drafting runs on the configured codex agent, prints the codex line and sends nothing", async () => {
  assert.equal(CODEX_DRAFTING_LINE, 'outreach drafting on codex: Claude not available');
  const lines = [];
  assert.equal(draftAgent({ agent: 'codex' }, (l) => lines.push(l), (a) => (a === 'claude' ? null : '/fake/codex')), 'codex');
  assert.deepEqual(lines, ['outreach-drafts: outreach drafting on codex: Claude not available']);
  const r = draftingRoot();
  try {
    const agents = [];
    const headless = async (opts) => {
      agents.push(opts.agent);
      return { text: reply(opts.step), usage: null, model: 'medium' };
    };
    const said = [];
    await outreachDrafts({ paths: resolvePaths({ root: r.root, dataDir: r.data }), today: DAY, replies: [], deps: { headless, state: STATE, t6On: false, resolveAgentPath: (a) => (a === 'claude' ? null : '/fake/codex') }, say: (l) => said.push(String(l)) });
    assert.ok(agents.length >= 1);
    assert.ok(agents.every((a) => a === 'codex'), agents.join(','));
    assert.ok(said.includes('outreach-drafts: outreach drafting on codex: Claude not available'), said.join('\n'));
    const log = r.exists('data/action-log.tsv') ? r.read('data/action-log.tsv') : '';
    assert.doesNotMatch(log, /linkedin\.(connect|message)|gmail\.send/, 'drafting sends nothing');
  } finally {
    r.cleanup();
  }
});

// M-013-S4 / AC4
test('M-013-AC4 found rows get the company domain, Connections.csv contacts join as 1st-degree, and a 1st-degree contact gets an opener', () => {
  const r = makeRoot();
  try {
    r.write('portals.yml', 'tracked_companies:\n  - name: Globex Example\n    careers_url: https://careers.globex-example.com/jobs\n  - name: Initech Example\n    domain: initech-example.com\n');
    const queue = [{ company: 'Acme Example', url: 'https://jobs.acme-example.com/roles/1' }, { company: 'Globex Example', url: 'https://boards.greenhouse.io/globex/jobs/2' }];
    const domains = companyDomains({ portalsFile: join(r.root, 'portals.yml'), queue });
    assert.equal(domains.get('acme example'), 'acme-example.com');
    assert.equal(domains.get('globex example'), 'globex-example.com');
    assert.equal(domains.get('initech example'), 'initech-example.com');
  } finally {
    r.cleanup();
  }
  const csv = ['Notes:', '"Exported connections"', '', 'First Name,Last Name,URL,Email Address,Company,Position,Connected On', 'Fay,Connected,https://www.linkedin.com/in/fay-connected-ex,,Acme Example,"Software Engineer, Platform",01 Dec 2026', 'Gus,Elsewhere,https://www.linkedin.com/in/gus-ex,,Other Example,Engineer,01 Dec 2026'].join('\n');
  const known = connectionContacts(csv, [{ company: 'Acme Example' }]);
  assert.equal(known.length, 1);
  assert.equal(known[0].name, 'Fay Connected');
  assert.equal(known[0].degree, '1');
  assert.equal(known[0].source, 'known');
  assert.equal(known[0].headline, 'Software Engineer, Platform at Acme Example');
  // A 1st-degree contact at a company not applied to today gets an advice opener instead of a connect.
  const queue = [{ company: 'Co1 Example', title: 'Intern', url: 'https://boards.greenhouse.io/co1/jobs/1' }, { company: 'Co2 Example', title: 'Intern', url: 'https://boards.greenhouse.io/co2/jobs/2' }];
  const found = [{ company: 'Co2 Example', name: 'Fay Connected', headline: 'Software Engineer at Co2 Example', degree: 1, source: 'known' }];
  const day = planDay({ queue, found, records: [], config: { daily_target: 1, outreach: { warm_from: 1, warm_to: 50 } }, nowMs: Date.parse('2026-03-10T15:00:00Z'), limits: { connect: 4, message: 10, email: 10 } });
  const opener = day.jobs.find((j) => j.contact.name === 'Fay Connected');
  assert.ok(opener, JSON.stringify(day));
  assert.equal(opener.kind, 'advice');
  assert.equal(opener.channel, 'linkedin');
});

// M-013-S5 / AC7
test('M-013-AC7 setup asks the optional school question once, proposing the cv.md school, and records school_asked', () => {
  const r = makeRoot();
  try {
    r.write('cv.md', '# Jordan Testwell\n\n## Education\n\nExample State University, B.S. Computer Science, May 2027\n');
    const state = {};
    const lines = [];
    assert.equal(schoolAsk({ config: { outreach: {} }, root: r.root, state, today: '2026-12-15', say: (l) => lines.push(l) }), true);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /school for alumni search, optional/);
    assert.match(lines[0], /Example State University/);
    assert.equal(state.school_asked, '2026-12-15');
    assert.equal(schoolAsk({ config: { outreach: {} }, root: r.root, state, today: '2026-12-16', say: (l) => lines.push(l) }), false, 'a skip is not asked again');
    assert.equal(schoolAsk({ config: { outreach: { school: 'Example State University' } }, root: r.root, state: {}, today: '2026-12-16', say: (l) => lines.push(l) }), false, 'a set school is not asked');
    assert.equal(lines.length, 1);
  } finally {
    r.cleanup();
  }
  assert.deepEqual(catalogProblems(CATALOG), []);
  const entry = CATALOG.find((e) => e.name === 'school');
  assert.deepEqual(entry.keys, ['outreach.school']);
  assert.equal(entry.type, 'text');
  assert.equal(findSetting(CATALOG, 'school')?.name ?? findSetting(CATALOG, 'school')?.entry?.name, 'school');
});
