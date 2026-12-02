import { newId, readCookie, json } from "../_lib.js";
import { schemaOnce } from "../_schema-once.js";

// The age step for every path that creates a local account (owner decision,
// 2 December 2026): native sign-up, first sign-in from sikhi.io, and first
// sign-in here with a sikhi.io or PanjabiUni password.
//
// The person gives the month and year they were born. Nothing on the form says
// what the cut-off is. We keep only that they confirmed they were old enough,
// when, and which minimum age applied; the date of birth itself is never stored
// or logged. Under the minimum age there is no account, the email address is
// not kept, and a cookie stops a second try with a different answer.

export const MIN_AGE = 16; // the same on sikhi.io, Sikhi University and PanjabiUni

// Accounts made before the minimum age was 16 have no record at that age.
//
// OFF (false): they keep signing in exactly as before.
// ON (true): at the next sign-in (password, sister-site password or sikhi.io), an
// account with no record at MIN_AGE gets the same age step before any session is
// made. Old enough: the record is written and the sign-in finishes. Under the
// minimum age: no session is made and the browser is blocked from retrying, but
// the account and its data are NOT deleted; what happens to them is the owner's
// decision. Turning this on locks people out until they answer, so it needs the
// owner's go-ahead and a notice to existing learners first.
export const AGE_CHECK_EXISTING_ACCOUNTS = false;

export const AGE_BLOCK_COOKIE = "su_age_block";
export const AGE_TICKET_COOKIE = "sikhiuni_age_ticket";
const TICKET_TTL_MS = 15 * 60 * 1000;

export const UNDER_AGE_MESSAGE = "Sorry, you can't create an account on Sikhi University right now. You're welcome to keep exploring the free course outlines.";

export function ageInYears(year, month, now = new Date()) {
  const y = Number(year), m = Number(month);
  if (!Number.isInteger(y) || !Number.isInteger(m) || m < 1 || m > 12 || y < 1900 || y > now.getUTCFullYear()) return null;
  // Assume the last day of the birth month: someone born this month counts as not yet a year older.
  let age = now.getUTCFullYear() - y;
  if (now.getUTCMonth() + 1 <= m) age -= 1;
  return age;
}

export function isAgeBlocked(request) {
  return (request.headers.get("cookie") || "").split(/;\s*/).includes(`${AGE_BLOCK_COOKIE}=1`);
}

// 24 hours, scoped to the auth routes. The same cookie is checked by every path
// that can create an account, so an answer given on one cannot be changed on another.
export const AGE_BLOCK_SET_COOKIE = `${AGE_BLOCK_COOKIE}=1; Path=/api/auth; HttpOnly; Secure; SameSite=Lax; Max-Age=86400`;

export function ticketCookie(ticket, maxAgeSec) {
  return `${AGE_TICKET_COOKIE}=${ticket}; Path=/api/auth; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSec}`;
}

/** Check a { birthMonth, birthYear } answer. Returns { ok: true } or { response }. */
export function checkBirthDate(body) {
  const age = ageInYears(body?.birthYear, body?.birthMonth);
  if (age === null) return { response: json({ error: "Please choose the month and year you were born.", code: "birth_date" }, 400) };
  if (age < MIN_AGE) {
    return { response: json({ error: UNDER_AGE_MESSAGE, code: "age" }, 403, { "Set-Cookie": AGE_BLOCK_SET_COOKIE }) };
  }
  return { ok: true };
}

export function ensureAgeTables(env) {
  return schemaOnce(env.DB, "age_v1", async () => {
    // One row per account: that the person confirmed they were at least `floor`
    // years old, and when. No date of birth.
    await env.DB.prepare(
      "CREATE TABLE IF NOT EXISTS age_confirmations (user_id TEXT PRIMARY KEY, floor INTEGER NOT NULL, confirmed_at INTEGER NOT NULL)"
    ).run();
    // A sign-in that is waiting for its age step, for at most 15 minutes. Deleted
    // the moment it is answered, whatever the answer.
    await env.DB.prepare(
      "CREATE TABLE IF NOT EXISTS pending_age_checks (ticket TEXT PRIMARY KEY, email TEXT NOT NULL, name TEXT, marketing INTEGER NOT NULL DEFAULT 0, " +
      "source TEXT NOT NULL, user_id TEXT, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL)"
    ).run();
  });
}

export async function recordAgeConfirmation(env, userId, at = Date.now()) {
  await ensureAgeTables(env);
  await env.DB.prepare("INSERT OR REPLACE INTO age_confirmations (user_id, floor, confirmed_at) VALUES (?,?,?)")
    .bind(userId, MIN_AGE, at).run();
}

export async function hasAgeConfirmation(env, userId) {
  await ensureAgeTables(env);
  const row = await env.DB.prepare("SELECT floor FROM age_confirmations WHERE user_id = ?").bind(userId).first();
  return !!row && Number(row.floor) >= MIN_AGE;
}

/**
 * Hold a sign-in until its age step is answered. Returns the Set-Cookie value that
 * binds the waiting sign-in to this browser. `source` is "sso", "family" (a sikhi.io or
 * PanjabiUni password) or "password" (this site's own password, existing accounts only).
 * `userId` is set only for an existing account (AGE_CHECK_EXISTING_ACCOUNTS).
 */
export async function startAgeCheck(env, { email, name = null, marketing = false, source, userId = null }) {
  await ensureAgeTables(env);
  const now = Date.now();
  await env.DB.prepare("DELETE FROM pending_age_checks WHERE expires_at <= ? OR email = ?").bind(now, email).run();
  const ticket = newId() + newId();
  await env.DB.prepare(
    "INSERT INTO pending_age_checks (ticket, email, name, marketing, source, user_id, expires_at, created_at) VALUES (?,?,?,?,?,?,?,?)"
  ).bind(ticket, email, name, marketing ? 1 : 0, source, userId, now + TICKET_TTL_MS, now).run();
  return ticketCookie(ticket, Math.floor(TICKET_TTL_MS / 1000));
}

/** Take the waiting sign-in for this browser, once. Returns the row or null. */
export async function takeAgeCheck(env, request) {
  const ticket = readCookie(request, AGE_TICKET_COOKIE);
  if (!ticket) return null;
  await ensureAgeTables(env);
  return await env.DB.prepare(
    "DELETE FROM pending_age_checks WHERE ticket = ? AND expires_at > ? RETURNING email, name, marketing, source, user_id"
  ).bind(ticket, Date.now()).first();
}

/** Drop the waiting sign-in for this browser, if any (used when the answer is under age). */
export async function dropAgeCheck(env, request) {
  const ticket = readCookie(request, AGE_TICKET_COOKIE);
  if (!ticket) return;
  await ensureAgeTables(env);
  await env.DB.prepare("DELETE FROM pending_age_checks WHERE ticket = ?").bind(ticket).run();
}
