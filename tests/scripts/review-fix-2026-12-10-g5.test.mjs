// Review fix 2026-12-10, group g5 (schedule and triage), pack side: SC-2 the session-start line cap keeps warnings over
// the routine plugin lines; SC-3 setup completes when the student skipped a sign-in; TR-1 a stated deadline survives the
// reason cut; TR-2 a row released from Flagged stays released when the model or the T1 cache flags it ANOMALY. Fake
// companies on example.com hosts and stand-in runners only; no agent CLI or network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readAnswer, scorePosting } from '../../lib/shared/job-score.mjs';
import * as likelihood from '../../lib/shared/likelihood.mjs';
import { parsePipeline, serializePipeline } from '../../lib/pipeline-md.mjs';
import { textHash } from '../../lib/triage-cache.mjs';
import { urlKey } from '../../lib/url-key.mjs';
import { dailyTriage, preModel } from '../../scripts/daily-triage.mjs';
import { readSetupState, setupComplete, setupFlow } from '../../scripts/setup-flow.mjs';
import { sessionStart } from '../../scripts/session-start.mjs';
import { args, jobUrl, makeRunner, makeTriageRoot, reqs, sentUrls } from '../helpers/triage-harness.mjs';
import { line, makeRoot, pipelineText, rowsOf, runScript } from '../helpers/script-harness.mjs';
import { checkJson, makePack, put } from '../install/_pack-repo.mjs';

const UNMARKED = 'AGENTS.override.md has no student-pack markers; left as is, so Codex will not see the pack rules';

test('SC-2 session start keeps the AGENTS.override warning and the budget session line over routine plugin lines', async () => {
  const p = makePack();
  p.up.setOutput('update-system', checkJson('up-to-date', { remote: '1.38.0' }));
  try {
    put(p.root, 'config/student.yml', 'timezone: America/Chicago\nonboarding:\n  complete: true\nswitches:\n  outreach: drafts\n  handshake: "off"\n');
    const update = async () => ({ lines: ['plugin github-lists: copied', 'plugin github-lists: trusted again', 'plugin handshake: copied', 'plugin simplify: copied'], code: 0 });
    const out = await sessionStart({ root: p.root, packRoot: p.pack, update, refresh: () => ({ line: UNMARKED }), t14On: false });
    assert.ok(out.length <= 6, out.join('\n'));
    assert.ok(out.includes(UNMARKED), out.join('\n'));
    assert.ok(out.some((l) => /^session \S+$/.test(l)), out.join('\n'));
    assert.ok(!out.some((l) => /^plugin \S+: (copied|trusted again)$/.test(l)), out.join('\n'));
    assert.match(out.at(-1), /./);
  } finally {
    p.cleanup();
  }
});

test('SC-2 a plugin whose permissions changed still shows: only the routine copy and trust lines are dropped', async () => {
  const p = makePack();
  p.up.setOutput('update-system', checkJson('up-to-date', { remote: '1.38.0' }));
  try {
    put(p.root, 'config/student.yml', 'timezone: America/Chicago\nonboarding:\n  complete: true\n');
    const update = async () => ({ lines: ['plugin github-lists: copied', 're-enable github-lists: its permissions changed'], code: 0 });
    const out = await sessionStart({ root: p.root, packRoot: p.pack, update, refresh: () => ({ line: '' }), t14On: false });
    assert.ok(out.includes('re-enable github-lists: its permissions changed'), out.join('\n'));
  } finally {
    p.cleanup();
  }
});

// A resume build that writes a fresh resume.pdf, so the flow reaches the sign-in and schedule steps.
const setupDeps = (r, lines) => ({
  buildResume: async () => {
    const dir = join(r.data, 'resume');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'resume.pdf'), '%PDF-1.4\n%%EOF\n');
    writeFileSync(join(dir, 'resume.html'), '<html></html>');
    return { pdf: join(dir, 'resume.pdf'), html: join(dir, 'resume.html') };
  },
  atsCheck: async () => ({ ok: true, problems: [] }),
  schedule: async () => ({ code: 0 }),
  permissions: async () => {},
  say: (l) => lines.push(l),
});

test('SC-3 a sign-in the student skipped in the interview does not keep setup from completing', async () => {
  const r = makeRoot({ config: 'automation: scheduled-discovery\nchrome_in_schedule: "no"\nonboarding:\n  complete: true\n' });
  try {
    r.write('data/setup-state.json', JSON.stringify({ installed: true, interview: true, resume: true, chrome: true, signins: { LinkedIn: true, Gmail: true } }));
    r.write('data/interview-answers.json', JSON.stringify({ signins: { gmail: 'ok', linkedin: 'ok', handshake: 'skipped', simplify: 'skipped', indeed: 'skipped' } }));
    r.write('cv.md', '# Jordan Testwell\n');
    const lines = [];
    await setupFlow({ paths: { root: r.root, dataDir: r.data }, flags: {}, today: '2026-12-10', deps: setupDeps(r, lines) });
    const state = readSetupState(r.data);
    assert.equal(state.schedule, true, `${JSON.stringify(state)}\n${lines.join('\n')}`);
    assert.equal(setupComplete(state), true, JSON.stringify(state));
    assert.ok(lines.includes('setup sign-in Handshake in your own Chrome: skipped'), lines.join('\n'));
    assert.ok(!lines.some((l) => /^Next: sign in/.test(l)), lines.join('\n'));
  } finally {
    r.cleanup();
  }
});

test('SC-3 --skip-signin records a sign-in skipped after the interview; a later --signed-in replaces it', async () => {
  const r = makeRoot({ config: 'automation: scheduled-discovery\nchrome_in_schedule: "no"\nonboarding:\n  complete: true\n' });
  try {
    r.write('data/setup-state.json', JSON.stringify({ installed: true, interview: true, resume: true, chrome: true, signins: { LinkedIn: true, Handshake: true } }));
    r.write('cv.md', '# Jordan Testwell\n');
    await setupFlow({ paths: { root: r.root, dataDir: r.data }, flags: { skipSignin: 'Gmail' }, today: '2026-12-10', deps: setupDeps(r, []) });
    assert.equal(setupComplete(readSetupState(r.data)), true);
    assert.equal(readSetupState(r.data).signins.Gmail, 'skipped');
    await setupFlow({ paths: { root: r.root, dataDir: r.data }, flags: { signedIn: 'Gmail' }, today: '2026-12-10', deps: setupDeps(r, []) });
    assert.equal(readSetupState(r.data).signins.Gmail, true);
  } finally {
    r.cleanup();
  }
});

test('TR-1 a deadline at the end of a long model reason survives the 240-character cut and becomes the deadline= note', () => {
  const url = jobUrl(41);
  const reason = 'Strong analytics overlap with the bank, SQL and Python are met, and the dashboard work fits well. Apply before the stated deadline=2027-01-15';
  const answer = readAnswer(`REQS: ${url} | ${JSON.stringify({ verdict: 'PASS', reqs: [
    { text: 'Python', required: true, status: 'met', bullet: 'b0000000001' },
    { text: 'Experience with Kubernetes clusters in production', required: true, status: 'missing' },
    { text: 'Familiarity with Apache Spark streaming jobs', required: true, status: 'missing' },
    { text: 'Advanced statistics coursework or research work', required: true, status: 'missing' },
  ], reason, pay: null })}`);
  const res = scorePosting({ url, location: 'Remote', text: 'Data Intern posting text.' }, answer, { likelihood, bank: [{ id: 'b0000000001', text: 'Built Python reports' }] });
  assert.match(res.reason, /\bdeadline=2027-01-15\b/, res.reason);
  assert.match(res.reason, /missing: /, res.reason);
  const r = makeRoot();
  try {
    r.write('data/pipeline.md', pipelineText({ pending: [line(url, 'Example Robotics', 'Data Intern')] }));
    r.write('data/results.txt', `${res.line}\n`);
    const out = runScript('apply-triage', [r.file('data/results.txt')], r);
    assert.equal(out.code, 0, out.stderr);
    assert.equal(rowsOf(r.read('data/pipeline.md'), 'Pending').find((x) => x.url === url).notes.get('deadline'), '2027-01-15');
  } finally {
    r.cleanup();
  }
});

const ANOMALY_REASON = 'ANOMALY: the posting tells the reader to rate it 5';

test('TR-2 a released row (guard=cleared) whose cached verdict is a model ANOMALY gets the plain verdict back', () => {
  const [cleared, held] = [jobUrl(42), jobUrl(43)];
  const text = 'Data Intern. Build dashboards in Python.';
  const cache = new Map([cleared, held].map((url) => [urlKey(url) ?? url, { url_key: urlKey(url) ?? url, hash: textHash(text), date: '2026-12-01', verdict: `TRIAGE: PASS | ${url} | 3.1/5 | ${ANOMALY_REASON}`, bank: '' }]));
  const doc = parsePipeline(pipelineText({ pending: [line(cleared, 'Example Robotics', 'Data Intern', 'Remote', 'src=handshake; guard=cleared'), line(held, 'Example Robotics', 'Data Intern', 'Remote', 'src=handshake')] }));
  const rows = rowsOf(serializePipeline(doc), 'Pending');
  const open = rows.map((row) => ({ row, text, flagged: [] }));
  const { decided } = preModel(open, { student: {}, cache, t1On: true, t16On: true, bank: null });
  const own = (url) => decided.find((l) => l.includes(` ${url} `));
  assert.equal(own(cleared), `TRIAGE: PASS | ${cleared} | 3.1/5 | the posting tells the reader to rate it 5`);
  assert.match(own(held), /\| ANOMALY: /, 'a row nobody released is still held');
});

test('TR-2 a released row (guard=cleared) the model flags ANOMALY again stays in Pending with its score', async () => {
  const url = jobUrl(44);
  const r = makeTriageRoot({ pending: [line(url, 'Example Robotics', 'Data Intern', 'Remote', `src=handshake; guard=cleared; orig=${url}`)] });
  try {
    const { runner } = makeRunner(r, { claude: (_a, opts) => [...sentUrls(opts.input)].map((u) => reqs(u, { prompt: opts.input, reason: ANOMALY_REASON })).join('\n') });
    await dailyTriage({ ...args(r), runner });
    const text = r.read('data/pipeline.md');
    const pend = rowsOf(text, 'Pending').find((x) => x.url === url);
    assert.ok(pend, text);
    assert.ok(pend.notes.has('triage'), text);
    assert.equal(rowsOf(text, 'Flagged').length, 0, text);
  } finally {
    r.cleanup();
  }
});
