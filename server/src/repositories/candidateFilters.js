// Shared review-queue filter semantics, so the in-memory and Supabase stores behave identically.
//
// filters = { classification, reviewStatus, sessionId, source, category, language,
//             from: 'YYYY-MM-DD', to: 'YYYY-MM-DD' (inclusive, UTC days), minScore, sort }

/** Inclusive "to" day → exclusive upper bound (start of the next UTC day). */
export function dayBounds({ from, to }) {
  return {
    fromIso: from ? `${from}T00:00:00.000Z` : null,
    toExclusiveIso: to ? new Date(Date.parse(`${to}T00:00:00.000Z`) + 86_400_000).toISOString() : null,
  };
}

export function matchesCandidateFilters(c, f = {}) {
  const a = c.assessment || {};
  const { fromIso, toExclusiveIso } = dayBounds(f);
  if (f.sessionId && c.session_id !== f.sessionId) return false;
  if (f.reviewStatus && c.review_status !== f.reviewStatus) return false;
  if (f.classification && a.classification !== f.classification) return false;
  if (f.source && c.source !== f.source) return false;
  if (f.category && a.event_category !== f.category) return false;
  if (f.language && c.language !== f.language) return false;
  if (fromIso && (!c.post_created_at || c.post_created_at < fromIso)) return false;
  if (toExclusiveIso && (!c.post_created_at || c.post_created_at >= toExclusiveIso)) return false;
  if (f.minScore != null && (a.relevance_score == null || a.relevance_score < f.minScore)) return false;
  return true;
}

export function candidateSorter(sort = 'score') {
  const byDate = (x) => (x.post_created_at ? Date.parse(x.post_created_at) : 0);
  if (sort === 'newest') return (a, b) => byDate(b) - byDate(a);
  if (sort === 'oldest') return (a, b) => byDate(a) - byDate(b);
  return (a, b) => (b.assessment?.relevance_score ?? -1) - (a.assessment?.relevance_score ?? -1) || byDate(b) - byDate(a);
}

/** Counts per filter option, so the UI can show "Bluesky (12)". */
export function facetCounts(candidates) {
  const out = { sources: {}, categories: {}, languages: {}, total: candidates.length };
  for (const c of candidates) {
    out.sources[c.source] = (out.sources[c.source] || 0) + 1;
    out.languages[c.language] = (out.languages[c.language] || 0) + 1;
    const cat = c.assessment?.event_category;
    if (cat) out.categories[cat] = (out.categories[cat] || 0) + 1;
  }
  return out;
}
