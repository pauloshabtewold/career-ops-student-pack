// The browser queue lists the contact searches the scheduled contact search would run. It used to call dueCompanies
// without the school, the closed contacts, the learned company ids and today's reads; after the 30-day cooldown a
// company whose only saved person is an alumni-lane contact then read as cooled there and was offered as a manual
// LinkedIn search that contact-search never makes. Synthetic names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { serializeTsv } from '../../lib/tsv.mjs';
import { makeRoot } from '../helpers/script-harness.mjs';
import { main } from '../../scripts/browser-queue.mjs';
import { dueCompanies } from '../../scripts/contact-search.mjs';
import { FOUND_FILE, FOUND_HEADER } from '../../scripts/outreach-day.mjs';

const NOW = new Date('2026-12-16T18:00:00Z');
const ACK = 'outreach:\n  linkedin_risk_ack: "2026-12-07"\n  school: "State University"\n';
const HEADER = ['ts', 'date', 'session', 'action', 'target', 'company', 'approval', 'detail'];
const ALUM = { found: '2026-11-01', company: 'Alpha Co', name: 'Pat Example', headline: 'Distinguished Software Engineer at Alpha Co | State University', source: 'search' };
const SEARCH = { ts: '2026-11-01T15:00:00.000Z', date: '2026-11-01', session: 's', action: 'linkedin.contact_search', target: '', company: 'Alpha Co', approval: '', detail: '' };

test('browser queue: a company whose only saved contact is an alumnus is not offered once the cooldown passes', async () => {
  const r = makeRoot({ config: ACK });
  try {
    writeFileSync(join(r.data, FOUND_FILE), serializeTsv(FOUND_HEADER, [ALUM]));
    writeFileSync(join(r.data, 'action-log.tsv'), serializeTsv(HEADER, [SEARCH]));
    const queue = [{ company: 'Alpha Co' }, { company: 'Beta Co' }];
    // The scheduled run reads the alumnus as a reachable contact, so only Beta Co is due; without the school it was not.
    assert.deepEqual(dueCompanies({ queue, found: [ALUM], actionRows: [{ ...SEARCH, ms: Date.parse(SEARCH.ts) }], nowMs: NOW.getTime(), school: 'State University' }), ['Beta Co']);
    assert.deepEqual(dueCompanies({ queue, found: [ALUM], actionRows: [{ ...SEARCH, ms: Date.parse(SEARCH.ts) }], nowMs: NOW.getTime() }), ['Alpha Co', 'Beta Co']);
    const lines = [];
    const code = await main(['list', '--json', '--root', r.root, '--data-dir', r.data, '--today', '2026-12-16'], { out: (l) => lines.push(l), now: NOW, env: { ...process.env, CAREER_OPS_SCHEDULED: '' }, queue });
    assert.equal(code, 0, lines.join('\n'));
    const ids = JSON.parse(lines.join('\n')).map((i) => i.id).filter((id) => id.startsWith('contacts:'));
    assert.deepEqual(ids, ['contacts:Beta Co']);
  } finally {
    r.cleanup();
  }
});
