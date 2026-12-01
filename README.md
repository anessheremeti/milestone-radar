# AMANET Discovery

A privacy-first, human-in-the-loop platform that finds **public conversations about life milestones** (a first home, a marriage, a new business, a growing family). AMANET's team can then decide whether a respectful, transparent conversation about life-insurance information is appropriate.

> **It runs in Synthetic Data Mode by default.** Every post is fictional and labelled `SYNTHETIC`. Live Bluesky access is implemented but **locked** until legal and platform approval is recorded. See [docs/01-feasibility-report.md](docs/01-feasibility-report.md) and [docs/03-compliance-checklist.md](docs/03-compliance-checklist.md).

What it deliberately does **not** do: automated messages, follows, likes or replies; bulk crawling; profile harvesting; inferring sensitive attributes; treating bereavement, illness, mental-health, divorce, hardship or debt as opportunities.

## Quick start (no keys needed)

```bash
npm install
npm run dev          # API on :4000, dashboard on http://localhost:5173
```

Sign in with a **demo account** (Admin, Reviewer, Analyst), open **Discovery**, click **Run discovery**, then work through the **Review queue**.

```bash
npm test             # 202 tests: integration, AI validation, safety, injection, RBAC, retention, workflow
npm run eval         # classification/safety evaluation report (FP/FN, sensitive recall)
npm run eval:drafts  # message-draft evaluation with the configured AI (guardrail pass rate, fallbacks; --show prints drafts)
npm run build        # production build of the dashboard
```

## Configuration

Copy [server/.env.example](server/.env.example) to `server/.env`. All secrets are server-side.

| Variable | Default | Notes |
|---|---|---|
| `DATA_MODE` | `synthetic` | `bluesky` refuses to start unless `LIVE_SOURCE_ENABLED=true` **and** `LIVE_SOURCE_APPROVAL_REF` is set |
| `AI_PROVIDER` | `offline` | `openai` uses Structured Outputs (`OPENAI_API_KEY`, `OPENAI_MODEL`) |
| `STORE` | `memory` | `supabase` needs `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` |
| `AUTH_MODE` | `dev` | `supabase` needs `SUPABASE_ANON_KEY`. `dev` is refused in production or with live data |

### Supabase setup
1. Create a project and run, in order: `database/migrations/0001_schema.sql`, `0002_functions.sql`, `database/policies/0003_rls.sql`, `database/seeds/0004_seed_settings.sql`.
2. Create users in Supabase Auth. Each new user gets the `analyst` role. Promote the first admin with the SQL at the end of the seed file.
3. Set `STORE=supabase` and `AUTH_MODE=supabase`. Optionally schedule `select public.purge_expired();` with pg_cron.

## How it works

1. **Search.** A reviewer runs approved phrases (English, date-filtered, capped and throttled).
2. **Normalise.** Only the URI, CID, DID, text, language and date are kept. Profile fields are dropped at the parser.
3. **Language filter.** English only for the MVP. More languages can be added to the detector later.
4. **Safety pre-gate.** Deterministic rules. Sensitive content is **excluded before any AI call**, its text is discarded, and only a one-way hash is kept.
5. **Classify.** The LLM returns strict JSON, which is validated server-side. Invalid output becomes HOLD.
6. **Safety post-gate.** The most restrictive decision wins. Prompt injection, special-category references, low confidence or ambiguity become HOLD.
   Every check (rules, AI, gate) is recorded as a **decision trace** and shown to the reviewer as *How this decision was made*, including when the gate overrode the AI. The trace holds check ids and numbers only, never post text, and a test over the whole dataset proves it always explains the final decision.
7. **Score.** For `ALLOW_REVIEW` only: confidence 30%, explicitness 25%, offering relevance 25%, context 20%. Weights are configurable.
8. **Human review.** Approve, reject or dismiss. For each person, the reply assistant suggests a public reply or a direct message based on what they wrote. Suggestions can be edited and approved.
9. **Posting (optional, off by default).** With `OUTBOUND_MODE=dry_run` or `live`, an approved **public reply** can be posted after a final confirmation, one per person, with an hourly cap, and deleted again. Direct messages are never sent from the app.

## Project layout

```
client/      React (Vite) dashboard: features/{dashboard,discovery,review,messaging}, pages/
server/      Express API: integrations/{bluesky,synthetic}, services/{safety,classification,scoring,messaging,privacy,review,discovery,audit}
shared/      constants + JSON Schemas for AI structured outputs
database/    migrations/, policies/ (RLS), seeds/ (settings + synthetic dataset)
tests/       unit/, integration/, safety/, fixtures/
docs/        01 feasibility · 02 architecture (ER diagram, API, AI contracts) · 03 compliance checklist
```

## Known limitations

- **The offline classifier is a keyword baseline.** It scores 100% on the bundled 66-case evaluation set, but its rules were written alongside that dataset, so the number overstates real-world accuracy. Re-run `npm run eval` with `AI_PROVIDER=openai` and an independent, larger labelled set before relying on any figure.
- The safety rules favour over-exclusion (for example "RIP to my old laptop" is excluded). This is intended.
- The Supabase repository and SQL have not yet been run against a live Supabase project in this environment. The in-memory store backs all automated tests.
- The live Bluesky adapter is tested against mocked HTTP. Authenticated live calls were not made, because no credentials or approval exist.
- Light theme only. English only.
