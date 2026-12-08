// lib/shared/submit-words.mjs: the user's words that approve one application's submit click. A whole-word "submit" with
// no word that holds it back passes; anything else is refused with the words quoted. Pure function, no files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NOT_OK, submitWordsRefusal } from '../../lib/shared/submit-words.mjs';

test('M-004 submit words: "submit it", "Submit." and "user clicked submit" pass', () => {
  for (const words of ['submit it', 'Submit.', 'user clicked submit', 'SUBMIT']) assert.equal(submitWordsRefusal(words), null, words);
});

test('M-004 submit words: "submitted", "go ahead", "submit later", "do not submit" and "wait, submit" are refused with the words quoted', () => {
  for (const words of ['submitted', 'go ahead', 'submit later', 'do not submit', 'wait, submit', 'ok go', "don't submit", 'dont submit', 'no submit', 'hold, then submit', 'stop submit', 'cancel submit']) {
    const reason = submitWordsRefusal(words);
    assert.equal(typeof reason, 'string', words);
    assert.ok(reason.includes(JSON.stringify(words)), `${words}: ${reason}`);
    assert.doesNotMatch(reason, /\n/, 'one line');
  }
});

test('M-004 submit words: no words at all is refused, and the hold-back list is the eight words of the spec', () => {
  for (const words of ['', '   ', undefined, null]) assert.match(submitWordsRefusal(words), /no submit words given/);
  assert.deepEqual([...NOT_OK], ['no', 'not', "don't", 'wait', 'hold', 'stop', 'cancel', 'later']);
  assert.ok(Object.isFrozen(NOT_OK));
});

test('M-004 submit words: a typographic apostrophe (smart punctuation) still holds the submit back', () => {
  for (const words of ['don\u2019t submit', 'Don\u2019t submit yet', 'don\u2018t submit', 'don\u02BCt submit']) {
    const reason = submitWordsRefusal(words);
    assert.equal(typeof reason, 'string', words);
    assert.match(reason, /hold the submit back/, words);
    assert.ok(reason.includes(JSON.stringify(words)), `the words are quoted as written: ${reason}`);
  }
});
