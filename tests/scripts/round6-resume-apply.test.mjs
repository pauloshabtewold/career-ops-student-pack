// Round 6 (resumes, letters and applying): the keyword questions of every prepared job merged once on the batch page
// with a job count; the stale sweep that prepares again, unattended, a package older than cv.md; "support" as a
// participation word only as a verb, and inflation words held to the source bullet; the job reserve covering the
// letter's calls; GitHub on the software preset's contact-line links when the profile has one; the fresh-context review
// of a letter written in the session; Workday button dropdowns filled by code with the exact-option rule; and the page
// address taken from the read script's own host and path. Fake people and companies only; temp roots, no model, no
// network (the Workday fixture runs in a throwaway headless Chrome, skipped when none is found).
//
// Run:  node --test --test-concurrency=1 tests/scripts/round6-resume-apply.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { renderBatch, writeBatches } from '../../lib/batch-file.mjs';
import { loadMerged } from '../../lib/presets.mjs';
import { save as saveJd } from '../../lib/jd-store.mjs';
import { checkRewrites } from '../../lib/shared/resume-tailor.mjs';
import { checkClaims } from '../../lib/shared/locked-facts.mjs';
import { keywordGapLines, keywordGapsAcross } from '../../lib/shared/resume-checks.mjs';
import { JOB_RESERVE_CALLS } from '../../lib/shared/usage-cap.mjs';
import { PAGE_READ_FORM_SCRIPT, formReadFromPage, pageFillScript, readAddress } from '../../lib/shared/page-read-form.mjs';
import { resumeSettings, stalePackages, sweepStale, STALE_SWEEP_MAX } from '../../scripts/fill-plan.mjs';
import { buildReviewPrompt } from '../../scripts/review-app.mjs';
import { main as gateMain } from '../../scripts/apply-gate.mjs';
import { BATCH, PLAN, URL as POSTING_URL, sessionRoot } from '../helpers/session-fill-fixture.mjs';
import { PACK_ROOT, makeRoot } from '../helpers/script-harness.mjs';
import { evaluate, findChrome, launchArgs, openPage, waitForDevtools, withBrowser } from '../helpers/headless-chrome.mjs';
import { runFill } from '../helpers/page-parts.mjs';

// ---- 1. keyword gap merged across the batch

test('round6 keyword gap: the required terms cv.md lacks are merged by alias across jobs and asked once with a job count', () => {
  const gaps = keywordGapsAcross([['Kubernetes', 'Java or Go'], ['kubernetes', 'Go or Java', 'Terraform'], ['Kubernetes'], undefined]);
  assert.deepEqual(gaps, [{ term: 'Kubernetes', jobs: 3 }, { term: 'Java or Go', jobs: 2 }, { term: 'Terraform', jobs: 1 }]);
  assert.deepEqual(keywordGapsAcross([['Kubernetes', 'Kubernetes']]), [{ term: 'Kubernetes', jobs: 1 }], 'one job counts a term once');
  const lines = keywordGapLines(gaps, 4);
  assert.match(lines[0], /^- Kubernetes: required by 3 of 4 jobs here\. Have you used it .*add a line naming it to cv\.md before the session; if not, leave it off\.$/);
  const page = renderBatch({ id: '2026-12-15-apply-1', kind: 'apply', items: [
    { company: 'Example Robotics', role: 'Software Intern', score: 4.1, preview: 'Fake.', link: 'https://boards.greenhouse.io/exampler/jobs/1', resumeMissing: ['Kubernetes'] },
    { company: 'Sample Labs', role: 'Data Intern', score: 3.9, preview: 'Fake.', link: 'https://boards.greenhouse.io/samplelabs/jobs/2', resumeMissing: ['Kubernetes', 'Terraform'] },
  ] });
  const block = page.split('## Skills these postings require that cv.md never names')[1] ?? '';
  assert.match(block, /- Kubernetes: required by 2 of 2 jobs here/);
  assert.match(block, /- Terraform: required by 1 of 2 jobs here/);
  assert.equal(page.match(/- Kubernetes: required by/g).length, 1, 'asked once on the page');
  const none = renderBatch({ id: '2026-12-15-apply-2', kind: 'apply', items: [{ company: 'Example Robotics', role: 'Software Intern', score: 4, preview: 'Fake.', link: 'https://boards.greenhouse.io/exampler/jobs/3' }] });
  assert.ok(!none.includes('## Skills these postings require'), 'no gap, no block');
});

// ---- 2. stale sweep

const LINK = 'https://boards.greenhouse.io/examplerobotics/jobs/7311';
function staleRoot({ count = 1, submitted = false } = {}) {
  const r = makeRoot();
  writeFileSync(join(r.root, 'cv.md'), '# Jordan Testwell\n\n## Skills\nPython, Kubernetes\n');
  const items = [];
  const files = [];
  for (let i = 1; i <= count; i += 1) {
    const link = `${LINK}${i}`;
    const pkg = join(r.data, 'packages', `2026-12-14-pkg${i}`);
    mkdirSync(pkg, { recursive: true });
    const resume = join(pkg, 'Jordan_Testwell_resume.pdf');
    writeFileSync(resume, '%PDF-1.4\n%%EOF\n');
    writeFileSync(join(pkg, 'manifest.json'), JSON.stringify({ url: link, files: { resume } }));
    const old = new Date(Date.now() - 3600_000);
    utimesSync(resume, old, old);
    files.push(resume);
    items.push({ company: `Example Co ${i}`, role: 'Software Intern', score: 4, preview: 'Fake.', link });
  }
  const [id] = writeBatches(r.data, { date: '2026-12-14', kind: 'apply', items });
  mkdirSync(join(r.data, 'fill-plans', id), { recursive: true });
  const batchFile = join(r.data, 'batches', `${id}.json`);
  const batch = JSON.parse(readFileSync(batchFile, 'utf8'));
  batch.items = batch.items.map((it, k) => {
    const plan = join(r.data, 'fill-plans', id, `${k + 1}.json`);
    writeFileSync(plan, JSON.stringify({ batchId: id, item: k + 1, url: it.link, link: it.link, resume: files[k], score: 4 }));
    return { ...it, plan };
  });
  writeFileSync(batchFile, JSON.stringify(batch));
  if (submitted) writeFileSync(join(r.data, 'action-log.tsv'), `ts\taction\ttarget\tcompany\tapproval\tdetail\n2026-12-14T10:00:00Z\tapply.submit\t${LINK}1\tExample Co 1\tsubmit it\tbatch=${id};item=1\n`);
  return { ...r, id, files, paths: { root: r.root, dataDir: r.data, packRoot: PACK_ROOT } };
}

test('round6 stale sweep: a waiting package older than cv.md is prepared again through --again, capped per run', async () => {
  const r = staleRoot({ count: 5 });
  try {
    const found = stalePackages(r.data, join(r.root, 'cv.md'), { today: '2026-12-15' });
    assert.equal(found.length, STALE_SWEEP_MAX, 'capped per run');
    assert.equal(STALE_SWEEP_MAX, 3);
    const calls = [];
    const said = [];
    const res = await sweepStale({ paths: r.paths, today: '2026-12-15', say: (l) => said.push(l), prepare: async (o) => {
      calls.push(o);
      return { code: 0, replaced: join(r.data, 'fill-plans', o.into.batchId, `${o.into.item}.json`) };
    } });
    assert.deepEqual(res, { swept: 3, rebuilt: 3, code: 0 });
    assert.equal(calls.length, 3);
    for (const c of calls) {
      assert.equal(c.limit, 1);
      assert.equal(c.into.batchId, r.id);
      assert.deepEqual(c.rows, [c.into.row]);
      assert.equal(c.rows[0].url, `${LINK}${c.into.item}`);
    }
    assert.ok(said.some((l) => /stale sweep: .* item 1 has a resume older than cv\.md; preparing it again/.test(l)), said.join('\n'));
    // A package newer than cv.md, or a batch older than the sweep window, is left alone.
    const fresh = new Date(Date.now() + 3600_000);
    for (const f of r.files) utimesSync(f, fresh, fresh);
    assert.deepEqual(stalePackages(r.data, join(r.root, 'cv.md'), { today: '2026-12-15' }), []);
    for (const f of r.files) utimesSync(f, new Date(0), new Date(0));
    assert.deepEqual(stalePackages(r.data, join(r.root, 'cv.md'), { today: '2027-02-15' }), [], 'outside the window');
  } finally {
    r.cleanup();
  }
});

test('round6 stale sweep: a submitted item is never prepared again, and a browser-slot wait stops the sweep', async () => {
  const r = staleRoot({ count: 2, submitted: true });
  try {
    const found = stalePackages(r.data, join(r.root, 'cv.md'), { today: '2026-12-15' });
    assert.deepEqual(found.map((f) => f.item), [2], 'item 1 was submitted');
    const res = await sweepStale({ paths: r.paths, today: '2026-12-15', say: () => {}, prepare: async () => ({ code: 4, ids: [] }) });
    assert.equal(res.code, 4);
    assert.equal(res.rebuilt, 0);
  } finally {
    r.cleanup();
  }
});

// ---- 3. fact checks

test('round6 fact checks: "support" counts as a participation word only as a verb', () => {
  const bank = new Map([
    ['b1', { text: 'Answered tickets with the support team for the billing app' }],
    ['b2', { text: 'Supported the team migrating the billing service to Python 3' }],
    ['b3', { text: 'Wrote runbooks for the customer support desk' }],
  ]);
  const res = checkRewrites([
    { id: 'b1', text: 'Answered billing app tickets' },
    { id: 'b2', text: 'Migrated the billing service to Python 3' },
    { id: 'b3', text: 'Wrote runbooks for the help desk' },
  ], bank);
  assert.deepEqual([...res.passed.keys()].sort(), ['b1', 'b3'], JSON.stringify(res.failed));
  assert.deepEqual(res.failed.map((f) => [f.id, f.problems[0].kind, f.problems[0].value]), [['b2', 'qualifier-dropped', 'supported']]);
  // A noun "support" in the rewrite does not stand in for a dropped verb.
  assert.equal(checkClaims('Supported the team migrating the service', 'Migrated the service with the support team')[0]?.kind, 'qualifier-dropped');
});

test('round6 fact checks: an inflation word in a rewrite fails whatever the posting says, unless the source has it', () => {
  const src = 'Built an inventory tool in Python for the warehouse team';
  for (const [rewrite, word] of [
    ['Built a critical inventory tool in Python for the warehouse team', 'critical'],
    ['Built a company-wide inventory tool in Python', 'company-wide'],
    ['Built an inventory tool in Python used across all warehouse teams', 'across all'],
    ['Built a secure inventory tool in Python', 'secure'],
    ['Built a reliable inventory tool in Python for the warehouse team', 'reliable'],
  ]) {
    const kinds = checkClaims(src, rewrite).filter((p) => p.kind === 'claim-added').map((p) => p.value);
    assert.ok(kinds.includes(word), `${rewrite}: ${JSON.stringify(kinds)}`);
  }
  assert.deepEqual(checkClaims('Built a critical inventory tool used across all warehouse teams', 'Built a critical Python inventory tool used across all warehouse teams'), []);
});

// ---- 4. job reserve

test('round6 reserve: a job starts only with the calls its letter needs too (write, two repairs, letter, letter repair, review)', () => {
  assert.equal(JOB_RESERVE_CALLS, 6);
});

// ---- 5. GitHub link on the software preset

test('round6 contact line: the software preset expects a GitHub link when the profile has a GitHub URL', () => {
  assert.equal(loadMerged(['software-cs'], { root: PACK_ROOT }).resume.github_link, true);
  const config = { presets: ['software-cs'], resume: { links: ['linkedin'] } };
  assert.deepEqual(resumeSettings(config, { candidate: { github: 'https://github.com/jordantestwell' }, root: PACK_ROOT }).links, ['linkedin', 'github']);
  assert.deepEqual(resumeSettings(config, { candidate: {}, root: PACK_ROOT }).links, ['linkedin'], 'no GitHub URL, no expectation');
  assert.deepEqual(resumeSettings({ ...config, presets: ['accounting'] }, { candidate: { github: 'https://github.com/jordantestwell' }, root: PACK_ROOT }).links, ['linkedin'], 'other presets unchanged');
  assert.deepEqual(resumeSettings({ ...config, resume: { links: ['linkedin', 'github'] } }, { candidate: { github: 'https://github.com/jordantestwell' }, root: PACK_ROOT }).links, ['linkedin', 'github'], 'never twice');
});

// ---- 6. the session letter's fresh-context review

const LETTER = 'Dear hiring team at Example Robotics,\n\nI am applying for the Software Engineering Intern role.\n\nJordan Testwell';
const withCoverBox = (dir) => ({ ...PLAN(dir), fields: [...PLAN(dir).fields, { selector: '#cover_text', label: 'Cover letter', type: 'textarea' }] });
const letterDeps = (reviews, verdict) => ({
  writeCover: async (opts) => {
    mkdirSync(join(opts.dataDir, 'covers'), { recursive: true });
    const path = join(opts.dataDir, 'covers', 'example-robotics.txt');
    writeFileSync(path, LETTER);
    return { path };
  },
  usageCapStatus: async () => ({ calls: 0, stop: false, cap: { callsPerDay: 10 } }),
  ensureBaseLetter: () => ({ text: 'base' }),
  runReview: async (opts) => {
    reviews.push(opts);
    if (verdict instanceof Error) throw verdict;
    return { verdict, reply: `VERDICT: ${verdict}`, flagged: [] };
  },
});
const letterArgs = ['letter', '--batch-id', BATCH, '--item', '1', '--today', '2026-12-07'];

test('round6 letter review: a letter written in the session is reviewed (letter only) before it enters the plan', async () => {
  const r = sessionRoot({ plan: withCoverBox });
  try {
    saveJd(r.dataDir, POSTING_URL, 'Example Robotics builds warehouse robots and hires interns.');
    const reviews = [];
    assert.equal(await r.run(letterArgs, letterDeps(reviews, 'CLEAN')), 0, r.lines.join('\n'));
    assert.equal(reviews.length, 1);
    assert.equal(reviews[0].cover, LETTER);
    assert.equal(reviews[0].coverOnly, true);
    assert.match(reviews[0].posting, /warehouse robots/);
    assert.equal(r.read().fields.find((f) => f.selector === '#cover_text').value, LETTER);
  } finally {
    r.cleanup();
  }
});

test('round6 letter review: a REVISE verdict or a failed review call holds the slot, as a held draft is', async () => {
  for (const [verdict, reason] of [['REVISE', /the fresh-context review returned REVISE for the letter/], [new Error('agent down'), /the fresh-context review failed \(agent down\)/]]) {
    const r = sessionRoot({ plan: withCoverBox });
    try {
      saveJd(r.dataDir, POSTING_URL, 'Example Robotics builds warehouse robots and hires interns.');
      assert.equal(await r.run(letterArgs, letterDeps([], verdict)), 4, r.lines.join('\n'));
      const plan = r.read();
      assert.ok(plan.unknown.includes('Cover letter'));
      assert.ok(plan.notes.some((n) => reason.test(n)), plan.notes.join('\n'));
      assert.equal(plan.fields.find((f) => f.selector === '#cover_text').value, undefined, 'nothing written into the box');
      assert.equal(plan.letter, undefined);
    } finally {
      r.cleanup();
    }
  }
  const r = sessionRoot({ plan: withCoverBox });
  try {
    saveJd(r.dataDir, POSTING_URL, 'Example Robotics builds warehouse robots.');
    assert.equal(await r.run(letterArgs, { ...letterDeps([], 'CLEAN'), usageCapStatus: async () => ({ calls: 8, stop: false, cap: { callsPerDay: 10 } }) }), 4, 'two calls left cannot cover the letter and its review');
  } finally {
    r.cleanup();
  }
});

test('round6 letter review: the letter-only prompt reviews the cover letter and has no resume block', () => {
  const prompt = buildReviewPrompt({ cv: '# Jordan Testwell', posting: 'Example Robotics hires interns.', resume: '', cover: LETTER, coverOnly: true });
  assert.match(prompt, /Check the drafted cover letter against the posting/);
  assert.match(prompt, /EDIT <cover> \|/);
  assert.ok(!/<<<RESUME /.test(prompt));
  assert.ok(/<<<COVER /.test(prompt));
  assert.match(buildReviewPrompt({ cv: 'x', posting: 'y', resume: 'z', cover: 'w' }), /<<<RESUME /, 'the full review keeps its resume block');
});

// ---- 7. Workday button dropdowns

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
  const profile = mkdtempSync(join(tmpdir(), 'pack-r6-workday-'));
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

test('round6 Workday: a button dropdown the read lists is filled by code with its equal option only; no equal option closes the list and skips', { skip: !CHROME && 'no Chrome binary found' }, async () => {
  const fixture = fileURLToPath(new URL('../fixtures/page-read/workday-listbox.html', import.meta.url));
  const out = await inChrome(fixture, async (run) => {
    const before = await run(PAGE_READ_FORM_SCRIPT);
    const fields = before.fields.filter((f) => f.widget && f.type === 'select');
    const value = { 'How Did You Hear About Us?*': 'Career Fair', 'Country*': 'United States of America', Degree: 'Doctorate' };
    const fill = await runFill(run, pageFillScript(fields.map((f) => ({ ...f, kind: f.type, value: value[f.label] }))));
    return { before, fill, after: await run(PAGE_READ_FORM_SCRIPT), clicks: await run('window.__clicks'), escapes: await run('window.__escapes'), submitted: await run('window.__submitted') };
  });
  assert.deepEqual(out.before.fields.filter((f) => f.widget).map((f) => [f.label, f.type, f.text]), [['How Did You Hear About Us?*', 'select', ''], ['Country*', 'select', ''], ['Degree', 'select', '']]);
  assert.deepEqual(out.fill.filled, ['How Did You Hear About Us?*', 'Country*']);
  assert.deepEqual(out.fill.skipped, [{ label: 'Degree', reason: 'picker-no-match' }]);
  const by = Object.fromEntries(out.after.fields.map((f) => [f.id, f.text]));
  assert.deepEqual([by.source, by.country, by.degree], ['Career Fair', 'United States of America', '']);
  assert.deepEqual(out.clicks, ['source', 'source_Career_Fair', 'country', 'country_United_States_of_America', 'degree'], 'only the buttons and their equal options were clicked');
  assert.equal(out.escapes, 1, 'the unmatched list was closed with Escape');
  assert.equal(out.submitted, false);
});

test('round6 Workday: a listbox button with no widget flag in the plan, or one that would submit, is never clicked', () => {
  const sync = pageFillScript([{ label: 'Source', selector: '#source', kind: 'select', value: 'Career Fair' }]);
  assert.ok(sync.startsWith('(() =>'), 'no widget plan field keeps the script synchronous');
  assert.ok(!sync.includes('pickButton'));
  const picked = pageFillScript([{ label: 'Source', selector: '#source', kind: 'select', widget: true, value: 'Career Fair' }]);
  assert.ok(picked.startsWith('(() => {\n  const transport ='), 'a picker plan is chunked, never a script that returns a Promise');
  assert.match(picked, /String\(el\.getAttribute\('type'\) \|\| ''\)\.toLowerCase\(\) !== 'button'\) \{ skip\('widget: click it with the browser tool'\)/);
});

// ---- 8. the page address from the read script

test('round6 address: the read names its page by host and path, and a typed url that names another page is refused', () => {
  const read = { host: 'boards.greenhouse.io', pathParts: ['exampleco', 'jobs', '4001001'], query: [['gh_src', 'abc'], ['ref', '[link]']], fields: [{ selector: '#a', label: 'A' }] };
  assert.deepEqual(readAddress(read), { url: 'https://boards.greenhouse.io/exampleco/jobs/4001001' }, 'a query field in an older read is not used');
  assert.deepEqual(readAddress({ ...read, url: 'https://boards.greenhouse.io/exampleco/jobs/4001001/' }), { url: 'https://boards.greenhouse.io/exampleco/jobs/4001001/' });
  const wrong = readAddress({ ...read, url: 'https://boards.greenhouse.io/othercorp/jobs/5002002' });
  assert.equal(wrong.url, '');
  assert.match(wrong.problem, /\(boards\.greenhouse\.io\/othercorp\/jobs\/5002002\) is not the page the read script ran on \(boards\.greenhouse\.io\/exampleco\/jobs\/4001001\)/);
  assert.deepEqual(readAddress({ url: 'https://example.com/apply', fields: [] }), { url: 'https://example.com/apply' }, 'an older read keeps its typed url');
  assert.deepEqual(formReadFromPage({ ...read, url: 'https://boards.greenhouse.io/othercorp/jobs/5002002' }).read, undefined);
  assert.equal(formReadFromPage(read).read.url, 'https://boards.greenhouse.io/exampleco/jobs/4001001');
  // The read script itself returns the parts.
  assert.match(PAGE_READ_FORM_SCRIPT, /return \{ host: location\.hostname, pathParts, submitText:/);
});

test('round6 address: apply-gate record needs the tab address and checks it against the read\'s own host and path', async () => {
  const r = makeRoot();
  const POSTING = 'https://boards.greenhouse.io/exampleco/jobs/4001001';
  try {
    const [id] = writeBatches(r.data, { date: '2026-12-07', kind: 'apply', items: [{ company: 'Example Co', role: 'Software Intern', score: 4.1, preview: 'Fake.', link: POSTING }] });
    mkdirSync(join(r.data, 'fill-plans', id), { recursive: true });
    writeFileSync(join(r.data, 'fill-plans', id, '1.json'), JSON.stringify({ batchId: id, item: 1, url: POSTING, link: POSTING, company: 'Example Co', role: 'Software Intern', tab: { url: POSTING }, fields: [
      { selector: '#email', label: 'Email', kind: 'email', value: 'jordan.testwell@example.com', source: 'profile:candidate.email' },
    ] }));
    const file = join(r.root, 'read.json');
    const record = async (read) => {
      writeFileSync(file, JSON.stringify(read));
      const lines = [];
      const code = await gateMain(['record', '--batch-id', id, '--item', '1', '--read', file, '--root', r.root, '--data-dir', r.data], { say: (l) => lines.push(String(l)), env: { CAREER_OPS_SCHEDULED: '', CAREER_OPS_HEADLESS: '' } });
      return { code, text: lines.join('\n') };
    };
    const page = { host: 'boards.greenhouse.io', pathParts: ['exampleco', 'jobs', '4001001'], form: '#form', submit: '#submit', submitText: 'Submit application', fields: [{ selector: '#email', label: 'Email', type: 'email', value: 'jordan.testwell@example.com' }] };
    const bare = await record(page);
    assert.equal(bare.code, 3, bare.text);
    assert.match(bare.text, /the address from the tab list is required/);
    const ok = await record({ ...page, url: POSTING });
    assert.equal(ok.code, 0, ok.text);
    const typo = await record({ ...page, url: 'https://boards.greenhouse.io/exampleco/jobs/4001001', pathParts: ['othercorp', 'jobs', '5002002'] });
    assert.equal(typo.code, 3, typo.text);
    assert.match(typo.text, /apply-gate: the url added to the read .* is not the page the read script ran on \(boards\.greenhouse\.io\/othercorp\/jobs\/5002002\)/);
  } finally {
    r.cleanup();
  }
});
