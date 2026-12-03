// Requirement phrases in a posting's saved job text, by plain code, and what to learn or build for each from a static
// map per field. scripts/skill-list.mjs reads both for the skill list.

// Field keywords checked as whole phrases; noun-phrase n-grams after "experience with" / "proficiency in" add the rest.
export const KEYWORDS = ['sql', 'python', 'excel', 'tableau', 'power bi', 'java', 'javascript', 'react', 'aws', 'docker', 'git', 'statistics', 'machine learning', 'financial modeling', 'accounting', 'gaap', 'bls certification', 'acls', 'policy analysis', 'grant writing', 'stata', 'gis', 'salesforce', 'agile', 'jira', 'linux', 'c++', 'data visualization'];
const LEAD = /\b(?:experience (?:with|in)|proficiency (?:with|in)|knowledge of|familiarity with)\s+([a-z0-9+#][a-z0-9+# ./-]{2,40}?)(?=[,.;)]| and | or |\n|$)/gi;

export const SUGGESTIONS = Object.freeze({
  sql: 'work through a SQL course and build one query-heavy project on a public dataset',
  python: 'finish one small Python project end to end and put it on GitHub',
  tableau: 'publish one dashboard on Tableau Public from a public dataset',
  'power bi': 'build one Power BI report from a public dataset',
  excel: 'practice pivot tables and lookups on a real dataset',
  'machine learning': 'train and write up one model on a public dataset',
  'financial modeling': 'build a three-statement model for one public company',
  aws: 'deploy one small app with the AWS free tier',
  docker: 'containerize one of your projects',
  'policy analysis': 'write a two-page policy memo on a current issue',
  'grant writing': 'draft a mock grant proposal for a local nonprofit',
  'bls certification': 'book a BLS course through your school or the AHA',
  acls: 'ask your program about an ACLS course before graduation',
});

// Keywords that are also common words or letters, found only in a skill context: R as "R programming", "R language" or in
// a list ("Python, R," / "SQL/R"), never in "R&D"; Epic as the health-records system, never the adjective.
const CONTEXT = Object.freeze({
  r: /\bR (?:programming|language)\b|\bR,(?=\s)|[,/]\s*R\b(?![&\w])/,
  epic: /\bEpic (?:Systems|EHR|EMR)\b/i,
});

const has = (text, phrase) => new RegExp(`(^|[^a-z0-9+#])${phrase.replace(/[.+#]/g, '\\$&')}([^a-z0-9+#]|$)`, 'i').test(text);

// Requirement phrases of one posting: the known skill keywords it names and the phrases after a requirement lead.
export function requirementPhrases(jobText) {
  const lower = String(jobText ?? '').toLowerCase();
  const out = new Set(KEYWORDS.filter((k) => has(lower, k)));
  for (const [k, re] of Object.entries(CONTEXT)) if (re.test(String(jobText ?? ''))) out.add(k);
  for (const m of lower.matchAll(LEAD)) out.add(m[1].trim());
  return [...out];
}
