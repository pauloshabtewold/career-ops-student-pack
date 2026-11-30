// Stub written by the M-001 test writer: signatures only, bodies return empty values until the implementation lands.
export const DEFAULT_CAP = Object.freeze({ callsPerDay: 180, tokensPerDay: 2400000, pingAt: 0.8 });
export const JOB_RESERVE_CALLS = 3;
export function effectiveCap(configured) {
  return undefined;
}
export function capStatus(rows, { date, cap = DEFAULT_CAP, tokensOf }) {
  return undefined;
}
export const remainingCalls = (status, cap = status.cap ?? DEFAULT_CAP) => undefined;
export function capLine(status, kind, detail = '') {
  return '';
}
export const clampDetail = ({ key, value, limit }) => '';
export class UsageCapError extends Error {}
