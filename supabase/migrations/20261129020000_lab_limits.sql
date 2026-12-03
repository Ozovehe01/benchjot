-- The Models library's server work is limited per user: each listing starts a small machine, and each
-- download keeps one serving its link for up to 30 minutes, so neither can be started without bound.
-- lab_take(action, per_hour) returns 0 and records one when allowed, else the seconds until one is.
-- The routes pass the limits (src/lib/lab/limits.ts). Calling it directly only spends the caller's own.

create table if not exists private.lab_calls (
  user_id uuid not null,
  action  text not null,
  at      timestamptz not null default now()
);
create index if not exists lab_calls_user_action_at on private.lab_calls (user_id, action, at);

create or replace function public.lab_take(action text, per_hour int) returns int
  language plpgsql volatile security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  wait int;
begin
  if uid is null then
    raise exception 'Sign in first' using errcode = 'PT401';
  end if;
  if action not in ('list', 'download') or per_hour is null or per_hour < 1 then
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
