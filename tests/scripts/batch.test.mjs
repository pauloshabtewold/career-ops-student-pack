// scripts/batch.mjs approve through the CLI in a scratch root: the reply is parsed by lib/approval-grammar.mjs and logged
// as budget.mjs batch.approve; budget check apply.submit then passes for an approved item. Fake companies only.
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

async function withBatch(n, fn) {
  const { writeBatches, listBatches } = await import('../../lib/batch-file.mjs');
  const r = makeRoot();
  try {
    writeBatches(r.data, {
      date: LOCAL_TODAY,
      kind: 'apply',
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

// M-002-S6-osdr
test('M-002-S6-osdr approve all logs batch.approve and budget check apply.submit then passes for item 2 of that batch', () =>
  withBatch(3, async (r, id) => {
    const res = batchCli(r, ['approve', id, 'approve all']);
    assert.equal(res.code, 0, res.text);
    const rows = await readLog(pack(r));
    const approvals = rows.filter((x) => x.action === 'batch.approve');
    assert.equal(approvals.length, 1, JSON.stringify(rows));
    assert.equal(approvals[0].approval, 'approve all');

    const submit = ['check', 'apply.submit', '--target', 'ex-2', '--company', 'Example Co 2', '--track', 'swe-intern', '--score', '4.2', '--batch', '1'];
    const ok = runBudget(pack(r), [...submit, '--batch-id', id, '--item', '2'], { today: LOCAL_TODAY });
    assert.equal(ok.code, 0, ok.stdout + ok.stderr);
    const outside = runBudget(pack(r), [...submit, '--batch-id', id, '--item', '4'], { today: LOCAL_TODAY });
    assert.equal(outside.code, 3, 'item 4 is not part of the three-item batch');
  }));

// M-002-S41-osdr
test('M-002-S41-osdr batch.mjs approve with an unknown batch id exits 2 and with an unreadable reply exits 5', () =>
  withBatch(3, async (r, id) => {
    const unknown = batchCli(r, ['approve', '2026-01-01-apply-99', 'approve all']);
    assert.equal(unknown.code, 2, unknown.text);
    assert.equal((await readLog(pack(r))).length, 0);

    const unreadable = batchCli(r, ['approve', id, 'maybe the blue ones later']);
    assert.equal(unreadable.code, 5, unreadable.text);
    assert.equal((await readLog(pack(r))).length, 0, 'nothing logged for an unreadable reply');
  }));

// apply-gate.mjs record: step 4 of the standard fill path. The session's javascript_tool read is a JSON file; no browser
// runs here. The student clicks Submit, or on "submit it" record --submit spends the item through budget.mjs first.
test('apply-gate record: read-back table, radio flip, other form, stale table, and the submit-it gate', () =>
  withBatch(1, async (r, id) => {
    const link = 'https://boards.greenhouse.io/exampleco1/jobs/100';
    const planPath = join(r.data, 'fill-plans', id, '1.json');
    mkdirSync(join(r.data, 'fill-plans', id), { recursive: true });
    const planText = JSON.stringify({ url: link, link, company: 'Example Co 1', role: 'Software Engineering Intern', tab: { url: link }, fields: [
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
      { selector: '#gender', label: 'Gender', type: 'select-one', value: 'decline', text: 'Decline to self-identify' },
      { selector: '#relocate_yes', label: 'Yes', name: 'relocate', type: 'radio', required: true, value: 'yes', text: 'Yes', checked: (over.relocate ?? 'Yes') === 'Yes' },
      { selector: '#relocate_no', label: 'No', name: 'relocate', type: 'radio', required: true, value: 'no', text: 'No', checked: over.relocate === 'No' },
      { selector: '#resume', label: 'Resume/CV', type: 'file', required: true, files: ['Jordan_Testwell_resume.pdf'] },
      { selector: '#why', label: 'Why Example Co?', type: 'textarea', required: true, value: over.why ?? 'Synthetic answer.' },
    ] }));
    const gate = (args) => {
      const out = spawnSync(process.execPath, [join(PACK_ROOT, 'scripts', 'apply-gate.mjs'), 'record', '--batch-id', id, '--item', '1', '--read', readFile, ...args, '--root', r.root, '--data-dir', r.data], { cwd: PACK_ROOT, encoding: 'utf8', timeout: 60000 });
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
    const ok = gate([]);
    assert.equal(ok.code, 0, ok.text);
    assert.match(ok.text, /\| Portfolio URL \| ok \| \(checked as a boolean\) \| matches \|/);
    assert.match(ok.text, /\| Gender \| ok \| \(hidden\) \| \(hidden\) \|/);
    assert.match(ok.text, /\| Why Example Co\? \| not in plan \| {2}\| Synthetic answer\. \|/);
    assert.match(ok.text, /they click Submit themselves/);
    assert.match(ok.text, /student\/scripts\/applied\.mjs --batch-id/);
    assert.doesNotMatch(ok.text, /example\.com\/jordan/);
    assert.equal(readFileSync(planPath, 'utf8'), planText, 'record never writes the plan');
    const SUB = ['--submit', '--words', 'submit it'];
    assert.match(gate(['--submit']).text, /needs the student's own words/);
    assert.notEqual(gate(SUB).code, 0, 'no approval, no click');
    assert.equal(batchCli(r, ['approve', id, 'approve all']).code, 0);
    read({ why: 'Edited after they looked.' });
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
    assert.match(gate(SUB).text, /do not click Submit/, 'one approval, one click');
  }));
