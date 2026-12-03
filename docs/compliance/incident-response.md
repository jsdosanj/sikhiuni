# Security incident response: Sikhi University

Draft, 3 December 2026. Owner to adopt. Not legal advice.

The shared incident procedure in the sikhi.io repository (`docs/compliance/incident-response.md`) applies: contacts, severity levels, the six steps and the yearly practice. If personal data may be involved, start `breach-response.md` at the same time. For child sexual abuse material, `csea-reporting-procedure.md` in this folder takes priority.

## Facts

- Worker `worker.js` with static pages from `web/dist` (`wrangler.toml:28-30`). Hosts sikhiuni.com and www; sikh-university.com bound outside the file.
- Database D1 `sikh-university` (`DB`); read bindings to `sikhi-accounts` and `punjabiuni-db`; R2 `MEDIA`; KV `TRANSLATIONS`; Workers AI.
- Roles learner, teacher, admin; admin from the `ADMIN_EMAILS` secret; a reviewer flag in `user_flags`. MFA optional for admins (`_lib.js:160-173`).
- Audit log `events` with a hash chain and email alerts to akaal@sikhi.io (`_audit.js`).
- Workers Logs at 100% sampling.
- Daily cron 16:00 UTC runs the purges.

## Containment commands

| Situation | Action |
|---|---|
| Leaked secret | `npx wrangler secret put <NAME>`, deploy, revoke at the supplier. `SSO_SHARED_SECRET`: rotate on all three sites together. `MFA_ENC_KEY`: decrypt and re-encrypt `user_mfa` secrets in a planned step, or reset MFA for everyone |
| Admin misused | Remove the address from `ADMIN_EMAILS`, set `users.role` back, delete that user's rows from `sessions` |
| Abusive user | No suspend button yet: delete their `sessions` rows, mute them in the course (`course_mutes`), hide their posts, and send a statement of reasons (`_moderation.js`) |
| Harmful forum post or upload | Hide or delete; forums are readable without sign-in, so act quickly; send a statement of reasons |
| Attack traffic | Cloudflare WAF or rate-limiting rules on `/api/auth/*`, `/api/contact`, `/api/cohorts`; the in-Worker limiter fails open |
| Bad deploy | `npx wrangler rollback`, or redeploy the last good commit |

## Recovery

Export first (`npx wrangler d1 export sikh-university --remote --output=<private file>`), then restore with D1 Time Travel. Re-run account deletions made since the restore point. Check the audit hash chain after a restore.

## Evidence

The `events` table keeps raw IP addresses for 90 days and other context for up to 730 days. Export the relevant rows to the private incident record at the start; do not copy message content or CSEA material into the record.
