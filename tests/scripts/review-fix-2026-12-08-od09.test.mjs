// Review fix 2026-12-08, OD-09 (pack side): scripts/inbox.mjs sets Responded on a company reply only when the plain-reply
// phrase rule (lib/outcome-rules.mjs plainReply, with the cut-off snippet rule) passes, the sender is a person on the
// company's domain, the mail names the row's role exactly, the row is at Applied, no outcome mail from the company is in
// the same read, and the agent classifier answers `reply`. Any other company mail is a proposal. Ported from the personal
// OD-09 tests. Synthetic companies, people and mail only; the agent is a stub and set-status is a recording runner.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agentClassifier, main, namesRoleExactly } from '../../scripts/inbox.mjs';
import { plainReply } from '../../lib/outcome-rules.mjs';

const TODAY = '2026-12-09';
const DATE = '2026-12-08T15:00:00.000Z';
const HEAD = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n';
const FROM = 'Rae Recruiter <rae@examplerobotics.example.com>';
const PLAIN = 'Hi, thanks for sending your materials for the Software Intern role. I have passed your resume to the hiring manager and will be in touch.';
const ONE = [['1', '2026-11-01', 'Example Robotics', 'Software Intern', '4.0/5', 'Applied', 'no', 'none', '']];

function makeRoot(t, rows) {
  const root = mkdtempSync(join(tmpdir(), 'od09-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'data'));
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Chicago\npresets: []\n');
  writeFileSync(join(root, 'config', 'levers.yml'), 'T7: off\n');
  writeFileSync(join(root, 'data', 'applications.md'), HEAD + rows.map((r) => `| ${r.join(' | ')} |`).join('\n') + '\n');
  return root;
}

// mails are { id, from, subject, text }: the text goes in as the connector snippet. classify is the agent stub (or null
// for a run with no agent); t7On is passed straight through.
async function run(root, mails, { classify = async () => 'reply', t7On = false, extra = ['--classify-outcomes'] } = {}) {
  const input = join(root, `in-${mails.map((m) => m.id).join('-')}.json`);
  writeFileSync(input, JSON.stringify(mails.map((m) => ({ id: m.id, from: m.from, subject: m.subject, snippet: m.text, date: m.date ?? DATE }))));
  const calls = [];
  const lines = [];
  const asked = [];
  const stub = classify ? async (mail, opts) => (asked.push({ id: mail.id, role: opts?.role }), classify(mail, opts)) : undefined;
  await main(['--backend', 'connector', '--input', input, '--root', root, '--data-dir', join(root, 'data'), '--today', TODAY, ...extra], { runner: async (argv) => (calls.push(argv), { code: 0, stdout: '' }), assessmentDomains: [], out: (l) => lines.push(String(l)), t7On, ...(stub ? { classify: stub } : {}) });
  return { status: calls.filter((c) => c[0] === 'set-status.mjs'), lines, text: lines.join('\n'), asked };
}

test('OD-09 a filled-position mail never sets a status: agent answering, agent failing, T7 on', async (t) => {
  const mail = (id) => ({ id, from: FROM, subject: 'Software Intern', text: 'The Software Intern position has now been filled. Best of luck in your search.' });
  for (const [id, opts] of [['m-1', { t7On: true }], ['m-2', { classify: async () => null }], ['m-3', {}]]) {
    const r = await run(makeRoot(t, ONE), [mail(id)], opts);
    assert.deepEqual(r.status, [], `${id}\n${r.text}`);
    assert.match(r.text, new RegExp(`- ${id} Example Robotics: `), r.text);
  }
});

test('OD-09 a plain reply from the company sets Responded on the row it names when the agent says reply, with T7 off or on', async (t) => {
  for (const t7On of [false, true]) {
    const root = makeRoot(t, [
      ['1', '2026-11-01', 'Example Robotics', 'Data Intern', '3.5/5', 'Applied', 'no', 'none', ''],
      ['2', '2026-11-02', 'Example Robotics', 'Software Intern', '4.0/5', 'Applied', 'no', 'none', ''],
      ['3', '2026-11-02', 'Fabrikam Systems', 'Software Intern', '4.0/5', 'Applied', 'no', 'none', ''],
    ]);
    const r = await run(root, [{ id: `p-${t7On}`, from: FROM, subject: 'Re: Software Intern', text: PLAIN }], { t7On });
    assert.deepEqual(r.asked, [{ id: `p-${t7On}`, role: 'Software Intern' }], 'the agent is asked once, with the tracked role');
    assert.deepEqual(r.status.map((c) => c.slice(1, 4)), [['--row', '2', 'Responded']], r.text);
    assert.match(r.status[0][r.status[0].indexOf('--note') + 1], /^prior status Applied; from mail p-/);
    assert.match(r.text, /notice: Example Robotics: marked Responded/);
  }
});

test('OD-09 a plain reply stays a proposal when no agent runs, the agent fails, answers anything but reply, or the rows are ambiguous', async (t) => {
  const plain = (id) => [{ id, from: FROM, subject: 'Re: Software Intern', text: PLAIN }];
  const noAgent = await run(makeRoot(t, ONE), plain('none'), { classify: null, extra: [] });
  assert.deepEqual(noAgent.status, [], noAgent.text);
  assert.match(noAgent.text, /- none Example Robotics: no agent classified it/);
  for (const [label, answer] of [['fails', null], ['unclear', 'unclear'], ['interview', 'interview'], ['rejection', 'rejection']]) {
    const r = await run(makeRoot(t, ONE), plain(label), { classify: async () => answer });
    assert.deepEqual(r.status, [], `${label}\n${r.text}`);
    assert.match(r.text, new RegExp(`- ${label} Example Robotics: ${answer === null ? 'the agent call failed' : `agent said ${answer}`}; check by hand`), r.text);
  }
  const two = makeRoot(t, [
    ['1', '2026-11-01', 'Example Robotics', 'Data Intern', '3.5/5', 'Applied', 'no', 'none', ''],
    ['2', '2026-11-02', 'Example Robotics', 'Software Intern', '4.0/5', 'Applied', 'no', 'none', ''],
  ]);
  const amb = await run(two, [{ id: 'amb', from: FROM, subject: 'Re: your application', text: 'Hi, thanks for your note. I have passed your resume to the hiring manager.' }]);
  assert.deepEqual(amb.status, [], amb.text);
  assert.match(amb.text, /- amb Example Robotics: more than one open application here/);
  assert.deepEqual(amb.asked, [], 'no agent call for mail a plain check holds');
});

test('OD-09 a receipt, a no-reply or role-mailbox sender, an auto-reply, a closure or bulk mail from the company changes nothing, even when the agent says reply', async (t) => {
  const mails = [
    { id: 'r-1', from: FROM, subject: 'Application received', text: 'Thank you for applying to the Software Intern role. We received your application and our team will review it.' },
    { id: 'r-2', from: 'Example Robotics <no-reply@examplerobotics.example.com>', subject: 'Software Intern', text: 'Your materials for the Software Intern role are with our team.' },
    { id: 'r-3', from: FROM, subject: 'Example Robotics talent community newsletter', text: 'Welcome to our talent community newsletter. Here are stories from our engineering team.' },
    { id: 'r-4', from: 'Example Robotics Careers <careers@examplerobotics.example.com>', subject: 'Software Intern', text: 'Your materials for the Software Intern role are with our team.' },
    { id: 'r-5', from: 'Talent Team <talent.acquisition@examplerobotics.example.com>', subject: 'Software Intern', text: 'Your materials for the Software Intern role are with our team.' },
    { id: 'r-6', from: FROM, subject: 'Automatic reply: Software Intern', text: 'I am out of the office until Monday with limited access to email.' },
    { id: 'r-7', from: FROM, subject: 'Software Intern', text: 'I am currently on leave and will respond about the Software Intern role when I return.' },
    { id: 'r-8', from: FROM, subject: 'Software Intern', text: 'Thanks for submitting your application for Software Intern. Our team will review it shortly.' },
    { id: 'r-9', from: FROM, subject: 'Software Intern', text: 'Thank you so much for taking the time to apply for the Software Intern position.' },
    { id: 'r-10', from: FROM, subject: 'Software Intern', text: 'After careful consideration we have decided to move ahead with another applicant.' },
    { id: 'r-11', from: FROM, subject: 'Software Intern', text: 'We have chosen to pursue other applicants for the Software Intern role.' },
    { id: 'r-12', from: FROM, subject: 'Software Intern', text: 'We will not be progressing your application for the Software Intern role.' },
    { id: 'r-13', from: FROM, subject: 'Software Intern', text: 'The team has paused hiring for the Software Intern role due to a hiring freeze.' },
    { id: 'r-14', from: FROM, subject: 'Software Intern application', text: 'Hi, thank you for speaking with me about the Software Intern role. The team has selected someone else for this one, but I enjoyed our conversation.' },
    { id: 'r-15', from: FROM, subject: 'Software Intern', text: 'Hi, the Software Intern role went to an internal candidate. Wishing you all the best in your search.' },
    { id: 'r-16', from: FROM, subject: 'Re: Software Intern', text: 'Thanks. Let us set up a quick call about the Software Intern role on Tuesday at 2pm PT. Zoom link to follow.' },
    { id: 'r-17', from: FROM, subject: 'Re: Software Intern', text: 'Great, I have sent a calendar invite for Thursday at 10am about the Software Intern position.' },
    { id: 'r-18', from: FROM, subject: 'Re: Software Intern', text: 'Thanks for your email about the Software Intern role. I am traveling with limited access to email until December 12.' },
    { id: 'r-19', from: FROM, subject: 'Auto: Re: Software Intern application', text: 'I am out until 12/15. For the Software Intern search please contact my colleague Sam.' },
  ];
  for (const m of mails) {
    const r = await run(makeRoot(t, ONE), [m]);
    assert.deepEqual(r.status, [], `${m.id}\n${r.text}`);
  }
});

test('OD-09 a cold recruiter mail or a mail about another role stays a proposal on the only open row, even when the agent says reply', async (t) => {
  const mails = [
    { id: 'c-1', from: FROM, subject: 'Opportunity at Example Robotics', text: 'Hi, I came across your profile and think you would be a great fit for our Hardware Engineer team. Let me know if you are interested.' },
    { id: 'c-2', from: FROM, subject: 'Re: Data Analyst', text: 'Thanks for your note about the Data Analyst opening. I have passed your resume to that hiring manager.' },
    { id: 'c-3', from: FROM, subject: 'Opportunity at Example Robotics', text: 'Hi, I came across your profile and think you would be a great match for our Hardware Engineer team. Let me know if you are interested.' },
  ];
  for (const m of mails) {
    const r = await run(makeRoot(t, ONE), [m]);
    assert.deepEqual(r.status, [], `${m.id}\n${r.text}`);
    assert.match(r.text, new RegExp(`- ${m.id} Example Robotics: `), r.text);
  }
  const role = await run(makeRoot(t, ONE), [mails[1]]);
  assert.match(role.text, /- c-2 Example Robotics: plain reply that does not name this role; check by hand/, role.text);
});

test('OD-09 a snippet cut off before its point stays a proposal even when the agent says reply, and the agent is told so', async (t) => {
  const cut = 'Hi, thanks so much for your patience while the team reviewed applications for the Software Intern role. I wanted to let you know that after a lot of thought the team has';
  const long = `${'Hi, thanks for sending your materials for the Software Intern role and for the samples. '.repeat(2)}I passed them on.`;
  for (const [id, text] of [['cut-1', cut], ['cut-2', `${PLAIN.slice(0, -1)}...`], ['cut-3', long]]) {
    const m = { id, from: FROM, subject: 'Re: Software Intern', text };
    assert.equal(plainReply(m), false, id);
    const r = await run(makeRoot(t, ONE), [m]);
    assert.deepEqual(r.status, [], `${id}\n${r.text}`);
  }
  assert.equal(plainReply({ from: FROM, subject: 'Re: Software Intern', text: 'I passed your resume for the Software Intern role to the hiring manager. Best, Rae' }), true, 'a sign-off ends a plain reply');
});

test('OD-09 the classifier prompt carries the reply class, the cut-off rule and the tracked role, on the Sonnet tier', async (t) => {
  const root = makeRoot(t, ONE);
  const seen = [];
  const classify = agentClassifier({ agentPath: '/fake/claude', dataDir: join(root, 'data'), today: TODAY, runner: (cmd, args, opts) => (seen.push({ args, prompt: opts.input }), JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'reply', usage: { input_tokens: 300, output_tokens: 2 } })) });
  assert.equal(await classify({ id: 'x', from: FROM, subject: 'Re: Software Intern', snippet: PLAIN }, { role: 'Software Intern' }), 'reply');
  const { args, prompt } = seen[0];
  assert.match(prompt, /one word only: rejection, assessment, interview, offer, reply or unclear/);
  assert.match(prompt, /If the email is cut off before its point is clear, answer unclear\./);
  assert.match(prompt, /The tracked application is for the role "Software Intern"\. Answer reply only if the email is about that exact role/);
  assert.equal(args[args.indexOf('--model') + 1], 'sonnet');
});

test('OD-09 a plain reply whose text opens with "I" right after a subject naming the role still sets Responded', async (t) => {
  const m = { id: 'i-1', from: 'Jo Bsmith <jobsmith@examplerobotics.example.com>', subject: 'Re: Software Intern', text: 'I have passed your resume for the Software Intern role to the hiring manager.' };
  const r = await run(makeRoot(t, ONE), [m]);
  assert.deepEqual(r.status.map((c) => c.slice(1, 4)), [['--row', '1', 'Responded']], r.text);
});

test('OD-09 a plain reply about a longer title or a word containing the role is not about the tracked row; the agent is not asked', async (t) => {
  const cases = [
    ['Software Engineer', { id: 'sr-1', from: FROM, subject: 'Re: Senior Software Engineer', text: 'Thanks for your note about the Senior Software Engineer opening. I have passed your resume to that hiring manager.' }],
    ['Intern', { id: 'in-1', from: FROM, subject: 'Re: internal referral', text: 'Hi, I passed your profile to our internal recruiting team for the Hardware Engineer opening.' }],
  ];
  for (const [role, m] of cases) {
    const r = await run(makeRoot(t, [['1', '2026-11-01', 'Example Robotics', role, '4.0/5', 'Applied', 'no', 'none', '']]), [m]);
    assert.deepEqual(r.status, [], `${m.id}\n${r.text}`);
    assert.match(r.text, new RegExp(`- ${m.id} Example Robotics: plain reply that does not name this role; check by hand`), r.text);
    assert.deepEqual(r.asked, []);
  }
  assert.equal(namesRoleExactly({ subject: 'Re: Software Intern', snippet: 'I have passed it on.' }, 'Software Intern'), true);
  assert.equal(namesRoleExactly({ subject: 'Re: Software Engineer II', snippet: '' }, 'Software Engineer'), false);
});

test('OD-09 common rejection and phone-call templates and domain-qualified titles never set Responded, even when the agent says reply', async (t) => {
  const sign = (text) => `${text} Best, Rae`;
  const cases = [
    ['Software Engineer', { id: 'q-1', from: FROM, subject: 'Re: your note', text: 'Thanks for your note about the Embedded Software Engineer opening. I have passed your resume to that hiring manager.' }],
    ['Software Engineer', { id: 'q-2', from: FROM, subject: 'Re: your note', text: 'Thanks for your note about the Software Engineer, Backend opening. I have passed your resume to that hiring manager.' }],
    ['Engineer', { id: 'q-3', from: FROM, subject: 'Re: your note', text: 'Thanks for your note about the Hardware Engineer opening. I have passed your resume to that hiring manager.' }],
    ['Software Intern', { id: 'q-4', from: FROM, subject: 'Re: Software Intern', text: sign("Hi Sam, sorry, we won't be moving forward with your Software Intern application.") }],
    ['Software Intern', { id: 'q-5', from: FROM, subject: 'Re: Software Intern', text: sign('Hi Sam, we decided to move forward with a candidate whose background is a closer match for the Software Intern role.') }],
    ['Software Intern', { id: 'q-6', from: FROM, subject: 'Software Intern', text: sign('Hi Sam, the team felt your background is not the right fit for the Software Intern role at this time.') }],
    ['Software Intern', { id: 'q-7', from: FROM, subject: 'Software Intern', text: sign('Hi Sam, the team is pursuing other profiles for the Software Intern role.') }],
    ['Software Intern', { id: 'q-8', from: FROM, subject: 'Software Intern', text: sign('Hi Sam, we have gone with a different applicant for the Software Intern role.') }],
    ['Software Intern', { id: 'q-9', from: FROM, subject: 'Software Intern', text: sign('Hi Sam, could we connect by phone this week about the Software Intern role.') }],
    ['Software Intern', { id: 'q-10', from: FROM, subject: 'Software Intern', text: sign('Hi Sam, I would love to talk by phone this week about the Software Intern role.') }],
    ['Software Intern', { id: 'q-11', from: FROM, subject: 'Re: Software Intern', text: 'Hi Sam, I passed your resume for the Software Intern role to the hiring manager' }],
  ];
  for (const [role, m] of cases) {
    const r = await run(makeRoot(t, [['1', '2026-11-01', 'Example Robotics', role, '4.0/5', 'Applied', 'no', 'none', '']]), [m]);
    assert.deepEqual(r.status, [], `${m.id}\n${r.text}`);
  }
});

test('OD-09 only an Applied row moves to Responded: an Evaluated, Responded or Interview row named by a plain reply stays a proposal', async (t) => {
  for (const status of ['Evaluated', 'Responded', 'Interview']) {
    const r = await run(makeRoot(t, [['1', '2026-11-01', 'Example Robotics', 'Software Intern', '4.0/5', status, 'no', 'none', '']]), [{ id: `s-${status}`, from: FROM, subject: 'Re: Software Intern', text: PLAIN }]);
    assert.deepEqual(r.status, [], `${status}\n${r.text}`);
    assert.match(r.text, new RegExp(`- s-${status} Example Robotics: status is ${status}; only Applied moves to Responded; check by hand`), r.text);
  }
});

test('OD-09 a plain reply from a look-alike domain, or in the same read as outcome mail from the company, stays a proposal', async (t) => {
  const evil = await run(makeRoot(t, ONE), [{ id: 'e-1', from: 'Rae Recruiter <rae@examplerobotics.evil.example.com>', subject: 'Re: Software Intern', text: PLAIN }]);
  assert.deepEqual(evil.status, [], evil.text);
  assert.match(evil.text, /- e-1 Example Robotics: sender is not on the company's own domain/);
  const both = await run(makeRoot(t, ONE), [
    { id: 'o-1', from: FROM, subject: 'Re: Software Intern', text: PLAIN },
    { id: 'o-2', from: 'Example Robotics <careers@examplerobotics.example.com>', subject: 'Update', text: 'We have decided to move forward with other candidates for the Software Intern role.', date: '2026-12-08T18:00:00.000Z' },
  ], { classify: async (mail) => (mail.id === 'o-1' ? 'reply' : 'unclear') });
  assert.deepEqual(both.status, [], both.text);
  assert.match(both.text, /- o-1 Example Robotics: outcome mail from this company in the same read/);
});

test('OD-09 --propose-only and --dry-run list the Responded change without calling the agent or set-status', async (t) => {
  for (const flag of ['--propose-only', '--dry-run']) {
    const r = await run(makeRoot(t, ONE), [{ id: `d${flag}`, from: FROM, subject: 'Re: Software Intern', text: PLAIN }], { extra: ['--classify-outcomes', flag] });
    assert.deepEqual(r.status, [], r.text);
    assert.deepEqual(r.asked, []);
    assert.match(r.text, new RegExp(`- d${flag} Example Robotics: set Responded`));
  }
});
