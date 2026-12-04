// Text checks for the 2 December 2026 compliance fixes that have no handler to call:
// the published legal wording, the CSP and the limiter table.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { rateLimitClient } from "../functions/api/_rate-limit.js";

const legal = readFileSync("site/legal.html", "utf8");
const worker = readFileSync("worker.js", "utf8");

describe("legal page (site/legal.html, the source /legal is built from)", () => {
  it("states the minimum age as 16, and 18 for India, Kenya and the UAE, the same sentence sikhi.io uses", () => {
    expect(legal).toContain("You must be 16 or over to have an account, or 18 or over if you live in India, Kenya or the United Arab Emirates. Anyone can read the public pages without one.");
    expect(legal).not.toMatch(/\b14\b/);
  });
  it("names Selfless Services Ltd as operator and controller since 6 September 2026, the same date as sikhi.io (owner decision, 4 December 2026)", () => {
    expect(legal).toContain("Selfless Services Ltd has been the operator and data controller of sikhiuni.com since 6 September 2026.");
    expect(legal).not.toMatch(/(?:Since|From) 4 December 2026, Selfless/);
    expect(legal).not.toContain("4 ਦਸੰਬਰ 2026 ਤੋਂ");
    expect(legal).toContain("company number 17062047");
    expect(legal).not.toMatch(/Jasvant|Dosanjh operates|operates the service personally|Washington, United States/);
    expect(legal).not.toMatch(new RegExp(["Dosanjh", "Labs"].join(" ")));
  });
  it("claims no designated copyright agent, shows no placeholder addresses, and keeps a contact route", () => {
    expect(legal).not.toMatch(/designated copyright agent/i);
    expect(legal).not.toMatch(/Everythings 13|EIN|San Bernardino|Brentford|OWNER TODO/);
    expect(legal).not.toContain("<!--");
    expect(legal).toContain('href="mailto:akaal@sikhi.io?subject=Copyright%20notice%20-%20Sikhi%20University"');
  });
});

describe("worker.js", () => {
  it("the page CSP no longer allows posting forms to formsubmit.co", () => {
    expect(worker).not.toContain("formsubmit.co");
  });
  it.each(["/api/cohorts", "/api/auth/mfa/disable", "/api/auth/age-confirm"])("rate limits %s", (route) => {
    const table = worker.slice(worker.indexOf("const RATE_LIMITS"), worker.indexOf("const RL_ENFORCE"));
    expect(table).toContain(`"${route}": { limit:`);
  });
});

describe("announcements", () => {
  it("never print the author's email as their public name", () => {
    expect(readFileSync("functions/api/announcements.js", "utf8")).not.toMatch(/user\.name \|\| user\.email/);
  });
});

describe("rateLimitClient (audit S1): IPv6 is limited per /64", () => {
  it.each([
    ["2001:db8:1:2:aaaa::1", "2001:db8:1:2::/64"],
    ["2001:0db8:0001:0002:ffff:ffff:ffff:ffff", "2001:db8:1:2::/64"],
    ["2001:DB8:1:2::", "2001:db8:1:2::/64"],
    ["2001:db8::1", "2001:db8:0:0::/64"],
    ["::1", "0:0:0:0::/64"],
    ["203.0.113.7", "203.0.113.7"],
    ["::ffff:203.0.113.7", "::ffff:203.0.113.7"],
    ["unknown", "unknown"],
    ["not:an:address:zz::1", "not:an:address:zz::1"],
  ])("%s -> %s", (ip, key) => expect(rateLimitClient(ip)).toBe(key));
  it("worker.js keys its limiter with it", () => {
    expect(worker).toContain("rateLimitClient(request.headers.get(\"CF-Connecting-IP\")");
  });
});

describe("operator naming (owner decision, 2 December 2026)", () => {
  it("no tracked file uses the old company name", async () => {
    const name = ["Dosanjh", "Labs"].join(" "); // split so this file never matches itself
    const { execFileSync } = await import("node:child_process");
    let out = "";
    try { out = execFileSync("git", ["grep", "-n", name], { encoding: "utf8" }); } catch { out = ""; }
    expect(out).toBe("");
  });
});
