// Audit SL (2026-12-02): the export token was compared with ===, which can leak
// how much of a guess was right through timing. Both export routes now use
// safeEqual (functions/api/_lib.js).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { mockEnv, req } from "./helpers";
import { onRequestGet as draftsExport } from "../functions/api/admin/drafts-export.js";
import { onRequestGet as archiveExport } from "../functions/api/admin/archive-requests-export.js";

const TOKEN = "t".repeat(40);
const withAuth = (value: string) => new Request("http://x/api/admin/export", { headers: { authorization: value } });

describe.each([
  ["drafts-export", draftsExport, "functions/api/admin/drafts-export.js"],
  ["archive-requests-export", archiveExport, "functions/api/admin/archive-requests-export.js"],
] as const)("%s bearer token", (_name, handler, file) => {
  it("accepts the right token and refuses a near miss", async () => {
    const env: any = { ...mockEnv({ user: null, rows: [] }), EXPORT_TOKEN: TOKEN };
    expect((await (handler as any)({ request: withAuth(`Bearer ${TOKEN}`), env })).status).toBe(200);
    expect((await (handler as any)({ request: withAuth(`Bearer ${TOKEN.slice(0, -1)}x`), env })).status).toBe(401);
    expect((await (handler as any)({ request: req(), env })).status).toBe(401);
  });
  it("compares with safeEqual, not ===", () => {
    const src = readFileSync(file, "utf8");
    expect(src).toContain("safeEqual(authHeader, `Bearer ${env.EXPORT_TOKEN}`)");
    expect(src).not.toMatch(/authHeader === /);
  });
});
