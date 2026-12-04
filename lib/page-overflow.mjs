// Reads a page overflow out of a render's output. Upstream generate-pdf.mjs with --strict-pages fails a render that runs
// past its page budget with "CV is N pages; the allowed maximum is M page(s)."; the pack's page fit drops a bullet only
// for that failure, so every other render or check problem keeps the repair and hold path.

const OVERFLOW = /\bis (\d+) pages?; the allowed maximum is (\d+) pages?\b/i;

/**
 * pageOverflow(text | lines[]) -> { pages, max } when the text reports a render over its page budget, else null.
 */
export function pageOverflow(text) {
  const m = OVERFLOW.exec(Array.isArray(text) ? text.join('\n') : String(text ?? ''));
  if (!m) return null;
  const pages = Number(m[1]);
  const max = Number(m[2]);
  return pages > max ? { pages, max } : null;
}
