// Transparent relevance scoring — ONLY for candidates that already passed the safety gate.
// Safety and privacy are not scoring criteria; they are eligibility checks that run first.
// A high score is NOT evidence that anyone needs insurance; it orders the human review queue.

import {
  CLASSIFICATION,
  DEFAULT_OFFERING_RELEVANCE,
  DEFAULT_SCORING_WEIGHTS,
  ELIGIBLE_EVENTS,
} from '../../../../shared/constants/index.js';

export const SCORING_VERSION = 'score-v1';

export function normalizeWeights(weights = DEFAULT_SCORING_WEIGHTS) {
  const keys = Object.keys(DEFAULT_SCORING_WEIGHTS);
  const clean = Object.fromEntries(keys.map((k) => [k, Math.max(0, Number(weights[k]) || 0)]));
  const sum = Object.values(clean).reduce((a, b) => a + b, 0);
  if (sum === 0) return { ...DEFAULT_SCORING_WEIGHTS };
  return Object.fromEntries(keys.map((k) => [k, clean[k] / sum]));
}

/**
 * @param {object} gate   postGate result (must be ALLOW_REVIEW)
 * @param {object} model  validated model output
 * @param {object} scoringSettings { weights, offeringRelevance }
 */
export function scoreCandidate(gate, model, scoringSettings = {}) {
  if (gate.classification !== CLASSIFICATION.ALLOW_REVIEW || !ELIGIBLE_EVENTS.includes(gate.event_category)) {
    throw new Error('Scoring is only permitted for ALLOW_REVIEW candidates in eligible categories');
  }
  const weights = normalizeWeights(scoringSettings.weights);
  const relevanceMap = { ...DEFAULT_OFFERING_RELEVANCE, ...(scoringSettings.offeringRelevance || {}) };
  const clamp = (x) => Math.max(0, Math.min(1, Number(x) || 0));

  const values = {
    confidence: clamp(model.confidence),
    explicitness: clamp(model.explicitness),
    offering_relevance: clamp(relevanceMap[gate.event_category]),
    context_sufficiency: clamp(model.context_sufficiency),
  };
  const breakdown = Object.keys(weights).map((key) => ({
    key,
    weight: Number(weights[key].toFixed(4)),
    value: Number(values[key].toFixed(4)),
    contribution: Number((weights[key] * values[key] * 100).toFixed(2)),
  }));
  const score = Math.round(breakdown.reduce((s, b) => s + b.contribution, 0));
  return { score: Math.max(0, Math.min(100, score)), breakdown, version: SCORING_VERSION };
}
