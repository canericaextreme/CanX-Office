-- One spending ledger for the whole Office (John, 1 Jan 2027).
--
-- "The daily spending allowance is authorization to operate, not a threshold
-- requiring repeated approvals." Work inside the limits proceeds. Only work that
-- would go past a limit waits, and it waits for money, not for a new approval.
--
-- What was wrong:
--  * Builds were never counted, so several could start at once with no limit.
--  * ensure_manager_ai_budget() rewrote the monthly AI limit on every AI call,
--    and manager_budget_status() ignored the saved limits.
--  * Estimates were never replaced by what was really spent.
--
-- Amounts: NO existing limit is changed here. The saved daily allowance and the
-- C$100 AI sub-limit stay exactly as they are. John's recorded C$500 monthly
-- Office ceiling (9 Sep 2026) becomes enforceable for work the Office starts.
-- All amounts are Canadian cents. Days and months are UTC, as before.

alter table public.ai_limits
  add column if not exists max_cents_per_month_total integer not null default 50000
  check (max_cents_per_month_total between 0 and 1000000);

alter table public.ai_usage
  add column if not exists kind text not null default 'ai_call' check (kind in ('ai_call','build')),
  add column if not exists worker text not null default '',
  add column if not exists ref text,
  add column if not exists run_id bigint,
  add column if not exists actual_cents integer check (actual_cents between 0 and 1000000);
create unique index if not exists ai_usage_owner_ref_key on public.ai_usage(owner_id, ref) where ref is not null;
create index if not exists ai_usage_run_idx on public.ai_usage(run_id) where run_id is not null;

-- John signed in with his authenticator, or an assistant holding his working grant.
create or replace function canx_private.spend_owner() returns uuid
language plpgsql stable security definer set search_path='' as $$
begin
 if auth.jwt() ? 'client_id' then
  if canx_private.mcp_work_active() then return canx_private.mcp_owner(); end if;
  return null;
 end if;
 if auth.uid() is not null and public.is_verified_owner() then return auth.uid(); end if;
 return null;
end $$;

-- The only place that decides whether money is available. The limits row is
-- locked first, so simultaneous requests are decided one at a time.
create or replace function canx_private.spend_reserve(_owner uuid,_cents integer,_kind text,_worker text,_ref text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare lim public.ai_limits%rowtype; old public.ai_usage%rowtype; rid uuid; reason text; remaining bigint; need bigint;
 calls_minute bigint; calls_day bigint; day_all bigint; month_all bigint; month_ai bigint; t timestamptz:=clock_timestamp();
begin
 if _owner is null then return jsonb_build_object('allowed',false,'reason','not_permitted','remaining',0); end if;
 if _cents is null or _cents<=0 or _cents>100000 or _kind is null or _kind not in ('ai_call','build')
  or (_kind='build' and coalesce(length(_ref),0) not between 8 and 200) then
  return jsonb_build_object('allowed',false,'reason','invalid_estimate','remaining',0); end if;
 need:=_cents;
 select * into lim from public.ai_limits where owner_id=_owner for update;
 if not found then return jsonb_build_object('allowed',false,'reason','unavailable','remaining',0); end if;
 t:=clock_timestamp();
 if _ref is not null then
  select * into old from public.ai_usage where owner_id=_owner and ref=_ref;
  -- The same request never reserves twice and never spends again.
  if found then return jsonb_build_object('allowed',false,'reason','already_reserved','reservation',old.id,'remaining',0); end if;
 end if;
 select count(*) filter (where kind='ai_call' and at>t-interval '1 minute'),
  count(*) filter (where kind='ai_call' and at>=date_trunc('day',t)),
  coalesce(sum(coalesce(actual_cents,estimated_cents)::bigint) filter (where at>=date_trunc('day',t)),0),
  coalesce(sum(coalesce(actual_cents,estimated_cents)::bigint) filter (where at>=date_trunc('month',t)),0),
  coalesce(sum(coalesce(actual_cents,estimated_cents)::bigint) filter (where kind='ai_call' and at>=date_trunc('month',t)),0)
  into calls_minute,calls_day,day_all,month_all,month_ai
  from public.ai_usage where owner_id=_owner and at>=least(date_trunc('month',t),t-interval '1 minute');
 remaining:=greatest(lim.max_calls_per_day-calls_day,0);
 if _kind='ai_call' and calls_minute>=lim.max_calls_per_minute then reason:='rate_limit';
 elsif _kind='ai_call' and calls_day>=lim.max_calls_per_day then reason:='daily_calls';
 elsif month_all+need>lim.max_cents_per_month_total then reason:='monthly_total';
 elsif _kind='ai_call' and month_ai+need>lim.max_cents_per_month then reason:='monthly_ai';
 elsif day_all+need>lim.max_cents_per_day then reason:='daily_allowance';
 end if;
 if reason is not null then
  return jsonb_build_object('allowed',false,'reason',reason,'remaining',remaining,
   -- A job bigger than the whole limit can never fit, so waiting would be endless.
   'never_fits',case reason when 'daily_allowance' then need>lim.max_cents_per_day when 'monthly_total' then need>lim.max_cents_per_month_total else false end,
   'resumes_at',case when reason in ('daily_allowance','daily_calls') then date_trunc('day',t)+interval '1 day'
    when reason in ('monthly_total','monthly_ai') then date_trunc('month',t)+interval '1 month' end);
 end if;
 insert into public.ai_usage(owner_id,estimated_cents,kind,worker,ref,at) values(_owner,_cents,_kind,left(coalesce(_worker,''),60),_ref,t) returning id into rid;
 return jsonb_build_object('allowed',true,'reason','ok','reservation',rid,
  'remaining',case when _kind='ai_call' then greatest(remaining-1,0) else remaining end);
end $$;

-- Existing AI-call entry points keep their names, arguments and replies.
create or replace function public.reserve_ai_call(_estimated_cents integer)
returns table(allowed boolean,reason text,reservation_id uuid,remaining_today integer)
language plpgsql security definer set search_path='' as $$
declare r jsonb;
begin
 r:=canx_private.spend_reserve(case when public.is_verified_owner() then auth.uid() end,_estimated_cents,'ai_call','',null);
 return query select (r->>'allowed')::boolean,
  case when r->>'reason' in ('daily_calls','daily_allowance','monthly_total','monthly_ai') then 'budget_limit' else r->>'reason' end,
  (r->>'reservation')::uuid,(r->>'remaining')::integer;
end $$;
create or replace function canx_private.relay_reserve(_estimated_cents integer)
returns table(allowed boolean,reason text,reservation_id uuid,remaining_today integer)
language plpgsql security definer set search_path='' as $$
declare r jsonb;
begin
 r:=canx_private.spend_reserve(case when canx_private.mcp_work_active() then canx_private.mcp_owner() end,_estimated_cents,'ai_call','',null);
 return query select (r->>'allowed')::boolean,
  case when r->>'reason' in ('daily_calls','daily_allowance','monthly_total','monthly_ai') then 'budget_limit' else r->>'reason' end,
  (r->>'reservation')::uuid,(r->>'remaining')::integer;
end $$;

-- Create the limits once; never overwrite what John has saved.
create or replace function public.ensure_manager_ai_budget(_owner_id uuid) returns void
language plpgsql security definer set search_path='public' as $$
begin
 if auth.uid() is distinct from _owner_id or not public.is_verified_owner() then raise exception 'forbidden'; end if;
 insert into public.ai_limits(owner_id,max_calls_per_minute,max_calls_per_day,max_cents_per_day,max_cents_per_month)
 values(_owner_id,6,200,500,10000) on conflict(owner_id) do nothing;
end $$;

-- The AI meter now reads the saved AI limit (same C$100 today) and real costs.
create or replace function public.manager_budget_status(_owner_id uuid)
returns table(used_cents bigint,ceiling_cents integer,warn_cents integer,paused boolean,warning boolean)
language sql stable security definer set search_path='public' as $$
 select s.used,l.cap,(l.cap*3/4)::integer,s.used>=l.cap,s.used>=l.cap*3/4
 from (select coalesce(sum(coalesce(u.actual_cents,u.estimated_cents)::bigint),0) used from public.ai_usage u
   where u.owner_id=_owner_id and u.kind='ai_call' and u.at>=date_trunc('month',now())) s,
  (select coalesce((select max_cents_per_month from public.ai_limits where owner_id=_owner_id),10000) cap) l
 where auth.jwt()->>'client_id' is null and auth.uid() is not distinct from _owner_id and public.has_role(auth.uid(),'owner')
$$;

create or replace function canx_private.reserve_build(_cents integer,_worker text,_ref text) returns jsonb
language sql security definer set search_path='' as $$ select canx_private.spend_reserve(canx_private.spend_owner(),_cents,'build',_worker,_ref) $$;

-- After GitHub accepts a build, its run number is tied to the reservation.
create or replace function canx_private.attach_build(_ref text,_run bigint) returns boolean
language plpgsql security definer set search_path='' as $$
begin
 update public.ai_usage set run_id=_run where owner_id=canx_private.spend_owner() and ref=_ref and kind='build' and outcome='reserved' and run_id is null and _run>0;
 return found;
end $$;
-- Money comes back only when it is certain nothing was sent.
create or replace function canx_private.release_build(_ref text) returns boolean
language plpgsql security definer set search_path='' as $$
begin
 update public.ai_usage set outcome='failed',actual_cents=0,settled_at=clock_timestamp()
 where owner_id=canx_private.spend_owner() and ref=_ref and kind='build' and outcome='reserved' and run_id is null;
 return found;
end $$;
-- A finished run keeps its full reservation unless its real cost is known.
create or replace function canx_private.settle_build(_run bigint,_outcome text,_actual integer) returns boolean
language plpgsql security definer set search_path='' as $$
begin
 if _actual is not null and _actual not between 0 and 1000000 then raise exception 'Invalid cost'; end if;
 update public.ai_usage set outcome=case when _outcome='success' then 'ok' else 'failed' end,
  actual_cents=coalesce(_actual,actual_cents),settled_at=coalesce(settled_at,clock_timestamp())
 where owner_id=canx_private.spend_owner() and run_id=_run and kind='build' and (outcome='reserved' or (actual_cents is null and _actual is not null));
 return found;
end $$;
-- A build refused only for lack of money was never sent: free its request id.
create or replace function canx_private.unclaim_build(_request_id uuid) returns boolean
language plpgsql security definer set search_path='' as $$
begin
 if not canx_private.mcp_work_active() then raise exception 'Office working grant required' using errcode='42501'; end if;
 delete from canx_private.office_mcp_build_requests where owner_id=canx_private.mcp_owner() and request_id=_request_id and result is null;
 return found;
end $$;

-- Spent, committed, waiting and projected, from one read.
create or replace function canx_private.spend_status() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare uid uuid:=canx_private.spend_owner(); lim public.ai_limits%rowtype; t timestamptz:=clock_timestamp(); d0 timestamptz; m0 timestamptz; r record; elapsed numeric; days numeric;
begin
 if uid is null then raise exception 'Verified owner or Office working grant required' using errcode='42501'; end if;
 select * into lim from public.ai_limits where owner_id=uid;
 if not found then return jsonb_build_object('ok',false,'reason','unavailable'); end if;
 d0:=date_trunc('day',t); m0:=date_trunc('month',t);
 select coalesce(sum(c) filter (where at>=d0 and outcome<>'reserved'),0) day_spent,coalesce(sum(c) filter (where at>=d0 and outcome='reserved'),0) day_committed,
  coalesce(sum(c) filter (where outcome<>'reserved'),0) month_spent,coalesce(sum(c) filter (where outcome='reserved'),0) month_committed,
  coalesce(sum(c) filter (where kind='ai_call'),0) month_ai,
  coalesce(sum(c) filter (where outcome<>'reserved' and actual_cents is null),0) month_estimated into r
 from (select at,outcome,kind,actual_cents,coalesce(actual_cents,estimated_cents)::bigint c from public.ai_usage where owner_id=uid and at>=m0) u;
 elapsed:=greatest(extract(epoch from t-m0)/86400,1); days:=extract(day from m0+interval '1 month'-interval '1 day');
 return jsonb_build_object('ok',true,'currency','CAD','at',t,
  'day',jsonb_build_object('limit',lim.max_cents_per_day,'spent',r.day_spent,'committed',r.day_committed,'left',greatest(lim.max_cents_per_day-r.day_spent-r.day_committed,0),'resets_at',d0+interval '1 day'),
  'month',jsonb_build_object('limit',lim.max_cents_per_month_total,'spent',r.month_spent,'committed',r.month_committed,'left',greatest(lim.max_cents_per_month_total-r.month_spent-r.month_committed,0),
   'projected',round(r.month_spent/elapsed*days)::bigint+r.month_committed,'resets_at',m0+interval '1 month'),
  'ai_month',jsonb_build_object('limit',lim.max_cents_per_month,'used',r.month_ai,'left',greatest(lim.max_cents_per_month-r.month_ai,0)),
  'estimated_not_actual',r.month_estimated,
  'waiting_builds',(select count(*) from public.manager_tasks where owner_id=uid and status='open' and risk='green' and evidence like '%[elsie-queue %'),
  'workers',coalesce((select jsonb_object_agg(w,c) from (select case when kind='build' then worker||' builder' else 'AI calls' end w,sum(coalesce(actual_cents,estimated_cents)) c
    from public.ai_usage where owner_id=uid and at>=m0 group by 1) x),'{}'::jsonb));
end $$;

do $$ declare f text; begin
 foreach f in array array['spend_owner()','spend_reserve(uuid,integer,text,text,text)'] loop
  execute 'revoke all on function canx_private.'||f||' from public,anon,authenticated'; end loop;
 foreach f in array array['reserve_build(integer,text,text)','attach_build(text,bigint)','release_build(text)','settle_build(bigint,text,integer)','unclaim_build(uuid)','spend_status()'] loop
  execute 'revoke all on function canx_private.'||f||' from public,anon';
  execute 'grant execute on function canx_private.'||f||' to authenticated'; end loop;
end $$;
create or replace function public.canx_reserve_build(_cents integer,_worker text,_ref text) returns jsonb language sql security invoker set search_path='' as $$ select canx_private.reserve_build(_cents,_worker,_ref) $$;
create or replace function public.canx_attach_build(_ref text,_run bigint) returns boolean language sql security invoker set search_path='' as $$ select canx_private.attach_build(_ref,_run) $$;
create or replace function public.canx_release_build(_ref text) returns boolean language sql security invoker set search_path='' as $$ select canx_private.release_build(_ref) $$;
create or replace function public.canx_settle_build(_run bigint,_outcome text,_actual integer default null) returns boolean language sql security invoker set search_path='' as $$ select canx_private.settle_build(_run,_outcome,_actual) $$;
create or replace function public.canx_mcp_unclaim_build(_request_id uuid) returns boolean language sql security invoker set search_path='' as $$ select canx_private.unclaim_build(_request_id) $$;
create or replace function public.canx_spend_status() returns jsonb language sql stable security invoker set search_path='' as $$ select canx_private.spend_status() $$;
revoke all on function public.canx_reserve_build(integer,text,text),public.canx_attach_build(text,bigint),public.canx_release_build(text),public.canx_settle_build(bigint,text,integer),public.canx_mcp_unclaim_build(uuid),public.canx_spend_status() from public,anon;
grant execute on function public.canx_reserve_build(integer,text,text),public.canx_attach_build(text,bigint),public.canx_release_build(text),public.canx_settle_build(bigint,text,integer),public.canx_mcp_unclaim_build(uuid),public.canx_spend_status() to authenticated;
