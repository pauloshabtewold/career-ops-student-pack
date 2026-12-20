// Fix-all 2026-12-08, group G2 (pack side): apply, gate and submit. ISS-04 a submit the student clicked past a cap is
// logged with over_cap=yes, DIF-065 the Easy Apply cap is re-checked under the lock, ISS-05 and ISS-23 export-control and
// date-of-birth answers are protected and hidden, ISS-25 a submitted posting with tracking codes is not listed again,
// DIF-064 approvals and sends refuse in a scheduled run, DIF-107 unreadable approval words throw, ISS-13 and ISS-20 are
// probes, DIF-067 a user answer carries its day and a saved rule prints only its name, ISS-24 a filled field the plan
// lacks is EXTRA, ISS-42 blank fields are asked per form, DIF-058 raw field names and label-found file slots, DIF-060
// and DIF-062 the batch page's field table, screenshot, fixed numbering and kept-out section, DIF-061 an ambiguous verdict
// key is refused, DIF-065 the per-company cap under the lock, and the mode-text items read the mode files. Synthetic
// data only; no browser, network or agent CLI runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ApprovalError, parse } from '../../lib/approval-grammar.mjs';
import { addFinishYourself, readBatch, renderBatch, writeBatches } from '../../lib/batch-file.mjs';
import { mapField } from '../../lib/ats-fields.mjs';
import { parsePipeline, serializePipeline } from '../../lib/pipeline-md.mjs';
import { readForm } from '../../lib/read-runner.mjs';
import { isProtectedQuestion } from '../../lib/shared/form-answers.mjs';
import { savedProtectedAnswer } from '../../lib/shared/protected-answer.mjs';
import { serializeTsv } from '../../lib/tsv.mjs';
import { logSubmit } from '../../scripts/applied.mjs';
import { compareRead, main as gateMain } from '../../scripts/apply-gate.mjs';
import { main as batchMain } from '../../scripts/batch.mjs';
import { main as queueMain } from '../../scripts/browser-queue.mjs';
import { main as linkedinSendMain } from '../../scripts/linkedin-send.mjs';
import { main as mailSendMain } from '../../scripts/mail-send.mjs';
import { main as sessionFillMain, resumeItem } from '../../scripts/session-fill.mjs';
import { DAY, at, makePack, readLog, row, run } from '../helpers/budget-harness.mjs';
import { PACK_ROOT, line, makeRoot, pipelineText, rowsOf } from '../helpers/script-harness.mjs';
import { sessionRoot } from '../helpers/session-fill-fixture.mjs';
import { applyVerdicts, parseResults } from '../../scripts/apply-triage.mjs';

const HEADER = ['ts', 'date', 'session', 'action', 'target', 'company', 'approval', 'detail'];
const ENV = { CAREER_OPS_SCHEDULED: '', CAREER_OPS_HEADLESS: '', CLAUDE_CODE_ENTRYPOINT: '' };
const SCHEDULED = { ...ENV, CAREER_OPS_SCHEDULED: '1' };
const mode = (name) => readFileSync(join(PACK_ROOT, 'modes', name), 'utf8');
const capture = () => {
  const lines = [];
  return { lines, say: (l) => lines.push(String(l)), text: () => lines.join('\n') };
};

test('ISS-04 a submit the student clicked after the daily cap is logged as apply.pending and apply.submit with over_cap=yes and a warning', async () => {
  const p = await makePack({ config: 'limits:\n  submit_per_day: 1\n', rows: [row({ ts: at(DAY, 9), action: 'apply.submit', company: 'Other Co', detail: 'batch=b-old;item=1' })] });
  try {
    const out = capture();
    const ok = await logSubmit({ plan: { company: 'Example Robotics', url: 'https://jobs.lever.co/example/1' }, paths: { root: p.root, dataDir: p.dataDir, packRoot: PACK_ROOT }, batchId: 'b-cap', item: 1, say: out.say, deps: { runner: (cmd, args, opts) => runToday(cmd, args, opts) } });
    assert.equal(ok, true, out.text());
    assert.match(out.text(), /warning: item 1 of b-cap went past a submit cap; apply\.pending is logged with over_cap=yes/);
    const mine = (await readLog(p)).filter((r) => r.detail.includes('batch=b-cap'));
    assert.deepEqual(mine.map((r) => r.action), ['apply.pending', 'apply.submit']);
    for (const r of mine) assert.match(r.detail, /over_cap=yes/, r.action);
    // A session click past the same cap is still refused.
    const session = run(p, ['log', 'apply.pending', '--kind', 'apply.submit', '--batch-id', 'b-cap2', '--item', '1', '--company', 'Example Robotics', '--approval', 'submit it', '--go']);
    assert.equal(session.code, 3, session.stdout);
    assert.match(session.stdout, /submits today/);
  } finally {
    p.cleanup();
  }
});

// logSubmit runs budget.mjs as a child; the test pins its day to the harness day so the prefilled row counts as today.
function runToday(cmd, args, opts) {
  const r = spawnSync(cmd, [...args, '--today', DAY], { ...opts, encoding: 'utf8' });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

test('DIF-065 log apply.pending re-checks the Easy Apply cap under the lock and refuses a session click past it', async () => {
  const p = await makePack({ config: 'limits:\n  easy_apply_per_day: 1\n', rows: [row({ ts: at(DAY, 9), action: 'apply.pending', company: 'Other Co', approval: 'submit it', detail: 'batch=b-e;item=1;kind=apply.easy_apply;go=1' })] });
  try {
    const res = run(p, ['log', 'apply.pending', '--kind', 'apply.easy_apply', '--batch-id', 'b-e', '--item', '2', '--company', 'Example Robotics', '--approval', 'submit it', '--go']);
    assert.equal(res.code, 3, res.stdout);
    assert.match(res.stdout, /Easy Apply submits today/);
    assert.equal((await readLog(p)).filter((r) => r.action === 'apply.pending').length, 1);
  } finally {
    p.cleanup();
  }
});

test('DIF-065 the submit check apply-gate runs before the pending log refuses a click past the per-company cap', async () => {
  const two = [1, 2].map((n) => row({ ts: at(DAY, 9, n), action: 'apply.submit', company: 'Example Robotics', detail: `batch=b-c;item=${n}` }));
  const p = await makePack({ rows: two });
  try {
    const res = run(p, ['check', 'apply.submit', '--company', 'Example Robotics', '--batch-id', 'b-c', '--item', '3', '--batch', '1', '--score', '4']);
    assert.equal(res.code, 3, res.stdout);
    assert.match(res.stdout, /submits to Example Robotics today/);
  } finally {
    p.cleanup();
  }
});

test('ISS-05 export-control questions are protected, a reworded saved answer never fills one, and the gate hides the value', () => {
  for (const label of ['Are you a U.S. person as defined by ITAR?', 'Is this role subject to EAR?', 'Export-controlled technology acknowledgement', 'Are you a US person?', 'Deemed export license needed?']) {
    assert.equal(isProtectedQuestion(label), true, label);
  }
  const answers = { questions: { 'Are you a U.S. person?': 'Yes' } };
  assert.equal(savedProtectedAnswer('Are you a U.S. person for export-control purposes?', answers), null, 'a reworded answer never fills it');
  assert.deepEqual(savedProtectedAnswer('Are you a U.S. person?', answers), { key: 'questions.Are you a U.S. person?', value: 'Yes' });
  const plan = { fields: [{ selector: '#itar', label: 'Are you a U.S. person under ITAR?', kind: 'text', value: 'Yes' }] };
  const res = compareRead(plan, { url: 'https://example.com/apply', fields: [{ selector: '#itar', label: 'Are you a U.S. person under ITAR?', type: 'text', value: 'Yes' }] });
  assert.deepEqual(res.rows.map((r) => [r.status, r.plan, r.page]), [['ok', '(hidden)', '(hidden)']]);
});

test('ISS-23 the gate table hides a date of birth', () => {
  const plan = { fields: [{ selector: '#dob', label: 'Date of birth', kind: 'text', value: '2001-02-03' }] };
  const res = compareRead(plan, { url: 'https://example.com/apply', fields: [{ selector: '#dob', label: 'Date of birth', type: 'text', value: '2001-02-03' }] });
  assert.equal(res.rows[0].page, '(hidden)');
  assert.doesNotMatch(JSON.stringify(res.rows), /2001/);
});

test('ISS-25 a submitted posting whose raw batch link carries utm and trk codes is not listed again by browser-queue', async () => {
  const r = makeRoot({ config: 'outreach:\n  linkedin_risk_ack: "2026-12-07"\n' });
  try {
    const clean = 'https://jobs.lever.co/example/abc';
    const [done] = writeBatches(r.data, { date: '2026-12-06', kind: 'apply', items: [{ company: 'Example Robotics', role: 'Intern', link: clean }] });
    const [again] = writeBatches(r.data, { date: '2026-12-07', kind: 'apply', items: [{ company: 'Example Robotics', role: 'Intern', link: `${clean}?utm_source=linkedin&trk=feed` }] });
    mkdirSync(join(r.data, 'fill-plans', again), { recursive: true });
    writeFileSync(join(r.data, 'fill-plans', again, '1.json'), JSON.stringify({ fields: [{ label: 'First name' }], url: `${clean}/apply` }));
    writeFileSync(join(r.data, 'action-log.tsv'), serializeTsv(HEADER, [{ ts: '2026-12-06T15:00:00.000Z', date: '2026-12-06', session: 's', action: 'apply.submit', target: clean, company: 'Example Robotics', approval: '', detail: `batch=${done};item=1` }]));
    const out = capture();
    const code = await queueMain(['list', '--root', r.root, '--data-dir', r.data, '--today', '2026-12-07'], { out: out.say, now: new Date('2026-12-07T18:00:00Z'), env: { ...process.env, ...ENV }, queue: [] });
    assert.equal(code, 0, out.text());
    assert.doesNotMatch(out.text(), new RegExp(`batch ${again} item 1`), out.text());
  } finally {
    r.cleanup();
  }
});

test('DIF-064 batch approve refuses inside a scheduled run, naming the batch, and logs nothing', async () => {
  const r = makeRoot();
  try {
    const [id] = writeBatches(r.data, { date: '2026-12-07', kind: 'outreach', items: [{ company: 'Example Robotics', target: 'Riley Sample', channel: 'email' }] });
    const out = capture();
    const code = await batchMain(['approve', id, 'send all', '--root', r.root, '--data-dir', r.data], { say: out.say, env: SCHEDULED });
    assert.equal(code, 3);
    assert.match(out.text(), new RegExp(`refused: batch\\.mjs approve never runs inside a scheduled run \\(CAREER_OPS_SCHEDULED=1\\); approvals and sends happen in your own session \\(batch ${id}\\)`));
    assert.equal(existsSync(join(r.data, 'action-log.tsv')), false);
  } finally {
    r.cleanup();
  }
});

test('DIF-064 linkedin-send and mail-send pending and done refuse inside a scheduled run, naming the batch and item, and write no row', async () => {
  const r = makeRoot();
  try {
    for (const [name, main] of [['linkedin-send', linkedinSendMain], ['mail-send', mailSendMain]]) {
      for (const command of ['pending', 'done']) {
        const out = capture();
        const code = await main([command, '--batch-id', 'b-out', '--item', '2', '--root', r.root, '--data-dir', r.data], { say: out.say, env: SCHEDULED, config: {} });
        assert.equal(code, 3, `${name} ${command}`);
        assert.match(out.text(), new RegExp(`${name}\\.mjs ${command} never runs inside a scheduled run .*\\(batch b-out item 2\\)`));
      }
    }
    assert.equal(existsSync(join(r.data, 'action-log.tsv')), false);
  } finally {
    r.cleanup();
  }
});

test('DIF-064 the read runner refuses a non-read item kind in a scheduled run before any browser starts', async () => {
  const r = makeRoot();
  try {
    let spawned = false;
    const res = await readForm({ paths: { root: r.root, dataDir: r.data }, id: 'send:b:1', kind: 'send', url: 'https://example.com/apply', script: '1', say: () => {}, deps: { env: SCHEDULED, spawn: () => { spawned = true; } } });
    assert.deepEqual([res.ok, res.reason], [false, 'scheduled-write-refused']);
    assert.equal(spawned, false);
  } finally {
    r.cleanup();
  }
});

test('DIF-107 approval words that cannot be read throw ApprovalError naming the unparsed part, and batch approve asks again', async () => {
  assert.throws(() => parse('send all but maybe not 3', 5), (err) => err instanceof ApprovalError && err.unparsed === 'maybe not 3');
  assert.throws(() => parse('send 9', 5), (err) => err instanceof ApprovalError && /item 9 is not in this batch of 5/.test(err.message));
  assert.deepEqual(parse('all except 3, 7', 9).items, [1, 2, 4, 5, 6, 8, 9]);
  const r = makeRoot();
  try {
    const [id] = writeBatches(r.data, { date: '2026-12-07', kind: 'outreach', items: [{ company: 'Example Robotics', target: 'Riley Sample', channel: 'email' }] });
    const out = capture();
    const code = await batchMain(['approve', id, 'yes please go', '--root', r.root, '--data-dir', r.data], { say: out.say, env: ENV });
    assert.equal(code, 5, out.text());
    assert.match(out.text(), /could not read "yes please go"/);
  } finally {
    r.cleanup();
  }
});

test('ISS-13 probe: session-fill resume renames the upload in plan.uploads, so the gate upload row is ok', () => {
  const r = makeRoot();
  try {
    writeFileSync(join(r.root, 'config', 'profile.yml'), 'candidate:\n  full_name: Jordan Testwell\n');
    const pdf = join(r.root, 'tailored.pdf');
    writeFileSync(pdf, '%PDF-1.4');
    const [b_res] = writeBatches(r.data, { date: '2026-12-08', kind: 'apply', items: [{ company: 'Example Robotics', role: 'Intern', link: 'https://example.com/apply' }] });
    const dir = join(r.data, 'fill-plans', b_res);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '1.json'), JSON.stringify({ url: 'https://example.com/apply', company: 'Example Robotics', resume: pdf, fields: [{ selector: '#resume', label: 'Resume', type: 'file', slot: 'resume' }], uploads: [{ selector: '#resume', path: pdf }] }));
    const out = capture();
    const code = resumeItem({ paths: { root: r.root, dataDir: r.data, configDir: join(r.root, 'config') }, batchId: b_res, item: 1, say: out.say });
    assert.equal(code, 0, out.text());
    const plan = JSON.parse(readFileSync(join(dir, '1.json'), 'utf8'));
    assert.equal(plan.uploads[0].path.endsWith('Jordan_Testwell_resume.pdf'), true, JSON.stringify(plan.uploads));
    const res = compareRead(plan, { url: 'https://example.com/apply', fields: [{ selector: '#resume', label: 'Resume', type: 'file', files: ['Jordan_Testwell_resume.pdf'] }] });
    assert.deepEqual(res.rows.map((x) => x.status), ['ok']);
  } finally {
    r.cleanup();
  }
});

test('ISS-20 probe: leftovers lists a required field that has no label by its selector', async () => {
  const r = makeRoot();
  try {
    const [b_left] = writeBatches(r.data, { date: '2026-12-08', kind: 'apply', items: [{ company: 'Example Robotics', role: 'Intern', link: 'https://example.com/apply' }] });
    const dir = join(r.data, 'fill-plans', b_left);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '1.json'), JSON.stringify({ url: 'https://example.com/apply', company: 'Example Robotics', fields: [{ selector: '#q_77', type: 'text', required: true }] }));
    const out = capture();
    const code = await sessionFillMain(['leftovers', '--batch-id', b_left, '--item', '1', '--root', r.root, '--data-dir', r.data], { say: out.say });
    assert.equal(code, 0, out.text());
    assert.match(out.text(), /#q_77/);
  } finally {
    r.cleanup();
  }
});

test('DIF-067 a user answer recorded in the session carries the day it was given', async () => {
  const r = makeRoot();
  try {
    writeFileSync(join(r.root, 'config', 'profile.yml'), 'candidate:\n  full_name: Jordan Testwell\n');
    const [b_ans] = writeBatches(r.data, { date: '2026-12-08', kind: 'apply', items: [{ company: 'Example Robotics', role: 'Intern', link: 'https://example.com/apply' }] });
    const dir = join(r.data, 'fill-plans', b_ans);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '1.json'), JSON.stringify({ url: 'https://example.com/apply', company: 'Example Robotics', fields: [{ selector: '#city', label: 'Preferred office city', type: 'text' }] }));
    const input = join(r.root, 'answer.json');
    writeFileSync(input, JSON.stringify({ field: '#city', value: 'Chicago' }));
    const out = capture();
    const code = await sessionFillMain(['answer', '--batch-id', b_ans, '--item', '1', '--input', input, '--source', 'user', '--root', r.root, '--data-dir', r.data], { say: out.say, now: () => '2026-12-08T15:00:00.000Z' });
    assert.equal(code, 0, out.text());
    const field = JSON.parse(readFileSync(join(dir, '1.json'), 'utf8')).fields[0];
    assert.deepEqual([field.value, field.source, field.at], ['Chicago', 'user', '2026-12-08']);
  } finally {
    r.cleanup();
  }
});

test('WALK-09 pack run.md carries the Session form read section every mode reference resolves to', () => {
  const run = mode('run.md');
  assert.match(run, /^## Session form read$/m);
  assert.match(run, /It only reads: it never types, clicks or navigates\./);
  // Fix 3: a queue item's read is saved under the posting URL (the key fill-plan and formRows look up), not the form address.
  assert.match(run, /node student\/scripts\/session-fill\.mjs import-read --read <file> --url '<posting URL>'/);
  for (const name of ['apply-loop.md', 'browser-queue.md']) {
    for (const m of mode(name).matchAll(/session form read[^\n]{0,20}/gi)) assert.match(m[0], /`modes\/run\.md`/, `${name}: ${m[0]}`);
  }
});

test('DIF-069 apply-loop.md says a rule answers only a question about the posting\'s own company', () => {
  assert.match(mode('apply-loop.md'), /A rule answers only a question about the posting's own company; one about another organization, agency or technology is asked\./);
});

test('DIF-075 browser-queue.md tells the session to read a review row\'s job text itself before resolving it', () => {
  assert.match(mode('browser-queue.md'), /A `review` row is a job text that addressed the AI: read it yourself before resolving it\./);
});

test('DIF-076 daily-run.md never writes the student\'s own files', () => {
  assert.match(mode('daily-run.md'), /Never write `cv\.md`, `config\/profile\.yml`, `config\/student\.yml`, `modes\/_custom\.md`, `modes\/_brief\.md`, `portals\.yml` or other files the student owns from this run; the student changes them by hand or in a session\./);
});

test('ISS-24 a filled field the plan lacks is EXTRA and blocks a clean table; a required consent box ticked is grounded only by plan.consents', () => {
  const plan = { fields: [{ selector: '#first', label: 'First name', value: 'Jordan' }] };
  const read = (extra) => ({ url: 'https://jobs.lever.co/example/abc/apply', fields: [{ selector: '#first', label: 'First name', value: 'Jordan' }, ...extra] });
  const injected = compareRead(plan, read([{ selector: '#note', label: 'Anything else?', value: 'typed by someone else' }]));
  assert.equal(injected.rows.find((r) => r.label === 'Anything else?').status, 'EXTRA');
  assert.equal(injected.ok, false);
  const consent = compareRead(plan, read([{ selector: '#agree', label: 'I agree to the privacy policy', type: 'checkbox', checked: true, required: true, value: 'on' }]));
  assert.equal(consent.rows.find((r) => r.label === 'I agree to the privacy policy').status, 'CHECK: consent box not approved by the student; ask them');
  assert.equal(consent.ok, false);
  const approved = compareRead({ ...plan, consents: [{ selector: '#agree', label: 'I agree to the privacy policy' }] }, read([{ selector: '#agree', label: 'I agree to the privacy policy', type: 'checkbox', checked: true, required: true, value: 'on' }]));
  assert.equal(approved.rows.find((r) => r.label === 'I agree to the privacy policy').status, 'consent, ticked');
  assert.equal(approved.ok, true);
  // A required box that certifies a protected status (ITAR, U.S. person) is not grounded by its consent wording.
  const itar = compareRead(plan, read([{ selector: '#itar', label: 'I certify that I am a U.S. person under ITAR*', type: 'checkbox', checked: true, required: true, value: 'on' }]));
  assert.equal(itar.rows.find((r) => r.label === 'I certify that I am a U.S. person under ITAR*').status, 'EXTRA');
  assert.equal(itar.ok, false);
  // A plan.consents entry does not ground an attestation box (it would skip field resolution); a plan field row with a
  // value grounds it like any planned field.
  const itarBox = { selector: '#itar', label: 'I certify that I am a U.S. person under ITAR*', type: 'checkbox', checked: true, required: true, value: 'on' };
  const itarListed = compareRead({ ...plan, consents: [{ selector: '#itar' }] }, read([itarBox]));
  assert.equal(itarListed.rows.find((r) => r.label === itarBox.label).status, 'EXTRA', 'a plan.consents entry does not ground an attestation');
  assert.equal(itarListed.ok, false, 'a plan.consents entry does not ground an attestation');
  const itarPlanned = compareRead({ fields: [...plan.fields, { selector: '#itar', label: itarBox.label, kind: 'checkbox', value: 'Yes' }] }, read([itarBox]));
  assert.equal(itarPlanned.rows.find((r) => r.label === itarBox.label).status, 'ok');
  assert.equal(itarPlanned.ok, true, 'a plan field row with a value grounds it');
  // A box that certifies a fact about the student (citizenship, work authorization, age, a record) is a legal attestation,
  // never grounded by its wording alone.
  for (const label of ['I certify that I am a U.S. citizen*', 'I certify I am legally authorized to work in the United States without sponsorship', 'I acknowledge I will not require visa sponsorship', 'I certify that I am a permanent resident or green card holder', 'I certify I am over 18', 'I certify I have no criminal convictions', 'I certify that the information I provided is true and complete', 'I certify that I am eligible to work in the United States and have read the privacy notice', 'I confirm I have the right to work in the UK and agree to the data processing terms']) {
    const r = compareRead(plan, read([{ selector: '#att', label, type: 'checkbox', checked: true, required: true, value: 'on' }]));
    assert.equal(r.rows.find((x) => x.label === label).status, 'EXTRA', label);
    assert.equal(r.ok, false, label);
  }
  const notice = { selector: '#n', label: 'I acknowledge that I have read the applicant privacy notice', type: 'checkbox', checked: true, required: true, value: 'on' };
  assert.equal(compareRead(plan, read([notice])).ok, false, 'a notice box nobody approved is not grounded');
  assert.equal(compareRead({ ...plan, consents: [{ selector: '#n' }] }, read([notice])).ok, true, 'agreeing to an approved notice is grounded');
  const listed = compareRead({ ...plan, consents: [{ selector: '#terms' }] }, read([{ selector: '#terms', label: 'Terms', type: 'checkbox', checked: true, value: 'on' }]));
  assert.equal(listed.rows.find((r) => r.label === 'Terms').status, 'consent, ticked');
  assert.equal(listed.ok, true);
});

test('ISS-42 apply-loop.md asks an uncovered field in this form\'s one message, not a batch-wide list', () => {
  const md = mode('apply-loop.md');
  assert.match(md, /a field the plan left blank is asked in this form's one message \(below\), never guessed/);
  assert.doesNotMatch(md, /one list of unanswered fields shown with the batch/);
});

test('DIF-058 a host field name is matched as written, and resume and cover file slots are found from labels', () => {
  assert.equal(mapField({ name: '_systemfield_email', label: 'Contact' }, { ats: 'ashby' }).key, 'candidate.email');
  assert.equal(mapField({ type: 'file', label: 'Resume/CV (PDF)' }, { ats: 'lever' }).slot, 'resume');
  assert.equal(mapField({ type: 'file', label: 'Cover Letter (optional)' }, { ats: 'lever' }).slot, 'cover');
  assert.equal(mapField({ type: 'file', label: 'Letter of recommendation' }, { ats: 'lever' }).slot, null);
});

test('DIF-060 DIF-062 the batch page links the field table and screenshot, keeps numbers fixed and lists kept-out items', () => {
  const r = makeRoot();
  try {
    const link = (n) => `https://boards.greenhouse.io/examplerobotics/jobs/${7100 + n}`;
    const item = (n) => ({ company: `Example Co ${n}`, role: 'Data Intern', score: 4, preview: 'Fake.', link: link(n), fields: `fill-plans/x/${n}.fields.md` });
    const [id] = writeBatches(r.data, { date: '2026-12-08', kind: 'apply', items: [item(1), item(2)], flags: [{ company: 'Sample Labs', role: 'Intern', fault: 'no job text' }] });
    addFinishYourself(r.data, id, { company: 'Example Co 1', role: 'Data Intern', link: link(1), reason: 'CAPTCHA' });
    const page = renderBatch(readBatch(r.data, id));
    assert.match(page, /^1\. Example Co 1/m);
    assert.match(page, /^2\. Example Co 2/m);
    assert.match(page, /finish yourself \(CAPTCHA\); never submitted for you/);
    assert.match(page, /fields: fill-plans\/x\/2\.fields\.md \| screenshot: none yet/);
    assert.match(page, /## Kept out of this batch\n\n- Sample Labs \| Intern \| no job text/);
  } finally {
    r.cleanup();
  }
});

test('DIF-061 a verdict key that names two open rows is refused, both rows named and left unchanged', () => {
  const url = 'https://example.com/jobs/dup';
  const text = pipelineText({ pending: [line(url, 'Example Robotics', 'Intern A')], flagged: [line(url, 'Example Robotics', 'Intern B', 'Remote', 'flag=needs-url')] });
  const doc = parsePipeline(text);
  const said = [];
  const counts = applyVerdicts(doc, parseResults(`TRIAGE: EXPIRED | ${url} | 0.0 | gone`), { today: '2026-12-08', say: (l) => said.push(l) });
  assert.equal(counts.refused, 1);
  assert.equal(counts.EXPIRED, 0);
  assert.equal(counts.notFound, 0);
  assert.deepEqual(said, [`apply-triage: refused ${url}: it names 2 open rows (Example Robotics / Intern A; Example Robotics / Intern B); both left unchanged`]);
  assert.equal(serializePipeline(doc), text);
  assert.equal(rowsOf(serializePipeline(doc), 'Skipped').length, 0);
});

test('DIF-065 a third apply.pending to one company in a day is refused by the per-company cap under the lock', async () => {
  const two = [1, 2].map((n) => row({ ts: at(DAY, 9, n), action: 'apply.pending', company: 'Example Robotics', approval: 'submit it', detail: `batch=b-p;item=${n};go=1` }));
  const p = await makePack({ rows: two });
  try {
    const res = run(p, ['log', 'apply.pending', '--batch-id', 'b-p', '--item', '3', '--company', 'Example Robotics', '--approval', 'submit it', '--go']);
    assert.equal(res.code, 3, res.stdout);
    assert.match(res.stdout, /submits to Example Robotics today: 2 of 2/);
    assert.equal((await readLog(p)).filter((r) => r.action === 'apply.pending').length, 2);
  } finally {
    p.cleanup();
  }
});

test('DIF-067 saving a rule prints only the rule name, never the value', async () => {
  const r = sessionRoot();
  try {
    assert.equal(await r.run(['rule', 'heard_about', 'LinkedIn', '--yes', '--question', 'How did you hear about this job?']), 0);
    assert.equal(r.lines.at(-1), 'session-fill: saved rule heard_about');
    assert.doesNotMatch(r.lines.join('\n'), /LinkedIn/);
  } finally {
    r.cleanup();
  }
});

test('DIF-064 browser-queue begin inside a scheduled run names the item it refused', async () => {
  const r = makeRoot();
  try {
    const out = capture();
    const code = await queueMain(['begin', 'linkedin-fresh', '--root', r.root, '--data-dir', r.data, '--today', '2026-12-07'], { out: out.say, now: new Date('2026-12-07T18:00:00Z'), env: { ...process.env, ...SCHEDULED }, queue: [] });
    assert.equal(code, 3);
    assert.equal(out.text(), 'browser-queue: never runs inside a scheduled run; a live session works the queue (item linkedin-fresh)');
  } finally {
    r.cleanup();
  }
});
