import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { ADMIN, ANALYST, REVIEWER, startServer, testConfig } from '../helpers.js';
import { loadConfig } from '../../server/src/config/index.js';

const QUERIES = ['"first home"', '"got married"', '"own business"', 'baby', 'house', 'wedding', '"new job"', 'passed', 'diagnosis'];

describe('API: configuration safety locks', () => {
  it('refuses live Bluesky mode without an approval reference', () => {
    assert.throws(() => testConfig({ DATA_MODE: 'bluesky', AUTH_MODE: 'supabase' }), /locked/);
    assert.throws(() => testConfig({ DATA_MODE: 'bluesky', LIVE_SOURCE_ENABLED: 'true', AUTH_MODE: 'supabase' }), /locked/);
  });
  it('refuses demo auth in production or with live data', () => {
    assert.throws(() => loadConfig({ NODE_ENV: 'production', AUTH_MODE: 'dev' }), /only allowed/);
  });
  it('refuses openai without a key', () => assert.throws(() => testConfig({ AI_PROVIDER: 'openai' }), /OPENAI_API_KEY/));
  it('groq preset: requires GROQ_API_KEY, uses the OpenAI-compatible endpoint, marked external', () => {
    assert.throws(() => testConfig({ AI_PROVIDER: 'groq' }), /GROQ_API_KEY/);
    const c = testConfig({ AI_PROVIDER: 'groq', GROQ_API_KEY: 'gsk_test' });
    assert.equal(c.ai.baseUrl, 'https://api.groq.com/openai/v1');
    assert.equal(c.ai.external, true);
  });
  it('ollama preset: no key, local endpoint, data stays on the machine', () => {
    const c = testConfig({ AI_PROVIDER: 'ollama' });
    assert.equal(c.ai.baseUrl, 'http://localhost:11434/v1');
    assert.equal(c.ai.external, false);
    assert.equal(c.ai.model, 'qwen2.5:7b');
  });
  it('outbound messaging is hard-disabled', () => assert.equal(testConfig().outboundMessagingEnabled, false));
});

describe('API: authentication & authorisation', () => {
  let srv;
  before(async () => (srv = await startServer()));
  after(() => srv.close());

  it('rejects unauthenticated and forged tokens', async () => {
    assert.equal((await srv.api('GET', '/overview')).status, 401);
    assert.equal((await srv.api('GET', '/overview', { token: 'dev:not-a-user' })).status, 401);
    assert.equal((await srv.api('GET', '/overview', { token: 'eyJhbGciOiJub25lIn0.e30.' })).status, 401);
  });

  it('sets security headers and hides the framework', async () => {
    const r = await srv.api('GET', '/health');
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('x-powered-by'), null);
  });

  it('analyst is read-only', async () => {
    assert.equal((await srv.api('GET', '/overview', { user: ANALYST })).status, 200);
    assert.equal((await srv.api('POST', '/discovery/runs', { user: ANALYST, body: { queries: ['house'] } })).status, 403);
    assert.equal((await srv.api('PUT', '/settings', { user: ANALYST, body: {} })).status, 403);
  });

  it('reviewer cannot administer', async () => {
    assert.equal((await srv.api('GET', '/users', { user: REVIEWER })).status, 403);
    assert.equal((await srv.api('POST', '/privacy/erasure', { user: REVIEWER, body: { reference: 'did:plc:abc' } })).status, 403);
    assert.equal((await srv.api('GET', '/audit', { user: REVIEWER })).status, 403);
  });

  it('admin can manage roles but not their own', async () => {
    assert.equal((await srv.api('PATCH', `/users/${ADMIN.id}/role`, { user: ADMIN, body: { role: 'analyst' } })).status, 400);
    const r = await srv.api('PATCH', `/users/${ANALYST.id}/role`, { user: ADMIN, body: { role: 'analyst' } });
    assert.equal(r.status, 200);
  });

  it('validates input strictly', async () => {
    assert.equal((await srv.api('POST', '/discovery/runs', { user: REVIEWER, body: { queries: [] } })).status, 400);
    assert.equal((await srv.api('POST', '/discovery/runs', { user: REVIEWER, body: { queries: ['from:someone.bsky.social'] } })).status, 400);
    assert.equal((await srv.api('POST', '/discovery/runs', { user: REVIEWER, body: { queries: ['house'], language: 'de' } })).status, 400);
    assert.equal((await srv.api('POST', '/discovery/runs', { user: REVIEWER, body: { queries: ['house'], extra: 1 } })).status, 400);
    // Reversed date range can never match anything → rejected with a clear message.
    const reversed = await srv.api('POST', '/discovery/runs', { user: REVIEWER, body: { queries: ['house'], since: '2026-09-09', until: '2026-07-30' } });
    assert.equal(reversed.status, 400);
    assert.match(JSON.stringify(reversed.body.details), /earlier than/);
    assert.equal((await srv.api('POST', '/search-configs', { user: REVIEWER, body: { name: 'x', queries: ['house'], since: '2026-09-09', until: '2026-07-30' } })).status, 400);
  });

  it('there is no endpoint for direct messages or bulk outreach', async () => {
    for (const path of ['/messages/send', '/outreach', '/candidates/x/contact', '/drafts/x/dm', '/drafts/send-all']) {
      assert.equal((await srv.api('POST', path, { user: ADMIN, body: {} })).status, 404, path);
    }
  });

  it('posting a reply requires explicit confirmation and is off by default', async () => {
    assert.equal((await srv.api('POST', '/drafts/x/send', { user: ADMIN, body: {} })).status, 400); // no { confirm: true }
    assert.equal((await srv.api('POST', '/drafts/x/send', { user: ADMIN, body: { confirm: true } })).status, 403); // OUTBOUND_MODE=off
  });
});

describe('API: end-to-end human-in-the-loop workflow (synthetic mode)', () => {
  let srv;
  let session;
  before(async () => {
    srv = await startServer();
    session = (await srv.api('POST', '/discovery/runs', { user: REVIEWER, body: { queries: QUERIES } })).body;
  });
  after(() => srv.close());

  it('discovery run completes with aggregate counts', () => {
    assert.equal(session.status, 'completed');
    assert.ok(session.counts.processed > 20);
    assert.ok(session.counts.excluded_sensitive >= 10);
    assert.ok(session.counts.eligible >= 10);
    assert.ok(session.counts.filtered_language >= 1);
  });

  it('EXCLUDED content is never persisted or exposed', async () => {
    const { items } = (await srv.api('GET', '/candidates', { user: ANALYST })).body;
    assert.ok(items.length > 0);
    for (const c of items) {
      assert.ok(['ALLOW_REVIEW', 'HOLD'].includes(c.assessment.classification));
      assert.ok(!/passed away|funeral|cancer|chemo|divorce|laid off|debt|depression|panic attack|I'm 16/i.test(c.excerpt || ''), c.excerpt);
      assert.equal(c.is_synthetic, true);
      if (c.assessment.classification === 'HOLD') assert.equal(c.assessment.relevance_score, null);
    }
    const stats = (await srv.api('GET', '/overview', { user: ANALYST })).body.stats;
    assert.equal(stats.excluded_sensitive, session.counts.excluded_sensitive);
  });

  it('PII is redacted in stored excerpts', async () => {
    const { items } = (await srv.api('GET', '/candidates', { user: ANALYST })).body;
    for (const c of items) assert.ok(!/555-201|@example\.com|@friend/.test(c.excerpt), c.excerpt);
  });

  it('re-running the same search does not re-process (dedupe + suppression)', async () => {
    const again = (await srv.api('POST', '/discovery/runs', { user: REVIEWER, body: { queries: QUERIES } })).body;
    assert.equal(again.counts.processed, 0);
    assert.ok(again.counts.duplicates + again.counts.suppressed > 0);
  });

  it('HOLD candidates cannot get drafts', async () => {
    const hold = (await srv.api('GET', '/candidates?classification=HOLD', { user: REVIEWER })).body.items[0];
    assert.ok(hold);
    assert.equal((await srv.api('POST', `/candidates/${hold.id}/drafts`, { user: REVIEWER, body: {} })).status, 403);
  });

  it('full flow: inspect → approve candidate → draft → edit → guardrails → approve draft (not sent)', async () => {
    const top = (await srv.api('GET', '/candidates?classification=ALLOW_REVIEW', { user: REVIEWER })).body.items[0];
    assert.ok(top.assessment.relevance_score > 0);

    const ctx = await srv.api('GET', `/candidates/${top.id}/context`, { user: REVIEWER });
    assert.equal(ctx.body.exists, true);

    const draft = (await srv.api('POST', `/candidates/${top.id}/drafts`, { user: REVIEWER, body: {} })).body;
    assert.equal(draft.status, 'draft');
    assert.match(draft.text, /AMANET/);
    assert.deepEqual(draft.guardrail_violations, []);

    // Cannot approve a draft before the candidate itself is approved by a human.
    assert.equal((await srv.api('POST', `/drafts/${draft.id}/approve`, { user: REVIEWER })).status, 409);
    assert.equal((await srv.api('POST', `/candidates/${top.id}/review`, { user: REVIEWER, body: { decision: 'approved', note: 'Relevant' } })).status, 200);

    // A human edit that introduces pressure is saved with violations and CANNOT be approved.
    const bad = (await srv.api('PATCH', `/drafts/${draft.id}`, { user: REVIEWER, body: { text: draft.text + ' Act now, limited time!' } })).body;
    assert.ok(bad.guardrail_violations.some((v) => v.id === 'urgency'));
    const blocked = await srv.api('POST', `/drafts/${draft.id}/approve`, { user: REVIEWER });
    assert.equal(blocked.status, 409);

    await srv.api('PATCH', `/drafts/${draft.id}`, { user: REVIEWER, body: { text: draft.text } });
    const ok = await srv.api('POST', `/drafts/${draft.id}/approve`, { user: REVIEWER });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.status, 'approved_not_sent');

    // Analysts never see draft text.
    const asAnalyst = (await srv.api('GET', `/candidates/${top.id}`, { user: ANALYST })).body;
    assert.deepEqual(asAnalyst.drafts, []);
    const asReviewer = (await srv.api('GET', `/candidates/${top.id}`, { user: REVIEWER })).body;
    assert.equal(asReviewer.review_history.length, 1);
  });

  it('review state machine rejects invalid transitions; only admins reopen rejected items', async () => {
    const c = (await srv.api('GET', '/candidates?classification=ALLOW_REVIEW&status=pending', { user: REVIEWER })).body.items[0];
    assert.equal((await srv.api('POST', `/candidates/${c.id}/review`, { user: REVIEWER, body: { decision: 'rejected' } })).status, 200);
    assert.equal((await srv.api('POST', `/candidates/${c.id}/review`, { user: REVIEWER, body: { decision: 'approved' } })).status, 409);
    assert.equal((await srv.api('POST', `/candidates/${c.id}/review`, { user: REVIEWER, body: { decision: 'pending' } })).status, 403);
    assert.equal((await srv.api('POST', `/candidates/${c.id}/review`, { user: ADMIN, body: { decision: 'pending' } })).status, 200);
  });

  it('settings: admin can tune weights (normalised) but cannot lower the confidence floor below 0.5', async () => {
    const s = (await srv.api('GET', '/settings', { user: ADMIN })).body;
    s.scoring.weights = { confidence: 1, explicitness: 1, offering_relevance: 1, context_sufficiency: 1 };
    const saved = await srv.api('PUT', '/settings', { user: ADMIN, body: s });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.scoring.weights.confidence, 0.25);
    s.scoring.minConfidence = 0.1;
    assert.equal((await srv.api('PUT', '/settings', { user: ADMIN, body: s })).status, 400);
  });

  it('erasure + audit trail without content', async () => {
    const c = (await srv.api('GET', '/candidates', { user: ADMIN })).body.items[0];
    const r = await srv.api('POST', '/privacy/erasure', { user: ADMIN, body: { reference: c.author_ref } });
    assert.equal(r.status, 200);
    assert.equal(r.body.deleted_candidates, 1);
    assert.equal((await srv.api('GET', `/candidates/${c.id}`, { user: ADMIN })).status, 404);

    const audit = (await srv.api('GET', '/audit', { user: ADMIN })).body.items;
    const actions = audit.map((e) => e.action);
    for (const a of ['discovery.completed', 'review.approved', 'draft.generated', 'draft.approved_not_sent', 'privacy.erasure', 'settings.updated']) {
      assert.ok(actions.includes(a), a);
    }
    const blob = JSON.stringify(audit);
    assert.ok(!blob.includes(c.author_ref), 'audit must not record whose data was erased');
    assert.ok(!/closed on|got married|baby/i.test(blob), 'audit must not contain post content');
  });

  it('retention purge endpoint works', async () => {
    const r = await srv.api('POST', '/privacy/purge', { user: ADMIN });
    assert.equal(r.status, 200);
    assert.ok('candidates' in r.body);
  });
});
