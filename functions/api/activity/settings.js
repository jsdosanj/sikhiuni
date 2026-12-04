import { json, requireUser, parseBody, logEvent } from "../_lib.js";
import { activityTimerOn, setActivityTimer } from "./_prefs.js";
import { hasAgeConfirmation } from "../auth/_age.js";

export const AGE_RULE_FIRST = "Please confirm the age rule on your dashboard first. Until then this stays switched off.";

// GET  /api/activity/settings -> { enabled }
// POST /api/activity/settings { enabled: boolean }  -> switch the daily activity timer on or off
// POST /api/activity/settings { action: "delete" }  -> delete every stored day total
//
// Switching off stops the server recording (heartbeat.js checks the same switch)
// and the page script stops sending. It does not delete what is already stored;
// "delete" does that, and the two are separate so a learner can do either.
export async function onRequestGet({ request, env }) {
  const { user, error } = await requireUser(env, request);
  if (error) return error;
  return json({ enabled: await activityTimerOn(env, user.id) });
}

export async function onRequestPost({ request, env }) {
  const { user, error } = await requireUser(env, request);
  if (error) return error;
  const { body, error: bodyError } = await parseBody(request);
  if (bodyError) return bodyError;

  if (body && body.action === "delete") {
    let deleted = 0;
    try {
      const r = await env.DB.prepare("DELETE FROM daily_activity WHERE user_id = ?").bind(user.id).run();
      deleted = (r && r.meta && r.meta.changes) || 0;
    } catch (e) {
      if (!/no such table/i.test(String(e && e.message || e))) throw e;
    }
    await logEvent(env, user, "activity_history_deleted", user.id, null, { subject: user.id, targetType: "account" });
    return json({ ok: true, deleted });
  }
  if (!body || typeof body.enabled !== "boolean") return json({ error: "enabled (true or false) or action \"delete\" required" }, 400);
  // An account with no age record cannot switch it on until the age rule is confirmed (H1).
  if (body.enabled && !(await hasAgeConfirmation(env, user.id))) return json({ error: AGE_RULE_FIRST, code: "age_rule" }, 409);
  await setActivityTimer(env, user.id, body.enabled);
  await logEvent(env, user, body.enabled ? "activity_timer_on" : "activity_timer_off", user.id, null, { subject: user.id, targetType: "account" });
  return json({ ok: true, enabled: body.enabled });
}
