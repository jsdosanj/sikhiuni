import { describe, expect, it } from "vitest";
import worker from "../worker.js";

describe("trusted agent reads", () => {
  const key = "test-agent-key";
  const request = (method: string, supplied?: string, path = "/catalog") =>
    new Request("https://sikhiuni.com" + path, {
      method,
      headers: {
        "user-agent": "HTTrack",
        ...(supplied === undefined ? {} : { "x-sikhi-agent": supplied }),
      },
    });
  const env = (keys?: string) => ({
    SIKHI_AGENT_KEYS: keys,
    ASSETS: { fetch: async () => new Response("public page") },
  });

  it("allows configured keys for GET and HEAD", async () => {
    for (const method of ["GET", "HEAD"]) {
      const response = await worker.fetch(request(method, key), env("other, " + key));
      expect(response.status).toBe(200);
    }
  });

  it("rejects missing, invalid and empty keys", async () => {
    for (const [keys, supplied] of [[key, undefined], [key, "wrong"], ["", ""], [undefined, key]]) {
      expect((await worker.fetch(request("GET", supplied), env(keys))).status).toBe(403);
    }
  });

  it("does not extend the crawler bypass to writes", async () => {
    expect((await worker.fetch(request("POST", key), env(key))).status).toBe(403);
  });

  it("keeps private learning authentication after a trusted read", async () => {
    const response = await worker.fetch(request("GET", key, "/institute/lesson/example"), env(key));
    expect([302, 503]).toContain(response.status);
  });
});
