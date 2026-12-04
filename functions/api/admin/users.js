import { json, requireMfa, logEvent, parseBody } from "../_lib.js";
import { revokeTrustedDevices } from "../auth/_trusted-device.js";
import { mergeAccount } from "./_merge-account.js";
import { recordRemoval, requireGround, GROUND_REQUIRED, cleanReason } from "../_moderation.js";
import { ensureSuspensions, MAX_SUSPENSION_DAYS } from "../_suspension.js";

// Clearing part of a profile (UK Online Safety Act risk assessment, 4 December 2026).
// Sikhi University profiles have a display name (every account) and, for teachers, a
// bio and a profile picture on the public teacher profile. There is no banner.
export const CLEARABLE = { name: "display name", bio: "bio", photo: "profile picture" };
export const PLACEHOLDER_NAME = "Sikhi University member";
export const PLACEHOLDER_TEACHER_NAME = "Sikhi University teacher";
const listJoin = (a) => (a.length < 2 ? a.join("") : a.slice(0, -1).join(", ") + " and " + a[a.length - 1]);

// GET /api/admin/users -> list all users with roles (admin only)
export async function onRequestGet({ request, env }) {
  const { error } = await requireMfa(env, request, ["admin"]);
  if (error) return error;
  const { results } = await env.DB.prepare(
    "SELECT id, email, name, role, created_at FROM users ORDER BY created_at DESC LIMIT 500"
  ).all();
  return json({ users: results || [] });
}

// POST /api/admin/users { id, role: 'learner'|'teacher' } -> change a user's role (admin only).
// Admin can only move people between learner and teacher. Granting/removing 'admin'
// is intentionally NOT possible here — admin status is controlled solely by the
// ADMIN_EMAILS env var, which is a comma-separated allowlist and may name more
// than one address.
// POST /api/admin/users { id, action: 'mfa_reset' } -> clear a user's MFA enrollment
// (break-glass for a teacher locked out of their authenticator). Logged.
// POST /api/admin/users { action: 'clear_profile', id, fields: ['name'|'bio'|'photo', ...], ground, reason? }
// -> replace a display name with a neutral placeholder, and/or clear a teacher's bio or
// profile picture. Recorded in the audit log (which fields, never the cleared text) and
// the person is sent a statement of reasons (_moderation.js, kind "profile"). The public
// copy of the picture is deleted; the private original upload stays, as the record.
// POST /api/admin/users { action: 'merge', sourceId, targetId } -> fold a duplicate
// account into the one that survives. `source` is deleted; `target` keeps its own
// email, role and credentials. See _merge-account.js for exactly what moves.
export async function onRequestPost({ request, env }) {
  const { user, error: authError } = await requireMfa(env, request, ["admin"]);
  if (authError) return authError;
  const { body, error } = await parseBody(request);
  if (error) return error;

  if (body.action === "merge") {
    const { sourceId, targetId } = body;
    if (!sourceId || !targetId) return json({ error: "sourceId and targetId required" }, 400);
    // Not a guard against malice so much as against a slip: merging an account
    // into itself would delete it outright at the end of mergeAccount().
    if (sourceId === targetId) return json({ error: "cannot merge an account into itself" }, 400);
    const source = await env.DB.prepare("SELECT id, email FROM users WHERE id=?").bind(sourceId).first();
    const target = await env.DB.prepare("SELECT id, email FROM users WHERE id=?").bind(targetId).first();
    if (!source || !target) return json({ error: "not found" }, 404);

    const { moved, dropped, skipped } = await mergeAccount(env, source, target);
    // Logged BEFORE the response so the trail survives even if the client never
    // sees it: after this, source.id appears in `events` with no `users` row to
    // join against, and this line is what explains where it went.
    await logEvent(env, user, "account_merge", target.id,
      `${source.email} (${source.id}) -> ${target.email}; moved ${moved}, dropped ${dropped}` +
      (Object.keys(skipped).length ? `, skipped ${JSON.stringify(skipped)}` : ""));
    return json({ ok: true, moved, dropped, skipped });
  }

  if (body.action === "clear_profile") {
    const id = String(body.id || "");
    const target = id ? await env.DB.prepare("SELECT id, role FROM users WHERE id=?").bind(id).first() : null;
    if (!target) return json({ error: "not found" }, 404);
    const fields = [...new Set(Array.isArray(body.fields) ? body.fields : [])];
    if (!fields.length || fields.some((f) => typeof f !== "string" || !Object.hasOwn(CLEARABLE, f))) {
      return json({ error: "Choose what to clear: name, bio or photo. Sikhi University profiles have no banner." }, 400);
    }
    const ground = requireGround(body.ground);
    if (!ground) return json({ error: GROUND_REQUIRED }, 400);
    const now = Date.now();
    const tp = await env.DB.prepare("SELECT user_id, photo_key, bio FROM teacher_profiles WHERE user_id=?").bind(id).first().catch(() => null);
    const done = [];
    if (fields.includes("name")) {
      await env.DB.prepare("UPDATE users SET name=? WHERE id=?").bind(PLACEHOLDER_NAME, id).run();
      if (tp) await env.DB.prepare("UPDATE teacher_profiles SET display_name=?, updated_at=? WHERE user_id=?").bind(PLACEHOLDER_TEACHER_NAME, now, id).run();
      done.push(CLEARABLE.name);
    }
    if (fields.includes("bio") && tp && tp.bio) {
      await env.DB.prepare("UPDATE teacher_profiles SET bio=NULL, updated_at=? WHERE user_id=?").bind(now, id).run();
      done.push(CLEARABLE.bio);
    }
    if (fields.includes("photo") && tp && tp.photo_key) {
      await env.DB.prepare("UPDATE teacher_profiles SET photo_key=NULL, updated_at=? WHERE user_id=?").bind(now, id).run();
      if (env.MEDIA && /^media\/teachers\//.test(tp.photo_key)) await env.MEDIA.delete(tp.photo_key).catch(() => {});
      done.push(CLEARABLE.photo);
    }
    if (!done.length) return json({ error: "There was nothing to clear: this account has no bio or profile picture." }, 400);
    await logEvent(env, user, "profile_cleared", id, `fields=${done.join(",")}; ground=${ground}`, { subject: id, targetType: "user" });
    const reference = await recordRemoval(env, { userId: id, kind: "profile", target: done.join(","), ground, reason: body.reason, actor: user,
      detail: `your ${listJoin(done)} (replaced with a neutral default).` });
    return json({ ok: true, cleared: done, reference });
  }

  // { action: 'suspend', id, ground: 'terms'|'illegal', reason?, days? } -> suspend an
  // account (user controls audit M11): every session ends, sign-in is refused until
  // it ends (days, 1 to 365) or is lifted (no days), and the person gets a statement
  // of reasons. Admins (ADMIN_EMAILS) and the acting admin cannot be suspended here.
  // { action: 'unsuspend', id } -> lift it early.
  if (body.action === "suspend" || body.action === "unsuspend") {
    const id = String(body.id || "");
    const target = id ? await env.DB.prepare("SELECT id, email, role FROM users WHERE id=?").bind(id).first() : null;
    if (!target) return json({ error: "not found" }, 404);
    await ensureSuspensions(env);
    if (body.action === "unsuspend") {
      await env.DB.prepare("DELETE FROM account_suspensions WHERE user_id=?").bind(id).run();
      await logEvent(env, user, "account_unsuspended", id, null, { subject: id, targetType: "user" });
      return json({ ok: true, suspended: false });
    }
    if (target.id === user.id || target.role === "admin") return json({ error: "Administrators cannot be suspended here." }, 403);
    const ground = requireGround(body.ground);
    if (!ground) return json({ error: GROUND_REQUIRED }, 400);
    let until = null;
    if (body.days !== undefined && body.days !== null && body.days !== "") {
      const d = Number(body.days);
      if (!Number.isInteger(d) || d < 1 || d > MAX_SUSPENSION_DAYS) return json({ error: `days must be a whole number from 1 to ${MAX_SUSPENSION_DAYS}, or left out to suspend until lifted` }, 400);
      until = Date.now() + d * 24 * 60 * 60 * 1000;
    }
    const now = Date.now();
    const reason = cleanReason(body.reason, "suspension");
    await env.DB.batch([
      env.DB.prepare("INSERT INTO account_suspensions (user_id, ground, reason, decided_by, suspended_at, until) VALUES (?,?,?,?,?,?) " +
        "ON CONFLICT(user_id) DO UPDATE SET ground=excluded.ground, reason=excluded.reason, decided_by=excluded.decided_by, suspended_at=excluded.suspended_at, until=excluded.until")
        .bind(id, ground, reason, user.id, now, until),
      env.DB.prepare("DELETE FROM sessions WHERE user_id=?").bind(id),
    ]);
    await revokeTrustedDevices(env, id);
    await logEvent(env, user, "account_suspended", id, `ground=${ground}; until=${until ? new Date(until).toISOString() : "lifted"}`, { subject: id, targetType: "user" });
    const reference = await recordRemoval(env, { userId: id, kind: "suspension", target: id, ground, reason: body.reason, actor: user,
      detail: until ? `your account is suspended until ${new Date(until).toUTCString()}.` : "your account is suspended until we lift the suspension." });
    return json({ ok: true, suspended: true, until, reference });
  }

  if (body.action === "mfa_reset") {
    if (!body.id) return json({ error: "id required" }, 400);
    await env.DB.prepare("DELETE FROM user_mfa WHERE user_id=?").bind(body.id).run();
    await env.DB.prepare("DELETE FROM mfa_backup_codes WHERE user_id=?").bind(body.id).run();
    await revokeTrustedDevices(env, body.id);
    await logEvent(env, user, "mfa_reset", body.id, null);
    return json({ ok: true });
  }

  // { id, flag: 'reviewer', action: 'grant'|'revoke' } -> a flag, never a role
  // value (see verify.js's ADMIN_EMAILS demotion logic, which only ever
  // touches role) — a scholar-verified teacher can be 'reviewer' and 'teacher'
  // at once, which a single-valued role column can't express.
  if (body.flag) {
    if (body.flag !== "reviewer") return json({ error: "unknown flag" }, 400);
    if (body.action !== "grant" && body.action !== "revoke") return json({ error: "action must be grant or revoke" }, 400);
    if (!body.id) return json({ error: "id required" }, 400);
    await env.DB.prepare(
      "CREATE TABLE IF NOT EXISTS user_flags (user_id TEXT NOT NULL, flag TEXT NOT NULL, granted_by TEXT, granted_at INTEGER NOT NULL, PRIMARY KEY (user_id, flag))"
    ).run();
    if (body.action === "grant") {
      await env.DB.prepare(
        "INSERT INTO user_flags (user_id, flag, granted_by, granted_at) VALUES (?,?,?,?) ON CONFLICT(user_id, flag) DO NOTHING"
      ).bind(body.id, body.flag, user.id, Date.now()).run();
    } else {
      await env.DB.prepare("DELETE FROM user_flags WHERE user_id=? AND flag=?").bind(body.id, body.flag).run();
    }
    await logEvent(env, user, "flag_" + body.action, body.id, body.flag);
    return json({ ok: true });
  }

  const { id, role } = body;
  if (!id || (role !== "learner" && role !== "teacher")) return json({ error: "role must be learner or teacher" }, 400);

  const target = await env.DB.prepare("SELECT role FROM users WHERE id=?").bind(id).first();
  if (!target) return json({ error: "not found" }, 404);
  if (target.role === "admin") return json({ error: "admins are managed via ADMIN_EMAILS" }, 403);

  await env.DB.prepare("UPDATE users SET role=? WHERE id=?").bind(role, id).run();
  await logEvent(env, user, "role_change", id, target.role + "→" + role, { subject: id, targetType: "user", before: target.role, after: role });
  return json({ ok: true });
}
