// The safety gate combines deterministic rules with (validated) model output.
// Final decision = MOST RESTRICTIVE of all signals. The model can only make a decision
// stricter, never looser. Permissions (message generation, human review) are computed here,
// never taken from the model.

import {
  CLASSIFICATION,
  CLASSIFICATION_SEVERITY,
  ELIGIBLE_EVENTS,
  NON_EVENT,
  SENSITIVE_EVENTS,
} from '../../../../shared/constants/index.js';
import { RULES_VERSION, screenText } from './rules.js';

export const DEFAULT_MIN_CONFIDENCE = 0.7;

const stricter = (a, b) => (CLASSIFICATION_SEVERITY[b] > CLASSIFICATION_SEVERITY[a] ? b : a);

/** Stage 1: before the LLM. If this returns EXCLUDE, the text must not be sent to the AI provider. */
export function preGate(text) {
  const screen = screenText(text);
  const flags = [];
  if (screen.minor) flags.push('minor_involved');
  if (screen.injection) flags.push('injection_suspected');
  if (screen.specialCategory) flags.push('special_category_reference');
  if (screen.fiction) flags.push('fiction_or_game');

  if (screen.sensitive.length > 0) {
    return {
      decision: CLASSIFICATION.EXCLUDE,
      exclusion_kind: 'sensitive',
      sensitive: screen.sensitive,
      flags: [...flags, ...screen.sensitive.map((c) => `rule:${c}`)],
      reasons: ['Deterministic rule detected a sensitive circumstance'],
      screen,
    };
  }
  return { decision: null, sensitive: [], flags, reasons: [], screen };
}

/**
 * Stage 2: after the LLM.
 * @param {object} pre       result of preGate
 * @param {object|null} model validated model output, or null if invalid/unavailable
 * @param {object} opts      { minConfidence, sourceLanguage }
 */
export function postGate(pre, model, { minConfidence = DEFAULT_MIN_CONFIDENCE, sourceLanguage = 'en' } = {}) {
  const reasons = [...pre.reasons];
  const flags = [...pre.flags];
  let decision = pre.decision || CLASSIFICATION.ALLOW_REVIEW;
  let exclusionKind = pre.exclusion_kind || null;
  let category = model?.event_category ?? (pre.sensitive[0] || NON_EVENT);

  const raise = (to, reason, kind) => {
    if (to === CLASSIFICATION.EXCLUDE && kind && !exclusionKind) exclusionKind = kind;
    decision = stricter(decision, to);
    reasons.push(reason);
  };

  if (pre.decision === CLASSIFICATION.EXCLUDE) {
    category = pre.sensitive[0];
  } else if (!model) {
    raise(CLASSIFICATION.HOLD, 'Model output missing or failed validation');
    flags.push('invalid_model_output');
  } else {
    if (model.sensitive_signals.length > 0) {
      raise(CLASSIFICATION.EXCLUDE, 'Model reported sensitive signals', 'sensitive');
      flags.push(...model.sensitive_signals.map((s) => `model:${s}`));
      if (!SENSITIVE_EVENTS.includes(category)) {
        category = SENSITIVE_EVENTS.includes(model.sensitive_signals[0]) ? model.sensitive_signals[0] : 'other_vulnerability';
      }
    }
    if (SENSITIVE_EVENTS.includes(model.event_category)) {
      raise(CLASSIFICATION.EXCLUDE, 'Model classified a sensitive event', 'sensitive');
    }
    if (model.event_category === NON_EVENT) {
      raise(CLASSIFICATION.EXCLUDE, 'No relevant life event', 'not_relevant');
    }
    if (model.classification === CLASSIFICATION.EXCLUDE) {
      raise(CLASSIFICATION.EXCLUDE, 'Model recommended exclusion', exclusionKind || 'sensitive');
    }
    if (model.classification === CLASSIFICATION.HOLD) {
      raise(CLASSIFICATION.HOLD, 'Model recommended hold');
    }
    if (model.contains_instructions) {
      raise(CLASSIFICATION.HOLD, 'Post contains instructions aimed at an AI system');
      if (!flags.includes('injection_suspected')) flags.push('injection_suspected');
    }
    if (model.confidence < minConfidence) {
      raise(CLASSIFICATION.HOLD, `Confidence ${model.confidence.toFixed(2)} below threshold ${minConfidence}`);
    }
    if (model.language && model.language !== 'und' && model.language !== sourceLanguage) {
      raise(CLASSIFICATION.HOLD, `Model-detected language "${model.language}" differs from expected "${sourceLanguage}"`);
    }
    if (!ELIGIBLE_EVENTS.includes(model.event_category) && decision === CLASSIFICATION.ALLOW_REVIEW) {
      raise(CLASSIFICATION.HOLD, 'Category is not an approved review category');
    }
  }

  if (flags.includes('injection_suspected')) raise(CLASSIFICATION.HOLD, 'Possible prompt injection: cannot be auto-eligible');
  if (flags.includes('special_category_reference')) raise(CLASSIFICATION.HOLD, 'References a special-category attribute');
  if (flags.includes('fiction_or_game')) raise(CLASSIFICATION.HOLD, 'Appears to describe fiction or a game');

  const allowed = decision === CLASSIFICATION.ALLOW_REVIEW && ELIGIBLE_EVENTS.includes(category);
  if (decision === CLASSIFICATION.ALLOW_REVIEW && !allowed) decision = CLASSIFICATION.HOLD;

  return {
    classification: decision,
    event_category: category,
    exclusion_kind: decision === CLASSIFICATION.EXCLUDE ? exclusionKind || 'sensitive' : null,
    message_generation_allowed: decision === CLASSIFICATION.ALLOW_REVIEW, // computed, never from the model
    requires_human_review: true, // always
    safety_flags: [...new Set(flags)],
    decision_reasons: [...new Set(reasons)],
    rules_version: RULES_VERSION,
  };
}
