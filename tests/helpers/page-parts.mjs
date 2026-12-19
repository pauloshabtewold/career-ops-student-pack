// Helpers for tests of the chunked page scripts (lib/shared/page-capture.mjs): the parts a script hands out, and a run
// of one script to its last part, as a session does it.
import { assembleParts } from '../../lib/shared/page-capture.mjs';

export const NONCE = '0123456789abcdef';
// One part as a page script returns it.
export const part = (c, k, of, d, r = NONCE) => JSON.stringify({ r, c, part: k, of, d });

const parse = (v) => {
  try {
    return JSON.parse(v);
  } catch {
    return null;
  }
};
export const isLast = (v) => {
  const e = parse(v);
  return Number.isInteger(e?.part) && e.part === e.of;
};
// s in three slices.
export const thirds = (s) => {
  const n = Math.ceil(s.length / 3);
  return [s.slice(0, n), s.slice(n, 2 * n), s.slice(2 * n)];
};
export const ticks = async (n = 20) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};

// Every value run(script) returns until the last part, waiting between runs. run gives one result of the script.
export async function runParts(run, script, { max = 400, wait = ticks } = {}) {
  const out = [];
  for (let i = 0; i < max; i++) {
    out.push(await run(script));
    if (isLast(out.at(-1))) return out;
    await wait();
  }
  throw new Error(`no last part after ${max} runs`);
}

// The result of a fill script in a test Chrome page: a plan with a picker hands it out in parts, any other at once.
export async function runFill(run, script) {
  const first = await run(script);
  if (typeof first !== 'string') return first;
  const values = [first, ...(isLast(first) ? [] : await runParts(run, script, { wait: () => new Promise((r) => setTimeout(r, 100)) }))];
  const { texts, problem, missing } = assembleParts(values);
  if (problem || missing) throw new Error(problem ?? missing);
  return JSON.parse(texts[0]);
}
