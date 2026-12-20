// SYNTHETIC FIXTURE: placeholder people, companies and postings only.
// Round 5 fixes, pack side: a reviewer REVISE drops only the drafts it flags; the ATS maps cover the stock address,
// education, source, authorization and sponsorship fields and answer them only from saved answers; an authorization
// Yes or No takes the one dropdown option that starts with it (fill and read-back); the inbox pass and a web-found
// address teach a company's address pattern; a company whose LinkedIn id was learned runs its faceted search the same
// day; the browser queue works the Flagged rows nearest expiry; the digest says alert mail is unread when nothing reads
// it; a cover letter may paraphrase its company fact; and the posting-word rule lets ordinary English words through.
// No network, no browser, no model.
//
// Run:  node --test tests/scripts/round5-apply-outreach.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { save as saveJd } from '../../lib/jd-store.mjs';
import { mapField, mapForm } from '../../lib/ats-fields.mjs';
import { COMMON_WORDS } from '../../lib/common-words.mjs';
import { check as factCheck } from '../../lib/fact-gate.mjs';
import { ALERT_MAIL_UNREAD_LINE, feedHealth } from '../../lib/feed-health.mjs';
import { yesNoOption } from '../../lib/shared/form-answers.mjs';
import { pageFillScript } from '../../lib/shared/page-read-form.mjs';
import { checkRewrites } from '../../lib/shared/resume-tailor.mjs';
import { kept } from '../../scripts/apply-gate.mjs';
import { withoutLetterFact } from '../../scripts/cover.mjs';
import { answerFor, resolveFields } from '../../scripts/fill-plan.mjs';
import { COMPANY_READS_PER_DAY, FACETED_DETAIL, dueCompanies, main as contactMain } from '../../scripts/contact-search.mjs';
import { SAMPLES_FILE, harvestInbox, recordWebSample, resolveEmail } from '../../scripts/email-address.mjs';
import { BATCH, PLAN, URL, sessionRoot } from '../helpers/session-fill-fixture.mjs';
import { makeRoot } from '../helpers/script-harness.mjs';

const TODAY = '2026-12-07';
const NOW = new Date('2026-12-07T16:00:00Z');
const GH = 'https://boards.greenhouse.io/acme/jobs/1';

// ---- item 2: a REVISE drops only the flagged drafts ----
const WHY = 'Why do you want to work at Example Robotics?';
const OPEN = 'Describe a project you are proud of and what you learned from it?';
const twoPlan = (dir) => {
  const p = PLAN(dir);
  return { ...p, fields: [...p.fields.filter((f) => f.slot || f.value !== undefined), { selector: '#why', label: WHY, type: 'textarea' }, { selector: '#open', label: OPEN, type: 'textarea' }], unknown: [WHY, OPEN] };
};
const draftArgv = ['draft', '--batch-id', BATCH, '--item', '1', '--today', TODAY];
const cap = async () => ({ calls: 0, stop: false, cap: { callsPerDay: 10 } });
const sessionDraft = async () => ({ answers: [
  { label: WHY, selector: '#why', text: 'A clean why-us draft.', kind: 'why-us' },
  { label: OPEN, selector: '#open', text: 'A flagged open draft.', kind: 'open' },
], noTie: [] });

test('round5 draft: a REVISE naming one draft keeps the clean draft and holds only the flagged one', async () => {
  const r = sessionRoot({ plan: twoPlan });
  try {
    saveJd(r.dataDir, URL, 'Example Robotics builds route planning software. Interns write Python services.');
    const runReview = async () => ({ verdict: 'REVISE', reply: 'VERDICT: REVISE', flagged: [OPEN] });
    assert.equal(await r.run(draftArgv, { sessionDraft, usageCapStatus: cap, runReview }), 4);
    const plan = r.read();
    const why = plan.fields.find((f) => f.selector === '#why');
    assert.deepEqual([why.value, why.source], ['A clean why-us draft.', 'drafted']);
    assert.equal(plan.fields.find((f) => f.selector === '#open').value, undefined);
    assert.deepEqual(plan.unknown.filter((l) => [WHY, OPEN].includes(l)), [OPEN]);
    assert.ok(plan.notes.some((n) => n.includes(JSON.stringify(OPEN)) && /returned REVISE for it; answer it yourself/.test(n)), JSON.stringify(plan.notes));
  } finally {
    r.cleanup();
  }
  // A REVISE that names no draft still holds both.
  const r2 = sessionRoot({ plan: twoPlan });
  try {
    saveJd(r2.dataDir, URL, 'Example Robotics builds route planning software.');
    assert.equal(await r2.run(draftArgv, { sessionDraft, usageCapStatus: cap, runReview: async () => ({ verdict: 'REVISE', flagged: [] }) }), 4);
    const plan = r2.read();
    assert.ok(plan.fields.every((f) => f.source !== 'drafted'));
    assert.ok([WHY, OPEN].every((l) => plan.unknown.includes(l)));
  } finally {
    r2.cleanup();
  }
});

// ---- item 3: ATS coverage and the yes/no option match ----
test('round5 ATS maps: stock address, education, source, authorization and sponsorship fields get a key', () => {
  const key = (field, url = GH) => mapField(field, { ats: mapForm([], { url }).ats }).key;
  const labels = { 'Address Line 1': 'address_line1', 'Address Line 2': 'address_line2', City: 'city', State: 'state', 'Zip Code': 'postal_code', 'Postal Code': 'postal_code', School: 'school', Degree: 'degree', 'Field of Study': 'major', Discipline: 'major', 'Expected Graduation Date': 'grad_date', 'How did you hear about this position?': 'how_did_you_hear', 'Are you legally authorized to work in the US?': 'work_authorization', 'Will you require visa sponsorship?': 'requires_sponsorship_posting_country' };
  for (const [label, want] of Object.entries(labels)) assert.equal(key({ label, type: 'text' }), want, label);
  const wd = 'https://acme.wd5.myworkdayjobs.com/en-US/careers/job/1';
  assert.equal(key({ label: 'City', automation: 'formField-addressSection_city' }, wd), 'city');
  assert.equal(key({ label: 'Postal Code', automation: 'addressSection_postalCode' }, wd), 'postal_code');
  assert.equal(key({ label: 'Location', name: '_systemfield_location' }, 'https://jobs.ashbyhq.com/acme/1'), 'candidate.location');
});

test('round5 ATS maps: an address or education key fills only from saved answers, else a saved question, else it is asked', () => {
  const answers = { city: 'Testville', zip_code: '00000', university: 'Example State University', questions: { 'field of study': 'Computer Science' } };
  const ctx = { answers, candidate: {} };
  assert.equal(answerFor('city', ctx), 'Testville');
  assert.equal(answerFor('postal_code', ctx), '00000');
  assert.equal(answerFor('school', ctx), 'Example State University');
  assert.equal(answerFor('state', ctx), undefined, 'nothing is guessed');
  const form = { url: GH, fields: ['City', 'Zip Code', 'State', 'Field of Study'].map((label, i) => ({ label, type: 'text', id: `f${i}` })) };
  const res = resolveFields(form, ctx);
  const val = Object.fromEntries(res.fields.map((f) => [f.label, f.value]));
  assert.equal(val.City, 'Testville');
  assert.equal(val['Zip Code'], '00000');
  assert.equal(val.State, undefined);
  assert.equal(val['Field of Study'], 'Computer Science');
  assert.ok(res.unknown.includes('State'));
  assert.ok(!res.unknown.includes('City'));
});

const LONG = ['Select...', 'Yes, I am authorized to work in the United States', 'No, I am not authorized to work in the United States'];
test('round5 yes/no: an authorization Yes picks the one option starting with Yes, never one of two', () => {
  assert.equal(yesNoOption('Yes', LONG), LONG[1]);
  assert.equal(yesNoOption('no', LONG), LONG[2]);
  assert.equal(yesNoOption('Yes', ['Yes, and I do not need sponsorship', 'Yes, but I will need sponsorship', 'No']), null);
  assert.equal(yesNoOption('US citizen', LONG), null);
});

function runFill(plan, options) {
  let picked = null;
  class HTMLSelectElement {}
  Object.defineProperty(HTMLSelectElement.prototype, 'value', { set(v) { picked = v; }, get() { return picked; } });
  const el = Object.assign(new HTMLSelectElement(), { tagName: 'SELECT', disabled: false, readOnly: false, options: options.map((t, i) => ({ value: i ? `v${i}` : '', textContent: t })), getAttribute: () => null, hasAttribute: () => false, dispatchEvent: () => true });
  const document = { querySelector: () => el, querySelectorAll: () => [] };
  const out = vm.runInNewContext(pageFillScript(plan), { document, window: {}, Event: class { constructor(type) { this.type = type; } }, HTMLSelectElement, HTMLInputElement: class {}, HTMLTextAreaElement: class {} });
  return { ...out, picked };
}

test('round5 page fill and read-back: the one long Yes option is taken and read back as the planned Yes', () => {
  const field = { label: 'Are you legally authorized to work in the US?', selector: '#auth', kind: 'select', key: 'work_authorization', value: 'Yes' };
  assert.equal(runFill([field], LONG).picked, 'v1');
  assert.equal(runFill([field], ['Select...', 'Yes, now', 'Yes, later', 'No']).picked, null, 'two Yes options: skipped');
  assert.equal(runFill([{ ...field, key: 'relocation' }], LONG).picked, null, 'only an authorization key');
  const planned = { ...field, options: LONG };
  assert.equal(kept(planned, { kind: 'select', text: LONG[1], value: 'v1' }), true);
  assert.equal(kept(planned, { kind: 'select', text: LONG[2], value: 'v2' }), false);
  assert.equal(kept({ ...planned, options: ['Yes, now', 'Yes, later', 'No'] }, { kind: 'select', text: 'Yes, now', value: 'v1' }), false);
});

// ---- item 4: address samples ----
const tmp = () => {
  const root = mkdtempSync(join(tmpdir(), 'pack-r5-'));
  const dataDir = join(root, 'data');
  mkdirSync(join(dataDir, 'outreach'), { recursive: true });
  return { root, dataDir, cleanup: () => rmSync(root, { recursive: true, force: true }) };
};
const samplesOf = (p) => (existsSync(join(p.dataDir, SAMPLES_FILE)) ? readFileSync(join(p.dataDir, SAMPLES_FILE), 'utf8') : '');
const mx = { resolveMx: async () => [{ exchange: 'mx.example.com' }], env: {} };

test('round5 email: inbox mail on a tracked company domain gives samples; other domains and own addresses do not; 1 then 2 samples', async () => {
  const p = tmp();
  try {
    const tracked = { from: 'Jordan Placeholder <jordan.placeholder@example.com>', text: 'Casey Stub <casey.stub@example.com> will reach out.' };
    // A sender on an untracked company's domain, a subdomain sender and the user's own address give nothing.
    assert.equal(await harvestInbox({ paths: p, messages: [{ from: 'Riley Sample <riley.sample@example.org>', text: 'Hello' }], companies: ['Other Co'], today: TODAY }), 0);
    assert.equal(await harvestInbox({ paths: p, messages: [{ from: 'Riley Sample <riley.sample@mail.example.com>', text: 'Hello' }], companies: ['Example'], today: TODAY }), 0);
    assert.equal(await harvestInbox({ paths: p, messages: [{ from: 'Test Person <test.person@example.com>', text: 'forwarded' }], companies: ['Example'], today: TODAY, own: ['test.person@example.com'] }), 0);
    assert.equal(await harvestInbox({ paths: p, messages: [tracked], companies: ['Other Co'], today: TODAY }), 0, 'not a tracked company');
    assert.equal(samplesOf(p), '');
    assert.equal(await harvestInbox({ paths: p, messages: [tracked], companies: ['Example'], today: TODAY, own: [] }), 2);
    const text = samplesOf(p);
    assert.match(text, /jordan\.placeholder@example\.com\tJordan\tPlaceholder\tinbox/);
    assert.doesNotMatch(text, /example\.org|mail\.example|test\.person/);
    const res = await resolveEmail({ paths: p, name: 'Morgan Example', domain: 'example.com', now: NOW, noFinder: true, deps: mx });
    assert.equal(res.email, 'morgan.example@example.com');
    assert.equal(res.samples, undefined, 'two samples: no one-sample mark');
  } finally {
    p.cleanup();
  }
});

test('round5 email: one web-found address is a sample marked as one; a mismatched name, webmail or own address is not', async () => {
  const p = tmp();
  try {
    assert.equal(await recordWebSample({ paths: p, email: 'Pat.Example@example.com', name: 'Pat Example', today: TODAY }), 1);
    assert.equal(await recordWebSample({ paths: p, email: 'pat.example@example.com', name: 'Pat Example', today: TODAY }), 0, 'no duplicate');
    assert.equal(await recordWebSample({ paths: p, email: 'someone@example.com', name: 'Lee Sample', today: TODAY }), 0, 'name and address disagree');
    assert.equal(await recordWebSample({ paths: p, email: 'lee.sample@example.com', name: 'Lee Sample', today: TODAY, own: ['lee.sample@example.com'] }), 0, 'own address');
    const res = await resolveEmail({ paths: p, name: 'Morgan Example', domain: 'example.com', now: NOW, noFinder: true, deps: mx });
    assert.equal(res.samples, 1);
  } finally {
    p.cleanup();
  }
});

test('round5 email: contact-search add --email records the found address as a sample', async () => {
  const r = makeRoot();
  try {
    mkdirSync(join(r.data, 'outreach'), { recursive: true });
    const lines = [];
    const code = await contactMain(['add', '--company', 'Example', '--name', 'Pat Example', '--headline', 'Recruiter at Example', '--email', 'pat.example@example.com', '--email-source', 'web-sample', '--root', r.root, '--data-dir', r.data, '--today', TODAY], { say: (l) => lines.push(l), out: (l) => lines.push(l) });
    assert.equal(code, 0, lines.join('\n'));
    assert.match(readFileSync(join(r.data, SAMPLES_FILE), 'utf8'), /pat\.example@example\.com\tPat\tExample\tweb-sample/);
  } finally {
    r.cleanup();
  }
});

// ---- item 5: same-day faceted search ----
test('round5 finding: a company whose id was learned after its plain search is due the same day, within the read cap', () => {
  const queue = [{ company: 'Alpha Co' }];
  const nowMs = Date.parse('2026-12-07T16:00:00Z');
  const plain = [{ action: 'linkedin.contact_search', company: 'Alpha Co', ts: '2026-12-07T10:00:00Z', detail: '' }];
  const ids = new Set(['alpha co']);
  assert.deepEqual(dueCompanies({ queue, actionRows: plain, nowMs, today: TODAY }), [], 'no id: waits out the week');
  assert.deepEqual(dueCompanies({ queue, actionRows: plain, nowMs, companyIds: ids, today: TODAY, readRows: [{ date: TODAY, company: 'Alpha Co' }] }), ['Alpha Co']);
  const full = Array.from({ length: COMPANY_READS_PER_DAY }, () => ({ date: TODAY, company: 'Alpha Co' }));
  assert.deepEqual(dueCompanies({ queue, actionRows: plain, nowMs, companyIds: ids, today: TODAY, readRows: full }), [], 'the daily read cap holds');
  const faceted = [...plain, { action: 'linkedin.contact_search', company: 'Alpha Co', ts: '2026-12-07T11:00:00Z', detail: FACETED_DETAIL }];
  assert.deepEqual(dueCompanies({ queue, actionRows: faceted, nowMs, companyIds: ids, today: TODAY }), [], 'one faceted search a week');
  const earlier = [{ action: 'linkedin.contact_search', company: 'Alpha Co', ts: '2026-12-05T10:00:00Z', detail: '' }];
  assert.deepEqual(dueCompanies({ queue, actionRows: earlier, nowMs, companyIds: ids, today: TODAY }), [], 'a search on an earlier day still waits the week');
});

// ---- item 7: alert mail unread ----
test('round5 digest: with the inbox pass off and the Gmail gate closed the feed health says alert mail is unread, once', () => {
  const p = tmp();
  try {
    const lines = feedHealth({ dataDir: p.dataDir, today: TODAY, results: [], alertMailUnread: true });
    assert.equal(lines.filter((l) => l === ALERT_MAIL_UNREAD_LINE).length, 1);
    assert.ok(!lines.some((l) => /^- alert-mail: not run/.test(l)));
    assert.ok(!feedHealth({ dataDir: p.dataDir, today: TODAY, results: [] }).includes(ALERT_MAIL_UNREAD_LINE));
  } finally {
    p.cleanup();
  }
});

// ---- item 8: letter paraphrase ----
const FACT = 'builds route planning software used by delivery fleets across the Midwest';
const GATE = { cv: '# Test Person\n- built a Python scheduling tool used by 3 teams\n', answers: [], posting: `Example Robotics ${FACT}.`, company: 'Example Robotics', role: 'Software Intern' };
test('round5 letter: a paraphrased company fact passes the gate, an invented one and a claimed one do not', () => {
  const para = 'I am applying for the Software Intern role at Example Robotics. Your team builds route-planning tools that delivery fleets across the Midwest rely on.';
  assert.deepEqual(factCheck(withoutLetterFact(para, FACT), GATE), []);
  assert.ok(factCheck(para, GATE).length > 0);
  const invented = para.replace('the Midwest', 'Antarctica');
  assert.ok(factCheck(withoutLetterFact(invented, FACT), GATE).length > 0);
  const claim = 'I built route planning software for delivery fleets across the Midwest.';
  assert.equal(withoutLetterFact(claim, FACT), claim);
});

// ---- item 9: resume common words ----
test('round5 resume: an ordinary posting word passes the posting-word rule; a tool or capitalised term is still refused', () => {
  const bank = new Map([['a', { text: 'Built a Python scheduling tool used by 3 teams' }]]);
  const opts = { posting: 'Collaborating with partner teams on quality, Performance reviews and Kubernetes deployments.', cv: '# CV\n- Built a Python scheduling tool used by 3 teams\n', common: COMMON_WORDS };
  const run = (text) => checkRewrites([{ id: 'a', text }], bank, opts);
  assert.ok(run('Built a Python scheduling tool used by 3 teams, collaborating on quality').passed.has('a'));
  assert.ok(run('Built a Python scheduling tool on Kubernetes used by 3 teams').failed[0].problems.some((p) => p.value === 'Kubernetes'));
  assert.ok(run('Built a Python scheduling tool used by 3 teams for Quality').failed[0].problems.some((p) => p.value === 'Quality'));
  assert.ok(!checkRewrites([{ id: 'a', text: 'Built a Python scheduling tool used by 3 teams, collaborating on quality' }], bank, { ...opts, common: null }).passed.has('a'));
});
