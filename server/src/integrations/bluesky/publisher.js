// Reply publisher: posts ONE approved public reply into a person's thread, and can delete it again.
// Constructed only when OUTBOUND_MODE=live. All policy (approval, guardrails, rate limits,
// objections) lives in the outbound service; this module only talks to Bluesky, carefully:
//
//  - Fresh state: the parent post is re-fetched right before posting (it may have been deleted, or the
//    author may have restricted replies with a threadgate → `viewer.replyDisabled`).
//  - Correct threading: reply.root is the parent's root when the parent is itself a reply.
//  - Idempotent: the record key (TID) is reserved by the caller and reused on retries. If a previous
//    attempt actually succeeded (e.g. the response was lost), getRecord finds it and we return it
//    instead of creating a duplicate.

import { z } from 'zod';
import { HttpError } from '../../utils/http.js';
import { atUriToWebUrl } from './adapter.js';

const POST_COLLECTION = 'app.bsky.feed.post';

const Ref = z.object({ uri: z.string().startsWith('at://'), cid: z.string().min(1) });
const ParentSchema = z.object({
  uri: z.string().startsWith('at://'),
  cid: z.string().min(1),
  record: z.object({ reply: z.object({ root: Ref, parent: Ref }).optional() }).passthrough(),
  viewer: z.object({ replyDisabled: z.boolean().optional() }).passthrough().optional(),
});
const GetPostsSchema = z.object({ posts: z.array(z.unknown()) });
const CreatedSchema = z.object({ uri: z.string().startsWith('at://'), cid: z.string().min(1) });

/** A send that must not be retried as-is; `code` is safe to store and show. */
export class PublishError extends Error {
  constructor(code, message, { retryable = false } = {}) {
    super(message);
    this.code = code;
    this.retryable = retryable;
  }
}

const isNotFound = (err) => err instanceof HttpError && (err.status === 404 || /RecordNotFound|NotFound/i.test(err.code || err.message || ''));

export function createBlueskyPublisher({ client, langs = ['en'], now = () => new Date() }) {
  async function fetchParent(uri) {
    const raw = await client.query('app.bsky.feed.getPosts', { uris: [uri] });
    const list = GetPostsSchema.safeParse(raw);
    if (!list.success) throw new PublishError('invalid_response', 'Unexpected getPosts response', { retryable: true });
    if (list.data.posts.length === 0) throw new PublishError('post_unavailable', 'The original post was deleted or is no longer visible.');
    const parent = ParentSchema.safeParse(list.data.posts[0]);
    if (!parent.success) throw new PublishError('invalid_response', 'Unexpected post shape', { retryable: true });
    if (parent.data.viewer?.replyDisabled) throw new PublishError('replies_disabled', 'The author has restricted who can reply to this post.');
    return parent.data;
  }

  async function existingRecord(repo, rkey) {
    try {
      const rec = await client.query('com.atproto.repo.getRecord', { repo, collection: POST_COLLECTION, rkey });
      return CreatedSchema.safeParse(rec).success ? { uri: rec.uri, cid: rec.cid } : null;
    } catch (err) {
      if (isNotFound(err) || (err instanceof HttpError && err.status === 400)) return null;
      throw err;
    }
  }

  return {
    mode: 'live',

    /**
     * @param {{ parentUri: string, text: string, rkey: string }} p
     * @returns {Promise<{ uri: string, cid: string, url: string|null, recovered: boolean }>}
     */
    async postReply({ parentUri, text, rkey }) {
      const repo = await client.accountDid();
      // A previous attempt with this key may have succeeded without us seeing the response.
      const prior = await existingRecord(repo, rkey);
      if (prior) return { ...prior, url: atUriToWebUrl(prior.uri), recovered: true };

      const parent = await fetchParent(parentUri);
      const parentRef = { uri: parent.uri, cid: parent.cid };
      const record = {
        $type: POST_COLLECTION,
        text,
        createdAt: now().toISOString(),
        langs,
        reply: { root: parent.record.reply?.root || parentRef, parent: parentRef },
      };
      try {
        const created = CreatedSchema.parse(await client.procedure('com.atproto.repo.createRecord', { repo, collection: POST_COLLECTION, rkey, record, validate: true }));
        return { ...created, url: atUriToWebUrl(created.uri), recovered: false };
      } catch (err) {
        // A concurrent/lost success shows up as "already exists": confirm and return it.
        const again = await existingRecord(repo, rkey).catch(() => null);
        if (again) return { ...again, url: atUriToWebUrl(again.uri), recovered: true };
        if (err instanceof HttpError) {
          const retryable = err.status === 429 || err.status >= 500;
          throw new PublishError(retryable ? 'bluesky_unavailable' : 'bluesky_rejected', `Bluesky refused the reply (${err.status} ${err.code || ''}).`.trim(), { retryable });
        }
        throw err;
      }
    },

    /** Deletes a reply this account posted. Deleting something already gone is a success. */
    async deleteReply({ rkey }) {
      const repo = await client.accountDid();
      try {
        await client.procedure('com.atproto.repo.deleteRecord', { repo, collection: POST_COLLECTION, rkey });
      } catch (err) {
        if (!isNotFound(err)) throw err;
      }
    },
  };
}

/**
 * Dry run: same contract, no network. Lets the whole send flow (claims, rate limits, audit, UI) be
 * exercised and demonstrated with synthetic data without posting anything anywhere.
 */
export function createDryRunPublisher() {
  return {
    mode: 'dry_run',
    async postReply({ rkey }) {
      return { uri: `at://dry-run/app.bsky.feed.post/${rkey}`, cid: 'dry-run', url: null, recovered: false };
    },
    async deleteReply() {},
  };
}
