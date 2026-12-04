// The pack sweep's level check: the student's preset title rules (include/exclude) and no title above entry level.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sweepTitleOk } from '../../scripts/ats-sweep.mjs';

test('sweepTitleOk keeps entry titles in the field and drops senior ones and titles the preset leaves out', () => {
  const ok = sweepTitleOk({}, { title_rules: { include: ['analyst|finance'], exclude: ['sales'] } });
  assert.equal(ok('Finance Intern'), true);
  assert.equal(ok('Associate Financial Analyst'), true, 'unlevelled entry title still counts');
  assert.equal(ok('Senior Financial Analyst'), false, 'senior');
  assert.equal(ok('Finance Manager'), false, 'manager');
  assert.equal(ok('Sales Analyst'), false, 'preset exclude');
  assert.equal(ok('Software Engineer Intern'), false, 'outside the preset include');
});

test('a citizenship-only exclude applies unless the student said us_citizen', () => {
  const merged = { title_rules: { include: [], exclude: [], exclude_unless_citizen: ['clearance'] } };
  assert.equal(sweepTitleOk({}, merged)('Analyst, Clearance Required'), false);
  assert.equal(sweepTitleOk({ us_citizen: true }, merged)('Analyst, Clearance Required'), true);
});

test('with no preset, only senior titles are left out', () => {
  const ok = sweepTitleOk({}, {});
  assert.equal(ok('Data Scientist'), true);
  assert.equal(ok('Senior Data Scientist'), false);
});
