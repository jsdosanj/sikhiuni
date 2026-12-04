// Privacy controls added on 2 December 2026, run against the real handlers on the full
// schema (schema.sql in node:sqlite), so the SQL itself is exercised:
//   1. activity timer switch and history delete
//   2. sign-in log entries keep an account id or a keyed hash, and erasure redacts without
//      breaking the audit hash chain
//   3. bounded purge of expired sign-up, reset, age-step and used-token rows
//   4. sign-up answers the same for a registered address (per-address limit kept)
//   5. review-board members open only files of drafts in review
//   6. explicit consent for course records (enrol, cohort, progress, quiz, programme)
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { onRequestGet as settingsGet, onRequestPost as settingsPost } from "../functions/api/activity/settings.js";
import { onRequestPost as heartbeatPost } from "../functions/api/activity/heartbeat.js";
import { onRequestGet as meGet } from "../functions/api/me.js";
import { onRequestPost as loginPost } from "../functions/api/auth/login.js";
import { onRequestPost as deletePost } from "../functions/api/account/delete.js";
import { onRequestPost as registerStart, REGISTER_PER_ADDRESS_LIMIT } from "../functions/api/auth/register-start.js";
import { onRequestGet as enrollGet, onRequestPost as enrollPost } from "../functions/api/enrollments.js";
import { onRequestPost as progressPost } from "../functions/api/progress.js";
import { onRequestPost as quizPost } from "../functions/api/quiz.js";
import { canAccessAsset } from "../functions/api/_asset-access.js";
import { identifierRef, redactIdentifiers, verifyChain, rowHash } from "../functions/api/_audit.js";
import { expiredRowPurges, EXPIRED_ROW_PURGES } from "../functions/api/_purge.js";
import { ENROLMENT_CONSENT_TEXT, ENROLMENT_CONSENT_VERSION, ASK_EXISTING_ENROLMENTS } from "../functions/api/_course-consent.js";
import { ENROLMENT_CONSENT_TEXT as CLIENT_CONSENT_TEXT } from "../web/src/lib/course-consent";
import { shouldTrack } from "../web/src/lib/activity-tracker";
import { QUIZ_KEYS } from "../functions/api/_quiz-keys.js";

const schema = readFileSync("schema.sql", "utf8");
const CATALOGUE_COURSE = "ten-gurus"; // a real Sikhi University catalogue course (QUIZ_KEYS)

function makeEnv(extra: Record<string, any> = {}) {
  const sql = new DatabaseSync(":memory:");
  sql.exec(schema);
  const stmt = (q: string) => {
    let args: any[] = [];
    const st = {
      bind(...v: any[]) { args = v; return st; },
      async run() { const r = sql.prepare(q).run(...args); return { success: true, meta: { changes: Number(r.changes) } }; },
      async first() { return (sql.prepare(q).get(...args) as any) || null; },
      async all() { return { results: sql.prepare(q).all(...args) }; },
    };
    return st;
  };
  const DB = {
    prepare: stmt,
    async batch(list: any[]) {
      sql.exec("BEGIN");
      try { const out = []; for (const s of list) out.push(await s.run()); sql.exec("COMMIT"); return out; }
      catch (e) { sql.exec("ROLLBACK"); throw e; }
    },
  };
  const now = Date.now();
  sql.exec(`
    INSERT INTO users (id, email, username, name, role, created_at) VALUES ('u1','u1@x.com','learner1','One','learner',${now});
    INSERT INTO sessions (id, user_id, expires_at, mfa_ok) VALUES ('s1','u1',${now + 1e7},1);
    -- u1 is an older account that has confirmed the age rule (account/age-rule.js, H1).
    INSERT INTO age_confirmations (user_id, floor, confirmed_at, age_rule_country) VALUES ('u1',16,${now},'default');
  `);
  return { sql, env: { DB, MEDIA: { delete: async () => {} }, ADMIN_EMAILS: "", ...extra } as any };
}
const req = (path: string, body?: any, cookie = "su_session=s1") => new Request("https://sikhiuni.com" + path, body !== undefined
  ? { method: "POST", body: JSON.stringify(body), headers: { cookie, "content-type": "application/json" } }
  : { headers: { cookie } });
const count = (sql: DatabaseSync, q: string) => (sql.prepare(q).get() as any).n as number;

describe("1. activity timer switch", () => {
  it("is on by default, records beats, and the page script runs", async () => {
    const { sql, env } = makeEnv();
    expect(await (await settingsGet({ request: req("/api/activity/settings"), env } as any)).json()).toEqual({ enabled: true });
    await heartbeatPost({ request: req("/api/activity/heartbeat", { activeSeconds: 60 }), env } as any);
    expect(count(sql, "SELECT SUM(active_seconds) AS n FROM daily_activity WHERE user_id='u1'")).toBe(60);
    const me = await (await meGet({ request: req("/api/me"), env } as any)).json();
    expect(me.user.activityTimer).toBe(true);
    expect(shouldTrack(me)).toBe(true);
  });

  it("switched off: the server stores nothing, says so, and the page script does not start", async () => {
    const { sql, env } = makeEnv();
    const off = await settingsPost({ request: req("/api/activity/settings", { enabled: false }), env } as any);
    expect(await off.json()).toEqual({ ok: true, enabled: false });
    const beat = await (await heartbeatPost({ request: req("/api/activity/heartbeat", { activeSeconds: 60 }), env } as any)).json();
    expect(beat).toEqual({ ok: true, recorded: false, timer: "off" });
    expect(count(sql, "SELECT COUNT(*) AS n FROM daily_activity")).toBe(0);
    const me = await (await meGet({ request: req("/api/me"), env } as any)).json();
    expect(me.user.activityTimer).toBe(false);
    expect(shouldTrack(me)).toBe(false);
    expect(shouldTrack({ user: null })).toBe(false);
  });

  it("deletes the stored day totals on request, and refuses anything but a boolean", async () => {
    const { sql, env } = makeEnv();
    sql.exec("INSERT INTO daily_activity VALUES ('u1','2026-11-30',300), ('u1','2026-12-01',900)");
    const res = await (await settingsPost({ request: req("/api/activity/settings", { action: "delete" }), env } as any)).json();
    expect(res).toEqual({ ok: true, deleted: 2 });
    expect(count(sql, "SELECT COUNT(*) AS n FROM daily_activity")).toBe(0);
    expect((await settingsPost({ request: req("/api/activity/settings", { enabled: "no" }), env } as any)).status).toBe(400);
    expect((await settingsPost({ request: req("/api/activity/settings", { enabled: false }, ""), env } as any)).status).toBe(401);
  });
});

describe("2. sign-in log identifiers", () => {
  it("a failed sign-in with no account stores a keyed hash, never the typed address", async () => {
    const { sql, env } = makeEnv({ AUDIT_ID_SALT: "test-salt" });
    const res = await loginPost({ request: req("/api/auth/login", { identifier: "Stranger@Example.com", password: "wrong-password-1" }, ""), env } as any);
    expect(res.status).toBe(401);
    const row = sql.prepare("SELECT target FROM events WHERE action='login_failed'").get() as any;
    expect(row.target).toBe(await identifierRef(env, "stranger@example.com"));
    expect(row.target).toMatch(/^idh:[0-9a-f]{32}$/);
    expect(JSON.stringify(sql.prepare("SELECT * FROM events").all())).not.toContain("stranger@example.com");
    // The hash is keyed: a different salt gives a different reference.
    expect(await identifierRef({ AUDIT_ID_SALT: "other" }, "stranger@example.com")).not.toBe(row.target);
  });

  it("a failed sign-in for a real account stores its id, not the email or username typed", async () => {
    const { sql, env } = makeEnv();
    await loginPost({ request: req("/api/auth/login", { identifier: "learner1", password: "wrong-password-1" }, ""), env } as any);
    const row = sql.prepare("SELECT target, subject_user_id FROM events WHERE action='login_failed'").get() as any;
    expect(row).toEqual({ target: "u1", subject_user_id: "u1" });
  });

  it("account deletion redacts old rows that hold the email/username, nulls network details, and keeps the chain verifiable", async () => {
    const { sql, env } = makeEnv();
    // Two old-style rows written through the real hash chain, holding the typed email and username.
    const { logEvent } = await import("../functions/api/_lib.js");
    const ctx = new Request("https://sikhiuni.com/", { headers: { "CF-Connecting-IP": "203.0.113.9", "User-Agent": "UA" } });
    await logEvent({ ...env, AUDIT_REQUEST: ctx }, { id: "u1", role: "learner" }, "login", "u1@x.com", "password");
    await logEvent({ ...env, AUDIT_REQUEST: ctx }, null, "login_failed", "learner1", "bad_credentials", { subject: "u1" });
    await logEvent({ ...env, AUDIT_REQUEST: ctx }, null, "rate_limited", "/api/x", null);
    expect((await verifyChain(env.DB)).broken).toEqual([]);

    const r = await deletePost({ request: req("/api/account/delete", { confirm: "DELETE" }), env } as any);
    // 202: the sister sites are not reachable here (family deletion); the local erasure is done.
    expect([200, 202]).toContain(r.status);
    const rows = sql.prepare("SELECT action, target, ip, ua, country, redacted_at FROM events ORDER BY ts").all() as any[];
    expect(JSON.stringify(rows)).not.toMatch(/u1@x\.com|learner1/);
    const redacted = rows.filter((x) => x.redacted_at);
    expect(redacted.map((x) => x.action).sort()).toEqual(["login", "login_failed"]);
    expect(rows.filter((x) => x.action !== "rate_limited").every((x) => x.ip === null && x.ua === null)).toBe(true);
    // Someone else's row keeps its network details.
    expect(rows.find((x) => x.action === "rate_limited").ip).toBe("203.0.113.9");
    // The chain still verifies: redacted rows keep their stored hash, so links resolve.
    expect((await verifyChain(env.DB)).broken).toEqual([]);
  });

  it("verifyChain still catches tampering with a row that was not redacted", async () => {
    const { sql, env } = makeEnv();
    const { logEvent } = await import("../functions/api/_lib.js");
    await logEvent(env, { id: "u1", role: "learner" }, "login", "u1", "password");
    sql.exec("UPDATE events SET detail='forged'");
    expect((await verifyChain(env.DB)).broken).toHaveLength(1);
    expect(typeof rowHash).toBe("function");
  });

  it("redactIdentifiers with nothing to match changes nothing", async () => {
    const { env } = makeEnv();
    expect(await redactIdentifiers(env.DB, env, { userId: null, email: "", username: "" })).toEqual({ network: 0, redacted: 0 });
  });
});

describe("3. purge of expired rows", () => {
  it("covers the expired-row tables (including the honeypot tables) and is bounded", () => {
    expect(EXPIRED_ROW_PURGES.map(([t]) => t).sort()).toEqual(["honeypot_blocks", "honeypot_events", "password_reset_codes", "pending_age_checks", "pending_registrations", "used_sso_tokens"]);
    for (const [, q] of expiredRowPurges(Date.now())) expect(q).toMatch(/LIMIT \d+\)$/);
    expect(readFileSync("worker.js", "utf8")).toContain("...expiredRowPurges(nowMs)");
    expect(readFileSync("wrangler.toml", "utf8")).toMatch(/crons = \["0 16 \* \* \*"\]/);
  });

  it("deletes only expired rows (used sikhi.io tokens after a day)", async () => {
    const { sql, env } = makeEnv();
    const now = Date.now();
    sql.exec(`
      CREATE TABLE IF NOT EXISTS used_sso_tokens (token_hash TEXT PRIMARY KEY, used_at INTEGER NOT NULL);
      INSERT INTO pending_registrations (rsid, email, username, code, attempts, marketing, expires_at, created_at) VALUES ('r-old','a@x.com','a','123456',0,0,${now - 1000},${now - 1e6}), ('r-new','b@x.com','b','123456',0,0,${now + 1e6},${now});
      INSERT INTO password_reset_codes (psid, user_id, code, attempts, verified, expires_at, created_at) VALUES ('p-old','u1','1',0,0,${now - 1},${now - 1e6}), ('p-new','u1','2',0,0,${now + 1e6},${now});
      INSERT INTO pending_age_checks (ticket, email, source, expires_at, created_at) VALUES ('t-old','a@x.com','sso',${now - 1},${now - 1e6}), ('t-new','b@x.com','sso',${now + 1e6},${now});
      INSERT INTO used_sso_tokens VALUES ('old',${now - 2 * 86400000}), ('recent',${now - 3600000});
    `);
    for (const [, q, cutoff] of expiredRowPurges(now)) await env.DB.prepare(q).bind(cutoff).run();
    expect(sql.prepare("SELECT rsid FROM pending_registrations").all()).toEqual([{ rsid: "r-new" }]);
    expect(sql.prepare("SELECT psid FROM password_reset_codes").all()).toEqual([{ psid: "p-new" }]);
    expect(sql.prepare("SELECT ticket FROM pending_age_checks").all()).toEqual([{ ticket: "t-new" }]);
    expect(sql.prepare("SELECT token_hash FROM used_sso_tokens").all()).toEqual([{ token_hash: "recent" }]);
  });
});

describe("4. sign-up does not reveal a registered address", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => { fetchMock = vi.fn(async () => new Response("{}", { status: 200 })); vi.stubGlobal("fetch", fetchMock); });
  afterEach(() => { vi.unstubAllGlobals(); });
  const start = (email: string, username: string) => new Request("https://sikhiuni.com/api/auth/register-start", {
    // country is required at the age step (3 December 2026); US keeps the floor at 16.
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, username, birthYear: 1990, birthMonth: 6, country: "US" }),
  });

  it("answers a registered and a new address identically", async () => {
    const { env } = makeEnv({ RESEND_API_KEY: "re_test" });
    const a = await registerStart({ request: start("u1@x.com", "someone1"), env } as any);
    const b = await registerStart({ request: start("new@x.com", "someone2"), env } as any);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    const [ja, jb] = [await a.json(), await b.json()];
    expect(Object.keys(ja).sort()).toEqual(Object.keys(jb).sort());
    expect(ja).not.toHaveProperty("code");
  });

  it("keeps a per-address limit, the same for registered and new addresses", async () => {
    for (const email of ["u1@x.com", "new@x.com"]) {
      const { env } = makeEnv();
      const statuses: number[] = [];
      for (let i = 0; i <= REGISTER_PER_ADDRESS_LIMIT; i++) statuses.push((await registerStart({ request: start(email, "user" + i), env } as any)).status);
      expect(statuses.slice(0, REGISTER_PER_ADDRESS_LIMIT).every((s) => s === 200)).toBe(true);
      expect(statuses[REGISTER_PER_ADDRESS_LIMIT]).toBe(429);
    }
  });
});

describe("5. review-board access to uploads", () => {
  function assetEnv() {
    const { sql, env } = makeEnv();
    const now = Date.now();
    sql.exec(`
      INSERT INTO users (id, email, username, role, created_at) VALUES ('rev','r@x.com','rev','learner',${now}), ('tch','t@x.com','tch','teacher',${now}), ('stu','s@x.com','stu','learner',${now});
      INSERT INTO user_flags VALUES ('rev','reviewer',NULL,${now});
      INSERT INTO course_teachers VALUES ('C','tch',${now});
      INSERT INTO assignments (id, course_id, teacher_id, title, instructions, created_at, updated_at) VALUES ('as1','C','tch','Essay','Write',${now},${now});
      INSERT INTO course_drafts (id, author_id, course_id, title, topic, level, meta, status, created_at, updated_at) VALUES
        ('d-review','tch','C2','T','x',100,'{}','in_review',${now},${now}),
        ('d-submitted','tch','C3','T','x',100,'{}','submitted',${now},${now}),
        ('d-private','tch','C4','T','x',100,'{}','draft',${now},${now}),
        ('d-live','tch','C5','T','x',100,'{}','published',${now},${now});
    `);
    return env;
  }
  const rev = { id: "rev", role: "learner" }, tch = { id: "tch", role: "teacher" }, stu = { id: "stu", role: "learner" }, admin = { id: "adm", role: "admin" };
  const media = (context: string, owner = "stu") => ({ owner_id: owner, context });

  it("a reviewer opens files of drafts in review, and nothing else", async () => {
    const env = assetEnv();
    expect(await canAccessAsset(env, rev, media("draft:d-review", "tch"))).toBe(true);
    expect(await canAccessAsset(env, rev, media("draft:d-submitted", "tch"))).toBe(true);
    expect(await canAccessAsset(env, rev, media("draft:d-private", "tch"))).toBe(false);
    expect(await canAccessAsset(env, rev, media("draft:d-live", "tch"))).toBe(false);
    expect(await canAccessAsset(env, rev, media("assignment:as1"))).toBe(false);
    expect(await canAccessAsset(env, rev, media("profile"))).toBe(false);
  });

  it("assignment files stay with the student, the course's teachers and admins", async () => {
    const env = assetEnv();
    expect(await canAccessAsset(env, stu, media("assignment:as1"))).toBe(true);
    expect(await canAccessAsset(env, tch, media("assignment:as1"))).toBe(true);
    expect(await canAccessAsset(env, admin, media("assignment:as1"))).toBe(true);
    expect(await canAccessAsset(env, { id: "other", role: "learner" }, media("assignment:as1"))).toBe(false);
  });
});

describe("6. explicit consent for course records", () => {
  it("the client shows exactly the sentence the server stores", () => {
    expect(CLIENT_CONSENT_TEXT).toBe(ENROLMENT_CONSENT_TEXT);
    expect(ENROLMENT_CONSENT_TEXT).not.toMatch(/—|!/);
    expect(ASK_EXISTING_ENROLMENTS).toBe(false);
    expect(Object.hasOwn(QUIZ_KEYS, CATALOGUE_COURSE)).toBe(true);
  });

  it("enrolling without the tick is refused; with it, the wording, version and time are stored", async () => {
    const { sql, env } = makeEnv();
    const no = await enrollPost({ request: req("/api/enrollments", { kind: "course", targetId: CATALOGUE_COURSE }), env } as any);
    expect(no.status).toBe(400);
    expect((await no.json()).code).toBe("consent_required");
    expect(count(sql, "SELECT COUNT(*) AS n FROM enrollments")).toBe(0);
    for (const consent of ["yes", 1, "true"]) {
      expect((await enrollPost({ request: req("/api/enrollments", { kind: "course", targetId: CATALOGUE_COURSE, consent }), env } as any)).status).toBe(400);
    }
    const yes = await enrollPost({ request: req("/api/enrollments", { kind: "course", targetId: CATALOGUE_COURSE, consent: true }), env } as any);
    expect(await yes.json()).toEqual({ ok: true, enrolled: true });
    const c = sql.prepare("SELECT * FROM course_consents").get() as any;
    expect(c).toMatchObject({ user_id: "u1", kind: "course", target_id: CATALOGUE_COURSE, wording: ENROLMENT_CONSENT_TEXT, version: ENROLMENT_CONSENT_VERSION });
    expect(c.consented_at).toBeGreaterThan(0);
    const list = await (await enrollGet({ request: req("/api/enrollments"), env } as any)).json();
    expect(list.enrollments[0].consent_at).toBe(c.consented_at);
    expect(list.consentText).toBe(ENROLMENT_CONSENT_TEXT);
  });

  it("progress and quiz results for a catalogue course are kept only with consent", async () => {
    const { sql, env } = makeEnv();
    const p = await progressPost({ request: req("/api/progress", { courseId: CATALOGUE_COURSE, lessonId: 0, completed: true }), env } as any);
    expect(p.status).toBe(409);
    expect((await p.json()).code).toBe("consent_required");
    const q = await (await quizPost({ request: req("/api/quiz", { courseId: CATALOGUE_COURSE, answers: QUIZ_KEYS[CATALOGUE_COURSE] }), env } as any)).json();
    expect(q).toMatchObject({ passed: true, saved: false, code: "consent_required" });
    expect(count(sql, "SELECT COUNT(*) AS n FROM progress")).toBe(0);

    await enrollPost({ request: req("/api/enrollments", { kind: "course", targetId: CATALOGUE_COURSE, consent: true }), env } as any);
    expect((await progressPost({ request: req("/api/progress", { courseId: CATALOGUE_COURSE, lessonId: 0, completed: true }), env } as any)).status).toBe(200);
    expect(count(sql, "SELECT COUNT(*) AS n FROM progress")).toBe(1);
  });

  it("a Technology track or unknown id is not a catalogue course and saves as before", async () => {
    const { env } = makeEnv();
    expect((await progressPost({ request: req("/api/progress", { courseId: "it-00-support", lessonId: 1, completed: true }), env } as any)).status).toBe(200);
  });

  it("enrolments and progress from before consent was asked carry on (ASK_EXISTING_ENROLMENTS off)", async () => {
    const { sql, env } = makeEnv();
    sql.exec(`INSERT INTO enrollments VALUES ('u1','course','${CATALOGUE_COURSE}',1)`);
    expect((await progressPost({ request: req("/api/progress", { courseId: CATALOGUE_COURSE, lessonId: 0, completed: true }), env } as any)).status).toBe(200);
  });

  it("leaving withdraws consent and deletes the enrolment and that course's progress", async () => {
    const { sql, env } = makeEnv();
    await enrollPost({ request: req("/api/enrollments", { kind: "course", targetId: CATALOGUE_COURSE, consent: true }), env } as any);
    await progressPost({ request: req("/api/progress", { courseId: CATALOGUE_COURSE, lessonId: 0, completed: true }), env } as any);
    sql.exec("INSERT INTO progress (user_id, course_id, done, updated_at) VALUES ('u1','other-course','[1]',1)");
    const out = await (await enrollPost({ request: req("/api/enrollments", { kind: "course", targetId: CATALOGUE_COURSE, action: "unenroll" }), env } as any)).json();
    expect(out).toEqual({ ok: true, enrolled: false });
    expect(count(sql, "SELECT COUNT(*) AS n FROM enrollments")).toBe(0);
    expect(count(sql, "SELECT COUNT(*) AS n FROM course_consents")).toBe(0);
    expect(sql.prepare("SELECT course_id FROM progress").all()).toEqual([{ course_id: "other-course" }]);
    expect((await progressPost({ request: req("/api/progress", { courseId: CATALOGUE_COURSE, lessonId: 0, completed: true }), env } as any)).status).toBe(409);
  });

  it("account deletion removes consents and the activity switch", async () => {
    const { sql, env } = makeEnv();
    await enrollPost({ request: req("/api/enrollments", { kind: "course", targetId: CATALOGUE_COURSE, consent: true }), env } as any);
    await settingsPost({ request: req("/api/activity/settings", { enabled: false }), env } as any);
    await deletePost({ request: req("/api/account/delete", { confirm: "DELETE" }), env } as any);
    expect(count(sql, "SELECT COUNT(*) AS n FROM course_consents")).toBe(0);
    expect(count(sql, "SELECT COUNT(*) AS n FROM activity_prefs")).toBe(0);
  });

  it("every page that enrols asks first", () => {
    expect(readFileSync("web/src/pages/course/[id].astro", "utf8")).toMatch(/askEnrolmentConsent\(\)[\s\S]*consent: next/);
    expect(readFileSync("web/src/pages/program/[id].astro", "utf8")).toMatch(/suAskEnrolmentConsent\(\)[\s\S]*consent: next/);
    expect(readFileSync("web/src/pages/cohorts.astro", "utf8")).toMatch(/askEnrolmentConsent\(\)[\s\S]*consent: true/);
    expect(readFileSync("web/src/lib/course-consent.ts", "utf8")).toMatch(/type="checkbox" id="su-consent-box"(?![^>]*checked)/);
  });
});
