// Thin, defensive XRPC client for Bluesky — official endpoints only.
// Auth: app-password session against the account's PDS / entryway (default https://bsky.social),
// which proxies app.bsky.* reads to the AppView (docs: "API Hosts and Auth").
// Discovery only reads. The generic `procedure` (authenticated POST) exists for the reply publisher
// (publisher.js), which is only constructed when OUTBOUND_MODE=live. No follow, like or DM methods.

import { z } from 'zod';
import { createRateLimiter, fetchJson, HttpError } from '../../utils/http.js';

const SessionSchema = z.object({
  accessJwt: z.string().min(10),
  refreshJwt: z.string().min(10),
  did: z.string().startsWith('did:'),
  didDoc: z
    .object({ service: z.array(z.object({ id: z.string(), serviceEndpoint: z.string() })).optional() })
    .passthrough()
    .optional(),
});

/** The account's own PDS from its DID document (documented best practice), else the login host. */
function pdsFromSession(data, fallback) {
  const svc = data.didDoc?.service?.find((s) => s.id === '#atproto_pds' || s.id.endsWith('#atproto_pds'));
  try {
    const u = new URL(svc?.serviceEndpoint || '');
    if (u.protocol === 'https:') return u.origin;
  } catch {
    /* fall through */
  }
  return fallback;
}

// Only the fields AMANET needs. zod strips everything else (handle, displayName, avatar, counts…),
// so data minimisation is enforced at the parsing boundary.
const LabelSchema = z.object({ val: z.string() });
export const PostViewSchema = z.object({
  uri: z.string().startsWith('at://'),
  cid: z.string().min(1),
  author: z.object({
    did: z.string().startsWith('did:'),
    labels: z.array(LabelSchema).optional().default([]),
  }),
  record: z.object({
    text: z.string().max(10_000).default(''),
    createdAt: z.string().optional(),
    langs: z.array(z.string()).optional().default([]),
  }),
  labels: z.array(LabelSchema).optional().default([]),
  indexedAt: z.string().optional(),
});

export const SearchPostsResponseSchema = z.object({
  posts: z.array(z.unknown()),
  cursor: z.string().optional(),
  hitsTotal: z.number().int().nonnegative().optional(),
});

const ThreadSchema = z.object({
  thread: z
    .object({
      $type: z.string().optional(),
      post: z.unknown().optional(),
      parent: z.unknown().optional(),
    })
    .passthrough(),
});

function jwtExpiryMs(jwt) {
  try {
    const payload = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8'));
    return typeof payload.exp === 'number' ? payload.exp * 1000 : undefined;
  } catch {
    return undefined;
  }
}

export function createBlueskyClient({
  service,
  identifier,
  appPassword,
  requestsPerSecond = 1,
  fetchImpl = globalThis.fetch,
  wait,
  now = () => Date.now(),
  random,
}) {
  const limiter = createRateLimiter({ ratePerSec: requestsPerSecond, burst: 1, now, ...(wait ? { wait } : {}) });
  const httpOpts = { fetchImpl, beforeAttempt: () => limiter.acquire(), ...(wait ? { wait } : {}), ...(random ? { random } : {}) };
  let session = null; // { accessJwt, refreshJwt, did, expiresAt }
  let stats = { requests: 0, sessionsCreated: 0, refreshes: 0 };

  const countingFetch = (...args) => {
    stats.requests += 1;
    return fetchImpl(...args);
  };
  httpOpts.fetchImpl = countingFetch;

  async function createSession() {
    // createSession is limited to 30 / 5 min and 300 / day per account — call it rarely.
    const body = await fetchJson(
      `${service}/xrpc/com.atproto.server.createSession`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ identifier, password: appPassword }),
      },
      { ...httpOpts, maxRetries: 1 },
    );
    const parsed = SessionSchema.safeParse(body);
    if (!parsed.success) throw new HttpError(502, 'InvalidSession', 'Unexpected createSession response');
    stats.sessionsCreated += 1;
    session = { ...parsed.data, pds: pdsFromSession(parsed.data, service), expiresAt: jwtExpiryMs(parsed.data.accessJwt) };
  }

  async function refreshSession() {
    const body = await fetchJson(
      `${session.pds || service}/xrpc/com.atproto.server.refreshSession`,
      { method: 'POST', headers: { authorization: `Bearer ${session.refreshJwt}` } },
      { ...httpOpts, maxRetries: 1 },
    );
    const parsed = SessionSchema.safeParse(body);
    if (!parsed.success) throw new HttpError(502, 'InvalidSession', 'Unexpected refreshSession response');
    stats.refreshes += 1;
    session = { ...parsed.data, pds: pdsFromSession(parsed.data, session.pds || service), expiresAt: jwtExpiryMs(parsed.data.accessJwt) };
  }

  async function ensureSession() {
    if (!session) return createSession();
    if (session.expiresAt && session.expiresAt - now() < 60_000) {
      try {
        await refreshSession();
      } catch {
        session = null;
        await createSession();
      }
    }
  }

  /** Runs an authenticated call; on 401 refreshes the session once and retries once. */
  async function withAuth(call) {
    await ensureSession();
    try {
      return await call();
    } catch (err) {
      if (err instanceof HttpError && err.status === 401) {
        // Expired/invalid token: refresh once, then retry once.
        try {
          await refreshSession();
        } catch {
          session = null;
          await createSession();
        }
        return call();
      }
      throw err;
    }
  }

  async function query(nsid, params) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === null || v === '') continue;
      if (Array.isArray(v)) v.forEach((item) => qs.append(k, String(item)));
      else qs.set(k, String(v));
    }
    return withAuth(() => fetchJson(`${session.pds || service}/xrpc/${nsid}?${qs}`, { headers: { authorization: `Bearer ${session.accessJwt}` } }, httpOpts));
  }

  /**
   * Authenticated XRPC procedure (POST). `maxRetries` defaults to 0: a write is only retried by the
   * caller, which must make it idempotent (the publisher reuses a reserved record key).
   */
  async function procedure(nsid, body, { maxRetries = 0 } = {}) {
    return withAuth(() =>
      fetchJson(
        `${session.pds || service}/xrpc/${nsid}`,
        { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${session.accessJwt}` }, body: JSON.stringify(body) },
        { ...httpOpts, maxRetries },
      ),
    );
  }

  return {
    /** app.bsky.feed.searchPosts — validated, minimised. */
    async searchPosts({ q, lang, since, until, sort = 'latest', limit = 25, cursor }) {
      if (!q || typeof q !== 'string') throw new HttpError(400, 'BadQueryString', 'q is required');
      const safeLimit = Math.max(1, Math.min(100, Math.trunc(limit)));
      const raw = await query('app.bsky.feed.searchPosts', { q, lang, since, until, sort, limit: safeLimit, cursor });
      const parsed = SearchPostsResponseSchema.safeParse(raw);
      if (!parsed.success) throw new HttpError(502, 'InvalidResponse', 'Unexpected searchPosts response shape');
      const posts = [];
      let invalid = 0;
      for (const p of parsed.data.posts) {
        const pv = PostViewSchema.safeParse(p);
        if (pv.success) posts.push(pv.data);
        else invalid += 1;
      }
      return { posts, cursor: parsed.data.cursor, hitsTotal: parsed.data.hitsTotal, invalid };
    },

    /** app.bsky.feed.getPostThread — used on demand for context and existence checks. Not stored. */
    async getPostThread(uri, { parentHeight = 1 } = {}) {
      try {
        const raw = await query('app.bsky.feed.getPostThread', { uri, depth: 0, parentHeight });
        const parsed = ThreadSchema.safeParse(raw);
        if (!parsed.success) throw new HttpError(502, 'InvalidResponse', 'Unexpected getPostThread response shape');
        return parsed.data.thread;
      } catch (err) {
        if (err instanceof HttpError && (err.code === 'NotFound' || err.status === 404)) return null;
        throw err;
      }
    },

    query,
    procedure,
    /** DID of the signed-in account (creates the session if needed). */
    async accountDid() {
      await ensureSession();
      return session.did;
    },

    getStats: () => ({ ...stats }),
  };
}
