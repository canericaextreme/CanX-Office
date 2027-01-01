import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (name: string) => readFileSync(`.github/workflows/${name}.yml`, "utf8");
/** The real shell of one step, as GitHub would run it. */
function step(workflow: string, name: string): string {
  const at = workflow.indexOf(`- name: ${name}\n`), run = workflow.indexOf("        run: |\n", at) + 15, lines = [];
  for (const line of workflow.slice(run).split("\n")) { if (line.trim() && !line.startsWith("          ")) break; lines.push(line.slice(10)); }
  return lines.join("\n");
}
function runClaudeStep(answer: string) {
  const dir = mkdtempSync(join(tmpdir(), "canx-step-")), paid = join(dir, "paid"), out = join(dir, "out");
  const cli = join(dir, "claude"); writeFileSync(cli, `#!/bin/bash\ntouch ${paid}\necho '{"subtype":"success","num_turns":2,"total_cost_usd":0.25,"result":"done"}'\n`); chmodSync(cli, 0o755);
  writeFileSync(join(dir, "stub.js"), `if (process.env.STUB) globalThis.fetch = async () => { ${answer} };`);
  writeFileSync(join(dir, "prompt"), "x");
  const script = step(read("canx-claude"), "Implement requested change").replaceAll("/tmp/canx-claude-cli/node_modules/.bin/claude", cli).replaceAll("/tmp/canx-claude-prompt.txt", join(dir, "prompt")).replaceAll("/tmp/canx-claude-result", join(dir, "result"));
  const r = spawnSync("bash", ["-e", "-c", script], { encoding: "utf8", env: { ...process.env, STUB: "1", NODE_OPTIONS: `--require ${join(dir, "stub.js")}`, ANTHROPIC_API_KEY: "sk-PRIVATE", BUILD_BUDGET: "2", KEY_CHECK_WAIT_MS: "1", GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: join(dir, "summary") } });
  return { code: r.status, text: r.stdout + r.stderr, paid: existsSync(paid), out: existsSync(out) ? readFileSync(out, "utf8") : "" };
}

describe("the Claude builder spends nothing until its key is confirmed", () => {
  it.each([
    ["a refused key", "return new Response('{\"error\":\"PRIVATE_BODY\"}', { status: 401 })"],
    ["a forbidden key", "return new Response('{}', { status: 403 })"],
    ["an outage", "return new Response('{}', { status: 503 })"],
    ["no network", "throw new Error('PRIVATE_BODY')"],
    ["an unreadable yes", "return new Response('hello', { status: 200 })"],
    ["a yes without a model list", "return new Response('{}', { status: 200 })"],
  ])("%s stops before the paid step", (_name, answer) => {
    const r = runClaudeStep(answer);
    expect(r.code).not.toBe(0); expect(r.paid).toBe(false); expect(r.out).toBe("spend=0.0000\n"); expect(r.text).toContain("nothing was spent"); expect(r.text).not.toContain("PRIVATE");
  });
  it("a confirmed key runs the build once and records its real cost", () => {
    const r = runClaudeStep("return new Response('{\"data\":[]}', { status: 200 })");
    expect(r).toMatchObject({ code: 0, paid: true, out: "spend=0.2500\n" });
  });
});

describe("the Codex builder is capped and keeps its protections", () => {
  const w = read("canx-codex");
  it("sends every request through the meter, started before Codex and below the amount held", () => {
    expect(w.indexOf("start spending meter")).toBeLessThan(w.indexOf("uses: openai/codex-action"));
    expect(w).toContain("responses-api-endpoint: http://127.0.0.1:18777/v1/responses");
    const cap = Number(/BUILD_CAP_USD: '([\d.]+)'/.exec(w)?.[1]); expect(cap).toBeGreaterThan(0); expect(cap * 150).toBeLessThanOrEqual(300);
  });
  it("keeps drop-sudo, the sandbox, main only and the runner that works with them", () => {
    for (const part of ["safety-strategy: drop-sudo", "sandbox: workspace-write", "github.ref == 'refs/heads/main'", "runs-on: ubuntu-24.04"]) expect(w).toContain(part);
  });
  it("pins a model the meter has a price for", async () => {
    const meter = readFileSync("scripts/codex/budget-proxy.mjs", "utf8");
    expect(meter).toContain(`"${/^ {10}model: (\S+)$/m.exec(w)?.[1]}": SOL`);
  });
  it.each(["canx-claude", "canx-codex"])("%s names its run with the spending reference and records its cost", name => {
    expect(read(name)).toMatch(/run-name: .*inputs\.spend_ref/); expect(read(name)).toContain("Spend record: US$${{ needs.build.outputs.spend || '?' }}");
  });
});
