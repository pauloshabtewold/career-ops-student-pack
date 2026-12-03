// Each recorded interview run's answers file holds the US citizen answer its transcript gives (question 5 of the queue
// batch). A missing flag reads as "not a citizen", so the clearance filters dropped postings the fake student could
// take. Fake people only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RUNS = fileURLToPath(new URL('../fixtures/interview-runs/', import.meta.url));
const ANSWERS = fileURLToPath(new URL('../fixtures/answers/', import.meta.url));

for (const field of readdirSync(RUNS)) {
  test(`${field} fixture: us_citizen matches the transcript`, () => {
    const said = /STUDENT: 1: use cv\.md\..*? 5: ([^.]*)\./.exec(readFileSync(join(RUNS, field, 'transcript.md'), 'utf8'))?.[1];
    assert.ok(said, 'the transcript answers question 5');
    const citizen = /^yes\b/i.test(said);
    for (const file of [join(RUNS, field, 'answers.json'), join(ANSWERS, `${field}.json`)]) {
      assert.equal(JSON.parse(readFileSync(file, 'utf8')).us_citizen ?? false, citizen, `${file} says "${said}"`);
    }
  });
}
