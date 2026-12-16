// 2026-12-16: a posting whose triage answer stays unreadable is paid for on at most UNREADABLE_LIMIT days; then it is
// held in Flagged for the student (an ANOMALY review line) with no further agent call.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { dailyTriage } from '../../scripts/daily-triage.mjs';
import { TODAY, line } from '../helpers/script-harness.mjs';
import { PLUS, args, jobUrl, makeRunner, makeTriageRoot, reqs, sentUrls } from '../helpers/triage-harness.mjs';
import { shiftDate } from '../helpers/budget-harness.mjs';

test('a posting whose own answer line is unreadable on 3 days is held in Flagged and not sent again; the readable one is triaged', async () => {
  const pending = [line(jobUrl(1), 'Example Robotics', 'Data Intern', 'Remote', 'src=handshake'), line(jobUrl(2), 'Contoso Labs', 'ML Intern', 'Remote', 'src=handshake')];
  const r = makeTriageRoot({ config: PLUS, pending });
  try {
    const sentBad = [];
    for (let d = 0; d < 4; d++) {
      // The agent answers posting 1; for posting 2 it writes a REQS line that does not parse.
      const { runner, calls } = makeRunner(r, { claude: (_a, opts) => [...sentUrls(opts.input)].map((u) => (u === jobUrl(1) ? reqs(u, { prompt: opts.input }) : `REQS: ${u} | {"verdict":"PASS","reqs":[`)).join('\n') });
      await dailyTriage({ ...args(r), today: shiftDate(TODAY, d), runner });
      sentBad.push(calls.claude.some((c) => String(c.opts.input).includes(jobUrl(2))));
    }
    assert.deepEqual(sentBad, [true, true, true, false]);
    const pipeline = r.read('data/pipeline.md');
    const flagged = pipeline.split('## Flagged')[1]?.split('## ')[0] ?? '';
    assert.match(flagged, new RegExp(`${jobUrl(2).replace(/[./]/g, '\\$&')}.*flag=review.*unreadable on 3 runs`), pipeline);
    assert.equal(JSON.parse(r.read('data/triage-retries.json'))[jobUrl(2)].count, 3);
  } finally {
    r.cleanup();
  }
});

test('a reply with no line at all for a posting sent alone is the call\'s failure, not a strike', async () => {
  const r = makeTriageRoot({ config: PLUS, pending: [line(jobUrl(3), 'Contoso Labs', 'ML Intern', 'Remote', 'src=handshake')] });
  try {
    for (let d = 0; d < 4; d++) {
      const { runner } = makeRunner(r, { claude: () => 'I cannot help with that right now.' });
      await dailyTriage({ ...args(r), today: shiftDate(TODAY, d), runner });
    }
    assert.equal(r.exists('data/triage-retries.json'), false);
    assert.doesNotMatch(r.read('data/pipeline.md'), /unreadable on/);
  } finally {
    r.cleanup();
  }
});

test('a held posting a person released from Flagged (guard=cleared) is sent again despite its strikes', async () => {
  const r = makeTriageRoot({ config: PLUS, pending: [line(jobUrl(4), 'Contoso Labs', 'ML Intern', 'Remote', 'src=handshake; guard=cleared')] });
  try {
    writeFileSync(r.file('data/triage-retries.json'), JSON.stringify({ [jobUrl(4)]: { count: 3, last: shiftDate(TODAY, -1) } }));
    const { runner, calls } = makeRunner(r);
    await dailyTriage({ ...args(r), runner });
    assert.ok(calls.claude.some((c) => String(c.opts.input).includes(jobUrl(4))));
    assert.equal(JSON.parse(r.read('data/triage-retries.json'))[jobUrl(4)], undefined, 'a readable answer clears the count');
  } finally {
    r.cleanup();
  }
});
