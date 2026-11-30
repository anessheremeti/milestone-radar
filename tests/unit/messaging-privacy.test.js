import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fakeFetch, json, testConfig } from '../helpers.js';
import { DEFAULT_SETTINGS } from '../../server/src/repositories/defaults.js';
import { createMemoryStore } from '../../server/src/repositories/memoryStore.js';
import { checkDraft } from '../../server/src/services/messaging/guardrails.js';
import { assertDraftingAllowed, createDraftGenerator } from '../../server/src/services/messaging/index.js';
import { TEMPLATE_VARIANTS, templateDraft } from '../../server/src/services/messaging/templates.js';
import { ELIGIBLE_EVENTS } from '../../shared/constants/index.js';
import { eraseAuthor, parseAuthorRef, purgeExpired, redactExcerpt, retentionFor, suppressionRefForAuthor } from '../../server/src/services/privacy/index.js';
import { detectLanguage, resolveLanguage } from '../../server/src/services/discovery/language.js';

const brand = DEFAULT_SETTINGS.brand;
const eligible = { review_status: 'pending', assessment: { classification: 'ALLOW_REVIEW', message_generation_allowed: true, event_category: 'home_purchase' } };

describe('Message guardrails', () => {
  it('every offline template variant passes the guardrails for every eligible category', () => {
    for (const category of ELIGIBLE_EVENTS) {
      for (let v = 0; v < TEMPLATE_VARIANTS * 2; v += 1) {
        const t = templateDraft({ category, variant: v, brand });
        assert.deepEqual(checkDraft(t.message, brand).violations, [], `${category}#${v}`);
      }
    }
  });

  for (const [label, text, id] of [
    ['urgency', 'Hi, AMANET here. Act now, limited time offer! No pressure.', 'urgency'],
    ['fear', 'Hi from AMANET. If something happens to you, your family needs cover. No pressure.', 'fear'],
    ['guarantee', 'Hi from AMANET, guaranteed best rates for you. No pressure.', 'guarantee'],
    ['assumption', 'Hi from AMANET. As a new homeowner, you need life insurance. No pressure.', 'assumption'],
    ['monitoring', 'Hi from AMANET, we have been following your posts. No pressure.', 'monitoring'],
    ['no identification', 'Hi! Congratulations on the new home. No pressure, just saying hello to you.', 'identification'],
    ['no opt-out', 'Hi, I am with AMANET, a life insurance company. Congratulations on the new home!', 'opt_out'],
    ['contact data', 'Hi from AMANET, call 555 123 4567 or visit https://x.example. No pressure.', 'contact_data'],
  ]) {
    it(`blocks ${label}`, () => assert.ok(checkDraft(text, brand).violations.some((v) => v.id === id)));
  }

  it('drafting is refused unless ALLOW_REVIEW + allowed + eligible + not rejected', () => {
    assert.doesNotThrow(() => assertDraftingAllowed(eligible));
    for (const bad of [
      { ...eligible, assessment: { ...eligible.assessment, classification: 'HOLD' } },
      { ...eligible, assessment: { ...eligible.assessment, message_generation_allowed: false } },
      { ...eligible, assessment: { ...eligible.assessment, event_category: 'bereavement' } },
      { ...eligible, review_status: 'rejected' },
      { review_status: 'pending', assessment: null },
    ]) {
      assert.throws(() => assertDraftingAllowed(bad));
    }
  });

  it('AI drafts that violate guardrails fall back to a safe template; no identifiers are sent', async () => {
    const f = fakeFetch(() => json(200, { choices: [{ message: { content: JSON.stringify({ message: 'AMANET: act now before it is too late! Guaranteed!', tone_notes: 'x' }) } }] }));
    const gen = createDraftGenerator(testConfig({ AI_PROVIDER: 'openai', OPENAI_API_KEY: 'sk-test' }), { fetchImpl: f });
    const out = await gen.generate({ candidate: { ...eligible, excerpt: 'We closed on our first home', author_ref: 'did:plc:x' }, brand });
    assert.equal(out.generator, 'template-v1');
    assert.equal(out.guardrails.ok, true);
    assert.equal(out.fallback_reason, 'guardrails');
    assert.equal(f.calls.length, 3); // first draft + two guided repairs, then fallback
    for (const c of f.calls) {
      assert.ok(!c.init.body.includes('did:plc'), 'author identifiers must never be sent for drafting');
    }
  });
});

describe('Privacy utilities', () => {
  it('redacts emails, phones, links, mentions and addresses from excerpts, and caps length', () => {
    const r = redactExcerpt('Call 555-201-3344, mail a.b@example.com, see https://x.y, ping @friend.bsky.social, at 12 Elm Street. ' + 'x'.repeat(400));
    for (const leak of ['555-201', 'a.b@example.com', 'https://', '@friend', 'Elm Street']) assert.ok(!r.includes(leak), leak);
    assert.ok(r.length <= 280);
  });

  it('HOLD retention is shorter than ALLOW_REVIEW retention', () => {
    const now = Date.parse('2026-01-01T00:00:00Z');
    assert.equal(retentionFor('HOLD', DEFAULT_SETTINGS.retention, now), '2026-01-04T00:00:00.000Z');
    assert.equal(retentionFor('ALLOW_REVIEW', DEFAULT_SETTINGS.retention, now), '2026-01-15T00:00:00.000Z');
  });

  it('purges expired candidates, suppressions and old audit events', async () => {
    const s = createMemoryStore();
    const past = new Date(Date.now() - 1000).toISOString();
    const future = new Date(Date.now() + 86_400_000).toISOString();
    const base = { source: 'synthetic', source_cid: 'c', author_ref: 'synthetic:persona-1', post_url: null, excerpt: 'e', language: 'en', is_synthetic: true, review_status: 'pending' };
    await s.insertCandidate({ ...base, source_uri: 'synthetic://post/a', expires_at: past }, { classification: 'HOLD', event_category: 'home_purchase' });
    await s.insertCandidate({ ...base, source_uri: 'synthetic://post/b', expires_at: future }, { classification: 'HOLD', event_category: 'home_purchase' });
    await s.addSuppression({ ref_hash: 'a'.repeat(64), kind: 'excluded_post', expires_at: past });
    await s.addSuppression({ ref_hash: 'b'.repeat(64), kind: 'author_objection', expires_at: null });
    const r = await purgeExpired(s, { retention: DEFAULT_SETTINGS.retention });
    assert.equal(r.candidates, 1);
    assert.equal(r.suppressions, 1);
    assert.equal((await s.listCandidates()).length, 1);
    assert.equal(await s.isSuppressed('b'.repeat(64)), true, 'objections never expire');
  });

  it('erasure deletes all of an author\'s data and suppresses them going forward', async () => {
    const s = createMemoryStore();
    const base = { source: 'bluesky', source_cid: 'c', post_url: null, excerpt: 'e', language: 'en', is_synthetic: false, review_status: 'pending', expires_at: new Date(Date.now() + 1e7).toISOString() };
    await s.insertCandidate({ ...base, source: 'synthetic', is_synthetic: true, source_uri: 'synthetic://post/1', author_ref: 'did:plc:abc' }, { classification: 'HOLD', event_category: 'marriage' });
    await s.insertCandidate({ ...base, source: 'synthetic', is_synthetic: true, source_uri: 'synthetic://post/2', author_ref: 'did:plc:other' }, { classification: 'HOLD', event_category: 'marriage' });
    const r = await eraseAuthor(s, 'did:plc:abc');
    assert.equal(r.deleted_candidates, 1);
    assert.equal(await s.isSuppressed(suppressionRefForAuthor('did:plc:abc')), true);
  });

  it('parses erasure references (DID, at:// URI, bsky.app URL); rejects junk', () => {
    assert.equal(parseAuthorRef('did:plc:abc123'), 'did:plc:abc123');
    assert.equal(parseAuthorRef('at://did:plc:abc/app.bsky.feed.post/1'), 'did:plc:abc');
    assert.equal(parseAuthorRef('https://bsky.app/profile/did:plc:abc/post/1'), 'did:plc:abc');
    assert.equal(parseAuthorRef('robert; drop table'), null);
  });

  it('language detection prioritises English and filters others', () => {
    assert.equal(detectLanguage('We just closed on our first home and the keys are ours').language, 'en');
    assert.equal(detectLanguage('Sot u martuam! Faleminderit të gjithëve për urimet dhe për dashurinë.').language, 'sq');
    assert.equal(resolveLanguage({ text: 'Acabamos de comprar nuestra primera casa, estamos muy felices', langs: ['es'] }).inTarget, false);
    assert.equal(resolveLanguage({ text: 'Married!', langs: ['en'] }).inTarget, true);
    assert.equal(resolveLanguage({ text: 'We are so happy about the new house', langs: ['ja'] }).inTarget, false);
  });
});
