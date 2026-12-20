// Round-3 apply coverage: a later page of a multi-page form (Workday or iCIMS step 2+) read into a plan that already
// holds the first page's fields is merged in and answered by code; the iCIMS, SmartRecruiters and Workday
// data-automation-id maps name their fields; a label with a trailing "(e.g. ...)" example matches its stock key, so the
// Greenhouse sponsorship question fills from the saved answer. Fake data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { atsOf, mapField, withoutExample } from '../../lib/ats-fields.mjs';
import { BATCH, PLAN, PROFILE, sessionRoot } from '../helpers/session-fill-fixture.mjs';

const SPONSOR = 'Will you now or in the future require sponsorship for employment visa status (e.g. H-1B visa status)?*';

test('r3 a later page read into a plan with fields adds its new fields, answered by code, and keeps the earlier ones', async () => {
  const profile = PROFILE.replace('  work_authorization: "Yes"\n', '  work_authorization: "Yes"\n  requires_sponsorship: "No"\n');
  // A US-only posting: the sponsorship wording names no country, so it takes the saved answer only there.
  const r = sessionRoot({ profile, plan: (dir) => ({ ...PLAN(dir), location: 'Austin, TX' }) });
  try {
    const before = r.read();
    const read = {
      url: before.url,
      fields: [
        // Page 1's field again (some ATS keep the header fields on every step): never duplicated, value kept.
        { selector: '#first_name', id: 'first_name', name: 'first_name', label: 'First Name', type: 'text', value: '' },
        { selector: '#p2_lang', id: 'p2_lang', label: 'What is your favorite programming language?', type: 'text', required: true, value: '' },
        { selector: '#p2_sponsor', id: 'p2_sponsor', label: SPONSOR, type: 'combobox', options: ['Yes', 'No'], required: true, value: '' },
        { selector: '#p2_essay', id: 'p2_essay', label: 'Describe a robot you would build', type: 'textarea', required: true, value: '' },
      ],
    };
    const readFile = join(r.root, 'page2.json');
    writeFileSync(readFile, JSON.stringify(read));
    assert.equal(await r.run(['import-read', '--read', readFile, '--batch-id', BATCH, '--item', '1']), 0, r.lines.join('\n'));
    const plan = r.read();
    assert.match(r.lines.join('\n'), /added the 3 new field\(s\) of this page to the plan, 2 answered by code/);
    assert.equal(plan.fields.filter((f) => f.selector === '#first_name').length, 1, 'a held field is not added twice');
    assert.equal(plan.fields.find((f) => f.selector === '#first_name').value, 'Jordan');
    assert.equal(plan.fields.find((f) => f.selector === '#p2_lang').value, 'Python', 'a saved answer fills page 2 by code');
    assert.equal(plan.fields.find((f) => f.selector === '#p2_sponsor').value, 'No', 'the e.g. sponsorship label fills from the saved answer');
    assert.ok(plan.unknown.includes('Describe a robot you would build'), 'an unanswered page-2 field joins unknown');
    for (const label of before.unknown) assert.ok(plan.unknown.includes(label), `earlier unknown kept: ${label}`);
    assert.equal(plan.fields.length, before.fields.length + 3);
    // The same read again changes nothing.
    const kept = r.text();
    assert.equal(await r.run(['import-read', '--read', readFile, '--batch-id', BATCH, '--item', '1']), 0);
    assert.equal(r.text(), kept);
  } finally {
    r.cleanup();
  }
});

test('r3 iCIMS, SmartRecruiters and Workday automation ids map to their keys', () => {
  assert.equal(atsOf('https://careers-example.icims.com/jobs/1/intern/job'), 'icims');
  assert.equal(atsOf('https://jobs.smartrecruiters.com/ExampleCo/123-intern'), 'smartrecruiters');
  assert.equal(mapField({ label: 'First', name: 'PersonProfileFields.FirstName', type: 'text' }, { ats: 'icims' }).key, 'candidate.first_name');
  assert.equal(mapField({ label: '', id: 'email-input', type: 'email' }, { ats: 'smartrecruiters' }).key, 'candidate.email');
  assert.equal(mapField({ label: 'First Name', id: 'x1', automation: 'formField-legalNameSection_firstName', type: 'text' }, { ats: 'workday' }).key, 'candidate.first_name');
  assert.equal(mapField({ label: 'How Did You Hear About Us?', automation: 'source--source', type: 'combobox' }, { ats: 'workday' }).key, 'how_did_you_hear');
  // The id maps are host-only: an unknown host never reads a bare id.
  assert.equal(mapField({ label: 'zz', id: 'email-input', type: 'text' }, { ats: null }).key, null);
});

test('r3 fix: a Workday file-upload-input-ref is the resume only when its label says resume or CV', () => {
  const wd = (label) => mapField({ label, automation: 'file-upload-input-ref', type: 'file' }, { ats: 'workday' });
  assert.equal(wd('Resume/CV').slot, 'resume');
  assert.equal(wd('Upload your CV').key, 'upload.resume');
  assert.equal(wd('Cover Letter').slot, 'cover', 'a cover letter upload keeps its own slot');
  assert.equal(wd('Transcript').key, null, 'a transcript upload is left for the student');
  assert.equal(wd('Upload a file').key, null, 'an upload that names nothing is not taken as the resume');
});

test('r3 a trailing "(e.g. ...)" example is dropped for matching; other parentheses are kept', () => {
  assert.equal(mapField({ label: SPONSOR, type: 'combobox' }, { ats: 'greenhouse' }).key, 'requires_sponsorship_posting_country');
  assert.equal(withoutExample('Earliest start date (for example, June 2027)'), 'Earliest start date');
  assert.equal(withoutExample('Phone (mobile)'), 'Phone (mobile)');
  assert.equal(mapField({ label: 'Do you require sponsorship (now or later)?', type: 'text' }, { ats: 'greenhouse' }).key, null);
});
