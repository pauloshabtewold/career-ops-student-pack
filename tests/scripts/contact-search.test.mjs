// scripts/contact-search.mjs: the people search reads LinkedIn only after the risk acknowledgement, under the guard and
// the hourly limit (logged before the read); a saved page is read for people in the outreach lanes; web queries and add
// cover the fallback. Synthetic people and companies only; the saved pages are tests/fixtures/linkedin-guard/*.html.
//
// Run:  node --test tests/scripts/contact-search.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PACK_ROOT, makeRoot } from '../helpers/script-harness.mjs';
import { main, parsePeople, webQueries } from '../../scripts/contact-search.mjs';

const FIX = join(PACK_ROOT, 'tests', 'fixtures', 'linkedin-guard');
const ACK = 'outreach:\n  linkedin_risk_ack: "2026-12-07"\n  school: "State University"\n';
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
    assert.match(res.out, /4 people read at Example Robotics, 3 in the outreach lanes/);
    assert.match(res.out, /1\. Riley Sample \| university-recruiter/);
    assert.match(res.out, /2\. Jordan Fixture \| alumni-engineer/);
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

test('a live search needs the acknowledgement, logs before the read, and waits at the hourly limit', async () => {
  const plain = makeRoot();
  try {
    const res = await cli(plain, ['search', '--company', 'Example Robotics'], { runner: () => assert.fail('no read without the ack') });
    assert.equal(res.code, 3);
    assert.match(res.out, /risk notice not acknowledged/);
  } finally {
    plain.cleanup();
  }
  const r = makeRoot({ config: ACK });
  try {
    const calls = [];
    const runner = (cmd, args) => {
      calls.push(args);
      assert.match(r.read('data/action-log.tsv'), /linkedin\.contact_search/, 'logged before the read');
      return LIVE;
    };
    for (let i = 0; i < 3; i++) assert.equal((await cli(r, ['search', '--company', 'Example Robotics'], { runner })).code, 0);
    assert.equal(calls.length, 3);
    assert.ok(calls[0].some((a) => a.startsWith('https://www.linkedin.com/search/results/people/')));
    const fourth = await cli(r, ['search', '--company', 'Example Robotics'], { runner });
    assert.equal(fourth.code, 4);
    assert.equal(calls.length, 3);
    assert.match(r.read('data/contacts-found.tsv'), /Jordan Fixture/);
  } finally {
    r.cleanup();
  }
});

test('a signed-out read pauses LinkedIn jobs', async () => {
  const r = makeRoot({ config: ACK });
  try {
    const res = await cli(r, ['search', '--company', 'Example Robotics'], { runner: () => 'Sign in to LinkedIn\nJoin now\nEmail or phone\nPassword' });
    assert.equal(res.code, 3);
    assert.match(res.out, /LinkedIn jobs are paused/);
    const next = await cli(r, ['search', '--company', 'Example Robotics'], { runner: () => assert.fail('paused') });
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
