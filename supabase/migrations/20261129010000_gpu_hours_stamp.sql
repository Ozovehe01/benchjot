-- run_take's time stamp marks one run (run_refund gives back every row at the latest stamp). A clock
-- can read the same twice (a coarse clock, or two runs in one instant), so a run's stamp is now
-- always later than the user's newest row: two runs never share one, and a refund never gives back
-- an earlier run. Otherwise as in 20261129000000_gpu_hours.sql.

create or replace function public.run_take(per_day int, units int) returns int
  language plpgsql volatile security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  used int;
  wait int;
  stamp timestamptz;
begin
  if uid is null then
    raise exception 'Sign in first' using errcode = 'PT401';
  end if;
  if units is null or units < 1 or units > per_day then
    raise exception 'units must be 1 to %', per_day using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('run:' || uid::text));
  stamp := clock_timestamp();
  delete from private.run_calls where user_id = uid and at < stamp - interval '1 day';
  select count(*) into used from private.run_calls where user_id = uid;
  if used + units > per_day then
    -- Until enough of the oldest have aged out of the rolling day to make room for this run.
    select ceil(extract(epoch from (r.at + interval '1 day' - stamp)))::int into wait
      from private.run_calls r where r.user_id = uid order by r.at asc offset (used + units - per_day - 1) limit 1;
    return greatest(coalesce(wait, 1), 1);
  end if;
  select greatest(stamp, max(r.at) + interval '1 microsecond') into stamp from private.run_calls r where r.user_id = uid;
  insert into private.run_calls (user_id, at) select uid, stamp from generate_series(1, units);
  return 0;
end $$;
revoke all on function public.run_take(int, int) from public, anon;
grant execute on function public.run_take(int, int) to authenticated;
