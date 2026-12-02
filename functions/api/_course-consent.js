import { schemaOnce } from "./_schema-once.js";
import { courseOutline } from "./_course-store.js";
import { QUIZ_KEYS } from "./_quiz-keys.js";
import { INSTITUTE_QUIZ_KEYS } from "./_institute-quiz-keys.js";

// Explicit consent for course records (owner request, 2 December 2026).
//
// A record that someone studies a course on a Sikh-faith site can reveal religious
// belief (GDPR Art. 9 and its equivalents). So enrolling, joining a cohort, and
// saving progress or results for a catalogue course to the account all need the
// learner's explicit consent, given by ticking an unticked box beside the sentence
// below. The sentence and the time are stored with each consent.
//
// Withdrawal: leaving the course (enrollments.js "unenroll") deletes the consent,
// the enrolment and the progress row for that course.
//
// Existing enrolments and progress made before this date have no consent record.
// ASK_EXISTING_ENROLMENTS false: they carry on as before. true: they are treated as
// having no consent, so saving more progress asks first. Switching it on is the
// owner's call and needs a notice to existing learners.
export const ASK_EXISTING_ENROLMENTS = false;

export const ENROLMENT_CONSENT_VERSION = "2026-12-02";
export const ENROLMENT_CONSENT_TEXT =
  "I agree that Sikhi University keeps a record that I am studying this, with my progress and results. I understand this can show my religious beliefs.";

export function ensureConsentTable(env) {
  return schemaOnce(env.DB, "course_consents", () => env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS course_consents (user_id TEXT NOT NULL, kind TEXT NOT NULL, target_id TEXT NOT NULL, " +
    "wording TEXT NOT NULL, version TEXT NOT NULL, consented_at INTEGER NOT NULL, PRIMARY KEY (user_id, kind, target_id))"
  ).run());
}

/** The body field a client must send: `consent: true`. Anything else is not consent. */
export function gaveConsent(body) {
  return !!body && body.consent === true;
}

export async function recordConsent(env, userId, kind, targetId, now = Date.now()) {
  await ensureConsentTable(env);
  return env.DB.prepare(
    "INSERT INTO course_consents (user_id, kind, target_id, wording, version, consented_at) VALUES (?,?,?,?,?,?) " +
    "ON CONFLICT(user_id, kind, target_id) DO UPDATE SET wording=excluded.wording, version=excluded.version, consented_at=excluded.consented_at"
  ).bind(userId, kind, targetId, ENROLMENT_CONSENT_TEXT, ENROLMENT_CONSENT_VERSION, now);
}

export async function hasConsent(env, userId, kind, targetId) {
  await ensureConsentTable(env);
  const row = await env.DB.prepare("SELECT 1 AS x FROM course_consents WHERE user_id=? AND kind=? AND target_id=?")
    .bind(userId, kind, targetId).first();
  return !!row;
}

/** Is this a catalogue course (the Sikhi University catalogue, not a Technology track)? */
export async function isCatalogueCourse(env, courseId) {
  if (Object.hasOwn(QUIZ_KEYS, courseId)) return true;
  if (Object.hasOwn(INSTITUTE_QUIZ_KEYS, courseId)) return false;
  try {
    if (env.MEDIA && env.MEDIA.get) {
      const outline = await courseOutline(env.MEDIA);
      if (outline && Array.isArray(outline.courses) && outline.courses.some((c) => c.id === courseId)) return true;
    }
  } catch { /* outline unavailable: fall through */ }
  try {
    const d = await env.DB.prepare("SELECT 1 AS x FROM course_drafts WHERE course_id=? LIMIT 1").bind(courseId).first();
    if (d) return true;
  } catch { /* no drafts table */ }
  return false;
}

/**
 * May a course record (progress, results) for this course or programme be saved
 * to this account? Yes with a consent record; for records made before consent was
 * asked, also yes while ASK_EXISTING_ENROLMENTS is false.
 */
export async function recordAllowed(env, userId, kind, targetId) {
  if (kind === "course" && !(await isCatalogueCourse(env, targetId))) return true;
  if (await hasConsent(env, userId, kind, targetId)) return true;
  if (ASK_EXISTING_ENROLMENTS) return false;
  try {
    const e = await env.DB.prepare("SELECT 1 AS x FROM enrollments WHERE user_id=? AND kind=? AND target_id=?").bind(userId, kind, targetId).first();
    if (e) return true;
  } catch { /* no enrollments table yet */ }
  try {
    const p = await env.DB.prepare("SELECT 1 AS x FROM progress WHERE user_id=? AND course_id=?").bind(userId, targetId).first();
    if (p) return true;
  } catch { /* no progress table yet */ }
  return false;
}

export const CONSENT_REQUIRED = {
  error: "To save this to your account, enrol and tick the box to agree that we keep a record of your study.",
  code: "consent_required",
  consentText: ENROLMENT_CONSENT_TEXT,
};
