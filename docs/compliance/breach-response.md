# Personal data breach response: Sikhi University

Draft, 3 December 2026. Owner to adopt. Not legal advice.

**The shared procedure applies.** The breach procedure in the sikhi.io repository (`docs/compliance/breach-response.md`) covers Sikhi University by name: the same controller, roles, clocks and country rows (UK, EU, India, Brazil, Vietnam, Japan, Korea, Singapore, New Zealand, Kenya, Mexico, Quebec, Saudi Arabia, UAE, Washington State) and the breach record template. This file lists what differs here.

## What is held here (to judge the risk)

- Accounts with email, name, country, languages, role, password hashes, encrypted MFA secrets.
- Course records under explicit consent that can reveal religious belief: enrolments, progress, quiz answers, certificates, journals (`ropa.md` activity 3).
- Coursework, including **accommodation notes that may concern health** (activity 4). Treat exposure as special category.
- Forum posts and **direct messages**, some between 16 and 17 year olds and adults.
- An audit log with raw IP addresses for up to 90 days.
- Uploads in R2, including submitted PDFs and teacher photos.

Exposure of messages, accommodation notes or course records raises the risk level; consider notifying the people affected in every such case.

## Site-specific steps

| Step | Sikhi University |
|---|---|
| Revoke sessions | `npx wrangler d1 execute sikh-university --remote --command "DELETE FROM sessions WHERE user_id = '<id>'"` (table `sessions`), or without the filter |
| Admin roles | Admin comes from the `ADMIN_EMAILS` secret and is granted at sign-in (`_lib.js:65-68`): remove the address from the secret **and** reset `users.role`, then revoke sessions. MFA is optional for admins |
| Secrets to rotate if exposed | `SSO_SHARED_SECRET` (shared by all three sites), `FAMILY_DELETE_SECRET` (shared by all three sites; signs cross-site account deletion requests, rotate on all three together), `MFA_ENC_KEY` (re-encrypt MFA secrets first), `AUDIT_ID_SALT`, `HONEYPOT_SALT`, `UNSUBSCRIBE_SECRET`, `EXPORT_TOKEN`, `STUDIO_PUBLISH_SECRET`, `VAPID_PRIVATE_KEY`, `RESEND_API_KEY`, `CONTACT_RESEND_API_KEY`, `SIKHI_AGENT_KEYS` |
| Evidence | `events` audit table (hash-chained; IP for 90 days); Workers Logs at 100% sampling (about 7 days); D1 Time Travel for `sikh-university` |
| Cross-site check | This Worker reads `sikhi-accounts` and `punjabiuni-db` (`wrangler.toml:109-117`). Treat a compromise as possibly affecting all three account stores |
| Observers | If observer links are involved, tell both the learner and the observer |
| Messages | If DMs were exposed, both people in each conversation are affected |
| CSEA material | Follow `csea-reporting-procedure.md` in this folder, which keeps its own clocks (NCMEC, NCA, DSA Art. 18, India 2 hours) |

## Detection here

The audit log emails akaal@sikhi.io on security events, throttled to one per action per hour (`_audit.js:36, 193-211`). Use these alerts as the first signal; there is no volume alerting on sign-ins or deletions.
