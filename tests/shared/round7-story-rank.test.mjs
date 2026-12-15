// lib/shared/after-apply.mjs matchStories: stories rank by the posting's required skills first; word overlap only breaks
// ties, so a story showing one required skill beats a story sharing many general words. Fake data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchStories } from '../../lib/shared/after-apply.mjs';

const POSTING = [
  'Join our friendly team, collaborate across product, communicate clearly, mentor peers and present demos to customers.',
  '',
  'Requirements:',
  '- Experience with Rust',
  '- Data structures and algorithms',
].join('\n');

test('a story showing a required skill outranks one that only shares many general words', () => {
  const stories = [
    '### Demo day presenter', '**Best for questions about:** collaborate, communicate, mentor, present', '**A (Action):** Presented demos to customers with the product team and mentored peers.',
    '', '### Rust parser', '**Best for questions about:** a hard bug', '**A (Action):** Wrote a parser in Rust.',
  ].join('\n');
  const top = matchStories(stories, POSTING, 2, { requirements: ['Experience with Rust', 'Data structures and algorithms'] });
  assert.equal(top[0].title, 'Rust parser');
  assert.equal(top[1].title, 'Demo day presenter');
});

test('a language or topic the posting names counts as a required skill even with no requirements list', () => {
  const stories = ['### Team retro', '**A (Action):** Ran the team retro and wrote notes with peers and customers.', '', '### Graph search', '**A (Action):** Implemented algorithms for a graph search tool.'].join('\n');
  const top = matchStories(stories, 'Team, peers and customers matter. You know algorithms.', 2);
  assert.equal(top[0].title, 'Graph search');
});

test('with equal required skills, more shared words win', () => {
  const stories = ['### A', '**A (Action):** Rust tool.', '', '### B', '**A (Action):** Rust tool shown to customers in demos.'].join('\n');
  const top = matchStories(stories, POSTING, 2, { requirements: ['Experience with Rust'] });
  assert.deepEqual(top.map((s) => s.title), ['B', 'A']);
});
