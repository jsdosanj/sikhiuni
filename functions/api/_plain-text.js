// Plain-text course fields (audit S3, 2026-12-02).
//
// A course's "outcomes" and "key terms" come from a teacher's draft and end up on
// public course pages. They are prose, not markup, so they are stored and shipped
// with every tag removed. An unterminated tag ("<img src=x onerror=...") is removed
// to the end of the string rather than left for a browser to finish parsing.
export function stripTags(s) {
  return String(s == null ? "" : s).replace(/<[^>]*(>|$)/g, "").trim();
}

/** Up to 20 outcomes of up to 300 characters, plain text, empty ones dropped. */
export function plainOutcomes(list) {
  return (Array.isArray(list) ? list : []).slice(0, 20)
    .map((s) => stripTags(s).slice(0, 300))
    .filter(Boolean);
}

/** Up to 40 key terms as { t, m } plain text; anything else in an entry is dropped. */
export function plainTerms(list) {
  return (Array.isArray(list) ? list : []).slice(0, 40)
    .filter((x) => x && typeof x === "object")
    .map((x) => ({ t: stripTags(x.t).slice(0, 200), m: stripTags(x.m).slice(0, 2000) }))
    .filter((x) => x.t);
}
