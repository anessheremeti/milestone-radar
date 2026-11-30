import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { ADMIN, REVIEWER, fakeFetch, fakeJwt, json, startServer, testConfig } from '../helpers.js';
import { createBlueskyClient } from '../../server/src/integrations/bluesky/client.js';

const LIVE = { DATA_MODE: 'bluesky', LIVE_TEST_MODE: 'true', BLUESKY_IDENTIFIER: '@tester.bsky.social', BLUESKY_APP_PASSWORD: 'abcd-efgh-ijkl-mnop' };

describe('Live technical test mode: configuration fence', () => {
  it('is allowed locally with memory store and demo auth, with tight caps', () => {
    const c = testConfig(LIVE);
    assert.equal(c.live.testMode, true);
    assert.equal(c.bluesky.identifier, 'tester.bsky.social');
    assert.ok(c.bluesky.maxPages <= 2 && c.bluesky.pageSize <= 25 && c.bluesky.requestsPerSecond <= 1);
  });
  it('is refused in production or without credentials', () => {
    assert.throws(() => testConfig({ ...LIVE, NODE_ENV: 'production' }), /not allowed/);
    assert.throws(() => testConfig({ ...LIVE, BLUESKY_APP_PASSWORD: '' }), /APP_PASSWORD/);
  });
  it('can use Supabase storage and Supabase login (24h expiry still applies)', () => {
    const c = testConfig({ ...LIVE, STORE: 'supabase', AUTH_MODE: 'supabase', SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'k', SUPABASE_ANON_KEY: 'a' });
    assert.equal(c.live.testMode, true);
    assert.equal(c.store, 'supabase');
  });
  it('rejects something that is not an app password', () => {
    assert.throws(() => testConfig({ ...LIVE, BLUESKY_APP_PASSWORD: 'my-real-password' }), /app password/);
  });
  it('without LIVE_TEST_MODE the live source stays locked', () => {
    assert.throws(() => testConfig({ ...LIVE, LIVE_TEST_MODE: 'false' }), /locked/);
  });
});

describe('Live technical test mode: behaviour', () => {
  let srv;
  const post = (n, text) => ({
    uri: `at://did:plc:a${n}/app.bsky.feed.post/r${n}`,
    cid: `c${n}`,
    author: { did: `did:plc:a${n}`, labels: [] },
    record: { text, langs: ['en'], createdAt: new Date().toISOString() },
    labels: [],
  });
  before(async () => {
    const fetchImpl = fakeFetch((url) => {
      if (url.includes('createSession')) {
        return json(200, { accessJwt: fakeJwt(), refreshJwt: fakeJwt(), did: 'did:plc:me', didDoc: { service: [{ id: '#atproto_pds', serviceEndpoint: 'https://pds.example' }] } });
      }
      assert.ok(url.startsWith('https://pds.example/xrpc/'), 'requests must go to the account PDS from the DID document');
      return json(200, { posts: [post(1, 'We just closed on our first home!'), post(2, 'My dad passed away last week.')] });
    });
    srv = await startServer({ fetchImpl }, LIVE);
  });
  after(() => srv.close());

  it('runs discovery against the (mocked) live API with 24h expiry and excludes sensitive posts', async () => {
    const run = await srv.api('POST', '/discovery/runs', { user: REVIEWER, body: { queries: ['"first home"'], maxResults: 500 } });
    assert.equal(run.status, 201);
    assert.equal(run.body.params.maxResults, 50);
    assert.equal(run.body.counts.eligible, 1);
    assert.equal(run.body.counts.excluded_sensitive, 1);
    const [c] = (await srv.api('GET', '/candidates', { user: REVIEWER })).body.items;
    assert.equal(c.is_synthetic, false);
    assert.ok(Date.parse(c.expires_at) - Date.now() <= 24 * 3600 * 1000 + 5000);
  });

  it('message drafting is disabled for real people in test mode', async () => {
    const [c] = (await srv.api('GET', '/candidates', { user: ADMIN })).body.items;
    const r = await srv.api('POST', `/candidates/${c.id}/drafts`, { user: ADMIN, body: {} });
    assert.equal(r.status, 403);
    assert.match(r.body.message, /disabled in live technical test mode/);
  });

  it('integration status reports test mode', async () => {
    const s = (await srv.api('GET', '/integrations/status', { user: ADMIN })).body;
    assert.equal(s.liveSource.testMode, true);
  });
});

describe('Bluesky client: PDS routing', () => {
  it('falls back to the login host when the DID document has no https PDS', async () => {
    const f = fakeFetch((url) => (url.includes('createSession') ? json(200, { accessJwt: fakeJwt(), refreshJwt: fakeJwt(), did: 'did:plc:me', didDoc: { service: [{ id: '#atproto_pds', serviceEndpoint: 'http://insecure' }] } }) : json(200, { posts: [] })));
    const c = createBlueskyClient({ service: 'https://bsky.social', identifier: 'a', appPassword: 'b', fetchImpl: f, wait: async () => {}, requestsPerSecond: 1000 });
    await c.searchPosts({ q: 'x' });
    assert.ok(f.calls.at(-1).url.startsWith('https://bsky.social/xrpc/app.bsky.feed.searchPosts'));
  });
});
