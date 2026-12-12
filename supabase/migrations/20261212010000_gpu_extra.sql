-- A larger GPU allowance for one account for a while, beside the AI one (private.ai_extra, set by
-- hand, ends by itself at `until`): run_take takes the larger of the app's GPU runs a day and this.
-- Otherwise as in 20261129010000_gpu_hours_stamp.sql.
alter table private.ai_extra add column if not exists gpu_per_day int;

create or replace function public.run_take(per_day int, units int) returns int
  language plpgsql volatile security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  extra int;
  used int;
  wait int;
  stamp timestamptz;
begin
  if uid is null then
    raise exception 'Sign in first' using errcode = 'PT401';
  end if;
  select e.gpu_per_day into extra from private.ai_extra e where e.user_id = uid and e.until > now();
  per_day := greatest(per_day, coalesce(extra, 0));
  if units is null or units < 1 or units > per_day then
    raise exception 'units must be 1 to %', per_day using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('run:' || uid::text));
  stamp := clock_timestamp();
  delete from private.run_calls where user_id = uid and at < stamp - interval '1 day';
  select count(*) into used from private.run_calls where user_id = uid;
  if used + units > per_day then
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
