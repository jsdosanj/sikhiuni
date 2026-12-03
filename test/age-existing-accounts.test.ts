// AGE_CHECK_EXISTING_ACCOUNTS is OFF in the code. This shows what turning it ON
// would do, on real SQLite: an account with no age record at the current minimum
// gets the age step at its next sign-in; under the minimum, no session is made and
// the account is left as it was.
import { describe, it, expect, vi, afterEach } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { hashPassword } from "../functions/_password.js";

const PW = "Existing-account-password";
async function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE users(id TEXT PRIMARY KEY,email TEXT UNIQUE,name TEXT,username TEXT,role TEXT,password_hash TEXT,email_verified INTEGER,created_at INTEGER,marketing_optin INTEGER); CREATE TABLE user_mfa(user_id TEXT,enabled_at INTEGER); CREATE TABLE sessions(id TEXT,user_id TEXT,expires_at INTEGER,mfa_ok INTEGER);");
  db.prepare("INSERT INTO users(id,email,username,role,password_hash) VALUES('old','old@example.com','old','learner',?)").run(await hashPassword(PW));
  const DB = { prepare(sql: string) { const st = db.prepare(sql); return { bind(...a: any[]) { return { async first() { return st.get(...a) || null; }, async run() { st.run(...a); return { success: true }; }, async all() { return { results: st.all(...a) }; } }; }, async run() { st.run(); return { success: true }; } }; } };
  return { db, env: { DB, ADMIN_EMAILS: "" } as any };
}
const login = () => new Request("https://sikhiuni.com/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ identifier: "old", password: PW }) });
const ticketOf = (r: Response) => (r.headers.get("set-cookie") || "").match(/sikhiuni_age_ticket=(\w+)/)![1];
// country is required at the age step (3 December 2026); GB has no stricter rule, so the floor stays 16.
const confirm = (ticket: string, birthYear: number) => new Request("https://sikhiuni.com/api/auth/age-confirm", { method: "POST", headers: { "content-type": "application/json", Cookie: `sikhiuni_age_ticket=${ticket}` }, body: JSON.stringify({ birthMonth: 1, birthYear, country: "GB" }) });

async function load(on: boolean) {
  vi.resetModules();
  vi.doMock("../functions/api/auth/_age.js", async () => ({ ...(await vi.importActual("../functions/api/auth/_age.js")), AGE_CHECK_EXISTING_ACCOUNTS: on }));
  return { login: (await import("../functions/api/auth/login.js")).onRequestPost, confirm: (await import("../functions/api/auth/age-confirm.js")).onRequestPost };
}
afterEach(() => { vi.doUnmock("../functions/api/auth/_age.js"); vi.resetModules(); });

describe("existing accounts and the age step", () => {
  it("off (as shipped): an existing account signs in as before", async () => {
    const h = await load(false);
    const { env } = await setup();
    expect((await h.login({ request: login(), env } as any)).status).toBe(200);
  });
  it("on: asked once, then signs in normally", async () => {
    const h = await load(true);
    const { db, env } = await setup();
    const held = await h.login({ request: login(), env } as any);
    expect(held.status).toBe(403);
    expect(db.prepare("SELECT count(*) AS n FROM sessions").get()!.n).toBe(0);
    const ok = await h.confirm({ request: confirm(ticketOf(held), 1990), env } as any);
    expect(ok.status).toBe(200);
    expect(db.prepare("SELECT user_id, floor FROM age_confirmations").all()).toEqual([{ user_id: "old", floor: 16 }]);
    expect((await h.login({ request: login(), env } as any)).status).toBe(200);
  });
  it("on, under the minimum: no session, and the account is kept for the owner to decide", async () => {
    const h = await load(true);
    const { db, env } = await setup();
    const held = await h.login({ request: login(), env } as any);
    const no = await h.confirm({ request: confirm(ticketOf(held), new Date().getUTCFullYear() - 13), env } as any);
    expect(no.status).toBe(403);
    expect(db.prepare("SELECT count(*) AS n FROM sessions").get()!.n).toBe(0);
    expect(db.prepare("SELECT count(*) AS n FROM users").get()!.n).toBe(1);
  });
});
