import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fakeFetch, fakeJwt, json } from '../helpers.js';
import { atUriToWebUrl, createBlueskyProvider, hasBlockingLabel, normalizePostView } from '../../server/src/integrations/bluesky/adapter.js';
import { createBlueskyClient } from '../../server/src/integrations/bluesky/client.js';
import { parseRetryAfter } from '../../server/src/utils/http.js';

const noWait = async () => {};
const session = () => ({ accessJwt: fakeJwt(), refreshJwt: fakeJwt(86400), did: 'did:plc:amanetbot', handle: 'x', email: 'x' });
const post = (n, extra = {}) => ({
  uri: `at://did:plc:author${n}/app.bsky.feed.post/rkey${n}`,
  cid: `cid${n}`,
  author: { did: `did:plc:author${n}`, handle: `h${n}.bsky.social`, displayName: `Name ${n}`, avatar: 'https://cdn/x.jpg', labels: [] },
  record: { $type: 'app.bsky.feed.post', text: `Synthetic text ${n}`, langs: ['en'], createdAt: '2026-11-20T10:00:00Z' },
  likeCount: 3,
  replyCount: 1,
  indexedAt: '2026-11-20T10:00:01Z',
  labels: [],
  ...extra,
});

function client(fetchImpl) {
  return createBlueskyClient({ service: 'https://pds.test', identifier: 'amanet.test', appPassword: 'app-pass', fetchImpl, wait: noWait, requestsPerSecond: 1000 });
}

describe('Bluesky client', () => {
  it('authenticates once and reuses the session (createSession is rate-limited per account)', async () => {
    const f = fakeFetch((url) => (url.includes('createSession') ? json(200, session()) : json(200, { posts: [post(1)] })));
    const c = client(f);
    await c.searchPosts({ q: 'first home' });
    await c.searchPosts({ q: 'wedding' });
    assert.equal(f.calls.filter((x) => x.url.includes('createSession')).length, 1);
    const search = f.calls.find((x) => x.url.includes('searchPosts'));
    assert.match(search.init.headers.authorization, /^Bearer /);
    assert.ok(search.url.startsWith('https://pds.test/xrpc/app.bsky.feed.searchPosts?'));
  });

  it('strips profile data at the parsing boundary (data minimisation)', async () => {
    const f = fakeFetch((url) => (url.includes('createSession') ? json(200, session()) : json(200, { posts: [post(1)], cursor: 'c1', hitsTotal: 10000 })));
    const res = await client(f).searchPosts({ q: 'x' });
    const p = res.posts[0];
    assert.equal(p.author.handle, undefined);
    assert.equal(p.author.displayName, undefined);
    assert.equal(p.author.avatar, undefined);
    assert.equal(p.likeCount, undefined);
    assert.equal(res.cursor, 'c1');
  });

  it('clamps limit to the documented 1..100 range and requires q', async () => {
    const f = fakeFetch((url) => (url.includes('createSession') ? json(200, session()) : json(200, { posts: [] })));
    const c = client(f);
    await c.searchPosts({ q: 'x', limit: 500 });
    assert.match(f.calls.at(-1).url, /limit=100/);
    await assert.rejects(() => c.searchPosts({ q: '' }), /q is required/);
  });

  it('retries 429 honouring Retry-After, then succeeds', async () => {
    let n = 0;
    const waits = [];
    const f = fakeFetch((url) => {
      if (url.includes('createSession')) return json(200, session());
      n += 1;
      return n === 1 ? json(429, { error: 'RateLimitExceeded', message: 'slow down' }, { 'retry-after': '2' }) : json(200, { posts: [post(1)] });
    });
    const c = createBlueskyClient({ service: 'https://pds.test', identifier: 'a', appPassword: 'b', fetchImpl: f, wait: async (ms) => waits.push(ms), requestsPerSecond: 1000 });
    const res = await c.searchPosts({ q: 'x' });
    assert.equal(res.posts.length, 1);
    assert.ok(waits.includes(2000), `expected a 2000ms wait, got ${waits}`);
  });

  it('gives up after limited retries on persistent 5xx', async () => {
    const f = fakeFetch((url) => (url.includes('createSession') ? json(200, session()) : json(503, 'Service Unavailable')));
    await assert.rejects(() => client(f).searchPosts({ q: 'x' }), (e) => e.status === 503);
    assert.equal(f.calls.filter((x) => x.url.includes('searchPosts')).length, 4); // 1 + 3 retries
  });

  it('does not retry non-retryable 4xx and handles non-JSON (HTML) error bodies', async () => {
    const f = fakeFetch((url) => (url.includes('createSession') ? json(200, session()) : new Response('<html>403 Forbidden</html>', { status: 403 })));
    await assert.rejects(() => client(f).searchPosts({ q: 'x' }), (e) => e.status === 403 && e.code === 'HTTP403');
    assert.equal(f.calls.filter((x) => x.url.includes('searchPosts')).length, 1);
  });

  it('rejects invalid response shapes and skips malformed posts', async () => {
    const bad = fakeFetch((url) => (url.includes('createSession') ? json(200, session()) : json(200, { nope: true })));
    await assert.rejects(() => client(bad).searchPosts({ q: 'x' }), (e) => e.code === 'InvalidResponse');
    const partial = fakeFetch((url) => (url.includes('createSession') ? json(200, session()) : json(200, { posts: [post(1), { uri: 'not-at-uri' }] })));
    const res = await client(partial).searchPosts({ q: 'x' });
    assert.equal(res.posts.length, 1);
    assert.equal(res.invalid, 1);
  });

  it('refreshes the session once on 401 and retries', async () => {
    let searches = 0;
    const f = fakeFetch((url) => {
      if (url.includes('createSession') || url.includes('refreshSession')) return json(200, session());
      searches += 1;
      return searches === 1 ? json(401, { error: 'ExpiredToken' }) : json(200, { posts: [] });
    });
    await client(f).searchPosts({ q: 'x' });
    assert.equal(f.calls.filter((x) => x.url.includes('refreshSession')).length, 1);
  });

  it('times out hung requests', async () => {
    const f = fakeFetch((url, init) =>
      url.includes('createSession')
        ? json(200, session())
        : new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))),
    );
    const { fetchJson } = await import('../../server/src/utils/http.js');
    await assert.rejects(() => fetchJson('https://pds.test/xrpc/x', {}, { fetchImpl: f, timeoutMs: 20, maxRetries: 0 }), (e) => e.code === 'Timeout');
  });

  it('parses Retry-After seconds and dates, capped', () => {
    assert.equal(parseRetryAfter('3'), 3000);
    assert.equal(parseRetryAfter('99999'), 60_000);
    assert.equal(parseRetryAfter(new Date(Date.now() + 5000).toUTCString(), Date.now()) > 3000, true);
    assert.equal(parseRetryAfter(undefined), undefined);
  });
});

describe('Bluesky provider (adapter)', () => {
  const config = { bluesky: { service: 'https://pds.test', identifier: 'a', appPassword: 'b', requestsPerSecond: 1000, maxPages: 3, pageSize: 2 } };

  it('paginates with cursor, stops at maxPages, de-duplicates', async () => {
    let page = 0;
    const f = fakeFetch((url) => {
      if (url.includes('createSession')) return json(200, session());
      page += 1;
      return json(200, { posts: [post(page), post(page + 100)], cursor: `c${page}` }); // always has a next cursor
    });
    const p = createBlueskyProvider(config, { fetchImpl: f, wait: noWait });
    const { items, stats } = await p.search({ queries: ['first home'], maxResults: 100 });
    assert.equal(stats.pages, 3); // capped at maxPages even though a cursor is always returned
    assert.equal(items.length, 6);
    const urls = f.calls.filter((x) => x.url.includes('searchPosts')).map((x) => x.url);
    assert.ok(!urls[0].includes('cursor='));
    assert.ok(urls[1].includes('cursor=c1'));
  });

  it('stops when the cursor is absent and respects maxResults', async () => {
    const f = fakeFetch((url) => (url.includes('createSession') ? json(200, session()) : json(200, { posts: [post(1), post(2)] })));
    const p = createBlueskyProvider(config, { fetchImpl: f, wait: noWait });
    const r = await p.search({ queries: ['x'], maxResults: 1 });
    assert.equal(r.items.length, 1);
    assert.equal(r.stats.truncated, true);
  });

  it('drops posts from authors/posts with !no-unauthenticated, !hide, !warn labels', async () => {
    const labelled = post(2, { author: { ...post(2).author, labels: [{ val: '!no-unauthenticated' }] } });
    const hidden = post(3, { labels: [{ val: '!hide' }] });
    const f = fakeFetch((url) => (url.includes('createSession') ? json(200, session()) : json(200, { posts: [post(1), labelled, hidden] })));
    const p = createBlueskyProvider(config, { fetchImpl: f, wait: noWait });
    const r = await p.search({ queries: ['x'] });
    assert.equal(r.items.length, 1);
    assert.equal(r.stats.dropped_labelled, 2);
    assert.equal(hasBlockingLabel({ labels: [], author: { labels: [{ val: '!no-unauthenticated' }] } }), true);
  });

  it('normalises to the minimal provider-independent shape', () => {
    const n = normalizePostView({ ...post(7), author: { did: 'did:plc:author7', labels: [] }, record: { text: 't', langs: ['en'], createdAt: '2026-01-01T00:00:00Z' }, labels: [] });
    assert.deepEqual(Object.keys(n).sort(), ['author_ref', 'is_synthetic', 'langs', 'post_created_at', 'post_url', 'source', 'source_cid', 'source_uri', 'text']);
    assert.equal(n.post_url, 'https://bsky.app/profile/did:plc:author7/post/rkey7');
    assert.equal(atUriToWebUrl('at://did:plc:x/app.bsky.feed.like/abc'), null);
  });

  it('context lookup reports deleted posts as non-existent', async () => {
    const f = fakeFetch((url) => (url.includes('createSession') ? json(200, session()) : json(400, { error: 'NotFound', message: 'Post not found' })));
    const p = createBlueskyProvider(config, { fetchImpl: f, wait: noWait });
    assert.deepEqual(await p.getContext('at://did:plc:x/app.bsky.feed.post/1'), { exists: false, parent_text: null });
  });
});
