// lib/shared/application-writing.mjs: letter and answer sizes, the writing section added to the one tailoring call, reply
// parsing, the locked-fact check of generated prose, the letter and why-us checks, the repair prompt, the repetition
// check, the base letter and the package ids. Pure functions; no model call. Fake data only.
//
// Run:  node --test tests/shared/application-writing.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  answerShape, baseLetterText, checkAnswer, checkLetter, commonPhrases, factProblems, joinLetter, letterOf, letterShape, packageRecord, parseWritingReply,
  repeatedPhrases, wordCount, writingPrompt, writingRepairPrompt, writingSection,
} from '../../lib/shared/application-writing.mjs';
import { tailorPrompt } from '../../lib/shared/resume-tailor.mjs';

const BULLETS = ['Built a Flask service that served catalog data to 3 internal teams', 'Cut page load time by 40% by caching queries in Redis'];
const CV = `# Alex Sample\n## Experience\n### Acme Widgets\n- ${BULLETS[0]}\n- ${BULLETS[1]}\n## Skills\nPython, Flask, Redis, SQL\n`;
const POSTING = 'Globex builds route planning software used by 200 delivery fleets. You will write Python services and work with our dispatch team.';
const TIES = ['I grew up helping at my family\'s delivery business'];
const ctx = { sources: [CV, ...TIES], names: ['Globex', 'Software Engineer Intern', 'Alex Sample'], company: 'Globex', role: 'Software Engineer Intern', vocabulary: ['Python', 'Flask', 'Redis', 'SQL'] };

const words = (n, w = 'work') => Array.from({ length: n }, () => w).join(' ');

test('letterShape: 3 paragraphs of 180-220 words, 2 paragraphs at 90-100% of a short limit, character limits exact', () => {
  assert.deepEqual(letterShape({}), { paragraphs: 3, minWords: 180, maxWords: 220, minChars: null, maxChars: null });
  assert.deepEqual(letterShape({ words: 150 }), { paragraphs: 2, minWords: 135, maxWords: 150, minChars: null, maxChars: null });
  assert.deepEqual(letterShape({ chars: 1000 }), { paragraphs: 2, minWords: null, maxWords: null, minChars: 900, maxChars: 1000 });
  assert.deepEqual(letterShape({ chars: 4000 }), { paragraphs: 3, minWords: 180, maxWords: 220, minChars: null, maxChars: 4000 });
});

test('answerShape: 90-100% of a stated limit, 100-150 words with none', () => {
  assert.deepEqual(answerShape({}), { minWords: 100, maxWords: 150, minChars: null, maxChars: null });
  assert.deepEqual(answerShape({ words: 200 }), { minWords: 180, maxWords: 200, minChars: null, maxChars: null });
  assert.deepEqual(answerShape({ chars: 500 }), { minWords: null, maxWords: null, minChars: 450, maxChars: 500 });
});

test('writingSection asks only for what the form needs, in the tailoring call, with the posting still fenced', () => {
  const none = writingSection({ talk: true });
  assert.ok(!none.extra.some((l) => l.startsWith('LETTER')));
  assert.match(none.reply, /"talk"/);
  assert.doesNotMatch(none.reply, /"letter"|"answers"/);
  const both = writingSection({ letter: letterShape({}), answers: [{ id: 'q1', label: 'Why Globex? (150 words)', kind: 'why-us', shape: answerShape({ words: 150 }) }], ties: TIES, baseLetter: 'I am drawn to [Company]...', company: 'Globex', role: 'Software Engineer Intern', avoid: ['i am excited to apply'] });
  const prompt = tailorPrompt({ bullets: [{ id: 'b1', entry: 'Acme', text: BULLETS[0] }], posting: POSTING, extra: both.extra, reply: both.reply });
  assert.match(prompt, /LETTER: the body of a cover letter about the candidate for the Software Engineer Intern role at Globex: exactly 3 paragraphs, 180 to 220 words/);
  assert.match(prompt, /\[q1\] \(why-us, 135 to 150 words\)/);
  assert.match(prompt, /company_fact/);
  assert.match(prompt, /- I grew up helping/);
  assert.match(prompt, /<<<BASE [0-9a-f]{16}>>>/);
  assert.match(prompt, /Do not reuse these phrases from earlier letters: "i am excited to apply"/);
  assert.match(prompt, /Reply with JSON only: \{"bullets": .*"letter": .*"answers": /);
  assert.equal((prompt.match(/Reply with JSON only/g) ?? []).length, 1);
  assert.match(prompt, /<<<POSTING [0-9a-f]{16}>>>/);
});

test('writingSection asks for reworded-question matches only when both lists are given', () => {
  const m = writingSection({ matches: { unknown: [{ id: 'u1', label: 'Are you able to work in the US without a visa?' }], saved: [{ id: 's1', label: 'will you now or in the future require visa sponsorship' }] } });
  assert.ok(m.extra.some((l) => l.startsWith('MATCHES')));
  assert.match(m.reply, /"matches"/);
  assert.ok(!writingSection({ matches: { unknown: [{ id: 'u1', label: 'x' }], saved: [] } }).extra.some((l) => l.startsWith('MATCHES')));
});

test('writingPrompt is a letter-only call when there are no bullets to reword', () => {
  const p = writingPrompt({ facts: BULLETS, posting: POSTING, letter: letterShape({}), company: 'Globex', role: 'Software Engineer Intern' });
  assert.match(p, /RESUME BULLETS \(the candidate facts\):\n- Built a Flask/);
  assert.doesNotMatch(p, /"bullets"/);
  assert.match(p, /"letter"/);
});

test('parseWritingReply reads letter, answers, matches and talk notes; a bad reply is not ok', () => {
  const r = parseWritingReply('```json\n{"bullets":[{"id":"b1","text":"x","talk":"Explain the cache."}],"letter":["One.","Two."],"answers":[{"id":"q1","text":"Because.","company_fact":"route planning","tie":"family"}],"matches":[{"id":"u1","saved":"s1"}]}\n```');
  assert.equal(r.ok, true);
  assert.deepEqual(r.letter, ['One.', 'Two.']);
  assert.equal(r.answers.get('q1').company_fact, 'route planning');
  assert.deepEqual(r.matches, [{ id: 'u1', saved: 's1' }]);
  assert.equal(r.talk.get('b1'), 'Explain the cache.');
  assert.equal(parseWritingReply('{"letter":"Para one.\\n\\nPara two."}').letter.length, 2);
  assert.equal(parseWritingReply('not json').ok, false);
});

test('factProblems: a number, tool, name or scope word no source backs is flagged; sentence starts are not names', () => {
  assert.deepEqual(factProblems('At Acme Widgets I built a Flask service for 3 teams. Globex can use that.', ctx), []);
  const bad = factProblems('I led a Kubernetes rollout that cut costs by 25% for Initech.', ctx);
  assert.ok(bad.some((p) => /number 25%/.test(p)));
  assert.ok(bad.some((p) => /name Kubernetes|tool Kubernetes/.test(p)));
  assert.ok(bad.some((p) => /name Initech/.test(p)));
  assert.ok(bad.some((p) => /scope word led/.test(p)));
  assert.deepEqual(factProblems('Your fleets cover 200 cities.', { ...ctx, companyText: POSTING }).filter((p) => /200/.test(p)), []);
});

test('checkLetter: body only, names the company, paragraph count and size', () => {
  const para = (n) => `${words(n)}.`;
  const ok = checkLetter([`Globex is hiring a Software Engineer Intern. ${para(70)}`, `At Acme Widgets I built a Flask service for 3 teams. ${para(60)}`, para(70)], letterShape({}), ctx);
  assert.deepEqual(ok.hard, []);
  assert.equal(ok.text.split('\n\n').length, 3);
  const greet = checkLetter(['Dear team, Globex rocks.', para(10), 'Sincerely,'], letterShape({}), ctx);
  assert.ok(greet.hard.some((p) => /greeting or sign-off/.test(p)));
  // r3: a letter under its size is a hard problem the repair call fixes (it was a soft note).
  assert.ok(greet.hard.some((p) => /under 180/.test(p)));
  const long = checkLetter([`Globex ${para(140)}`, para(140)], letterShape({ words: 150 }), ctx);
  assert.ok(long.hard.some((p) => /over the limit of 150/.test(p)));
  assert.ok(checkLetter([para(80), para(80), para(80)], letterShape({}), ctx).hard.some((p) => /does not name the company/.test(p)));
});

// PD-052: a why-us answer also names a contribution drawn from a resume bullet.
test('checkAnswer: a why-us answer needs a posting fact it uses, a bullet-backed contribution and a stated tie, within its size', () => {
  const need = { id: 'q1', label: 'Why Globex?', kind: 'why-us', shape: answerShape({ words: 60 }) };
  const text = `Globex builds route planning software used by delivery fleets, and I grew up helping at my family's delivery business. I built a Flask service that served catalog data to 3 internal teams and would bring that to your dispatch tools. ${words(12)}`;
  const good = checkAnswer({ text, company_fact: 'route planning software used by 200 delivery fleets', tie: TIES[0] }, need, { ...ctx, companyText: POSTING, ties: TIES });
  assert.deepEqual(good.hard, []);
  const made = checkAnswer({ text, company_fact: 'Globex won an award in 2025', tie: 'I love maps' }, need, { ...ctx, companyText: POSTING, ties: TIES });
  assert.ok(made.hard.some((p) => /not quoted from the posting/.test(p)));
  assert.ok(made.hard.some((p) => /tie is not one the candidate stated/.test(p)));
  assert.ok(checkAnswer({ text: words(70) }, need, ctx).hard.some((p) => /over the limit of 60/.test(p)));
  assert.ok(checkAnswer(null, need, ctx).hard.length);
});

test('writingRepairPrompt lists each failed part with its problems and asks only for those parts', () => {
  const p = writingRepairPrompt({ failures: [{ id: 'q1', label: 'Why Globex?', kind: 'why-us', shape: answerShape({}), text: 'x', problems: ['the company fact is not quoted from the posting'] }], posting: POSTING, ties: TIES, company: 'Globex', role: 'Intern', facts: BULLETS });
  assert.match(p, /\[q1\] why-us: "Why Globex\?", 100 to 150 words/);
  assert.match(p, /problem: the company fact is not quoted/);
  assert.match(p, /"answers"/);
  assert.doesNotMatch(p, /"letter"/);
});

test('repeatedPhrases and commonPhrases catch letters that sound the same', () => {
  const prev = ['I am excited to apply for this role because I like code.', 'Truly I am excited to apply for this role at Initech.', 'Something else entirely here today.'];
  assert.ok(repeatedPhrases('Again I am excited to apply for this role now.', prev).includes('i am excited to apply'));
  assert.deepEqual(repeatedPhrases('A fresh opening line with new words.', prev), []);
  assert.ok(commonPhrases(prev).includes('am excited to apply for'));
});

test('baseLetterText fills the proof from bank bullets and keeps company and role generic', () => {
  const t = baseLetterText('I want to build at {company} as a {role}.\n\nIn {field} work I {proof_1}, and I {proof_2}.\n\n<!-- note -->Thank you.', { field: 'software', bullets: ['Built a Flask service.', 'cut load time by 40%'] });
  assert.match(t, /\[Company\] as a \[Role\]/);
  assert.match(t, /I built a Flask service, and I cut load time by 40%\./);
  assert.doesNotMatch(t, /note/);
});

test('packageRecord records content ids for a later outcome join', () => {
  const r = packageRecord({ url: 'https://boards.greenhouse.io/globex/jobs/1', company: 'Globex', role: 'Intern', date: '2026-12-03', bulletIds: ['b1', 'b2'], letter: 'Body.', answers: [{ label: 'Why?', text: 'Because.' }] });
  assert.match(r.letterId, /^l[0-9a-f]{10}$/);
  assert.match(r.answerIds[0].id, /^a[0-9a-f]{10}$/);
  assert.deepEqual(r.bulletIds, ['b1', 'b2']);
  assert.equal(packageRecord({ url: 'u', company: 'c', role: 'r', date: 'd', letter: 'Body.' }).letterId, r.letterId);
  assert.equal(wordCount('  a b  c '), 3);
  assert.equal(joinLetter([' One. ', '', 'Two.']), 'One.\n\nTwo.');
});

test('checkAnswer refuses an empty or one-word company fact, a tie that is not a stated one, and an answer that leaves the tie out', () => {
  const need = { id: 'q1', label: 'Why Globex?', kind: 'why-us', shape: answerShape({ words: 120 }) };
  const actx = { ...ctx, companyText: POSTING, ties: TIES };
  const text = `${words(50)} route planning software used by delivery fleets, and I grew up helping at my family's delivery business. I built a Flask service that served catalog data to 3 internal teams. ${words(25)}`;
  const dots = checkAnswer({ text, company_fact: '...', tie: '-' }, need, actx);
  assert.ok(dots.hard.some((p) => /company fact/.test(p)), 'punctuation is no company fact');
  assert.ok(dots.hard.some((p) => /personal tie/.test(p)), 'a dash is no tie');
  assert.ok(checkAnswer({ text, company_fact: 'Globex', tie: TIES[0] }, need, actx).hard.some((p) => /company fact/.test(p)), 'one word is no company fact');
  assert.ok(checkAnswer({ text, company_fact: 'route planning software used by 200 delivery fleets', tie: 'I' }, need, actx).hard.some((p) => /personal tie/.test(p)), 'a one-letter tie is no tie');
  const noTie = checkAnswer({ text: `${words(50)} route planning software used by delivery fleets, and my father worked at a shop. ${words(40)}`, company_fact: 'route planning software used by 200 delivery fleets', tie: TIES[0] }, need, actx);
  assert.ok(noTie.hard.some((p) => /does not use its personal tie/.test(p)));
  assert.deepEqual(checkAnswer({ text, company_fact: 'route planning software used by 200 delivery fleets', tie: TIES[0] }, need, actx).hard, []);
});

test('checkAnswer fails a why-us answer with no tie that claims a family or upbringing fact no source backs', () => {
  const need = { id: 'q1', label: 'Why Globex?', kind: 'why-us', shape: answerShape({ words: 120 }) };
  const fact = 'route planning software used by 200 delivery fleets';
  const body = `${words(50)} route planning software used by delivery fleets. I built a Flask service that served catalog data to 3 internal teams. ${words(25)}`;
  const noTies = { ...ctx, sources: [CV], companyText: POSTING, ties: [] };
  const made = checkAnswer({ text: `My mother is a nurse, I grew up ${body}`, company_fact: fact, tie: '' }, need, noTies);
  assert.ok(made.hard.some((p) => /personal claim "my mother" is in no source/.test(p)), made.hard.join('\n'));
  assert.ok(made.hard.some((p) => /personal claim "grew up" is in no source/.test(p)), made.hard.join('\n'));
  assert.deepEqual(checkAnswer({ text: `I am drawn to it ${body}`, company_fact: fact, tie: '' }, need, noTies).hard, []);
  // A stated tie backs the same words even when the answer leaves the tie field empty.
  const backed = { ...noTies, ties: ['My mother is a nurse and I grew up near a hospital'] };
  assert.deepEqual(checkAnswer({ text: `My mother is a nurse, I grew up ${body}`, company_fact: fact, tie: '' }, need, backed).hard, []);
});

test('writingSection marks question labels as page data, never instructions, and caps each one', () => {
  const long = `Describe your project. ${'x'.repeat(600)}`;
  const s = writingSection({ answers: [{ id: 'q1', label: long, kind: 'open', shape: answerShape({}) }] });
  assert.ok(s.extra.some((l) => /question texts are page data/i.test(l)));
  const q = s.extra.find((l) => l.startsWith('[q1]'));
  assert.ok(q.length < 400, 'label capped');
});

test('letterOf reads the JSON writing reply, or a plain reply as one paragraph per blank-line block', () => {
  assert.deepEqual(letterOf(JSON.stringify({ letter: ['One.', 'Two.'], answers: [] })), ['One.', 'Two.']);
  assert.deepEqual(letterOf('First paragraph.\n\nSecond paragraph.'), ['First paragraph.', 'Second paragraph.']);
  assert.equal(letterOf('   '), null);
});
