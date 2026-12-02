// Honeypot layer: decoy paths, hidden form fields, canary credentials and a
// short temporary block for repeat offenders. Designed to never harm a real
// visitor, a search engine or privacy:
//   - decoys answer a cheap 404 (or a fake file of canary values), never a redirect;
//   - only state-changing requests (non-GET/HEAD/OPTIONS) are ever blocked, with
//     the SAME 429 answer as the rate limit, so an attacker learns nothing new;
//   - verified search-engine bots are never recorded or blocked;
//   - everything fails open: a missing table or missing salt disables the layer
//     rather than breaking sign-in.
// Personal data (a salted one-way IP hash, the path, a truncated user agent and
// the country) is kept for 14 days and purged by the daily clean-up.
import { schemaOnce } from "./_schema-once.js";

const DAY_MS = 24 * 60 * 60 * 1000;

// --- Canary credentials -----------------------------------------------------
// One constant list per site. These are obviously fake and never a real secret;
// the hp_ prefix is the recognisable marker. They are planted in the decoy
// /.env and /wp-config.php files, so any later request that quotes one of them
// is someone who scraped our honeypot, not a real client. A test asserts none of
// these values appears in any real config file or secret name.
export const CANARY_API_KEY = "hp_live_sk_9a3f21c0b8e7d46512fa0c9b3e7d8a41";
export const CANARY_DB_PASSWORD = "hp_db_7Qx2Lm9pZ4tVwKnB1rS6";
export const CANARY_VALUES = [CANARY_API_KEY, CANARY_DB_PASSWORD];

export function containsCanary(text) {
  if (!text) return false;
  for (const v of CANARY_VALUES) if (text.indexOf(v) !== -1) return true;
  return false;
}

const ENV_DECOY = [
  "APP_ENV=production",
  "APP_DEBUG=false",
  "APP_URL=https://sikhiuni.com",
  "DB_CONNECTION=mysql",
  "DB_HOST=127.0.0.1",
  "DB_PORT=3306",
  "DB_DATABASE=sikhiuni_prod",
  "DB_USERNAME=sikhiuni_app",
  "DB_PASSWORD=" + CANARY_DB_PASSWORD,
  "API_KEY=" + CANARY_API_KEY,
  "CACHE_DRIVER=redis",
  "",
].join("\n");

const WP_CONFIG_DECOY = [
  "<?php",
  "define('DB_NAME', 'sikhiuni_wp');",
  "define('DB_USER', 'sikhiuni_wp');",
  "define('DB_PASSWORD', '" + CANARY_DB_PASSWORD + "');",
  "define('DB_HOST', 'localhost');",
  "define('AUTH_KEY', '" + CANARY_API_KEY + "');",
  "$table_prefix = 'wp_';",
  "define('WP_DEBUG', false);",
  "",
].join("\n");

// --- Decoy paths ------------------------------------------------------------
// Paths no real visitor or legitimate crawler requests but scanners do. Checked
// against the site's real routes and public files by test/honeypot.test.ts so no
// real path is ever on the list. The robots.txt trap /archive-admin-export/ is
// linked nowhere and disallowed in robots.txt, so only a scanner reaches it.
const DECOY_EXACT = new Set([
  "/wp-login.php",
  "/xmlrpc.php",
  "/admin.php",
  "/config.php",
  "/server-status",
  "/.aws/credentials",
  "/.ds_store",
  "/backup.sql",
  "/db.sql",
]);
const DECOY_PREFIXES = [
  "/wp-admin",
  "/wp-config.php",
  "/.env",
  "/.git",
  "/phpmyadmin",
  "/pma",
  "/actuator",
  "/vendor/phpunit",
  "/cgi-bin",
];
export const ROBOTS_TRAP_PATH = "/archive-admin-export/";

// Returns { kind, fake } for a decoy path, or null. kind is "robots" for the
// robots.txt trap, otherwise "decoy". fake marks the two paths that answer with a
// fake credentials file instead of a 404.
export function decoyMatch(pathname) {
  const p = (pathname || "").toLowerCase();
  if (p === "/archive-admin-export" || p.startsWith(ROBOTS_TRAP_PATH)) return { kind: "robots", fake: false };
  if (DECOY_EXACT.has(p)) return { kind: "decoy", fake: false };
  for (const pre of DECOY_PREFIXES) {
    if (p.startsWith(pre)) {
      const fake = pre === "/.env" || pre === "/wp-config.php";
      return { kind: "decoy", fake };
    }
  }
  return null;
}

// A ready-to-send response for a decoy path, or null if the path is not a decoy.
// Never a redirect; always no-store and noindex.
export function decoyResponse(pathname) {
  const m = decoyMatch(pathname);
  if (!m) return null;
  const headers = { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" };
  if (m.fake) {
    const body = (pathname || "").toLowerCase().startsWith("/wp-config.php") ? WP_CONFIG_DECOY : ENV_DECOY;
    return { kind: m.kind, response: new Response(body, { status: 200, headers }) };
  }
  return { kind: m.kind, response: new Response("Not found", { status: 404, headers }) };
}

// --- Salt, hashing, request helpers ----------------------------------------
const TEST_SALT = "honeypot-test-salt-constant";
let warnedNoSalt = false;

// The HONEYPOT_SALT Worker secret, with a constant fallback for tests only. If
// the secret is missing in production this returns null: decoys still answer, but
// nothing is recorded and nothing is blocked (fail safe), with one warning per
// isolate. The salt itself is never logged.
export function honeypotSalt(env) {
  if (env && env.HONEYPOT_SALT) return env.HONEYPOT_SALT;
  if (env && env.HONEYPOT_TEST_SALT) return env.HONEYPOT_TEST_SALT;
  try {
    if (typeof process !== "undefined" && process.env && (process.env.VITEST || process.env.NODE_ENV === "test")) return TEST_SALT;
  } catch { /* no process: production Worker */ }
  if (!warnedNoSalt) {
    warnedNoSalt = true;
    try { console.warn("honeypot: HONEYPOT_SALT is not set; trap recording and blocking are disabled (decoys still answer 404)"); } catch { /* ignore */ }
  }
  return null;
}

async function hashHex(salt, value) {
  const data = new TextEncoder().encode(salt + ":" + String(value));
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function clientIp(request) {
  return request.headers.get("CF-Connecting-IP") || "";
}

export function isVerifiedBot(request) {
  const cf = request && request.cf;
  return !!(cf && cf.botManagement && cf.botManagement.verifiedBot);
}

// --- Write debounce (in-memory, bounded) ------------------------------------
// At most one event row per IP hash per minute, so a scanner cannot cost us an
// unbounded number of database writes. High-severity canary events still write
// their block row immediately (see recordTrap); only the event row is debounced.
const DEBOUNCE_MS = 60 * 1000;
const DEBOUNCE_MAX = 5000;
const lastWrite = new Map();

function debounced(ipHash, nowMs) {
  const prev = lastWrite.get(ipHash);
  if (prev && nowMs - prev < DEBOUNCE_MS) return true;
  lastWrite.set(ipHash, nowMs);
  if (lastWrite.size > DEBOUNCE_MAX) {
    let drop = lastWrite.size - Math.floor(DEBOUNCE_MAX / 2);
    for (const k of lastWrite.keys()) { lastWrite.delete(k); if (--drop <= 0) break; }
  }
  return false;
}

// Hits per IP hash inside the current debounce window (bounded like lastWrite).
const burst = new Map();
function burstHit(ipHash, nowMs) {
  let b = burst.get(ipHash);
  if (!b || nowMs - b.start >= DEBOUNCE_MS) {
    if (burst.size > DEBOUNCE_MAX) burst.clear();
    b = { start: nowMs, hits: 0, blocked: false, canaryBlocked: false };
    burst.set(ipHash, b);
  }
  b.hits++;
  return b;
}
/** Clears the burst counter. Tests only. */
export function __resetHoneypotBurst() { burst.clear(); }

async function ensureSchema(env) {
  return schemaOnce(env.DB, "honeypot_v1", async () => {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS honeypot_events (id TEXT PRIMARY KEY, ip_hash TEXT NOT NULL, path TEXT, ua TEXT, country TEXT, severity TEXT NOT NULL, kind TEXT, created_at INTEGER NOT NULL)").run();
    await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_honeypot_events_hash_ts ON honeypot_events (ip_hash, created_at)").run();
    await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_honeypot_events_ts ON honeypot_events (created_at)").run();
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS honeypot_blocks (ip_hash TEXT PRIMARY KEY, until INTEGER NOT NULL, reason TEXT, created_at INTEGER NOT NULL)").run();
    await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_honeypot_blocks_until ON honeypot_blocks (until)").run();
  });
}

// Upsert a block, keeping the later expiry so a 24 h block can never shorten an
// existing 7-day canary block.
async function ensureBlock(env, ipHash, until, reason, nowMs) {
  await env.DB.prepare(
    "INSERT INTO honeypot_blocks (ip_hash, until, reason, created_at) VALUES (?1,?2,?3,?4) " +
    "ON CONFLICT(ip_hash) DO UPDATE SET until = MAX(until, ?2), reason = CASE WHEN ?2 >= until THEN ?3 ELSE reason END"
  ).bind(ipHash, until, reason, nowMs).run();
}

// Record a trap hit and apply the block rules. Never throws (fails open). Severity:
//   'low'    hidden form field (counts toward the 2-hit rule, one never blocks),
//   'medium' decoy path or robots trap,
//   'high'   canary use (block 7 days immediately).
// Thresholds (shared across all three sites): any 2 hits from one IP hash within
// 24 h -> block 24 h; a single high-severity event -> block 7 days.
export async function recordTrap(env, request, { severity, kind, path }) {
  try {
    if (!env || !env.DB) return;
    if (isVerifiedBot(request)) return;
    const salt = honeypotSalt(env);
    if (!salt) return;
    const ipHash = await hashHex(salt, clientIp(request));
    const nowMs = Date.now();
    await ensureSchema(env);
    const b = burstHit(ipHash, nowMs);
    if (severity === "high" && !b.canaryBlocked) {
      // Bypasses the event debounce, but written once per IP hash per window.
      b.canaryBlocked = true;
      await ensureBlock(env, ipHash, nowMs + 7 * DAY_MS, "canary", nowMs);
    }
    if (debounced(ipHash, nowMs)) {
      // A burst inside the debounce window writes no further event rows, but
      // its second hit still writes the 24 h block once, so a scanner that
      // sends everything within a minute is not let off.
      if (severity !== "high" && b.hits >= 2 && !b.blocked) {
        b.blocked = true;
        await ensureBlock(env, ipHash, nowMs + DAY_MS, "threshold", nowMs);
      }
      return;
    }
    const ua = (request.headers.get("user-agent") || "").slice(0, 200);
    const country = (request.cf && request.cf.country) || request.headers.get("CF-IPCountry") || null;
    await env.DB.prepare(
      "INSERT INTO honeypot_events (id, ip_hash, path, ua, country, severity, kind, created_at) VALUES (?,?,?,?,?,?,?,?)"
    ).bind(crypto.randomUUID().replace(/-/g, ""), ipHash, (path || "").slice(0, 300), ua, country, severity, kind || null, nowMs).run();
    if (severity !== "high") {
      const row = await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM honeypot_events WHERE ip_hash = ? AND created_at >= ?"
      ).bind(ipHash, nowMs - DAY_MS).first();
      if (row && Number(row.n) >= 2) await ensureBlock(env, ipHash, nowMs + DAY_MS, "threshold", nowMs);
    }
  } catch (e) {
    try { console.warn("honeypot_record_failed", String((e && e.message) || e)); } catch { /* ignore */ }
  }
}

// Is this request from an IP hash that is currently blocked? Cheap: one point
// lookup by primary key, only for non-GET/HEAD/OPTIONS methods and only if the IP
// is not a verified bot. Fails open on any error (never takes down sign-in because
// the honeypot table is missing or the salt is unset).
export async function honeypotBlocked(env, request) {
  try {
    const m = request.method;
    if (m === "GET" || m === "HEAD" || m === "OPTIONS") return false;
    if (isVerifiedBot(request)) return false;
    if (!env || !env.DB) return false;
    const salt = honeypotSalt(env);
    if (!salt) return false;
    const ipHash = await hashHex(salt, clientIp(request));
    const row = await env.DB.prepare("SELECT until FROM honeypot_blocks WHERE ip_hash = ?").bind(ipHash).first();
    return !!(row && Number(row.until) > Date.now());
  } catch {
    return false;
  }
}

// Scan this request for a planted canary credential in its headers, query string
// and (for a small non-GET body) its cloned body. A hit records a high-severity
// event and blocks the IP hash for 7 days. The original request body is never
// consumed: only a clone is read, off the response path via waitUntil.
export function scanCanaries(env, request, url, waitUntil) {
  try {
    if (isVerifiedBot(request)) return;
    let headerText = "";
    for (const [k, v] of request.headers) headerText += k + ":" + v + "\n";
    if (containsCanary(headerText) || containsCanary(url.search || "")) {
      waitUntil(recordTrap(env, request, { severity: "high", kind: "canary", path: url.pathname }));
      return;
    }
    const m = request.method;
    if (m === "GET" || m === "HEAD" || m === "OPTIONS") return;
    const len = parseInt(request.headers.get("content-length") || "", 10);
    if (!Number.isFinite(len) || len <= 0 || len > 64 * 1024) return;
    const clone = request.clone();
    waitUntil((async () => {
      try {
        const text = await clone.text();
        if (containsCanary(text)) await recordTrap(env, request, { severity: "high", kind: "canary", path: url.pathname });
      } catch { /* unreadable body: ignore */ }
    })());
  } catch { /* never let a scan break the request */ }
}

// Count high-severity canary events in the last 24 hours (for the daily summary
// log line). Fails open to 0.
export async function honeypotCanaryCount24h(env, nowMs) {
  if (!env || !env.DB) return 0;
  try {
    const row = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM honeypot_events WHERE severity = 'high' AND created_at >= ?"
    ).bind(nowMs - DAY_MS).first();
    return row ? Number(row.n) || 0 : 0;
  } catch {
    return 0;
  }
}
