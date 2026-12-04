import { json, getUser, logEvent } from "../_lib.js";
import { hasAgeConfirmation, recordAgeConfirmation, resolveAgeRule } from "../auth/_age.js";

// Age rule for accounts made before the age step existed (user controls audit,
// 4 December 2026, H1). Such an account has no age_confirmations row. Until its
// holder confirms the age rule here, the higher-risk features stay off for it:
// the activity timer, messages from other learners, and a public teacher profile
// (_age.js ageConfirmedOrOff, PUBLIC_PROFILE_AGE_GATE). No date of birth is asked:
// the person picks the country they live in, which sets the rule (16, or 18 in
// India, Kenya and the UAE, stricter of declared and network country), and
// confirms they meet it. Only the rule and the time are stored, as at sign-up.
//
// GET  /api/account/age-rule                      -> { confirmed }
// POST /api/account/age-rule { country, confirm }  -> { ok, confirmed }
// POST /api/account/age-rule { under: true }       -> { ok: false, under: true, message }
export async function onRequestGet({ request, env }) {
  const user = await getUser(env, request);
  if (!user) return json({ error: "Please sign in." }, 401);
  return json({ confirmed: await hasAgeConfirmation(env, user.id) }, 200, { "Cache-Control": "no-store" });
}

export const UNDER_RULE_MESSAGE = "Thank you for telling us. Sikhi University accounts are for people aged 16 or over, or 18 or over in India, Kenya and the United Arab Emirates. " +
  "The study timer, messages from other learners and public profiles stay switched off on your account. Please delete your account from this page, or email akaal@sikhi.io and we will do it for you.";

export async function onRequestPost({ request, env }) {
  const user = await getUser(env, request);
  if (!user) return json({ error: "Please sign in." }, 401);
  let b; try { b = await request.json(); } catch { b = {}; }
  if (b && b.under === true) {
    await logEvent(env, user, "age_rule_declined", user.id, "said they are under the age rule", { subject: user.id, targetType: "account", outcome: "fail" });
    return json({ ok: false, under: true, message: UNDER_RULE_MESSAGE });
  }
  if (!b || b.confirm !== true) return json({ error: "Please confirm the age rule.", code: "confirm" }, 400);
  const rule = resolveAgeRule(request, b);
  if (!rule.ok) return rule.response;
  await recordAgeConfirmation(env, user.id, Date.now(), rule.floor, rule.rule);
  await logEvent(env, user, "age_rule_confirmed", user.id, `floor ${rule.floor}`, { subject: user.id, targetType: "account" });
  return json({ ok: true, confirmed: true, floor: rule.floor });
}
