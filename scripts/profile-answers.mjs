#!/usr/bin/env node
// Shows and saves the application answers that forms ask for again and again (config/profile.yml, application_answers),
// so apply mode fills them from one place and asks the student only for what is missing.
// Usage: profile-answers.mjs show [--json] | set <key> <value> | learn <question> <answer> [--url URL] | match <question>
//        | matches | confirm <id> | reject <id> [--root R]
//   learn --url also saves the question as a learned field map for that form's ATS (T3). matches lists the reworded
//   questions fill-plan matched to a saved answer (the student says "show my question matches"); confirm makes one a
//   learned map (asked once), reject drops it for good.
//   keys: work_authorization, requires_sponsorship (yes|no), start_date (YYYY-MM|immediately), relocation
//   (yes|no|within-locations), how_did_you_hear, preferred_name, current_employer, languages_spoken (the languages alone,
//   separated by commas), eeo.gender, eeo.race_ethnicity, eeo.hispanic_latino, eeo.veteran,
//   eeo.disability, eeo.pronouns, eeo.sexual_orientation, eeo.transgender (a value, or decline). The EEO values are voluntary and are never copied anywhere else.
// Exit 0 on success, 1 when config/profile.yml does not exist or does not parse, 2 for an unknown key or a bad value.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { UsageError, parseArgs, runCli, isMain } from '../lib/args.mjs';
import { CANONICAL_KEYS, OPTIONAL_KEYS, ProfileAnswerError, ProfileParseError, blank, cvAnswers, learn, matchQuestion, mergeProfileAnswers, needsConfirmation, normalize, patchFor, readProfileAnswers, validateAnswer, valueAt } from '../lib/profile-answers.mjs';
import { readMatches, resolveMatch } from '../lib/shared/form-answers.mjs';
import { atsOf, isPostingCountryQuestion, learnField } from '../lib/ats-fields.mjs';
import { isOn } from '../lib/levers.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { writeAtomic } from '../lib/tsv.mjs';

const MISSING = 'run the interview first: config/profile.yml does not exist';

// Saved answers as 'key: value' pairs in canonical order; eeo items appear as eeo.<item>.
function savedPairs(answers) {
  return [...CANONICAL_KEYS, ...OPTIONAL_KEYS].map((key) => [key, valueAt(answers, key)]).filter(([, value]) => !blank(value));
}

// learn saves an answered question once; match prints the saved answer or exits 1. Learned questions never hold EEO
// answers (those keys come from the EEO patterns in lib/ats-fields.mjs), so nothing printed here is an EEO value.
function questionCommand({ command, positionals, file, root, print, url, dataDir }) {
  if (command === 'learn') {
    if (positionals.length !== 2) throw new UsageError('usage: profile-answers.mjs learn <question> <answer>');
    if (isPostingCountryQuestion(positionals[0])) throw new UsageError("this question asks about the posting's country, so its answer is saved only from a form whose posting is in the US only (session-fill.mjs answer or change --save exact)");
    let patch;
    try {
      patch = learn(positionals[0], positionals[1]);
    } catch (err) {
      if (err instanceof ProfileAnswerError) throw new UsageError(err.message);
      throw err;
    }
    writeAtomic(file, mergeProfileAnswers(readFileSync(file, 'utf8'), patch));
    print(`saved question: ${normalize(positionals[0])}`);
    // The answer the student gave on a form is also a learned map for that form's ATS, so the same label is filled by
    // code on the next form of that host.
    if (url && learnField(dataDir, { ats: atsOf(url), label: positionals[0], key: `questions.${normalize(positionals[0])}`, learnedOn: isOn('T3', { root }) })) print('saved as a learned field map');
    return 0;
  }
  if (positionals.length !== 1) throw new UsageError('usage: profile-answers.mjs match <question>');
  const value = matchQuestion(readProfileAnswers(root), positionals[0]);
  print(value === undefined ? 'no saved answer' : value);
  return value === undefined ? 1 : 0;
}

// matches lists the pending reworded-question matches; confirm saves one as a learned field map, reject drops it.
function matchCommand({ command, positionals, root, dataDir, print, learnedOn: lever }) {
  // lever stands in for the T3 lever in tests; a real run reads the lever.
  const learnedOn = lever ?? isOn('T3', { root });
  if (command === 'matches') {
    const pending = Object.entries(readMatches(dataDir).pending ?? {});
    for (const [id, m] of pending) print(`${id}: "${m.label}" -> saved answer for "${m.saved}"`);
    if (!pending.length) print('no matches waiting');
    else print(learnedOn ? 'confirm each once: profile-answers.mjs confirm <id> (or reject <id>)' : 'learned maps (T3) are off, so a confirmation is saved only once T3 is on; reject <id> drops a wrong match now');
    return 0;
  }
  if (positionals.length !== 1) throw new UsageError(`usage: profile-answers.mjs ${command} <id>`);
  const waiting = readMatches(dataDir).pending?.[positionals[0]];
  // With T3 off a confirmation cannot be saved, so the match stays waiting instead of being lost.
  if (command === 'confirm' && waiting && !learnedOn) {
    print(`not saved: learned maps (T3) are off, so "${waiting.label}" stays waiting; confirm it again once T3 is on, or reject it`);
    return 1;
  }
  const entry = resolveMatch(dataDir, positionals[0], { reject: command === 'reject' });
  if (!entry) {
    print(`no waiting match ${positionals[0]}`);
    return 1;
  }
  if (command === 'reject') {
    print(`dropped: "${entry.label}" is not asked as "${entry.saved}" again`);
    return 0;
  }
  const saved = learnField(dataDir, { ats: entry.ats, label: entry.label, key: entry.key, learnedOn });
  print(saved ? `confirmed: "${entry.label}" now fills from the saved answer for "${entry.saved}"` : `not saved: "${entry.label}" is a question you always answer yourself`);
  return saved ? 0 : 1;
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const { command, positionals, flags } = parseArgs(argv, { commands: ['show', 'set', 'learn', 'match', 'matches', 'confirm', 'reject'], flags: { url: 'string' } });
  const print = deps.out ?? ((l) => console.log(l));
  const paths = resolvePaths({ root: flags.root });
  const file = join(paths.configDir, 'profile.yml');
  if (!existsSync(file)) {
    print(MISSING);
    return 1;
  }
  try {
    if (command === 'show') {
      const answers = readProfileAnswers(paths.root);
      const needs = needsConfirmation(answers);
      // The Education facts of cv.md, shown as saved keys a form can use (source cv); they are read, never written.
      const fromCv = cvAnswers(paths.root);
      if (flags.json) print(JSON.stringify({ answers, cv: fromCv, needs_confirmation: needs }));
      else {
        for (const [key, value] of savedPairs(answers)) print(`${key}: ${value}`);
        for (const [key, value] of Object.entries(fromCv)) print(`${key}: ${value} (from cv.md, read-only)`);
        print(`needs_confirmation: ${needs.length ? needs.join(', ') : 'none'}`);
      }
      return 0;
    }
    if (command === 'learn' || command === 'match') return questionCommand({ command, positionals, file, root: paths.root, print, url: flags.url, dataDir: paths.dataDir });
    if (['matches', 'confirm', 'reject'].includes(command)) return matchCommand({ command, positionals, root: paths.root, dataDir: paths.dataDir, print, learnedOn: deps.learnedOn });
    if (positionals.length !== 2) throw new UsageError('usage: profile-answers.mjs set <key> <value>');
    const [key, raw] = positionals;
    let value;
    try {
      value = validateAnswer(key, raw);
    } catch (err) {
      if (err instanceof ProfileAnswerError) throw new UsageError(err.message);
      throw err;
    }
    writeAtomic(file, mergeProfileAnswers(readFileSync(file, 'utf8'), patchFor(key, value)));
    print(`saved ${key}`);
    return 0;
  } catch (err) {
    if (!(err instanceof ProfileParseError)) throw err;
    print(`config/profile.yml does not parse: ${err.message}; fix it or move it aside`);
    return 1;
  }
}

if (isMain(import.meta.url)) await runCli(() => main());
