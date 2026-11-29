-- Long GPU runs (the Advanced Lab): a run may take up to 6 hours, and a GPU run counts one of the
-- day's GPU runs for each hour it may take (its time limit, rounded up), so a long run can't cost
-- more than the same number of one-hour runs. run_take(per_day, units) takes `units` at once or
-- none; the old run_take(per_day) stays for apps that don't send units (one each).

create or replace function public.run_take(per_day int, units int) returns int
  language plpgsql volatile security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  used int;
  wait int;
  stamp timestamptz := clock_timestamp();
begin
  if uid is null then
    raise exception 'Sign in first' using errcode = 'PT401';
  end if;
  if units is null or units < 1 or units > per_day then
    raise exception 'units must be 1 to %', per_day using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('run:' || uid::text));
  delete from private.run_calls where user_id = uid and at < stamp - interval '1 day';
  select count(*) into used from private.run_calls where user_id = uid;
  if used + units > per_day then
    -- Until enough of the oldest have aged out of the rolling day to make room for this run.
    select ceil(extract(epoch from (r.at + interval '1 day' - stamp)))::int into wait
      from private.run_calls r where r.user_id = uid order by r.at asc offset (used + units - per_day - 1) limit 1;
    return greatest(coalesce(wait, 1), 1);
  end if;
  -- One row per unit, all with this run's own time stamp (the clock, so two runs in one transaction
  -- differ), so run_refund gives back this whole run and nothing else.
  insert into private.run_calls (user_id, at) select uid, stamp from generate_series(1, units);
  return 0;
end $$;
revoke all on function public.run_take(int, int) from public, anon;
grant execute on function public.run_take(int, int) to authenticated;

-- The one-argument form (apps that don't send units) is one unit, through the same path.
create or replace function public.run_take(per_day int) returns int
  language sql volatile security definer set search_path = '' as $$
  select public.run_take(per_day, 1);
$$;
revoke all on function public.run_take(int) from public, anon;
grant execute on function public.run_take(int) to authenticated;

-- A refund gives back the whole of the caller's latest run (every unit it took), not one unit.
create or replace function public.run_refund(key text) returns boolean
  language plpgsql volatile security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  latest timestamptz;
begin
  if uid is null or key is null then
    return false;
  end if;
  if not exists (select 1 from private.server_keys k where k.name = 'run_refund' and k.hash = encode(extensions.digest(run_refund.key, 'sha256'), 'hex')) then
    return false;
  end if;
  select max(r.at) into latest from private.run_calls r where r.user_id = uid and r.at > now() - interval '10 minutes';
  if latest is null then
    return false;
  end if;
  delete from private.run_calls c where c.user_id = uid and c.at = latest;
  return found;
end $$;
revoke all on function public.run_refund(text) from public, anon;
grant execute on function public.run_refund(text) to authenticated;
