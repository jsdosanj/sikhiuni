// December 2026, statement of reasons (EU Digital Services Act Art. 17; UK Online
// Safety Act complaints procedure) for the three moderation actions that used to
// happen silently, run against the real handlers on the full schema (schema.sql in
// node:sqlite):
//   1. a reviewer sends a submitted course back for changes (review/decision.js)
//   2. a teacher hides a peer review (peer-reviews.js)
//   3. a teacher hides a post on a group board (groups.js)
// Each one must: require a reason category, record a moderation_decisions row, put a
// notice in the author's notifications (and email, as the existing flow does), say
// what was decided, the reason and ground, that a person decided, and how to appeal,
// and never name the person who reported it or anyone else involved.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { onRequestPost as decisionPost } from "../functions/api/review/decision.js";
import * as peer from "../functions/api/peer-reviews.js";
import * as groups from "../functions/api/groups.js";
import { statementOfReasons, requireGround, GROUNDS } from "../functions/api/_moderation.js";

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
      ('t','t@x.com','Harjit Teacher','teacher',0), ('t2','t2@x.com','Other Teacher','teacher',0), ('adm','a@x.com','Admin Person','admin',0),
      ('rv','rv@x.com','Plain Reviewer','teacher',0),
      ('l1','l1@x.com','Baljit','learner',0), ('l2','l2@x.com','Charan','learner',0), ('l3','l3@x.com','Dalip','learner',0),
      ('studio-org1','studio-org1@sikhi-studio.invalid','Org One (via Sikhi Studio)','teacher',0);
    INSERT INTO user_flags (user_id, flag, granted_by, granted_at) VALUES ('rv','reviewer','adm',0);
    INSERT INTO course_teachers VALUES ('C','t',0), ('D','t2',0);
    INSERT INTO enrollments VALUES ('l1','course','C',0), ('l2','course','C',0), ('l3','course','C',0);
  `);
  for (const [sid, uid] of [["st", "t"], ["st2", "t2"], ["sadm", "adm"], ["srv", "rv"], ["s1", "l1"], ["s2", "l2"], ["s3", "l3"]])
    sql.prepare("INSERT INTO sessions (id, user_id, expires_at, mfa_ok) VALUES (?,?,?,1)").run(sid, uid, now + 1e7);
  return { DB: { prepare: stmt }, RESEND_API_KEY: "k", ADMIN_EMAILS: "" };
}
const req = (sid: string, path: string, body?: any) => new Request("https://sikhiuni.com" + path, body === undefined
  ? { headers: { cookie: `su_session=${sid}` } }
  : { method: "POST", body: JSON.stringify(body), headers: { cookie: `su_session=${sid}`, "content-type": "application/json" } });
const P = async (h: any, sid: string, body: any) => { const r = await h({ request: req(sid, "/api/x", body), env }); return { status: r.status, body: await r.json() }; };
const G = async (h: any, sid: string, path: string) => { const r = await h({ request: req(sid, path), env }); return { status: r.status, body: await r.json() }; };
const decisions = () => sql.prepare("SELECT * FROM moderation_decisions ORDER BY decided_at").all() as any[];
const notices = (uid: string) => sql.prepare("SELECT kind, title, body, url FROM notifications WHERE user_id=? AND kind='moderation'").all(uid) as any[];
const mailTo = (addr: string) => sent.filter((m) => m.to[0] === addr);

beforeEach(() => {
  env = makeEnv();
  sent = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: any) => { sent.push(JSON.parse(init.body)); return new Response("{}", { status: 200 }); }));
});
afterEach(() => vi.unstubAllGlobals());

function addDraft(id: string, author: string, topic = "modern-skills") {
  sql.prepare("INSERT INTO course_drafts (id, author_id, course_id, title, topic, level, meta, status, submitted_at, created_at, updated_at) VALUES (?,?,?,?,?,100,'{}','submitted',1,1,1)")
    .run(id, author, "course-" + id, "Draft " + id, topic);
}

describe("the shared pieces", () => {
  it("only the existing reason categories are accepted", () => {
    expect(GROUNDS).toEqual(["terms", "illegal"]);
    expect(requireGround("terms")).toBe("terms");
    expect(requireGround("illegal")).toBe("illegal");
    for (const bad of [undefined, null, "", "spam", "constructor", 1]) expect(requireGround(bad as any)).toBeNull();
  });
  it.each(["course", "peer_review", "group_post"])("the %s notice says what, when, why, the ground, human decision and redress, with no em dash or exclamation mark", (kind) => {
    for (const ground of ["terms", "illegal"]) {
      const t = statementOfReasons({ kind, ground, reason: "R", decidedAt: 0, reference: "ref1" });
      for (const part of ["When: ", "Reason given: R", "made by a person", "not made by an automated system", "Reference: ref1", "appeal", "akaal@sikhi.io", "court or the regulator", "https://sikhiuni.com/legal#moderation"]) expect(t).toContain(part);
      expect(t).toContain(ground === "illegal" ? "unlawful content" : "Terms of Service");
      expect(t).not.toMatch(/—|!/);
    }
  });
  it("the original three kinds keep their wording", () => {
    const t = statementOfReasons({ kind: "discussion", ground: "terms", reason: "R", decidedAt: 0, reference: "ref1" });
    expect(t.split("\n")[0]).toBe("We have removed a post in a course forum on Sikhi University.");
    expect(t).toContain("(a teacher of the course or one of our administrators)");
    expect(t).toContain("The moderator considered that it breaks our Terms of Service (acceptable use).");
  });
});

describe("1. a course sent back for changes", () => {
  it("needs a reason category; nothing is changed or sent without one", async () => {
    addDraft("d1", "t");
    for (const ground of [undefined, "", "spam"]) {
      const res = await P(decisionPost, "sadm", { id: "d1", decision: "changes_requested", notes: "x", ground });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/reason category/);
    }
    expect((sql.prepare("SELECT status FROM course_drafts WHERE id='d1'").get() as any).status).toBe("submitted");
    expect(decisions()).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });
  it("records the decision and tells the author, in notifications and by email", async () => {
    addDraft("d1", "t");
    const res = await P(decisionPost, "sadm", { id: "d1", decision: "changes_requested", notes: "Lesson 2 quotes a translation without its licence.", ground: "terms" });
    expect(res.status).toBe(200);
    const [row] = decisions();
    expect(row).toMatchObject({ user_id: "t", kind: "course", target: "d1", course_id: "course-d1", ground: "terms", reason: "Lesson 2 quotes a translation without its licence.", decided_by: "adm" });
    const [n] = notices("t");
    expect(n).toMatchObject({ title: "A course you sent for review was sent back for changes", url: "/legal#moderation" });
    expect(n.body).toContain("Lesson 2 quotes a translation without its licence.");
    const [mail] = mailTo("t@x.com");
    expect(mail.subject).toBe("A course you sent to Sikhi University was sent back for changes");
    for (const part of ["A reviewer has sent it back to you for changes", "Reason given: Lesson 2", "does not meet our Terms of Service for course material", "a member of our review board", "not made by an automated system", `Reference: ${row.id}`, "appeal", "send it for review again"]) expect(mail.text).toContain(part);
    expect(mail.text).not.toContain("Admin Person");
    expect(mail.text).not.toContain("a@x.com");
    expect(mail.reply_to).toBe("akaal@sikhi.io");
  });
  it("an empty note gets the house reason for courses; approving sends nothing", async () => {
    addDraft("d1", "t"); addDraft("d2", "t");
    await P(decisionPost, "sadm", { id: "d1", decision: "changes_requested", ground: "illegal" });
    const [row] = decisions();
    expect(row.reason).toBe("It was reviewed by a member of our review board and needs changes before it can be published.");
    expect(mailTo("t@x.com")[0].text).toContain("may contain unlawful content");
    await P(decisionPost, "sadm", { id: "d2", decision: "approve" });
    expect(decisions()).toHaveLength(1);
  });
  it("an organisation's course (Sikhi Studio service account) is recorded and noted, with no email to the placeholder address", async () => {
    addDraft("d3", "studio-org1");
    expect((await P(decisionPost, "sadm", { id: "d3", decision: "changes_requested", ground: "terms" })).status).toBe(200);
    expect(decisions()[0]).toMatchObject({ user_id: "studio-org1", kind: "course" });
    expect(notices("studio-org1")).toHaveLength(1);
    expect(sent.filter((m) => /\.invalid$/.test(m.to[0]))).toHaveLength(0);
  });
  it("access control is unchanged: a plain reviewer still cannot decide a Sikhi-topic draft, ground or not", async () => {
    addDraft("d4", "t", "spirituality");
    expect((await P(decisionPost, "srv", { id: "d4", decision: "changes_requested" })).status).toBe(403);
    expect((await P(decisionPost, "srv", { id: "d4", decision: "changes_requested", ground: "terms" })).status).toBe(403);
    expect((await P(decisionPost, "s1", { id: "d4", decision: "changes_requested", ground: "terms" })).status).toBe(403);
    expect(decisions()).toHaveLength(0);
  });
});

describe("2. a peer review hidden by a teacher", () => {
  async function writtenReviews() {
    const now = Date.now();
    sql.exec(`
      INSERT INTO assignments (id, course_id, teacher_id, title, instructions, created_at, updated_at) VALUES ('x','C','t','Reflection on seva','',${now},${now});
      INSERT INTO submissions (id, assignment_id, user_id, text_content, submitted_at, updated_at) VALUES ('sb1','x','l1','Essay one',1,1), ('sb2','x','l2','Essay two',1,1);
    `);
    expect((await P(peer.onRequestPost, "st", { action: "start", assignmentId: "x", perLearner: 1 })).status).toBe(200);
    for (const sid of ["s1", "s2"]) for (const r of (await G(peer.onRequestGet, sid, "/api/peer-reviews?assignmentId=x")).body.to_review)
      await P(peer.onRequestPost, sid, { action: "submit", reviewId: r.id, comment: "A thoughtful piece; the example in the middle could be developed further." });
    return sql.prepare("SELECT r.id, r.reviewer_id, s.user_id AS author_id FROM peer_reviews r JOIN submissions s ON s.id=r.submission_id ORDER BY r.reviewer_id").all() as any[];
  }

  it("needs a reason category; without one the review stays visible", async () => {
    const [r] = await writtenReviews();
    const res = await P(peer.onRequestPost, "st", { action: "hide", reviewId: r.id, reason: "unkind" });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/reason category/);
    expect((sql.prepare("SELECT hidden FROM peer_reviews WHERE id=?").get(r.id) as any).hidden).toBe(0);
    expect(decisions()).toHaveLength(0);
  });
  it("records the decision and tells the reviewer, without naming the learner whose work it was", async () => {
    const [r] = await writtenReviews(); // reviewer l1, author l2 (Charan)
    expect(r).toMatchObject({ reviewer_id: "l1", author_id: "l2" });
    expect((await P(peer.onRequestPost, "st", { action: "hide", reviewId: r.id, ground: "terms", reason: "Mocks the writer rather than the work." })).status).toBe(200);
    const [row] = decisions();
    expect(row).toMatchObject({ user_id: "l1", kind: "peer_review", target: r.id, course_id: "C", ground: "terms", reason: "Mocks the writer rather than the work.", decided_by: "t" });
    const [n] = notices("l1");
    expect(n).toMatchObject({ title: "We hid a peer review you wrote", url: "/legal#moderation" });
    const [mail] = mailTo("l1@x.com");
    for (const part of ["We have hidden a peer review you wrote", "Reason given: Mocks the writer", "Terms of Service", "made by a person", "appeal", `Reference: ${row.id}`]) expect(mail.text).toContain(part);
    for (const other of ["Charan", "l2@x.com", "Harjit Teacher", "t@x.com"]) {
      expect(mail.text).not.toContain(other);
      expect(n.title + n.body).not.toContain(other);
    }
    expect(notices("l2")).toHaveLength(0);
    // the author no longer receives it
    expect((await G(peer.onRequestGet, "s2", "/api/peer-reviews?assignmentId=x")).body.received).toHaveLength(0);
  });
  it("hiding again records nothing more; another course's teacher and learners are still refused", async () => {
    const [r] = await writtenReviews();
    await P(peer.onRequestPost, "st", { action: "hide", reviewId: r.id, ground: "terms" });
    await P(peer.onRequestPost, "st", { action: "hide", reviewId: r.id, ground: "terms" });
    expect(decisions()).toHaveLength(1);
    expect((await P(peer.onRequestPost, "st2", { action: "hide", reviewId: r.id, ground: "terms" })).status).toBe(403);
    expect((await P(peer.onRequestPost, "s1", { action: "hide", reviewId: r.id, ground: "terms" })).status).toBe(403);
  });
});

describe("3. a group board post hidden by a teacher", () => {
  async function boardWithPosts() {
    const g = (await P(groups.onRequestPost, "st", { action: "create", courseId: "C", name: "Group 1" })).body.id;
    await P(groups.onRequestPost, "st", { action: "members", groupId: g, userIds: ["l1", "l2"] });
    await P(groups.onRequestPost, "s1", { action: "post", groupId: g, body: "a post that should not stay up" });
    await P(groups.onRequestPost, "s2", { action: "post", groupId: g, body: "Shall we meet on Sunday?" });
    const post = sql.prepare("SELECT id FROM group_posts WHERE user_id='l1'").get() as any;
    return { g, postId: post.id };
  }

  it("teachers can read the boards; learners outside the group cannot", async () => {
    await boardWithPosts();
    const t = (await G(groups.onRequestGet, "st", "/api/groups?courseId=C")).body;
    expect(t.groups[0].posts.map((p: any) => p.body).sort()).toEqual(["Shall we meet on Sunday?", "a post that should not stay up"]);
    expect((await G(groups.onRequestGet, "s3", "/api/groups?courseId=C")).body.group).toBeNull();
  });
  it("needs a reason category; without one the post stays up", async () => {
    const { postId } = await boardWithPosts();
    const res = await P(groups.onRequestPost, "st", { action: "hide_post", postId, reason: "x" });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/reason category/);
    expect((await G(groups.onRequestGet, "s2", "/api/groups?courseId=C")).body.posts).toHaveLength(2);
    expect(decisions()).toHaveLength(0);
  });
  it("hides the post from the group, records the decision and tells the author", async () => {
    const { postId } = await boardWithPosts();
    expect((await P(groups.onRequestPost, "st", { action: "hide_post", postId, ground: "illegal", reason: "Shares another person's address." })).status).toBe(200);
    const board = (await G(groups.onRequestGet, "s2", "/api/groups?courseId=C")).body.posts;
    expect(board.map((p: any) => p.body)).toEqual(["Shall we meet on Sunday?"]);
    expect((await G(groups.onRequestGet, "st", "/api/groups?courseId=C")).body.groups[0].posts.find((p: any) => p.id === postId).hidden).toBe(true);
    const [row] = decisions();
    expect(row).toMatchObject({ user_id: "l1", kind: "group_post", target: postId, course_id: "C", ground: "illegal", reason: "Shares another person's address.", decided_by: "t" });
    const [n] = notices("l1");
    expect(n).toMatchObject({ title: "We hid a post you wrote on a group board", url: "/legal#moderation" });
    const [mail] = mailTo("l1@x.com");
    for (const part of ["We have hidden a post you wrote on a group board", "Reason given: Shares another person", "may be unlawful content", "made by a person", "appeal", `Reference: ${row.id}`]) expect(mail.text).toContain(part);
    expect(mail.text).not.toContain("a post that should not stay up"); // never quotes the removed text
    for (const other of ["Charan", "l2@x.com", "Harjit Teacher", "t@x.com"]) expect(mail.text).not.toContain(other);
    const ev = sql.prepare("SELECT action FROM events WHERE action='group_post_hidden'").all();
    expect(ev).toHaveLength(1);
  });
  it("hiding again records nothing more; another course's teacher and learners are refused", async () => {
    const { postId } = await boardWithPosts();
    await P(groups.onRequestPost, "st", { action: "hide_post", postId, ground: "terms" });
    await P(groups.onRequestPost, "st", { action: "hide_post", postId, ground: "terms" });
    expect(decisions()).toHaveLength(1);
    expect((await P(groups.onRequestPost, "st2", { action: "hide_post", postId, ground: "terms" })).status).toBe(403);
    expect((await P(groups.onRequestPost, "s2", { action: "hide_post", postId, ground: "terms" })).status).toBe(403);
    expect((await P(groups.onRequestPost, "st", { action: "hide_post", postId: "nope", ground: "terms" })).status).toBe(404);
  });
  it("the column is added on first use to a database made before migration 0038", async () => {
    const old = new DatabaseSync(":memory:");
    old.exec(schema.replace(/, hidden INTEGER NOT NULL DEFAULT 0\); -- hidden: migrations\/0038/, ");"));
    expect((old.prepare("PRAGMA table_info(group_posts)").all() as any[]).some((c) => c.name === "hidden")).toBe(false);
    const db = { prepare: (q: string) => { let a: any[] = []; const st = { bind(...v: any[]) { a = v; return st; }, async run() { old.prepare(q).run(...a); return { success: true, meta: { changes: 0 } }; }, async first() { return (old.prepare(q).get(...a) as any) || null; }, async all() { return { results: old.prepare(q).all(...a) }; } }; return st; } };
    await groups.ensureGroups({ DB: db });
    expect((old.prepare("PRAGMA table_info(group_posts)").all() as any[]).some((c) => c.name === "hidden")).toBe(true);
  });
});

describe("4. the migration, the UI and the legal page", () => {
  it("migration 0038 is additive", () => {
    const m = readFileSync("migrations/0038_moderation_course_peer_group.sql", "utf8");
    const statements = m.split("\n").filter((l) => l.trim() && !l.trim().startsWith("--"));
    expect(statements).toEqual(["ALTER TABLE group_posts ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;"]);
  });
  it("every moderator screen asks for the reason category", () => {
    const review = readFileSync("web/src/pages/review.astro", "utf8");
    expect(review).toContain('name="review-ground" value="terms"');
    expect(review).toContain('name="review-ground" value="illegal"');
    expect(review).toMatch(/JSON\.stringify\(\{ id, decision, notes, ground \}\)/);
    const tools = readFileSync("web/src/pages/course-tools.astro", "utf8");
    expect(tools).toContain("import { askModerationReason } from '../lib/moderation-reason';");
    expect(tools).toMatch(/action: 'hide', reviewId: b\.dataset\.prHide, ground: why\.ground, reason: why\.reason/);
    expect(tools).toMatch(/action: 'hide_post', postId: b\.dataset\.gpHide, ground: why\.ground, reason: why\.reason/);
    const dlg = readFileSync("web/src/lib/moderation-reason.ts", "utf8");
    expect(dlg).toContain('value="terms" required');
    expect(dlg).toContain("They are not told who reported it.");
    for (const f of ["web/src/lib/moderation-reason.ts", "functions/api/_moderation.js"]) expect(readFileSync(f, "utf8")).not.toMatch(/—/);
  });
  it("the legal page says course send-backs, group boards and peer reviews get the same notice, in English and Panjabi", () => {
    const legal = readFileSync("site/legal.html", "utf8");
    const main = legal.slice(legal.indexOf("<main"), legal.indexOf("</main>"));
    const pa = main.indexOf('<section id="pa"');
    const english = main.slice(0, pa), panjabi = main.slice(pa);
    expect(english).toContain("hide posts in the forums and group boards of their own courses, hide peer reviews written there");
    expect(english).toContain("If a reviewer sends back a course you sent for review, we tell you the same things.");
    expect(panjabi).toContain("ਗਰੁੱਪ ਬੋਰਡਾਂ");
    expect(panjabi).toContain("ਜੇ ਕੋਈ ਸਮੀਖਿਅਕ ਤੁਹਾਡਾ ਸਮੀਖਿਆ ਲਈ ਭੇਜਿਆ ਕੋਰਸ ਵਾਪਸ ਭੇਜਦਾ ਹੈ");
  });
});
