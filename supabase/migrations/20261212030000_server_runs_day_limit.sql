-- A background run may last as long as its # timeout: line asks, up to 23 h 55 min
-- (LIMITS.timeoutSec.max in src/lib/run/server-languages.ts). The table still held the first cap,
-- an hour, so any longer run was refused at insert ("The server run couldn't start").
alter table public.server_runs drop constraint server_runs_limit_sec_check;
alter table public.server_runs add constraint server_runs_limit_sec_check check (limit_sec between 1 and 86100);
