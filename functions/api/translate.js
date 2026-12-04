import { json, parseBody } from "./_lib.js";
import { rateLimitClient } from "./_rate-limit.js";

// Daily budget for paid Workers AI translation (cost-abuse audit 2026-12-04,
// row S1 and C12). Counted in units of one text sent to the model, in D1
// (migrations/0042_translate_budget.sql), taken BEFORE the model runs:
//   TRANSLATE_DAILY_BUDGET           site total a day      (default 20000)
//   TRANSLATE_DAILY_BUDGET_PER_IP    per IPv4 or IPv6 /64  (default 1500)
//   TRANSLATE_DISABLED=1             kill switch
// When the budget is spent, the meter cannot be written, or the switch is on,
// uncached texts come back in English (the page simply stays in English) and
// cached translations are still served. At about $0.0001 a text, the default
// total caps the model at roughly $2 a day.
const DEFAULT_DAILY = 20000;
const DEFAULT_PER_IP = 1500;

function intVar(v, fallback) {
  const n = Number(v);
  return v !== undefined && v !== "" && Number.isInteger(n) && n >= 0 ? n : fallback;
}

/** Adds `units` to today's meter while it stays within `limit`. True when it did. */
async function bump(db, day, meter, units, limit) {
  if (units > limit) return false;
  const r = await db.prepare(
    "INSERT INTO cost_meter (day, meter, n) VALUES (?1, ?2, ?3) " +
    "ON CONFLICT(day, meter) DO UPDATE SET n = n + excluded.n WHERE n + excluded.n <= ?4",
  ).bind(day, meter, units, limit).run();
  return (r && r.meta && r.meta.changes) === 1;
}

/** Takes `units` from today's budget, per client and in total. Never throws;
 *  false means "do not call the model". */
export async function takeTranslateBudget(env, ip, units, now = Date.now()) {
  if (units <= 0) return true;
  if (String(env.TRANSLATE_DISABLED || "") === "1" || !env.DB) return false;
  const day = new Date(now).toISOString().slice(0, 10);
  const subject = "translate|" + (await sha(day + ":" + rateLimitClient(ip))).slice(0, 32);
  try {
    if (!(await bump(env.DB, day, subject, units, intVar(env.TRANSLATE_DAILY_BUDGET_PER_IP, DEFAULT_PER_IP)))) return false;
    if (!(await bump(env.DB, day, "translate", units, intVar(env.TRANSLATE_DAILY_BUDGET, DEFAULT_DAILY)))) {
      await env.DB.prepare("UPDATE cost_meter SET n = n - ?3 WHERE day = ?1 AND meter = ?2 AND n >= ?3").bind(day, subject, units).run().catch(() => {});
      return false;
    }
    return true;
  } catch (e) {
    return false;
  }
}

// Default engine: Meta m2m100 (covers all our languages).
const M2M_NAMES = {
  pa: "punjabi", hi: "hindi", es: "spanish", ar: "arabic",
  fr: "french", de: "german", zh: "chinese", ur: "urdu",
};
// Punjabi & Hindi go through AI4Bharat IndicTrans2 (much stronger for Indic
// languages). It uses FLORES-200 script codes. m2m100 is the fallback.
const INDIC = { pa: "pan_Guru", hi: "hin_Deva" };

// Gurmukhi block. Gurbani and Gurmukhi quotations are never machine
// translated: the page script (web/src/lib/machine-translation.ts) never sends
// them, and this endpoint returns any text containing Gurmukhi unchanged in
// case a caller does.
const GURMUKHI = /[\u0A00-\u0A7F]/;

function mustNotTranslate(text) {
  return GURMUKHI.test(text);
}

async function sha(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Different models return the text under different fields — normalise here.
function pick(r) {
  if (!r) return null;
  if (typeof r.translated_text === "string") return r.translated_text;
  if (Array.isArray(r.translations) && r.translations.length) {
    const t = r.translations[0];
    return typeof t === "string" ? t : (t && (t.translated_text || t.text)) || null;
  }
  if (typeof r.result === "string") return r.result;
  return null;
}

async function translateOne(env, lang, text) {
  if (INDIC[lang]) {
    try {
      const r = await env.AI.run("@cf/ai4bharat/indictrans2-en-indic-1B", { text, source_lang: "eng_Latn", target_lang: INDIC[lang] });
      const out = pick(r);
      if (out) return out;
    } catch (e) { /* fall back to m2m100 below */ }
  }
  try {
    const r = await env.AI.run("@cf/meta/m2m100-1.2b", { text, source_lang: "english", target_lang: M2M_NAMES[lang] });
    return pick(r) || text;
  } catch (e) { return text; }
}

// POST /api/translate { lang, texts: [..] } -> { translations: [..] }
// Machine-translates English page text (English -> lang) for the language
// picker, cached in KV so each unique string is only translated once.
//
// What reaches this endpoint (web/src/layouts/Base.astro): English text inside
// <main> on pages that have not opted out. Interface labels AND page prose are
// sent, not only UI strings. Course pages (/course/[id]), certificates, verify,
// 404 and Institute pages opt out (autoTranslate={false} / institute), so
// lesson content is not machine translated. Course titles and summaries shown
// on other pages can be, unless the page marks them data-no-i18n. Whenever a
// non-English language is active the layout shows a note that the page was
// translated by machine. Text containing Gurmukhi is never translated.
export async function onRequestPost({ request, env }) {
  const { body: b, error } = await parseBody(request);
  if (error) return error;
  const lang = b && b.lang;
  // Cap the batch to 25 items (matches the client) so one request can't fan out
  // into unbounded paid Workers AI calls.
  const texts = Array.isArray(b.texts) ? b.texts.slice(0, 25) : [];
  if (!M2M_NAMES[lang]) return json({ error: "unsupported language" }, 400);
  if (!env.AI) return json({ translations: texts }); // local dev / AI unavailable

  // IndicTrans2 results live under a distinct cache key so they don't collide
  // with any earlier m2m100 entries for the same Punjabi/Hindi string.
  const tag = INDIC[lang] ? ":i2" : "";

  const MAX_TEXT_LEN = 500;

  // First pass: cache only. Anything not cached needs the model.
  const pending = [];
  const translations = await Promise.all(texts.map(async (raw, i) => {
    const text = String(raw == null ? "" : raw);
    if (!text.trim()) return text;
    // Hardening: an over-long string skips translation entirely (cache + AI)
    // and is returned as-is, so a huge/abusive payload can't burn AI budget.
    if (text.length > MAX_TEXT_LEN) return text;
    // Never machine-translate Gurmukhi (Gurbani quotations); return as sent.
    if (mustNotTranslate(text)) return text;
    const key = lang + tag + ":" + (await sha(text));
    if (env.TRANSLATIONS) {
      try { const hit = await env.TRANSLATIONS.get(key); if (hit != null) return hit; } catch (e) {}
    }
    pending.push({ i, text, key });
    return text;
  }));

  // Second pass: the model, only within today's budget (taken in one step).
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  const allowed = await takeTranslateBudget(env, ip, pending.length);
  if (allowed) {
    await Promise.all(pending.map(async ({ i, text, key }) => {
      const out = await translateOne(env, lang, text);
      translations[i] = out;
      if (env.TRANSLATIONS && out !== text) {
        try { await env.TRANSLATIONS.put(key, out, { expirationTtl: 60 * 60 * 24 * 180 }); } catch (e) {}
      }
    }));
  }

  return json(allowed ? { translations } : { translations, resting: true });
}
