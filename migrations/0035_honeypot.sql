-- Honeypot layer (bot and attacker traps), December 2026. Local file only;
-- apply with wrangler d1 execute (never run remotely from a session). Both
-- tables are also created lazily by functions/api/_honeypot.js on the first
-- recorded event, so a database that has not yet run this migration still fails
-- open (decoys answer 404, nothing is recorded, nothing is blocked) rather than
-- erroring. This file is the record and the way to apply the tables and indexes
-- ahead of traffic.
--
-- honeypot_events: one row per recorded trap hit, debounced to at most one per
-- IP hash per minute. ip_hash is a salted one-way SHA-256 of the client IP
-- (HONEYPOT_SALT secret); the raw address is never stored. severity is 'low'
-- (hidden form field), 'medium' (decoy path or robots trap) or 'high' (canary
-- use). kind names the trap. ua is truncated to 200 characters. created_at is
-- epoch milliseconds. Purged after 14 days by functions/api/_purge.js.
CREATE TABLE IF NOT EXISTS honeypot_events (
  id TEXT PRIMARY KEY,
  ip_hash TEXT NOT NULL,
  path TEXT,
  ua TEXT,
  country TEXT,
  severity TEXT NOT NULL,
  kind TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_honeypot_events_hash_ts ON honeypot_events (ip_hash, created_at);
CREATE INDEX IF NOT EXISTS idx_honeypot_events_ts ON honeypot_events (created_at);
--
-- honeypot_blocks: a temporary block per IP hash. until is epoch milliseconds; a
-- row whose until is in the past is expired (the daily clean-up deletes it, and
-- the block check ignores it). reason is 'threshold' (2 or more trap hits within
-- 24 h -> 24 h block) or 'canary' (canary use -> 7 day block). Only state-changing
-- requests are checked against this table; GET page views and verified search
-- bots never are.
CREATE TABLE IF NOT EXISTS honeypot_blocks (
  ip_hash TEXT PRIMARY KEY,
  until INTEGER NOT NULL,
  reason TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_honeypot_blocks_until ON honeypot_blocks (until);
-- Reversible: DROP TABLE honeypot_events; DROP TABLE honeypot_blocks;
