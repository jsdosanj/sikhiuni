-- Account suspension (user controls audit, 4 December 2026, M11). Local file only:
-- apply with wrangler d1 execute; never run remotely from a session.
--
-- The Terms promise that we may suspend an account that breaks them and tell the
-- holder why. One row per suspended account (functions/api/_suspension.js);
-- every sign-in path refuses a session while it is live. until NULL means until
-- an administrator lifts it. Deleted with the account; included in the export.
-- Additive; the handler also creates the table on first use.
CREATE TABLE IF NOT EXISTS account_suspensions (user_id TEXT PRIMARY KEY, ground TEXT NOT NULL, reason TEXT NOT NULL, decided_by TEXT, suspended_at INTEGER NOT NULL, until INTEGER);
