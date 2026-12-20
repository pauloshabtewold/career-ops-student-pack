// lib/shared/page-read-form.mjs: PAGE_READ_FORM_SCRIPT, run in a throwaway headless Chrome (tests/helpers/headless-chrome.mjs,
// a temp profile) on a job-boards.greenhouse.io-style fixture, returns the apply-gate read format (react-select proxy
// skipped, comboboxes labelled with their chosen text, the open menu's options, the shown upload name, one radio entry
// per group, no password and no SSN value) and only reads: no event fires and the DOM does not change. formReadFromPage
// keeps the form shape and drops what the page held. Skips the browser test when no Chrome binary is found. Fake data.
//
// Run:  node --test tests/shared/page-read-form.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PAGE_READ_FORM_SCRIPT, formReadFromPage, pageFillScript, pageReadFormScript } from '../../lib/shared/page-read-form.mjs';
import { compareRead } from '../../scripts/apply-gate.mjs';
import { linkChecksOf } from '../../scripts/session-fill.mjs';
import { evaluate, findChrome, launchArgs, openPage, waitForDevtools, withBrowser } from '../helpers/headless-chrome.mjs';
import { runRead } from '../helpers/fake-dom.mjs';
import { runFill } from '../helpers/page-parts.mjs';

const FIXTURE = fileURLToPath(new URL('../fixtures/page-read/greenhouse-board.html', import.meta.url));
const DIALOG_FIXTURES = ['easy-apply-questions', 'easy-apply-resume', 'easy-apply-step1'].map((name) => fileURLToPath(new URL(`../fixtures/page-read/${name}.html`, import.meta.url)));
const FILL_FIXTURE = fileURLToPath(new URL('../fixtures/page-read/fill-form.html', import.meta.url));
const CHROME = findChrome();

// Signals Chrome's whole process group (the browser, renderer, GPU and utility helpers it started); a group that is
// already gone is fine: ESRCH, or EPERM, which macOS returns for a group whose members have all exited but are not yet
// reaped. The group is this test's own detached Chrome, so EPERM never means another user's process. On Windows, where
// there are no process groups, only the browser process is signalled.
function signalGroup(child, signal) {
  if (process.platform === 'win32') return void child.kill(signal);
  try {
    process.kill(-child.pid, signal);
  } catch (err) {
    if (err.code !== 'ESRCH' && err.code !== 'EPERM') throw err;
  }
}

// Runs fn(run) on a fixture page in a throwaway headless Chrome, where run(expression) evaluates in that page. Chrome
// runs in its own process group, and cleanup stops the whole group and waits for the browser to exit before removing
// the profile: a helper process left running keeps writing into it, and the removal then fails with ENOTEMPTY.
async function inChrome(fixture, fn) {
  const profile = mkdtempSync(join(tmpdir(), 'pack-page-read-'));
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

// Reads the fixture: { read, before, after } with the page's event and mutation counts.
const readFixture = () => inChrome(FIXTURE, async (run) => {
  const probe = '({ mutations: window.__mutations, html: document.documentElement.outerHTML, active: document.activeElement && document.activeElement.tagName, events: window.__events })';
  const before = await run(probe);
  const read = await run(PAGE_READ_FORM_SCRIPT);
  const after = await run(probe);
  return { read, before, after };
});

test('the page read returns the read format on a Greenhouse-style form and only reads', { skip: !CHROME && 'no Chrome binary found' }, async () => {
  const { read, before, after } = await readFixture();
  assert.deepEqual(after.events, [], 'no event fired');
  assert.equal(after.mutations, before.mutations, 'no DOM change');
  assert.equal(after.html, before.html);
  assert.equal(after.active, before.active, 'focus did not move');
  assert.equal(read.submitText, 'Submit application');
  assert.equal(read.form, '#application-form');
  assert.ok(read.submit);
  const by = Object.fromEntries(read.fields.map((f) => [f.id || f.name, f]));
  assert.deepEqual(Object.keys(by), ['first_name', 'email', 'start_term', 'question_1', 'question_2', 'resume', 'cover_letter', 'sponsorship', 'ssn', 'consent', 'linkedin', 'portfolio', 'why'], 'proxies and the password box are not listed');
  assert.deepEqual([by.question_1.type, by.question_1.label, by.question_1.text, by.question_1.required], ['combobox', 'Are you legally authorized to work in the United States?*', 'Yes', true]);
  assert.deepEqual([by.question_2.label, by.question_2.options], ['How did you hear about this job?', ['LinkedIn', 'Indeed', 'Employee Referral']]);
  assert.deepEqual([by.start_term.text, by.start_term.options], ['Summer 2027', ['Summer 2027', 'Fall 2027']]);
  assert.deepEqual(by.resume.files, ['Jordan_Testwell_resume.pdf'], 'the name the upload widget shows');
  assert.deepEqual([by.sponsorship.type, by.sponsorship.text, by.sponsorship.options], ['radio', 'No', ['Yes', 'No']]);
  assert.equal(by.ssn.value, '', 'an SSN box never carries its value');
  assert.equal(JSON.stringify(read).includes('fixture-only'), false, 'no password value');
});

test('the page read returns no URL: the hostname only, [link] in labels, and kind url with present for a link value', { skip: !CHROME && 'no Chrome binary found' }, async () => {
  const { read } = await readFixture();
  assert.equal('url' in read, false, 'no page address');
  assert.equal(read.host, '', 'a file:// page has no hostname');
  const json = JSON.stringify(read);
  for (const bit of ['http', 'www.', 'linkedin.com/', 'file:', 'page-read/']) assert.equal(json.includes(bit), false, `no ${bit} in the read`);
  const by = Object.fromEntries(read.fields.map((f) => [f.id || f.name, f]));
  assert.deepEqual([by.linkedin.label, by.linkedin.value, by.linkedin.kind, by.linkedin.present], ['LinkedIn Profile (see [link])', '', 'url', true]);
  assert.deepEqual([by.portfolio.value, by.portfolio.kind, by.portfolio.present], ['', 'url', false], 'an empty url box says only that it is empty');
  assert.equal(by.first_name.value, 'Jordan', 'plain values are still read back');
});

test('formReadFromPage keeps the form shape, drops what the page held and refuses what is not a page read', () => {
  const { read, problems } = formReadFromPage({ url: 'https://example.com/apply', form: '#f', submit: '#go', submitText: ' Submit ', fields: [
    { selector: '#a', label: 'Email', type: 'EMAIL', required: true, value: 'x@example.com', maxlength: 80 },
    { selector: '#b', label: 'Pick', type: 'combobox', text: 'Yes', options: ['Yes', ' No ', ''] },
    { label: 'No selector' },
  ] });
  assert.deepEqual(read, { url: 'https://example.com/apply', form: '#f', submit: '#go', submitText: 'Submit', fields: [
    { selector: '#a', label: 'Email', name: '', id: '', type: 'email', required: true, maxlength: 80 },
    { selector: '#b', label: 'Pick', name: '', id: '', type: 'combobox', required: false, options: ['Yes', 'No'] },
  ] });
  assert.deepEqual(problems, ['left out a field with no selector ("No selector")']);
  assert.equal(formReadFromPage({ fields: [], submit: '#go' }).read, undefined);
  assert.equal(formReadFromPage([]).read, undefined);
  assert.equal(formReadFromPage({ fields: [{ selector: '#a' }], submit: '#go' }).read.submit, null, 'a submit with no label is not kept');
});

test('the code-first fill sets plain fields, clicks only checkbox and radio inputs, skips pickers, files, passwords and read-only boxes, and never submits', { skip: !CHROME && 'no Chrome binary found' }, async () => {
  const plan = [
    { label: 'First Name', selector: '#first_name', type: 'text', value: 'Jordan' },
    { label: 'Why Example Robotics?', selector: '#why', type: 'textarea', value: 'Route planning.' },
    { label: 'Start term', selector: '#start_term', type: 'select-one', value: 'Fall 2027' },
    { label: 'Will you require sponsorship?', selector: '#sp_yes', type: 'radio', value: 'No' },
    { label: 'I acknowledge the privacy notice', selector: '#privacy', type: 'checkbox', value: 'accept' },
    { label: 'I consent to the collection of my demographic data', selector: '#react_box', type: 'checkbox', value: 'Yes' },
    { label: 'Requisition', selector: '#locked', type: 'text', value: 'R-2' },
    { label: 'How did you hear about this job?', selector: '#question_2', type: 'combobox', value: 'LinkedIn' },
    { label: 'Resume', selector: '#resume', type: 'file', value: '/tmp/Jordan_Testwell_resume.pdf' },
    { label: 'Password', selector: '#pw', type: 'text', value: 'fixture-only' },
  ];
  const { out, state } = await inChrome(FILL_FIXTURE, async (run) => ({
    out: await runFill(run, pageFillScript(plan)),
    state: await run('({ first: first_name.value, why: why.value, term: start_term.value, no: sp_no.checked, privacy: privacy.checked, locked: locked.value, q2: question_2.value, pw: pw.value, clicks: window.__clicks, clicked: window.__clicked, react: window.__reactBox, hash: location.hash, submits: window.__submits })'),
  }));
  assert.deepEqual(out.filled, ['First Name', 'Why Example Robotics?', 'Start term', 'Will you require sponsorship?', 'I acknowledge the privacy notice', 'I consent to the collection of my demographic data']);
  assert.deepEqual(out.skipped.map((x) => x.label), ['Requisition', 'How did you hear about this job?', 'Resume', 'Password']);
  assert.equal(JSON.stringify(out).includes('Jordan'), false, 'no value in the output');
  assert.deepEqual([state.first, state.why, state.term, state.no, state.privacy], ['Jordan', 'Route planning.', 'f27', true, true]);
  assert.deepEqual([state.locked, state.q2, state.pw], ['R-1', '', ''], 'skipped fields are untouched');
  assert.deepEqual(state.clicked, ['INPUT:radio', 'INPUT:checkbox', 'INPUT:checkbox'], 'only the radio and the two checkboxes were clicked');
  assert.equal(state.clicks, 3);
  assert.equal(state.react, true, 'a click-driven (React-style) checkbox state took the change');
  assert.equal(state.hash, '', 'the link inside the consent label was not followed');
  assert.equal(state.submits, 0, 'the form was never submitted');
});

test('the read with the plan link checks is accepted by apply-gate record: planned values compare ok, a link compares as a boolean, no URL is output', { skip: !CHROME && 'no Chrome binary found' }, async () => {
  const checks = [{ selector: '#linkedin', value: 'https://www.linkedin.com/in/jordan-testwell/' }, { selector: '#portfolio', value: 'https://jordan.example/' }];
  const read = await inChrome(FIXTURE, (run) => run(pageReadFormScript(checks)));
  assert.equal(JSON.stringify(read).includes('http'), false, 'the read output holds no URL');
  const by = Object.fromEntries(read.fields.map((f) => [f.id || f.name, f]));
  assert.deepEqual([by.linkedin.kind, by.linkedin.matches, by.portfolio.matches], ['url', true, false], 'scheme, www. and a trailing slash are ignored; an empty box does not match');
  const plan = { fields: [
    { label: 'First Name', selector: '#first_name', type: 'text', value: 'Jordan' },
    { label: 'Start term', selector: '#start_term', type: 'select', value: 'Summer 2027' },
    { label: 'Are you legally authorized to work in the United States?*', selector: '#question_1', type: 'combobox', value: 'Yes' },
    { label: 'Will you now or in the future require sponsorship?*', selector: '#sp_no', type: 'radio', value: 'No' },
    { label: 'LinkedIn Profile', selector: '#linkedin', type: 'text', value: 'https://www.linkedin.com/in/jordan-testwell/' },
    { label: 'Resume/CV', selector: '#resume', type: 'file', value: '/tmp/out/Jordan_Testwell_resume.pdf' },
  ] };
  // The session adds the tab address from the tab list, as apply-gate record asks.
  const { rows } = compareRead(plan, { url: 'https://job-boards.greenhouse.io/examplerobotics/jobs/7001', fields: read.fields });
  const planned = rows.filter((r) => plan.fields.some((f) => f.label === r.label));
  assert.deepEqual(planned.map((r) => [r.label, r.status]), plan.fields.map((f) => [f.label, 'ok']), JSON.stringify(rows));
  assert.equal(planned.find((r) => r.label === 'LinkedIn Profile').page, 'matches');
  assert.equal(by.question_1.value, 'Yes', 'a react-select combobox reads its chosen option as its value');
  // A required combobox the session picked by hand, with no plan row, is a filled field, not a required one left empty.
  const handPicked = compareRead({ fields: plan.fields.filter((f) => f.selector !== '#question_1') }, { url: 'https://job-boards.greenhouse.io/examplerobotics/jobs/7001', fields: read.fields });
  assert.equal(handPicked.empty.includes('Are you legally authorized to work in the United States?*'), false, JSON.stringify(handPicked.empty));
  // ISS-24: the hand-picked answer has no plan row, so it is EXTRA and the table is not clean until it is in the plan.
  assert.deepEqual(handPicked.rows.find((r) => r.label === 'Are you legally authorized to work in the United States?*')?.status, 'EXTRA');
  assert.equal(handPicked.ok, false);
});

// APPLY-17 (review 2026-12-09): a text answer with a URL inside is blanked by the read like a link, so session-fill gives
// it a check and the read says whether the box still holds the planned text.
test('APPLY-17 a textarea holding text with a URL reads as a boolean match against the plan and passes the gate', { skip: !CHROME && 'no Chrome binary found' }, async () => {
  const answer = 'See https://jordan.example.dev/projects for samples of my robotics work.';
  const dir = mkdtempSync(join(tmpdir(), 'pack-page-read-17-'));
  try {
    const page = (value) => {
      const file = join(dir, `${value.length}.html`);
      writeFileSync(file, `<!doctype html><form id="f"><label for="name">Full name</label><input id="name" value="Jordan Testwell"><label for="extra">Anything else?</label><textarea id="extra">${value}</textarea><button type="submit">Submit</button></form>`);
      return file;
    };
    const plan = { fields: [{ label: 'Anything else?', selector: '#extra', type: 'textarea', value: answer }, { label: 'Full name', selector: '#name', type: 'text', value: 'Jordan Testwell' }] };
    const checks = linkChecksOf(plan);
    const read = await inChrome(page(answer), (run) => run(pageReadFormScript(checks)));
    const extra = read.fields.find((f) => f.selector === '#extra');
    assert.deepEqual([extra.value, extra.kind, extra.matches], ['', 'url', true], 'the read returns no URL, only whether it matches');
    assert.equal(compareRead(plan, { url: 'https://boards.greenhouse.io/x/jobs/1', fields: read.fields }).ok, true);
    const other = await inChrome(page('See https://someone-else.example.dev for samples.'), (run) => run(pageReadFormScript(checks)));
    assert.equal(compareRead(plan, { url: 'x', fields: other.fields }).ok, false, 'a different text still fails');
    // A planned value past the 2000-character check cap (a pasted letter with a portfolio URL) is checked by its prefix.
    const letter = `Dear team, my portfolio is https://jordan.example.dev/projects. ${'I build test rigs for small robots. '.repeat(70)}Jordan Testwell`;
    assert.ok(letter.length > 2000);
    const long = { fields: [{ label: 'Cover letter', selector: '#extra', type: 'textarea', value: letter }, plan.fields[1]] };
    const longRead = await inChrome(page(letter), (run) => run(pageReadFormScript(linkChecksOf(long))));
    assert.equal(compareRead(long, { url: 'x', fields: longRead.fields }).ok, true, JSON.stringify(compareRead(long, { url: 'x', fields: longRead.fields }).rows));
    const longOther = await inChrome(page(letter.replace('jordan.example.dev', 'someone-else.example.dev')), (run) => run(pageReadFormScript(linkChecksOf(long))));
    assert.equal(compareRead(long, { url: 'x', fields: longOther.fields }).ok, false, 'a long letter with another URL still fails');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// APPLY-04 / APPLY-05 (review 2026-12-08): only the secret itself is blanked, and a blanked secret says whether it holds
// anything, so the gate can tell a hand-off the student filled from an empty one.
test('APPLY-04 the read keeps a question that names passport or bank and marks a blanked secret as filled or not', { skip: !CHROME && 'no Chrome binary found' }, async () => {
  const read = await inChrome(fileURLToPath(new URL('../fixtures/page-read/secret-fields.html', import.meta.url)), (run) => run(PAGE_READ_FORM_SCRIPT));
  const by = Object.fromEntries(read.fields.map((f) => [f.id, f]));
  assert.deepEqual([by.pp.text, by.bank.value], ['Yes', 'No'], 'a question that names the word keeps its answer');
  assert.deepEqual([by.ssn.value, by.ssn.secret, by.ssn.present], ['', true, true], 'a filled secret says only that it is filled');
  assert.deepEqual([by.ppn.value, by.ppn.secret, by.ppn.present], ['', true, false]);
  for (const id of ['rt', 'rtn', 'brt', 'sw']) assert.deepEqual([by[id].value, by[id].secret, by[id].present], ['', true, true], `bank field ${by[id].label} is blanked`);
  assert.deepEqual([by.lang.value, by.net.value], ['3', 'Yes'], 'Swift the language and network routing are ordinary questions');
  assert.equal(JSON.stringify(read).includes('FAKE'), false, 'the secret value never leaves the page');
});

// page-read-pickers.test.mjs runs these fixtures in a fake DOM; this is the same read in a real page.
test('a typeahead that keeps its answer in the input, a react-select and a standalone listbox read with their chosen option', { skip: !CHROME && 'no Chrome binary found' }, async () => {
  const answers = async (name) => {
    const read = await inChrome(fileURLToPath(new URL(`../fixtures/page-read/${name}.html`, import.meta.url)), (run) => run(PAGE_READ_FORM_SCRIPT));
    return read.fields.map((f) => [f.label, f.type, f.value]);
  };
  assert.deepEqual(await answers('pickers-input-combobox'), [
    ['Which office would you prefer? *', 'combobox', 'Austin office'],
    ['Which team? *', 'combobox', ''],
    ['Preferred city? *', 'combobox', ''],
    ['Location *', 'combobox', 'Testville, Region'],
  ]);
  assert.deepEqual(await answers('pickers-react-select'), [
    ['Which office would you prefer? *', 'combobox', 'Remote'],
    ['Which team? *', 'combobox', ''],
  ]);
  assert.deepEqual(await answers('pickers-menus'), [
    ['Sponsor *', 'combobox', ''],
    ['Loading city *', 'combobox', ''],
    ['Keep two ids *', 'combobox', 'Alpha'],
    ['Keep closed menu *', 'combobox', 'Testville, Region'],
    ['Keep named menu *', 'combobox', 'Gamma'],
    ['Keep team *', 'select', 'Platform'],
    ['Keep region *', 'listbox', 'South'],
    ['Passport number *', 'listbox', ''],
  ]);
  assert.deepEqual((await answers('pickers-listbox')).sort(), [
    ['Start month *', 'listbox', 'July'],
    ['Which office would you prefer? *', 'combobox', 'Remote'],
    ['Which shift? *', 'listbox', ''],
    ['Which term would you join? *', 'listbox', 'Summer'],
  ]);
});

test('an application modal with no form reads and fills in a real browser as in the fake DOM', { skip: !CHROME && 'no Chrome binary found' }, async () => {
  const [questions, resume, step1] = DIALOG_FIXTURES;
  const evenings = 'Can you work evenings at the harbor site?*';
  const { before, filled, after } = await inChrome(questions, async (run) => ({
    before: await run(PAGE_READ_FORM_SCRIPT),
    filled: await runFill(run, pageFillScript([{ label: evenings, selector: '#q1-a', kind: 'radio', value: 'No' }])),
    after: await run(PAGE_READ_FORM_SCRIPT),
  }));
  assert.deepEqual(before.fields.map((f) => [f.label, f.options, f.text]), [[evenings, ['Yes', 'No'], ''], ['Do you hold a forklift permit?*', ['Yes', 'No'], 'No'], ['Which shift suits you best?*', ['Day', 'Night'], '']]);
  assert.deepEqual([before.form, before.submit], ['#dlg', null]);
  assert.deepEqual(filled, { filled: [evenings], skipped: [] });
  assert.equal(after.fields[0].text, 'No');
  const upload = await inChrome(resume, (run) => run(PAGE_READ_FORM_SCRIPT));
  assert.deepEqual(upload.fields.map((f) => [f.type, f.text, f.parked]), [['radio', 'robin-sample-harbor.pdf', undefined], ['file', '', 'batch-a#1']]);
  const contact = await inChrome(step1, (run) => run(PAGE_READ_FORM_SCRIPT));
  assert.deepEqual(contact.fields.map((f) => f.label), ['Given name*', 'Family name*', 'Phone number', 'City you live in*']);
});

// The checkbox groups, the cut list and the link digest on one page, read in the fake DOM and in a real browser: the same
// fixture and the same expectations.
const GROUPS_PAGE = `<!doctype html><html><body><form id="news"><input type="checkbox" id="n0" name="hobby" value="News" required><label for="n0">News</label></form>
<form id="f"><label for="li">LinkedIn Profile</label><input id="li" type="text" value="https://www.linkedin.com/in/jordan-testwell/">
<div class="field"><div class="label">Which days can you work? *</div><div><input type="checkbox" id="d0" name="days" value="Mon"><label for="d0">Monday</label><input type="checkbox" id="d1" name="days" value="Tue"><label for="d1">Tuesday</label></div></div>
<label>Full name *</label><input id="nm" type="text" value="Jordan Testwell"><h4>Hobbies</h4><div><input type="checkbox" id="h0" name="hobby" value="Chess"><label for="h0">Chess</label><input type="checkbox" id="h1" name="hobby" value="Rowing"><label for="h1">Rowing</label></div>
<label for="uni">School</label><select id="uni"><option value="">Select...</option>${Array.from({ length: 201 }, (_, i) => `<option value="s${i}">School ${i}</option>`).join('')}</select>
<button type="submit">Submit application</button></form></body></html>`;
function checkGroupsRead(read) {
  const by = Object.fromEntries(read.fields.map((f) => [f.id, f]));
  assert.deepEqual(Object.keys(by), ['li', 'd0', 'd1', 'nm', 'h0', 'h1', 'uni']);
  assert.deepEqual([by.li.kind, by.li.value, by.li.present, by.li.digest], ['url', '', true, 'c27474e4']);
  for (const id of ['d0', 'd1']) assert.deepEqual([by[id].group, by[id].groupRequired], ['Which days can you work? *', true], id);
  for (const id of ['h0', 'h1']) assert.deepEqual([by[id].group, by[id].groupRequired], ['', false], id);
  assert.deepEqual([by.uni.options.length, by.uni.optionsCut, by.uni.optionCount], [200, true, 201]);
  const plan = { fields: [{ label: 'LinkedIn Profile', selector: '#li', type: 'text', value: 'linkedin.com/in/jordan-testwell' }, { label: 'Full name', selector: '#nm', type: 'text', value: 'Jordan Testwell' }] };
  const res = compareRead(plan, read);
  assert.deepEqual(res.empty, ['Which days can you work? *']);
  assert.deepEqual(res.rows.map((r) => r.status), ['ok', 'ok', 'required, empty']);
}

test('checkbox groups, a cut list and a link digest read as expected in the fake DOM', () => {
  checkGroupsRead(JSON.parse(JSON.stringify(runRead(PAGE_READ_FORM_SCRIPT, GROUPS_PAGE.replace('<!doctype html>', '')))));
});

test('checkbox groups, a cut list and a link digest read the same in a real browser', { skip: !CHROME && 'no Chrome binary found' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pack-page-read-groups-'));
  try {
    const file = join(dir, 'groups.html');
    writeFileSync(file, GROUPS_PAGE);
    checkGroupsRead(await inChrome(file, (run) => run(PAGE_READ_FORM_SCRIPT)));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// Required groups whose question is plain text, whose boxes share no name or are ARIA boxes, and an optional group after
// them: the same page and expectations in the fake DOM and in a real browser.
const PLAIN_GROUPS_PAGE = `<!doctype html><html><body><form id="f"><label>Phone *</label><input id="ph" type="text" value="555-0100">
<div>Which days can you work? <b>*</b><br><label><input type="checkbox" id="d0" name="days"> Monday</label> <label><input type="checkbox" id="d1" name="days"> Tuesday</label></div>
<h4>Which shifts suit you? * (select all that apply)</h4><input type="checkbox" id="s0" name="early"><label for="s0">Early</label><input type="checkbox" id="s1" name="late"><label for="s1">Late</label>
<p>Which tools do you know? *</p><div role="checkbox" aria-checked="false" tabindex="0" id="t0">Drill</div><div role="checkbox" aria-checked="false" tabindex="0" id="t1">Saw</div>
<h4>Hobbies</h4><div><input type="checkbox" id="h0" name="hobby"><label for="h0">Chess</label><input type="checkbox" id="h1" name="hobby"><label for="h1">Rowing</label></div>
<button type="submit">Submit application</button></form></body></html>`;
function checkPlainGroups(read) {
  const by = Object.fromEntries(read.fields.map((f) => [f.id, [f.group, f.groupRequired]]));
  for (const id of ['d0', 'd1']) assert.deepEqual(by[id], ['Which days can you work? *', true], id);
  for (const id of ['s0', 's1']) assert.deepEqual(by[id], ['Which shifts suit you? * (select all that apply)', true], id);
  for (const id of ['t0', 't1']) assert.deepEqual(by[id], ['Which tools do you know? *', true], id);
  for (const id of ['h0', 'h1']) assert.deepEqual(by[id], ['', false], id);
  assert.equal(compareRead({ fields: [] }, read).empty.length, 3);
}

test('plain-text, differently named and ARIA checkbox groups read as required in the fake DOM', () => {
  checkPlainGroups(JSON.parse(JSON.stringify(runRead(PAGE_READ_FORM_SCRIPT, PLAIN_GROUPS_PAGE.replace('<!doctype html>', '')))));
});

test('plain-text, differently named and ARIA checkbox groups read the same in a real browser, which the read leaves unchanged', { skip: !CHROME && 'no Chrome binary found' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pack-page-read-plain-'));
  try {
    const file = join(dir, 'groups.html');
    writeFileSync(file, PLAIN_GROUPS_PAGE);
    const { read, before, after } = await inChrome(file, async (run) => ({ before: await run('document.documentElement.outerHTML'), read: await run(PAGE_READ_FORM_SCRIPT), after: await run('document.documentElement.outerHTML') }));
    checkPlainGroups(read);
    assert.equal(after, before);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
