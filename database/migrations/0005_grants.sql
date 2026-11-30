-- Explicit privileges for the Supabase API roles.
-- Newer Supabase projects do not auto-grant tables created in the SQL editor to the Data API roles,
-- which shows up as "42501 permission denied for table …". Row Level Security still applies to
-- `authenticated`; `service_role` (server-side only) bypasses RLS by design.

grant usage on schema public to service_role, authenticated;

-- Server (Express API with the secret key)
grant select, insert, update, delete on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;
grant execute on function public.purge_expired(integer) to service_role;
grant execute on function public.overview_stats() to service_role;
grant execute on function public.current_app_role() to service_role, authenticated;

-- Signed-in staff via PostgREST (defence in depth: RLS policies decide what they can actually do)
grant select on public.profiles, public.app_settings, public.search_configs, public.discovery_sessions,
  public.candidates, public.assessments, public.review_decisions, public.message_drafts, public.audit_events
  to authenticated;
grant update on public.profiles, public.app_settings, public.candidates, public.message_drafts to authenticated;
grant insert on public.search_configs, public.review_decisions, public.message_drafts to authenticated;
grant delete on public.search_configs to authenticated;

-- anon gets nothing
revoke all on all tables in schema public from anon;
