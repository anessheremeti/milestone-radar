# AMANET Discovery: Phase 2 Architecture

This document covers the architecture: component layout, data model, API, AI contracts, and the safety and privacy design. Read it after [01-feasibility-report.md](01-feasibility-report.md).

## 1. Components

```mermaid
flowchart LR
  subgraph Browser
    UI[React dashboard<br/>Overview · Discovery · Review · Messages · Settings]
  end
  subgraph Server[Express API: all secrets live here]
    AUTH[authN + RBAC<br/>Supabase JWT / dev demo]
    PIPE[Discovery pipeline]
    SAFE[Safety gate<br/>rules pre + post]
    CLS[Classifier<br/>OpenAI · offline]
    SCORE[Scoring]
    MSG[Draft generator<br/>+ guardrails]
    REV[Review workflow]
    PRIV[Privacy: redaction,<br/>retention, erasure]
    AUD[Audit]
  end
  subgraph Sources[SourceProvider interface]
    SYN[Synthetic provider<br/>default]
    BSKY[Bluesky provider<br/>locked until approval]
  end
  DB[(Supabase Postgres<br/>RLS · or in-memory)]
  LLM[(LLM provider)]

  UI -- REST /api --> AUTH --> PIPE & REV & PRIV
  PIPE --> SYN & BSKY
  PIPE --> SAFE --> CLS --> LLM
  CLS --> SAFE --> SCORE
  REV --> MSG --> LLM
  PIPE & REV & PRIV & AUD --> DB
```

Folder layout:

| Path | Responsibility |
|---|---|
| `shared/constants`, `shared/schemas` | Event taxonomy, roles and statuses. JSON Schemas for AI structured outputs |
| `server/src/integrations/bluesky` | XRPC client (auth, throttle, retry, validation) and adapter (normalisation, label filtering) |
| `server/src/integrations/synthetic` | Synthetic provider. Same interface as Bluesky |
| `server/src/services/safety` | Deterministic rules (`rules.js`) and the most-restrictive-wins gate (`gate.js`) |
| `server/src/services/classification` | Versioned prompt, OpenAI and offline providers, output validation |
| `server/src/services/scoring` | Transparent weighted score (ALLOW_REVIEW only) |
| `server/src/services/messaging` | Versioned draft prompt, templates, guardrails |
| `server/src/services/discovery` | Pipeline orchestration and language detection |
| `server/src/services/review`, `privacy`, `audit` | Human workflow, retention and erasure, audit trail |
| `server/src/routes/*.routes.js` | One router per domain: path, required role, `validate()` of body/query (zod) |
| `server/src/controllers/*.controller.js` | Thin HTTP adapters: `req.valid` → service → status code + JSON |
| `server/src/services/{discovery,candidates,review,monitoring,searchConfigs,admin,privacy,auth,system}` | Use cases: business rules and audit logging. Controllers hold none |
| `server/src/app.js` | Composition root: the only place that picks implementations; everything injectable for tests |
| `server/src/repositories` | `memoryStore` (dev/tests) and `supabaseStore`, which share one interface, enforced by `tests/unit/repository-contract.test.js` |
| `database/migrations`, `policies`, `seeds` | SQL schema, RLS, seed settings, synthetic dataset |
| `client/src/features/*` | Dashboard, discovery, review, messaging |
| `tests/unit`, `integration`, `safety` | Test suites (`npm test`) |

**Adding a new authorised source** means implementing `{ id, label, isSynthetic, search(params) → { items: NormalizedPost[], stats }, getContext(uri) }` and registering it in `app.js`. Classification, safety, scoring and review do not change.

## 2. Data model (ER diagram)

```mermaid
erDiagram
  profiles ||--o{ search_configs : creates
  profiles ||--o{ discovery_sessions : starts
  discovery_sessions ||--o{ candidates : produces
  candidates ||--|| assessments : "AI + rules output"
  candidates ||--o{ review_decisions : "human history"
  candidates ||--o{ message_drafts : "drafts (never sent)"
  profiles ||--o{ review_decisions : decides
  profiles ||--o{ audit_events : acts

  profiles { uuid id PK "auth.users" text email app_role role }
  app_settings { smallint id PK "singleton" jsonb settings }
  search_configs { uuid id PK text name "text[] queries" text language date since date until }
  discovery_sessions { uuid id PK text source bool is_synthetic text status jsonb params "jsonb counts (aggregates only)" }
  candidates { uuid id PK text source_uri UK text author_ref "DID, for erasure" text post_url "text excerpt (redacted, <=280)" text review_status timestamptz expires_at "NOT NULL" }
  assessments { uuid id PK uuid candidate_id FK "classification ALLOW_REVIEW or HOLD" text event_category "eligible or not_relevant only" numeric confidence smallint relevance_score text model text rules_version bool message_generation_allowed }
  review_decisions { uuid id PK text decision text note uuid decided_by }
  message_drafts { uuid id PK text text "status draft, approved_not_sent, rejected" jsonb guardrail_violations bool edited_by_human }
  suppression_list { text ref_hash PK "sha-256 only" text kind timestamptz expires_at }
  audit_events { bigint id PK text action text entity_type jsonb metadata "no content" }
```

Design choices, and why:
- **EXCLUDE cannot be stored.** `assessments.classification` only accepts `ALLOW_REVIEW` or `HOLD`, and `event_category` only accepts eligible categories or `not_relevant`. Even a bug cannot persist a bereavement post.
- **Hard gates are database constraints too:** `relevance_score IS NULL OR classification='ALLOW_REVIEW'`, `NOT message_generation_allowed OR classification='ALLOW_REVIEW'`, and `approved_not_sent` requires no guardrail violations.
- **Source and inference are separated.** `candidates` holds what the platform said. `assessments` holds what the system inferred, labelled with model, prompt and rules versions.
- **No profile table for authors.** Only the DID is kept, because it is needed to act on erasure and objection requests.
- **Messages have no `sent_at` or recipient columns.** The schema cannot represent a sent message.
- **Suppression uses one-way hashes.** It prevents re-processing excluded posts (90 days by default) and enforces objections indefinitely.
- **The audit log is append-only.** A trigger blocks update and delete, except for the retention purge and `ON DELETE SET NULL` when a staff profile is erased.

## 3. REST API

All endpoints are under `/api` and use JSON. Roles are cumulative: analyst < reviewer < admin.

| Method & path | Role | Purpose |
|---|---|---|
| `GET /health` | public | Liveness |
| `GET /auth/config`, `POST /auth/login`, `POST /auth/refresh` | public | Auth mode, Supabase password login, refresh |
| `GET /auth/me` | any | Current user and role |
| `GET /overview` | analyst | Aggregate counts |
| `GET /analytics?interval=day\|week&days=7..365&tz=<IANA>` | analyst | Daily or weekly outcome trends, totals vs the previous period, and per-phrase stats. Built from run counts only (`discovery_sessions.counts.by_query`), so it covers excluded posts without storing them |
| `GET /integrations/status` | analyst | Non-secret configuration view |
| `GET/POST /search-configs`, `DELETE /search-configs/:id` | analyst / reviewer | Saved searches |
| `POST /discovery/runs` | reviewer | Run the pipeline `{queries[], language:'en', since?, until?, maxResults?}` |
| `GET /discovery/runs[/:id]` | analyst | Search history |
| `GET /candidates?classification=&status=&session=` | analyst | Review queue |
| `GET /candidates/:id` | analyst | Detail, history and drafts (drafts visible to reviewer and up only) |
| `GET /candidates/:id/context` | reviewer | On-demand existence and context check. Not stored |
| `POST /candidates/:id/review` | reviewer | `{decision: approved, rejected, dismissed or pending, note?}` |
| `POST /candidates/:id/drafts` | reviewer | Suggest a `public_reply` or `direct_message` from the post (ALLOW_REVIEW only) |
| `PATCH /drafts/:id`, `POST /drafts/:id/approve`, `/reject` | reviewer | Edit (re-runs the guardrails), approve as `approved_not_sent`, reject |
| `GET /settings` · `PUT /settings` | analyst · admin | Weights, thresholds, retention, brand |
| `GET /users` · `PATCH /users/:id/role` | admin | Role management |
| `POST /privacy/erasure` · `POST /privacy/purge` · `GET /audit` | admin | Data-subject requests, retention, audit |

| `POST /drafts/:id/send` · `/retract` (body `{ "confirm": true }`) | reviewer | Post an approved **public reply** to Bluesky / delete it again |
| `GET /outbound/status` | analyst | Outbound mode and remaining hourly sends |

**Outbound is limited to public replies** (`OUTBOUND_MODE=off|dry_run|live`, default `off`). Direct messages have no send
endpoint. A send is a guarded state machine (`approved_not_sent → sending → sent → retracted`):
- everything is re-checked at send time: eligibility, candidate approval, guardrails for the kind, author objections;
- one explicit confirmation per reply, a reviewer or admin only, and an hourly cap (`OUTBOUND_MAX_PER_HOUR`);
- no double posting: an atomic status claim, a partial unique index (one live reply per person), and a reserved
  TID record key that makes retries idempotent at Bluesky;
- the reply is threaded correctly, threadgates are respected, every send is audited (metadata only), and every
  post can be undone.

The database enforces the same rules (migration 0010): status and check constraints, plus a trigger that lets
only the server change send state.

## 4. AI contracts

- **Classification:** [shared/schemas/classification.schema.json](../shared/schemas/classification.schema.json), sent as OpenAI `response_format: json_schema, strict: true`, `temperature: 0`. The fields extend the brief's example with `explicitness`, `context_sufficiency`, `sensitive_signals[]` and `contains_instructions`. `requires_human_review` and `message_generation_allowed` are **not requested from the model**. The backend computes them.
- **Backend validation:** [server/src/validators/ai.js](../server/src/validators/ai.js). This is a strict zod mirror: unknown keys, out-of-range numbers and unknown enums are rejected. Invalid output or a refusal becomes `HOLD`.
- **Prompts** are versioned modules separate from logic: [classify.v1.js](../server/src/services/classification/prompts/classify.v1.js) and [draft.v1.js](../server/src/services/messaging/prompts/draft.v1.js).
- **Data sent to the provider:** classification sends **only the post text**. Drafting sends **only the generic event label**, never the post or any identifier.

## 5. Safety and privacy architecture

```
post text ──► language filter ──► PRE-GATE (rules) ──EXCLUDE──► discard text, hash URI, count
                                     │ flags: injection, special-category, fiction, minor
                                     ▼
                                 LLM classify ──► schema validation ──(invalid)──► HOLD
                                     ▼
                                POST-GATE: final = max_severity(rules, model, confidence<min,
                                           injection→HOLD, special-category→HOLD, non-eligible→HOLD)
                                     ▼
                        ALLOW_REVIEW → score → store (redacted excerpt, TTL 14d)
                        HOLD         → store (redacted excerpt, TTL 3d), no score, no drafts
```

1. **Prompt injection:** posts are JSON-encoded inside a `<post_json>` data block. The system prompt declares them untrusted. Deterministic detectors force `HOLD`, and a fully hijacked model still cannot produce `ALLOW_REVIEW` (tested).
2. **Sensitive data never reaches the AI** when the rules catch it. Over-exclusion is accepted by design: "RIP to my old laptop" is excluded.
3. **Special-category references** (religion, sexuality, immigration status…) are never inferred. Their presence forces `HOLD`, so the system never targets on them.
4. **Logs** go through a redacting logger: keys such as `text`, `excerpt`, `message`, `token` and `password` are replaced. The audit log stores actions only, and an erasure is logged without the subject's identifier.
5. **Retention** is enforced with mandatory `expires_at`, an hourly purge, and the `purge_expired()` SQL function (schedule it with pg_cron in production).
6. **Decision trace (explainability).** The gate records every check as it runs, as `assessments.decision_trace` (migration 0011): `{ version, steps[], ai_recommendation, final, overridden }`. Each step is `{ stage: rules|ai|gate, check, result: pass|flag|hold|exclude|info|skipped, data? }`. Wording lives in the UI, so stored traces stay stable when labels change.
   - **Complete:** a test over the whole synthetic dataset asserts that the strictest step always equals the final decision, so the trace can never show a decision it does not explain. A mutation check confirms the test fails if the gate stops recording a hold.
   - **Private:** steps hold check ids and numbers only (for example `{ value: 0.62, threshold: 0.7 }`), never post text. A test asserts that no word from any post appears in its trace. Excluded posts are never stored, so their traces are never stored either.
   - **Shown to reviewers** as *How this decision was made*: AI recommendation → gate decision (highlighted when the gate overrode the AI), then the checks per stage. Candidates assessed before tracing existed show their recorded reasons, labelled as such.

## 6. Authentication and RLS

- The browser never holds database credentials. It talks only to the API. In Supabase mode, the API proxies password login (anon key) and verifies each bearer token with `auth.getUser`. The role comes from `profiles`.
- The API uses the service-role key **server-side only** and enforces RBAC in middleware. The RLS policies in [database/policies/0003_rls.sql](../database/policies/0003_rls.sql) are defence in depth for direct PostgREST access: `anon` gets nothing, analysts are read-only and cannot see drafts, the suppression list is server-only, and the audit log is admin-read-only.
- New sign-ups get the `analyst` role. Admins promote users explicitly.
