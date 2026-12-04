// Statement of reasons (Digital Services Act Art. 17; Online Safety Act complaints
// procedure). When a teacher or an administrator removes or hides something a person
// posted or uploaded, or a reviewer sends back a course sent for review, that person
// is told what was decided, why, on what ground, that a person (not an automated
// system) decided, and how to appeal. The notice never names whoever reported it.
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
  course: "a course you sent for review",
  peer_review: "a peer review you wrote",
  group_post: "a post you wrote on a group board",
  profile: "part of your profile",
  suspension: "your account",
};
export const GROUNDS = ["terms", "illegal"];
export const DEFAULT_REASON = "It was reviewed by a moderator and found to break the acceptable use rules in our Terms of Service.";
export const APPEAL_ADDRESS = "akaal@sikhi.io";

// Kinds added in December 2026 (course sent back by a reviewer, peer review hidden,
// group board post hidden). The original three kinds keep their wording exactly.
// For these kinds the moderator MUST choose a ground (requireGround); the typed
// note stays optional.
const KIND_TEXT = {
  course: {
    opening: "We have not published a course you sent for review on Sikhi University. A reviewer has sent it back to you for changes.",
    terms: "The reviewer considered that, as it stands, it does not meet our Terms of Service for course material (content and accuracy, and content, sources and licensing).",
    illegal: "The reviewer considered that it may contain unlawful content.",
    decider: "This decision was made by a person (a member of our review board or one of our administrators). It was not made by an automated system.",
    defaultReason: "It was reviewed by a member of our review board and needs changes before it can be published.",
    after: "You can change the course and send it for review again.",
    title: "A course you sent for review was sent back for changes",
    subject: "A course you sent to Sikhi University was sent back for changes",
  },
  peer_review: {
    opening: "We have hidden a peer review you wrote on Sikhi University. The learner whose work you reviewed can no longer see it.",
    title: "We hid a peer review you wrote",
    subject: "A peer review you wrote on Sikhi University was hidden",
  },
  group_post: {
    opening: "We have hidden a post you wrote on a group board on Sikhi University. Your group can no longer see it.",
    title: "We hid a post you wrote on a group board",
    subject: "A post you wrote on Sikhi University was hidden",
  },
  // An administrator cleared a profile picture, bio or display name (admin/users.js
  // clear_profile, December 2026). `detail` names what was cleared.
  profile: {
    opening: "We have cleared part of your profile on Sikhi University and put a neutral default in its place. Other people can no longer see what was there.",
    decider: "This decision was made by a person (one of our administrators). It was not made by an automated system.",
    after: "You can change your profile again, within our Terms of Service.",
    title: "We cleared part of your profile",
    subject: "Part of your Sikhi University profile was cleared",
  },
  // An administrator suspended the account (admin/users.js suspend, user controls
  // audit M11). `detail` says until when.
  suspension: {
    opening: "We have suspended your Sikhi University account. While it is suspended you cannot sign in, post or send messages. Your account and its data are kept.",
    decider: "This decision was made by a person (one of our administrators). It was not made by an automated system.",
    after: "You can still ask us to delete your account, or to send you a copy of your data, by emailing akaal@sikhi.io.",
    title: "Your account is suspended",
    subject: "Your Sikhi University account is suspended",
  },
};

/**
 * The reason category the moderator chose, or null when none (or an unknown one)
 * was given. Used where choosing one is required.
 */
export function requireGround(raw) {
  return typeof raw === "string" && GROUNDS.includes(raw) ? raw : null;
}
export const GROUND_REQUIRED = "Choose the reason category: \"terms\" (breaks our Terms of Service) or \"illegal\" (may be unlawful content).";

export function ensureModeration(env) {
  return schemaOnce(env.DB, "moderation_decisions", () => env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS moderation_decisions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL, target TEXT, course_id TEXT, " +
    "ground TEXT NOT NULL, reason TEXT NOT NULL, decided_by TEXT, decided_at INTEGER NOT NULL)"
  ).run());
}

/** Moderator's reason, cleaned; the house default when none was given. */
export function cleanReason(raw, kind) {
  const r = String(raw == null ? "" : raw).replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 1000);
  return r || (KIND_TEXT[kind] && KIND_TEXT[kind].defaultReason) || DEFAULT_REASON;
}

/** The notice text. Pure, so it can be tested and quoted in the legal page. */
export function statementOfReasons({ kind, ground, reason, decidedAt, reference, detail = null }) {
  const what = MODERATION_KINDS[kind] || "something you posted";
  const k = KIND_TEXT[kind] || {};
  const basis = ground === "illegal"
    ? (k.illegal || "The moderator considered that it may be unlawful content.")
    : (k.terms || "The moderator considered that it breaks our Terms of Service (acceptable use).");
  return [
    k.opening || `We have removed ${what} on Sikhi University.`,
    "",
    `When: ${new Date(decidedAt).toUTCString()}`,
    ...(detail ? [`What changed: ${detail}`] : []),
    `Reason given: ${reason}`,
    basis,
    k.decider || "This decision was made by a person (a teacher of the course or one of our administrators). It was not made by an automated system.",
    `Reference: ${reference}`,
    ...(k.after ? [k.after] : []),
    "",
    `If you think this was a mistake, you can appeal. Reply to ${APPEAL_ADDRESS} with the reference above and tell us why. A different person from the one who decided will look at it where we can, and we will tell you the outcome. We aim to answer within 7 days.`,
    "You can also use any route the law gives you, such as a court or the regulator where you live. How moderation works: https://sikhiuni.com/legal#moderation",
  ].join("\n");
}

/**
 * Record a removal and tell the affected person. Never throws: a failure to notify
 * is logged and must not undo the moderation action itself.
 */
export async function recordRemoval(env, { userId, kind, target = null, courseId = null, ground = "terms", reason, actor, detail = null }) {
  if (!userId || (actor && actor.id === userId)) return null; // nobody to tell, or removing your own post
  try {
    await ensureModeration(env);
    const id = newId();
    const now = Date.now();
    const g = GROUNDS.includes(ground) ? ground : "terms";
    const why = cleanReason(reason, kind);
    await env.DB.prepare("INSERT INTO moderation_decisions (id, user_id, kind, target, course_id, ground, reason, decided_by, decided_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .bind(id, userId, kind, target, courseId, g, why, actor ? actor.id : null, now).run();
    const text = statementOfReasons({ kind, ground: g, reason: why, decidedAt: now, reference: id, detail });
    await ensureNotifications(env);
    await env.DB.prepare("INSERT OR IGNORE INTO notifications (id, user_id, kind, course_id, title, body, url, dedupe, created_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .bind(newId(), userId, "moderation", courseId, (KIND_TEXT[kind] && KIND_TEXT[kind].title) || `We removed ${MODERATION_KINDS[kind] || "something you posted"}`, `${detail ? `What changed: ${detail} ` : ""}Reason: ${why}`.slice(0, 500), "/legal#moderation", `moderation:${id}`, now).run();
    const u = await env.DB.prepare("SELECT email FROM users WHERE id=?").bind(userId).first();
    // Sikhi Studio service accounts (organisations) have a placeholder .invalid
    // address: nothing to send to, and sending would only bounce.
    if (u && u.email && !/\.invalid$/i.test(u.email)) {
      await sendEmail(env, u.email, (KIND_TEXT[kind] && KIND_TEXT[kind].subject) || "Something you posted on Sikhi University was removed", text);
    }
    return id;
  } catch (e) {
    console.error("statement_of_reasons_failed", kind, (e && e.message) || e);
    return null;
  }
}
