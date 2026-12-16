// lib/shared/submit-words.mjs: the approval of one application's submit click. The session's model judges the user's
// reply and passes --go for a clear go-ahead; the code refuses no words, no go, and a go the words plainly contradict.
// Pure function, no files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { submitApprovalRefusal } from '../../lib/shared/submit-words.mjs';

const GO = { go: true };
const refusedQuoted = (words, reason, want) => {
  assert.equal(typeof reason, 'string', words);
  assert.ok(reason.includes(JSON.stringify(words)), `${words}: ${reason}`);
  assert.doesNotMatch(reason, /\n/, 'one line');
  if (want) assert.match(reason, want, words);
};

test('M-004 submit approval: a go-ahead in any phrasing passes with --go', () => {
  for (const words of ['go ahead', 'submit', 'submit it', 'Submit.', 'send it', 'yep do it', 'yes submit', 'go', 'no worries, go ahead', 'go ahead, no changes needed', 'user clicked submit']) {
    assert.equal(submitApprovalRefusal(words, GO), null, words);
  }
});

test('M-004 submit approval: without --go every reply is refused, "submit" and "should I submit?" included', () => {
  for (const words of ['submit', 'submit it', 'should I submit?', 'go ahead']) {
    refusedQuoted(words, submitApprovalRefusal(words), /--go/);
    refusedQuoted(words, submitApprovalRefusal(words, { go: false }), /clear, unconditional go-ahead/);
    // Only the boolean true counts as the model's go.
    refusedQuoted(words, submitApprovalRefusal(words, { go: 'yes' }), /--go/);
  }
});

test('M-004 submit approval: a go the words plainly contradict is refused (negated action, later, a bare hold)', () => {
  for (const words of ["don't submit", 'dont submit', 'do not send it', 'never apply', "can't submit", 'cannot send', 'not yet submit', 'no submit', 'Don\u2019t submit yet', 'submit later', 'send it later', 'Send it later.', 'no', 'No.', 'wait', 'stop', 'cancel', 'hold on', 'not yet', 'Wait!', 'wait?', 'wait!?', 'Wait,', 'wait\u2026', 'no\u2026', 'not yet\u2026']) {
    refusedQuoted(words, submitApprovalRefusal(words, GO), /says not to submit now/);
  }
});

test('M-004 submit approval: a typographic apostrophe reads as the ASCII one in the backstop', () => {
  for (const words of ['don\u2019t submit', 'don\u2018t submit', 'don\u02BCt submit', 'can\u2019t send']) {
    refusedQuoted(words, submitApprovalRefusal(words, GO), /says not to submit now/);
  }
});

test('M-004 submit approval: empty or missing words are refused, with or without --go', () => {
  for (const words of ['', '   ', undefined, null]) {
    assert.match(submitApprovalRefusal(words, GO), /no reply given/);
    assert.match(submitApprovalRefusal(words), /no reply given/);
  }
});

test('r3 submit approval: a conditional go is refused even with --go (but, after, once, if, first)', () => {
  for (const words of ['go ahead but change the salary first', 'submit after I check the letter', 'yes once the letter is fixed', 'Yes, once you fix the GPA', 'send it if the salary is right', 'submit unless the letter is too long', 'go ahead when I say so', 'fix the salary before you submit', 'change the school name first, then submit', 'submit it after lunch', 'submit, but swap the cover letter']) {
    refusedQuoted(words, submitApprovalRefusal(words, GO), /puts a condition on the submit/);
  }
  // Unconditional go-aheads that only mention words near the pattern still pass.
  for (const words of ['go ahead', 'no worries, go ahead', 'go ahead, no changes needed', 'yes submit', 'looks good, submit it']) {
    assert.equal(submitApprovalRefusal(words, GO), null, words);
  }
});
