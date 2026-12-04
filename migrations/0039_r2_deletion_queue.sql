-- Account deletion is atomic (user controls audit, 4 December 2026, M5). Local file
-- only: apply with wrangler d1 execute; never run remotely from a session.
--
-- Stored files (R2) cannot be part of a D1 transaction, so account deletion writes
-- the keys of the person's files into this queue inside the same batch that deletes
-- their rows, then deletes the files. A file that could not be deleted stays queued
-- and the daily cron retries it (functions/api/account/_erase.js
-- drainR2DeletionQueue). Holds object keys only. Additive; the handler also creates
-- the table on first use.
CREATE TABLE IF NOT EXISTS r2_deletion_queue (key TEXT PRIMARY KEY, queued_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT);
