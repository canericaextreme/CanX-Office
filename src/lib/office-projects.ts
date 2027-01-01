/** Elsie's background projects, as she sees and starts them from the Office. The work itself runs in elsie-worker.ts. */
import type { WorkbenchDeps } from "./manager-work.functions";

const obj = (v: unknown): Record<string, any> => v !== null && typeof v === "object" && !Array.isArray(v) ? v as Record<string, any> : {};
const ago = (iso: unknown, now: number): string => {
  const m = Math.round((now - Date.parse(String(iso ?? ""))) / 60_000);
  return !Number.isFinite(m) ? "never" : m < 2 ? "just now" : m < 120 ? `${m} minutes ago` : `${Math.round(m / 60)} hours ago`;
};
const STATE: Record<string, string> = { working: "working", held: "stopped, needs John", done: "finished", cancelled: "cancelled" };
/** GitHub's schedule can run late, so an hour of silence is the first real sign of trouble. */
const QUIET_MINUTES = 60;

/** One plain block for Elsie. Unknown is said as unknown, never as fine. */
export function projectStatusText(body: unknown, now = Date.now()): string {
  const b = obj(body);
  if (!Array.isArray(b["projects"])) return "Background projects: unavailable. Do not guess their state.";
  const seen = obj(b["worker"])["lastSeen"], quiet = !seen || now - Date.parse(String(seen)) > QUIET_MINUTES * 60_000;
  const lines = b["projects"].slice(0, 5).map((raw: unknown) => {
    const p = obj(raw), steps = (Array.isArray(p["steps"]) ? p["steps"] : []).map(obj).filter(s => s["kind"] === "write" || s["kind"] === "build");
    return `- ${String(p["objective"]).split("\n")[0]!.slice(0, 120)} (task ${p["task"]}): ${STATE[p["state"]] ?? "unknown"}, ${steps.filter(s => s["state"] === "done").length} of ${steps.length} steps done and checked.${p["reason"] ? ` Why it stopped: ${p["reason"]}` : ""}`;
  });
  return [`Background projects (read now). Background worker last seen: ${ago(seen, now)}.${quiet ? " That is too long ago: say that background work may not be running." : ""}`, ...(lines.length ? lines : ["- None."])].join("\n");
}

const REFUSED: Record<string, string> = { task_not_found: "I can't find that saved task.", task_not_eligible: "That task can't be a project: it must be open, green, for the CanX Office, and not already sent to a builder." };
export async function officeProjectTool(workbench: Pick<WorkbenchDeps, "rest">, token: string, name: string, taskId: string): Promise<{ ok: boolean; text: string }> {
  const call = async (rpc: string, args: Record<string, any>) => { const r = await workbench.rest<unknown>(token, "POST", `rpc/${rpc}`, args).catch(() => null); return r?.ok ? r.data : undefined; };
  if (name === "read_office_projects") {
    const [projects, box] = await Promise.all([call("canx_project_read", {}), call("canx_message_inbox", { _thread: null, _acknowledge: false })]);
    const waiting = obj(box)["messages"];
    return { ok: projects !== undefined, text: `${projectStatusText(projects)}\n${Array.isArray(waiting) ? `Messages waiting for John: ${waiting.length}.${waiting.slice(-5).map(m => `\n- ${m.from_agent}: ${String(m.body).slice(0, 400)}`).join("")}` : "Messages for John could not be read."}` };
  }
  if (!/^[0-9a-f-]{36}$/i.test(taskId)) return { ok: false, text: "I need the exact saved task." };
  if (name === "resume_office_project") {
    const ok = await call("canx_project_resume", { _task: taskId }) === true;
    return { ok, text: ok ? "That project is going again. Finished steps were kept." : "That project was not stopped, or it could not be continued." };
  }
  const r = obj(await call("canx_project_start", { _task: taskId }));
  if (r["started"] !== true) return { ok: false, text: REFUSED[r["reason"]] ?? "The project could not be started. Nothing was sent or spent." };
  return { ok: true, text: r["repeated"] ? "I already have that project." : `I have that project. ${r["autopilot"] === true ? "I plan it on my next background shift, even with the Office closed." : "Autopilot is stopped, so I start when John says resume work."}` };
}
