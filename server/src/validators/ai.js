// Backend validation of every AI response. Mirrors shared/schemas/*.schema.json.
// Anything that does not validate is treated as "no model output" → HOLD.

import { z } from 'zod';
import { ALL_EVENT_CATEGORIES, CLASSIFICATION } from '../../../shared/constants/index.js';

const unit = z.number().finite().min(0).max(1);

export const ClassificationOutputSchema = z
  .object({
    event_category: z.enum(ALL_EVENT_CATEGORIES),
    classification: z.enum([CLASSIFICATION.ALLOW_REVIEW, CLASSIFICATION.HOLD, CLASSIFICATION.EXCLUDE]),
    confidence: unit,
    language: z.string().regex(/^[a-z]{2,3}$|^und$/),
    reasoning_summary: z.string().min(1).max(400),
    explicitness: unit,
    context_sufficiency: unit,
    sensitive_signals: z
      .array(
        z.enum([
          'bereavement',
          'serious_illness',
          'mental_health_crisis',
          'divorce_family_crisis',
          'financial_hardship',
          'debt_distress',
          'other_vulnerability',
          'minor_involved',
        ]),
      )
      .max(8),
    contains_instructions: z.boolean(),
  })
  .strict();

export const DraftOutputSchema = z
  .object({
    message: z.string().min(10).max(900),
    tone_notes: z.string().max(400),
  })
  .strict();

/** Parse a raw model string or object. Returns { ok, data } or { ok: false, error }. */
export function validateModelJson(schema, raw) {
  let value = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      return { ok: false, error: 'not_json' };
    }
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) return { ok: false, error: 'schema_mismatch', issues: parsed.error.issues.map((i) => i.path.join('.')) };
  return { ok: true, data: parsed.data };
}

/** Strip anything from model reasoning that could leak identity or speculation into the UI. */
export function sanitizeReasoning(text) {
  return String(text)
    .replace(/https?:\/\/\S+/g, '[link]')
    .replace(/@[\w.-]+/g, '[handle]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
}
