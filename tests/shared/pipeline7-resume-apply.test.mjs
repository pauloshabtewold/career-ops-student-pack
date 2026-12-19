// Pipeline 7 resume and apply (shared modules): the result-verb gate, the XYZ result rule, the project reorder, the
// posting keyword gap note, the letter header, the letter-only prompt and why-us without a tie, canonical question
// keys and the saved-answer fallback, the salary midpoint, frame and shadow reads, and the picker fill. The page
// scripts run in a throwaway headless Chrome on inline fixture pages (tests/helpers/headless-chrome.mjs, a temp
// profile), skipped when no Chrome binary is found. SYNTHETIC FIXTURE: invented person, school and employers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { bankFromCv } from '../../lib/shared/bullet-bank.mjs';
import { checkRewrites, orderAndDrop, tailorPrompt } from '../../lib/shared/resume-tailor.mjs';
import { checkBullet } from '../../lib/shared/locked-facts.mjs';
import { softChecks } from '../../lib/shared/resume-checks.mjs';
import { letterHtml } from '../../lib/shared/app-package.mjs';
import { answerShape, checkAnswer, letterPrompt } from '../../lib/shared/application-writing.mjs';
import { canonicalQuestionKey, findSavedByCanonical, salaryAnswer, savedKeyFits } from '../../lib/shared/form-answers.mjs';
import { pageFillScript, pageReadFormScript } from '../../lib/shared/page-read-form.mjs';
import { evaluate, findChrome, launchArgs, openPage, waitForDevtools, withBrowser } from '../helpers/headless-chrome.mjs';
import { runFill } from '../helpers/page-parts.mjs';

const SOURCE = 'Wrote pytest tests for the Flask API used by 3 lab teams';
const CV = `# Jordan Testwell
jordan.testwell@example.com

## Experience

### Example Robotics \u2014 Springfield
**Software Engineering Intern**
Jun 2025 - Aug 2025
- ${SOURCE}
- Reduced build time by caching wheels in CI

## Projects

- **Widget Tracker** (React)
  - Built a React dashboard that tracks inventory across 4 warehouses

- **Route Planner** (Python)
  - Wrote a Python route planner for campus deliveries

## Skills
Python, SQL, Flask, React
`;
const bank = () => bankFromCv(CV).bullets;
const idOf = (text) => bank().find((b) => b.text === text).id;
const byId = () => new Map(bank().map((b) => [b.id, b]));

test('M-006-AC1 checkRewrites fails a rewrite that adds a result verb the source does not state, with reason outcome-added', () => {
  const id = idOf(SOURCE);
  const res = checkRewrites([{ id, text: 'Cut regressions for 3 lab teams by writing pytest tests' }], byId());
  assert.equal(res.passed.has(id), false, 'the source wording stays');
  assert.equal(res.failed.length, 1);
  assert.ok(res.failed[0].problems.some((p) => /outcome-added/.test(JSON.stringify(p))), JSON.stringify(res.failed[0].problems));
  assert.ok(checkBullet(SOURCE, 'Cut regressions for 3 lab teams by writing pytest tests').problems.some((p) => p.kind === 'outcome-added' && p.value === 'cut'));
});

test('M-006-AC2 a rewrite keeping the source result verb in another inflection passes', () => {
  const source = 'Reduced build time by caching wheels in CI';
  assert.deepEqual(checkBullet(source, 'Reducing build time by caching wheels in CI').problems.filter((p) => p.kind === 'outcome-added'), []);
  const id = idOf(source);
  const res = checkRewrites([{ id, text: 'Reduces build time by caching wheels in CI' }], byId());
  assert.equal(res.failed.length, 0, JSON.stringify(res.failed));
});

test('M-006-AC3 the tailoring prompt requires the result to be one the source bullet states, else lead with the action', () => {
  const prompt = tailorPrompt({ bullets: [{ id: 'b0000000001', entry: 'Example Robotics', text: SOURCE }], posting: 'Testing role.' });
  assert.match(prompt, /result X must be one the source bullet states/);
  assert.match(prompt, /states no result leads with the action/);
});

const sectionOrder = (text) => text.split('\n').filter((l) => /^- \*\*/.test(l)).map((l) => l.replace(/^- \*\*([^*]+)\*\*.*/, '$1'));

test('M-006-AC4 orderAndDrop with moveProjects moves the highest-ranked project entry first inside Projects', () => {
  const ranked = [idOf('Wrote a Python route planner for campus deliveries'), idOf(SOURCE)];
  assert.deepEqual(sectionOrder(orderAndDrop(CV, ranked)), ['Widget Tracker', 'Route Planner'], 'without moveProjects the cv order stays');
  const moved = orderAndDrop(CV, ranked, { moveProjects: true });
  assert.deepEqual(sectionOrder(moved), ['Route Planner', 'Widget Tracker']);
  assert.ok(moved.indexOf('## Projects') < moved.indexOf('Route Planner') && moved.indexOf('Widget Tracker') < moved.indexOf('## Skills'), 'entries stay inside Projects');
});

test('M-006-AC5 softChecks names posting terms absent from the cv in one "add to cv.md if true" note', () => {
  const notes = softChecks(CV, 'Go, gRPC, Kafka and AWS.', {}, { postingTerms: ['Go', 'gRPC', 'Kafka', 'AWS', 'Python'] });
  const gap = notes.filter((n) => /add to cv\.md if true/.test(n));
  assert.equal(gap.length, 1);
  for (const t of ['Go', 'gRPC', 'Kafka', 'AWS']) assert.match(gap[0], new RegExp(`\\b${t}\\b`));
  assert.doesNotMatch(gap[0], /Python/, 'a term the cv names is not listed');
  const many = softChecks(CV, '', {}, { postingTerms: ['A1', 'B2', 'C3', 'D4', 'E5', 'F6', 'G7', 'H8', 'I9', 'J10'] }).find((n) => /add to cv\.md/.test(n));
  assert.equal(many.replace(/^posting asks for /, '').replace(/; add.*$/, '').split(', ').length, 8, 'at most 8 terms');
});

const HEADER = { name: 'Jordan Testwell', email: 'jordan.testwell@example.com', phone: '555-0100', links: ['github.com/example-user'], date: 'December 15, 2026' };

test('M-006-AC6 letterHtml with a header renders name, contact line, date, greeting, body, sign-off and name in order', () => {
  const html = letterHtml('First paragraph.\n\nSecond paragraph.', HEADER);
  const at = (s) => html.indexOf(s);
  const order = ['>Jordan Testwell<', 'jordan.testwell@example.com | 555-0100 | github.com/example-user', 'December 15, 2026', 'Dear Hiring Team,', 'First paragraph.', 'Second paragraph.', 'Sincerely,'];
  order.forEach((s) => assert.ok(at(s) >= 0, s));
  for (let i = 1; i < order.length; i += 1) assert.ok(at(order[i - 1]) < at(order[i]), `${order[i - 1]} before ${order[i]}`);
  assert.ok(html.lastIndexOf('Jordan Testwell') > at('Sincerely,'), 'the name follows the sign-off');
});

test('M-006-AC7 letterHtml with no header renders the body only', () => {
  const html = letterHtml('First paragraph.\n\nSecond paragraph.');
  assert.match(html, /First paragraph\./);
  assert.doesNotMatch(html, /Dear Hiring Team|Sincerely|class="name"|class="date"/);
});

test('M-006-AC8 letterPrompt is letter-only and a why-us answer with a company fact and a bullet-backed contribution passes without a tie', () => {
  const prompt = letterPrompt({ facts: [SOURCE], posting: 'Globex builds route planning software used by 200 delivery fleets.', company: 'Globex', role: 'Intern' });
  assert.match(prompt, /LETTER:/);
  assert.match(prompt, /\{"letter": \[/);
  assert.doesNotMatch(prompt, /"answers"/);
  const posting = 'Globex builds route planning software used by 200 delivery fleets. You will write Python services.';
  const need = { id: 'q1', label: 'Why Globex?', kind: 'why-us', shape: answerShape({ words: 60 }) };
  const text = `Globex builds route planning software used by delivery fleets, which is work I want to join. I wrote pytest tests for the Flask API used by 3 lab teams and would bring that care to your services. ${Array(14).fill('work').join(' ')}`;
  const ctx = { sources: [CV], names: ['Globex', 'Jordan Testwell'], company: 'Globex', role: 'Intern', vocabulary: ['Python', 'Flask', 'pytest'], companyText: posting, ties: [] };
  const res = checkAnswer({ text, company_fact: 'route planning software used by 200 delivery fleets', tie: '' }, need, ctx);
  assert.deepEqual(res.hard, []);
  const noContribution = checkAnswer({ text: `Globex builds route planning software used by delivery fleets. ${Array(30).fill('mission').join(' ')}`, company_fact: 'route planning software used by 200 delivery fleets', tie: '' }, need, ctx);
  assert.ok(noContribution.hard.some((p) => /no contribution drawn from a resume bullet/.test(p)));
});

test('M-006-AC9 canonicalQuestionKey maps two work-authorization wordings to work_auth', () => {
  assert.equal(canonicalQuestionKey('Are you legally authorized to work in the US?'), 'work_auth');
  assert.equal(canonicalQuestionKey('Do you have the right to work in the United States?'), 'work_auth');
});

test('M-006-AC10 canonicalQuestionKey returns null for EEO, protected and per-application questions', () => {
  for (const label of ['What is your gender?', 'Please select your race/ethnicity', 'Are you a protected veteran?', 'Why do you want to work at Globex?', 'Cover letter']) {
    assert.equal(canonicalQuestionKey(label), null, label);
  }
});

test('M-006-AC11 savedKeyFits refuses saved:sponsorship for a field asking about relocation', () => {
  assert.equal(savedKeyFits('sponsorship', 'Are you willing to relocate?'), false);
  assert.equal(savedKeyFits('sponsorship', 'Will you now or in the future require visa sponsorship?'), true);
});

test('M-006-AC12 salaryAnswer returns the posted range midpoint when the posted range starts above the target', () => {
  const comp = { target_range: '$70,000-80,000', currency: 'USD' };
  assert.equal(salaryAnswer(comp, { label: 'Desired salary', type: 'text' }, { posted: { min: 100000, max: 120000, unit: 'year' } }), '$110,000');
});

test('M-006-AC15 findSavedByCanonical returns the saved work-authorization entry for a reworded label', () => {
  const saved = [{ question: 'Are you legally authorized to work in the US?', value: 'Yes' }, { question: 'Are you willing to relocate?', value: 'No' }];
  assert.deepEqual(findSavedByCanonical(saved, 'Do you have the right to work in the United States?'), { question: 'Are you legally authorized to work in the US?', value: 'Yes' });
});

test('M-006-AC16 findSavedByCanonical returns null for two saved entries of one key with different values and for an EEO label', () => {
  const clash = [{ question: 'Are you legally authorized to work in the US?', value: 'Yes' }, { question: 'Do you have work authorization?', value: 'No' }];
  assert.equal(findSavedByCanonical(clash, 'Do you have the right to work in the United States?'), null);
  assert.equal(findSavedByCanonical([{ question: 'What is your gender?', value: 'Decline' }], 'What is your gender?'), null);
});

// ---- page scripts in a throwaway headless Chrome ----
const CHROME = findChrome();

function signalGroup(child, signal) {
  if (process.platform === 'win32') return void child.kill(signal);
  try {
    process.kill(-child.pid, signal);
  } catch (err) {
    if (err.code !== 'ESRCH' && err.code !== 'EPERM') throw err;
  }
}

async function inChrome(html, fn, extraArgs = []) {
  const profile = mkdtempSync(join(tmpdir(), 'pack-p7-page-'));
  const page = join(profile, 'fixture.html');
  writeFileSync(page, html);
  const sandbox = typeof process.getuid === 'function' && process.getuid() === 0 ? ['--no-sandbox'] : [];
  const child = spawn(CHROME, [...launchArgs(profile, { headless: true }), ...sandbox, ...extraArgs, 'about:blank'], { stdio: 'ignore', detached: process.platform !== 'win32' });
  const exited = new Promise((res) => child.once('exit', res));
  try {
    const { port, ready } = await waitForDevtools(profile, child.pid);
    assert.ok(ready, 'the test Chrome answered on its debugging port');
    return await withBrowser(port, async (client) => {
      const { sessionId } = await openPage(client, pathToFileURL(page).href);
      return fn((expression) => evaluate(client, sessionId, expression));
    });
  } finally {
    signalGroup(child, 'SIGTERM');
    await exited;
    signalGroup(child, 'SIGKILL');
    await rm(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}

// A same-origin srcdoc iframe, an open shadow root and a cross-origin frame on a closed local port (no network).
const FRAMES_PAGE = `<!doctype html><html><body><form id="f">
<label for="top_q">Top question</label><input id="top_q" type="text">
<iframe id="same" srcdoc="<label for='inner_q'>Inner question</label><input id='inner_q' type='text'>"></iframe>
<div id="host"></div>
<iframe id="other" src="http://127.0.0.1:9/form"></iframe>
</form><script>
const root = document.getElementById('host').attachShadow({ mode: 'open' });
root.innerHTML = '<input id="shadow_q" type="text" aria-label="Shadow question">';
</script></body></html>`;

test('M-006-AC13 the read walks a same-origin iframe and an open shadow root and lists a cross-origin frame by its host', { skip: !CHROME && 'no Chrome binary found' }, async () => {
  const read = await inChrome(FRAMES_PAGE, async (run) => {
    // Wait for both frames to settle: the srcdoc document is parsed and the refused frame has committed its error page.
    await run(`new Promise((done) => { const t0 = Date.now(); const tick = () => { let crossReady = false; try { crossReady = document.getElementById('other').contentDocument === null; } catch (e) { crossReady = true; } const inner = document.getElementById('same').contentDocument; if ((crossReady && inner && inner.getElementById('inner_q')) || Date.now() - t0 > 5000) done(true); else setTimeout(tick, 50); }; tick(); })`);
    return run(pageReadFormScript([]));
  });
  const by = Object.fromEntries(read.fields.map((f) => [f.label, f]));
  assert.ok(by['Top question'], JSON.stringify(read.fields));
  assert.deepEqual(by['Inner question'].frame, [0]);
  assert.ok(Array.isArray(by['Shadow question'].shadow) && by['Shadow question'].shadow.length === 1, JSON.stringify(by['Shadow question']));
  assert.deepEqual(read.unreadFrames, [{ host: '127.0.0.1', frame: [1] }]);
  assert.equal(JSON.stringify(read).includes('http://127.0.0.1:9/form'), false, 'no URL is returned');
});

// Cross-origin frames that hold no field: a reCAPTCHA frame on google.com, a chat widget, a hidden frame and a frame
// outside the form. Every host resolves to nothing (no network); a visible frame inside the form from another site is
// still unread.
const WIDGET_FRAMES_PAGE = `<!doctype html><html><body>
<iframe id="outside" src="https://forms.example.net/outside" style="width:300px;height:150px"></iframe>
<form id="f">
<label for="top_q">Top question</label><input id="top_q" type="text">
<iframe id="captcha" src="https://www.google.com/recaptcha/api2/anchor?k=x" style="width:300px;height:80px"></iframe>
<iframe id="chat" src="https://widget.intercom.io/frame" style="width:300px;height:150px"></iframe>
<iframe id="pixel" src="https://ads.example.net/p" style="display:none"></iframe>
<iframe id="tiny" src="https://ads.example.net/t" width="1" height="1"></iframe>
<iframe id="real" src="https://forms.example.net/embedded" style="width:300px;height:150px"></iframe>
</form></body></html>`;

test('r9-3 the read skips captcha, chat, hidden, tiny and outside-the-form frames and lists only the real one as unread', { skip: !CHROME && 'no Chrome binary found' }, async () => {
  const read = await inChrome(WIDGET_FRAMES_PAGE, async (run) => {
    await run(`new Promise((done) => setTimeout(() => done(true), 500))`);
    return run(pageReadFormScript([]));
  }, ['--host-resolver-rules=MAP * ~NOTFOUND', '--no-proxy-server']);
  assert.deepEqual(read.unreadFrames, [{ host: 'forms.example.net', frame: [5] }], JSON.stringify(read));
  const why = Object.fromEntries(read.skippedFrames.map((f) => [`${f.host}#${f.frame.join('.')}`, f.why]));
  assert.deepEqual(why, {
    'forms.example.net#0': 'outside the form',
    'www.google.com#1': 'widget',
    'widget.intercom.io#2': 'widget',
    'ads.example.net#3': 'hidden',
    'ads.example.net#4': 'hidden',
  });
});

// A native select, an ARIA combobox with its listbox, a second combobox whose listbox has no equal option, and a button
// that must never be clicked. Every click is logged by target.
const PICKER_PAGE = `<!doctype html><html><body><form id="f" onsubmit="window.__submits++; return false;">
<label for="term">Start term</label><select id="term"><option value="">Pick</option><option value="s27">Summer 2027</option><option value="f27">Fall 2027</option></select>
<label for="heard">How did you hear about us?</label>
<input id="heard" role="combobox" aria-controls="heard_list" type="text">
<div id="heard_list" role="listbox"><div role="option" id="opt_li">LinkedIn</div><div role="option" id="opt_in">Indeed</div></div>
<label for="pron">Pronouns</label>
<input id="pron" role="combobox" aria-controls="pron_list" type="text">
<div id="pron_list" role="listbox"><div role="option">Prefer to self-describe</div></div>
<button id="next" type="button">Next</button><button type="submit">Submit</button>
</form><script>
window.__submits = 0; window.__clicked = [];
document.addEventListener('click', (e) => window.__clicked.push(e.target.id || e.target.tagName), true);
document.getElementById('heard_list').addEventListener('click', (e) => { if (e.target.getAttribute('role') === 'option') document.getElementById('heard').value = e.target.textContent; });
</script></body></html>`;

test('M-006-AC17 the fill picks a native select option by text and an ARIA combobox option equal to the plan value, clicking nothing else', { skip: !CHROME && 'no Chrome binary found' }, async () => {
  const plan = [
    { label: 'Start term', selector: '#term', type: 'select-one', value: 'Fall 2027' },
    { label: 'How did you hear about us?', selector: '#heard', type: 'combobox', value: 'LinkedIn' },
  ];
  const { out, state } = await inChrome(PICKER_PAGE, async (run) => ({
    out: await runFill(run, pageFillScript(plan)),
    state: await run('({ term: term.value, heard: heard.value, clicked: window.__clicked, submits: window.__submits })'),
  }));
  assert.deepEqual(out.filled, ['Start term', 'How did you hear about us?']);
  assert.deepEqual(out.skipped, []);
  assert.equal(state.term, 'f27');
  assert.equal(state.heard, 'LinkedIn');
  assert.deepEqual(state.clicked, ['opt_li'], 'the only click is on the equal role=option');
  assert.equal(state.submits, 0);
});

test('M-006-AC18 a combobox with no equal option within 2 s is left unchanged and skipped with reason picker-no-match', { skip: !CHROME && 'no Chrome binary found' }, async () => {
  const plan = [{ label: 'Pronouns', selector: '#pron', type: 'combobox', value: 'they/them' }];
  const { out, state, ms } = await inChrome(PICKER_PAGE, async (run) => {
    const t0 = Date.now();
    const res = await runFill(run, pageFillScript(plan));
    return { out: res, ms: Date.now() - t0, state: await run('({ pron: pron.value, clicked: window.__clicked })') };
  });
  assert.deepEqual(out.filled, []);
  assert.deepEqual(out.skipped, [{ label: 'Pronouns', reason: 'picker-no-match' }]);
  assert.equal(state.pron, '', 'the typed value is put back');
  assert.deepEqual(state.clicked, []);
  assert.ok(ms >= 1900, `waited ${ms} ms for the listbox`);
});
