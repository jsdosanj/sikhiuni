import { schemaOnce } from "../_schema-once.js";
import { ageConfirmedOrOff } from "../auth/_age.js";

// The daily activity timer's per-user switch (owner request, 2 December 2026).
//
// Children's Code standard 7 (high-privacy defaults; UK GDPR Art. 25(1A)): the timer
// is OFF by default for new accounts. ACTIVITY_TIMER_DEFAULT is the setting a new
// account starts with; _new-account-defaults.js writes it as a row when the account
// is created. No row means an account made before that change, which keeps the
// behaviour it was told about when it signed up (on) until its owner chooses.
// A saved choice always wins.
export const ACTIVITY_TIMER_DEFAULT = false;
export const ACTIVITY_TIMER_EXISTING_ACCOUNT = true;

export function ensureActivityPrefs(env) {
  return schemaOnce(env.DB, "activity_prefs", () => env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS activity_prefs (user_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL, updated_at INTEGER NOT NULL)"
  ).run());
}

/** True when the timer may record for this user. */
export async function activityTimerOn(env, userId) {
  await ensureActivityPrefs(env);
  const row = await env.DB.prepare("SELECT enabled FROM activity_prefs WHERE user_id = ?").bind(userId).first();
  // Off for an account with no age record until its holder confirms the age rule (H1).
  return ageConfirmedOrOff(env, userId, row ? row.enabled === 1 : ACTIVITY_TIMER_EXISTING_ACCOUNT);
}

export async function setActivityTimer(env, userId, enabled) {
  await ensureActivityPrefs(env);
  await env.DB.prepare(
    "INSERT INTO activity_prefs (user_id, enabled, updated_at) VALUES (?, ?, ?) " +
    "ON CONFLICT(user_id) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at"
  ).bind(userId, enabled ? 1 : 0, Date.now()).run();
}
