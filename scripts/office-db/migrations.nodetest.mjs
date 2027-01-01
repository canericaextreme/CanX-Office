// Run: node --test scripts/office-db/migrations.nodetest.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { plan, isOnHold, buildApplySql, readMigrationFiles, parseFileName } from "./migrations.mjs";

// What the live database had recorded on 19 Oct 2026 (read-only list from Supabase; the logbook went live via this job).
const LIVE = [
  ["20260923200738", "astra_memory_core"], ["20260923200827", "astra_conversation_summaries"],
  ["20260923200848", "astra_recent_context"], ["20260923200913", "astra_context_retrieval"],
  ["20260924145959", "restore_astra_owner_memory_access"], ["20260924154327", "document_knowledge"],
  ["20260925204340", "astra_conversation_checkpoints"], ["20261003004015", "private_office_file_collection"],
  ["20261003005219", "explicit_task_waiting_status"], ["20261003005440", "private_office_web_links"],
  ["20261003025721", "owner_office_file_delete"], ["20261003193225", "canx_receipt_ingestion_setup"],
  ["20261008181553", "office_mcp_scoped_access"], ["20261008201412", "office_mcp_work_access"],
  ["20261010024041", "office_colleague_relay_work_grant"], ["20261011012433", "office_view_delegation"],
  ["20261011012738", "office_view_search_path"], ["20261011031034", "office_assistant_identity_isolation"],
  ["20261016021437", "elsie_scoped_task_claim_20261016"], ["20261018000946", "office_build_permission_status"],
  ["20261019021500", "office_work_events"],
  ["20261019040000", "office_work_event_recorder"], ["20261019050000", "office_work_events_assistant_read"],
].map(([version, name]) => ({ version, name }));

const currentRepo = readMigrationFiles("supabase/migrations");
// Freeze this historical fixture at its original date; later migrations have
// their own acceptance cases and must not change the 19 October assertions.
const repo = currentRepo.filter(f => f.version <= "20261020020000");

test("Brain capacity migration is planned once after the historical baseline", () => {
  const capacity = currentRepo.find(f => f.name === "expand_brain_note_capacity");
  assert.ok(capacity, "capacity migration must exist");
  assert.ok(!isOnHold(capacity.sql));
  const afterBaseline = [...LIVE, { version: "20261020020000", name: "lock_down_public_db_functions" }];
  const pending = plan(currentRepo, afterBaseline);
  assert.ok(pending.apply.some(f => f.file === capacity.file));
  const afterCapacity = [...afterBaseline, { version: capacity.version, name: capacity.name }];
  assert.ok(!plan(currentRepo, afterCapacity).apply.some(f => f.file === capacity.file));
});

test("against the real repo and live history, only the new function lock-down is applied", () => {
  const p = plan(repo, LIVE);
  assert.deepEqual(p.apply.map((f) => f.file), ["20261020020000_lock_down_public_db_functions.sql"]);
});

test("Elsie's held extended-sessions file is never applied automatically", () => {
  const p = plan(repo, LIVE);
  assert.ok(!p.apply.some((f) => f.name === "elsie_extended_sessions"));
  assert.ok(isOnHold(repo.find((f) => f.name === "elsie_extended_sessions").sql));
});

test("older files already live under other dates are not re-run", () => {
  const p = plan(repo, LIVE);
  for (const f of p.apply) assert.ok(f.version > "20261019050000");
});

test("a held file stays held even when asked for by name", () => {
  const p = plan(repo, LIVE, ["20261017013000_elsie_extended_sessions.sql"]);
  assert.equal(p.apply.length, 1); // only the newer lock-down
  assert.ok(p.skipped.some((s) => s.file.includes("elsie_extended_sessions") && /hold/.test(s.reason)));
});

test("nothing is applied twice", () => {
  const after = [...LIVE, { version: "20261020020000", name: "lock_down_public_db_functions" }];
  assert.equal(plan(repo, after).apply.length, 0);
});

test("a recorded name under a different version counts as applied", () => {
  const files = [{ file: "20991231000000_office_work_events.sql", version: "20991231000000", name: "office_work_events", sql: "select 1;" }];
  const p = plan(files, [{ version: "20261019030000", name: "office_work_events" }]);
  assert.equal(p.apply.length, 0);
});

test("bad or unknown requested names stop the run", () => {
  assert.ok(plan(repo, LIVE, ["x.sql"]).errors.length);
  assert.ok(plan(repo, LIVE, ["20990101000000_missing.sql"]).errors.length);
});

test("hold markers", () => {
  assert.ok(isOnHold("-- Draft only. x\ncreate table t();"));
  assert.ok(isOnHold("create table t();\n-- canx:hold until reviewed"));
  assert.ok(!isOnHold("-- Office work events\ncreate table t();"));
});

test("apply SQL is one transaction with its history record, safely quoted", () => {
  const f = { ...parseFileName("20261019021500_office_work_events.sql"), sql: "select '$x$';" };
  const sql = buildApplySql(f);
  assert.match(sql, /^begin;/);
  assert.match(sql, /commit;$/);
  assert.match(sql, /insert into supabase_migrations\.schema_migrations/);
  const tag = sql.match(/\$canx_[0-9a-f]+\$/)[0];
  assert.ok(!f.sql.includes(tag));
});

// Live history read from Supabase on 1 Nov 2026 (read-only), after the 23 Oct capacity changes.
const LIVE_20261101 = [
  ...LIVE,
  { version: "20261020020000", name: "lock_down_public_db_functions" },
  { version: "20261023180453", name: "expand_brain_note_capacity" },
  { version: "20261023190635", name: "increase_office_view_hourly_capacity" },
];

const NEW_20261103 = [
  "20261103030000_room_reports_visible_to_viewers.sql",
  "20261103031000_work_board_task_numbers.sql",
  "20270101230000_office_spending_authority.sql",
  "20270101231000_elsie_unattended_work.sql",
];

test("against the 1 Nov live history, the Finance append-only save and the 3 Nov files are applied, once", () => {
  const p = plan(currentRepo, LIVE_20261101);
  assert.deepEqual(p.apply.map((f) => f.file), ["20261101031000_finance_receipts_append_only.sql", ...NEW_20261103]);
  const after = [...LIVE_20261101, { version: "20261101031000", name: "finance_receipts_append_only" }];
  assert.deepEqual(plan(currentRepo, after).apply.map((f) => f.file), NEW_20261103);
  const after3 = [
    ...after,
    { version: "20261103030000", name: "room_reports_visible_to_viewers" },
    { version: "20261103031000", name: "work_board_task_numbers" },
    { version: "20270101230000", name: "office_spending_authority" },
    { version: "20270101231000", name: "elsie_unattended_work" },
  ];
  assert.equal(plan(currentRepo, after3).apply.length, 0);
});
