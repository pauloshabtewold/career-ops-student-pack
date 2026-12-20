// lib/shared/session-answer.mjs: the grounding check a session's recorded answer passes, and the plan.session marker a
// session write leaves for the submit side. Pure functions; fake data only.
//
// Run:  node --test tests/shared/session-answer.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SOURCE_KINDS, checkSessionAnswer, markSession, parseSource } from '../../lib/shared/session-answer.mjs';

const SECRET = 'Zq7-secret';
const lookup = {
  saved: (key) => ({ work_auth: true, start_date: 'June 2027', secret: SECRET }[key] ?? null),
  profile: (key) => ({ 'candidate.phone': '555-0100', 'candidate.city': 'Columbus' }[key] ?? null),
  cvText: 'B.S. Computer Science, Ohio State University, 2026. Python, SQL.',
  ruleValue: (field) => (/relatives/i.test(field.label) ? 'No' : null),
  sensitive: (field) => /ssn|social security/i.test(field.label),
  knownKey: (label) => (/^are you authorized to work in the us\?$/i.test(label) ? 'work_authorization' : null),
};
const check = (field, value, source, extra = {}) => checkSessionAnswer({ field, value, source, lookup, ...extra });

// M-001-S5
test('M-001-S5 normal: saved, profile, cv, rule and user sources that trace are accepted with the option text the value picks', () => {
  assert.deepEqual(SOURCE_KINDS, ['saved', 'profile', 'cv', 'rule', 'handling', 'user']);
  assert.deepEqual(parseSource('handling:start_date'), { kind: 'handling', key: 'start_date' });
  assert.deepEqual(parseSource('saved:work_auth'), { kind: 'saved', key: 'work_auth' });
  assert.deepEqual(parseSource('rule:relatives'), { kind: 'rule', key: 'relatives' });
  assert.deepEqual(parseSource('cv'), { kind: 'cv', key: null });
  assert.equal(parseSource('memory:x'), null);
  assert.equal(parseSource('saved:'), null);
  assert.deepEqual(check({ label: 'Are you authorized to work in the US?', options: ['Yes', 'No'] }, 'yes', 'saved:work_auth'), { ok: true, value: 'Yes', source: { kind: 'saved', key: 'work_auth' } });
  assert.deepEqual(check({ label: 'Phone' }, '555-0100', 'profile:candidate.phone'), { ok: true, value: '555-0100', source: { kind: 'profile', key: 'candidate.phone' } });
  assert.equal(check({ label: 'School', type: 'combobox', options: ['Ohio State University', 'Ohio University'] }, 'Ohio State University', 'cv').value, 'Ohio State University');
  assert.equal(check({ label: 'Do you have relatives working here?', options: ['Yes', 'No'] }, 'No', 'rule:relatives').ok, true);
  assert.equal(check({ label: 'Pronouns' }, 'they/them', 'user').ok, true);
  assert.equal(check({ label: 'Start date', type: 'combobox', options: [] }, 'June 2027', 'saved:start_date').value, 'June 2027', 'a combobox with no read options keeps the typed value');
  assert.equal(check({ label: 'Citizenship Status', options: ['U.S. Citizen', 'Permanent Resident'] }, 'U.S. Citizen', 'user').value, 'U.S. Citizen');
});

// M-001-S10
test('M-001-S10 error: untraced sources, sensitive and protected fields, a missing option, an overlong value and an unknown source are refused with no value in the reason', () => {
  const cases = [
    [{ label: 'Start date' }, 'July 2027', 'saved:start_date', 'does not match saved:start_date'],
    [{ label: 'Start date' }, SECRET, 'saved:nothing', 'holds no answer'],
    [{ label: 'City' }, 'Dayton', 'profile:candidate.city', 'does not match profile:candidate.city'],
    [{ label: 'Skills' }, 'Kubernetes', 'cv', 'not found in cv.md'],
    [{ label: 'Do you have relatives working here?' }, 'Yes', 'rule:relatives', 'does not match the saved rule relatives'],
    [{ label: 'Social Security Number' }, SECRET, 'user', 'sensitive question'],
    [{ label: 'Citizenship Status', options: ['U.S. Citizen'] }, 'U.S. Citizen', 'saved:secret', 'protected question'],
    [{ label: 'Race' }, SECRET, 'profile:candidate.city', 'protected question', { eeo: 'eeo.race' }],
    [{ label: 'Preferred office', options: ['Austin', 'Boston'] }, SECRET, 'user', 'not one of the options'],
    [{ label: 'Nickname', maxlength: 4 }, SECRET, 'user', '4-character limit'],
    [{ label: 'Nickname' }, SECRET, 'memory:x', 'unknown source'],
    [{ label: 'Nickname' }, '   ', 'user', 'empty answer'],
  ];
  for (const [field, value, source, reason, extra] of cases) {
    const got = check(field, value, source, extra);
    assert.equal(got.ok, false, `${field.label} ${source}`);
    assert.ok(got.reason.includes(reason), got.reason);
    assert.ok(got.reason.includes(JSON.stringify(field.label)), got.reason);
    assert.ok(!got.reason.includes(SECRET), got.reason);
  }
  assert.ok(check({ label: 'Citizenship Status' }, 'x', 'saved:secret').reason.includes('An exact saved answer fills by code when the plan is built (fill-plan)'));
  assert.ok(!check({ label: 'Citizenship Status' }, 'x', 'saved:secret').reason.includes('refresh-fields'));
});

test('cv grounds only a whole word or phrase of 4 or more characters, never a yes/no answer and never a trap question', () => {
  const cvLookup = { ...lookup, cvText: 'Software engineer with knowledge of Node and React, November 2025' };
  const cv = (field, value) => checkSessionAnswer({ field, value, source: 'cv', lookup: cvLookup });
  assert.match(cv({ label: 'Have you ever been convicted of a felony?' }, 'No').reason, /cv is never its source/);
  assert.match(cv({ label: 'What is your current salary?' }, 'no').reason, /cv is never its source/);
  assert.match(cv({ label: 'Are you authorized to work in the US?', options: ['Yes', 'No'] }, 'No').reason, /yes\/no answer is never grounded/);
  assert.match(cv({ label: 'Framework' }, 'Rea').reason, /whole word or phrase of 4 or more/, 'too short');
  assert.match(cv({ label: 'Month' }, 'Novem').reason, /whole word or phrase/, 'a substring is not a word');
  assert.equal(cv({ label: 'Framework' }, 'React').ok, true);
  assert.equal(cv({ label: 'Stack' }, 'Node and React').ok, true, 'a phrase');
});

test('a saved EEO answer is grounded for its own EEO question: saved:eeo.<item> matching the caller\'s key and value', () => {
  const eeoLookup = { ...lookup, saved: (key) => ({ 'eeo.gender': 'Decline to self-identify', 'eeo.veteran': 'No' }[key] ?? null) };
  const field = { label: 'Gender', options: ['Female', 'Male', 'Decline to self-identify'] };
  const run = (value, source, eeo) => checkSessionAnswer({ field, value, source, lookup: eeoLookup, eeo });
  assert.equal(run('Decline to self-identify', 'saved:eeo.gender', 'eeo.gender').ok, true);
  assert.equal(run('Decline to self-identify', 'saved:eeo.gender', 'gender').ok, true, 'a bare EEO key names the same item');
  assert.match(run('Decline to self-identify', 'saved:eeo.veteran', 'eeo.gender').reason, /protected question/);
  assert.match(run('Female', 'saved:eeo.gender', 'eeo.gender').reason, /does not match saved:eeo\.gender/);
  assert.match(run('Decline to self-identify', 'saved:eeo.gender', null).reason, /protected question/, 'no EEO key: only the user');
});

// M-001-S16
test('M-001-S16 normal: markSession sets changed, at and the ordered label union, drops session.commit, holds no value and leaves the input unchanged', () => {
  const plan = { url: 'u', fields: [{ label: 'City', value: SECRET }], session: { changed: true, at: 't0', fields: ['City', 'School'], commit: { ok: true } } };
  const before = JSON.stringify(plan);
  const next = markSession(plan, ['School', '  Start   date ', 'Phone', ''], '2026-12-07T05:00:00.000Z');
  assert.deepEqual(next.session, { changed: true, at: '2026-12-07T05:00:00.000Z', fields: ['City', 'School', 'Start date', 'Phone'] });
  assert.equal(JSON.stringify(plan), before);
  assert.equal(next.fields, plan.fields);
  assert.ok(!JSON.stringify(next.session).includes(SECRET));
  assert.deepEqual(markSession({}, ['A'], 't').session, { changed: true, at: 't', fields: ['A'] });
});
