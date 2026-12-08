// modes/apply-loop.md step 5 (session fill): names the plan fields a pack plan has, keeps page text out of shell
// arguments through --input files, says how EEO answers are saved, and hands off to apply-gate record and applied.mjs
// for the read-back, the stop before Submit and the Applied row. Each assertion is a probe from the 2026-12-07 review.
//
// Run:  node --test tests/interview/apply-loop-session-fill.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PACK_ROOT } from '../helpers/script-harness.mjs';

const md = readFileSync(join(PACK_ROOT, 'modes', 'apply-loop.md'), 'utf8');
const step5 = md.slice(md.indexOf('5. Fill the form in a session'), md.indexOf('6. Employer policies'));

// fill-plan writes plan.tab.url since fix-all 2026-12-08 (ISS-01), so step 5 now names it as the form URL; plan.sent still does not exist.
test('step 5 names the pack plan fields: plan.tab.url, plan.url, plan.resume and uploads, never plan.sent', () => {
  assert.ok(step5.length > 0);
  assert.doesNotMatch(step5, /plan\.sent/);
  assert.match(step5, /`plan\.tab\.url`/);
  assert.match(step5, /`plan\.url`/);
  assert.match(step5, /`plan\.resume`/);
  assert.match(step5, /`uploads` list/);
});

test('step 5 keeps page text out of shell arguments: session-fill takes an --input file the session writes with its file tool', () => {
  assert.match(step5, /Page text \(a label, a question, an option, a selector\) never goes into a shell argument/);
  for (const cmd of ['answer', 'save', 'change']) assert.match(step5, new RegExp(`session-fill\\.mjs ${cmd} [^\`]*--input <file>`), cmd);
  assert.match(step5, /session-fill\.mjs rule <category> --input <file> --yes/);
  assert.doesNotMatch(step5, /--(label|question|value) "</, 'no double-quoted page placeholder');
});

test('step 5 says EEO answers are saved only as exact answers, never as rules, and matches what save does', () => {
  assert.match(step5, /EEO answers are saved only as exact answers, never as rules, and a rule never answers an EEO question/);
  assert.match(step5, /`session-fill\.mjs save` stores an EEO question's answer under its `eeo\.<item>`/);
  assert.match(step5, /profile-answers\.mjs set eeo\.<item>/);
  assert.match(step5, /export-control question/);
  assert.doesNotMatch(step5, /export control, health, accommodation\) are never saved/);
});

test('step 5 hands off to apply-gate record and applied.mjs: read-back, record, STOP, submit only on "submit it", applied after "submitted"', () => {
  assert.doesNotMatch(step5, /read-back, record and Submit steps below/);
  const read = step5.indexOf('session-fill.mjs read-script --batch-id <batch-id> --item <n>');
  const record = step5.indexOf('student/scripts/apply-gate.mjs record --batch-id <batch-id> --item <n> --read <file>');
  const submit = step5.indexOf("record --submit --words '<their words>'");
  const applied = step5.indexOf('student/scripts/applied.mjs --batch-id <batch-id> --item <n>');
  assert.ok(read > 0 && record > read && submit > record && applied > submit, 'read, record, submit on request, applied');
  assert.match(step5, /STOP with the table and the summary it prints, which end with "Submit\?"/);
  assert.match(step5, /apply-gate\.mjs blocked --batch-id <batch-id> --item <n> --reason/);
  assert.match(step5, /exit 0 is the only "click Submit now"/);
  assert.match(step5, /adding the tab address from the tab list as `url`/);
  assert.doesNotMatch(step5, /budget\.mjs log apply\.(pending|submit) --company|merge-tracker/, 'applied.mjs does the logs and the tracker row');
  assert.match(step5, /returns the record format with no URL/);
  for (const file of ['scripts/apply-gate.mjs', 'scripts/applied.mjs']) assert.ok(existsSync(join(PACK_ROOT, file)), file);
});

test('a changed answer reruns the read-back and apply-gate record and shows the new table; AGENTS.student.md names the same submit gate', () => {
  const change = step5.slice(step5.indexOf('5. Change an answer'));
  assert.match(change, /read the form back with the read script, rerun `apply-gate\.mjs record` as below \(no `--submit`\) and show the student the new table/);
  const agents = readFileSync(join(PACK_ROOT, 'AGENTS.student.md'), 'utf8');
  assert.match(agents, /`apply-gate\.mjs record --submit --words '<reply>' --go` \(you judge: clear go-ahead\) exits 0; then `applied\.mjs --batch-id <id> --item <n>`/);
});

test('step 5 saves answers by default, names the per-application questions, and asks once how to handle each kind', () => {
  assert.match(step5, /`saved` means a stable answer was saved as the exact answer to that question without asking/);
  assert.match(step5, /why-us and cover letter text, salary and compensation, start date and availability, location preference, relatives, previous employment and referral/);
  assert.match(step5, /`save` refuses them \(exit 2, nothing written\)/);
  assert.match(step5, /`saveDecision` in `lib\/shared\/answer-rules\.mjs`/);
  assert.match(step5, /Handling for relatives, previously_employed or referral can only be `ask`/);
  assert.match(step5, /a saved exact answer or a canonical profile key always wins over handling/);
  assert.match(step5, /--save handle --category <category> --yes/);
  assert.doesNotMatch(step5, /exit 3\)\. The first time/);
  assert.match(step5, /session-fill\.mjs handle <category> --input <file> --yes/);
  assert.match(step5, /source `handling:<category>`/);
  assert.match(step5, /salary handling never overrides a posted pay range/);
  assert.doesNotMatch(step5, /Citizenship Status, health and accommodation questions are never saved/);
});
