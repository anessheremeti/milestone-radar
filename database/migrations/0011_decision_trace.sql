-- Decision trace: an ordered record of every safety check behind an assessment.
-- Run once in Supabase → SQL Editor (after 0001–0010).
--
-- Each step is { stage, check, result, data? }: check ids and numbers only. The trace never
-- contains post text, so it adds no personal data; it is deleted with its candidate (cascade).
-- insert_candidate_with_assessment() (0008) fills it automatically via jsonb_populate_record.

alter table public.assessments
  add column if not exists decision_trace jsonb
  check (decision_trace is null or (jsonb_typeof(decision_trace) = 'object' and jsonb_typeof(decision_trace -> 'steps') = 'array'));

comment on column public.assessments.decision_trace is
  'Ordered safety checks (rules → AI → gate) with results. Check ids and numbers only; never post text.';
