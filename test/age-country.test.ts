// Country-aware account age rule (owner decision, 3 December 2026): 16 everywhere,
// 18 for people who live in India, Kenya or the United Arab Emirates. The country
// comes from two signals (Cloudflare's country for the request and the person's
// own answer); the stricter rule wins. Run against the real handlers on the full
// schema (schema.sql in node:sqlite) where there is logic, as unit tests over the
// pure helpers, and as text checks where there is only wording.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import {
  COUNTRY_AGE_RULES, DEFAULT_AGE_RULE, MIN_AGE, ageRuleFor, isAgeRuleCode,
  resolveAgeRule, startAgeCheck,
} from "../functions/api/auth/_age.js";
import { onRequestPost as registerStart } from "../functions/api/auth/register-start.js";
import { onRequestPost as registerComplete, } from "../functions/api/auth/register-complete.js";
import { onRequestPost as ageConfirm, onRequestGet as ageConfirmGet } from "../functions/api/auth/age-confirm.js";

const schema = readFileSync("schema.sql", "utf8");

function makeEnv() {
  const sql = new DatabaseSync(":memory:");
  sql.exec(schema);
  const binding = {
    prepare(q: string) {
      return {
        bind(...a: any[]) {
          return {
            async first() { return (sql.prepare(q).get(...a) as any) || null; },
            async run() { const r = sql.prepare(q).run(...a); return { success: true, meta: { changes: Number(r.changes) } }; },
            async all() { return { results: sql.prepare(q).all(...a) }; },
          };
        },
        async first() { return (sql.prepare(q).get() as any) || null; },
        async run() { const r = sql.prepare(q).run(); return { success: true, meta: { changes: Number(r.changes) } }; },
        async all() { return { results: sql.prepare(q).all() }; },
      };
    },
  };
  return { sql, env: { DB: binding, ADMIN_EMAILS: "", SITE_URL: "https://sikhiuni.com" } as any };
}

const PW = "correct-horse-battery-staple";
const Y = new Date().getUTCFullYear();
// Born in January, so the birthday has already passed this (December) year: these ages are exact.
const bornAged = (age: number) => ({ birthMonth: 1, birthYear: Y - age });

const startReq = (body: any, ipCountry?: string) => new Request("https://sikhiuni.com/api/auth/register-start", {
  method: "POST",
  headers: { "content-type": "application/json", ...(ipCountry ? { "CF-IPCountry": ipCountry } : {}) },
  body: JSON.stringify(body),
});
const rsidOf = (res: Response) => (res.headers.get("set-cookie") || "").match(/sikhiuni_reg_rsid=([^;]+)/)?.[1] ?? "";
const completeReq = (rsid: string, body: any) => new Request("https://sikhiuni.com/api/auth/register-complete", {
  method: "POST", headers: { "content-type": "application/json", Cookie: `sikhiuni_reg_rsid=${rsid}` }, body: JSON.stringify(body),
});
const ageReq = (ticket: string, body: any, ipCountry?: string) => new Request("https://sikhiuni.com/api/auth/age-confirm", {
  method: "POST", headers: { "content-type": "application/json", Cookie: `sikhiuni_age_ticket=${ticket}`, ...(ipCountry ? { "CF-IPCountry": ipCountry } : {}) }, body: JSON.stringify(body),
});
const codeFor = (sql: DatabaseSync, email: string) => (sql.prepare("SELECT code FROM pending_registrations WHERE email = ?").get(email) as any).code;
const ticketOf = (cookie: string) => cookie.match(/sikhiuni_age_ticket=(\w+)/)![1];

beforeEach(() => { vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 }))); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("ageRuleFor: the stricter of the two signals wins", () => {
  it("country from IP only (declared is neutral): a strict IP sets the floor", () => {
    expect(ageRuleFor("IN", "US")).toEqual({ floor: 18, rule: "IN" });
  });
  it("declared country only (IP unknown): a strict answer sets the floor", () => {
    expect(ageRuleFor(null, "KE")).toEqual({ floor: 18, rule: "KE" });
    expect(ageRuleFor("XX", "AE")).toEqual({ floor: 18, rule: "AE" }); // XX is not a code, so no IP signal
  });
  it("the two disagree: the stricter wins in both directions", () => {
    expect(ageRuleFor("IN", "US")).toEqual({ floor: 18, rule: "IN" }); // strict IP, lax answer
    expect(ageRuleFor("US", "IN")).toEqual({ floor: 18, rule: "IN" }); // lax IP, strict answer
  });
  it("equally strict: the declared country names the rule", () => {
    expect(ageRuleFor("IN", "AE")).toEqual({ floor: 18, rule: "AE" });
  });
  it("nowhere strict is 16 and stored as default", () => {
    expect(ageRuleFor(null, "US")).toEqual({ floor: MIN_AGE, rule: DEFAULT_AGE_RULE });
    expect(ageRuleFor("GB", "FR")).toEqual({ floor: MIN_AGE, rule: DEFAULT_AGE_RULE });
  });
  it("Brazil and Vietnam stay at 16 and store default", () => {
    expect(ageRuleFor(null, "BR")).toEqual({ floor: 16, rule: DEFAULT_AGE_RULE });
    expect(ageRuleFor("VN", "VN")).toEqual({ floor: 16, rule: DEFAULT_AGE_RULE });
  });
});

describe("resolveAgeRule: the declared country is required and validated", () => {
  it("missing or invalid declared country is a neutral 400, not a refusal and no block cookie", async () => {
    for (const country of [undefined, "", "ZZ", "xx", 42]) {
      const r = resolveAgeRule(startReq({ ...bornAged(30), country }), { ...bornAged(30), country });
      expect("response" in r).toBe(true);
      if ("response" in r) {
        expect(r.response.status).toBe(400);
        const body = await r.response.clone().json();
        expect(body.code).toBe("country");
        expect(r.response.headers.get("set-cookie")).toBeNull();
      }
    }
  });
  it("a valid country resolves to a floor and rule", () => {
    expect(resolveAgeRule(startReq({ country: "IN" }, "IN"), { country: "IN" })).toEqual({ ok: true, floor: 18, rule: "IN" });
    expect(resolveAgeRule(startReq({ country: "FR" }), { country: "FR" })).toEqual({ ok: true, floor: 16, rule: "default" });
  });
});

describe("the config table has a reason naming the law for every row", () => {
  const src = readFileSync("functions/api/auth/_age.js", "utf8");
  const block = src.slice(src.indexOf("export const COUNTRY_AGE_RULES"), src.indexOf("\n};", src.indexOf("export const COUNTRY_AGE_RULES")));
  it.each(Object.keys(COUNTRY_AGE_RULES))("%s has a non-empty reason and a comment above its row", (code) => {
    expect(COUNTRY_AGE_RULES[code].reason.trim().length).toBeGreaterThan(0);
    const idx = block.indexOf(`${code}: {`);
    expect(idx).toBeGreaterThan(-1);
    const before = block.slice(0, idx).split("\n").map((l) => l.trim()).filter(Boolean);
    expect(before.at(-1)!.startsWith("//")).toBe(true);
  });
});

describe("register-start / register-complete apply the country rule", () => {
  it.each(["IN", "KE", "AE"] as const)("%s: 17 is refused, 18 is allowed and stored with the country rule", async (code) => {
    const { sql, env } = makeEnv();
    const email = `${code.toLowerCase()}@example.com`;
    // 17 (under the 18 floor for this country) is refused, nothing stored.
    const refused = await registerStart({ request: startReq({ ...bornAged(17), country: code, username: "u" + code.toLowerCase(), email }), env } as any);
    expect(refused.status).toBe(403);
    expect((await refused.clone().json()).code).toBe("age");
    expect((sql.prepare("SELECT COUNT(*) AS n FROM pending_registrations").get() as any).n).toBe(0);
    // 18 gets through; the pending row carries the floor and rule.
    const ok = await registerStart({ request: startReq({ ...bornAged(18), country: code, username: "v" + code.toLowerCase(), email }), env } as any);
    expect(ok.status).toBe(200);
    const row = sql.prepare("SELECT age_floor, age_rule_country FROM pending_registrations WHERE email = ?").get(email) as any;
    expect(row).toEqual({ age_floor: 18, age_rule_country: code });
    const done = await registerComplete({ request: completeReq(rsidOf(ok), { code: codeFor(sql, email), password: PW }), env } as any);
    expect(done.status).toBe(200);
    expect(sql.prepare("SELECT floor, age_rule_country FROM age_confirmations").get()).toEqual({ floor: 18, age_rule_country: code });
  });

  it("elsewhere 16 is allowed and 15 is refused, stored as default", async () => {
    const { sql, env } = makeEnv();
    const young = await registerStart({ request: startReq({ ...bornAged(15), country: "US", username: "young", email: "y@example.com" }), env } as any);
    expect(young.status).toBe(403);
    const ok = await registerStart({ request: startReq({ ...bornAged(16), country: "US", username: "okuser", email: "o@example.com" }), env } as any);
    expect(ok.status).toBe(200);
    const done = await registerComplete({ request: completeReq(rsidOf(ok), { code: codeFor(sql, "o@example.com"), password: PW }), env } as any);
    expect(done.status).toBe(200);
    expect(sql.prepare("SELECT floor, age_rule_country FROM age_confirmations").get()).toEqual({ floor: 16, age_rule_country: "default" });
  });

  it("Brazil and Vietnam: 16 is allowed and stored as default", async () => {
    for (const country of ["BR", "VN"]) {
      const { sql, env } = makeEnv();
      const ok = await registerStart({ request: startReq({ ...bornAged(16), country, username: "u", email: "u@example.com" }), env } as any);
      expect(ok.status).toBe(200);
      await registerComplete({ request: completeReq(rsidOf(ok), { code: codeFor(sql, "u@example.com"), password: PW }), env } as any);
      expect(sql.prepare("SELECT floor, age_rule_country FROM age_confirmations").get()).toEqual({ floor: 16, age_rule_country: "default" });
    }
  });

  it("the IP signal alone makes an IN visitor 18, even with a lax declared country", async () => {
    const { sql, env } = makeEnv();
    const refused = await registerStart({ request: startReq({ ...bornAged(17), country: "US", username: "ipin", email: "ipin@example.com" }, "IN"), env } as any);
    expect(refused.status).toBe(403);
    const ok = await registerStart({ request: startReq({ ...bornAged(18), country: "US", username: "ipin2", email: "ipin2@example.com" }, "IN"), env } as any);
    expect(ok.status).toBe(200);
    expect(sql.prepare("SELECT age_floor, age_rule_country FROM pending_registrations WHERE email = ?").get("ipin2@example.com")).toEqual({ age_floor: 18, age_rule_country: "IN" });
  });

  it("the refusal never names the age limit or the country, and stores nothing", async () => {
    const { sql, env } = makeEnv();
    const res = await registerStart({ request: startReq({ ...bornAged(17), country: "IN", username: "x", email: "x@example.com" }, "IN"), env } as any);
    expect(res.status).toBe(403);
    const raw = JSON.stringify(await res.json());
    expect(raw).not.toMatch(/\b18\b|\b16\b|\bIN\b|\bKE\b|\bAE\b|India|Kenya|United Arab Emirates/);
    expect((sql.prepare("SELECT COUNT(*) AS n FROM pending_registrations").get() as any).n).toBe(0);
    expect((sql.prepare("SELECT COUNT(*) AS n FROM age_confirmations").get() as any).n).toBe(0);
    expect((sql.prepare("SELECT COUNT(*) AS n FROM users").get() as any).n).toBe(0);
  });

  it("a missing declared country is a 400 with no block cookie, not a refusal", async () => {
    const { env } = makeEnv();
    const res = await registerStart({ request: startReq({ ...bornAged(30), username: "nocountry", email: "n@example.com" }), env } as any);
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("country");
    expect(res.headers.get("set-cookie") || "").not.toMatch(/su_age_block/);
  });

  it("an old in-flight pending row (no floor or rule) is accepted as 16/default", async () => {
    const { sql, env } = makeEnv();
    const now = Date.now();
    // A row written before country rules: age_floor and age_rule_country left NULL.
    sql.prepare("INSERT INTO pending_registrations (rsid, email, username, code, attempts, marketing, expires_at, created_at) VALUES (?,?,?,?,0,0,?,?)")
      .run("oldrsid", "legacy@example.com", "legacy", "123456", now + 600000, now);
    const done = await registerComplete({ request: completeReq("oldrsid", { code: "123456", password: PW }), env } as any);
    expect(done.status).toBe(200);
    expect(sql.prepare("SELECT floor, age_rule_country FROM age_confirmations").get()).toEqual({ floor: 16, age_rule_country: "default" });
  });
});

describe("sister-site first sign-in (held age step) applies the country rule", () => {
  it("an IN visitor is refused at 17 and allowed at 18, stored with rule IN", async () => {
    const { sql, env } = makeEnv();
    // login.js holds a first family sign-in with startAgeCheck(source 'family'); the
    // account is only made when age-confirm answers. Seed that held sign-in directly.
    const held = await startAgeCheck(env, { email: "reader@example.com", source: "family" });
    const ticket = ticketOf(held);
    const refused = await ageConfirm({ request: ageReq(ticket, { ...bornAged(17), country: "US" }, "IN"), env } as any);
    expect(refused.status).toBe(403);
    expect((await refused.json()).code).toBe("age");
    expect((sql.prepare("SELECT COUNT(*) AS n FROM users").get() as any).n).toBe(0);

    const held2 = await startAgeCheck(env, { email: "reader2@example.com", source: "family" });
    const ok = await ageConfirm({ request: ageReq(ticketOf(held2), { ...bornAged(18), country: "US" }, "IN"), env } as any);
    expect(ok.status).toBe(200);
    const user = sql.prepare("SELECT id FROM users WHERE email = 'reader2@example.com'").get() as any;
    expect(user).toBeTruthy();
    expect(sql.prepare("SELECT floor, age_rule_country FROM age_confirmations WHERE user_id = ?").get(user.id)).toEqual({ floor: 18, age_rule_country: "IN" });
  });

  it("the GET preselect returns only this request's own country", async () => {
    const withIp = await ageConfirmGet({ request: new Request("https://sikhiuni.com/api/auth/age-confirm", { headers: { "CF-IPCountry": "GB" } }) } as any);
    expect(await withIp.json()).toEqual({ country: "GB" });
    expect(withIp.headers.get("cache-control")).toBe("no-store");
    const unknown = await ageConfirmGet({ request: new Request("https://sikhiuni.com/api/auth/age-confirm", { headers: { "CF-IPCountry": "T1" } }) } as any);
    expect(await unknown.json()).toEqual({ country: null });
  });
});

describe("the notice states the rule in both languages", () => {
  const legal = readFileSync("site/legal.html", "utf8");
  it("English names 16, and 18 for India, Kenya and the UAE", () => {
    expect(legal).toContain("You must be 16 or over to have an account, or 18 or over if you live in India, Kenya or the United Arab Emirates. Anyone can read the public pages without one.");
  });
  it("Panjabi (AI-drafted) names the same rule", () => {
    expect(legal).toContain("ਖਾਤਾ ਰੱਖਣ ਲਈ ਤੁਹਾਡੀ ਉਮਰ 16 ਸਾਲ ਜਾਂ ਵੱਧ ਹੋਣੀ ਚਾਹੀਦੀ ਹੈ, ਜਾਂ ਜੇ ਤੁਸੀਂ ਭਾਰਤ, ਕੀਨੀਆ ਜਾਂ ਸੰਯੁਕਤ ਅਰਬ ਅਮੀਰਾਤ ਵਿੱਚ ਰਹਿੰਦੇ ਹੋ ਤਾਂ 18 ਸਾਲ ਜਾਂ ਵੱਧ।");
  });
  it("adds the per-country age line to the India, Kenya and UAE rows", () => {
    expect(legal).toContain("If you live in India, you must be 18 or over to have an account.");
    expect(legal).toContain("If you live in Kenya, you must be 18 or over to have an account.");
    expect(legal).toContain("If you live in the United Arab Emirates, you must be 18 or over to have an account.");
  });
});

describe("a stored rule code is default or a known country", () => {
  it("accepts default and the table's codes, rejects anything else", () => {
    expect(isAgeRuleCode("default")).toBe(true);
    expect(isAgeRuleCode("IN")).toBe(true);
    expect(isAgeRuleCode("US")).toBe(false);
    expect(isAgeRuleCode("")).toBe(false);
  });
});
