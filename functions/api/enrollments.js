import { schemaOnce } from "./_schema-once.js";
import { json, getUser, logEvent } from "./_lib.js";
import { ensureConsentTable, gaveConsent, recordConsent, CONSENT_REQUIRED, ENROLMENT_CONSENT_TEXT } from "./_course-consent.js";

async function ensure(env) {
  return schemaOnce(env.DB, "enrollments", async () => {
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS enrollments (user_id TEXT NOT NULL, kind TEXT NOT NULL, target_id TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (user_id, kind, target_id))"
  ).run();
  });
}

// GET /api/enrollments -> { enrollments: [{ kind, target_id, created_at, consent_at }], consentText }
// for the signed-in user. consent_at is null for an enrolment made before consent was asked.
export async function onRequestGet({ request, env }) {
  const user = await getUser(env, request);
  if (!user) return json({ enrollments: [], consentText: ENROLMENT_CONSENT_TEXT });
  await ensure(env);
  try {
    await ensureConsentTable(env);
    const { results } = await env.DB.prepare(
      "SELECT e.kind, e.target_id, e.created_at, c.consented_at AS consent_at FROM enrollments e " +
      "LEFT JOIN course_consents c ON c.user_id=e.user_id AND c.kind=e.kind AND c.target_id=e.target_id " +
      "WHERE e.user_id=? ORDER BY e.created_at DESC"
    ).bind(user.id).all();
    return json({ enrollments: results || [], consentText: ENROLMENT_CONSENT_TEXT });
  } catch (e) { return json({ error: "Could not load enrollments. Please retry." }, 503); }
}

// POST /api/enrollments { kind, targetId, action, consent }
//   enroll:   needs consent === true (the learner ticked the box beside ENROLMENT_CONSENT_TEXT);
//             the consent is stored with its wording and time, in the same batch as the enrolment.
//   unenroll: leaving withdraws the consent and deletes the enrolment and the progress record
//             (lesson progress and course test score) for that course or programme. Coursework
//             handed to a teacher and certificates already issued are kept (legal notice says so).
export async function onRequestPost({ request, env }) {
  const user = await getUser(env, request);
  if (!user) return json({ error: "Please sign in to register." }, 401);
  await ensure(env);
  let b; try { b = await request.json(); } catch (e) { return json({ error: "bad request" }, 400); }
  const kind = b.kind === "program" ? "program" : b.kind === "course" ? "course" : null;
  const targetId = (b.targetId || "").toString().trim().slice(0, 120);
  const action = b.action === "unenroll" ? "unenroll" : "enroll";
  if (!kind || !targetId) return json({ error: "kind and targetId required" }, 400);
  await ensureConsentTable(env);

  let changed = 0;
  if (action === "unenroll") {
    const results = await env.DB.batch([
      env.DB.prepare("DELETE FROM enrollments WHERE user_id=? AND kind=? AND target_id=?").bind(user.id, kind, targetId),
      env.DB.prepare("DELETE FROM course_consents WHERE user_id=? AND kind=? AND target_id=?").bind(user.id, kind, targetId),
      env.DB.prepare("DELETE FROM progress WHERE user_id=? AND course_id=?").bind(user.id, targetId),
    ]);
    changed = results.reduce((n, r) => n + ((r && r.meta && r.meta.changes) || 0), 0);
    if (changed > 0) await logEvent(env, user, "unenroll", kind + ":" + targetId, "consent withdrawn");
    return json({ ok: true, enrolled: false });
  }
  if (!gaveConsent(b)) return json(CONSENT_REQUIRED, 400);
  const now = Date.now();
  const [enrol] = await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO enrollments (user_id, kind, target_id, created_at) VALUES (?,?,?,?) " +
      "ON CONFLICT(user_id, kind, target_id) DO NOTHING"
    ).bind(user.id, kind, targetId, now),
    await recordConsent(env, user.id, kind, targetId, now),
  ]);
  if (enrol && enrol.meta?.changes > 0) await logEvent(env, user, "enroll", kind + ":" + targetId, "consent given");
  return json({ ok: true, enrolled: true });
}
