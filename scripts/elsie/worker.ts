// Elsie's background shift on GitHub's scheduled runner. Run by .github/workflows/elsie-scheduled-poll.yml from main only.
// No stored Office secret: GitHub's identity token proves this exact workflow to the office-view function.
import { runShift, type Answer, type Vendor } from "../../src/lib/elsie-worker";
import { callOpenAi, callAnthropic } from "./providers";

const env = (k: string) => process.env[k]?.trim() ?? "";
const OFFICE = "https://gmsjjiprtulxojhkmbqb.supabase.co/functions/v1/office-view/worker";
const REPO = "https://api.github.com/repos/canericaextreme/CanX-Office";
let proof = { token: "", at: 0 };
async function identity(): Promise<string> {
  if (Date.now() - proof.at < 4 * 60_000) return proof.token;
  const r = await fetch(`${env("ACTIONS_ID_TOKEN_REQUEST_URL")}&audience=canx-elsie-worker`, { headers: { Authorization: `Bearer ${env("ACTIONS_ID_TOKEN_REQUEST_TOKEN")}` }, signal: AbortSignal.timeout(15_000) });
  const token = r.ok ? ((await r.json()) as { value?: string }).value : undefined;
  if (!token) throw Error("GitHub did not issue an identity token");
  console.log(`::add-mask::${token}`);
  proof = { token, at: Date.now() };
  return token;
}
async function op(name: string, args: Record<string, unknown> = {}): Promise<unknown> {
  const r = await fetch(OFFICE, { method: "POST", redirect: "error", signal: AbortSignal.timeout(30_000), headers: { Authorization: `Bearer ${await identity()}`, "Content-Type": "application/json" }, body: JSON.stringify({ op: name, args }) });
  if (!r.ok) throw Error(`Office worker step "${name}" was refused (HTTP ${r.status})`);
  return ((await r.json()) as { result?: unknown }).result;
}
async function github(path: string, init?: { method: string; body: string }) {
  const r = await fetch(REPO + path, { ...init, redirect: "error", signal: AbortSignal.timeout(20_000), headers: { Authorization: `Bearer ${env("GITHUB_TOKEN")}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2026-03-10", "Content-Type": "application/json" } });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) as unknown : null };
}
const ask = (vendor: Vendor, system: string, user: string): Promise<Answer> => vendor === "anthropic"
  ? callAnthropic(fetch, env("ANTHROPIC_API_KEY"), env("CLAUDE_MODEL") || "claude-sonnet-5-6", system, user)
  : callOpenAi(fetch, env("OPENAI_API_KEY"), env("OPENAI_MODEL") || "gpt-6.1-terra", system, user);

try {
  const result = await runShift({ op, github, ask, lanes: ["elsie", "claude_office", "chatgpt_office", "claude_builder", "codex_builder"], now: Date.now, sleep: ms => new Promise(r => setTimeout(r, ms)), log: line => console.log(line) });
  console.log(`Shift ended: ${result.ended}. Steps worked: ${result.jobs}.`);
} catch (error) {
  // Fixed wording only; the logs are public.
  console.log(`::error title=Elsie worker::${error instanceof Error && /^(Office worker step|GitHub did not issue)/.test(error.message) ? error.message : "The shift stopped early. Saved work is safe and the next shift continues it."}`);
  process.exit(1);
}
