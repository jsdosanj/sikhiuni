// User controls audit, 4 December 2026 (M11): the Terms promise suspension with
// reasons. An administrator can suspend; sessions end, every sign-in path refuses,
// the person gets a statement of reasons, and the admin can lift it.
import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { onRequestPost as adminUsersPost } from "../functions/api/admin/users.js";
import { onRequestPost as loginPost } from "../functions/api/auth/login.js";
import { activeSuspension } from "../functions/api/_suspension.js";
import { statementOfReasons } from "../functions/api/_moderation.js";
import { hashPassword } from "../functions/_password.js";

const schema = readFileSync("schema.sql", "utf8");
async function makeEnv() {
  const sql = new DatabaseSync(":memory:");
  sql.exec(schema);
  const DB: any = {
    prepare(q: string) {
      let args: any[] = [];
      const st = {
        bind(...v: any[]) { args = v; return st; },
        async run() { const r = sql.prepare(q).run(...args); return { success: true, meta: { changes: Number(r.changes) } }; },
        async first() { return (sql.prepare(q).get(...args) as any) || null; },
        async all() { return { results: sql.prepare(q).all(...args) }; },
      };
      return st;
    },
    async batch(list: any[]) { sql.exec("BEGIN"); try { for (const s of list) await s.run(); sql.exec("COMMIT"); } catch (e) { sql.exec("ROLLBACK"); throw e; } },
  };
  const now = Date.now();
  const hash = await hashPassword("correct-horse-battery-1");
  sql.prepare("INSERT INTO users (id, email, username, name, role, created_at, email_verified, password_hash) VALUES ('adm','a@x.com','admin1','Admin','admin',?,1,NULL), ('u1','u1@x.com','learner1','One','learner',?,1,?)").run(now, now, hash);
  sql.exec(`INSERT INTO sessions (id, user_id, expires_at, mfa_ok) VALUES ('sa','adm',${now + 1e7},1), ('s1','u1',${now + 1e7},1);
    INSERT INTO user_mfa (user_id, secret_enc, enabled_at, created_at) VALUES ('adm','x',${now},${now});
    INSERT INTO age_confirmations VALUES ('u1',16,${now},'default');`);
  return { sql, env: { DB, ADMIN_EMAILS: "a@x.com", RESEND_API_KEY: "k" } as any };
}
const adminReq = (body: any) => new Request("https://sikhiuni.com/api/admin/users", { method: "POST", body: JSON.stringify(body), headers: { cookie: "su_session=sa", "content-type": "application/json" } });
const loginReq = () => new Request("https://sikhiuni.com/api/auth/login", { method: "POST", body: JSON.stringify({ identifier: "learner1", password: "correct-horse-battery-1" }), headers: { "content-type": "application/json" } });

afterEach(() => vi.unstubAllGlobals());

describe("account suspension", () => {
  it("ends sessions, refuses sign-in, sends a statement of reasons, and can be lifted", async () => {
    const { sql, env } = await makeEnv();
    const mails: any[] = [];
    vi.stubGlobal("fetch", async (_u: string, init: any) => { mails.push(JSON.parse(init.body)); return new Response("{}", { status: 200 }); });
    expect((await loginPost({ request: loginReq(), env } as any)).status).toBe(200);
    expect((await adminUsersPost({ request: adminReq({ action: "suspend", id: "u1" }), env } as any)).status).toBe(400); // ground required
    const r = await adminUsersPost({ request: adminReq({ action: "suspend", id: "u1", ground: "terms", reason: "Repeated spam in forums", days: 7 }), env } as any);
    expect(r.status).toBe(200);
    const d = await r.json();
    expect(d).toMatchObject({ ok: true, suspended: true });
    expect(d.until).toBeGreaterThan(Date.now());
    expect((sql.prepare("SELECT COUNT(*) AS n FROM sessions WHERE user_id='u1'").get() as any).n).toBe(0);
    const refused = await loginPost({ request: loginReq(), env } as any);
    expect(refused.status).toBe(403);
    expect((await refused.json()).code).toBe("suspended");
    const notice = mails.find((m) => /suspended/i.test(m.subject));
    expect(notice.to).toEqual(["u1@x.com"]);
    expect(notice.text).toContain("Repeated spam in forums");
    expect(notice.text).toContain("appeal");
    expect(sql.prepare("SELECT kind FROM moderation_decisions WHERE user_id='u1'").get()).toEqual({ kind: "suspension" });
    expect((await adminUsersPost({ request: adminReq({ action: "unsuspend", id: "u1" }), env } as any)).status).toBe(200);
    expect(await activeSuspension(env, "u1")).toBeNull();
    expect((await loginPost({ request: loginReq(), env } as any)).status).toBe(200);
  });

  it("rejects bad durations and never suspends an administrator", async () => {
    const { env } = await makeEnv();
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 200 }));
    expect((await adminUsersPost({ request: adminReq({ action: "suspend", id: "u1", ground: "terms", days: 0 }), env } as any)).status).toBe(400);
    expect((await adminUsersPost({ request: adminReq({ action: "suspend", id: "u1", ground: "terms", days: 400 }), env } as any)).status).toBe(400);
    expect((await adminUsersPost({ request: adminReq({ action: "suspend", id: "adm", ground: "terms" }), env } as any)).status).toBe(403);
  });

  it("an expired suspension no longer blocks", async () => {
    const { sql, env } = await makeEnv();
    sql.exec(`INSERT INTO account_suspensions VALUES ('u1','terms','x','adm',0,1)`);
    expect(await activeSuspension(env, "u1")).toBeNull();
  });

  it("the statement says the account is suspended, by a person, with an appeal route; the notice no longer promises closure", () => {
    const t = statementOfReasons({ kind: "suspension", ground: "terms", reason: "R", decidedAt: 0, reference: "ref1", detail: "until lifted" });
    expect(t).toContain("We have suspended your Sikhi University account");
    expect(t).toContain("not made by an automated system");
    expect(t).toContain("akaal@sikhi.io");
    const legal = readFileSync("site/legal.html", "utf8");
    expect(legal).not.toMatch(/suspend or close/);
    expect(readFileSync("functions/api/auth/sso.js", "utf8")).toContain("activeSuspension(env, user.id)");
    expect(readFileSync("functions/api/auth/age-confirm.js", "utf8")).toContain("suspendedResponse(env, user.id)");
    expect(readFileSync("functions/api/auth/reset-password.js", "utf8")).toContain("suspendedResponse(env, u.id)");
  });
});
