-- A larger AI allowance for one account for a while (a test run, say), set by hand with SQL:
--   insert into private.ai_extra (user_id, per_day, per_month, until) values ('<uid>', 1000, 100000, now() + interval '1 day');
-- It ends by itself at `until`; nothing in the app can set it. ai_claim and ai_check take the larger
-- of the app's limits and this.
create table if not exists private.ai_extra (
  user_id uuid primary key references auth.users (id) on delete cascade,
  per_day int not null,
  per_month numeric not null,
  until timestamptz not null
);
revoke all on private.ai_extra from public, anon, authenticated;

create or replace function public.ai_claim(per_day int, per_month numeric, max_concurrent int default 3) returns json
  language plpgsql volatile security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  extra_day int;
  extra_month numeric;
  month_start timestamptz := date_trunc('month', now() at time zone 'utc') at time zone 'utc';
  used_day int;
  inflight int;
  wait int;
  claim_id uuid;
begin
  if uid is null then
    raise exception 'Sign in first' using errcode = 'PT401';
  end if;
  -- A larger allowance given to this account for a while (private.ai_extra), else the app's own.
  select e.per_day, e.per_month into extra_day, extra_month from private.ai_extra e where e.user_id = uid and e.until > now();
  per_day := greatest(per_day, coalesce(extra_day, 0));
  per_month := greatest(per_month, coalesce(extra_month, 0));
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

create or replace function public.ai_check(per_day int, per_month numeric) returns json
  language plpgsql stable security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  extra_day int;
  extra_month numeric;
  month_start timestamptz := date_trunc('month', now() at time zone 'utc') at time zone 'utc';
  wait int;
begin
  if uid is null then
    raise exception 'Sign in first' using errcode = 'PT401';
  end if;
  -- A larger allowance given to this account for a while (private.ai_extra), else the app's own.
  select e.per_day, e.per_month into extra_day, extra_month from private.ai_extra e where e.user_id = uid and e.until > now();
  per_day := greatest(per_day, coalesce(extra_day, 0));
  per_month := greatest(per_month, coalesce(extra_month, 0));
  if (select coalesce(sum(c.credits), 0) from private.ai_own_calls c where c.user_id = uid and c.at >= month_start) >= per_month then
    return json_build_object('wait', greatest(ceil(extract(epoch from (month_start + interval '1 month' - now())))::int, 1), 'why', 'month');
  end if;
  if (select count(*) from private.ai_own_calls c where c.user_id = uid and c.at > now() - interval '1 day') < per_day then
    return json_build_object('wait', 0, 'why', null);
  end if;
  select ceil(extract(epoch from (c.at + interval '1 day' - now())))::int into wait
    from private.ai_own_calls c where c.user_id = uid and c.at > now() - interval '1 day'
    order by c.at desc offset per_day - 1 limit 1;
  return json_build_object('wait', greatest(coalesce(wait, 1), 1), 'why', 'day');
end $$;
