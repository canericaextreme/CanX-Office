// Spending meter for one Codex build. Codex itself has no spending cap, so every request it makes to OpenAI passes
// through here. Before each request the worst reasonable cost is checked; if it would pass the cap, nothing is sent.
// Only this process decides: Codex runs without network access and without the key, and if the meter stops, so does Codex.
// Prices: US$ per million tokens, read 1 Jan 2027. An unlisted model is refused, never guessed.
import http from "node:http";
import { pathToFileURL } from "node:url";

const SOL = { input: 2.5, cached: 0.1, output: 10, long: { input: 5, cached: 0.2, output: 15 } }; // input includes the cache-write price
export const PRICES = { "gpt-6.1-sol": SOL, "gpt-6.2-sol": SOL };
const LONG = 272_000, MAX_OUTPUT = 16_000, BYTES_PER_TOKEN = 2, MAX_BODY = 8_000_000;
/** Server-side extras that would add cost this meter cannot see. */
const LOCAL_TOOLS = new Set(["function", "custom", "local_shell", "shell", "apply_patch", "namespace", "tool_search"]);

export function usageCost(model, usage) {
  const p = PRICES[model], input = Number(usage?.input_tokens), output = Number(usage?.output_tokens);
  if (!p || !Number.isFinite(input) || !Number.isFinite(output) || input < 0 || output < 0) return null;
  const rate = input > LONG ? p.long : p, cached = Math.min(Math.max(Number(usage?.input_tokens_details?.cached_tokens) || 0, 0), input);
  return ((input - cached) * rate.input + cached * rate.cached + output * rate.output) / 1e6;
}
const localTools = tools => tools.filter(t => LOCAL_TOOLS.has(t?.type)).map(t => Array.isArray(t.tools) ? { ...t, tools: localTools(t.tools) } : t);
/** Worst reasonable cost: no caching, very dense text, full output. */
export function worstCost(model, bytes, maxOutput) {
  const p = PRICES[model]; if (!p) return null;
  const tokens = Math.ceil(bytes / BYTES_PER_TOKEN), rate = tokens > LONG ? p.long : p;
  return (tokens * rate.input + maxOutput * rate.output) / 1e6;
}
/** Returns the request to send, or why it may not be sent. */
export function prepare(raw) {
  let body; try { body = JSON.parse(raw); } catch { return { refuse: "unreadable request" }; }
  if (!body || typeof body !== "object" || !PRICES[body.model]) return { refuse: `no price is recorded for model ${String(body?.model).slice(0, 60)}` };
  for (const key of ["previous_response_id", "conversation", "background"]) if (body[key]) return { refuse: `${key} would hide part of the cost` };
  delete body.prompt_cache_retention;
  body.service_tier = "default";
  if (Array.isArray(body.tools)) body.tools = localTools(body.tools);
  // Current Codex versions carry the tool list inside the input (seen 1 Jan 2027).
  if (Array.isArray(body.input)) body.input = body.input.map(i => Array.isArray(i?.tools) ? { ...i, tools: localTools(i.tools) } : i);
  body.max_output_tokens = Math.min(Number(body.max_output_tokens) || MAX_OUTPUT, MAX_OUTPUT);
  return { body, text: JSON.stringify(body) };
}

export function createMeter({ cap, upstream = "https://api.openai.com/v1/responses", fetchImpl = fetch }) {
  if (!Number.isFinite(cap) || cap < 0.1 || cap > 10) throw Error("A spending cap between 0.10 and 10 US dollars is required");
  let spent = 0, pending = 0, requests = 0, refused = "";
  const state = () => ({ cap, spent: Number(spent.toFixed(6)), requests, refused });
  const server = http.createServer(async (req, res) => {
    const reply = (status, value) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };
    // 400, not 429 or 5xx: Codex must stop here, not keep retrying.
    const refuse = why => { refused ||= why; reply(400, { error: { type: "canx_spending_cap", message: `CanX build spending meter: ${why}.` } }); };
    if (req.method === "GET" && req.url === "/spent") return reply(200, state());
    if (req.method !== "POST" || !/^\/v1\/responses\/?$/.test(req.url ?? "")) return refuse("only model responses are allowed");
    const chunks = []; let size = 0;
    for await (const c of req) { size += c.length; if (size > MAX_BODY) return refuse("request too large"); chunks.push(c); }
    const ready = prepare(Buffer.concat(chunks).toString("utf8"));
    if (ready.refuse) return refuse(ready.refuse);
    const worst = worstCost(ready.body.model, Buffer.byteLength(ready.text), ready.body.max_output_tokens);
    if (spent + pending + worst > cap) return refuse(`the next step could pass this build's US$${cap.toFixed(2)} limit (US$${spent.toFixed(2)} used)`);
    pending += worst; requests++;
    let cost = worst; // kept unless OpenAI reports the real usage
    try {
      const headers = { "content-type": "application/json", authorization: req.headers.authorization ?? "" };
      for (const h of ["accept", "openai-beta", "user-agent", "originator", "session_id", "conversation_id"]) if (req.headers[h]) headers[h] = String(req.headers[h]);
      const up = await fetchImpl(upstream, { method: "POST", headers, body: ready.text, redirect: "error" });
      if (up.status >= 400 && up.status < 500) cost = 0; // refused before any work
      res.writeHead(up.status, { "content-type": up.headers.get("content-type") ?? "application/json" });
      let tail = "";
      const read = json => { const usage = json?.response?.usage ?? json?.usage; const real = usage ? usageCost(ready.body.model, usage) : null; if (real !== null) cost = real; };
      const decoder = new TextDecoder();
      for await (const part of up.body ?? []) {
        res.write(part); tail += decoder.decode(part, { stream: true });
        let at; while ((at = tail.indexOf("\n")) >= 0) {
          const line = tail.slice(0, at).trim(); tail = tail.slice(at + 1);
          if (line.startsWith("data:") && line.includes('"usage"')) try { read(JSON.parse(line.slice(5))); } catch { /* not a usage event */ }
        }
      }
      try { read(JSON.parse(tail)); } catch { /* streamed reply */ }
      res.end();
    } catch { if (!res.headersSent) reply(502, { error: { message: "OpenAI could not be reached" } }); else res.end(); }
    finally { pending -= worst; spent += cost; }
  });
  return { server, state };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { server } = createMeter({ cap: Number(process.env.BUILD_CAP_USD) });
  server.listen(Number(process.env.METER_PORT) || 18777, "127.0.0.1", () => console.log("Spending meter ready."));
}
