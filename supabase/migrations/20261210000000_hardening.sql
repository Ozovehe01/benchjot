-- Server hardening (2026-12-10):
-- 1. Rate-limit /api/data/fetch via lab_take ('fetch').
-- 2. Enforce MAX_ACTIVE_RUNS (3) atomically on public.server_runs with an advisory lock so
--    concurrent POST /api/runs requests can't race past the limit.
-- 3. Serialize AI allowance checks with short-lived in-flight leases (private.ai_inflight,
--    public.ai_claim / public.ai_release) so parallel AI requests can't bypass the daily or
--    monthly allowance before ai_spent runs.

-- 1. lab_take: add 'fetch' for /api/data/fetch
create or replace function public.lab_take(action text, per_hour int) returns int
  language plpgsql volatile security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  wait int;
begin
  if uid is null then
    raise exception 'Sign in first' using errcode = 'PT401';
  end if;
  if action not in ('list', 'download', 'push', 'get', 'fetch') or per_hour is null or per_hour < 1 then
    raise exception 'Not a lab action' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('lab:' || uid::text));
  delete from private.lab_calls c where c.user_id = uid and c.at < now() - interval '1 hour';
  if (select count(*) from private.lab_calls c where c.user_id = uid and c.action = lab_take.action) >= per_hour then
    select ceil(extract(epoch from (min(c.at) + interval '1 hour' - now())))::int into wait
      from private.lab_calls c where c.user_id = uid and c.action = lab_take.action;
    return greatest(coalesce(wait, 1), 1);
  end if;
  insert into private.lab_calls (user_id, action) values (uid, lab_take.action);
  return 0;
end $$;
revoke all on function public.lab_take(text, int) from public, anon;
grant execute on function public.lab_take(text, int) to authenticated;

-- 2. Atomic active-run cap on public.server_runs (matches MAX_ACTIVE_RUNS = 3, RESULT_GRACE_SEC = 300)
create or replace function private.enforce_active_server_runs() returns trigger
  language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'running' then
    perform pg_advisory_xact_lock(hashtext('server_runs:' || new.user_id::text));
    update public.server_runs r
       set status = 'failed',
           error = 'The server run ended without sending its result.',
           finished_at = now()
     where r.user_id = new.user_id
       and r.status = 'running'
       and r.started_at + make_interval(secs => r.limit_sec + 300) < now();
    if (select count(*) from public.server_runs r where r.user_id = new.user_id and r.status = 'running') >= 3 then
      raise exception 'At most 3 active server runs allowed' using errcode = 'P0001';
    end if;
  end if;
  return new;
end $$;
revoke all on function private.enforce_active_server_runs() from public, anon, authenticated;

drop trigger if exists server_runs_limit_active on public.server_runs;
create trigger server_runs_limit_active
  before insert on public.server_runs
  for each row execute function private.enforce_active_server_runs();

-- 3. In-flight AI request leases: prevents concurrent bursts from racing past ai_check.
-- Leases expire automatically after 5 minutes (maxDuration is 300 s) so a crashed worker never leaks a slot.
create table if not exists private.ai_inflight (
  id      uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  at      timestamptz not null default now()
);
create index if not exists ai_inflight_user_at on private.ai_inflight (user_id, at);
alter table private.ai_inflight enable row level security;
revoke all on table private.ai_inflight from public, anon, authenticated;

create or replace function public.ai_claim(per_day int, per_month numeric, max_concurrent int default 3) returns json
  language plpgsql volatile security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  month_start timestamptz := date_trunc('month', now() at time zone 'utc') at time zone 'utc';
  used_day int;
  inflight int;
  wait int;
  claim_id uuid;
begin
  if uid is null then
    raise exception 'Sign in first' using errcode = 'PT401';
  end if;
  perform pg_advisory_xact_lock(hashtext('ai:' || uid::text));
  delete from private.ai_inflight f where f.user_id = uid and f.at < now() - interval '5 minutes';

  if (select coalesce(sum(c.credits), 0) from private.ai_own_calls c where c.user_id = uid and c.at >= month_start) >= per_month then
    return json_build_object('wait', greatest(ceil(extract(epoch from (month_start + interval '1 month' - now())))::int, 1), 'why', 'month', 'claim', null);
  end if;

  select count(*) into used_day from private.ai_own_calls c where c.user_id = uid and c.at > now() - interval '1 day';
  select count(*) into inflight from private.ai_inflight f where f.user_id = uid;

  if used_day >= per_day then
    select ceil(extract(epoch from (c.at + interval '1 day' - now())))::int into wait
      from private.ai_own_calls c where c.user_id = uid and c.at > now() - interval '1 day'
      order by c.at desc offset per_day - 1 limit 1;
    return json_build_object('wait', greatest(coalesce(wait, 1), 1), 'why', 'day', 'claim', null);
  end if;

  if used_day + inflight >= per_day or (max_concurrent > 0 and inflight >= max_concurrent) then
    return json_build_object('wait', 5, 'why', 'concurrent', 'claim', null);
  end if;

  insert into private.ai_inflight (user_id) values (uid) returning id into claim_id;
  return json_build_object('wait', 0, 'why', null, 'claim', claim_id);
end $$;

create or replace function public.ai_release(claim_id uuid) returns void
  language plpgsql volatile security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null or claim_id is null then
    return;
  end if;
  delete from private.ai_inflight f where f.id = ai_release.claim_id and f.user_id = uid;
end $$;

revoke all on function public.ai_claim(int, numeric, int) from public, anon;
revoke all on function public.ai_release(uuid) from public, anon;
grant execute on function public.ai_claim(int, numeric, int) to authenticated;
grant execute on function public.ai_release(uuid) to authenticated;
