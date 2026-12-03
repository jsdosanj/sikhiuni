-- Country-aware account age rule (owner decision, 3 December 2026).
--
-- The minimum age is 16 everywhere, and 18 for people who live in India, Kenya
-- or the United Arab Emirates, where the law treats anyone under 18 as a child
-- and requires verifiable parental or guardian consent that we do not collect.
-- The country comes from two signals (Cloudflare's country for the request, and
-- the person's own answer at the age step); the stricter rule applies.
--
-- We keep only the floor that applied (the existing floor column, now possibly
-- 18) and which country rule set it, as a code: "IN", "KE", "AE", or "default"
-- for every other country (including Brazil and Vietnam, which stay at 16). The
-- declared country itself and the IP address are never stored.
--
-- age_confirmations.age_rule_country: the stored rule code. Nullable; existing
-- rows stay NULL (those accounts are unchanged, read as "default").
--
-- pending_registrations.age_floor / .age_rule_country: the floor and rule worked
-- out at register-start, carried to register-complete so the confirmation is
-- recorded at the right floor. Nullable; a row written before this change reads
-- as 16 / "default".
--
-- functions/api/auth/_age.js also adds age_rule_country on first use (age_v2),
-- safely for a database that already has the old age_confirmations table.
--
-- Reversible (SQLite has no DROP COLUMN before 3.35; recreate the table if you
-- must, or leave the unused nullable columns in place).
ALTER TABLE age_confirmations ADD COLUMN age_rule_country TEXT;
ALTER TABLE pending_registrations ADD COLUMN age_floor INTEGER;
ALTER TABLE pending_registrations ADD COLUMN age_rule_country TEXT;
