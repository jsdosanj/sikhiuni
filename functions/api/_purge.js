// Expired-row purges (2 December 2026): [table, timestamp column, keep for ms after it].
// used_sso_tokens only blocks a replay until the token's own expiry; sso.js refuses
// any token valid for more than 10 minutes, so keeping hashes for a day is ample.
export const PURGE_BATCH = 1000;
export const EXPIRED_ROW_PURGES = [
  ["pending_registrations", "expires_at", 0],
  ["password_reset_codes", "expires_at", 0],
  ["pending_age_checks", "expires_at", 0],
  ["used_sso_tokens", "used_at", 24 * 60 * 60 * 1000],
  // Honeypot trap events are security personal data: kept 14 days, then deleted.
  ["honeypot_events", "created_at", 14 * 24 * 60 * 60 * 1000],
  // Expired temporary blocks (until in the past) are no longer enforced; clear them.
  ["honeypot_blocks", "until", 0],
];


/** The bounded DELETE statements for the purges above: [table, sql, cutoffMs]. */
export function expiredRowPurges(nowMs) {
  return EXPIRED_ROW_PURGES.map(([table, column, keepMs]) => [
    table,
    `DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${column} < ?1 LIMIT ${PURGE_BATCH})`,
    nowMs - keepMs,
  ]);
}
