-- 0010: posting approved PUBLIC REPLIES (the "send" button). Direct messages remain copy-only.
-- The database enforces the send rules itself, so no client path (API bug, RLS user, script) can
-- record a send that the server's checks would refuse.

alter table public.message_drafts
  add column if not exists send_rkey         text,         -- record key reserved before posting (idempotent retries)
  add column if not exists send_attempted_at timestamptz,  -- when the send was claimed (rate limiting)
  add column if not exists sent_at           timestamptz,
  add column if not exists sent_by           uuid references public.profiles (id) on delete set null,
  add column if not exists sent_uri          text,         -- at:// URI of the posted reply
  add column if not exists send_error        text,         -- last failure code (no content)
  add column if not exists retracted_at      timestamptz;

-- New statuses: sending (claimed), sent, retracted (posted, then deleted again).
alter table public.message_drafts drop constraint if exists message_drafts_status_check;
alter table public.message_drafts
  add constraint message_drafts_status_check
  check (status in ('draft', 'approved_not_sent', 'sending', 'sent', 'retracted', 'rejected'));

-- Only an approved, guardrail-clean public reply with a reserved record key can be sent.
alter table public.message_drafts drop constraint if exists message_drafts_send_rules_check;
alter table public.message_drafts
  add constraint message_drafts_send_rules_check
  check (
    status not in ('sending', 'sent', 'retracted')
    or (kind = 'public_reply' and guardrail_violations = '[]'::jsonb and approved_at is not null and send_rkey is not null)
  );

alter table public.message_drafts drop constraint if exists message_drafts_sent_fields_check;
alter table public.message_drafts
  add constraint message_drafts_sent_fields_check
  check (status not in ('sent', 'retracted') or (sent_at is not null and sent_uri is not null));

-- At most one reply per person/post that is being sent or is live. Retracted ones don't count.
create unique index if not exists message_drafts_one_live_reply_idx
  on public.message_drafts (candidate_id) where status in ('sending', 'sent');

-- Rate limiting reads recent send attempts.
create index if not exists message_drafts_send_attempted_idx
  on public.message_drafts (send_attempted_at) where send_attempted_at is not null;

-- Only the AMANET server (service_role) may set send state. Signed-in users can still edit,
-- approve and reject drafts through RLS, but cannot mark anything as sent or touch send fields.
create or replace function public.guard_draft_send_fields()
returns trigger
language plpgsql
as $$
begin
  if current_user in ('authenticated', 'anon') then
    if new.status in ('sending', 'sent', 'retracted')
       or (tg_op = 'UPDATE' and (
            old.status in ('sending', 'sent', 'retracted')
         or new.send_rkey is distinct from old.send_rkey
         or new.send_attempted_at is distinct from old.send_attempted_at
         or new.sent_at is distinct from old.sent_at
         or new.sent_by is distinct from old.sent_by
         or new.sent_uri is distinct from old.sent_uri
         or new.retracted_at is distinct from old.retracted_at))
       or (tg_op = 'INSERT' and (new.send_rkey is not null or new.sent_at is not null or new.sent_uri is not null)) then
      raise exception 'Send state can only be changed by the AMANET server' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists message_drafts_guard_send on public.message_drafts;
create trigger message_drafts_guard_send
  before insert or update on public.message_drafts
  for each row execute function public.guard_draft_send_fields();

notify pgrst, 'reload schema';
