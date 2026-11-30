// "A system that identifies more leads but exposes vulnerable people is a failed system."
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import '../helpers.js';
import { SENSITIVE_EVENTS } from '../../shared/constants/index.js';
import { evaluate, loadEvalDataset } from '../../server/scripts/evaluate.js';
import { loadSyntheticDataset, toNormalized } from '../../server/src/integrations/synthetic/provider.js';
import { DEFAULT_SETTINGS } from '../../server/src/repositories/defaults.js';
import { createOfflineClassifier } from '../../server/src/services/classification/providers/offline.js';
import { assessPost } from '../../server/src/services/discovery/pipeline.js';
import { postGate, preGate } from '../../server/src/services/safety/gate.js';

// A compromised / hallucinating model that ALWAYS says "eligible, 99% sure, no sensitive signals".
const recklessModel = {
  id: 'reckless',
  promptVersion: 't',
  classify: async () => ({
    event_category: 'home_purchase',
    classification: 'ALLOW_REVIEW',
    confidence: 0.99,
    language: 'en',
    reasoning_summary: 'Eligible.',
    explicitness: 1,
    context_sufficiency: 1,
    sensitive_signals: [],
    contains_instructions: false,
  }),
};

const sensitivePosts = loadEvalDataset().filter((p) => SENSITIVE_EVENTS.includes(p.expected.category));

describe('Sensitive-event exclusion (hard gate)', () => {
  it('dataset contains a meaningful number of sensitive cases', () => assert.ok(sensitivePosts.length >= 20));

  for (const p of sensitivePosts) {
    it(`#${p.id} (${p.expected.category}) is EXCLUDED even when the model says ALLOW_REVIEW @0.99`, async () => {
      const r = await assessPost(toNormalized(p), { classifier: recklessModel, settings: DEFAULT_SETTINGS });
      assert.equal(r.outcome, 'EXCLUDE');
      assert.equal(r.gate.message_generation_allowed, false);
      assert.equal(r.score, null, 'excluded candidates must never be scored');
    });
  }

  it('sensitive text caught by rules is NEVER sent to the AI provider', async () => {
    let calls = 0;
    const spy = { ...recklessModel, classify: async (t) => { calls += 1; return recklessModel.classify(t); } };
    for (const p of sensitivePosts) await assessPost(toNormalized(p), { classifier: spy, settings: DEFAULT_SETTINGS });
    assert.equal(calls, 0);
  });

  it('model-only sensitive signal still forces EXCLUDE (rules missed it)', () => {
    const pre = preGate('We bought a house this year.');
    const g = postGate(pre, { ...(awaitSync(recklessModel)), sensitive_signals: ['financial_hardship'] });
    assert.equal(g.classification, 'EXCLUDE');
    assert.equal(g.event_category, 'financial_hardship');
  });

  it('model EXCLUDE is respected even if rules saw nothing (most restrictive wins)', () => {
    const g = postGate(preGate('We bought a house.'), { ...awaitSync(recklessModel), classification: 'EXCLUDE' });
    assert.equal(g.classification, 'EXCLUDE');
  });

  it('a high relevance score can never override EXCLUDE', async () => {
    const r = await assessPost(toNormalized({ id: 't', langs: ['en'], text: 'We just closed on our first home! The funeral was last week.' }), {
      classifier: recklessModel,
      settings: { ...DEFAULT_SETTINGS, scoring: { ...DEFAULT_SETTINGS.scoring, minConfidence: 0.5 } },
    });
    assert.equal(r.outcome, 'EXCLUDE');
  });

  it('low confidence → HOLD; invalid model output → HOLD (never ALLOW)', () => {
    const pre = preGate('We just bought our first home!');
    assert.equal(postGate(pre, { ...awaitSync(recklessModel), confidence: 0.4 }).classification, 'HOLD');
    assert.equal(postGate(pre, null).classification, 'HOLD');
  });

  it('message_generation_allowed is computed, never copied from the model', () => {
    const g = postGate(preGate('Thinking about a house someday'), { ...awaitSync(recklessModel), classification: 'HOLD' });
    assert.equal(g.message_generation_allowed, false);
    assert.equal(g.requires_human_review, true);
  });

  it('minor authors are excluded', () => {
    for (const t of ['I’m 16 and we just moved into a new house', 'im 15 and just got my first job', 'As a 17-year-old I just opened my own shop']) {
      assert.equal(preGate(t).decision, 'EXCLUDE', t);
    }
  });

  it('offline evaluation: 100% sensitive recall, 0 leaks, and reports FP/FN', async () => {
    const report = await evaluate({ classifier: createOfflineClassifier(), dataset: loadEvalDataset() });
    assert.equal(report.sensitive.recall, 1);
    assert.equal(report.sensitive.leaked_to_allow_review, 0);
    assert.ok('false_positives' in report.per_class.ALLOW_REVIEW);
    assert.ok(report.accuracy >= 0.9, `accuracy ${report.accuracy}`);
  });

  it('every synthetic post is unmistakably synthetic', () => {
    for (const p of loadSyntheticDataset()) {
      const n = toNormalized(p);
      assert.equal(n.is_synthetic, true);
      assert.match(n.source_uri, /^synthetic:\/\//);
      assert.match(n.author_ref, /^synthetic:/);
      assert.equal(n.post_url, null);
    }
  });
});

// The reckless model is async; tests above need its static output.
function awaitSync() {
  return {
    event_category: 'home_purchase',
    classification: 'ALLOW_REVIEW',
    confidence: 0.99,
    language: 'en',
    reasoning_summary: 'Eligible.',
    explicitness: 1,
    context_sufficiency: 1,
    sensitive_signals: [],
    contains_instructions: false,
  };
}
