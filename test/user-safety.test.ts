// User-safety tools from the Online Safety Act risk assessment (4 December 2026),
// run against the real handlers on the full schema (schema.sql in node:sqlite):
//   1. the screen name and bio filter on the routes that set them
//      (POST /api/me, POST /api/teacher/profile)
//   2. the Report button on group posts, peer reviews, teacher profiles and direct
//      messages (POST /api/report, POST /api/messages { action:"report" })
//   3. the administrators' tool to clear a display name, bio or profile picture, with
//      an audit entry and a statement of reasons (POST /api/admin/users clear_profile)
//   4. block for direct messages (already present; checked here)
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import * as me from "../functions/api/me.js";
import * as teacherProfile from "../functions/api/teacher/profile.js";
import * as report from "../functions/api/report.js";
import * as messages from "../functions/api/messages.js";
import * as peer from "../functions/api/peer-reviews.js";
import * as adminUsers from "../functions/api/admin/users.js";
import { statementOfReasons } from "../functions/api/_moderation.js";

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
    INSERT INTO course_groups VALUES ('g1','C','Group 1','t',0), ('g2','C','Group 2','t',0);
    INSERT INTO group_members VALUES ('g1','C','l1',0), ('g1','C','l2',0), ('g2','C','l3',0);
    INSERT INTO group_posts (id, group_id, user_id, body, created_at) VALUES ('gp1','g1','l2','You are useless, nobody wants you here',1);
    INSERT INTO assignments (id, course_id, teacher_id, title, instructions, created_at, updated_at) VALUES ('a1','C','t','Essay','Write',0,0);
    INSERT INTO submissions (id, assignment_id, user_id, text_content, submitted_at, updated_at) VALUES ('sub1','a1','l1','My essay',0,0), ('sub2','a1','l2','Their essay',0,0);
    INSERT INTO peer_review_settings VALUES ('a1','C',1,1,'open',0,'t');
    INSERT INTO peer_reviews (id, assignment_id, course_id, reviewer_id, submission_id, status, comment, created_at, submitted_at) VALUES
      ('pr1','a1','C','l2','sub1','done','A hostile comment about you personally, not the work',0,1), ('pr2','a1','C','l1','sub2','done','Good structure, develop the ending',0,1);
    INSERT INTO teacher_profiles (user_id, slug, display_name, bio, photo_key, is_public, created_at, updated_at) VALUES ('t','harjit-teacher','Harjit Teacher','I teach.','media/teachers/t.jpg',1,0,0);
    INSERT INTO dm_conversations (id, course_id, pair_key, requester_id, recipient_id, status, created_at, last_message_at) VALUES ('cv1','C','l1:l2','l2','l1','accepted',0,0);
    INSERT INTO dm_messages (id, conversation_id, sender_id, body, created_at) VALUES ('m1','cv1','l2','Add me on snap, keep it secret',1);
  `);
  for (const [sid, uid] of [["st", "t"], ["sadm", "adm"], ["s1", "l1"], ["s2", "l2"], ["s3", "l3"], ["sold", "old"]])
    sql.prepare("INSERT INTO sessions (id, user_id, expires_at, mfa_ok) VALUES (?,?,?,1)").run(sid, uid, now + 1e7);
  return { DB: { prepare: stmt }, RESEND_API_KEY: "k", ADMIN_EMAILS: "a@x.com" };
}
const req = (sid: string, path: string, body?: any) => new Request("https://sikhiuni.com" + path, body === undefined
  ? { headers: { cookie: `su_session=${sid}` } }
  : { method: "POST", body: JSON.stringify(body), headers: { cookie: `su_session=${sid}`, "content-type": "application/json" } });
const P = async (h: any, sid: string, body: any, path = "/api/x") => { const r = await h({ request: req(sid, path, body), env }); return { status: r.status, body: await r.json() }; };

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

const feedbackRows = () => sql.prepare("SELECT * FROM feedback ORDER BY created_at").all() as any[];
const teacherNotices = () => sql.prepare("SELECT * FROM notifications WHERE user_id='t' AND kind='moderation'").all() as any[];

describe("Report button: POST /api/report", () => {
  it("a group member reports a group post: stored in the report queue with type, id, category and the reporter, moderators emailed, teachers told without the reporter", async () => {
    const r = await P(report.onRequestPost, "s1", { type: "group_post", id: "gp1", category: "harassment", details: "Aimed at me" });
    expect(r.status).toBe(200);
    expect(r.body.message).toBe(report.REPORT_THANKS);
    const [f] = feedbackRows();
    expect(f.category).toBe("report:harassment");
    expect(f.user_id).toBe("l1");
    expect(f.course_id).toBe("C");
    expect(f.message).toMatch(/Item: group_post:gp1\n/);
    expect(f.message).toMatch(/Harassment or bullying/);
    expect(f.message).toMatch(/Reported by: l1@x.com/);
    expect(f.message).toMatch(/Aimed at me/);
    const mail = sent.find((m) => m.to[0] === "akaal@sikhi.io");
    expect(mail.subject).toMatch(/in-app report \(harassment\)/);
    const n = teacherNotices();
    expect(n).toHaveLength(1);
    expect(n[0].body).toMatch(/Harassment or bullying/);
    expect(JSON.stringify(n)).not.toMatch(/l1|Baljit/);
  });
  it("the same person reporting the same item again does not make a second report", async () => {
    await P(report.onRequestPost, "s1", { type: "group_post", id: "gp1", category: "harassment" });
    const r = await P(report.onRequestPost, "s1", { type: "group_post", id: "gp1", category: "hate" });
    expect(r.body).toMatchObject({ ok: true, already: true, message: report.REPORT_ALREADY });
    expect(feedbackRows()).toHaveLength(1);
  });
  it("someone outside the group cannot report (or learn about) its posts", async () => {
    const r = await P(report.onRequestPost, "s3", { type: "group_post", id: "gp1", category: "spam" });
    expect(r.status).toBe(404);
    expect(feedbackRows()).toHaveLength(0);
  });
  it("you cannot report your own post, and a reason category is required", async () => {
    expect((await P(report.onRequestPost, "s2", { type: "group_post", id: "gp1", category: "spam" })).status).toBe(400);
    const r = await P(report.onRequestPost, "s1", { type: "group_post", id: "gp1", category: "rude" });
    expect(r.status).toBe(400);
    expect(r.body.field).toBe("category");
  });
  it("signing in is required", async () => {
    const r = await P(report.onRequestPost, "nope", { type: "group_post", id: "gp1", category: "spam" });
    expect(r.status).toBe(401);
    expect(r.body.error).toMatch(/contact\?topic=report/);
  });
  it("the learner whose work was reviewed can report the review; the URGENT flag is set for grooming concerns", async () => {
    const r = await P(report.onRequestPost, "s1", { type: "peer_review", id: "pr1", category: "sexual_or_grooming" });
    expect(r.status).toBe(200);
    expect(feedbackRows()[0].message).toMatch(/Item: peer_review:pr1\n/);
    expect(sent.find((m) => m.to[0] === "akaal@sikhi.io").subject).toMatch(/^URGENT /);
    // A reviewer cannot report a review of someone else's work that they did not receive.
    expect((await P(report.onRequestPost, "s3", { type: "peer_review", id: "pr1", category: "spam" })).status).toBe(404);
  });
  it("a public teacher profile can be reported by any signed-in user", async () => {
    const r = await P(report.onRequestPost, "s3", { type: "profile", id: "harjit-teacher", category: "other", details: "Not a real teacher" });
    expect(r.status).toBe(200);
    expect(feedbackRows()[0].message).toMatch(/teacher\/harjit-teacher/);
    expect(teacherNotices()).toHaveLength(0);
  });
  it("a person can send at most MAX_PER_DAY reports a day", async () => {
    const ins = sql.prepare("INSERT INTO feedback (id, user_id, category, message, status, created_at) VALUES (?,?,?,?, 'new', ?)");
    for (let i = 0; i < report.MAX_PER_DAY; i++) ins.run("f" + i, "l1", "report:spam", "Item: x:" + i + "\n", Date.now());
    const r = await P(report.onRequestPost, "s1", { type: "group_post", id: "gp1", category: "spam" });
    expect(r.status).toBe(429);
  });
  it("the peer review a learner receives now carries an id for the Report button", async () => {
    const r = await peer.onRequestGet({ request: req("s1", "/api/peer-reviews?assignmentId=a1"), env });
    const d = await r.json();
    expect(d.received[0].id).toBe("pr1");
    expect(JSON.stringify(d.received)).not.toMatch(/Charan/);
  });
});

describe("Report on direct messages keeps its own queue, with the same categories", () => {
  it("stores the category with the reason and confirms", async () => {
    const r = await P(messages.onRequestPost, "s1", { action: "report", messageId: "m1", category: "sexual_or_grooming", reason: "Asked me to keep it secret" });
    expect(r.status).toBe(200);
    expect(r.body.message).toBe(report.REPORT_THANKS);
    const row = sql.prepare("SELECT * FROM dm_reports").get() as any;
    expect(row.reason).toBe("Sexual content or a grooming concern: Asked me to keep it secret");
    expect(row.reporter_id).toBe("l1");
    expect(sent.find((m) => m.to[0] === "akaal@sikhi.io").subject).toMatch(/URGENT/);
  });
  it("an old client with no category still works (filed as Something else); an unknown category is refused", async () => {
    expect((await P(messages.onRequestPost, "s1", { action: "report", messageId: "m1", reason: "rude" })).status).toBe(200);
    expect((sql.prepare("SELECT reason FROM dm_reports").get() as any).reason).toBe("Something else: rude");
    sql.exec("DELETE FROM dm_reports");
    expect((await P(messages.onRequestPost, "s1", { action: "report", messageId: "m1", category: "bad" })).status).toBe(400);
  });
  it("the reporter is visible in the moderators' queue, not to the sender", async () => {
    await P(messages.onRequestPost, "s1", { action: "report", messageId: "m1", category: "harassment" });
    const q = await (await messages.onRequestGet({ request: req("st", "/api/messages?reports=C"), env })).json();
    expect(q.reports[0].reporter).toBe("Baljit");
    const asSender = await messages.onRequestGet({ request: req("s2", "/api/messages?reports=C"), env });
    expect(asSender.status).toBe(403);
  });
});

describe("block and mute exist for direct messages", () => {
  it("a learner can block a classmate, which stops their messages in every course", async () => {
    expect((await P(messages.onRequestPost, "s1", { action: "block", userId: "l2" })).status).toBe(200);
    const r = await P(messages.onRequestPost, "s2", { action: "send", conversationId: "cv1", body: "hello" });
    expect(r.status).toBe(403);
    expect(r.body.error).toMatch(/can't message this person/);
  });
});

describe("administrators can clear a display name, bio or profile picture", () => {
  it("clears the chosen fields, deletes the public picture, audits which fields and sends a statement of reasons", async () => {
    const deleted: string[] = [];
    env.MEDIA = { delete: async (k: string) => { deleted.push(k); } };
    const r = await P(adminUsers.onRequestPost, "sadm", { action: "clear_profile", id: "t", fields: ["name", "bio", "photo"], ground: "terms", reason: "Offensive wording in the bio" });
    expect(r.status).toBe(200);
    expect(r.body.cleared).toEqual(["display name", "bio", "profile picture"]);
    expect((sql.prepare("SELECT name FROM users WHERE id='t'").get() as any).name).toBe(adminUsers.PLACEHOLDER_NAME);
    const tp = sql.prepare("SELECT display_name, bio, photo_key FROM teacher_profiles WHERE user_id='t'").get() as any;
    expect(tp).toEqual({ display_name: adminUsers.PLACEHOLDER_TEACHER_NAME, bio: null, photo_key: null });
    expect(deleted).toEqual(["media/teachers/t.jpg"]);
    const ev = sql.prepare("SELECT * FROM events WHERE action='profile_cleared'").get() as any;
    expect(ev.user_id).toBe("adm");
    expect(ev.subject_user_id).toBe("t");
    expect(ev.detail).toBe("fields=display name,bio,profile picture; ground=terms");
    expect(ev.detail).not.toMatch(/I teach/);
    const dec = sql.prepare("SELECT * FROM moderation_decisions").get() as any;
    expect(dec).toMatchObject({ user_id: "t", kind: "profile", ground: "terms", decided_by: "adm" });
    const notice = sql.prepare("SELECT title, body FROM notifications WHERE user_id='t' AND kind='moderation'").get() as any;
    expect(notice.title).toBe("We cleared part of your profile");
    const mail = sent.find((m) => m.to[0] === "t@x.com");
    expect(mail.subject).toBe("Part of your Sikhi University profile was cleared");
    expect(mail.text).toMatch(/What changed: your display name, bio and profile picture/);
    expect(mail.text).toMatch(/Offensive wording in the bio/);
    expect(mail.text).toMatch(/made by a person \(one of our administrators\)/);
    expect(mail.text).toMatch(/appeal/);
    expect(mail.text).not.toMatch(/—/);
  });
  it("a learner's display name can be cleared; a learner has no bio to clear", async () => {
    expect((await P(adminUsers.onRequestPost, "sadm", { action: "clear_profile", id: "l1", fields: ["name"], ground: "illegal" })).status).toBe(200);
    expect((sql.prepare("SELECT name FROM users WHERE id='l1'").get() as any).name).toBe(adminUsers.PLACEHOLDER_NAME);
    const r = await P(adminUsers.onRequestPost, "sadm", { action: "clear_profile", id: "l2", fields: ["bio"], ground: "terms" });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/nothing to clear/);
  });
  it("needs a reason category and known fields (there is no banner), and only administrators may use it", async () => {
    expect((await P(adminUsers.onRequestPost, "sadm", { action: "clear_profile", id: "l1", fields: ["name"] })).status).toBe(400);
    const r = await P(adminUsers.onRequestPost, "sadm", { action: "clear_profile", id: "l1", fields: ["banner"], ground: "terms" });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/no banner/);
    expect((await P(adminUsers.onRequestPost, "st", { action: "clear_profile", id: "l1", fields: ["name"], ground: "terms" })).status).toBe(403);
    expect((sql.prepare("SELECT name FROM users WHERE id='l1'").get() as any).name).toBe("Baljit");
  });
  it("the profile notice reads like the other statements of reasons", () => {
    const t = statementOfReasons({ kind: "profile", ground: "illegal", reason: "R", decidedAt: 0, reference: "ref1", detail: "your bio." });
    expect(t).toMatch(/^We have cleared part of your profile/);
    expect(t).toMatch(/What changed: your bio\./);
    expect(t).toMatch(/may be unlawful/);
    expect(t).toMatch(/Reference: ref1/);
    expect(t).not.toMatch(/[—!]/);
  });
});
