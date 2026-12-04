// User controls audit, 4 December 2026 (H1): an account made before the age step
// has no age record. Its activity timer, messages from other learners and public
// teacher profile stay off until the holder confirms the age rule. No date of birth.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { activityTimerOn } from "../functions/api/activity/_prefs.js";
import { peerDmsOn } from "../functions/api/_messaging.js";
import { onRequestGet as ageRuleGet, onRequestPost as ageRulePost } from "../functions/api/account/age-rule.js";
import { onRequestPost as settingsPost } from "../functions/api/activity/settings.js";
import { onRequestGet as teachersGet } from "../functions/api/teachers.js";

const schema = readFileSync("schema.sql", "utf8");
function makeEnv() {
  const sql = new DatabaseSync(":memory:");
  sql.exec(schema);
  const DB = {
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
  };
  const now = Date.now();
  sql.exec(`
    INSERT INTO users (id, email, username, name, role, created_at) VALUES ('old','old@x.com','old1','Old','teacher',${now}), ('new','new@x.com','new1','New','learner',${now});
    INSERT INTO sessions (id, user_id, expires_at) VALUES ('so','old',${now + 1e7}), ('sn','new',${now + 1e7});
    INSERT INTO age_confirmations (user_id, floor, confirmed_at, age_rule_country) VALUES ('new',16,${now},'default');
    INSERT INTO teacher_profiles (user_id, slug, display_name, is_public, created_at, updated_at) VALUES ('old','old-teacher','Old Teacher',1,${now},${now});
  `);
  return { sql, env: { DB } as any };
}
const req = (sid: string, path: string, body?: any, country = "GB") => new Request("https://sikhiuni.com" + path, body === undefined
  ? { headers: { cookie: `su_session=${sid}`, "CF-IPCountry": country } }
  : { method: "POST", body: JSON.stringify(body), headers: { cookie: `su_session=${sid}`, "content-type": "application/json", "CF-IPCountry": country } });

describe("older accounts without an age record", () => {
  it("have the timer and classmate messages off, even with no saved choice", async () => {
    const { env, sql } = makeEnv();
    expect(await activityTimerOn(env, "old")).toBe(false);
    expect(await peerDmsOn(env, "old")).toBe(false);
    sql.exec("INSERT INTO activity_prefs VALUES ('old',1,0); INSERT INTO dm_prefs VALUES ('old',1,0);");
    expect(await activityTimerOn(env, "old")).toBe(false); // a stored "on" does not count until confirmed
    expect(await peerDmsOn(env, "old")).toBe(false);
    // An account with an age record keeps the old default (on) when it never chose.
    expect(await activityTimerOn(env, "new")).toBe(true);
  });

  it("cannot switch the timer on before confirming, and can after", async () => {
    const { env } = makeEnv();
    const r = await settingsPost({ request: req("so", "/api/activity/settings", { enabled: true }), env } as any);
    expect(r.status).toBe(409);
    expect((await r.json()).code).toBe("age_rule");
    expect((await settingsPost({ request: req("so", "/api/activity/settings", { enabled: false }), env } as any)).status).toBe(200);
  });

  it("hides a public teacher profile until confirmed", async () => {
    const { env } = makeEnv();
    const list = async () => (await (await teachersGet({ request: new Request("https://sikhiuni.com/api/teachers"), env } as any)).json()).teachers;
    expect(await list()).toEqual([]);
    expect((await teachersGet({ request: new Request("https://sikhiuni.com/api/teachers?slug=old-teacher"), env } as any)).status).toBe(404);
    await ageRulePost({ request: req("so", "/api/account/age-rule", { confirm: true, country: "GB" }), env } as any);
    expect((await list()).map((t: any) => t.slug)).toEqual(["old-teacher"]);
  });

  it("confirming records only the rule (no date of birth) and restores the old settings", async () => {
    const { env, sql } = makeEnv();
    expect(await (await ageRuleGet({ request: req("so", "/api/account/age-rule"), env } as any)).json()).toEqual({ confirmed: false });
    expect((await ageRulePost({ request: req("so", "/api/account/age-rule", { country: "GB" }), env } as any)).status).toBe(400);
    expect((await ageRulePost({ request: req("so", "/api/account/age-rule", { confirm: true }), env } as any)).status).toBe(400); // country needed
    const r = await ageRulePost({ request: req("so", "/api/account/age-rule", { confirm: true, country: "IN" }), env } as any);
    expect(await r.json()).toMatchObject({ ok: true, confirmed: true, floor: 18 });
    expect(sql.prepare("SELECT floor, age_rule_country FROM age_confirmations WHERE user_id='old'").get()).toEqual({ floor: 18, age_rule_country: "IN" });
    expect(await activityTimerOn(env, "old")).toBe(true);
    expect(await peerDmsOn(env, "old")).toBe(true);
  });

  it("saying they are younger keeps everything off and is logged, without deleting anything", async () => {
    const { env, sql } = makeEnv();
    const d = await (await ageRulePost({ request: req("so", "/api/account/age-rule", { under: true }), env } as any)).json();
    expect(d).toMatchObject({ ok: false, under: true });
    expect(await activityTimerOn(env, "old")).toBe(false);
    expect((sql.prepare("SELECT COUNT(*) AS n FROM users WHERE id='old'").get() as any).n).toBe(1);
    expect((sql.prepare("SELECT COUNT(*) AS n FROM events WHERE action='age_rule_declined'").get() as any).n).toBe(1);
  });

  it("the dashboard asks for the country, never a date of birth", () => {
    const dash = readFileSync("web/src/pages/dashboard.astro", "utf8");
    const box = dash.slice(dash.indexOf('id="age-rule"'), dash.indexOf('id="age-rule-msg"'));
    expect(box).toContain("age-rule-country");
    expect(box).not.toMatch(/birthMonth|birthYear|type="date"/);
    expect(readFileSync("worker.js", "utf8")).toContain('"/api/account/age-rule": { GET: ageRuleGet, POST: ageRulePost }');
  });
});
