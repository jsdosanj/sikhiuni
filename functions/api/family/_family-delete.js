// Family account deletion (owner decision, 4 December 2026): deleting an account on
// sikhi.io, Sikhi University or Panjabi University deletes it on all three. The
// shared contract is compliance/docs/compliance/family-account-deletion-protocol.md.
//
// Each site runs its OWN full erasure (files, audit redaction, every table), so a
// sister is asked over a signed server-to-server request, never by writing into its
// database through the FAMILY_* bindings.
//
// Secret: FAMILY_DELETE_SECRET, the same value on all three Workers. Without it the
// receiver answers 503 and the sender records the sisters as pending.
import { json, logEvent, newId } from "../_lib.js";
import { identifierRef } from "../_audit.js";

export const SELF = "sikhiuni.com";
export const SISTERS = [
  { site: "sikhi.io", label: "Sikhi.io", url: "https://www.sikhi.io/api/family/delete-account" },
  { site: "panjabiuni.com", label: "Panjabi University", url: "https://panjabiuni.com/api/family/delete-account" },
];
export const WINDOW_MS = 5 * 60 * 1000;
export const RETRY_DAYS = 7;
export const BLOCK_DAYS = 30;
const DAY = 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 8000;

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

export async function signBody(secret, body) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(body)));
}

function sameHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export const normEmail = (e) => String(e || "").trim().toLowerCase();
const plausibleEmail = (e) => e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

// ── 30-day re-creation block ────────────────────────────────────────────────
// After a deletion, the email's keyed hash (never the address) and the time. For 30
// days a sister-site password or sikhi.io first sign-in does not create a new
// account here; an explicit sign-up clears it.
export const BLOCK_DDL = "CREATE TABLE IF NOT EXISTS deleted_account_blocks (email_ref TEXT PRIMARY KEY, deleted_at INTEGER NOT NULL)";
export const RECREATION_BLOCKED_MESSAGE = "This email address belonged to an account that was deleted recently, so signing in through another site does not create a new Sikhi University account. To join again, create an account on purpose with \"Create account\".";

export async function blockStatement(env, email, now = Date.now()) {
  await env.DB.prepare(BLOCK_DDL).run();
  return env.DB.prepare("INSERT OR REPLACE INTO deleted_account_blocks (email_ref, deleted_at) VALUES (?, ?)").bind(await identifierRef(env, normEmail(email)), now);
}

export async function recreationBlocked(env, email, now = Date.now()) {
  if (!email) return false;
  await env.DB.prepare(BLOCK_DDL).run();
  const row = await env.DB.prepare("SELECT deleted_at FROM deleted_account_blocks WHERE email_ref=?").bind(await identifierRef(env, normEmail(email))).first();
  return !!row && row.deleted_at > now - BLOCK_DAYS * DAY;
}

export async function clearRecreationBlock(env, email) {
  if (!email) return;
  await env.DB.prepare(BLOCK_DDL).run();
  await env.DB.prepare("DELETE FROM deleted_account_blocks WHERE email_ref=?").bind(await identifierRef(env, normEmail(email))).run();
}

// ── Sending ─────────────────────────────────────────────────────────────────
export const OUTBOX_DDL = "CREATE TABLE IF NOT EXISTS family_delete_outbox (id TEXT PRIMARY KEY, sister TEXT NOT NULL, email TEXT NOT NULL, created_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT)";

/** One signed request to one sister. Returns "deleted" | "no_account" | an error string. */
export async function askSister(env, sister, email, now = Date.now()) {
  const secret = env.FAMILY_DELETE_SECRET;
  if (!secret) return "not_configured_here";
  const body = JSON.stringify({ v: 1, action: "delete_account", email: normEmail(email), origin: SELF, requestedAt: now, id: newId() });
  try {
    const res = await fetch(sister.url, {
      method: "POST",
      headers: { "content-type": "application/json", "X-Family-Signature": "v1=" + await signBody(secret, body) },
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    let d = null;
    try { d = await res.json(); } catch { d = null; }
    const result = d && d.result;
    if (res.ok && (result === "deleted" || result === "no_account")) return result;
    return `http_${res.status}${result ? ":" + result : ""}`;
  } catch (e) {
    return "network:" + String((e && e.name) || "error");
  }
}

const SITE_TEXT = { deleted: "account deleted", no_account: "no account there", pending: "not reached yet; we will retry for up to 7 days", skipped: "not touched" };

/**
 * Ask both sisters to delete their account for this email. Anything not answered
 * goes into the outbox for the daily retry. Returns [{ site, label, status, text }].
 */
export async function propagateDeletion(env, email, now = Date.now()) {
  const results = await Promise.all(SISTERS.map(async (sister) => ({ sister, answer: await askSister(env, sister, email, now) })));
  const out = [];
  for (const { sister, answer } of results) {
    let status = answer;
    if (answer !== "deleted" && answer !== "no_account") {
      status = "pending";
      try {
        await env.DB.prepare(OUTBOX_DDL).run();
        await env.DB.prepare("INSERT INTO family_delete_outbox (id, sister, email, created_at, attempts, last_error) VALUES (?,?,?,?,1,?)")
          .bind(newId(), sister.site, normEmail(email), now, answer.slice(0, 200)).run();
      } catch (e) { console.error("family_outbox_write_failed", String(e && e.message || e)); }
    }
    out.push({ site: sister.site, label: sister.label, status, text: SITE_TEXT[status] });
  }
  return out;
}

export function skippedSisters() {
  return SISTERS.map((s) => ({ site: s.site, label: s.label, status: "skipped", text: SITE_TEXT.skipped }));
}

/** Cron: retry the outbox. Rows older than RETRY_DAYS are dropped and logged. */
export async function drainFamilyOutbox(env, now = Date.now()) {
  await env.DB.prepare(OUTBOX_DDL).run();
  const { results } = await env.DB.prepare("SELECT id, sister, email, created_at FROM family_delete_outbox ORDER BY created_at LIMIT 100").all();
  const out = { done: 0, pending: 0, gaveUp: 0 };
  for (const row of results || []) {
    const sister = SISTERS.find((s) => s.site === row.sister);
    const answer = sister ? await askSister(env, sister, row.email, now) : "unknown_sister";
    if (answer === "deleted" || answer === "no_account") {
      await env.DB.prepare("DELETE FROM family_delete_outbox WHERE id=?").bind(row.id).run();
      await logEvent(env, null, "family_delete_sent", null, `${row.sister}: ${answer}`, { outcome: "ok" });
      out.done++;
    } else if (row.created_at < now - RETRY_DAYS * DAY) {
      await env.DB.prepare("DELETE FROM family_delete_outbox WHERE id=?").bind(row.id).run();
      await logEvent(env, null, "family_delete_gave_up", null, `${row.sister}: ${answer}`, { outcome: "fail" });
      out.gaveUp++;
    } else {
      await env.DB.prepare("UPDATE family_delete_outbox SET attempts=attempts+1, last_error=? WHERE id=?").bind(answer.slice(0, 200), row.id).run();
      out.pending++;
    }
  }
  try { await env.DB.prepare(BLOCK_DDL).run(); await env.DB.prepare("DELETE FROM deleted_account_blocks WHERE deleted_at < ?").bind(now - BLOCK_DAYS * DAY).run(); }
  catch (e) { console.error("deleted_account_blocks_prune_failed", String(e && e.message || e)); }
  return out;
}

// ── Receiving ───────────────────────────────────────────────────────────────
/**
 * Check a signed request. Returns { ok: true, msg } or { response }.
 * `raw` is the exact request body text.
 */
export async function verifyFamilyRequest(env, request, raw, now = Date.now()) {
  const secret = env.FAMILY_DELETE_SECRET;
  if (!secret) return { response: json({ result: "not_configured" }, 503) };
  const header = request.headers.get("X-Family-Signature") || "";
  const m = /^v1=([0-9a-f]{64})$/.exec(header.trim());
  if (!m || !sameHex(m[1], await signBody(secret, raw))) return { response: json({ result: "bad_signature" }, 401) };
  let msg;
  try { msg = JSON.parse(raw); } catch { return { response: json({ result: "bad_request" }, 400) }; }
  const email = normEmail(msg && msg.email);
  const sisterSites = SISTERS.map((s) => s.site);
  if (!msg || msg.v !== 1 || msg.action !== "delete_account" || !sisterSites.includes(msg.origin) || !plausibleEmail(email) ||
      typeof msg.requestedAt !== "number" || Math.abs(now - msg.requestedAt) > WINDOW_MS) {
    return { response: json({ result: "bad_request" }, 400) };
  }
  return { ok: true, msg: { ...msg, email } };
}
