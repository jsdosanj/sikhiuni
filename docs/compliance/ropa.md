# Record of processing activities: Sikhi University (sikhiuni.com)

Draft, 3 December 2026. Written from the code at HEAD 97cca40 (`worker.js`, `functions/`, `web/`, `schema.sql`, `wrangler.toml`) and the live legal text source `site/legal.html` (read into `web/src/pages/legal.astro` at build time). Not from interviews or production data. Owner to review and adopt. Covers UK GDPR and GDPR Article 30, LGPD Article 37 and DPDPA record-keeping. Not legal advice.

Model: the sikhi.io record (`sikhi.io` repository, `docs/compliance/ropa.md`).

## Controller

- **Controller:** Selfless Services Ltd, a private limited company registered in England and Wales, company number 17062047 ("Since 6 September 2026, Selfless Services Ltd has been the operator and data controller", `site/legal.html`). Updated 4 December 2026 (owner decision: the same date as sikhi.io).
- **Contact:** akaal@sikhi.io (Zoho Mail, US).
- **Grievance Officer (India):** Jasvant Dosanjh (`site/legal.html:315`).
- **Representatives:** "We have not yet appointed a legal representative in the European Union" (`site/legal.html:308`). No UK representative named. See sikhi.io `docs/compliance/representatives.md`.
- **DPO:** none.

## Systems

| Store | What it is | Where |
|---|---|---|
| D1 `DB` (`sikh-university`) | Accounts, sessions, learning, coursework, social features, audit log, rate limits, honeypot | Cloudflare (`wrangler.toml:50-58`); region **unknown** |
| D1 `FAMILY_SIKHI_DB` (`sikhi-accounts`), `FAMILY_PUNJABI_DB` (`punjabiuni-db`) | Read for family password checks | Cloudflare (`wrangler.toml:109-117`) |
| R2 `MEDIA` | Uploads (`uploads/`, private, served through `/api/asset` under `_asset-access.js`); public teacher photos (`media/teachers/`) | Cloudflare |
| KV `TRANSLATIONS` | Machine translation cache keyed on a hash of the text, 180 days; not tied to a person | Cloudflare |
| Workers AI | Translation of page text (`@cf/ai4bharat/indictrans2`, `@cf/meta/m2m100`, `functions/api/translate.js:42, 48`) | Cloudflare |
| Workers Logs | **Every request logged** (`head_sampling_rate = 1`, `wrangler.toml:98-100`); over-limit lines include the raw IP (`worker.js:562`) | Cloudflare |
| Cookies | `su_session` 30 days; `sikhiuni_reg_rsid`, `sikhiuni_age_ticket` 15 minutes; `su_age_block` 24 hours; `sikhiuni_mfa_dev` 30 days; `sikhiuni_pwreset_psid` | Browser |
| Browser storage | `su_v1_*` (theme, language, progress copies, notes), `su_studio_journal`, code-lab buffers, sessionStorage caches | Browser only |
| Resend | Outbound email (account shared with sikhi.io and Panjabi University) | US |
| Push services | Google, Apple, Mozilla, Microsoft push endpoints (payload-less) | Their networks |

## Processing activities

| # | Activity | People | Personal data | Purpose | Legal basis (UK and EU), as `site/legal.html:79-93` states | Recipients | Retention (see `retention.md`) | Code |
|---|---|---|---|---|---|---|---|---|
| 1 | Accounts and sign-in | Learners, teachers, admins (16+) | Email, name, username, country, languages, role, password hash, sessions, codes, MFA secret (encrypted) and backup codes (hashed), trusted devices, age outcome (floor and time; no date of birth) | Provide and secure accounts | Contract; legitimate interests (16+ check) | Cloudflare; Resend | Account life; sessions 30 days | `functions/api/auth/*`, `_age.js`, `_totp.js`, `schema.sql:2-102` |
| 2 | Sign-in through sikhi.io and family passwords | Holders of a sikhi.io or Panjabi University account | Email, name, marketing choice (SSO token); password checked against the other sites' hashes | One account across the sister sites | Contract | Same controller | SSO token hash 1 day | `functions/_sso.js`, `auth/sso.js`, `familyCredentials.js` |
| 3 | Enrolment, progress, quizzes, certificates | Learners | Enrolments, consent record, progress, quiz attempts and answers, exam results, certificates (name, score), ratings and reviews, badges | Teach and record learning | **Explicit consent** at enrolment for course records ("I understand this can show my religious beliefs", version 2026-12-02, `_course-consent.js:21-25`); contract for coursework | Teachers of the course; certificate check by anyone with the ID | Until unenrolment or deletion; some records survive unenrolment (see `retention.md`) | `enrollments.js`, `progress.js`, `quiz.js`, `certificates.js` |
| 4 | Coursework and teaching | Learners, teachers | Assignments, submissions (text, files), grades, feedback, peer reviews, extensions, **accommodations (extra time and a note, possibly health-related)**, journals (private unless shared), polls, attendance, live session links, at-risk lists | Run courses | Contract | Teachers; peers for peer review (anonymous by default) | Account life | `submissions.js`, `gradebook.js`, `analytics.js`, `schema.sql` |
| 5 | Cohorts | Learners, cohort owners | Membership, invite code, progress shown to the owner | Group teaching | Contract | Cohort owner (teacher or admin) | Account life | `cohorts.js` |
| 6 | Observers (parents or mentors) | Learners, observers | Link and invite (hashed code, 7 days); observer sees enrolments, progress, grades, badges, attendance; never submissions, journals, messages | Let a learner share progress | Consent (learner creates the invite) | The observer | Until removed; each view logged | `observers.js` |
| 7 | Forums, messages, groups, announcements | Learners, teachers | Posts with display name; direct messages; reports, blocks, mutes; moderation decisions and statements of reasons | Course discussion | Contract | Course members; **forums readable without sign-in** (`discussions.js:36-48`); teachers can read DMs where the course allows (`_messaging.js:1-9`) | Account life; DMs deleted for both people on deletion | `discussions.js`, `_messaging.js`, `_moderation.js` |
| 8 | Activity timer | Signed-in learners | Active seconds per day | Show study time | Legitimate interests (notice) | Learner; teachers for analytics | Account life; learner can delete history | `activity/heartbeat.js`, `activity/_prefs.js` (off by default for new accounts; on for older accounts with no saved choice) |
| 9 | Teacher profiles and applications | Teachers, applicants | Bio, credentials, photo, application details | Recruit and show teachers | Contract; legitimate interests | Public when `is_public = 1` (with JSON-LD Person data and a sitemap) | Account life | `worker.js:349-399, 615-643` |
| 10 | Uploads | Learners, teachers, course authors | Photos up to 2 MB, PDFs up to 20 MB, submission PDFs up to 10 MB | Coursework and course material | Contract | Per access matrix; review board sees draft attachments | Until deleted; R2 objects removed on account deletion | `upload.js:12-18`, `_asset-access.js` |
| 11 | Notifications and push | Account holders; push subscribers (some without an account) | In-app notifications; email copies **including message text** (up to 500 characters); push endpoints and keys | Tell people about course activity | Contract; consent for push | Resend; push services | Read 90 days, all 180 days | `_notify.js`, `push-sender.js` |
| 12 | Service and account emails | Account holders | Email, codes, welcome, certificate, existing-account notice | Run the account | Contract | Resend | Resend provider period | `register-start.js`, `_onboarding.js`, `forgot-password.js` |
| 13 | Update emails | Opted-in account holders | `marketing_optin` flag only (no time or wording recorded) | Optional news (none sent; `_notify.js:103-123` refuses without a postal address) | Consent | Resend | Until withdrawn | `login.astro:54-58`, `me.js:97-103` |
| 14 | Audit log | Everyone acting on the site | User id, role, action, target, detail, **raw IP**, country, user agent (200 characters), session hash, request id, hash chain | Security, accountability, investigation | Legitimate interests | Admins | Learning actions 180 days; others 730 days; IP, user agent and country removed at 90 days | `_lib.js:79-106`, `_audit.js:180-192` |
| 15 | Rate limiting | Everyone posting | Key with **raw IP** (or IPv6 /64) and route; email for registration limits | Stop abuse | Legitimate interests | n/a | Up to 1 hour, purged daily | `worker.js:238-300, 559-560`, `_rate-limit.js` |
| 16 | Honeypot | Scanners; anyone hitting a trap | Salted IP hash, path, user agent, country, severity; blocks | Detect attacks | Legitimate interests | Admins | Events 14 days; blocks 24 hours or 7 days | `_honeypot.js`, `_purge.js` |
| 17 | Contact, feedback and content reports | Anyone, signed in or not | Email, message, report type | Reply, moderate, act on reports (including CSEA) | Legitimate interests; legal obligation | Resend; mailbox; admins | **No period set** (`site/legal.html:188`) | `contact.js`, `feedback.js` |
| 18 | Translation | Visitors | Page text only, sent to Workers AI; cache keyed on a hash | Translate pages | Legitimate interests | Cloudflare | KV 180 days | `translate.js` |
| 19 | Organisation courses | Organisation staff | Organisation id and name, course content | Publish organisation courses after review | Legitimate interests | Public once approved | **None set** | `studio-publish.js`, `schema.sql:209-217` |
| 20 | Analytics | Visitors | Cloudflare Web Analytics beacon injected at the edge (allowed by the CSP; not in the repo); whether it is switched on is **unknown** (dashboard setting) | Count visits | Disclosed under Cloudflare (`site/legal.html:146`: "counts visits without cookies"); no basis stated for it as a purpose | Cloudflare | Provider | `build-csp.mjs:61-68` |

## Third-party loads on pages

YouTube (nocookie and standard hosts allowed by the CSP), H5P on `/course-tools`, BaniDB from the browser (`line-study.ts:44`), jsDelivr for Mermaid and Pyodide, any HTTPS image host (`img-src https:`), external meeting links for live sessions. Each sends the visitor's IP address to that host when it loads.

## Belief-revealing data

Enrolment in a Gurmat or Sikh history course, progress, quiz results, certificates and journals can reveal religious belief. Course records rely on explicit consent at enrolment (activity 3). Existing enrolments made before 2 December 2026 continue without a consent record while `ASK_EXISTING_ENROLMENTS = false`. Audit rows for enrol, unenrol, pass and certificate events can name the course and are kept up to 730 days, including after consent is withdrawn (see `retention.md`).

## Mismatches between notice and code found while writing

1. Notification emails: the notice says they "carry no message text" (`site/legal.html:120`); immediate emails include the notification body (`_notify.js:8, 21`), for example a forum reply excerpt or a grade.
2. Audit after deletion: the notice says kept entries hold "only an account identifier, the action and the time" (`site/legal.html:180`); `target` and `detail` (course id, score, certificate id) remain.
3. Export: the notice says the file holds "everything we hold for your account" (`site/legal.html:196`); the export omits audit events, file contents (keys only), signed-out feedback, peer reviews received and observer-view rows.
4. Age record: older accounts have none (`AGE_CHECK_EXISTING_ACCOUNTS = false`, `_age.js:26`).
5. The notice mentions Cloudflare security checks; Turnstile is not in the code.
6. Web Analytics is mentioned under Cloudflare but has no purpose and legal basis line of its own.
