import { json, getUser, newId, logEvent } from "./_lib.js";
import { canTeach, cleanText } from "./_course-auth.js";
import { ensureNotifications, sendEmail } from "./_notify.js";
import { ensureTable as ensureFeedback } from "./contact.js";
import { ensureGroups } from "./groups.js";
import { ensurePeer } from "./peer-reviews.js";

// POST /api/report { type, id, category, details? }
//
// The "Report" button on group board posts, peer reviews and public teacher profiles
// (UK Online Safety Act risk assessment, 4 December 2026, gap B-G1). It files into the
// existing report flow used by the report form at /contact?topic=report: a row in the
// `feedback` table with category "report:<category>" (the admin Feedback queue) and an
// email to akaal@sikhi.io. The item's type and id, the reason category and the
// reporter's account are in the stored text, which only administrators can read. For
// a group post or a peer review, the course's teachers (who can hide it) also get an
// in-app notice, which never says who reported it. The person reported is never told
// who reported them.
//
// Direct messages keep their own queue (POST /api/messages { action:"report" }), with
// the same reason categories. Forum posts keep /api/discussions/report.
//
// Abuse: sign-in required, one report per person per item, MAX_PER_DAY per account,
// and a per-IP limit in worker.js RATE_LIMITS.

/** Reason categories offered by every in-app Report button (web/src/lib/report-dialog.ts mirrors this). */
export const REPORT_REASONS = {
  illegal: { label: "Illegal content", urgent: true },
  harassment: { label: "Harassment or bullying", urgent: false },
  hate: { label: "Hate", urgent: false },
  sexual_or_grooming: { label: "Sexual content or a grooming concern", urgent: true },
  spam: { label: "Spam", urgent: false },
  self_harm: { label: "Self-harm", urgent: true },
  other: { label: "Something else", urgent: false },
};
export const REPORT_TYPES = {
  group_post: "a post on a group board",
  peer_review: "a peer review",
  profile: "a teacher profile",
};
export const MAX_PER_DAY = 20;
export const REPORT_THANKS = "Thank you. Your report has been sent to our moderators and a person will look at it. The person you reported is not told who you are.";
export const REPORT_ALREADY = "You have already reported this. Our moderators will look at it.";
const DAY = 24 * 60 * 60 * 1000;
const SITE = "https://sikhiuni.com";
const MODERATION_INBOX = "akaal@sikhi.io";

/** The reason category key, or null when missing or unknown. */
export function reasonCategory(raw) {
  return typeof raw === "string" && Object.hasOwn(REPORT_REASONS, raw) ? raw : null;
}
/** The text stored as a report's reason: the category label, then the reporter's note. */
export function reportReasonText(category, details) {
  const d = String(details == null ? "" : details).trim();
  return `${REPORT_REASONS[category].label}${d ? ": " + d : ""}`.slice(0, 500);
}

const notFound = () => json({ error: "We could not find that. It may already have been removed." }, 404);

/** Load the reported item and check the reporter may see it. Returns { item } or { error }. */
async function loadItem(env, user, type, id) {
  if (type === "group_post") {
    await ensureGroups(env);
    const p = await env.DB.prepare("SELECT p.id, p.user_id, p.body, p.hidden, p.group_id, g.course_id FROM group_posts p JOIN course_groups g ON g.id=p.group_id WHERE p.id=?").bind(id).first();
    if (!p || p.hidden) return { error: notFound() };
    const member = await env.DB.prepare("SELECT 1 AS x FROM group_members WHERE group_id=? AND user_id=?").bind(p.group_id, user.id).first();
    if (!member && !(await canTeach(env, user, p.course_id))) return { error: notFound() };
    return { item: { authorId: p.user_id, courseId: p.course_id, snapshot: p.body, where: `${SITE}/course-tools?course=${encodeURIComponent(p.course_id)}#groups` } };
  }
  if (type === "peer_review") {
    await ensurePeer(env);
    const r = await env.DB.prepare("SELECT r.id, r.reviewer_id, r.comment, r.hidden, r.status, r.course_id, s.user_id AS work_author FROM peer_reviews r JOIN submissions s ON s.id=r.submission_id WHERE r.id=?").bind(id).first();
    if (!r || r.hidden || r.status !== "done") return { error: notFound() };
    // The learner whose work was reviewed (the one who reads it), or a teacher of the course.
    if (r.work_author !== user.id && !(await canTeach(env, user, r.course_id))) return { error: notFound() };
    return { item: { authorId: r.reviewer_id, courseId: r.course_id, snapshot: r.comment, where: `${SITE}/course-tools?course=${encodeURIComponent(r.course_id)}#peer` } };
  }
  if (type === "profile") {
    const t = await env.DB.prepare("SELECT user_id, slug, display_name, bio FROM teacher_profiles WHERE slug=? AND is_public=1").bind(id).first().catch(() => null);
    if (!t) return { error: notFound() };
    return { item: { authorId: t.user_id, courseId: null, snapshot: `${t.display_name}\n${t.bio || ""}`, where: `${SITE}/teacher/${encodeURIComponent(t.slug)}` } };
  }
  return { error: json({ error: "unknown type" }, 400) };
}

/** In-app notice to the course's teachers (who can hide the item). Never names the reporter. */
async function tellTeachers(env, courseId, type, itemRef, category, skip) {
  try {
    const { results } = await env.DB.prepare("SELECT user_id FROM course_teachers WHERE course_id=?").bind(courseId).all();
    const ids = (results || []).map((r) => r.user_id).filter((id) => !skip.includes(id));
    if (!ids.length) return;
    await ensureNotifications(env);
    const now = Date.now();
    for (const uid of ids) {
      await env.DB.prepare("INSERT OR IGNORE INTO notifications (id, user_id, kind, course_id, title, body, url, dedupe, created_at) VALUES (?,?,?,?,?,?,?,?,?)")
        .bind(newId(), uid, "moderation", courseId, "Something in your course was reported",
          `Someone reported ${REPORT_TYPES[type]} in this course as: ${REPORT_REASONS[category].label}. Please look at it in Course tools and hide it if it breaks the rules.`,
          `/course-tools?course=${encodeURIComponent(courseId)}#${type === "group_post" ? "groups" : "peer"}`, `report:${itemRef}`, now).run();
    }
  } catch (e) { console.error("report_teacher_notice_failed", (e && e.message) || e); }
}

export async function onRequestPost({ request, env }) {
  const user = await getUser(env, request);
  if (!user) return json({ error: "Please sign in to report this. You can also use our report form, which needs no account: /contact?topic=report" }, 401);
  let b; try { b = await request.json(); } catch { return json({ error: "bad request" }, 400); }
  if (!b || typeof b !== "object") return json({ error: "bad request" }, 400);
  const type = typeof b.type === "string" && Object.hasOwn(REPORT_TYPES, b.type) ? b.type : null;
  const id = typeof b.id === "string" ? b.id.slice(0, 120) : "";
  if (!type || !id) return json({ error: "type and id required" }, 400);
  const category = reasonCategory(b.category);
  if (!category) return json({ error: "Please choose what is wrong.", field: "category" }, 400);
  const details = cleanText(b.details, 1000);

  const { item, error } = await loadItem(env, user, type, id);
  if (error) return error;
  if (item.authorId === user.id) return json({ error: "You can't report something you wrote." }, 400);

  await ensureFeedback(env);
  const now = Date.now();
  const itemRef = `${type}:${id}`;
  const marker = `Item: ${itemRef}\n`;
  const dup = await env.DB.prepare("SELECT id FROM feedback WHERE user_id=? AND category LIKE 'report:%' AND instr(message, ?) > 0").bind(user.id, marker).first();
  if (dup) return json({ ok: true, already: true, reference: dup.id, message: REPORT_ALREADY });
  const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM feedback WHERE user_id=? AND category LIKE 'report:%' AND created_at>?").bind(user.id, now - DAY).first();
  if (count && count.n >= MAX_PER_DAY) return json({ error: "You have sent a lot of reports today. Please try again tomorrow, or use our report form at /contact?topic=report." }, 429);

  const reference = newId();
  const reason = REPORT_REASONS[category];
  const text =
    `REPORT (in app): ${reason.label}\n` +
    marker +
    `What: ${REPORT_TYPES[type]}\n` +
    `Where: ${item.where}\n` +
    (item.courseId ? `Course: ${item.courseId}\n` : "") +
    `Written by account: ${item.authorId}\n` +
    `Reported by: ${user.email || "(no email)"} (account ${user.id}). Moderators only: never tell the person reported.\n` +
    (details ? `\nReporter's note: ${details}\n` : "") +
    `\nWhat it said when reported:\n${String(item.snapshot || "").slice(0, 1500)}`;
  await env.DB.prepare("INSERT INTO feedback (id, user_id, email, course_id, category, message, status, created_at) VALUES (?,?,?,?,?,?, 'new', ?)")
    .bind(reference, user.id, user.email || null, item.courseId, "report:" + category, text, now).run();
  await logEvent(env, user, "content_report_submitted", itemRef, "category=" + category, { subject: item.authorId, targetType: type });
  await sendEmail(env, MODERATION_INBOX, `${reason.urgent ? "URGENT " : ""}SikhiUni in-app report (${category}): ${REPORT_TYPES[type]}`,
    `In-app report. Acknowledge within 24 hours and decide promptly (see docs/compliance/osa-risk-assessment.md and csea-reporting-procedure.md).\nReference: ${reference}\n\n${text}`);
  if (item.courseId && type !== "profile") await tellTeachers(env, item.courseId, type, itemRef, category, [user.id, item.authorId]);
  return json({ ok: true, reference, message: REPORT_THANKS });
}
