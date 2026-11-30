# AMANET Discovery — Phase 1 Technical Feasibility Report

**Status:** Complete · **Date:** 2026-11-28 · **Scope:** Bluesky (AT Protocol) as the first source for the AMANET life-event discovery MVP.

> **Bottom line.** The workflow is *technically* feasible with official, authenticated Bluesky APIs and a low-volume, human-driven search pattern. It does **not** need scraping. However, Bluesky's published policies neither grant nor forbid commercial prospecting with API data, and data-protection law (Kosovo Law No. 06/L-082, and the GDPR where it applies) imposes duties that a social-listening-for-sales tool must satisfy *before* it touches real people's data. **The MVP therefore ships in Synthetic Data Mode by default.** The live Bluesky adapter is built and tested, but it stays locked behind explicit configuration flags until legal approval and platform clarification exist.

---

## 0. How this was researched

| Method | What |
|---|---|
| Live probes (2026-11-28) | Unauthenticated `GET` requests to `public.api.bsky.app` and `api.bsky.app` for `searchPosts`, `getProfile`, `getAuthorFeed`, `getPostThread`. Only status codes and response *shapes* were recorded. No post text or user identifiers were kept. |
| Official docs (source) | `bluesky-social/bsky-docs` repo: *API Hosts and Auth*, *Rate Limits*, *Developer Guidelines*, *Moderation* (labels). The rendered docs.bsky.app site now redirects (308) to client-rendered pages, so the Markdown sources were read instead. |
| Lexicon (API contract) | `bluesky-social/atproto` → `packages/api/lexicons/app/bsky/feed/searchPosts.json` (and `searchPostsV2.json`). |
| Protocol spec | https://atproto.com/specs/xrpc |
| Policies | Bluesky Terms of Service (updated 14 Aug 2025), Privacy Policy (14 Aug 2025), Community Guidelines (19 Sep 2025), Bluesky protocol-services blog. |
| Law | Kosovo Law No. 06/L-082 on Protection of Personal Data (in force 2019; regulator: Information and Privacy Agency, AIP). GDPR principles. Legal points below are an engineering summary. **They are not legal advice.** |

---

## 1. Which official endpoints fit the discovery workflow?

| Endpoint | Purpose in AMANET | Decision |
|---|---|---|
| `app.bsky.feed.searchPosts` | Keyword discovery of public posts (e.g. `"closed on our first house"`) | **Use**. This is the core of discovery. |
| `app.bsky.feed.getPostThread` | Show a reviewer the immediate context (parent post) **on demand**, and check that a post still exists (not deleted) before any human action | **Use, on demand only**. Nothing is stored. |
| `app.bsky.actor.getProfile` | Profile details (bio, follower counts, avatar…) | **Do not use**. Not needed. Fetching it would mean collecting profile data, against data minimisation. |
| `app.bsky.feed.getAuthorFeed` | An individual's full post history | **Do not use**. Pulling a person's timeline to assess them amounts to profiling an individual, which is out of proportion to the purpose. |
| `com.atproto.server.createSession` / `refreshSession` | App-password session for authenticated reads | **Use** (or OAuth later, which is the protocol's preferred scheme). |
| `chat.bsky.*` (DMs), `createRecord` (follows/likes/replies) | Outreach / engagement | **Never used.** The Developer Guidelines classify automated or bulk interactions, explicitly including messages, follows, likes and replies, as spam. |
| Firehose `com.atproto.sync.subscribeRepos` | Whole-network stream | **Do not use**. It would turn a targeted search tool into bulk harvesting. |

## 2. Which endpoints work without authentication? (verified 2026-11-28)

| Request | `public.api.bsky.app` | `api.bsky.app` |
|---|---|---|
| `actor.getProfile` | 200 | 200 |
| `feed.getAuthorFeed` | 200 | 200 |
| `feed.getPostThread` | 200 | 200 |
| `feed.searchPosts` (first page) | **403 Forbidden** (HTML error page) | 200 |
| `feed.searchPosts` with `cursor` (page 2+) | 403 | **403 Forbidden** |

Notes:
- The lexicon itself warns: *"this API endpoint may require authentication (eg, not public) for some service providers and implementations."*
- *API Hosts and Auth* says the direct AppView hosts "do not support authentication", and that `public.api.bsky.app` is the cached host intended for "public web" use cases. It also says authenticated clients should send requests via their PDS, which proxies to the AppView.
- **Conclusion:** treat `searchPosts` as **authentication-required**. Relying on the unauthenticated first page of `api.bsky.app` would mean depending on undocumented, already-restricted behaviour. The adapter authenticates against a PDS (default entryway `https://bsky.social`) with an **app password** belonging to a dedicated AMANET account, and the PDS proxies to the AppView.

## 3. Can `searchPosts` be used for keyword discovery?

**Yes**, within documented limits. Parameters from the lexicon:

| Param | Type / limits | Use in AMANET |
|---|---|---|
| `q` (**required**) | string. "syntax… unspecified, but Lucene query syntax is recommended" | Phrase queries, e.g. `"first home"` |
| `sort` | `top` \| `latest` (default `latest`) | `latest` |
| `since` / `until` | datetime or `YYYY-MM-DD`. Filters on `sortAt`, which "may not match `createdAt`" | Date filters in the Discovery UI |
| `lang` | language code; "server may override language detection" | `en`. Language is re-checked client-side |
| `author`, `mentions`, `domain`, `url`, `tag[]` | filters | **Not used.** No targeting of specific individuals |
| `limit` | integer 1–100, default 25 (101 → `400 InvalidRequest`, verified) | ≤ 50 |
| `cursor` | "may not necessarily allow scrolling through entire result set" | ≤ 5 pages per run (configurable) |

Response: `{ posts: postView[], cursor?, hitsTotal? }`. `hitsTotal` "may be rounded/truncated". The observed value was 10000 for a common phrase. Errors: `BadQueryString`.

A `searchPostsV2` lexicon (arrays of languages/hashtags, `allTime`, exclusions) now exists in the atproto repo. It is **not** relied upon until it is documented as generally available.

### Example request (authenticated, via PDS)

```http
POST https://bsky.social/xrpc/com.atproto.server.createSession
Content-Type: application/json

{ "identifier": "amanet-research.bsky.social", "password": "<APP PASSWORD from env>" }
```

```http
GET https://bsky.social/xrpc/app.bsky.feed.searchPosts?q=%22first%20home%22&lang=en&sort=latest&since=2026-11-01&limit=50
Authorization: Bearer <accessJwt>
```

### Example response (structure only, values are placeholders)

```json
{
  "cursor": "eyJzIjpb…",
  "hitsTotal": 10000,
  "posts": [
    {
      "uri": "at://did:plc:EXAMPLE/app.bsky.feed.post/3kEXAMPLE",
      "cid": "bafyrei…",
      "author": { "did": "did:plc:EXAMPLE", "handle": "…", "displayName": "…", "avatar": "…", "labels": [], "createdAt": "…" },
      "record": { "$type": "app.bsky.feed.post", "text": "…", "langs": ["en"], "createdAt": "2026-11-20T10:00:00Z", "facets": [] },
      "replyCount": 0, "repostCount": 0, "likeCount": 0, "quoteCount": 0, "bookmarkCount": 0,
      "indexedAt": "…",
      "labels": []
    }
  ]
}
```

**What AMANET keeps after normalisation:** `uri`, `cid`, `author.did` (the stable identifier is needed to honour deletion and objection requests), `record.text` (held in memory only until the safety gate runs), `record.langs`, `record.createdAt`. **Everything else is dropped**: handle, display name, avatar, counts and facets. The public link is built from the DID (`https://bsky.app/profile/<did>/post/<rkey>`), so the handle is not needed.

Posts are dropped at ingestion when the author or the post carries the `!no-unauthenticated` self-label. The label "makes the content inaccessible to logged-out users in applications which respect the label." It is a clear signal of reduced-visibility intent. Posts carrying `!hide` / `!warn` moderation labels are dropped too.

## 4. Rate limits and pagination

From *Rate Limits* (bsky-docs):
- **PDS / entryway (authenticated path):** overall API requests **3,000 per 5 minutes per IP**. `createSession` **30 per 5 min and 300 per day per account**. This is why the adapter caches and refreshes sessions instead of logging in on each run.
- **AppView direct hosts:** "generous rate-limits. Please contact us if you encounter rate-limiting". No numbers are published, and no rate-limit headers were observed on unauthenticated AppView responses.
- **Signalling:** services *may* return IETF `RateLimit-*` headers. Crossing a limit returns **HTTP 429**, optionally with `Retry-After` (XRPC spec). The XRPC spec asks clients for "timeouts, limited retries, and randomized exponential backoff" and to be "robust to non-JSON error responses" (the 403 above was an HTML page).
- **Content write limits** (5,000 points/hour) are irrelevant. AMANET performs **no writes**.

AMANET's client stays far below every limit by design: a token-bucket limiter at 1 request/second by default, a hard cap of 5 pages × 50 posts per discovery run, at most 3 retries on 429/5xx with jittered backoff that honours `Retry-After`, no retry on other 4xx, and a 10 s timeout per request. **Rate limits are never circumvented** (no IP rotation, no parallel accounts).

Pagination: cursor-based, opaque, and documented as possibly incomplete. The tool is built for a "recent relevant conversations" workflow, not exhaustive collection.

## 5. Commercial-use restrictions

What the published texts say (quoted):
- **Developer Guidelines:** developers "must adhere to the Bluesky Developer Guidelines in order to communicate with Bluesky services". **"Don't spam"** includes *"Generating automated or bulk interactions, including any that would cause a notification to a user like a message, follow, like or reply."* Also: "All services must have a method for deleting content a user has requested to be deleted", reasonable security measures, public contact information, and records of violation reports. Failure "may result in suspension of access".
- **Community Guidelines:** "Do not post undisclosed commercial content… without clearly identifying its commercial nature". "Do not send spam". "Do not attempt to… bypass, abuse, or disrupt Bluesky's systems… APIs, rate limits".
- **Terms of Service / Privacy Policy:** these govern Bluesky's own processing ("We will never sell your Content without getting your permission first"; no targeted-advertising sales). They **do not address** third-party commercial use, lead generation, or prospecting with API data, either to permit or to forbid it.

**Assessment:** there is **no written permission** for commercial prospecting. Technical availability ≠ permission. Until AMANET obtains (a) written clarification from Bluesky (developer/partnership contact) and (b) sign-off from legal counsel, **live Bluesky mode must not be used for prospecting**. The MVP enforces this: live mode refuses to start unless `LIVE_SOURCE_ENABLED=true` **and** a recorded compliance approval reference (`LIVE_SOURCE_APPROVAL_REF`) is configured.

## 6. Can data be stored, cached, and sent to an external AI provider?

- **Bluesky:** no published third-party caching or retention limit. There is an explicit duty to support deletion requests, and Bluesky notifies "other services and Developer Applications" of account deletions. Design consequence: **short retention** (default 14 days for candidates, 3 days for HOLD excerpts, configurable), deletion/objection handling by author DID, and a re-check that the post still exists (via `getPostThread`) before a reviewer acts.
- **Data protection:** storing and AI-processing identifiable people's posts is "processing of personal data". It needs a **legal basis**, most plausibly legitimate interests, which requires a documented balancing test. Transparency duties also apply when data is not obtained from the person (GDPR Art. 14 analogue), the right to object to direct marketing is absolute, and data minimisation and storage limitation apply throughout.
- **AI provider:** the provider becomes a **processor**. This needs a data processing agreement, and an assessment of the international transfer (US-based providers) under the Kosovo law's transfer rules. API inputs should be sent **without author identifiers**: AMANET sends only the post text. Check the provider's current retention and zero-data-retention options (OpenAI's published API policy states API data is not used for training by default; confirm this contractually).
- **Sensitive data:** posts revealing health, bereavement, mental health or financial distress can be special-category or otherwise high-risk data. AMANET **discards these before the LLM is ever called** when the deterministic gate catches them. If only the LLM flags them, the text is discarded immediately after classification. Only an aggregate count and a one-way hash of the post URI (for de-duplication) are kept, with an expiry.

## 7. Can it be implemented without unauthorised scraping?

**Yes.** The design uses only documented XRPC endpoints, authenticated as a declared AMANET account, at very low request rates. Searches are triggered by humans and use a short list of approved phrases. There is no HTML scraping, firehose ingestion, profile harvesting, follower-graph crawling, writes or messages.

## 8. What must be mocked until authorisation is obtained?

| Component | MVP state |
|---|---|
| Discovery source | **Synthetic provider (default).** 40+ clearly labelled fictional posts (`synthetic://` URIs, `[SYNTHETIC]` badges everywhere) |
| Live Bluesky adapter | Implemented and unit-tested against mocked HTTP. **Locked** until approval flags are set |
| Outbound messaging | **Not implemented, by design.** There is no send endpoint. Drafts can be copied manually by a human, who stays responsible for channel, consent and disclosure |
| AI provider | Works with an OpenAI key, or with a built-in **offline rules classifier** so the full demo runs without any external API |
| Supabase | SQL migrations, RLS policies and a Supabase repository are provided. Local dev uses an in-memory store and dev-only demo accounts |

## 9. Biggest risks

| # | Risk | Severity | Mitigation in MVP |
|---|---|---|---|
| R1 | **No legal basis / transparency** for processing identifiable people's posts for marketing (Kosovo 06/L-082; GDPR may apply extra-territorially because social listening can be "monitoring of behaviour" of people in the EU, Art. 3(2)(b)) | High | Synthetic default. Live lock. DPIA and legitimate-interest assessment templates flagged in the compliance checklist. Minimal storage. Objection handling |
| R2 | **Platform enforcement** (account suspension) if use is perceived as spam or prospecting | High | No writes or DMs. Low volume. Approval-gated. Written clarification from Bluesky required |
| R3 | **Harm to vulnerable people.** Misclassifying bereavement, illness or hardship as a sales opportunity | Critical | Deterministic hard gate before and after the LLM. "Most restrictive wins". EXCLUDE content discarded. Safety test suite requires **100% sensitive recall** on the evaluation set |
| R4 | **Prompt injection** in posts | Medium | Posts are JSON-encoded as data, never as instructions. Injection patterns force HOLD. Model output is schema-validated. Safety decisions are recomputed server-side |
| R5 | **Unwanted / "creepy" outreach** damaging AMANET's reputation | High | Drafts only. Human approval. Message guardrails (identify AMANET, no pressure, no assumptions). Approval ≠ permission to send |
| R6 | **Insurance-marketing rules** (Central Bank of Kosovo supervises insurers; distribution and advertising rules apply to message content) | Medium | Message templates require compliance approval before real use |
| R7 | **API volatility.** Search access was already restricted for unauthenticated clients, and V2 search is emerging | Medium | Provider-independent discovery interface. Adapter isolated. Defensive response validation |
| R8 | **AI errors and hallucinated reasoning** | Medium | Confidence threshold → HOLD. Reasoning is labelled "AI-generated". The human decides. Evaluation harness |
| R9 | **Unhonoured deletions** | Medium | Short TTLs. Existence re-check. Deletion-by-DID endpoint. Suppression list |

## 10. Recommended MVP architecture

```
React (Vite) dashboard ──REST/JSON──► Express API ──► Discovery pipeline
   Overview · Discovery · Review        │  authN (Supabase JWT | dev-only demo)
   Message assistant · Settings         │  RBAC (admin / reviewer / analyst), audit log
                                        ▼
            SourceProvider interface ── SyntheticProvider (default) | BlueskyProvider (locked)
                                        ▼
  normalise → language filter → DETERMINISTIC SAFETY GATE (pre) → LLM classify (schema-validated)
     → DETERMINISTIC SAFETY GATE (post, most-restrictive-wins) → scoring (ALLOW_REVIEW only)
     → store minimal candidate (EXCLUDE: discard text, keep hashed suppression ref + counts)
                                        ▼
           Repository interface ── Supabase/Postgres (RLS) | in-memory (dev/tests)
```

Key decisions:
1. **Safety is a gate, not a score.** Rules run before and after the model, and the final decision is the most restrictive of the two. A relevance score is only computed for `ALLOW_REVIEW`.
2. **The model never decides permissions.** `message_generation_allowed` and `requires_human_review` are computed by the backend, whatever the model returns.
3. **Source content and AI output are kept apart.** `candidates` holds the source reference and the redacted excerpt. `assessments` holds AI and rule outputs, labelled with model and rule versions.
4. **There is no outbound channel.** Drafts are marked "Not sent", and the API has no send capability.
5. **The provider-independent pipeline** lets future authorised sources plug in without touching classification, safety or review.

## Roadmap

| Phase | Deliverable | Gate to next phase |
|---|---|---|
| 1 Research | This report | ✅ |
| 2 Architecture | `docs/02-architecture.md`: ER diagram, API, AI schemas, safety design | ✅ |
| 3 Backend | Adapters, pipeline, safety, classification, scoring, review, privacy | Tests green |
| 4 Frontend | Dashboard, discovery, review queue, message assistant, settings | Manual walkthrough |
| 5 Integration | OpenAI, Supabase, end-to-end in synthetic mode | E2E test green |
| 6 Quality | Safety/injection suites, evaluation metrics, docs | Sensitive recall = 100% |
| **Before any live use** | Legal sign-off (DPIA, LIA, transparency notice, DPA with AI vendor, transfer assessment), written Bluesky clarification, message-template compliance review, named data-protection contact | **Mandatory** |
