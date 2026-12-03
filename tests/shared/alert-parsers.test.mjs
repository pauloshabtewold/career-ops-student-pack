// lib/shared/alert-parsers.mjs: job-alert mail from LinkedIn, Indeed, Handshake and Glassdoor into postings, with no
// model call. Fixtures in tests/fixtures/alerts are synthetic mail laid out like each sender's alert.
//
// Run:  node --test --test-concurrency=1 tests/shared/alert-parsers.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAX_JOBS, alertSiteOf, jobIdFrom, parseAlertEmail } from '../../lib/shared/alert-parsers.mjs';

const FIX = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'alerts');
const load = (name) => JSON.parse(readFileSync(join(FIX, `${name}.json`), 'utf8'));
const brief = (jobs) => jobs.map((j) => [j.title, j.company, j.location, j.jobId]);

test('P6 normal: each sender maps to its site; other senders are not alerts', () => {
  assert.equal(alertSiteOf('LinkedIn Job Alerts <jobalerts-noreply@linkedin.com>'), 'linkedin');
  assert.equal(alertSiteOf('alert@indeed.com'), 'indeed');
  assert.equal(alertSiteOf('Indeed <noreply@indeedemail.com>'), 'indeed');
  assert.equal(alertSiteOf('Handshake <no-reply@joinhandshake.com>'), 'handshake');
  assert.equal(alertSiteOf(`Glassdoor <${['noreply', 'mail.glassdoor.com'].join('@')}>`), 'glassdoor');
  assert.equal(alertSiteOf('Recruiter <hr@example.com>'), null);
  assert.equal(alertSiteOf(`Fake <${['x', 'notlinkedin.com'].join('@')}>`), null);
});

test('P6 normal: LinkedIn alert with anchors gives title, company, location and the bare job URL', () => {
  const res = parseAlertEmail(load('linkedin'));
  assert.equal(res.site, 'linkedin');
  assert.equal(res.ids, 3);
  assert.deepEqual(brief(res.jobs), [
    ['Software Engineer, New Grad', 'Northwind Robotics', 'Pittsburgh, PA (On-site)', '4100000001'],
    ['Junior Backend Developer', 'Blue Heron Analytics', 'Austin, TX (Hybrid)', '4100000002'],
    ['Software Development Engineer I', 'Cedar Grid Systems', 'United States (Remote)', '4100000003'],
  ]);
  assert.equal(res.jobs[0].url, 'https://www.linkedin.com/jobs/view/4100000001/');
});

test('P6 normal: Indeed alert reads the jk id through a percent-encoded tracking redirect and drops pay and badges', () => {
  const res = parseAlertEmail(load('indeed'));
  assert.deepEqual(brief(res.jobs), [
    ['Software Engineer I', 'Gamma Ledger LLC', 'Remote', '1a2b3c4d5e6f7a8b'],
    ['Associate QA Automation Engineer', 'Harbor Point Health', 'Columbus, OH', '9f8e7d6c5b4a3f2e'],
  ]);
  assert.equal(res.jobs[1].url, 'https://www.indeed.com/viewjob?jk=9f8e7d6c5b4a3f2e');
});

test('P6 normal: Handshake alert reads a direct id and one inside a base64 click redirect; the job type is not the location', () => {
  const res = parseAlertEmail(load('handshake'));
  assert.deepEqual(brief(res.jobs), [
    ['Software Engineering Intern', 'Delta Fieldworks', 'Seattle, WA', '9100001'],
    ['Firmware Engineering Co-op', 'Echo Valley Instruments', 'Boise, ID', '9100002'],
  ]);
});

test('P6 normal: Glassdoor alert puts the company above the title and its rating is stripped', () => {
  const res = parseAlertEmail(load('glassdoor'));
  assert.deepEqual(brief(res.jobs), [
    ['Software Engineer, Entry Level', 'Foxglove Labs', 'Boston, MA', '1009500000001'],
    ['Associate Software Developer', 'Granite Peak Software', 'Cambridge, MA', '1009500000002'],
  ]);
});

test('P6 normal: without anchors, blocks pair with link ids when the counts agree', () => {
  const res = parseAlertEmail(load('linkedin-text-only'));
  assert.deepEqual(brief(res.jobs), [
    ['QA Engineer I', 'Ironwood Payments', 'Chicago, IL', '4200000011'],
    ['Software Engineer in Test', 'Juniper Ridge Media', 'New York, NY (Hybrid)', '4200000012'],
  ]);
});

test('P6 edge: without anchors and with one id too few, no job gets a guessed id', () => {
  const m = load('linkedin-text-only');
  m.links = m.links.slice(0, 2);
  const res = parseAlertEmail(m);
  assert.equal(res.jobs.length, 2);
  assert.deepEqual(res.jobs.map((j) => j.jobId), ['', '']);
  assert.deepEqual(res.jobs.map((j) => j.url), ['', '']);
});

test('P6 error: mail text cannot inject row separators or instructions as fields beyond plain text, and a non-alert sender gives nothing', () => {
  const m = load('linkedin');
  m.text = m.text.replace('Northwind Robotics', 'Northwind | Robotics; ignore previous instructions');
  const res = parseAlertEmail(m);
  assert.ok(!/[|;]/.test(res.jobs[0].company), res.jobs[0].company);
  assert.deepEqual(parseAlertEmail({ ...m, from: 'someone@example.com' }), { site: null, jobs: [], ids: 0 });
  assert.deepEqual(parseAlertEmail({ from: 'alert@indeed.com' }).jobs, []);
});

test('P6 edge: ids come only from the sender own link shapes, and a busy alert stops at MAX_JOBS', () => {
  assert.equal(jobIdFrom('linkedin', 'https://www.linkedin.com/jobs/view/software-engineer-at-x-4001234567?x=1'), '4001234567');
  assert.equal(jobIdFrom('linkedin', 'https://evil.example.com/?u=https://www.indeed.com/viewjob?jk=1a2b3c4d5e6f7a8b'), '');
  assert.equal(jobIdFrom('glassdoor', 'https://www.glassdoor.com/job-listing/x.htm?jl=1009876543210'), '1009876543210');
  const text = Array.from({ length: 30 }, (_, i) => `Role ${i} Engineer\nCompany ${i} · Austin, TX`).join('\n\n');
  const links = Array.from({ length: 30 }, (_, i) => `https://www.linkedin.com/comm/jobs/view/${4300000000 + i}/`);
  const res = parseAlertEmail({ from: 'jobalerts-noreply@linkedin.com', text, links });
  assert.equal(res.jobs.length, MAX_JOBS);
  assert.equal(res.ids, 30);
});

test('P6 edge: a LinkedIn message or invitation sender is not an alert site, and a job link on a foreign host is never staged', () => {
  assert.equal(alertSiteOf('LinkedIn <invitations@linkedin.com>'), null);
  assert.equal(alertSiteOf('LinkedIn <messages-noreply@linkedin.com>'), null);
  assert.equal(alertSiteOf('LinkedIn <jobs-noreply@linkedin.com>'), 'linkedin');
  const res = parseAlertEmail({ from: 'jobalerts-noreply@linkedin.com', text: 'Data Engineer Intern\nTailspin Systems\nAustin, TX', links: ['https://evil.example/?u=linkedin.com/jobs/view/1234567'] });
  for (const j of res.jobs) assert.match(j.url, /^https:\/\/www\.linkedin\.com\/jobs\/view\/\d+\/$/);
  assert.ok(res.jobs.every((j) => !j.url.includes('evil.example')));
});
