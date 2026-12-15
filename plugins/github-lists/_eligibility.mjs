// Keeps a list row only when it fits the student's cycle and the preset's title rules.
// Cycle terms and years come from data/student-cycle.json, written by scripts/cycle.mjs.
const TERM_RE = /\b(summer|fall|winter|spring)\s+(20\d\d)\b/gi;
const YEAR_RE = /\b(20\d\d)\b/g;
// The shared seniority rule (shared/job-filters.mjs ABOVE_ENTRY), copied because the plugin runs as a self-contained copy
// and cannot import the pack's lib; a test holds the two equal. Staff, manager and lead are read in context, so Staff
// Accountant, Product Manager Intern, Associate Product Manager and Lead Generation Intern stay eligible.
const ROLE = String.raw`(?:software |data |ml |machine learning |research |security |platform |backend |frontend |full[- ]?stack )?(?:engineer|scientist|developer|architect|designer|analyst)`;
const SENIOR_RULES = [
  /\b(senior|sr\.?|principal|distinguished|director|head of|vice president|vp)\b/i,
  new RegExp(`\\bstaff ${ROLE}`, 'i'),
  /\bnurse manager\b|^(?!.*\b(associate|assistant|junior|jr\.?|intern(ship)?|trainee|apm|co-?op|new[ -]?grad(uate)?|university grad(uate)?|grad(uate)? (scheme|programme|rotation)|rotational)\b).*\bmanager\b/i,
  new RegExp(`\\b(tech lead|team lead|technical lead(?:er)?|lead ${ROLE})\\b`, 'i'),
  /\b(engineer|developer|analyst|scientist|level)\s*(iii|iv|v|3|4|5)\b/i,
];
const PHD_RE = /\bph\.?\s?d\b/i;
const NON_PHD_RE = /\b(bachelor|bachelors|b\.?s\.?|master|masters|m\.?s\.?|undergrad|undergraduate)\b/i;

const LIST_KINDS = new Set(['internship', 'newgrad', 'coop']);

const matchAny = (patterns, text) => (patterns ?? []).some((p) => new RegExp(p, 'i').test(text));

function termsIn(text) {
  return [...text.matchAll(TERM_RE)].map((m) => `${m[1].toLowerCase()} ${m[2]}`);
}

export function isEligible(row, { cycle, titleRules = {}, earlyCareer } = {}) {
  const fail = (reason) => ({ ok: false, reason });
  const title = row.title ?? '';
  if (SENIOR_RULES.some((re) => re.test(title))) return fail('senior title');
  if (PHD_RE.test(title) && !NON_PHD_RE.test(title)) return fail('PhD-only role');
  // A row of an internship, co-op or new-grad list is early career by the list it is on, whatever its title says (a
  // new-grad list's plain "Software Engineer" row); the title pattern gates only rows of other kinds.
  if (earlyCareer && !LIST_KINDS.has(row.kind) && !new RegExp(earlyCareer, 'i').test(title)) return fail('not an early-career title');
  if (titleRules.include?.length && !matchAny(titleRules.include, title)) return fail('no include rule matched');
  if (matchAny(titleRules.exclude, title)) return fail('matched an exclude rule');

  if (row.kind === 'internship') {
    const wanted = new Set((cycle?.terms ?? []).map((t) => `${String(t.name).toLowerCase()} ${t.year}`));
    const stated = termsIn(`${title} ${row.date ?? ''}`);
    if (stated.length && !stated.some((t) => wanted.has(t))) return fail('term outside the cycle');
  } else if (row.kind === 'newgrad') {
    // A student with no new-grad track has no year that could match, so every new-grad row is outside the cycle.
    if (cycle?.phase === 'student' && !(cycle.newgrad_years ?? []).length) return fail('no new-grad year in the cycle');
    const years = [...title.matchAll(YEAR_RE)].map((m) => Number(m[1]));
    if (years.length && !years.some((y) => (cycle?.newgrad_years ?? []).includes(y))) return fail('graduation year outside the cycle');
  }
  return { ok: true, reason: '' };
}
