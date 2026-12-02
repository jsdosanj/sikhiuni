import { json, requireMfa } from "../_lib.js";

// GET /api/admin/honeypot -> recent honeypot trap events and the active blocks
// (admin only, same check as the other /api/admin/* routes).
//   events: the most recent trap hits (ip_hash, path, time, country, severity, kind)
//   blocks: the IP hashes currently refused from state-changing routes
// Only the salted one-way IP hash is stored, never the address itself.
export async function onRequestGet({ request, env }) {
  const { error } = await requireMfa(env, request, ["admin"]);
  if (error) return error;

  const p = new URL(request.url).searchParams;
  const limit = Math.min(500, Math.max(1, parseInt(p.get("limit") || "100", 10) || 100));
  try {
    const events = await env.DB.prepare(
      "SELECT ip_hash, path, ua, country, severity, kind, created_at FROM honeypot_events ORDER BY created_at DESC LIMIT ?"
    ).bind(limit).all();
    const blocks = await env.DB.prepare(
      "SELECT ip_hash, until, reason, created_at FROM honeypot_blocks WHERE until > ? ORDER BY until DESC LIMIT 200"
    ).bind(Date.now()).all();
    return json({ events: events.results || [], blocks: blocks.results || [] });
  } catch (e) {
    // Table not created yet (migration not applied): report an empty, honest result.
    console.error("admin_honeypot_query_failed", String((e && e.message) || e));
    return json({ events: [], blocks: [] });
  }
}
