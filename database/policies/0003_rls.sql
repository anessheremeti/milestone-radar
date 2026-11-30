-- Row Level Security. Apply after migrations/0001 and 0002.
--
-- Architecture note: the Express API uses the service-role key (bypasses RLS) and enforces RBAC
-- itself. RLS is DEFENCE IN DEPTH: if the anon key or a user JWT is used directly against
-- PostgREST, these policies restrict what can be read or changed. The anon role gets nothing.

alter table public.profiles           enable row level security;
alter table public.app_settings       enable row level security;
alter table public.search_configs     enable row level security;
alter table public.discovery_sessions enable row level security;
alter table public.candidates         enable row level security;
alter table public.assessments        enable row level security;
alter table public.review_decisions   enable row level security;
alter table public.message_drafts     enable row level security;
alter table public.suppression_list   enable row level security;
alter table public.audit_events       enable row level security;

revoke all on all tables in schema public from anon;

-- profiles: users see themselves; admins see and manage everyone.
create policy profiles_select on public.profiles for select to authenticated
  using (id = auth.uid() or public.current_app_role() = 'admin');
create policy profiles_admin_update on public.profiles for update to authenticated
  using (public.current_app_role() = 'admin') with check (public.current_app_role() = 'admin');

-- settings: readable by staff, writable by admins.
create policy settings_select on public.app_settings for select to authenticated
  using (public.current_app_role() is not null);
create policy settings_admin_write on public.app_settings for update to authenticated
  using (public.current_app_role() = 'admin') with check (public.current_app_role() = 'admin');

-- search configs: staff read; reviewers/admins manage.
create policy search_configs_select on public.search_configs for select to authenticated
  using (public.current_app_role() is not null);
create policy search_configs_insert on public.search_configs for insert to authenticated
  with check (public.current_app_role() in ('admin', 'reviewer') and created_by = auth.uid());
create policy search_configs_delete on public.search_configs for delete to authenticated
  using (public.current_app_role() in ('admin', 'reviewer'));

-- discovery sessions: read-only for staff (written by the server only).
create policy sessions_select on public.discovery_sessions for select to authenticated
  using (public.current_app_role() is not null);

-- candidates & assessments: staff read; only reviewers/admins may change review status.
create policy candidates_select on public.candidates for select to authenticated
  using (public.current_app_role() is not null);
create policy candidates_review_update on public.candidates for update to authenticated
  using (public.current_app_role() in ('admin', 'reviewer'))
  with check (public.current_app_role() in ('admin', 'reviewer'));
create policy assessments_select on public.assessments for select to authenticated
  using (public.current_app_role() is not null);

-- review decisions: staff read; reviewers/admins insert as themselves; immutable afterwards.
create policy reviews_select on public.review_decisions for select to authenticated
  using (public.current_app_role() is not null);
create policy reviews_insert on public.review_decisions for insert to authenticated
  with check (public.current_app_role() in ('admin', 'reviewer') and decided_by = auth.uid());

-- message drafts: reviewers/admins only (analysts never see draft text).
create policy drafts_select on public.message_drafts for select to authenticated
  using (public.current_app_role() in ('admin', 'reviewer'));
create policy drafts_insert on public.message_drafts for insert to authenticated
  with check (public.current_app_role() in ('admin', 'reviewer') and created_by = auth.uid());
create policy drafts_update on public.message_drafts for update to authenticated
  using (public.current_app_role() in ('admin', 'reviewer'))
  with check (public.current_app_role() in ('admin', 'reviewer'));

-- suppression list: no client policies at all → server (service role) only.

-- audit: admins read; nobody writes from the client.
create policy audit_select on public.audit_events for select to authenticated
  using (public.current_app_role() = 'admin');
