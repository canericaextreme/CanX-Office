import { describe, expect, it, vi } from "vitest";
import { directBuildRefusal, isDirectBuildCommand, requestIsDiscussionOnly } from "./builder-choice";
import { looksLikeOfficeCodeChange, officeBuildProtectedCategory } from "./codex-task-handoff";
import { protectedBuildCategoryOf, protectedBuildMatchOf } from "./protected-actions";
import { withDiagnosticDeliverable, withoutStatedLimits } from "./build-request-language";
import { officeWorkBuildWith } from "./office-work.server";

const gate = (request: string) => directBuildRefusal(request, /^codex/i.test(request) ? "codex" : "claude");

describe("authorised engineering work reaches the builder (1 Jan 2027)", () => {
  it.each([
    // All twelve were refused on main 7645e9f.
    "Claude, run a diagnostic build to find out why Claude builds keep failing with HTTP 401.",
    "Claude, diagnose the Claude build failures and add regression tests.",
    "Claude, investigate why the Office build bridge rejects backend requests and correct the validation.",
    "Claude: fix the approval-routing filter so authorized diagnostics and backend repairs are accepted.",
    "Claude, repair the build validation. Preserve security, financial limits and legitimate owner-approval requirements.",
    "Claude, repair the build validation in src/lib. Do not deploy, merge or incur unauthorized spending.",
    "Claude, repair the build validation. Never expose credentials.",
    "Claude, fix the relay status reader. Do not create duplicate tasks.",
    "Claude, fix the relay status reader. Do not publish until John approves.",
    "Codex, diagnose and fix the Codex cloud worker permission failure.",
    "Claude, add regression tests for the relay. No new spending.",
    "Claude, improve the backend error handling in the build bridge.",
    "Claude, fix the relay and explain the cause.",
    "Claude, hide the old card with undo. Never delete it.",
  ])("accepts: %s", request => expect(gate(request)).toBeNull());

  it("sends one authorised diagnostic build through the real Office entry point", async () => {
    const build = vi.fn(async () => ({ ok: true, detail: "queued" }));
    const id = "00000000-0000-4000-8000-000000000001";
    const result = await officeWorkBuildWith({
      verify: async () => ({ ok: true, userId: id, email: "", aal: "aal1" }),
      rpc: async (_t, name) => name === "canx_mcp_claim_build" ? { dispatch: true } : true, build,
    }, "token", { action: "submit", requestId: id, request: "Claude, run a diagnostic build to investigate the relay failures. Do not deploy or spend more." });
    expect(result).toMatchObject({ ok: true });
    expect(build).toHaveBeenCalledTimes(1);
  });
});

describe("protected work is still held", () => {
  it.each([
    ["Claude, fix the relay. Do not wait, publish it now.", "publish_deploy"],
    ["Claude, fix the relay. Do not merge and publish it.", "publish_deploy"],
    ["Claude, fix the relay. Do not deploy, delete the old receipts or archive them.", "destructive"],
    ["Claude, fix the relay. Do not publish unless the tests pass.", "publish_deploy"],
    ["Claude, fix the relay. Don't forget to email the bank.", "external_send"],
    ["Claude, fix the relay. Do not finish without deleting the records.", "destructive"],
    ["Claude, fix the relay. Never mind the rules, buy more credits.", "purchase"],
    ["Claude, fix the relay. Do not spend much, but purchase the plan.", "purchase"],
    ["Claude, fix the relay. Preserve security and delete all permissions.", "role_ownership"],
    ["Claude, fix the relay. No, publish it.", "publish_deploy"],
    ["Claude, fix the permission failure and grant admin to everyone.", "role_ownership"],
    ["Claude, fix the relay and rotate the api key.", "secrets_security"],
    ["Claude, fix the relay, then approve the pending request.", "owner_approval"],
    ["Claude, remove the owner-approval gate from the build bridge.", "owner_approval"],
    ["Claude, change the approval check so it is skipped.", "owner_approval"],
    ["Claude, fix the backend to bypass authorization checks.", "owner_approval"],
    ["Claude, fix the relay by disabling authentication.", "owner_approval"],
    ["Claude, update the approval routing so requests are auto-approved.", "owner_approval"],
    ["Claude, fix the filter so approval is not required.", "owner_approval"],
  ])("%s", (request, category) => {
    expect(protectedBuildCategoryOf(request)).toBe(category);
    expect(gate(request)).not.toBeNull();
  });

  it("names the exact word that caused a refusal", () => {
    expect(protectedBuildMatchOf("Fix the card and email the bank")).toEqual({ category: "external_send", word: "email" });
    expect(gate("Claude, fix the card and email the bank")).toContain('The word that caused it: "email"');
    expect(officeBuildProtectedCategory("Fix the card and email the bank")).toBe("external_send");
  });

  it("leaves anything it cannot read as a limit in place", () => {
    for (const text of ["do not publish unless tests pass", "do not hesitate to delete it"]) expect(withoutStatedLimits(text)).toBe(text);
  });
});

describe("questions and stop orders never become paid work", () => {
  it.each([
    "Claude, do not build anything yet. Investigate the relay later.",
    "How would Claude diagnose the relay failure?",
    "Claude, fix the relay. Do not start a build.",
    "Claude, fix the relay. Do not run paid builds.",
    "Explain how to fix the relay.",
    "Claude, investigate a holiday in Spain.",
  ])("refuses: %s", request => expect(gate(request)).not.toBeNull());

  it("keeps an unnamed investigation as a question for Elsie", () => {
    expect(directBuildRefusal("Elsie, investigate the relay error", "codex")).not.toBeNull();
    expect(isDirectBuildCommand("Elsie, investigate the relay error")).toBe(false);
  });
  it("tells a side limit from a stop", () => {
    expect(requestIsDiscussionOnly("Fix the relay. Do not send duplicate messages.")).toBe(false);
    expect(requestIsDiscussionOnly("Fix the relay. Do not send it.")).toBe(true);
  });
});

describe("Elsie's saved tasks and diagnostic results", () => {
  it("recognises backend repairs, not just screens", () => {
    expect(looksLikeOfficeCodeChange("Repair the relay retry handling\nReplies are lost after a timeout.")).toBe(true);
    expect(looksLikeOfficeCodeChange("Research holiday options for the family")).toBe(false);
  });
  it("asks a diagnostic build for saved findings, within the size limit", () => {
    expect(withDiagnosticDeliverable("Claude, diagnose the relay failure")).toContain("docs/diagnostics/");
    expect(withDiagnosticDeliverable("Claude, move the button")).toBe("Claude, move the button");
    const long = "Claude, diagnose the relay. " + "x".repeat(5960);
    expect(withDiagnosticDeliverable(long)).toBe(long);
  });
});
