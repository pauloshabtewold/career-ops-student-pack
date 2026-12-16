// Review fix 2026-12-13, group g6 (outreach, schedule, setup), pack side: OU-1 the interviewer intro's batch line says it
// goes out only to a 1st-degree connection with a saved profile link; OU-7 a 1st-degree card whose headline says "Let's
// connect" takes a message; SC-1 a daily.mjs stop after the hourly job wrote the day's digest still leaves a Failures
// line; SC-2 the Windows schedule read asks PowerShell for UTF-8; SC-3 a skipped inbox pass makes the health line WARN;
// SC-5 an unknown preset id is one config problem line at session start; LS-3 / LS-D1 a config/levers.yml that does not
// read gives no overrides and one warning naming the file. Temp roots and stand-in runners only; no agent CLI, network or
// browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { loadStudentConfig, presetProblem } from '../../lib/config.mjs';
import { isOn, readOverrides } from '../../lib/levers.mjs';
import { installedScheduleArgs } from '../../lib/schedule-check.mjs';
import { healthLine } from '../../lib/shared/health-line.mjs';
import { profileProblem } from '../../lib/shared/linkedin-send.mjs';
import { appendDigestLines } from '../../lib/triage-budget.mjs';
import { readRuns } from '../../lib/run-ledger.mjs';
import { draftItems } from '../../scripts/outreach-drafts.mjs';
import { DAILY_STOPPED_LINE, scheduledRun } from '../../scripts/scheduled.mjs';
import { sessionStart } from '../../scripts/session-start.mjs';
import { makeRoot, PACK_ROOT, TODAY } from '../helpers/script-harness.mjs';

test('OU-1 the interviewer intro on the batch says it goes out only to a 1st-degree connection with a saved profile link', () => {
  const { items } = draftItems([{ kind: 'intro', company: 'Acme', role: 'Engineer', target: 'Dana Example', text: 'Hi Dana, looking forward to meeting you on Tuesday.', expires: '2026-12-20T15:00:00.000Z', round: '2026-12-20T15:00:00.000Z' }]);
  assert.equal(items.length, 1);
  assert.equal(items[0].channel, 'linkedin');
  assert.match(items[0].role, /^Dana Example \(intro before the interview; goes out only if already a 1st-degree LinkedIn connection with a saved profile link, else it lapses at the round's start\)$/);
});

test('OU-7 a 1st-degree card whose headline or employer says connect takes a message; a Connect control or a 2nd badge still refuses', () => {
  const page = (card) => ({ text: `Home My Network Messaging\nSam Lee\n${card}\nAbout\nPeople also viewed\nPat Other Connect` });
  assert.equal(profileProblem('linkedin.message', page("· 1st\nSoftware Engineer at Acme | Let's connect\nMessage More"), 'Sam Lee'), null);
  assert.equal(profileProblem('linkedin.message', page('· 1st\nEngineer at Verizon Connect\nMessage More'), 'Sam Lee'), null);
  // True positives keep firing: a Connect button, a Pending invitation, a 2nd badge with a "connect" headline.
  assert.match(profileProblem('linkedin.message', page('· 1st\nEngineer\nConnect Message'), 'Sam Lee'), /not a 1st-degree connection yet/);
  assert.match(profileProblem('linkedin.message', page('· 1st\nEngineer\nPending Message'), 'Sam Lee'), /not a 1st-degree connection yet/);
  assert.match(profileProblem('linkedin.message', page("· 2nd\nLet's connect\nMessage More"), 'Sam Lee'), /2nd or 3rd degree badge/);
  assert.match(profileProblem('linkedin.message', page("Let's connect\nMessage More"), 'Sam Lee'), /does not mark this person as a 1st-degree/);
  // A connection request still reads the whole card.
  assert.equal(profileProblem('linkedin.connect', page('Engineer\nConnect Message'), 'Sam Lee'), null);
});

test('SC-1 a daily.mjs stop after the hourly job wrote the digest appends a Failures line; a digest daily.mjs wrote is kept', async () => {
  const r = makeRoot({ config: 'automation: scheduled-discovery\n' });
  try {
    appendDigestLines({ dataDir: r.data, today: TODAY, heading: 'Hourly', lines: ['reply-watch: no new messages'] });
    const stopped = (cmd, argv) => (basename(String(argv?.[0] ?? '')) === 'daily.mjs' ? `${DAILY_STOPPED_LINE} early (config/student.yml: bad indentation)\n` : '');
    await scheduledRun({ root: r.root, packRoot: PACK_ROOT, passThrough: [], dataDir: r.data, today: TODAY, runner: stopped, out: () => {} });
    assert.equal((await readRuns(r.data)).at(-1).status, 'failed');
    const digest = r.read(`data/digest/student-${TODAY}.md`);
    assert.match(digest, /^## Hourly\n- reply-watch: no new messages$/m, 'the hourly lines stay');
    assert.match(digest, /^## Failures\n- daily run: student-daily: stopped early \(config\/student\.yml: bad indentation\)/m);
    assert.match(healthLine({ date: TODAY, digestText: digest }), /: FAIL \|.*failed steps 1/);
    const kept = `# Student daily run ${TODAY}\n\n## Steps\n- merge: ok\n\n## Failures\n- none\n\n## Hourly\n- reply-watch: no new messages\n`;
    r.write(`data/digest/student-${TODAY}.md`, kept);
    await scheduledRun({ root: r.root, packRoot: PACK_ROOT, passThrough: [], dataDir: r.data, today: TODAY, runner: stopped, out: () => {} });
    assert.ok(r.read(`data/digest/student-${TODAY}.md`).startsWith(kept), 'a digest daily.mjs wrote is not changed by the stop');
    assert.doesNotMatch(r.read(`data/digest/student-${TODAY}.md`), /daily run: student-daily/);
  } finally {
    r.cleanup();
  }
});

test('SC-2 the Windows schedule read sets UTF-8 output first, so a non-ASCII folder comes back intact', () => {
  const calls = [];
  const runner = (cmd, args) => {
    calls.push([cmd, ...args]);
    return { ok: true, out: '"C:\\Users\\José\\career-ops\\student\\scripts\\scheduled.mjs" --today 2026-12-13\r\n' };
  };
  assert.match(installedScheduleArgs({ platform: 'win32', runner }), /José/);
  assert.match(calls[0].at(-1), /^\[Console\]::OutputEncoding = \[System\.Text\.Encoding\]::UTF8; Get-ScheduledTask /);
});

test('SC-3 a skipped inbox pass makes the health line WARN and names why; a day without one stays OK', () => {
  const day = `# Student daily run ${TODAY}\n\n## Today\n- applied: 0\n- replies to answer: 0\n\n## Failures\n- none\n`;
  assert.match(healthLine({ date: TODAY, digestText: day }), /: OK \|/);
  const skipped = `${day}\n## Inbox\n- inbox pass skipped: no Gmail search was made; connect Gmail (interview Part A)\n`;
  const line = healthLine({ date: TODAY, digestText: skipped });
  assert.match(line, /: WARN \|/);
  assert.match(line, /inbox pass skipped \(no Gmail search was made; connect Gmail \(interview Part A\)\)/);
  assert.match(line, /failed steps 0/);
  // The personal digest's Inbox pass section reads the same way.
  const personal = `## v2 (${TODAY})\n- applied since the last digest: 0\n- replies to answer: 0\n- missed runs: none\n- waiting for Chrome: none\n`;
  assert.match(healthLine({ date: TODAY, digestText: personal }), /: OK \|/);
  assert.match(healthLine({ date: TODAY, digestText: `### Inbox pass\n- inbox pass skipped: claude not found; install it or put it on PATH\n\n${personal}` }), /: WARN \|.*inbox pass skipped \(claude not found/);
});

test('SC-5 an unknown preset id is one config problem line at session start; a shipped id is none', async () => {
  const bad = makeRoot({ config: 'onboarding:\n  complete: true\npresets: [software_cs]\n' });
  const good = makeRoot({ config: 'onboarding:\n  complete: true\npresets: [software-cs]\n' });
  const start = (r) => sessionStart({ root: r.root, packRoot: PACK_ROOT, verify: () => ({ ok: true, restored: false }), update: async () => ({ lines: [] }), refresh: () => ({}), t14On: false });
  try {
    assert.match(presetProblem({ presets: ['software_cs'] }, PACK_ROOT), /^config presets: unknown preset "software_cs" \(no presets\/software_cs\.yml\); known: .*software-cs/);
    assert.equal(presetProblem({ presets: ['../templates/student.defaults'] }, PACK_ROOT) !== null, true, 'a path is no preset id');
    assert.equal(presetProblem({ presets: ['software-cs', 'nursing'] }, PACK_ROOT), null);
    const lines = await start(bad);
    assert.match(lines[0], /^config problem: config presets: unknown preset "software_cs"/);
    assert.match(lines.at(-1), /^CONFIG: /);
    const ok = await start(good);
    assert.ok(!ok.some((l) => /config problem/.test(l)), ok.join('\n'));
    // The loader still reads the file, so a step that can go on without the preset is not stopped.
    assert.deepEqual((await loadStudentConfig({ root: bad.root })).presets, ['software_cs']);
  } finally {
    bad.cleanup();
    good.cleanup();
  }
});

test('LS-3 LS-D1 a config/levers.yml that does not read gives no overrides and one warning naming the file', () => {
  const r = makeRoot();
  try {
    mkdirSync(join(r.root, 'config'), { recursive: true });
    r.write('config/levers.yml', 'outreach_lessons: off\n  T14: off\n');
    const warned = [];
    assert.deepEqual(readOverrides(r.root, { warn: (l) => warned.push(l) }), {});
    assert.deepEqual(readOverrides(r.root, { warn: (l) => warned.push(l) }), {});
    assert.equal(warned.length, 1, 'once per file per process');
    assert.ok(warned[0].includes(join(r.root, 'config', 'levers.yml')), warned[0]);
    assert.match(warned[0], /^warning: .* does not read \(.*\); every lever stays at its default until it is fixed$/);
    assert.equal(typeof isOn('T14', { overrides: readOverrides(r.root, { warn: () => {} }) }), 'boolean');
    // A file that reads still turns a lever off.
    r.write('config/levers.yml', 'T14: off\n');
    assert.deepEqual(readOverrides(r.root), { T14: 'off' });
  } finally {
    r.cleanup();
  }
});
