import { json, requireReviewer, logEvent, parseBody } from "../_lib.js";
import { recordRemoval, requireGround, GROUND_REQUIRED } from "../_moderation.js";

// Sikhi-doctrine topics need a scholar-verified reviewer (or admin) to decide —
// "accuracy is sacred" per CLAUDE.md. Modern Skills doesn't carry that stakes
// and any reviewer-flagged person (or admin) may decide it.
async function canDecide(env, user, topic) {
  if (user.role === "admin") return true;
  if (topic === "modern-skills") return true; // requireReviewer already gated on the flag
  const profile = await env.DB.prepare("SELECT verification_level FROM teacher_profiles WHERE user_id=?").bind(user.id).first();
  return !!profile && profile.verification_level === "scholar";
}

// POST /api/review/decision { id, decision: 'approve'|'changes_requested', notes, ground? }
// Sending a course back keeps it unpublished, so the author is sent a statement of
// reasons (_moderation.js): the reviewer must choose a ground ("terms" or
// "illegal"); the notes are the optional free-text reason.
export async function onRequestPost({ request, env }) {
  const { user, error } = await requireReviewer(env, request);
  if (error) return error;
  const { body: b, error: bodyError } = await parseBody(request);
  if (bodyError) return bodyError;
  if (!b.id || (b.decision !== "approve" && b.decision !== "changes_requested")) {
    return json({ error: "id and a valid decision required" }, 400);
  }

  const draft = await env.DB.prepare("SELECT topic, course_id, status, author_id FROM course_drafts WHERE id=?").bind(b.id).first();
  if (!draft) return json({ error: "not found" }, 404);
  if (draft.status !== "in_review" && draft.status !== "submitted") return json({ error: `cannot decide a draft with status '${draft.status}'` }, 400);
  if (!(await canDecide(env, user, draft.topic))) {
    return json({ error: "This Sikhi-topic draft requires a scholar-verified reviewer or admin." }, 403);
  }
  const ground = b.decision === "changes_requested" ? requireGround(b.ground) : null;
  if (b.decision === "changes_requested" && !ground) return json({ error: GROUND_REQUIRED }, 400);

  const notes = String(b.notes || "").trim().slice(0, 4000);
  const now = Date.now();
  const status = b.decision === "approve" ? "approved" : "changes_requested";
  await env.DB.prepare(
    "UPDATE course_drafts SET status=?, review_notes=?, reviewed_by=?, reviewed_at=? WHERE id=?"
  ).bind(status, notes, user.id, now, b.id).run();
  await logEvent(env, user, "draft_" + status, b.id, draft.course_id);
  if (status === "changes_requested") {
    await recordRemoval(env, { userId: draft.author_id, kind: "course", target: b.id, courseId: draft.course_id, ground, reason: notes, actor: user });
  }
  return json({ ok: true });
}
