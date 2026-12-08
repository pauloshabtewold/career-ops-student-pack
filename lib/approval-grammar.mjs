// The student's batch approval in their own words. One grammar for every batch kind keeps the reply short:
// "approve all", "all except 3, 7", "submit all", "submit 1,3", "send all", "send 1,4".
// A reply that does not parse throws an ApprovalError naming the unparsed words, so no caller can mistake it for an
// approval (fails closed, as in career-ops-personal local/v2/lib/approval-grammar.mjs).
const VERB = '(?:approve|submit|send)';
const LIST = '(\\d+(?:\\s*(?:,|and)\\s*\\d+)*)';
const FORMS = [
  { re: new RegExp(`^${VERB}\\s+all$`), kind: 'all' },
  { re: new RegExp(`^(?:${VERB}\\s+)?all\\s+(?:except|but)\\s+${LIST}$`), kind: 'except' },
  { re: new RegExp(`^${VERB}\\s+${LIST}$`), kind: 'only' },
];
// Words the grammar knows; anything else in a reply that does not parse is named back.
const KNOWN = new Set(['approve', 'submit', 'send', 'all', 'except', 'but', 'and']);

export class ApprovalError extends Error {
  constructor(message, unparsed) {
    super(message);
    this.name = 'ApprovalError';
    this.unparsed = unparsed;
  }
}

const numbers = (list) => list.split(/\s*(?:,|and)\s*/).map(Number);

function unparsedPart(text) {
  const words = text.split(/[\s,]+/).filter(Boolean);
  const first = words.findIndex((w) => !KNOWN.has(w) && !/^\d+$/.test(w));
  return first === -1 ? text : words.slice(first).join(' ');
}

// Returns { items: [n...] } ascending; throws ApprovalError naming the unparsed part or the item out of range.
export function parse(reply, itemCount) {
  const raw = String(reply ?? '').trim();
  const text = raw.toLowerCase().replace(/[.!]+$/, '').replace(/\s+/g, ' ');
  const all = Array.from({ length: itemCount }, (_, i) => i + 1);
  for (const { re, kind } of FORMS) {
    const m = re.exec(text);
    if (!m) continue;
    if (kind === 'all') return { items: all };
    const listed = numbers(m[1]);
    const bad = listed.filter((n) => !Number.isInteger(n) || n < 1 || n > itemCount);
    if (bad.length) throw new ApprovalError(`item ${bad.join(', ')} is not in this batch of ${itemCount}`, bad.join(', '));
    const set = new Set(listed);
    return { items: kind === 'except' ? all.filter((n) => !set.has(n)) : [...set].sort((a, b) => a - b) };
  }
  const part = unparsedPart(text);
  throw new ApprovalError(`could not read "${part}" in "${raw}"; reply like "approve all", "all except 3, 7" or "submit 1,3"`, part);
}
