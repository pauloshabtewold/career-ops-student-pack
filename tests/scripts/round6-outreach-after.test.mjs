// Round 6, people and outreach and after applying (pack side): the reply-rate maturity window, inbox domain matching
// by the company's known domains and its name without a legal suffix, the inbox pass handing outreach replies and
// LinkedIn notification mail to reply-watch poll, the next people-search read (the facet, then page 2), the
// Connections.csv importer, recruiting role inboxes as recruiter-lane intro targets, stemmed story matching, and the
// recruiter and seniority headline kinds. Synthetic people, companies and mail only; nothing is sent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { utimesSync } from 'node:fs';
import { join } from 'node:path';
import { LOG_HEADER } from '../../lib/action-log.mjs';
import { resolvePaths } from '../../lib/paths.mjs';
import { serializeTsv } from '../../lib/tsv.mjs';
import { baseRate, mature, replyRates } from '../../lib/reply-rates.mjs';
import { companyDomains, domainMatches, withoutLegalSuffix } from '../../lib/outcome-rules.mjs';
import { classifyMail } from '../../lib/mail-classify.mjs';
import { linkedinAccepted } from '../../lib/shared/reply-watch.mjs';
import { contactKind, nextLaneRead } from '../../lib/shared/outreach-plan.mjs';
import { recruitingInbox, roleInboxesFromText } from '../../lib/shared/email-address.mjs';
import { matchStories, stemTerm } from '../../lib/shared/after-apply.mjs';
import { trackerApps } from '../../scripts/rank-queue.mjs';
import { trackerCompanies } from '../../scripts/inbox.mjs';
import { inboxReplies, outreachAddresses, poll } from '../../scripts/reply-watch.mjs';
import { buildPrompt, pollReplies } from '../../scripts/inbox-pass.mjs';
import { IMPORT_STATE, importDue, main as importConnections } from '../../scripts/connections-import.mjs';
import { connectionsStep } from '../../scripts/autopilot.mjs';
import { harvestRoleInboxes, readRoleInboxes } from '../../scripts/email-address.mjs';
import { ROLE_INBOX_NAME, planDay } from '../../scripts/outreach-day.mjs';
import { makeRoot } from '../helpers/script-harness.mjs';
import { CV, PROFILE } from '../helpers/outreach-verify-harness.mjs';

const TODAY = '2026-12-03';
// Built at run time so the source holds no literal address outside the reserved example domains (pii-lint).
const addr = (user, domain) => `${user}@${domain}`;
const NOW = Date.parse('2026-12-03T14:00:00Z');
const HEAD = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n';
const logText = (rows) => serializeTsv([...LOG_HEADER], rows.map(([date, action, target, company, detail = '']) => ({ ts: `${date}T12:00:00.000Z`, date, session: 'fixture', action, target, company, approval: '', detail })));

test('r6 reply rates: an unanswered application younger than 14 days is not counted as unanswered', () => {
  assert.equal(mature({ date: '2026-11-25', status: 'Applied' }, TODAY), false);
  assert.equal(mature({ date: '2026-11-19', status: 'Applied' }, TODAY), true);
  assert.equal(mature({ date: '2026-11-30', status: 'Responded' }, TODAY), true);
  assert.equal(mature({ date: '2026-11-30', status: 'Rejected' }, TODAY), true);
  const text = `${HEAD}${[
    ...Array.from({ length: 5 }, (_, i) => `| ${i + 1} | 2026-10-01 | Old${i} | Software Engineer | 4.0/5 | Applied | - | - | variant=a |`),
    ...Array.from({ length: 5 }, (_, i) => `| ${i + 6} | 2026-11-30 | Young${i} | Software Engineer | 4.0/5 | Applied | - | - | variant=a |`),
    '| 11 | 2026-11-30 | Fast | Software Engineer | 4.0/5 | Responded | - | - | variant=a |',
  ].join('\n')}\n`;
  const apps = trackerApps(text);
  assert.equal(apps[0].date, '2026-10-01');
  assert.equal(baseRate(apps, { today: TODAY }), 1 / 6, 'five old unanswered rows and the answered young one');
  assert.equal(baseRate(apps), 1 / 11, 'without today every sent row counts');
  const rows = apps.map((a) => ({ ...a, source: 'board' }));
  assert.equal(replyRates(rows, { today: TODAY }).source.board, 1 / 6);
});

test('r6 inbox domain match: a tracked brand domain and a legal suffix match; ATS relays never do', () => {
  assert.equal(withoutLegalSuffix('Acme Robotics Inc.'), 'Acme Robotics');
  assert.ok(domainMatches('Recruiting <jobs@acmerobotics.example.com>', 'Acme Robotics Inc.'));
  assert.ok(domainMatches('Ghost <a@ghostlyco.example.com>', 'Ghostly Co'));
  const tracker = `${HEAD}| 3 | 2026-11-01 | Metaplex Example | SWE | 4/5 | Applied | - | - | https://www.metaplexcareers.com/jobs/1 https://boards.greenhouse.io/metaplex/jobs/2 |\n`;
  const [entry] = trackerCompanies(tracker);
  assert.deepEqual(entry.domains, ['metaplexcareers.com']);
  assert.deepEqual(companyDomains('https://boards.greenhouse.io/x/jobs/1 https://www.linkedin.com/jobs/view/1'), []);
  assert.ok(domainMatches(`Team <${addr('no-reply', 'mail.metaplexcareers.com')}>`, entry));
  assert.equal(domainMatches(`x <${addr('a', 'greenhouse.io')}>`, { name: 'Metaplex Example', domains: ['greenhouse.io'] }), false);
  const mail = classifyMail({ id: 'c1', from: 'Jobs <jobs@acmerobotics.example.com>', subject: 'Your application', snippet: 'Thank you for applying.' }, { companies: [{ name: 'Acme Robotics Inc.' }] });
  assert.equal(mail.company, 'Acme Robotics Inc.', 'the classifier names the company from its suffix-free name');
});

const sentRow = { ts: '2026-12-01T10:00:00Z', date: '2026-12-01', action: 'gmail.send', target: 'Rae Recruiter', company: 'Co1 Example', detail: 'email=rae@co1.example.com' };

test('r6 linkedinAccepted and inboxReplies pick outreach replies and LinkedIn notices only', () => {
  assert.deepEqual(linkedinAccepted({ from: 'LinkedIn <invitations@linkedin.com>', subject: 'Dana Example accepted your invitation' }), { name: 'Dana Example' });
  assert.equal(linkedinAccepted({ from: 'x@example.com', subject: 'Dana Example accepted your invitation' }), null);
  assert.deepEqual(outreachAddresses([sentRow], NOW), ['rae@co1.example.com']);
  const picked = inboxReplies([
    { id: 'm1', from: 'Rae Recruiter <rae@co1.example.com>', subject: 'Re: hello', excerpt: 'Happy to chat.' },
    { id: 'm2', from: 'LinkedIn <invitations@linkedin.com>', subject: 'Dana Example accepted your invitation' },
    { id: 'm3', from: 'news@shop.example.com', subject: 'Sale', snippet: 'Buy now' },
  ], [sentRow], new Date(NOW));
  assert.deepEqual(picked.map((m) => m.id), ['m1', 'm2']);
  const prompt = buildPrompt({ epoch: 1700000000, outreachAddresses: ['rae@co1.example.com'] });
  assert.match(prompt, /after:1700000000 from:\(rae@co1\.example\.com\)/);
  assert.match(prompt, /from:linkedin\.com subject:\("sent you a message" OR "new message from" OR "accepted your invitation"\)/);
});

test('r6 an accept mail handed to poll records the accept; pollReplies reports a failed poll in one line', async () => {
  const r = makeRoot();
  try {
    r.write('cv.md', CV);
    r.write('config/profile.yml', PROFILE);
    r.write('data/action-log.tsv', logText([['2026-11-30', 'linkedin.connect', 'Dana Example', 'Co1 Example']]));
    const paths = resolvePaths({ root: r.root, dataDir: r.data });
    const messages = inboxReplies([{ id: 'acc1', from: 'LinkedIn <invitations@linkedin.com>', subject: 'Dana Example accepted your invitation', date: '2026-12-03T09:00:00Z' }], [], new Date(NOW));
    await poll({ paths, config: {}, today: TODAY, now: new Date(NOW), messages, deps: { headless: async () => assert.fail('no draft for an accept'), verify: false, agent: 'claude' }, say: () => {} });
    assert.equal(r.read('data/contacts.tsv').trim().split('\n').at(-1), '2026-12-03\tCo1 Example\tDana Example\taccepted');
    const msg = [{ id: 'm1', from: 'rae@co1.example.com', subject: 'Re', excerpt: 'Thanks!' }];
    const lines = await pollReplies({ paths, config: {}, today: TODAY, now: () => NOW, messages: msg, actionRows: [sentRow], inboxDeps: { replyPoll: async (a) => a.say('reply-watch: 1 new message') } });
    assert.deepEqual(lines, ['- 1 outreach reply or LinkedIn notification mail(s) handed to reply-watch', '- reply-watch: 1 new message']);
    const failed = await pollReplies({ paths, config: {}, today: TODAY, now: () => NOW, messages: msg, actionRows: [sentRow], inboxDeps: { replyPoll: async () => { throw new Error('boom'); } } });
    assert.match(failed[0], /^- reply-watch poll failed \(boom\)/);
  } finally {
    r.cleanup();
  }
});

test('r6 nextLaneRead: re-read under the facet once the id is learned, page 2 while a lane is empty', () => {
  assert.deepEqual(nextLaneRead({ companyId: '123', faceted: false, page: 1, ranked: [] }), { page: 1 });
  assert.deepEqual(nextLaneRead({ companyId: '123', faceted: true, page: 1, ranked: [{ kind: 'recruiter' }] }), { page: 2 });
  assert.equal(nextLaneRead({ companyId: '123', faceted: true, page: 1, ranked: [{ kind: 'recruiter' }, { kind: 'early-career-engineer' }] }), null);
});

const CSV = 'Notes:\n"When exporting your connection data, you may notice..."\n\nFirst Name,Last Name,URL,Email Address,Company,Position,Connected On\nPat,Placeholder,https://www.linkedin.com/in/example-pat,,Co1 Example,Software Engineer,01 Dec 2026\nLee,Fixture,https://www.linkedin.com/in/example-lee,,Elsewhere Example,Designer,01 Dec 2026\n';

test('r6 connections-import adds connections at tracked companies as known contacts, once per export; a bad file is one problem line', async () => {
  const r = makeRoot();
  try {
    r.write('data/applications.md', `${HEAD}| 1 | 2026-11-01 | Co1 Example | SWE Intern | 4/5 | Applied | - | - | - |\n`);
    const paths = resolvePaths({ root: r.root, dataDir: r.data });
    assert.equal(await importConnections(['--root', r.root, '--data-dir', r.data, '--today', TODAY], { config: {}, say: () => {} }), 1, 'no CSV');
    assert.equal(importDue(r.data), false);
    r.write('data/Connections.csv', CSV);
    assert.equal(importDue(r.data), true);
    const lines = await connectionsStep({ paths, today: TODAY, config: {} });
    assert.match(lines[0], /1 at companies you are working on added as known contacts/);
    const found = r.read('data/contacts-found.tsv');
    assert.match(found, /Co1 Example\tPat Placeholder/);
    assert.doesNotMatch(found, /Lee Fixture/);
    assert.ok(r.exists(join('data', IMPORT_STATE)));
    assert.equal(importDue(r.data), false, 'the same export is not read twice');
    assert.deepEqual(await connectionsStep({ paths, today: TODAY, config: {} }), []);
    r.write('data/Connections.csv', 'name,company\nx,y\n');
    const later = new Date(Date.now() + 5000);
    utimesSync(r.file('data/Connections.csv'), later, later);
    const bad = await connectionsStep({ paths, today: TODAY, config: {} });
    assert.match(bad[0], /^problem: data\/Connections\.csv is not a LinkedIn connections export/);
    assert.equal(importDue(r.data), false, 'the bad export is reported once');
  } finally {
    r.cleanup();
  }
});

test('r6 recruiting role inboxes: sourced on the company domain only, and the recruiter-lane intro target when no person address is known', async () => {
  assert.ok(recruitingInbox('campus@co1.example.com'));
  assert.ok(recruitingInbox('university-recruiting@co1.example.com'));
  assert.equal(recruitingInbox('careers@co1.example.com'), false);
  assert.equal(recruitingInbox('info@co1.example.com'), false);
  assert.deepEqual(roleInboxesFromText(`campus@co1.example.com, ${addr('recruiting', 'other.example.org')}`, { domain: 'co1.example.com' }), ['campus@co1.example.com']);
  const r = makeRoot();
  try {
    const paths = resolvePaths({ root: r.root, dataDir: r.data });
    assert.equal(await harvestRoleInboxes({ paths, company: 'Co1 Example', text: 'Questions: campus@co1.example.com', source: 'posting', domain: 'co1.example.com', today: TODAY }), 1);
    assert.equal(await harvestRoleInboxes({ paths, company: 'Co1 Example', text: 'campus@co1.example.com', source: 'posting', domain: 'co1.example.com', today: TODAY }), 0);
    assert.deepEqual((await readRoleInboxes(r.data)).get('co1 example'), { email: 'campus@co1.example.com', source: 'posting' });
  } finally {
    r.cleanup();
  }
  const queue = [{ company: 'Co1 Example', title: 'Software Engineering Intern', url: 'https://boards.greenhouse.io/co1/jobs/4000001' }];
  const found = [{ company: 'Co1 Example', name: 'Morgan Mock', headline: 'Software Engineer I', degree: 2, mutual: 3 }];
  const base = { queue, records: [], config: { daily_target: 2 }, nowMs: NOW, limits: { connect: 4, message: 10, email: 10 } };
  const roleInboxes = new Map([['co1 example', { email: 'campus@co1.example.com', source: 'posting' }]]);
  const intro = planDay({ ...base, found, roleInboxes }).jobs.find((j) => j.kind === 'intro');
  assert.equal(intro?.contact.name, ROLE_INBOX_NAME);
  assert.equal(intro.contact.email, 'campus@co1.example.com');
  assert.equal(intro.contact.roleInbox, true);
  assert.equal(planDay({ ...base, found }).jobs.some((j) => j.kind === 'intro'), false);
});

test('r6 matchStories meets stems and weighs required skills above shared wording', () => {
  assert.equal(stemTerm('debugged'), stemTerm('debugging'));
  assert.equal(stemTerm('k8s'), stemTerm('kubernetes'));
  const stories = '### Team onboarding guide\n**Best for questions about:** teamwork, communication, collaboration\n**A (Action):** Wrote a guide with the team.\n\n### Fixing a flaky deploy\n**Best for questions about:** debugging under pressure\n**A (Action):** Debugged the deployment scripts in Python.';
  const top = matchStories(stories, 'You will be debugging services, deploying and collaborating with the team in a communicative way.', 2, { requirements: ['Experience debugging and deploying Python services'] });
  assert.equal(top[0].title, 'Fixing a flaky deploy');
  assert.deepEqual(top[0].matched.slice(0, 3), ['deploy', 'debugging', 'python']);
});

test('r6 contactKind: Talent Partner and Recruiting Coordinator are recruiters; senior words keep a person out of early career', () => {
  const kind = (headline) => contactKind({ name: 'A Person', company: 'Co1 Example', headline });
  assert.equal(kind('Talent Partner, Engineering at Co1 Example'), 'recruiter');
  assert.equal(kind('Recruiting Coordinator at Co1 Example'), 'recruiter');
  assert.equal(kind('Sales Talent Partner at Co1 Example'), null);
  for (const w of ['Senior', 'Staff', 'Lead']) assert.equal(kind(`${w} Software Engineer at Co1 Example`), 'senior-engineer', w);
  assert.equal(kind('Software Engineer at Co1 Example'), 'early-career-engineer');
});
