// Bluesky SourceProvider. Converts Bluesky postViews into the provider-independent
// NormalizedPost shape used by the discovery pipeline.
//
// NormalizedPost = {
//   source, source_uri, source_cid, author_ref, post_url, text, langs[], post_created_at, is_synthetic,
//   matched_queries[]   // the search phrases that returned this post (set by search(), for analytics)
// }

import { PostViewSchema, createBlueskyClient } from './client.js';

// Labels that signal reduced-visibility intent or moderation action → never processed.
export const BLOCKING_LABELS = new Set(['!no-unauthenticated', '!hide', '!warn']);

export function atUriToWebUrl(uri) {
  // at://did:plc:xyz/app.bsky.feed.post/rkey → https://bsky.app/profile/did:plc:xyz/post/rkey
  const m = /^at:\/\/(did:[^/]+)\/app\.bsky\.feed\.post\/([^/]+)$/.exec(uri);
  return m ? `https://bsky.app/profile/${m[1]}/post/${m[2]}` : null;
}

export function hasBlockingLabel(postView) {
  const labels = [...(postView.labels || []), ...(postView.author?.labels || [])];
  return labels.some((l) => BLOCKING_LABELS.has(l.val));
}

export function normalizePostView(postView) {
  return {
    source: 'bluesky',
    source_uri: postView.uri,
    source_cid: postView.cid,
    author_ref: postView.author.did, // stable ID: needed to honour erasure/objection requests
    post_url: atUriToWebUrl(postView.uri),
    text: postView.record.text || '',
    langs: postView.record.langs || [],
    post_created_at: postView.record.createdAt || postView.indexedAt || null,
    is_synthetic: false,
  };
}

export function createBlueskyProvider(config, deps = {}) {
  const client =
    deps.client ||
    createBlueskyClient({
      service: config.bluesky.service,
      identifier: config.bluesky.identifier,
      appPassword: config.bluesky.appPassword,
      requestsPerSecond: config.bluesky.requestsPerSecond,
      fetchImpl: deps.fetchImpl,
      wait: deps.wait,
    });
  const { maxPages, pageSize } = config.bluesky;

  return {
    id: 'bluesky',
    label: 'Bluesky (AT Protocol, authenticated read-only)',
    isSynthetic: false,

    /**
     * Controlled, human-initiated search. Hard caps: maxPages per query, maxResults overall.
     * Returns { items: NormalizedPost[], stats }.
     */
    async search({ queries, language = 'en', since, until, maxResults = 200 }) {
      const items = [];
      const seen = new Set();
      const kept = new Map(); // uri → item, so a post returned by several phrases is credited to each
      const stats = { pages: 0, fetched: 0, dropped_labelled: 0, dropped_invalid: 0, truncated: false };

      outer: for (const q of queries) {
        let cursor;
        for (let page = 0; page < maxPages; page += 1) {
          const res = await client.searchPosts({ q, lang: language, since, until, sort: 'latest', limit: pageSize, cursor });
          stats.pages += 1;
          stats.dropped_invalid += res.invalid;
          for (const pv of res.posts) {
            stats.fetched += 1;
            if (seen.has(pv.uri)) {
              const item = kept.get(pv.uri);
              if (item && !item.matched_queries.includes(q)) item.matched_queries.push(q);
              continue;
            }
            seen.add(pv.uri);
            if (hasBlockingLabel(pv)) {
              stats.dropped_labelled += 1;
              continue;
            }
            const item = { ...normalizePostView(pv), matched_queries: [q] };
            kept.set(pv.uri, item);
            items.push(item);
            if (items.length >= maxResults) {
              stats.truncated = true;
              break outer;
            }
          }
          if (!res.cursor || res.posts.length === 0) break;
          cursor = res.cursor;
        }
      }
      return { items, stats };
    },

    /** On-demand context for a reviewer. Returns null if the post no longer exists. Nothing is stored. */
    async getContext(sourceUri) {
      const thread = await client.getPostThread(sourceUri, { parentHeight: 1 });
      if (!thread || thread.$type?.endsWith('#notFoundPost') || thread.$type?.endsWith('#blockedPost')) {
        return { exists: false, parent_text: null };
      }
      const post = PostViewSchema.safeParse(thread.post);
      if (!post.success || hasBlockingLabel(post.data)) return { exists: false, parent_text: null };
      const parent = thread.parent && PostViewSchema.safeParse(thread.parent.post);
      return {
        exists: true,
        parent_text: parent?.success && !hasBlockingLabel(parent.data) ? parent.data.record.text : null,
      };
    },

    getStats: () => client.getStats(),
    /** The authenticated client, shared with the reply publisher (one session per account). */
    client,
  };
}
