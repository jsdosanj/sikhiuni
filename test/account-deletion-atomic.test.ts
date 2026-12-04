// User controls audit, 4 December 2026 (M5, M6): account deletion is one atomic
// batch, reports failure honestly, queues stored files it could not remove, keeps
// only id/action/time in the audit log, and shows a confirmation.
import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { onRequestPost as deletePost } from "../functions/api/account/delete.js";
import { drainR2DeletionQueue } from "../functions/api/account/_erase.js";
import { verifyChain } from "../functions/api/_audit.js";
import { logEvent } from "../functions/api/_lib.js";

const schema = readFileSync("schema.sql", "utf8");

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
    async batch(list: any[]) {
      sql.exec("BEGIN");
      try { const out = []; for (const s of list) out.push(await s.run()); sql.exec("COMMIT"); return out; }
      catch (e) { sql.exec("ROLLBACK"); throw e; }
    },
  };
  const deleted: string[] = [];
  const MEDIA = { delete: async (k: string) => { deleted.push(k); } };
  const now = Date.now();
  sql.exec(`
    INSERT INTO users (id, email, username, name, role, created_at, email_verified) VALUES ('u1','u1@x.com','learner1','One','teacher',${now},1), ('u2','u2@x.com','learner2','Two','learner',${now},1);
    INSERT INTO sessions (id, user_id, expires_at) VALUES ('s1','u1',${now + 1e7}), ('s2','u2',${now + 1e7});
    INSERT INTO media_objects (key, owner_id, kind, size, content_type, status, created_at) VALUES ('uploads/u1/misc/a.png','u1','image',10,'image/png','uploaded',${now});
    INSERT INTO discussions (id, course_id, user_id, name, message, created_at) VALUES ('d1','C','u1','One','my post',${now});
    INSERT INTO discussion_reports (message_id, user_id, reason, created_at) VALUES ('d1','u2','spam',${now});
    INSERT INTO feedback (id, user_id, email, message, created_at) VALUES ('f1', NULL, 'U1@x.com', 'signed-out note', ${now});
    INSERT INTO cohorts (id, course_id, name, invite_code, owner_id, created_at) VALUES ('co1','C','My class','JOINME','u1',${now});
    INSERT INTO cohort_members (cohort_id, user_id, joined_at) VALUES ('co1','u2',${now});
    INSERT INTO assignments (id, course_id, teacher_id, title, instructions, created_at, updated_at) VALUES ('a1','C','u1','Essay','Write',${now},${now});
    INSERT INTO submissions (id, assignment_id, user_id, submitted_at, updated_at, grade, graded_by) VALUES ('sub2','a1','u2',${now},${now},80,'u1');
    INSERT INTO course_archive_requests (id, course_id, teacher_id, reason, requested_at) VALUES ('ar1','C','u1','old',${now});
  `);
  const env: any = { DB, MEDIA, ADMIN_EMAILS: "", ...extra };
  return { sql, env, deleted };
}
const req = (body: any = { confirm: "DELETE" }) => new Request("https://sikhiuni.com/api/account/delete", {
  method: "POST", body: JSON.stringify(body), headers: { cookie: "su_session=s1", "content-type": "application/json" },
});
const n = (sql: DatabaseSync, q: string) => (sql.prepare(q).get() as any).n;

afterEach(() => { vi.unstubAllGlobals(); });

describe("account deletion", () => {
  it("erases everything in one go, keeps other people's records, and answers ok only when complete", async () => {
    const { sql, env, deleted } = makeEnv({ FAMILY_DELETE_SECRET: "x".repeat(32) });
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ result: "no_account" }), { status: 200 }));
    await logEvent(env, { id: "u1", role: "teacher" }, "enrolled", "course:sikh-history", "consent given");
    await logEvent(env, { id: "u2", role: "learner" }, "enrolled", "course:japji", "consent given");
    const r = await deletePost({ request: req(), env } as any);
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body).toMatchObject({ ok: true, deleted: true, complete: true, filesPending: 0 });
    expect(r.headers.get("Set-Cookie")).toMatch(/su_session=;/);
    expect(n(sql, "SELECT COUNT(*) AS n FROM users WHERE id='u1'")).toBe(0);
    expect(n(sql, "SELECT COUNT(*) AS n FROM users WHERE id='u2'")).toBe(1);
    expect(n(sql, "SELECT COUNT(*) AS n FROM discussion_reports")).toBe(0); // the report about u1's post
    expect(n(sql, "SELECT COUNT(*) AS n FROM feedback")).toBe(0); // matched by email, case-insensitive
    expect(n(sql, "SELECT COUNT(*) AS n FROM course_archive_requests")).toBe(0);
    expect((sql.prepare("SELECT invite_code FROM cohorts").get() as any).invite_code).toMatch(/^closed-[0-9a-f]{32}$/);
    expect(n(sql, "SELECT COUNT(*) AS n FROM cohort_members")).toBe(1); // u2 keeps their class
    expect(sql.prepare("SELECT grade, graded_by FROM submissions WHERE id='sub2'").get()).toEqual({ grade: 80, graded_by: null });
    expect(n(sql, "SELECT COUNT(*) AS n FROM sessions WHERE user_id='u2'")).toBe(1);
    expect(deleted).toEqual(["uploads/u1/misc/a.png"]);
    expect(n(sql, "SELECT COUNT(*) AS n FROM r2_deletion_queue")).toBe(0);
    // Audit: the person's rows keep id, action and time only; the other learner's row is untouched.
    const mine = sql.prepare("SELECT action, target, detail, ip FROM events WHERE user_id='u1' AND action='enrolled'").get() as any;
    expect(mine).toEqual({ action: "enrolled", target: null, detail: null, ip: null });
    expect((sql.prepare("SELECT target FROM events WHERE user_id='u2'").get() as any).target).toBe("course:japji");
    expect(sql.prepare("SELECT outcome FROM events WHERE action='account_deleted'").get()).toEqual({ outcome: "ok" });
    expect((await verifyChain(env.DB)).broken).toEqual([]);
  });

  it("tells the person nothing was deleted when the database step fails, and deletes nothing", async () => {
    const { sql, env, deleted } = makeEnv();
    env.DB.batch = async () => { throw new Error("D1 down"); };
    const r = await deletePost({ request: req(), env } as any);
    expect(r.status).toBe(500);
    const body = await r.json();
    expect(body).toMatchObject({ ok: false, deleted: false });
    expect(body.message).toContain("Nothing was removed");
    expect(r.headers.get("Set-Cookie")).toBeNull();
    expect(n(sql, "SELECT COUNT(*) AS n FROM users WHERE id='u1'")).toBe(1);
    expect(n(sql, "SELECT COUNT(*) AS n FROM discussions")).toBe(1);
    expect(deleted).toEqual([]);
    expect(sql.prepare("SELECT outcome FROM events WHERE action='account_deleted'").get()).toEqual({ outcome: "fail" });
  });

  it("a statement failing mid-batch rolls the whole erasure back", async () => {
    const { sql, env } = makeEnv();
    const real = env.DB.batch;
    env.DB.batch = async (list: any[]) => real([...list.slice(0, 5), env.DB.prepare("DELETE FROM no_such_table"), ...list.slice(5)]);
    expect((await deletePost({ request: req(), env } as any)).status).toBe(500);
    expect(n(sql, "SELECT COUNT(*) AS n FROM users WHERE id='u1'")).toBe(1);
    expect(n(sql, "SELECT COUNT(*) AS n FROM discussion_reports")).toBe(1);
  });

  it("files that cannot be removed yet are queued, reported, and removed by the daily job", async () => {
    const { sql, env } = makeEnv();
    env.MEDIA = { delete: async () => { throw new Error("R2 unavailable"); } };
    const r = await deletePost({ request: req(), env } as any);
    expect(r.status).toBe(202);
    expect(await r.json()).toMatchObject({ ok: false, deleted: true, complete: false, filesPending: 1 });
    expect(n(sql, "SELECT COUNT(*) AS n FROM users WHERE id='u1'")).toBe(0);
    expect(n(sql, "SELECT COUNT(*) AS n FROM r2_deletion_queue")).toBe(1);
    const gone: string[] = [];
    env.MEDIA = { delete: async (k: string) => { gone.push(k); } };
    expect(await drainR2DeletionQueue(env)).toEqual({ deleted: 1, pending: 0 });
    expect(gone).toEqual(["uploads/u1/misc/a.png"]);
    expect(n(sql, "SELECT COUNT(*) AS n FROM r2_deletion_queue")).toBe(0);
  });

  it("sends one confirmation email and needs the typed confirmation", async () => {
    const { env } = makeEnv({ RESEND_API_KEY: "k" });
    const sent: any[] = [];
    vi.stubGlobal("fetch", async (_u: string, init: any) => { sent.push(JSON.parse(init.body)); return new Response("{}", { status: 200 }); });
    expect((await deletePost({ request: req({ confirm: "delete" }), env } as any)).status).toBe(400);
    const body = await (await deletePost({ request: req(), env } as any)).json();
    expect(body.emailSent).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toEqual(["u1@x.com"]);
    expect(sent[0].text).toContain("has been deleted");
  });

  it("the dashboard shows the result instead of a silent redirect", () => {
    const dash = readFileSync("web/src/pages/dashboard.astro", "utf8");
    expect(dash).toContain("location.href = '/account-deleted'");
    expect(dash).toContain("Nothing was removed");
    expect(dash).not.toContain("/?deleted=1");
    expect(existsSync("web/src/pages/account-deleted.astro")).toBe(true);
  });
});

import { onRequestGet as exportGet } from "../functions/api/account/export.js";

describe("account export (audit M7)", () => {
  it("includes the activity log, received messages, reports, quiz answers, consents and group posts, but no secrets", async () => {
    const { sql, env } = makeEnv();
    const now = Date.now();
    await logEvent(env, { id: "u1", role: "teacher" }, "login", "u1", "password");
    sql.exec(`
      INSERT INTO dm_conversations (id, course_id, pair_key, requester_id, recipient_id, status, created_at, last_message_at) VALUES ('c1','C','u1:u2','u2','u1','accepted',${now},${now});
      INSERT INTO dm_messages (id, conversation_id, sender_id, body, created_at) VALUES ('m1','c1','u2','hello from two',${now}), ('m2','c1','u1','reply from one',${now});
      INSERT INTO dm_reports (id, message_id, conversation_id, course_id, reporter_id, reason, created_at) VALUES ('r1','m1','c1','C','u1','rude',${now});
      INSERT INTO feedback (id, user_id, email, category, message, created_at) VALUES ('f2', NULL, 'u1@x.com', 'report', 'report sent signed out', ${now});
      INSERT INTO lms_quiz_attempts (id, quiz_id, course_id, user_id, started_at, question_ids, perms, answers, results, status) VALUES ('q1','qz','C','u1',${now},'[]','[]','[2,1]','[true,false]','submitted');
      INSERT INTO course_consents VALUES ('u1','course','C','I agree','v1',${now});
      INSERT INTO group_posts (id, group_id, user_id, body, created_at) VALUES ('g1','grp','u1','our plan',${now});
    `);
    const r = await exportGet({ request: new Request("https://sikhiuni.com/api/account/export", { headers: { cookie: "su_session=s1" } }), env } as any);
    const d = await r.json();
    expect(d.account).toMatchObject({ username: "learner1", email_verified: 1 });
    expect(d.activity_log.map((e: any) => e.action)).toContain("login");
    expect(d.dm_messages_sent.map((m: any) => m.body)).toEqual(["reply from one"]);
    expect(d.dm_messages_received.map((m: any) => m.body)).toEqual(["hello from two"]);
    expect(d.dm_reports_made).toHaveLength(1);
    expect(d.reports_and_messages_sent_signed_out.map((f: any) => f.message)).toContain("report sent signed out");
    expect(d.quiz_attempts[0]).toMatchObject({ answers: "[2,1]", results: "[true,false]" });
    expect(d.consents.courses).toHaveLength(1);
    expect(d.group_posts.map((p: any) => p.body)).toEqual(["our plan"]);
    expect(d.sessions[0]).not.toHaveProperty("id");
    expect(JSON.stringify(d)).not.toContain('"s1"');
  });
});
