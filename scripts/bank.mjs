#!/usr/bin/env node
// The bullet bank (data/bullet-bank.yml): the work and project bullets the per-job resume tailoring may reword, each
// tagged with its source. Bullets come only from cv.md or the student's own statements; an AI suggestion stays pending
// until `approve`, because a suggestion may add a fact.
// Usage: bank.mjs sync | list | add --entry E --text T [--section S] | questions | suggest | approve <id>  [--root R] [--data-dir D]
//   sync       build or re-sync the bank from cv.md (cv bullets gone from cv.md are flagged removed-from-cv)
//   list       one line per bullet: id, status, source, entry, text
//   add        a bullet in the student's own words under an existing entry
//   questions  questions that would make thin bullets stronger; each is asked once (recorded in the bank)
//   suggest    one model call proposing bullets for thin entries; every suggestion is stored pending
//   approve    makes one pending suggestion usable
// Exit 0 ok, 2 usage or unknown id, 4 the model call failed or the daily usage cap was reached.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { UsageError, isMain, parseArgs, runCli } from '../lib/args.mjs';
import { saveBank, loadOrSync } from '../lib/bank-store.mjs';
import { createClock } from '../lib/clock.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { MID, runHeadless } from '../lib/headless.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { addSuggestions, addUserBullet, approve, bankQuestions, parseSuggestReply, suggestPrompt } from '../lib/shared/bullet-bank.mjs';

export const COMMANDS = Object.freeze(['sync', 'list', 'add', 'questions', 'suggest', 'approve']);
export const EXIT = Object.freeze({ ok: 0, usage: 2, call: 4 });
const USAGE = 'usage: bank.mjs sync|list|add --entry E --text T [--section S]|questions|suggest|approve <id>';

const sourceLabel = (b) => `${b.source?.kind ?? '?'}${b.source?.date ? ` ${b.source.date}` : ''}`;
export const listLine = (b) => `${b.id}  ${b.status}  ${sourceLabel(b)}  ${b.entry || b.section}: ${b.text}`;

export async function main(argv = process.argv.slice(2), deps = {}) {
  const { command, positionals, flags } = parseArgs(argv, { commands: [...COMMANDS], flags: { entry: 'string', text: 'string', section: 'string' } });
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
    const res = addUserBullet(bank, { section: flags.section, entry: flags.entry, text: flags.text, today });
    if (res.added) saveBank(paths.dataDir, res.bank);
    say(res.added ? `bank: added ${res.bullet.id}` : `bank: ${res.bullet.id} is already in the bank`);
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
  const agent = config.agent ?? 'claude';
  let reply;
  try {
    reply = await (deps.headless ?? runHeadless)({ agent, model: MID.claude, effort: MID.codex, prompt: suggestPrompt(bank, cvText), step: 'bank-suggest', feature: 'B1', dataDir: paths.dataDir, date: today, source: 'session' });
  } catch (err) {
    say(`bank: suggest call failed: ${String(err.message).split('\n')[0]}`);
    return EXIT.call;
  }
  const parsed = parseSuggestReply(reply?.text);
  if (!parsed.ok) {
    say(`bank: suggest reply not stored: ${parsed.error}`);
    return EXIT.call;
  }
  const res = addSuggestions(bank, parsed.suggestions, { today });
  saveBank(paths.dataDir, res.bank);
  for (const id of res.added) say(listLine(res.bank.bullets.find((b) => b.id === id)));
  say(`bank: ${res.added.length} suggestion(s) stored pending; approve one with: node student/scripts/bank.mjs approve <id>`);
  return EXIT.ok;
}

if (isMain(import.meta.url)) await runCli(() => main());
