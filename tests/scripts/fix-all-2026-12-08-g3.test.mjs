// Fix-all 2026-12-08, group G3 (pack side): triage and ranking. ISS-26 the aggregator penalty without a date, ISS-34
// the per-day estimate at the triage budget default, ISS-36 and DIF-045 the lever gates, WALK-07 DIF-039 DIF-040 the
// job-text rules, DIF-036 the prefilter, DIF-041 the Sonnet floor, DIF-043 the job-text trim and DIF-047 the ranker.
// Synthetic postings, rows and people only; no browser, network or agent CLI runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runHeadless, claudeFloor } from '../../lib/headless.mjs';
import { jdRule, studentFromConfig } from '../../lib/jd-rules.mjs';
import { CHARS_PER_WORD, MIN_BODY_WORDS, trimJobText } from '../../lib/jd-trim.mjs';
import { leverOpts, resolve as resolveLever } from '../../lib/levers.mjs';
import { riskRules } from '../../lib/posting-risk.mjs';
import { resolvePaths } from '../../lib/paths.mjs';
import { parsePipeline } from '../../lib/pipeline-md.mjs';
import { freshnessPart, isAggregator } from '../../lib/shared/likelihood.mjs';
import { DEFAULT_DAILY } from '../../lib/triage-budget.mjs';
import { perDayEstimate } from '../../lib/usage-cost.mjs';
import { prefilter, titleLevel } from '../../scripts/prefilter.mjs';
import { rankQueue } from '../../scripts/rank-queue.mjs';
import { TODAY, jobUrl, line, makeRoot, pipelineText } from '../helpers/script-harness.mjs';

const ENV = { CAREER_OPS_SCHEDULED: '', CAREER_OPS_HEADLESS: '' };

test('ISS-26 an undated LinkedIn row gets the aggregator penalty and scores below the same undated row nowhere else', () => {
  const agg = freshnessPart({ aggregator: isAggregator('https://www.linkedin.com/jobs/view/4100000001/') });
  assert.equal(agg.known, true, 'an aggregator page alone makes the part known');
  assert.equal(agg.value, 2, 'undated: 3, less 1 for the aggregator');
  assert.deepEqual(freshnessPart({ aggregator: false }), { value: 3, known: true }, 'an undated employer row scores the fixed unknown-age value 3 (PD-003)');
  assert.equal(freshnessPart({ ageDays: 2, aggregator: true }).value, freshnessPart({ ageDays: 2 }).value - 1, 'a dated row keeps the same penalty');
});

test('ISS-34 the per-day estimate with no triage budget set assumes the triage-budget default of 100 rows', () => {
  assert.equal(DEFAULT_DAILY, 100);
  const unset = perDayEstimate({ agent: 'claude' });
  assert.equal(unset.parts.triage, perDayEstimate({ agent: 'claude' }, { rows: 100 }).parts.triage);
  assert.ok(unset.parts.triage > perDayEstimate({ agent: 'claude' }, { rows: 20 }).parts.triage, 'more than the old 20-row assumption');
  assert.equal(perDayEstimate({ agent: 'claude', triage_budget: { daily: 40 } }).parts.triage, perDayEstimate({ agent: 'claude' }, { rows: 40 }).parts.triage, 'a set budget still wins');
});

test('ISS-36 a lever switched off in levers.yml reads off for a caller that passes only the student root, and the plumbing default stays on without it', () => {
  const r = makeRoot();
  try {
    r.write('config/levers.yml', 'T13: off\n');
    assert.equal(resolveLever('T13', { verdicts: null, root: r.root }).on, false);
    assert.equal(resolveLever('T15', { verdicts: null, root: r.root }).on, true, 'a lever the file does not name keeps its default');
    assert.equal(resolveLever('T13', { verdicts: null, root: r.root, overrides: {} }).on, true, 'explicit overrides still win');
  } finally {
    r.cleanup();
  }
});

// The shared fixture both repos judge: a stacked pass with the lever in, per-lever pins recorded, and a run status.
const stackedPass = (runStatus) => ({ ...(runStatus ? { run_status: runStatus } : {}), levers: { T3: { verdict: 'pass', bars_sha256: 'a'.repeat(64), sample_hash: 'b'.repeat(64) } }, stacked: { status: 'stacked pass', final: ['T3'] } });

test('DIF-045 a gated lever turns on only after a complete A/B with its per-lever pins; a stopped run or missing pins keep it off', () => {
  assert.equal(resolveLever('T3', { verdicts: stackedPass('complete'), overrides: {} }).on, true);
  assert.equal(resolveLever('T3', { verdicts: stackedPass('stopped after round 2'), overrides: {} }).on, false, 'an incomplete run keeps the saving off');
  const noPins = stackedPass('complete');
  delete noPins.levers.T3.sample_hash;
  assert.equal(resolveLever('T3', { verdicts: noPins, overrides: {} }).on, false, 'a lever with no per-lever pins stays off');
  assert.equal(resolveLever('T3', { verdicts: stackedPass('complete'), overrides: { T3: 'off' } }).on, false, 'config may turn it off');
});

test('WALK-07 a config must_have keyword absent from the job text fails the row with the must-have rule', () => {
  const student = studentFromConfig({ must_have: ['python'] });
  assert.deepEqual(student.mustHave, ['python']);
  assert.equal(jdRule({ text: 'We build in Go and Rust.', location: '' }, student), 'must-have keyword');
  assert.equal(jdRule({ text: 'Python coursework required.', location: '' }, student), null);
  assert.equal(jdRule({ text: 'We build in Go.', location: '' }, studentFromConfig({})), null, 'no must_have turns the rule off');
});

test("DIF-039 never and must-have keywords match whole words only: 'java' does not match 'javascript'", () => {
  const student = studentFromConfig({ dealbreakers: ['java'], must_have: ['c++'] });
  assert.equal(jdRule({ text: 'JavaScript and C++ on the web team.', location: '' }, student), null);
  assert.equal(jdRule({ text: 'Java services and C++ tooling.', location: '' }, student), 'never keyword');
  assert.equal(jdRule({ text: 'JavaScript only.', location: '' }, student), 'must-have keyword', 'a phrase with + is matched as plain text');
});

test("DIF-040 'no remote' at a clause end reads as on-site for a remote-only student", () => {
  assert.equal(jdRule({ text: 'On-site 5 days; no remote.', location: 'Austin, TX' }, { locations: ['Remote'] }), 'work mode');
  assert.equal(jdRule({ text: 'Location: Austin. No remote', location: 'Austin, TX' }, { locations: ['Remote'] }), 'work mode');
  assert.equal(jdRule({ text: 'No remote-first culture talk here; fully remote role.', location: 'Remote' }, { locations: ['Remote'] }), null, "'no remote' mid-clause is not on-site");
});

// QRF-6 (2026-12-15, owner decision): level II without new-grad wording is an unclear title level now. The prefilter
// writes no FAIL line for it; titleLevel still reads it, and triage sends it to the model with that hint.
test('DIF-036 a pending row already in Processed under another URL fails as a duplicate, and level II without new-grad wording goes to triage', () => {
  const gh = 'https://boards.greenhouse.io/examplerobotics/jobs/8100001';
  const embed = 'https://example.com/careers?gh_jid=8100001';
  const text = pipelineText({
    pending: [
      line(embed, 'Example Robotics', 'Software Engineer Intern'),
      line(jobUrl(2), 'Globex', 'Software Engineer II'),
      line(jobUrl(3), 'Globex', 'Software Engineer II, New Grad'),
      line(jobUrl(4), 'Globex', 'Software Engineer I/II'),
    ],
    processed: [line(gh, 'Example Robotics', 'Software Engineer Intern').replace('- [ ] ', '- [x] ')],
  });
  const lines = prefilter({ pipelineText: text, preset: {}, config: {}, cycle: null });
  assert.ok(lines.some((l) => l.includes(embed) && /already applied \(Processed\)/.test(l)), lines.join('\n'));
  assert.ok(!lines.some((l) => l.includes(jobUrl(2))), lines.join('\n'));
  assert.deepEqual(titleLevel('Software Engineer II'), { reason: 'level II without new-grad wording', clear: false });
  assert.equal(titleLevel('Software Engineer II, New Grad'), null);
  assert.equal(titleLevel('Software Engineer I/II'), null);
  assert.ok(!lines.some((l) => l.includes(jobUrl(3))), 'new-grad wording keeps level II');
  assert.ok(!lines.some((l) => l.includes(jobUrl(4))), 'a I/II ladder stays open');
});

test('DIF-036 an Intern II or Co-op II title is a second work term and passes the level II rule', () => {
  const text = pipelineText({ pending: [line(jobUrl(5), 'Globex', 'Software Engineering Intern II'), line(jobUrl(6), 'Globex', 'Mechanical Co-op II')] });
  assert.deepEqual(prefilter({ pipelineText: text, preset: {}, config: {}, cycle: null }), []);
});

test("DIF-039 the prefilter matches dealbreakers as whole words too: 'java' leaves a JavaScript title alone, a regex dealbreaker still fires", () => {
  const text = pipelineText({ pending: [line(jobUrl(7), 'Globex', 'JavaScript Developer Intern'), line(jobUrl(8), 'Initech', 'Java Developer Intern'), line(jobUrl(9), 'Hooli', 'Sales Intern, Commission Only')] });
  const lines = prefilter({ pipelineText: text, preset: {}, config: { dealbreakers: ['java', 'commission[- ]only'] }, cycle: null });
  assert.ok(!lines.some((l) => l.includes(jobUrl(7))), lines.join('\n'));
  assert.ok(lines.some((l) => l.includes(jobUrl(8)) && /dealbreaker/.test(l)), lines.join('\n'));
  assert.ok(lines.some((l) => l.includes(jobUrl(9)) && /dealbreaker/.test(l)), lines.join('\n'));
  assert.equal(jdRule({ text: 'We build night shift schedules software.', location: '' }, { never: ['night shift|nights only'] }), 'never keyword');
});

test('ISS-36 leverOpts with no student root reads the default student root, the same file resolve() reads', () => {
  // The default root is the folder above the pack, outside this repo, so the test compares the two reads instead of
  // writing a levers.yml there.
  const r = makeRoot();
  try {
    r.write('config/levers.yml', 'T13: off\n');
    assert.deepEqual(leverOpts(undefined, r.root).overrides, { T13: 'off' });
    assert.deepEqual(leverOpts().overrides, leverOpts(undefined, resolvePaths().root).overrides);
    assert.equal(resolveLever('T13', { ...leverOpts(undefined, r.root), verdicts: null }).on, false);
  } finally {
    r.cleanup();
  }
});

test('DIF-032 gift cards, wire transfers and cashier checks fail a posting as a scam ask, never as the work itself or a perk', () => {
  const scam = [
    'Payment is accepted only in gift cards.',
    'Training costs $300; payment accepted only by wire transfer or Bitcoin.',
    'A wire transfer of $150 is required for the training kit.',
    'Gift cards are the only accepted form of payment for the starter kit.',
    'Get the gift cards from Walmart and email the card numbers.',
    'Reply with the gift card codes to confirm your position.',
    'Before your first day you must pay a $95 registration fee by wire transfer.',
    'Buy three gift cards and send us the codes to reserve your laptop.',
    'Send a wire transfer of $200 to our office.'
];
  const work = [
    'Build services that process ACH and wire transfer requests for our bank clients.',
    'Join the Gift Cards team and build APIs for our checkout.',
    'Your role: build tools that let customers pay with gift cards.',
    'You will process vendor payments by ACH, check and wire transfer.',
    'You will provide support for wire transfer disputes.',
    'You will work on the Gift Cards team, helping merchants send gift cards to their customers.',
    'Perks: a monthly DoorDash gift card you can use to buy lunch.'
];
  for (const text of scam) assert.ok(riskRules({ text, company: 'Globex' }).includes('scam-payment'), text);
  for (const text of work) assert.deepEqual(riskRules({ text, company: 'Globex' }), [], text);
});
test('DIF-041 a Claude call configured with haiku runs on sonnet; codex effort is untouched', async () => {
  assert.equal(claudeFloor('haiku'), 'sonnet');
  assert.equal(claudeFloor('claude-haiku-4-5'), 'sonnet');
  assert.equal(claudeFloor('sonnet'), 'sonnet');
  const r = makeRoot();
  const saved = { ...process.env };
  Object.assign(process.env, ENV);
  try {
    const seen = [];
    const runner = (_cmd, args) => {
      seen.push(args);
      return JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok', usage: { input_tokens: 1, output_tokens: 1 }, modelUsage: {} });
    };
    await runHeadless({ agent: 'claude', model: 'haiku', prompt: 'Fake prompt.', step: 'triage', feature: 'M1', dataDir: r.data, date: '2026-12-08', runner, agentPath: '/fake/bin/claude', platform: 'darwin' });
    const args = seen[0];
    assert.equal(args[args.indexOf('--model') + 1], 'sonnet');
    const ledger = readFileSync(join(r.data, 'usage-ledger.tsv'), 'utf8');
    assert.ok(!/haiku/.test(ledger), 'the ledger never records a haiku call');
  } finally {
    process.env = saved;
    r.cleanup();
  }
});

test('DIF-043 the job-text trim keeps the requirement and location bodies, drops headings and perks, and scales its fallback', () => {
  const text = '## About us\nWe make robots for farms.\n## Requirements\nPython or Java coursework, data structures, and one software project or internship.\n## Location\nAustin, TX on-site.\n## Perks\nSnacks and a gym.';
  const out = trimJobText(text);
  assert.equal(out, 'Python or Java coursework, data structures, and one software project or internship. Austin, TX on-site.');
  assert.ok(!/Perks|Snacks|robots/.test(out));
  assert.equal(MIN_BODY_WORDS, 15);
  assert.equal(trimJobText('Requirements:\nPython.', { words: 300 }), 'Requirements:\nPython.', 'a body under 15 words falls back');
  assert.equal(trimJobText('z'.repeat(9000), { words: 50 }).length, 50 * CHARS_PER_WORD, 'the fallback grows with the word budget');
});

test('DIF-047 a deadline= note is the closing date, ANOMALY anywhere in the notes holds the row, and a declined contact gives no referral', () => {
  const rows = [
    line(jobUrl(1), 'Acme', 'Software Engineer Intern', 'Remote', `triage=4.5; deadline=${TODAY.slice(0, 8)}${String(Number(TODAY.slice(8)) + 2).padStart(2, '0')}`),
    line(jobUrl(2), 'Globex', 'Software Engineer Intern', 'Remote', 'triage=4.9; guard=ANOMALY: asks the reviewer to rank it first'),
    line(jobUrl(3), 'Initech', 'Software Engineer Intern', 'Remote', 'triage=4.0'),
  ];
  const config = { daily_target: 10, score_floor: 3.0, rank: { weights: { triage: 1, referral: 5 }, contacts_format: 'status-notes' } };
  const res = rankQueue({ doc: parsePipeline(pipelineText({ pending: rows })), config, today: TODAY, contactsText: '# company\tnotes\nInitech\tstatus:referred; declined\n' });
  const urls = res.picks.map((p) => p.url);
  assert.ok(!urls.includes(jobUrl(2)), 'the ANOMALY row is never picked');
  const acme = res.picks.find((p) => p.url === jobUrl(1));
  assert.equal(acme.closesIn, 2, 'deadline= is read as the closing date');
  const initech = res.picks.find((p) => p.url === jobUrl(3));
  assert.ok(initech && !/referral ready/.test(initech.why ?? ''), 'a declined contact is not a referral');
});
