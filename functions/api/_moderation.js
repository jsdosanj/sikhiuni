// Statement of reasons (Digital Services Act Art. 17; Online Safety Act complaints
// procedure). When a teacher or an administrator removes or hides something a person
// posted or uploaded, that person is told what was removed, why, on what ground,
// that a person (not an automated system) decided, and how to appeal.
//
// The decision is recorded in moderation_decisions (deleted with the affected
// person's account; included in their data export). The notice is an in-app
// notification plus an email. It is a service message, so it is sent whatever the
// person's notification choices are, and it never quotes the removed text.
import { schemaOnce } from "./_schema-once.js";
import { newId } from "./_lib.js";
import { ensureNotifications, sendEmail } from "./_notify.js";

export const MODERATION_KINDS = {
  discussion: "a post in a course forum",
  upload: "a file you uploaded",
  message: "a direct message you sent",
};
export const GROUNDS = ["terms", "illegal"];
export const DEFAULT_REASON = "It was reviewed by a moderator and found to break the acceptable use rules in our Terms of Service.";
export const APPEAL_ADDRESS = "akaal@sikhi.io";

export function ensureModeration(env) {
  return schemaOnce(env.DB, "moderation_decisions", () => env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS moderation_decisions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL, target TEXT, course_id TEXT, " +
    "ground TEXT NOT NULL, reason TEXT NOT NULL, decided_by TEXT, decided_at INTEGER NOT NULL)"
  ).run());
}

/** Moderator's reason, cleaned; the house default when none was given. */
export function cleanReason(raw) {
  const r = String(raw == null ? "" : raw).replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 1000);
  return r || DEFAULT_REASON;
}

/** The notice text. Pure, so it can be tested and quoted in the legal page. */
export function statementOfReasons({ kind, ground, reason, decidedAt, reference }) {
  const what = MODERATION_KINDS[kind] || "something you posted";
  const basis = ground === "illegal"
    ? "The moderator considered that it may be unlawful content."
    : "The moderator considered that it breaks our Terms of Service (acceptable use).";
  return [
    `We have removed ${what} on Sikhi University.`,
    "",
    `When: ${new Date(decidedAt).toUTCString()}`,
    `Reason given: ${reason}`,
    basis,
    "This decision was made by a person (a teacher of the course or one of our administrators). It was not made by an automated system.",
    `Reference: ${reference}`,
    "",
    `If you think this was a mistake, you can appeal. Reply to ${APPEAL_ADDRESS} with the reference above and tell us why. A different person from the one who decided will look at it where we can, and we will tell you the outcome. We aim to answer within 7 days.`,
    "You can also use any route the law gives you, such as a court or the regulator where you live. How moderation works: https://sikhiuni.com/legal#moderation",
  ].join("\n");
}

/**
 * Record a removal and tell the affected person. Never throws: a failure to notify
 * is logged and must not undo the moderation action itself.
 */
export async function recordRemoval(env, { userId, kind, target = null, courseId = null, ground = "terms", reason, actor }) {
  if (!userId || (actor && actor.id === userId)) return null; // nobody to tell, or removing your own post
  try {
    await ensureModeration(env);
    const id = newId();
    const now = Date.now();
    const g = GROUNDS.includes(ground) ? ground : "terms";
    const why = cleanReason(reason);
    await env.DB.prepare("INSERT INTO moderation_decisions (id, user_id, kind, target, course_id, ground, reason, decided_by, decided_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .bind(id, userId, kind, target, courseId, g, why, actor ? actor.id : null, now).run();
    const text = statementOfReasons({ kind, ground: g, reason: why, decidedAt: now, reference: id });
    await ensureNotifications(env);
    await env.DB.prepare("INSERT OR IGNORE INTO notifications (id, user_id, kind, course_id, title, body, url, dedupe, created_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .bind(newId(), userId, "moderation", courseId, `We removed ${MODERATION_KINDS[kind] || "something you posted"}`, `Reason: ${why}`.slice(0, 500), "/legal#moderation", `moderation:${id}`, now).run();
    const u = await env.DB.prepare("SELECT email FROM users WHERE id=?").bind(userId).first();
    if (u && u.email) await sendEmail(env, u.email, "Something you posted on Sikhi University was removed", text);
    return id;
  } catch (e) {
    console.error("statement_of_reasons_failed", kind, (e && e.message) || e);
    return null;
  }
}
