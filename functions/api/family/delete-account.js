import { json, logEvent } from "../_lib.js";
import { eraseAccount } from "../account/_erase.js";
import { verifyFamilyRequest } from "./_family-delete.js";

// POST /api/family/delete-account — a sister site (sikhi.io or Panjabi University)
// asks us to delete the account for an email address, because its holder deleted
// their account there (owner decision, 4 December 2026; contract in
// compliance/docs/compliance/family-account-deletion-protocol.md).
//
// Signed with FAMILY_DELETE_SECRET over the raw body, valid for 5 minutes. Runs the
// same atomic erasure as self-service deletion (which also writes the 30-day
// re-creation block), without asking any other site and without emailing the
// person (the site they used sends the one confirmation). Idempotent: a repeat
// finds no account and answers no_account.
export async function onRequestPost({ request, env }) {
  const raw = await request.text();
  const check = await verifyFamilyRequest(env, request, raw);
  if (!check.ok) return check.response;
  const { email, origin, id } = check.msg;
  const user = await env.DB.prepare("SELECT id, email, role FROM users WHERE lower(email)=?").bind(email).first();
  if (!user) return json({ result: "no_account" });
  let result;
  try {
    result = await eraseAccount(env, user);
  } catch (e) {
    console.error("family_delete_failed", String(e && e.message || e));
    await logEvent({ ...env, AUDIT_REQUEST: null }, { id: user.id, role: user.role }, "account_deleted_family", null, `from ${origin}; failed, nothing deleted; request ${String(id).slice(0, 40)}`, { outcome: "fail" });
    return json({ result: "error" }, 500);
  }
  await logEvent({ ...env, AUDIT_REQUEST: null }, { id: user.id, role: user.role }, "account_deleted_family", null, `from ${origin}; request ${String(id).slice(0, 40)}`, { outcome: "ok" });
  return json(result.filesPending ? { result: "deleted", filesPending: result.filesPending } : { result: "deleted" });
}
