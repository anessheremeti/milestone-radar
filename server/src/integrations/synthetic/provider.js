// Synthetic SourceProvider: same interface as the Bluesky provider, zero external calls.
// Every item is marked is_synthetic=true and uses synthetic:// identifiers so it can never be
// mistaken for a real Bluesky user or a real lead.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const DATASET_PATH = fileURLToPath(new URL('../../../../database/seeds/synthetic-posts.json', import.meta.url));

export function loadSyntheticDataset() {
  return JSON.parse(readFileSync(DATASET_PATH, 'utf8')).posts;
}

const STOPWORDS = new Set(['a', 'an', 'the', 'our', 'my', 'we', 'i', 'to', 'of', 'and', 'just', 'is', 'on', 'in']);

function matches(text, query) {
  const q = query.trim().toLowerCase().replace(/"/g, '');
  if (q === '' || q === '*') return true;
  const hay = text.toLowerCase();
  const terms = q.split(/\s+/).filter((t) => t && !STOPWORDS.has(t));
  if (terms.length === 0) return hay.includes(q);
  // Prefix match per term (e.g. "marri" matches "married") — AND within a query.
  return terms.every((t) => new RegExp(`\\b${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i').test(hay));
}

export function toNormalized(post, now = Date.now()) {
  return {
    source: 'synthetic',
    source_uri: `synthetic://post/${post.id}`,
    source_cid: `synthetic-cid-${post.id}`,
    author_ref: `synthetic:persona-${post.id}`,
    post_url: null, // synthetic posts have no public URL
    text: post.text,
    langs: post.langs || [],
    post_created_at: new Date(now - (post.days_ago || 0) * 86_400_000).toISOString(),
    is_synthetic: true,
  };
}

export function createSyntheticProvider({ dataset = loadSyntheticDataset(), now = () => Date.now() } = {}) {
  const byUri = new Map(dataset.map((p) => [`synthetic://post/${p.id}`, p]));
  return {
    id: 'synthetic',
    label: 'Synthetic dataset (fictional posts, demo & testing)',
    isSynthetic: true,

    async search({ queries, since, until, maxResults = 200 }) {
      const sinceMs = since ? Date.parse(since) : -Infinity;
      const untilMs = until ? Date.parse(until) : Infinity;
      const items = [];
      for (const post of dataset) {
        const n = toNormalized(post, now());
        const t = Date.parse(n.post_created_at);
        if (t < sinceMs || t >= untilMs) continue;
        // match_terms simulates real-world search noise: non-English or mis-tagged posts that a
        // keyword search still returns (they must then be removed by the language filter).
        const haystack = post.match_terms ? `${post.text} ${post.match_terms}` : post.text;
        const matched = queries.filter((q) => matches(haystack, q));
        if (matched.length === 0) continue;
        items.push({ ...n, matched_queries: matched });
        if (items.length >= maxResults) break;
      }
      return { items, stats: { pages: 1, fetched: items.length, dropped_labelled: 0, dropped_invalid: 0, truncated: false } };
    },

    async getContext(sourceUri) {
      return { exists: byUri.has(sourceUri), parent_text: null };
    },

    getStats: () => ({ requests: 0 }),
  };
}
