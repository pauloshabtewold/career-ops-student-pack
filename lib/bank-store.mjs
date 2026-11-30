// The bullet bank file: data/bullet-bank.yml beside the other student data. lib/shared/bullet-bank.mjs is pure, so this
// adapter owns the YAML read and write; keys are sorted and lines never wrap, so the same bank always writes the same
// bytes and a re-sync of an unchanged cv.md writes nothing.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as yaml from 'js-yaml';
import { bankFromCv, sha256, syncBank } from './shared/bullet-bank.mjs';
import { writeAtomic } from './tsv.mjs';

export const BANK_FILE = 'bullet-bank.yml';
export const bankFile = (dataDir) => join(dataDir, BANK_FILE);

export function loadBank(dataDir) {
  const file = bankFile(dataDir);
  if (!existsSync(file)) return null;
  const text = readFileSync(file, 'utf8');
  return text.trim() ? yaml.load(text) : null;
}

export const dumpBank = (bank) => yaml.dump(bank, { sortKeys: true, lineWidth: -1, noRefs: true });

export function saveBank(dataDir, bank) {
  writeAtomic(bankFile(dataDir), dumpBank(bank));
  return bank;
}

/**
 * loadOrSync({ dataDir, cvText }) -> { bank, added, removed, changed }: builds the bank from cv.md on first use and
 * re-syncs it when cv.md's sha256 differs from the one recorded; writes the file only when something changed.
 */
export function loadOrSync({ dataDir, cvText }) {
  const old = loadBank(dataDir);
  if (!old) {
    const bank = bankFromCv(cvText);
    saveBank(dataDir, bank);
    return { bank, added: bank.bullets.map((b) => b.id), removed: [], changed: true };
  }
  if (old.cv_sha256 === sha256(cvText)) return { bank: old, added: [], removed: [], changed: false };
  const { bank, added, removed } = syncBank(old, cvText);
  saveBank(dataDir, bank);
  return { bank, added, removed, changed: true };
}
