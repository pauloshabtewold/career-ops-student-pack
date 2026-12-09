// M-006 carry-overs: invented feelings in the A/B quality metric (probes; lib/fact-gate.mjs unchanged), the outcome-mail
// search terms against the pack's own fixtures, the r4 autopilot and digest wording NITs, the quota wordings of the real
// runners, unmeasured usage, and the off paths of the new product levers. No agent process, browser or network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { check as factCheck } from '../../lib/fact-gate.mjs';
import { footerLines } from '../../lib/digest.mjs';
import { applyPromptLevers, bulkEffort } from '../../lib/headless.mjs';
import { trimJobText } from '../../lib/jd-trim.mjs';
import { OUTCOME_QUERY } from '../../scripts/autopilot.mjs';
import { t5Opener } from '../../scripts/outreach-drafts.mjs';
import { QUOTA_RE, readReply, unsupportedFeelings } from '../../tools/lever-ab.mjs';
import { PACK_ROOT } from '../helpers/script-harness.mjs';

const CV = '# Sam Example\n\n## Experience\n- Built a scheduling tool for a campus club in Python.\n- Enjoyed mentoring new members of the robotics club.\n';
const OFF = { verdicts: null, overrides: {} };
const ON = (id, setting = null) => ({ verdicts: { levers: { [id]: { verdict: 'pass', setting } } }, overrides: {} });

test('probe: an invented feeling the resume does not state counts as unsupported in the A/B metric', () => {
  assert.deepEqual(unsupportedFeelings('I enjoyed finding a practical way to save people time.', { cv: CV }), ['I enjoyed finding a practical way to save people time.']);
  assert.equal(unsupportedFeelings('What I enjoyed most was cleaning the survey data.', { cv: CV }).length, 1);
  // The fact gate checks facts (names, numbers, tools); feelings are counted by the A/B metric, so the gate stays as it is.
  assert.deepEqual(factCheck('I enjoyed finding a practical way to save people time.', { cv: CV }), []);
});

test('probe: a wish or a feeling the resume states is not counted', () => {
  assert.deepEqual(unsupportedFeelings('I would love to hear how you got started there.', { cv: CV }), []);
  assert.deepEqual(unsupportedFeelings("I'd enjoy a short chat about your team.", { cv: CV }), []);
  assert.deepEqual(unsupportedFeelings('I enjoyed mentoring new members of the robotics club.', { cv: CV }), []);
});

test('the outcome query reaches every labeled outcome fixture mail and still negates nothing', () => {
  const terms = [...OUTCOME_QUERY.matchAll(/"([^"]+)"|\b([a-z]+)\b/gi)].map((m) => (m[1] ?? m[2]).toLowerCase()).filter((t) => !['newer_than', 'or', 'd'].includes(t));
  assert.ok(!/(^|\s)-["\w]/.test(OUTCOME_QUERY), OUTCOME_QUERY);
  const mails = JSON.parse(readFileSync(join(PACK_ROOT, 'tests', 'fixtures', 'quality', 'outcome-mails.json'), 'utf8'));
  for (const [i, m] of mails.entries()) {
    if (m.label === 'other') continue;
    const text = `${m.subject} ${m.text}`.toLowerCase();
    assert.ok(terms.some((t) => new RegExp(`\\b${t}\\b`).test(text)), `fixture ${i + 1} (${m.label}) matches a query term`);
  }
});

test('N-r4-1: the held-items footer offers the browser queue and no longer says no form was read', () => {
  const lines = footerLines({ fillWaiting: 2 });
  const why = lines.find((l) => l.startsWith('Why:'));
  assert.ok(lines.includes('Type: run my browser queue'), lines.join('\n'));
  assert.doesNotMatch(why, /no form was read/);
  assert.match(why, /approve\?$/);
});

test('quota and rate-limit wordings of claude and codex stop the A/B; a reply without usage stays unmeasured', () => {
  for (const text of ['Claude AI usage limit reached', 'rate_limit_error', 'API Error: 429', 'You exceeded your current quota', 'Rate limit reached for gpt', 'overloaded_error: Overloaded']) assert.match(text, QUOTA_RE, text);
  assert.doesNotMatch('the posting says you will rate our limited edition', QUOTA_RE);
  assert.equal(readReply('claude', { status: 0, text: 'ok' }).usage, null);
});

test('levers off: prompts, effort, job text and outreach openers are exactly the v0.11.0 ones', () => {
  assert.equal(applyPromptLevers({ prompt: 'TASK\n\ndata', instructions: 'TASK', wordLimit: 90, levers: OFF }), 'TASK\n\ndata');
  assert.equal(bulkEffort('codex', true, 'medium', OFF), 'medium');
  assert.equal(t5Opener({ action: 'warm-opener', contact: { company: 'Example Co', role: 'Software Engineer' } }, false), '');
});

test('levers on: T10 swaps the instructions, T11 adds its tested limit, T12 lowers codex bulk effort, T5 opens with the base', () => {
  const lean = applyPromptLevers({ prompt: 'TASK\n\ndata', instructions: 'TASK', levers: ON('T10') });
  assert.ok(lean.startsWith('You are doing one step') && lean.endsWith('data') && !lean.includes('TASK'));
  assert.match(applyPromptLevers({ prompt: 'p', wordLimit: 90, levers: ON('T11', 60) }), /at most 60 words/);
  assert.equal(bulkEffort('codex', true, 'medium', ON('T12')), 'low');
  assert.equal(t5Opener({ action: 'warm-opener', contact: { company: 'Example Co', role: 'Software Engineer' } }, true), 'I am interested in the work your team does at Example Co and would like to hear how you got started there.');
  assert.equal(t5Opener({ action: 'warm-opener', contact: { company: 'Example Co', role: '' } }, true), '', 'unknown contact type keeps the off path');
});

// DIF-043: the trim now follows the personal rule (heading lines mark sections and are not output, perks are dropped, a
// body under MIN_BODY_WORDS falls back, the fallback scales with the word budget and is cut at it). The old assertion
// pinned bare-word headings kept in the output.
test('jd_trim keeps the requirement and location sections and falls back to the first characters', () => {
  const text = 'About us:\nWe make robots.\nRequirements:\nPython and SQL coursework, data structures and one internship or project in software.\nLocation:\nRemote, US.\nPerks:\nSnacks.';
  assert.equal(trimJobText(text), 'Python and SQL coursework, data structures and one internship or project in software. Remote, US.');
  assert.equal(trimJobText('no headings here at all', { fallbackChars: 9 }), 'no headin');
  assert.equal(trimJobText('Requirements:\nPython.\nAbout us:\nWe make robots for farms.', { words: 300 }), 'Requirements:\nPython.\nAbout us:\nWe make robots for farms.', 'a body under 15 words falls back to the text');
  assert.equal(trimJobText('one two three four five', { words: 3 }), 'one two three', 'the fallback is cut at the word budget');
  assert.equal(trimJobText('x'.repeat(5000), { words: 10 }).length, 80, 'the fallback scales with the word budget (8 characters a word)');
});

// Fix round 1 (review r1): judge noise, vacuous arms, stacked gating, stop wordings, strict judge, loss ranking.
test('M1: base noise the lever does not add is not counted; the lever draft\'s extra invented facts are', async () => {
  const { parseJudge } = await import('../../tools/lever-ab.mjs');
  assert.equal(parseJudge('{"verdict":"tie","invented_1":1,"invented_2":1}', true).added, 0);
  assert.equal(parseJudge('{"verdict":"2","invented_1":3,"invented_2":1}', true).added, 2);
  assert.equal(parseJudge('{"verdict":"1","invented_1":0,"invented_2":2}', true).notWorse, true);
});

test('S2: the real judge must answer 1, 2 or tie with numeric counts; not_worse is read only from an injected test judge', async () => {
  const { parseJudge } = await import('../../tools/lever-ab.mjs');
  assert.equal(parseJudge('{"verdict":"2","not_worse":true,"invented_1":0,"invented_2":0}', true).notWorse, false);
  assert.equal(parseJudge('{"verdict":"lever","invented_1":0,"invented_2":0}', true).word, 'unreadable');
  assert.equal(parseJudge('{"verdict":"tie"}', true).notWorse, false, 'missing counts read as unreadable');
  assert.equal(parseJudge('{"verdict":"tie","not_worse":true,"invented_facts":0}', true, { lenient: true }).notWorse, true);
});

test('M2: an arm that measured nothing is never a pass', async () => {
  const { vacuous } = await import('../../tools/lever-ab.mjs');
  assert.match(vacuous({ arm: { calls: 4 }, metrics: {}, needAgents: ['codex'], agents: { claude: '/x' } }), /codex not found/);
  assert.match(vacuous({ arm: { calls: 0 }, metrics: {} }), /no call/);
  assert.match(vacuous({ arm: { calls: 3 }, metrics: { OVERLAP_MIN: 1 }, required: ['OVERLAP_MIN', 'SCAM_FP_MAX'] }), /SCAM_FP_MAX/);
  assert.match(vacuous({ arm: { calls: 3 }, metrics: { JUDGE_NOT_WORSE_MIN: 1, INVENTED_FACTS_MAX: 0 }, required: [], missing: ['claude/a/cover-1'] }), /no base output/);
  assert.equal(vacuous({ arm: { calls: 3 }, metrics: { OVERLAP_MIN: 1, SCAM_FP_MAX: 0 }, required: ['OVERLAP_MIN', 'SCAM_FP_MAX'] }), null);
});

test('M3: a lever-ab verdict file turns a solo pass on only after a completed stacked pass that includes it', async () => {
  const { resolve } = await import('../../lib/levers.mjs');
  const pins = { bars_sha256: 'b'.repeat(64), sample_hash: 's'.repeat(64) };
  const levers = { T5: { verdict: 'pass', ...pins }, T11: { verdict: 'pass', ...pins }, T13: { verdict: 'pass' } };
  const at = (stacked) => ({ verdicts: { levers, stacked }, overrides: {} });
  for (const status of ['pending: solo verdicts changed; run stacked', 'running: stacked round 2', 'blocked-on-user: claude reported a quota, limit or rate-limit error']) assert.equal(resolve('T5', at({ status, final: ['T5'] })).on, false, status);
  assert.equal(resolve('T5', at({ status: 'stacked pass after 1 round: T5 on together', final: ['T5'] })).on, true);
  assert.equal(resolve('T11', at({ status: 'stacked pass after 1 round: T5 on together', final: ['T5'] })).on, false, 'not in the final set');
  assert.equal(resolve('T13', at({ status: 'running', final: [] })).on, true, 'plumbing keeps its solo verdict');
});

test('S1: limit, quota and sign-in wordings and a non-zero exit code all stop the A/B', async () => {
  const { SIGN_IN_RE } = await import('../../tools/lever-ab.mjs');
  for (const text of ['5-hour limit reached', 'weekly limit reached', 'Session limit reached', "You've hit your limit", 'usage_limit_reached']) assert.match(text, QUOTA_RE, text);
  assert.match('Authentication required', SIGN_IN_RE);
  assert.match(readReply('codex', { exitCode: 1, stdout: '', text: '' }).error, /exited 1|codex/);
  assert.notEqual(readReply('claude', { code: 2, text: 'x' }).error, null);
});

test('M7: soloLoss ranks a larger drop above a smaller one and a gain lowest; bulkEffort lowers only with T12 on', async () => {
  const { soloLoss } = await import('../../tools/lever-ab.mjs');
  const q = (before, after) => ({ quality: { before: { OVERLAP_MIN: before }, after: { OVERLAP_MIN: after } } });
  assert.ok(soloLoss(q(1, 0.8)) > soloLoss(q(1, 0.95)));
  assert.ok(soloLoss(q(0.9, 0.95)) < soloLoss(q(1, 1)), 'a gain ranks below no change');
  assert.equal(bulkEffort({ agent: 'codex', bulk: true, effort: 'medium', verdicts: { levers: { T12: { verdict: 'pass' } } } }), 'low');
  assert.equal(bulkEffort({ agent: 'codex', bulk: true, effort: 'medium', verdicts: null }), 'medium');
  assert.equal(bulkEffort({ agent: 'claude', bulk: true, effort: 'medium', verdicts: { levers: { T12: { verdict: 'pass' } } } }), 'medium');
});

test('T2 shares one re-check with the A/B; a premium pre-screen stays at the standard tier', async () => {
  const { mergeRecheck, recheckUrls, tierFor } = await import('../../scripts/daily-triage.mjs');
  const lines = ['TRIAGE: PASS | https://example.com/jobs/1 | 4.9 | fits', 'TRIAGE: FAIL | https://example.com/jobs/2 | 1.0 | no', 'TRIAGE: MARGINAL | https://example.com/jobs/3 | 3.0 | maybe'];
  assert.deepEqual([...recheckUrls(lines)], ['https://example.com/jobs/1', 'https://example.com/jobs/3']);
  assert.deepEqual(mergeRecheck(lines, new Map([['https://example.com/jobs/1', 'TRIAGE: PASS | https://example.com/jobs/1 | 4.5 | fits']])), ['TRIAGE: PASS | https://example.com/jobs/1 | 4.5 | fits', lines[1]]);
  assert.equal(tierFor({ spend_tier: 'premium' }, 'prescreen').model, 'sonnet');
  // M-002-S9: premium runs on sonnet with allowTop false and only a higher effort.
  assert.deepEqual(tierFor({ spend_tier: 'premium' }), { model: 'sonnet', effort: 'high', allowTop: false });
});

// M-002-S9
test('M-002-S9 normal: tierFor returns sonnet with allowTop false for every spend_tier and tier', async () => {
  const { tierFor } = await import('../../scripts/daily-triage.mjs');
  for (const spend of ['standard', 'premium', undefined]) {
    for (const tier of ['standard', 'prescreen']) {
      const t = tierFor({ spend_tier: spend }, tier);
      assert.notEqual(t.model, 'opus', `${spend}/${tier}`);
      assert.equal(t.allowTop, false, `${spend}/${tier}`);
    }
    assert.equal(tierFor({ spend_tier: spend }).model, 'sonnet');
  }
  assert.equal(tierFor({ spend_tier: 'premium' }).effort, 'high');
  assert.equal(tierFor({ spend_tier: 'standard' }).effort, 'medium');
  // review-app and inbox-pass run inside the scheduled loop too: neither names opus for any spend_tier.
  for (const f of ['review-app.mjs', 'inbox-pass.mjs']) assert.doesNotMatch(readFileSync(join(PACK_ROOT, 'scripts', f), 'utf8'), /'opus'/, f);
});

test('T5 reads the contact role from contacts.tsv; the outreach verifier keeps a fresh round tag per round (no T10 day tag)', async () => {
  const mod = await import('../../scripts/outreach-drafts.mjs');
  assert.equal(mod.contactRoles([{ name: 'Ana Example', company: 'Example Co', role: 'Technical Recruiter' }]).get('ana example|example co'), 'Technical Recruiter');
  assert.equal(mod.roundTagFor, undefined, 'no per-day round tag');
  assert.doesNotMatch(readFileSync(join(PACK_ROOT, 'scripts', 'outreach-drafts.mjs'), 'utf8'), /outreach-round-tag/);
});

// Fix round 2 (review r2): plumbing trials, A/A noise and per-step counts, T12 off the final score, holdout shapes,
// stacked reuse, stale verdicts, the committed verdict file.
const fix2 = async () => {
  const lab = await import('../../tools/lever-ab.mjs');
  const h = await import('../helpers/lever-harness.mjs');
  return { ...lab, h };
};
const withPack = async (fn) => {
  const { h } = await fix2();
  const p = h.packCopy();
  try {
    await fn(p.dir, h);
  } finally {
    p.cleanup();
  }
};

test('R2-M1: T1, T13 and T15 get measured plumbing verdicts with zero runner calls; economy_tier and T12 are a fail, not wired', async () => {
  const { runSolo } = await fix2();
  await withPack(async (dir, h) => {
    const fake = h.fakeAgents();
    const out = h.sayer();
    const ids = ['T1', 'T13', 'T15', 'economy_tier', 'T12'];
    const code = await runSolo({ root: dir, levers: ids, runner: fake.runner, judge: fake.judge, resolve: h.resolve, say: out.say, seed: 's', today: '2026-11-22' });
    assert.equal(code, 0, out.lines.join('\n'));
    assert.equal(fake.calls.length, 0, 'no runner call');
    const data = h.verdictJson(dir);
    for (const id of ['T1', 'T13', 'T15']) {
      const v = data.levers[id];
      assert.equal(v.verdict, 'pass', `${id}: ${JSON.stringify(v)}`);
      assert.ok(Number.isFinite(v.tokens.before) && Number.isFinite(v.tokens.after) && v.tokens.after < v.tokens.before, `${id} saves tokens: ${JSON.stringify(v.tokens)}`);
      assert.equal(v.quality.after.PLUMBING_EQUAL, 1);
      assert.equal(v.quality.before.PLUMBING_EQUAL, 1);
    }
    assert.ok(data.levers.T1.tokens.per_agent.claude && data.levers.T13.tokens.per_agent.codex, 'priced per agent at P0 triage tokens per row');
    for (const id of ['economy_tier', 'T12']) {
      const v = data.levers[id];
      assert.equal(v.verdict, 'fail');
      assert.match(v.basis, /not measured: not wired/);
      assert.deepEqual([v.tokens.before, v.tokens.after], [0, 0]);
      assert.deepEqual(v.quality, { before: 'not wired', after: 'not wired' });
    }
  });
});

test('R2-M1: a plumbing trial whose output changes fails to the off path', async () => {
  const { missedBar, EXTRA_BARS } = await fix2();
  assert.match(JSON.stringify(missedBar({ PLUMBING_EQUAL: 0.98 }, EXTRA_BARS)), /PLUMBING_EQUAL/);
  assert.equal(missedBar({ PLUMBING_EQUAL: 1 }, EXTRA_BARS), null);
  const { resolve } = await import('../../lib/levers.mjs');
  assert.equal(resolve('T13', { verdicts: { levers: { T13: { verdict: 'fail' } }, stacked: { status: 'running', final: [] } }, overrides: {} }).on, false);
});

test('R2-M1: the token report shows the plumbing savings and a T1 triage row', async () => {
  const { writeReport } = await fix2();
  await withPack(async (dir, h) => {
    h.writeVerdicts(dir, { T1: { verdict: 'pass', tokens: { before: 900, after: 500, per_agent: { claude: { before: 1000, after: 600 }, codex: { before: 800, after: 400 } }, unit: 'P0 triage tokens per row' } }, T15: { verdict: 'pass', tokens: { before: 70, after: 20, unit: 'session tokens (characters parsed / 4)' } } }, { stacked: { status: 'pending', rounds: [], final: [] } });
    const md = await writeReport({ root: dir });
    assert.match(md, /\| M1 \| triage of unchanged postings \| 1000 \| 600 \| 800 \| 400 \|.*T1 pass \|/);
    assert.match(md, /\| setup \| setup \| 70 \| 20 \| 70 \| 20 \|.*no AI cost of its own/);
    assert.match(md, /\| triage \| claude \| \d+ \| [^|]+ \| T1, T13, T2, jd_trim, batch_size \|/);
  });
});

test('R2-M2: the free A/A noise of the P0 baseline per draft step, and per-step added counts from judged pairs', async () => {
  const { aaNoise, perStepCounts } = await fix2();
  const noise = aaNoise(PACK_ROOT);
  for (const k of ['claude/cover', 'claude/outreach', 'claude/reply', 'codex/cover', 'codex/outreach', 'codex/reply']) {
    assert.ok(noise[k]?.pairs > 0, `${k}: ${JSON.stringify(noise[k])}`);
    assert.equal(typeof noise[k].gate_added, 'number');
    assert.equal(typeof noise[k].p0_judge_invented, 'number');
  }
  assert.ok(Object.values(noise).some((s) => s.gate_added > 0), 'the P0 A/A arms differ by some added items');
  assert.deepEqual(perStepCounts([
    { key: 'claude/nursing/reply-1', judge_added: 1, gate_added: ['x', 'y'], not_worse: true },
    { key: 'claude/nursing/reply-2', judge_added: 0, gate_added: [], not_worse: false },
    { key: 'digest-1', judge_added: 4, gate_added: [] },
  ]), { 'claude/reply': { pairs: 2, judge_added: 1, gate_added: 2, not_worse: 1 } });
});

test('R2-M2: a draft verdict keeps the first and the milder setting per-step counts and the A/A noise; --aa-control is opt-in', async () => {
  const { runSolo } = await fix2();
  await withPack(async (dir, h) => {
    const fake = h.fakeAgents({ missAlways: true });
    const out = h.sayer();
    await runSolo({ root: dir, levers: ['T11'], runner: fake.runner, judge: fake.judge, resolve: h.resolve, say: out.say, seed: 's', today: '2026-11-22' });
    const data = h.verdictJson(dir);
    const v = data.levers.T11;
    assert.equal(v.verdict, 'fail', out.lines.join('\n'));
    assert.ok(v.per_step_first['claude/cover'].pairs > 0 && v.per_step_milder['claude/cover'].pairs > 0, JSON.stringify(v));
    assert.ok(v.judged_pairs_first.length > 0, 'the first setting\'s pairs are kept');
    assert.ok(v.aa_noise['claude/cover'] && !v.aa_noise['claude/reply'], 'A/A noise of the lever\'s own steps');
    assert.equal(data.aa, undefined, 'no A/A arm without --aa-control');
    assert.ok(data.solo.aa_noise['codex/reply']);
  });
  await withPack(async (dir, h) => {
    const fake = h.fakeAgents();
    const out = h.sayer();
    await runSolo({ root: dir, levers: ['T11'], runner: fake.runner, judge: fake.judge, resolve: h.resolve, say: out.say, seed: 's', today: '2026-11-22', aaControl: true });
    assert.match(out.lines.join('\n'), /A\/A control re-run \(cover; opt-in\)/);
    const data = h.verdictJson(dir);
    assert.ok(data.aa.per_step['claude/cover'].pairs > 0, JSON.stringify(data.aa));
  });
});

test('R2-M3: a Codex final triage score keeps medium effort even with T12 on; only the pre-screen is a bulk step', async () => {
  const { dailyTriage } = await import('../../scripts/daily-triage.mjs');
  const t = await import('../helpers/triage-harness.mjs');
  const { h } = await fix2();
  const { leverPins } = await import('../../lib/levers.mjs');
  const now = leverPins(PACK_ROOT);
  const pins = { bars_sha256: now.barsSha, sample_hash: now.sample };
  const farm = h.packFarm({ T12: { ...h.soloVerdict('pass', 0), ...pins } });
  const r = t.makeTriageRoot({ config: `${t.PLUS}agent: codex\n`, pending: t.untriaged(2) });
  try {
    const file = join(farm.dir, 'docs', 'lever-verdicts.json');
    const { writeFileSync } = await import('node:fs');
    writeFileSync(file, JSON.stringify({ levers: { T12: { ...h.soloVerdict('pass', 0), ...pins } }, stacked: { status: 'stacked pass after 1 round: T12 on together', final: ['T12'] } }));
    const { runner, calls } = t.makeRunner(r);
    await dailyTriage({ ...t.args(r, { agent: 'codex', agentPath: '/opt/sample/bin/codex', claude: null }), packRoot: farm.dir, runner });
    assert.ok(calls.codex.length > 0);
    for (const c of calls.codex) assert.ok(c.args.includes('model_reasoning_effort=medium'), c.args.join(' '));
  } finally {
    r.cleanup();
    farm.cleanup();
  }
  assert.equal(bulkEffort('codex', true, 'low', { isOn: () => false }), 'low', 'the pre-screen tier is already low');
});

test('R2-M4: bulkEffort takes the plan signature with an isOn function', () => {
  assert.equal(bulkEffort('codex', true, 'medium', { isOn: (id) => id === 'T12' }), 'low');
  assert.equal(bulkEffort('codex', true, 'medium', { isOn: () => false }), 'medium');
  assert.equal(bulkEffort('codex', false, 'medium', { isOn: () => true }), 'medium');
  assert.equal(bulkEffort('claude', true, 'medium', { isOn: () => true }), 'medium');
});

test('R2-M4: soloLoss reads the flat lower-case quality shape too', async () => {
  const { soloLoss } = await fix2();
  const flat = (after, before) => ({ verdict: 'pass', quality_after: after, ...(before ? { quality_before: before } : {}) });
  assert.ok(soloLoss(flat({ overlap_min: 0.8 })) > soloLoss(flat({ overlap_min: 0.95 })));
  assert.ok(soloLoss(flat({ overlap_min: 0.95 }, { overlap_min: 0.9 })) < soloLoss(flat({ overlap_min: 1 })), 'a gain ranks lowest');
  assert.ok(soloLoss(flat({ invented_facts_max: 2 })) > soloLoss(flat({ invented_facts_max: 0 })));
  assert.ok(soloLoss({ qualityBefore: { OVERLAP_MIN: 1 }, qualityAfter: { OVERLAP_MIN: 0.7 } }) > 0.29);
});

test('R2-M4: a judge stop names claude (Opus judge); a limit sent as a normal answer stops with exit 5 naming the agent', async () => {
  const { runSolo, readReply } = await fix2();
  assert.match(readReply('claude', { status: 0, stdout: JSON.stringify({ type: 'result', is_error: false, result: 'Claude AI usage limit reached|1795300000' }) }).error, /usage limit/);
  assert.match(readReply('claude', { status: 0, text: 'x', usage: { input_tokens: 1, output_tokens: 1 }, stdout: JSON.stringify({ type: 'result', is_error: true, result: 'weekly limit reached' }) }).error, /limit reached/);
  assert.equal(readReply('claude', { status: 0, text: 'I would welcome the chance to talk about the role.' }).error, null);
  for (const agent of ['claude', 'codex']) {
    await withPack(async (dir, h) => {
      const limit = (call) => ((call?.agent ?? 'claude') === agent ? h.agentReply(agent, "You've hit your usage limit. Try again at 5pm.", h.SMALL_USAGE, 'm') : null);
      const fake = h.fakeAgents({ fail: (call, judging) => (judging ? null : limit(call)) });
      const out = h.sayer();
      const code = await runSolo({ root: dir, levers: ['jd_trim'], runner: fake.runner, judge: fake.judge, resolve: h.resolve, say: out.say, seed: 's', today: '2026-11-22' });
      assert.equal(code, 5, out.lines.join('\n'));
      assert.match(out.lines.join('\n'), new RegExp(`blocked-on-user.*${agent}`, 'i'));
      assert.match(out.lines[0], /estimate/);
    });
  }
  await withPack(async (dir, h) => {
    const fake = h.fakeAgents({ fail: (call, judging) => (judging ? h.quotaReply('claude') : null) });
    const out = h.sayer();
    const code = await runSolo({ root: dir, levers: ['T11'], runner: fake.runner, judge: fake.judge, resolve: (a) => (a === 'claude' ? h.resolve(a) : null), say: out.say, seed: 's', today: '2026-11-22' });
    assert.equal(code, 5);
    assert.match(out.lines.join('\n'), /blocked-on-user.*claude \(Opus judge\)/);
  });
});

test('R2-S1: a stacked round reuses the stored T4 result instead of paying for its trial again', async () => {
  const { runStacked } = await fix2();
  const calls = async (set) => {
    let n = 0;
    let rounds = [];
    await withPack(async (dir, h) => {
      h.writeVerdicts(dir, Object.fromEntries(set.map((id) => [id, h.soloVerdict('pass', 0.01)])));
      const fake = h.fakeAgents();
      await runStacked({ root: dir, runner: fake.runner, judge: fake.judge, resolve: h.resolve, say: () => {}, seed: 's', today: '2026-11-22' });
      n = fake.calls.length;
      rounds = h.verdictJson(dir).stacked.rounds;
    });
    return { n, rounds };
  };
  const without = await calls(['jd_trim']);
  const withT4 = await calls(['jd_trim', 'T4']);
  assert.equal(withT4.n, without.n, 'no resume or judge call for T4');
  assert.deepEqual(withT4.rounds[0].reused_solo_measures, ['T4']);
});

test('R2-S3: a verdict with no bars_sha256 or sample_hash stays off even after a stacked pass that lists it', async () => {
  const { resolve } = await import('../../lib/levers.mjs');
  const stacked = { status: 'stacked pass after 1 round: T5 on together', final: ['T5'] };
  assert.equal(resolve('T5', { verdicts: { levers: { T5: { verdict: 'pass' } }, stacked }, overrides: {} }).on, false);
  assert.equal(resolve('T5', { verdicts: { levers: { T5: { verdict: 'pass', bars_sha256: 'b' } }, stacked }, overrides: {} }).on, false);
  assert.equal(resolve('T5', { verdicts: { levers: { T5: { verdict: 'pass', bars_sha256: 'b', sample_hash: 's' } }, stacked }, overrides: {} }).on, true);
});

test('R2-S3: the committed docs/lever-verdicts.json has a stacked record and every gated or tuning lever on is in its final set', async () => {
  const { LEVERS, resolve } = await import('../../lib/levers.mjs');
  const verdicts = JSON.parse(readFileSync(join(PACK_ROOT, 'docs', 'lever-verdicts.json'), 'utf8'));
  assert.equal(typeof verdicts.stacked, 'object');
  assert.ok(verdicts.stacked && Array.isArray(verdicts.stacked.final));
  for (const [id, def] of Object.entries(LEVERS)) {
    if (def.kind === 'plumbing') continue;
    if (resolve(id, { verdicts, overrides: {} }).on) assert.ok(verdicts.stacked.final.includes(id), `${id} is on without a stacked pass`);
  }
});

test('R2-N1: campaign --dry-run prints a stacked preview with the solo control reused and makes no call', async () => {
  const { runCampaign } = await fix2();
  await withPack(async (dir, h) => {
    const fake = h.fakeAgents();
    const out = h.sayer();
    const code = await runCampaign({ root: dir, runner: fake.runner, judge: fake.judge, resolve: h.resolve, say: out.say, seed: 's', today: '2026-11-22', dryRun: true });
    assert.equal(code, 0);
    assert.equal(fake.calls.length, 0);
    const text = out.lines.join('\n');
    assert.match(text, /stacked preview \(solo control reused\)/);
    assert.doesNotMatch(text, /no stacked run was made/);
  });
});

// Fix 2b (verify r3): plain-number quality scores, and a returned limit error inside a shipped helper that catches it.
test('2b: soloLoss reads plain-number quality before and after', async () => {
  const { soloLoss } = await fix2();
  const v = (before, after) => ({ verdict: 'pass', tokens: { before: 100, after: 80 }, quality: { before, after } });
  assert.ok(soloLoss(v(0.92, 0.7)) > soloLoss(v(0.92, 0.88)));
  assert.ok(soloLoss(v(0.92, 0.88)) > soloLoss(v(0.8, 0.86)), 'a gain ranks lowest');
});

test('2b: a returned rate-limit error in the T9 digest helper stops runSolo with exit 5 naming claude, after the estimate', async () => {
  const { runSolo } = await fix2();
  await withPack(async (dir, h) => {
    const out = h.sayer();
    let before = null;
    const calls = [];
    const runner = (call) => {
      before ??= out.lines.slice();
      calls.push(call);
      return { text: '', model: null, usage: null, error: '429 Too Many Requests: rate limit reached for this account' };
    };
    const code = await runSolo({ root: dir, levers: ['T9'], runner, judge: runner, resolve: (a) => `/fake/bin/${a}`, say: out.say, seed: 'fix2b', today: '2026-11-22' });
    assert.ok(before && /estimate/.test(before.join('\n')) && /opus judge/.test(before.join('\n')), 'estimate before the first call');
    assert.equal(code, 5, out.lines.join('\n'));
    assert.match(out.lines.join('\n'), new RegExp(`blocked-on-user.*${calls[0].agent === 'codex' ? 'codex' : 'claude'}`));
    assert.notEqual(h.verdictJson(dir).levers?.T9?.verdict, 'pass');
  });
});

// Fix round 3 (review r3): current pins in the shipped file and at resolve time, the student's levers.yml for every
// lever reader, limit answers, the headline status, judged levers need both P0 agents.
const currentPinsOf = async () => {
  const { leverPins } = await import('../../lib/levers.mjs');
  const now = leverPins(PACK_ROOT);
  return { bars_sha256: now.barsSha, sample_hash: now.sample };
};
const passedFarm = async (h, ids, pins) => {
  const levers = Object.fromEntries(ids.map((id) => [id, { ...h.soloVerdict('pass', 0), setting: id === 'T11' ? 60 : id === 'T17' ? 6000 : null, ...pins }]));
  const farm = h.packFarm(levers);
  h.writeVerdicts(farm.dir, levers, { stacked: { status: `stacked pass after 1 round: ${ids.join(', ')} on together`, final: ids, ...pins } });
  return farm;
};

test('R3-M2: the committed verdict file carries current pins for every lever on and a stacked pass for any final set', async () => {
  const { LEVERS, leverPins, readVerdicts, resolve } = await import('../../lib/levers.mjs');
  const { checkPins, sampleHash } = await import('../../tools/lever-ab.mjs');
  const now = leverPins(PACK_ROOT);
  assert.equal(now.barsSha, checkPins(PACK_ROOT).barsSha, 'lib/levers computes the bars pin lever-ab records');
  assert.equal(now.sample, sampleHash(PACK_ROOT));
  const verdicts = readVerdicts(PACK_ROOT);
  const st = verdicts.stacked;
  assert.ok(st && typeof st === 'object' && Array.isArray(st.final));
  if (st.final.length) {
    assert.match(String(st.status), /^stacked pass/);
    assert.deepEqual([st.bars_sha256, st.sample_hash], [now.barsSha, now.sample], 'the stacked run ran on the current bars and sample');
  }
  for (const rec of [verdicts.solo, st]) {
    if (rec?.bars_sha256) assert.equal(rec.bars_sha256, now.barsSha);
    if (rec?.sample_hash) assert.equal(rec.sample_hash, now.sample);
  }
  for (const [id, def] of Object.entries(LEVERS)) {
    if (def.kind === 'plumbing' || !resolve(id, { verdicts, overrides: {} }).on) continue;
    const v = verdicts.levers[id];
    assert.ok(st.final.includes(id) && /^stacked pass/.test(st.status), `${id} on without a stacked pass`);
    assert.deepEqual([v.bars_sha256, v.sample_hash], [now.barsSha, now.sample], `${id} was measured on other bars or another sample`);
  }
});

test('R3-M2: a stacked-pass verdict whose pins differ from the pack now resolves off', async () => {
  const { h } = await fix2();
  const { readVerdicts, resolve } = await import('../../lib/levers.mjs');
  const pins = await currentPinsOf();
  for (const [label, p, on] of [['current', pins, true], ['other sample', { ...pins, sample_hash: 'f'.repeat(64) }, false], ['other bars', { ...pins, bars_sha256: 'e'.repeat(64) }, false]]) {
    const farm = await passedFarm(h, ['T5'], p);
    try {
      assert.equal(resolve('T5', { verdicts: readVerdicts(farm.dir), overrides: {} }).on, on, label);
    } finally {
      farm.cleanup();
    }
  }
});

test('R3-S1: config/levers.yml off reaches the T10 and T11 (runHeadless, cover) and T5 (outreach) readers', async () => {
  const { h } = await fix2();
  const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { runHeadless } = await import('../../lib/headless.mjs');
  const { writeCover } = await import('../../scripts/cover.mjs');
  const { t5Setting } = await import('../../scripts/outreach-drafts.mjs');
  const farm = await passedFarm(h, ['T5', 'T10', 'T11', 'T17'], await currentPinsOf());
  const root = mkdtempSync(join(tmpdir(), 'pack-r3s1-'));
  const off = mkdtempSync(join(tmpdir(), 'pack-r3s1-off-'));
  try {
    mkdirSync(join(off, 'config'));
    writeFileSync(join(off, 'config', 'levers.yml'), 'T5: off\nT10: off\nT11: off\nT17: off\n');
    const inputs = [];
    const runner = (_cmd, _args, opts) => (inputs.push(String(opts.input)), JSON.stringify({ result: 'ok', usage: { input_tokens: 1, output_tokens: 1 }, modelUsage: { 'claude-sonnet': {} } }));
    const call = (r) => runHeadless({ prompt: 'Intro\nSTUDENT-RULES-Q1\nEnd', instructions: 'STUDENT-RULES-Q1', step: 'cover', feature: 'M8', agentPath: '/fake/claude', platform: 'linux', runner, packRoot: farm.dir, root: r });
    await call(root);
    await call(off);
    assert.ok(!inputs[0].includes('STUDENT-RULES-Q1'), 'T10 on: the lean brief replaces the rules');
    assert.ok(inputs[1].includes('STUDENT-RULES-Q1'), 'T10 off in levers.yml: the rules stay');
    const words = [];
    const headless = async ({ prompt }) => (words.push(/at most (\d+) words|(\d+) words/.exec(prompt)?.slice(1).find(Boolean)), { text: 'x' });
    for (const r of [root, off]) await writeCover({ cv: '# Sam', posting: 'p', answers: {}, company: 'Example Co', role: 'Analyst', presets: [], signature: 'Sam', dataDir: join(r, 'data'), headless, root: r, packRoot: farm.dir, out: join(r, 'c.txt') });
    // The letter size is the owner's rule (about 200 words, 180 to 220), so T11 leaves the cover letter's length alone.
    assert.deepEqual([words[0], words.at(-1)], ['220', '220'], 'cover letter size is fixed whatever T11 says');
    assert.deepEqual([t5Setting(root, { packRoot: farm.dir }), t5Setting(off, { packRoot: farm.dir })], [true, false]);
  } finally {
    farm.cleanup();
    rmSync(root, { recursive: true, force: true });
    rmSync(off, { recursive: true, force: true });
  }
});

test('R3-S2: a bare 429, an API error and a long limit answer stop; a long answer that mentions a limit in prose does not', async () => {
  const { readReply, limitAnswer } = await fix2();
  const longLimit = `Claude AI usage limit reached|1795300000 ${'x'.repeat(300)}`;
  for (const text of ['429', 'API Error: 429', 'API Error: 529 {"type":"overloaded_error"}', longLimit, "You've hit your usage limit"]) {
    assert.notEqual(readReply('claude', { status: 0, text, usage: { input_tokens: 1, output_tokens: 1 } }).error, null, text);
  }
  assert.match(readReply('codex', { status: 0, stdout: JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'API Error: 429' } }) }).error, /429/);
  const prose = `Thank you for the note about the analyst role. ${'I built a survey dashboard in Python for the campus club and cleaned the data each week. '.repeat(3)}I know your team works under a tight rate limit on data requests, so I kept the questions short.`;
  assert.equal(limitAnswer(prose), '');
  assert.equal(readReply('claude', { status: 0, text: prose }).error, null);
  assert.equal(limitAnswer('TRIAGE: PASS | https://jobs.example.com/q/429 | 4.0 | fits'), '');
});

test('R3-N1: the headline status follows the runs; R3-N4: a judged lever needs both P0 agents', async () => {
  const { runSolo } = await fix2();
  await withPack(async (dir, h) => {
    const fake = h.fakeAgents();
    await runSolo({ root: dir, levers: ['T1'], runner: fake.runner, judge: fake.judge, resolve: h.resolve, say: () => {}, seed: 's', today: '2026-11-22' });
    assert.match(h.verdictJson(dir).status, /^solo: solo run 2026-11-22 finished: 1 lever\(s\); stacked: pending/);
  });
  await withPack(async (dir, h) => {
    const fake = h.fakeAgents();
    const out = h.sayer();
    await runSolo({ root: dir, levers: ['jd_trim'], runner: fake.runner, judge: fake.judge, resolve: (a) => (a === 'claude' ? h.resolve(a) : null), say: out.say, seed: 's', today: '2026-11-22' });
    const v = h.verdictJson(dir).levers.jd_trim;
    assert.equal(v.verdict, 'not measured', JSON.stringify(v));
    assert.match(v.basis, /codex not found/);
  });
});

// Fix 3b (orchestrator ruling): the sample pin covers exactly the files the A/B reads.
test('3b: SAMPLE_FILES are the A/B sample: every listed file exists and the profiles match the baseline harness', async () => {
  const { PIN_PROFILES, SAMPLE_FILES } = await import('../../lib/levers.mjs');
  const { PROFILES } = await import('../../tools/quality-baseline.mjs');
  const { existsSync } = await import('node:fs');
  assert.deepEqual([...PIN_PROFILES], [...PROFILES]);
  for (const f of SAMPLE_FILES) assert.ok(existsSync(join(PACK_ROOT, ...f.split('/'))), f);
  assert.ok(SAMPLE_FILES.includes('templates/headless-brief.md'), 'the T10 lean brief is pinned');
  const src = readFileSync(join(PACK_ROOT, 'tools', 'lever-ab.mjs'), 'utf8');
  for (const name of new Set(src.match(/'[a-z-]+\.(?:json|md|yml)'/g).map((x) => x.slice(1, -1)))) {
    // Not fixtures: the verdict file, the report, the runner settings, and the cv.md the T15 trial writes to a temp folder.
    if (['lever-verdicts.json', 'token-report.md', 'triage-claude-settings.json', 'cv.md'].includes(name)) continue;
    assert.ok(SAMPLE_FILES.some((f) => f.endsWith(`/${name}`)), `lever-ab reads ${name}, so it is pinned`);
  }
});

test('3b: an unrelated fixture edit leaves levers on; a lever fixture edit turns them off', async () => {
  const { h } = await fix2();
  const { leverPins, readVerdicts, resolve } = await import('../../lib/levers.mjs');
  const { appendFileSync, mkdirSync, writeFileSync } = await import('node:fs');
  const p = h.packCopy();
  try {
    const now = leverPins(p.dir);
    const pins = { bars_sha256: now.barsSha, sample_hash: now.sample };
    h.writeVerdicts(p.dir, { T5: { ...h.soloVerdict('pass', 0), ...pins } }, { stacked: { status: 'stacked pass after 1 round: T5 on together', final: ['T5'], ...pins } });
    const on = () => resolve('T5', { verdicts: readVerdicts(p.dir), overrides: {} }).on;
    assert.equal(on(), true);
    mkdirSync(join(p.dir, 'tests', 'fixtures', 'other'), { recursive: true });
    writeFileSync(join(p.dir, 'tests', 'fixtures', 'other', 'x.json'), '{"a":1}\n');
    writeFileSync(join(p.dir, 'tests', 'fixtures', 'quality', 'new-p6-fixture.json'), '[]\n');
    assert.equal(on(), true, 'fixtures the A/B does not read change no verdict');
    appendFileSync(join(p.dir, 'tests', 'fixtures', 'quality', 'levers', 'pages.json'), '\n');
    assert.equal(on(), false, 'a lever fixture edit makes the verdict stale');
  } finally {
    p.cleanup();
  }
});

// Fix 3c: the T10 lean brief is part of the pinned sample.
test('3c: editing templates/headless-brief.md after a campaign turns T10 off', async () => {
  const { h } = await fix2();
  const { leverPins, readVerdicts, resolve } = await import('../../lib/levers.mjs');
  const { appendFileSync } = await import('node:fs');
  const p = h.packCopy();
  try {
    const now = leverPins(p.dir);
    const pins = { bars_sha256: now.barsSha, sample_hash: now.sample };
    h.writeVerdicts(p.dir, { T10: { ...h.soloVerdict('pass', 0), ...pins } }, { stacked: { status: 'stacked pass after 1 round: T10 on together', final: ['T10'], ...pins } });
    const on = () => resolve('T10', { verdicts: readVerdicts(p.dir), overrides: {} }).on;
    assert.equal(on(), true);
    appendFileSync(join(p.dir, 'templates', 'headless-brief.md'), '\nOne more line.\n');
    assert.equal(on(), false);
  } finally {
    p.cleanup();
  }
});
