// Run: node --test scripts/office-db/spending-authority.nodetest.mjs
// Throwaway local Postgres only; never touches the live database. Real simultaneous connections
// prove that concurrent work cannot pass the limits together.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const root = "/usr/lib/postgresql";
const version = existsSync(root) ? readdirSync(root).filter(v => existsSync(join(root, v, "bin", "initdb"))).sort().pop() : undefined;
const bin = version ? join(root, version, "bin") : null;
const skip = !bin && !process.env.CI ? "no local Postgres" : false;
const asUser = process.getuid?.() === 0 ? ["runuser", "-u", "postgres", "--"] : [];
const run = (cmd, args) => { const [c, ...a] = [...asUser, cmd, ...args]; return execFileSync(c, a, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); };
const pexec = promisify(execFile);
const dir = skip ? "" : mkdtempSync(join(tmpdir(), "canx-spend-"));
const port = String(55000 + Math.floor(Math.random() * 5000));
const conn = ["-X", "-q", "-A", "-t", "-h", dir, "-p", port, "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1"];
const admin = sql => execFileSync("psql", [...conn, "-c", sql], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const file = path => execFileSync("psql", [...conn, "-f", path], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const uid = "00000000-0000-4000-8000-000000000001", stranger = "00000000-0000-4000-8000-000000000009";
const JWT = { owner: { sub: uid, aal: "aal2" }, aal1: { sub: uid, aal: "aal1" }, grant: { sub: uid, aal: "aal1", client_id: "ok" }, revoked: { sub: uid, aal: "aal2", client_id: "revoked" }, stranger: { sub: stranger, aal: "aal2" }, anon: null };
const args = (who, sql) => [...conn, "-c", `set request.jwt.claims='${JSON.stringify(JWT[who] ?? {})}'; set role ${who === "anon" ? "anon" : "authenticated"}; ${sql}`];
const as = (who, sql) => { const out = execFileSync("psql", args(who, sql), { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim(); try { return JSON.parse(out); } catch { return out; } };
const reserve = (ref, cents = 300, who = "owner", worker = "Claude") => as(who, `select public.canx_reserve_build(${cents},'${worker}','${ref}')`);
const reset = (day = 1000, ai = 10000, total = 50000) => admin(`delete from public.ai_usage; update public.ai_limits set max_cents_per_day=${day},max_cents_per_month=${ai},max_cents_per_month_total=${total},max_calls_per_minute=6,max_calls_per_day=200`);
const ledger = () => Number(admin("select coalesce(sum(coalesce(actual_cents,estimated_cents)),0) from public.ai_usage"));

before(() => {
  if (skip) return;
  chmodSync(dir, 0o777);
  run(join(bin, "initdb"), ["-D", join(dir, "data"), "-A", "trust", "-U", "postgres", "--no-sync"]);
  run(join(bin, "pg_ctl"), ["-D", join(dir, "data"), "-l", join(dir, "log"), "-o", `-p ${port} -k ${dir} -c listen_addresses='' -c timezone=UTC`, "-w", "start"]);
  admin(`create role anon; create role authenticated; create role service_role; create schema auth; create schema canx_private;
   grant usage on schema public,auth,canx_private to authenticated,anon;
   create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb,'{}') $$;
   create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
   create table auth.users(id uuid primary key); insert into auth.users values('${uid}'),('${stranger}');
   create type public.app_role as enum('owner');
   create function public.has_role(_user_id uuid,_role public.app_role) returns boolean language sql stable as $$ select _user_id='${uid}' $$;
   create function public.is_verified_owner() returns boolean language sql stable as $$ select auth.jwt()->>'client_id' is null and public.has_role(auth.uid(),'owner') and auth.jwt()->>'aal'='aal2' $$;
   create function canx_private.mcp_work_active() returns boolean language sql stable as $$ select coalesce(auth.jwt()->>'client_id'='ok',false) $$;
   create function canx_private.mcp_owner() returns uuid language sql stable as $$ select auth.uid() $$;
   create table public.manager_tasks(id uuid primary key default gen_random_uuid(),owner_id uuid,status text,risk text,evidence text);
   create table canx_private.office_mcp_build_requests(owner_id uuid,request_id uuid,request_hash text,builder text,result jsonb,created_at timestamptz default now(),primary key(owner_id,request_id));`);
  file("docs/migrations/0002_ai_limits.sql");
  // The live relay and budget functions this migration replaces.
  admin(`create function canx_private.relay_reserve(_estimated_cents integer) returns table(allowed boolean,reason text,reservation_id uuid,remaining_today integer) language sql as $$ select false,'old',null::uuid,0 $$;
   create function public.ensure_manager_ai_budget(_owner_id uuid) returns void language sql as $$ select $$;
   create function public.manager_budget_status(_owner_id uuid) returns table(used_cents bigint,ceiling_cents integer,warn_cents integer,paused boolean,warning boolean) language sql as $$ select 0::bigint,0,0,false,false $$;
   insert into public.ai_limits(owner_id,max_cents_per_day,max_cents_per_month) values('${uid}',1000,10000);
   insert into public.ai_usage(owner_id,estimated_cents,outcome) values('${uid}',7,'ok');`);
  file("supabase/migrations/20270101230000_office_spending_authority.sql");
});
after(() => { if (skip) return; try { run(join(bin, "pg_ctl"), ["-D", join(dir, "data"), "-m", "immediate", "stop"]); } catch { /* stopped */ } rmSync(dir, { recursive: true, force: true }); });

test("the migration changes no saved limit and keeps history", { skip }, () => {
  assert.equal(admin("select max_cents_per_day,max_cents_per_month,max_cents_per_month_total from public.ai_limits"), "1000|10000|50000");
  assert.equal(admin("select estimated_cents,kind from public.ai_usage"), "7|ai_call");
  file("supabase/migrations/20270101230000_office_spending_authority.sql"); // safe to run twice
});
test("work inside the allowance proceeds with no approval step", { skip }, () => {
  reset();
  for (const ref of ["build-aaa1", "build-aaa2", "build-aaa3"]) assert.equal(reserve(ref).allowed, true);
  assert.equal(ledger(), 900);
});
test("only the job that would pass the daily allowance waits, and it says until when", { skip }, () => {
  const r = reserve("build-aaa4");
  assert.deepEqual([r.allowed, r.reason, r.never_fits], [false, "daily_allowance", false]);
  assert.match(r.resumes_at, /T00:00:00/);
  assert.equal(reserve("build-fits", 100).allowed, true); // exactly to the limit is allowed
  assert.equal(ledger(), 1000);
  assert.equal(reserve("build-huge", 1001).never_fits, true);
});
test("25 builds and 25 AI calls at the same instant never pass the limit together", { skip }, async () => {
  reset(); admin("update public.ai_limits set max_calls_per_minute=100");
  const jobs = [];
  for (let i = 0; i < 25; i++) {
    jobs.push(pexec("psql", args("owner", `select public.canx_reserve_build(300,'Claude','race-build-${i}')->>'allowed'`)));
    jobs.push(pexec("psql", args("grant", "select allowed from canx_private.relay_reserve(40)")));
  }
  const yes = (await Promise.all(jobs)).filter(r => /^(t|true)$/.test(r.stdout.trim())).length;
  assert.ok(yes > 0 && ledger() <= 1000, `ledger ${ledger()}`);
  assert.ok(ledger() > 1000 - 40, "the allowance is actually used, not under-used");
});
test("the same request never reserves twice, even at once", { skip }, async () => {
  reset();
  const r = await Promise.all(Array.from({ length: 10 }, () => pexec("psql", args("owner", "select public.canx_reserve_build(100,'Claude','same-request')->>'allowed'"))));
  assert.equal(r.filter(x => x.stdout.trim() === "true").length, 1);
  assert.equal(ledger(), 100);
});
test("the C$500 month covers builds and AI together", { skip }, () => {
  reset(100000);
  admin(`insert into public.ai_usage(owner_id,estimated_cents,kind,outcome,ref) values('${uid}',49800,'build','ok','older-build')`);
  const r = reserve("build-mon1");
  assert.deepEqual([r.allowed, r.reason], [false, "monthly_total"]);
  assert.equal(reserve("build-mon2", 200).allowed, true);
  assert.equal(as("owner", "select reason from public.reserve_ai_call(1)"), "budget_limit");
});
test("the C$100 AI sub-limit still holds AI calls but never blocks builds", { skip }, () => {
  reset(100000);
  admin(`insert into public.ai_usage(owner_id,estimated_cents,outcome) values('${uid}',10000,'ok')`);
  assert.equal(as("owner", "select reason from public.reserve_ai_call(1)"), "budget_limit");
  assert.equal(reserve("build-sub1").allowed, true);
});
test("real cost replaces the estimate and frees the difference", { skip }, () => {
  reset();
  for (const [i, ref] of ["build-set1", "build-set2", "build-set3"].entries()) { reserve(ref); as("owner", `select public.canx_attach_build('${ref}',${100 + i})`); }
  assert.equal(reserve("build-set4").allowed, false);
  assert.equal(as("owner", "select public.canx_settle_build(100,'failure',2)"), "t");
  assert.equal(ledger(), 602);
  assert.equal(reserve("build-set4").allowed, true);
  // Unknown cost keeps the whole reservation; a later real cost may still replace it, once.
  as("owner", "select public.canx_settle_build(101,'success')"); assert.equal(ledger(), 902);
  as("owner", "select public.canx_settle_build(101,'success',150)"); assert.equal(ledger(), 752);
  assert.equal(as("owner", "select public.canx_settle_build(101,'success',1)"), "f"); assert.equal(ledger(), 752);
});
test("money is released only when nothing was sent", { skip }, () => {
  reset();
  reserve("build-rel1"); assert.equal(as("owner", "select public.canx_release_build('build-rel1')"), "t"); assert.equal(ledger(), 0);
  reserve("build-rel2"); as("owner", "select public.canx_attach_build('build-rel2',5)");
  assert.equal(as("owner", "select public.canx_release_build('build-rel2')"), "f"); assert.equal(ledger(), 300);
});
test("blocked work fits again once the day rolls over", { skip }, () => {
  reset(); reserve("build-day1", 1000); assert.equal(reserve("build-day2").allowed, false);
  admin("update public.ai_usage set at=at-interval '1 day'");
  assert.equal(reserve("build-day2").allowed, true);
});
test("status reports spent, committed, waiting and projected from one read", { skip }, () => {
  reset(); reserve("build-st01"); reserve("build-st02", 200, "owner", "Codex"); as("owner", "select public.canx_attach_build('build-st01',9)"); as("owner", "select public.canx_settle_build(9,'success',115)");
  admin(`insert into public.manager_tasks(owner_id,status,risk,evidence) values('${uid}','open','green','[elsie-queue claude 2027-01-01T00:00:00.000Z]')`);
  const s = as("grant", "select public.canx_spend_status()");
  assert.deepEqual([s.day.spent, s.day.committed, s.day.left, s.day.limit], [115, 200, 685, 1000]);
  assert.equal(s.month.limit, 50000); assert.ok(s.month.projected >= 315); assert.equal(s.waiting_builds, 1);
  assert.deepEqual(s.workers, { "Claude builder": 115, "Codex builder": 200 });
});
test("John's saved limits are never overwritten, and the meter reads them", { skip }, () => {
  reset(1000, 12000); as("owner", `select public.ensure_manager_ai_budget('${uid}')`);
  assert.equal(admin("select max_cents_per_month from public.ai_limits"), "12000");
  assert.equal(as("owner", `select ceiling_cents,warn_cents from public.manager_budget_status('${uid}')`), "12000|9000");
  assert.equal(as("stranger", `select count(*) from public.manager_budget_status('${uid}')`), 0);
});
test("nobody else can spend, settle or read, and no one can raise a limit", { skip }, () => {
  reset(); reserve("build-sec1"); as("owner", "select public.canx_attach_build('build-sec1',77)");
  for (const who of ["aal1", "revoked", "stranger"]) {
    assert.equal(reserve(`build-${who}`, 1, who).reason, "not_permitted");
    assert.equal(as(who, "select public.canx_settle_build(77,'success',0)"), "f");
    assert.throws(() => as(who, "select public.canx_spend_status()"));
  }
  assert.throws(() => reserve("build-anon", 1, "anon"));
  assert.throws(() => as("owner", `select canx_private.spend_reserve('${uid}',1,'build','x','direct-call')`), /permission denied/);
  assert.throws(() => as("owner", "update public.ai_limits set max_cents_per_day=99999"), /permission denied/);
  for (const bad of ["0", "-5", "null", "100001"]) assert.equal(as("owner", `select public.canx_reserve_build(${bad},'x','build-bad-${bad}')`).reason, "invalid_estimate");
  assert.equal(ledger(), 300);
});
test("a build refused for money can be sent later with the same request id; a sent one cannot", { skip }, () => {
  const id = "00000000-0000-4000-8000-0000000000aa";
  admin(`insert into canx_private.office_mcp_build_requests(owner_id,request_id) values('${uid}','${id}')`);
  assert.equal(as("grant", `select public.canx_mcp_unclaim_build('${id}')`), "t");
  admin(`insert into canx_private.office_mcp_build_requests(owner_id,request_id,result) values('${uid}','${id}','{"ok":true}')`);
  assert.equal(as("grant", `select public.canx_mcp_unclaim_build('${id}')`), "f");
});
