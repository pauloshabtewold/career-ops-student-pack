// M-007 fix round 2, N2-1: the job text reaches fill-plan. Daily triage keeps the text it fetched in data/jds, chrome.mjs
// read-form saves the page's job text (JSON-LD JobPosting first, else the visible main text), fill-plan's CLI plans with
// the saved text (else upstream fetch-jd through the triage fetch gate), and saved text is never replaced by ''. Fake
// runner, fake CDP client, injected resume, letter and model fakes; no network or model call. Fake data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JD_DIR, jdFileName, load as loadJd, save as saveJd } from '../../lib/jd-store.mjs';
import { MIN_PAGE_JOB_WORDS, pageJobText, readForm } from '../../scripts/chrome.mjs';
import { dailyTriage, fetchPosting } from '../../scripts/daily-triage.mjs';
import { defaultExpand, fillPlans, jobTextFor } from '../../scripts/fill-plan.mjs';
import { expandShortLink, samePostingRedirect } from '../../lib/shared/short-links.mjs';
import { PACK_ROOT } from '../helpers/script-harness.mjs';
import { args as triageArgs, jobUrl, makeRunner, makeTriageRoot, untriaged } from '../helpers/triage-harness.mjs';
import { echoReply } from '../helpers/tailor-stubs.mjs';

// Every row with job text is tailored and reviewed: the tailoring call gets the identity echo, the review a clean
// verdict, and every other step goes to the test's own stub.
const tailorAware = (base = async () => ({ text: '' })) => async (opts) => (opts.step === 'tailor-resume' ? { text: echoReply(opts.prompt), usage: null, model: 'sonnet' } : opts.step === 'review' ? { text: 'VERDICT: CLEAN', usage: null, model: 'sonnet' } : base(opts));

const URL = 'https://boards.greenhouse.io/examplerobotics/jobs/7201';
const TODAY = '2026-11-03';
const words = (n, w = 'robotics') => Array.from({ length: n }, (_, i) => `${w}${i}`).join(' ');
const POSTING = `Example Robotics hires a Software Engineering Intern. Requirements: Python, SQL, testing. ${words(90)}`;

function scratch() {
  const root = mkdtempSync(join(tmpdir(), 'pack-m007-fix2-jd-'));
  const dataDir = join(root, 'data');
  mkdirSync(dataDir);
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Chicago\n');
  writeFileSync(join(root, 'config', 'profile.yml'), 'candidate:\n  full_name: "Jordan Testwell"\n  email: "jordan.testwell@example.com"\n');
  writeFileSync(join(root, 'cv.md'), '# Jordan Testwell\n\njordan.testwell@example.com\n\n## Experience\n- Software Intern, Example Robotics: built a Python tool\n\n## Skills\nPython, SQL\n');
  return { root, dataDir, paths: { root, dataDir, packRoot: PACK_ROOT }, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

// M-007-fix2-N2-1a
test('M-007-fix2-N2-1a jd-store load returns saved text and an empty save never replaces it', () => {
  const r = scratch();
  try {
    assert.equal(loadJd(r.dataDir, URL), '');
    saveJd(r.dataDir, URL, POSTING);
    saveJd(r.dataDir, URL, '');
    assert.equal(loadJd(r.dataDir, URL), POSTING);
    saveJd(r.dataDir, URL, 'newer text');
    assert.equal(loadJd(r.dataDir, URL), 'newer text');
  } finally {
    r.cleanup();
  }
});

// M-007-fix2-N2-1b
test('M-007-fix2-N2-1b daily triage keeps the text it fetched in data/jds under the posting key', async () => {
  const r = makeTriageRoot({ pending: untriaged(2) });
  try {
    const { runner } = makeRunner(r, { fetch: (url) => `Posting text for ${url}. Requirements: Python.` });
    await dailyTriage({ ...triageArgs(r), runner });
    for (const n of [1, 2]) {
      const file = join(r.data, JD_DIR, jdFileName(jobUrl(n)));
      assert.match(readFileSync(file, 'utf8'), new RegExp(`Posting text for ${jobUrl(n).replace(/[.?]/g, '\\$&')}`));
    }
  } finally {
    r.cleanup();
  }
});

// M-007-fix2-N2-1c
test('M-007-fix2-N2-1c pageJobText takes the one JSON-LD JobPosting description, else the main text, else nothing', () => {
  const ld = JSON.stringify({ '@context': 'https://schema.org', '@type': 'JobPosting', title: 'Software Engineering Intern', description: `<p>${POSTING}</p>` });
  assert.match(pageJobText({ ld: [ld], main: 'Apply now' }), /^Software Engineering Intern\n\nExample Robotics hires/);
  assert.equal(pageJobText({ ld: [ld, ld], main: '' }), '', 'a page naming several postings gives nothing');
  assert.ok(pageJobText({ ld: ['{ not json'], main: POSTING }).includes('Requirements'), 'the visible main text is the fallback');
  assert.equal(pageJobText({ ld: [], main: words(MIN_PAGE_JOB_WORDS - 1) }), '', 'a short page shell is not a posting');
});

// M-007-fix2-N2-1d
test('M-007-fix2-N2-1d readForm returns the page job text next to the fields', async () => {
  const fields = [{ selector: '#email', id: 'email', name: 'email', type: 'email', label: 'Email' }];
  const send = async (method, params = {}) => {
    if (method === 'Target.createTarget') return { targetId: 'T1' };
    if (method === 'Target.attachToTarget') return { sessionId: 'S1' };
    if (method !== 'Runtime.evaluate') return {};
    const expr = String(params.expression);
    if (expr.includes("querySelectorAll('input, select, textarea')")) return { result: { value: fields } };
    if (expr.includes('application/ld+json')) return { result: { value: { ld: [], main: POSTING } } };
    return { result: { value: null } };
  };
  const res = await readForm({ send, waitFor: () => Object.assign(Promise.resolve({}), { cancel: () => {} }), close: () => {}, opened: Promise.resolve() }, URL);
  assert.equal(res.fields.length, 1);
  assert.match(res.jobText, /Requirements: Python/);
});

// M-007-fix2-N2-1e
test('M-007-fix2-N2-1e fill-plan plans a triage 4.5 row with its saved job text: tailored resume and a letter written from the posting', async () => {
  const r = scratch();
  try {
    saveJd(r.dataDir, URL, POSTING);
    let fetched = 0;
    const fetch = async () => {
      fetched++;
      return { text: '' };
    };
    assert.equal(await jobTextFor({ paths: r.paths, url: URL, fetch }), POSTING);
    assert.equal(fetched, 0, 'saved text needs no fetch');
    const steps = [];
    let coverPosting = null;
    const deps = {
      fetchJob: (row) => jobTextFor({ paths: r.paths, url: row.url, fetch }),
      fieldsFor: () => [{ selector: '#cover_letter', id: 'cover_letter', name: 'cover_letter', type: 'file', label: 'Cover Letter' }, { selector: '#email', id: 'email', name: 'email', type: 'email', label: 'Email' }],
      headless: async (o) => {
        steps.push(o.step);
        return tailorAware()(o);
      },
      writeCover: async (o) => {
        coverPosting = o.posting;
        const path = join(r.dataDir, 'letter.txt');
        writeFileSync(path, 'Dear hiring team at Example Robotics,\n\nI am applying for the Software Engineering Intern role.\n\nJordan Testwell\n');
        return path;
      },
      buildResume: async (o) => {
        mkdirSync(o.outDir, { recursive: true });
        writeFileSync(join(o.outDir, 'resume.html'), '<html><body>Jordan Testwell</body></html>');
        writeFileSync(join(o.outDir, 'resume.pdf'), '%PDF-1.4\n%%EOF\n');
        return { code: 0, html: join(o.outDir, 'resume.html'), pdf: join(o.outDir, 'resume.pdf') };
      },
      atsCheck: async () => ({ ok: true, problems: [] }),
    };
    const row = { url: URL, company: 'Example Robotics', title: 'Software Engineering Intern', score: 47, triage: 4.5 };
    await fillPlans({ paths: r.paths, rows: [row], today: TODAY, deps, say: () => {} });
    assert.ok(steps.includes('tailor-resume'), `the full path tailors the resume: ${steps.join(', ')}`);
    assert.match(String(coverPosting), /Requirements: Python/, 'the letter is written from the posting');
    assert.equal(loadJd(r.dataDir, URL), POSTING, 'the saved copy still holds the text');
  } finally {
    r.cleanup();
  }
});

// M-007-fix2-N2-1f
test('M-007-fix2-N2-1f with no saved text fill-plan fetches through fetch-jd when the career-ops folder has it, and not otherwise', async () => {
  const r = scratch();
  try {
    const urls = [];
    const fetch = async (url) => {
      urls.push(url);
      return { text: POSTING };
    };
    assert.equal(await jobTextFor({ paths: r.paths, url: URL, fetch }), '', 'no fetch-jd.mjs: no fetch');
    writeFileSync(join(r.root, 'fetch-jd.mjs'), '');
    assert.equal(await jobTextFor({ paths: r.paths, url: URL, fetch }), POSTING);
    assert.deepEqual(urls, [URL]);
    const closed = async () => ({ text: '', closed: 'posting closed' });
    assert.equal(await jobTextFor({ paths: r.paths, url: 'https://boards.greenhouse.io/examplerobotics/jobs/7202', fetch: closed }), '');
  } finally {
    r.cleanup();
  }
});

// 2026-12-04: the vanshb03 lists link every row through go.vansh.nyc, which redirects to the posting; fetch-jd drops a
// page that lands on another address, so those rows got no job text. The short link is expanded first, then fetched.
test('fill-plan fetches a go.vansh.nyc row at the posting it redirects to, and skips one that does not expand', async () => {
  const r = scratch();
  try {
    writeFileSync(join(r.root, 'fetch-jd.mjs'), '');
    const urls = [];
    const fetch = async (url) => (urls.push(url), { text: POSTING });
    const expand = async (u) => (u.endsWith('/FC?s=y') ? 'https://job-boards.greenhouse.io/examplerobotics/jobs/7203' : null);
    assert.equal(await jobTextFor({ paths: r.paths, url: 'https://go.vansh.nyc/FC?s=y', fetch, expand }), POSTING);
    assert.equal(await jobTextFor({ paths: r.paths, url: 'https://go.vansh.nyc/bad', fetch, expand }), '');
    assert.equal(await jobTextFor({ paths: r.paths, url: URL, fetch, expand: () => assert.fail('a board link is not expanded') }), POSTING);
    assert.deepEqual(urls, ['https://job-boards.greenhouse.io/examplerobotics/jobs/7203', URL]);
  } finally {
    r.cleanup();
  }
});

test('expandShortLink reads one Location header and refuses anything but an https posting address', async () => {
  const redirect = (status, location) => async (url, opts) => {
    assert.equal(opts.redirect, 'manual', 'redirects are not followed');
    return { status, headers: new Map(location ? [['location', location]] : []) };
  };
  assert.equal(await expandShortLink('https://go.vansh.nyc/FC?s=y', { fetchFn: redirect(302, 'https://job-boards.greenhouse.io/examplerobotics/jobs/7203') }), 'https://job-boards.greenhouse.io/examplerobotics/jobs/7203');
  assert.equal(await expandShortLink('https://boards.greenhouse.io/x/jobs/1', { fetchFn: () => assert.fail('not a short link') }), null);
  assert.equal(await expandShortLink('https://go.vansh.nyc/x', { fetchFn: redirect(200) }), null);
  assert.equal(await expandShortLink('https://go.vansh.nyc/x', { fetchFn: redirect(302, 'http://example.com/job') }), null);
  assert.equal(await expandShortLink('https://go.vansh.nyc/x', { fetchFn: redirect(302, 'https://go.vansh.nyc/y') }), null);
  assert.equal(await expandShortLink('https://go.vansh.nyc/x', { fetchFn: redirect(302, 'https://www.linkedin.com/jobs/view/1') }), null, 'never a LinkedIn page');
  assert.equal(await expandShortLink('https://go.vansh.nyc/x', { fetchFn: redirect(302, 'https://simplify.jobs/p/abc') }), null, 'not an aggregator');
  assert.equal(await expandShortLink('https://go.vansh.nyc/x', { fetchFn: redirect(302, 'https://user:pw@example.com/job') }), null, 'no credentials');
  assert.equal(await expandShortLink('https://go.vansh.nyc/x', { fetchFn: redirect(301, '/jobs/7') }), null, 'a relative target stays on the short-link host, which is refused');
});

// amazon.jobs moves a posting when its title slug changes (same job id, new path); fetch-jd drops the moved page.
test('fill-plan fetches a posting its site moved to a new address with the same job id, once', async () => {
  const r = scratch();
  try {
    writeFileSync(join(r.root, 'fetch-jd.mjs'), '');
    // amazon.jobs is read by its id (fetchPosting), so the moved lookup is shown on another site that moves postings.
    const A = 'https://careers.example.com/en/jobs/10552937/software-development-engineer-internship-summer-2027-usa';
    const B = 'https://careers.example.com/en/jobs/10552937/software-development-engineer-intern-summer-2027-usa';
    const urls = [];
    const fetch = async (url) => (urls.push(url), { text: url === B ? POSTING : '' });
    assert.equal(await jobTextFor({ paths: r.paths, url: A, fetch, moved: async (u) => (u === A ? B : null) }), POSTING);
    assert.deepEqual(urls, [A, B]);
    assert.equal(await jobTextFor({ paths: r.paths, url: A, fetch: async () => ({ text: '' }), moved: async () => null }), '');
    assert.equal(await jobTextFor({ paths: r.paths, url: A, fetch: async () => ({ text: '', closed: 'gone' }), moved: () => assert.fail('a closed posting is not retried') }), '');
  } finally {
    r.cleanup();
  }
});

test('samePostingRedirect accepts only a move on the same host that keeps the job id', async () => {
  const redirect = (status, location) => async (url, opts) => {
    assert.equal(opts.redirect, 'manual');
    return { status, headers: new Map(location ? [['location', location]] : []) };
  };
  const A = 'https://amazon.jobs/en/jobs/10552937/software-development-engineer-internship-summer-2027-usa';
  assert.equal(await samePostingRedirect(A, { fetchFn: redirect(302, '/en/jobs/10552937/software-development-engineer-intern-summer-2027-usa') }), 'https://amazon.jobs/en/jobs/10552937/software-development-engineer-intern-summer-2027-usa');
  assert.equal(await samePostingRedirect(A, { fetchFn: redirect(302, 'https://www.amazon.jobs/en/jobs/10552937/x') }), 'https://www.amazon.jobs/en/jobs/10552937/x', 'www. is the same host');
  assert.equal(await samePostingRedirect(A, { fetchFn: redirect(302, '/en/jobs/99999999/other-role') }), null, 'another job id');
  assert.equal(await samePostingRedirect(A, { fetchFn: redirect(302, 'https://evil.example/en/jobs/10552937/x') }), null, 'another host');
  assert.equal(await samePostingRedirect(A, { fetchFn: redirect(302, '/en/search?error=not-found') }), null, 'no job id: a closed posting going to search');
  assert.equal(await samePostingRedirect(A, { fetchFn: redirect(200) }), null);
  assert.equal(await samePostingRedirect('https://acme.example/careers/intern', { fetchFn: () => assert.fail('no id in the asked-for path: no request') }), null);
});

test('samePostingRedirect makes no request to a local or private host, and matches the last id in the path', async () => {
  for (const url of ['https://127.0.0.1/jobs/12345/x', 'https://localhost/jobs/12345/x', 'https://hr.internal/jobs/12345/x', 'https://[::1]/jobs/12345/x', 'https://box.local/jobs/12345/x']) {
    assert.equal(await samePostingRedirect(url, { fetchFn: () => assert.fail(`no request to ${url}`) }), null, url);
  }
  const to = (location) => async () => ({ status: 302, headers: new Map([['location', location]]) });
  assert.equal(await samePostingRedirect('https://acme.example/tenant/100234/job/555123', { fetchFn: to('/tenant/100234/jobs') }), null, 'the tenant number is not the job id');
  assert.equal(await samePostingRedirect('https://acme.example/jobs/12345/a', { fetchFn: to('https://acme.example:8443/jobs/12345/b') }), null, 'another port');
});

test('the moved-posting lookup waits on the same per-host gate as fetch-jd', async () => {
  const asked = [];
  const { moved } = defaultExpand({}, async (url) => (asked.push(url), false));
  assert.equal(await moved('https://amazon.jobs/en/jobs/10552937/old-slug'), null, 'a refused gate makes no request');
  assert.deepEqual(asked, ['https://amazon.jobs/en/jobs/10552937/old-slug']);
});

test('daily-triage fetchPosting reads an amazon.jobs posting through search.json, not fetch-jd, behind the same gate', async () => {
  const url = 'https://amazon.jobs/en/jobs/10552937/software-development-engineer-intern';
  const runner = () => assert.fail('fetch-jd is not run for amazon.jobs');
  const got = await fetchPosting({ root: '/tmp/none', row: { url }, runner, mayFetch: async () => true, amazon: async (u) => (assert.equal(u, url), 'Description\nBuild things.') });
  assert.equal(got.text, 'Description\nBuild things.');
  assert.equal(got.closed, undefined);
  const empty = await fetchPosting({ root: '/tmp/none', row: { url }, runner, mayFetch: async () => true, amazon: async () => '' });
  assert.equal(empty.text, '');
  assert.equal(empty.closed, undefined, 'no hit is unknown text, never a closed posting');
  const gated = [];
  const refused = await fetchPosting({ root: '/tmp/none', row: { url }, runner, mayFetch: async (u) => (gated.push(u), false), amazon: () => assert.fail('a refused gate makes no request') });
  assert.equal(refused.text, '');
  assert.deepEqual(gated, ['https://www.amazon.jobs/en/search.json?base_query=10552937&result_limit=10'], 'the gate is asked about the host actually requested');
});

test('fill-plan does not run the moved-posting lookup for an amazon.jobs posting with no text', async () => {
  const r = scratch();
  try {
    writeFileSync(join(r.root, 'fetch-jd.mjs'), '');
    const url = 'https://amazon.jobs/en/jobs/10552937/x';
    assert.equal(await jobTextFor({ paths: r.paths, url, fetch: async () => ({ text: '' }), moved: () => assert.fail('no moved lookup for amazon.jobs') }), '');
  } finally {
    r.cleanup();
  }
});
