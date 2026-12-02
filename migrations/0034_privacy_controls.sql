-- Privacy controls (owner request, 2 December 2026). Each handler also creates its
-- table on first use (activity/_prefs.js, _course-consent.js, _audit.js), so this file
-- is the record and the way to apply them ahead of traffic.
--
-- activity_prefs: the learner's switch for the daily activity timer. No row = the
-- default in ACTIVITY_TIMER_DEFAULT (on). Deleted with the account.
CREATE TABLE IF NOT EXISTS activity_prefs (user_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL, updated_at INTEGER NOT NULL);
--
-- course_consents: explicit consent to keep a record of studying a course or programme
-- (it can reveal religious belief). The exact sentence shown and its version are stored
-- with the time. Leaving the course deletes the row. Deleted with the account.
CREATE TABLE IF NOT EXISTS course_consents (user_id TEXT NOT NULL, kind TEXT NOT NULL, target_id TEXT NOT NULL, wording TEXT NOT NULL, version TEXT NOT NULL, consented_at INTEGER NOT NULL, PRIMARY KEY (user_id, kind, target_id));
--
-- events.redacted_at: set when account deletion removed a person's identifiers from an
-- audit row (target nulled). The row keeps its stored hash so the chain still links;
-- verifyChain skips the content check for redacted rows. Not part of the hash.
-- Not re-runnable (ADD COLUMN); _audit.js skips it if the column exists.
-- Reversible: ALTER TABLE events DROP COLUMN redacted_at; DROP TABLE activity_prefs; DROP TABLE course_consents;
ALTER TABLE events ADD COLUMN redacted_at INTEGER;
--
-- Old audit rows stored the typed email address or username in `target` for sign-in
-- events. New rows store the account id, or a keyed hash when no account matches.
-- Existing rows are NOT rewritten here (that would break the hash chain); they are
-- redacted per person on account deletion, and age out at 2 years.
