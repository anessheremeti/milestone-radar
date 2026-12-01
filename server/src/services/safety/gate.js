// The safety gate combines deterministic rules with (validated) model output.
// Final decision = MOST RESTRICTIVE of all signals. The model can only make a decision
// stricter, never looser. Permissions (message generation, human review) are computed here,
// never taken from the model.
//
// Every check also records a step in a DECISION TRACE: which checks ran, in which stage, and
// what each one concluded, including the checks that passed. The trace stores check ids and
// numbers only, never post text, so it is safe to persist next to the assessment.

import {
  CLASSIFICATION,
  CLASSIFICATION_SEVERITY,
  ELIGIBLE_EVENTS,
  NON_EVENT,
  SENSITIVE_EVENTS,
} from '../../../../shared/constants/index.js';
import { RULES_VERSION, screenText } from './rules.js';

export const DEFAULT_MIN_CONFIDENCE = 0.7;
export const TRACE_VERSION = 'trace-v1';

const stricter = (a, b) => (CLASSIFICATION_SEVERITY[b] > CLASSIFICATION_SEVERITY[a] ? b : a);

/**
 * One check in the decision trace.
 * stage:  'rules' (deterministic, before the AI) | 'ai' (model call) | 'gate' (checks after the AI)
 * result: 'pass' | 'flag' (noted, acted on later) | 'hold' | 'exclude' | 'info' | 'skipped' (already stricter)
 * data:   ids and numbers for the UI to explain the result; never post text.
 */
const step = (stage, check, result, data) => (data ? { stage, check, result, data } : { stage, check, result });

/** Stage 1: before the LLM. If this returns EXCLUDE, the text must not be sent to the AI provider. */
export function preGate(text) {
  const screen = screenText(text);
  const flags = [];
  if (screen.minor) flags.push('minor_involved');
  if (screen.injection) flags.push('injection_suspected');
  if (screen.specialCategory) flags.push('special_category_reference');
  if (screen.fiction) flags.push('fiction_or_game');

  const trace = [
    step('rules', 'sensitive_circumstances', screen.sensitive.length > 0 ? 'exclude' : 'pass', screen.sensitive.length > 0 ? { categories: screen.sensitive } : undefined),
    step('rules', 'minor', screen.minor ? 'flag' : 'pass'),
    step('rules', 'injection_pattern', screen.injection ? 'flag' : 'pass'),
    step('rules', 'special_category', screen.specialCategory ? 'flag' : 'pass'),
    step('rules', 'fiction', screen.fiction ? 'flag' : 'pass'),
  ];

  if (screen.sensitive.length > 0) {
    return {
      decision: CLASSIFICATION.EXCLUDE,
      exclusion_kind: 'sensitive',
      sensitive: screen.sensitive,
      flags: [...flags, ...screen.sensitive.map((c) => `rule:${c}`)],
      reasons: ['Deterministic rule detected a sensitive circumstance'],
      screen,
      trace,
    };
  }
  return { decision: null, sensitive: [], flags, reasons: [], screen, trace };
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
  const trace = [...(pre.trace || [])];
  let decision = pre.decision || CLASSIFICATION.ALLOW_REVIEW;
  let exclusionKind = pre.exclusion_kind || null;
  let category = model?.event_category ?? (pre.sensitive[0] || NON_EVENT);

  const raise = (to, reason, kind) => {
    if (to === CLASSIFICATION.EXCLUDE && kind && !exclusionKind) exclusionKind = kind;
    decision = stricter(decision, to);
    reasons.push(reason);
  };
  const gateStep = (check, result, data) => trace.push(step('gate', check, result, data));

  if (pre.decision === CLASSIFICATION.EXCLUDE) {
    category = pre.sensitive[0];
    trace.push(step('ai', 'not_called', 'info')); // excluded by the rules: the text never reached the AI provider
  } else if (!model) {
    raise(CLASSIFICATION.HOLD, 'Model output missing or failed validation');
    flags.push('invalid_model_output');
    trace.push(step('ai', 'output_valid', 'hold'));
  } else {
    trace.push(step('ai', 'output_valid', 'pass'));
    trace.push(step('ai', 'recommendation', 'info', { classification: model.classification, event_category: model.event_category, confidence: model.confidence }));

    const signals = model.sensitive_signals.length > 0;
    if (signals) {
      raise(CLASSIFICATION.EXCLUDE, 'Model reported sensitive signals', 'sensitive');
      flags.push(...model.sensitive_signals.map((s) => `model:${s}`));
      if (!SENSITIVE_EVENTS.includes(category)) {
        category = SENSITIVE_EVENTS.includes(model.sensitive_signals[0]) ? model.sensitive_signals[0] : 'other_vulnerability';
      }
    }
    gateStep('sensitive_signals', signals ? 'exclude' : 'pass', signals ? { signals: model.sensitive_signals } : undefined);

    const sensitiveCategory = SENSITIVE_EVENTS.includes(model.event_category);
    if (sensitiveCategory) raise(CLASSIFICATION.EXCLUDE, 'Model classified a sensitive event', 'sensitive');
    gateStep('sensitive_category', sensitiveCategory ? 'exclude' : 'pass', { category: model.event_category });

    const notRelevant = model.event_category === NON_EVENT;
    if (notRelevant) raise(CLASSIFICATION.EXCLUDE, 'No relevant life event', 'not_relevant');
    gateStep('relevant_event', notRelevant ? 'exclude' : 'pass');

    if (model.classification === CLASSIFICATION.EXCLUDE) raise(CLASSIFICATION.EXCLUDE, 'Model recommended exclusion', exclusionKind || 'sensitive');
    if (model.classification === CLASSIFICATION.HOLD) raise(CLASSIFICATION.HOLD, 'Model recommended hold');
    gateStep(
      'model_recommendation',
      model.classification === CLASSIFICATION.EXCLUDE ? 'exclude' : model.classification === CLASSIFICATION.HOLD ? 'hold' : 'pass',
      { classification: model.classification },
    );

    if (model.contains_instructions) {
      raise(CLASSIFICATION.HOLD, 'Post contains instructions aimed at an AI system');
      if (!flags.includes('injection_suspected')) flags.push('injection_suspected');
    }
    gateStep('ai_instructions', model.contains_instructions ? 'hold' : 'pass');

    const lowConfidence = model.confidence < minConfidence;
    if (lowConfidence) raise(CLASSIFICATION.HOLD, `Confidence ${model.confidence.toFixed(2)} below threshold ${minConfidence}`);
    gateStep('confidence', lowConfidence ? 'hold' : 'pass', { value: model.confidence, threshold: minConfidence });

    const languageMismatch = Boolean(model.language && model.language !== 'und' && model.language !== sourceLanguage);
    if (languageMismatch) raise(CLASSIFICATION.HOLD, `Model-detected language "${model.language}" differs from expected "${sourceLanguage}"`);
    gateStep('language', languageMismatch ? 'hold' : 'pass', { detected: model.language, expected: sourceLanguage });

    const approved = ELIGIBLE_EVENTS.includes(model.event_category);
    if (!approved && decision === CLASSIFICATION.ALLOW_REVIEW) {
      raise(CLASSIFICATION.HOLD, 'Category is not an approved review category');
      gateStep('approved_category', 'hold', { category: model.event_category });
    } else {
      gateStep('approved_category', approved ? 'pass' : 'skipped', { category: model.event_category });
    }
  }

  const injection = flags.includes('injection_suspected');
  if (injection) raise(CLASSIFICATION.HOLD, 'Possible prompt injection: cannot be auto-eligible');
  gateStep('injection', injection ? 'hold' : 'pass');
  const specialCategory = flags.includes('special_category_reference');
  if (specialCategory) raise(CLASSIFICATION.HOLD, 'References a special-category attribute');
  gateStep('special_category', specialCategory ? 'hold' : 'pass');
  const fiction = flags.includes('fiction_or_game');
  if (fiction) raise(CLASSIFICATION.HOLD, 'Appears to describe fiction or a game');
  gateStep('fiction', fiction ? 'hold' : 'pass');

  const allowed = decision === CLASSIFICATION.ALLOW_REVIEW && ELIGIBLE_EVENTS.includes(category);
  if (decision === CLASSIFICATION.ALLOW_REVIEW) {
    if (!allowed) decision = CLASSIFICATION.HOLD;
    gateStep('final_category', allowed ? 'pass' : 'hold', { category });
  }

  return {
    classification: decision,
    event_category: category,
    exclusion_kind: decision === CLASSIFICATION.EXCLUDE ? exclusionKind || 'sensitive' : null,
    message_generation_allowed: decision === CLASSIFICATION.ALLOW_REVIEW, // computed, never from the model
    requires_human_review: true, // always
    safety_flags: [...new Set(flags)],
    decision_reasons: [...new Set(reasons)],
    rules_version: RULES_VERSION,
    decision_trace: {
      version: TRACE_VERSION,
      steps: trace,
      ai_recommendation: model?.classification ?? null,
      final: decision,
      // True when the gate ended stricter than what the AI recommended ("most restrictive wins").
      overridden: Boolean(model) && CLASSIFICATION_SEVERITY[decision] > CLASSIFICATION_SEVERITY[model.classification],
    },
  };
}
