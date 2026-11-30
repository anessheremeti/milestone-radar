-- Atomic candidate + assessment insert.
-- Before: two separate inserts; if the server stopped between them, a candidate without an
-- assessment was left behind (and the review queue crashed on it). A function body runs in a
-- single transaction, so now either both rows are written or neither is.
-- Run once in Supabase → SQL Editor (after 0001–0007).

create or replace function public.insert_candidate_with_assessment(candidate jsonb, assessment jsonb)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  c public.candidates;
  a public.assessments;
begin
  insert into public.candidates
    select * from jsonb_populate_record(null::public.candidates,
      candidate || jsonb_build_object('id', coalesce(candidate->>'id', gen_random_uuid()::text), 'created_at', now()))
  returning * into c;

  insert into public.assessments
    select * from jsonb_populate_record(null::public.assessments,
      assessment || jsonb_build_object('id', gen_random_uuid(), 'candidate_id', c.id, 'created_at', now()))
  returning * into a;

  return to_jsonb(c) || jsonb_build_object('assessment', to_jsonb(a));
end;
$$;

revoke execute on function public.insert_candidate_with_assessment(jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.insert_candidate_with_assessment(jsonb, jsonb) to service_role;

-- One-off cleanup of rows left behind by interrupted runs before this fix.
delete from public.candidates c
where not exists (select 1 from public.assessments a where a.candidate_id = c.id);
