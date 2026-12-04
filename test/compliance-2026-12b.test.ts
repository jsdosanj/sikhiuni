// December 2026 compliance gaps from the law tracker, run against the real handlers on
// the full schema (schema.sql in node:sqlite) where there is logic, and as text checks
// where there is only wording:
//   1. Children's Code defaults: new accounts start with the activity timer and messages
//      with classmates OFF; accounts made before keep their behaviour (no row = on)
//   2. messages between learners need both switches; teacher conversations do not
//   3. statement of reasons when a teacher or admin removes a post, an upload or a DM
//   4. the 90-day rules reminder (India IT Rules)
//   5. reply-to on outgoing email
//   6. notice wording, footer links, accessibility statement, OFL licence files
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { insertUserWithOptin } from "../functions/api/auth/_onboarding.js";
import { activityTimerOn, ACTIVITY_TIMER_DEFAULT } from "../functions/api/activity/_prefs.js";
import { peerDmsOn, PEER_DMS_NEW_ACCOUNT } from "../functions/api/_messaging.js";
import * as messages from "../functions/api/messages.js";
import { onRequestPost as moderatePost } from "../functions/api/discussions/moderate.js";
import { onRequestPost as uploadsPost } from "../functions/api/admin/uploads.js";
import * as reminder from "../functions/api/account/rules-reminder.js";
import { statementOfReasons, DEFAULT_REASON } from "../functions/api/_moderation.js";
import { sendEmail } from "../functions/api/_notify.js";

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
  // Accounts made before the change: no activity_prefs / dm_prefs rows.
  sql.exec(`
    INSERT INTO users (id, email, name, role, created_at) VALUES
      ('t','t@x.com','Teacher','teacher',0), ('t2','t2@x.com','Second Teacher','teacher',0), ('adm','a@x.com','Admin','admin',0),
      ('old1','old1@x.com','Baljit','learner',0), ('old2','old2@x.com','Charan','learner',0);
    INSERT INTO course_teachers VALUES ('C','t',0), ('C','t2',0);
    INSERT INTO enrollments VALUES ('old1','course','C',0), ('old2','course','C',0);
    -- Both older learners have since confirmed the age rule (account/age-rule.js, H1).
    INSERT INTO age_confirmations (user_id, floor, confirmed_at, age_rule_country) VALUES ('old1',16,0,'default'), ('old2',16,0,'default');
  `);
  for (const [sid, uid] of [["st", "t"], ["st2", "t2"], ["sadm", "adm"], ["so1", "old1"], ["so2", "old2"], ["sn", "new1"]])
    sql.prepare("INSERT INTO sessions (id, user_id, expires_at, mfa_ok) VALUES (?,?,?,1)").run(sid, uid, now + 1e7);
  return { DB: { prepare: stmt }, MEDIA: { delete: async () => {} }, RESEND_API_KEY: "k", ADMIN_EMAILS: "" };
}
const req = (sid: string, path: string, body?: any) => new Request("https://sikhiuni.com" + path, body === undefined
  ? { headers: { cookie: `su_session=${sid}` } }
  : { method: "POST", body: JSON.stringify(body), headers: { cookie: `su_session=${sid}`, "content-type": "application/json" } });
const P = async (h: any, sid: string, body: any) => { const r = await h({ request: req(sid, "/api/x", body), env }); return { status: r.status, body: await r.json() }; };
const G = async (h: any, sid: string, path: string) => { const r = await h({ request: req(sid, path), env }); return { status: r.status, body: await r.json() }; };

async function makeNewLearner() {
  await insertUserWithOptin(env, { id: "new1", email: "new1@x.com", name: "Amar", role: "learner", createdAt: Date.now(), marketing: false });
  sql.exec("INSERT INTO enrollments VALUES ('new1','course','C',0)");
  // Sign-up records the age rule before the account row (register-complete.js).
  sql.exec("INSERT INTO age_confirmations (user_id, floor, confirmed_at, age_rule_country) VALUES ('new1',16,0,'default')");
}

beforeEach(() => {
  env = makeEnv();
  sent = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: any) => { sent.push(JSON.parse(init.body)); return new Response("{}", { status: 200 }); }));
});
afterEach(() => vi.unstubAllGlobals());

describe("1. new accounts start with high-privacy defaults; existing accounts keep theirs", () => {
  it("the constants say off for new accounts", () => {
    expect(ACTIVITY_TIMER_DEFAULT).toBe(false);
    expect(PEER_DMS_NEW_ACCOUNT).toBe(0);
  });
  it("a new account has the timer and messages with classmates off, written as rows", async () => {
    await makeNewLearner();
    expect(await activityTimerOn(env, "new1")).toBe(false);
    expect(await peerDmsOn(env, "new1")).toBe(false);
    expect(sql.prepare("SELECT enabled FROM activity_prefs WHERE user_id='new1'").get()).toEqual({ enabled: 0 });
    expect(sql.prepare("SELECT peer_dms FROM dm_prefs WHERE user_id='new1'").get()).toEqual({ peer_dms: 0 });
  });
  it("an account made before the change (no rows) keeps both on once the age rule is confirmed, and has both off until then", async () => {
    expect(await activityTimerOn(env, "old1")).toBe(true);
    expect(await peerDmsOn(env, "old1")).toBe(true);
    sql.exec("DELETE FROM age_confirmations WHERE user_id='old1'");
    expect(await activityTimerOn(env, "old1")).toBe(false);
    expect(await peerDmsOn(env, "old1")).toBe(false);
  });
});

describe("2. messages between learners need both switches on", () => {
  beforeEach(makeNewLearner);
  const request = (from: string, to: string) => P(messages.onRequestPost, from, { action: "request", courseId: "C", toUserId: to, body: "Sat Sri Akal, shall we revise together?" });

  it("a new learner cannot start a conversation with a classmate, nor receive one", async () => {
    const out = await request("sn", "old1");
    expect(out.status).toBe(403);
    expect(out.body.error).toMatch(/Messages with classmates are off for your account/);
    const inbound = await request("so1", "new1");
    expect(inbound.status).toBe(403);
    expect(inbound.body.error).toBe("This person is not taking messages from classmates.");
  });
  it("teacher conversations keep working in both directions", async () => {
    expect((await request("st", "new1")).status).toBe(200);
    expect((await request("sn", "t2")).status).toBe(200);
  });
  it("the classmates list shows only teachers until the learner switches it on, and hides learners who have it off", async () => {
    const mine = await G(messages.onRequestGet, "sn", "/api/messages?classmates=C");
    expect(mine.body.classmates.map((c: any) => c.id).sort()).toEqual(["t", "t2"]);
    expect(mine.body.reason).toMatch(/only teachers are listed/);
    const theirs = await G(messages.onRequestGet, "so1", "/api/messages?classmates=C");
    expect(theirs.body.classmates.map((c: any) => c.id)).not.toContain("new1");
    const teacher = await G(messages.onRequestGet, "st", "/api/messages?classmates=C");
    expect(teacher.body.classmates.map((c: any) => c.id)).toContain("new1");
  });
  it("switching it on (an explicit choice) opens classmate messages; the inbox reports the setting", async () => {
    expect((await G(messages.onRequestGet, "sn", "/api/messages")).body.peerDms).toBe(false);
    expect((await P(messages.onRequestPost, "sn", { action: "set_peer_dms", enabled: "yes" })).status).toBe(400);
    expect((await P(messages.onRequestPost, "sn", { action: "set_peer_dms", enabled: true })).body).toEqual({ ok: true, peerDms: true });
    expect((await G(messages.onRequestGet, "sn", "/api/messages")).body.peerDms).toBe(true);
    expect((await request("sn", "old1")).status).toBe(200);
    expect(sql.prepare("SELECT COUNT(*) AS n FROM events WHERE action='peer_dms_on'").get()).toEqual({ n: 1 });
  });
  it("switching it off stops sending in an existing learner conversation", async () => {
    const r = await request("so1", "old2");
    await P(messages.onRequestPost, "so2", { action: "accept", conversationId: r.body.conversationId });
    expect((await P(messages.onRequestPost, "so1", { action: "send", conversationId: r.body.conversationId, body: "Hello again" })).status).toBe(200);
    await P(messages.onRequestPost, "so2", { action: "set_peer_dms", enabled: false });
    expect((await P(messages.onRequestPost, "so1", { action: "send", conversationId: r.body.conversationId, body: "Still there?" })).status).toBe(403);
  });
});

describe("3. statement of reasons when content is removed", () => {
  it("hiding a forum post records the decision and tells the author why, by notification and email", async () => {
    sql.exec("INSERT INTO discussions (id, course_id, user_id, name, message, created_at) VALUES ('d1','C','old1','Baljit','an unkind post',1)");
    const res = await P(moderatePost, "st", { id: "d1", action: "hide", reason: "Insults another learner by name." });
    expect(res.status).toBe(200);
    const row = sql.prepare("SELECT * FROM moderation_decisions").get() as any;
    expect(row).toMatchObject({ user_id: "old1", kind: "discussion", target: "d1", course_id: "C", ground: "terms", reason: "Insults another learner by name.", decided_by: "t" });
    const n = sql.prepare("SELECT kind, body, url FROM notifications WHERE user_id='old1'").get() as any;
    expect(n).toMatchObject({ kind: "moderation", url: "/legal#moderation" });
    expect(n.body).toContain("Insults another learner by name.");
    const mail = sent.find((m) => m.to[0] === "old1@x.com");
    expect(mail.text).toContain("Reason given: Insults another learner by name.");
    expect(mail.text).toContain("made by a person");
    expect(mail.text).toContain("appeal");
    expect(mail.text).toContain(`Reference: ${row.id}`);
    expect(mail.text).not.toContain("an unkind post"); // never quotes the removed text
    expect(mail.reply_to).toBe("akaal@sikhi.io");
  });
  it("a removal without a typed reason still gets the house reason; a teacher hiding their own post sends nothing", async () => {
    sql.exec("INSERT INTO discussions (id, course_id, user_id, name, message, created_at) VALUES ('d2','C','old2','Charan','x',1), ('d3','C','t','Teacher','y',1)");
    await P(moderatePost, "st", { id: "d2", action: "hide" });
    expect((sql.prepare("SELECT reason FROM moderation_decisions WHERE target='d2'").get() as any).reason).toBe(DEFAULT_REASON);
    await P(moderatePost, "st", { id: "d3", action: "hide" });
    expect(sql.prepare("SELECT COUNT(*) AS n FROM moderation_decisions WHERE target='d3'").get()).toEqual({ n: 0 });
    await P(moderatePost, "st", { id: "d2", action: "pin" });
    expect(sql.prepare("SELECT COUNT(*) AS n FROM moderation_decisions").get()).toEqual({ n: 1 });
  });
  it("rejecting an upload tells the uploader, with the ground when the moderator marks it unlawful", async () => {
    sql.exec("INSERT INTO media_objects (key, owner_id, kind, context, size, content_type, status, created_at) VALUES ('uploads/old1/a.pdf','old1','pdf','draft:x',3,'application/pdf','uploaded',1)");
    expect((await P(uploadsPost, "sadm", { key: "uploads/old1/a.pdf", action: "reject", reason: "Copyright material shared without permission.", ground: "illegal" })).status).toBe(200);
    expect(sql.prepare("SELECT kind, ground, reason FROM moderation_decisions").get()).toEqual({ kind: "upload", ground: "illegal", reason: "Copyright material shared without permission." });
    expect(sent.find((m) => m.to[0] === "old1@x.com").text).toContain("may be unlawful content");
  });
  it("hiding a reported direct message tells its sender", async () => {
    const r = await P(messages.onRequestPost, "so1", { action: "request", courseId: "C", toUserId: "old2", body: "an unwelcome message here" });
    const msg = sql.prepare("SELECT id FROM dm_messages").get() as any;
    await P(messages.onRequestPost, "so2", { action: "report", messageId: msg.id, reason: "unwelcome" });
    const rep = sql.prepare("SELECT id FROM dm_reports").get() as any;
    await P(messages.onRequestPost, "st", { action: "resolve", reportId: rep.id, hideMessage: true, reason: "Unwanted contact after being asked to stop." });
    expect(sql.prepare("SELECT user_id, kind, target FROM moderation_decisions").get()).toEqual({ user_id: "old1", kind: "message", target: msg.id });
    expect(r.status).toBe(200);
  });
  it("the notice text covers what, when, why, the ground, human decision and redress", () => {
    const t = statementOfReasons({ kind: "discussion", ground: "terms", reason: "R", decidedAt: 0, reference: "ref1" });
    for (const part of ["We have removed a post in a course forum", "When: ", "Reason given: R", "Terms of Service", "not made by an automated system", "Reference: ref1", "appeal", "court or the regulator"]) expect(t).toContain(part);
    expect(t).not.toMatch(/—|!/);
  });
});

describe("4. the 90-day reminder of the rules", () => {
  it("is due once, recorded when shown, then not due again for 90 days", async () => {
    expect((await G(reminder.onRequestGet, "so1", "/api/account/rules-reminder")).body).toEqual({ due: true });
    expect((await P(reminder.onRequestPost, "so1", {})).body).toEqual({ ok: true });
    expect((await G(reminder.onRequestGet, "so1", "/api/account/rules-reminder")).body).toEqual({ due: false });
    const day = 24 * 60 * 60 * 1000, now = Date.now();
    expect(reminder.reminderDue(now - 89 * day, now)).toBe(false);
    expect(reminder.reminderDue(now - 90 * day, now)).toBe(true);
    expect(reminder.reminderDue(null, now)).toBe(true);
    expect((await reminder.onRequestGet({ request: new Request("https://sikhiuni.com/api/account/rules-reminder"), env } as any)).status).toBe(401);
  });
  it("is wired: route, rate limit and the dashboard notice", () => {
    const worker = readFileSync("worker.js", "utf8");
    expect(worker).toContain('"/api/account/rules-reminder": { GET: rulesReminderGet, POST: rulesReminderPost }');
    expect(worker).toContain('"/api/account/rules-reminder": { limit:');
    const dash = readFileSync("web/src/pages/dashboard.astro", "utf8");
    expect(dash).toContain('id="rules-reminder"');
    expect(dash).toContain("/api/account/rules-reminder");
  });
});

describe("5. reply-to on outgoing email", () => {
  it("notification email names akaal@sikhi.io (login@sikhiuni.com has no mailbox), or REPLY_TO when set", async () => {
    await sendEmail(env, "x@y.z", "s", "t");
    expect(sent[0].reply_to).toBe("akaal@sikhi.io");
    await sendEmail({ ...env, REPLY_TO: "help@example.org" }, "x@y.z", "s", "t");
    expect(sent[1].reply_to).toBe("help@example.org");
  });
  it("every Resend send in the code sets a reply_to", () => {
    const files = ["functions/api/_notify.js", "functions/api/_audit.js", "functions/api/contact.js", "functions/api/feedback.js", "functions/api/certificates.js",
      "functions/api/auth/_onboarding.js", "functions/api/auth/register-start.js", "functions/api/auth/forgot-password.js"];
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      const sends = src.split("https://api.resend.com/emails").length - 1;
      const replies = (src.match(/reply_to/g) || []).length;
      expect(replies, f).toBeGreaterThanOrEqual(sends);
    }
  });
});

describe("6. notice wording, footer, accessibility statement and font licences", () => {
  const legal = readFileSync("site/legal.html", "utf8");
  const main = legal.slice(legal.indexOf("<main"), legal.indexOf("</main>"));
  const paStart = main.indexOf('<section id="pa"');
  const english = main.slice(0, paStart);
  const panjabi = main.slice(paStart);

  it("states the DSA points of contact and languages, in English and Panjabi", () => {
    expect(english).toContain("is <a href=\"mailto:akaal@sikhi.io\">akaal@sikhi.io</a>. You can write to us in English or Panjabi.");
    expect(panjabi).toContain("ਤੁਸੀਂ ਸਾਨੂੰ ਅੰਗਰੇਜ਼ੀ ਜਾਂ ਪੰਜਾਬੀ ਵਿੱਚ ਲਿਖ ਸਕਦੇ ਹੋ।");
  });
  it("names the Grievance Officer (India) with every timeline, in both languages", () => {
    const go = english.slice(english.indexOf('id="grievance-officer"'), english.indexOf('id="disclaimer"'));
    expect(go).toContain("the Grievance Officer of Selfless Services Ltd");
    expect(go).not.toContain("Jasvant");
    for (const t of ["within 24 hours", "within 7 days", "within 36 hours", "within 2 hours", "within 3 hours", "at most once every 90 days"]) expect(go).toContain(t);
    const pgo = panjabi.slice(panjabi.indexOf('id="pa-grievance-officer"'));
    for (const t of ["24 ਘੰਟਿਆਂ", "7 ਦਿਨਾਂ", "36 ਘੰਟਿਆਂ", "2 ਘੰਟਿਆਂ", "3 ਘੰਟਿਆਂ", "90 ਦਿਨਾਂ"]) expect(pgo).toContain(t);
  });
  it("sets out the complaints procedure with the 30-day acknowledgement and the regulators", () => {
    const c = english.slice(english.indexOf('id="complaints"'), english.indexOf('id="automated"'));
    expect(c).toContain("We acknowledge every complaint within 30 days");
    expect(c).toContain("Information Commission (ICO)");
    expect(c).toContain("FDPIC");
    expect(english).not.toMatch(/complain to the UK Information Commissioner's Office/);
  });
  it.each(["rights-switzerland", "rights-vietnam", "rights-australia", "rights-new-zealand", "rights-canada", "rights-kenya", "rights-tanzania", "rights-mexico"])("has the regional row %s", (id) => {
    expect(english).toContain(`id="${id}"`);
  });
  it("Vietnam has its own row and authority; Mexico names the Secretaría Anticorrupción y Buen Gobierno", () => {
    expect(english).not.toContain("United Arab Emirates, Saudi Arabia and Vietnam");
    expect(english).toContain("Law 91/2025/QH15");
    expect(english).toContain("Secretaría Anticorrupción y Buen Gobierno");
    expect(panjabi).toContain("Secretaría Anticorrupción y Buen Gobierno");
  });
  it("has the Do Not Track sentence, the parental control tools notice and the indirect-collection paragraph", () => {
    expect(english).toContain("Do Not Track and Global Privacy Control signals do not change anything we do");
    expect(english).toContain("parental control tools are commercially available");
    expect(english).toContain("https://consumer.ftc.gov/articles/parental-controls");
    expect(english).toContain("we did not collect that information from you");
    expect(readFileSync("web/src/pages/login.astro", "utf8")).toContain("parental control tools that can limit access to material harmful to young people are commercially available");
  });
  it("describes moderation, the statement of reasons and appeals", () => {
    const m = english.slice(english.indexOf('id="moderation"'), english.indexOf('id="grievance-officer"'));
    for (const t of ["report form", "good faith", "made by a person", "We do not use AI to moderate content", "how to appeal", "within six months"]) expect(m).toContain(t);
  });
  it("links the report form, accessibility statement, grievance officer and complaints from the footer", () => {
    const footer = readFileSync("web/src/components/Footer.astro", "utf8");
    for (const href of ['href="/accessibility"', 'href="/contact?topic=report"', 'href="/legal#grievance-officer"', 'href="/legal#complaints"']) expect(footer).toContain(href);
    expect(english).toContain('href="accessibility.html"');
    expect(english).toContain('href="contact.html?topic=report"');
  });
  it("the accessibility statement targets WCAG 2.2 AA, lists known issues, says how to report, is dated and claims no conformance", () => {
    const page = readFileSync("web/src/pages/accessibility.astro", "utf8");
    expect(page).toContain("WCAG) 2.2 at level AA");
    expect(page).toContain("What we know may fall short");
    expect(page).toContain("/contact?topic=accessibility");
    expect(page).toMatch(/const prepared = '\d{1,2} \w+ 20\d\d';/);
    expect(page).toContain("We do not claim that the site meets WCAG 2.2 AA in full.");
    expect(page).not.toMatch(/\bcomplies\b|fully compliant|—|!/);
    expect(readFileSync("web/src/pages/sitemaps/pages.xml.ts", "utf8")).toContain("['/accessibility', '0.3']");
  });
  it("serves only OFL fonts: the Kingthings, IT Cathdra and Vintage College demo fonts are gone (2026-12-03)", () => {
    const fonts = readdirSync("web/public/fonts");
    expect(fonts.filter((f) => /kingthings|cathdra|vintagecollege/i.test(f))).toEqual([]);
    for (const f of fonts.filter((x) => /\.(woff2?|ttf|otf)$/i.test(x))) {
      expect(/^(notosansgur|notoserifgur|notonastaliqurdu|sourceserif4|archivo|ibmplexmono|inter|chakrapetch|jetbrainsmono|unifrakturmaguntia|jacquard24|pirataone)/.test(f), f).toBe(true);
    }
    const sources = [
      "web/public/fonts/fonts.css", "web/src/styles/global.css", "web/src/components/Nav.astro",
      "web/src/components/Footer.astro", "web/src/pages/login.astro", "functions/_email-templates.js",
    ];
    for (const p of sources) {
      const code = readFileSync(p, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
      expect(code, p).not.toMatch(/University Gothic|IT Cathdra|kingthings|cathdra|Vintage College/i);
    }
    expect(readFileSync("web/src/components/Nav.astro", "utf8")).toContain("font-family: 'Jacquard 24', serif");
    expect(readFileSync("web/src/styles/global.css", "utf8")).toContain('.su-nav .university-wordmark { font-family: "Jacquard 24"');
    const fontsCss = readFileSync("web/public/fonts/fonts.css", "utf8");
    expect(fontsCss).toContain("font-family:'Jacquard 24'");
    expect(fontsCss).toContain("font-family:'Pirata One'");
    expect(readFileSync("web/src/styles/global.css", "utf8")).toMatch(/body:not\(\[data-institute\]\) :is\(h1, h2[^)]*\)[^{]*\{\s*font-family: 'Pirata One'/);
  });
  it("the top menu shows the white silhouette crest; the top-left rail logo shows the original crest with a 0.5px white outline (owner, 2026-12-03)", () => {
    const nav = readFileSync("web/src/components/Nav.astro", "utf8");
    expect(nav).toContain("/assets/brand/menu-silhouette-2026.webp");
    expect(nav).not.toContain("/assets/brand/sikhiuni-crest-2026.webp");
    const rail = readFileSync("web/src/components/Rail.astro", "utf8");
    expect(rail).toContain("/assets/brand/sikhiuni-crest-2026.webp");
    expect(rail).not.toContain("/assets/brand/menu-silhouette-2026.webp");
    expect(readFileSync("web/src/styles/liquid.css", "utf8")).toMatch(/\.lq-rail-crest img \{[^}]*drop-shadow\(0\.5px 0 0 #fff\)/);
  });
  it("ships the OFL text, with the family's copyright line, beside every OFL font family", () => {
    const fonts = readdirSync("web/public/fonts");
    const families: Record<string, RegExp> = {
      NotoSansGurmukhi: /^notosansgur-/, NotoSerifGurmukhi: /^notoserifgur-/, NotoNastaliqUrdu: /^notonastaliqurdu-/,
      SourceSerif4: /^sourceserif4-/, Archivo: /^archivo-/, IBMPlexMono: /^ibmplexmono-/, Inter: /^inter-/,
      ChakraPetch: /^chakrapetch-/, JetBrainsMono: /^jetbrainsmono-/, UnifrakturMaguntia: /^unifrakturmaguntia/,
      "Jacquard-24": /^jacquard24-/, "Pirata-One": /^pirataone-/,
    };
    for (const [fam, re] of Object.entries(families)) {
      expect(fonts.some((f) => re.test(f)), fam).toBe(true);
      const p = `web/public/fonts/OFL-${fam}.txt`;
      expect(existsSync(p), p).toBe(true);
      const text = readFileSync(p, "utf8");
      expect(text).toMatch(/^Copyright/);
      expect(text).toContain("SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007");
    }
  });
});
