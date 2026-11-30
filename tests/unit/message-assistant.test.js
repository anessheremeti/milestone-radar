// Message assistant: guardrail hardening, the draft → verify → repair loop, template fallback,
// shared AI client, and the live-test-mode rule (real people blocked, synthetic allowed).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ADMIN, fakeFetch, json, testConfig } from '../helpers.js';
import { createContext } from '../../server/src/app.js';
import { DEFAULT_SETTINGS } from '../../server/src/repositories/defaults.js';
import { createMemoryStore } from '../../server/src/repositories/memoryStore.js';
import { createAuditService } from '../../server/src/services/audit/index.js';
import { checkDraft, cleanDraftText, normalizeForChecks } from '../../server/src/services/messaging/guardrails.js';
import { DEFAULT_MAX_ATTEMPTS, FALLBACK, createDraftGenerator } from '../../server/src/services/messaging/index.js';
import { createReviewService } from '../../server/src/services/review/index.js';
import { evaluateDrafts, loadEligibleCandidates } from '../../server/scripts/evaluate-drafts.js';

const brand = DEFAULT_SETTINGS.brand;
const SIG = brand.senderSignature;
const GOOD = `Hi, I'm with AMANET, a life insurance company. Congratulations on the new home! Happy to share general information if it's ever useful. No need to reply.\n${SIG}`;
const candidate = (extra = {}) => ({
  review_status: 'pending',
  assessment: { classification: 'ALLOW_REVIEW', message_generation_allowed: true, event_category: 'home_purchase' },
  ...extra,
});
const ids = (text) => checkDraft(text, brand).violations.map((v) => v.id);
const modelReply = (message) => json(200, { choices: [{ message: { content: JSON.stringify({ message, tone_notes: 'Warm, brief.' }) } }] });
const aiConfig = () => testConfig({ AI_PROVIDER: 'openai', OPENAI_API_KEY: 'sk-test' });

describe('Guardrails: hardened against typographic bypasses', () => {
  it('the reference good draft passes', () => assert.deepEqual(ids(GOOD), []));

  for (const [label, text, id] of [
    ['non-breaking hyphen (risk‑free)', GOOD.replace('Congratulations', 'Totally risk\u2011free cover. Congratulations'), 'guarantee'],
    ['curly apostrophe (Don’t wait)', GOOD.replace('Congratulations', 'Don\u2019t wait! Congratulations'), 'urgency'],
    ['zero-width split (guar​antee)', GOOD.replace('Congratulations', 'We guar\u200Bantee it. Congratulations'), 'guarantee'],
    ['full-width letters', GOOD.replace('Congratulations', '\uFF41\uFF43\uFF54 \uFF4E\uFF4F\uFF57. Congratulations'), 'urgency'],
    ['misspelt signature (AMANUT)', GOOD.replace(SIG, '— The AMANUT team'), 'signature'],
    ['missing signature', GOOD.replace(`\n${SIG}`, ''), 'signature'],
    ['emoji', GOOD.replace('home!', 'home! 🏡'), 'emoji'],
    ['indirect fear (protect what matters most)', GOOD.replace('Congratulations', 'We protect what matters most. Congratulations'), 'fear'],
  ]) {
    it(`flags ${label}`, () => assert.ok(ids(text).includes(id), `${label}: ${ids(text)}`));
  }

  for (const optOut of ['No reply needed.', 'You don\u2019t need to reply.', 'A no-obligation overview.', 'Feel free to ignore this message.']) {
    it(`accepts the opt-out "${optOut}"`, () => assert.deepEqual(ids(GOOD.replace('No need to reply.', optOut)), []));
  }

  it('a signature with a different dash style still counts as the signature', () => {
    assert.deepEqual(ids(GOOD.replace(SIG, SIG.replace('\u2014', '\u2013'))), []);
  });

  it('normalises only for checks; cleanDraftText keeps wording and tidies characters', () => {
    assert.equal(normalizeForChecks('don\u2019t\u00A0risk\u2011free'), "don't risk-free");
    assert.equal(cleanDraftText('  life\u2011insurance\u200B\n\n\n\nok  '), 'life-insurance\n\nok');
  });
});

describe('Draft generator: draft → verify → repair → fallback', () => {
  it('revises a failing draft using the concrete violations, then accepts it', async () => {
    const f = fakeFetch((_u, _i, n) => modelReply(n === 1 ? GOOD.replace(SIG, '— The AMANUT team') : GOOD));
    const out = await createDraftGenerator(aiConfig(), { fetchImpl: f }).generate({ candidate: candidate(), brand });
    assert.equal(out.source, 'ai');
    assert.equal(out.attempts, 2);
    assert.equal(out.fallback_reason, null);
    assert.equal(out.prompt_version, 'reply.v1');
    const second = JSON.parse(f.calls[1].init.body).messages;
    assert.equal(second.at(-2).role, 'assistant'); // the model sees its own failed draft…
    assert.match(second.at(-1).content, /Must end with the signature/); // …and why it failed
  });

  it('falls back to a compliant template after DEFAULT_MAX_ATTEMPTS failing drafts', async () => {
    const f = fakeFetch(() => modelReply('AMANET: act now before it is too late! Guaranteed!'));
    const out = await createDraftGenerator(aiConfig(), { fetchImpl: f }).generate({ candidate: candidate(), brand });
    assert.equal(out.source, 'template');
    assert.equal(out.fallback_reason, FALLBACK.GUARDRAILS);
    assert.equal(f.calls.length, DEFAULT_MAX_ATTEMPTS);
    assert.equal(out.guardrails.ok, true);
  });

  it('a provider error falls back immediately (no hammering) and says why', async () => {
    const f = fakeFetch(() => json(401, { error: { message: 'bad key' } }));
    const out = await createDraftGenerator(aiConfig(), { fetchImpl: f }).generate({ candidate: candidate(), brand });
    assert.equal(out.fallback_reason, FALLBACK.PROVIDER_ERROR);
    assert.equal(f.calls.length, 1);
    assert.equal(checkDraft(out.text, brand).ok, true);
  });

  it('unparseable output is retried and reported as invalid_output', async () => {
    const f = fakeFetch(() => json(200, { choices: [{ message: { content: '{"oops":' } }] }));
    const out = await createDraftGenerator(aiConfig(), { fetchImpl: f }).generate({ candidate: candidate(), brand });
    assert.equal(out.fallback_reason, FALLBACK.INVALID_OUTPUT);
    assert.equal(f.calls.length, DEFAULT_MAX_ATTEMPTS);
  });

  it('sends the stored (redacted) excerpt for context — never handles, DIDs or URIs', async () => {
    const f = fakeFetch(() => modelReply(GOOD));
    await createDraftGenerator(aiConfig(), { fetchImpl: f }).generate({
      candidate: candidate({ excerpt: 'We closed on our first home [address]', author_ref: 'did:plc:abc', source_uri: 'at://did:plc:abc/post/1' }),
      brand,
    });
    const body = f.calls[0].init.body;
    assert.ok(body.includes('We closed on our first home'), 'the post is the context for a thoughtful reply');
    for (const leak of ['did:plc', 'at://']) assert.ok(!body.includes(leak), leak);
  });

  it('offline mode uses templates without reporting a fallback', async () => {
    const out = await createDraftGenerator(testConfig({ AI_PROVIDER: 'offline' })).generate({ candidate: candidate(), brand });
    assert.deepEqual([out.source, out.fallback_reason, out.attempts], ['template', null, 0]);
  });
});

describe('Shared AI client', () => {
  it('classification and drafting use the same client (one rate limit and token budget)', async () => {
    const calls = [];
    const aiClient = { provider: 'fake', model: 'm1', complete: async (messages) => (calls.push(messages[0].content.slice(0, 40)), JSON.stringify({ message: GOOD, tone_notes: 'x' })) };
    const ctx = createContext(aiConfig(), { aiClient, store: createMemoryStore() });
    assert.equal(ctx.classifier.id, 'fake:m1');
    const out = await ctx.drafts.generate({ candidate: candidate(), brand });
    assert.equal(out.generator, 'fake:m1');
    assert.equal(calls.length, 1);
  });

  it('the evaluation harness runs end to end with a fake model and reports rates', async () => {
    const aiClient = { provider: 'fake', model: 'm1', complete: async () => JSON.stringify({ message: GOOD, tone_notes: 'x' }) };
    const r = await evaluateDrafts({ config: aiConfig(), candidates: loadEligibleCandidates(3), kinds: ['direct_message'], deps: { aiClient } });
    assert.equal(r.suggestions, 3);
    assert.equal(r.ai_accepted_rate, 1);
    assert.equal(r.non_compliant_final, 0);
  });
});

describe('Live test mode: real people blocked, synthetic candidates draftable', () => {
  async function setup(isSynthetic) {
    const store = createMemoryStore();
    const c = await store.insertCandidate(
      { source: 'synthetic', source_uri: `x://${isSynthetic}`, author_ref: 'a', excerpt: 'e', language: 'en', is_synthetic: isSynthetic, review_status: 'pending' },
      { classification: 'ALLOW_REVIEW', message_generation_allowed: true, event_category: 'marriage', safety_flags: [], decision_reasons: [] },
    );
    const review = createReviewService({
      store,
      audit: createAuditService(store),
      drafts: createDraftGenerator(testConfig({ AI_PROVIDER: 'offline' })),
      draftingBlockedReason: 'blocked for real people',
    });
    return { store, review, c };
  }

  it('refuses drafting for a real (non-synthetic) candidate', async () => {
    const { review, c } = await setup(false);
    await assert.rejects(review.generateDraft({ candidateId: c.id, user: ADMIN }), /blocked for real people/);
  });

  it('allows drafting for a synthetic candidate and audits metadata only', async () => {
    const { store, review, c } = await setup(true);
    const d = await review.generateDraft({ candidateId: c.id, user: ADMIN });
    assert.equal(d.source, 'template');
    const [ev] = await store.listAuditEvents({ limit: 1 });
    assert.equal(ev.action, 'draft.generated');
    assert.ok(!JSON.stringify(ev).includes(d.text.slice(0, 30)), 'audit must not contain draft text');
  });
});
