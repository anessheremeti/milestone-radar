// Trend and per-phrase analytics over discovery runs.
//
// Built only from the aggregate counts stored on each run, never from candidate rows. That is
// deliberate: excluded posts are never stored, and candidates expire after a few days, so the run
// counts are the only durable, privacy-preserving record of what the pipeline did over time.

import { addDays, isoWeekStart, localDateKey } from '../../utils/time.js';

/** Run-level counters that are summed per bucket. Must match pipeline emptyCounts(). */
export const RUN_METRICS = Object.freeze([
  'fetched',
  'processed',
  'duplicates',
  'suppressed',
  'filtered_language',
  'excluded_sensitive',
  'excluded_not_relevant',
  'held',
  'eligible',
]);

/** Per-phrase counters, written by the pipeline into counts.by_query[phrase]. */
export const PHRASE_METRICS = Object.freeze([
  'matched',
  'already_seen',
  'processed',
  'filtered_language',
  'excluded_sensitive',
  'excluded_not_relevant',
  'held',
  'eligible',
]);

export const MAX_PHRASES = 100;
const DAY_MS = 86_400_000;

/**
 * Canonical key for a search phrase, so "Just  Married" and "just married" aggregate together.
 * Quotes are kept: on Bluesky, "first home" (exact) and first home (all words) are different searches.
 */
export const phraseKey = (q) => String(q).trim().replace(/\s+/g, ' ').toLowerCase();

export const emptyPhraseCounts = () => Object.fromEntries(PHRASE_METRICS.map((m) => [m, 0]));

const zeroRunTotals = () => ({ runs: 0, failed_runs: 0, ...Object.fromEntries(RUN_METRICS.map((m) => [m, 0])) });

// counts is jsonb: never trust its shape.
const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);

function addRun(target, session) {
  target.runs += 1;
  if (session.status === 'failed') target.failed_runs += 1;
  for (const m of RUN_METRICS) target[m] += num(session.counts?.[m]);
}

/**
 * The reporting window: the last `days` local calendar days up to and including today, plus the
 * equal-length period before it (for "vs previous period" deltas).
 */
export function analyticsWindow({ days, tz, now = Date.now() }) {
  const to = localDateKey(now, tz);
  const from = addDays(to, -(days - 1));
  const previousFrom = addDays(from, -days);
  return {
    from,
    to,
    previousFrom,
    previousTo: addDays(from, -1),
    // Over-fetch by two days so any UTC offset is covered; exact filtering happens on local dates.
    fetchSinceIso: new Date(Date.parse(`${previousFrom}T00:00:00Z`) - 2 * DAY_MS).toISOString(),
  };
}

function bucketSkeleton(w, interval) {
  const buckets = [];
  const index = new Map();
  const step = interval === 'week' ? 7 : 1;
  for (let key = interval === 'week' ? isoWeekStart(w.from) : w.from; key <= w.to; key = addDays(key, step)) {
    const periodEnd = addDays(key, step - 1);
    const bucket = {
      start: key < w.from ? w.from : key, // first week is clipped to the window
      end: periodEnd > w.to ? w.to : periodEnd, // current week is clipped to today
      // false for a clipped first week and for the period still in progress (today / this week)
      complete: key >= w.from && periodEnd < w.to,
      ...zeroRunTotals(),
    };
    index.set(key, buckets.length);
    buckets.push(bucket);
  }
  return { buckets, index };
}

/**
 * Pure aggregation. `sessions` are discovery runs ({ created_at, status, counts }); running ones
 * are ignored because their counts are only written when they finish.
 */
export function buildAnalytics(sessions, { interval = 'day', days = 30, tz = 'UTC', now = Date.now() } = {}) {
  const w = analyticsWindow({ days, tz, now });
  const { buckets, index } = bucketSkeleton(w, interval);
  const totals = zeroRunTotals();
  const previous = zeroRunTotals();
  const phrases = new Map();
  let runsWithBreakdown = 0;

  for (const s of sessions) {
    if (s.status === 'running' || !s.created_at) continue;
    const day = localDateKey(Date.parse(s.created_at), tz);
    if (day >= w.previousFrom && day <= w.previousTo) {
      addRun(previous, s);
      continue;
    }
    if (day < w.from || day > w.to) continue;

    const bi = index.get(interval === 'week' ? isoWeekStart(day) : day);
    addRun(buckets[bi], s);
    addRun(totals, s);

    const byQuery = s.counts?.by_query;
    if (!byQuery || typeof byQuery !== 'object') continue; // runs recorded before per-phrase tracking
    runsWithBreakdown += 1;
    for (const [rawPhrase, c] of Object.entries(byQuery)) {
      const phrase = phraseKey(rawPhrase);
      let p = phrases.get(phrase);
      if (!p) {
        p = { phrase, runs: 0, ...emptyPhraseCounts(), trend: new Array(buckets.length).fill(0) };
        phrases.set(phrase, p);
      }
      p.runs += 1;
      for (const m of PHRASE_METRICS) p[m] += num(c?.[m]);
      p.trend[bi] += num(c?.eligible);
    }
  }

  const ranked = [...phrases.values()].sort((a, b) => b.eligible - a.eligible || b.processed - a.processed || a.phrase.localeCompare(b.phrase));

  return {
    interval,
    days,
    tz,
    range: { from: w.from, to: w.to },
    previous_range: { from: w.previousFrom, to: w.previousTo },
    buckets,
    totals,
    previous,
    phrases: ranked.slice(0, MAX_PHRASES),
    phrase_count: ranked.length,
    coverage: { runs: totals.runs, runs_with_phrase_breakdown: runsWithBreakdown },
  };
}

/** Loads exactly the runs the window needs and aggregates them. */
export async function loadAnalytics(store, { interval, days, tz, now = Date.now() }) {
  const { fetchSinceIso } = analyticsWindow({ days, tz, now });
  const sessions = await store.listFinishedSessionsSince(fetchSinceIso);
  return buildAnalytics(sessions, { interval, days, tz, now });
}
