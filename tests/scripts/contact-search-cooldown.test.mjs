// A company whose saved people are all out of the lanes (or closed) and whose LinkedIn company id was never learned used
// to count as known for good, so outreach never searched it again. It is due again RESEARCH_COOLDOWN_DAYS after its last
// search or newest found row. Synthetic names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RESEARCH_COOLDOWN_DAYS, dueCompanies } from '../../scripts/contact-search.mjs';

const NOW = Date.parse('2026-12-16T16:00:00Z');
const queue = [{ company: 'Alpha Co' }, { company: 'Beta Co' }];
const search = (company, ts) => ({ action: 'linkedin.contact_search', company, ts });

test('a company with no reachable contact and no learned id is searched again after the cooldown', () => {
  assert.equal(RESEARCH_COOLDOWN_DAYS, 30);
  // Alpha: one designer (no lane), found and searched 40 days ago. Beta: a recruiter, reachable.
  const found = [
    { company: 'Alpha Co', name: 'Pat Example', headline: 'Product Designer at Alpha Co', found: '2026-11-06' },
    { company: 'Beta Co', name: 'Riley Sample', headline: 'University Recruiter at Beta Co', found: '2026-11-06' },
  ];
  assert.deepEqual(dueCompanies({ queue, found, actionRows: [search('Alpha Co', '2026-11-06T12:00:00Z'), search('Beta Co', '2026-11-06T12:00:00Z')], nowMs: NOW }), ['Alpha Co']);
});

test('inside the cooldown, or with a reachable contact, it stays known', () => {
  const found = [{ company: 'Alpha Co', name: 'Pat Example', headline: 'Product Designer at Alpha Co', found: '2026-12-01' }];
  assert.deepEqual(dueCompanies({ queue, found, actionRows: [search('Alpha Co', '2026-12-01T12:00:00Z')], nowMs: NOW }), ['Beta Co']);
  // An old found row but a search 20 days ago: the later date counts.
  const old = [{ ...found[0], found: '2026-10-01' }];
  assert.deepEqual(dueCompanies({ queue, found: old, actionRows: [search('Alpha Co', '2026-11-26T12:00:00Z')], nowMs: NOW }), ['Beta Co']);
  const reachable = [{ company: 'Alpha Co', name: 'Sam Sample', headline: 'Software Engineer at Alpha Co', found: '2026-10-01' }];
  assert.deepEqual(dueCompanies({ queue, found: reachable, nowMs: NOW }), ['Beta Co']);
});
