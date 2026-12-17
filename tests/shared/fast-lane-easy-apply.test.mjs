// The Easy Apply filler part of lib/shared/fast-lane.mjs: the easy_apply settings keys, the LinkedIn job-page test, the
// Easy Apply eligibility reasons in their order, and selectFastLane with the filler on and off (the easy cap, easyLeft,
// the merged band-then-age order and the hand list), and the parts both hosts share: fastSegment over the shared ranker,
// the digest lane lines with their reason words and dedup fingerprint, and the posting-text check. Pure functions; the
// clock is pinned. Fake companies only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JD_MIN_WORDS, easyApplyEligibility, jdBody, fastLaneSettings, fastSegment, isLinkedinJob, jdBodyProblem, laneFingerprint, laneLines, reasonWords, selectFastLane } from '../../lib/shared/fast-lane.mjs';
import { rankJobs } from '../../lib/shared/job-rank.mjs';

const NOW = new Date('2026-12-16T18:00:00Z');
const ago = (h) => new Date(NOW.getTime() - h * 3600000).toISOString();
const LI = (id) => `https://www.linkedin.com/jobs/view/${id}/`;
const GH = (n) => `https://boards.greenhouse.io/co${n}/jobs/${n}`;
const card = (over = {}) => ({ url: LI(4100000001), company: 'Alpha Co', triage: 3.8, likelihood: 3.8, postedAt: ago(2), aggregator: true, easyApply: true, ...over });
const employer = (over = {}) => ({ url: GH(1), company: 'Beta Co', triage: 4.0, likelihood: 4.0, postedAt: ago(3), aggregator: false, ...over });

test('fastLaneSettings reads easy_apply on/off/true/false and clamps easy_apply_per_day to 0..12, default off and 5', () => {
  for (const [value, want] of [['on', true], [true, true], ['off', false], [false, false], [undefined, false]]) {
    assert.equal(fastLaneSettings(value === undefined ? {} : { easy_apply: value }).easyApply, want, String(value));
  }
  assert.equal(fastLaneSettings(undefined).easyApplyPerDay, 5);
  assert.equal(fastLaneSettings({ easy_apply_per_day: 13 }).easyApplyPerDay, 12);
  assert.equal(fastLaneSettings({ easy_apply_per_day: 3 }).easyApplyPerDay, 3);
  assert.equal(fastLaneSettings({ easy_apply_per_day: -1 }).easyApplyPerDay, 0);
});

test('isLinkedinJob is true only for an https linkedin.com /jobs/view/ page', () => {
  const cases = [
    [LI(4100000001), true],
    ['https://linkedin.com/jobs/view/4100000001', true],
    ['https://uk.linkedin.com/jobs/view/4100000001/', true],
    ['http://www.linkedin.com/jobs/view/4100000001/', false],
    ['https://www.linkedin.com/company/alpha/', false],
    ['https://www.linkedin.com.example.com/jobs/view/1/', false],
    [GH(1), false],
    ['not a url', false],
  ];
  for (const [url, want] of cases) assert.equal(isLinkedinJob(url), want, url);
});

test('easyApplyEligibility gives its reasons in order', () => {
  const opts = { now: NOW, settings: fastLaneSettings({ easy_apply: 'on' }) };
  const cases = [
    [card({ triage: null, anomaly: true }), 'not-pass'],
    [card({ anomaly: true, review: true }), 'anomaly'],
    [card({ review: true, fitUnknown: true }), 'review'],
    [card({ fitUnknown: true, reposted: true }), 'fit-unknown'],
    [card({ reposted: true, postedAt: null }), 'reposted'],
    [card({ postedAt: null, easyApply: false }), 'no-age'],
    [card({ postedAt: ago(30), easyApply: false }), 'not-24h'],
    [card({ easyApply: false, likelihood: 2.9 }), 'not-easy-apply'],
    [card({ url: GH(9), likelihood: 2.9 }), 'not-easy-apply'],
    [card({ likelihood: 2.9 }), 'below-floor'],
    [card({ triage: 2.9, likelihood: 3.0 }), 'below-floor'],
  ];
  for (const [row, reason] of cases) assert.deepEqual(easyApplyEligibility(row, opts), { ok: false, reason }, reason);
  const ok = easyApplyEligibility(card(), opts);
  assert.equal(ok.ok, true);
  assert.equal(Math.round(ok.ageHours), 2);
});

test('selectFastLane with the filler off is the M-001 output with each eligible card on the hand list instead of held', () => {
  const rows = [card(), employer(), card({ url: LI(4100000002), likelihood: 2.5 })];
  const off = selectFastLane(rows, { now: NOW, settings: fastLaneSettings(undefined) });
  assert.deepEqual(off.picks.map((p) => p.url), [GH(1)]);
  assert.deepEqual(off.held.map((h) => [h.row.url, h.reason]), [[LI(4100000002), 'not-at-employer']], 'a card on the hand list is not also held');
  assert.deepEqual(off.handList.map((h) => [h.row.url, h.reason]), [[LI(4100000001), 'filler off']]);
});

test('selectFastLane with the filler on: 5 of 7 cards, easyLeft 3, merged band-then-age order, hand list of the rest', () => {
  const settings = fastLaneSettings({ easy_apply: 'on' });
  const cards = [1, 2, 3, 4, 5, 6, 7].map((i) => card({ url: LI(4200000000 + i), company: `Co ${i}`, postedAt: ago(i) }));
  const on = selectFastLane(cards, { now: NOW, settings });
  assert.equal(on.picks.length, 5);
  assert.ok(on.picks.every((p) => p.via === 'easy-apply'));
  assert.deepEqual(on.handList.map((h) => [h.row.url, h.reason]), [[LI(4200000006), 'easy apply cap reached'], [LI(4200000007), 'easy apply cap reached']]);
  const left = selectFastLane(cards, { now: NOW, settings, easyLeft: 3 });
  assert.equal(left.picks.length, 3);
  assert.equal(left.handList.length, 4);

  const mixed = [card({ url: LI(4300000001), likelihood: 4.1, postedAt: ago(5) }), employer({ likelihood: 4.2, postedAt: ago(1) }), employer({ url: GH(2), likelihood: 3.6, postedAt: ago(1) }), card({ url: LI(4300000002), likelihood: 3.7, postedAt: ago(2) })];
  const order = selectFastLane(mixed, { now: NOW, settings });
  assert.deepEqual(order.picks.map((p) => [p.url, p.via ?? null]), [[GH(1), null], [LI(4300000001), 'easy-apply'], [GH(2), null], [LI(4300000002), 'easy-apply']]);
  const capped = selectFastLane(mixed, { now: NOW, settings, cap: 2 });
  assert.deepEqual(capped.handList.map((h) => [h.row.url, h.reason]), [[LI(4300000002), 'cap reached']]);
  const failing = selectFastLane([card({ review: true }), card({ url: LI(4300000003), likelihood: 2.9 })], { now: NOW, settings });
  assert.deepEqual(failing.handList, [], 'a row failing Easy Apply eligibility is never on the hand list');
});

test('fastSegment ranks the 24-hour rows with the shared ranker, lists the cards by hand with the filler off, and fills the rest of the cap from every row', () => {
  const day = [employer({ url: GH(1), company: 'Beta Co', key: 'beta' }), employer({ url: GH(2), company: 'Delta Co', key: 'delta', likelihood: 2.5, triage: 2.5 })];
  const old = { ...employer({ url: GH(3), company: 'Eta Co', key: 'eta' }), postedAt: ago(40) };
  const cards = [card({ key: 'alpha' })];
  const all = [...day, old];
  const signals = new Map([...all, ...cards].map((r) => [r.url, { postedAt: r.postedAt, aggregator: r.aggregator, easyApply: r.easyApply, linkedinJob: isLinkedinJob(r.url) }]));
  const asRanked = (r) => ({ ...r, score: r.likelihood, tiebreak: 0, nudge: 0, whyExtra: [] });
  const opts = { rows: day.map(asRanked), cards: cards.map(asRanked), all: all.map(asRanked), signals, rankJobs, rankOpts: { perCompany: 2 }, settings: fastLaneSettings(), cap: 10, now: NOW };
  const seg = fastSegment(opts);
  assert.deepEqual(seg.picks.map((p) => p.url), [GH(1)]);
  assert.deepEqual(seg.report.map((h) => [h.url, h.reason]), [[GH(2), 'below-floor']]);
  assert.deepEqual(seg.handList.map((h) => [h.url, h.reason]), [[LI(4100000001), 'filler off']]);
  assert.deepEqual(seg.normal.picks.map((p) => p.url).sort(), [GH(2), GH(3)]);
  const none = fastSegment({ ...opts, rows: [], cards: [] });
  assert.deepEqual(none, { picks: [], report: [], handList: [], normal: null });
});

test('laneLines words every reason the same in both hosts, and laneFingerprint changes only when a row moves or comes in', () => {
  const pick = { company: 'Beta Co', title: 'Data Intern', url: GH(1), likelihood: 4.0, ageHours: 0.5 };
  const hand = { company: 'Alpha Co', title: 'Data Intern', url: LI(4100000001), ageHours: 3, reason: 'filler off' };
  const held = ['easy apply cap reached', 'filler off', 'review', 'closed', 'below-floor'].map((reason, i) => ({ company: `Held ${i} Co`, title: 'Data Intern', url: GH(10 + i), likelihood: 2.5, reason }));
  const { lines, keys } = laneLines({ picks: [pick], handList: [hand], held, minScore: 3 });
  assert.deepEqual(lines, [
    `Beta Co | Data Intern | posted 30m ago | likelihood 4.0 | ${GH(1)}`,
    `apply by hand on LinkedIn (not confirmed at the employer): Alpha Co | Data Intern | posted 3h ago | ${LI(4100000001)}`,
    'held: Held 0 Co | Data Intern: Easy Apply cap reached for today',
    'held: Held 1 Co | Data Intern: Easy Apply filler off',
    'held: Held 2 Co | Data Intern: held for your review (flag=review)',
    'held: Held 3 Co | Data Intern: the posting closes date has passed',
    'held: Held 4 Co | Data Intern: below the 3.0 floor (2.5)',
  ]);
  assert.equal(reasonWords('something new', 3, 1), 'something new');
  assert.deepEqual(laneLines({}).lines, ['none qualified: no LinkedIn posting of the last 24 hours passed the fast lane']);
  assert.equal(laneFingerprint(keys), laneFingerprint(laneLines({ picks: [{ ...pick, ageHours: 2 }], handList: [hand], held, minScore: 3 }).keys), 'an older age alone is not new');
  const easyPick = laneLines({ picks: [pick, { ...hand, via: 'easy-apply', likelihood: 3.8 }], held, minScore: 3 }).keys;
  assert.notEqual(laneFingerprint(keys), laneFingerprint(easyPick), 'a card moving from the hand list to an Easy Apply pick is new');
});

test('jdBodyProblem refuses an empty, placeholder or short posting text and passes a job description', () => {
  assert.equal(jdBodyProblem(''), 'the posting text is empty');
  assert.equal(jdBodyProblem(undefined), 'the posting text is empty');
  assert.equal(jdBodyProblem('Sign in to see more. Loading...'), 'the posting text is only page chrome (a sign-in or loading placeholder)');
  assert.equal(jdBodyProblem('Join now · Sign in … Show more'), 'the posting text is only page chrome (a sign-in or loading placeholder)');
  assert.equal(jdBodyProblem('Data Intern\nGamma Co\nRemote\nEasy Apply\nSave'), `the posting text has 5 word(s) of job description, under ${JD_MIN_WORDS}`);
  const posting = 'Gamma Co hires a Data Intern. You will build Python and SQL data tools with our analytics team. Remote in the United States.';
  assert.match(jdBodyProblem(posting), /^the posting text has no "About the job" heading/, 'text with no job-description heading is not a job description');
  assert.equal(jdBodyProblem(`About the job\n${posting}`), null);
});

// What document.body.innerText reads on a LinkedIn job page: the nav bar, the top card, the job description section and
// the footer. Fake company and people.
const NAV = ['Skip to main content', 'Home', 'My Network', 'Jobs', 'Messaging', 'Notifications', 'Me', 'For Business', 'Try Premium for $0'];
const TOP_CARD = ['Software Engineer Intern', 'Example Robotics · Austin, TX · 3 hours ago · Over 100 applicants', 'Remote · Internship', 'Easy Apply', 'Save'];
const HIRING_TEAM = ['Meet the hiring team', 'Jordan Example', 'Technical Recruiter at Example Robotics', 'Message'];
const FOOTER = ['About', 'Accessibility', 'Talent Solutions', 'Community Guidelines', 'Careers', 'Marketing Solutions', 'Privacy & Terms', 'Ad Choices', 'Advertising', 'Sales Solutions', 'Mobile', 'Small Business', 'Safety Center', 'LinkedIn Corporation © 2026'];
const COMPANY = ['About the company', 'Example Robotics', 'Robotics Engineering · 201-500 employees · 120 on LinkedIn', 'Example Robotics builds warehouse robots for regional grocers and ships software updates to them every week.'];
const BODY = [
  'Example Robotics is hiring a Software Engineer Intern for summer 2027 to join the fleet software team in Austin.',
  'You will write Python and Go services that plan robot routes, add tests to our simulation suite, and review code with two mentors.',
  'Requirements: pursuing a BS in Computer Science or a related field, coursework in data structures and algorithms, and experience with Git.',
  'Nice to have: ROS, Docker, or SQL. Pay is $30 to $36 an hour, and interns get housing support for the twelve weeks.',
];
const page = (...parts) => parts.flat().join('\n');

test('jdBodyProblem refuses a LinkedIn page whose job description never loaded, however much top card, nav and footer it shows', () => {
  const half = [...TOP_CARD, 'About the job', 'Loading...'];
  assert.equal(jdBodyProblem(page(half)), 'the "About the job" section is only page chrome (a loading placeholder)');
  assert.equal(jdBodyProblem(page(NAV, half, FOOTER)), 'the "About the job" section is only page chrome (a loading placeholder)');
  assert.equal(jdBodyProblem(page(NAV, TOP_CARD, HIRING_TEAM, 'About the job', 'Loading...', COMPANY, FOOTER)), 'the "About the job" section is only page chrome (a loading placeholder)');
  assert.equal(jdBodyProblem(page(NAV, TOP_CARD, 'About the job', 'Loading...', HIRING_TEAM, COMPANY, FOOTER)), 'the "About the job" section is only page chrome (a loading placeholder)');
  assert.equal(jdBodyProblem(page(NAV, TOP_CARD, 'About the job', FOOTER)), 'the "About the job" section is only page chrome (a loading placeholder)');
  assert.match(jdBodyProblem(page(NAV, TOP_CARD, HIRING_TEAM, COMPANY, FOOTER)), /^the posting text has no "About the job" heading/);
  assert.equal(jdBodyProblem(page(NAV, TOP_CARD, 'About the job', 'Build robot software.', 'Show more', HIRING_TEAM, FOOTER)), `the "About the job" section has 3 word(s), under ${JD_MIN_WORDS}`);
});

test('jdBodyProblem passes a LinkedIn page whose job description loaded, with or without the hiring team and footer around it', () => {
  assert.equal(jdBodyProblem(page(NAV, TOP_CARD, 'About the job', BODY, FOOTER)), null);
  assert.equal(jdBodyProblem(page(NAV, TOP_CARD, HIRING_TEAM, 'About the job', BODY, 'Show more', COMPANY, FOOTER)), null);
  assert.equal(jdBody(page(NAV, TOP_CARD, 'About the job', BODY, HIRING_TEAM, FOOTER)), BODY.join('\n'), 'the job description is the text between the heading and the next section');
  assert.equal(jdBody(page(TOP_CARD)), null);
});

test('jdBodyProblem never tells the session to add an "About the job" line, and a page capture with one put above it is still refused', () => {
  const noHeading = jdBodyProblem(page(NAV, TOP_CARD, HIRING_TEAM, FOOTER));
  assert.match(noHeading, /^the posting text has no "About the job" heading/);
  assert.doesNotMatch(noHeading, /goes under|first line|paste/i, 'the refusal gives no heading recipe');
  const added = 'the "About the job" section holds LinkedIn\'s top card or nav bar (a posted age, an applicant count or a menu line), so it is a page capture, not the job description';
  assert.equal(jdBodyProblem(page('About the job', NAV, TOP_CARD, HIRING_TEAM, FOOTER)), added);
  assert.equal(jdBodyProblem(page('About the job', TOP_CARD, HIRING_TEAM, FOOTER)), added);
  assert.equal(jdBodyProblem(page('About the job', NAV, TOP_CARD, HIRING_TEAM, FOOTER), { pasted: true }), added, 'pasted does not open a capture with a heading');
  assert.match(jdBodyProblem(page(NAV, TOP_CARD, HIRING_TEAM, FOOTER), { pasted: true }), /^the pasted text holds LinkedIn's top card or nav bar/, 'pasted does not open a capture without one');
});

test('jdBodyProblem with pasted passes job text the person pasted without a heading, and still applies the word and placeholder checks', () => {
  assert.equal(jdBodyProblem(page(BODY), { pasted: true }), null);
  assert.equal(jdBodyProblem(page('About the job', BODY), { pasted: true }), null);
  assert.match(jdBodyProblem(page(BODY)), /^the posting text has no "About the job" heading/, 'without pasted the heading is still required');
  assert.equal(jdBodyProblem('Loading...', { pasted: true }), 'the posting text is only page chrome (a sign-in or loading placeholder)');
  assert.equal(jdBodyProblem('Build robot software in Python.', { pasted: true }), `the posting text has 5 word(s) of job description, under ${JD_MIN_WORDS}`);
  assert.equal(jdBodyProblem(page('About the job', 'Loading...', 'Show more', BODY), { pasted: true }), 'the "About the job" section is only page chrome (a loading placeholder)', 'pasted text with a heading counts only the section under it');
});

const FEATURED_BENEFITS = ['Featured benefits', 'Medical insurance', 'Vision insurance', 'Dental insurance', '401(k)', 'Paid maternity leave', 'Paid paternity leave', 'Commuter benefits', 'Student loan assistance'];
const PREMIUM_INSIGHTS = ['Exclusive Job Seeker Insights', 'See how you compare to over 100 other applicants.', 'Try Premium for $0', 'Applicants for this job', "45% have a Bachelor's degree"];
const MATCH = ['Show match details', 'Am I a good fit for this job?', 'How your profile and resume fit this job', 'Get AI-powered advice on this job and more exclusive features with Premium.', '4 of 10 skills match your profile - you may be a good fit', 'Skills: Python, SQL, Git, +7 more'];

test('jdBodyProblem refuses a description still loading under a LinkedIn side panel: benefits, Premium insights and match blocks never count as body words', () => {
  const benefits = jdBodyProblem(page(NAV, TOP_CARD, 'About the job', 'Loading…', FEATURED_BENEFITS, 'Set alert for similar jobs', COMPANY, FOOTER));
  assert.equal(benefits, `the "About the job" section has 0 word(s) before LinkedIn's "Featured benefits" panel, under ${JD_MIN_WORDS}, so the job description has not loaded under the heading`);
  assert.match(jdBodyProblem(page(NAV, TOP_CARD, 'About the job', '', PREMIUM_INSIGHTS, COMPANY, FOOTER)), /^the "About the job" section has 0 word\(s\) before LinkedIn's "Exclusive Job Seeker Insights" panel/);
  for (const panel of MATCH) {
    assert.match(jdBodyProblem(page(TOP_CARD, 'About the job', 'Loading...', panel, FEATURED_BENEFITS.slice(1), BODY.slice(0, 1))), new RegExp(`before LinkedIn's "${panel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}" panel`), panel);
  }
  assert.equal(jdBodyProblem(page(NAV, TOP_CARD, 'About the job', BODY, FEATURED_BENEFITS, FOOTER)), null, 'a panel after a loaded description ends it');
});

test('jdBodyProblem reads a description whose first line is "About the company" as the description; the company card still ends the section', () => {
  const own = ['About the company', 'Example Robotics builds warehouse robots.', ...BODY];
  assert.equal(jdBodyProblem(page(NAV, TOP_CARD, 'About the job', own, 'Show more', FOOTER)), null);
  assert.equal(jdBody(page(TOP_CARD, 'About the job', own, HIRING_TEAM)), own.join('\n'));
  assert.equal(jdBodyProblem(page(TOP_CARD.slice(0, 1), 'About the job', 'About the company', 'Example Robotics builds robots.', HIRING_TEAM)), `the "About the job" section has 7 word(s), under ${JD_MIN_WORDS}`, 'a short one says how short, not "a loading placeholder"');
  assert.equal(jdBody(page('About the job', BODY, COMPANY)), BODY.join('\n'), 'the company card (an employee range) ends the section');
  assert.equal(jdBody(page('About the job', BODY, 'About the company', 'Example Robotics', '1,234 followers', 'Follow')), BODY.join('\n'), 'the company card (followers) ends the section');
});
