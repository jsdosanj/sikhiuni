// Audit S3 (2026-12-02): course "outcomes" and "terms" written by a teacher were
// stored as given and the course page injected each outcome as raw HTML. They are
// now stored as plain text, shipped as plain text, and rendered as text.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { stripTags, plainOutcomes, plainTerms } from "../functions/api/_plain-text.js";
import { outcomeParts } from "../web/src/lib/outcome-text";

const ATTACK = '<img src=x onerror="alert(1)">Learn the Mool Mantar';

describe("stripTags / plainOutcomes / plainTerms", () => {
  it("removes tags, including an unterminated one", () => {
    expect(stripTags(ATTACK)).toBe("Learn the Mool Mantar");
    expect(stripTags("Read <script>x</script>slowly")).toBe("Read xslowly");
    expect(stripTags("tail <img src=x onerror=alert(1)")).toBe("tail");
    expect(stripTags(null)).toBe("");
  });
  it("cleans outcomes and drops empty ones", () => {
    expect(plainOutcomes([ATTACK, "<b></b>", "Plain"])).toEqual(["Learn the Mool Mantar", "Plain"]);
  });
  it("keeps only the t and m text of each term", () => {
    expect(plainTerms([{ t: '<span class="gur">ਨਾਮ</span>', m: ATTACK, extra: "<x>" }, "junk", { t: "" }]))
      .toEqual([{ t: "ਨਾਮ", m: "Learn the Mool Mantar" }]);
  });
});

describe("write and export paths use the plain-text helpers", () => {
  it("studio/draft.js strips outcomes and terms on write", () => {
    const src = readFileSync("functions/api/studio/draft.js", "utf8");
    expect(src).toContain("plainOutcomes(b.outcomes)");
    expect(src).toContain("plainTerms(b.terms)");
  });
  it("admin/drafts-export.js strips them again on the way to the catalogue", () => {
    const src = readFileSync("functions/api/admin/drafts-export.js", "utf8");
    expect(src).toContain("plainOutcomes(meta.outcomes)");
    expect(src).toContain("plainTerms(meta.terms)");
  });
});

describe("course page renders outcomes as text", () => {
  it("splits out the catalogue's Gurmukhi spans and drops every other tag", () => {
    expect(outcomeParts(`Relate <span class='gur'>ਨਾਮ</span> and <span class="gur">ਸ਼ਬਦ</span>`)).toEqual([
      { gur: false, text: "Relate " }, { gur: true, text: "ਨਾਮ" }, { gur: false, text: " and " }, { gur: true, text: "ਸ਼ਬਦ" },
    ]);
    expect(outcomeParts(ATTACK)).toEqual([{ gur: false, text: "Learn the Mool Mantar" }]);
    expect(outcomeParts('<span class="gur" onmouseover="x()">ਨਾਮ</span>')).toEqual([{ gur: false, text: "ਨਾਮ" }]);
  });
  it("has no set:html on an outcome, and the course-data JSON escapes <", () => {
    const src = readFileSync("web/src/pages/course/[id].astro", "utf8");
    expect(src).not.toMatch(/set:html=\{o\}/);
    expect(src).toMatch(/id="course-data" set:html=\{ldJson\(/);
    // The flashcard text helper must not parse term text through innerHTML.
    expect(src).not.toMatch(/d\.innerHTML = s/);
  });
});
