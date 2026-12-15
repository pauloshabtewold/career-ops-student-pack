// Shared module. Source of truth: career-ops-student-pack lib/shared/app-package.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// The exact package of one application, saved per job in <dataDir>/packages/<date>-<key>/: the tailored resume as
// Firstname_Lastname_resume.pdf (checked against the site's size limit), the cover letter as
// Firstname_Lastname_cover_letter.pdf (a PDF rendered from the final letter text, never a .txt), the drafted answers and the
// filled values (never EEO or sensitive ones), the talk notes per bullet, and manifest.json with the bullet, letter and
// answer ids. The plan uploads these very files, so what is submitted is what is saved. Each package also adds one line
// to <dataDir>/application-ids.tsv for a later join with interview outcomes. Until the user has sent 3 applications,
// every package also gets a full.md that shows everything, so the first ones that go out were read in full. Takes paths and plain values;
// imports only node: builtins.
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

export const PACKAGES_DIR = 'packages';
export const IDS_FILE = 'application-ids.tsv';
export const IDS_HEADER = 'date\turl\tcompany\trole\tletter\tbullets\tanswers';
// The first applications a user sends are shown in full before approval.
export const SHOW_FULL_FIRST = 3;

const cell = (v) => String(v ?? '').replace(/[\t\n]/g, ' ');

// The letter's upload name beside the resume's: Firstname_Lastname_resume.pdf -> Firstname_Lastname_cover_letter.pdf.
export const coverFileName = (resumeName = 'resume.pdf') => String(resumeName).replace(/resume\.pdf$/, 'cover_letter.pdf');

const escHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// The HTML a letter PDF is rendered from: the letter body exactly as written, a blank line between paragraphs and a
// single line break kept, in a plain one-column layout, so the PDF's text is the letter's text. With a header
// { name, email, phone, links, date } the letter is framed as a business letter: the name, one contact line of the
// non-empty fields, the date, "Dear Hiring Team,", the body, "Sincerely," and the name. Without one, the body only.
export function letterHtml(text, header = null) {
  const paras = String(text ?? '').replace(/\r\n?/g, '\n').trim().split(/\n\s*\n/).map((p) => p.split('\n').map((l) => escHtml(l.trim())).join('<br>'));
  const name = String(header?.name ?? '').trim();
  const contact = header ? [header.email, header.phone, ...(Array.isArray(header.links) ? header.links : [header.links])].map((v) => String(v ?? '').trim()).filter(Boolean) : [];
  const date = String(header?.date ?? '').trim();
  const top = header
    ? [
        ...(name ? [`<p class="name">${escHtml(name)}</p>`] : []),
        ...(contact.length ? [`<p class="contact">${contact.map(escHtml).join(' | ')}</p>`] : []),
        ...(date ? [`<p class="date">${escHtml(date)}</p>`] : []),
        '<p>Dear Hiring Team,</p>',
      ]
    : [];
  const bottom = header ? ['<p>Sincerely,</p>', ...(name ? [`<p>${escHtml(name)}</p>`] : [])] : [];
  return [
    '<!DOCTYPE html>',
    '<html lang="en"><head><meta charset="utf-8"><title>Cover letter</title>',
    '<style>',
    '  :root { --page-margin: 1in; }',
    '  body { font-family: Arial, Helvetica, sans-serif; font-size: 11pt; line-height: 1.4; color: #000; margin: 0; }',
    '  p { margin: 0 0 0.9em; }',
    ...(header ? ['  p.name { font-weight: bold; margin: 0; }', '  p.contact { margin: 0 0 0.9em; }'] : []),
    '</style></head><body>',
    ...top,
    ...paras.map((p) => `<p>${p}</p>`),
    ...bottom,
    '</body></html>',
    '',
  ].join('\n');
}

const manifests = (dataDir) => {
  const dir = join(dataDir, PACKAGES_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).map((d) => join(dir, d, 'manifest.json')).filter((f) => existsSync(f));
};

// Applications already packaged (each with a manifest), across all days.
export const packageCount = (dataDir) => manifests(dataDir).length;

// Applications whose submit was confirmed (markSent). A flagged or never-approved plan does not count.
export function sentCount(dataDir) {
  return manifests(dataDir).filter((f) => {
    try {
      return JSON.parse(readFileSync(f, 'utf8')).status === 'sent';
    } catch {
      return false;
    }
  }).length;
}

function fullView({ company, role, resumeText, letter, answers, fields, files }) {
  return [
    `# Full application: ${company} | ${role}`,
    '',
    'One of your first applications, shown in full before you approve it. Nothing is submitted until you do.',
    '',
    '## Files sent',
    ...Object.values(files).filter(Boolean).map((f) => `- ${basename(f)}`),
    '',
    '## Resume (as sent)',
    '',
    String(resumeText ?? '').trim(),
    '',
    '## Cover letter',
    '',
    letter ? letter.trim() : '(this form has no cover letter slot)',
    '',
    '## Drafted answers',
    '',
    ...(answers.length ? answers.flatMap((a) => [`**${a.label}**`, '', a.text, '', ...(a.company_fact ? [`company fact: ${a.company_fact}${a.source ? ` (${a.source})` : ''}`, ''] : []), ...(a.tie ? [`personal tie: ${a.tie}`, ''] : [])]) : ['(none)', '']),
    '## Other fields',
    '',
    ...(fields.length ? fields.map((f) => `- ${f.label}: ${f.value}`) : ['(none)']),
    '',
    'EEO answers, if any, are filled from your saved answers and are not shown here.',
    '',
  ].join('\n');
}

/**
 * savePackage(opts) -> { dir, resume, cover, manifest, full, problems }. opts: dataDir, date, key (the repo's url key
 * of the posting), record (application-writing.mjs packageRecord without files), resumePdf, resumeText, resumeName
 * (Firstname_Lastname_resume.pdf), letterPath (the letter PDF), letter, answers [{ label, text, company_fact?, tie?, source? }] (a why-us
 * answer keeps the posting fact it used, its link and the tie), fields [{ label, value }] (EEO and
 * sensitive ones already left out), talk { bulletId: line }, maxBytes. problems names a resume over the size limit and a
 * letter file that is not a PDF (it is not copied, so no form ever gets a plain-text letter).
 */
export function savePackage({ dataDir, date, key, record, resumePdf, resumeText = '', resumeName = 'resume.pdf', letterPath = null, letter = '', answers = [], fields = [], talk = {}, maxBytes = Infinity }) {
  const sentBefore = sentCount(dataDir);
  const dir = join(dataDir, PACKAGES_DIR, `${date}-${key}`);
  const fresh = !existsSync(join(dir, 'manifest.json'));
  mkdirSync(dir, { recursive: true });
  const problems = [];
  const resume = resumePdf && existsSync(resumePdf) ? join(dir, resumeName) : null;
  if (resume) {
    copyFileSync(resumePdf, resume);
    const size = statSync(resume).size;
    if (size > maxBytes) problems.push(`resume ${resumeName} is ${(size / 1048576).toFixed(1)} MB, over the site's ${(maxBytes / 1048576).toFixed(1)} MB limit`);
  }
  const isPdf = Boolean(letterPath) && /\.pdf$/i.test(letterPath) && existsSync(letterPath);
  if (letterPath && !isPdf) problems.push(`cover letter ${basename(letterPath)} is not a rendered PDF, so it is not attached`);
  const cover = isPdf ? join(dir, coverFileName(resumeName)) : null;
  if (cover) copyFileSync(letterPath, cover);
  writeFileSync(join(dir, 'answers.json'), `${JSON.stringify({ drafted: answers, filled: fields }, null, 2)}\n`);
  const talkLines = Object.entries(talk).map(([id, line]) => `- ${id}: ${line}`);
  writeFileSync(join(dir, 'talk.md'), `# How to talk about each bullet: ${record.company} | ${record.role}\n\n${talkLines.length ? talkLines.join('\n') : '(no notes)'}\n`);
  const files = { resume, cover, answers: join(dir, 'answers.json'), talk: join(dir, 'talk.md') };
  const full = sentBefore < SHOW_FULL_FIRST || (!fresh && existsSync(join(dir, 'full.md'))) ? join(dir, 'full.md') : null;
  if (full) writeFileSync(full, fullView({ company: record.company, role: record.role, resumeText, letter, answers, fields, files }));
  const manifest = join(dir, 'manifest.json');
  // A package already sent keeps its sent mark when the same job is planned again.
  let sent = {};
  try {
    const prior = fresh ? null : JSON.parse(readFileSync(manifest, 'utf8'));
    if (prior?.status === 'sent') sent = { status: 'sent', sentAt: prior.sentAt };
  } catch {
    sent = {};
  }
  writeFileSync(manifest, `${JSON.stringify({ ...record, ...sent, files: { ...files, ...(full ? { full } : {}) } }, null, 2)}\n`);
  if (fresh) {
    const ids = join(dataDir, IDS_FILE);
    if (!existsSync(ids)) writeFileSync(ids, `${IDS_HEADER}\n`);
    appendFileSync(ids, `${[record.date, record.url, record.company, record.role, record.letterId ?? '', record.bulletIds.join(','), record.answerIds.map((a) => a.id).join(',')].map(cell).join('\t')}\n`);
  }
  return { dir, resume, cover, manifest, full, problems };
}

// Marks a package as sent once its submit was confirmed, so the saved package is the one that went out.
export function markSent(manifest, at = new Date().toISOString()) {
  if (!manifest || !existsSync(manifest)) return false;
  const doc = JSON.parse(readFileSync(manifest, 'utf8'));
  writeFileSync(manifest, `${JSON.stringify({ ...doc, status: 'sent', sentAt: at }, null, 2)}\n`);
  return true;
}
