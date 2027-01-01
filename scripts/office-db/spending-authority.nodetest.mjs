// Run: node --test scripts/office-db/spending-authority.nodetest.mjs
// Throwaway local Postgres only; never touches the live database. Real simultaneous connections
// prove that concurrent work cannot pass the limits together.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { noPostgres, startOffice, uid } from "./local-postgres.mjs";

const skip = noPostgres;
let office;
const admin = (...a) => office.admin(...a), file = (...a) => office.file(...a), as = (...a) => office.as(...a), asAsync = (...a) => office.asAsync(...a);
const service = sql => as("service", sql);
const reserve = (ref, cents = 300, who = "owner", worker = "Claude") => as(who, `select public.canx_reserve_build(${cents},'${worker}','${ref}')`);
const reset = (day = 1000, ai = 10000, total = 50000) => admin(`delete from canx_private.build_cost_receipts; delete from public.ai_usage; update public.ai_limits set max_cents_per_day=${day},max_cents_per_month=${ai},max_cents_per_month_total=${total},max_calls_per_minute=6,max_calls_per_day=200`);
const ledger = () => Number(admin("select coalesce(sum(coalesce(actual_cents,estimated_cents)),0) from public.ai_usage"));

before(() => { if (!skip) office = startOffice(); });
after(() => office?.stop());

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
    jobs.push(asAsync("owner", `select public.canx_reserve_build(300,'Claude','race-build-${i}')->>'allowed'`));
    jobs.push(asAsync("grant", "select allowed from canx_private.relay_reserve(40)"));
  }
  const yes = (await Promise.all(jobs)).filter(r => r === true || r === "t").length;
  assert.ok(yes > 0 && ledger() <= 1000, `ledger ${ledger()}`);
  assert.ok(ledger() > 1000 - 40, "the allowance is actually used, not under-used");
});
test("the same request never reserves twice, even at once", { skip }, async () => {
  reset();
  const r = await Promise.all(Array.from({ length: 10 }, () => asAsync("owner", "select public.canx_reserve_build(100,'Claude','same-request')->>'allowed'")));
  assert.equal(r.filter(x => x === true).length, 1);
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
const send = (ref, run) => { assert.equal(as("owner", `select public.canx_begin_build('${ref}')`), "t"); if (run) assert.equal(as("owner", `select public.canx_attach_build('${ref}',${run})`), "t"); };
const receipt = (ref, run, usd, outcome = "success") => service(`select public.canx_service_build_receipt('${ref}',${run},'${outcome}',${usd})`);
test("only the server's own receipt can lower the amount held", { skip }, () => {
  reset();
  for (const [i, ref] of ["build-set1", "build-set2", "build-set3"].entries()) { reserve(ref); send(ref, 100 + i); }
  assert.equal(reserve("build-set4").allowed, false);
  // A caller can report the end of a run, never its price.
  assert.equal(as("owner", "select public.canx_settle_build(100,'failure')"), "t"); assert.equal(ledger(), 900);
  assert.throws(() => as("owner", "select public.canx_settle_build(100,'failure',0)"), /does not exist/);
  for (const who of ["owner", "grant", "anon", "stranger"]) assert.throws(() => as(who, "select public.canx_service_build_receipt('build-set1',100,'success',0)"), /permission denied/);
  assert.equal(receipt("build-set1", 100, 0.0133, "failure"), "recorded"); assert.equal(ledger(), 602);
  assert.equal(reserve("build-set4").allowed, true);
});
test("a forged, moved or second cost record is refused", { skip }, () => {
  reset(); reserve("build-for1"); send("build-for1", 200); reserve("build-for2"); send("build-for2", 201);
  assert.equal(receipt("build-for1", 999, 0), "run_mismatch"); assert.equal(receipt("build-for1", 201, 0), "run_mismatch"); assert.equal(receipt("nothing-here", 5, 0), "unknown_build");
  assert.equal(ledger(), 600);
  assert.equal(receipt("build-for1", 200, 1), "recorded"); assert.equal(receipt("build-for1", 200, 1), "already_recorded"); assert.equal(receipt("build-for1", 200, 0), "conflict");
  assert.equal(ledger(), 450);
  assert.equal(receipt("build-for2", 201, "null"), "outcome_only"); assert.equal(ledger(), 450, "an unknown cost keeps the full amount"); assert.equal(receipt("build-for2", 201, 2), "recorded");
});
test("money from a lost answer, crash or restart stays held until absence is proven", { skip }, () => {
  reset();
  reserve("build-rel1"); assert.equal(as("owner", "select public.canx_release_build('build-rel1')"), "t"); assert.equal(ledger(), 0);
  assert.equal(as("owner", "select public.canx_begin_build('build-rel1')"), "f", "released money cannot be spent");
  reserve("build-rel2"); send("build-rel2"); // the answer never came back
  for (const who of ["owner", "grant"]) assert.equal(as(who, "select public.canx_release_build('build-rel2')"), "f");
  assert.equal(as("owner", "select public.canx_begin_build('build-rel2')"), "f", "it cannot be sent a second time");
  assert.throws(() => as("owner", "select public.canx_service_build_unsent('build-rel2')"), /permission denied/);
  assert.equal(service("select public.canx_service_build_unsent('build-rel2')"), "f", "too soon to be sure"); assert.equal(ledger(), 300);
  admin("update public.ai_usage set attempted_at=now()-interval '16 minutes'");
  assert.equal(service("select public.canx_service_build_unsent('build-rel2')"), "t"); assert.equal(ledger(), 0);
  reserve("build-rel3"); send("build-rel3", 7); admin("update public.ai_usage set attempted_at=now()-interval '1 day'");
  assert.equal(service("select public.canx_service_build_unsent('build-rel3')"), "f", "a known run is never unsent");
  assert.equal(as("owner", "select public.canx_attach_build('build-rel3',8)"), "f", "a run cannot be swapped");
});
test("blocked work fits again once the day rolls over", { skip }, () => {
  reset(); reserve("build-day1", 1000); assert.equal(reserve("build-day2").allowed, false);
  admin("update public.ai_usage set at=at-interval '1 day'");
  assert.equal(reserve("build-day2").allowed, true);
});
test("status reports spent, committed, waiting and projected from one read", { skip }, () => {
  reset(); reserve("build-st01"); reserve("build-st02", 200, "owner", "Codex"); send("build-st01", 9); receipt("build-st01", 9, 0.766);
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
  reset(); reserve("build-sec1"); send("build-sec1", 77);
  for (const who of ["aal1", "revoked", "stranger"]) {
    assert.equal(reserve(`build-${who}`, 1, who).reason, "not_permitted");
    assert.equal(as(who, "select public.canx_settle_build(77,'success')"), "f");
    assert.throws(() => as(who, "select public.canx_spend_status()"));
  }
  assert.throws(() => reserve("build-anon", 1, "anon"));
  assert.throws(() => as("owner", `select canx_private.spend_reserve('${uid}',1,'build','x','direct-call')`), /permission denied/);
  assert.throws(() => as("owner", "update public.ai_limits set max_cents_per_day=99999"), /permission denied/);
  for (const bad of ["0", "-5", "null", "100001"]) assert.equal(as("owner", `select public.canx_reserve_build(${bad},'x','build-bad-${bad}')`).reason, "invalid_estimate");
  assert.equal(ledger(), 300);
});
test("a claim is freed only when nothing began to send", { skip }, () => {
  reset(); const id = "00000000-0000-4000-8000-0000000000aa", free = () => as("grant", `select public.canx_mcp_unclaim_build('${id}')`), claim = () => admin(`insert into canx_private.office_mcp_build_requests(owner_id,request_id) values('${uid}','${id}') on conflict do nothing`);
  claim(); assert.equal(free(), "t");
  claim(); reserve(`mcp-${id}`); assert.equal(free(), "t"); claim();
  send(`mcp-${id}`); assert.equal(free(), "f", "it may have been sent");
  admin("update canx_private.office_mcp_build_requests set result='{}'"); assert.equal(free(), "f");
});
