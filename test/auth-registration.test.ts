// The 2026-09-06 username + emailed-code registration
// (functions/api/auth/register-{start,complete}.js).
//
// Registration is a LIFECYCLE — start writes a pending row, complete reads it
// back, a wrong code increments a counter in it, a ninth attempt destroys it —
// so test/helpers.ts's scripted-row mock (which can't remember what was
// written) is the wrong tool. This file uses a small stateful in-memory D1
// mock in the same prepare -> bind -> first/run/all shape the handlers expect.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { isResendUrl } from "./helpers";
import { onRequestPost as registerStart } from "../functions/api/auth/register-start.js";
import { onRequestPost as registerComplete } from "../functions/api/auth/register-complete.js";
import { onRequestPost as signupPost } from "../functions/api/auth/signup.js";

type Row = Record<string, any>;

/** Stateful enough for these handlers' exact queries; anything unrecognised
 *  throws loudly rather than silently returning null, so a query that drifts
 *  fails the test instead of quietly passing. */
function statefulEnv(seed: { users?: Row[] } = {}) {
  const tables: Record<string, Row[]> = {
    users: seed.users ? [...seed.users] : [],
    pending_registrations: [],
    sessions: [],
    age_confirmations: [],
    events: [],
  };

  const DB = {
    prepare(sql: string) {
      const stmt: any = {
        _args: [] as any[],
        bind(...args: any[]) { stmt._args = args; return stmt; },
        async first() {
          const a = stmt._args;
          if (sql.includes("FROM users WHERE email")) return tables.users.find((u) => u.email === a[0]) ?? null;
          if (sql.includes("FROM users WHERE username")) return tables.users.find((u) => u.username === a[0]) ?? null;
          // The attempt counter is ONE conditional statement (audit S1).
          if (sql.startsWith("UPDATE pending_registrations SET attempts = attempts + 1 WHERE rsid = ? AND expires_at > ? AND attempts < ?") && sql.includes("RETURNING")) {
            const p = tables.pending_registrations.find((r) => r.rsid === a[0] && r.expires_at > a[1] && r.attempts < a[2]);
            if (!p) return null;
            p.attempts += 1;
            return { ...p };
          }
          if (sql.includes("FROM pending_registrations WHERE rsid")) {
            return tables.pending_registrations.find((p) => p.rsid === a[0] && p.expires_at > a[1]) ?? null;
          }
          if (sql.includes("FROM user_mfa")) return null;
          throw new Error("statefulEnv: unhandled first() SQL: " + sql);
        },
        async run() {
          const a = stmt._args;
          if (sql.startsWith("INSERT INTO users")) {
            const cols = sql.slice(sql.indexOf("(") + 1, sql.indexOf(")")).split(",").map((c) => c.trim());
            const row: Row = {};
            cols.forEach((c, i) => { row[c] = a[i]; });
            // Emulate the UNIQUE indexes the real schema carries; without
            // these the username-race path is untestable.
            if (row.username != null && tables.users.some((u) => u.username === row.username)) {
              throw new Error("D1_ERROR: UNIQUE constraint failed: users.username");
            }
            if (tables.users.some((u) => u.email === row.email)) {
              throw new Error("D1_ERROR: UNIQUE constraint failed: users.email");
            }
            tables.users.push(row);
            return { success: true };
          }
          if (sql.startsWith("INSERT INTO pending_registrations")) {
            tables.pending_registrations.push({
              rsid: a[0], email: a[1], username: a[2], code: a[3],
              attempts: 0, marketing: a[4], expires_at: a[5], created_at: a[6],
              age_floor: a[7], age_rule_country: a[8],
            });
            return { success: true };
          }
          if (sql.startsWith("DELETE FROM pending_registrations WHERE email")) {
            tables.pending_registrations = tables.pending_registrations.filter((p) => p.email !== a[0]);
            return { success: true };
          }
          if (sql.startsWith("DELETE FROM pending_registrations WHERE rsid")) {
            tables.pending_registrations = tables.pending_registrations.filter((p) => p.rsid !== a[0]);
            return { success: true };
          }
          if (sql.startsWith("INSERT INTO sessions")) {
            tables.sessions.push({ id: a[0], user_id: a[1], expires_at: a[2], mfa_ok: a[3] ?? 1 });
            return { success: true };
          }
          if (sql.startsWith("CREATE TABLE IF NOT EXISTS age_confirmations") || sql.startsWith("CREATE TABLE IF NOT EXISTS pending_age_checks") || sql.startsWith("ALTER TABLE age_confirmations ADD COLUMN")) return { success: true };
          if (sql.startsWith("INSERT OR REPLACE INTO age_confirmations")) {
            tables.age_confirmations = tables.age_confirmations.filter((r) => r.user_id !== a[0]);
            tables.age_confirmations.push({ user_id: a[0], floor: a[1], confirmed_at: a[2], age_rule_country: a[3] });
            return { success: true };
          }
          if (sql.startsWith("DELETE FROM age_confirmations WHERE user_id")) {
            tables.age_confirmations = tables.age_confirmations.filter((r) => r.user_id !== a[0]);
            return { success: true };
          }
          // logEvent creates/inserts into events, best-effort by design.
          if (sql.includes("events")) return { success: true };
          throw new Error("statefulEnv: unhandled run() SQL: " + sql);
        },
        async all() { return { results: [] }; },
      };
      return stmt;
    },
  };

  return { env: { DB, ADMIN_EMAILS: "", SITE_URL: "https://sikhiuni.com" } as any, tables };
}

// An adult birth date and a neutral country by default; the age-screen tests
// below override them. country is required at the age step (3 December 2026);
// US has no stricter rule, so the default floor stays 16.
const startReq = (body: any, headers: Record<string, string> = {}) =>
  new Request("https://sikhiuni.com/api/auth/register-start", {
    method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ birthYear: 1990, birthMonth: 6, country: "US", ...body }),
  });
const completeReq = (body: unknown, rsid?: string) =>
  new Request("https://sikhiuni.com/api/auth/register-complete", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(rsid ? { Cookie: `sikhiuni_reg_rsid=${rsid}` } : {}),
    },
    body: JSON.stringify(body),
  });

const rsidFrom = (res: Response) =>
  (res.headers.get("Set-Cookie") || "").match(/sikhiuni_reg_rsid=([^;]+)/)?.[1] ?? "";

const PW = "correct-horse-battery";

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { vi.unstubAllGlobals(); });

const codeSends = () =>
  fetchMock.mock.calls.filter(([url, init]: any[]) =>
    isResendUrl(url) && /confirmation code/i.test(String(init?.body ?? "")));

describe("register-start: neutral age screen", () => {
  it("computes age from month and year, counting the birth month as not yet passed", async () => {
    const { ageInYears } = await import("../functions/api/auth/register-start.js");
    const now = new Date("2026-11-21T12:00:00Z");
    expect(ageInYears(2013, 10, now)).toBe(13);
    expect(ageInYears(2013, 11, now)).toBe(12); // born this month: not counted as 13 yet
    expect(ageInYears(2013, 12, now)).toBe(12);
    expect(ageInYears(2030, 1, now)).toBeNull();
    expect(ageInYears(1990, 13, now)).toBeNull();
  });

  it("requires a birth date, refuses under-16s without storing anything, and blocks an immediate retry", async () => {
    const { env, tables } = statefulEnv();
    const y = new Date().getUTCFullYear();
    const none = await registerStart({ request: startReq({ username: "kid", email: "k@example.com", birthYear: null, birthMonth: null }), env } as any);
    expect(none.status).toBe(400);
    const young = await registerStart({ request: startReq({ username: "kid", email: "k@example.com", birthYear: y - 10, birthMonth: 1 }), env } as any);
    expect(young.status).toBe(403);
    expect((await young.json()).code).toBe("age");
    expect(young.headers.get("set-cookie")).toMatch(/su_age_block=1; Path=\/api\/auth; HttpOnly/);
    expect(codeSends()).toHaveLength(0); // no code emailed
    expect(tables.pending_registrations).toHaveLength(0); // nothing stored
    const retry = await registerStart({ request: startReq({ username: "kid", email: "k@example.com" }, { cookie: "su_age_block=1" }), env } as any);
    expect(retry.status).toBe(403);
  });

  it("the minimum age is 16: a 15-year-old is refused, a 16-year-old gets through", async () => {
    const { MIN_AGE } = await import("../functions/api/auth/register-start.js");
    expect(MIN_AGE).toBe(16);
    const y = new Date().getUTCFullYear();
    const fifteen = await registerStart({ request: startReq({ username: "teen15", email: "t15@example.com", birthYear: y - 16, birthMonth: 12 }), env: statefulEnv().env } as any);
    expect(fifteen.status).toBe(403); // turns 16 later this year (December counts as not yet passed)
    const fourteen = await registerStart({ request: startReq({ username: "teen14", email: "t14@example.com", birthYear: y - 15, birthMonth: 1 }), env: statefulEnv().env } as any);
    expect(fourteen.status).toBe(403); // the old 14 floor no longer lets anyone through
    const sixteen = await registerStart({ request: startReq({ username: "teen16", email: "t16@example.com", birthYear: y - 17, birthMonth: 12 }), env: statefulEnv().env } as any);
    expect(sixteen.status).toBe(200);
  });

  it("the refusal does not say what the minimum age is", async () => {
    const y = new Date().getUTCFullYear();
    const res = await registerStart({ request: startReq({ username: "kid", email: "k@example.com", birthYear: y - 12, birthMonth: 1 }), env: statefulEnv().env } as any);
    const { error } = await res.json();
    expect(error).not.toMatch(/\d/);
  });
});

describe("POST /api/auth/register-start", () => {
  it("writes a pending row and sets an httpOnly rsid cookie — and creates NO user", async () => {
    const { env, tables } = statefulEnv();
    const res = await registerStart({ request: startReq({ username: "Harjit", email: "H@Example.com" }), env } as any);

    expect(res.status).toBe(200);
    expect(tables.users).toHaveLength(0);
    expect(tables.pending_registrations).toHaveLength(1);
    expect(tables.pending_registrations[0].email).toBe("h@example.com"); // normalized
    expect(tables.pending_registrations[0].username).toBe("harjit");
    expect(tables.pending_registrations[0].code).toMatch(/^\d{6}$/);

    const cookie = res.headers.get("Set-Cookie")!;
    expect(cookie).toContain("sikhiuni_reg_rsid=");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Max-Age=900");
  });

  it("never returns the code in the response body", async () => {
    const { env, tables } = statefulEnv();
    const res = await registerStart({ request: startReq({ username: "harjit", email: "h@example.com" }), env } as any);
    const body = await res.text();
    expect(body).not.toContain(tables.pending_registrations[0].code);
  });

  it("emails exactly one code when a key is configured", async () => {
    const { env } = statefulEnv();
    env.RESEND_API_KEY = "re_test";
    await registerStart({ request: startReq({ username: "harjit", email: "h@example.com" }), env } as any);
    expect(codeSends()).toHaveLength(1);
  });

  it("no key -> no send, no crash, still ok (an outage degrades to 'resend')", async () => {
    const { env } = statefulEnv();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const res = await registerStart({ request: startReq({ username: "harjit", email: "h@example.com" }), env } as any);
    expect(res.status).toBe(200);
    expect(codeSends()).toHaveLength(0);
    log.mockRestore();
  });

  // 2026-11 regression ("it says it sent a code but I never receive it"): a Resend refusal used to be
  // logged as "sent" and the learner was told to check an inbox that would never get the code.
  it("awaits the send: when Resend refuses it, the learner gets a 502 and no pending row is left", async () => {
    const { env, tables } = statefulEnv();
    env.RESEND_API_KEY = "re_test";
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ message: "The sikhiuni.com domain is not verified" }), { status: 403 })));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await registerStart({ request: startReq({ username: "harjit", email: "h@example.com" }), env } as any);
    expect(res.status).toBe(502);
    expect((await res.json()).code).toBe("email_send_failed");
    expect(tables.pending_registrations).toHaveLength(0);
    expect(res.headers.get("Set-Cookie")).toBeNull();
    expect(err.mock.calls.some((c) => String(c[0]).includes("REFUSED") && c[1] === 403)).toBe(true);
    err.mockRestore();
  });

  it("a network failure on the send is also reported (502), never a false 'sent'", async () => {
    const { env } = statefulEnv();
    env.RESEND_API_KEY = "re_test";
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("network down"); }));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await registerStart({ request: startReq({ username: "harjit", email: "h@example.com" }), env } as any);
    expect(res.status).toBe(502);
    err.mockRestore();
  });

  it("a taken email gets the same answer as a new one; the address is told by email and nothing can be completed", async () => {
    const { env, tables } = statefulEnv({ users: [{ id: "u1", email: "taken@b.com", username: "taken" }] });
    env.RESEND_API_KEY = "re_test";
    const fresh = await registerStart({ request: startReq({ username: "fresh1", email: "fresh@b.com" }), env } as any);
    const taken = await registerStart({ request: startReq({ username: "fresh2", email: "taken@b.com" }), env } as any);
    expect(taken.status).toBe(fresh.status);
    expect(Object.keys(await taken.json()).sort()).toEqual(Object.keys(await fresh.json()).sort());
    expect(rsidFrom(taken)).toMatch(/\w{20,}/);
    // The real answer goes to the address: an "already have an account" notice, never a code.
    const toTaken = fetchMock.mock.calls.filter(([url, init]: any[]) => isResendUrl(url) && String(init?.body).includes("taken@b.com"));
    expect(toTaken).toHaveLength(1);
    expect(String(toTaken[0][1].body)).toMatch(/already have a Sikhi University account/);
    expect(String(toTaken[0][1].body)).not.toMatch(/confirmation code/i);
    // The waiting row exists (so the code step behaves as for a wrong code) but can never match.
    const { UNUSABLE_CODE } = await import("../functions/api/auth/register-start.js");
    expect(tables.pending_registrations.find((p) => p.email === "taken@b.com")?.code).toBe(UNUSABLE_CODE);
    for (const guess of ["000000", UNUSABLE_CODE]) {
      const res = await registerComplete({ request: completeReq({ code: guess, password: PW }, rsidFrom(taken)), env } as any);
      expect(res.status).toBe(400);
      expect((await res.json()).code).toBe("invalid_or_expired");
    }
    expect(tables.users).toHaveLength(1);
  });

  it("409s a taken username whatever the email, and writes nothing", async () => {
    const { env, tables } = statefulEnv({ users: [{ id: "u1", email: "taken@b.com", username: "taken" }] });
    for (const email of ["fresh@b.com", "taken@b.com"]) {
      const res = await registerStart({ request: startReq({ username: "taken", email }), env } as any);
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ code: "username_taken" });
    }
    expect(tables.pending_registrations).toHaveLength(0);
  });

  it("400s a bad username or email", async () => {
    const { env } = statefulEnv();
    const cases: Array<[unknown, string]> = [
      [{ username: "chutiya", email: "a@b.com" }, "profanity"],
      [{ username: "has space", email: "a@b.com" }, "invalid"],
      [{ username: "waytoolongusernamehere", email: "a@b.com" }, "too_long"],
      [{ username: "", email: "a@b.com" }, "too_short"],
      [{ username: "ok", email: "notanemail" }, "invalid_email"],
    ];
    for (const [body, code] of cases) {
      const res = await registerStart({ request: startReq(body), env } as any);
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code });
    }
  });

  it("a second start for the same email replaces the first code", async () => {
    const { env, tables } = statefulEnv();
    const first = await registerStart({ request: startReq({ username: "harjit", email: "h@example.com" }), env } as any);
    const firstCode = tables.pending_registrations[0].code;
    const firstRsid = rsidFrom(first);

    await registerStart({ request: startReq({ username: "harjit", email: "h@example.com" }), env } as any);
    expect(tables.pending_registrations).toHaveLength(1);

    const stale = await registerComplete({ request: completeReq({ code: firstCode, password: PW }, firstRsid), env } as any);
    expect(stale.status).toBe(400);
    expect(tables.users).toHaveLength(0);
  });
});

describe("POST /api/auth/register-complete", () => {
  async function startedFlow(marketing?: boolean) {
    const { env, tables } = statefulEnv();
    const res = await registerStart({ request: startReq({ username: "harjit", email: "h@example.com", marketing }), env } as any);
    return { env, tables, rsid: rsidFrom(res), code: tables.pending_registrations[0].code };
  }

  it("happy path: creates the user with the username, a password hash, and a session", async () => {
    const { env, tables, rsid, code } = await startedFlow(true);
    const res = await registerComplete({ request: completeReq({ code, password: PW }, rsid), env } as any);

    expect(res.status).toBe(200);
    expect(tables.users).toHaveLength(1);
    expect(tables.users[0].username).toBe("harjit");
    expect(tables.users[0].email).toBe("h@example.com");
    expect(tables.users[0].marketing_optin).toBe(1);
    expect(String(tables.users[0].password_hash).length).toBeGreaterThan(20);
    expect(tables.sessions).toHaveLength(1);
    expect(tables.sessions[0].mfa_ok).toBe(1); // a brand-new account has no MFA
    expect(tables.pending_registrations).toHaveLength(0); // ticket consumed
    // The age record: who, which minimum age, which country rule, when. Never
    // the date of birth or the declared country. US set no stricter rule, so
    // the floor is 16 and the rule is "default".
    expect(tables.age_confirmations).toEqual([{ user_id: tables.users[0].id, floor: 16, confirmed_at: expect.any(Number), age_rule_country: "default" }]);

    const cookies = res.headers.getSetCookie?.() ?? [res.headers.get("Set-Cookie")!];
    expect(cookies.some((c: string) => /^su_session=/.test(c) && c.includes("HttpOnly"))).toBe(true);
    expect(cookies.some((c: string) => /^sikhiuni_reg_rsid=;/.test(c) && c.includes("Max-Age=0"))).toBe(true);
  });

  it("marketing consent: only an explicit true counts", async () => {
    for (const [value, expected] of [[true, 1], [false, 0], [undefined, 0], ["true", 0], [1, 0]] as const) {
      const { env, tables } = statefulEnv();
      const res = await registerStart({ request: startReq({ username: "harjit", email: "h@example.com", marketing: value }), env } as any);
      await registerComplete({
        request: completeReq({ code: tables.pending_registrations[0].code, password: PW }, rsidFrom(res)), env,
      } as any);
      expect(tables.users[0].marketing_optin).toBe(expected);
    }
  });

  it("no rsid cookie -> 400, and the lib is never reached", async () => {
    const { env, tables, code } = await startedFlow();
    const res = await registerComplete({ request: completeReq({ code, password: PW }), env } as any);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "no_pending_registration" });
    expect(tables.users).toHaveLength(0);
  });

  it("the rsid comes from the cookie only — a body-supplied one is ignored", async () => {
    const { env, tables, rsid, code } = await startedFlow();
    const res = await registerComplete({
      request: completeReq({ code, password: PW, rsid: "ATTACKER" }, rsid), env,
    } as any);
    expect(res.status).toBe(200);
    expect(tables.users).toHaveLength(1);
  });

  it("a wrong code increments attempts; the 9th destroys the pending record", async () => {
    const { env, tables, rsid, code } = await startedFlow();
    const wrong = code === "000000" ? "111111" : "000000";

    for (let i = 1; i <= 8; i++) {
      const res = await registerComplete({ request: completeReq({ code: wrong, password: PW }, rsid), env } as any);
      expect(res.status).toBe(400);
      expect(tables.pending_registrations[0].attempts).toBe(i);
    }
    const capped = await registerComplete({ request: completeReq({ code: wrong, password: PW }, rsid), env } as any);
    expect(capped.status).toBe(429);
    expect(tables.pending_registrations).toHaveLength(0);

    // Even the RIGHT code is useless now.
    const after = await registerComplete({ request: completeReq({ code, password: PW }, rsid), env } as any);
    expect(after.status).toBe(400);
    expect(tables.users).toHaveLength(0);
  });

  it("parallel guesses cannot outrun the cap: only 8 are ever compared", async () => {
    const { env, tables, rsid, code } = await startedFlow();
    const wrong = code === "000000" ? "111111" : "000000";
    const guesses = [...Array(29).fill(wrong), code];
    const results = await Promise.all(guesses.map((g) =>
      registerComplete({ request: completeReq({ code: g, password: PW }, rsid), env } as any)));
    expect(results.filter((r) => r.status === 200)).toHaveLength(0);
    expect(tables.users).toHaveLength(0);
  });

  it("a weak password is refused WITHOUT burning an attempt", async () => {
    const { env, tables, rsid, code } = await startedFlow();
    const res = await registerComplete({ request: completeReq({ code, password: "short" }, rsid), env } as any);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "weak_password" });
    expect(tables.pending_registrations[0].attempts).toBe(0);
  });

  it("an expired pending record is rejected", async () => {
    const { env, tables, rsid, code } = await startedFlow();
    tables.pending_registrations[0].expires_at = Date.now() - 1000;
    const res = await registerComplete({ request: completeReq({ code, password: PW }, rsid), env } as any);
    expect(res.status).toBe(400);
    expect(tables.users).toHaveLength(0);
  });

  it("username race: the loser gets a retryable 409 and keeps its pending record", async () => {
    const { env, tables } = statefulEnv();
    const a = await registerStart({ request: startReq({ username: "sameone", email: "a@b.com" }), env } as any);
    const aRow = tables.pending_registrations.find((p) => p.email === "a@b.com")!;
    const b = await registerStart({ request: startReq({ username: "sameone", email: "b@b.com" }), env } as any);
    const bRow = tables.pending_registrations.find((p) => p.email === "b@b.com")!;

    const first = await registerComplete({ request: completeReq({ code: aRow.code, password: PW }, rsidFrom(a)), env } as any);
    expect(first.status).toBe(200);

    const second = await registerComplete({ request: completeReq({ code: bRow.code, password: PW }, rsidFrom(b)), env } as any);
    expect(second.status).toBe(409);
    expect(await second.json()).toMatchObject({ code: "username_taken" });
    // Still there, so they can pick another name without a fresh email.
    expect(tables.pending_registrations.some((p) => p.email === "b@b.com")).toBe(true);
    expect(tables.users).toHaveLength(1);
  });

  it("sends NO email — the code email at start already carried the welcome", async () => {
    const { env, tables, rsid, code } = await startedFlow();
    env.RESEND_API_KEY = "re_test";
    fetchMock.mockClear();
    await registerComplete({ request: completeReq({ code, password: PW }, rsid), env } as any);
    expect(fetchMock.mock.calls.filter(([u]: any[]) => isResendUrl(u))).toHaveLength(0);
    expect(tables.users).toHaveLength(1);
  });
});

describe("POST /api/auth/signup — retired", () => {
  it("returns 410 naming its replacement, and can never create an account", async () => {
    const res = await signupPost({} as any);
    expect(res.status).toBe(410);
    expect(await res.json()).toEqual({ error: "gone", use: "/api/auth/register-start" });
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });
});
