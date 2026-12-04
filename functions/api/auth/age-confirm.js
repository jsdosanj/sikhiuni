import { newId, sessionCookie, isAdminEmail, logEvent, json } from "../_lib.js";
import { insertUserWithOptin, sendWelcomeEmail } from "./_onboarding.js";
import { sessionNeedsMfa } from "./_trusted-device.js";
import { suspendedResponse } from "../_suspension.js";
import {
  AGE_TICKET_COOKIE, UNDER_AGE_MESSAGE, AGE_BLOCK_SET_COOKIE,
  isAgeBlocked, checkBirthDate, takeAgeCheck, dropAgeCheck, recordAgeConfirmation,
  resolveAgeRule, ipCountryOf,
} from "./_age.js";

// GET /api/auth/age-confirm -> { country: "GB" | null }
//
// The smallest thing the age step needs to preselect the country select: this
// browser's own Cloudflare country, never anyone else's. No store, so a shared
// cache cannot hand one person's country to the next.
export async function onRequestGet({ request }) {
  return json({ country: ipCountryOf(request) }, 200, { "Cache-Control": "no-store" });
}

// POST /api/auth/age-confirm { birthMonth, birthYear, country }
//
// Finishes a sign-in that was held for the age step (see _age.js): the first
// sign-in here from sikhi.io, or with a sikhi.io or PanjabiUni password. The
// waiting sign-in is found only through its httpOnly cookie, and is used once.
//
// Old enough: the local account is created (or, for an existing account when
// AGE_CHECK_EXISTING_ACCOUNTS is on, found), the confirmation is recorded and a
// session starts. Under the minimum age: the waiting sign-in, and with it the
// email address, is deleted; no account is made.

const CLEAR_TICKET = `${AGE_TICKET_COOKIE}=; Path=/api/auth; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;

export async function onRequestPost(context) {
  const { request, env } = context;
  let body;
  try { body = await request.json(); } catch { return json({ error: "bad request" }, 400); }

  if (isAgeBlocked(request)) {
    await dropAgeCheck(env, request);
    return json({ error: UNDER_AGE_MESSAGE, code: "age" }, 403, { "Set-Cookie": CLEAR_TICKET });
  }

  // The declared country is required; a missing or invalid one is a neutral 400
  // and leaves the waiting sign-in in place for another try (no block cookie).
  const rule = resolveAgeRule(request, body);
  if (!rule.ok) return rule.response;

  const answer = checkBirthDate(body, rule.floor);
  if (!answer.ok) {
    if (answer.response.status === 403) {
      await dropAgeCheck(env, request);
      const headers = new Headers({ "content-type": "application/json" });
      headers.append("Set-Cookie", AGE_BLOCK_SET_COOKIE);
      headers.append("Set-Cookie", CLEAR_TICKET);
      return new Response(JSON.stringify({ error: UNDER_AGE_MESSAGE, code: "age" }), { status: 403, headers });
    }
    return answer.response; // no date given: the waiting sign-in stays for another try
  }

  const pending = await takeAgeCheck(env, request);
  if (!pending) return json({ error: "That sign-in expired. Please sign in again.", code: "no_pending_check" }, 400, { "Set-Cookie": CLEAR_TICKET });

  const now = Date.now();
  const source = pending.source === "sso" ? "sso:sikhi.io" : pending.source === "password" ? "password" : "family";
  let user;
  if (pending.user_id) {
    user = await env.DB.prepare("SELECT id, role FROM users WHERE id = ?").bind(pending.user_id).first();
    if (!user) return json({ error: "That sign-in expired. Please sign in again.", code: "no_pending_check" }, 400, { "Set-Cookie": CLEAR_TICKET });
    await recordAgeConfirmation(env, user.id, now, rule.floor, rule.rule);
  } else {
    user = await env.DB.prepare("SELECT id, role FROM users WHERE email = ?").bind(pending.email).first();
    if (user) {
      // Made by another sign-in while this one waited: same person, same email.
      await recordAgeConfirmation(env, user.id, now, rule.floor, rule.rule);
    } else {
      const id = newId();
      // Only a sikhi.io sign-in has ever granted admin from ADMIN_EMAILS on first
      // landing; a sister-site password never did. Unchanged here.
      const role = pending.source === "sso" && isAdminEmail(env, pending.email) ? "admin" : "learner";
      // Recorded first, so an account never exists without its age record.
      await recordAgeConfirmation(env, id, now, rule.floor, rule.rule);
      try {
        await insertUserWithOptin(env, {
          id, email: pending.email, name: pending.name || null, role, createdAt: now,
          emailVerified: true, marketing: pending.marketing === 1,
        });
      } catch (e) {
        await env.DB.prepare("DELETE FROM age_confirmations WHERE user_id = ?").bind(id).run().catch(() => {});
        if (!/UNIQUE constraint/i.test(String(e && e.message || e))) throw e;
        user = await env.DB.prepare("SELECT id, role FROM users WHERE email = ?").bind(pending.email).first();
        if (!user) return json({ error: "Unable to finish signing you in. Please try again." }, 503, { "Set-Cookie": CLEAR_TICKET });
        await recordAgeConfirmation(env, user.id, now, rule.floor, rule.rule);
      }
      if (!user) {
        user = { id, role };
        await logEvent(env, user, "user_created", user.id, source, { subject: user.id, targetType: "account" });
        if (role === "admin") await logEvent(env, user, "admin_granted", id, "ADMIN_EMAILS via sso", { subject: id, targetType: "user", after: "admin" });
        if (pending.source === "sso") sendWelcomeEmail(context, pending.email, pending.name || null);
      }
    }
  }

  const suspended = await suspendedResponse(env, user.id);
  if (suspended) return suspended;
  const sid = newId() + newId();
  const mfaRequired = await sessionNeedsMfa(env, request, user.id);
  await env.DB.prepare("INSERT INTO sessions (id, user_id, expires_at, mfa_ok) VALUES (?,?,?,?)")
    .bind(sid, user.id, now + 30 * 24 * 60 * 60 * 1000, mfaRequired ? 0 : 1).run();
  await logEvent(env, user, "login", user.id, source, { subject: user.id, targetType: "account" });

  const headers = new Headers({ "content-type": "application/json" });
  headers.append("Set-Cookie", sessionCookie(sid, 30 * 24 * 60 * 60));
  headers.append("Set-Cookie", CLEAR_TICKET);
  return new Response(JSON.stringify({ ok: true, mfaRequired }), { status: 200, headers });
}
