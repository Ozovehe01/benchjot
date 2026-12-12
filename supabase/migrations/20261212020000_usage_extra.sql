-- my_usage also reports a larger allowance given to this account for a while (private.ai_extra),
-- so the Assistant's usage line shows the limit that really applies, not only the app's default.
create or replace function private.usage_of(uid uuid) returns json
  language plpgsql stable security definer set search_path = '' as $$
declare
  month_start timestamptz := date_trunc('month', now() at time zone 'utc') at time zone 'utc';
begin
  return json_build_object(
    'ai_own_24h', (select count(*) from private.ai_own_calls c where c.user_id = uid and c.at > now() - interval '1 day'),
    'ai_oldest_at', (select min(c.at) from private.ai_own_calls c where c.user_id = uid and c.at > now() - interval '1 day'),
    'ai_credits_month', (select round(coalesce(sum(c.credits), 0), 1) from private.ai_own_calls c where c.user_id = uid and c.at >= month_start),
    'ai_month_resets_at', month_start + interval '1 month',
    'server_runs_24h', (select count(*) from private.run_calls c where c.user_id = uid and c.at > now() - interval '1 day'),
    'ai_extra_per_day', (select e.per_day from private.ai_extra e where e.user_id = uid and e.until > now()),
    'gpu_extra_per_day', (select e.gpu_per_day from private.ai_extra e where e.user_id = uid and e.until > now())
  );
end $$;
revoke all on function private.usage_of(uuid) from public, anon, authenticated;
