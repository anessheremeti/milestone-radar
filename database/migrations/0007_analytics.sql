-- Analytics: daily/weekly trends and per-phrase statistics.
-- Run once in Supabase → SQL Editor (after 0001–0006).
--
-- No new table: trends are computed from discovery_sessions.counts, which already holds aggregate
-- counts only. Runs now also write counts.by_query = { "<phrase>": { matched, processed, eligible, … } }.
-- Search phrases are not personal data, and they are already stored in discovery_sessions.params.

-- /api/analytics reads finished runs by creation time.
create index if not exists discovery_sessions_created_idx
  on public.discovery_sessions (created_at)
  where status <> 'running';
