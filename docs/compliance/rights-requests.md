# Data subject rights procedure: Sikhi University

Draft, 3 December 2026. Owner to adopt. Not legal advice.

Intake, deadlines (one month, extendable by two), identity checks, refusals and the register follow the shared procedure in the sikhi.io repository (`docs/compliance/rights-requests.md`). This file covers Sikhi University's own tools, from the code at HEAD 97cca40.

## Self-service first

| Right | On the site | Code | Gaps |
|---|---|---|---|
| Access and portability | Download account data (JSON) | `functions/api/account/export.js` | Since 4 December 2026 it also holds the audit log by or about the person, sessions (expiry only), consents, received direct messages, direct-message reports, reports and messages sent signed out (matched by email), quiz answers and results, peer reviews received, username, created date and verified flag. Still omitted: file contents (R2 keys only; send copies by hand on request) and secrets (password hash, session ids, two-factor secret, device tokens) |
| Deletion | Delete account | `functions/api/account/delete.js`, `functions/api/account/_erase.js` | One atomic batch; failure deletes nothing and is reported. Stored files queued in `r2_deletion_queue` and retried daily. See the checklist |
| Correction | Name, country, languages | `me.js:85-106` | Email and username: no self-service; change by hand after confirming the request from the account email |
| Withdraw course consent | Unenrol | `enrollments.js:48-56` | Deletes enrolment, consent and progress; keeps submissions, quiz attempts, attendance, badges and certificates. Treat a withdrawal request as covering those too unless the learner says otherwise |
| Object to the activity timer | Switch off and delete history | `activity/settings.js` | None |
| Remove an observer | Account settings | `observers.js` | None |
| Stop update emails | One-click unsubscribe; account setting | `unsubscribe.js`, `me.js` | None sent today |

## Deletion checklist

1. Ask the person to use **Delete account**. It removes R2 objects and about 50 tables, deletes DM conversations for both people, sets `announcements.author_name` to NULL, and wipes rows keyed by email.
2. Check what the button leaves:
   - **audit log**: identifiers, IP, user agent and country are removed, but `target` and `detail` (course id, score, certificate id) remain up to 730 days. On request, delete those rows by hand or set the two fields to NULL;
   - cohorts, assignments and other rows the person created as a teacher (owner id left dangling): reassign or delete;
   - `feedback` rows sent while signed out from the same email;
   - push subscriptions without a user id;
   - browser storage on the person's own devices (tell them how to clear it);
   - mailbox messages and Resend copies.
3. If they also hold sikhi.io or Panjabi University accounts, tell them and follow those procedures. A family password can recreate an account here on the next sign-in.
4. Tell them recovery copies expire within 30 days.
5. Record what was done.

## Points specific to this site

- **Teachers and other learners.** A request may cover a teacher's notes, grades and feedback about the learner. These are the learner's personal data and are included. Another learner's forum post that names the requester is mixed data: disclose the part about the requester, weigh the other person's rights.
- **Observers.** An observer (parent or mentor) has no right to the learner's data through this procedure; they see only what the learner shared. A parent of a learner under 16 who should not hold an account: delete on reasonable evidence; disclose nothing.
- **Certificates.** Public verification by certificate ID shows name, course, score and date (`certificates.js:55-91`). Erasure of the account removes the certificate; tell the person that copies they gave to others are outside our control.
- **Organisations.** The notice names the operator as the only controller for learner data. A request to an organisation that licenses a gated course should be passed to us; we answer it.
- **India.** Grievance Officer as named in the terms (`site/legal.html:315`).

## Test

Once a year, run each request type on a test account and record the result.
