// amazon.jobs job text from the site's search.json (lib/shared/amazon-jobs.mjs). Fake posting data; no request leaves the test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { amazonJobId, amazonJobText, amazonJobTextFrom, amazonSearchUrl } from '../../lib/shared/amazon-jobs.mjs';

const job = (over = {}) => ({
  id_icims: '10552937',
  title: 'Software Development Engineer Intern - Summer 2027 (USA)',
  company_name: 'Example Services LLC',
  normalized_location: 'Seattle, WA, USA',
  description: 'Build things with a team.<br/>Ship them.<br/><br/>Learn &amp; grow.',
  basic_qualifications: '- Are enrolled in a degree<br/>- Know one language',
  preferred_qualifications: '<p>- Prior internship</p><span class="EOP">&nbsp;</span>',
  ...over,
});

test('amazonJobId reads the job id from amazon.jobs posting URLs only', () => {
  assert.equal(amazonJobId('https://amazon.jobs/en/jobs/10552937/software-development-engineer-intern'), '10552937');
  assert.equal(amazonJobId('https://www.amazon.jobs/en-gb/jobs/10552937/x'), '10552937');
  assert.equal(amazonJobId('https://www.amazon.jobs/jobs/10552937'), '10552937');
  assert.equal(amazonJobId('https://amazon.jobs/en/search?base_query=10552937'), null);
  assert.equal(amazonJobId('http://amazon.jobs/en/jobs/10552937/x'), null);
  assert.equal(amazonJobId('https://amazon.jobs.example.com/en/jobs/10552937/x'), null);
  assert.equal(amazonJobId('not a url'), null);
});

test('amazonJobTextFrom keeps only the hit with the same id and turns the fields into lines under headings', () => {
  const text = amazonJobTextFrom({ jobs: [job({ id_icims: '99999', title: 'Other role' }), job()] }, '10552937');
  assert.equal(text, [
    'Software Development Engineer Intern - Summer 2027 (USA)',
    'Example Services LLC | Seattle, WA, USA',
    'Description\nBuild things with a team.\nShip them.\nLearn & grow.',
    'Basic Qualifications\n- Are enrolled in a degree\n- Know one language',
    'Preferred Qualifications\n- Prior internship',
  ].join('\n\n'));
  assert.equal(amazonJobTextFrom({ jobs: [job({ id_icims: '99999' })] }, '10552937'), '', 'a text-search hit for another job does not count');
  assert.equal(amazonJobTextFrom({ hits: 0, jobs: [] }, '10552937'), '');
  assert.equal(amazonJobTextFrom({ jobs: [job({ description: '', basic_qualifications: '', preferred_qualifications: '' })] }, '10552937'), '', 'a hit with no text is no text');
  assert.equal(amazonJobTextFrom(null, '10552937'), '');
  assert.equal(amazonJobTextFrom({ jobs: [job({ description: 'It&#x27;s &#99999999;fine&#0; &#8212; ok', basic_qualifications: '', preferred_qualifications: '' })] }, '10552937').split('\n\n').at(-1), "Description\nIt's fine \u2014 ok", 'a bad numeric entity is dropped, not thrown on');
});

test('amazonJobText asks search.json once for the id and gives empty text on any failure', async () => {
  const asked = [];
  const ok = async (url) => (asked.push(url), { ok: true, json: async () => ({ hits: 1, jobs: [job()] }) });
  assert.match(await amazonJobText('https://amazon.jobs/en/jobs/10552937/old-slug', { fetchFn: ok }), /^Software Development Engineer Intern/);
  assert.deepEqual(asked, [amazonSearchUrl('10552937')]);
  assert.equal(amazonSearchUrl('10552937'), 'https://www.amazon.jobs/en/search.json?base_query=10552937&result_limit=10');
  assert.equal(await amazonJobText('https://boards.greenhouse.io/acme/jobs/1', { fetchFn: () => assert.fail('not an amazon.jobs posting') }), '');
  assert.equal(await amazonJobText('https://amazon.jobs/en/jobs/10552937/x', { fetchFn: async () => ({ ok: false }) }), '');
  assert.equal(await amazonJobText('https://amazon.jobs/en/jobs/10552937/x', { fetchFn: async () => { throw new Error('offline'); } }), '');
  assert.equal(await amazonJobText('https://amazon.jobs/en/jobs/10552937/x', { fetchFn: async () => ({ ok: true, json: async () => { throw new SyntaxError('html'); } }) }), '');
});
