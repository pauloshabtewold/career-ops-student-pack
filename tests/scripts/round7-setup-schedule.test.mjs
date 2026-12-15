// scripts/setup-flow.mjs: the zero-model schedule step depends only on install and interview (never on the browser
// extension, sign-ins or the resume check), and once a job is installed setup offers once, default no, to turn on
// mailbox.schedule; --mailbox-schedule on|off records the answer. Schedule and resume steps are injected fakes, so
// nothing is installed and no browser or agent runs. Fake person only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as yaml from 'js-yaml';
import { findingGatesAsk, mailboxAsk, readSetupState, setupFlow } from '../../scripts/setup-flow.mjs';
import { pendingSteps } from '../../lib/next-step.mjs';

const TODAY = '2026-12-15';

function install(extra = '') {
  const root = mkdtempSync(join(tmpdir(), 'pack-r7-setup-'));
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'student.yml'), `timezone: America/Chicago\nautomation: scheduled-discovery\nonboarding:\n  complete: true\n${extra}`);
  writeFileSync(join(root, 'config', 'profile.yml'), 'candidate:\n  full_name: "Jordan Testwell"\n');
  writeFileSync(join(root, 'cv.md'), '# Jordan Testwell\n\njordan.testwell@example.com\n\n## Skills\nPython\n');
  const dataDir = join(root, 'data');
  return { root, dataDir, paths: { root, dataDir }, config: () => yaml.load(readFileSync(join(root, 'config', 'student.yml'), 'utf8')), cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function fakeDeps({ resumeOk = true, jobInstalled = true } = {}) {
  const lines = [];
  const schedules = [];
  return {
    lines,
    schedules,
    deps: {
      buildResume: async () => (resumeOk ? assert.fail('not reached') : { code: 1, error: 'fake build failure' }),
      atsCheck: async () => ({ ok: false, problems: ['fake'] }),
      schedule: async () => (schedules.push(1), { code: jobInstalled ? 0 : 1 }),
      say: (l) => lines.push(String(l)),
    },
  };
}

test('the schedule step runs when the resume check, browser extension and sign-ins are not done', async () => {
  const r = install();
  try {
    const d = fakeDeps({ resumeOk: false });
    await setupFlow({ paths: r.paths, flags: { slotCmd: '' }, today: TODAY, deps: d.deps });
    const state = readSetupState(r.dataDir);
    assert.equal(state.resume, false);
    assert.equal(state.chrome, false);
    assert.equal(d.schedules.length, 1, 'the schedule step was checked');
    assert.equal(state.schedule, true, d.lines.join('\n'));
  } finally {
    r.cleanup();
  }
});

test('the schedule step still waits on the interview', async () => {
  const r = install();
  try {
    writeFileSync(join(r.root, 'config', 'student.yml'), 'timezone: America/Chicago\nonboarding:\n  complete: false\n');
    const d = fakeDeps();
    await setupFlow({ paths: r.paths, flags: { slotCmd: '' }, today: TODAY, deps: d.deps });
    assert.equal(d.schedules.length, 0);
  } finally {
    r.cleanup();
  }
});

test('the daily schedule offer comes right after the interview, before resume, browser and sign-ins, with its consent wording', () => {
  const steps = pendingSteps({ setup: { installed: true, interview: true } });
  assert.equal(steps[0].step, 'turn on the daily schedule');
  assert.equal(steps[0].prompt, 'turn on my daily schedule');
  assert.match(steps[0].why, /^I'll install the daily schedule, approve\?/);
});

test('setup offers the mail schedule once, default no, and never turns it on itself', async () => {
  const r = install();
  try {
    const d = fakeDeps({ resumeOk: false });
    await setupFlow({ paths: r.paths, flags: { slotCmd: '' }, today: TODAY, deps: d.deps });
    const offers = d.lines.filter((l) => /--mailbox-schedule on/.test(l));
    assert.equal(offers.length, 1, d.lines.join('\n'));
    assert.match(offers[0], /Off unless you say yes/);
    assert.equal(r.config().mailbox?.schedule ?? 'off', 'off');
    assert.equal(String(r.config().mailbox_schedule_asked), TODAY);
    const gates = d.lines.filter((l) => /way\(s\) of finding jobs are off/.test(l));
    assert.ok(gates.every((l) => !/Gmail alert reading/.test(l)), 'the Gmail gate is not asked a second time');
    const again = fakeDeps({ resumeOk: false });
    await setupFlow({ paths: r.paths, flags: { slotCmd: '' }, today: '2026-12-16', deps: again.deps });
    assert.equal(again.lines.filter((l) => /--mailbox-schedule on/.test(l)).length, 0, 'offered once only');
  } finally {
    r.cleanup();
  }
});

test('--mailbox-schedule records the answer in config; on is refused while automation is manual', async () => {
  const r = install();
  try {
    await setupFlow({ paths: r.paths, flags: { slotCmd: '', mailboxSchedule: 'on' }, today: TODAY, deps: fakeDeps({ resumeOk: false }).deps });
    assert.equal(r.config().mailbox.schedule, 'on');
    assert.equal(String(r.config().mailbox_schedule_asked), TODAY);
    await setupFlow({ paths: r.paths, flags: { slotCmd: '', mailboxSchedule: 'off' }, today: TODAY, deps: fakeDeps({ resumeOk: false }).deps });
    assert.equal(r.config().mailbox.schedule, 'off');
  } finally {
    r.cleanup();
  }
  const m = install();
  try {
    writeFileSync(join(m.root, 'config', 'student.yml'), 'timezone: America/Chicago\nautomation: manual\nonboarding:\n  complete: true\n');
    mkdirSync(m.dataDir, { recursive: true });
    writeFileSync(join(m.dataDir, 'interview-answers.json'), JSON.stringify({ automation: 'manual' }));
    const d = fakeDeps({ resumeOk: false, jobInstalled: false });
    await setupFlow({ paths: m.paths, flags: { slotCmd: '', mailboxSchedule: 'on' }, today: TODAY, deps: d.deps });
    assert.equal(m.config().mailbox?.schedule ?? 'off', 'off');
    assert.ok(d.lines.some((l) => /stays off: automation is manual/.test(l)));
  } finally {
    m.cleanup();
  }
});

test('mailboxAsk says nothing when the mail schedule is already on; findingGatesAsk can leave a gate out', () => {
  const r = install('mailbox:\n  schedule: "on"\n');
  try {
    const said = [];
    assert.equal(mailboxAsk({ config: r.config(), root: r.root, today: TODAY, say: (l) => said.push(l) }), false);
    assert.equal(said.length, 0);
    assert.equal(findingGatesAsk({ config: { mailbox: { schedule: 'off' }, outreach: { linkedin_risk_ack: TODAY } }, root: r.root, today: TODAY, say: (l) => said.push(l), except: ['Gmail alert reading'] }), false);
  } finally {
    r.cleanup();
  }
});

test('mailboxAsk offers nothing when the mail path is not the connector or the interview already answered inbox_schedule', () => {
  const p = install('mailbox:\n  backend: paste\n');
  try {
    const said = [];
    assert.equal(mailboxAsk({ config: p.config(), root: p.root, dataDir: p.dataDir, today: TODAY, say: (l) => said.push(l) }), false);
    assert.equal(said.length, 0);
    assert.equal(p.config().mailbox_schedule_asked, undefined);
  } finally {
    p.cleanup();
  }
  const r = install();
  try {
    mkdirSync(r.dataDir, { recursive: true });
    writeFileSync(join(r.dataDir, 'interview-answers.json'), JSON.stringify({ automation: 'scheduled-discovery', inbox_schedule: 'off' }));
    const said = [];
    assert.equal(mailboxAsk({ config: r.config(), root: r.root, dataDir: r.dataDir, today: TODAY, say: (l) => said.push(l) }), false);
    assert.equal(said.length, 0);
    assert.equal(r.config().mailbox_schedule_asked, undefined);
    writeFileSync(join(r.dataDir, 'interview-answers.json'), JSON.stringify({ automation: 'scheduled-discovery' }));
    assert.equal(mailboxAsk({ config: r.config(), root: r.root, dataDir: r.dataDir, today: TODAY, say: (l) => said.push(l) }), true, 'no inbox_schedule answer: offered');
  } finally {
    r.cleanup();
  }
});

test('a student left on the shipped manual default (never chosen) is moved to scheduled-discovery with no browser step done', async () => {
  const r = install();
  try {
    writeFileSync(join(r.root, 'config', 'student.yml'), 'timezone: America/Chicago\nautomation: manual\nonboarding:\n  complete: true\n');
    const d = fakeDeps({ resumeOk: false });
    await setupFlow({ paths: r.paths, flags: { slotCmd: '' }, today: TODAY, deps: d.deps });
    const state = readSetupState(r.dataDir);
    assert.equal(state.chrome, false, 'the browser extension step is not done');
    assert.equal(r.config().automation, 'scheduled-discovery');
    assert.ok(d.lines.some((l) => /automation set to scheduled-discovery/.test(l)), d.lines.join('\n'));
    assert.equal(d.schedules.length, 1);
    assert.equal(state.schedule, true, d.lines.join('\n'));
  } finally {
    r.cleanup();
  }
});
