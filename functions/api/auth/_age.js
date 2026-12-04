import { newId, readCookie, json } from "../_lib.js";
import { schemaOnce } from "../_schema-once.js";
import { isCountryCode, normaliseIpCountry } from "./_countries.js";

// The age step for every path that creates a local account (owner decision,
// 2 December 2026): native sign-up, first sign-in from sikhi.io, and first
// sign-in here with a sikhi.io or PanjabiUni password.
//
// The person gives the month and year they were born, and which country they
// live in. Nothing on the form says what the cut-off is. The minimum age is 16
// everywhere, and 18 for people who live in India, Kenya or the United Arab
// Emirates (owner decision, 3 December 2026). The country comes from two
// signals: Cloudflare's country for the request (from the IP address) and the
// person's own answer; the stricter of the two rules applies. We keep only that
// they confirmed they were old enough, when, which minimum age applied and which
// country rule set it (a code, or "default"); the date of birth, the declared
// country and the IP address are never stored or logged. Under the minimum age
// there is no account, the email address is not kept, and a cookie stops a
// second try with a different answer.

export const MIN_AGE = 16; // the floor everywhere, and the lowest floor of all; the same on sikhi.io, Sikhi University and PanjabiUni

// Stored when no country row set a floor above MIN_AGE.
export const DEFAULT_AGE_RULE = "default";

// Country rows, copied from sikhi.io's COUNTRY_AGE_RULES. The owner edits this
// table. Every row needs a reason naming the law. A row at MIN_AGE changes
// nothing today; it is there so the question is not forgotten. Keep this in step
// with sikhi.io (lib/security/age.ts) and PanjabiUni (lib/auth/age.ts).
export const COUNTRY_AGE_RULES = {
  // India: Digital Personal Data Protection Act 2023, s2(f) and s9(1), and
  // DPDP Rules 2025 rule 10: anyone under 18 is a child, and their data needs
  // verifiable consent from a parent. We have no parental consent flow.
  IN: { floor: 18, reason: "India: DPDP Act 2023 s2(f) and s9(1), DPDP Rules 2025 r10: under 18 is a child; needs verifiable parental consent, which we do not collect." },
  // Kenya: Data Protection Act 2019 s33 (with the Children Act 2022): a child
  // is under 18, and their data needs a parent's or guardian's consent and age
  // verification. We have no guardian consent flow.
  KE: { floor: 18, reason: "Kenya: Data Protection Act 2019 s33 and Children Act 2022: under 18 is a child; needs parent or guardian consent, which we do not collect." },
  // United Arab Emirates: Federal Decree-Law 26 of 2025 (Child Digital Safety)
  // treats anyone under 18 as a child, with child protection duties from
  // 1 January 2027; Federal Law 3 of 2016 (Wadeema's Law) also defines a child
  // as under 18.
  AE: { floor: 18, reason: "United Arab Emirates: Federal Decree-Law 26 of 2025 (Child Digital Safety) and Federal Law 3 of 2016: under 18 is a child." },
  // Brazil: LGPD (Law 13.709/2018) art 14 and ECA Digital (Law 15.211/2025)
  // give adolescents (12 to 17) special protection. Lawyer to confirm.
  BR: { floor: 16, reason: "Brazil: LGPD art 14 and ECA Digital (Law 15.211/2025) protect adolescents under 18. Lawyer to confirm." },
  // Vietnam: Law on Children 2016 defines a child as under 16; the Personal
  // Data Protection Law 2025 and Decree 356 set consent rules for children.
  // Lawyer to confirm.
  VN: { floor: 16, reason: "Vietnam: Law on Children 2016 (under 16 is a child) and the Personal Data Protection Law 2025. Lawyer to confirm." },
};

function ruleForCountry(code) {
  const row = code ? COUNTRY_AGE_RULES[code] : undefined;
  return row && row.floor > MIN_AGE ? { floor: row.floor, rule: code } : { floor: MIN_AGE, rule: DEFAULT_AGE_RULE };
}

/**
 * The rule for this person: the stricter of the rule for Cloudflare's country
 * (null when unknown) and the rule for the country they said they live in. When
 * both are equally strict the declared country names the rule. A country whose
 * row is no stricter than MIN_AGE is recorded as "default", so nothing more about
 * where the person lives is kept than the rule needs. Returns { floor, rule }.
 */
export function ageRuleFor(ipCountry, declaredCountry) {
  const fromIp = ruleForCountry(ipCountry && isCountryCode(ipCountry) ? ipCountry : null);
  const declared = ruleForCountry(declaredCountry && isCountryCode(declaredCountry) ? declaredCountry : null);
  return fromIp.floor > declared.floor ? fromIp : declared;
}

/** A stored rule code is "default" or a country with a row in the table. */
export function isAgeRuleCode(value) {
  return value === DEFAULT_AGE_RULE || (typeof value === "string" && Object.prototype.hasOwnProperty.call(COUNTRY_AGE_RULES, value));
}

/** Cloudflare's country for this request, or null. */
export function ipCountryOf(request) {
  return normaliseIpCountry((request.cf && request.cf.country) || request.headers.get("CF-IPCountry"));
}

/**
 * Validate the declared country and work out the floor and rule for this
 * request. The declared country is REQUIRED and must be one of the 250 codes;
 * a missing or invalid one is a neutral 400, not a refusal and no block cookie.
 * Returns { ok: true, floor, rule } or { response }.
 */
export function resolveAgeRule(request, body) {
  const declared = body && body.country;
  if (!isCountryCode(declared)) {
    return { response: json({ error: "Please choose the country you live in.", code: "country" }, 400) };
  }
  const { floor, rule } = ageRuleFor(ipCountryOf(request), declared);
  return { ok: true, floor, rule };
}

// Accounts made before the minimum age was 16 have no record at that age.
//
// OFF (false): they keep signing in exactly as before.
// ON (true): at the next sign-in (password, sister-site password or sikhi.io), an
// account with no record at MIN_AGE gets the same age step before any session is
// made. Old enough: the record is written and the sign-in finishes. Under the
// minimum age: no session is made and the browser is blocked from retrying, but
// the account and its data are NOT deleted; what happens to them is the owner's
// decision. Turning this on locks people out until they answer, so it needs the
// owner's go-ahead and a notice to existing learners first.
export const AGE_CHECK_EXISTING_ACCOUNTS = false;

export const AGE_BLOCK_COOKIE = "su_age_block";
export const AGE_TICKET_COOKIE = "sikhiuni_age_ticket";
const TICKET_TTL_MS = 15 * 60 * 1000;

export const UNDER_AGE_MESSAGE = "Sorry, you can't create an account on Sikhi University right now. You're welcome to keep exploring the free course outlines.";

export function ageInYears(year, month, now = new Date()) {
  const y = Number(year), m = Number(month);
  if (!Number.isInteger(y) || !Number.isInteger(m) || m < 1 || m > 12 || y < 1900 || y > now.getUTCFullYear()) return null;
  // Assume the last day of the birth month: someone born this month counts as not yet a year older.
  let age = now.getUTCFullYear() - y;
  if (now.getUTCMonth() + 1 <= m) age -= 1;
  return age;
}

export function isAgeBlocked(request) {
  return (request.headers.get("cookie") || "").split(/;\s*/).includes(`${AGE_BLOCK_COOKIE}=1`);
}

// 24 hours, scoped to the auth routes. The same cookie is checked by every path
// that can create an account, so an answer given on one cannot be changed on another.
export const AGE_BLOCK_SET_COOKIE = `${AGE_BLOCK_COOKIE}=1; Path=/api/auth; HttpOnly; Secure; SameSite=Lax; Max-Age=86400`;

export function ticketCookie(ticket, maxAgeSec) {
  return `${AGE_TICKET_COOKIE}=${ticket}; Path=/api/auth; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSec}`;
}

/** Check a { birthMonth, birthYear } answer against `floor` (default MIN_AGE,
 *  may be 18 for a stricter country). Returns { ok: true } or { response }. The
 *  refusal body never names the floor or the country. */
export function checkBirthDate(body, floor = MIN_AGE) {
  const age = ageInYears(body?.birthYear, body?.birthMonth);
  if (age === null) return { response: json({ error: "Please choose the month and year you were born.", code: "birth_date" }, 400) };
  if (age < floor) {
    return { response: json({ error: UNDER_AGE_MESSAGE, code: "age" }, 403, { "Set-Cookie": AGE_BLOCK_SET_COOKIE }) };
  }
  return { ok: true };
}

export function ensureAgeTables(env) {
  // Bumped to age_v2 for the age_rule_country column (3 December 2026): a warm
  // Worker that already ran age_v1 must still add the column to an old table.
  return schemaOnce(env.DB, "age_v2", async () => {
    // One row per account: that the person confirmed they were at least `floor`
    // years old, when, and which country rule set the floor ("default", or a
    // country code). No date of birth, no declared country, no IP.
    await env.DB.prepare(
      "CREATE TABLE IF NOT EXISTS age_confirmations (user_id TEXT PRIMARY KEY, floor INTEGER NOT NULL, confirmed_at INTEGER NOT NULL, age_rule_country TEXT)"
    ).run();
    // A database that already had the old table (no age_rule_country) gets the
    // column added; a database that already has it answers "duplicate column",
    // which is fine. Matches migrations/0037_age_country_rule.sql.
    try {
      await env.DB.prepare("ALTER TABLE age_confirmations ADD COLUMN age_rule_country TEXT").run();
    } catch (e) {
      if (!/duplicate column/i.test(String((e && e.message) || e))) throw e;
    }
    // A sign-in that is waiting for its age step, for at most 15 minutes. Deleted
    // the moment it is answered, whatever the answer. It carries no age answer of
    // its own: the birth date and country are asked at the age step, so there is
    // no floor or rule to carry here.
    await env.DB.prepare(
      "CREATE TABLE IF NOT EXISTS pending_age_checks (ticket TEXT PRIMARY KEY, email TEXT NOT NULL, name TEXT, marketing INTEGER NOT NULL DEFAULT 0, " +
      "source TEXT NOT NULL, user_id TEXT, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL)"
    ).run();
  });
}

/** Record the outcome: the floor that applied (16 or 18), the rule code
 *  ("default"/"IN"/"KE"/"AE") and when. Defaults keep old callers at 16/default. */
export async function recordAgeConfirmation(env, userId, at = Date.now(), floor = MIN_AGE, rule = DEFAULT_AGE_RULE) {
  await ensureAgeTables(env);
  await env.DB.prepare("INSERT OR REPLACE INTO age_confirmations (user_id, floor, confirmed_at, age_rule_country) VALUES (?,?,?,?)")
    .bind(userId, floor, at, rule).run();
}

// User controls audit, 4 December 2026 (H1). Accounts made before the age step
// have no age record. For them the higher-risk features are OFF, whatever was
// stored, until the holder confirms the age rule (account/age-rule.js). New
// accounts always have a record, so this changes nothing for them.
//   ageConfirmedOrOff(env, userId, value) -> value if confirmed, else false
//   PUBLIC_PROFILE_AGE_GATE: SQL condition for public teacher profiles
export const PUBLIC_PROFILE_AGE_GATE = "user_id IN (SELECT user_id FROM age_confirmations WHERE floor >= 16)";
export async function ageConfirmedOrOff(env, userId, value) {
  if (!value) return false;
  return hasAgeConfirmation(env, userId);
}

export async function hasAgeConfirmation(env, userId) {
  await ensureAgeTables(env);
  const row = await env.DB.prepare("SELECT floor FROM age_confirmations WHERE user_id = ?").bind(userId).first();
  return !!row && Number(row.floor) >= MIN_AGE;
}

/**
 * Hold a sign-in until its age step is answered. Returns the Set-Cookie value that
 * binds the waiting sign-in to this browser. `source` is "sso", "family" (a sikhi.io or
 * PanjabiUni password) or "password" (this site's own password, existing accounts only).
 * `userId` is set only for an existing account (AGE_CHECK_EXISTING_ACCOUNTS).
 */
export async function startAgeCheck(env, { email, name = null, marketing = false, source, userId = null }) {
  await ensureAgeTables(env);
  const now = Date.now();
  await env.DB.prepare("DELETE FROM pending_age_checks WHERE expires_at <= ? OR email = ?").bind(now, email).run();
  const ticket = newId() + newId();
  await env.DB.prepare(
    "INSERT INTO pending_age_checks (ticket, email, name, marketing, source, user_id, expires_at, created_at) VALUES (?,?,?,?,?,?,?,?)"
  ).bind(ticket, email, name, marketing ? 1 : 0, source, userId, now + TICKET_TTL_MS, now).run();
  return ticketCookie(ticket, Math.floor(TICKET_TTL_MS / 1000));
}

/** Take the waiting sign-in for this browser, once. Returns the row or null. */
export async function takeAgeCheck(env, request) {
  const ticket = readCookie(request, AGE_TICKET_COOKIE);
  if (!ticket) return null;
  await ensureAgeTables(env);
  return await env.DB.prepare(
    "DELETE FROM pending_age_checks WHERE ticket = ? AND expires_at > ? RETURNING email, name, marketing, source, user_id"
  ).bind(ticket, Date.now()).first();
}

/** Drop the waiting sign-in for this browser, if any (used when the answer is under age). */
export async function dropAgeCheck(env, request) {
  const ticket = readCookie(request, AGE_TICKET_COOKIE);
  if (!ticket) return;
  await ensureAgeTables(env);
  await env.DB.prepare("DELETE FROM pending_age_checks WHERE ticket = ?").bind(ticket).run();
}
