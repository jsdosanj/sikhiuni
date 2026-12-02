// Fixes from the 2 December 2026 local browser preview of the compliance branch.
// Text checks on the page sources: each one failed in a real browser before the fix.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const login = readFileSync("web/src/pages/login.astro", "utf8");
const legal = readFileSync("web/src/pages/legal.astro", "utf8");

describe("sign-up page", () => {
  it("asks the month and year of birth before the username and email", () => {
    const step1 = login.slice(login.indexOf('<div id="reg-step-1"'), login.indexOf('<div id="reg-step-2"'));
    const dob = step1.indexOf('id="reg-birth-month"');
    expect(dob).toBeGreaterThan(-1);
    expect(dob).toBeLessThan(step1.indexOf('id="reg-username"'));
    expect(dob).toBeLessThan(step1.indexOf('id="reg-email"'));
  });

  it("prints messages in ink on the light message box (white on white hid the under-16 refusal)", () => {
    const boxes = login.match(/<div class="rounded-\[2px\] border-l-4 border-saffron bg-surface[^"]*"/g) || [];
    expect(boxes.length).toBeGreaterThanOrEqual(2);
    for (const box of boxes) expect(box).toContain("text-ink");
  });

  it("shows the Terms and Privacy links in a colour readable on the navy card", () => {
    const line = login.match(/<p id="signup-legal"[\s\S]*?<\/p>/)![0];
    const links = line.match(/<a [^>]*>/g) || [];
    expect(links.length).toBe(2);
    for (const a of links) expect(a).toContain("text-white");
  });

  it("shows the Powered by sikhi.io link in a colour readable on the navy card", () => {
    expect(login).toMatch(/Powered by <a href="https:\/\/sikhi\.io" class="text-white /);
  });
});

describe("enrolment consent dialog", () => {
  const consent = readFileSync("web/src/lib/course-consent.ts", "utf8");
  it("draws Continue muted while it is disabled, so it does not look pressable", () => {
    const ok = consent.match(/<button [^>]*id="su-consent-ok"[^>]*>/)![0];
    expect(ok).toContain(" disabled>");
    expect(ok).toMatch(/disabled:bg-paper/);
    expect(ok).toMatch(/disabled:text-muted/);
  });
});

describe("legal page tables", () => {
  it("keeps cookie and storage names on one line", () => {
    expect(legal).toMatch(/\.legal td:first-child code \{[^}]*white-space: nowrap/);
  });
});
