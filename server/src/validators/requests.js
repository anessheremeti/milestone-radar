// Validation of every external (HTTP) input.

import { z } from 'zod';
import { DEFAULT_SCORING_WEIGHTS, DRAFT_KIND, DRAFT_KINDS, ELIGIBLE_EVENTS, REVIEW_STATUS, ROLES } from '../../../shared/constants/index.js';
import { badRequest } from '../utils/errors.js';
import { isValidTimeZone } from '../utils/time.js';

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}(?:T[\d:.]+Z?)?$/, 'Use YYYY-MM-DD')
  .optional()
  .or(z.literal('').transform(() => undefined));

const query = z
  .string()
  .trim()
  .min(2)
  .max(100)
  .refine((q) => !/\b(?:from|author|mentions):/i.test(q), 'Targeting specific accounts is not permitted');

// A reversed range ("since" after "until") can never match any post, so reject it explicitly.
const validRange = (o) => !o.since || !o.until || Date.parse(o.since) < Date.parse(o.until);
const rangeIssue = { message: '"Posted since" must be earlier than "Posted before"', path: ['until'] };

export const DiscoveryRunSchema = z
  .object({
    queries: z.array(query).min(1).max(10),
    language: z.literal('en').default('en'), // MVP: English only; extensible
    since: isoDate,
    until: isoDate,
    maxResults: z.coerce.number().int().min(1).max(500).optional(),
  })
  .strict()
  .refine(validRange, rangeIssue);

export const SearchConfigSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    queries: z.array(query).min(1).max(10),
    language: z.literal('en').default('en'),
    since: isoDate,
    until: isoDate,
  })
  .strict()
  .refine(validRange, rangeIssue);

export const ReviewDecisionSchema = z
  .object({
    decision: z.enum([REVIEW_STATUS.APPROVED, REVIEW_STATUS.REJECTED, REVIEW_STATUS.DISMISSED, REVIEW_STATUS.PENDING]),
    note: z.string().max(500).optional(),
  })
  .strict();

export const DraftEditSchema = z.object({ text: z.string().min(1).max(900) }).strict();
/** Sending/deleting a public reply requires an explicit confirmation in the request itself. */
export const SendConfirmSchema = z.object({ confirm: z.literal(true) }).strict();

export const DraftGenerateSchema = z
  .object({ variant: z.number().int().min(0).max(50).optional(), kind: z.enum(DRAFT_KINDS).default(DRAFT_KIND.DIRECT_MESSAGE) })
  .strict();

const unit = z.number().min(0).max(1);
export const SettingsSchema = z
  .object({
    scoring: z
      .object({
        weights: z.object(Object.fromEntries(Object.keys(DEFAULT_SCORING_WEIGHTS).map((k) => [k, unit]))).strict(),
        offeringRelevance: z.object(Object.fromEntries(ELIGIBLE_EVENTS.map((k) => [k, unit]))).strict(),
        minConfidence: z.number().min(0.5).max(0.99), // cannot be lowered below 0.5
      })
      .strict(),
    retention: z
      .object({
        candidateDays: z.number().int().min(1).max(90),
        holdDays: z.number().int().min(1).max(30),
        suppressionDays: z.number().int().min(1).max(365),
        auditDays: z.number().int().min(30).max(3650),
      })
      .strict(),
    search: z
      .object({
        language: z.literal('en'),
        maxResultsPerRun: z.number().int().min(1).max(500),
        defaultQueries: z.array(query).min(1).max(10),
      })
      .strict(),
    brand: z
      .object({
        companyName: z.string().trim().min(2).max(40).regex(/^[\w .&-]+$/),
        senderSignature: z.string().trim().min(2).max(80),
        guidelines: z.array(z.string().trim().min(1).max(200)).max(10),
      })
      .strict(),
    jurisdiction: z.object({ market: z.string().trim().max(80), note: z.string().max(300) }).strict(),
  })
  .strict();

// ------------------------------------------------------------------ review queue filters
// Only categories that can exist on stored candidates (sensitive ones are never stored).
const QUEUE_CATEGORIES = [...ELIGIBLE_EVENTS, 'not_relevant'];
const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const emptyToUndefined = (schema) => z.preprocess((v) => (v === '' || v === undefined ? undefined : v), schema.optional());

export const CandidateQuerySchema = z
  .object({
    classification: emptyToUndefined(z.enum(['ALLOW_REVIEW', 'HOLD'])),
    status: emptyToUndefined(z.enum(['pending', 'approved', 'rejected', 'dismissed'])),
    session: emptyToUndefined(z.string().uuid()),
    source: emptyToUndefined(z.enum(['synthetic', 'bluesky'])),
    category: emptyToUndefined(z.enum(QUEUE_CATEGORIES)),
    language: emptyToUndefined(z.string().regex(/^[a-z]{2,3}$/)),
    from: emptyToUndefined(dateOnly),
    to: emptyToUndefined(dateOnly),
    minScore: emptyToUndefined(z.coerce.number().int().min(0).max(100)),
    sort: z.preprocess((v) => (v === '' ? undefined : v), z.enum(['score', 'newest', 'oldest']).default('score')),
    limit: z.preprocess((v) => (v === '' ? undefined : v), z.coerce.number().int().min(1).max(500).default(200)),
  })
  .strict()
  .refine((q) => !q.from || !q.to || q.from <= q.to, { message: '"from" must not be after "to"', path: ['to'] });

// ------------------------------------------------------------------ analytics
export const AnalyticsQuerySchema = z
  .object({
    interval: z.preprocess((v) => (v === '' ? undefined : v), z.enum(['day', 'week']).default('day')),
    // Up to a year: daily buckets beyond that stop being readable, and the query stays bounded.
    days: z.preprocess((v) => (v === '' ? undefined : v), z.coerce.number().int().min(7).max(365).default(30)),
    // IANA zone of the viewer, so "today" and week boundaries match their calendar.
    tz: emptyToUndefined(z.string().max(64).refine(isValidTimeZone, 'Unknown time zone')),
  })
  .strict();

// ------------------------------------------------------------------ scheduled monitoring
export const MAX_ACTIVE_SCHEDULES = 5;
const scheduleFields = {
  name: z.string().trim().min(1).max(80),
  search_config_id: z.string().uuid(),
  frequency: z.enum(['daily', 'weekly']), // deliberately no sub-daily option: this is not a crawler
  hour: z.number().int().min(0).max(23),
  weekday: z.number().int().min(0).max(6).nullable().optional(), // 0 = Sunday; weekly only
  enabled: z.boolean().optional(),
};
const weeklyNeedsDay = (s) => s.frequency !== 'weekly' || (s.weekday !== undefined && s.weekday !== null);
const weekdayIssue = { message: 'Weekly schedules need a weekday', path: ['weekday'] };

export const ScheduleCreateSchema = z.object(scheduleFields).strict().refine(weeklyNeedsDay, weekdayIssue);
export const ScheduleUpdateSchema = z.object(scheduleFields).partial().strict();

export const RoleUpdateSchema = z.object({ role: z.enum(Object.values(ROLES)) }).strict();
export const ErasureSchema = z.object({ reference: z.string().trim().min(5).max(300) }).strict();
export const LoginSchema = z.object({ email: z.string().email().max(200), password: z.string().min(6).max(200) }).strict();

export function parseBody(schema, body) {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw badRequest('Invalid request', r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  return r.data;
}
