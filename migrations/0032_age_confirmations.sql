-- Age step for every path that creates an account (owner decision, 2 December 2026).
-- The minimum age is 16 on sikhi.io, Sikhi University and PanjabiUni.
--
-- age_confirmations: one row per account. It records only that the person confirmed
-- they were at least `floor` years old, and when. The date of birth is never stored.
-- pending_age_checks: a sign-in from sikhi.io, or with a sister-site password, held
-- for at most 15 minutes until its age step is answered; deleted when answered.
--
-- functions/api/auth/_age.js also creates both tables on first use.
-- Reversible: both tables are new and nothing else references them:
--   DROP TABLE age_confirmations; DROP TABLE pending_age_checks;
CREATE TABLE IF NOT EXISTS age_confirmations (user_id TEXT PRIMARY KEY, floor INTEGER NOT NULL, confirmed_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS pending_age_checks (ticket TEXT PRIMARY KEY, email TEXT NOT NULL, name TEXT, marketing INTEGER NOT NULL DEFAULT 0, source TEXT NOT NULL, user_id TEXT, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_pending_age_checks_email ON pending_age_checks(email);
