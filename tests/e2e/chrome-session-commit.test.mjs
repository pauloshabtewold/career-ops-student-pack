// A form finished by hand in a session goes out only after chrome.mjs commit and the student's OK (chrome.mjs ok), in a
// real automation Chrome against the local mock ATS. The "session" edits are made over the DevTools port, the way a
// session finishing the form in that tab would. Fake data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gate, openChrome, runChromeCli, stopAll } from '../helpers/chrome-harness.mjs';
import { startMockAts } from '../helpers/mock-ats-server.mjs';
import { PACK_ROOT as W, makeRoot } from '../helpers/script-harness.mjs';
import { addFinishYourself, readBatch, writeBatches, updateBatch } from '../../lib/batch-file.mjs';
import { readActionLog } from '../../lib/action-log.mjs';
import { readState } from '../../scripts/chrome.mjs';
import { planWait } from '../../scripts/autopilot.mjs';
import { attachTo, selectOption, setFileInputFiles, setValue, withBrowser } from '../../lib/cdp.mjs';

const ANSWER = 'A fake cooperative game about trains.';

function prepare(r, url, company) {
  const resume = join(r.root, 'resume-fake.pdf');
  writeFileSync(resume, '%PDF-1.4\n% fake\n%%EOF\n');
  const [id] = writeBatches(r.data, { date: '2026-12-07', kind: 'apply', items: [{ company, role: 'Software Engineering Intern', score: 4.2, preview: 'Fake.', link: url }] });
  const file = join(r.data, 'fill-plans', id, '1.json');
  mkdirSync(join(r.data, 'fill-plans', id), { recursive: true });
  // The code fill knows the basics only; the work authorization, the open question and the letter are left to the session.
  const fields = [
    { selector: '#first_name', label: 'First Name', type: 'text', value: 'Jordan' },
    { selector: '#last_name', label: 'Last Name', type: 'text', value: 'Testwell' },
    { selector: '#email', label: 'Email', type: 'text', value: 'jordan.testwell@example.com' },
    { selector: '#resume', label: 'Resume/CV', type: 'file', value: resume },
  ];
  writeFileSync(file, JSON.stringify({ batchId: id, item: 1, url, link: url, company, role: 'Software Engineering Intern', score: 4.2, formSelector: null, submitSelector: null, fields }));
  updateBatch(r.data, id, (b) => ({ ...b, items: b.items.map((it) => ({ ...it, plan: file })) }));
  const ap = spawnSync(process.execPath, [join(W, 'scripts', 'budget.mjs'), 'log', 'batch.approve', '--batch-id', id, '--items', '1', '--approval', 'approve all', '--root', r.root, '--data-dir', r.data], { cwd: W, encoding: 'utf8' });
  assert.equal(ap.status, 0, ap.stdout + ap.stderr);
  return { id, file };
}

const inTab = (r, url, fn) => withBrowser(readState(r.data).port, async (client) => {
  const page = await attachTo(client, url);
  assert.ok(page, 'the filled form tab is open');
  return fn(client, page.sessionId);
});
const out = (x) => x.stdout + x.stderr;
const cli = (r, args) => runChromeCli(args, { root: r.root, dataDir: r.data });

test('[e2e] session commit: a hand-finished form waits for the OK, refuses a change after it, then goes out with every value', async (t) => {
  const reason = await gate();
  if (reason) return t.skip(reason);
  const r = makeRoot();
  const ats = await startMockAts();
  try {
    const open = await openChrome({ root: r.root, dataDir: r.data });
    if (open.skip) return t.skip(open.skip);
    assert.equal(open.code, 0, out(open));

    await t.test('commit, OK, a refused change, then the submit', async () => {
      const url = `${ats.url}/greenhouse/form?job=41`;
      const { id, file } = prepare(r, url, 'Example Co S');
      const cover = join(r.root, 'Jordan_Testwell_cover_letter.pdf');
      writeFileSync(cover, '%PDF-1.4\n% fake letter\n%%EOF\n');
      assert.equal((await cli(r, ['fill', '--plan', file])).code, 0);
      await inTab(r, url, async (client, s) => {
        assert.equal(await selectOption(client, s, '#work_auth', 'Yes'), true);
        assert.equal(await setValue(client, s, '#question_fav', ANSWER), true);
        await setFileInputFiles(client, s, '#cover_letter', [cover]);
      });
      const committed = await cli(r, ['commit', '--batch-id', id, '--item', '1']);
      assert.equal(committed.code, 0, out(committed));
      console.log(out(committed).trim());
      const p = JSON.parse(readFileSync(file, 'utf8'));
      assert.equal(p.session.changed, true);
      assert.equal(p.fields.find((f) => f.selector === '#question_fav').source, 'session');
      assert.deepEqual(p.sessionUploads.map((u) => u.name), ['Jordan_Testwell_cover_letter.pdf']);
      assert.equal(p.readBack.ok, true);
      assert.ok(p.formSelector && p.submitSelector, 'the submit read is refreshed');
      assert.ok(p.shot && existsSync(p.shot));
      assert.match(planWait(p), /^waits for you: it was finished in a session/);

      const early = await cli(r, ['submit', '--batch-id', id, '--item', '1']);
      assert.equal(early.code, 5, out(early));
      assert.equal((await cli(r, ['ok', '--batch-id', id, '--item', '1', 'not yet'])).code, 3);
      const ok = await cli(r, ['ok', '--batch-id', id, '--item', '1', 'looks good, send it']);
      assert.equal(ok.code, 0, out(ok));
      console.log(out(ok).trim());

      await inTab(r, url, (client, s) => setValue(client, s, '#question_fav', 'Edited after the OK'));
      const changed = await cli(r, ['submit', '--batch-id', id, '--item', '1']);
      assert.equal(changed.code, 3, out(changed));
      assert.match(out(changed), /no longer matches the commit/);
      console.log(out(changed).trim());
      assert.deepEqual(ats.submissions(), []);

      await inTab(r, url, (client, s) => setValue(client, s, '#question_fav', ANSWER));
      const sent = await cli(r, ['submit', '--batch-id', id, '--item', '1']);
      assert.equal(sent.code, 0, out(sent));
      console.log(out(sent).trim());
      const [post] = ats.posted();
      assert.equal(post.job, 41);
      assert.equal(post.fields.work_auth, 'Yes');
      assert.equal(post.fields.question_fav, ANSWER);
      assert.equal(post.files.cover_letter, 'Jordan_Testwell_cover_letter.pdf');
      const actions = (await readActionLog(join(r.data, 'action-log.tsv'))).filter((x) => x.detail.includes(`batch=${id};`)).map((x) => x.action);
      assert.deepEqual(actions, ['batch.approve', 'apply.form_ok', 'apply.pending', 'apply.submit']);
    });

    await t.test('a job parked before any click leaves finish these yourself at commit, then goes out after the OK', async () => {
      const url = `${ats.url}/greenhouse/form?job=43`;
      const { id, file } = prepare(r, url, 'Example Co U');
      // batch.mjs approve records the approved items on the page; a page with them keeps a parked job's line.
      updateBatch(r.data, id, (b) => ({ ...b, approved: { items: [1] } }));
      addFinishYourself(r.data, id, { company: 'Example Co U', role: 'Software Engineering Intern', link: url, reason: 'no submit button found in the form read' });
      assert.equal((await cli(r, ['fill', '--plan', file])).code, 0);
      const parked = await cli(r, ['submit', '--batch-id', id, '--item', '1']);
      assert.equal(parked.code, 3, out(parked));
      await inTab(r, url, async (client, s) => {
        assert.equal(await selectOption(client, s, '#work_auth', 'Yes'), true);
        assert.equal(await setValue(client, s, '#question_fav', ANSWER), true);
      });
      const committed = await cli(r, ['commit', '--batch-id', id, '--item', '1']);
      assert.equal(committed.code, 0, out(committed));
      console.log(out(committed).trim());
      assert.match(out(committed), /left finish these yourself \(no submit button found in the form read\)/);
      assert.deepEqual(readBatch(r.data, id).finishYourself, []);
      assert.equal((await cli(r, ['submit', '--batch-id', id, '--item', '1'])).code, 5);
      assert.equal((await cli(r, ['ok', '--batch-id', id, '--item', '1', 'looks right, send it'])).code, 0);
      const sent = await cli(r, ['submit', '--batch-id', id, '--item', '1']);
      assert.equal(sent.code, 0, out(sent));
      console.log(out(sent).trim());
      assert.ok(ats.posted().some((x) => x.job === 43 && x.fields.question_fav === ANSWER));
    });

    await t.test('a required field left empty in the tab is not committed', async () => {
      const url = `${ats.url}/greenhouse/form?job=42&required=1`;
      const { id, file } = prepare(r, url, 'Example Co T');
      assert.equal((await cli(r, ['fill', '--plan', file])).code, 0);
      const before = readFileSync(file, 'utf8');
      const res = await cli(r, ['commit', '--batch-id', id, '--item', '1']);
      assert.equal(res.code, 5, out(res));
      assert.match(out(res), /required field\(s\) still empty in the tab: School/);
      assert.equal(readFileSync(file, 'utf8'), before);
    });
  } finally {
    await stopAll({ root: r.root, dataDir: r.data });
    await ats.close();
    r.cleanup();
  }
});
