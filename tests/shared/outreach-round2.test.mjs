// Round-2 outreach rules: people under the company facet, the school from cv.md, the technical-recruiter lane and the
// narrower engineer match, the two-arm style tournament, addresses harvested from text a run already read, the company
// website behind an ATS posting, the 7-day invite release and the session-start reply-reads line. Synthetic names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CONTACT_ORDER, contactKind, peopleAt, schoolFromCv, pickStyle, styleTournament, tournamentPair } from '../../lib/shared/outreach-plan.mjs';
import { samplesFromText, websiteDomain } from '../../lib/shared/email-address.mjs';
import { holdsCompany, invitePendingStale, INVITE_RELEASE_DAYS } from '../../lib/outreach-state.mjs';
import { COMPANY_IDS_FILE, companyIdFor, outreachSchool } from '../../scripts/contact-search.mjs';
import { awaitingOutreach, REPLY_READS_LINE } from '../../scripts/session-start.mjs';
import { DAY, at, shiftDate, liRow, makePack } from '../helpers/budget-harness.mjs';
import { A, ACME, contact, writeContacts } from '../helpers/outreach-harness.mjs';

const DAY_MS = 86400000;
const ALL = ['warm-direct', 'short-call', 'long-rapport', 'question-first'];

function tmp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'r2-outreach-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('R2-1 under the currentCompany facet a headline naming no employer is kept; former and elsewhere are dropped', () => {
  const people = [
    { name: 'Avery Plain', headline: 'Software Engineer | Python' },
    { name: 'Blake Former', headline: 'Former Software Engineer at Example Robotics' },
    { name: 'Casey Away', headline: 'Software Engineer at Different Corp' },
    { name: 'Drew Here', headline: 'Software Engineer at Example Robotics' },
  ];
  const faceted = 'https://www.linkedin.com/search/results/people/?keywords=x&currentCompany=%5B%224242%22%5D';
  assert.deepEqual(peopleAt(people, 'Example Robotics', faceted).map((p) => p.name), ['Avery Plain', 'Drew Here']);
  assert.deepEqual(peopleAt(people.filter((p) => p.name !== 'Blake Former'), 'Example Robotics', 'https://www.linkedin.com/search/results/people/?keywords=x').map((p) => p.name), ['Drew Here'], 'without the facet the headline must name the company');
});

test('R2-2 an empty outreach.school is read from the cv.md Education school name; a set one wins', (t) => {
  const root = tmp(t);
  const cv = '# Sam Placeholder\n\n## Education\n\n**State University** - B.S. Computer Science, 2027\n\n## Experience\n';
  assert.equal(schoolFromCv(cv), 'State University');
  writeFileSync(join(root, 'cv.md'), cv);
  assert.equal(outreachSchool({ outreach: { school: '' } }, root), 'State University');
  assert.equal(outreachSchool({ outreach: { school: 'Other College' } }, root), 'Other College');
  mkdirSync(join(root, 'data'));
  writeFileSync(join(root, 'data', COMPANY_IDS_FILE), JSON.stringify({ 'example robotics': '4242' }));
  assert.equal(companyIdFor(join(root, 'data'), 'Example Robotics'), '4242');
});

test('R2-3 a technical recruiter is its own lane after alumni engineers; analysts, designers and sales are no engineer contact', () => {
  assert.deepEqual(CONTACT_ORDER.slice(2, 4), ['alumni-engineer', 'recruiter']);
  assert.equal(contactKind({ headline: 'Technical Recruiter at Example Robotics' }), 'recruiter');
  assert.equal(contactKind({ headline: 'Talent Acquisition Partner' }), 'recruiter');
  assert.equal(contactKind({ headline: 'University Recruiter' }), 'university-recruiter');
  for (const h of ['Data Analyst', 'Product Designer', 'Field Technician', 'Sales Engineer']) assert.notEqual(contactKind({ headline: h }), 'early-career-engineer', h);
  for (const h of ['Software Engineer I', 'SDE II', 'Backend Developer', 'QA Automation Engineer']) assert.equal(contactKind({ headline: h }), 'early-career-engineer', h);
});

test('R2-4 style test: at most two arms; the winner on reply rate of accepted contacts stays and a challenger enters', () => {
  assert.deepEqual(tournamentPair([], ALL, []), ['warm-direct', 'short-call']);
  const waiting = styleTournament({ stats: { 'warm-direct': { accepted: 29, acceptedReplied: 20 } }, active: ['warm-direct', 'short-call'], all: ALL, days: 30 });
  assert.deepEqual(waiting.active, ['warm-direct', 'short-call']);
  assert.equal(waiting.needs['warm-direct'], 1, 'the >=30 per arm safety stays');
  const stats = { 'warm-direct': { accepted: 40, acceptedReplied: 30 }, 'short-call': { accepted: 40, acceptedReplied: 1 } };
  const kept = styleTournament({ stats, active: ['warm-direct', 'short-call'], all: ALL, days: 30, retire: false });
  assert.deepEqual([kept.active, kept.dropped, kept.retired, kept.metric], [['warm-direct', 'long-rapport'], ['short-call'], [], 'reply-accepted']);
  const retired = styleTournament({ stats, active: ['warm-direct', 'short-call'], all: ALL, days: 30, retire: true });
  assert.deepEqual(retired.retired, ['short-call']);
  assert.ok(['warm-direct', 'short-call'].includes(pickStyle({ key: 'k1', active: ['warm-direct', 'short-call'], all: ALL, explore: 0 }).style), 'no third arm is drawn');
});

test('R2-5 addresses printed next to a name are samples; shared mailboxes and other domains are not; an ATS posting names the website', () => {
  const text = 'Questions? Contact Riley Sample at riley.sample@example.com or careers@example.com. Morgan Mock <mmock@example.com>. Pat Other <pat.other@other.example.com>. Learn more at https://www.example.com/about';
  const rows = samplesFromText(text, { source: 'posting', domain: 'example.com' });
  assert.deepEqual(rows.map((r) => r.email), ['riley.sample@example.com', 'mmock@example.com']);
  assert.deepEqual(samplesFromText(text, { source: 'finder' }), [], 'a finder result is never a harvested sample');
  assert.equal(websiteDomain(text, 'Example Corp'), 'example.com');
  assert.equal(websiteDomain('Apply at https://boards.greenhouse.io/exco/jobs/1', 'Example Corp'), null);
});

// The release is the setting outreach.invite_release_days (default INVITE_RELEASE_DAYS 21, the withdraw day); the
// student who sets 7 gets the 7-day release this test pinned before the setting existed.
test('R2-6 warm first: with invite_release_days 7 an invite pending 7 days releases the company to the next contact', () => {
  assert.equal(INVITE_RELEASE_DAYS, 21);
  const now = Date.parse('2026-12-03T12:00:00Z');
  const pending = (days, extra = {}) => ({ name: A, company: ACME, connects: 1, lastConnect: now - days * DAY_MS, accepts: [], messages: [], nudges: [], replies: [], sheetAccepted: false, ...extra });
  const seven = { releaseDays: 7 };
  assert.equal(holdsCompany(pending(6), now, seven), true);
  assert.equal(invitePendingStale(pending(7), now, 7), true);
  assert.equal(holdsCompany(pending(7), now, seven), false);
  assert.equal(holdsCompany(pending(8, { accepts: [now - DAY_MS] }), now, seven), true, 'an accepted invite holds the company again');
  assert.equal(holdsCompany(pending(7), now), true, 'by default a 7-day invite still holds the company');
  assert.equal(holdsCompany(pending(20), now), true);
});

test('R2-7 session start: contacts waiting on a reply or an accept put the reply and accept reads first', async () => {
  const p = await makePack({ rows: [liRow({ ts: at(shiftDate(DAY, -2), 12, 0), action: 'linkedin.connect', target: A, company: ACME })] });
  try {
    writeContacts(p.dataDir, [contact(shiftDate(DAY, -2), ACME, A, 'connect')]);
    const waiting = await awaitingOutreach(p.dataDir, at(DAY, 12, 0).getTime());
    assert.equal(waiting, 1);
    assert.match(REPLY_READS_LINE(waiting), /^outreach: 1 contact\(s\) wait for a reply or an accept; read them first: "run my browser queue"/);
  } finally {
    p.cleanup();
  }
});
