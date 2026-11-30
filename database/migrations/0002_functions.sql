-- Helper functions, triggers, retention.

-- Role of the calling user (used by RLS policies).
create or replace function public.current_app_role()
returns public.app_role
language sql stable security definer set search_path = public
as $$
  select role from public.profiles where id = auth.uid()
$$;

-- New auth users get a least-privilege profile.
create or replace function public.handle_new_user()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  insert into public.profiles (id, email, display_name, role)
  values (new.id, new.email, split_part(new.email, '@', 1), 'analyst')
  on conflict (id) do nothing;
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Audit log is append-only.
create or replace function public.prevent_audit_mutation()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' and current_setting('app.retention_purge', true) = 'on' then
    return old; -- only the retention job may delete old audit rows
  end if;
  if tg_op = 'UPDATE' and new.actor_id is null
     and (new.action, new.entity_type, new.entity_id, new.metadata, new.created_at)
         is not distinct from (old.action, old.entity_type, old.entity_id, old.metadata, old.created_at) then
    return new; -- allow "on delete set null" when a user profile is erased
  end if;
  raise exception 'audit_events is append-only';
end;
$$;

create trigger audit_events_immutable
  before update or delete on public.audit_events
  for each row execute function public.prevent_audit_mutation();

-- Retention purge. Call from the API (/api/privacy/purge), a scheduled job, or pg_cron:
--   select cron.schedule('amanet-purge', '15 * * * *', $$select public.purge_expired()$$);
create or replace function public.purge_expired(audit_days integer default 365)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  n_candidates integer;
  n_suppressions integer;
  n_audit integer;
begin
  delete from public.candidates where expires_at <= now();
  get diagnostics n_candidates = row_count;

  delete from public.suppression_list where expires_at is not null and expires_at <= now();
  get diagnostics n_suppressions = row_count;

  perform set_config('app.retention_purge', 'on', true);
  delete from public.audit_events where created_at < now() - make_interval(days => audit_days);
  get diagnostics n_audit = row_count;
  perform set_config('app.retention_purge', 'off', true);

  return jsonb_build_object('candidates', n_candidates, 'suppressions', n_suppressions, 'audit_events', n_audit);
end;
$$;

-- Aggregate overview (counts only — excluded content does not exist to be shown).
create or replace function public.overview_stats()
returns jsonb
language sql stable security definer set search_path = public
as $$
  select jsonb_build_object(
    'sessions',              (select count(*) from discovery_sessions),
    'processed',             (select coalesce(sum((counts->>'processed')::int), 0) from discovery_sessions),
    'filtered_language',     (select coalesce(sum((counts->>'filtered_language')::int), 0) from discovery_sessions),
    'excluded_sensitive',    (select coalesce(sum((counts->>'excluded_sensitive')::int), 0) from discovery_sessions),
    'excluded_not_relevant', (select coalesce(sum((counts->>'excluded_not_relevant')::int), 0) from discovery_sessions),
    'eligible',              (select count(*) from assessments where classification = 'ALLOW_REVIEW'),
    'on_hold',               (select count(*) from assessments where classification = 'HOLD'),
    'reviewed',              (select count(*) from candidates where review_status <> 'pending'),
    'eligible_by_category',  (select coalesce(jsonb_object_agg(event_category, n), '{}'::jsonb)
                                from (select event_category, count(*) n from assessments
                                      where classification = 'ALLOW_REVIEW' group by event_category) t)
  )
$$;

revoke execute on function public.purge_expired(integer) from public, anon, authenticated;
revoke execute on function public.overview_stats() from public, anon;
