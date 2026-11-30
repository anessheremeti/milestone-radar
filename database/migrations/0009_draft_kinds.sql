-- 0009: two kinds of suggestion per person — a public reply in their thread, or a private message.
-- Existing drafts were first-contact messages, so they default to 'direct_message'.
-- Neither is ever sent by the system (there is still no send capability or recipient column).

alter table public.message_drafts
  add column if not exists kind text not null default 'direct_message';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'message_drafts_kind_check') then
    alter table public.message_drafts
      add constraint message_drafts_kind_check check (kind in ('direct_message', 'public_reply'));
  end if;
end $$;

create index if not exists message_drafts_candidate_kind_idx on public.message_drafts (candidate_id, kind, created_at desc);

-- PostgREST caches the schema; reload so the new column is visible to the API immediately.
notify pgrst, 'reload schema';
