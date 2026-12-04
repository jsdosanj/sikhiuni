// Text checks for the published legal page (site/legal.html, the source /legal is
// built from) and the AI policy page. No DOM needed: the notices are read as text
// and compared with the code they describe, so a change on either side that makes
// them disagree fails here.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { SKIP_SELECTOR } from "../web/src/lib/machine-translation";

const legal = readFileSync("site/legal.html", "utf8");
const main = legal.slice(legal.indexOf("<main"), legal.indexOf("</main>"));
const paStart = main.indexOf('<section id="pa"');
const panjabi = main.slice(paStart);
// English text: everything in <main> before the Panjabi section, minus the short
// Panjabi language note near the top.
const english = main.slice(0, paStart).replace(/<div class="callout" lang="pa"[\s\S]*?<\/div>/, "");
const aiPolicy = readFileSync("web/src/pages/ai-policy.astro", "utf8");
const legalAstro = readFileSync("web/src/pages/legal.astro", "utf8");

const OPERATOR_EN = "Selfless Services Ltd has been the operator and data controller of sikhiuni.com since 6 September 2026.";
const OPERATOR_PA = "6 ਸਤੰਬਰ 2026 ਤੋਂ, Selfless Services Ltd ਇਸ ਸੇਵਾ ਨੂੰ ਚਲਾਉਣ ਵਾਲੀ ਅਤੇ ਡਾਟਾ ਕੰਟਰੋਲਰ ਹੈ।";
const AGE_EN = "You must be 16 or over to have an account, or 18 or over if you live in India, Kenya or the United Arab Emirates. Anyone can read the public pages without one.";
const AGE_PA = "ਖਾਤਾ ਰੱਖਣ ਲਈ ਤੁਹਾਡੀ ਉਮਰ 16 ਸਾਲ ਜਾਂ ਵੱਧ ਹੋਣੀ ਚਾਹੀਦੀ ਹੈ, ਜਾਂ ਜੇ ਤੁਸੀਂ ਭਾਰਤ, ਕੀਨੀਆ ਜਾਂ ਸੰਯੁਕਤ ਅਰਬ ਅਮੀਰਾਤ ਵਿੱਚ ਰਹਿੰਦੇ ਹੋ ਤਾਂ 18 ਸਾਲ ਜਾਂ ਵੱਧ। ਜਨਤਕ ਸਫ਼ੇ ਕੋਈ ਵੀ ਬਿਨਾਂ ਖਾਤੇ ਦੇ ਪੜ੍ਹ ਸਕਦਾ ਹੈ।";
const PRECEDENCE_EN = "If the English and Panjabi versions differ, the English version applies.";
const PRECEDENCE_PA = "ਜੇ ਅੰਗਰੇਜ਼ੀ ਅਤੇ ਪੰਜਾਬੀ ਰੂਪਾਂ ਵਿੱਚ ਫ਼ਰਕ ਹੋਵੇ, ਤਾਂ ਅੰਗਰੇਜ਼ੀ ਰੂਪ ਲਾਗੂ ਹੋਵੇਗਾ।";

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = path.join(dir, name);
    return statSync(p).isDirectory() ? filesUnder(p) : p.endsWith(".js") ? [p] : [];
  });
}

/** Every cookie name the server code can set: the *_COOKIE constants plus literal `name=...; Path=` strings. */
function cookieNamesInCode(): string[] {
  const names = new Set<string>();
  for (const file of [...filesUnder("functions"), "worker.js"]) {
    const src = readFileSync(file, "utf8");
    for (const m of src.matchAll(/export const \w*COOKIE\w* = "([^"]+)"/g)) names.add(m[1]);
    for (const m of src.matchAll(/[`"']([A-Za-z_][A-Za-z0-9_]*)=(?:\$\{[^}]*\}|[^;`"'\s]*); Path=/g)) names.add(m[1]);
  }
  return [...names].sort();
}

describe("operator, age rule and language precedence, in both languages", () => {
  it("names the operator as the individual controller in English and Panjabi", () => {
    expect(english).toContain(OPERATOR_EN);
    expect(panjabi).toContain(OPERATOR_PA);
    for (const part of [english, panjabi]) {
      expect(part).toContain("17062047");
      expect(part).toContain("Piccadilly Business Centre, Blackett Street, Manchester, M12 6AE, United Kingdom");
      expect(part).toContain("ZC211708");
      expect(part).not.toMatch(/Jasvant|ਜਸਵੰਤ|Washington|ਵਾਸ਼ਿੰਗਟਨ/);
    }
    expect(english).toContain("governed by the laws of England and Wales");
  });
  it("states the minimum age of 16 in English and Panjabi", () => {
    expect(english).toContain(AGE_EN);
    expect(panjabi).toContain(AGE_PA);
  });
  it("says the English version applies if the two differ, in both languages", () => {
    expect(english).toContain(PRECEDENCE_EN);
    expect(panjabi).toContain(PRECEDENCE_PA);
  });
  it("never uses the old company name", () => {
    const name = ["Dosanjh", "Labs"].join(" ");
    for (const text of [legal, aiPolicy, legalAstro]) expect(text).not.toContain(name);
  });
});

describe("cookies", () => {
  const names = cookieNamesInCode();
  it("finds the cookies the code sets (sanity check on the scan)", () => {
    expect(names).toContain("su_session");
    expect(names.length).toBeGreaterThanOrEqual(6);
  });
  it.each(names)("lists %s in the English and the Panjabi cookie tables", (name) => {
    const tag = `<code>${name}</code>`;
    expect(english.slice(english.indexOf('id="cookies"'))).toContain(tag);
    expect(panjabi.slice(panjabi.indexOf('id="pa-cookies"'))).toContain(tag);
  });
});

describe("Panjabi text is never machine translated", () => {
  it("the translator skips lang=pa and data-no-i18n", () => {
    expect(SKIP_SELECTOR).toContain('[lang="pa"]');
    expect(SKIP_SELECTOR).toContain("[data-no-i18n]");
  });
  it("every Panjabi block is marked lang=pa, data-no-i18n and translate=no", () => {
    const blocks = [...main.matchAll(/<(section|div)\b[^>]*\blang="pa"[^>]*>/g)].map((m) => m[0]);
    expect(blocks.length).toBeGreaterThanOrEqual(2);
    for (const tag of blocks) {
      expect(tag).toContain("data-no-i18n");
      expect(tag).toContain('translate="no"');
    }
    expect(main.slice(paStart, paStart + 120)).toMatch(/^<section id="pa" lang="pa" data-no-i18n translate="no"/);
  });
  it("legal.astro keeps the Panjabi section intact (numbering only)", () => {
    expect(legalAstro).toContain("<section id=\"pa\"");
  });
});

describe("the Panjabi version runs parallel to the English", () => {
  const pairs: [string, string][] = [
    "terms", "accreditation", "privacy", "controller", "purposes", "other-sources", "religious-belief",
    "activity-timer", "messages", "logs", "recipients", "family-sign-in", "studio", "transfers", "retention",
    "deleting", "security", "children", "rights", "automated", "privacy-changes", "cookies",
    "parental-controls", "complaints", "do-not-track", "moderation", "dsa-contact", "grievance-officer",
  ].map((id) => [id, `pa-${id}`]);
  pairs.push(["about-policy", "pa-operator"]);
  it.each(pairs)("#%s has a Panjabi counterpart #%s", (en, pa) => {
    expect(english).toContain(`id="${en}"`);
    expect(panjabi).toContain(`id="${pa}"`);
  });
  it("keeps the anchors the site footer links to", () => {
    for (const id of ["privacy", "terms", "cookies", "content"]) expect(english).toContain(`id="${id}"`);
  });
});

describe("English copy rules (UK English, plain punctuation, no compliance claims)", () => {
  const aiBody = aiPolicy.replace(/<!--[\s\S]*?-->/g, "");
  it("has no em dashes in the English legal text or the AI policy", () => {
    for (const text of [english, aiBody]) expect(text).not.toMatch(/—|&mdash;/);
  });
  it("has no exclamation marks in the English legal text", () => {
    expect(english).not.toContain("!");
  });
  it("never says the site complies with a law", () => {
    for (const text of [legal, aiPolicy, legalAstro]) expect(text).not.toMatch(/\bcomplies\b|\bfully compliant\b|\bin compliance with\b/i);
  });
  it("says Panjabi, not Punjabi", () => {
    expect(legal).not.toMatch(/Punjabi/);
  });
  it("no longer describes the retired magic-link sign-in", () => {
    expect(legal).not.toMatch(/magic/i);
  });
  it("states current practice only, with no change history (owner, 4 December 2026)", () => {
    for (const text of [english, aiBody]) {
      expect(text).not.toMatch(/Change of operator|has been the operator(?! and data controller of sikhiuni\.com since 6 September 2026)|before this change|as this page said at the time|Since 4 December 2026|We have not sent|not yet appointed|has always wanted|never restricted|still known as|took over this role/);
    }
    expect(panjabi).not.toContain('id="pa-change-of-operator"');
    expect(english).not.toMatch(/\bsalted\b|\bkeyed one-way\b|IPv6/);
  });
});

describe("facts in the notice match the code", () => {
  it("the activity timer: at most 120 seconds a beat in code, a real switch and a delete button, as the notice says", () => {
    const heartbeat = readFileSync("functions/api/activity/heartbeat.js", "utf8");
    expect(heartbeat).toContain("const MAX_SECONDS_PER_REQUEST = 120;");
    expect(heartbeat).toContain("activityTimerOn(env, user.id)");
    // New accounts start with the timer off (Children's Code); accounts made before keep it on.
    const prefs = readFileSync("functions/api/activity/_prefs.js", "utf8");
    expect(prefs).toContain("export const ACTIVITY_TIMER_DEFAULT = false;");
    expect(prefs).toContain("export const ACTIVITY_TIMER_EXISTING_ACCOUNT = true;");
    expect(english).toContain("New accounts start with the timer off");
    expect(english).not.toContain("The timer is on unless you switch it off");
    expect(english).toContain("it sends the number of active seconds to our server, which adds them to a single total for that day");
    expect(english).toContain("You can switch it off at any time under Activity timer on your Profile page");
    expect(english).toContain("a button to delete your stored activity history");
    expect(english).not.toContain("There is not yet a setting to switch it off");
    expect(panjabi).toContain("ਤੁਸੀਂ ਕਿਸੇ ਵੀ ਵੇਲੇ ਆਪਣੇ ਪ੍ਰੋਫ਼ਾਈਲ ਸਫ਼ੇ ਦੇ \"Activity timer\" ਹਿੱਸੇ ਵਿੱਚ ਇਸ ਨੂੰ ਬੰਦ ਕਰ ਸਕਦੇ ਹੋ");
    expect(readFileSync("web/src/pages/dashboard.astro", "utf8")).toContain("Delete my activity history");
  });
  it("audit retention periods (90 days network details, 180 days learning, 2 years) match _audit.js", () => {
    const audit = readFileSync("functions/api/_audit.js", "utf8");
    expect(audit).toContain("now - 90 * DAY");
    expect(audit).toContain("now - 180 * DAY");
    expect(audit).toContain("now - 730 * DAY");
    expect(english).toContain("IP address, country and device details are erased after 90 days. Learning entries are deleted after 180 days and all other entries after 2 years.");
  });
  it("sign-in log entries keep an account id or a keyed hash, and deletion redacts, as the notice says", () => {
    const login = readFileSync("functions/api/auth/login.js", "utf8");
    expect(login).toContain('const ref = u ? u.id : await identifierRef(env, identifier);');
    expect(login).toMatch(/logEvent\(env, \{ id: u\.id, role: u\.role \}, "login", u\.id/);
    expect(readFileSync("functions/api/account/_erase.js", "utf8")).toContain("UPDATE events SET target=NULL, detail=NULL, ip=NULL, ua=NULL, country=NULL, redacted_at=?1 WHERE user_id=?2 OR subject_user_id=?2");
    expect(english).toContain("and any course or other detail, of every entry by or about you");
    expect(english).toContain("they record a one-way hash of it instead, never the email address or username itself");
    expect(english).toContain("we remove from the log every email address or username you typed");
    expect(english).not.toContain("also record the email address or username that was entered");
    expect(panjabi).toContain("ਈਮੇਲ ਪਤਾ ਜਾਂ ਯੂਜ਼ਰਨੇਮ ਆਪ ਕਦੇ ਨਹੀਂ");
  });
  it("course records rely on explicit consent, with the stored sentence quoted in both languages", async () => {
    const { ENROLMENT_CONSENT_TEXT } = await import("../functions/api/_course-consent.js");
    expect(english).toContain(`"${ENROLMENT_CONSENT_TEXT}"`);
    expect(panjabi).toContain(`"${ENROLMENT_CONSENT_TEXT}"`);
    expect(english).toContain("Legal basis: your explicit consent, given when you enrol");
    expect(english).not.toContain("We do not currently ask for a separate consent before you enrol.");
    expect(english).toContain("You can withdraw your consent at any time by leaving the course");
    expect(panjabi).toContain("ਤੁਸੀਂ ਕਿਸੇ ਵੀ ਵੇਲੇ ਕੋਰਸ ਛੱਡ ਕੇ ਆਪਣੀ ਸਹਿਮਤੀ ਵਾਪਸ ਲੈ ਸਕਦੇ ਹੋ");
  });
  it("reviewers are described as reaching only files of drafts in review", () => {
    expect(readFileSync("functions/api/_asset-access.js", "utf8")).toContain('REVIEWABLE_DRAFT_STATUSES = ["submitted", "in_review"]');
    expect(english).toContain("can open the files attached to a course draft while it is in review. They cannot open assignment files or other uploads.");
    expect(english).not.toContain("including assignment files.</li>");
  });
  it("expired sign-up, reset and age-step rows are described as purged daily, matching _purge.js", () => {
    const purge = readFileSync("functions/api/_purge.js", "utf8");
    for (const t of ["pending_registrations", "password_reset_codes", "pending_age_checks", "used_sso_tokens"]) expect(purge).toContain(`"${t}"`);
    expect(english).toContain("which is deleted by a daily clean-up once it has expired");
    expect(english).not.toContain("it is not yet removed automatically");
  });
  it("notification retention (90 days read, 180 days all) matches _notify.js", () => {
    const notify = readFileSync("functions/api/_notify.js", "utf8");
    expect(notify).toContain("now - 90 * DAY");
    expect(notify).toContain("now - 180 * DAY");
    expect(english).toContain("In-app notifications are kept for up to 180 days (read ones 90 days).");
  });
  it("the translation cache lifetime (180 days) matches translate.js", () => {
    expect(readFileSync("functions/api/translate.js", "utf8")).toContain("expirationTtl: 60 * 60 * 24 * 180");
    expect(english).toContain("translated page text is stored for 180 days");
  });
  it("server logs are described as every request, matching wrangler.toml sampling", () => {
    expect(readFileSync("wrangler.toml", "utf8")).toMatch(/head_sampling_rate = 1\b/);
    expect(english).toContain("record every request to our server (not a sample)");
  });
  it("docs/DEPLOY.md names the sender wrangler.toml actually uses", () => {
    const from = /MAIL_FROM = "[^"]*<([^>]+)>"/.exec(readFileSync("wrangler.toml", "utf8"))![1];
    const deploy = readFileSync("docs/DEPLOY.md", "utf8");
    expect(deploy).toContain(from);
    expect(deploy).not.toMatch(/login@dosanjhlabs\.com/);
    expect(deploy).not.toMatch(/returns the magic link/);
  });
});
