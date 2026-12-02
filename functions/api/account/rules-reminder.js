import { json, getUser } from "../_lib.js";
import { schemaOnce } from "../_schema-once.js";

// Periodic reminder of the rules to account holders (India IT Rules 2021, rule 3(1)(c):
// users are told of the rules, the privacy notice and the consequences of breaking them
// at least once every three months). Shown on the dashboard at most once every 90 days.
// GET  /api/account/rules-reminder -> { due }   due when never shown, or last shown 90+ days ago
// POST /api/account/rules-reminder -> { ok }    records that it was shown now
// The only thing stored is the time it was last shown (deleted with the account).
export const RULES_REMINDER_INTERVAL_DAYS = 90;
const DAY = 24 * 60 * 60 * 1000;

function ensureTable(env) {
  return schemaOnce(env.DB, "rules_reminders", () => env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS rules_reminders (user_id TEXT PRIMARY KEY, shown_at INTEGER NOT NULL)"
  ).run());
}

/** Pure: is the reminder due, given when it was last shown (or null)? */
export function reminderDue(shownAt, now = Date.now()) {
  return !shownAt || now - shownAt >= RULES_REMINDER_INTERVAL_DAYS * DAY;
}

export async function onRequestGet({ request, env }) {
  const user = await getUser(env, request);
  if (!user) return json({ error: "Please sign in." }, 401);
  await ensureTable(env);
  const row = await env.DB.prepare("SELECT shown_at FROM rules_reminders WHERE user_id=?").bind(user.id).first();
  return json({ due: reminderDue(row && row.shown_at) });
}

export async function onRequestPost({ request, env }) {
  const user = await getUser(env, request);
  if (!user) return json({ error: "Please sign in." }, 401);
  await ensureTable(env);
  await env.DB.prepare("INSERT INTO rules_reminders (user_id, shown_at) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET shown_at=excluded.shown_at")
    .bind(user.id, Date.now()).run();
  return json({ ok: true });
}
