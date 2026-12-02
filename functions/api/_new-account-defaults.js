// Privacy settings a NEW account starts with (Children's Code standard 7, high-privacy
// defaults; UK GDPR Art. 25(1A), statutory from 5 February 2026). Accounts are open
// from age 16, so some account holders are under 18.
//
// Written as explicit rows when the account is created, so that "no row" keeps
// meaning an account made before this change, which keeps its existing behaviour:
//   - the daily activity timer is off (activity/_prefs.js ACTIVITY_TIMER_DEFAULT);
//   - messages with other learners are off (_messaging.js PEER_DMS_NEW_ACCOUNT).
//     Conversations with a teacher of a course are not affected.
// Both can be switched on by the account holder. Best effort: a failure here is
// logged and must never lose the account that was just made.
import { ACTIVITY_TIMER_DEFAULT, setActivityTimer } from "./activity/_prefs.js";
import { PEER_DMS_NEW_ACCOUNT, setPeerDms } from "./_messaging.js";

export async function applyNewAccountDefaults(env, userId) {
  try { await setActivityTimer(env, userId, ACTIVITY_TIMER_DEFAULT); }
  catch (e) { console.error("new_account_default_failed", "activity_timer", (e && e.message) || e); }
  try { await setPeerDms(env, userId, PEER_DMS_NEW_ACCOUNT === 1); }
  catch (e) { console.error("new_account_default_failed", "peer_dms", (e && e.message) || e); }
}
