// Run: node --test scripts/codex/budget-proxy.nodetest.mjs   (no network, no key)
import { test } from "node:test";
import assert from "node:assert/strict";
import { createMeter, prepare, usageCost, worstCost } from "./budget-proxy.mjs";

async function meter(cap, answer) {
  const sent = [];
  const m = createMeter({ cap, fetchImpl: async (_u, init) => { sent.push(JSON.parse(init.body)); return answer(sent.length); } });
  await new Promise(r => m.server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${m.server.address().port}`;
  return { ...m, sent, ask: (body = {}) => fetch(`${url}/v1/responses`, { method: "POST", headers: { authorization: "Bearer k" }, body: JSON.stringify({ model: "gpt-6.1-sol", input: "x".repeat(2000), ...body }) }), url, close: () => m.server.close() };
}
const stream = usage => new Response(`event: response.created\ndata: {"type":"response.created"}\n\nevent: response.completed\ndata: ${JSON.stringify({ type: "response.completed", response: { usage } })}\n\n`, { headers: { "content-type": "text/event-stream" } });

test("counts the real cost from OpenAI's own usage, including cached and long requests", () => {
  assert.equal(usageCost("gpt-6.1-sol", { input_tokens: 100_000, output_tokens: 1000, input_tokens_details: { cached_tokens: 80_000 } }), 0.068);
  assert.equal(usageCost("gpt-6.1-sol", { input_tokens: 300_000, output_tokens: 1000 }), 1.515);
  assert.equal(usageCost("other", { input_tokens: 1, output_tokens: 1 }), null);
});
test("stops before the cap is passed and never sends the request that would pass it", async () => {
  const m = await meter(0.5, () => stream({ input_tokens: 10_000, output_tokens: 10_000 })); // US$0.125 each
  let ok = 0, last;
  for (let i = 0; i < 20; i++) { last = await m.ask(); await last.text(); if (last.ok) ok++; }
  assert.equal(last.status, 400); assert.equal(m.sent.length, ok); assert.ok(ok >= 2);
  assert.ok(m.state().spent <= 0.5, `spent ${m.state().spent}`); assert.match(m.state().refused, /could pass/); m.close();
});
test("simultaneous requests are judged together", async () => {
  const m = await meter(0.5, async () => { await new Promise(r => setTimeout(r, 50)); return stream({ input_tokens: 1000, output_tokens: 16_000 }); });
  const all = await Promise.all(Array.from({ length: 12 }, () => m.ask())); await Promise.all(all.map(r => r.text()));
  assert.ok(m.state().spent <= 0.5); assert.ok(all.some(r => r.status === 400)); m.close();
});
test("a reply without usage is charged at the worst cost; a refusal by OpenAI costs nothing", async () => {
  const a = await meter(1, () => new Response("data: {}\n\n")); await (await a.ask()).text();
  assert.ok(a.state().spent >= worstCost("gpt-6.1-sol", 2000, 16_000)); a.close();
  const b = await meter(1, () => new Response('{"error":{}}', { status: 401 })); assert.equal((await b.ask()).status, 401); assert.equal(b.state().spent, 0); b.close();
});
test("removes hidden costs and refuses what it cannot price", async () => {
  const p = prepare(JSON.stringify({ model: "gpt-6.1-sol", service_tier: "priority", prompt_cache_retention: "24h", max_output_tokens: 99_999, tools: [{ type: "web_search" }, { type: "function", name: "a" }] }));
  assert.deepEqual(p.body, { model: "gpt-6.1-sol", service_tier: "default", max_output_tokens: 16_000, tools: [{ type: "function", name: "a" }] });
  const hidden = prepare(JSON.stringify({ model: "gpt-6.1-sol", input: [{ type: "additional_tools", tools: [{ type: "web_search" }, { type: "namespace", name: "n", tools: [{ type: "image_generation" }, { type: "function", name: "b" }] }] }] }));
  assert.deepEqual(hidden.body.input[0].tools, [{ type: "namespace", name: "n", tools: [{ type: "function", name: "b" }] }]);
  for (const bad of ["{", '{"model":"gpt-9"}', '{"model":"gpt-6.1-sol","previous_response_id":"r"}']) assert.ok(prepare(bad).refuse);
  const m = await meter(1, () => stream({})); assert.equal((await m.ask({ model: "gpt-9" })).status, 400); assert.equal(m.sent.length, 0);
  assert.equal((await fetch(`${m.url}/v1/files`, { method: "POST" })).status, 400); m.close();
});
test("will not start without a sane cap", () => { for (const cap of [NaN, 0, 11]) assert.throws(() => createMeter({ cap })); });
