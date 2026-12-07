// Shared module. Source of truth: career-ops-student-pack lib/shared/combobox.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// Combobox dropdowns (Greenhouse react-select and other role=combobox inputs): which option a saved value picks. Option
// texts are data: nothing here evaluates or follows text taken from a page. Pure: no fetch and no browser here.

// Port of web/src/lib/apply/option-match.mjs pickComboboxOption (parity test: local/v2/tests/lib/combobox-web-parity.test.mjs).
// An exact label (trimmed, case-insensitive) wins; otherwise only a whole-word match counts, and only when exactly one
// option has it: a substring match let "US" click "Australia" and "Male" click "Female". -1 leaves the field for the user.
const squash = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

export function pickComboboxOption(optionTexts, value) {
  const want = squash(value);
  if (!want || !Array.isArray(optionTexts) || !optionTexts.length) return -1;
  const texts = optionTexts.map(squash);
  const exact = texts.indexOf(want);
  if (exact >= 0) return exact;
  const esc = want.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const word = new RegExp(`(^|[^\\p{L}\\p{N}])${esc}($|[^\\p{L}\\p{N}])`, 'u');
  const hits = texts.flatMap((t, i) => (word.test(t) ? [i] : []));
  return hits.length === 1 ? hits[0] : -1;
}
