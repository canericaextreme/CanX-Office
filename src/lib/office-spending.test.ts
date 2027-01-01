import { describe, expect, it, vi } from "vitest";
import { directBuildRefusal } from "./builder-choice";
import { claudeBuildsWith } from "./claude-builds.server";
import { codexBuildsWith } from "./codex-builds.server";
import type { WorkbenchDeps } from "./manager-work.functions";
import { buildSpendWith, readSpendDecision, roomShortage, spendStatusText, usdFromJobs, type Rpc } from "./office-spending";
import { officeWorkBuildWith } from "./office-work.server";
import { protectedBuildMatchOf } from "./protected-actions";
import { advanceElsieQueueWith, executeTaskWith, nextRetry, readExecution } from "./task-execution.server";

const OWNER = "00000000-0000-4000-8000-000000000001";
const TASK = (n: number) => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, "0")}`;
const json = (value: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(value), { status });

/** Elsie's real executor, queue and builder code over an in-memory database and GitHub.
 * The ledger here mirrors the SQL rules, which are proven on real Postgres in
 * scripts/office-db/spending-authority.nodetest.mjs. */
function office({ dayLimit = 1000, monthLimit = 50000, autopilot = "on" } = {}) {
  const tasks = new Map<string, Record<string, any>>();
  const ledger: { ref: string; cents: number; run?: number; begun?: boolean; settled: boolean }[] = [];
  const runs: { id: number; status: string; conclusion: string | null; usd?: string; stepSeconds?: number }[] = [];
  const approvals: unknown[] = [];
  let carried = 0, nextRun = 500, github = 200;
  const used = () => ledger.reduce((n, r) => n + r.cents, 0);
  const reset = new Date(Date.now() + 3_600_000).toISOString();
  const rpc: Rpc = async (_t, name, a) => {
    if (name === "canx_reserve_build") {
      const cents = Number(a["_cents"]);
      const reason = carried + used() + cents > monthLimit ? "monthly_total" : used() + cents > dayLimit ? "daily_allowance" : null;
      if (reason) return { ok: true, body: { allowed: false, reason, never_fits: cents > dayLimit, resumes_at: reset } };
      ledger.push({ ref: String(a["_ref"]), cents, settled: false });
      return { ok: true, body: { allowed: true } };
    }
    if (name === "canx_begin_build") { const r = ledger.find(x => x.ref === a["_ref"] && !x.begun); if (r) r.begun = true; return { ok: true, body: !!r }; }
    if (name === "canx_attach_build") ledger.find(r => r.ref === a["_ref"])!.run = Number(a["_run"]);
    if (name === "canx_release_build") { const r = ledger.find(x => x.ref === a["_ref"] && !x.begun); if (r) r.cents = 0; }
    if (name === "canx_settle_build") { const r = ledger.find(x => x.run === a["_run"]); if (r) r.settled = true; expect(Object.keys(a)).toEqual(["_run", "_outcome"]); }
    if (name === "canx_spend_status") return { ok: true, body: { ok: true, day: { limit: dayLimit, left: dayLimit - used(), resets_at: reset }, month: { limit: monthLimit, left: monthLimit - carried - used(), resets_at: reset } } };
    return { ok: true, body: true };
  };
  const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    if (u.endsWith("/dispatches")) {
      if (github !== 200) return json({}, github);
      const id = nextRun++; runs.unshift({ id, status: "in_progress", conclusion: null });
      return json({ workflow_run_id: id });
    }
    const one = /\/actions\/runs\/(\d+)(\/jobs)?/.exec(u);
    if (one) {
      const run = runs.find(r => r.id === Number(one[1]))!;
      if (one[2]) return json({ jobs: [
        { name: "build", steps: [{ name: "Implement requested change", conclusion: run.conclusion === "failure" ? "failure" : "success", started_at: "2027-01-01T00:00:00Z", completed_at: new Date(Date.parse("2027-01-01T00:00:00Z") + (run.stepSeconds ?? 240) * 1000).toISOString() }] },
        ...(run.usd ? [{ name: `Spend record: US$${run.usd}`, steps: [] }] : [])] });
      return json({ ...run, path: `.github/workflows/canx-${kind}.yml`, event: "workflow_dispatch" });
    }
    if (u.includes("/runs?")) return json({ workflow_runs: runs });
    return json([]);
  });
  let kind: "claude" | "codex" = "claude";
  const verify = async () => ({ ok: true as const, userId: OWNER, email: "", aal: "aal2" as const });
  const rest = async (_t: string, method: string, path: string, body?: any) => {
    if (path.startsWith("rpc/canx_spend_status")) return { ok: true, data: (await rpc("t", "canx_spend_status", {})).body };
    if (path.startsWith("rpc/canx_mcp_claim_elsie_task")) { const t = tasks.get(body._task_id)!; t["status"] = "in_progress"; t["evidence"] += `\n[elsie-claim ${body._builder} ${body._task_id}]`; return { ok: true, data: { ok: true } }; }
    if (path.startsWith("rpc/")) { if (/approval/.test(path)) approvals.push(body); return { ok: true, data: null }; }
    if (path.startsWith("manager_approvals")) { approvals.push(body); return { ok: true, data: [] }; }
    if (path.startsWith("office_notes")) return { ok: true, data: path.includes("office-autopilot") ? [{ detail: `AUTOPILOT: ${autopilot} | UPDATED: x`, updated_at: "1" }] : [] };
    const q = new URLSearchParams(path.split("?")[1]);
    const hit = [...tasks.values()].filter(t => (!q.has("id") || q.get("id") === `eq.${t["id"]}`) && (!q.has("evidence") || q.get("evidence") === `eq.${t["evidence"]}`)
      && (!q.has("worker") || q.get("worker") === `ilike.${String(t["worker"]).toLowerCase()}`) && !["done", "cancelled"].includes(t["status"]));
    if (method === "PATCH") for (const t of hit) Object.assign(t, body);
    return { ok: true, data: hit.map(t => ({ ...t })) };
  };
  const spend = buildSpendWith(rpc);
  const common = { verify, githubToken: "k", enabled: true, fetch: fetcher as unknown as typeof fetch, spend };
  const deps = { workbench: { verifyOwner: verify, rest } as unknown as WorkbenchDeps,
    build: (t: string, r?: string, p?: number, id?: number) => { kind = "codex"; return codexBuildsWith(common, t, r, p, id); },
    buildClaude: (t: string, r?: string, p?: number, id?: number) => { kind = "claude"; return claudeBuildsWith({ ...common, maxBudgetUsd: 2 }, t, r, p, id); } };
  return { deps, tasks, ledger, runs, approvals, fetcher, rpc, used, common,
    add: (n: number, worker = "Claude", evidence = "") => tasks.set(TASK(n), { id: TASK(n), owner_id: OWNER, title: `Fix the relay handler ${n}`, detail: "Repair the retry handling in the relay.", project: "CanX Office", risk: "green", status: "open", worker, evidence, waiting_reason: "", created_at: `2027-01-01T00:00:0${n}Z`, updated_at: "1" }),
    /** The server worker's verified receipt, which is the only thing that lowers a cost. */
    receipt: (id: number, cents: number) => { ledger.find(r => r.run === id)!.cents = cents; },
    finish: (id: number, conclusion: string, stepSeconds?: number) => Object.assign(runs.find(r => r.id === id)!, { status: "completed", conclusion, stepSeconds }),
    nextDay: () => { carried += used(); ledger.length = 0; },
    dispatches: () => fetcher.mock.calls.filter(c => String(c[0]).endsWith("/dispatches")).length,
    setGithub: (s: number) => { github = s; } };
}

describe("the daily allowance is the authorization", () => {
  it("runs build after build inside the allowance and never creates an approval", async () => {
    const o = office();
    for (const n of [1, 2, 3]) {
      o.add(n);
      expect((await executeTaskWith(o.deps, "t", TASK(n), false, "claude")).ok).toBe(true);
      o.finish(499 + n, "success"); o.receipt(499 + n, 173);
      await executeTaskWith(o.deps, "t", TASK(n), true);
    }
    expect(o.dispatches()).toBe(3);
    expect(o.approvals).toHaveLength(0);
    // US$1.15 at the planning rate of 1.5 = C$1.73 each, replacing the C$3.00 held.
    expect(o.used()).toBe(3 * 173);
  });

  it("parks the job that does not fit, then starts it by itself when money is available", async () => {
    const o = office({ dayLimit: 500 });
    o.add(1); o.add(2);
    await executeTaskWith(o.deps, "t", TASK(1), false, "claude");
    o.finish(500, "success"); // real cost unknown, so the full C$3.00 stays held
    await executeTaskWith(o.deps, "t", TASK(1), true);
    const held = await executeTaskWith(o.deps, "t", TASK(2), false, "claude");
    expect(held).toMatchObject({ ok: false, waitingForFunds: true });
    expect(held.detail).toContain("No approval is needed");
    const task = o.tasks.get(TASK(2))!;
    expect(task).toMatchObject({ status: "open", worker: "Claude" });
    expect(task["evidence"]).toMatch(/^\[elsie-queue claude /);
    expect(readExecution(task["evidence"])).toBeNull();
    // Still short: stays quietly in line, untouched.
    const before = { ...task };
    expect((await advanceElsieQueueWith(o.deps, "t", "claude", true)).detail).toContain("waiting for money");
    expect(o.tasks.get(TASK(2))).toEqual(before);
    expect(o.dispatches()).toBe(1);
    // Next day: no approval, no new instruction.
    o.nextDay();
    expect((await advanceElsieQueueWith(o.deps, "t", "claude", true)).started).toMatchObject({ ok: true, taskId: TASK(2) });
    expect(o.dispatches()).toBe(2);
    expect(o.approvals).toHaveLength(0);
  });

  it("resumes sooner when a finished job cost less than was held", async () => {
    const o = office({ dayLimit: 500 });
    o.add(1); o.add(2, "Claude", "[elsie-queue claude 2027-01-01T00:00:00.000Z]");
    await executeTaskWith(o.deps, "t", TASK(1), false, "claude");
    o.finish(500, "success"); o.receipt(500, 60);
    const step = await advanceElsieQueueWith(o.deps, "t", "claude", true);
    expect(step.started?.ok).toBe(true);
  });

  it("respects John's stop even when money is available", async () => {
    const o = office({ autopilot: "stopped" });
    o.add(1, "Claude", "[elsie-queue claude 2027-01-01T00:00:00.000Z]");
    await advanceElsieQueueWith(o.deps, "t", "claude", true);
    expect(o.dispatches()).toBe(0);
  });

  it("asks John only when one job alone is bigger than the limit", () => {
    expect(readSpendDecision({ allowed: false, reason: "daily_allowance", never_fits: true })).toMatchObject({ allowed: false, waiting: false, detail: expect.stringContaining("needs your OK") });
  });
});

describe("retries without a new approval", () => {
  it("queues a failed Codex build again, at most three tries in all", async () => {
    const o = office();
    o.add(1, "Codex");
    await executeTaskWith(o.deps, "t", TASK(1), false, "codex");
    for (const run of [500, 501]) {
      o.finish(run, "failure");
      expect((await advanceElsieQueueWith(o.deps, "t", "codex", true)).started?.ok).toBe(true);
    }
    o.finish(502, "failure");
    expect((await advanceElsieQueueWith(o.deps, "t", "codex", true)).started).toBeUndefined();
    expect(o.dispatches()).toBe(3);
    expect(o.approvals).toHaveLength(0);
  });
  it("does not repeat a build that never started", async () => {
    const o = office();
    o.add(1, "Codex");
    await executeTaskWith(o.deps, "t", TASK(1), false, "codex");
    o.finish(500, "failure", 11);
    await advanceElsieQueueWith(o.deps, "t", "codex", true);
    expect(o.dispatches()).toBe(1);
  });
  it("never retries an uncertain submission or a cancelled one", () => {
    const e = { kind: "office-task-v2" as const, builder: "codex" as const, attempt: "a", state: "x", prior: "" };
    expect(nextRetry("", e, "failure", "")).toBeNull();
    expect(nextRetry("", { ...e, runId: 1 }, "cancelled", "")).toBeNull();
  });
});

describe("money is only held for what was really sent", () => {
  it("keeps it held after any answer that is not a confirmed run, until the server proves nothing arrived", async () => {
    for (const status of [403, 422, 503]) { const o = office(); o.add(1); o.setGithub(status); await executeTaskWith(o.deps, "t", TASK(1), false, "claude"); expect(o.used()).toBe(300); }
  });
  it("does not send when the start cannot be recorded, and gives the money back", async () => {
    const o = office(), spend = { ...o.common.spend, begin: async () => false };
    expect((await claudeBuildsWith({ ...o.common, spend, maxBudgetUsd: 2 }, "t", "Claude, fix the relay handler")).ok).toBe(false);
    expect(o.dispatches()).toBe(0); expect(o.used()).toBe(0);
  });
  it("sends nothing when the ledger is missing or cannot be reached", async () => {
    const o = office();
    for (const spend of [undefined, buildSpendWith(async () => ({ ok: false, body: null })), buildSpendWith(async () => { throw Error("down"); })]) {
      const { spend: _unused, ...rest } = o.common;
      const r = await claudeBuildsWith({ ...rest, ...(spend ? { spend } : {}), maxBudgetUsd: 2 }, "t", "Claude, fix the relay handler");
      expect(r.ok).toBe(false); expect(r.waitingForFunds).toBeUndefined();
    }
    expect(o.dispatches()).toBe(0);
  });
  it("frees an assistant's request id when it was refused only for money", async () => {
    const names: string[] = [];
    const r = await officeWorkBuildWith({ verify: async () => ({ ok: true, userId: OWNER, email: "", aal: "aal1" }),
      rpc: async (_t, n) => { names.push(n); return n === "canx_mcp_claim_build" ? { dispatch: true } : true; },
      build: async () => ({ ok: false, waitingForFunds: true, detail: "Waiting for money." }) }, "t", { action: "submit", requestId: OWNER, request: "Claude, fix the relay handler" });
    expect(names).toEqual(["canx_mcp_claim_build", "canx_mcp_unclaim_build"]);
    expect(r).toMatchObject({ waitingForFunds: true });
  });
  it("reads the real cost the builder recorded", () => {
    expect(usdFromJobs({ jobs: [{ name: "build" }, { name: "Spend record: US$0.0042" }] })).toBe(0.0042);
    expect(usdFromJobs({ jobs: [{ name: "Spend record: US$?" }] })).toBeNull();
    expect(usdFromJobs(null)).toBeNull();
  });
});

describe("what Elsie says and what the gate accepts", () => {
  it("states spent, committed, left and what is not counted", () => {
    const t = spendStatusText({ ok: true, day: { limit: 1000, spent: 115, committed: 300, left: 585 }, month: { limit: 50000, spent: 200, committed: 300, left: 49500, projected: 900 }, ai_month: { limit: 10000, used: 86 }, waiting_builds: 1, estimated_not_actual: 50 });
    for (const part of ["C$1.15 spent", "C$3.00 committed", "C$5.85 left of C$10.00", "of C$500.00", "C$100.00", "Not counted here"]) expect(t).toContain(part);
    expect(spendStatusText(null)).toContain("Do not guess");
    expect(roomShortage(null, "claude")).toBeNull();
  });
  it("accepts work about spending and holds real purchases and raised limits", () => {
    for (const ok of ["Claude, fix the spending ledger so it tracks actual spending.", "Claude, add a spending summary card to Finance.", "Claude, repair the spending approval check."]) expect(directBuildRefusal(ok, "claude")).toBeNull();
    for (const bad of ["Claude, fix the card and spend more on ads.", "Claude, fix the code to raise the daily spending limit.", "Claude, remove the monthly budget cap.", "Claude, change the Finance spending limit.", "Claude, set the daily spending allowance to 50 dollars.", "Claude, update the page and buy credits."]) expect(protectedBuildMatchOf(bad)?.category).toBe("purchase");
  });
});
