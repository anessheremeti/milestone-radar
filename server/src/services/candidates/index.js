// Review-queue read side: listing with filters, facets, detail and on-demand context.

import { ROLES } from '../../../../shared/constants/index.js';
import { notFound } from '../../utils/errors.js';

/** Validated query (CandidateQuerySchema) → repository filter object. */
export function toStoreFilters(q) {
  return {
    classification: q.classification,
    reviewStatus: q.status,
    sessionId: q.session,
    source: q.source,
    category: q.category,
    language: q.language,
    from: q.from,
    to: q.to,
    minScore: q.minScore,
    sort: q.sort,
    limit: q.limit,
  };
}

/** Drafts are visible only to reviewers/admins; analysts see metadata only. */
const canSeeDrafts = (user) => user.role === ROLES.ADMIN || user.role === ROLES.REVIEWER;

export function createCandidateService({ store, provider, audit }) {
  async function load(id) {
    const c = await store.getCandidate(id);
    if (!c) throw notFound('Candidate not found');
    return c;
  }

  return {
    async list(query) {
      const filters = toStoreFilters(query);
      const items = await store.listCandidates(filters);
      return { items, limit: filters.limit, truncated: items.length === filters.limit };
    },

    /** Option counts for the filter bar; each facet ignores its own filter so other options stay visible. */
    async facets(query) {
      const f = toStoreFilters(query);
      const [bySource, byCategory, byLanguage] = await Promise.all([
        store.candidateFacets({ ...f, source: undefined }),
        store.candidateFacets({ ...f, category: undefined }),
        store.candidateFacets({ ...f, language: undefined }),
      ]);
      return { sources: bySource.sources, categories: byCategory.categories, languages: byLanguage.languages };
    },

    async get(id, user) {
      const c = await load(id);
      const [decisions, drafts] = await Promise.all([store.listReviewDecisions(c.id), canSeeDrafts(user) ? store.listDrafts(c.id) : []]);
      return { ...c, review_history: decisions, drafts };
    },

    /** Transient: fetched for the reviewer on demand, never stored. */
    async context(id, user) {
      const c = await load(id);
      const ctx = await provider.getContext(c.source_uri);
      await audit.record(user.id, 'candidate.context_viewed', { entityType: 'candidate', entityId: c.id });
      return { exists: ctx.exists, parent_text: ctx.parent_text, notice: 'Context is fetched on demand and not stored.' };
    },
  };
}
