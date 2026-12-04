// Account erasure (user controls audit, 4 December 2026, M5 and M6).
//
// Used by self-service deletion (account/delete.js) and by the family deletion
// endpoint. Rules:
//  - Every database change runs in ONE D1 batch, which D1 runs as a transaction:
//    either all of it happens or none of it does. A failure throws, and the caller
//    must tell the person nothing was deleted. There is no "best effort" step.
//  - Only tables (and columns) that exist in this database are touched, because
//    several tables are created lazily on first use; a statement for a missing
//    table would make the whole batch fail.
//  - R2 files cannot join a D1 transaction, so their keys are written into
//    r2_deletion_queue inside the batch. The files are deleted straight after; a
//    file that could not be deleted stays queued and the daily cron retries it
//    (drainR2DeletionQueue). The caller reports how many are still pending.
//  - The audit log keeps, for each row by or about the person, only the opaque
//    account id, the action and the time (the privacy notice wording): target,
//    detail and the network fields are nulled and the row is marked redacted, so
//    the hash chain still verifies (see verifyChain in _audit.js).
import { ensureAuditSchema, identifierRef } from "../_audit.js";
import { blockStatement } from "../family/_family-delete.js";

const R2_QUEUE_DDL = "CREATE TABLE IF NOT EXISTS r2_deletion_queue (key TEXT PRIMARY KEY, queued_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT)";

/** Tables and their columns as they exist in this database right now. */
export async function liveSchema(db) {
  const cols = new Map();
  try {
    const { results } = await db.prepare(
      "SELECT m.name AS t, p.name AS c FROM sqlite_master m JOIN pragma_table_info(m.name) p WHERE m.type = 'table'"
    ).all();
    for (const r of results || []) {
      if (!cols.has(r.t)) cols.set(r.t, new Set());
      cols.get(r.t).add(r.c);
    }
    return cols;
  } catch (e) {
    // Without column information, fall back to table names only (actor columns
    // below are then gated on the table alone).
    const { results } = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
    for (const r of results || []) cols.set(r.name, null);
    return cols;
  }
}

const has = (schema, need) => need.every((n) => {
  const [t, c] = n.split(".");
  if (!schema.has(t)) return false;
  const set = schema.get(t);
  return !c || set === null || set.has(c);
});

// Plain "DELETE FROM <table> WHERE user_id=?" tables. Order matters only where a
// later statement reads a table an earlier one deletes from; those are below.
const USER_ID_TABLES = [
  "media_objects:owner_id", "progress", "enrollments", "certificates", "ratings",
  "teacher_applications", "grade_overrides", "course_teachers", "sessions", "password_reset_codes",
  "cohort_members", "push_subs", "user_mfa", "mfa_backup_codes", "mfa_trusted_devices",
  "journal_entries", "assignment_extensions", "course_accommodations", "poll_responses", "poll_participants",
  "notifications", "notification_prefs", "grading_comments", "forum_subscriptions", "course_mutes",
  "calendar_feeds", "lms_quiz_attempts", "group_members", "group_posts", "attendance", "badge_awards",
  "user_flags", "teacher_profiles", "professor_claims", "daily_activity", "activity_prefs",
  "course_consents", "dm_prefs", "moderation_decisions", "rules_reminders", "age_confirmations",
  "account_suspensions",
];

/**
 * Read what the erasure needs, then build the statements. Exported for tests.
 * Returns { statements, r2Keys }.
 */
export async function planErasure(env, user, now = Date.now()) {
  const db = env.DB;
  await ensureAuditSchema(db);
  await db.prepare(R2_QUEUE_DDL).run();
  const schema = await liveSchema(db);
  const uid = user.id;
  const email = String(user.email || "").trim().toLowerCase();
  const out = [];
  const add = (need, sql, ...args) => { if (has(schema, need)) out.push(db.prepare(sql).bind(...args)); };

  // Reads first: the username (for older audit rows that stored it typed) and every
  // stored file this person owns.
  let username = null;
  if (has(schema, ["users.username"])) {
    const row = await db.prepare("SELECT username FROM users WHERE id=?").bind(uid).first();
    username = row && row.username;
  }
  const r2Keys = new Set();
  if (has(schema, ["media_objects.owner_id"])) {
    const { results } = await db.prepare("SELECT key FROM media_objects WHERE owner_id=?").bind(uid).all();
    for (const r of results || []) if (r.key) r2Keys.add(r.key);
  }
  if (has(schema, ["teacher_profiles.photo_key"])) {
    const p = await db.prepare("SELECT photo_key FROM teacher_profiles WHERE user_id=?").bind(uid).first();
    if (p && p.photo_key) r2Keys.add(p.photo_key);
  }
  if (has(schema, ["submissions.file_key"])) {
    const { results } = await db.prepare("SELECT file_key FROM submissions WHERE user_id=? AND file_key IS NOT NULL").bind(uid).all();
    for (const r of results || []) if (r.file_key) r2Keys.add(r.file_key);
  }

  // 1. Audit log: by or about the person, keep only id, action and time.
  add(["events.subject_user_id", "events.redacted_at"],
    "UPDATE events SET target=NULL, detail=NULL, ip=NULL, ua=NULL, country=NULL, redacted_at=?1 WHERE user_id=?2 OR subject_user_id=?2",
    now, uid);
  const idents = [email, String(username || "").trim().toLowerCase()].filter(Boolean);
  const refs = [];
  for (const v of idents) refs.push(await identifierRef(env, v));
  const typed = [...idents, ...refs];
  if (typed.length) add(["events.redacted_at"],
    `UPDATE events SET target=NULL, detail=NULL, ip=NULL, ua=NULL, country=NULL, redacted_at=? WHERE target IN (${typed.map(() => "?").join(",")})`,
    now, ...typed);

  // 2. Rows that refer to the person's own rows, before those rows go.
  add(["discussion_reports", "discussions"], "DELETE FROM discussion_reports WHERE user_id=?1 OR message_id IN (SELECT id FROM discussions WHERE user_id=?1)", uid);
  add(["discussions"], "DELETE FROM discussions WHERE user_id=?", uid);
  add(["submission_grading", "submissions"], "DELETE FROM submission_grading WHERE submission_id IN (SELECT id FROM submissions WHERE user_id=?)", uid);
  add(["peer_reviews", "submissions"], "DELETE FROM peer_reviews WHERE reviewer_id=?1 OR submission_id IN (SELECT id FROM submissions WHERE user_id=?1)", uid);
  add(["submissions"], "DELETE FROM submissions WHERE user_id=?", uid);
  // A published draft's content already lives in courses.json; the D1 workflow rows go.
  add(["draft_lessons", "course_drafts"], "DELETE FROM draft_lessons WHERE draft_id IN (SELECT id FROM course_drafts WHERE author_id=?)", uid);
  add(["draft_quiz", "course_drafts"], "DELETE FROM draft_quiz WHERE draft_id IN (SELECT id FROM course_drafts WHERE author_id=?)", uid);
  add(["course_drafts"], "DELETE FROM course_drafts WHERE author_id=?", uid);
  // Direct messages: a conversation is shared, so it goes whole (no half-threads).
  add(["dm_reports", "dm_conversations"], "DELETE FROM dm_reports WHERE conversation_id IN (SELECT id FROM dm_conversations WHERE requester_id=?1 OR recipient_id=?1)", uid);
  add(["dm_messages", "dm_conversations"], "DELETE FROM dm_messages WHERE conversation_id IN (SELECT id FROM dm_conversations WHERE requester_id=?1 OR recipient_id=?1)", uid);
  add(["dm_conversations"], "DELETE FROM dm_conversations WHERE requester_id=?1 OR recipient_id=?1", uid);
  add(["user_blocks"], "DELETE FROM user_blocks WHERE blocker_id=?1 OR blocked_id=?1", uid);
  add(["observer_links"], "DELETE FROM observer_links WHERE learner_id=?1 OR observer_id=?1", uid);
  add(["observer_invites"], "DELETE FROM observer_invites WHERE learner_id=?", uid);

  // 3. Tables keyed by the person's id.
  for (const spec of USER_ID_TABLES) {
    const [t, col = "user_id"] = spec.split(":");
    add([`${t}.${col}`], `DELETE FROM ${t} WHERE ${col}=?`, uid);
  }

  // 4. Rows keyed by email: feedback sent while signed out, sign-ups and sign-ins in progress.
  if (email) {
    add(["feedback.email"], "DELETE FROM feedback WHERE user_id=?1 OR lower(email)=?2", uid, email);
    add(["pending_age_checks.email", "pending_age_checks.user_id"], "DELETE FROM pending_age_checks WHERE user_id=?1 OR lower(email)=?2", uid, email);
    add(["pending_registrations.email"], "DELETE FROM pending_registrations WHERE lower(email)=?", email);
    add(["magic_tokens.email"], "DELETE FROM magic_tokens WHERE lower(email)=?", email);
  } else {
    add(["feedback"], "DELETE FROM feedback WHERE user_id=?", uid);
  }

  // 5. What stays with a course loses the person's name and links. A teacher's
  // assignments and announcements stay for the learners' records; cohorts stay for
  // their members but the invite code stops working; the person's own archive
  // requests go.
  add(["announcements.author_name"], "UPDATE announcements SET author_name=NULL WHERE author_id=?", uid);
  add(["cohorts.owner_id"], "UPDATE cohorts SET invite_code='closed-' || lower(hex(randomblob(16))) WHERE owner_id=?", uid);
  add(["course_archive_requests.teacher_id"], "DELETE FROM course_archive_requests WHERE teacher_id=?", uid);
  // Actor columns on other people's records (graded_by, decided_by, created_by...):
  // the person's id is removed; the record itself stays.
  for (const [t, set] of schema) {
    if (!set) continue;
    for (const c of set) if (/_by$/.test(c)) out.push(db.prepare(`UPDATE ${t} SET ${c}=NULL WHERE ${c}=?`).bind(uid));
  }

  // 6. Files to delete from R2, queued in the same transaction.
  for (const key of r2Keys) out.push(db.prepare("INSERT OR IGNORE INTO r2_deletion_queue (key, queued_at) VALUES (?, ?)").bind(key, now));

  // 7. The 30-day block on silent re-creation through a sister site (keyed hash
  // of the email, never the address; family/_family-delete.js).
  if (email) out.push(await blockStatement(env, email, now));

  // 8. The account itself, last.
  add(["users"], "DELETE FROM users WHERE id=?", uid);
  return { statements: out, r2Keys: [...r2Keys] };
}

/** Delete queued R2 objects; returns how many are still queued for these keys. */
async function deleteQueued(env, keys) {
  let pending = 0;
  for (const key of keys) {
    try {
      if (!env.MEDIA || typeof env.MEDIA.delete !== "function") throw new Error("MEDIA binding missing");
      await env.MEDIA.delete(key);
      await env.DB.prepare("DELETE FROM r2_deletion_queue WHERE key=?").bind(key).run();
    } catch (e) {
      pending++;
      try {
        await env.DB.prepare("UPDATE r2_deletion_queue SET attempts=attempts+1, last_error=? WHERE key=?").bind(String(e && e.message || e).slice(0, 200), key).run();
      } catch { /* stays queued either way */ }
    }
  }
  return pending;
}

/**
 * Erase one account. Throws if the database part failed (then NOTHING was
 * deleted). Returns { filesPending } on success.
 */
export async function eraseAccount(env, user, now = Date.now()) {
  const { statements, r2Keys } = await planErasure(env, user, now);
  await env.DB.batch(statements);
  // Files under the person's upload prefix that no row points at any more.
  const keys = new Set(r2Keys);
  if (env.MEDIA && typeof env.MEDIA.list === "function") {
    try {
      const listed = await env.MEDIA.list({ prefix: `uploads/${user.id}/`, limit: 1000 });
      for (const o of (listed && listed.objects) || []) {
        if (keys.has(o.key)) continue;
        keys.add(o.key);
        await env.DB.prepare("INSERT OR IGNORE INTO r2_deletion_queue (key, queued_at) VALUES (?, ?)").bind(o.key, now).run();
      }
    } catch (e) { console.error("erase_r2_list_failed", String(e && e.message || e)); }
  }
  return { filesPending: await deleteQueued(env, [...keys]) };
}

/** Cron: retry queued R2 deletions. Returns { deleted, pending }. */
export async function drainR2DeletionQueue(env, limit = 200) {
  await env.DB.prepare(R2_QUEUE_DDL).run();
  const { results } = await env.DB.prepare("SELECT key FROM r2_deletion_queue ORDER BY queued_at LIMIT ?").bind(limit).all();
  const keys = (results || []).map((r) => r.key);
  const pending = await deleteQueued(env, keys);
  return { deleted: keys.length - pending, pending };
}
