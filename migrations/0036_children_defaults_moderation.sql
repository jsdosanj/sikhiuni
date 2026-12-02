-- Children's Code defaults, statements of reasons and the India rules reminder
-- (December 2026). Local file only: apply with wrangler d1 execute; never run
-- remotely from a session. Each table is also created on first use by its handler
-- (_messaging.js ensureMessaging, _moderation.js ensureModeration,
-- account/rules-reminder.js), so this file is the record and the way to apply the
-- tables ahead of traffic. All three are deleted with the account they belong to
-- and included in the account export.
--
-- dm_prefs: the learner's "Messages with classmates" switch. New accounts get a row
-- with peer_dms=0 when created. NO BACKFILL on purpose: no row means an account made
-- before this change, which keeps the behaviour it was told about (on).
CREATE TABLE IF NOT EXISTS dm_prefs (user_id TEXT PRIMARY KEY, peer_dms INTEGER NOT NULL, updated_at INTEGER NOT NULL);
--
-- The activity timer needs no schema change: new accounts get an activity_prefs row
-- (migrations/0034) with enabled=0 when created; no row keeps the old default (on).
--
-- moderation_decisions: one row per removal by a teacher or administrator (forum
-- post hidden, upload rejected, direct message hidden), with the reason sent to the
-- person affected. user_id = that person; decided_by = the moderator.
CREATE TABLE IF NOT EXISTS moderation_decisions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL, target TEXT, course_id TEXT, ground TEXT NOT NULL, reason TEXT NOT NULL, decided_by TEXT, decided_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_moderation_decisions_user ON moderation_decisions(user_id, decided_at);
--
-- rules_reminders: when the dashboard last showed the reminder of the rules (at most
-- once every 90 days).
CREATE TABLE IF NOT EXISTS rules_reminders (user_id TEXT PRIMARY KEY, shown_at INTEGER NOT NULL);
-- Reversible: DROP TABLE dm_prefs; DROP TABLE moderation_decisions; DROP TABLE rules_reminders;
