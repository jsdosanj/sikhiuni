-- Family account deletion (owner decision, 4 December 2026): deleting an account on
-- sikhi.io, Sikhi University or Panjabi University deletes it on all three
-- (functions/api/family/_family-delete.js; contract in the compliance repo,
-- docs/compliance/family-account-deletion-protocol.md). Local file only: apply with
-- wrangler d1 execute; never run remotely from a session. Additive; the handlers
-- also create both tables on first use.
--
-- Requires the Worker secret FAMILY_DELETE_SECRET, the same value on all three
-- Workers (npx wrangler secret put FAMILY_DELETE_SECRET).
--
-- family_delete_outbox: a sister site that could not be reached when the person
-- deleted here. The email address is kept only until the sister answers, and at
-- most 7 days (daily cron, drainFamilyOutbox).
CREATE TABLE IF NOT EXISTS family_delete_outbox (id TEXT PRIMARY KEY, sister TEXT NOT NULL, email TEXT NOT NULL, created_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT);
-- deleted_account_blocks: for 30 days after a deletion, a sister-site password or
-- sikhi.io first sign-in does not silently create a new account. Holds a keyed
-- one-way hash of the email (identifierRef), never the address. An explicit
-- sign-up clears it; the cron prunes rows older than 30 days.
CREATE TABLE IF NOT EXISTS deleted_account_blocks (email_ref TEXT PRIMARY KEY, deleted_at INTEGER NOT NULL);
