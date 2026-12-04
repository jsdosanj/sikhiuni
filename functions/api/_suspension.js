// Account suspension (user controls audit, 4 December 2026, M11). The Terms say we
// may suspend an account that breaks them and tell the holder why. An administrator
// suspends from admin/users.js (action "suspend", with a reason category and an
// optional number of days; no days means until we lift it). Suspending:
//   - ends every session at once, so nothing more can be posted;
//   - refuses every new sign-in (password, sister-site password, sikhi.io, reset
//     code, age step) until it ends or is lifted;
//   - sends the statement of reasons (_moderation.js, kind "suspension").
// The account and its data are kept; the holder can still ask us to delete it.
// One row per account; lifting deletes the row. Deleted with the account.
import { schemaOnce } from "./_schema-once.js";
import { json } from "./_lib.js";

export const SUSPENDED_MESSAGE = "This account is suspended, so you can't sign in. We emailed the account holder the reason and how to appeal. Questions: akaal@sikhi.io.";
export const MAX_SUSPENSION_DAYS = 365;

export function ensureSuspensions(env) {
  return schemaOnce(env.DB, "account_suspensions", () => env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS account_suspensions (user_id TEXT PRIMARY KEY, ground TEXT NOT NULL, reason TEXT NOT NULL, decided_by TEXT, suspended_at INTEGER NOT NULL, until INTEGER)"
  ).run());
}

/** The live suspension row for an account, or null (an expired one counts as none). */
export async function activeSuspension(env, userId, now = Date.now()) {
  if (!userId) return null;
  await ensureSuspensions(env);
  const row = await env.DB.prepare("SELECT ground, reason, suspended_at, until FROM account_suspensions WHERE user_id=?").bind(userId).first();
  return row && (row.until == null || row.until > now) ? row : null;
}

/** A 403 response when the account is suspended, else null. For every sign-in path. */
export async function suspendedResponse(env, userId) {
  return (await activeSuspension(env, userId)) ? json({ error: SUSPENDED_MESSAGE, code: "suspended" }, 403) : null;
}
