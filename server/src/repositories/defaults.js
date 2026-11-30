import { DEFAULT_OFFERING_RELEVANCE, DEFAULT_SCORING_WEIGHTS, ROLES } from '../../../shared/constants/index.js';
import { DEFAULT_RETENTION } from '../services/privacy/index.js';

export const DEFAULT_SETTINGS = Object.freeze({
  scoring: {
    weights: { ...DEFAULT_SCORING_WEIGHTS },
    offeringRelevance: { ...DEFAULT_OFFERING_RELEVANCE },
    minConfidence: 0.7,
  },
  retention: { ...DEFAULT_RETENTION },
  search: {
    language: 'en',
    maxResultsPerRun: 200,
    defaultQueries: ['"first home"', '"got married"', '"own business"', 'baby', '"new job"', 'house', 'wedding'],
  },
  brand: {
    companyName: 'AMANET',
    senderSignature: '— The AMANET team',
    guidelines: [
      'Plain, friendly language; no jargon.',
      'One idea per message; offer information, never a hard sell.',
      'Always respect a lack of response as a "no".',
    ],
  },
  jurisdiction: {
    market: 'Unconfigured',
    note: 'Target market must be set by compliance. Never inferred from posts.',
  },
});

// Dev-only demo accounts (AUTH_MODE=dev). Refused in production by config validation.
export const DEMO_USERS = Object.freeze([
  { id: '00000000-0000-4000-8000-000000000001', email: 'admin@demo.amanet.invalid', display_name: 'Demo Admin', role: ROLES.ADMIN },
  { id: '00000000-0000-4000-8000-000000000002', email: 'reviewer@demo.amanet.invalid', display_name: 'Demo Reviewer', role: ROLES.REVIEWER },
  { id: '00000000-0000-4000-8000-000000000003', email: 'analyst@demo.amanet.invalid', display_name: 'Demo Analyst', role: ROLES.ANALYST },
]);
