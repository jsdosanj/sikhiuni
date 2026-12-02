// GRC review 2026-12-02 VD-3: an RFC 9116 security contact at
// /.well-known/security.txt, served from the Astro public folder.
// The Worker runs first for every path (wrangler.toml run_worker_first), so
// this also checks the Worker hands the file to the asset layer untouched:
// no crawler 403, no login redirect, no canonical-host loop.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import worker from "../worker.js";

const FILE = join(__dirname, "..", "web", "public", ".well-known", "security.txt");

function fields(text: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const at = line.indexOf(":");
    expect(at, `not a field line: ${line}`).toBeGreaterThan(0);
    const name = line.slice(0, at).trim().toLowerCase();
    out.set(name, [...(out.get(name) ?? []), line.slice(at + 1).trim()]);
  }
  return out;
}

describe("security.txt file", () => {
  const f = fields(readFileSync(FILE, "utf8"));

  it("names the contact, policy, language and this host as canonical", () => {
    expect(f.get("contact")).toEqual(["mailto:akaal@sikhi.io"]);
    expect(f.get("policy")).toEqual(["https://www.sikhi.io/security"]);
    expect(f.get("preferred-languages")).toEqual(["en"]);
    expect(f.get("canonical")).toEqual(["https://sikhiuni.com/.well-known/security.txt"]);
  });

  it("has one ISO 8601 Expires, no more than a year ahead and not about to lapse", () => {
    const expires = f.get("expires");
    expect(expires).toHaveLength(1);
    expect(expires![0]).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/);
    const ms = Date.parse(expires![0]) - Date.now();
    const day = 24 * 60 * 60 * 1000;
    expect(ms, "security.txt Expires is within 30 days or past. Renew it.").toBeGreaterThan(30 * day);
    expect(ms).toBeLessThanOrEqual(366 * day);
  });
});

describe("Worker routing for /.well-known/security.txt", () => {
  const seen: string[] = [];
  const assets = {
    fetch: async (req: Request) => {
      seen.push(new URL(req.url).pathname);
      return new Response("Contact: mailto:akaal@sikhi.io\n", { headers: { "content-type": "text/plain; charset=utf-8" } });
    },
  };

  it("serves the static file on the canonical host, even to a bare HTTP client", async () => {
    seen.length = 0;
    const res = await worker.fetch(
      new Request("https://sikhiuni.com/.well-known/security.txt", { headers: { "user-agent": "curl/8.5.0" } }),
      { ASSETS: assets },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    expect(await res.text()).toContain("akaal@sikhi.io");
    expect(seen).toEqual(["/.well-known/security.txt"]);
  });

  it("sends legacy hosts to the canonical file in one hop", async () => {
    const res = await worker.fetch(new Request("https://sikh-university.com/.well-known/security.txt"), { ASSETS: assets });
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe("https://sikhiuni.com/.well-known/security.txt");
  });
});
