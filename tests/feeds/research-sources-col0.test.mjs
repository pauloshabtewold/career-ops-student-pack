// scripts/research-sources.mjs writes its research_companies block into a tracked_companies list at column 0 at that
// same indent, so portals.yml still parses with every entry (a fixed 2-space block under a column-0 list is a YAML
// error). Every network and upstream call is faked (tests/helpers/research-harness.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as yaml from 'js-yaml';
import * as H from '../helpers/research-harness.mjs';

const COL0 = 'tracked_companies:\n- name: "Mine Co"\n  careers_url: https://jobs.lever.co/mineco\n  enabled: true\n\n# student text after the list\n';

test('research: a board added to a column-0 tracked_companies list keeps portals.yml valid and every line outside the block', async () => {
  const s = H.scratch({ portals: COL0 });
  try {
    s.writeCandidates({ web_searches: 0, boards: [{ name: 'Fresh Board', careers_url: 'https://job-boards.greenhouse.io/freshboard' }], github_lists: [] });
    const r = await H.runMain(s, ['--no-search'], { fetch: H.fakeFetch().fetch, sleep: H.sleeper().sleep, upstream: H.fakeUpstream(), preset: H.PRESET });
    assert.equal(r.code, 0, `${r.text}\n${r.errText}`);
    assert.ok(r.out.includes('research: added 1 boards, 0 GitHub lists'), r.text);
    const text = s.portals();
    assert.deepEqual(yaml.load(text).tracked_companies.map((c) => c.name), ['Fresh Board', 'Mine Co']);
    assert.match(text, /^# student-pack:start research_companies\n- name: "Fresh Board"$/m);
    assert.ok(text.endsWith('- name: "Mine Co"\n  careers_url: https://jobs.lever.co/mineco\n  enabled: true\n\n# student text after the list\n'), text);
  } finally {
    s.cleanup();
  }
});
