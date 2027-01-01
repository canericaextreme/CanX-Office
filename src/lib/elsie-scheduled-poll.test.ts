import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
const workflow = readFileSync(".github/workflows/elsie-scheduled-poll.yml", "utf8"), entry = readFileSync("scripts/elsie/worker.ts", "utf8"), office = readFileSync("supabase/functions/office-view/index.ts", "utf8");
describe("Scheduled worker safeguards", () => {
  it("runs on a schedule and when a build ends, from main only", () => { expect(workflow).toContain("cron: '*/5 * * * *'"); expect(workflow).toContain("workflow_run:"); expect(workflow).toContain("if: github.ref == 'refs/heads/main'"); expect(workflow).toContain("ref: main"); });
  it("prevents overlapping shifts", () => expect(workflow).toContain("cancel-in-progress: false"));
  it("cannot write code, merge or publish", () => { expect(workflow).toContain("contents: read"); expect(workflow).toContain("pull-requests: read"); expect(workflow).not.toMatch(/contents: write|pull-requests: write|SUPABASE|SERVICE_ROLE/); });
  it("is accepted by the Office only as this exact workflow, with its own audience", () => {
    expect(office).toContain("elsie-scheduled-poll.yml@refs/heads/main"); expect(office).toContain('audience: "canx-elsie-worker"'); expect(entry).toContain("audience=canx-elsie-worker");
    expect(office.indexOf("verifyGithubOidc(token, WORKER_POLICY")).toBeLessThan(office.indexOf('"canx_worker"'));
  });
  it("never logs saved content", () => expect(entry).not.toMatch(/console\.log\([^)]*(?:JSON\.stringify|args|body|text)/));
});
