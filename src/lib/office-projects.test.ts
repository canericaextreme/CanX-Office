import { describe, expect, it, vi } from "vitest";
import { officeProjectTool, projectStatusText } from "./office-projects";
import { handleOfficeMcp } from "./office-mcp";
import { officeMcpWorkWith } from "./office-mcp-work-service";
import { validWorkArguments } from "./office-mcp-work";

const NOW = Date.parse("2027-01-01T12:00:00Z"), T = "00000000-0000-4000-8000-000000000001";
describe("Elsie's view of her background projects", () => {
  it("says unknown when it is unknown, and warns when the worker has gone quiet", () => {
    expect(projectStatusText(null)).toContain("Do not guess");
    expect(projectStatusText({ projects: [], worker: null }, NOW)).toContain("may not be running");
    expect(projectStatusText({ projects: [], worker: { lastSeen: "2027-01-01T11:55:00Z" } }, NOW)).not.toContain("may not be running");
    expect(projectStatusText({ worker: { lastSeen: "2027-01-01T11:59:30Z" }, projects: [{ task: T, objective: "Welcome notice", state: "held", reason: "Key refused", steps: [{ kind: "plan", state: "done" }, { kind: "write", state: "done" }, { kind: "build", state: "failed" }] }] }, NOW)).toContain("stopped, needs John, 1 of 2 steps done and checked. Why it stopped: Key refused");
  });
  it("starts, refuses and resumes in plain words, and never claims a start it cannot confirm", async () => {
    const rest = (data: unknown, ok = true) => ({ rest: vi.fn(async () => ({ ok, data })) }) as never;
    expect((await officeProjectTool(rest({ started: true, autopilot: false }), "t", "start_office_project", T)).text).toContain("when John says resume work");
    expect(await officeProjectTool(rest({ started: false, reason: "task_not_eligible" }), "t", "start_office_project", T)).toMatchObject({ ok: false, text: expect.stringContaining("must be open, green") });
    expect((await officeProjectTool(rest(null, false), "t", "start_office_project", T)).ok).toBe(false);
    expect((await officeProjectTool(rest(true), "t", "resume_office_project", T)).ok).toBe(true);
    expect((await officeProjectTool(rest(true), "t", "start_office_project", "nope")).ok).toBe(false);
  });
});
describe("the shared connector", () => {
  const hello = (inbox?: (t: string) => Promise<unknown>) => handleOfficeMcp(new Request("https://x.test/functions/v1/office-mcp", { method: "POST", headers: { Authorization: "Bearer a.b.c", "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", clientInfo: { name: "x", version: "1" }, capabilities: {} } }) }),
    { resource: "https://x.test/functions/v1/office-mcp", issuer: "https://x.test/auth/v1", authorize: async () => ({ ok: true }), work: async () => ({ records: [] }), plan: () => ({}), ...(inbox ? { inbox } : {}) } as never).then(r => r.json()).then(r => String(r.result?.instructions));
  it("tells an assistant about waiting work as soon as it connects", async () => {
    expect(await hello(async () => ({ messages: [{ from_agent: "chatgpt_chat", kind: "assignment" }] }))).toContain("Messages waiting for you: 1 (assignment from chatgpt_chat)");
    expect(await hello(async () => ({ messages: [] }))).toContain("Messages waiting for you: none.");
    expect(await hello(async () => { throw Error("x"); })).toContain("not checked");
  });
  it("gives both assistants the same tools and sends exactly what was asked", async () => {
    expect(validWorkArguments("send_office_message", { to: "claude_chat", kind: "assignment", body: "Hi", ref: "abcd" })).toBe(true);
    for (const bad of [{ to: "bank", kind: "assignment", body: "Hi", ref: "abcd" }, { to: "elsie", kind: "order", body: "Hi", ref: "abcd" }, { to: "elsie", kind: "note", body: "", ref: "abcd" }, { to: "elsie", kind: "note", body: "x" }, { to: "elsie", kind: "note", body: "x", ref: "abcd", from: "john" }]) expect(validWorkArguments("send_office_message", bad)).toBe(false);
    const calls: [string, unknown][] = [];
    const deps = { url: "https://x.test", key: "k", fetch: (async (u: string, i: RequestInit) => { calls.push([u.split("/rpc/")[1]!, JSON.parse(String(i.body))]); return Response.json(u.includes("work_active") ? true : { saved: true }); }) as never };
    await officeMcpWorkWith(deps, "t", "send_office_message", { to: "elsie", kind: "note", body: "x", ref: "abcd" });
    expect(calls[1]).toEqual(["canx_message_send", { _to: "elsie", _kind: "note", _body: "x", _reply_to: null, _ref: "abcd", _task: null }]);
  });
});
