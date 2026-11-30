-- Scheduled monitoring: re-run a saved search configuration daily or weekly.
-- Run once in Supabase → SQL Editor (after 0001–0005).

create table public.monitoring_schedules (
  id                   uuid primary key default gen_random_uuid(),
  name                 text not null check (char_length(name) between 1 and 80),
  -- RESTRICT: a configuration that drives a schedule cannot be deleted silently.
  search_config_id     uuid not null references public.search_configs (id) on delete restrict,
  frequency            text not null check (frequency in ('daily', 'weekly')), -- no sub-daily crawling
  hour                 smallint not null check (hour between 0 and 23),       -- server local time
  weekday              smallint check (weekday between 0 and 6),              -- 0 = Sunday, weekly only
  enabled              boolean not null default true,
  next_run_at          timestamptz,
  last_run_at          timestamptz,
  last_status          text check (last_status in ('completed', 'failed')),
  last_session_id      uuid references public.discovery_sessions (id) on delete set null,
  consecutive_failures smallint not null default 0,
  paused_reason        text check (char_length(paused_reason) <= 300),
  created_by           uuid references public.profiles (id) on delete set null,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  check ((frequency = 'weekly') = (weekday is not null))
);
create index monitoring_schedules_due_idx on public.monitoring_schedules (next_run_at) where enabled;

alter table public.monitoring_schedules enable row level security;

-- Staff can see schedules; only the server (service role, admin-checked API) changes them.
create policy schedules_select on public.monitoring_schedules for select to authenticated
  using (public.current_app_role() is not null);

grant select, insert, update, delete on public.monitoring_schedules to service_role;
grant select on public.monitoring_schedules to authenticated;
revoke all on public.monitoring_schedules from anon;
