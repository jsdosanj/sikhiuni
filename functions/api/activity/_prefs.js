import { schemaOnce } from "../_schema-once.js";

// The daily activity timer's per-user switch (owner request, 2 December 2026).
//
// No row means the default. The default stays ON (disclosed in the privacy
// notice); flip ACTIVITY_TIMER_DEFAULT to false to make the timer opt-in for
// everyone who has not chosen. A saved choice always wins over the default.
export const ACTIVITY_TIMER_DEFAULT = true;

export function ensureActivityPrefs(env) {
  return schemaOnce(env.DB, "activity_prefs", () => env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS activity_prefs (user_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL, updated_at INTEGER NOT NULL)"
  ).run());
}

/** True when the timer may record for this user. */
export async function activityTimerOn(env, userId) {
  await ensureActivityPrefs(env);
  const row = await env.DB.prepare("SELECT enabled FROM activity_prefs WHERE user_id = ?").bind(userId).first();
  return row ? row.enabled === 1 : ACTIVITY_TIMER_DEFAULT;
}

export async function setActivityTimer(env, userId, enabled) {
  await ensureActivityPrefs(env);
  await env.DB.prepare(
    "INSERT INTO activity_prefs (user_id, enabled, updated_at) VALUES (?, ?, ?) " +
    "ON CONFLICT(user_id) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at"
  ).bind(userId, enabled ? 1 : 0, Date.now()).run();
}
