// Quality review qr-1a of the 2026-12-13 fixes (groups g1, g2, g4). The free rules fire again on the real scams, closed
// notices, requirements and agencies the first fixes let through (QR1A-1 to -5, -9, -14), while the g1, g2 and g4 false
// positives stay fixed (their own tests). Also: footer blocks in an alert body are no jobs (QR1A-6), a full recruiter
// reply relayed by Indeed is no alert (QR1A-7), a github-lists row with a sidecar entry still gets its short link
// expanded (QR1A-8), negation reads a window (QR1A-10), remote internships, other people's pay and senior bank titles
// (QR1A-11 to -13), supplies for a patient unit, group or program (QR1A-15), and an unparsable Location counts as a
// failure (QR1A-16). Invented companies; every fetch is a stub.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { anyDealbreaker, jdRule, requiredYears } from '../../lib/jd-rules.mjs';
import { riskRules } from '../../lib/posting-risk.mjs';
import { missingLanguage, postingMode, ruleHit, seniorityAbove, staffingAgency } from '../../lib/shared/job-filters.mjs';
import { parseAlertEmail } from '../../lib/shared/alert-parsers.mjs';
import { classifyMail } from '../../lib/mail-classify.mjs';
import { expandLinks, plan } from '../../scripts/merge-post.mjs';
import { ensureSections, parsePipeline, serializePipeline } from '../../lib/pipeline-md.mjs';

const scam = (s) => riskRules({ text: s, company: 'Acme Bank' }).includes('scam-payment');

test('QR1A-1 the fake-equipment scam is a payment ask even with "for the team", "for the project" or "as needed"', () => {
  for (const s of [
    'You must purchase a starter laptop for the team.',
    'Selected interns must purchase a laptop and software for the project.',
    'Candidates must purchase equipment for their home office before training begins.',
    'Candidates are required to purchase the training materials as needed.',
    'New hires must purchase the onboarding equipment for the team within budget.',
    'Buy equipment for the project as needed and send receipts to HR.',
  ]) assert.equal(scam(s), true, s);
});

test('QR1A-1 and QR1A-15 the team\'s own purchasing for a lab, site, unit, group or program is no payment ask', () => {
  for (const s of [
    'Interns must purchase supplies for patient care units.',
    'Interns will need to purchase supplies for the research group.',
    "You will need to purchase materials for the school's art program.",
    'You will be expected to buy equipment for the laboratory within the approved budget.',
    'Interns will need to purchase equipment for the client site.',
    'You will need to purchase equipment for the new research lab.',
    'Purchase lab equipment and consumables as needed',
  ]) assert.equal(scam(s), false, s);
});

test('QR1A-2 gift-card, wire-transfer and fake-check asks are a scam again', () => {
  for (const s of [
    'Assistants must be able to purchase gift cards for our clients and be reimbursed the same day.',
    'Payments to the vendor are required via wire transfer.',
    "Confirm receipt of the cashier's check and send the balance to our vendor.",
    'Your manager will ask you to purchase gift cards for our customers.',
  ]) assert.equal(scam(s), true, s);
  for (const s of [
    'Work on the payments platform (ACH, wire transfer, card) and confirm settlement data is correct.',
    "Must be able to process a cashier's check at the teller line.",
  ]) assert.equal(scam(s), false, s);
});

test('QR1A-3 a dealbreaker the clause excludes the reader for, or that another noun negates, still hits', () => {
  for (const [w, s] of [
    ['clearance', 'Candidates without an active security clearance will not be considered.'],
    ['clearance', 'Applicants who do not hold an active clearance cannot be considered.'],
    ['clearance', 'No candidates will be considered without clearance.'],
    ['unpaid', 'There is no compensation for this unpaid position.'],
    ['unpaid', 'This internship offers no stipend and is unpaid.'],
  ]) {
    assert.equal(jdRule({ text: s, location: '' }, { never: [w] }), 'never keyword', s);
    assert.equal(anyDealbreaker([w], s), true, s);
  }
  for (const s of ['We don\'t offer any unpaid internships.', 'This role does not require an active clearance.']) {
    assert.equal(anyDealbreaker(['unpaid', 'clearance'], s), false, s);
  }
});

test('QR1A-10 a long posting full of negated hits is read in linear time', () => {
  const text = 'no unpaid '.repeat(20000);
  const start = Date.now();
  assert.equal(anyDealbreaker(['unpaid'], text), false);
  assert.ok(Date.now() - start < 3000, `took ${Date.now() - start} ms`);
});

test('QR1A-9 real closed notices close again; a named next cohort is still live', () => {
  for (const s of [
    'When we reviewed applications, we received many, and the position has been filled.',
    'If you applied, thank you, and the position has been filled.',
    "Applications have closed for this role, and we're now hiring for other teams only in Europe.",
    'Applications have closed and we are not now accepting new submissions.',
  ]) assert.equal(jdRule({ text: s, location: '' }, {}), 'closed', s);
  assert.equal(jdRule({ text: 'Applications have closed for our 2025 cohort; we are now hiring for Summer 2026.', location: '' }, {}), null);
});

test('QR1A-14 a bulleted "<role> who have N+ years" is the reader\'s requirement', () => {
  assert.equal(requiredYears('Designers who have 3+ years of experience in Figma.'), 3);
  assert.equal(requiredYears('Nurses who have 2+ years of acute care experience.'), 2);
  assert.equal(requiredYears('You will support account managers who have 5+ years of experience.'), 0);
});

test('QR1A-4 personnel and placement agencies and unnamed-client postings are agencies again', () => {
  for (const c of ['Personnel Plus Inc', 'Personnel Solutions Group', 'Personnel Network LLC', 'Placement Pros']) assert.match(staffingAgency(c, '') ?? '', /agency/, c);
  for (const t of [
    'Our client is a growing healthcare company located in Boston.',
    'This position is for one of our clients in the fintech industry.',
    'We are partnering with our client, a Fortune 500 company, to find a Data Analyst Intern.',
  ]) assert.match(staffingAgency('Fabrikam', t) ?? '', /unnamed client/, t);
  for (const c of ['Office of Personnel Management', 'Navy Personnel Command', 'Personnel Board of Jefferson County', 'Placement Labs']) assert.equal(staffingAgency(c, ''), null, c);
  assert.equal(staffingAgency('Fabrikam', 'Last summer our interns helped our client, a global retailer, redesign its supply chain.'), null);
});

test('QR1A-5 a welcome word elsewhere in the sentence does not soften a stated language requirement', () => {
  for (const [s, lang] of [
    ['Fluency in Spanish required, and all candidates are encouraged to apply.', 'spanish'],
    ['Must be fluent in Spanish, and we provide on-the-job training.', 'spanish'],
    ['Native-level Japanese required, we offer relocation and Japanese language classes to family members', 'japanese'],
    ['Spanish fluency required - an asset to our team.', 'spanish'],
  ]) assert.equal(missingLanguage(s), lang, s);
  for (const s of ['Bilingual Spanish speakers are encouraged to apply.', 'Fluency in Spanish, while not required, is a plus.']) assert.equal(missingLanguage(s), null, s);
});

test('QR1A-6 footer blocks in an alert body are no jobs; the real job stays', () => {
  const text = [
    'Your job alert for software intern', '', 'Software Engineer Intern', 'Beta Inc', 'Seattle, WA', '',
    'Privacy and Terms', 'LinkedIn Corporation, 1000 West Maude Avenue, Sunnyvale, CA 94085', '',
    'Indeed Help Center', 'Indeed, Inc., 6433 Champion Grandview Way, Austin, TX', '',
    'Privacy Policy, Terms of Use', 'Glassdoor, Inc., Mill Valley, CA', '',
    'Privacy Policy  Terms of Service', 'Acme Corp, New York, NY', '',
    'Privacy Notice and Cookie Policy', 'LinkedIn Ireland, Dublin, Ireland', '',
    'New jobs posted for: data analyst', 'New York, NY',
  ].join('\n');
  for (const from of ['jobalerts-noreply@linkedin.com', 'alert@indeed.com']) {
    const jobs = parseAlertEmail({ from, text, links: [], anchors: [] }).jobs.map((j) => `${j.title} @ ${j.company}`);
    assert.deepEqual(jobs, ['Software Engineer Intern @ Beta Inc'], from);
  }
  const kept = parseAlertEmail({ from: 'alert@indeed.com', text: 'Privacy Analyst Intern\nContoso Analytics\nAustin, TX', links: [], anchors: [] }).jobs;
  assert.equal(kept.length, 1, 'a title holding a footer word is still a job');
});

test('QR1A-7 a full recruiter reply relayed by Indeed is an outcome, not an alert, even when jobs were parsed or handed over', () => {
  const ctx = { assessmentDomains: [], companies: [{ name: 'Acme' }] };
  const body = "Hi Jane,\n\nThanks for applying to the Software Engineer Intern role at Acme.\nWe'd like to schedule an interview. Are you available Tuesday?\n\nBest,\nJohn Smith\nAcme Recruiting";
  const from = `Acme Recruiting <${['reply-abc', 'indeedemail.com'].join('@')}>`;
  const m = { id: 'x', from, subject: 'Interview request from Acme', snippet: 'Are you available Tuesday?' };
  assert.equal(classifyMail({ ...m, text: body }, ctx).kind, 'interview');
  assert.equal(classifyMail({ ...m, jobs: [{ title: 'Thanks for applying', company: "We'd like to schedule" }] }, ctx).kind, 'interview');
  const alert = classifyMail({ id: 'a', from: `Indeed <${['noreply', 'indeedemail.com'].join('@')}>`, subject: 'New jobs', snippet: 'Jobs for you.', jobs: [{ title: 'Data Intern', company: 'Contoso', site: 'other' }] }, ctx);
  assert.equal(alert.kind, 'alert', 'an Indeed alert address with jobs stays an alert');
});

test('QR1A-8 a github-lists row with a sidecar entry still gets its short link expanded', () => {
  const short = 'https://go.vansh.nyc/abc123';
  const gh = 'https://boards.greenhouse.io/acmerobotics/jobs/123';
  const doc = ensureSections(parsePipeline(`# Pipeline\n\n## Pending\n\n- [ ] ${short} | Acme Robotics | Software Engineer Intern | Austin, TX\n\n## Flagged\n\n## Skipped\n\n## Processed\n`));
  const sidecar = { lookup: (u) => (u === short ? { src: 'github:vansh', imported: '2026-12-13', extid: 'x1', notes: 'company=Acme Robotics' } : null) };
  const r = plan({ doc, stagingText: '', applicationsText: '', blacklistText: '', sidecar, expansions: new Map([[short, gh]]), today: '2026-12-13' });
  assert.equal(r.stats.expanded, 1);
  const line = serializePipeline(doc).split('\n').find((l) => l.startsWith('- [ ]'));
  assert.ok(line.startsWith(`- [ ] ${gh} `), line);
  assert.match(line, /src=github:vansh/);
  assert.match(line, new RegExp(`orig=${short}`));
});

test('QR1A-11 remote internships and "remote in the US" are remote', () => {
  assert.equal(postingMode('United States', 'This is a remote internship.'), 'remote');
  assert.equal(postingMode('Chicago, IL', 'This internship is remote.'), 'remote');
  assert.equal(postingMode('United States', 'Remote in the US, work from anywhere.'), 'remote');
  assert.equal(postingMode('New York, NY', 'You will build tools for remote patient monitoring devices.'), null);
});

test('QR1A-12 pay stated for full-time staff, after conversion or as a national average is not this job\'s pay', () => {
  const row = (text) => ({ url: 'https://example.test/jobs/1', company: 'Fabrikam', title: 'Intern', location: 'Chicago, IL', text });
  for (const t of [
    'Interns earn $16/hr; full-time analysts earn $85,000/year after conversion.',
    'Pay: $15/hr. Our full-time engineers earn $60/hr after graduation.',
    'The national average salary for this role is $95,000 per year; this internship pays $15/hr.',
  ]) assert.equal(ruleHit(row(t), { minHourly: 30 })?.rule, 'pay', t);
  assert.equal(ruleHit(row('Base pay starts at $18/hr for sophomores and goes up to $38/hr for seniors.'), { minHourly: 30 }), null);
});

test('QR1A-13 Principal Credit Analyst is a senior title; a Principal Finance Group or a student title is not', () => {
  assert.equal(seniorityAbove('Principal Credit Analyst', 'entry'), 'senior title');
  assert.equal(seniorityAbove('Principal Finance Manager', 'entry'), 'senior title');
  assert.equal(seniorityAbove('Investment Banking Analyst - Principal Finance Group', 'entry'), null);
  assert.equal(seniorityAbove('Principal Credit Summer Intern', 'entry'), null);
});

test('QR1A-16 a short-link host answering with a Location that does not parse stops after three links', async () => {
  const calls = [];
  const fetchFn = async (url) => {
    calls.push(String(url));
    return new Response('', { status: 302, headers: { location: 'http://[bad' } });
  };
  const urls = [1, 2, 3, 4, 5].map((i) => `https://go.vansh.nyc/bad${i}`);
  const out = await expandLinks(urls, fetchFn);
  assert.equal(calls.length, 3);
  assert.deepEqual([...out.values()], [null, null, null, null, null]);
});
