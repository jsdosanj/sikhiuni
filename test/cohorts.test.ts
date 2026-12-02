import { describe, it, expect } from "vitest";
import { onRequestGet, onRequestPost } from "../functions/api/cohorts.js";
import { mockEnv, req, LEARNER, TEACHER, ADMIN } from "./helpers";

const call = (fn: any, env: any, request: any) => fn({ request, env });

describe("GET /api/cohorts authz", () => {
  it("anonymous -> 403", async () => {
    const res = await call(onRequestGet, mockEnv({ user: null }), req({ url: "http://x/api/cohorts" }));
    expect(res.status).toBe(403);
  });
  it("learner -> 403", async () => {
    const res = await call(onRequestGet, mockEnv({ user: LEARNER }), req({ url: "http://x/api/cohorts", cookie: "s" }));
    expect(res.status).toBe(403);
  });
  it("teacher listing their cohorts -> 200", async () => {
    const env = mockEnv({ user: TEACHER, rows: [] });
    const res = await call(onRequestGet, env, req({ url: "http://x/api/cohorts", cookie: "s" }));
    expect(res.status).toBe(200);
    expect((await res.json()).cohorts).toEqual([]);
  });
  it("a learner-role user with a course_teachers assignment can also list cohorts -> 200", async () => {
    // course_teachers assignment is independent of users.role (an admin or even a
    // learner can be assigned as a course's teacher of record) — this must work
    // for cohort access exactly like it does for the teacher-role case above.
    const env = mockEnv({ user: LEARNER, ownsCourse: true, rows: [] });
    const res = await call(onRequestGet, env, req({ url: "http://x/api/cohorts", cookie: "s" }));
    expect(res.status).toBe(200);
  });
  it("teacher cannot view a roster they don't own -> 403", async () => {
    const env = mockEnv({ user: TEACHER, cohortById: { id: "c1", owner_id: "someone-else", course_id: "x" } });
    const res = await call(onRequestGet, env, req({ url: "http://x/api/cohorts?id=c1", cookie: "s" }));
    expect(res.status).toBe(403);
  });
  it("unknown cohort id -> 404", async () => {
    const env = mockEnv({ user: ADMIN, cohortById: null });
    const res = await call(onRequestGet, env, req({ url: "http://x/api/cohorts?id=nope", cookie: "s" }));
    expect(res.status).toBe(404);
  });
});

describe("POST /api/cohorts create", () => {
  it("learner cannot create -> 403", async () => {
    const res = await call(onRequestPost, mockEnv({ user: LEARNER }), req({ cookie: "s", body: { action: "create", courseId: "c", name: "n" } }));
    expect(res.status).toBe(403);
  });
  it("missing course/name -> 400", async () => {
    const res = await call(onRequestPost, mockEnv({ user: TEACHER }), req({ cookie: "s", body: { action: "create", courseId: "", name: "" } }));
    expect(res.status).toBe(400);
  });
  it("teacher who does not teach the course -> 403", async () => {
    const env = mockEnv({ user: TEACHER, ownsCourse: false });
    const res = await call(onRequestPost, env, req({ cookie: "s", body: { action: "create", courseId: "c", name: "Camp A" } }));
    expect(res.status).toBe(403);
  });
  it("teacher who teaches the course -> creates with an invite code", async () => {
    const env = mockEnv({ user: TEACHER, ownsCourse: true });
    const res = await call(onRequestPost, env, req({ cookie: "s", body: { action: "create", courseId: "c", name: "Camp A" } }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    // 10 characters from a 30-letter alphabet with no lookalikes (audit S5):
    // about 5.9 x 10^14 codes, against 16.7 million for the old 6 hex.
    expect(body.inviteCode).toMatch(/^[ABCDEFGHJKMNPQRSTVWXYZ2-9]{10}$/);
  });
  it("admin can create for any course", async () => {
    const env = mockEnv({ user: ADMIN, ownsCourse: false });
    const res = await call(onRequestPost, env, req({ cookie: "s", body: { action: "create", courseId: "c", name: "Camp" } }));
    expect(res.status).toBe(200);
  });
  it("a learner-role user assigned as that course's teacher can create a cohort for it", async () => {
    const env = mockEnv({ user: LEARNER, ownsCourse: true });
    const res = await call(onRequestPost, env, req({ cookie: "s", body: { action: "create", courseId: "c", name: "Camp A" } }));
    expect(res.status).toBe(200);
  });
});

describe("POST /api/cohorts join", () => {
  it("anonymous -> 401", async () => {
    const res = await call(onRequestPost, mockEnv({ user: null }), req({ body: { action: "join", code: "ABCDEF" } }));
    expect(res.status).toBe(401);
  });
  it("empty code -> 400", async () => {
    const res = await call(onRequestPost, mockEnv({ user: LEARNER }), req({ cookie: "s", body: { action: "join", code: "" } }));
    expect(res.status).toBe(400);
  });
  it("unknown code -> 404", async () => {
    const env = mockEnv({ user: LEARNER, cohortByCode: null });
    const res = await call(onRequestPost, env, req({ cookie: "s", body: { action: "join", code: "ZZZZZZ" } }));
    expect(res.status).toBe(404);
  });
  it("valid code without the consent tick -> 400 consent_required, nothing joined", async () => {
    const env = mockEnv({ user: LEARNER, cohortByCode: { id: "co1", course_id: "found-crs", name: "Camp A" } });
    const res = await call(onRequestPost, env, req({ cookie: "s", body: { action: "join", code: "ABCDEF" } }));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("consent_required");
  });
  it("valid code with consent -> joins and reports the course", async () => {
    const env = mockEnv({ user: LEARNER, cohortByCode: { id: "co1", course_id: "found-crs", name: "Camp A" } });
    const res = await call(onRequestPost, env, req({ cookie: "s", body: { action: "join", code: "ABCDEF", consent: true } }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.courseId).toBe("found-crs");
  });
  it("an existing 6-character code still works", async () => {
    const env = mockEnv({ user: LEARNER, cohortByCode: { id: "co1", course_id: "found-crs", name: "Camp A" } });
    const res = await call(onRequestPost, env, req({ cookie: "s", body: { action: "join", code: "a1b2c3", consent: true } }));
    expect(res.status).toBe(200);
  });
  it("each learner gets a limited number of join attempts an hour (audit S5)", async () => {
    const env: any = mockEnv({ user: LEARNER, cohortByCode: null });
    const counts = new Map<string, number>();
    const prepare = env.DB.prepare;
    env.DB.prepare = (sql: string) => {
      if (!/INSERT INTO rate_limits/.test(sql)) return prepare(sql);
      let key = "";
      const st: any = { bind: (...a: any[]) => { key = a[0]; return st; },
        first: async () => { counts.set(key, (counts.get(key) || 0) + 1); return { count: counts.get(key) }; },
        run: async () => ({ success: true }) };
      return st;
    };
    let last = 0;
    for (let i = 0; i < 21; i++) {
      last = (await call(onRequestPost, env, req({ cookie: "s", body: { action: "join", code: "ZZZZZZZZZZ" } }))).status;
    }
    expect(last).toBe(429);
    expect([...counts.keys()].some((k) => k.includes(LEARNER.id))).toBe(true);
  });
  it("unknown action -> 400", async () => {
    const res = await call(onRequestPost, mockEnv({ user: LEARNER }), req({ cookie: "s", body: { action: "wat" } }));
    expect(res.status).toBe(400);
  });
});
