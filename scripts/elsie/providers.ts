import type { Answer } from "../../src/lib/elsie-worker";
// US$ per million tokens, read 1 Jan 2027 (input includes the cache-write price). An unlisted model still works, but its
// full held amount stays counted instead of a guessed cost.
const PRICES: Record<string, [input: number, cached: number, output: number]> = { "claude-sonnet-5-6": [2.5, 0.1, 10], "claude-sonnet-5-5": [2.5, 0.1, 10], "gpt-6.1-terra": [1.25, 0.05, 5], "gpt-6.1-sol": [2.5, 0.1, 10], "gpt-6.2-sol": [2.5, 0.1, 10] };
const MAX_OUTPUT = 6000, TIMEOUT = 150_000;
const cost = (model: string, fresh: number, cached: number, output: number): number | undefined => {
  const p = PRICES[model];
  return p && [fresh, cached, output].every(n => Number.isFinite(n) && n >= 0) ? (fresh * p[0] + cached * p[1] + output * p[2]) / 1e6 : undefined;
};
/** Plain reason from the status alone; provider text is never repeated. */
export function refused(who: string, secret: string, status: number): Answer {
  if (status === 401 || status === 403) return { ok: false, text: "", usd: 0, retry: false, reason: `${who} refused the key saved in GitHub (HTTP ${status}). John: replace the ${secret} secret in GitHub Actions.` };
  if (status === 429) return { ok: false, text: "", usd: 0, retry: true, reason: `${who} says its own limit is reached (HTTP 429).` };
  return { ok: false, text: "", ...(status >= 400 && status < 500 ? { usd: 0, retry: false } : { retry: true }), reason: `${who} could not answer (HTTP ${status}).` };
}
export async function callAnthropic(fetcher: typeof fetch, key: string, model: string, system: string, user: string): Promise<Answer> {
  if (!key) return { ok: false, text: "", usd: 0, retry: false, reason: "The Claude key is missing in GitHub. John: add the ANTHROPIC_API_KEY secret in GitHub Actions." };
  const r = await fetcher("https://api.anthropic.com/v1/messages", { method: "POST", redirect: "error", signal: AbortSignal.timeout(TIMEOUT), headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model, max_tokens: MAX_OUTPUT, system, messages: [{ role: "user", content: user }], output_config: { effort: "low" } }) });
  if (!r.ok) return refused("Anthropic", "ANTHROPIC_API_KEY", r.status);
  const b = await r.json() as { content?: { type: string; text?: string }[]; stop_reason?: string; usage?: Record<string, number> }, u = b.usage ?? {};
  const usd = cost(model, (u["input_tokens"] ?? NaN) + (u["cache_creation_input_tokens"] ?? 0), u["cache_read_input_tokens"] ?? 0, u["output_tokens"] ?? NaN);
  const text = (b.content ?? []).filter(c => c.type === "text").map(c => c.text ?? "").join("\n");
  return b.stop_reason === "end_turn" ? { ok: true, text, usd } : { ok: false, text: "", usd, retry: true, reason: "The answer was cut off." };
}
export async function callOpenAi(fetcher: typeof fetch, key: string, model: string, system: string, user: string): Promise<Answer> {
  if (!key) return { ok: false, text: "", usd: 0, retry: false, reason: "The OpenAI key is missing in GitHub. John: add the OPENAI_API_KEY secret in GitHub Actions." };
  const r = await fetcher("https://api.openai.com/v1/responses", { method: "POST", redirect: "error", signal: AbortSignal.timeout(TIMEOUT), headers: { Authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ model, store: false, service_tier: "default", instructions: system, input: [{ role: "user", content: user }], max_output_tokens: MAX_OUTPUT }) });
  if (!r.ok) return refused("OpenAI", "OPENAI_API_KEY", r.status);
  const b = await r.json() as { status?: string; output?: { type: string; content?: { type: string; text?: string }[] }[]; usage?: { input_tokens?: number; output_tokens?: number; input_tokens_details?: { cached_tokens?: number } } };
  const cached = b.usage?.input_tokens_details?.cached_tokens ?? 0, usd = cost(model, (b.usage?.input_tokens ?? NaN) - cached, cached, b.usage?.output_tokens ?? NaN);
  const text = (b.output ?? []).filter(o => o.type === "message").flatMap(o => o.content ?? []).filter(c => c.type === "output_text").map(c => c.text ?? "").join("\n");
  return b.status === "completed" ? { ok: true, text, usd } : { ok: false, text: "", usd, retry: true, reason: "The answer was cut off." };
}
