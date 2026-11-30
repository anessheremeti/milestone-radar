-- AMANET Discovery — core schema (PostgreSQL / Supabase).
-- Principles: data minimisation, purpose limitation, storage limitation.
--  * EXCLUDED content is never stored (no table can hold it): assessments only allow ALLOW_REVIEW | HOLD.
--  * No profile data (handle, display name, avatar, bio, follower counts) is stored anywhere.
--  * Every candidate row has a mandatory expiry; purge_expired() enforces it.
--  * There is no "sent" state for messages: the system cannot send.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- roles & users
create type public.app_role as enum ('admin', 'reviewer', 'analyst');

create table public.profiles (
  id           uuid primary key references auth.users (id) on delete cascade,
  email        text not null,
  display_name text,
  role         public.app_role not null default 'analyst', -- least privilege by default
  created_at   timestamptz not null default now()
);

-- ---------------------------------------------------------------- configuration
create table public.app_settings (
  id         smallint primary key default 1 check (id = 1), -- singleton
  settings   jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles (id) on delete set null
);

create table public.search_configs (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (char_length(name) between 1 and 80),
  queries    text[] not null check (cardinality(queries) between 1 and 10),
  language   text not null default 'en' check (language ~ '^[a-z]{2,3}$'),
  since      date,
  until      date,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- discovery
create table public.discovery_sessions (
  id           uuid primary key default gen_random_uuid(),
  source       text not null check (source in ('synthetic', 'bluesky')),
  is_synthetic boolean not null,
  status       text not null check (status in ('running', 'completed', 'failed')),
  params       jsonb not null,               -- queries, language, date filters (no personal data)
  counts       jsonb not null default '{}',  -- aggregate counts only (fetched, excluded_sensitive, …)
  error_code   text,
  started_by   uuid references public.profiles (id) on delete set null,
  created_at   timestamptz not null default now(),
  completed_at timestamptz
);

-- Source content reference (what the platform said). Minimal by design.
create table public.candidates (
  id              uuid primary key default gen_random_uuid(),
  session_id      uuid references public.discovery_sessions (id) on delete set null,
  source          text not null check (source in ('synthetic', 'bluesky')),
  source_uri      text not null unique,    -- at:// URI or synthetic://
  source_cid      text,
  author_ref      text not null,           -- DID: required to honour erasure/objection requests
  post_url        text,
  excerpt         text check (char_length(excerpt) <= 280), -- redacted (emails, phones, links, mentions)
  language        text not null,
  post_created_at timestamptz,
  is_synthetic    boolean not null,
  review_status   text not null default 'pending' check (review_status in ('pending', 'approved', 'rejected', 'dismissed')),
  reviewed_by     uuid references public.profiles (id) on delete set null,
  reviewed_at     timestamptz,
  expires_at      timestamptz not null,
  created_at      timestamptz not null default now(),
  check ((source = 'synthetic') = is_synthetic)
);
create index candidates_author_idx on public.candidates (author_ref);
create index candidates_expires_idx on public.candidates (expires_at);
create index candidates_review_idx on public.candidates (review_status);

-- AI + deterministic rule output (what the system inferred). Kept separate from source content.
create table public.assessments (
  id                          uuid primary key default gen_random_uuid(),
  candidate_id                uuid not null unique references public.candidates (id) on delete cascade,
  classification              text not null check (classification in ('ALLOW_REVIEW', 'HOLD')), -- EXCLUDE is never persisted
  event_category              text not null check (event_category in (
                                'home_purchase', 'marriage', 'new_business', 'new_family_responsibilities',
                                'other_life_transition', 'not_relevant')),  -- sensitive categories cannot be stored
  confidence                  numeric(4, 3) check (confidence between 0 and 1),
  explicitness                numeric(4, 3) check (explicitness between 0 and 1),
  context_sufficiency         numeric(4, 3) check (context_sufficiency between 0 and 1),
  reasoning_summary           text check (char_length(reasoning_summary) <= 300), -- AI-generated, labelled as such in UI
  safety_flags                text[] not null default '{}',
  decision_reasons            text[] not null default '{}',
  model                       text not null,
  prompt_version              text not null,
  rules_version               text not null,
  relevance_score             smallint check (relevance_score between 0 and 100),
  score_breakdown             jsonb,
  scoring_version             text,
  message_generation_allowed  boolean not null default false,
  created_at                  timestamptz not null default now(),
  -- Hard gates expressed as constraints:
  check (relevance_score is null or classification = 'ALLOW_REVIEW'),
  check (not message_generation_allowed or classification = 'ALLOW_REVIEW')
);

-- ---------------------------------------------------------------- human workflow
create table public.review_decisions (
  id           uuid primary key default gen_random_uuid(),
  candidate_id uuid not null references public.candidates (id) on delete cascade,
  decision     text not null check (decision in ('approved', 'rejected', 'dismissed', 'reopened')),
  note         text check (char_length(note) <= 500),
  decided_by   uuid references public.profiles (id) on delete set null,
  created_at   timestamptz not null default now()
);
create index review_decisions_candidate_idx on public.review_decisions (candidate_id);

create table public.message_drafts (
  id                   uuid primary key default gen_random_uuid(),
  candidate_id         uuid not null references public.candidates (id) on delete cascade,
  text                 text not null check (char_length(text) <= 900),
  status               text not null default 'draft' check (status in ('draft', 'approved_not_sent', 'rejected')),
  generator            text not null,     -- e.g. openai:gpt-4o-mini | template-v1
  prompt_version       text not null,
  guardrail_violations jsonb not null default '[]',
  edited_by_human      boolean not null default false,
  created_by           uuid references public.profiles (id) on delete set null,
  approved_by          uuid references public.profiles (id) on delete set null,
  approved_at          timestamptz,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  check (status <> 'approved_not_sent' or guardrail_violations = '[]'::jsonb)
  -- intentionally no sent_at / recipient columns: the system has no outbound capability
);
create index message_drafts_candidate_idx on public.message_drafts (candidate_id);

-- ---------------------------------------------------------------- privacy
-- One-way hashes only. Prevents re-processing of excluded posts and honours objections.
create table public.suppression_list (
  ref_hash   text primary key check (ref_hash ~ '^[0-9a-f]{64}$'),
  kind       text not null check (kind in ('excluded_post', 'author_objection')),
  expires_at timestamptz,               -- null = indefinite (objections)
  created_at timestamptz not null default now()
);

-- Append-only audit trail. Never contains post text, excerpts or drafts.
create table public.audit_events (
  id          bigint generated always as identity primary key,
  actor_id    uuid references public.profiles (id) on delete set null,
  action      text not null,
  entity_type text,
  entity_id   text,
  metadata    jsonb not null default '{}',
  created_at  timestamptz not null default now()
);
create index audit_events_created_idx on public.audit_events (created_at);
