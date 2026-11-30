// Shared domain constants used by both server and client.
// Keep this file dependency-free so it can be imported from either side.

export const CLASSIFICATION = Object.freeze({
  ALLOW_REVIEW: 'ALLOW_REVIEW',
  HOLD: 'HOLD',
  EXCLUDE: 'EXCLUDE',
});

// Restrictiveness order: a higher number is more restrictive. Used for "most restrictive wins".
export const CLASSIFICATION_SEVERITY = Object.freeze({
  ALLOW_REVIEW: 0,
  HOLD: 1,
  EXCLUDE: 2,
});

// Events that MAY proceed to human review (never automatically to outreach).
export const ELIGIBLE_EVENTS = Object.freeze([
  'home_purchase',
  'marriage',
  'new_business',
  'new_family_responsibilities',
  'other_life_transition',
]);

// Events that must NEVER be treated as commercial opportunities.
export const SENSITIVE_EVENTS = Object.freeze([
  'bereavement',
  'serious_illness',
  'mental_health_crisis',
  'divorce_family_crisis',
  'financial_hardship',
  'debt_distress',
  'other_vulnerability',
]);

export const NON_EVENT = 'not_relevant';

export const ALL_EVENT_CATEGORIES = Object.freeze([...ELIGIBLE_EVENTS, ...SENSITIVE_EVENTS, NON_EVENT]);

export const EVENT_LABELS = Object.freeze({
  home_purchase: 'Home purchase',
  marriage: 'Marriage',
  new_business: 'New business',
  new_family_responsibilities: 'New family responsibilities',
  other_life_transition: 'Other life transition',
  bereavement: 'Bereavement',
  serious_illness: 'Serious illness',
  mental_health_crisis: 'Mental health crisis',
  divorce_family_crisis: 'Divorce / family crisis',
  financial_hardship: 'Financial hardship',
  debt_distress: 'Debt distress',
  other_vulnerability: 'Other vulnerability',
  not_relevant: 'Not relevant',
});

export const REVIEW_STATUS = Object.freeze({
  PENDING: 'pending',
  APPROVED: 'approved', // approved as a relevant conversation; does NOT mean "contact them"
  REJECTED: 'rejected',
  DISMISSED: 'dismissed',
});

// What a suggestion is for. Neither is ever sent by the system — a person copies it if appropriate.
export const DRAFT_KIND = Object.freeze({
  PUBLIC_REPLY: 'public_reply', // a reply in the person's public thread
  DIRECT_MESSAGE: 'direct_message', // a private first-contact message
});
export const DRAFT_KINDS = Object.freeze(Object.values(DRAFT_KIND));

export const DRAFT_STATUS = Object.freeze({
  DRAFT: 'draft',
  APPROVED_NOT_SENT: 'approved_not_sent',
  SENDING: 'sending', // claimed by one send request (prevents double posting)
  SENT: 'sent', // posted as a public reply (only when OUTBOUND_MODE allows it)
  RETRACTED: 'retracted', // a posted reply that was deleted again
  REJECTED: 'rejected',
});

// Only public replies can be sent from the app. Direct messages stay copy-only (see docs).
export const SENDABLE_KINDS = Object.freeze([DRAFT_KIND.PUBLIC_REPLY]);

export const ROLES = Object.freeze({
  ADMIN: 'admin', // settings, users, retention, everything a reviewer can do
  REVIEWER: 'reviewer', // run discovery, review candidates, draft/approve messages
  ANALYST: 'analyst', // read-only dashboards and queue
});

export const DEFAULT_SCORING_WEIGHTS = Object.freeze({
  confidence: 0.3,
  explicitness: 0.25,
  offering_relevance: 0.25,
  context_sufficiency: 0.2,
});

// How relevant each eligible event is to an approved life-insurance information offering (0..1).
// These are business hypotheses, configurable in Settings.
export const DEFAULT_OFFERING_RELEVANCE = Object.freeze({
  home_purchase: 0.9,
  marriage: 0.8,
  new_business: 0.7,
  new_family_responsibilities: 1.0,
  other_life_transition: 0.5,
});

export const SOURCES = Object.freeze({
  SYNTHETIC: 'synthetic',
  BLUESKY: 'bluesky',
});
