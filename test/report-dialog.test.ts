// The Report dialog (web/src/lib/report-dialog.ts) offers exactly the reason categories
// the server accepts (functions/api/report.js), and every Report button is wired to it.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { REPORT_REASONS as SERVER } from "../functions/api/report.js";

const dialog = readFileSync("web/src/lib/report-dialog.ts", "utf8");
const client = [...dialog.matchAll(/\['([a-z_]+)', '([^']+)'\]/g)].map((m) => [m[1], m[2]]);

describe("report reason categories", () => {
  it("the dialog lists the server's categories, in order, with the same labels", () => {
    expect(client).toEqual(Object.entries(SERVER).map(([k, v]) => [k, v.label]));
  });
  it("covers the categories the risk assessment asks for", () => {
    expect(Object.keys(SERVER)).toEqual(["illegal", "harassment", "hate", "sexual_or_grooming", "spam", "self_harm", "other"]);
  });
  it("dialog text has no em dash", () => expect(dialog).not.toMatch(/—/));
});

describe("Report buttons are wired", () => {
  const tools = readFileSync("web/src/pages/course-tools.astro", "utf8");
  const msgs = readFileSync("web/src/pages/messages.astro", "utf8");
  const shell = readFileSync("web/src/pages/teacher-shell.astro", "utf8");
  it("group board posts", () => expect(tools).toMatch(/type: 'group_post'/));
  it("received peer reviews", () => expect(tools).toMatch(/type: 'peer_review'/));
  it("direct messages, with a category", () => expect(msgs).toMatch(/action: 'report', messageId: b\.dataset\.report, category: c\.category/));
  it("teacher profiles, falling back to the no-account report form when signed out", () => {
    expect(shell).toMatch(/type: 'profile'/);
    expect(shell).toMatch(/\/contact\?topic=report&url=/);
  });
});
