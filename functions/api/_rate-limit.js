// Shared existing D1 fixed-window limiter; preserves fail-open on D1 failure.
let rlReady = false;
export async function checkRateLimit(env, key, limit, windowSec) {
  if (!env.DB) return true;
  try {
    if (!rlReady) {
      await env.DB.prepare("CREATE TABLE IF NOT EXISTS rate_limits (k TEXT PRIMARY KEY, count INTEGER NOT NULL, reset_at INTEGER NOT NULL)").run();
      rlReady = true;
    }
    const now = Math.floor(Date.now() / 1000);
    const row = await env.DB.prepare(
      "INSERT INTO rate_limits (k, count, reset_at) VALUES (?1, 1, ?2) " +
      "ON CONFLICT(k) DO UPDATE SET " +
      "count = CASE WHEN reset_at <= ?3 THEN 1 ELSE count + 1 END, " +
      "reset_at = CASE WHEN reset_at <= ?3 THEN ?2 ELSE reset_at END " +
      "RETURNING count"
    ).bind(key, now + windowSec, now).first();
    return !row || row.count <= limit;
  } catch (e) { return true; }
}

// The limiter's client key. An IPv6 subscriber is normally given a whole /64, so keying
// on the full address let one person rotate through billions of addresses (audit S1,
// 2026-12-02). IPv6 is keyed on its /64; IPv4 (and IPv4-mapped IPv6) stays per address.
export function rateLimitClient(ip) {
  const s = String(ip || "unknown").trim().toLowerCase();
  if (!s.includes(":") || s.includes(".")) return s;
  const [head, tail] = s.split("::");
  const h = head ? head.split(":") : [];
  const t = tail !== undefined && tail ? tail.split(":") : [];
  if (s.split("::").length > 2 || h.length + t.length > 8) return s;
  const groups = s.includes("::") ? [...h, ...Array(8 - h.length - t.length).fill("0"), ...t] : h;
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return s;
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":") + "::/64";
}
