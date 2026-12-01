// Provider-independent discovery pipeline, in phases:
//
//   1. fetching    search (provider) → normalised posts
//   2. screening   suppression / dedupe → language filter → PRE safety gate (deterministic, local)
//                  (EXCLUDE here never reaches the AI provider)
//   3. classifying LLM, BATCHED, schema-validated (only posts that survived screening)
//   4. saving      POST safety gate (most restrictive wins) → score (ALLOW_REVIEW only)
//                  → persist minimal candidate (EXCLUDE: discard + hashed suppression)
//
// Progress (phase, total, done, updated_at) is written to counts.progress while the run works, so
// the UI can show it and stale runs can be detected (heartbeat).
// Post text lives only in memory during the run. Only a redacted excerpt of ALLOW_REVIEW / HOLD
// items is persisted, with a mandatory expiry.

import { CLASSIFICATION, REVIEW_STATUS } from '../../../../shared/constants/index.js';
import { logger } from '../../utils/logger.js';
import { emptyPhraseCounts, phraseKey } from '../analytics/index.js';
import { classifyText, classifyTexts } from '../classification/index.js';
import {
  DEFAULT_RETENTION,
  redactExcerpt,
  retentionFor,
  suppressionRefForAuthor,
  suppressionRefForPost,
} from '../privacy/index.js';
import { postGate, preGate } from '../safety/gate.js';
import { scoreCandidate } from '../scoring/index.js';
import { resolveLanguage } from './language.js';

/**
 * Per-phrase counters for a run, keyed by canonical phrase. Every requested phrase gets a row, so
 * a phrase that found nothing is reported as 0 rather than missing.
 */
export function emptyPhraseBreakdown(queries = []) {
  return Object.fromEntries(queries.map((q) => [phraseKey(q), emptyPhraseCounts()]));
}

/**
 * Canonical phrases that returned this post. A post found by several phrases counts toward each.
 * Unknown phrases are ignored so a misbehaving provider cannot add arbitrary keys.
 */
function phrasesOf(post, breakdown) {
  return [...new Set((post.matched_queries || []).map(phraseKey))].filter((k) => k in breakdown);
}

export function emptyCounts() {
  return {
    fetched: 0,
    processed: 0,
    duplicates: 0,
    suppressed: 0,
    filtered_language: 0,
    excluded_sensitive: 0,
    excluded_not_relevant: 0,
    held: 0,
    eligible: 0,
    model_errors: 0,
    dropped_labelled: 0,
  };
}

/** Phase 2 for one post: cheap, local checks. No AI call. */
export function screenPost(post, targetLanguage) {
  const lang = resolveLanguage(post, targetLanguage);
  if (!lang.inTarget) return { outcome: 'FILTERED_LANGUAGE', language: lang.language };
  const pre = preGate(post.text);
  return { outcome: pre.decision === CLASSIFICATION.EXCLUDE ? 'EXCLUDED_BY_RULES' : 'NEEDS_AI', language: lang.language, pre };
}

/** Phase 4 for one post: combine rules + (validated) model output into the final decision. */
export function decide(screen, classification, settings, targetLanguage) {
  const model = classification?.output ?? null;
  const modelMeta = classification
    ? { model: classification.model, promptVersion: classification.promptVersion, error: classification.error }
    : { model: 'not_called', promptVersion: 'n/a' };
  const gate = postGate(screen.pre, model, { minConfidence: settings.scoring.minConfidence, sourceLanguage: targetLanguage });
  const score = gate.classification === CLASSIFICATION.ALLOW_REVIEW ? scoreCandidate(gate, model, settings.scoring) : null;
  return { outcome: gate.classification, language: screen.language, gate, model, modelMeta, score };
}

/**
 * Process a single normalised post. Pure with respect to persistence (returns a decision).
 * Exported for the evaluation harness and tests; runDiscovery uses the same screen/decide steps.
 */
export async function assessPost(post, { classifier, settings, targetLanguage = 'en' }) {
  const screen = screenPost(post, targetLanguage);
  if (screen.outcome === 'FILTERED_LANGUAGE') return { outcome: 'FILTERED_LANGUAGE', language: screen.language };
  const classification = screen.outcome === 'NEEDS_AI' ? await classifyText(classifier, post.text) : null; // only text — no identifiers
  return decide(screen, classification, settings, targetLanguage);
}

function candidateRow(sessionId, post, r, retention, nowMs) {
  return {
    session_id: sessionId,
    source: post.source,
    source_uri: post.source_uri,
    source_cid: post.source_cid,
    author_ref: post.author_ref,
    post_url: post.post_url,
    excerpt: redactExcerpt(post.text),
    language: r.language,
    post_created_at: post.post_created_at,
    is_synthetic: post.is_synthetic,
    review_status: REVIEW_STATUS.PENDING,
    expires_at: retentionFor(r.gate.classification, retention, nowMs),
  };
}

function assessmentRow(r) {
  return {
    classification: r.gate.classification,
    event_category: r.gate.event_category,
    confidence: r.model?.confidence ?? null,
    explicitness: r.model?.explicitness ?? null,
    context_sufficiency: r.model?.context_sufficiency ?? null,
    reasoning_summary: r.model?.reasoning_summary ?? null,
    safety_flags: r.gate.safety_flags,
    decision_reasons: r.gate.decision_reasons,
    decision_trace: r.gate.decision_trace, // check ids + numbers only, no post text
    model: r.modelMeta.model,
    prompt_version: r.modelMeta.promptVersion,
    rules_version: r.gate.rules_version,
    relevance_score: r.score?.score ?? null,
    score_breakdown: r.score?.breakdown ?? null,
    scoring_version: r.score?.version ?? null,
    message_generation_allowed: r.gate.message_generation_allowed,
  };
}

/**
 * @param {object} opts
 * @param {(session) => void} [opts.onStart]   called as soon as the session row exists (async runs)
 * @param {number} [opts.batchSize]             posts per classification request
 * @param {number} [opts.progressIntervalMs]    min. time between progress writes (heartbeat)
 */
export async function runDiscovery({
  store,
  provider,
  classifier,
  settings,
  params,
  actorId,
  audit,
  now = () => Date.now(),
  onStart,
  batchSize = 1,
  progressIntervalMs = 1000,
}) {
  const retention = { ...DEFAULT_RETENTION, ...(settings.retention || {}) };
  const counts = { ...emptyCounts(), by_query: emptyPhraseBreakdown(params.queries) };
  let progress = { phase: 'fetching', total: 0, done: 0 };
  const progressSnapshot = () => ({ ...progress, updated_at: new Date(now()).toISOString() });

  const session = await store.createSession({
    source: provider.id,
    is_synthetic: provider.isSynthetic,
    status: 'running',
    params,
    counts: { ...counts, progress: progressSnapshot() },
    started_by: actorId || null,
  });
  onStart?.(session);
  await audit?.record(actorId, 'discovery.started', { entityType: 'discovery_session', entityId: session.id, metadata: { source: provider.id, queries: params.queries.length } });

  // Heartbeat: persist live counts + progress, throttled.
  let lastWrite = now();
  const saveProgress = async (force = false) => {
    if (!force && now() - lastWrite < progressIntervalMs) return;
    lastWrite = now();
    await store.updateSession(session.id, { counts: { ...counts, progress: progressSnapshot() } });
  };
  const setPhase = async (phase, total = 0) => {
    progress = { phase, total, done: 0 };
    await saveProgress(true);
  };

  const suppress = (postRef) =>
    store.addSuppression({ ref_hash: postRef, kind: 'excluded_post', expires_at: new Date(now() + retention.suppressionDays * 86_400_000).toISOString() });

  /** Phase 4 for one post: discard (EXCLUDE) or persist (ALLOW_REVIEW / HOLD), and count it. */
  async function finalize(post, tally, r) {
    if (r.modelMeta.error) counts.model_errors += 1;
    if (r.gate.classification === CLASSIFICATION.EXCLUDE) {
      // Discard content immediately. Keep only a one-way hash so the post is not re-processed.
      const kind = r.gate.exclusion_kind === 'not_relevant' ? 'excluded_not_relevant' : 'excluded_sensitive';
      counts[kind] += 1;
      tally(kind);
      await suppress(suppressionRefForPost(post.source_uri));
      return;
    }
    // Defence in depth: never persist anything excluded.
    if (![CLASSIFICATION.ALLOW_REVIEW, CLASSIFICATION.HOLD].includes(r.gate.classification)) throw new Error('invariant');
    try {
      await store.insertCandidate(candidateRow(session.id, post, r, retention, now()), assessmentRow(r));
    } catch (err) {
      // Unique source_uri: another run stored this post in the meantime → treat as already seen.
      if (err.code === '23505') {
        counts.duplicates += 1;
        tally('already_seen');
        return;
      }
      throw err;
    }
    const outcome = r.gate.classification === CLASSIFICATION.HOLD ? 'held' : 'eligible';
    counts[outcome] += 1;
    tally(outcome);
  }

  try {
    // 1. fetching
    const { items, stats } = await provider.search({
      queries: params.queries,
      language: params.language,
      since: params.since,
      until: params.until,
      maxResults: params.maxResults,
    });
    counts.fetched = stats.fetched;
    counts.dropped_labelled = stats.dropped_labelled || 0;

    // 2. screening (local, fast)
    await setPhase('screening', items.length);
    const pending = [];
    for (const post of items) {
      const phrases = phrasesOf(post, counts.by_query);
      const tally = (field) => {
        for (const k of phrases) counts.by_query[k][field] += 1;
      };
      tally('matched');
      progress.done += 1;

      const postRef = suppressionRefForPost(post.source_uri);
      if ((await store.isSuppressed(postRef)) || (await store.isSuppressed(suppressionRefForAuthor(post.author_ref)))) {
        counts.suppressed += 1;
        tally('already_seen');
        continue;
      }
      if (await store.findCandidateBySourceUri(post.source_uri)) {
        counts.duplicates += 1;
        tally('already_seen');
        continue;
      }
      counts.processed += 1;
      tally('processed');

      const screen = screenPost(post, params.language);
      if (screen.outcome === 'FILTERED_LANGUAGE') {
        counts.filtered_language += 1;
        tally('filtered_language');
        await suppress(postRef);
      } else if (screen.outcome === 'EXCLUDED_BY_RULES') {
        await finalize(post, tally, decide(screen, null, settings, params.language));
      } else {
        pending.push({ id: `p${pending.length + 1}`, post, tally, screen });
      }
      await saveProgress();
    }

    // 3. classifying (batched; suspected prompt injections are always classified on their own)
    await setPhase('classifying', pending.length);
    const results = await classifyTexts(
      classifier,
      pending.map((p) => ({ id: p.id, text: p.post.text, isolate: p.screen.pre.flags.includes('injection_suspected') })),
      {
        batchSize,
        onProgress: async (done) => {
          progress.done = done;
          await saveProgress();
        },
      },
    );

    // 4. saving
    await setPhase('saving', pending.length);
    for (const p of pending) {
      await finalize(p.post, p.tally, decide(p.screen, results.get(p.id), settings, params.language));
      progress.done += 1;
      await saveProgress();
    }

    progress = { phase: 'done', total: items.length, done: items.length };
    const done = await store.updateSession(session.id, { status: 'completed', counts: { ...counts, progress: progressSnapshot() }, completed_at: new Date(now()).toISOString() });
    // The audit trail holds totals only: by_query is keyed by search phrases (free text), which stay on the session.
    const { by_query: _phrases, ...totals } = counts;
    await audit?.record(actorId, 'discovery.completed', { entityType: 'discovery_session', entityId: session.id, metadata: { counts: totals } });
    return done;
  } catch (err) {
    logger.error('discovery_failed', { session: session.id, code: err.code, status: err.status, error: err.message });
    const code = err.code || 'internal_error';
    progress = { ...progress, phase: 'failed' };
    const failed = await store.updateSession(session.id, {
      status: 'failed',
      counts: { ...counts, progress: progressSnapshot() },
      error_code: String(code).slice(0, 60),
      completed_at: new Date(now()).toISOString(),
    });
    await audit?.record(actorId, 'discovery.failed', { entityType: 'discovery_session', entityId: session.id, metadata: { code } });
    return failed;
  }
}
