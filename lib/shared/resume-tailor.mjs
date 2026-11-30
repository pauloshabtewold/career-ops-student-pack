// Stub written by the M-003 test writer: signatures only, bodies return empty values until the implementation lands.
export const POSTING_CHARS = 6000;
export const LENGTH_SLACK = 0.1;
export function tailorPrompt({ bullets, posting, settings = {}, emphasis = '' }) {
  return '';
}
export function parseTailorReply(text, known = null) {
  return undefined;
}
export function checkRewrites(picks, bankById, { vocabulary = [] } = {}) {
  return undefined;
}
export function repairPrompt({ failures, hardProblems = [], posting, settings = {} }) {
  return '';
}
export function mergeRepair(passed, repairPicks, bankById, { vocabulary = [], ids = [] } = {}) {
  return undefined;
}
export function restoreBullets(rewrites, ids) {
  return undefined;
}
export const lengthenedIds = (rewrites, bankById) => [];
export function namedIds(rewrites, problems) {
  return [];
}
export function orderAndDrop(cvText, rankedIds, { maxDrops = 2 } = {}) {
  return '';
}
export function applyRewrites(cvText, rewritesById) {
  return '';
}
