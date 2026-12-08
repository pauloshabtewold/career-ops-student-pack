// scripts/batch.mjs approve through the CLI in a scratch root: an outreach reply is parsed by lib/approval-grammar.mjs and
// logged as budget.mjs batch.approve; an application batch is refused with one line and nothing logged, and budget check
// apply.submit passes for its item with no approval (M-004: the student's "submit" at the summary is the one gate).
// Fake companies only.
// Batch items (ruling): { company, role, score, preview, link }; the batch id comes from listBatches(dataDir).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { TZ, readLog, run as runBudget } from '../helpers/budget-harness.mjs';
import { PACK_ROOT, makeRoot } from '../helpers/script-harness.mjs';

const LOCAL_TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

function batchCli(r, args) {
  const out = spawnSync(process.execPath, [join(PACK_ROOT, 'scripts', 'batch.mjs'), ...args, '--root', r.root, '--data-dir', r.data], { cwd: PACK_ROOT, encoding: 'utf8', timeout: 60000 });
  return { code: out.status, stdout: out.stdout ?? '', stderr: out.stderr ?? '', text: `${out.stdout ?? ''}${out.stderr ?? ''}` };
}

async function withBatch(n, fn, kind = 'apply') {
  const { writeBatches, listBatches } = await import('../../lib/batch-file.mjs');
  const r = makeRoot();
  try {
    writeBatches(r.data, {
      date: LOCAL_TODAY,
      kind,
      items: Array.from({ length: n }, (_, i) => ({ company: `Example Co ${i + 1}`, role: 'Software Engineering Intern', score: 4.2, preview: `Fake letter preview ${i + 1}.`, link: `https://boards.greenhouse.io/exampleco${i + 1}/jobs/${100 + i}` })),
    });
    const ids = listBatches(r.data).map((b) => (typeof b === 'string' ? b : b.id));
    assert.equal(ids.length, 1, 'one batch file written');
    await fn(r, ids[0]);
  } finally {
    r.cleanup();
  }
}

const pack = (r) => ({ root: r.root, dataDir: r.data, logFile: join(r.data, 'action-log.tsv') });

// M-002-S6-osdr, M-004-S4
test('M-004-S4 approve on an application batch exits 3 with one line and logs nothing; budget check apply.submit passes for item 2 with no approval', () =>
  withBatch(3, async (r, id) => {
    const res = batchCli(r, ['approve', id, 'approve all']);
    assert.equal(res.code, 3, res.text);
    assert.equal(res.text.trim().split('\n').length, 1, res.text);
    assert.match(res.text, /applications need no batch approval/);
    assert.equal((await readLog(pack(r))).length, 0, 'nothing logged');

    const submit = ['check', 'apply.submit', '--target', 'ex-2', '--company', 'Example Co 2', '--track', 'swe-intern', '--score', '4.2', '--batch', '1'];
    const ok = runBudget(pack(r), [...submit, '--batch-id', id, '--item', '2'], { today: LOCAL_TODAY });
    assert.equal(ok.code, 0, ok.stdout + ok.stderr);
    const outside = runBudget(pack(r), [...submit, '--batch-id', id, '--item', '4'], { today: LOCAL_TODAY });
    assert.equal(outside.code, 3, 'item 4 is not part of the three-item batch');
  }));

// M-002-S41-osdr
test('M-004-S4 approve all on an outreach batch logs batch.approve as before', () =>
  withBatch(2, async (r, id) => {
    const res = batchCli(r, ['approve', id, 'send all']);
    assert.equal(res.code, 0, res.text);
    const approvals = (await readLog(pack(r))).filter((x) => x.action === 'batch.approve');
    assert.equal(approvals.length, 1);
    assert.equal(approvals[0].approval, 'send all');
    assert.match(approvals[0].detail, new RegExp(`batch=${id};items=1,2`));
  }, 'outreach'));

// M-002-S41-osdr
test('M-002-S41-osdr batch.mjs approve with an unknown batch id exits 2 and with an unreadable reply exits 5', () =>
  withBatch(3, async (r, id) => {
    const unknown = batchCli(r, ['approve', '2026-01-01-apply-99', 'approve all']);
    assert.equal(unknown.code, 2, unknown.text);
    assert.equal((await readLog(pack(r))).length, 0);

    const unreadable = batchCli(r, ['approve', id, 'maybe the blue ones later']);
    assert.equal(unreadable.code, 5, unreadable.text);
    assert.equal((await readLog(pack(r))).length, 0, 'nothing logged for an unreadable reply');
  }, 'outreach'));

// apply-gate.mjs record: step 4 of the standard fill path. The session's javascript_tool read is a JSON file; no browser
// runs here. The student clicks Submit, or on their words with submit record --submit spends the item through budget.mjs
// first; no batch approval is involved.
test('apply-gate record: read-back table, radio flip, other form, stale table, and the submit gate', () =>
  withBatch(1, async (r, id) => {
    const link = 'https://boards.greenhouse.io/exampleco1/jobs/100';
    const planPath = join(r.data, 'fill-plans', id, '1.json');
    mkdirSync(join(r.data, 'fill-plans', id), { recursive: true });
    let planText = JSON.stringify({ url: link, link, company: 'Example Co 1', role: 'Software Engineering Intern', tab: { url: link }, fields: [
      { selector: '#name', label: 'Full name', kind: 'text', value: 'Jordan Testwell' },
      { selector: '#portfolio', label: 'Portfolio URL', kind: 'url', value: 'https://example.com/jordan' },
      { selector: '#gender', label: 'Gender', kind: 'select', value: 'Decline to self-identify' },
      { selector: '#relocate_yes', label: 'Willing to relocate?', kind: 'radio', value: 'Yes' },
    ], uploads: [{ selector: '#resume', path: '/fake/Jordan_Testwell_resume.pdf' }] });
    writeFileSync(planPath, planText);
    const readFile = join(r.root, 'read.json');
    const read = (over = {}) => writeFileSync(readFile, JSON.stringify({ url: over.url ?? link, fields: [
      { selector: '#name', label: 'Full name', type: 'text', required: true, value: over.name ?? 'Jordan Testwell' },
      { selector: '#portfolio', label: 'Portfolio URL', type: 'url', matches: true },
      { selector: '#gender', label: 'Gender', type: 'select-one', value: 'decline', text: over.genderText ?? 'Decline to self-identify' },
      { selector: '#relocate_yes', label: 'Yes', name: 'relocate', type: 'radio', required: true, value: 'yes', text: 'Yes', checked: (over.relocate ?? 'Yes') === 'Yes' },
      { selector: '#relocate_no', label: 'No', name: 'relocate', type: 'radio', required: true, value: 'no', text: 'No', checked: over.relocate === 'No' },
      { selector: '#resume', label: 'Resume/CV', type: 'file', required: true, files: ['Jordan_Testwell_resume.pdf'] },
      { selector: '#why', label: 'Why Example Co?', type: 'textarea', required: true, value: over.why ?? 'Synthetic answer.' },
    ] }));
    const gate = (args) => {
      const out = spawnSync(process.execPath, [join(PACK_ROOT, 'scripts', 'apply-gate.mjs'), 'record', '--batch-id', id, '--item', '1', '--read', readFile, ...args, '--root', r.root, '--data-dir', r.data], { cwd: PACK_ROOT, encoding: 'utf8', timeout: 60000, env: { ...process.env, CAREER_OPS_SCHEDULED: '', CAREER_OPS_HEADLESS: '', CLAUDE_CODE_ENTRYPOINT: '' } });
      return { code: out.status, text: `${out.stdout ?? ''}${out.stderr ?? ''}` };
    };
    read({ why: '' });
    const gap = gate([]);
    assert.equal(gap.code, 5, gap.text);
    assert.match(gap.text, /blocked-on-user: required field\(s\) not in the plan and still empty: Why Example Co\?/);
    read({ relocate: 'No' });
    const flip = gate([]);
    assert.equal(flip.code, 3, flip.text);
    assert.match(flip.text, /\| Willing to relocate\? \| MISMATCH \| Yes \| No \|/);
    read({ url: 'https://boards.greenhouse.io/exampleco2/jobs/101' });
    assert.match(gate([]).text, /not the form of this item/);
    read();
    // ISS-24: the answer the session typed without a plan row is EXTRA and blocks a clean table until it is in the plan.
    const extra = gate([]);
    assert.equal(extra.code, 3, extra.text);
    assert.match(extra.text, /\| Why Example Co\? \| EXTRA \| {2}\| Synthetic answer\. \|/);
    assert.match(extra.text, /MISMATCH, MISSING or EXTRA above/);
    assert.doesNotMatch(extra.text, /Submit\?$/m);
    planText = JSON.stringify({ ...JSON.parse(planText), fields: [...JSON.parse(planText).fields, { selector: '#why', label: 'Why Example Co?', kind: 'textarea', value: 'Synthetic answer.', source: 'user' }] });
    writeFileSync(planPath, planText);
    const ok = gate([]);
    assert.equal(ok.code, 0, ok.text);
    assert.match(ok.text, /\| Portfolio URL \| ok \| \(checked as a boolean\) \| matches \|/);
    assert.match(ok.text, /\| Gender \| ok \| \(hidden\) \| \(hidden\) \|/);
    assert.match(ok.text, /\| Why Example Co\? \| ok \| Synthetic answer\. \| Synthetic answer\. \|/);
    assert.match(ok.text, /they clicked Submit themselves/);
    assert.match(ok.text, /Submit\?$/m);
    assert.match(ok.text, /student\/scripts\/applied\.mjs --batch-id/);
    assert.doesNotMatch(ok.text, /example\.com\/jordan/);
    assert.equal(readFileSync(planPath, 'utf8'), planText, 'record never writes the plan');
    const SUB = ['--submit', '--words', 'submit it', '--go'];
    assert.match(gate(['--submit', '--go']).text, /needs the student's reply \(--words\) judged a clear go-ahead/);
    // Without --go no reply passes (the model did not judge it a go); with --go a plainly contradicting reply is refused.
    for (const [words, go] of [['ok go', false], ['approve all', false], ['submit it', false], ['submit later', true], ['do not submit', true]]) {
      const no = gate(['--submit', '--words', words, ...(go ? ['--go'] : [])]);
      assert.equal(no.code, 3, `${words}: ${no.text}`);
      assert.ok(no.text.includes(JSON.stringify(words)), `the words are quoted: ${no.text}`);
    }
    assert.equal(batchCli(r, ['approve', id, 'approve all']).code, 3, 'an application batch is never approved');
    assert.equal((await readLog(pack(r))).length, 0, 'no refused submit and no batch approval logged anything');
    read({ why: 'Edited after they looked.' });
    assert.match(gate(SUB).text, /\| Why Example Co\? \| MISMATCH \| Synthetic answer\. \| Edited after they looked\. \|/);
    // An option text the page re-rendered still compares ok, but it is not the table the student saw.
    read({ genderText: 'decline to self-identify' });
    assert.match(gate(SUB).text, /changed since the student saw it/);
    read({ name: 'Parsed From Resume' });
    gate([]);
    read();
    assert.match(gate(SUB).text, /has no table the student was shown/, 'a non-clean table voids the earlier one');
    assert.equal(gate([]).code, 0);
    const go = gate(SUB);
    assert.equal(go.code, 0, go.text);
    assert.match(go.text, /click Submit now on item 1/);
    const rows = (await readLog(pack(r))).filter((x) => x.action === 'apply.pending');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].company, 'Example Co 1');
    assert.equal(rows[0].approval, 'submit it');
    assert.equal((await readLog(pack(r))).filter((x) => x.action === 'batch.approve').length, 0, 'no batch.approve row');
    assert.match(gate(SUB).text, /do not click Submit/, 'one submit, one click');
  }));

// One item's plan and a read file of its filled form, for the M-004 cases below.
function gateFixture(r, id, n = 1) {
  const link = `https://boards.greenhouse.io/exampleco${n}/jobs/${99 + n}`;
  mkdirSync(join(r.data, 'fill-plans', id), { recursive: true });
  writeFileSync(join(r.data, 'fill-plans', id, `${n}.json`), JSON.stringify({ url: link, link, company: `Example Co ${n}`, role: 'Software Engineering Intern', score: 4.2, tab: { url: link }, fields: [{ selector: '#name', label: 'Full name', kind: 'text', value: 'Jordan Testwell' }, { selector: '#phone', label: 'Phone', kind: 'tel', value: '408-555-0123' }, { selector: '#why', label: 'Why us?', kind: 'textarea', value: 'Synthetic answer.', source: 'user' }] }));
  const readFile = join(r.root, `read-${n}.json`);
  const read = (why = 'Synthetic answer.', phone = '(408) 555-0123') => writeFileSync(readFile, JSON.stringify({ url: link, fields: [{ selector: '#name', label: 'Full name', type: 'text', required: true, value: 'Jordan Testwell' }, { selector: '#phone', label: 'Phone', type: 'tel', value: phone }, { selector: '#why', label: 'Why us?', type: 'textarea', value: why }] }));
  const gate = (args) => {
    const out = spawnSync(process.execPath, [join(PACK_ROOT, 'scripts', 'apply-gate.mjs'), ...args, '--batch-id', id, '--item', String(n), '--root', r.root, '--data-dir', r.data], { cwd: PACK_ROOT, encoding: 'utf8', timeout: 60000, env: { ...process.env, CAREER_OPS_SCHEDULED: '', CAREER_OPS_HEADLESS: '', CLAUDE_CODE_ENTRYPOINT: '' } });
    return { code: out.status, text: `${out.stdout ?? ''}${out.stderr ?? ''}` };
  };
  return { link, read, record: (extra = []) => gate(['record', '--read', readFile, ...extra]), blocked: (reason) => gate(['blocked', '--reason', reason]) };
}

// M-004-S10
test('M-004-S10 a form changed after the summary, or a reached submit cap, refuses the submit with exit 3 or 4 and logs no apply.pending', () =>
  withBatch(2, async (r, id) => {
    const one = gateFixture(r, id, 1);
    one.read();
    assert.equal(one.record().code, 0);
    // ISS-24: the answer is in the plan, so a real edit is a MISMATCH; a change the comparison allows (spacing) still
    // differs from the table the student saw.
    one.read('Edited after the student saw the summary.');
    const edited = one.record(['--submit', '--words', 'submit it', '--go']);
    assert.equal(edited.code, 3, edited.text);
    assert.match(edited.text, /\| Why us\? \| MISMATCH \| Synthetic answer\. \| Edited after the student saw the summary\. \|/);
    // A phone the page reformatted still compares ok, but it is not the table the student saw.
    one.read('Synthetic answer.', '408 555 0123');
    const changed = one.record(['--submit', '--words', 'submit it', '--go']);
    assert.equal(changed.code, 3, changed.text);
    assert.match(changed.text, /the form changed since the student saw it/);
    assert.equal((await readLog(pack(r))).filter((x) => x.action === 'apply.pending').length, 0);
    one.read();
    assert.equal(one.record().code, 0);
    assert.equal(one.record(['--submit', '--words', 'submit it', '--go']).code, 0);
    r.write('config/student.yml', 'timezone: America/Chicago\nlimits:\n  submit_per_day: 1\n');
    const two = gateFixture(r, id, 2);
    two.read();
    assert.equal(two.record().code, 0);
    const capped = two.record(['--submit', '--words', 'submit it', '--go']);
    assert.ok([3, 4].includes(capped.code), capped.text);
    assert.match(capped.text, /submits today: 1 of 1/);
    const pending = (await readLog(pack(r))).filter((x) => x.action === 'apply.pending');
    assert.deepEqual(pending.map((x) => x.detail.match(/item=(\d+)/)[1]), ['1'], 'no pending row for the capped item');
  }));

// M-004-S7
test('M-004-S7 applied.mjs for an item whose pending row apply.blocked released logs a fresh apply.pending and apply.submit', () =>
  withBatch(1, async (r, id) => {
    const one = gateFixture(r, id, 1);
    one.read();
    one.record();
    assert.equal(one.record(['--submit', '--words', 'submit it', '--go']).code, 0);
    assert.equal(one.blocked('no confirmation page showed').code, 0);
    const out = spawnSync(process.execPath, [join(PACK_ROOT, 'scripts', 'applied.mjs'), '--batch-id', id, '--item', '1', '--root', r.root, '--data-dir', r.data], { cwd: PACK_ROOT, encoding: 'utf8', timeout: 60000 });
    const text = `${out.stdout}${out.stderr}`;
    assert.match(text, /budget: logged apply\.pending for item 1/);
    assert.match(text, /budget: logged apply\.submit for item 1/);
    assert.match(text, /tracker: /, 'the tracker step runs through the shared recordApplied');
    const mine = (await readLog(pack(r))).filter((x) => x.detail.includes(`batch=${id};item=1`)).map((x) => x.action);
    assert.deepEqual(mine, ['apply.pending', 'apply.blocked', 'apply.pending', 'apply.submit']);
  }));
