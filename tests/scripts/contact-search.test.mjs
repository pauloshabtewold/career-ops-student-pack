// scripts/contact-search.mjs: a session search goes through the browser queue; the scheduled due search reads LinkedIn
// through the read runner (a fake deps.readPage behind the open read gate) only after the risk acknowledgement, under the
// guard and the hourly limit (logged before the read); a saved page is read for people in the outreach lanes; web
// queries and add cover the fallback. Synthetic people and companies only; the saved pages are tests/fixtures/linkedin-guard/*.html.
//
// Run:  node --test tests/scripts/contact-search.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PACK_ROOT, makeRoot } from '../helpers/script-harness.mjs';
import { DUE_READS_PER_DAY, main, parsePeople, webQueries } from '../../scripts/contact-search.mjs';

const FIX = join(PACK_ROOT, 'tests', 'fixtures', 'linkedin-guard');
const ACK = 'outreach:\n  linkedin_risk_ack: "2026-12-07"\n  school: "State University"\n';
const OPEN = 'chrome_in_schedule: "yes"\n';
const PASS = { result: 'pass' };
const at = (iso) => () => new Date(iso);
const cli = async (r, argv, deps = {}) => {
  const lines = [];
  const code = await main([...argv, '--root', r.root, '--data-dir', r.data, '--today', '2026-12-03'], { say: (l) => lines.push(l), nowFn: at('2026-12-03T16:00:00Z'), ...deps });
  return { code, out: lines.join('\n') };
};
const LIVE = ['Riley Sample • 2nd', 'University Recruiter at Example Robotics', '4 mutual connections', 'https://www.linkedin.com/in/riley-sample-ex/', 'Jordan Fixture • 2nd', 'Software Engineer at Example Robotics | State University alum', 'Pat Lead 3rd+', 'Engineering Manager'].join('\n');

test('a saved people-search page: people in the lanes, ranked, kept in contacts-found.tsv', async () => {
  const r = makeRoot({ config: ACK });
  try {
    const res = await cli(r, ['search', '--company', 'Example Robotics', '--file', join(FIX, 'people-search.html')]);
    assert.equal(res.code, 0, res.out);
    // A senior engineer is kept as the last engineer lane (round 3), so all four are in a lane, the senior one last.
    assert.match(res.out, /4 people read at Example Robotics, 4 in the outreach lanes/);
    assert.match(res.out, /1\. Riley Sample \| university-recruiter/);
    assert.match(res.out, /2\. Jordan Fixture \| alumni-engineer/);
    assert.match(res.out, /4\. Casey Stub \| senior-engineer/);
    const saved = r.read('data/contacts-found.tsv');
    assert.match(saved, /Morgan Mock/);
    assert.match(saved, /riley-sample-ex/);
  } finally {
    r.cleanup();
  }
});

test('a saved checkpoint page stops LinkedIn jobs and reads no people', async () => {
  const r = makeRoot({ config: ACK });
  try {
    const res = await cli(r, ['search', '--company', 'Example Robotics', '--file', join(FIX, 'checkpoint.html')]);
    assert.equal(res.code, 3);
    assert.match(res.out, /checkpoint page; LinkedIn jobs are stopped/);
    assert.equal(r.exists('data/contacts-found.tsv'), false);
  } finally {
    r.cleanup();
  }
});

test('a session search prints the browser-queue command and reads nothing', async () => {
  const r = makeRoot({ config: `${OPEN}${ACK}` });
  try {
    const res = await cli(r, ['search', '--company', 'Example Robotics'], { probe: PASS, readPage: async () => assert.fail('a session search reads nothing here') });
    assert.equal(res.code, 3);
    assert.match(res.out, /browser-queue\.mjs begin contacts:Example Robotics/);
  } finally {
    r.cleanup();
  }
});

test('a scheduled due search needs the acknowledgement, logs before the read, and waits at the hourly limit', async () => {
  const queue = ['Alpha Co', 'Beta Co', 'Gamma Co', 'Delta Co'].map((company) => ({ company }));
  const plain = makeRoot({ config: OPEN });
  try {
    const res = await cli(plain, ['due'], { probe: PASS, queue, readPage: async () => assert.fail('no read without the ack') });
    assert.equal(res.code, 3);
    assert.match(res.out, /risk notice not acknowledged/);
  } finally {
    plain.cleanup();
  }
  const r = makeRoot({ config: `${OPEN}${ACK}` });
  try {
    const urls = [];
    // PD-016 keeps only headlines naming the searched company as employer, so each page names the company it was read for.
    const readPage = async ({ url }) => {
      assert.match(r.read('data/action-log.tsv'), /linkedin\.contact_search/, 'logged before the read');
      urls.push(url);
      const company = queue.find((q) => url.includes(encodeURIComponent(q.company)))?.company ?? 'Example Robotics';
      return { ok: true, output: LIVE.replaceAll('Example Robotics', company) };
    };
    const res = await cli(r, ['due'], { probe: PASS, queue, readPage });
    assert.equal(res.code, 0, res.out);
    assert.equal(urls.length, 3, 'three people searches an hour');
    assert.ok(urls[0].startsWith('https://www.linkedin.com/search/results/people/'));
    assert.match(res.out, /3 of 4 due companies searched; stopped at Delta Co \(exit 4\)/);
    assert.match(r.read('data/contacts-found.tsv'), /Jordan Fixture/);
  } finally {
    r.cleanup();
  }
});

test('a signed-out read pauses LinkedIn jobs', async () => {
  const r = makeRoot({ config: `${OPEN}${ACK}` });
  try {
    const queue = [{ company: 'Example Robotics' }];
    const res = await cli(r, ['due'], { probe: PASS, queue, readPage: async () => ({ ok: true, output: 'Sign in to LinkedIn\nJoin now\nEmail or phone\nPassword' }) });
    assert.equal(res.code, 3);
    assert.match(res.out, /LinkedIn jobs are paused/);
    const next = await cli(r, ['due'], { probe: PASS, queue: [{ company: 'Sample Labs' }], readPage: async () => assert.fail('paused') });
    assert.match(next.out, /paused/);
  } finally {
    r.cleanup();
  }
});

test('parsePeople reads live result text; web queries and add cover the fallback', async () => {
  const people = parsePeople(LIVE, 'Example Robotics');
  assert.deepEqual(people.map((p) => [p.name, p.degree, p.mutual]), [['Riley Sample', 2, 4], ['Jordan Fixture', 2, 0], ['Pat Lead', 3, 0]]);
  assert.ok(webQueries('Example Robotics', 'State University').some((q) => q.includes('"State University"')));
  const r = makeRoot({ config: ACK });
  try {
    assert.equal((await cli(r, ['add', '--company', 'Example Robotics', '--name', 'Riley Sample', '--headline', 'Campus Recruiter', '--email', 'riley@example.com', '--email-source', 'company-page'])).code, 0);
    assert.match(r.read('data/contacts-found.tsv'), /riley@example.com\tcompany-page/);
    await assert.rejects(cli(r, ['add', '--company', 'Example Robotics', '--name', 'Jordan Fixture', '--headline', 'Engineer', '--email', 'jordan@example.com']), /email-source/);
  } finally {
    r.cleanup();
  }
});

test('a scheduled due search stops at the daily ceiling of people-search reads', async () => {
  const queue = ['Alpha Co', 'Beta Co'].map((company) => ({ company }));
  const r = makeRoot({ config: `${OPEN}${ACK}` });
  try {
    const earlier = Array.from({ length: DUE_READS_PER_DAY - 1 }, (_, i) => `2026-12-03\tEarlier Co ${i}\t1`);
    r.write('data/contact-search-reads.tsv', ['date\tcompany\tpage', '2026-12-02\tYesterday Co\t1', ...earlier, ''].join('\n'));
    const urls = [];
    const readPage = async ({ url }) => (urls.push(url), { ok: true, output: LIVE.replaceAll('Example Robotics', 'Alpha Co') });
    const res = await cli(r, ['due'], { probe: PASS, queue, readPage });
    assert.equal(res.code, 0, res.out);
    assert.equal(urls.length, 1, 'one read reaches the ceiling');
    assert.match(res.out, new RegExp(`${DUE_READS_PER_DAY} people-search reads today, the daily ceiling`));
    const again = await cli(r, ['due'], { probe: PASS, queue: [{ company: 'Gamma Co' }], readPage: async () => assert.fail('no read past the ceiling') });
    assert.equal(again.code, 0, again.out);
    assert.match(again.out, /the daily ceiling for scheduled searches/);
  } finally {
    r.cleanup();
  }
});
