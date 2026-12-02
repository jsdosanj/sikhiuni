import { json, requireUser, logEvent, parseBody, readCookie, sessionCookie } from "../../_lib.js";
import { decryptSecret, verifyTotp, sha256Hex } from "../../_totp.js";
import { revokeTrustedDevices } from "../_trusted-device.js";

// POST /api/auth/mfa/disable { code } -> requires a current code (TOTP or an
// unused backup code) before turning MFA off, so a hijacked (but not
// MFA-verified) session can't disable protection on its own. 5 wrong codes on
// one session end that session, exactly as in verify.js, so the code cannot be
// guessed one request after another (audit S2, 2026-12-02).
export async function onRequestPost({ request, env }) {
  const { user, error } = await requireUser(env, request);
  if (error) return error;
  const { body, error: bodyError } = await parseBody(request);
  if (bodyError) return bodyError;

  const mfa = await env.DB.prepare("SELECT secret_enc, enabled_at FROM user_mfa WHERE user_id=?").bind(user.id).first();
  if (!mfa || !mfa.enabled_at) return json({ error: "mfa not enabled" }, 400);

  const code = String(body.code == null ? "" : body.code).trim();
  const secret = await decryptSecret(env.MFA_ENC_KEY, mfa.secret_enc);
  let ok = await verifyTotp(secret, code, { window: 1 });
  if (!ok && code) {
    const hash = await sha256Hex(code.toUpperCase());
    const backup = await env.DB.prepare(
      "SELECT code_hash FROM mfa_backup_codes WHERE user_id=? AND code_hash=? AND used_at IS NULL"
    ).bind(user.id, hash).first();
    if (backup) ok = true;
  }
  if (!ok) {
    await logEvent(env, user, "mfa_failed", user.id, "disable", { outcome: "fail", subject: user.id, targetType: "account" });
    const sid = readCookie(request, "su_session");
    const row = await env.DB.prepare("UPDATE sessions SET mfa_fail_count = mfa_fail_count + 1 WHERE id=? RETURNING mfa_fail_count")
      .bind(sid).first();
    const fails = row ? row.mfa_fail_count : 1;
    if (fails >= 5) {
      await env.DB.prepare("DELETE FROM sessions WHERE id=?").bind(sid).run();
      await logEvent(env, user, "mfa_session_locked", user.id, "disable");
      return json({ error: "too many failed attempts, please sign in again" }, 401, {
        "Set-Cookie": sessionCookie("", 0),
      });
    }
    return json({ error: "invalid code" }, 400);
  }

  await env.DB.prepare("DELETE FROM user_mfa WHERE user_id=?").bind(user.id).run();
  await env.DB.prepare("DELETE FROM mfa_backup_codes WHERE user_id=?").bind(user.id).run();
  await revokeTrustedDevices(env, user.id);
  await logEvent(env, user, "mfa_disabled", user.id, null);
  return json({ ok: true });
}
