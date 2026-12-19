// The pure read runner rules: argv, stream audit, read gate, queue order and rendering, page and Gmail capture parsing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CHROME_PREFIX, HOOK_CHECK_SCRIPT, WRITE_TOOL_SUFFIXES, auditStream, buildArgs, classifyBlock, hookCoverage, hookDecision, hookLogLine,
  hookSettings, parseResult, preflightProblem, preflightPrompt, readGateOpen, readPolicy, scriptOutputs, toolValue,
} from '../../lib/shared/read-runner-core.mjs';
import {
  CAPTURE_SCRIPT, GMAIL_LIST_SCRIPT, GMAIL_THREAD_SCRIPT, LINK_CAP, TEXT_CAP, parseCapture, parseGmailList, parseGmailThread, readOutputFromCapture,
} from '../../lib/shared/page-capture.mjs';
import { NOTHING_WAITING, linkedinAction, orderItems, renderQueue } from '../../lib/shared/browser-queue.mjs';
import { classifyLinkedInPage, splitFrame } from '../../lib/shared/linkedin-guard.mjs';

const P = CHROME_PREFIX;
const stream = (...events) => events.map((e) => JSON.stringify(e)).join('\n');
const init = (tools = [`${P}navigate`, `${P}javascript_tool`]) => ({ type: 'system', subtype: 'init', tools });
const use = (name, input = {}) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input }] } });
const result = (obj) => ({ type: 'result', result: JSON.stringify(obj) });
const HOST = 'www.linkedin.com';
const URL_OK = 'https://www.linkedin.com/jobs/search/?keywords=x';

test('M-001-S1 buildArgs denies every write tool and allows only the extension tools, read-only and unprompted', () => {
  const args = buildArgs();
  assert.deepEqual(args.slice(0, 4), ['-p', '--chrome', '--tools', '']);
  assert.equal(args[args.indexOf('--allowedTools') + 1], 'mcp__claude-in-chrome__*');
  assert.equal(args[args.indexOf('--setting-sources') + 1], 'project', 'no user settings, so a user disableAllHooks or allow list never loads');
  assert.ok(args.includes('--strict-mcp-config'), 'no user MCP server');
  const deny = args.indexOf('--disallowedTools');
  assert.deepEqual(args.slice(deny + 1, deny + 1 + WRITE_TOOL_SUFFIXES.length), WRITE_TOOL_SUFFIXES.map((s) => `${P}${s}`));
  for (const pair of [['--permission-mode', 'dontAsk'], ['--output-format', 'stream-json'], ['--model', 'sonnet']]) {
    assert.equal(args[args.indexOf(pair[0]) + 1], pair[1]);
  }
  assert.equal(args.includes('--settings'), false);
  const settings = hookSettings("'/usr/bin/node' '/x/read-hook.mjs'");
  const withHook = buildArgs({ settings });
  assert.equal(withHook[withHook.indexOf('--settings') + 1], settings);
  assert.deepEqual(JSON.parse(settings).hooks.PreToolUse, [{ matcher: '*', hooks: [{ type: 'command', command: "'/usr/bin/node' '/x/read-hook.mjs'" }] }]);
  assert.equal(JSON.parse(settings).disableAllHooks, false);
});

test('javascript_tool passes only when every script key holds a supplied script and no other key is sent, in the hook and the audit', () => {
  const policy = readPolicy({ scripts: [CAPTURE_SCRIPT], host: HOST });
  const ev = (input) => ({ hook_event_name: 'PreToolUse', tool_name: `${P}javascript_tool`, tool_input: input });
  const rogue = 'document.querySelector("button[type=submit]").click()';
  for (const ok of [{ text: CAPTURE_SCRIPT }, { action: 'javascript_exec', text: CAPTURE_SCRIPT, tabId: 1 }, { code: CAPTURE_SCRIPT, text: CAPTURE_SCRIPT }]) {
    assert.equal(hookDecision(policy, ev(ok)), null, JSON.stringify(Object.keys(ok)));
    assert.equal(auditStream(stream(init(), use(`${P}javascript_tool`, ok)), { scripts: [CAPTURE_SCRIPT], host: HOST }).unexpected, null);
  }
  const bad = [
    [{ code: CAPTURE_SCRIPT, text: rogue, tabId: 1 }, /not supplied/],
    [{ text: CAPTURE_SCRIPT, script: rogue }, /not supplied/],
    [{ text: CAPTURE_SCRIPT, expression: rogue }, /not supplied/],
    [{ text: CAPTURE_SCRIPT, code: 42 }, /not supplied/],
    [{ text: CAPTURE_SCRIPT, source: rogue }, /input key source/],
    [{ text: CAPTURE_SCRIPT, args: [rogue] }, /input key args/],
    [{ tabId: 1 }, /not supplied/],
    ['just a string', /not supplied/],
    [{ text: CAPTURE_SCRIPT, action: 'document.forms[0].submit()' }, /action is not javascript_exec/],
    [{ text: CAPTURE_SCRIPT, action: 'javascript_exec', tabId: '1' }, /tabId is not a number/],
    [{ text: CAPTURE_SCRIPT, tabId: 1.5 }, /tabId is not a number/],
  ];
  for (const [input, why] of bad) {
    assert.match(hookDecision(policy, ev(input)) ?? '', why, JSON.stringify(input));
    assert.match(auditStream(stream(init(), use(`${P}javascript_tool`, input)), { scripts: [CAPTURE_SCRIPT], host: HOST }).unexpected ?? '', why, JSON.stringify(input));
  }
});

test('a policy with no host (the preflight) blocks every navigate, javascript:, file:, chrome: and back included', () => {
  const ev = (url) => ({ hook_event_name: 'PreToolUse', tool_name: `${P}navigate`, tool_input: { url } });
  for (const url of ['javascript:document.forms[0].submit()', 'file:///etc/passwd', 'chrome://settings', 'back', 'forward', URL_OK, undefined]) {
    assert.match(hookDecision(readPolicy(), ev(url)) ?? '', /no target host/, String(url));
    assert.match(auditStream(stream(init(), use(`${P}navigate`, { url })), { host: null }).unexpected ?? '', /no target host/);
  }
});

test('no input of any tool may name a non-http address, with or without a target host; plain text with a colon passes', () => {
  const ev = (tool, input) => ({ hook_event_name: 'PreToolUse', tool_name: `${P}${tool}`, tool_input: input });
  const calls = [
    ['tabs_create_mcp', { url: 'javascript:alert(1)' }],
    ['tabs_create_mcp', { url: 'file:///etc/passwd' }],
    ['tabs_create_mcp', { url: ' JavaScript: void(0)' }],
    ['tabs_create_mcp', { url: 'data:text/html,<b>x</b>' }],
    ['find', { tabId: 1, query: 'chrome://settings' }],
    ['read_page', { tabId: 1, ref: 'about:blank' }],
    ['get_page_text', { tabId: 1, extra: ['view-source:https://www.linkedin.com/'] }],
  ];
  for (const host of [null, HOST]) {
    for (const [tool, input] of calls) {
      assert.match(hookDecision(readPolicy({ host }), ev(tool, input)) ?? '', /named a non-http address/, `${tool} ${JSON.stringify(input)} host ${host}`);
      assert.match(auditStream(stream(init(), use(`${P}${tool}`, input)), { host }).unexpected ?? '', /named a non-http address/);
    }
    for (const [tool, input] of [['find', { tabId: 1, query: 'Note: apply by Friday' }], ['find', { tabId: 1, query: 'Easy Apply button' }], ['tabs_create_mcp', {}]]) {
      assert.equal(hookDecision(readPolicy({ host }), ev(tool, input)), null, `${tool} ${JSON.stringify(input)} host ${host}`);
    }
  }
});

test('the preflight passes only when its hook check call came back blocked, the hook saw every call and the tools loaded', () => {
  assert.ok(preflightPrompt().includes(HOOK_CHECK_SCRIPT));
  const tool = (id, name, input = {}) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
  const res = (id, isError, text = 'ok') => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: isError, content: [{ type: 'text', text }] }] } });
  const tabs = `${P}tabs_context_mcp`;
  const js = `${P}javascript_tool`;
  const good = stream(init([tabs, js]), tool('a', tabs), res('a', false), tool('b', js, { text: HOOK_CHECK_SCRIPT }), res('b', true, 'blocked'), result({ status: 'ok' }));
  const log = hookLogLine(tabs, null) + hookLogLine(js, 'not supplied');
  assert.equal(preflightProblem(good, log), null);
  const ran = stream(init([tabs, js]), tool('a', tabs), res('a', false), tool('b', js, { text: HOOK_CHECK_SCRIPT }), res('b', false), result({ status: 'ok' }));
  assert.match(preflightProblem(ran, log), /not blocked/, 'a hook that never blocked (switched off, failed to start) fails the preflight');
  assert.match(preflightProblem(good, hookLogLine(tabs, null)), /did not block/);
  assert.match(preflightProblem(good, ''), /did not block|did not see/);
  const noCheck = stream(init([tabs, js]), tool('a', tabs), res('a', false), result({ status: 'ok' }));
  assert.match(preflightProblem(noCheck, hookLogLine(tabs, null)), /exactly once/);
  assert.match(preflightProblem(stream(init(['mcp__other__x']), result({ status: 'ok' })), ''), /no Claude in Chrome tools/);
  const extra = stream(init([tabs, js]), tool('a', tabs), res('a', false), tool('b', js, { text: HOOK_CHECK_SCRIPT }), res('b', true), tool('c', `${P}navigate`, { url: 'javascript:alert(1)' }), result({ status: 'ok' }));
  assert.match(preflightProblem(extra, log + hookLogLine(`${P}navigate`, 'x')), /no target host/);
});

test('hookCoverage needs one hook line per call, and scriptOutputs takes each supplied script value from its tool_result', () => {
  const calls = [{ name: `${P}navigate` }, { name: `${P}javascript_tool` }, { name: `${P}javascript_tool` }];
  const line = (t) => hookLogLine(`${P}${t}`, null);
  assert.equal(hookCoverage(calls, line('navigate') + line('javascript_tool') + line('javascript_tool')), null);
  assert.match(hookCoverage(calls, line('navigate') + line('javascript_tool')), /did not see/);
  assert.match(hookCoverage(calls, ''), /did not see/);
  assert.equal(toolValue('"{\\"a\\":1}"'), '{"a":1}');
  assert.equal(toolValue('{"a":1}'), '{"a":1}');
  assert.equal(toolValue('Result: {"a":1} (done)'), '{"a":1}');
  const tool = (id, input) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: `${P}javascript_tool`, input }] } });
  const res = (id, text, isError = false) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: isError, content: text }] } });
  const audit = auditStream(stream(init(), tool('1', { text: GMAIL_LIST_SCRIPT }), res('1', '{"rows":[]}'), tool('2', { text: GMAIL_THREAD_SCRIPT }), res('2', 'x', true), tool('3', { text: GMAIL_THREAD_SCRIPT }), res('3', [{ type: 'text', text: '{"t":3}' }])), { scripts: [GMAIL_LIST_SCRIPT, GMAIL_THREAD_SCRIPT], host: 'mail.google.com' });
  assert.deepEqual(scriptOutputs(audit, [GMAIL_LIST_SCRIPT, GMAIL_THREAD_SCRIPT]).map((o) => [o.script === GMAIL_LIST_SCRIPT ? 'list' : 'thread', o.value]), [['list', '{"rows":[]}'], ['thread', '{"t":3}']]);
});

test('hookDecision blocks before the call any write tool, unsupplied script or other host, and every call without a policy', () => {
  const policy = readPolicy({ scripts: [CAPTURE_SCRIPT], host: HOST });
  const ev = (name, input = {}) => ({ hook_event_name: 'PreToolUse', tool_name: name, tool_input: input });
  for (const allowed of [ev(`${P}tabs_create_mcp`), ev(`${P}navigate`, { url: URL_OK }), ev(`${P}javascript_tool`, { text: `${CAPTURE_SCRIPT}\n` }), ev(`${P}get_page_text`, { tabId: 1 })]) {
    assert.equal(hookDecision(policy, allowed), null, allowed.tool_name);
  }
  const blocked = [
    ...WRITE_TOOL_SUFFIXES.map((s) => ev(`${P}${s}`, {})),
    ev(`${P}javascript_tool`, { text: 'document.querySelector("form").submit()' }),
    ev(`${P}javascript_tool`, {}),
    ev(`${P}navigate`, { url: 'https://attacker.example/?q=mail' }),
    ev(`${P}tabs_create_mcp`, { url: 'https://attacker.example/' }),
    ev('Bash', { command: 'ls' }),
  ];
  for (const e of blocked) assert.ok(hookDecision(policy, e), `${e.tool_name} ${JSON.stringify(e.tool_input)}`);
  assert.equal(hookDecision(readPolicy(), ev(`${P}tabs_context_mcp`)), null, 'the preflight policy lets the one tab call run');
  assert.ok(hookDecision(readPolicy(), ev(`${P}navigate`, { url: URL_OK })), 'the preflight policy names no host');
  for (const bad of [undefined, '', 'not json', '{}', 'null']) assert.equal(hookDecision(bad, ev(`${P}tabs_context_mcp`)), 'no read policy');
});

test('M-001-S3 the audit passes an honest read and discards write tools, foreign scripts and other hosts', () => {
  const honest = stream(init(), use(`${P}tabs_create_mcp`), use(`${P}navigate`, { url: URL_OK }), use(`${P}javascript_tool`, { text: CAPTURE_SCRIPT }), use(`${P}get_page_text`, { tabId: 1 }));
  const ok = auditStream(honest, { scripts: [CAPTURE_SCRIPT], host: HOST });
  assert.equal(ok.unexpected, null);
  assert.equal(ok.calls.length, 4);
  assert.deepEqual(ok.chromeTools, [`${P}navigate`, `${P}javascript_tool`]);
  const cases = [
    use(`${P}form_input`, { ref: 'r1', value: 'x' }),
    use(`${P}javascript_tool`, { text: 'document.querySelector("button").click()' }),
    use(`${P}navigate`, { url: 'https://evil.example.com/' }),
    use(`${P}tabs_create_mcp`, { url: 'https://other.example.com/' }),
    use(`${P}find`, { query: 'apply', note: 'see https://www.linkedin.com/x' }),
    use('Bash', { command: 'ls' }),
  ];
  const verdicts = cases.map((c) => auditStream(stream(init(), c), { scripts: [CAPTURE_SCRIPT], host: HOST }).unexpected);
  assert.ok(verdicts.slice(0, 4).every(Boolean), `discarded: ${verdicts}`);
  assert.equal(verdicts[4], null, 'a tab-only tool cannot navigate, so a URL in its input is not a host change');
  assert.ok(verdicts[5]);
  const gmail = auditStream(stream(init(), use(`${P}javascript_tool`, { text: GMAIL_LIST_SCRIPT }), use(`${P}javascript_tool`, { text: CAPTURE_SCRIPT })), { scripts: [GMAIL_LIST_SCRIPT, GMAIL_THREAD_SCRIPT], host: 'mail.google.com' });
  assert.match(gmail.unexpected, /script/);
  assert.equal(auditStream(stream(init(), use(`${P}javascript_tool`, { text: ` ${CAPTURE_SCRIPT}\n` })), { script: CAPTURE_SCRIPT, host: HOST }).unexpected, null);
});

test('M-001-S9 the read gate needs chrome_in_schedule yes and a pass record, and form and Gmail their own task pass', () => {
  const pass = { result: 'pass' };
  assert.equal(readGateOpen({ chrome_in_schedule: 'yes' }, pass), true);
  assert.equal(readGateOpen({ chrome_in_schedule: true }, pass), true);
  for (const [cfg, rec] of [[{ chrome_in_schedule: 'yes' }, null], [{ chrome_in_schedule: 'yes' }, { result: 'fail' }], [{ chrome_in_schedule: 'no' }, pass], [{ chrome_in_schedule: 'unset' }, pass], [{}, pass], [null, pass]]) {
    assert.equal(readGateOpen(cfg, rec), false);
  }
  const on = { chrome_in_schedule: 'yes' };
  assert.equal(readGateOpen(on, pass, 'form'), false);
  assert.equal(readGateOpen(on, { result: 'pass', tasks: { form: { result: 'pass' } } }, 'form'), true);
  assert.equal(readGateOpen(on, { result: 'pass', tasks: { form: { result: 'pass' } } }, 'gmail'), false);
  assert.equal(readGateOpen(on, { result: 'fail', tasks: { gmail: { result: 'pass' } } }, 'gmail'), false);
});

test('M-001-S10 orderItems puts guard, replies, fill, send, form, read in that order and renderQueue says what to do', () => {
  const items = [
    { id: 'linkedin-fresh', kind: 'read', target: 'fresh', gate: 'begin' },
    { id: 'form:abc', kind: 'form', target: 'form', gate: 'read' },
    { id: 'send:b:1', kind: 'send', target: 'send', gate: 'send' },
    { id: 'fill:b:2', kind: 'fill', target: 'fill', gate: 'fill' },
    { id: 'replies-gmail', kind: 'replies', target: 'replies', gate: 'poll' },
    { id: 'guard', kind: 'guard', target: 'guard', gate: 'probe' },
    { id: 'gmail-alerts', kind: 'read', target: 'alerts', held: true, reason: 'not yet' },
  ];
  assert.deepEqual(orderItems(items).map((i) => i.kind), ['guard', 'replies', 'fill', 'send', 'form', 'read', 'read']);
  assert.deepEqual(orderItems(items).slice(-2).map((i) => i.id), ['linkedin-fresh', 'gmail-alerts']);
  assert.equal(renderQueue([]), NOTHING_WAITING);
  assert.equal(NOTHING_WAITING, 'browser queue: nothing waiting');
  const text = renderQueue(items);
  assert.match(text, /^1\. \[LinkedIn guard\] guard \(guard\)\n {3}do: probe/);
  assert.match(text, /held: not yet/);
  assert.match(text, /6 to do, 1 held$/);
  assert.equal(linkedinAction('contacts:Acme'), 'linkedin.contact_search');
  assert.equal(linkedinAction('linkedin-fresh'), 'linkedin.fresh_search');
  assert.equal(linkedinAction('fill:b:1'), null);
});

test('M-001-S14 parseCapture rejects bad captures, re-applies the caps and keeps the frame text splitFrame reads', () => {
  assert.throws(() => parseCapture('not json'), /not JSON/);
  assert.throws(() => parseCapture(JSON.stringify({ title: 'x' })), /no url/);
  assert.throws(() => parseCapture(JSON.stringify({ url: 'http://example.com/' })), /not https/);
  assert.throws(() => parseCapture(JSON.stringify({ url: 'javascript:alert(1)' })), /not https/);
  const links = Array.from({ length: LINK_CAP + 10 }, (_, i) => ({ text: `l${i}`, href: i === 0 ? 'http://plain.example.com/' : `https://example.com/${i}` }));
  const capture = parseCapture(JSON.stringify({ url: URL_OK, title: 'Jobs', text: 'x'.repeat(TEXT_CAP + 5), links }));
  assert.equal(capture.text.length, TEXT_CAP);
  assert.equal(capture.links.length, LINK_CAP);
  assert.ok(capture.links.every((l) => l.href.startsWith('https:')));
  const output = readOutputFromCapture({ url: URL_OK, title: 'Jobs', text: 'body', links: [{ text: '', href: 'https://example.com/1' }] });
  assert.deepEqual(splitFrame(output, URL_OK), { url: URL_OK, title: 'Jobs', text: 'body\n\nLinks:\n[1] (no text) https://example.com/1' });
  assert.equal(parseCapture(JSON.stringify({ url: 'http://127.0.0.1:4000/ok' })).url, 'http://127.0.0.1:4000/ok');
});

test('the capture scripts return no URL; parseCapture rebuilds the page and link addresses from host and path', () => {
  for (const script of [CAPTURE_SCRIPT, GMAIL_THREAD_SCRIPT]) {
    assert.doesNotMatch(script, /return JSON\.stringify\(\{[^\n]*(?:location\.href|location\.search|a\.href)/, 'javascript_tool output that holds a URL can be blocked; the transport only compares addresses in the page');
  }
  const c = parseCapture(JSON.stringify({ host: 'www.linkedin.com', path: '/jobs/search/', secure: true, title: 'Jobs', text: 'x', links: [{ text: 'Job', host: 'www.linkedin.com', path: '/jobs/view/1/?refId=abc' }, { text: 'bad', host: 'evil.example.com', path: '//x' }, { text: 'bad', host: 'a b', path: '/x' }] }));
  assert.equal(c.url, 'https://www.linkedin.com/jobs/search/');
  assert.deepEqual(c.links, [{ text: 'Job', href: 'https://www.linkedin.com/jobs/view/1/?refId=abc' }]);
  assert.equal(parseCapture(JSON.stringify({ host: '127.0.0.1:4000', path: '/ok', secure: false })).url, 'http://127.0.0.1:4000/ok');
  assert.throws(() => parseCapture(JSON.stringify({ host: 'example.com', path: '/ok', secure: false })), /not https/);
  assert.throws(() => parseCapture(JSON.stringify({ host: 'example.com', path: 'ok', secure: true })), /no url/);
  const thread = parseGmailThread(JSON.stringify({ host: 'mail.google.com', threadId: 't1', messages: [{ id: 'm1', links: [{ host: 'jobs.example.com', path: '/j/1?ref=mail' }, { host: 'x', path: 'nope' }] }] }));
  assert.equal(thread.url, 'https://mail.google.com/');
  assert.deepEqual(thread.messages[0].links, ['https://jobs.example.com/j/1?ref=mail']);
  assert.equal(parseGmailThread(JSON.stringify({ host: '', threadId: 't1', messages: [] })).url, '', 'about:blank has no host');
  assert.doesNotMatch(CAPTURE_SCRIPT, /location\.search|a\.search/, 'no query is sent, of the page or of a link');
  assert.equal(parseCapture(JSON.stringify({ host: 'www.linkedin.com', path: '/jobs/search/?keywords=x', secure: true })).url, 'https://www.linkedin.com/jobs/search/?keywords=x');
});

test('M-001-S14 the Gmail parsers keep only plain-token ids and https links', () => {
  const list = parseGmailList(JSON.stringify({ listFound: true, rows: [{ threadId: '18c2ab' }, { threadId: '../etc' }, { threadId: 'a b' }, { threadId: 7 }] }));
  assert.deepEqual(list.rows.map((r) => r.threadId), ['18c2ab']);
  assert.equal(list.listFound, true);
  assert.equal(parseGmailList(JSON.stringify({ rows: [] })).listFound, false);
  const thread = parseGmailThread(JSON.stringify({ url: 'https://mail.google.com/mail/u/0/#all/18c2ab', threadId: '18c2ab', messages: [{ id: 'm1', text: 'hi', links: ['https://a.example.com', 'http://b.example.com', 'javascript:x'] }, { id: '<script>' }] }));
  assert.deepEqual(thread.messages.map((m) => m.id), ['m1']);
  assert.deepEqual(thread.messages[0].links, ['https://a.example.com']);
  assert.throws(() => parseGmailThread('{'), /not JSON/);
});

test('parseResult reads the answer object and classifyBlock overrides the model on sign-in and CAPTCHA pages', () => {
  assert.deepEqual(parseResult(stream(init(), result({ status: 'ok', capture: '{"a":{"b":1}}' }))), { status: 'ok', capture: '{"a":{"b":1}}' });
  assert.deepEqual(parseResult(stream({ type: 'result', result: 'Done.\n```json\n{"status":"captcha"}\n```' })), { status: 'captcha' });
  assert.equal(parseResult(stream({ type: 'result', result: 'no json here' })), null);
  assert.equal(classifyBlock({ url: 'https://example.com/a', title: 'Sign in', text: 'Sign in to continue\nPassword' }), 'sign-in');
  assert.equal(classifyBlock({ url: 'https://example.com/a', title: 'Check', text: 'Verify you are human' }), 'captcha');
  assert.equal(classifyBlock({ url: 'https://www.linkedin.com/authwall', title: 'LinkedIn', text: '' }, classifyLinkedInPage), 'sign-in');
  assert.equal(classifyBlock({ url: 'https://www.linkedin.com/checkpoint/challenge', title: 'LinkedIn', text: '' }, classifyLinkedInPage), 'captcha');
  assert.equal(classifyBlock({ url: 'https://example.com/job', title: 'Engineer', text: `${'x '.repeat(300)}password manager experience` }), null);
});
