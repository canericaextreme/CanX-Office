// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error plain JavaScript test helper
import { noPostgres, startOffice, uid } from "../../scripts/office-db/local-postgres.mjs";
import { runShift, type Answer, type Vendor, type WorkerDeps } from "./elsie-worker";

/** The real worker and the real database rules. Only GitHub and the AI companies are simulated. Nobody is signed in. */
const quote = (v: unknown) => `'${JSON.stringify(v).replaceAll("'", "''")}'::jsonb`;
const TASK = "00000000-0000-4000-8000-00000000a001";
const PLAN = { steps: [{ kind: "write", worker: "claude_office", title: "Write the notice", instruction: "Write a two-sentence welcome notice for the Reception room.", after: [] }, { kind: "build", worker: "claude_builder", title: "Show the notice", instruction: "Add a card to the Reception room that shows the notice, with a test.", after: [1] }] };

describe.skipIf(noPostgres)("Elsie works with John offline and no browser open", () => {
  let db: any;
  beforeAll(() => { db = startOffice({ unattended: true }); }, 60_000);
  afterAll(() => db?.stop());
  beforeEach(() => db.admin(`truncate canx_private.office_jobs,canx_private.office_projects,canx_private.office_messages,canx_private.office_job_events,canx_private.build_cost_receipts cascade; delete from public.ai_usage; delete from public.manager_tasks; delete from public.office_notes;
    update public.ai_limits set max_cents_per_day=1000,max_cents_per_month=10000,max_cents_per_month_total=50000,max_calls_per_minute=60; insert into public.office_notes(id,owner_id,detail) values('office-autopilot','${uid}','AUTOPILOT: on | UPDATED: x')`));
  const autopilot = (mode: string) => db.admin(`update public.office_notes set detail='AUTOPILOT: ${mode} | UPDATED: x' where id='office-autopilot'`);
  const addTask = (id = TASK, extra = "") => db.admin(`insert into public.manager_tasks(id,owner_id,title,detail,project,status,risk,worker,evidence) values('${id}','${uid}','Welcome notice','Show a welcome notice in Reception.','CanX Office',${extra || "'open','green','Office Manager',''"})`);
  const start = (who = "chatgpt") => db.as(who, `select public.canx_project_start('${TASK}','Show visitors a friendly welcome notice in the Reception room.')`);
  const task = (id = TASK) => JSON.parse(db.admin(`select to_jsonb(t) from public.manager_tasks t where id='${id}'`));
  const project = () => db.as("owner", `select public.canx_project_read('${TASK}')`).projects[0];
  const later = () => db.admin("update canx_private.office_jobs set not_before=now()-interval '1 minute' where state='queued'");
  const cents = () => Number(db.admin("select coalesce(sum(coalesce(actual_cents,estimated_cents)),0) from public.ai_usage"));

  function world(options: { answers?: Partial<Record<string, (n: number, user: string) => Answer | Promise<Answer>>>; loseDispatch?: boolean; builds?: ("success" | "failure")[]; diff?: string } = {}) {
    const runs: any[] = [], asked: { vendor: Vendor; kind: string; user: string }[] = [], logs: string[] = [], counts: Record<string, number> = {};
    let dispatches = 0;
    const usual: Record<string, (n: number) => string> = { plan: () => JSON.stringify(PLAN), write: () => "Welcome to the CanX Office. Elsie will show you around.", review: () => '{"verdict":"approve","summary":"It does what was asked."}', report: () => "John, your welcome notice is built and checked.", reply: () => "Got it." };
    const deps: WorkerDeps = {
      op: async (name, args = {}) => db.asAsync("service", `select public.canx_worker('${name}',${quote(args)})`).then((v: unknown) => v === "t" ? true : v === "f" ? false : v),
      github: async (path, init) => {
        if (path.endsWith("/dispatches")) {
          const inputs = JSON.parse(init!.body).inputs, id = 9000 + ++dispatches, builder = /canx-(\w+)\.yml/.exec(path)![1];
          runs.unshift({ id, builder, display_title: `CanX build ${dispatches} [${inputs.spend_ref}]`, request: inputs.request, path: `.github/workflows/canx-${builder}.yml`, event: "workflow_dispatch", head_branch: "main", status: "in_progress", conclusion: null, created_at: new Date().toISOString() });
          if (options.loseDispatch) throw new Error("connection lost");
          return { status: 200, body: { workflow_run_id: id } };
        }
        const list = /workflows\/canx-(\w+)\.yml\/runs/.exec(path); if (list) return { status: 200, body: { workflow_runs: runs.filter(r => r.builder === list[1]) } };
        const one = /\/actions\/runs\/(\d+)(\/jobs)?/.exec(path), run = one && runs.find(r => r.id === Number(one[1]));
        if (run && one![2]) return { status: 200, body: { jobs: [{ name: "build", steps: [{ name: run.conclusion === "failure" ? "Verify candidate" : "x", conclusion: run.conclusion, started_at: "2027-01-01T00:00:00Z", completed_at: "2027-01-01T00:04:00Z" }] }, { name: "Spend record: US$0.8000" }] } };
        if (run) return { status: 200, body: run };
        if (path.startsWith("/pulls?")) return { status: 200, body: [{ number: 300, head: { sha: "abc123" } }] };
        if (path.includes("/check-runs")) return { status: 200, body: { check_runs: [{ name: "pr-checks", status: "completed", conclusion: "success" }] } };
        if (path.includes("/files")) return { status: 200, body: [{ filename: "src/a.tsx", status: "modified", patch: options.diff ?? "+<Card/>" }] };
        return { status: 404, body: null };
      },
      ask: async (vendor, system, user) => {
        const kind = system.includes("fewest steps") ? "plan" : system.includes("independently check") ? "review" : system.includes("reporting to John") ? "report" : system.includes("Answer the last message") ? "reply" : "write";
        const n = counts[kind] = (counts[kind] ?? 0) + 1; asked.push({ vendor, kind, user });
        return await options.answers?.[kind]?.(n, user) ?? { ok: true, text: usual[kind]!(n), usd: 0.01 };
      },
      // Time passes only while waiting; a build ends during the first wait.
      lanes: ["elsie", "claude_office", "chatgpt_office", "claude_builder", "codex_builder"], now: () => clock, log: l => logs.push(l),
      sleep: async ms => { clock += ms; for (const r of runs) if (r.status !== "completed") { r.status = "completed"; r.conclusion = options.builds?.shift() ?? "success"; } },
    };
    let clock = 0;
    return { deps, runs, asked, logs, dispatches: () => dispatches, shift: async (minutes = 4) => { clock = 0; return runShift(deps, minutes); } };
  }

  it("takes an objective from plan to checked result, using both companies, and tells John", async () => {
    addTask(); expect(start()).toMatchObject({ started: true, autopilot: true });
    const w = world(); await w.shift();
    expect(w.asked.map(a => `${a.kind}:${a.vendor}`)).toEqual(["plan:openai", "write:anthropic", "review:openai", "review:openai", "report:openai"]);
    expect(w.dispatches()).toBe(1);
    expect(w.runs[0].request).toContain("Elsie will show you around"); // the build received the finished writing
    expect(project()).toMatchObject({ state: "done", startedBy: "chatgpt_chat" });
    // A built change is not called done: it still has to be released.
    expect(task()).toMatchObject({ status: "waiting", waiting_reason: "Built, tested and independently checked. Ready to release." });
    expect(task().result).toContain("/pull/300");
    const john = db.as("owner", "select public.canx_message_inbox()");
    expect(john.messages).toHaveLength(1); expect(john.messages[0]).toMatchObject({ from_agent: "elsie", kind: "completion" });
    // Five answers at US$0.01 (C$0.02 each) and one build at its real US$0.80 (C$1.20).
    expect(cents()).toBe(130);
    expect(w.logs.join(" ")).not.toMatch(/welcome|notice|Reception/i);
  });

  it("does nothing while John's stop is on, and a stop saved mid-shift wins before the next send", async () => {
    addTask(); autopilot("stopped"); start();
    const w = world(); expect(await w.shift()).toEqual({ jobs: 0, ended: "autopilot is stopped" }); expect(w.asked).toHaveLength(0); expect(cents()).toBe(0);
    autopilot("on");
    const s = world({ answers: { plan: () => { autopilot("stopped"); return { ok: true, text: JSON.stringify(PLAN), usd: 0.01 }; } } });
    await s.shift(); expect(s.asked).toHaveLength(1); expect(s.dispatches()).toBe(0);
    db.admin("delete from public.office_notes"); await s.shift(); expect(s.asked).toHaveLength(1); // a missing switch is a stop
  });

  it("finds a build whose answer was lost instead of sending it twice", async () => {
    addTask(); start();
    const w = world({ loseDispatch: true }); await w.shift();
    expect(w.dispatches()).toBe(1); expect(project().state).toBe("done"); expect(cents()).toBe(130);
  });

  it("gives the money back and tries again once GitHub proves a build never arrived", async () => {
    addTask(); start();
    const w = world(); const github = w.deps.github; let drop = true;
    w.deps.github = async (p, i) => { if (p.endsWith("/dispatches") && drop) { drop = false; throw new Error("lost before GitHub"); } return github(p, i); };
    await w.shift(1); expect(w.dispatches()).toBe(0); expect(cents()).toBe(306);
    db.admin("update public.ai_usage set attempted_at=now()-interval '20 minutes' where kind='build'"); await w.shift(1); expect(cents()).toBe(6);
    later(); await w.shift(); expect(w.dispatches()).toBe(1); expect(project().state).toBe("done");
  });

  it("repairs its own failed build, and hands the checker's request back to the builder", async () => {
    addTask(); start();
    const w = world({ builds: ["failure", "success", "success"], answers: { review: (n) => ({ ok: true, usd: 0.01, text: n === 2 ? '{"verdict":"changes","summary":"Add the missing test."}' : '{"verdict":"approve","summary":"Good."}' }) } });
    for (let i = 0; i < 4; i++) { await w.shift(); later(); }
    expect(w.dispatches()).toBe(3); expect(w.runs[0].request).toContain("Add the missing test."); expect(project().state).toBe("done");
  });

  it("stops after three tries, tells John once in plain words, and continues after the fix without redoing finished work", async () => {
    addTask(); start();
    const refused = { ok: false, text: "", usd: 0, retry: false, reason: "Anthropic refused the key saved in GitHub (HTTP 401). John: replace the ANTHROPIC_API_KEY secret in GitHub Actions." };
    const w = world({ answers: { write: () => refused } }); await w.shift(); await w.shift();
    expect(project()).toMatchObject({ state: "held" }); expect(task()).toMatchObject({ status: "waiting", waiting_reason: refused.reason }); expect(w.asked.filter(a => a.kind === "write")).toHaveLength(1);
    expect(db.as("owner", "select public.canx_message_inbox()").messages.filter((m: any) => m.kind === "needs_john")).toHaveLength(1);
    expect(db.as("owner", `select public.canx_project_resume('${TASK}')`)).toBe("t");
    const fixed = world(); await fixed.shift(); expect(fixed.asked.some(a => a.kind === "plan")).toBe(false); expect(project().state).toBe("done");
  });

  it("keeps a second project moving while the first is stuck", async () => {
    addTask(); start(); const other = TASK.replace("a001", "a002"); addTask(other);
    db.as("grant", `select public.canx_project_start('${other}','Write a short thank-you note for visitors.')`);
    const w = world({ answers: { plan: (_n, user) => user.includes("thank-you") ? { ok: true, usd: 0.01, text: JSON.stringify({ steps: [PLAN.steps[0]] }) } : { ok: true, usd: 0.01, text: "no plan" } } });
    for (let i = 0; i < 4; i++) { await w.shift(); later(); }
    expect(task(other).status).toBe("done"); expect(task().status).toBe("waiting");
  });

  it("waits for money without an approval and carries on by itself when there is some", async () => {
    addTask(); start(); db.admin("update public.ai_limits set max_cents_per_day=120");
    const w = world(); await w.shift();
    // C$3 can never fit in C$1.20, so that one is John's decision.
    expect(project()).toMatchObject({ state: "held" }); expect(w.dispatches()).toBe(0);
    db.admin(`update public.ai_limits set max_cents_per_day=400; insert into public.ai_usage(owner_id,estimated_cents,outcome) values('${uid}',200,'ok')`);
    db.as("owner", `select public.canx_project_resume('${TASK}')`);
    await w.shift(); expect(w.dispatches()).toBe(0); expect(project().state).toBe("working"); expect(task().result).toContain("Waiting for money");
    db.admin("update public.ai_usage set at=at-interval '1 day'"); later();
    await w.shift(); expect(w.dispatches()).toBe(1); expect(project().state).toBe("done");
  });

  it("never lets a plan reach protected work", async () => {
    addTask(); start();
    const bad = { steps: [{ kind: "build", title: "Change it", instruction: "Update the page and delete the old receipts from the database." }] };
    const w = world({ answers: { plan: () => ({ ok: true, usd: 0.01, text: JSON.stringify(bad) }) } });
    for (let i = 0; i < 4; i++) { await w.shift(); later(); }
    expect(w.dispatches()).toBe(0); expect(w.asked).toHaveLength(3); expect(task().waiting_reason).toContain("needs John");
  });

  it("two shifts at once never do the same step twice, and share one spending limit", async () => {
    for (let i = 1; i <= 6; i++) { const id = TASK.replace("a001", `b00${i}`); addTask(id); db.as("grant", `select public.canx_project_start('${id}','Write note number ${i} for the office.')`); }
    db.admin("update public.ai_limits set max_cents_per_day=200");
    const answers = { plan: () => ({ ok: true, text: JSON.stringify({ steps: [PLAN.steps[0]] }) }) }, a = world({ answers }), b = world({ answers }), c = world({ answers });
    await Promise.all([a.shift(), b.shift(), c.shift()]);
    const seen = [...a.asked, ...b.asked, ...c.asked].filter(x => x.kind === "plan").map(x => x.user); expect(new Set(seen).size).toBe(seen.length); expect(seen.length).toBe(6);
    expect(cents()).toBeLessThanOrEqual(200); expect(cents()).toBeGreaterThan(150);
  }, 30_000);

  it("picks up after a crash: nothing lost, nothing sent twice", async () => {
    addTask(); start();
    const dead = world(); const job: any = await dead.deps.op("claim", { lanes: dead.deps.lanes }); expect(job.state).toBe("job"); // the runner dies here
    db.admin("update canx_private.office_jobs set lease_until=now()-interval '1 minute'");
    const w = world(); await w.shift(); expect(project().state).toBe("done"); expect(cents()).toBe(130);
    expect(await dead.deps.op("begin", { job: job.id, lease: job.lease })).toBe(false); // the old runner comes back too late
  });

  it("runs builds John queued on the Work Board, checks them, and leaves release to him", async () => {
    addTask(TASK, `'open','green','Codex','[elsie-queue codex 2027-01-01T00:00:00.000Z]'`);
    const w = world(); await w.shift();
    expect(w.asked.map(a => `${a.kind}:${a.vendor}`)).toEqual(["review:anthropic"]); // ChatGPT's side built it, Claude's side checks it
    expect(task()).toMatchObject({ status: "waiting", waiting_reason: "Built, tested and independently checked. Ready to release." });
    expect(JSON.parse(task().evidence.split("\n")[0])).toMatchObject({ kind: "office-task-v2", builder: "codex", runId: 9001, state: "success" });
  });

  it("never sends a task the open Office has just taken", async () => {
    addTask(TASK, `'open','green','Claude','[elsie-queue claude 2027-01-01T00:00:00.000Z]'`);
    const w = world(); const op = w.deps.op;
    w.deps.op = async (name, args) => { if (name === "begin") db.admin(`update public.manager_tasks set status='in_progress',evidence=evidence||' [elsie-claim claude x]'`); return op(name, args); };
    await w.shift(); expect(w.dispatches()).toBe(0);
    db.admin("update canx_private.office_jobs set lease_until=now()-interval '1 minute'"); await w.shift(); expect(w.dispatches()).toBe(0); expect(cents()).toBe(0);
  });

  describe("messages between the assistants", () => {
    const send = (who: string, to: string, kind: string, body: string, ref: string, reply = "null") => db.as(who, `select public.canx_message_send('${to}','${kind}','${body}',${reply === "null" ? "null" : `'${reply}'`},'${ref}')`);
    const inbox = (who: string) => db.as(who, "select public.canx_message_inbox()");
    it("carries an assignment both ways with pickup and completion receipts, and never wakes an app", async () => {
      const a = send("chatgpt", "claude_chat", "assignment", "Please repair the relay.", "job-0001"); expect(a.saved).toBe(true);
      expect(db.as("owner", `select public.canx_message_inbox('${a.thread}')`).messages[0].acknowledged_at).toBeNull();
      expect(inbox("grant")).toMatchObject({ me: "claude_chat", messages: [{ id: a.id, from_agent: "chatgpt_chat", body: "Please repair the relay." }] });
      expect(db.as("chatgpt", `select public.canx_message_inbox('${a.thread}')`).messages[0].acknowledged_at).not.toBeNull();
      send("grant", "chatgpt_chat", "completion", "x".repeat(15000), "job-0001-done", a.id);
      expect(inbox("grant").messages).toHaveLength(0); expect(inbox("chatgpt").messages[0].body).toHaveLength(15000); // far past the old 2,000 limit
      const w = world(); await w.shift(); expect(w.asked).toHaveLength(0);
    });
    it("repeats are safe, and a reference cannot be reused for something else", () => {
      const a = send("chatgpt", "claude_chat", "note", "One", "same-ref"), b = send("chatgpt", "claude_chat", "note", "One", "same-ref");
      expect(b).toMatchObject({ saved: true, repeated: true, id: a.id }); expect(send("chatgpt", "claude_chat", "note", "Two", "same-ref").saved).toBe(false); expect(inbox("grant").messages).toHaveLength(1);
    });
    it("Elsie and the Office helpers answer in the background; an answer never creates more work", async () => {
      send("grant", "elsie", "assignment", "What is next?", "ask-elsie"); send("chatgpt", "claude_office", "assignment", "Check this idea.", "ask-claude");
      const w = world(); await w.shift(); await w.shift();
      expect(w.asked.map(a => a.vendor).sort()).toEqual(["anthropic", "openai"]); expect(inbox("grant").messages[0]).toMatchObject({ from_agent: "elsie", kind: "reply" }); expect(inbox("chatgpt").messages[0]).toMatchObject({ from_agent: "claude_office" });
    });
    it("stops two assistants talking in circles, and John can restart them", () => {
      let last = send("chatgpt", "claude_chat", "assignment", "Start", "loop-0"), sent = 1;
      for (let i = 1; i < 30; i++) { const r = send(i % 2 ? "grant" : "chatgpt", i % 2 ? "chatgpt_chat" : "claude_chat", "reply", `Turn ${i}`, `loop-${i}`, last.id); if (!r.saved) { expect(r.reason).toBe("thread_limit_ask_john"); break; } last = r; sent++; }
      expect(sent).toBe(12); expect(send("owner", "claude_chat", "reply", "Carry on.", "john-1", last.id).saved).toBe(true);
    });
    it("nobody can speak as someone else, read a stranger's messages, or run the worker", () => {
      send("chatgpt", "claude_chat", "note", "Private", "priv-1");
      for (const who of ["stranger", "aal1", "revoked", "anon"]) { expect(() => inbox(who)).toThrow(); expect(() => start(who)).toThrow(); }
      for (const who of ["owner", "grant", "chatgpt", "anon"]) expect(() => db.as(who, "select public.canx_worker('claim','{\"lanes\":[\"elsie\"]}')")).toThrow(/permission denied/);
      for (const call of ["canx_private.message_save('" + uid + "','john','elsie','note','x',null,null,null)", "canx_private.worker_on('" + uid + "')", "canx_private.project_start('" + uid + "','john','" + TASK + "','x')"]) expect(() => db.as("grant", `select ${call}`)).toThrow(/permission denied/);
      expect(() => db.as("grant", "select * from canx_private.office_messages")).toThrow(/permission denied/);
    });
  });
});
