# Retention schedule: Sikhi University

Draft, 3 December 2026, from the code at HEAD 97cca40. "In code" means the code enforces it. "Provider" means a period the provider publishes, not checked in the account. "Proposed" needs the owner's decision. The public summary is in `site/legal.html:173-191`; change both together. Not legal advice.

| Record | Where | Period | Trigger | How it is enforced | Status |
|---|---|---|---|---|---|
| Account | `users` | Life of the account | Account deletion | `functions/api/account/delete.js` (about 50 tables, R2 objects) | In code. No rule for inactive accounts (`site/legal.html:173`) |
| Sessions | `sessions` | 30 days, sliding | Expiry, sign-out, deletion | `login.js:188`, `me.js:5, 70`; daily purge `worker.js:405-443` | In code |
| Registration, reset and age tickets | `pending_registrations`, `password_reset_codes`, `pending_age_checks` | 15 minutes | Expiry or answer | Daily purge `_purge.js:5-8` (16:00 UTC, up to 1,000 rows per table) | In code |
| SSO token hashes | `used_sso_tokens` | 1 day | Age | `_purge.js:9` | In code |
| Retired sign-in links | `magic_tokens` | Until expiry | Expiry | `worker.js:412` | In code; feature returns 410 |
| MFA trusted devices | `mfa_trusted_devices` | 30 days | Expiry | `_audit.js:189` | In code |
| Age outcome | `age_confirmations` | Life of the account | Deletion | Schema | In code. No date of birth stored |
| Enrolment consent | `course_consents` | Until unenrolment | Unenrolment deletes it | `enrollments.js:48-56` | In code |
| Enrolment and progress | `enrollments`, `progress` | Until unenrolment or deletion | Unenrolment deletes both | `enrollments.js:48-56` | In code |
| Submissions, quiz attempts, attendance, badges, certificates | Coursework tables | Life of the account | **Kept after unenrolment**; deleted with the account | `account/delete.js` | In code; disclosed (`site/legal.html:108`). Proposed: delete on unenrolment unless the learner asks to keep certificates, because withdrawal of consent should stop processing of course records |
| Journals, polls, peer reviews, accommodations | Coursework tables | Life of the account | Deletion | `account/delete.js` | In code. Proposed: delete accommodation notes at course end |
| Forum posts, DMs, group posts | Social tables | Life of the account | Deletion (DMs deleted for both people) | `account/delete.js` | In code. Proposed: a period for reports and moderation decisions (24 months) |
| Activity time | `daily_activity`, `activity_prefs` | Life of the account | Learner deletes history or account | `activity/settings.js` | In code |
| Notifications | `notifications` | Read 90 days; all 180 days | Age | `_notify.js:222-227` | In code |
| Push subscriptions | `push_subs` | **None set** | Browser unsubscribes | | Proposed: delete endpoints that fail delivery or are unused for 12 months |
| Teacher profiles and photos | `teacher_profiles`, R2 `media/teachers/` | Life of the account | Deletion | `account/delete.js` | In code |
| Course drafts and organisation courses | `course_drafts`, `studio_inbound` | **None set** | | | Proposed: as Panjabi University, 12 months after withdrawal |
| Cohorts, assignments and rows a teacher created | Teaching tables | **Kept** after the teacher's account deletion, with a dangling owner id | | | Proposed: reassign or delete with the course |
| Audit log | `events` | Learning actions 180 days; all others 730 days; IP, user agent and country removed at 90 days | Age; on account deletion identifiers are removed but `target` and `detail` remain | `_audit.js:129-149, 180-192` | In code. **Gap:** enrol, unenrol, pass and certificate events (not in `LEARNING_ACTIONS`, `_audit.js:22-25`) keep course ids and scores for 730 days, including after consent is withdrawn. Proposed: add them to the 180-day list and remove `target` and `detail` on deletion |
| Rate limits | `rate_limits` | Up to 1 hour | Window end | Daily purge `worker.js:410` | In code. Keys contain the raw IP or an email address |
| Honeypot | `honeypot_events`, `honeypot_blocks` | 14 days; blocks 24 hours or 7 days | Age; block end | `_purge.js:10-13` | In code once `HONEYPOT_SALT` is set |
| Contact, feedback and content reports | `feedback` | **None set** (`site/legal.html:188`) | | | Proposed: 12 months after closure; CSEA reports and their records at least 1 year (csea procedure) |
| Translation cache | KV `TRANSLATIONS` | 180 days | TTL | `translate.js:90-95` | In code; not personal data |
| Uploads | R2 `MEDIA` | Until deleted | Account deletion removes them | `account/delete.js` | In code. No lifecycle rule |
| Worker logs | Workers Logs | Provider: about 7 days | | **100% sampling**, raw IP in over-limit lines | Provider period; proposed: sample at 10% outside incidents, as sikhi.io does |
| Database recovery | D1 Time Travel | Provider: 30 days | Rolling | | Notice states 30 days; not verified |
| Sent email | Resend | Provider: 30 days, 7-day backups | Rolling | | Shared account |
| Browser storage | `su_v1_*` and others | Until cleared | Account deletion clears `su_v1_*` only; sign-out clears nothing | `dashboard.astro:389-390` | Proposed: clear local notes and journal drafts on sign-out on shared devices |

## Gaps to close

1. Code: audit retention for enrolment-related actions (above).
2. Code: Workers Logs sampling 100% with raw IP lines; reduce.
3. Code: delete course records on unenrolment, or record a separate basis for keeping them.
4. Owner: periods for feedback and reports, push subscriptions, drafts and organisation courses.
5. Owner: same India retention decision as sikhi.io (DPDP Rule 8(3), IT Rules 3(1)(h)).
