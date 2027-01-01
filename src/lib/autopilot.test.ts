import { describe, expect, it } from "vitest";
import { autopilotCommand, autopilotDetail, isAutopilotStatusRequest, parseAutopilot, touchesLegal } from "./autopilot";
import { officeBuildProtectedCategory } from "./codex-task-handoff";
import { autopilotStepWith } from "./task-execution.server";

describe("Office autopilot switch", () => {
  it("hears John's stop and resume words", () => {
    for (const t of ["Stop everything.", "Okay, stop all work", "Elsie, pause the builds", "Stop building", "Turn off the autopilot", "Elsie, please stop everything now.", "Stop all tasks"]) expect(autopilotCommand(t)).toBe("stopped");
    for (const t of ["Resume work", "Okay, resume the builds", "Start building again", "Turn the autopilot back on"]) expect(autopilotCommand(t)).toBe("on");
  });

  it("never flips on questions, negations or ordinary requests", () => {
    for (const t of ["Should I stop everything?", "Don't stop the builds", "Stop the music in the Reception room", "Fix the Finance heading", "Explain how to resume work", "Example: stop everything", "Do not resume work", "Tell Claude to resume work", "Autopilot on is an example", "Stop the work on one task", ""]) expect(autopilotCommand(t)).toBeNull();
  });

  it("reads only a recognised first-line state and fails closed on missing or invalid notes", () => {
    for (const invalid of [undefined, "", "AUTOPILOT: maybe", "example | AUTOPILOT: on", "note\nAUTOPILOT: on"]) expect(parseAutopilot(invalid)).toMatchObject({ mode: "stopped", valid: false });
    expect(parseAutopilot("AUTOPILOT: on")).toMatchObject({ mode: "on", valid: true });
    expect(isAutopilotStatusRequest("Elsie, check autopilot status.")).toBe(true);
    expect(isAutopilotStatusRequest("Explain how to check autopilot status")).toBe(false);
    const detail = autopilotDetail("stopped", "2026-10-21T15:00:00Z", "Elsie for John", "Stop | everything\nnow");
    expect(detail.split("\n")[0]).toBe('AUTOPILOT: stopped | UPDATED: 2026-10-21T15:00:00Z | BY: Elsie for John | NOTE: John said "Stop everything now"');
    expect(parseAutopilot(detail)).toMatchObject({ mode: "stopped", updated: "2026-10-21T15:00:00Z", by: "Elsie for John" });
  });
});

describe("legal gate", () => {
  it("sends legal matters to John but not edits to the Legal room screen", () => {
    expect(touchesLegal("Draft the subcontractor contract terms")).toBe(true);
    expect(touchesLegal("Update the privacy policy page")).toBe(true);
    expect(touchesLegal("Recolour the Legal room heading")).toBe(false);
    expect(officeBuildProtectedCategory("Add a lawsuit tracker card")).toBe("legal");
    expect(officeBuildProtectedCategory("Move the Finance heading up")).toBeNull();
  });
});

describe("autopilotStepWith", () => {
  const owner = { ok: true as const, userId: "owner-1" };
  type Row = { detail: string; updated_at: string };
  type Call = { method: string; path: string; body?: Record<string, unknown> };
  function fixture(existing: Row[] = [], flags: { readFails?: boolean; writeFails?: boolean; mismatch?: boolean; throwRead?: boolean; ownerDenied?: boolean } = {}) {
    let records = [...existing];
    const calls: Call[] = [];
    const workbench = {
      verifyOwner: async () => flags.ownerDenied ? { ok: false, message: "MFA required" } : owner,
      rest: async (_t: string, method: string, path: string, body?: Record<string, unknown>) => {
        calls.push({ method, path, ...(body ? { body } : {}) });
        if (method === "GET") {
          if (flags.throwRead) throw Error("offline");
          return flags.readFails ? { ok: false } : { ok: true, data: records };
        }
        if (flags.writeFails) return { ok: false };
        if (!flags.mismatch) records = [{ detail: String(body?.["detail"]), updated_at: String(body?.["updated_at"]) }];
        return { ok: true, data: records };
      },
    };
    return { workbench: workbench as never, calls };
  }
  const row = (detail: string): Row => ({ detail, updated_at: "2026-10-21T15:00:00Z" });

  it("creates and independently reads back a stopped note when John says stop", async () => {
    const f = fixture();
    expect(await autopilotStepWith(f.workbench, "t", "Stop everything")).toMatchObject({ mode: "stopped", changed: true, confirmed: true });
    expect(f.calls.map(c => c.method)).toEqual(["GET", "POST", "GET"]);
    expect(f.calls[1]).toMatchObject({ path: "office_notes", body: expect.objectContaining({ owner_id: "owner-1", detail: expect.stringMatching(/^AUTOPILOT: stopped \|/) }) });
  });

  it("only reads when nothing is said about the switch", async () => {
    const f = fixture([row("AUTOPILOT: stopped")]);
    expect(await autopilotStepWith(f.workbench, "t", "Check Claude builds")).toMatchObject({ mode: "stopped", changed: false, confirmed: true });
    expect(f.calls.map(c => c.method)).toEqual(["GET"]);
  });

  it("resumes an existing stopped note with a version-checked write and readback", async () => {
    const f = fixture([row("AUTOPILOT: stopped")]);
    expect(await autopilotStepWith(f.workbench, "t", "Resume work")).toMatchObject({ mode: "on", changed: true, confirmed: true });
    expect(f.calls.map(c => c.method)).toEqual(["GET", "PATCH", "GET"]);
    expect(f.calls[1]?.path).toContain("updated_at=eq.");
    expect(f.calls[1]?.path).toContain("owner_id=eq.owner-1");
  });

  it("does not write when the valid switch is already in the requested state", async () => {
    const f = fixture([row("AUTOPILOT: stopped")]);
    expect(await autopilotStepWith(f.workbench, "t", "Stop everything")).toMatchObject({ mode: "stopped", changed: false, confirmed: true });
    expect(f.calls.map(c => c.method)).toEqual(["GET"]);
  });

  it.each([{ existing: [] }, { existing: [row("AUTOPILOT: unknown")] }])("never permits automatic work with an absent or invalid switch: %j", async ({ existing }) => {
    const f = fixture(existing);
    expect(await autopilotStepWith(f.workbench, "t", "")).toMatchObject({ mode: "stopped", changed: false, confirmed: false });
    expect(f.calls.map(c => c.method)).toEqual(["GET"]);
  });

  it.each([{ readFails: true }, { throwRead: true }, { ownerDenied: true }, { writeFails: true }, { mismatch: true }])("fails closed when the switch cannot be verified: %j", async (flags) => {
    const f = fixture([row("AUTOPILOT: on")], flags);
    expect(await autopilotStepWith(f.workbench, "t", "Stop everything")).toMatchObject({ mode: "stopped", changed: false, confirmed: false });
  });
  it("never reports a failed resume as on", async () => {
    const f = fixture([row("AUTOPILOT: stopped")], { mismatch: true });
    expect(await autopilotStepWith(f.workbench, "t", "Resume work")).toMatchObject({ mode: "stopped", confirmed: false });
  });
});
