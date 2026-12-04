-- Sikhi University — D1 schema
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  name TEXT,
  country TEXT,                                -- self-reported, from a fixed allowlist
  languages TEXT,                              -- comma-joined, from a fixed allowlist
  role TEXT NOT NULL DEFAULT 'learner',        -- learner | teacher | admin
  created_at INTEGER NOT NULL,
  marketing_optin INTEGER NOT NULL DEFAULT 0,  -- feature/product email consent; off unless explicitly given
  username TEXT,                               -- chosen at registration (2026-09); NULL for every pre-2026-09 account
  -- Backported from migrations/0010_password_auth.sql 2026-09-06. It had never
  -- been added here, so `npm run db:seed` produced a database on which
  -- password sign-in could NEVER work: every account creation died on
  -- "table users has no column named password_hash". Found by the E2E suite,
  -- which seeds a fresh local DB from this file and then tries to register.
  -- NULLable on purpose: accounts predating password auth have none, and
  -- forgot-password doubles as "set my first password" for them.
  email_verified INTEGER NOT NULL DEFAULT 0,
  password_hash TEXT
);
-- Usernames are unique per SITE, never across sites — identity across
-- sikhi.io / sikhiuni.com / punjabiuni.com stays keyed by email via SSO.
-- SQLite treats NULLs as distinct under a UNIQUE index, so every legacy
-- NULL-username row coexists under this happily.
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username ON users(username);

-- Registration is a PENDING RECORD, not a half-created user (migrations/
-- 0012_username_registration.sql). The account row is only INSERTed once the
-- emailed 6-digit code has been proven from the same browser that requested
-- it (rsid lives only in an httpOnly cookie), so an unverified-and-therefore
-- unusable account cannot exist here.
CREATE TABLE IF NOT EXISTS pending_registrations (
  rsid       TEXT PRIMARY KEY,
  email      TEXT NOT NULL,
  username   TEXT NOT NULL,
  code       TEXT NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0,
  marketing  INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  age_floor  INTEGER,                   -- the floor worked out at register-start (0037)
  age_rule_country TEXT                 -- the country rule that set it: "IN"/"KE"/"AE"/"default" (0037)
);
CREATE INDEX IF NOT EXISTS idx_pending_reg_email ON pending_registrations(email);

-- Password reset by 6-digit code + same-browser binding
-- (migrations/0013_reset_codes.sql). A reset LINK is a bearer credential —
-- it signs in whatever device opens the email, and anyone who can read the
-- mailbox holds a working password change. A code is useless without the
-- httpOnly psid cookie held by the browser that requested it.
--
-- password_reset_tokens (the old link table) is GONE (migrations/0014) — its
-- reset-password.js grace-window branch was removed 2026-09-07, once an hour
-- had comfortably passed since the deploy and every in-flight link had
-- expired. A fresh DB never creates that table.
CREATE TABLE IF NOT EXISTS password_reset_codes (
  psid       TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  code       TEXT NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0,
  verified   INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pw_reset_codes_user ON password_reset_codes(user_id);

-- Existing databases: run once to add the username column (2026-09):
--   ALTER TABLE users ADD COLUMN username TEXT;
--   (then the CREATE UNIQUE INDEX above, which IS re-runnable)
-- Existing databases: run once to add the profile columns:
--   ALTER TABLE users ADD COLUMN country TEXT;
--   ALTER TABLE users ADD COLUMN languages TEXT;
-- Existing databases: run once to add the marketing opt-in column:
--   ALTER TABLE users ADD COLUMN marketing_optin INTEGER NOT NULL DEFAULT 0;
--
-- Set at signup from the form's consent checkbox, or seeded from the
-- `marketingOptIn` claim on a sikhi.io SSO token the first time that person
-- is provisioned here. NEVER overwritten on a later login -- a choice made
-- on this site wins over the hub's echo of it.
--
-- Applying it live is a MANUAL step (see docs/DEPLOY.md), never part of a
-- deploy. Confirm the Cloudflare account first, then run it:
--   wrangler whoami
--   npx wrangler d1 execute sikh-university --remote \
--     --command "ALTER TABLE users ADD COLUMN marketing_optin INTEGER NOT NULL DEFAULT 0;"
-- Code written against this column degrades rather than breaks if the ALTER
-- hasn't been run: signup and SSO provision retry their INSERT without it and
-- log, so a forgotten migration costs the opt-in value, not the account.

CREATE TABLE IF NOT EXISTS magic_tokens (
  token TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0
);
-- The sign-in throttle looks tokens up by email; without this it full-scans.
CREATE INDEX IF NOT EXISTS idx_magic_tokens_email ON magic_tokens(email, expires_at);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS teacher_applications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  email TEXT,
  name TEXT,
  background TEXT,                              -- qualifications / statement
  courses TEXT,                                -- what they'd like to teach
  status TEXT NOT NULL DEFAULT 'pending',      -- pending | approved | denied
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS progress (
  user_id TEXT NOT NULL,
  course_id TEXT NOT NULL,
  done TEXT,                                   -- JSON array of completed lesson indices
  passed_score INTEGER,                        -- NULL until quiz passed (>=80)
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, course_id)
);

-- The tables below are also auto-created by their handlers on first write
-- (so no manual migration is required): discussions, ratings, certificates.
CREATE TABLE IF NOT EXISTS discussions (
  id TEXT PRIMARY KEY, course_id TEXT NOT NULL, user_id TEXT, name TEXT,
  message TEXT NOT NULL, created_at INTEGER NOT NULL,
  -- Threading + moderation (migrations/0004_discussions_threading.sql):
  parent_id TEXT, author_role TEXT,
  pinned INTEGER NOT NULL DEFAULT 0, locked INTEGER NOT NULL DEFAULT 0, hidden INTEGER NOT NULL DEFAULT 0,
  category TEXT                                -- C18 forum category (migrations/0022_messaging.sql)
);
CREATE INDEX IF NOT EXISTS idx_discussions_course ON discussions(course_id, created_at);
CREATE INDEX IF NOT EXISTS idx_discussions_parent ON discussions(parent_id, created_at);
CREATE TABLE IF NOT EXISTS discussion_reports (
  message_id TEXT NOT NULL, user_id TEXT NOT NULL, reason TEXT,
  created_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'open',
  PRIMARY KEY (message_id, user_id)
);

-- Assignments + submissions (migrations/0005_assignments.sql).
CREATE TABLE IF NOT EXISTS assignments (
  id TEXT PRIMARY KEY, course_id TEXT NOT NULL, teacher_id TEXT NOT NULL,
  title TEXT NOT NULL, instructions TEXT NOT NULL,
  due_at INTEGER, points INTEGER NOT NULL DEFAULT 100,
  allow_file INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open',
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_assignments_course ON assignments(course_id, status);

CREATE TABLE IF NOT EXISTS submissions (
  id TEXT PRIMARY KEY, assignment_id TEXT NOT NULL, user_id TEXT NOT NULL,
  text_content TEXT,
  file_key TEXT,
  submitted_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  late INTEGER NOT NULL DEFAULT 0,
  grade INTEGER, feedback TEXT, graded_by TEXT, graded_at INTEGER,
  status TEXT NOT NULL DEFAULT 'submitted',
  UNIQUE (assignment_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_submissions_assignment ON submissions(assignment_id, status);

-- Course authoring studio drafts + review workflow (migrations/0006_drafts.sql).
CREATE TABLE IF NOT EXISTS course_drafts (
  id TEXT PRIMARY KEY, author_id TEXT NOT NULL,
  base_course_id TEXT,
  course_id TEXT NOT NULL,
  title TEXT NOT NULL, topic TEXT NOT NULL, level INTEGER NOT NULL,
  meta TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  visibility TEXT NOT NULL DEFAULT 'public', -- public|gated (migrations/0008_course_visibility.sql)
  review_notes TEXT, reviewed_by TEXT, reviewed_at INTEGER,
  submitted_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_drafts_author ON course_drafts(author_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_drafts_status ON course_drafts(status, submitted_at);
-- Looks up a course's most-recently-published draft (course-content.js, quiz.js) — hot path
-- for every gated-course read (migrations/0009_perf_indexes.sql).
CREATE INDEX IF NOT EXISTS idx_drafts_course ON course_drafts(course_id, status, updated_at);

CREATE TABLE IF NOT EXISTS draft_lessons (
  draft_id TEXT NOT NULL, idx INTEGER NOT NULL,
  title TEXT NOT NULL, summary TEXT, html TEXT NOT NULL,
  media TEXT,
  updated_at INTEGER NOT NULL, PRIMARY KEY (draft_id, idx)
);
CREATE TABLE IF NOT EXISTS draft_quiz (
  draft_id TEXT NOT NULL, idx INTEGER NOT NULL,
  q TEXT NOT NULL, options TEXT NOT NULL,
  answer INTEGER NOT NULL,
  PRIMARY KEY (draft_id, idx)
);

-- Teacher-initiated requests to archive a published course (migrations/0007_archive_requests.sql).
CREATE TABLE IF NOT EXISTS course_archive_requests (
  id TEXT PRIMARY KEY, course_id TEXT NOT NULL, teacher_id TEXT NOT NULL,
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  requested_at INTEGER NOT NULL, decided_by TEXT, decided_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_archive_requests_status ON course_archive_requests(status, requested_at);

-- Sikhi Studio publish protocol, v1: one row per publicationId, tracking the
-- (seq, contentSha256) idempotency key and which local draft/course it maps to
-- (functions/api/studio-publish.js, migrations/0016_studio_inbound.sql).
CREATE TABLE IF NOT EXISTS studio_inbound (
  publication_id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL, org_name TEXT,
  item_id TEXT, draft_id TEXT, course_id TEXT,
  seq INTEGER NOT NULL, revision INTEGER, content_sha256 TEXT,
  state TEXT NOT NULL DEFAULT 'active', -- active|withdrawn
  last_status TEXT,
  received_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS ratings (
  course_id TEXT NOT NULL, user_id TEXT NOT NULL, stars INTEGER NOT NULL,
  review TEXT, updated_at INTEGER NOT NULL, PRIMARY KEY (course_id, user_id)
);
CREATE TABLE IF NOT EXISTS certificates (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, course_id TEXT NOT NULL,
  name TEXT, score INTEGER, issued_at INTEGER NOT NULL, UNIQUE(user_id, course_id)
);

-- Gradebook & platform infrastructure. These are also auto-created by their
-- handlers on first write (gradebook.js, announcements.js, course-teachers.js,
-- and logEvent in _lib.js), so no manual migration is required.

-- Which teacher teaches which course (admin-assigned). Scopes a teacher's gradebook.
CREATE TABLE IF NOT EXISTS course_teachers (
  course_id TEXT NOT NULL, user_id TEXT NOT NULL, assigned_at INTEGER NOT NULL,
  PRIMARY KEY (course_id, user_id)
);
-- isCourseTeacher() looks this up by user_id alone (PK is course_id-first) — hot path for
-- every gated-course entitlement check (migrations/0009_perf_indexes.sql).
CREATE INDEX IF NOT EXISTS idx_course_teachers_user ON course_teachers(user_id);

-- A teacher/admin grade override that wins over the computed quiz score.
CREATE TABLE IF NOT EXISTS grade_overrides (
  user_id TEXT NOT NULL, course_id TEXT NOT NULL, score INTEGER, reason TEXT,
  overridden_by TEXT, overridden_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, course_id)
);

-- Course announcements (teacher who owns the course, or admin → enrolled students).
CREATE TABLE IF NOT EXISTS announcements (
  id TEXT PRIMARY KEY, course_id TEXT NOT NULL, author_id TEXT, author_name TEXT,
  title TEXT, body TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_announcements_course ON announcements(course_id, created_at);

-- Explicit registration: a learner enrols in a course or registers for a program.
-- Also auto-created by functions/api/enrollments.js on first write.
CREATE TABLE IF NOT EXISTS enrollments (
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,                          -- 'course' | 'program'
  target_id TEXT NOT NULL,                     -- course id or program id
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, kind, target_id)
);

-- Append-only audit log (sign-relevant actions: passes, overrides, role changes…).
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY, ts INTEGER NOT NULL, user_id TEXT, role TEXT,
  action TEXT NOT NULL, target TEXT, detail TEXT,
  -- Part A (migrations/0018_audit_context.sql): request context (ip/country/ua erased at
  -- 90 days), structure, and a hash chain for tamper evidence (functions/api/_audit.js).
  ip TEXT, country TEXT, ua TEXT, session_hash TEXT, ray TEXT,
  subject_user_id TEXT, target_type TEXT, outcome TEXT, prev_hash TEXT, hash TEXT,
  -- migrations/0034_privacy_controls.sql: set when account deletion redacted the row (not hashed).
  redacted_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_events_user_ts ON events(user_id, ts);
CREATE INDEX IF NOT EXISTS idx_events_subject_ts ON events(subject_user_id, ts);
CREATE INDEX IF NOT EXISTS idx_events_action_ts ON events(action, ts);
CREATE INDEX IF NOT EXISTS idx_events_hash ON events(hash);
-- The admin events viewer sorts/filters by recency over this append-only table.
CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts);

-- Cohort mode: a teacher/admin creates a cohort for a course and shares an invite
-- code; learners join (which enrols them); the owner sees a roster with progress.
-- Also auto-created by functions/api/cohorts.js on first write.
CREATE TABLE IF NOT EXISTS cohorts (
  id TEXT PRIMARY KEY, course_id TEXT NOT NULL, name TEXT NOT NULL,
  invite_code TEXT NOT NULL UNIQUE, owner_id TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cohorts_owner ON cohorts(owner_id);
-- hasCohortAccess() joins cohorts to cohort_members by course_id (migrations/0009_perf_indexes.sql).
CREATE INDEX IF NOT EXISTS idx_cohorts_course ON cohorts(course_id);
CREATE TABLE IF NOT EXISTS cohort_members (
  cohort_id TEXT NOT NULL, user_id TEXT NOT NULL, joined_at INTEGER NOT NULL,
  PRIMARY KEY (cohort_id, user_id)
);
-- hasCohortAccess() looks this up by user_id alone (PK is cohort_id-first) — hot path for
-- every gated-course entitlement check (migrations/0009_perf_indexes.sql).
CREATE INDEX IF NOT EXISTS idx_cohort_members_user ON cohort_members(user_id);

-- Feedback is also auto-created by functions/api/feedback.js on first write.
CREATE TABLE IF NOT EXISTS feedback (
  id TEXT PRIMARY KEY,
  user_id TEXT,                                -- NULL if submitted while signed out
  email TEXT,
  course_id TEXT,                              -- optional: feedback about a specific course
  category TEXT,                               -- general | course | bug | suggestion
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new',          -- new | read | resolved
  created_at INTEGER NOT NULL
);

-- Per-IP rate limiting (fixed window), written atomically by worker.js checkRateLimit.
-- Also created lazily at runtime, so this block is documentation / fresh-setup convenience.
CREATE TABLE IF NOT EXISTS rate_limits (
  k TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  reset_at INTEGER NOT NULL
);

-- Web Push reminder subscriptions (coursework nudges). Also auto-created by
-- functions/api/push/subscribe.js on first write.
CREATE TABLE IF NOT EXISTS push_subs (
  endpoint TEXT PRIMARY KEY,                   -- push service URL (unique per browser install)
  p256dh TEXT NOT NULL,                        -- client public key (kept for future payload encryption)
  auth TEXT NOT NULL,                          -- client auth secret (same)
  user_id TEXT,                                -- NULL if subscribed while signed out
  created_at INTEGER NOT NULL
);

-- MFA + user flags (migrations/0001_mfa_flags.sql). NOT auto-created by a handler's
-- ensure() — this one requires the migration; mirrored here only for fresh-seed parity.
CREATE TABLE IF NOT EXISTS user_mfa (
  user_id    TEXT PRIMARY KEY,
  secret_enc TEXT NOT NULL,
  enabled_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS mfa_backup_codes (
  user_id TEXT NOT NULL, code_hash TEXT NOT NULL,
  used_at INTEGER, PRIMARY KEY (user_id, code_hash)
);
-- SQLite/D1 has no ADD COLUMN IF NOT EXISTS, so these lines are NOT safely re-runnable —
-- fine here since they only ever run once, against the sessions table just created above.
-- "Remember this device for 30 days" (functions/api/auth/_trusted-device.js). Only the
-- SHA-256 of the device token is stored. Also auto-created on first use.
CREATE TABLE IF NOT EXISTS mfa_trusted_devices (
  token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, last_used_at INTEGER, ua TEXT
);
CREATE INDEX IF NOT EXISTS idx_mfa_trusted_devices_user ON mfa_trusted_devices(user_id);
ALTER TABLE sessions ADD COLUMN mfa_ok INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sessions ADD COLUMN mfa_fail_count INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS user_flags (
  user_id TEXT NOT NULL, flag TEXT NOT NULL,
  granted_by TEXT, granted_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, flag)
);

-- Teacher public profiles + professor-string claims (migrations/0002_teacher_profiles.sql).
CREATE TABLE IF NOT EXISTS teacher_profiles (
  user_id            TEXT PRIMARY KEY,
  slug               TEXT UNIQUE NOT NULL,
  display_name       TEXT NOT NULL,
  bio                TEXT,
  credentials        TEXT,
  areas              TEXT,
  languages_taught   TEXT,
  links              TEXT,
  photo_key          TEXT,
  claimed_professor  TEXT,
  verification_level TEXT NOT NULL DEFAULT 'none',
  verified_by TEXT, verified_at INTEGER, verification_note TEXT,
  is_public          INTEGER NOT NULL DEFAULT 0,
  publish_requested_at INTEGER,
  approved_at INTEGER, approved_by TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_teacher_profiles_public ON teacher_profiles(is_public, slug);

CREATE TABLE IF NOT EXISTS professor_claims (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, professor_name TEXT NOT NULL,
  statement TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  decided_by TEXT, decided_at INTEGER, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_professor_claims_status ON professor_claims(status, created_at);

-- Media upload registry, R2-backed (migrations/0003_media.sql).
CREATE TABLE IF NOT EXISTS media_objects (
  key TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  context TEXT,
  size INTEGER NOT NULL, content_type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'uploaded',
  rights TEXT,
  rights_note TEXT,
  upload_id TEXT,
  created_at INTEGER NOT NULL, reviewed_by TEXT, reviewed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_media_owner ON media_objects(owner_id, created_at);
CREATE INDEX IF NOT EXISTS idx_media_status ON media_objects(status);

-- LMS Phase 1 (migrations/0019_lms_phase1.sql).
CREATE TABLE IF NOT EXISTS assignment_policies (
  assignment_id TEXT PRIMARY KEY, late_penalty_per_day INTEGER NOT NULL DEFAULT 0, max_late_days INTEGER, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS assignment_extensions (
  assignment_id TEXT NOT NULL, user_id TEXT NOT NULL, due_at INTEGER NOT NULL, reason TEXT, created_by TEXT, created_at INTEGER NOT NULL,
  PRIMARY KEY (assignment_id, user_id)
);
CREATE TABLE IF NOT EXISTS course_accommodations (
  course_id TEXT NOT NULL, user_id TEXT NOT NULL, extra_time_pct INTEGER NOT NULL DEFAULT 0, note TEXT, created_by TEXT, updated_at INTEGER NOT NULL,
  PRIMARY KEY (course_id, user_id)
);

CREATE TABLE IF NOT EXISTS journal_entries (
  id TEXT PRIMARY KEY, course_id TEXT NOT NULL, user_id TEXT NOT NULL, body TEXT NOT NULL,
  shared INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_journal_course_user ON journal_entries(course_id, user_id);

CREATE TABLE IF NOT EXISTS glossary_terms (
  id TEXT PRIMARY KEY, course_id TEXT NOT NULL, term TEXT NOT NULL, term_gur TEXT, definition TEXT NOT NULL,
  created_by TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_glossary_course ON glossary_terms(course_id);

CREATE TABLE IF NOT EXISTS polls (
  id TEXT PRIMARY KEY, course_id TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL,
  anonymous INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'draft', closes_at INTEGER, questions TEXT NOT NULL,
  created_by TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_polls_course ON polls(course_id, status);
CREATE TABLE IF NOT EXISTS poll_participants (poll_id TEXT NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY (poll_id, user_id));
CREATE TABLE IF NOT EXISTS poll_responses (id TEXT PRIMARY KEY, poll_id TEXT NOT NULL, user_id TEXT, answers TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_poll_responses_poll ON poll_responses(poll_id);

-- C5 notifications (migrations/0020_notifications.sql).
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL, course_id TEXT,
  title TEXT NOT NULL, body TEXT, url TEXT, dedupe TEXT, created_at INTEGER NOT NULL, read_at INTEGER, emailed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_dedupe ON notifications(user_id, dedupe);
CREATE TABLE IF NOT EXISTS notification_prefs (user_id TEXT PRIMARY KEY, prefs TEXT NOT NULL, updated_at INTEGER NOT NULL);

-- C4 grading + rubrics (migrations/0021_grading_rubrics.sql).
CREATE TABLE IF NOT EXISTS rubrics (
  id TEXT PRIMARY KEY, course_id TEXT NOT NULL, title TEXT NOT NULL, criteria TEXT NOT NULL,
  created_by TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rubrics_course ON rubrics(course_id);
CREATE TABLE IF NOT EXISTS assignment_rubrics (assignment_id TEXT PRIMARY KEY, rubric_id TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS submission_grading (
  submission_id TEXT PRIMARY KEY, rubric_id TEXT, rubric_scores TEXT,
  raw_grade INTEGER, penalty_pct INTEGER NOT NULL DEFAULT 0, graded_by TEXT, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS grading_comments (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, text TEXT NOT NULL, created_at INTEGER NOT NULL);

-- C18 forums + classmate messaging (migrations/0022_messaging.sql).
CREATE TABLE IF NOT EXISTS course_messaging_settings (
  course_id TEXT PRIMARY KEY, forums_enabled INTEGER NOT NULL DEFAULT 1, forum_locked INTEGER NOT NULL DEFAULT 0,
  dms_enabled INTEGER NOT NULL DEFAULT 1, dm_starters TEXT NOT NULL DEFAULT 'learners', teachers_read_dms INTEGER NOT NULL DEFAULT 0,
  filter_enabled INTEGER NOT NULL DEFAULT 1, updated_by TEXT, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS course_mutes (course_id TEXT NOT NULL, user_id TEXT NOT NULL, muted_by TEXT, created_at INTEGER NOT NULL, PRIMARY KEY (course_id, user_id));
CREATE TABLE IF NOT EXISTS user_blocks (blocker_id TEXT NOT NULL, blocked_id TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (blocker_id, blocked_id));
CREATE TABLE IF NOT EXISTS dm_conversations (
  id TEXT PRIMARY KEY, course_id TEXT NOT NULL, pair_key TEXT NOT NULL, requester_id TEXT NOT NULL, recipient_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', created_at INTEGER NOT NULL, decided_at INTEGER, last_message_at INTEGER NOT NULL,
  UNIQUE (course_id, pair_key)
);
CREATE INDEX IF NOT EXISTS idx_dm_conv_requester ON dm_conversations(requester_id);
CREATE INDEX IF NOT EXISTS idx_dm_conv_recipient ON dm_conversations(recipient_id);
CREATE TABLE IF NOT EXISTS dm_messages (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, sender_id TEXT NOT NULL, body TEXT NOT NULL, created_at INTEGER NOT NULL, hidden INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS idx_dm_messages_conv ON dm_messages(conversation_id, created_at);
CREATE TABLE IF NOT EXISTS dm_reports (
  id TEXT PRIMARY KEY, message_id TEXT NOT NULL, conversation_id TEXT NOT NULL, course_id TEXT NOT NULL, reporter_id TEXT NOT NULL,
  reason TEXT, status TEXT NOT NULL DEFAULT 'open', created_at INTEGER NOT NULL, resolved_by TEXT, resolved_at INTEGER, UNIQUE (message_id, reporter_id)
);
CREATE TABLE IF NOT EXISTS forum_subscriptions (user_id TEXT NOT NULL, thread_id TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (user_id, thread_id));

-- C3 release rules + C1 iCal feed (migrations/0023_release_rules_calendar_feed.sql).
CREATE TABLE IF NOT EXISTS release_rules (
  item_type TEXT NOT NULL, item_id TEXT NOT NULL, course_id TEXT NOT NULL, min_lessons INTEGER,
  require_quiz_pass INTEGER NOT NULL DEFAULT 0, not_before INTEGER, updated_by TEXT, updated_at INTEGER NOT NULL,
  PRIMARY KEY (item_type, item_id)
);
-- The feed token is a bearer secret: only its SHA-256 is stored.
CREATE TABLE IF NOT EXISTS calendar_feeds (user_id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, last_used_at INTEGER);

-- C2 course quizzes (migrations/0024_lms_quizzes.sql).
CREATE TABLE IF NOT EXISTS lms_quizzes (
  id TEXT PRIMARY KEY, course_id TEXT NOT NULL, title TEXT NOT NULL, description TEXT, status TEXT NOT NULL DEFAULT 'draft',
  time_limit_min INTEGER, max_attempts INTEGER, draw_count INTEGER, review TEXT NOT NULL DEFAULT 'score', pass_pct INTEGER,
  created_by TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_lms_quizzes_course ON lms_quizzes(course_id);
CREATE TABLE IF NOT EXISTS lms_quiz_questions (id TEXT PRIMARY KEY, quiz_id TEXT NOT NULL, position INTEGER NOT NULL, type TEXT NOT NULL, prompt TEXT NOT NULL, data TEXT NOT NULL, points INTEGER NOT NULL DEFAULT 1);
CREATE INDEX IF NOT EXISTS idx_lms_quiz_questions_quiz ON lms_quiz_questions(quiz_id, position);
-- Answer keys live only in lms_quiz_questions.data; attempts store this attempt's shuffles.
CREATE TABLE IF NOT EXISTS lms_quiz_attempts (
  id TEXT PRIMARY KEY, quiz_id TEXT NOT NULL, course_id TEXT NOT NULL, user_id TEXT NOT NULL, started_at INTEGER NOT NULL, deadline_at INTEGER,
  submitted_at INTEGER, question_ids TEXT NOT NULL, perms TEXT NOT NULL, answers TEXT, score REAL, max_score REAL, results TEXT, status TEXT NOT NULL DEFAULT 'in_progress'
);
CREATE INDEX IF NOT EXISTS idx_lms_quiz_attempts_user ON lms_quiz_attempts(quiz_id, user_id);

-- C9 peer review (migrations/0025_peer_review.sql).
CREATE TABLE IF NOT EXISTS peer_review_settings (
  assignment_id TEXT PRIMARY KEY, course_id TEXT NOT NULL, reviews_per_learner INTEGER NOT NULL,
  anonymous INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'open', opened_at INTEGER NOT NULL, updated_by TEXT
);
CREATE TABLE IF NOT EXISTS peer_reviews (
  id TEXT PRIMARY KEY, assignment_id TEXT NOT NULL, course_id TEXT NOT NULL, reviewer_id TEXT NOT NULL, submission_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'assigned', rubric_scores TEXT, comment TEXT, hidden INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, submitted_at INTEGER, UNIQUE (reviewer_id, submission_id)
);
CREATE INDEX IF NOT EXISTS idx_peer_reviews_assignment ON peer_reviews(assignment_id);

-- C8 groups (migrations/0026_groups.sql).
CREATE TABLE IF NOT EXISTS course_groups (id TEXT PRIMARY KEY, course_id TEXT NOT NULL, name TEXT NOT NULL, created_by TEXT, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_course_groups_course ON course_groups(course_id);
CREATE TABLE IF NOT EXISTS group_members (group_id TEXT NOT NULL, course_id TEXT NOT NULL, user_id TEXT NOT NULL, added_at INTEGER NOT NULL, PRIMARY KEY (group_id, user_id), UNIQUE (course_id, user_id));
CREATE TABLE IF NOT EXISTS group_assignments (assignment_id TEXT PRIMARY KEY, course_id TEXT NOT NULL, set_by TEXT, set_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS group_posts (id TEXT PRIMARY KEY, group_id TEXT NOT NULL, user_id TEXT NOT NULL, body TEXT NOT NULL, created_at INTEGER NOT NULL, hidden INTEGER NOT NULL DEFAULT 0); -- hidden: migrations/0038
CREATE INDEX IF NOT EXISTS idx_group_posts_group ON group_posts(group_id, created_at);

-- C14 live sessions + attendance (migrations/0027_live_sessions.sql).
CREATE TABLE IF NOT EXISTS live_sessions (
  id TEXT PRIMARY KEY, course_id TEXT NOT NULL, title TEXT NOT NULL, starts_at INTEGER NOT NULL, duration_min INTEGER NOT NULL,
  join_url TEXT NOT NULL, notes TEXT, created_by TEXT, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_live_sessions_course ON live_sessions(course_id, starts_at);
CREATE TABLE IF NOT EXISTS attendance (session_id TEXT NOT NULL, user_id TEXT NOT NULL, status TEXT NOT NULL, marked_by TEXT, marked_at INTEGER NOT NULL, PRIMARY KEY (session_id, user_id));

-- C15 badges (migrations/0028_badges.sql).
CREATE TABLE IF NOT EXISTS badges (id TEXT PRIMARY KEY, course_id TEXT NOT NULL, name TEXT NOT NULL, description TEXT, criteria TEXT NOT NULL, created_by TEXT, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_badges_course ON badges(course_id);
CREATE TABLE IF NOT EXISTS badge_awards (id TEXT PRIMARY KEY, badge_id TEXT NOT NULL, user_id TEXT NOT NULL, awarded_at INTEGER NOT NULL, awarded_by TEXT, how TEXT NOT NULL, UNIQUE (badge_id, user_id));

-- C13 observers (migrations/0029_observers.sql). Linked only by a learner-created invite code.
CREATE TABLE IF NOT EXISTS observer_links (learner_id TEXT NOT NULL, observer_id TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (learner_id, observer_id));
CREATE INDEX IF NOT EXISTS idx_observer_links_observer ON observer_links(observer_id);
CREATE TABLE IF NOT EXISTS observer_invites (code_hash TEXT PRIMARY KEY, learner_id TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);

-- C16 course import register (migrations/0030_course_imports.sql): the rights basis of every import.
CREATE TABLE IF NOT EXISTS course_imports (id TEXT PRIMARY KEY, course_id TEXT NOT NULL, imported_by TEXT, imported_at INTEGER NOT NULL, source TEXT, basis TEXT NOT NULL, licence TEXT, attribution TEXT, permission_from TEXT, permission_ref TEXT, ai_created INTEGER NOT NULL DEFAULT 0, counts TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_course_imports_course ON course_imports(course_id);

-- C17 H5P activities (migrations/0031_embeds.sql): links to the publisher's embed player, never rehosted.
CREATE TABLE IF NOT EXISTS course_embeds (id TEXT PRIMARY KEY, course_id TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, src TEXT NOT NULL, attribution TEXT, status TEXT NOT NULL DEFAULT 'draft', created_by TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_course_embeds_course ON course_embeds(course_id);

-- Daily active time per learner (migrations/0011_daily_activity.sql). Listed here so a
-- fresh seed matches production, and so account export, delete and merge are checked
-- against it (test/data-lifecycle.test.ts).
CREATE TABLE IF NOT EXISTS daily_activity (user_id TEXT NOT NULL, day TEXT NOT NULL, active_seconds INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (user_id, day));
CREATE INDEX IF NOT EXISTS idx_daily_activity_user_day ON daily_activity(user_id, day);

-- Age step (migrations/0032_age_confirmations.sql). Only that the person confirmed the
-- minimum age, which age, and when; never a date of birth.
CREATE TABLE IF NOT EXISTS age_confirmations (user_id TEXT PRIMARY KEY, floor INTEGER NOT NULL, confirmed_at INTEGER NOT NULL, age_rule_country TEXT);
CREATE TABLE IF NOT EXISTS pending_age_checks (ticket TEXT PRIMARY KEY, email TEXT NOT NULL, name TEXT, marketing INTEGER NOT NULL DEFAULT 0, source TEXT NOT NULL, user_id TEXT, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_pending_age_checks_email ON pending_age_checks(email);

-- Privacy controls (migrations/0034_privacy_controls.sql): the activity timer switch and
-- explicit consent for course records, stored with the sentence shown and the time.
CREATE TABLE IF NOT EXISTS activity_prefs (user_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS course_consents (user_id TEXT NOT NULL, kind TEXT NOT NULL, target_id TEXT NOT NULL, wording TEXT NOT NULL, version TEXT NOT NULL, consented_at INTEGER NOT NULL, PRIMARY KEY (user_id, kind, target_id));

-- Honeypot layer (migrations/0035_honeypot.sql): decoy-path, hidden-field and
-- canary trap hits, and the short temporary blocks they produce. ip_hash is a
-- salted one-way hash of the client IP, never the address itself; events are
-- purged after 14 days (functions/api/_purge.js). No user_id: these rows are not
-- tied to an account.
CREATE TABLE IF NOT EXISTS honeypot_events (id TEXT PRIMARY KEY, ip_hash TEXT NOT NULL, path TEXT, ua TEXT, country TEXT, severity TEXT NOT NULL, kind TEXT, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_honeypot_events_hash_ts ON honeypot_events (ip_hash, created_at);
CREATE INDEX IF NOT EXISTS idx_honeypot_events_ts ON honeypot_events (created_at);
CREATE TABLE IF NOT EXISTS honeypot_blocks (ip_hash TEXT PRIMARY KEY, until INTEGER NOT NULL, reason TEXT, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_honeypot_blocks_until ON honeypot_blocks (until);

-- Compliance, December 2026 (migrations/0036_children_defaults_moderation.sql).
-- dm_prefs: a learner's "Messages with classmates" switch. A new account gets a row
-- with peer_dms=0 when it is made (functions/api/_new-account-defaults.js); no row
-- means an account made before that change, which keeps its old behaviour (on).
CREATE TABLE IF NOT EXISTS dm_prefs (user_id TEXT PRIMARY KEY, peer_dms INTEGER NOT NULL, updated_at INTEGER NOT NULL);
-- moderation_decisions: what a teacher or administrator removed, why, and who decided,
-- for the statement of reasons sent to the affected person (functions/api/_moderation.js).
-- user_id is the person whose content was removed. Deleted with their account.
CREATE TABLE IF NOT EXISTS moderation_decisions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL, target TEXT, course_id TEXT, ground TEXT NOT NULL, reason TEXT NOT NULL, decided_by TEXT, decided_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_moderation_decisions_user ON moderation_decisions(user_id, decided_at);
-- rules_reminders: when the 90-day reminder of the rules was last shown on the
-- dashboard (functions/api/account/rules-reminder.js). Deleted with the account.
CREATE TABLE IF NOT EXISTS rules_reminders (user_id TEXT PRIMARY KEY, shown_at INTEGER NOT NULL);

-- Account deletion (migrations/0039_r2_deletion_queue.sql): keys of a deleted
-- account's stored files still to be removed from R2; retried by the daily cron.
CREATE TABLE IF NOT EXISTS r2_deletion_queue (key TEXT PRIMARY KEY, queued_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT);
-- Account suspension (migrations/0040_account_suspensions.sql, functions/api/_suspension.js).
CREATE TABLE IF NOT EXISTS account_suspensions (user_id TEXT PRIMARY KEY, ground TEXT NOT NULL, reason TEXT NOT NULL, decided_by TEXT, suspended_at INTEGER NOT NULL, until INTEGER);
-- Family account deletion (migrations/0041_family_account_deletion.sql, functions/api/family/).
CREATE TABLE IF NOT EXISTS family_delete_outbox (id TEXT PRIMARY KEY, sister TEXT NOT NULL, email TEXT NOT NULL, created_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT);
CREATE TABLE IF NOT EXISTS deleted_account_blocks (email_ref TEXT PRIMARY KEY, deleted_at INTEGER NOT NULL);
