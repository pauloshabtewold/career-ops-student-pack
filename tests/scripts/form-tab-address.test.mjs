// The form read returns no query, so the address it builds is host and path only and cannot tell apart two forms that
// differ only by their query. apply-gate record and session-fill import-read therefore refuse a read that has no tab
// address added from the tab list. Fake data only.
//
// Run:  node --test tests/scripts/form-tab-address.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeBatches } from '../../lib/batch-file.mjs';
import { main as gateMain } from '../../scripts/apply-gate.mjs';
import { main as sessionFillMain } from '../../scripts/session-fill.mjs';
import { tempRoot } from '../helpers/fake-claude-parts.mjs';

const ENV = { CAREER_OPS_SCHEDULED: '', CAREER_OPS_HEADLESS: '' };
const APPLY = 'https://jobs.example.com/apply';

test('a form read with no tab address is refused by record and import-read, even when its host and path match a plan URL with no query', async (t) => {
  const root = tempRoot(t);
  const data = join(root, 'data');
  const [id] = writeBatches(data, { date: '2026-12-07', kind: 'apply', items: [{ company: 'Example Co', role: 'Software Intern', score: 4.1, preview: 'Fake.', link: APPLY }] });
  mkdirSync(join(data, 'fill-plans', id), { recursive: true });
  writeFileSync(join(data, 'fill-plans', id, '1.json'), JSON.stringify({ batchId: id, item: 1, url: APPLY, link: APPLY, company: 'Example Co', role: 'Software Intern', tab: { url: APPLY }, fields: [
    { selector: '#name', label: 'Full name', kind: 'text', value: 'Jordan Testwell', source: 'profile:candidate.full_name' },
  ] }));
  // The page is /apply?for=otherco: another company's form on the same path, told apart only by its query.
  const page = { host: 'jobs.example.com', pathParts: ['apply'], form: '#form', submit: '#submit', submitText: 'Submit application', fields: [{ selector: '#name', label: 'Full name', type: 'text', required: true, value: 'Jordan Testwell' }] };
  const file = join(root, 'read.json');
  const run = async (main, args, read) => {
    writeFileSync(file, JSON.stringify(read));
    const lines = [];
    const code = await main(args, { say: (l) => lines.push(String(l)), env: ENV });
    return { code, text: lines.join('\n') };
  };
  const record = (read) => run(gateMain, ['record', '--batch-id', id, '--item', '1', '--read', file, '--root', root], read);
  const imported = (read) => run(sessionFillMain, ['import-read', '--read', file, '--url', APPLY, '--root', root], read);

  const bare = await record(page);
  assert.equal(bare.code, 3, bare.text);
  assert.match(bare.text, /the address from the tab list is required/);
  const typedOther = await record({ ...page, url: `${APPLY}?for=otherco` });
  assert.equal(typedOther.code, 3, 'the tab address carries the query that tells the forms apart');
  const typed = await record({ ...page, url: APPLY });
  assert.equal(typed.code, 0, typed.text);

  const bareImport = await imported(page);
  assert.notEqual(bareImport.code, 0, bareImport.text);
  assert.match(bareImport.text, /the address from the tab list is required/);
  const typedImport = await imported({ ...page, url: APPLY });
  assert.equal(typedImport.code, 0, typedImport.text);
});

test('each mode file that reads the form back and records it says to add the tab address as url', () => {
  for (const name of ['apply-loop', 'run', 'browser-queue']) {
    const text = readFileSync(new URL(`../../modes/${name}.md`, import.meta.url), 'utf8');
    assert.match(text, /adding the tab address from the tab list as `url`/, name);
  }
});
