import { json, getUser, sessionCookie, logEvent } from "../_lib.js";
import { redactIdentifiers } from "../_audit.js";

// POST /api/account/delete { confirm: "DELETE" } -> permanently erase the signed-in
// user's account and personal data, then clear their session.
// Audit `events` rows are kept for their retention period with the opaque user id
// and action only: identifiers (typed email/username, IP, device, country) are
// removed first by redactIdentifiers().
export async function onRequestPost({ request, env }) {
  const user = await getUser(env, request);
  if (!user) return json({ error: "unauthorized" }, 401);
  let b; try { b = await request.json(); } catch (e) { b = {}; }
  if (b.confirm !== "DELETE") return json({ error: "confirmation required" }, 400);

  // Log before we delete the user row, so the action is still attributable.
  await logEvent(env, user, "account_deleted", null, null);
  // Erasure in the audit log (2 December 2026): the typed email/username (older
  // rows) and every IP, device and country by or about this person are removed;
  // the opaque account id, action and time stay for the normal retention period.
  // The hash chain is kept intact (see redactIdentifiers in _audit.js).
  try {
    const row = await env.DB.prepare("SELECT username FROM users WHERE id=?").bind(user.id).first();
    await redactIdentifiers(env.DB, env, { userId: user.id, email: user.email, username: row && row.username });
  } catch (e) { console.error("audit_redaction_failed", e && e.message); }

  // Delete the actual R2 objects before the rows that reference them: every
  // media_objects key this user owns, plus their approved profile photo copy
  // (teacher_profiles.photo_key), which lives outside media_objects (it's the
  // public media/teachers/ copy made on admin approval, not the original upload).
  try {
    const { results } = await env.DB.prepare("SELECT key FROM media_objects WHERE owner_id=?").bind(user.id).all();
    for (const row of results || []) await env.MEDIA.delete(row.key).catch(() => {});
  } catch (e) {}
  try {
    const profile = await env.DB.prepare("SELECT photo_key FROM teacher_profiles WHERE user_id=?").bind(user.id).first();
    if (profile && profile.photo_key) await env.MEDIA.delete(profile.photo_key).catch(() => {});
  } catch (e) {}

  const wipe = async (sql) => { try { await env.DB.prepare(sql).bind(user.id).run(); } catch (e) {} };
  await wipe("DELETE FROM media_objects WHERE owner_id=?");
  await wipe("DELETE FROM progress WHERE user_id=?");
  await wipe("DELETE FROM enrollments WHERE user_id=?");
  await wipe("DELETE FROM certificates WHERE user_id=?");
  await wipe("DELETE FROM ratings WHERE user_id=?");
  await wipe("DELETE FROM discussions WHERE user_id=?");
  await wipe("DELETE FROM discussion_reports WHERE user_id=?");
  // A teacher's own assignments are NOT deleted here on purpose: an assignment
  // belongs to a course, and other students' grade/submission history on it must
  // survive the teacher's account deletion. teacher_id becomes a dangling opaque
  // id, same tradeoff already accepted for events.user_id.
  await wipe("DELETE FROM submission_grading WHERE submission_id IN (SELECT id FROM submissions WHERE user_id=?)");
  await wipe("DELETE FROM peer_reviews WHERE reviewer_id=?1 OR submission_id IN (SELECT id FROM submissions WHERE user_id=?1)");
  await wipe("DELETE FROM submissions WHERE user_id=?");
  // A published draft's content already lives in courses.json (git history) —
  // deleting the D1 workflow row here doesn't touch the live catalogue.
  try {
    const { results } = await env.DB.prepare("SELECT id FROM course_drafts WHERE author_id=?").bind(user.id).all();
    for (const row of results || []) {
      await env.DB.prepare("DELETE FROM draft_lessons WHERE draft_id=?").bind(row.id).run();
      await env.DB.prepare("DELETE FROM draft_quiz WHERE draft_id=?").bind(row.id).run();
    }
  } catch (e) {}
  await wipe("DELETE FROM course_drafts WHERE author_id=?");
  await wipe("DELETE FROM feedback WHERE user_id=?");
  await wipe("DELETE FROM teacher_applications WHERE user_id=?");
  await wipe("DELETE FROM grade_overrides WHERE user_id=?");
  await wipe("DELETE FROM course_teachers WHERE user_id=?");
  await wipe("DELETE FROM sessions WHERE user_id=?");
  await wipe("DELETE FROM password_reset_codes WHERE user_id=?");
  await wipe("DELETE FROM cohort_members WHERE user_id=?");
  await wipe("DELETE FROM push_subs WHERE user_id=?");
  await wipe("DELETE FROM user_mfa WHERE user_id=?");
  await wipe("DELETE FROM mfa_backup_codes WHERE user_id=?");
  await wipe("DELETE FROM mfa_trusted_devices WHERE user_id=?");
  // LMS Phase 1 (plan Part D.10). Anonymous poll answers hold no user id, so they
  // are not personal data and stay in the tallies; named answers are erased.
  await wipe("DELETE FROM journal_entries WHERE user_id=?");
  await wipe("DELETE FROM assignment_extensions WHERE user_id=?");
  await wipe("DELETE FROM course_accommodations WHERE user_id=?");
  await wipe("DELETE FROM poll_responses WHERE user_id=?");
  await wipe("DELETE FROM poll_participants WHERE user_id=?");
  await wipe("DELETE FROM notifications WHERE user_id=?");
  await wipe("DELETE FROM notification_prefs WHERE user_id=?");
  await wipe("DELETE FROM grading_comments WHERE user_id=?");
  // C18 messaging. A conversation is shared, so the other person's messages go with it:
  // a deleted account leaves no half-thread behind.
  await wipe("DELETE FROM dm_reports WHERE conversation_id IN (SELECT id FROM dm_conversations WHERE requester_id=?1 OR recipient_id=?1)");
  await wipe("DELETE FROM dm_messages WHERE conversation_id IN (SELECT id FROM dm_conversations WHERE requester_id=?1 OR recipient_id=?1)");
  await wipe("DELETE FROM dm_conversations WHERE requester_id=?1 OR recipient_id=?1");
  await wipe("DELETE FROM user_blocks WHERE blocker_id=?1 OR blocked_id=?1");
  await wipe("DELETE FROM forum_subscriptions WHERE user_id=?");
  await wipe("DELETE FROM course_mutes WHERE user_id=?");
  await wipe("DELETE FROM calendar_feeds WHERE user_id=?");
  await wipe("DELETE FROM lms_quiz_attempts WHERE user_id=?");
  await wipe("DELETE FROM group_members WHERE user_id=?");
  await wipe("DELETE FROM group_posts WHERE user_id=?");
  await wipe("DELETE FROM attendance WHERE user_id=?");
  await wipe("DELETE FROM badge_awards WHERE user_id=?");
  await wipe("DELETE FROM observer_links WHERE learner_id=?1 OR observer_id=?1");
  await wipe("DELETE FROM observer_invites WHERE learner_id=?");
  await wipe("DELETE FROM user_flags WHERE user_id=?");
  await wipe("DELETE FROM teacher_profiles WHERE user_id=?");
  await wipe("DELETE FROM professor_claims WHERE user_id=?");
  // Audit S6 (2026-12-02): the activity timer's per-day totals and the age record
  // were left behind. Rows keyed by email (a sign-up or sign-in still in progress,
  // and the retired magic-link table) are cleared by email.
  await wipe("DELETE FROM daily_activity WHERE user_id=?");
  await wipe("DELETE FROM activity_prefs WHERE user_id=?");
  await wipe("DELETE FROM course_consents WHERE user_id=?");
  // Compliance, December 2026: the messages switch, moderation decisions about this
  // person's content and the rules-reminder time.
  await wipe("DELETE FROM dm_prefs WHERE user_id=?");
  await wipe("DELETE FROM moderation_decisions WHERE user_id=?");
  await wipe("DELETE FROM rules_reminders WHERE user_id=?");
  await wipe("DELETE FROM age_confirmations WHERE user_id=?");
  const wipeEmail = async (sql) => { try { await env.DB.prepare(sql).bind(user.id, String(user.email || "").toLowerCase()).run(); } catch (e) {} };
  await wipeEmail("DELETE FROM pending_age_checks WHERE user_id=?1 OR email=?2");
  await wipeEmail("DELETE FROM pending_registrations WHERE email=?2");
  await wipeEmail("DELETE FROM magic_tokens WHERE email=?2");
  // A teacher's announcements stay with the course, as assignments do (above), but
  // the name printed on them is this person's and goes with the account.
  await wipe("UPDATE announcements SET author_name=NULL WHERE author_id=?");
  await wipe("DELETE FROM users WHERE id=?");

  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { "content-type": "application/json", "Set-Cookie": sessionCookie("", 0) },
  });
}
