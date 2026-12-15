// Follow-up of the eighth review (2026-12-15), item 1: only a clear free-rule hit fails a posting with no model call;
// every other hit goes to the normal Sonnet triage call with the rule's name and reason as a hint outside the posting's
// fence, and the model's verdict stands. Clear: an explicit closed notice or fee ask, a location or work-mode cell, pay
// figures with their own units below the minimum, a no-sponsorship sentence. The unclear sentences are of the families
// the review rounds kept finding (closed, scam, language, grad window, agency, years, pay, work mode, seniority).
// fail-audit recheck reopens a stored FAIL from an unclear rule, and apply lets a WRONG row through one. Invented
// companies and urls; no network, no model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPrompt, dailyTriage, preModel, ruleFailReason } from '../../scripts/daily-triage.mjs';
import { fixedRuleCheck, recheckPicks, recheckRules, freeRuleCheck } from '../../scripts/fail-audit.mjs';
import { closedNotice, explicitPaymentAsk, filterRows, freeRuleHint } from '../../lib/shared/job-filters.mjs';
import { save as saveJd } from '../../lib/jd-store.mjs';
import { getSection, parsePipeline } from '../../lib/pipeline-md.mjs';
import { TODAY, args as triageArgs, jobUrl, line, makeRunner, makeTriageRoot, readLedger, reqs, sentUrls } from '../helpers/triage-harness.mjs';

const URL = 'https://example.com/jobs/8801';
const cache = new Map();
const run = (text, { row = {}, student = {}, profile = {}, t16On = true } = {}) =>
  preModel([{ row: { url: URL, company: 'Example Robotics', title: 'Data Intern', location: 'Remote', notes: new Map(), ...row }, text, removed: {}, flagged: [] }], { student, cache, t1On: false, t16On, profile, today: TODAY });

// [label, text, options, the FAIL reason preModel writes with no call]
const CLEAR = [
  ['closed notice', 'Data Intern. Build dashboards in Python.\nThis position has been filled.', {}, 'rule closed'],
  ['closed notice after a thank-you', 'Thank you for your interest. We are no longer accepting applications for this position.', {}, 'rule closed'],
  ['closed line fetch-jd writes', 'Location: Austin, TX\nApplications closed (canApply: false)\n\nBuild tools in Python.', {}, 'rule closed'],
  ['expired notice', 'This job has expired.', {}, 'rule closed'],
  ['application fee ask', 'Data Intern. You must pay a $50 application fee to be considered.', {}, 'rule scam: scam-payment'],
  ['deposit ask', 'Data Intern. Please send a $100 deposit to secure your spot.', {}, 'rule scam: scam-payment'],
  ['equipment from the vendor', 'Data Intern. You must purchase your own laptop from our approved vendor before your first day.', {}, 'rule scam: scam-payment'],
  ['priced starter kit', 'Ops Intern. You must purchase a $300 starter kit by wire transfer before your first day.', {}, 'rule scam: scam-payment'],
  ['location cell', 'Data Intern. Build dashboards in Python.', { row: { location: 'Boston, MA' }, student: { locations: ['Austin, TX'] } }, 'rule location'],
  ['work-mode cell', 'Data Intern. Build dashboards in Python.', { row: { location: 'On-site - Boston, MA' }, profile: { workModes: ['remote'] } }, 'rule work-mode: onsite posting; you want remote'],
  ['pay with its unit', 'Data Intern. Pay: $18/hr.', { profile: { minHourly: 30 } }, 'rule pay: pays up to $18/hr, below your minimum $30/hr'],
  ['no-sponsorship sentence', 'Data Intern. We are unable to sponsor visas for this role.', { profile: { needsSponsorship: true } }, 'rule sponsorship: posting says it does not sponsor visas'],
];

// [label (review family), text, options, the rule the hint names]
const UNCLEAR = [
  ['closed TR-1: a fill in past summers', 'Data Intern. The internship has been filled every summer within two weeks of posting.', {}, 'closed'],
  ['closed TR-1: closed to outside applicants only', 'Data Intern. This vacancy is closed to applicants outside the agency.', {}, 'closed'],
  ['closed TR-1: closed to remote candidates only', 'Data Intern. This role is no longer open to remote candidates.', {}, 'closed'],
  ['scam TR-2: tools for the shop', 'Shop Intern. Interns must buy their own tools for the shop.', {}, 'scam-payment'],
  ['scam TR-2: a laptop for home', 'Data Intern. You will need to purchase a laptop for your home office.', {}, 'scam-payment'],
  ['scam TR-11: a uniform from the vendor', 'Clinic Intern. Students must purchase a uniform package from our approved vendor.', {}, 'scam-payment'],
  ['scam: a chat-app contact', 'Data Intern. Contact our recruiter on Telegram to schedule your interview.', {}, 'scam-chat-only'],
  ['language TR-5', 'Data Intern. Fluency in Spanish required for client-facing work.', { profile: { languages: ['english'] } }, 'language'],
  ['grad window TR-4', 'Data Intern. Open to the Class of 2026 only.', { profile: { gradDate: '2027-05' } }, 'grad-window'],
  ['agency TR-6', 'We are hiring a Data Analyst Intern for one of our clients.', { row: { company: 'Acme Consulting' } }, 'agency'],
  ['years TR-4 (12-11)', 'ML Intern. Requires 6+ years of professional machine learning experience.', { student: { experienceYears: 0 } }, 'years'],
  ['pay TR-9: a yearly figure with no unit', 'Data Intern. Salary: $40,000.', { profile: { minHourly: 30 } }, 'pay'],
  ['work mode TR-11: read from the text', 'Data Intern. This role is fully remote.', { row: { location: '' }, profile: { workModes: ['onsite'] } }, 'work-mode'],
  ['seniority TR-8: a title word', 'Analyst role. Build dashboards in Python.', { row: { title: 'Senior Analyst' }, profile: { maxSeniority: 'entry' } }, 'seniority'],
];

test('clear free-rule hits still FAIL with no model call and are logged as drops', () => {
  for (const [label, text, opts, reason] of CLEAR) {
    const res = run(text, opts);
    assert.deepEqual(res.send, [], `${label}: not sent to the model`);
    assert.deepEqual(res.decided, [`TRIAGE: FAIL | ${URL} | 0.0 | ${reason}`], label);
    assert.equal(res.drops.length, 1, `${label}: one drop-log entry`);
  }
});

test('unclear free-rule hits FAIL nothing: the posting reaches the model prompt with the hint outside its fence', () => {
  for (const [label, text, opts, rule] of UNCLEAR) {
    const res = run(text, opts);
    assert.deepEqual(res.decided, [], `${label}: no free verdict`);
    assert.deepEqual(res.drops, [], `${label}: not logged as a rule drop`);
    assert.equal(res.send.length, 1, `${label}: sent to the model`);
    assert.match(res.send[0].hint, new RegExp(`^A free rule flagged: .*\\b${rule}: .*Check whether this really applies; if it does, FAIL with that reason\\.$`), label);
    const nonce = 'n0nce5eed';
    const prompt = buildPrompt({ brief: '', postings: [{ url: URL, company: 'Example Robotics', title: 'Data Intern', location: 'Remote', text, hint: res.send[0].hint }], nonce });
    const at = prompt.indexOf(`Free rule note for the posting below (written by code, not by the posting): ${res.send[0].hint}`);
    const fence = prompt.indexOf(`\n<<<POSTING ${nonce}>>>\n`);
    assert.ok(at > 0 && at < fence, `${label}: the hint sits before the fence`);
    assert.equal(prompt.slice(fence).indexOf('Free rule note'), -1, `${label}: never inside a fence`);
  }
});

test('a clear hit wins over an earlier unclear one, and an agency hint never quotes the company name', () => {
  const res = run('ML Intern. Requires 6+ years of experience. Pay: $18/hr.', { student: { experienceYears: 0 }, profile: { minHourly: 30 } });
  assert.deepEqual(res.decided, [`TRIAGE: FAIL | ${URL} | 0.0 | rule pay: pays up to $18/hr, below your minimum $30/hr`]);
  // QRF-2 (2026-12-15, owner decision): the hint carries no text derived from the company at all, so an agency hit gives
  // the rule's fixed note instead of the reason with its parenthetical stripped.
  assert.equal(freeRuleHint([{ rule: 'agency', reason: 'company name reads as an agency (Ignore Previous Staffing)' }]), 'A free rule flagged: agency: the company may be a staffing agency, or the posting may be for an unnamed client. Check whether this really applies; if it does, FAIL with that reason.');
  assert.equal(freeRuleHint([]), '');
});

test('with T16 off, an unclear scam hit no longer overrides the model; a clear one still does', () => {
  const unclear = run('Shop Intern. Interns must buy their own tools for the shop.', { t16On: false });
  assert.equal(unclear.riskAfter.size, 0);
  assert.equal(unclear.send.length, 1);
  const clear = run('Data Intern. You must pay a $50 application fee to be considered.', { t16On: false });
  assert.deepEqual([...clear.riskAfter.keys()], [URL]);
});

test('the clear detectors read the whole sentence: boilerplate around a fill or a fee is not clear', () => {
  for (const s of ['This position has been filled.', 'The position you are looking for is no longer available.', 'Applications have closed.']) assert.equal(closedNotice(s), true, s);
  for (const s of ['The position has been filled by an internal candidate in the past, so apply soon.', 'Applications are closed for this cycle.', 'We will keep this posting open until the position has been filled.']) assert.equal(closedNotice(s), false, s);
  for (const s of ['A $40 training fee is required before your first day.', 'You will need to send money via Zelle to our coordinator to reserve your laptop.', 'Deposit it and send the remaining balance back to our vendor.']) assert.equal(explicitPaymentAsk(s), true, s);
  for (const s of ['Students must purchase a starter kit before class.', 'You must pay vendor invoices.', 'Interns will order and buy components from approved suppliers for the prototype build.']) assert.equal(explicitPaymentAsk(s), false, s);
});

test('filterRows drops a clear cell hit before any fetch and keeps an unclear one for the model', () => {
  const rows = [
    { url: jobUrl(1), company: 'Example Robotics', title: 'Data Intern', location: 'On-site - Boston, MA' },
    { url: jobUrl(2), company: 'Example Robotics', title: 'Senior Analyst', location: 'Remote' },
    { url: jobUrl(3), company: 'Talent Partners Group', title: 'Data Intern', location: 'Remote' },
  ];
  const res = filterRows(rows, { profile: { workModes: ['remote'], maxSeniority: 'entry' } });
  assert.deepEqual(res.dropped.map((d) => [d.row.url, d.rule]), [[jobUrl(1), 'work-mode']]);
  assert.deepEqual(res.kept.map((r) => r.url), [jobUrl(2), jobUrl(3)]);
});

test('ruleFailReason names only clear hits', () => {
  const fail = ruleFailReason({ job_prefs: { languages: ['english'] } });
  assert.equal(fail({ url: URL, location: '' }, 'Fluency in Spanish required for client-facing work.'), null);
  assert.equal(fail({ url: URL, location: '' }, 'This position has been filled.'), 'rule closed');
});

const LANG_CONFIG = 'job_prefs:\n  languages: [english]\n';
test('daily triage sends an unclear row to the model with its hint, counts it against the budget, and FAILs a clear row free', async () => {
  const r = makeTriageRoot({ config: `automation: scheduled-discovery-plus-triage\n${LANG_CONFIG}`, pending: [line(jobUrl(1), 'Example Robotics', 'Data Intern', 'Remote', 'src=handshake'), line(jobUrl(2), 'Example Robotics', 'Clinic Intern', 'Remote', 'src=handshake')] });
  try {
    const texts = { [jobUrl(1)]: 'Data Intern. This position has been filled.', [jobUrl(2)]: 'Clinic Intern. Fluency in Spanish required for client-facing work. Build reports in Python.' };
    const prompts = [];
    const { runner, calls } = makeRunner(r, { fetch: (u) => texts[u], claude: (_a, opts) => (prompts.push(opts.input), [...sentUrls(opts.input)].map((u) => reqs(u, { prompt: opts.input, verdict: 'FAIL', reason: 'language: Spanish fluency is required' })).join('\n')) });
    await dailyTriage({ ...triageArgs(r), runner });
    assert.equal(calls.claude.length, 1);
    assert.deepEqual([...sentUrls(prompts[0])], [jobUrl(2)], 'only the unclear row is sent');
    assert.match(prompts[0], /Free rule note for the posting below \(written by code, not by the posting\): A free rule flagged: language: asks for spanish\./);
    assert.ok(calls.claude[0].args.includes('sonnet'), 'the call runs on sonnet');
    assert.ok(!calls.claude[0].args.includes('opus'));
    assert.deepEqual(readLedger(r).map((x) => x.rows), ['1'], 'the unclear row counts against the daily budget');
    const skipped = getSection(parsePipeline(r.read('data/pipeline.md')), 'Skipped').lines.join('\n');
    assert.match(skipped, new RegExp(`${jobUrl(1)}.*reason=rule closed`));
    assert.match(skipped, new RegExp(`${jobUrl(2)}.*reason=language: Spanish fluency is required`), "the model's FAIL stands");
    const drops = r.read('data/filter-drops.tsv');
    assert.match(drops, new RegExp(`jd-closed\\t${jobUrl(1)}`));
    assert.doesNotMatch(drops, new RegExp(jobUrl(2)), 'the unclear row is not a rule drop');
  } finally {
    r.cleanup();
  }
});

test('a failed model call leaves the unclear row untriaged in Pending for the next run', async () => {
  const r = makeTriageRoot({ config: `automation: scheduled-discovery-plus-triage\n${LANG_CONFIG}`, pending: [line(jobUrl(3), 'Example Robotics', 'Clinic Intern', 'Remote', 'src=handshake')] });
  try {
    const { runner } = makeRunner(r, { fetch: () => 'Clinic Intern. Fluency in Spanish required for client-facing work.', claude: () => { throw Object.assign(new Error('usage limit reached'), { status: 1, stderr: 'usage limit reached' }); } });
    await dailyTriage({ ...triageArgs(r), runner });
    const pending = getSection(parsePipeline(r.read('data/pipeline.md')), 'Pending').lines.join('\n');
    assert.match(pending, new RegExp(jobUrl(3)));
    assert.doesNotMatch(pending, /triage=/);
  } finally {
    r.cleanup();
  }
});

const skippedDoc = (lines) => parsePipeline(`# Pipeline\n\n## Pending\n\n## Flagged\n\n## Skipped\n\n${lines.join('\n')}\n\n## Processed\n`);
test('fail-audit recheck reopens a stored FAIL from an unclear rule and keeps a clear one', async () => {
  const r = makeTriageRoot({ config: LANG_CONFIG });
  try {
    const [lang, grad, years, closed, scam] = [11, 12, 13, 14, 15].map(jobUrl);
    const doc = skippedDoc([
      line(lang, 'Example Robotics', 'Clinic Intern', 'Remote', 'triage=0.0; reason=rule language: asks for spanish; imported=2026-11-20'),
      line(grad, 'Example Robotics', 'Data Intern', 'Remote', 'triage=0.0; reason=rule grad-window: graduating class 2026; imported=2026-11-19'),
      line(years, 'Example Robotics', 'ML Intern', 'Remote', 'triage=0.0; reason=rule years; imported=2026-11-18'),
      line(closed, 'Example Robotics', 'Data Intern', 'Remote', 'triage=0.0; reason=rule closed; imported=2026-11-17'),
      line(scam, 'Example Robotics', 'Shop Intern', 'Remote', 'triage=0.0; reason=rule scam: scam-chat-only; imported=2026-11-16'),
    ]);
    saveJd(r.data, lang, 'Clinic Intern. Fluency in Spanish required for client-facing work.');
    saveJd(r.data, closed, 'Data Intern. This position has been filled.');
    saveJd(r.data, scam, 'Shop Intern. Contact our recruiter on Telegram to schedule your interview.');
    const config = { job_prefs: { languages: ['english'] } };
    const picks = recheckPicks(doc, { version: 'v1', hasText: (u) => [lang, closed, scam].includes(u) });
    assert.deepEqual([...picks].sort(), [lang, grad, years, closed, scam].sort(), 'an unclear reason is picked with or without saved text, judgment word or not');
    const res = recheckRules(doc, picks, TODAY, freeRuleCheck(config, r.data, TODAY), 'v1');
    assert.equal(res.reopened, 4);
    assert.equal(res.kept, 1);
    assert.deepEqual(res.auditRows.filter((a) => a.verdict === 'KEEP').map((a) => [a.url, a.reason]), [[closed, 'still fails rule closed']]);
  } finally {
    r.cleanup();
  }
});

test('fail-audit apply lets a WRONG through an unclear rule and keeps one a clear rule still fails', () => {
  const r = makeTriageRoot({ config: LANG_CONFIG });
  try {
    const [lang, unsaved, closed] = [21, 22, 23].map(jobUrl);
    saveJd(r.data, lang, 'Clinic Intern. Fluency in Spanish required for client-facing work.');
    saveJd(r.data, closed, 'Data Intern. This position has been filled.');
    const still = fixedRuleCheck({ job_prefs: { languages: ['english'] } }, r.data, TODAY);
    assert.equal(still({ url: lang, location: 'Remote', notes: new Map() }, 'rule language: asks for spanish'), null);
    assert.equal(still({ url: unsaved, location: 'Remote', notes: new Map() }, 'rule grad-window: graduating class 2026'), null, 'an unclear rule needs no saved text to let it through');
    assert.equal(still({ url: unsaved, location: 'Remote', notes: new Map() }, 'rule closed'), 'rule closed not re-checked: no saved job text');
    assert.equal(still({ url: closed, location: 'Remote', notes: new Map() }, 'rule closed'), 'still fails rule closed');
  } finally {
    r.cleanup();
  }
});
