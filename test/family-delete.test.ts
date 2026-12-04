// Owner decision, 4 December 2026: deleting an account on any of the three sites
// deletes it on all three (compliance/docs/compliance/family-account-deletion-protocol.md).
import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { onRequestPost as familyPost } from "../functions/api/family/delete-account.js";
import { onRequestPost as deletePost } from "../functions/api/account/delete.js";
import { signBody, drainFamilyOutbox, recreationBlocked, clearRecreationBlock } from "../functions/api/family/_family-delete.js";

const schema = readFileSync("schema.sql", "utf8");
const SECRET = "s".repeat(40);
function makeEnv(extra: Record<string, any> = {}) {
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
  sql.exec(`INSERT INTO users (id, email, username, name, role, created_at, email_verified) VALUES ('u1','u1@x.com','learner1','One','learner',${now},1), ('u2','u2@x.com','learner2','Two','learner',${now},0);
    INSERT INTO sessions (id, user_id, expires_at) VALUES ('s1','u1',${now + 1e7}), ('s2','u2',${now + 1e7});`);
  return { sql, env: { DB, MEDIA: { delete: async () => {} }, FAMILY_DELETE_SECRET: SECRET, ...extra } as any };
}
async function signed(body: any, secret = SECRET) {
  const raw = JSON.stringify(body);
  return new Request("https://sikhiuni.com/api/family/delete-account", { method: "POST", body: raw, headers: { "content-type": "application/json", "X-Family-Signature": "v1=" + await signBody(secret, raw) } });
}
const msg = (over: any = {}) => ({ v: 1, action: "delete_account", email: "U1@x.com", origin: "sikhi.io", requestedAt: Date.now(), id: "abc", ...over });
const count = (sql: DatabaseSync, q: string) => (sql.prepare(q).get() as any).n;

afterEach(() => vi.unstubAllGlobals());

describe("receiving a sister's deletion request", () => {
  it("refuses without the secret, with a bad signature, a stale time or a wrong origin", async () => {
    const { env } = makeEnv({ FAMILY_DELETE_SECRET: "" });
    expect((await familyPost({ request: await signed(msg()), env } as any)).status).toBe(503);
    const { env: e2, sql } = makeEnv();
    expect((await familyPost({ request: await signed(msg(), "wrong-secret-wrong-secret-wrong-secret"), env: e2 } as any)).status).toBe(401);
    expect((await familyPost({ request: await signed(msg({ requestedAt: Date.now() - 6 * 60 * 1000 })), env: e2 } as any)).status).toBe(400);
    expect((await familyPost({ request: await signed(msg({ origin: "sikhiuni.com" })), env: e2 } as any)).status).toBe(400);
    expect((await familyPost({ request: await signed(msg({ origin: "evil.example" })), env: e2 } as any)).status).toBe(400);
    expect(count(sql, "SELECT COUNT(*) AS n FROM users WHERE id='u1'")).toBe(1);
  });

  it("deletes the matching account (case-insensitive), blocks silent re-creation, and is idempotent", async () => {
    const { sql, env } = makeEnv();
    const r = await familyPost({ request: await signed(msg()), env } as any);
    expect(await r.json()).toEqual({ result: "deleted" });
    expect(count(sql, "SELECT COUNT(*) AS n FROM users WHERE id='u1'")).toBe(0);
    expect(count(sql, "SELECT COUNT(*) AS n FROM sessions WHERE user_id='u1'")).toBe(0);
    expect(await recreationBlocked(env, "u1@x.com")).toBe(true);
    expect(JSON.stringify(sql.prepare("SELECT * FROM deleted_account_blocks").all())).not.toContain("u1@x.com");
    expect(sql.prepare("SELECT detail FROM events WHERE action='account_deleted_family'").get()).toEqual({ detail: "from sikhi.io; request abc" });
    expect(await (await familyPost({ request: await signed(msg()), env } as any)).json()).toEqual({ result: "no_account" });
  });
});

describe("deleting here asks the sisters", () => {
  const delReq = (cookie = "s1") => new Request("https://sikhiuni.com/api/account/delete", { method: "POST", body: JSON.stringify({ confirm: "DELETE" }), headers: { cookie: `su_session=${cookie}`, "content-type": "application/json" } });

  it("sends signed requests to both, reports each, and queues the one that failed", async () => {
    const { sql, env } = makeEnv();
    const calls: any[] = [];
    vi.stubGlobal("fetch", async (url: string, init: any) => {
      calls.push({ url, sig: init.headers["X-Family-Signature"], body: init.body });
      return url.includes("sikhi.io") ? new Response(JSON.stringify({ result: "deleted" })) : new Response(JSON.stringify({ result: "error" }), { status: 500 });
    });
    const r = await deletePost({ request: delReq(), env } as any);
    expect(r.status).toBe(202);
    const d = await r.json();
    expect(d).toMatchObject({ ok: false, deleted: true, complete: false });
    expect(d.sites.map((x: any) => [x.site, x.status])).toEqual([["sikhi.io", "deleted"], ["panjabiuni.com", "pending"]]);
    expect(calls.map((c) => c.url).sort()).toEqual(["https://panjabiuni.com/api/family/delete-account", "https://www.sikhi.io/api/family/delete-account"]);
    for (const c of calls) expect(c.sig).toBe("v1=" + await signBody(SECRET, c.body));
    expect(JSON.parse(calls[0].body)).toMatchObject({ v: 1, action: "delete_account", email: "u1@x.com", origin: "sikhiuni.com" });
    expect(sql.prepare("SELECT sister, email FROM family_delete_outbox").all()).toEqual([{ sister: "panjabiuni.com", email: "u1@x.com" }]);
    // The daily job retries, then removes the row once the sister answers.
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ result: "no_account" })));
    expect(await drainFamilyOutbox(env)).toEqual({ done: 1, pending: 0, gaveUp: 0 });
    expect(count(sql, "SELECT COUNT(*) AS n FROM family_delete_outbox")).toBe(0);
  });

  it("gives up after 7 days and logs it", async () => {
    const { sql, env } = makeEnv();
    sql.exec(`INSERT INTO family_delete_outbox (id, sister, email, created_at, attempts) VALUES ('o1','sikhi.io','x@x.com',${Date.now() - 8 * 86400000},3)`);
    vi.stubGlobal("fetch", async () => { throw new Error("down"); });
    expect(await drainFamilyOutbox(env)).toEqual({ done: 0, pending: 0, gaveUp: 1 });
    expect(count(sql, "SELECT COUNT(*) AS n FROM family_delete_outbox")).toBe(0);
    expect(count(sql, "SELECT COUNT(*) AS n FROM events WHERE action='family_delete_gave_up'")).toBe(1);
  });

  it("does not touch the other sites when the email was never confirmed", async () => {
    const { env } = makeEnv();
    const f = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", f);
    const d = await (await deletePost({ request: delReq("s2"), env } as any)).json();
    expect(f).not.toHaveBeenCalled();
    expect(d.sites.every((x: any) => x.status === "skipped")).toBe(true);
    expect(d.complete).toBe(false);
  });

  it("the re-creation block lasts 30 days and an explicit sign-up clears it", async () => {
    const { sql, env } = makeEnv();
    await familyPost({ request: await signed(msg()), env } as any);
    expect(await recreationBlocked(env, "u1@x.com", Date.now() + 29 * 86400000)).toBe(true);
    expect(await recreationBlocked(env, "u1@x.com", Date.now() + 31 * 86400000)).toBe(false);
    await clearRecreationBlock(env, "U1@X.com");
    expect(await recreationBlocked(env, "u1@x.com")).toBe(false);
    expect(count(sql, "SELECT COUNT(*) AS n FROM deleted_account_blocks")).toBe(0);
  });

  it("every sister sign-in path checks the block; sign-up clears it; the screen says all three go", () => {
    expect(readFileSync("functions/api/auth/login.js", "utf8")).toMatch(/recreationBlocked\(env, email\)[\s\S]*holdForAgeStep\(env, request, \{ email, name, source: 'family' \}\)/);
    expect(readFileSync("functions/api/auth/sso.js", "utf8")).toMatch(/recreationBlocked\(env, email\)[\s\S]*startAgeCheck\(env, \{\s*email, name/);
    expect(readFileSync("functions/api/auth/register-complete.js", "utf8")).toContain("clearRecreationBlock(env, pending.email)");
    expect(readFileSync("web/src/pages/dashboard.astro", "utf8")).toContain("This deletes your account and data on Sikhi.io, Sikhi University and Panjabi University.");
    const legal = readFileSync("site/legal.html", "utf8");
    expect(legal).toContain("Deleting your account here also deletes your accounts on Sikhi.io, Sikhi University and Panjabi University");
    expect(legal).not.toContain("Deleting your account on one site does not delete it on the others.");
  });
});
