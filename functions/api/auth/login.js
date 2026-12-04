import { verifyFamilyCredentials, familyErrorMessage } from '../../familyCredentials.js';
import { identifierRef } from "../_audit.js";
import { suspendedResponse } from '../_suspension.js';
import { recreationBlocked, RECREATION_BLOCKED_MESSAGE } from '../family/_family-delete.js';
import { isAgeBlocked, startAgeCheck, hasAgeConfirmation, AGE_CHECK_EXISTING_ACCOUNTS, UNDER_AGE_MESSAGE } from './_age.js';
import { newId, sessionCookie, logEvent, json } from "../_lib.js";
import { sessionNeedsMfa } from "./_trusted-device.js";

import { verifyPassword, DUMMY_HASH } from "../../_password.js";

// 10+ failed sign-ins for one account (or one typed identifier with no account)
// within 15 minutes -> one team alert (throttled in sendAuditAlert's caller).
// `ref` is what login_failed stored as its target: the account id, or the keyed
// hash of the typed email/username (never the typed text, 2 December 2026).
async function alertOnLoginBurst(env, ref, subject) {
  try {
    const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM events WHERE action='login_failed' AND target=? AND ts > ?")
      .bind(ref, Date.now() - 15 * 60 * 1000).first();
    if (r && r.n === 10) await logEvent(env, null, "login_failed_burst", ref, "10 failed sign-ins in 15 minutes", { outcome: "fail", subject, targetType: "account" });
  } catch { /* best effort */ }
}

const AGE_STEP_MESSAGE = 'To finish signing in, please tell us the month and year you were born.';
async function holdForAgeStep(env, request, check) {
  if (isAgeBlocked(request)) return json({ error: UNDER_AGE_MESSAGE, code: 'age' }, 403);
  const cookie = await startAgeCheck(env, check);
  return json({ error: AGE_STEP_MESSAGE, code: 'age_required' }, 403, { 'Set-Cookie': cookie });
}

// POST /api/auth/login { identifier, password }
//
// `identifier` is a USERNAME or an EMAIL (2026-09-06), discriminated by `@`.
// That split is unambiguous only because _handle-rules.js's HANDLE_RE forbids
// `@` in a username — the exclusion is load-bearing, not cosmetic.
//
// The legacy { email, password } body is still accepted and mapped straight
// through, so an un-updated client keeps working: the widening is additive,
// and rollback is re-pointing the UI rather than restoring a route.
export async function onRequestPost({ request, env }) {
  let body;
  try { body = await request.json(); } catch { return json({ error: "bad request" }, 400); }
  const identifier = String(body?.identifier || body?.email || "").trim().toLowerCase();
  const password = String(body?.password || "");
  if (!identifier || !password) return json({ error: "Username or email and password required." }, 400);

  let u = identifier.includes("@")
    ? await env.DB.prepare("SELECT id, email, role, password_hash FROM users WHERE email = ?").bind(identifier).first()
    : await env.DB.prepare("SELECT id, email, role, password_hash FROM users WHERE username = ?").bind(identifier).first();
  // Enumeration/timing resistance: always run a hash comparison, even for a
  // nonexistent account or one with no password set yet (magic-link-only).
  // This runs for BOTH branches — an unknown username has to cost the same as
  // an unknown email, or the new lookup becomes an enumeration oracle.
  let via = 'password'; // how this sign-in was proven, for the age step's log line
  const storedHash = u?.password_hash || DUMMY_HASH;
  const passOk = await verifyPassword(password, storedHash);
  if (!u || !u.password_hash || !passOk) {
    const proof = await verifyFamilyCredentials(env, 'sikhiuni.com', identifier, password, verifyPassword, u?.email || null);
    if (!proof.ok) {
      // Audit the failure (never the password). subject = the account, if one exists.
      const ref = u ? u.id : await identifierRef(env, identifier);
      await logEvent(env, null, "login_failed", ref, proof.error || "bad_credentials", { outcome: "fail", subject: u ? u.id : null, targetType: "account" });
      await alertOnLoginBurst(env, ref, u ? u.id : null);
      return json({ error: familyErrorMessage(proof), code: proof.error }, proof.error === 'family_unavailable' ? 503 : 401);
    }
    via = 'family';
    const { email, name } = proof.identity;
    u = await env.DB.prepare('SELECT id,email,role FROM users WHERE email = ?').bind(email).first();
    if (!u) {
      // First sign-in here with a sikhi.io or PanjabiUni password: no local account
      // is made until the age step is answered (owner decision, 2 December 2026;
      // see _age.js). The sign-in is held for 15 minutes and finished by
      // /api/auth/age-confirm.
      // A Sikhi University account deleted in the last 30 days is not silently
      // re-created by a sister-site password (family/_family-delete.js).
      if (await recreationBlocked(env, email)) return json({ error: RECREATION_BLOCKED_MESSAGE, code: 'recreation_blocked' }, 403);
      return holdForAgeStep(env, request, { email, name, source: 'family' });
    }
  }
  if (AGE_CHECK_EXISTING_ACCOUNTS && !(await hasAgeConfirmation(env, u.id))) {
    return holdForAgeStep(env, request, { email: u.email, source: via, userId: u.id });
  }

  const suspended = await suspendedResponse(env, u.id);
  if (suspended) return suspended;

  const sid = newId() + newId();
  const expires = Date.now() + 30 * 24 * 60 * 60 * 1000;
  // Enrolled users need the MFA step unless this browser is a remembered (trusted) device.
  const mfaEnrolled = await sessionNeedsMfa(env, request, u.id);
  await env.DB.prepare("INSERT INTO sessions (id, user_id, expires_at, mfa_ok) VALUES (?,?,?,?)")
    .bind(sid, u.id, expires, mfaEnrolled ? 0 : 1).run();
  await logEvent(env, { id: u.id, role: u.role }, "login", u.id, via, { subject: u.id, targetType: "account" });

  return json({ ok: true, mfaRequired: mfaEnrolled }, 200, { "Set-Cookie": sessionCookie(sid, 30 * 24 * 60 * 60) });
}
