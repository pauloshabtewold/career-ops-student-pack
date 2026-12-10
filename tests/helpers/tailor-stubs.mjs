// Test helper (PD-027): stand-ins for the model, render and ATS steps of a fill-plan row with job text, so a test that
// plans such a row gets a tailored resume without a model call or a browser. Fake data only.
//   headless({ prompt, step }) records the call. Step 'tailor-resume' answers JSON { bullets } echoing every
//   '[<id>] <text>' line of the prompt unchanged; step 'review' answers 'VERDICT: CLEAN'; any other step answers text.
//   buildResume({ outDir }) writes an empty file at outDir/resume.pdf (and a small resume.html) and returns
//   { code: 0, pdf, html }. atsCheck() returns { ok: true, problems: [] }.
//   renderLetter({ letter, pdf }) (fakeLetterPdf) writes a stand-in PDF of the letter text at pdf and returns
//   { code: 0, pdf }; the real letter render (scripts/build-resume.mjs renderLetter) needs a browser.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const fakeLetterPdf = async ({ letter, pdf }) => {
  mkdirSync(dirname(pdf), { recursive: true });
  writeFileSync(pdf, `%PDF-1.4\n% stand-in letter PDF\n${readFileSync(letter, 'utf8')}`);
  return { code: 0, pdf, error: null };
};

// Every '[<id>] <text>' line of a prompt, in prompt order, as { id, text }.
export function bulletLines(prompt) {
  return String(prompt ?? '')
    .split('\n')
    .map((l) => /^\s*(?:[-*]\s+)?\[([A-Za-z0-9_-]+)\]\s+(.+?)\s*$/.exec(l))
    .filter(Boolean)
    .map((m) => ({ id: m[1], text: m[2] }));
}

export const echoReply = (prompt) => JSON.stringify({ bullets: bulletLines(prompt) });

export function tailorStubs({ text = '' } = {}) {
  const calls = [];
  const headless = async (opts = {}) => {
    calls.push(opts);
    const reply = opts.step === 'tailor-resume' ? echoReply(opts.prompt) : opts.step === 'review' ? 'VERDICT: CLEAN' : text;
    return { text: reply, usage: null, model: 'sonnet' };
  };
  const buildResume = async (opts = {}) => {
    mkdirSync(opts.outDir, { recursive: true });
    const pdf = join(opts.outDir, 'resume.pdf');
    const html = join(opts.outDir, 'resume.html');
    writeFileSync(pdf, '');
    writeFileSync(html, '<html><body><h1>Jordan Testwell</h1></body></html>');
    return { code: 0, pdf, html };
  };
  const atsCheck = async () => ({ ok: true, problems: [] });
  return { headless, buildResume, atsCheck, renderLetter: fakeLetterPdf, calls };
}
