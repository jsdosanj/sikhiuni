import { json, getUser, sessionCookie, logEvent } from "../_lib.js";
import { eraseAccount } from "./_erase.js";
import { sendEmail } from "../_notify.js";

// POST /api/account/delete { confirm: "DELETE" } -> permanently erase the signed-in
// user's account and personal data, then clear their session.
//
// User controls audit (4 December 2026, M5): the database part is one atomic
// batch (account/_erase.js). If it fails, nothing was deleted and the person is
// told so (500, ok: false). ok is true only when nothing is left to do; files
// that could not be removed yet are reported as filesPending (they are queued and
// the daily job retries them). The person gets a confirmation screen and, when
// email is configured, a confirmation email.
export async function onRequestPost({ request, env }) {
  const user = await getUser(env, request);
  if (!user) return json({ error: "unauthorized" }, 401);
  let b; try { b = await request.json(); } catch (e) { b = {}; }
  if (b.confirm !== "DELETE") return json({ error: "confirmation required" }, 400);

  let result;
  try {
    result = await eraseAccount(env, user);
  } catch (e) {
    console.error("account_delete_failed", String(e && e.message || e));
    await logEvent(env, user, "account_deleted", null, "failed, nothing deleted", { outcome: "fail" });
    return json({
      ok: false, deleted: false, error: "delete_failed",
      message: "Your account was not deleted. Nothing was removed. Please try again, or email akaal@sikhi.io and we will do it for you.",
    }, 500);
  }

  // Logged after the erasure, with no request context, so the row holds only the
  // opaque id, the action and the time (the notice wording).
  await logEvent({ ...env, AUDIT_REQUEST: null }, { id: user.id, role: user.role }, "account_deleted", null, null, { outcome: "ok" });

  const filesPending = result.filesPending || 0;
  const emailSent = await sendEmail(env, user.email, "Your Sikhi University account has been deleted", confirmationText(filesPending));
  const complete = filesPending === 0;
  return new Response(JSON.stringify({ ok: complete, deleted: true, complete, filesPending, emailSent }), {
    status: complete ? 200 : 202,
    headers: { "content-type": "application/json", "Set-Cookie": sessionCookie("", 0) },
  });
}

export function confirmationText(filesPending) {
  const lines = [
    "Your Sikhi University account has been deleted, as you asked.",
    "",
    "We removed your profile, sign-in details, course progress, enrolments, certificates, coursework, messages, posts and the other records linked to your account.",
    "Our security log keeps only your old account number, the action and the time, for up to 2 years, and database recovery copies can hold deleted data for up to 30 days.",
  ];
  if (filesPending) lines.push("", `${filesPending} stored file(s) could not be removed straight away. They are queued and we retry every day; if any remain after 7 days, email akaal@sikhi.io.`);
  lines.push("", "If you did not ask for this, reply to this email or write to akaal@sikhi.io straight away.");
  return lines.join("\n");
}
