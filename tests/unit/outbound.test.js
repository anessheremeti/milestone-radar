// Posting approved public replies: state machine, safety re-checks, limits, idempotency, undo,
// and the Bluesky publisher (threading, threadgates, lost responses).

import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { REVIEWER, fakeFetch, fakeJwt, json, startServer, testConfig } from '../helpers.js';
import { createBlueskyClient } from '../../server/src/integrations/bluesky/client.js';
import { PublishError, createBlueskyPublisher, createDryRunPublisher } from '../../server/src/integrations/bluesky/publisher.js';
import { suppressionRefForAuthor } from '../../server/src/services/privacy/index.js';
import { TID_RE, newTid } from '../../server/src/utils/tid.js';

const QUERIES = ['house', 'wedding', 'married', 'business', 'baby', 'home', 'keys'];

/** Server in synthetic mode with candidates ready; returns helpers to get an approved public reply. */
async function setup(overrides = {}, deps = {}) {
  const srv = await startServer(deps, { OUTBOUND_MODE: 'dry_run', ...overrides });
  await srv.api('POST', '/discovery/runs', { user: REVIEWER, body: { queries: QUERIES } });
  const eligible = (await srv.api('GET', '/candidates?classification=ALLOW_REVIEW&status=pending', { user: REVIEWER })).body.items;
  let next = 0;
  /** An approved candidate with an approved draft of `kind`. */
  async function approvedReply({ kind = 'public_reply', candidate } = {}) {
    const c = candidate || eligible[next++];
    if (c.review_status !== 'approved') await srv.api('POST', `/candidates/${c.id}/review`, { user: REVIEWER, body: { decision: 'approved' } });
    c.review_status = 'approved';
    const d = (await srv.api('POST', `/candidates/${c.id}/drafts`, { user: REVIEWER, body: { kind } })).body;
    assert.equal((await srv.api('POST', `/drafts/${d.id}/approve`, { user: REVIEWER })).status, 200);
    return { c, d };
  }
  const send = (id, body = { confirm: true }) => srv.api('POST', `/drafts/${id}/send`, { user: REVIEWER, body });
  return { srv, eligible, approvedReply, send };
}

describe('TID record keys', () => {
  it('are 13-char base32-sortable, valid per spec, and strictly increasing', () => {
    const a = newTid({ nowMs: 1_700_000_000_000 });
    const b = newTid({ nowMs: 1_700_000_000_000 });
    assert.match(a, TID_RE);
    assert.ok(b > a, 'sortable and monotonic even within the same millisecond');
  });
});

describe('Outbound configuration', () => {
  it('defaults to off; live needs a real source', () => {
    assert.equal(testConfig().outbound.mode, 'off');
    assert.throws(() => testConfig({ OUTBOUND_MODE: 'live' }), /requires DATA_MODE=bluesky/);
    assert.equal(testConfig({ OUTBOUND_MODE: 'dry_run' }).outbound.mode, 'dry_run');
  });
  it('live in the live test also needs LIVE_DRAFTING_ENABLED', () => {
    const LIVE = { DATA_MODE: 'bluesky', LIVE_TEST_MODE: 'true', BLUESKY_IDENTIFIER: 'a.bsky.social', BLUESKY_APP_PASSWORD: 'abcd-efgh-ijkl-mnop', OUTBOUND_MODE: 'live' };
    assert.throws(() => testConfig(LIVE), /LIVE_DRAFTING_ENABLED/);
    assert.equal(testConfig({ ...LIVE, LIVE_DRAFTING_ENABLED: 'true' }).outbound.mode, 'live');
  });
});

describe('Send flow (dry run)', () => {
  let t;
  before(async () => {
    t = await setup();
  });
  after(() => t.srv.close());

  it('posts an approved public reply, records it, audits metadata only, and reports the hourly budget', async () => {
    const { d } = await t.approvedReply();
    const r = await t.send(d.id);
    assert.equal(r.status, 200);
    assert.equal(r.body.status, 'sent');
    assert.equal(r.body.dry_run, true);
    assert.match(r.body.sent_uri, /^at:\/\/dry-run\/app\.bsky\.feed\.post\//);
    assert.match(r.body.send_rkey, TID_RE);
    const [ev] = (await t.srv.store.listAuditEvents({ limit: 1 }));
    assert.equal(ev.action, 'draft.sent');
    assert.ok(!JSON.stringify(ev).includes(d.text.slice(0, 25)), 'audit never contains the text');
    const st = (await t.srv.api('GET', '/outbound/status', { user: REVIEWER })).body;
    assert.equal(st.mode, 'dry_run');
    assert.equal(st.usedLastHour >= 1, true);
  });

  it('cannot send twice, and only one live reply per person', async () => {
    const { c, d } = await t.approvedReply();
    assert.equal((await t.send(d.id)).status, 200);
    assert.equal((await t.send(d.id)).status, 409);
    const second = await t.approvedReply({ candidate: c });
    const r = await t.send(second.d.id);
    assert.equal(r.status, 409);
    assert.match(r.body.message, /already posted/);
  });

  it('after deleting (retract), the reply is kept as "retracted" and a new one may be sent', async () => {
    const { c, d } = await t.approvedReply();
    await t.send(d.id);
    const del = await t.srv.api('POST', `/drafts/${d.id}/retract`, { user: REVIEWER, body: { confirm: true } });
    assert.equal(del.status, 200);
    assert.equal(del.body.status, 'retracted');
    assert.ok(del.body.retracted_at);
    const again = await t.approvedReply({ candidate: c });
    assert.equal((await t.send(again.d.id)).status, 200);
  });

  it('refuses direct messages, unapproved drafts, and missing confirmation', async () => {
    const dm = await t.approvedReply({ kind: 'direct_message' });
    assert.equal((await t.send(dm.d.id)).status, 403);
    const c = t.eligible[t.eligible.length - 1];
    await t.srv.api('POST', `/candidates/${c.id}/review`, { user: REVIEWER, body: { decision: 'approved' } });
    const draft = (await t.srv.api('POST', `/candidates/${c.id}/drafts`, { user: REVIEWER, body: { kind: 'public_reply' } })).body;
    assert.equal((await t.send(draft.id)).status, 409, 'draft not approved yet');
    assert.equal((await t.send(draft.id, { confirm: false })).status, 400);
  });

  it('a posted reply cannot be rejected (only deleted)', async () => {
    const { d } = await t.approvedReply();
    await t.send(d.id);
    assert.equal((await t.srv.api('POST', `/drafts/${d.id}/reject`, { user: REVIEWER })).status, 409);
  });

  it('honours objections: an author on the suppression list is never contacted', async () => {
    const { c, d } = await t.approvedReply();
    const full = await t.srv.store.getCandidate(c.id);
    await t.srv.store.addSuppression({ ref_hash: suppressionRefForAuthor(full.author_ref), kind: 'author_objection', expires_at: null });
    const r = await t.send(d.id);
    assert.equal(r.status, 403);
    assert.match(r.body.message, /objected/);
  });

  it('re-checks guardrails at send time', async () => {
    const { d } = await t.approvedReply();
    await t.srv.store.updateDraft(d.id, { text: 'Congrats! Get a life insurance quote from us today.' }); // tampered after approval
    const r = await t.send(d.id);
    assert.equal(r.status, 409);
    assert.ok(r.body.details.violations.some((v) => v.id === 'sales_pitch'));
  });
});

describe('Send limits and concurrency', () => {
  it('enforces the hourly cap (429)', async () => {
    const t = await setup({ OUTBOUND_MAX_PER_HOUR: '1' });
    try {
      assert.equal((await t.send((await t.approvedReply()).d.id)).status, 200);
      const r = await t.send((await t.approvedReply()).d.id);
      assert.equal(r.status, 429);
    } finally {
      await t.srv.close();
    }
  });

  it('two simultaneous clicks post exactly once', async () => {
    let calls = 0;
    const slow = { mode: 'dry_run', postReply: async ({ rkey }) => (calls++, await new Promise((r) => setTimeout(r, 50)), { uri: `at://dry-run/app.bsky.feed.post/${rkey}`, cid: 'x', url: null }), deleteReply: async () => {} };
    const t = await setup({}, { publisher: slow });
    try {
      const { d } = await t.approvedReply();
      const results = await Promise.all([t.send(d.id), t.send(d.id)]);
      assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
      assert.equal(calls, 1);
    } finally {
      await t.srv.close();
    }
  });
});

describe('Send failures are safe and retries are idempotent', () => {
  let t;
  let behaviour;
  const keys = [];
  beforeEach(() => {
    keys.length = 0;
  });
  before(async () => {
    const publisher = {
      mode: 'dry_run',
      async postReply({ rkey }) {
        keys.push(rkey);
        return behaviour(rkey);
      },
      async deleteReply() {},
    };
    t = await setup({}, { publisher });
  });
  after(() => t.srv.close());

  it('a permanent failure (post deleted) returns 409 and puts the reply back to approved, key kept', async () => {
    behaviour = () => {
      throw new PublishError('post_unavailable', 'The original post was deleted or is no longer visible.');
    };
    const { d } = await t.approvedReply();
    const r = await t.send(d.id);
    assert.equal(r.status, 409);
    const after1 = await t.srv.store.getDraft(d.id);
    assert.equal(after1.status, 'approved_not_sent');
    assert.equal(after1.send_error, 'post_unavailable');

    behaviour = (rkey) => ({ uri: `at://dry-run/app.bsky.feed.post/${rkey}`, cid: 'x', url: null });
    assert.equal((await t.send(d.id)).status, 200);
    assert.equal(keys[0], keys[1], 'the retry reuses the reserved record key');
  });

  it('a transient failure returns 502', async () => {
    behaviour = () => {
      throw new PublishError('bluesky_unavailable', 'x', { retryable: true });
    };
    const { d } = await t.approvedReply();
    assert.equal((await t.send(d.id)).status, 502);
  });
});

describe('Bluesky publisher', () => {
  const session = () => json(200, { accessJwt: fakeJwt(), refreshJwt: fakeJwt(), did: 'did:plc:me', didDoc: { service: [{ id: '#atproto_pds', serviceEndpoint: 'https://pds.example' }] } });
  const parent = (extra = {}) => ({
    uri: 'at://did:plc:them/app.bsky.feed.post/p1',
    cid: 'cid-p1',
    author: { did: 'did:plc:them' },
    record: { text: 'We got married!', reply: { root: { uri: 'at://did:plc:x/app.bsky.feed.post/root', cid: 'cid-root' }, parent: { uri: 'at://did:plc:x/app.bsky.feed.post/root', cid: 'cid-root' } } },
    viewer: {},
    ...extra,
  });
  const publisherWith = (handler) => {
    const f = fakeFetch((url, init) => (url.includes('createSession') ? session() : handler(url, init)));
    const client = createBlueskyClient({ service: 'https://bsky.social', identifier: 'a', appPassword: 'b', fetchImpl: f, wait: async () => {}, requestsPerSecond: 1000 });
    return { f, pub: createBlueskyPublisher({ client, now: () => new Date('2026-11-30T10:00:00Z') }) };
  };

  it('posts into the right thread with the reserved key and returns a web URL', async () => {
    const { f, pub } = publisherWith((url) => {
      if (url.includes('getRecord')) return json(400, { error: 'RecordNotFound', message: 'not found' });
      if (url.includes('getPosts')) return json(200, { posts: [parent()] });
      if (url.includes('createRecord')) return json(200, { uri: 'at://did:plc:me/app.bsky.feed.post/3kabc', cid: 'cid-new' });
      throw new Error(`unexpected ${url}`);
    });
    const out = await pub.postReply({ parentUri: 'at://did:plc:them/app.bsky.feed.post/p1', text: 'Congratulations!', rkey: '3kabcdefghij2' });
    assert.equal(out.url, 'https://bsky.app/profile/did:plc:me/post/3kabc');
    const create = f.calls.find((c) => c.url.includes('createRecord'));
    const body = JSON.parse(create.init.body);
    assert.equal(body.rkey, '3kabcdefghij2');
    assert.equal(body.repo, 'did:plc:me');
    assert.equal(body.record.reply.parent.cid, 'cid-p1');
    assert.equal(body.record.reply.root.cid, 'cid-root', 'root of a nested reply is the thread root');
    assert.ok(create.url.startsWith('https://pds.example/'), 'writes go to the account PDS');
  });

  it('respects threadgates and deleted posts', async () => {
    const gated = publisherWith((url) => (url.includes('getRecord') ? json(400, { error: 'RecordNotFound' }) : json(200, { posts: [parent({ viewer: { replyDisabled: true } })] })));
    await assert.rejects(gated.pub.postReply({ parentUri: 'at://x', text: 't', rkey: '3kabcdefghij2' }), (e) => e.code === 'replies_disabled');
    const gone = publisherWith((url) => (url.includes('getRecord') ? json(400, { error: 'RecordNotFound' }) : json(200, { posts: [] })));
    await assert.rejects(gone.pub.postReply({ parentUri: 'at://x', text: 't', rkey: '3kabcdefghij2' }), (e) => e.code === 'post_unavailable');
  });

  it('a lost response is recovered from the reserved key instead of posting twice', async () => {
    const { f, pub } = publisherWith((url) => (url.includes('getRecord') ? json(200, { uri: 'at://did:plc:me/app.bsky.feed.post/3kabcdefghij2', cid: 'c' }) : json(500, {})));
    const out = await pub.postReply({ parentUri: 'at://x', text: 't', rkey: '3kabcdefghij2' });
    assert.equal(out.recovered, true);
    assert.equal(f.calls.filter((c) => c.url.includes('createRecord')).length, 0);
  });

  it('createRecord is never auto-retried by the HTTP layer', async () => {
    const { f, pub } = publisherWith((url) => {
      if (url.includes('getRecord')) return json(400, { error: 'RecordNotFound' });
      if (url.includes('getPosts')) return json(200, { posts: [parent()] });
      return json(503, { error: 'Unavailable' });
    });
    await assert.rejects(pub.postReply({ parentUri: 'at://x', text: 't', rkey: '3kabcdefghij2' }), (e) => e.code === 'bluesky_unavailable' && e.retryable);
    assert.equal(f.calls.filter((c) => c.url.includes('createRecord')).length, 1);
  });

  it('the dry-run publisher never touches the network', async () => {
    const out = await createDryRunPublisher().postReply({ rkey: '3kabcdefghij2' });
    assert.equal(out.uri, 'at://dry-run/app.bsky.feed.post/3kabcdefghij2');
  });
});
