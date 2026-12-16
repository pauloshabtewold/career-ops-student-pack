// Round 2 (ATS coverage): the page read lists div and button answer widgets with their state (an ARIA radio group, a
// pressed-state yes/no group, an ARIA checkbox and switch, a Workday button dropdown) and the Workday data-automation-id,
// keeps them through formReadFromPage, a required empty widget shows as "required, empty" in the read-back, and the fill
// never clicks one. Runs in a throwaway headless Chrome; skipped when none is found. Fake data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PAGE_READ_FORM_SCRIPT, formReadFromPage, pageFillScript } from '../../lib/shared/page-read-form.mjs';
import { compareRead } from '../../scripts/apply-gate.mjs';
import { evaluate, findChrome, launchArgs, openPage, waitForDevtools, withBrowser } from '../helpers/headless-chrome.mjs';

const FIXTURE = fileURLToPath(new URL('../fixtures/page-read/widgets.html', import.meta.url));
const CHROME = findChrome();

function signalGroup(child, signal) {
  if (process.platform === 'win32') return void child.kill(signal);
  try {
    process.kill(-child.pid, signal);
  } catch (err) {
    if (err.code !== 'ESRCH' && err.code !== 'EPERM') throw err;
  }
}

async function inChrome(fixture, fn) {
  const profile = mkdtempSync(join(tmpdir(), 'pack-page-widgets-'));
  const sandbox = typeof process.getuid === 'function' && process.getuid() === 0 ? ['--no-sandbox'] : [];
  const child = spawn(CHROME, [...launchArgs(profile, { headless: true }), ...sandbox, 'about:blank'], { stdio: 'ignore', detached: process.platform !== 'win32' });
  const exited = new Promise((res) => child.once('exit', res));
  try {
    const { port, ready } = await waitForDevtools(profile, child.pid);
    assert.ok(ready, 'the test Chrome answered on its debugging port');
    return await withBrowser(port, async (client) => {
      const { sessionId } = await openPage(client, pathToFileURL(fixture).href);
      return fn((expression) => evaluate(client, sessionId, expression));
    });
  } finally {
    signalGroup(child, 'SIGTERM');
    await exited;
    signalGroup(child, 'SIGKILL');
    await rm(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}

test('the read lists div and button widgets with their state and the Workday automation id; the fill skips them', { skip: !CHROME && 'no Chrome binary found' }, async () => {
  const { read, fill, clicks } = await inChrome(FIXTURE, async (run) => ({
    read: await run(PAGE_READ_FORM_SCRIPT),
    fill: await run(pageFillScript([{ label: 'Are you 18 or older?*', selector: '#adult_no', kind: 'radio', value: 'No' }, { label: 'Job alerts', selector: '#alerts', kind: 'checkbox', value: 'no' }])),
    clicks: await run('window.__clicks'),
  }));
  const by = Object.fromEntries(read.fields.map((f) => [f.id, f]));
  assert.equal(by.first.automation, 'legalNameSection_firstName formField-legalName');
  assert.deepEqual([by.adult_yes.type, by.adult_yes.widget, by.adult_yes.text, by.adult_yes.checked, by.adult_yes.options, by.adult_yes.required], ['radio', true, 'Yes', true, ['Yes', 'No'], true]);
  assert.equal(by.adult_no, undefined, 'one entry per radio group');
  assert.deepEqual([by.sp_yes.type, by.sp_yes.label, by.sp_yes.checked, by.sp_yes.options], ['radio', 'Will you require visa sponsorship?', false, ['Yes', 'No']]);
  assert.deepEqual([by.terms.type, by.terms.checked, by.terms.required], ['checkbox', false, true]);
  assert.deepEqual([by.alerts.type, by.alerts.checked, by.alerts.value], ['checkbox', true, 'on']);
  assert.deepEqual([by.source.type, by.source.text, by.source.label, by.source.required, by.source.automation], ['select', '', 'How Did You Hear About Us?*', true, 'source--source formField-source']);
  assert.deepEqual([by.country.text, by.country.value], ['United States of America', 'United States of America']);
  assert.equal(fill.filled.length, 0);
  assert.ok(fill.skipped.every((x) => /widget/.test(x.reason)), JSON.stringify(fill.skipped));
  assert.equal(clicks, 0, 'nothing was clicked');
  const kept = formReadFromPage(read).read.fields.find((f) => f.id === 'source');
  assert.deepEqual([kept.widget, kept.automation], [true, 'source--source formField-source']);
  const back = compareRead({ fields: [] }, read);
  assert.ok(back.empty.includes('How Did You Hear About Us?*'), JSON.stringify(back.empty));
  assert.ok(back.empty.includes('I agree to the terms*'), JSON.stringify(back.empty));
});

test('pressed-state buttons of a rich-text toolbar or editor are no answer widgets; a pressed-state yes/no question still is', { skip: !CHROME && 'no Chrome binary found' }, async () => {
  const editor = fileURLToPath(new URL('../fixtures/page-read/widgets-editor.html', import.meta.url));
  const read = await inChrome(editor, (run) => run(PAGE_READ_FORM_SCRIPT));
  const ids = read.fields.map((f) => f.id);
  for (const id of ['tb_bold', 'tb_italic', 'ed_list', 'ed_quote']) assert.ok(!ids.includes(id), `${id} is formatting, not a field: ${JSON.stringify(read.fields)}`);
  const sponsor = read.fields.find((f) => f.id === 'sp_yes');
  assert.deepEqual([sponsor?.type, sponsor?.options], ['radio', ['Yes', 'No']]);
  assert.ok(!read.fields.some((f) => f.widget && /why do you want/i.test(f.label ?? '')), 'no spurious required radio under the open question');
});
