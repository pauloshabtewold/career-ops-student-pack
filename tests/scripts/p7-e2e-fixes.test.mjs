// SYNTHETIC FIXTURE: placeholder people, schools and employers; example.* addresses only.
// Phase 7 end-to-end findings, one case per bug: a flat cv (bullets straight under ## Experience) and its bank, the
// letter fact gate on plural tech terms and on the wanted role's own words, the base letter's bullet lead-in, the
// reviewer's no-op and absent-cover edits, an OA invite from the employer's own domain, and the low items (on-site
// wording, the warm-up line, text-mode spares). No model, network, Gmail or LinkedIn: injected runners only.
//
// Run:  node --test tests/scripts/p7-e2e-fixes.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { check as factCheck } from '../../lib/fact-gate.mjs';
import { locationMismatch } from '../../lib/jd-rules.mjs';
import { classifyMail } from '../../lib/mail-classify.mjs';
import { baseLetterText } from '../../lib/shared/application-writing.mjs';
import { insertBankBullets } from '../../lib/shared/bullet-bank.mjs';
import { fillQuestions } from '../../lib/shared/fill-check.mjs';
import { reviewWith } from '../../scripts/fill-plan.mjs';
import { planDay } from '../../scripts/outreach-day.mjs';
import { buildReviewPrompt } from '../../scripts/review-app.mjs';
import { jobUrl, line, makeRoot, pipelineText, runScript } from '../helpers/script-harness.mjs';

const PACK_ROOT = join(import.meta.dirname, '..', '..');

const FLAT_CV = '# Jordan Testwell\n\njordan@example.edu\n\n## Experience\n\n- Example Robotics Co, software intern: wrote unit tests for a telemetry service in Python.\n\n## Projects\n\n- Churn model in Python, 0.81 AUC.\n\n## Skills\n\nPython, Java\n';
const flatBank = (extra = []) => ({ bullets: [
  { id: 'b1', status: 'active', section: 'Experience', entry: '', text: 'Example Robotics Co, software intern: wrote unit tests for a telemetry service in Python.', source: { kind: 'cv' } },
  { id: 'b2', status: 'active', section: 'Projects', entry: '', text: 'Churn model in Python, 0.81 AUC.', source: { kind: 'cv' } },
  ...extra,
] });

test('p7 bug 1: on a flat cv, a skill the bullets use is not asked about; an unused one still is', () => {
  const q = fillQuestions(FLAT_CV, flatBank(), 10);
  assert.ok(!q.some((x) => x.startsWith('Skills lists Python')), q.join('\n'));
  assert.ok(q.some((x) => x.startsWith('Skills lists Java')), 'Java is in no bullet, so it is still asked');
});

const SW_CV = readFileSync(join(PACK_ROOT, 'tests', 'fixtures', 'quality', 'profiles', 'software-cs', 'resume.md'), 'utf8');
const SW_POSTING = 'Initech Backend Engineering Intern, Summer 2027, remote (US).\nBuild REST APIs in Python and PostgreSQL, write tests, use Docker.\nRequirements: CS student graduating 2027 or 2028. Pay $32-38/hour.';
const SW = { cv: SW_CV, answers: {}, posting: SW_POSTING, company: 'Initech', role: 'Backend Engineering Intern (Python)' };

test('p7 bug 2: "REST APIs" is grounded by the cv\'s "REST API" and "backend" names the wanted job; invented facts still fail', () => {
  assert.deepEqual(factCheck('For a course scheduler web app I built REST APIs with Node and PostgreSQL. I want to keep doing backend work on your team.', SW), []);
  // DIF-053: "backend work at Initech" names the company outside the honest frames, so the name fails closed.
  assert.deepEqual(factCheck('For a course scheduler web app I built REST APIs with Node and PostgreSQL. I want to keep doing backend work at Initech.', SW), ['Initech']);
  assert.deepEqual(factCheck('I built REST APIs at Globex Labs.', SW), ['Globex Labs'], 'an invented employer');
  assert.ok(factCheck('I built GraphQL APIs for the scheduler.', SW).some((x) => /GraphQL/.test(x)), 'an invented skill');
  assert.ok(factCheck('I built REST APIs that served 5000 users.', SW).includes('5000'), 'an invented metric');
  assert.ok(factCheck('I did backend work at a startup.', SW).includes('backend'), 'a role word inside an experience claim');
});

const RN_CV = '# Taylor Bedside\n\n## Education\n\nBrookfield Example College of Nursing, B.S.N. Nursing, expected May 2027\n\n## Experience\n\n- Example Community Clinic, volunteer: front desk and intake.\n\n## Skills\n\nPatient assessment, charting, CPR certification\n';
const RN = {
  cv: RN_CV, answers: {}, company: 'Lakeside Example Health', role: 'Registered Nurse New Graduate Residency - Med/Surg', target: ['new grad RN residency'],
  posting: 'Lakeside Example Health RN New Graduate Residency, Med/Surg, Boston, MA. Start July 2027. Requirements: BSN by start date; RN license (NCLEX) within 90 days of hire; BLS.',
};

test('p7 bug 3: the wanted role\'s words (RN, Med/Surg, residency, your first-year cohort) pass in a wish; claimed as experience they fail', () => {
  assert.deepEqual(factCheck('I hope to begin my nursing career in your Med/Surg residency, and I would be glad to be part of your first-year cohort as an RN.', RN), []);
  assert.deepEqual(factCheck('I was an RN on a Med/Surg unit.', RN), ['RN', 'Med', 'Surg']);
  assert.deepEqual(factCheck('I completed a residency in Med/Surg.', RN), ['residency', 'Med', 'Surg']);
  assert.ok(factCheck('I worked as an RN at Example Clinic.', RN).includes('Example Clinic'));
  assert.ok(factCheck('I hold an NCLEX license.', RN).includes('NCLEX'), 'a requirement the cv lacks');
  assert.ok(factCheck('Lakeside Example Health hired me as an RN.', { ...RN, company: undefined }).includes('RN'), 'no wish word: target words are not exempt');
  // Preset vocabulary (sources.target) counts as target words only.
  const bare = { cv: RN_CV, answers: {}, posting: 'Graduate nurse opening.', company: 'Example Health', role: 'Graduate Nurse' };
  assert.deepEqual(factCheck('I would be glad to start as an RN.', bare), ['RN']);
  assert.deepEqual(factCheck('I would be glad to start as an RN.', { ...bare, target: ['new grad RN residency'] }), []);
  assert.deepEqual(factCheck('I worked as an RN.', { ...bare, target: ['new grad RN residency'] }), ['RN']);
});

// Review round: target words come from the role and sources.target only, never from the posting's title sentence, and
// an experience slot (my/at/from/with before, experience/rotation/... after) is never a wish.
test('p7 bug 3 review: a site, unit, team or product named in the posting\'s title sentence is not exempt', () => {
  const nurse = { cv: RN_CV, answers: {}, company: 'Lakeside Example Health', role: 'New Grad RN Residency', target: ['new grad RN residency'], posting: "New Grad RN Residency - Children's Hospital Kansas City, Telemetry and ICU. Requirements: BSN." };
  const sw = { cv: SW_CV, answers: {}, company: 'Initech', role: 'Software Engineering Intern', posting: 'Software Engineering Intern, Payments Infrastructure, Stripe Atlas team - San Francisco. Requirements: Python.' };
  assert.notDeepEqual(factCheck("I would love to join your residency after my clinical rotation at Children's Hospital Kansas City.", nurse), [], 'an invented clinical site');
  assert.ok(factCheck('My ICU clinical rotation taught me calm under pressure, and I would love to join your residency.', nurse).includes('ICU'), 'an invented rotation');
  assert.ok(factCheck('I would be glad to bring my Telemetry experience to your unit.', nurse).includes('Telemetry'), 'invented experience');
  assert.notDeepEqual(factCheck('I would love to bring my Payments Infrastructure experience from Stripe Atlas to Initech.', sw), [], 'an invented employer');
  // Role words in an owned-experience slot are claims too.
  const tele = { ...nurse, role: 'Telemetry RN Residency' };
  assert.ok(factCheck('I would be glad to bring my Telemetry experience to your unit.', tele).includes('Telemetry'));
  assert.deepEqual(factCheck('I would be glad to join your Telemetry residency as an RN.', tele), []);
  // Lowercase role word in an owned slot.
  assert.ok(factCheck('I would love to bring my telemetry experience to your unit.', { ...nurse, role: 'Registered Nurse - Telemetry' }).map((w) => w.toLowerCase()).includes('telemetry'));
});

test('p7 bug 4: the base letter drops a bullet\'s "Employer, title:" lead-in and carries no stock motivation', () => {
  const tpl = readFileSync(join(PACK_ROOT, 'templates', 'cover', 'software-cs.md'), 'utf8');
  const text = baseLetterText(tpl, { bullets: ['Example Robotics Co, software intern (summer 2026): wrote unit tests for a telemetry service in Python.', 'Campus IT help desk, student worker: fixed laptop and network tickets.'] });
  assert.match(text, /In my software work I wrote unit tests for a telemetry service in Python\. I also fixed laptop and network tickets\./);
  assert.ok(!/\bI example\b|\bI campus\b/i.test(text), text);
  assert.ok(!/\bbecause\b/.test(text.split('\n\n')[0]), 'no ungrounded reason in the opening');
  assert.match(baseLetterText('I {proof_1}.', { bullets: ['Built a scheduler: Python, Flask.'] }), /^I built a scheduler: Python, Flask\.$/, 'a colon with no employer lead-in stays');
});

test('p7 bug 4 review: a verb-led lead-in before the colon is the action and stays', () => {
  assert.equal(baseLetterText('I {proof_1}.', { bullets: ['Designed, built and tested a line-following robot: placed 2nd of 30 teams.'] }), 'I designed, built and tested a line-following robot: placed 2nd of 30 teams.');
  assert.equal(baseLetterText('I {proof_1}.', { bullets: ['Cleaned survey data in R, Python: cut report time by half.'] }), 'I cleaned survey data in R, Python: cut report time by half.');
  assert.equal(baseLetterText('I {proof_1}.', { bullets: ['Built, tested and shipped a CLI: 200 users.'] }), 'I built, tested and shipped a CLI: 200 users.');
});

test('p7 bug 5: an approved user bullet reaches a flat cv under the section it names, else the first work section', () => {
  const user = { id: 'u1', status: 'active', section: '', entry: 'Experience', text: 'Checked in about 25 patients per shift at the clinic front desk.', source: { kind: 'user', date: '2026-12-03' } };
  const proj = { id: 'u2', status: 'active', section: 'Projects', entry: '', text: 'Ran a blood pressure screening day.', source: { kind: 'ai-approved', date: '2026-12-03' } };
  const odd = { id: 'u3', status: 'active', section: '', entry: '', text: 'Sorted donations weekly.', source: { kind: 'user', date: '2026-12-03' } };
  const gone = { id: 'u5', status: 'active', section: '', entry: 'Volunteering', text: 'Packed food boxes.', source: { kind: 'user', date: '2026-12-03' } };
  const pending = { id: 'u4', status: 'pending', section: '', entry: 'Experience', text: 'A pending suggestion.', source: { kind: 'ai-suggested' } };
  const out = insertBankBullets(FLAT_CV, flatBank([user, proj, odd, gone, pending]));
  const lines = out.split('\n');
  const at = (t) => lines.findIndex((l) => l.includes(t));
  assert.equal(at('Checked in about 25'), at('Example Robotics Co') + 1);
  assert.equal(lines[at('Checked in about 25')], `- ${user.text}`);
  assert.equal(at('Ran a blood pressure'), at('Churn model') + 1);
  assert.ok(at('Sorted donations') > at('## Experience') && at('Sorted donations') < at('## Projects'), 'no section or entry named: the work section');
  assert.equal(at('A pending suggestion'), -1);
  assert.equal(at('Packed food boxes'), -1, 'an entry the cv does not have: not placed');
  assert.equal(insertBankBullets(out, flatBank([user, proj, odd])), out, 'already present: not inserted twice');
  // A cv with entry titles keeps the exact-entry rule: an unmatched bullet is not inserted.
  const titled = '# X\n\n## Experience\n\n### Example Co\n- Built a tool.\n';
  assert.equal(insertBankBullets(titled, { bullets: [user] }), titled);
});

test('p7 bug 5 review: a bullet for a job the cv no longer lists never lands in another section', () => {
  const cv = '# X\n\n## Experience\n\n### Alpha Co\n- Built a tool.\n\n## Volunteer Experience\n\n- Sorted donations weekly.\n';
  const orphan = { id: 'o1', status: 'active', section: 'Experience', entry: 'Beta Co', text: 'Ran payroll for 40 staff at Beta.', source: { kind: 'user', date: '2026-12-03' } };
  const loose = { id: 'o2', status: 'active', section: 'Experience', entry: '', text: 'Answered phones.', source: { kind: 'user', date: '2026-12-03' } };
  assert.equal(insertBankBullets(cv, { bullets: [orphan, loose] }), cv, 'titled cv: no first-work-section fallback, no orphan placement');
  const named = { id: 'o3', status: 'active', section: '', entry: 'Volunteer Experience', text: 'Led a food drive.', source: { kind: 'user', date: '2026-12-03' } };
  assert.match(insertBankBullets(cv, { bullets: [named] }), /- Sorted donations weekly\.\n- Led a food drive\./, 'a bullet naming the flat section still goes there');
  const flat = insertBankBullets(FLAT_CV, flatBank([{ ...orphan, section: '', entry: 'Beta Co' }]));
  assert.equal(flat, FLAT_CV, 'flat cv: a bullet for a named entry it does not have is not inserted');
});

test('p7 bug 6 review: hold notes list only the findings that hold', async () => {
  const text = 'EDIT resume | FIND: A | REPLACE: A | WHY: none\n- UNGROUNDED resume | led a team | WHY: not in CV\nVERDICT: REVISE';
  const res = await review(text);
  assert.equal(res.ok, false);
  assert.deepEqual(res.notes, ['UNGROUNDED resume | led a team | WHY: not in CV']);
});

const review = (text, plan) => reviewWith({ headless: async () => ({ text }) }, { cv: '# X\n\n- Python', agent: 'claude', dataDir: '/nonexistent', date: '2026-12-03' })({ fields: [], jobText: 'posting', resumeText: 'resume', letter: '', ...plan });

test('p7 bug 6: a no-op EDIT and a cover EDIT for a form with no cover slot hold nothing; a real finding still holds', async () => {
  const noop = 'GROUNDED resume | Python | SOURCE: CV | QUOTE: Python\nEDIT resume | FIND: - **Languages:** Python, React | REPLACE: - **Languages:** Python, React | WHY: No change needed\nVERDICT: REVISE';
  const noCover = 'GROUNDED resume | B.S.N. | SOURCE: CV | QUOTE: B.S.N.\nEDIT cover | FIND: (none) | REPLACE: Dear Hiring Team, I am a B.S.N. student | WHY: No cover letter was drafted\nVERDICT: REVISE';
  assert.equal((await review(noop)).ok, true);
  assert.equal((await review(noCover)).ok, true);
  assert.equal((await review(noCover, { letter: 'I am applying for the role.' })).ok, false, 'with a letter the cover edit is real');
  assert.equal((await review(`${noop.replace('VERDICT: REVISE', '')}EDIT resume | FIND: Python | REPLACE: Python 3 | WHY: x\nVERDICT: REVISE`)).ok, false);
  assert.equal((await review('UNGROUNDED resume | led a team | WHY: not in CV\nVERDICT: REVISE')).ok, false);
  assert.equal((await review('VERDICT: REVISE')).ok, false, 'a bare REVISE still holds');
  const prompt = buildReviewPrompt({ cv: 'cv', posting: 'p', resume: 'r', coverSlot: false });
  assert.match(prompt, /This form has no cover letter slot/);
  assert.match(prompt, /EDIT <resume> \|/);
  assert.doesNotMatch(buildReviewPrompt({ cv: 'cv', posting: 'p', resume: 'r', cover: 'c' }), /no cover letter slot/);
});

test('p7 bug 7: an OA invite from the employer\'s own domain is an assessment; a plain receipt stays ignored', () => {
  const ctx = { assessmentDomains: ['hackerrank.com', 'codesignal.com'], companies: [{ name: 'Initech' }] };
  const from = 'Initech Recruiting <recruiting@initech.example.com>';
  const oa = classifyMail({ id: 'm1', from, subject: 'Initech: next step, online assessment', snippet: 'Hi Jordan, thanks for applying to the Backend Engineering Intern role. Please complete the HackerRank online assessment within 7 days of receiving this email.' }, ctx);
  assert.equal(oa.kind, 'assessment');
  assert.match(oa.note, /^OA hackerrank, due unknown$/);
  assert.equal(classifyMail({ id: 'm2', from, subject: 'Application received', snippet: 'Thanks for applying to Initech. We received your application.' }, ctx).kind, 'ignore');
  assert.notEqual(classifyMail({ id: 'm3', from, subject: 'Initech newsletter', snippet: 'Tips to ace your online assessment. Unsubscribe here.' }, ctx).kind, 'assessment', 'bulk mail is not an invite');
});

test('p7 low: "on-site 5 days; no remote" is on-site only for a remote-only student', () => {
  assert.equal(locationMismatch('Austin, TX', 'On-site 5 days; no remote.', ['Remote']), 'work mode');
  assert.equal(locationMismatch('Austin, TX', 'No remote work outside the US; remote in the US is fine.', ['Remote']), null);
});

test('p7 low: no warm-up line when the queue has no companies to warm', () => {
  const queue = ['Wayne Example', 'Stark Example'].map((company, i) => ({ company, title: 'Intern', url: `https://boards.greenhouse.io/x/jobs/${i + 1}` }));
  const plan = planDay({ queue, found: [], records: [], config: { daily_target: 2 }, nowMs: Date.parse('2026-12-03T14:00:00Z'), limits: { connect: 4, message: 10, email: 10 } });
  assert.ok(!plan.skipped.some((s) => s.company === '(warm-up)'), JSON.stringify(plan.skipped));
  assert.ok(plan.skipped.some((s) => /no contacts found yet/.test(s.reason)));
});

test('p7 low: text-mode rank-queue lists the spares --json prints', () => {
  const r = makeRoot({ config: 'daily_target: 1\nrank:\n  weights:\n    triage: 1\n' });
  r.write('data/pipeline.md', pipelineText({ pending: [line(jobUrl(1), 'Alpha Co', 'Intern 1', 'Remote', 'triage=4.9'), line(jobUrl(2), 'Beta Co', 'Intern 2', 'Remote', 'triage=4.5')] }));
  try {
    const json = runScript('rank-queue', ['--json', '--spares', '1'], r);
    assert.equal(json.code, 0, json.stderr);
    assert.ok(JSON.parse(json.stdout).some((x) => x.spare && x.url === jobUrl(2)));
    const text = runScript('rank-queue', ['--spares', '1'], r);
    assert.equal(text.code, 0, text.stderr);
    assert.match(text.stdout, /Spares/);
    assert.ok(text.stdout.includes(jobUrl(2)), text.stdout);
  } finally {
    r.cleanup();
  }
});
