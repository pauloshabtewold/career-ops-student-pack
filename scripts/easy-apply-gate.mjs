#!/usr/bin/env node
// easy-apply-gate.mjs: the posting check of one Easy Apply item from the fast-lane filler, before any field is filled.
// The session opens the LinkedIn posting in one tab of the student's own Chrome, saves the posting text it reads to a
// file and runs check on it. This script never opens a page, clicks or types: it reads that file, runs the posting
// guard (text that addresses an AI holds the item for the student to read), the scam rules of lib/posting-risk.mjs (a fee
// or a chat-only contact holds it the same way), the closed check, the job-text rules of config/student.yml (years,
// degree, location, dealbreaker and must-have words), the reposted check and the job-description check (an empty text, a sign-in or loading
// placeholder, or under JD_MIN_WORDS words is no job description, per the AGENTS.md LinkedIn JD loading guard), and on a pass saves the cleaned text to the job-text store and marks the plan easyApplyGate pass,
// which session-fill page-script and apply-gate record need.
//
//   node student/scripts/easy-apply-gate.mjs check --batch-id B --item N --text FILE [--pasted] [--root R]
//
// --pasted marks job text the person pasted in chat; it needs no "About the job" heading. A page capture never takes it.
//
// Exit codes: 0 pass, 2 usage, 3 refused (the scheduled run or a headless batch, not an Easy Apply item, text that
// addresses an AI, a scam rule hit, a closed or reposted posting, a rule hit, no job description).
import { readFileSync } from 'node:fs';
import { UsageError, isMain, parseArgs, runCli } from '../lib/args.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { jdRules, studentFromConfig } from '../lib/jd-rules.mjs';
import { save as saveJobText } from '../lib/jd-store.mjs';
import { cardSignals, jdBodyProblem } from '../lib/shared/fast-lane.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { cleanJobText, guardPosting } from '../lib/posting-guard.mjs';
import { isRisky, riskRules } from '../lib/posting-risk.mjs';
import { writeAtomic } from '../lib/tsv.mjs';
import { EXIT, planOf, unattendedRefusal } from './apply-gate.mjs';

const ME = 'node student/scripts/apply-gate.mjs';
const quote = (v) => `'${String(v).replace(/'/g, `'\\''`)}'`;

async function cmdCheck({ paths, flags, deps, say }) {
  if (!flags.batchId || !Number.isInteger(flags.item)) throw new UsageError('check needs --batch-id ID --item N');
  if (!flags.text) throw new UsageError('check needs --text FILE (the posting text the session read, saved to a file)');
  const refused = unattendedRefusal('easy-apply-gate.mjs check', deps.env ?? process.env);
  if (refused) {
    say(`easy-apply-gate: ${refused}; nothing was checked`);
    return EXIT.refused;
  }
  const { batchId: bid, item: n } = flags;
  // The commands it prints name the root and data folder it was given, so the drop or finish lands on this same item.
  const IN = [['--root', flags.root], ['--data-dir', flags.dataDir]].filter(([, v]) => v).map(([k, v]) => ` ${k} ${quote(v)}`).join('');
  const found = planOf(paths.dataDir, bid, n);
  if (found.problem) {
    say(`easy-apply-gate: ${found.problem}`);
    return EXIT.refused;
  }
  const { plan, file } = found;
  if (plan.via !== 'easy-apply' || plan.kind !== 'easy-apply') {
    say(`easy-apply-gate: item ${n} of ${bid} is not an Easy Apply item from the fast-lane filler; it follows the usual fill and apply-gate steps`);
    return EXIT.refused;
  }
  let raw;
  try {
    raw = readFileSync(flags.text, 'utf8');
  } catch (err) {
    throw new UsageError(`the text file ${flags.text} is not readable (${err.code ?? err.message})`);
  }
  if (guardPosting(raw).flagged.length) {
    say(`easy-apply-gate: held: the posting text addresses an AI; read it yourself, then ${ME} finish --batch-id ${quote(bid)} --item ${n} --reason 'posting text addresses an AI'${IN}`);
    return EXIT.refused;
  }
  const text = cleanJobText(raw);
  const scam = riskRules({ text, company: plan.company ?? '' });
  if (isRisky(scam)) {
    say(`easy-apply-gate: held: the posting text matches the scam rule ${scam.join(', ')}; read it yourself, then ${ME} finish --batch-id ${quote(bid)} --item ${n} --reason 'posting text matches a scam rule'${IN} when it is fine and you apply by hand, or ${ME} drop --batch-id ${quote(bid)} --item ${n} --reason ${quote(`scam: ${scam.join(', ')}`)}${IN} when it is not`);
    return EXIT.refused;
  }
  const config = (await loadStudentConfig({ root: paths.root })) ?? {};
  const rules = jdRules({ text, location: plan.location }, studentFromConfig(config));
  if (rules.includes('closed')) {
    say(`easy-apply-gate: closed: the posting says it no longer takes applications; ${ME} drop --batch-id ${quote(bid)} --item ${n} --reason closed${IN}`);
    return EXIT.refused;
  }
  // An old opening listed again, which the fast lane never picks (easyApplyEligibility, reason reposted). Only the top
  // card counts, the text above "About the job": a similar-jobs card further down may say reposted too.
  if (cardSignals(raw.split(/^\s*about the job\s*$/im)[0].split(/\r?\n/)).reposted) {
    say(`easy-apply-gate: refused: the posting says it was reposted, so it is an old opening listed again; ${ME} drop --batch-id ${quote(bid)} --item ${n} --reason reposted${IN}`);
    return EXIT.refused;
  }
  if (rules.length) {
    say(`easy-apply-gate: refused by the job-text rule ${rules[0]}; ${ME} drop --batch-id ${quote(bid)} --item ${n} --reason ${quote(rules[0])}${IN}`);
    return EXIT.refused;
  }
  const pasted = flags.pasted === true;
  const missing = jdBodyProblem(text, { pasted });
  if (missing) {
    say(`easy-apply-gate: no job description: ${missing}. The posting is unconfirmed, not closed: read the same tab once more and run check again, or ask the student to paste the job text in chat and run check --pasted on the text they pasted, never on a page capture`);
    return EXIT.refused;
  }
  saveJobText(paths.dataDir, plan.url, text);
  const now = deps.now ?? new Date();
  writeAtomic(file, `${JSON.stringify({ ...plan, easyApplyGate: { at: now.toISOString(), result: 'pass', ...(pasted ? { source: 'pasted' } : {}) } }, null, 2)}\n`);
  say(`easy-apply-gate: item ${n} of ${bid} (${plan.company} | ${plan.role}): the posting text passed; fill it with session-fill page-script, stop at the review step, run apply-gate record, and the student clicks Submit application`);
  return EXIT.ok;
}

export const HANDLERS = { check: cmdCheck };
const FLAGS = { 'batch-id': 'string', item: 'int', text: 'string', pasted: 'boolean' };

export async function main(argv = process.argv.slice(2), deps = {}) {
  const { command, flags } = parseArgs(argv, { commands: Object.keys(HANDLERS), flags: FLAGS });
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const say = deps.say ?? ((line) => console.log(line));
  return HANDLERS[command]({ paths, flags, deps, say });
}

if (isMain(import.meta.url)) await runCli(() => main());
