// Cross-domain SSO consumer tests -- see
// .cc/plan-sso-receiver-punjabiuni-sikhiuni.md, Task 4, in the sikhi.io repo.
//
// Two layers: (1) fixture-driven assertions against verifySsoToken itself
// (functions/_sso.js), proving this repo's copy of the verifier agrees with
// the canonical vectors generated in sikhi.io -- the same crypto function is
// duplicated in three separate repos with no shared package, so nothing else
// pins them to stay in sync; (2) route-level tests against
// functions/api/auth/sso.js's onRequestGet, with a small self-contained D1
// mock (this route's query shape -- users/sessions/user_mfa lookups keyed by
// email/id -- doesn't overlap enough with test/helpers.ts's existing
// certificate/cohort-oriented mock to be worth extending there).
import { describe, it, expect, vi, beforeEach } from "vitest";
import { verifySsoToken } from "../functions/_sso.js";
import { onRequestGet } from "../functions/api/auth/sso.js";
import vectors from "./fixtures/sso-test-vectors.json";

describe("verifySsoToken (canonical fixture, matches sikhi.io's issuer + punjabiuni's copy)", () => {
  it.each(["extra", "trailing-empty", "empty-body", "empty-signature", "empty-middle"] as const)("rejects %s token segments", async kind => {
    const v = vectors.vectors.find(v => v.name === "valid")!;
    const [body, sig] = v.token.split(".");
    const malformed = {
      extra: `${v.token}.suffix`,
      "trailing-empty": `${v.token}.`,
      "empty-body": `.${sig}`,
      "empty-signature": `${body}.`,
      "empty-middle": `${body}..${sig}`,
    }[kind]!;
    vi.useFakeTimers();
    vi.setSystemTime(v.verifyAt);
    try {
      expect(await verifySsoToken(v.token, vectors.secret)).not.toBeNull();
      expect(await verifySsoToken(malformed, vectors.secret)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  const secretByName: Record<string, string> = { secret: vectors.secret, wrongSecret: vectors.wrongSecret };

  for (const v of vectors.vectors) {
    it(`${v.name}: ${v.expected}`, async () => {
      vi.useFakeTimers();
      vi.setSystemTime(v.verifyAt);
      const secret = secretByName[v.verifyWith];
      const result = await verifySsoToken(v.token, secret);
      vi.useRealTimers();

      if (v.expected === "null") {
        expect(result).toBeNull();
      } else {
        expect(result).not.toBeNull();
        expect(result).toEqual(v.payload);
      }
    });
  }
});

// --- Route-level: a small self-contained D1 mock scoped to this file. ---

type UsersRow = { id: string; email: string; name: string | null; role: string };
type SessionsRow = { id: string; user_id: string; expires_at: number; mfa_ok: number };

function makeDb(opts: { users?: UsersRow[]; mfaEnrolledUserIds?: string[] } = {}) {
  const users: UsersRow[] = opts.users ? [...opts.users] : [];
  const sessions: SessionsRow[] = [];
  const usedTokens = new Set<string>();
  const mfaEnrolled = new Set(opts.mfaEnrolledUserIds || []);

  function stmt(sql: string) {
    let bound: any[] = [];
    return {
      bind(...args: any[]) {
        bound = args;
        return this;
      },
      async first() {
        if (sql.includes("FROM users WHERE email")) {
          const [email] = bound;
          const u = users.find((x) => x.email === email);
          return u ? { id: u.id, role: u.role } : null;
        }
        if (sql.includes("FROM user_mfa WHERE user_id")) {
          const [userId] = bound;
          return mfaEnrolled.has(userId) ? { enabled_at: 1 } : null;
        }
        return null;
      },
      async run() {
        if (sql.includes("INSERT OR IGNORE INTO used_sso_tokens")) {
          const hash = String(bound[0]);
          if (usedTokens.has(hash)) return { success: true, meta: { changes: 0 } };
          usedTokens.add(hash);
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.includes("INSERT INTO users")) {
          const [id, email, name, role] = bound;
          users.push({ id, email, name: name ?? null, role });
        } else if (sql.includes("INSERT INTO sessions")) {
          const [id, user_id, expires_at, mfa_ok] = bound;
          sessions.push({ id, user_id, expires_at, mfa_ok });
        } else if (sql.includes("UPDATE users SET role=")) {
          const [id] = bound;
          const u = users.find((x) => x.id === id);
          if (u) u.role = sql.includes("'admin'") ? "admin" : "learner";
        }
        // CREATE TABLE / events insert / anything else: no-op.
        return { success: true };
      },
      async all() {
        return { results: [] };
      },
    };
  }

  return { DB: { prepare: (sql: string) => stmt(sql) }, _users: users, _sessions: sessions };
}

function makeEnv(overrides: Partial<{ SSO_SHARED_SECRET: string; ADMIN_EMAILS: string; SITE_URL: string }> = {}, dbOpts?: Parameters<typeof makeDb>[0]) {
  const { DB, _users, _sessions } = makeDb(dbOpts);
  return {
    env: { DB, SSO_SHARED_SECRET: vectors.secret, ADMIN_EMAILS: "", SITE_URL: "https://sikhiuni.com", ...overrides },
    _users,
    _sessions,
  };
}

function ssoUrl(token: string, ret?: string) {
  const u = new URL("https://sikhiuni.com/api/auth/sso");
  u.searchParams.set("sso_token", token);
  if (ret !== undefined) u.searchParams.set("return", ret);
  return u.toString();
}

const validVector = vectors.vectors.find((v) => v.name === "valid")!;
const foreignIssVector = vectors.vectors.find((v) => v.name === "foreign-iss")!;
const expiredVector = vectors.vectors.find((v) => v.name === "expired")!;

describe("GET /api/auth/sso (route)", () => {
  beforeEach(() => {
    vi.useRealTimers();
  });

  it("valid token + brand-new email: NO user and NO session yet; held for the age step and sent to it", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(validVector.verifyAt);
    const { env, _users, _sessions } = makeEnv();
    const req = { request: new Request(ssoUrl(validVector.token, "/dashboard.html")), env };
    const res = await onRequestGet(req as any);
    vi.useRealTimers();

    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("https://sikhiuni.com/login.html?age=1&next=%2Fdashboard.html");
    expect(res.headers.get("Set-Cookie")).toMatch(/^sikhiuni_age_ticket=/);
    expect(_users).toHaveLength(0);
    expect(_sessions).toHaveLength(0);
  });

  it("brand-new email from a browser already refused at the age step: error, nothing held", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(validVector.verifyAt);
    const { env, _users } = makeEnv();
    const request = new Request(ssoUrl(validVector.token), { headers: { Cookie: "su_age_block=1" } });
    const res = await onRequestGet({ request, env } as any);
    vi.useRealTimers();
    expect(res.headers.get("Location")).toContain("/login.html?error=");
    expect(res.headers.get("Set-Cookie")).toBeNull();
    expect(_users).toHaveLength(0);
  });

  it("matches the account case-insensitively: a token for Person@Example.COM finds person@example.com (audit S4)", async () => {
    const secret = vectors.secret;
    const body = Buffer.from(JSON.stringify({ email: "Person@Example.COM", name: "P", iat: Date.now(), exp: Date.now() + 60000, iss: "sikhi.io" })).toString("base64url");
    const key = await crypto.subtle.importKey("raw", Buffer.from(secret, "hex"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const sig = Buffer.from(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body))).toString("base64url");
    const existing: UsersRow = { id: "existing-1", email: "person@example.com", name: "Person", role: "learner" };
    const { env, _users, _sessions } = makeEnv({}, { users: [existing] });
    const res = await onRequestGet({ request: new Request(ssoUrl(`${body}.${sig}`, "/dashboard.html")), env } as any);
    expect(res.headers.get("Location")).toBe("https://sikhiuni.com/dashboard.html");
    expect(_users).toHaveLength(1);
    expect(_sessions[0].user_id).toBe("existing-1");
  });

  it("cannot bypass one-time consumption with token suffixes or signature aliases", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(validVector.verifyAt);
    const existing: UsersRow = { id: "existing-1", email: validVector.payload!.email, name: "Person", role: "learner" };
    const { env, _users, _sessions } = makeEnv({}, { users: [existing] });
    try {
      const initial = await onRequestGet({ request: new Request(ssoUrl(validVector.token)), env } as any);
      expect(initial.headers.get("Set-Cookie")).toMatch(/^su_session=/);
      for (const token of [validVector.token, `${validVector.token}.suffix`, `${validVector.token}.`, `${validVector.token}..suffix`, ...Object.values(signatureAliases(validVector.token))]) {
        const replay = await onRequestGet({ request: new Request(ssoUrl(token)), env } as any);
        expect(replay.headers.get("Location")).toContain("/login.html?error=");
        expect(replay.headers.get("Set-Cookie")).toBeNull();
      }
      expect(_users).toHaveLength(1);
      expect(_sessions).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("valid token + EXISTING email: no new user row, a session is still created", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(validVector.verifyAt);
    const existing: UsersRow = { id: "existing-1", email: validVector.payload!.email, name: "Person", role: "learner" };
    const { env, _users, _sessions } = makeEnv({}, { users: [existing] });
    const req = { request: new Request(ssoUrl(validVector.token, "/dashboard.html")), env };
    const res = await onRequestGet(req as any);
    vi.useRealTimers();

    expect(res.status).toBe(302);
    expect(_users).toHaveLength(1); // unchanged -- no duplicate
    expect(_sessions).toHaveLength(1);
    expect(_sessions[0].user_id).toBe("existing-1");
  });

  it("foreign-iss vector (cryptographically valid, iss !== sikhi.io): login-error redirect, no session created", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(foreignIssVector.verifyAt);
    const { env, _sessions } = makeEnv();
    const req = { request: new Request(ssoUrl(foreignIssVector.token, "/dashboard.html")), env };
    const res = await onRequestGet(req as any);
    vi.useRealTimers();

    expect(res.status).toBe(302);
    const loc = res.headers.get("Location")!;
    expect(loc).toContain("/login.html?error=");
    expect(loc).not.toContain("dashboard.html");
    expect(_sessions).toHaveLength(0);
  });

  it("expired token: login-error redirect, no session", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(expiredVector.verifyAt);
    const { env, _sessions } = makeEnv();
    const req = { request: new Request(ssoUrl(expiredVector.token, "/dashboard.html")), env };
    const res = await onRequestGet(req as any);
    vi.useRealTimers();

    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toContain("/login.html?error=");
    expect(_sessions).toHaveLength(0);
  });

  it("return=//evil.com and return=https://evil.com both fall back to /dashboard.html", async () => {
    for (const ret of ["//evil.com", "https://evil.com", "/a/..//evil.test", "/dashboard?x=%7f", "/dashboard?x=%257f", "/%252f%252fevil.test", "/course#%00", "/%255cevil.test"]) {
      vi.useFakeTimers();
      vi.setSystemTime(validVector.verifyAt);
      const { env } = makeEnv({}, { users: [{ id: "existing-1", email: validVector.payload!.email, name: "Person", role: "learner" }] });
      const req = { request: new Request(ssoUrl(validVector.token, ret)), env };
      const res = await onRequestGet(req as any);
      vi.useRealTimers();
      expect(res.headers.get("Location")).toBe("https://sikhiuni.com/dashboard.html");
    }
  });

  it("preserves local course query and anchor at the receiver", async () => {
    vi.useFakeTimers(); vi.setSystemTime(validVector.verifyAt);
    try {
      const { env } = makeEnv({}, { users: [{ id: "existing-1", email: validVector.payload!.email, name: "Person", role: "learner" }] });
      const res = await onRequestGet({ request: new Request(ssoUrl(validVector.token, "/course/history?mode=pa#lesson-2")), env } as any);
      expect(res.headers.get("Location")).toBe("https://sikhiuni.com/course/history?mode=pa#lesson-2");
    } finally { vi.useRealTimers(); }
  });

  it("missing SSO_SHARED_SECRET: 'not configured' error redirect, no session", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(validVector.verifyAt);
    const { env, _sessions } = makeEnv({ SSO_SHARED_SECRET: undefined as any });
    const req = { request: new Request(ssoUrl(validVector.token, "/dashboard.html")), env };
    const res = await onRequestGet(req as any);
    vi.useRealTimers();

    expect(res.status).toBe(302);
    expect(decodeURIComponent(res.headers.get("Location")!)).toContain("not configured");
    expect(_sessions).toHaveLength(0);
  });

  it("MFA-enrolled user: redirected to /mfa.html with an mfa_ok=0 session", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(validVector.verifyAt);
    const existing: UsersRow = { id: "mfa-user-1", email: validVector.payload!.email, name: "Person", role: "learner" };
    const { env, _sessions } = makeEnv({}, { users: [existing], mfaEnrolledUserIds: ["mfa-user-1"] });
    const req = { request: new Request(ssoUrl(validVector.token, "/dashboard.html")), env };
    const res = await onRequestGet(req as any);
    vi.useRealTimers();

    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("https://sikhiuni.com/mfa.html");
    expect(_sessions).toHaveLength(1);
    expect(_sessions[0].mfa_ok).toBe(0);
  });
});

// These distinct encodings decode to the same HMAC bytes. Consumers hash
// the original token for one-time use, so each alias must be rejected.
function signatureAliases(token: string): Record<string, string> {
  const [body, sig] = token.split(".");
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const last = alphabet.indexOf(sig.at(-1)!);
  return {
    padded: `${body}.${sig}=`,
    whitespace: `${body}.${sig}\n`,
    "unused-bits": `${body}.${sig.slice(0, -1)}${alphabet[last | 1]}`,
    "standard-base64": `${body}.${sig.replace(/-/g, "+").replace(/_/g, "/")}`,
  };
}

describe("SSO canonical signature encoding", () => {
  it.each(["padded", "whitespace", "unused-bits", "standard-base64"])("rejects %s aliases of a valid signature", async kind => {
    const fixture = vectors.vectors.find(v => v.name === "valid")!;
    const alias = signatureAliases(fixture.token)[kind];
    expect(alias).not.toBe(fixture.token);
    expect(Buffer.from(alias.split(".")[1], "base64url")).toEqual(Buffer.from(fixture.token.split(".")[1], "base64url"));
    vi.useFakeTimers();
    vi.setSystemTime(fixture.verifyAt);
    try {
      expect(await verifySsoToken(fixture.token, vectors.secret)).not.toBeNull();
      expect(await verifySsoToken(alias, vectors.secret)).toBeNull();
    } finally { vi.useRealTimers(); }
  });
});
