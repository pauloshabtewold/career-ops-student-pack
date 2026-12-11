#!/usr/bin/env node
// The bullet bank (data/bullet-bank.yml): the work and project bullets the per-job resume tailoring may reword, each
// tagged with its source. Bullets come only from cv.md or the student's own statements; an AI suggestion stays pending
// until `approve`, because a suggestion may add a fact.
// Usage: bank.mjs sync | list | add --entry E --text T [--section S] [--no-suggest] | questions | suggest | approve <id>
//        | fill [--fill F | --pdf FILE] | coursework --text "Course A, Course B"  [--root R] [--data-dir D]
//   sync       build or re-sync the bank from cv.md (cv bullets gone from cv.md are flagged removed-from-cv)
//   list       one line per bullet: id, status, source, entry, text
//   add        a bullet in the student's own words under an existing entry, then one suggest call for more (the AI
//              suggests right after the student adds; --no-suggest skips it)
//   questions  questions that would make thin bullets stronger; each is asked once (recorded in the bank)
//   suggest    one model call proposing bullets for thin entries: a reword of banked facts is kept as an
//              alternate wording of its bullet (kind ai-reword, never inserted), a suggestion that adds a fact is stored pending (lib/shared/bank-suggest.mjs)
//   approve    makes one pending suggestion usable
//   fill       the fill check (lib/shared/fill-check.mjs): a page under 90% gets targeted questions, a near-empty bank
//              the guided intake; --fill is a measured share, --pdf measures a rendered resume
//   coursework records courses the student names; only these may fill a short page as a Relevant Coursework line
// Exit 0 ok, 2 usage or unknown id, 4 the model call failed or the daily usage cap was reached.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { UsageError, isMain, parseArgs, runCli } from '../lib/args.mjs';
import { saveBank, loadOrSync } from '../lib/bank-store.mjs';
import { createClock } from '../lib/clock.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { MID, runHeadless } from '../lib/headless.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { extractPdfLayout } from '../lib/pdf-text.mjs';
import { focusBlock, storeSuggestions } from '../lib/shared/bank-suggest.mjs';
import { COMMON_WORDS } from '../lib/common-words.mjs';
import { KEYWORDS } from '../lib/skill-gap.mjs';
import { addUserBullet, approve, bankQuestions, cvHasEntry, cvVocabulary, parseSuggestReply, suggestPrompt } from '../lib/shared/bullet-bank.mjs';
import { addCoursework, fillCheck } from '../lib/shared/fill-check.mjs';
import { pageFill } from '../lib/shared/resume-checks.mjs';

export const COMMANDS = Object.freeze(['sync', 'list', 'add', 'questions', 'suggest', 'approve', 'fill', 'coursework']);
export const EXIT = Object.freeze({ ok: 0, usage: 2, call: 4 });
const USAGE = 'usage: bank.mjs sync|list|add --entry E --text T [--section S] [--no-suggest]|questions|suggest|approve <id>|fill [--fill F|--pdf FILE]|coursework --text T';

const sourceLabel = (b) => `${b.source?.kind ?? '?'}${b.source?.date ? ` ${b.source.date}` : ''}`;
export const listLine = (b) => `${b.id}  ${b.status}  ${sourceLabel(b)}  ${b.entry || b.section}: ${b.text}`;

export async function main(argv = process.argv.slice(2), deps = {}) {
  const { command, positionals, flags } = parseArgs(argv, { commands: [...COMMANDS], flags: { entry: 'string', text: 'string', section: 'string', 'no-suggest': 'boolean', fill: 'string', pdf: 'string' } });
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const say = deps.say ?? console.log;
  const cvFile = join(paths.root, 'cv.md');
  if (!existsSync(cvFile)) throw new UsageError(`no cv.md at ${cvFile}`);
  const cvText = readFileSync(cvFile, 'utf8');
  const config = (await loadStudentConfig({ root: paths.root })) ?? {};
  const today = flags.today ?? createClock({ timezone: config.timezone }).today();
  const synced = loadOrSync({ dataDir: paths.dataDir, cvText });
  let { bank } = synced;
  if (command === 'sync') {
    say(`bank: ${bank.bullets.length} bullets; ${synced.added.length} added, ${synced.removed.length} marked removed-from-cv${synced.changed ? '' : ' (unchanged)'}`);
    return EXIT.ok;
  }
  if (command === 'list') {
    for (const b of bank.bullets) say(listLine(b));
    return EXIT.ok;
  }
  if (command === 'add') {
    // An empty --entry is valid: the pack cv.md layout has bullets directly under a section.
    if (flags.entry === undefined || !flags.text) throw new UsageError(USAGE);
    const res = addUserBullet(bank, { section: flags.section, entry: flags.entry, text: flags.text, today, cvText });
    if (res.added) saveBank(paths.dataDir, res.bank);
    say(res.added ? `bank: added ${res.bullet.id}` : `bank: ${res.bullet.id} is already in the bank`);
    // A bullet for an entry cv.md does not have goes on no resume, so the add says so instead of a bare success.
    if (!cvHasEntry(cvText, flags.entry)) say(`bank: no entry "${flags.entry}" in cv.md, so this bullet goes on no resume; add it again with --entry set to an entry title from cv.md (the ### line or the project name)`);
    if (!res.added || flags.noSuggest) return EXIT.ok;
    // The add itself is saved; a failed suggest call after it is a note, never a failed add.
    await suggestMore({ bank: res.bank, cvText, config, paths, today, deps, say, focus: flags.entry });
    return EXIT.ok;
  }
  if (command === 'coursework') {
    if (!flags.text) throw new UsageError(USAGE);
    const res = addCoursework(bank, flags.text, { today });
    if (res.added.length) saveBank(paths.dataDir, res.bank);
    say(res.added.length ? `bank: coursework added: ${res.added.join(', ')}` : 'bank: every course is already recorded');
    return EXIT.ok;
  }
  if (command === 'fill') {
    let fill = flags.fill === undefined ? null : Number(flags.fill);
    let pages = 1;
    if (flags.pdf) {
      const measured = pageFill(await extractPdfLayout(readFileSync(flags.pdf)));
      fill = measured?.fill ?? null;
      pages = measured?.pages ?? 1;
    }
    for (const line of fillLines(fillCheck({ fill, pages, cvText, bank }), fill)) say(line);
    return EXIT.ok;
  }
  if (command === 'questions') {
    const q = bankQuestions(bank, cvText, { today });
    if (q.questions.length) saveBank(paths.dataDir, q.bank);
    for (const line of q.questions) say(`- ${line}`);
    if (!q.questions.length) say('bank: no new questions');
    return EXIT.ok;
  }
  if (command === 'approve') {
    const id = positionals[0];
    if (!id) throw new UsageError(USAGE);
    try {
      ({ bank } = approve(bank, id, { today }));
    } catch (err) {
      say(String(err.message));
      return EXIT.usage;
    }
    saveBank(paths.dataDir, bank);
    say(`bank: approved ${id}`);
    return EXIT.ok;
  }
  return (await suggestMore({ bank, cvText, config, paths, today, deps, say })) ? EXIT.ok : EXIT.call;
}

// The fill check as plain lines: the status, then the questions (or the guided intake), then the coursework offer.
export function fillLines(r, fill) {
  const shown = typeof fill === 'number' && Number.isFinite(fill) ? fill.toFixed(2) : 'not measured';
  const head = {
    ok: `bank fill: page fill ${shown}; the page is full enough, nothing to ask`,
    unmeasured: 'bank fill: page fill not measured; pass --fill or --pdf',
    short: `bank fill: page fill ${shown} is under 0.90; about ${r.missing} more bullet(s) would fill it. Answer what you can; a bullet only goes in from your answer:`,
    intake: `bank fill: the bullet bank is nearly empty (about ${r.missing} more bullet(s) needed), so start with the guided intake. Answer each in your own words:`,
  }[r.status];
  const out = [head, ...r.questions.map((q, i) => `${i + 1}. ${q}`)];
  if (r.coursework) out.push(`bank fill: your own courses can fill the gap: Relevant Coursework: ${r.coursework.courses.join(', ')} (the next tailored resume adds this line when its page is short)`);
  return out;
}

// One suggest call. Returns true when the reply was stored.
async function suggestMore({ bank, cvText, config, paths, today, deps, say, focus = null }) {
  const agent = config.agent ?? 'claude';
  const prompt = focus === null ? suggestPrompt(bank, cvText) : `${focusBlock(bank, focus)}\n\n${suggestPrompt(bank, cvText)}`;
  let reply;
  try {
    reply = await (deps.headless ?? runHeadless)({ agent, model: MID.claude, effort: MID.codex, prompt, step: 'bank-suggest', feature: 'B1', dataDir: paths.dataDir, date: today, source: 'session' });
  } catch (err) {
    say(`bank: suggest call failed: ${String(err.message).split('\n')[0]}`);
    return false;
  }
  const parsed = parseSuggestReply(reply?.text);
  if (!parsed.ok) {
    say(`bank: suggest reply not stored: ${parsed.error}`);
    return false;
  }
  const res = storeSuggestions(bank, parsed.suggestions, { today, vocabulary: [...cvVocabulary(cvText), ...KEYWORDS], common: COMMON_WORDS });
  saveBank(paths.dataDir, res.bank);
  for (const id of [...res.active, ...res.pending]) say(listLine(res.bank.bullets.find((b) => b.id === id)));
  say(`bank: ${res.active.length} reword(s) of your own facts kept as alternate wordings (never added next to their bullet); ${res.pending.length} suggestion(s) that add a fact stored pending; approve one with: node student/scripts/bank.mjs approve <id>`);
  for (const id of res.unattached) say(`bank: ${id} names a job that matches no entry in your bank, or more than one; it stays pending and unattached (fix its entry or leave it)`);
  return true;
}

if (isMain(import.meta.url)) await runCli(() => main());
