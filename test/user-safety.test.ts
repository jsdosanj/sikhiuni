// User-safety tools from the Online Safety Act risk assessment (4 December 2026),
// run against the real handlers on the full schema (schema.sql in node:sqlite):
//   1. the screen name and bio filter on the routes that set them
//      (POST /api/me, POST /api/teacher/profile)
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import * as me from "../functions/api/me.js";
import * as teacherProfile from "../functions/api/teacher/profile.js";

const schema = readFileSync("schema.sql", "utf8");
let sql: DatabaseSync, env: any, sent: any[];

function makeEnv() {
  sql = new DatabaseSync(":memory:");
  sql.exec(schema);
  const stmt = (q: string) => {
    let a: any[] = [];
    const st = {
      bind(...v: any[]) { a = v; return st; },
      async run() { const r = sql.prepare(q).run(...a); return { success: true, meta: { changes: Number(r.changes) } }; },
      async first() { return (sql.prepare(q).get(...a) as any) || null; },
      async all() { return { results: sql.prepare(q).all(...a) }; },
    };
    return st;
  };
  const now = Date.now();
  sql.exec(`
    INSERT INTO users (id, email, name, role, created_at) VALUES
      ('t','t@x.com','Harjit Teacher','teacher',0), ('adm','a@x.com','Admin Person','admin',0),
      ('l1','l1@x.com','Baljit','learner',0), ('l2','l2@x.com','Charan','learner',0), ('l3','l3@x.com','Dalip','learner',0),
      ('old','old@x.com','Sexy Name From Before','learner',0);
    INSERT INTO course_teachers VALUES ('C','t',0);
    INSERT INTO enrollments VALUES ('l1','course','C',0), ('l2','course','C',0), ('l3','course','C',0);
  `);
  for (const [sid, uid] of [["st", "t"], ["sadm", "adm"], ["s1", "l1"], ["s2", "l2"], ["s3", "l3"], ["sold", "old"]])
    sql.prepare("INSERT INTO sessions (id, user_id, expires_at, mfa_ok) VALUES (?,?,?,1)").run(sid, uid, now + 1e7);
  return { DB: { prepare: stmt }, RESEND_API_KEY: "k", ADMIN_EMAILS: "a@x.com" };
}
const req = (sid: string, path: string, body?: any) => new Request("https://sikhiuni.com" + path, body === undefined
  ? { headers: { cookie: `su_session=${sid}` } }
  : { method: "POST", body: JSON.stringify(body), headers: { cookie: `su_session=${sid}`, "content-type": "application/json" } });
export const P = async (h: any, sid: string, body: any, path = "/api/x") => { const r = await h({ request: req(sid, path, body), env }); return { status: r.status, body: await r.json() }; };

beforeEach(() => {
  env = makeEnv();
  sent = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: any) => { sent.push(JSON.parse(init.body)); return new Response("{}", { status: 200 }); }));
});
afterEach(() => vi.unstubAllGlobals());

describe("screen name and bio filter on the routes that set them", () => {
  it("POST /api/me refuses a screen name with a contact request and says why", async () => {
    const r = await P(me.onRequestPost, "s1", { name: "Baljit, DM me on snap" });
    expect(r.status).toBe(400);
    expect(r.body).toMatchObject({ field: "name", code: "contact" });
    expect(r.body.error).toMatch(/phone number, or a request to contact you on another app/);
    expect((sql.prepare("SELECT name FROM users WHERE id='l1'").get() as any).name).toBe("Baljit");
  });
  it("POST /api/me accepts an ordinary Sikh name", async () => {
    const r = await P(me.onRequestPost, "s1", { name: "Baljit Kaur Randhawa" });
    expect(r.status).toBe(200);
    expect((sql.prepare("SELECT name FROM users WHERE id='l1'").get() as any).name).toBe("Baljit Kaur Randhawa");
  });
  it("an unchanged name that predates the filter does not block saving other fields", async () => {
    const r = await P(me.onRequestPost, "sold", { name: "Sexy Name From Before", country: "India" });
    expect(r.status).toBe(200);
  });
  it("teacher profile: display name with a link and a bio with a phone number are refused", async () => {
    let r = await P(teacherProfile.onRequestPost, "st", { displayName: "Harjit www.harjit.com", bio: "Teacher" });
    expect(r.status).toBe(400);
    expect(r.body).toMatchObject({ field: "displayName", code: "link" });
    r = await P(teacherProfile.onRequestPost, "st", { displayName: "Harjit Singh", bio: "Call me on 07700 900123 for lessons" });
    expect(r.status).toBe(400);
    expect(r.body).toMatchObject({ field: "bio", code: "contact" });
    r = await P(teacherProfile.onRequestPost, "st", { displayName: "Harjit Singh", bio: "I teach santhya. Guru Nanak Dev Ji (1469-1539)." });
    expect(r.status).toBe(200);
    expect(r.body.profile.bio).toMatch(/santhya/);
  });
});
