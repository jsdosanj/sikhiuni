import { json, getUser, newId, logEvent } from "./_lib.js";
import { recordTrap } from "./_honeypot.js";

// POST /api/contact { name, email, topic, message, hp_trap_x? }
// POST /api/contact { topic: "report", url, category, message, goodFaith: true, name?, email?, hp_trap_x? }
//
// The public "Contact us" form (/contact). Every message is stored first (the
// shared `feedback` table, category "contact:<topic>", so it also shows in the
// admin feedback queue) and then emailed to akaal@sikhi.io with the sender as
// reply-to, so the team can answer straight from their inbox.
//
// Reports of illegal or harmful content (topic "report") use the same form and need
// no account (Digital Services Act Art. 16 notice and action; Online Safety Act
// reporting; India IT Rules grievance route). A report carries the exact address of
// the content, a category, an explanation and a statement that it is made in good
// faith. Name and email are asked for so we can reply, and are optional only for a
// report of child sexual abuse material (DSA Art. 16(2)(c)). Reports are stored as
// "report:<category>" and the email subject says when a short legal clock applies.
//
// Mail: CONTACT_RESEND_API_KEY (the sikhi.io account, sends as akaal@sikhi.io) is
// preferred, exactly like /api/feedback; if only the site's RESEND_API_KEY is set,
// it sends from MAIL_FROM on that account. The caller is told whether the email
// went out, so the page never claims "sent" when it wasn't.
//
// Abuse: a hidden honeypot field (HONEYPOT_FIELD, a deliberately non-semantic name
// that browser autofill never fills), length caps, and a per-IP limit in worker.js
// RATE_LIMITS.
export const HONEYPOT_FIELD = "hp_trap_x";
const TOPICS = new Set(["general", "account", "courses", "certificates", "partnerships", "technical", "accessibility", "complaint", "report", "other"]);

// Kinds of content a report can be about. `urgent` marks the short clocks: India IT
// Rules 2021 (2 hours for intimate images and impersonation) and the CSEA procedure
// (docs/compliance/csea-reporting-procedure.md).
export const REPORT_CATEGORIES = {
  child_sexual_abuse: { label: "Child sexual abuse or exploitation", urgent: true },
  intimate_image: { label: "Intimate image shared without consent", urgent: true },
  impersonation: { label: "Impersonation of a real person", urgent: true },
  terrorism: { label: "Terrorism or violent extremism", urgent: true },
  suicide_self_harm: { label: "Encouraging or assisting suicide or self-harm", urgent: true },
  threats_violence: { label: "Threats or incitement to violence", urgent: false },
  hate: { label: "Hate against a group or person", urgent: false },
  harassment: { label: "Harassment, stalking or abuse", urgent: false },
  fraud: { label: "Fraud or scams", urgent: false },
  privacy: { label: "Someone's personal information shared without their agreement", urgent: false },
  drugs_weapons: { label: "Sale of drugs, weapons or other illegal goods", urgent: false },
  copyright: { label: "Copyright or other intellectual property", urgent: false },
  other_illegal: { label: "Other content that may be unlawful", urgent: false },
  terms: { label: "Breaks the site rules but may not be unlawful", urgent: false },
};
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const oneLine = (s) => String(s).replace(/[\r\n]+/g, " ").trim();

export async function ensureTable(env) {
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS feedback (" +
    "id TEXT PRIMARY KEY, user_id TEXT, email TEXT, course_id TEXT, " +
    "category TEXT, message TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'new', created_at INTEGER NOT NULL)"
  ).run();
}

export async function onRequestPost(context) {
  const { request, env } = context;
  let b; try { b = await request.json(); } catch { return json({ error: "bad request" }, 400); }
  // Honeypot: real visitors never see or fill this field. Pretend success so bots
  // learn nothing, store and send nothing, and record a low-severity trap off the
  // response path.
  if (b && typeof b[HONEYPOT_FIELD] === "string" && b[HONEYPOT_FIELD].trim()) {
    const trap = recordTrap(env, request, { severity: "low", kind: "hidden_field", path: "/api/contact" });
    if (context.waitUntil) context.waitUntil(trap); else trap.catch(() => {});
    return json({ ok: true, notified: true });
  }

  const name = oneLine(typeof b?.name === "string" ? b.name : "").slice(0, 120);
  const email = String(typeof b?.email === "string" ? b.email : "").trim().toLowerCase().slice(0, 200);
  const topic = TOPICS.has(b?.topic) ? b.topic : "general";
  const message = String(typeof b?.message === "string" ? b.message : "").trim().slice(0, 5000);
  const isReport = topic === "report";
  const category = isReport && typeof b?.category === "string" && Object.hasOwn(REPORT_CATEGORIES, b.category) ? b.category : null;
  const url = isReport ? oneLine(typeof b?.url === "string" ? b.url : "").slice(0, 1000) : "";
  // Name and email may be left out only for a report of child sexual abuse material.
  const anonymousAllowed = category === "child_sexual_abuse";
  if (isReport) {
    if (!category) return json({ error: "Please choose what kind of content you are reporting.", field: "category" }, 400);
    if (!url) return json({ error: "Please give the address (URL) of the content, or say where on the site it is.", field: "url" }, 400);
    if (b.goodFaith !== true) return json({ error: "Please confirm that your report is accurate and made in good faith.", field: "goodFaith" }, 400);
  }
  if (!name && !anonymousAllowed) return json({ error: "Please tell us your name.", field: "name" }, 400);
  if (!(anonymousAllowed && !email) && !EMAIL_RE.test(email)) return json({ error: "Please enter a valid email so we can reply.", field: "email" }, 400);
  if (message.length < 10) return json({ error: isReport ? "Please explain why the content should be removed (at least 10 characters)." : "Please write a little more so we can help (at least 10 characters).", field: "message" }, 400);

  const user = await getUser(env, request).catch(() => null);
  await ensureTable(env);
  const id = newId();
  const fromLine = name || "(not given)";
  const stored = isReport
    ? `REPORT: ${REPORT_CATEGORIES[category].label}\nURL: ${url}\nFrom: ${fromLine}\nGood-faith statement: confirmed\n\n${message}`
    : `From: ${name}\n\n${message}`;
  await env.DB.prepare(
    "INSERT INTO feedback (id, user_id, email, course_id, category, message, status, created_at) VALUES (?,?,?,?,?,?, 'new', ?)"
  ).bind(id, user ? user.id : null, email || null, null, isReport ? "report:" + category : "contact:" + topic, stored, Date.now()).run();
  if (user) await logEvent(env, user, isReport ? "content_report_submitted" : "contact_submitted", null, isReport ? "category=" + category : "topic=" + topic);

  const key = env.CONTACT_RESEND_API_KEY || env.RESEND_API_KEY;
  const from = env.CONTACT_RESEND_API_KEY ? "Sikhi University <akaal@sikhi.io>" : (env.MAIL_FROM || "Sikhi University <login@sikhiuni.com>");
  let notified = false;
  if (key) {
    try {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          from,
          to: ["akaal@sikhi.io"],
          ...(email ? { reply_to: email } : {}),
          subject: (isReport
            ? `${REPORT_CATEGORIES[category].urgent ? "URGENT " : ""}SikhiUni content report (${category}): ${url}`
            : `SikhiUni contact (${topic}): ${name}`).slice(0, 180),
          text: isReport
            ? `Content report. Acknowledge within 24 hours and decide promptly (see docs/compliance/osa-risk-assessment.md and csea-reporting-procedure.md).\n` +
              `Category: ${REPORT_CATEGORIES[category].label}\nURL: ${url}\nName: ${fromLine}\nEmail: ${email || "(not given)"}\nGood-faith statement: confirmed\n` +
              `Signed-in account: ${user ? user.email || user.id : "no"}\nReference: ${id}\n\n${message}`
            : `Name: ${name}\nEmail: ${email}\nTopic: ${topic}\nSigned-in account: ${user ? user.email || user.id : "no"}\nReference: ${id}\n\n${message}`,
        }),
        signal: AbortSignal.timeout(8000),
      });
      notified = res.ok;
      if (!res.ok) console.error("contact_email_refused", res.status, (await res.text().catch(() => "")).slice(0, 300));
    } catch (e) { console.error("contact_email_failed", e && e.message); }
  } else {
    console.warn("contact_email_not_configured");
  }
  // Stored either way; `notified` lets the page say honestly whether the email went out.
  return json({ ok: true, notified, reference: id });
}
