import { newId, json } from "../_lib.js";
import { checkRateLimit } from "../_rate-limit.js";
import { handleProblem, normalizeHandle, HANDLE_PROBLEM_MESSAGE } from "./_handle-rules.js";
import { registrationCodeTemplate, existingAccountTemplate } from "../../_email-templates.js";
import { recordTrap } from "../_honeypot.js";
import { MIN_AGE, ageInYears, isAgeBlocked, checkBirthDate, resolveAgeRule, UNDER_AGE_MESSAGE } from "./_age.js";

// POST /api/auth/register-start { username, email, marketing? }
//
// Step 1 of the 2026-09-06 standardized registration (same shape on sikhi.io
// and punjabiuni.com). Validates, emails a 6-digit code, and binds the pending
// record to THIS browser with a short-lived httpOnly cookie.
//
// NO USER ROW IS CREATED HERE. That ordering is the point: an account only
// exists once its email has been proven, so this site can never accumulate
// unverified accounts. It also means an abandoned sign-up leaves nothing
// behind but a row that expires in 15 minutes.

export const RSID_COOKIE = "sikhiuni_reg_rsid";
export const RSID_TTL_MS = 15 * 60 * 1000;

function randomCode() {
  // 6 digits from a real CSPRNG, never Math.random.
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return String(arr[0] % 1000000).padStart(6, "0");
}

function rsidCookie(rsid, maxAgeSec) {
  return `${RSID_COOKIE}=${rsid}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSec}`;
}

// Per-address cap on sign-up mail (codes and "already registered" notices alike),
// so the form cannot be used to flood one inbox. Same answer for both kinds of address.
export const REGISTER_PER_ADDRESS_LIMIT = 5;
// Stored instead of a code for an address that already has an account: never sent,
// and not six digits, so no submitted code can match it.
export const UNUSABLE_CODE = "existing-account";
export const REGISTER_PER_ADDRESS_WINDOW_SEC = 3600;

/** Tell an existing account holder that someone tried to sign up with their address. */
async function sendExistingAccountNotice(context, email) {
  const { env } = context;
  if (!env.RESEND_API_KEY) { console.log("[email] existing-account notice not sent: RESEND_API_KEY not configured"); return "no_key"; }
  const t = existingAccountTemplate();
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ from: env.MAIL_FROM || "Sikhi University <login@sikhiuni.com>", to: [email], reply_to: env.REPLY_TO || "akaal@sikhi.io", subject: t.subject, text: t.text, html: t.html }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) console.error("[email] existing-account notice REFUSED", res.status);
    return res.ok ? "sent" : "failed";
  } catch (e) {
    console.error("[email] existing-account notice failed", e && e.message);
    return "failed";
  }
}

/** Send the code and REPORT whether Resend accepted it.
 *
 *  2026-11 (user report: "it says it sent a code but I never receive it"): this
 *  used to be fire-and-forget and logged "sent" for ANY response, so a Resend
 *  refusal (unverified sender domain, 429 rate limit, daily quota, bad key) still
 *  told the learner "we emailed a code" and nothing ever arrived. Before #293 the
 *  router also never passed waitUntil, so the request could be torn down before
 *  the send finished. Now the send is awaited (short timeout) and a refusal is a
 *  visible, retryable error. Returns "sent" | "no_key" | "failed".
 *  No key = local dev / E2E (the harness reads the code from local D1), which
 *  stays a soft success exactly as before. */
async function sendCode(context, email, code, username) {
  const { env } = context;
  if (!env.RESEND_API_KEY) {
    // Pinned marker: the E2E harness asserts on "[email]" lines to prove no
    // mail is sent during a routine login.
    console.log("[email] registration code send failed: RESEND_API_KEY not configured for", email);
    return "no_key";
  }
  const t = registrationCodeTemplate(code, username);
  try {
    const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({
      from: env.MAIL_FROM || "Sikhi University <login@sikhiuni.com>",
      to: [email],
      reply_to: env.REPLY_TO || "akaal@sikhi.io",
      subject: t.subject,
      text: t.text,
      html: t.html,
    }),
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) { console.log("[email] registration code sent"); return "sent"; }
    // Resend's error body names the cause (e.g. "domain is not verified", "rate limit", "daily quota").
    const detail = await res.text().catch(() => "");
    console.error("[email] registration code send REFUSED", res.status, detail.slice(0, 300));
    return "failed";
  } catch (e) {
    console.error("[email] registration code send failed", e && e.message);
    return "failed";
  }
}

// Neutral age screen. The form asks the month and year of birth without saying what
// the cut-off is; anyone under MIN_AGE (16, shared with every other path that makes
// an account: see _age.js) is refused, and a 24-hour cookie stops an immediate retry
// with a different answer. The birth date is used for this check only and is never
// stored. Passing it is what lets the pending row exist at all, so register-complete
// records the confirmation from that row's created_at.
export { MIN_AGE, ageInYears };

export async function onRequestPost(context) {
  const { request, env } = context;
  let body;
  try { body = await request.json(); } catch { return json({ error: "bad request" }, 400); }

  // Hidden honeypot field (`hp_trap_x`, a deliberately non-semantic name: an
  // autofill-matching name such as `website` could be filled by a real person's
  // browser and drop a genuine sign-up). A real sign-up form never fills it. Answer
  // exactly as a successful first step would and create nothing, and record a
  // low-severity trap off the response path.
  if (typeof body?.hp_trap_x === "string" && body.hp_trap_x.trim()) {
    const trap = recordTrap(env, request, { severity: "low", kind: "hidden_field", path: "/api/auth/register-start" });
    if (context.waitUntil) context.waitUntil(trap); else trap.catch(() => {});
    const email = String(body?.email || "").trim().toLowerCase();
    const username = normalizeHandle(body?.username);
    return json({ ok: true, email, username });
  }

  if (isAgeBlocked(request)) return json({ error: UNDER_AGE_MESSAGE, code: "age" }, 403);
  // The declared country is required; a missing or invalid one is a neutral 400.
  // The stricter of Cloudflare's country and the answer sets the floor (18 for
  // India, Kenya or the UAE). The floor and rule travel with the pending row so
  // register-complete can record them. Nothing about where the person lives is
  // stored beyond the rule code.
  const rule = resolveAgeRule(request, body);
  if (!rule.ok) return rule.response;
  const answer = checkBirthDate(body, rule.floor);
  if (!answer.ok) return answer.response;

  const username = normalizeHandle(body?.username);
  const email = String(body?.email || "").trim().toLowerCase();
  const marketing = body?.marketing === true;

  const problem = handleProblem(username);
  if (problem) return json({ error: HANDLE_PROBLEM_MESSAGE[problem], code: problem }, 400);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 254) {
    return json({ error: "Enter a valid email.", code: "invalid_email" }, 400);
  }

  // Usernames are public, so a taken one may be said; it is checked FIRST so the
  // answer for a taken username never depends on whether the email is registered.
  const usernameTaken = await env.DB.prepare("SELECT id FROM users WHERE username = ?").bind(username).first();
  if (usernameTaken) return json({ error: "That username is taken. Please pick another.", code: "username_taken" }, 409);

  if (!(await checkRateLimit(env, "regaddr:" + email, REGISTER_PER_ADDRESS_LIMIT, REGISTER_PER_ADDRESS_WINDOW_SEC))) {
    return json({ error: "Too many sign-up emails to that address. Please wait an hour and try again.", code: "rate_limited" }, 429);
  }

  // An address that already has an account gets the SAME answer as a new one
  // (2 December 2026: saying "already registered" reveals that a named person
  // studies at a Sikh-faith university). The real answer goes to the address
  // itself. A waiting row is still written, with a code that can never match
  // (not six digits, never sent), so the code step answers exactly as it does
  // for a wrong code, attempts included, and nothing is ever created.
  const emailTaken = await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first();

  // One outstanding pending registration per email: a resend (or a fresh
  // start) invalidates every earlier code for that address, so an older email
  // can never be used to complete a newer attempt.
  await env.DB.prepare("DELETE FROM pending_registrations WHERE email = ?").bind(email).run();

  const rsid = newId() + newId();
  const code = emailTaken ? UNUSABLE_CODE : randomCode();
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO pending_registrations (rsid, email, username, code, attempts, marketing, expires_at, created_at, age_floor, age_rule_country) VALUES (?,?,?,?,0,?,?,?,?,?)"
  ).bind(rsid, email, username, code, marketing ? 1 : 0, now + RSID_TTL_MS, now, rule.floor, rule.rule).run();

  const sent = emailTaken ? await sendExistingAccountNotice(context, email) : await sendCode(context, email, code, username);
  if (sent === "failed") {
    // The code never left: don't strand the learner on "check your email".
    await env.DB.prepare("DELETE FROM pending_registrations WHERE rsid = ?").bind(rsid).run();
    return json({
      error: "We couldn't send the confirmation email just now. Please try again in a few minutes. If it keeps happening, contact us at akaal@sikhi.io.",
      code: "email_send_failed",
    }, 502);
  }

  // The code is NEVER in the response body. The E2E harness reads it out of
  // local D1 instead, so there is no dev-mode branch to fail open.
  return json({ ok: true, email, username }, 200, {
    "Set-Cookie": rsidCookie(rsid, Math.floor(RSID_TTL_MS / 1000)),
  });
}
