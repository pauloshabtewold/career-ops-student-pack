// Shared module. Source of truth: career-ops-student-pack lib/shared/form-url.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// The URL of the application form for a posting URL. Lever and Ashby keep the form on a route under the posting (public
// URL conventions), so the posting page itself holds no form and a form read taken there never matches the plan. Both
// repos write plan.tab.url from this and the apply gate accepts it, so one table serves the two.

export const FORM_ROUTES = Object.freeze([
  Object.freeze({ host: /^jobs(\.eu)?\.lever\.co$/i, suffix: 'apply' }),
  Object.freeze({ host: /^jobs\.ashbyhq\.com$/i, suffix: 'application' }),
]);

// A Lever posting /<company>/<id> gets /apply, an Ashby posting /<company>/<id> gets /application (query kept); a URL
// already on the form route, a Greenhouse or any other posting, and a value that is not a URL come back unchanged. The
// posting URL itself stays the key for saved forms and job text.
export function formUrlOf(url) {
  let u;
  try {
    u = new URL(String(url ?? ''));
  } catch {
    return url;
  }
  const route = FORM_ROUTES.find((r) => r.host.test(u.hostname));
  const parts = u.pathname.split('/').filter(Boolean);
  if (!route || parts.length !== 2) return url;
  u.pathname = `/${parts.join('/')}/${route.suffix}`;
  return u.toString();
}
