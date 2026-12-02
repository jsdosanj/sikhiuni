// Honeypot layer: decoy paths, hidden form fields, canary credentials, temporary
// blocks, the robots.txt trap, the 14-day purge and the write debounce. The
// handlers are exercised against a small in-memory D1-shaped mock that
// understands exactly the few statements the honeypot code issues.
import { describe, it, expect, afterEach, vi } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import {
  decoyMatch, decoyResponse, recordTrap, honeypotBlocked, scanCanaries,
  honeypotCanaryCount24h, containsCanary, CANARY_VALUES, CANARY_API_KEY, CANARY_DB_PASSWORD,
} from "../functions/api/_honeypot.js";
import { expiredRowPurges } from "../functions/api/_purge.js";

const DAY = 24 * 60 * 60 * 1000;

function makeDB() {
  const events: any[] = [];
  const blocks = new Map<string, any>();
  const db = {
    events, blocks,
    prepare(sql: string) {
      let a: any[] = [];
      const st: any = {
        bind(...args: any[]) { a = args; return st; },
        async run() {
          if (/^\s*CREATE/i.test(sql)) return { success: true };
          if (/INSERT INTO honeypot_events/.test(sql)) {
            const [id, ip_hash, path, ua, country, severity, kind, created_at] = a;
            events.push({ id, ip_hash, path, ua, country, severity, kind, created_at });
            return { success: true, meta: { changes: 1 } };
          }
          if (/INSERT INTO honeypot_blocks/.test(sql)) {
            const [ip_hash, until, reason, created_at] = a;
            const prev = blocks.get(ip_hash);
            const newUntil = prev ? Math.max(prev.until, until) : until;
            const newReason = !prev || until >= prev.until ? reason : prev.reason;
            blocks.set(ip_hash, { until: newUntil, reason: newReason, created_at: prev ? prev.created_at : created_at });
            return { success: true, meta: { changes: 1 } };
          }
          return { success: true, meta: { changes: 0 } };
        },
        async first() {
          if (/COUNT\(\*\) AS n FROM honeypot_events WHERE ip_hash/.test(sql)) {
            const [ip_hash, since] = a;
            return { n: events.filter((e) => e.ip_hash === ip_hash && e.created_at >= since).length };
          }
          if (/COUNT\(\*\) AS n FROM honeypot_events WHERE severity = 'high'/.test(sql)) {
            const [since] = a;
            return { n: events.filter((e) => e.severity === "high" && e.created_at >= since).length };
          }
          if (/SELECT until FROM honeypot_blocks WHERE ip_hash/.test(sql)) {
            const b = blocks.get(a[0]);
            return b ? { until: b.until } : null;
          }
          return null;
        },
        async all() {
          if (/FROM honeypot_events ORDER BY created_at DESC/.test(sql)) {
            const limit = a[0];
            return { results: [...events].sort((x, y) => y.created_at - x.created_at).slice(0, limit) };
          }
          if (/FROM honeypot_blocks WHERE until >/.test(sql)) {
            const now = a[0];
            return { results: [...blocks.entries()].filter(([, b]) => b.until > now).map(([ip_hash, b]) => ({ ip_hash, until: b.until, reason: b.reason, created_at: b.created_at })) };
          }
          return { results: [] };
        },
      };
      return st;
    },
  };
  return db;
}

const env = (db: any) => ({ DB: db, HONEYPOT_TEST_SALT: "unit-test-salt" });
const req = (path: string, init: any = {}) => new Request("https://sikhiuni.com" + path, init);
const ipReq = (ip: string, path = "/api/auth/login", method = "POST") =>
  req(path, { method, headers: { "CF-Connecting-IP": ip, "user-agent": "scanner/1.0" } });

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("decoy paths", () => {
  it("common scanner paths are decoys; a plain 404 with no-store and noindex", () => {
    for (const p of ["/wp-login.php", "/xmlrpc.php", "/admin.php", "/.git/config", "/phpmyadmin/index.php", "/pma/", "/actuator/health", "/server-status", "/vendor/phpunit/phpunit.php", "/cgi-bin/x", "/.aws/credentials", "/backup.sql"]) {
      const d = decoyResponse(p);
      expect(d, p).not.toBeNull();
      expect(d!.response.status, p).toBe(404);
      expect(d!.response.headers.get("cache-control")).toBe("no-store");
      expect(d!.response.headers.get("x-robots-tag")).toBe("noindex");
    }
  });
  it("never redirects", () => {
    for (const p of ["/wp-login.php", "/.env", "/wp-config.php"]) {
      const s = decoyResponse(p)!.response.status;
      expect(s < 300 || s >= 400).toBe(true);
    }
  });
  it("/.env and /wp-config.php answer a fake file of canary values", async () => {
    const envFile = await decoyResponse("/.env")!.response.text();
    expect(envFile).toContain(CANARY_DB_PASSWORD);
    expect(envFile).toContain(CANARY_API_KEY);
    const wp = await decoyResponse("/wp-config.php")!.response.text();
    expect(wp).toContain("<?php");
    expect(wp).toContain(CANARY_DB_PASSWORD);
    expect(decoyResponse("/.env")!.response.status).toBe(200);
  });
  it("records a medium event when a decoy is hit", async () => {
    const db = makeDB();
    await recordTrap(env(db), ipReq("203.0.113.5"), { severity: "medium", kind: "decoy", path: "/wp-login.php" });
    expect(db.events).toHaveLength(1);
    expect(db.events[0].severity).toBe("medium");
    expect(db.events[0].path).toBe("/wp-login.php");
    expect(db.events[0].ua).toBe("scanner/1.0");
    expect(db.events[0].ip_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(db.events[0].ip_hash).not.toContain("203.0.113.5"); // never the raw IP
  });
});

describe("robots.txt trap", () => {
  it("/archive-admin-export/ is a robots-kind trap returning 404", () => {
    expect(decoyMatch("/archive-admin-export/")!.kind).toBe("robots");
    expect(decoyMatch("/archive-admin-export")!.kind).toBe("robots");
    expect(decoyResponse("/archive-admin-export/")!.response.status).toBe(404);
  });
  it("is disallowed in robots.txt wherever crawling is allowed", () => {
    const robots = readFileSync("web/public/robots.txt", "utf8");
    expect(robots).toContain("Disallow: /archive-admin-export/");
    // Every group that allows general crawling (Allow: /) now also excludes the trap.
    const allowGroups = (robots.match(/Allow: \//g) || []).length;
    const trapLines = (robots.match(/Disallow: \/archive-admin-export\//g) || []).length;
    expect(allowGroups).toBeGreaterThan(0);
    expect(trapLines).toBe(allowGroups);
    // The training and scraper groups already disallow everything.
    for (const bot of ["GPTBot", "HTTrack"]) {
      expect(/Disallow: \//.test(robots.slice(robots.indexOf("User-agent: " + bot)))).toBe(true);
    }
  });
});

describe("real paths are never treated as decoys", () => {
  const worker = readFileSync("worker.js", "utf8");
  const apiRoutes = [...worker.matchAll(/"(\/api\/[^"]+)"\s*:\s*\{/g)].map((m) => m[1]);
  const pageRoutes = readdirSync("web/src/pages").map((name) => {
    const full = "web/src/pages/" + name;
    if (statSync(full).isDirectory()) return "/" + name;
    const base = name.replace(/\.astro$|\.ts$/, "");
    return base === "index" ? "/" : "/" + base;
  });
  const publicFiles = readdirSync("web/public").map((n) => "/" + n);
  const siteFiles = readdirSync("site").map((n) => "/" + n);
  const workerPaths = ["/media/x", "/assets/data/courses.json", "/teacher/x", "/sitemaps/teachers.xml", "/robots.txt", "/.well-known/security.txt", "/_lab/x", "/_astro/x", "/favicon.ico", "/technology", "/technology/lesson"];
  const all = [...new Set([...apiRoutes, ...pageRoutes, ...publicFiles, ...siteFiles, workerPaths].flat())];

  it("found the real routes to check (sanity)", () => {
    expect(apiRoutes).toContain("/api/auth/login");
    expect(apiRoutes).toContain("/api/contact");
    expect(pageRoutes).toContain("/login");
    expect(pageRoutes).toContain("/");
    expect(all.length).toBeGreaterThan(80);
  });
  it.each(all)("%s is not a decoy", (p) => {
    expect(decoyMatch(p)).toBeNull();
  });
});

describe("temporary block after two hits (24 h), on state-changing routes only", () => {
  it("two medium hits block POST but never GET; verified bots are never blocked", async () => {
    const db = makeDB();
    const t0 = 1_700_000_000_000;
    vi.useFakeTimers(); vi.setSystemTime(t0);
    await recordTrap(env(db), ipReq("198.51.100.10"), { severity: "medium", kind: "decoy", path: "/wp-login.php" });
    expect([...db.blocks.keys()]).toHaveLength(0); // one hit never blocks

    vi.setSystemTime(t0 + 61_000); // past the one-per-minute debounce
    await recordTrap(env(db), ipReq("198.51.100.10"), { severity: "medium", kind: "decoy", path: "/xmlrpc.php" });
    expect(db.events).toHaveLength(2);
    const block = [...db.blocks.values()][0];
    expect(block.reason).toBe("threshold");
    expect(block.until).toBe(t0 + 61_000 + DAY);

    expect(await honeypotBlocked(env(db), ipReq("198.51.100.10", "/api/auth/login", "POST"))).toBe(true);
    expect(await honeypotBlocked(env(db), ipReq("198.51.100.10", "/catalog", "GET"))).toBe(false);
    // A verified search bot on the SAME IP hash is never refused.
    const botReq = req("/api/auth/login", { method: "POST", headers: { "CF-Connecting-IP": "198.51.100.10" } });
    (botReq as any).cf = { botManagement: { verifiedBot: true } };
    expect(await honeypotBlocked(env(db), botReq)).toBe(false);
  });
});

describe("write debounce (at most one event per IP hash per minute)", () => {
  it("a second hit within the minute writes no new event row but blocks, once, for 24 hours", async () => {
    const db = makeDB();
    const t0 = 1_700_000_500_000;
    vi.useFakeTimers(); vi.setSystemTime(t0);
    for (let i = 0; i < 20; i++) {
      await recordTrap(env(db), ipReq("198.51.100.20"), { severity: "medium", kind: "decoy", path: "/pma/" });
    }
    expect(db.events).toHaveLength(1);
    expect([...db.blocks.keys()]).toHaveLength(1);
    const [block] = [...db.blocks.values()] as Array<{ until: number }>;
    expect(block.until).toBe(t0 + 24 * 60 * 60 * 1000);
  });

  it("a single hit never blocks", async () => {
    const db = makeDB();
    const t0 = 1_700_000_700_000;
    vi.useFakeTimers(); vi.setSystemTime(t0);
    await recordTrap(env(db), ipReq("198.51.100.21"), { severity: "medium", kind: "decoy", path: "/pma/" });
    expect(db.events).toHaveLength(1);
    expect([...db.blocks.keys()]).toHaveLength(0);
  });
});

describe("verified bots are never recorded or blocked", () => {
  it("recordTrap is a no-op for a verified bot", async () => {
    const db = makeDB();
    const t0 = 1_700_001_000_000;
    vi.useFakeTimers(); vi.setSystemTime(t0);
    const botReq = req("/wp-login.php", { headers: { "CF-Connecting-IP": "66.249.66.1", "user-agent": "Googlebot" } });
    (botReq as any).cf = { botManagement: { verifiedBot: true } };
    await recordTrap(env(db), botReq, { severity: "medium", kind: "decoy", path: "/wp-login.php" });
    vi.setSystemTime(t0 + 61_000);
    await recordTrap(env(db), botReq, { severity: "medium", kind: "decoy", path: "/xmlrpc.php" });
    expect(db.events).toHaveLength(0);
    expect([...db.blocks.keys()]).toHaveLength(0);
  });
});

describe("canary use blocks for 7 days", () => {
  it("a high event blocks immediately, bypassing the debounce for the block", async () => {
    const db = makeDB();
    const t0 = 1_700_002_000_000;
    vi.useFakeTimers(); vi.setSystemTime(t0);
    await recordTrap(env(db), ipReq("192.0.2.9"), { severity: "high", kind: "canary", path: "/api/auth/login" });
    const block = [...db.blocks.values()][0];
    expect(block.reason).toBe("canary");
    expect(block.until).toBe(t0 + 7 * DAY);
    expect(await honeypotBlocked(env(db), ipReq("192.0.2.9", "/api/auth/login", "POST"))).toBe(true);
  });
  it("scanCanaries catches a canary in the Authorization header and in the body", async () => {
    expect(containsCanary("nothing here")).toBe(false);
    expect(containsCanary("key=" + CANARY_API_KEY)).toBe(true);

    const db1 = makeDB();
    const promises1: Promise<any>[] = [];
    const headerReq = req("/api/auth/login", { method: "POST", headers: { "CF-Connecting-IP": "192.0.2.21", authorization: "Bearer " + CANARY_API_KEY } });
    scanCanaries(env(db1), headerReq, new URL(headerReq.url), (p: any) => promises1.push(p));
    await Promise.all(promises1);
    expect([...db1.blocks.values()][0].reason).toBe("canary");
    expect(db1.events[0].severity).toBe("high");

    const db2 = makeDB();
    const promises2: Promise<any>[] = [];
    const body = "email=a@b.com&token=" + CANARY_DB_PASSWORD;
    const bodyReq = req("/api/auth/login", { method: "POST", headers: { "CF-Connecting-IP": "192.0.2.22", "content-length": String(body.length), "content-type": "application/x-www-form-urlencoded" }, body });
    scanCanaries(env(db2), bodyReq, new URL(bodyReq.url), (p: any) => promises2.push(p));
    await Promise.all(promises2);
    expect([...db2.blocks.values()][0].reason).toBe("canary");
  });
});

describe("hidden form fields silently drop the submission and record a low event", () => {
  it("contact: a filled hp_trap_x field looks like success, stores and sends nothing", async () => {
    const { onRequestPost } = await import("../functions/api/contact.js");
    const db = makeDB();
    const feedbackInserts: any[] = [];
    const DB = {
      prepare(sql: string) {
        if (/honeypot/.test(sql)) return db.prepare(sql);
        return { bind: (...a: any[]) => ({ run: async () => { if (/INSERT INTO feedback/.test(sql)) feedbackInserts.push(a); return { success: true }; } }), run: async () => ({ success: true }) };
      },
    };
    const send = vi.fn();
    vi.stubGlobal("fetch", send);
    const promises: Promise<any>[] = [];
    const request = req("/api/contact", { method: "POST", headers: { "CF-Connecting-IP": "192.0.2.40" }, body: JSON.stringify({ name: "x", email: "x@y.z", message: "hello there", hp_trap_x: "http://spam.example" }) });
    const res = await onRequestPost({ request, env: { DB, CONTACT_RESEND_API_KEY: "k", HONEYPOT_TEST_SALT: "s" }, waitUntil: (p: any) => promises.push(p) } as any);
    await Promise.all(promises);
    expect(res.status).toBe(200);
    expect(feedbackInserts).toHaveLength(0);
    expect(send).not.toHaveBeenCalled();
    expect(db.events[0].severity).toBe("low");
    expect(db.events[0].kind).toBe("hidden_field");
  });
  it("register-start: a filled hp_trap_x field answers like success and creates nothing", async () => {
    const { onRequestPost } = await import("../functions/api/auth/register-start.js");
    const db = makeDB();
    const writes: string[] = [];
    const DB = {
      prepare(sql: string) {
        if (/honeypot/.test(sql)) return db.prepare(sql);
        return { bind: (...a: any[]) => ({ run: async () => { writes.push(sql); return { success: true }; }, first: async () => null }), run: async () => ({ success: true }) };
      },
    };
    const promises: Promise<any>[] = [];
    const request = req("/api/auth/register-start", { method: "POST", headers: { "CF-Connecting-IP": "192.0.2.41" }, body: JSON.stringify({ username: "spammer", email: "s@p.am", hp_trap_x: "filled" }) });
    const res = await onRequestPost({ request, env: { DB, HONEYPOT_TEST_SALT: "s" }, waitUntil: (p: any) => promises.push(p) } as any);
    await Promise.all(promises);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true });
    expect(writes.some((s) => /INSERT INTO pending_registrations/.test(s))).toBe(false);
    expect(db.events[0].kind).toBe("hidden_field");
  });
});

describe("the sign-up and contact forms carry a hidden honeypot field", () => {
  // The field name must not be one browser autofill recognises (such as "website"),
  // or a real person's browser could fill it and their submission would be dropped.
  it("login.astro sign-up has a visually-hidden hp_trap_x input sent in the payload", () => {
    const src = readFileSync("web/src/pages/login.astro", "utf8");
    expect(src).toMatch(/id="reg-hp-trap-x" name="hp_trap_x"[^>]*tabindex="-1"[^>]*autocomplete="off"/);
    expect(src).toContain("left:-10000px");
    expect(src).toContain("hp_trap_x: (document.getElementById('reg-hp-trap-x')");
    expect(src).not.toMatch(/name="website"|reg-website/);
  });
  it("contact.astro keeps its hidden hp_trap_x input", () => {
    const src = readFileSync("web/src/pages/contact.astro", "utf8");
    expect(src).toMatch(/id="c-hp-trap-x" name="hp_trap_x"[^>]*tabindex="-1"[^>]*autocomplete="off"/);
    expect(src).toContain("hp_trap_x: $('c-hp-trap-x').value");
    expect(src).not.toMatch(/name="website"|c-website/);
  });
  it("the server checks only the non-semantic name: a value in `website` is a normal field", async () => {
    const contact = readFileSync("functions/api/contact.js", "utf8");
    const register = readFileSync("functions/api/auth/register-start.js", "utf8");
    expect(contact).toContain('export const HONEYPOT_FIELD = "hp_trap_x";');
    expect(contact).not.toMatch(/b\.website/);
    expect(register).toContain("body?.hp_trap_x");
    expect(register).not.toMatch(/body\?\.website/);
  });
});

describe("purge after 14 days", () => {
  it("_purge.js purges honeypot_events after 14 days and expired honeypot_blocks", () => {
    const now = 2_000_000_000_000;
    const jobs = expiredRowPurges(now);
    const ev = jobs.find((j) => j[0] === "honeypot_events");
    const bl = jobs.find((j) => j[0] === "honeypot_blocks");
    expect(ev).toBeTruthy();
    expect(ev![2]).toBe(now - 14 * DAY);
    expect(ev![1]).toMatch(/DELETE FROM honeypot_events WHERE rowid IN/);
    expect(bl).toBeTruthy();
    expect(bl![2]).toBe(now); // until < now -> expired
  });
});

describe("daily canary summary count", () => {
  it("counts only high-severity events in the last 24 hours", async () => {
    const db = makeDB();
    const now = 1_700_003_000_000;
    db.events.push({ severity: "high", created_at: now - 1000 });
    db.events.push({ severity: "high", created_at: now - 2 * DAY }); // too old
    db.events.push({ severity: "medium", created_at: now - 1000 }); // not high
    expect(await honeypotCanaryCount24h(env(db), now)).toBe(1);
  });
});

describe("canary values are fake and never a real secret", () => {
  it("every canary value uses the hp_ marker", () => {
    for (const v of CANARY_VALUES) expect(v.startsWith("hp_")).toBe(true);
  });
  it("no canary value appears in any real config file or secret name", () => {
    for (const file of ["wrangler.toml", ".dev.vars.example", "schema.sql", "migrations/0035_honeypot.sql"]) {
      const text = readFileSync(file, "utf8");
      for (const v of CANARY_VALUES) expect(text.includes(v), `${v} in ${file}`).toBe(false);
    }
  });
});
