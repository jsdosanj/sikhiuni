import { newId, sessionCookie, isAdminEmail, logEvent } from "../_lib.js";
import { sessionNeedsMfa } from "./_trusted-device.js";
import { verifySsoToken, safeSsoReturnPath } from "../../_sso.js";
import { activeSuspension, SUSPENDED_MESSAGE } from "../_suspension.js";
import { recreationBlocked, RECREATION_BLOCKED_MESSAGE } from "../family/_family-delete.js";
import { isAgeBlocked, startAgeCheck, hasAgeConfirmation, AGE_CHECK_EXISTING_ACCOUNTS, UNDER_AGE_MESSAGE } from "./_age.js";

export const SSO_MAX_TOKEN_LIFETIME_MS = 10 * 60 * 1000;

async function sha256Hex(input) {
  const bytes = new TextEncoder().encode(input);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

// GET /api/auth/sso?sso_token=...&return=/some/path
//
// Consumer side of the cross-domain handoff minted by sikhi.io's
// GET /api/sso/issue. Verifies the token, finds-or-creates a local user by
// email (same MFA-aware session logic as functions/api/auth/verify.js's
// magic-link path -- an SSO login is a real login and must respect an
// existing account's security settings, not just skip them for a
// newly-provisioned one), then redirects to a same-origin-only `return`
// path (never an absolute URL -- that would make this an open redirect off
// a trusted-looking sikhiuni.com link).
export async function onRequestGet(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const token = url.searchParams.get("sso_token") || "";
  const returnPath = url.searchParams.get("return") || "/dashboard.html";
  const base = env.SITE_URL || url.origin;

  const safeReturn = safeSsoReturnPath(returnPath);
  const dest = `${base}${safeReturn}`;
  const fail = (msg) => Response.redirect(`${base}/login.html?error=${encodeURIComponent(msg)}`, 302);

  const secret = env.SSO_SHARED_SECRET;
  if (!secret) return fail("Sign-in via sikhi.io is not configured yet.");

  const payload = await verifySsoToken(token, secret);
  if (!payload) return fail("This sign-in link is invalid or expired.");

  // Hub-and-spoke enforcement (Decision 3 of
  // .cc/plan-sso-receiver-punjabiuni-sikhiuni.md, in sikhi.io's repo):
  // sikhi.io is the only token issuer today, but verifySsoToken itself
  // (functions/_sso.js) deliberately doesn't check `iss` -- it stays a
  // generic verifier. All three sites currently share ONE secret, so
  // without this check a token minted by (or forged as coming from) any
  // other secret-holder would be accepted just as readily as one actually
  // minted by sikhi.io.
  if (payload.iss !== "sikhi.io") return fail("This sign-in link is invalid or expired.");

  // sikhi.io mints 60-second tokens (verifySsoToken has already required a numeric,
  // unexpired exp). Refuse anything valid for longer than 10 minutes, so the daily purge of used_sso_tokens (kept 1 day) can never let a
  // still-valid token be replayed.
  if (typeof payload.exp === "number" && payload.exp > Date.now() + SSO_MAX_TOKEN_LIFETIME_MS) return fail("This sign-in link is invalid or expired.");

  // One-time token consumption: a valid handoff must mint exactly one local
  // session, even before exp. A replay sees INSERT OR IGNORE change-count 0.
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS used_sso_tokens (token_hash TEXT PRIMARY KEY, used_at INTEGER NOT NULL)"
  ).run();
  const tokenHash = await sha256Hex(token);
  const consume = await env.DB.prepare(
    "INSERT OR IGNORE INTO used_sso_tokens (token_hash, used_at) VALUES (?,?)"
  ).bind(tokenHash, Date.now()).run();
  if (consume?.meta && consume.meta.changes === 0) return fail("This sign-in link is invalid or expired.");

  // Lower-cased, as every other path stores and looks up email (audit S4): a
  // token for "Name@Example.com" must find the account "name@example.com".
  const email = String(payload.email).trim().toLowerCase();
  let user = await env.DB.prepare("SELECT id, role FROM users WHERE email = ?").bind(email).first();
  const wantAdmin = isAdminEmail(env, email);
  // The local URL to come back to after an age step, carried in the query string.
  const ageStep = `${base}/login.html?age=1&next=${encodeURIComponent(safeReturn)}`;
  if (!user) {
    // FIRST LANDING = this person's signup moment here. No account is made until
    // the age step is answered (owner decision, 2 December 2026; see _age.js):
    // the sign-in is held for 15 minutes and finished by /api/auth/age-confirm,
    // which is also the one place that seeds marketing_optin from the token's
    // optional `marketingOptIn` claim and mails the welcome. Absence of the claim
    // reads as no consent. On every LATER login the existing-user branch below
    // runs instead and never touches the column -- a choice made on this site
    // must win over the hub's echo of it.
    if (isAgeBlocked(request)) return fail(UNDER_AGE_MESSAGE);
    // Deleted here in the last 30 days: no silent re-creation (family/_family-delete.js).
    if (await recreationBlocked(env, email)) return fail(RECREATION_BLOCKED_MESSAGE);
    const cookie = await startAgeCheck(env, {
      email, name: payload.name || null, marketing: payload.marketingOptIn === true, source: "sso",
    });
    return new Response(null, { status: 302, headers: { Location: ageStep, "Set-Cookie": cookie } });
  } else if (wantAdmin && user.role !== "admin") {
    await env.DB.prepare("UPDATE users SET role='admin' WHERE id=?").bind(user.id).run();
    await logEvent(env, user, "admin_granted", user.id, "ADMIN_EMAILS via sso", { subject: user.id, targetType: "user", before: user.role, after: "admin" });
    user = { ...user, role: "admin" };
  }
  if (AGE_CHECK_EXISTING_ACCOUNTS && !(await hasAgeConfirmation(env, user.id))) {
    if (isAgeBlocked(request)) return fail(UNDER_AGE_MESSAGE);
    const cookie = await startAgeCheck(env, { email, source: "sso", userId: user.id });
    return new Response(null, { status: 302, headers: { Location: ageStep, "Set-Cookie": cookie } });
  }

  if (await activeSuspension(env, user.id)) return fail(SUSPENDED_MESSAGE);

  const sid = newId() + newId();
  const expires = Date.now() + 30 * 24 * 60 * 60 * 1000; // 30 days, matches verify.js
  const mfaEnrolled = await sessionNeedsMfa(env, request, user.id);
  await env.DB.prepare("INSERT INTO sessions (id, user_id, expires_at, mfa_ok) VALUES (?,?,?,?)")
    .bind(sid, user.id, expires, mfaEnrolled ? 0 : 1).run();
  await logEvent(env, user, "login", user.id, "sso:sikhi.io", { subject: user.id, targetType: "account" });

  const location = mfaEnrolled ? `${base}/mfa.html` : dest;
  return new Response(null, {
    status: 302,
    headers: { Location: location, "Set-Cookie": sessionCookie(sid, 30 * 24 * 60 * 60) },
  });
}
