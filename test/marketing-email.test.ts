// Owner decision (2 December 2026): no marketing email may go out without a postal
// address. The one marketing send path refuses, rather than sending without it.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { sendMarketingEmail } from "../functions/api/_notify.js";
import { onRequestPost as unsubPost, onRequestGet as unsubGet, unsubscribeUrl } from "../functions/api/unsubscribe.js";

let sql: DatabaseSync, sent: any[];
const envWith = (extra: Record<string, unknown>) => {
  const DB = { prepare(q: string) { let a: any[] = []; const st = { bind(...v: any[]) { a = v; return st; }, async run() { sql.prepare(q).run(...a); return { success: true }; }, async first() { return (sql.prepare(q).get(...a) as any) || null; }, async all() { return { results: sql.prepare(q).all(...a) }; } }; return st; } };
  return { DB, RESEND_API_KEY: "k", ...extra } as any;
};
beforeEach(() => {
  sql = new DatabaseSync(":memory:");
  sql.exec(`CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT, marketing_optin INTEGER);
    INSERT INTO users VALUES ('yes','yes@x.com',1), ('no','no@x.com',0);`);
  sent = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: any) => { sent.push(JSON.parse(init.body)); return new Response("{}"); }));
});
afterEach(() => vi.unstubAllGlobals());

describe("sendMarketingEmail", () => {
  it.each([[undefined], [""], ["   "]])("refuses and sends nothing when MAIL_POSTAL_ADDRESS is %j", async (addr) => {
    const r = await sendMarketingEmail(envWith({ MAIL_POSTAL_ADDRESS: addr }), "yes", "News", "Hello");
    expect(r).toEqual({ sent: false, reason: "no_postal_address" });
    expect(sent).toHaveLength(0);
  });
  it("refuses a person who has not opted in", async () => {
    const r = await sendMarketingEmail(envWith({ MAIL_POSTAL_ADDRESS: "PO Box 1, Example City" }), "no", "News", "Hello");
    expect(r).toEqual({ sent: false, reason: "not_opted_in" });
    expect(sent).toHaveLength(0);
  });
  it("with an address and an opt-in, sends once with the operator and the address in the footer", async () => {
    const r = await sendMarketingEmail(envWith({ MAIL_POSTAL_ADDRESS: "PO Box 1, Example City", UNSUBSCRIBE_SECRET: "s" }), "yes", "News", "Hello");
    expect(r).toEqual({ sent: true });
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toEqual(["yes@x.com"]);
    expect(sent[0].text).toContain("Selfless Services Ltd");
    expect(sent[0].text).toContain("17062047");
    expect(sent[0].text).not.toContain("Jasvant");
    expect(sent[0].text).toContain("PO Box 1, Example City");
  });

  // User controls audit, 4 December 2026 (M14): one-click unsubscribe without sign-in.
  it("refuses without an unsubscribe signing secret", async () => {
    const r = await sendMarketingEmail(envWith({ MAIL_POSTAL_ADDRESS: "PO Box 1" }), "yes", "News", "Hello");
    expect(r).toEqual({ sent: false, reason: "no_unsubscribe" });
    expect(sent).toHaveLength(0);
  });
  it("every news email carries a signed-out unsubscribe link and RFC 8058 headers that work", async () => {
    const env = envWith({ MAIL_POSTAL_ADDRESS: "PO Box 1", UNSUBSCRIBE_SECRET: "s" });
    await sendMarketingEmail(env, "yes", "News", "Hello");
    const h = sent[0].headers;
    expect(h["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    const url = h["List-Unsubscribe"].slice(1, -1);
    expect(url).toMatch(/^https:\/\/sikhiuni\.com\/api\/unsubscribe\?u=yes&s=news&t=/);
    expect(sent[0].text).toContain(url);
    expect(await (await unsubGet({ request: new Request(url), env } as any)).text()).toContain("Stop news emails?");
    const r = await unsubPost({ request: new Request(url, { method: "POST", body: "List-Unsubscribe=One-Click", headers: { "content-type": "application/x-www-form-urlencoded" } }), env } as any);
    expect(r.status).toBe(200);
    expect((sql.prepare("SELECT marketing_optin FROM users WHERE id='yes'").get() as any).marketing_optin).toBe(0);
    expect(await sendMarketingEmail(env, "yes", "News", "Again")).toEqual({ sent: false, reason: "not_opted_in" });
  });
  it("a notification unsubscribe token cannot be reused as a news one", async () => {
    const env = envWith({ UNSUBSCRIBE_SECRET: "s" });
    const forged = (await unsubscribeUrl(env, "yes"))! + "&s=news";
    expect((await unsubPost({ request: new Request(forged, { method: "POST" }), env } as any)).status).toBe(400);
  });
});
