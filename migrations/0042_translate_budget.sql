-- Daily budget for /api/translate (cost-abuse audit 2026-12-04, row S1 and C12).
-- One row per UTC day per meter: "translate" (site total) and
-- "translate|<sha256 of day + IP /64>" (per client). The handler adds the
-- number of uncached texts BEFORE calling Workers AI, only while the row stays
-- within its budget; if it cannot, the texts come back in English.
-- Rows older than 7 days are deleted by the daily cron (worker.js pruneExpired).
--
-- NOT APPLIED. Apply with:
--   npx wrangler d1 migrations apply sikh-university --remote
-- Until it is applied, machine translation returns English (fails closed).
CREATE TABLE IF NOT EXISTS cost_meter (
  day TEXT NOT NULL,
  meter TEXT NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, meter)
);
