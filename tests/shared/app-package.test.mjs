// lib/shared/app-package.mjs: the exact package saved per application, the ids ledger, the full view of the first
// applications, the resume size limit and the sent mark. Temp folders and fake data only.
//
// Run:  node --test tests/shared/app-package.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IDS_FILE, SHOW_FULL_FIRST, coverFileName, letterHtml, markSent, packageCount, savePackage, sentCount } from '../../lib/shared/app-package.mjs';
import { packageRecord } from '../../lib/shared/application-writing.mjs';

function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), 'pack-pkg-'));
  const pdf = join(dataDir, 'resume.pdf');
  writeFileSync(pdf, '%PDF-1.4 fake');
  const letterPath = join(dataDir, 'letter.pdf');
  writeFileSync(letterPath, '%PDF-1.4 fake letter');
  return { dataDir, pdf, letterPath, cleanup: () => rmSync(dataDir, { recursive: true, force: true }) };
}

const rec = (n) => packageRecord({ url: `https://boards.greenhouse.io/globex/jobs/${n}`, company: 'Globex', role: 'Intern', date: '2026-12-03', bulletIds: ['b1'], letter: 'Body one.\n\nBody two.', answers: [{ label: 'Why Globex?', text: 'Because.' }] });

test('savePackage saves the files sent under their names, the manifest with ids, one ids line, and the full view until 3 are sent', () => {
  const t = setup();
  try {
    const out = [];
    for (let n = 1; n <= SHOW_FULL_FIRST + 1; n += 1) {
      out.push(savePackage({ dataDir: t.dataDir, date: '2026-12-03', key: `k${n}`, record: rec(n), resumePdf: t.pdf, resumeText: '# Alex', resumeName: 'Alex_Sample_resume.pdf', letterPath: t.letterPath, letter: 'Body one.', answers: [{ label: 'Why Globex?', text: 'Because.' }], fields: [{ label: 'Phone', value: '555-0100' }], talk: { b1: 'Talk about the cache.' } }));
    }
    assert.ok(out[0].resume.endsWith('Alex_Sample_resume.pdf') && existsSync(out[0].resume));
    assert.ok(out[0].cover.endsWith('Alex_Sample_cover_letter.pdf') && existsSync(out[0].cover));
    assert.equal(readFileSync(out[0].cover, 'utf8'), '%PDF-1.4 fake letter', 'the package holds the rendered letter PDF as it is');
    assert.deepEqual(out.map((o) => Boolean(o.full)), [true, true, true, true], 'nothing sent yet, so every plan is shown in full');
    assert.match(readFileSync(out[0].full, 'utf8'), /## Drafted answers[\s\S]*Why Globex\?[\s\S]*Because\./);
    const manifest = JSON.parse(readFileSync(out[0].manifest, 'utf8'));
    assert.equal(manifest.status, 'planned');
    assert.match(manifest.letterId, /^l[0-9a-f]{10}$/);
    assert.match(readFileSync(join(out[0].dir, 'talk.md'), 'utf8'), /b1: Talk about the cache\./);
    const ids = readFileSync(join(t.dataDir, IDS_FILE), 'utf8').trim().split('\n');
    assert.equal(ids.length, 1 + SHOW_FULL_FIRST + 1);
    assert.equal(packageCount(t.dataDir), 4);
    savePackage({ dataDir: t.dataDir, date: '2026-12-03', key: 'k1', record: rec(1), resumePdf: t.pdf, letterPath: null });
    assert.equal(readFileSync(join(t.dataDir, IDS_FILE), 'utf8').trim().split('\n').length, ids.length, 'a re-plan of the same job adds no ids line');
    assert.equal(markSent(out[0].manifest, '2026-12-04T10:00:00Z'), true);
    assert.equal(JSON.parse(readFileSync(out[0].manifest, 'utf8')).status, 'sent');
  } finally {
    t.cleanup();
  }
});

test('savePackage names a resume over the site size limit', () => {
  const t = setup();
  try {
    const res = savePackage({ dataDir: t.dataDir, date: '2026-12-03', key: 'k', record: rec(1), resumePdf: t.pdf, resumeName: 'A_B_resume.pdf', maxBytes: 4 });
    assert.match(res.problems[0], /over the site's/);
  } finally {
    t.cleanup();
  }
});

test('the full view counts only sent applications: flagged or unapproved plans never use up the first 3', () => {
  const t = setup();
  try {
    const save = (n) => savePackage({ dataDir: t.dataDir, date: '2026-12-03', key: `k${n}`, record: rec(n), resumePdf: t.pdf, resumeName: 'A_B_resume.pdf', answers: [{ label: 'Why Globex?', text: 'Because.', company_fact: 'route planning for fleets', tie: 'family business', source: 'https://boards.greenhouse.io/globex/jobs/1' }] });
    const first = [1, 2, 3, 4, 5].map(save);
    assert.ok(first.every((o) => o.full), 'five plans, none sent: all shown in full');
    assert.equal(sentCount(t.dataDir), 0);
    for (const o of first.slice(0, SHOW_FULL_FIRST)) markSent(o.manifest);
    assert.equal(sentCount(t.dataDir), SHOW_FULL_FIRST);
    assert.equal(save(6).full, null, 'after 3 sent, a new plan has no full view');
    const saved = JSON.parse(readFileSync(join(first[0].dir, 'answers.json'), 'utf8'));
    assert.deepEqual(saved.drafted[0], { label: 'Why Globex?', text: 'Because.', company_fact: 'route planning for fleets', tie: 'family business', source: 'https://boards.greenhouse.io/globex/jobs/1' });
    assert.match(readFileSync(first[0].full, 'utf8'), /company fact: route planning for fleets \(https:\/\/boards/);
  } finally {
    t.cleanup();
  }
});

test('savePackage never attaches a plain-text letter: a .txt letterPath is named as a problem and not copied', () => {
  const t = setup();
  try {
    const txt = join(t.dataDir, 'letter.txt');
    writeFileSync(txt, 'Body one.\n');
    const res = savePackage({ dataDir: t.dataDir, date: '2026-12-03', key: 'k', record: rec(1), resumePdf: t.pdf, resumeName: 'A_B_resume.pdf', letterPath: txt, letter: 'Body one.' });
    assert.equal(res.cover, null);
    assert.ok(!existsSync(join(res.dir, 'A_B_cover_letter.txt')) && !existsSync(join(res.dir, 'A_B_cover_letter.pdf')));
    assert.match(res.problems.join('\n'), /cover letter letter\.txt is not a rendered PDF/);
  } finally {
    t.cleanup();
  }
});

test('coverFileName follows the resume name, and letterHtml keeps the letter body as written, escaped, one paragraph per block', () => {
  assert.equal(coverFileName('Alex_Sample_resume.pdf'), 'Alex_Sample_cover_letter.pdf');
  assert.equal(coverFileName(), 'cover_letter.pdf');
  const html = letterHtml('Dear team at A&B,\n\nI built <x> tools.\nLine two.\n\nAlex Sample\n');
  assert.match(html, /<p>Dear team at A&amp;B,<\/p>\n<p>I built &lt;x&gt; tools\.<br>Line two\.<\/p>\n<p>Alex Sample<\/p>/);
  assert.doesNotMatch(html, /<h1|<script/i, 'body only: no header block and no script');
});
