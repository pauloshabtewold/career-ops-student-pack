// Review fix 2026-12-13 (sixth review), group G4 job finding, short links, inbox mail routing and alert parsing (pack
// side): FD-2 / FD-D1 a github-lists go.vansh.nyc row the upstream plugin host appended to Pending is expanded by
// merge-post; FD-3 / FD-D2 a refused short-link target is no expansion failure, a run of real failures still stops, and a
// time budget bounds the whole run; LS-1 alert jobs whose title or company holds a footer word are kept, while real footer
// lines are still dropped; LS-2 the zapply redirect lookup reads the final address from a fetch that follows redirects
// itself (the upstream plugin host's ctx.fetch); PI-1 recruiter mail relayed by Indeed and employer messages sent through
// Handshake reach the outcome rules, not the alert rules; PI-2 the inbox pass runs the free title rules over the rows it
// merged. Synthetic companies, people and mail only; every fetch is a stub.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createResolver } from '../../plugins/github-lists/_resolve.mjs';
import { parseAlertEmail } from '../../lib/shared/alert-parsers.mjs';
import { classifyMail } from '../../lib/mail-classify.mjs';
import { expandLinks, mergePost } from '../../scripts/merge-post.mjs';
import { inboxPass } from '../../scripts/inbox-pass.mjs';
import { answerText, claudeStream, makeInboxRoot, msg, runPass } from '../helpers/inbox-harness.mjs';

const SHORT = (id) => `https://go.vansh.nyc/${id}`;
// A short-link host stub: id -> Location target, or an Error to throw.
const shortHost = (targets) => {
  const calls = [];
  const fetchFn = async (url) => {
    calls.push(String(url));
    const target = targets[String(url).split('/').pop()];
    if (target instanceof Error) throw target;
    return target ? new Response('', { status: 302, headers: { location: target } }) : new Response('', { status: 404 });
  };
  return { fetchFn, calls };
};

const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), 'g4-k-'));
  const data = join(dir, 'data');
  mkdirSync(data, { recursive: true });
  return { data, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
};

// ---- FD-2 / FD-D1 ----

test('FD-2 a go.vansh.nyc row the github-lists plugin appended to Pending is stored as the employer posting', async () => {
  const s = scratch();
  try {
    const gh = 'https://boards.greenhouse.io/acmerobotics/jobs/123';
    writeFileSync(join(s.data, 'pipeline.md'), `# Pipeline\n\n## Pending\n\n- [ ] ${SHORT('abc123')} | Acme Robotics | Software Engineer Intern | Austin, TX\n\n## Flagged\n\n## Skipped\n\n## Processed\n`);
    const host = shortHost({ abc123: gh });
    const res = await mergePost({ dataDir: s.data, today: '2026-12-13', fetchFn: host.fetchFn });
    const pipe = readFileSync(join(s.data, 'pipeline.md'), 'utf8');
    assert.deepEqual(host.calls, [SHORT('abc123')]);
    assert.match(pipe, /^- \[ \] https:\/\/boards\.greenhouse\.io\/acmerobotics\/jobs\/123 \| Acme Robotics \| Software Engineer Intern \| Austin, TX \| note: orig=https:\/\/go\.vansh\.nyc\/abc123$/m, pipe);
    assert.equal(res.stats.expanded, 1);
  } finally {
    s.cleanup();
  }
});

test('FD-2 once expanded, the same posting from another list is a url duplicate; a failed Pending expansion gets check=url and is not retried', async () => {
  const s = scratch();
  try {
    const gh = 'https://boards.greenhouse.io/acmerobotics/jobs/123';
    writeFileSync(join(s.data, 'pipeline.md'), `# Pipeline\n\n## Pending\n\n- [ ] ${SHORT('abc123')} | Acme Robotics | Software Engineer Intern | Austin, TX\n- [ ] ${SHORT('down1')} | Beta Labs | Data Intern | Remote\n\n## Flagged\n\n## Skipped\n\n## Processed\n`);
    writeFileSync(join(s.data, 'pipeline.staging.md'), `- [ ] ${gh} | Acme Robotics | Software Engineer Intern | Austin, TX | note: src=github:other-list\n`);
    const host = shortHost({ abc123: gh, down1: new Error('offline') });
    const res = await mergePost({ dataDir: s.data, today: '2026-12-13', fetchFn: host.fetchFn });
    assert.equal(res.stats.dupUrl, 1, 'the staged ATS row matches the expanded Pending row');
    const pipe = readFileSync(join(s.data, 'pipeline.md'), 'utf8');
    assert.match(pipe, /go\.vansh\.nyc\/down1 \| Beta Labs \| Data Intern \| Remote \| note: check=url/);
    const again = shortHost({});
    await mergePost({ dataDir: s.data, today: '2026-12-13', fetchFn: again.fetchFn });
    assert.deepEqual(again.calls, [], 'a checked or expanded Pending row is not fetched again');
  } finally {
    s.cleanup();
  }
});

test('FD-2 a dry run sends nothing for Pending short links and leaves them as they are', async () => {
  const s = scratch();
  try {
    const before = `# Pipeline\n\n## Pending\n\n- [ ] ${SHORT('abc123')} | Acme Robotics | Software Engineer Intern | Austin, TX\n\n## Flagged\n\n## Skipped\n\n## Processed\n`;
    writeFileSync(join(s.data, 'pipeline.md'), before);
    await mergePost({ dataDir: s.data, today: '2026-12-13', dryRun: true, fetchFn: () => assert.fail('a dry run fetches nothing') });
    assert.equal(readFileSync(join(s.data, 'pipeline.md'), 'utf8'), before);
  } finally {
    s.cleanup();
  }
});

// ---- FD-3 / FD-D2 ----

test('FD-3 three short links that land on LinkedIn or Indeed do not stop the expansion of later links', async () => {
  const host = shortHost({
    a: 'https://www.linkedin.com/jobs/view/1',
    b: 'https://www.linkedin.com/jobs/view/2',
    c: 'https://www.indeed.com/viewjob?jk=3',
    d: 'https://boards.greenhouse.io/acme/jobs/4',
    e: 'https://jobs.lever.co/acme/5',
  });
  const out = await expandLinks(['a', 'b', 'c', 'd', 'e'].map(SHORT), host.fetchFn);
  assert.equal(host.calls.length, 5);
  assert.equal(out.get(SHORT('d')), 'https://boards.greenhouse.io/acme/jobs/4');
  assert.equal(out.get(SHORT('e')), 'https://jobs.lever.co/acme/5');
  assert.equal(out.get(SHORT('a')), null);
});

test('FD-3 true positive: three failed requests in a row still stop the rest', async () => {
  const host = shortHost({ a: new Error('down'), b: new Error('down'), c: new Error('down'), d: 'https://boards.greenhouse.io/acme/jobs/4' });
  const out = await expandLinks(['a', 'b', 'c', 'd'].map(SHORT), host.fetchFn);
  assert.equal(host.calls.length, 3);
  assert.equal(out.get(SHORT('d')), null);
});

test('FD-D2 the time budget bounds a run of refused targets', async () => {
  let t = 0;
  const host = shortHost(Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`r${i}`, 'https://www.linkedin.com/jobs/view/1'])));
  const fetchFn = async (url) => {
    t += 10_000;
    return host.fetchFn(url);
  };
  const out = await expandLinks(Array.from({ length: 50 }, (_, i) => SHORT(`r${i}`)), fetchFn, { budgetMs: 60_000, now: () => t });
  assert.equal(host.calls.length, 6);
  assert.equal(out.size, 50, 'every link still gets an answer (null), so its row keeps check=url');
});

// ---- LS-1 ----

const footerWordAlert = (withAnchors) => ({
  from: 'LinkedIn Job Alerts <jobalerts-noreply@linkedin.com>',
  subject: 'New jobs for you',
  text: [
    'Your job alert for intern',
    '4 new jobs match your preferences.',
    '',
    'Privacy Analyst Intern',
    'Alpha Data · New York, NY',
    '',
    'Software Engineer Intern',
    'Beta Inc · Austin, TX',
    '',
    'Help Center Operations Associate',
    'Gamma Support · Remote',
    '',
    'Copyright Licensing Intern',
    'Delta Media · Los Angeles, CA',
    '',
    'Privacy Policy | Help Center | Unsubscribe',
    'Copyright 2026 Example Corporation',
    '© 2026 LinkedIn Corporation',
    'This email was sent to student@example.edu',
  ].join('\n'),
  anchors: withAnchors
    ? [
        { text: 'Privacy Analyst Intern', href: 'https://www.linkedin.com/comm/jobs/view/4200000001/' },
        { text: 'Software Engineer Intern', href: 'https://www.linkedin.com/comm/jobs/view/4200000002/' },
        { text: 'Help Center Operations Associate', href: 'https://www.linkedin.com/comm/jobs/view/4200000003/' },
        { text: 'Copyright Licensing Intern', href: 'https://www.linkedin.com/comm/jobs/view/4200000004/' },
      ]
    : [],
});

test('LS-1 jobs whose title holds privacy, help center or copyright are parsed, with and without anchors', () => {
  for (const withAnchors of [true, false]) {
    const titles = parseAlertEmail(footerWordAlert(withAnchors)).jobs.map((j) => `${j.title} @ ${j.company}`);
    assert.deepEqual(titles, ['Privacy Analyst Intern @ Alpha Data', 'Software Engineer Intern @ Beta Inc', 'Help Center Operations Associate @ Gamma Support', 'Copyright Licensing Intern @ Delta Media'], `anchors ${withAnchors}`);
  }
});

test('LS-1 a company named with a footer word keeps its job', () => {
  const res = parseAlertEmail({ from: 'LinkedIn Job Alerts <jobalerts-noreply@linkedin.com>', subject: 'x', text: 'Data Intern\nPrivacy Labs\nBoston, MA\n\nFooter line one\nUnsubscribe', anchors: [] });
  assert.deepEqual(res.jobs.map((j) => [j.title, j.company]), [['Data Intern', 'Privacy Labs']]);
});

test('LS-1 true positive: footer and header blocks are still never read as jobs', () => {
  const text = [
    'Privacy Policy | Help Center',
    'Example Corp · New York, NY',
    '',
    'Copyright 2026 Example Corporation',
    'Example Corp · New York, NY',
    '',
    '3 new jobs for you',
    'Example Corp · New York, NY',
    '',
    'Sent to student@example.edu',
    'Example Corp · New York, NY',
    '',
    'Jobs based on your profile',
    'Example Corp · New York, NY',
    '',
    'Read our privacy policy to learn more',
    'Example Corp · New York, NY',
  ].join('\n');
  assert.deepEqual(parseAlertEmail({ from: 'LinkedIn Job Alerts <jobalerts-noreply@linkedin.com>', subject: 'x', text, anchors: [] }).jobs, []);
});

// ---- LS-2 ----

// A fetch shaped like the upstream plugin host's guardedFetch: it follows every redirect itself and answers with the final
// response, whose url is the last address requested.
const followingFetch = (hops) => async (url) => {
  let current = String(url);
  while (hops[current]) current = hops[current];
  const res = new Response('<html></html>', { status: 200 });
  Object.defineProperty(res, 'url', { value: current });
  return res;
};

test('LS-2 a zapply link that redirects to the employer posting resolves under a fetch that follows redirects itself', async () => {
  const zap = 'https://zapply.jobs/l/x/abc';
  const gh = 'https://boards.greenhouse.io/acme/jobs/123';
  const { resolve } = createResolver({ fetch: followingFetch({ [zap]: gh }), sleep: async () => {}, limits: { aggregator_in_flight: 4, request_gap_ms: 0, resolver_pause_ms: 0 } });
  assert.deepEqual(await resolve({ company: 'Acme', title: 'Software Engineer Intern', url: zap }), { url: gh, how: 'redirect' });
});

test('LS-2 true positive: a final address on a forbidden host is never taken', async () => {
  const zap = 'https://zapply.jobs/l/x/abc';
  const { resolve } = createResolver({ fetch: followingFetch({ [zap]: 'https://www.linkedin.com/jobs/view/123' }), sleep: async () => {}, limits: { aggregator_in_flight: 4, request_gap_ms: 0, resolver_pause_ms: 0 }, deadline: Date.now() + 50 });
  const res = await resolve({ company: 'Acme', title: 'Software Engineer Intern', url: zap });
  assert.equal(res.url, null);
});

// ---- PI-1 ----

const ctx = { assessmentDomains: [], companies: [{ name: 'Acme' }, { name: 'Contoso Analytics' }] };

test('PI-1 recruiter mail relayed by Indeed and Handshake employer messages are not job alerts', () => {
  const relays = [
    msg('r-1', `Acme Recruiting <${['reply-abc123', 'indeedemail.com'].join('@')}>`, 'Interview request for Data Analyst at Acme', 'Could you share your availability for a call next week?'),
    msg('r-2', `Jane at Acme via Handshake <${['messages', 'joinhandshake.com'].join('@')}>`, 'New message from Jane at Acme', 'We decided not to move forward with your application.'),
    msg('r-3', `Acme <${['reply-def456', 'indeedemail.com'].join('@')}>`, 'Re: Software Intern at Acme', 'We regret to inform you the role was filled.'),
  ];
  const kinds = relays.map((m) => {
    const c = classifyMail(m, ctx);
    assert.equal(c.alert, undefined, `${m.id} is not left unseen for alert-mail`);
    return [c.kind, c.company];
  });
  assert.deepEqual(kinds, [['interview', 'Acme'], ['rejection', 'Acme'], ['rejection', 'Acme']], 'the employer is read from the text or the display name, so the outcome step proposes the status');
});

test('PI-1 true positive: Indeed and Handshake job alerts are still alerts', () => {
  const indeed = classifyMail(msg('a-1', 'Indeed <alert@indeed.com>', 'Data Intern at Contoso Analytics', 'New job'), ctx);
  assert.equal(indeed.kind, 'alert');
  const handshake = classifyMail(msg('a-2', 'Handshake <no-reply@joinhandshake.com>', 'New job match', 'x', { jobs: [{ title: 'Analyst Intern', company: 'Wingtip Partners', job_id: '8800123' }] }), ctx);
  assert.equal(handshake.kind, 'alert');
  const viaAlertMail = classifyMail(msg('a-3', `Indeed <${['jobalerts-noreply', 'indeed.com'].join('@')}>`, 'x', '', { text: 'Data Intern\nContoso Analytics · Austin, TX\n\nUnsubscribe', anchors: [] }), ctx);
  assert.equal(viaAlertMail.kind, 'alert', 'a full-body alert read (alert-mail) still stages its jobs');
});

// ---- PI-2 ----

test('PI-2 the inbox pass applies the title pre-filter FAIL lines to the rows it merged', async () => {
  const r = makeInboxRoot();
  try {
    const fail = 'TRIAGE: FAIL | https://example.com/jobs/1 | 0.0/5 | Title pre-filter: above entry level (Senior Engineer)\n';
    const { calls } = await runPass(r, {
      inboxPass,
      handlers: { claude: () => claudeStream({ answer: answerText([]) }), child: (args) => (args[0].endsWith('prefilter.mjs') ? fail : '') },
    });
    assert.deepEqual(calls.child.map((c) => c.script), ['merge-post.mjs', 'prefilter.mjs', 'apply-triage.mjs']);
  } finally {
    r.cleanup();
  }
});
