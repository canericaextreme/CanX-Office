// Throwaway local Postgres for tests, set up like the live Office. Never touches the live database.
import { execFile, execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
const root = "/usr/lib/postgresql";
const version = existsSync(root) ? readdirSync(root).filter(v => existsSync(join(root, v, "bin", "initdb"))).sort().pop() : undefined;
const bin = version ? join(root, version, "bin") : null;
export const noPostgres = !bin && !process.env.CI ? "no local Postgres" : false;
export const uid = "00000000-0000-4000-8000-000000000001", stranger = "00000000-0000-4000-8000-000000000009", claudeClient = "00000000-0000-4000-8000-0000000000c1", gptClient = "00000000-0000-4000-8000-0000000000c2";
export const JWT = { owner: { sub: uid, aal: "aal2" }, aal1: { sub: uid, aal: "aal1" }, grant: { sub: uid, aal: "aal1", client_id: claudeClient }, chatgpt: { sub: uid, aal: "aal1", client_id: gptClient }, revoked: { sub: uid, aal: "aal2", client_id: "00000000-0000-4000-8000-0000000000c9" }, stranger: { sub: stranger, aal: "aal2" }, anon: null, service: null };
const pexec = promisify(execFile);
export function startOffice({ unattended = false } = {}) {
  const asUser = process.getuid?.() === 0 ? ["runuser", "-u", "postgres", "--"] : [];
  const run = (cmd, args) => { const [c, ...a] = [...asUser, cmd, ...args]; return execFileSync(c, a, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); };
  const dir = mkdtempSync(join(tmpdir(), "canx-pg-")), port = String(55000 + Math.floor(Math.random() * 9000)); chmodSync(dir, 0o777);
  run(join(bin, "initdb"), ["-D", join(dir, "data"), "-A", "trust", "-U", "postgres", "--no-sync"]);
  run(join(bin, "pg_ctl"), ["-D", join(dir, "data"), "-l", join(dir, "log"), "-o", `-p ${port} -k ${dir} -c listen_addresses='' -c timezone=UTC -c fsync=off`, "-w", "start"]);
  const conn = ["-X", "-q", "-A", "-t", "-h", dir, "-p", port, "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1"], opts = { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1e8 };
  const admin = sql => execFileSync("psql", [...conn, "-c", sql], opts).trim(), file = path => execFileSync("psql", [...conn, "-f", path], opts);
  const args = (who, sql) => [...conn, "-c", `set request.jwt.claims='${JSON.stringify(JWT[who] ?? {})}'; set role ${who === "anon" ? "anon" : who === "service" ? "service_role" : "authenticated"}; ${sql}`];
  const parse = out => { try { return JSON.parse(out); } catch { return out; } };
  const as = (who, sql) => parse(execFileSync("psql", args(who, sql), opts).trim());
  const asAsync = async (who, sql) => parse((await pexec("psql", args(who, sql), { encoding: "utf8", maxBuffer: 1e8 })).stdout.trim());
  const stop = () => { try { run(join(bin, "pg_ctl"), ["-D", join(dir, "data"), "-m", "immediate", "stop"]); } catch { /* stopped */ } rmSync(dir, { recursive: true, force: true }); };
  try {
    admin(`create role anon; create role authenticated; create role service_role; create schema auth; create schema canx_private;
   grant usage on schema public,auth,canx_private to authenticated,anon; grant usage on schema public to service_role;
   alter default privileges in schema public grant execute on functions to anon,authenticated,service_role; -- as Supabase does
   create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb,'{}') $$;
   create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
   create table auth.users(id uuid primary key); insert into auth.users values('${uid}'),('${stranger}');
   create type public.app_role as enum('owner'); create table public.user_roles(user_id uuid,role public.app_role); insert into public.user_roles values('${uid}','owner');
   create function public.has_role(_user_id uuid,_role public.app_role) returns boolean language sql stable security definer as $$ select exists(select 1 from public.user_roles where user_id=_user_id and role=_role) $$;
   create function public.is_verified_owner() returns boolean language sql stable security definer as $$ select auth.jwt()->>'client_id' is null and public.has_role(auth.uid(),'owner') and auth.jwt()->>'aal'='aal2' $$;
   create table canx_private.office_mcp_clients(client_id uuid primary key,owner_id uuid,identity text,enabled boolean default true);
   insert into canx_private.office_mcp_clients values('${claudeClient}','${uid}','claude'),('${gptClient}','${uid}','chatgpt');
   create function canx_private.mcp_work_active() returns boolean language sql stable security definer as $$ select exists(select 1 from canx_private.office_mcp_clients where client_id=(auth.jwt()->>'client_id')::uuid and enabled) $$;
   create function canx_private.mcp_owner() returns uuid language sql stable security definer as $$ select owner_id from canx_private.office_mcp_clients where client_id=(auth.jwt()->>'client_id')::uuid and enabled $$;
   create table public.office_notes(id text primary key,owner_id uuid,title text default '',detail text default '' check(char_length(detail)<=12000),updated_at timestamptz default now());
   create table public.manager_tasks(id uuid primary key default gen_random_uuid(),owner_id uuid references auth.users(id),title text not null default 'Task' check((char_length(title)>=1) and (char_length(title)<=300)),detail text not null default '' check(char_length(detail)<=2000),
    status text not null default 'open' check(status in ('open','in_progress','waiting','done','cancelled')),risk text not null default 'green',project text not null default '' check(char_length(project)<=160),worker text not null default '' check(char_length(worker)<=160),
    evidence text not null default '' check(char_length(evidence)<=2000),result text not null default '' check(char_length(result)<=2000),waiting_reason text not null default '' check(char_length(waiting_reason)<=300),
    created_at timestamptz not null default now(),updated_at timestamptz not null default now(),check((status<>'waiting') or (length(trim(waiting_reason))>0)));
   create table canx_private.office_mcp_build_requests(owner_id uuid,request_id uuid,request_hash text,builder text,result jsonb,created_at timestamptz default now(),primary key(owner_id,request_id));`);
    file("docs/migrations/0002_ai_limits.sql");
    admin(`create function canx_private.relay_reserve(_estimated_cents integer) returns table(allowed boolean,reason text,reservation_id uuid,remaining_today integer) language sql as $$ select false,'old',null::uuid,0 $$;
   create function public.ensure_manager_ai_budget(_owner_id uuid) returns void language sql as $$ select $$;
   create function public.manager_budget_status(_owner_id uuid) returns table(used_cents bigint,ceiling_cents integer,warn_cents integer,paused boolean,warning boolean) language sql as $$ select 0::bigint,0,0,false,false $$;
   insert into public.ai_limits(owner_id,max_cents_per_day,max_cents_per_month) values('${uid}',1000,10000);
   insert into public.ai_usage(owner_id,estimated_cents,outcome) values('${uid}',7,'ok');`);
    file("supabase/migrations/20270101230000_office_spending_authority.sql");
    if (unattended) file("supabase/migrations/20270101231000_elsie_unattended_work.sql");
  } catch (e) { stop(); throw e; }
  return { admin, file, as, asAsync, stop };
}
