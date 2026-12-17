// LinkedIn's application update ("Your application to <Title> at <Company>", from a linkedin.com address) is mail about
// the student's application, not a job alert: its rejection reaches the outcome rules, and its subject never becomes a
// Pending row. Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../../scripts/inbox.mjs';
import { classifyMail } from '../../lib/mail-classify.mjs';
import { linkedinApplicationUpdate, linkedinUpdateEmployers, parseAlertEmail } from '../../lib/shared/alert-parsers.mjs';
import { decideOutcome } from '../../lib/outcome-rules.mjs';

const TODAY = '2026-10-27';
const APPS = [
  '# Applications',
  '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|---|---|---|---|---|---|---|---|',
  '| 1 | 2026-10-10 | Northwind Robotics | Data Intern | 4.2/5 | Applied | no | none | |',
  '',
].join('\n');
const FROM = `LinkedIn <${['jobs-noreply', 'linkedin.com'].join('@')}>`;
const UPDATE = {
  id: 'li-1',
  from: FROM,
  subject: 'Your application to Data Intern at Northwind Robotics',
  snippet: 'Thank you for your interest in the Data Intern position at Northwind Robotics. Unfortunately, we will not be moving forward with your application.',
  text: 'Your update from Northwind Robotics\nData Intern\nNorthwind Robotics\nSeattle, WA\nUnfortunately, we will not be moving forward with your application.\nhttps://www.linkedin.com/jobs/view/3900005555/',
  links: ['https://www.linkedin.com/jobs/view/3900005555/'],
  date: '2026-10-26T15:00:00.000Z',
};

test('a LinkedIn application update is not an alert: no jobs are parsed from it', () => {
  assert.equal(linkedinApplicationUpdate(UPDATE), true);
  assert.deepEqual(parseAlertEmail(UPDATE), { site: null, jobs: [], ids: 0 });
  // A real LinkedIn job alert still parses.
  const alert = { from: `LinkedIn Job Alerts <${['jobalerts-noreply', 'linkedin.com'].join('@')}>`, subject: 'Data Intern at Tailspin Systems', text: 'Data Intern\nTailspin Systems\nSeattle, WA', links: ['https://www.linkedin.com/jobs/view/3900001234/'] };
  assert.equal(linkedinApplicationUpdate(alert), false);
  assert.equal(parseAlertEmail(alert).jobs.length, 1);
});

test('classifyMail reads a LinkedIn application rejection as a rejection for the tracked company', () => {
  const c = classifyMail(UPDATE, { assessmentDomains: [], companies: [{ name: 'Northwind Robotics' }] });
  assert.equal(c.kind, 'rejection');
  assert.equal(c.company, 'Northwind Robotics');
});

test('inbox: a LinkedIn rejection update is proposed as Rejected and stages no Pending row', async () => {
  const root = mkdtempSync(join(tmpdir(), 'inbox-li-'));
  try {
    mkdirSync(join(root, 'data'));
    mkdirSync(join(root, 'config'));
    writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Chicago\npresets: []\n');
    writeFileSync(join(root, 'config', 'levers.yml'), 'T7: off\n');
    writeFileSync(join(root, 'data', 'applications.md'), APPS);
    const input = join(root, 'msgs.json');
    writeFileSync(input, JSON.stringify([UPDATE]));
    const calls = [];
    const lines = [];
    const runner = async (argv) => (calls.push(argv), { code: 0, stdout: '' });
    const code = await main(['--backend', 'connector', '--input', input, '--root', root, '--data-dir', join(root, 'data'), '--today', TODAY], { runner, assessmentDomains: [], out: (l) => lines.push(String(l)), classify: async () => 'rejection' });
    assert.equal(code, 0);
    const text = lines.join('\n');
    // The sender is LinkedIn, not the company's own domain, so the outcome rules keep it a proposal.
    assert.equal(calls.filter((a) => a[0] === 'set-status.mjs').length, 0, text);
    assert.match(text, /li-1 Northwind Robotics:.*Rejected/, text);
    const staging = join(root, 'data', 'pipeline.staging.md');
    assert.ok(!existsSync(staging) || !readFileSync(staging, 'utf8').includes('Northwind'), 'no Pending row from the subject');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// The student can also have applied to LinkedIn itself. LinkedIn's update about another employer comes from
// linkedin.com, so the sender domain must never pick the LinkedIn row: the employer is the subject's "at <Company>", and
// the outcome stays a proposal for the student.
const LINKEDIN_ROW = '| 2 | 2026-10-11 | LinkedIn | Software Engineering Intern | 4.0/5 | Applied | no | none | |';

test('classifyMail takes a LinkedIn update\'s employer from "at <Company>", never from linkedin.com', () => {
  assert.deepEqual(linkedinUpdateEmployers(UPDATE).slice(0, 2), ['Northwind Robotics', 'Northwind Robotics']);
  const companies = [{ name: 'Northwind Robotics' }, { name: 'LinkedIn', domains: ['linkedin.com'] }];
  assert.equal(classifyMail(UPDATE, { assessmentDomains: [], companies }).company, 'Northwind Robotics');
  // An employer that is not tracked: no company, never the LinkedIn row.
  const other = { ...UPDATE, subject: 'Your application to Data Intern at Fabrikam Labs', snippet: 'Unfortunately, we will not be moving forward with your application at Fabrikam Labs.', text: 'Fabrikam Labs on LinkedIn\nUnfortunately, we will not be moving forward.' };
  assert.equal(classifyMail(other, { assessmentDomains: [], companies: [{ name: 'LinkedIn', domains: ['linkedin.com'] }] }).kind, 'ignore');
});

test('decideOutcome never sets a status from a LinkedIn update, even for a LinkedIn row the rules and agent agree on', async () => {
  const about = { ...UPDATE, subject: 'Your application to Software Engineering Intern at LinkedIn' };
  const d = await decideOutcome(about, { name: 'LinkedIn', domains: ['linkedin.com'] }, { classify: async () => 'rejection' });
  assert.equal(d.status, undefined);
  assert.equal(d.proposal, 'Rejected');
});

test('inbox: with a tracked LinkedIn application, an update about Northwind sets nothing and proposes Rejected for Northwind', async () => {
  const root = mkdtempSync(join(tmpdir(), 'inbox-li2-'));
  try {
    mkdirSync(join(root, 'data'));
    mkdirSync(join(root, 'config'));
    writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Chicago\npresets: []\n');
    writeFileSync(join(root, 'config', 'levers.yml'), 'T7: off\n');
    writeFileSync(join(root, 'data', 'applications.md'), APPS.replace(/\n$/, `\n${LINKEDIN_ROW}\n`));
    const input = join(root, 'msgs.json');
    writeFileSync(input, JSON.stringify([UPDATE]));
    const calls = [];
    const lines = [];
    const runner = async (argv) => (calls.push(argv), { code: 0, stdout: '' });
    const code = await main(['--backend', 'connector', '--input', input, '--root', root, '--data-dir', join(root, 'data'), '--today', TODAY], { runner, assessmentDomains: [], out: (l) => lines.push(String(l)), classify: async () => 'rejection' });
    assert.equal(code, 0);
    const text = lines.join('\n');
    assert.deepEqual(calls.filter((a) => a[0] === 'set-status.mjs'), [], text);
    assert.doesNotMatch(text, /LinkedIn: (Rejected|marked)/, text);
    assert.match(text, /li-1 Northwind Robotics:.*Rejected/, text);
    const kept = JSON.parse(readFileSync(join(root, 'data', 'inbox-proposals.json'), 'utf8'));
    const props = Array.isArray(kept) ? kept : (kept.proposals ?? []);
    assert.deepEqual(props.map((p) => [p.company, p.status]), [['Northwind Robotics', 'Rejected']], JSON.stringify(kept));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
