import { describe, it, expect, vi, afterEach } from "vitest";
vi.mock("../functions/api/_lib.js", () => ({
  json: (body: any, status = 200) => Response.json(body, { status }),
  getUser: async () => null, newId: () => "contact-id", logEvent: async () => {},
}));
import { onRequestPost } from "../functions/api/contact.js";
import { isResendUrl } from "./helpers";

afterEach(() => vi.unstubAllGlobals());
const makeEnv = (extra: any = {}) => {
  const inserts: any[][] = [];
  const stmt = (sql: string) => ({ run: async () => ({ success: true }), bind: (...a: any[]) => ({ run: async () => { if (/INSERT INTO feedback/.test(sql)) inserts.push(a); return { success: true }; } }) });
  return { env: { DB: { prepare: (sql: string) => stmt(sql) }, CONTACT_RESEND_API_KEY: "k", ...extra }, inserts };
};
const post = (body: any, env: any) => onRequestPost({ request: new Request("https://sikhiuni.com/api/contact", { method: "POST", body: JSON.stringify(body) }), env } as any);
const good = { name: "Harjit Kaur", email: "Reader@Example.com", topic: "account", message: "I can't finish creating my account." };

describe("POST /api/contact", () => {
  it("stores the message and emails akaal@sikhi.io with the visitor as reply-to", async () => {
    const send = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", send);
    const { env, inserts } = makeEnv();
    const res = await post(good, env);
    expect(await res.json()).toEqual({ ok: true, notified: true, reference: "contact-id" });
    expect(inserts).toHaveLength(1);
    expect(inserts[0][4]).toBe("contact:account");
    const [url, init] = send.mock.calls[0] as any[];
    expect(isResendUrl(url)).toBe(true);
    const body = JSON.parse(init.body);
    expect(body.to).toEqual(["akaal@sikhi.io"]);
    expect(body.reply_to).toBe("reader@example.com");
    expect(body.text).toContain("I can't finish creating my account.");
  });

  it("reports notified:false (but keeps the message) when the provider refuses", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 403 })));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const { env, inserts } = makeEnv();
    expect((await (await post(good, env)).json()).notified).toBe(false);
    expect(inserts).toHaveLength(1);
    err.mockRestore();
  });

  it("validates name, email and message", async () => {
    const { env } = makeEnv();
    expect((await post({ ...good, name: "" }, env)).status).toBe(400);
    expect((await post({ ...good, email: "nope" }, env)).status).toBe(400);
    expect((await post({ ...good, message: "hi" }, env)).status).toBe(400);
  });

  it("strips newlines from the name so it can't inject into the subject", async () => {
    const send = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", send);
    const { env } = makeEnv();
    await post({ ...good, name: "Eve\r\nBcc: x@y.z" }, env);
    expect(JSON.parse((send.mock.calls[0] as any[])[1].body).subject).not.toMatch(/[\r\n]/);
  });

  it("honeypot submissions are silently dropped (no store, no email)", async () => {
    const send = vi.fn();
    vi.stubGlobal("fetch", send);
    const { env, inserts } = makeEnv();
    const res = await post({ ...good, hp_trap_x: "http://spam.example" }, env);
    expect(res.status).toBe(200);
    expect(inserts).toHaveLength(0);
    expect(send).not.toHaveBeenCalled();
  });

  it("a value in the old `website` field is no longer treated as a bot (autofill could fill it)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
    const { env, inserts } = makeEnv();
    await post({ ...good, website: "https://my-blog.example" }, env);
    expect(inserts).toHaveLength(1);
  });
});

describe("POST /api/contact, reports of illegal or harmful content (signed out)", () => {
  const report = { topic: "report", name: "A Reader", email: "reader@example.com", url: "https://sikhiuni.com/course/x#forum", category: "harassment", message: "This post harasses another learner by name.", goodFaith: true };

  it("stores a signed-out report with its category, URL and good-faith statement, and emails it", async () => {
    const send = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", send);
    const { env, inserts } = makeEnv();
    const res = await post(report, env);
    expect(res.status).toBe(200);
    expect(inserts).toHaveLength(1);
    expect(inserts[0][4]).toBe("report:harassment");
    expect(inserts[0][5]).toContain("URL: https://sikhiuni.com/course/x#forum");
    expect(inserts[0][5]).toContain("Good-faith statement: confirmed");
    const body = JSON.parse((send.mock.calls[0] as any[])[1].body);
    expect(body.subject).toMatch(/^SikhiUni content report \(harassment\)/);
    expect(body.reply_to).toBe("reader@example.com");
  });

  it("refuses a report without a URL, a known category or the good-faith statement", async () => {
    const { env, inserts } = makeEnv();
    expect((await post({ ...report, url: "" }, env)).status).toBe(400);
    expect((await post({ ...report, category: "nonsense" }, env)).status).toBe(400);
    expect((await post({ ...report, category: "constructor" }, env)).status).toBe(400);
    expect((await post({ ...report, goodFaith: false }, env)).status).toBe(400);
    expect((await post({ ...report, goodFaith: "yes" }, env)).status).toBe(400);
    expect(inserts).toHaveLength(0);
  });

  it("allows name and email to be left out only for a child sexual abuse report, which is marked urgent", async () => {
    const send = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", send);
    const { env, inserts } = makeEnv();
    expect((await post({ ...report, name: "", email: "" }, env)).status).toBe(400);
    const res = await post({ ...report, name: "", email: "", category: "child_sexual_abuse" }, env);
    expect(res.status).toBe(200);
    expect(inserts).toHaveLength(1);
    expect(inserts[0][2]).toBeNull();
    const body = JSON.parse((send.mock.calls[0] as any[])[1].body);
    expect(body.subject).toMatch(/^URGENT /);
    expect(body.reply_to).toBeUndefined();
  });

  it("the honeypot also drops reports", async () => {
    const send = vi.fn();
    vi.stubGlobal("fetch", send);
    const { env, inserts } = makeEnv();
    expect((await post({ ...report, hp_trap_x: "x" }, env)).status).toBe(200);
    expect(inserts).toHaveLength(0);
    expect(send).not.toHaveBeenCalled();
  });
});
