// Reply & message assistant: produces SUGGESTIONS ONLY. There is no send capability anywhere in the system.
//
// For one person (candidate) it suggests either a public reply to their post or a private message,
// based on what they actually said. Generation loop (AI provider configured):
//   1. draft    — the model gets the stored, already-redacted excerpt of the post (no handle, DID, URI,
//                 links, emails, phones or addresses), the generic event category and the brand rules,
//                 and returns structured JSON (strict json_schema);
//   2. verify   — schema validation (zod) and the deterministic guardrails for that kind;
//   3. repair   — if a guardrail fails, the model gets the concrete violations back and revises
//                 (bounded: DEFAULT_MAX_ATTEMPTS calls in total);
//   4. fallback — if the provider errors or no attempt passes, a pre-approved template is used and
//                 the reason is reported, so a reviewer always gets a compliant starting point.

import { CLASSIFICATION, DRAFT_KIND, DRAFT_KINDS, ELIGIBLE_EVENTS, EVENT_LABELS, REVIEW_STATUS } from '../../../../shared/constants/index.js';
import { badRequest, conflict, forbidden } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { DraftOutputSchema, sanitizeReasoning, validateModelJson } from '../../validators/ai.js';
import { createAIClient } from '../aiClient.js';
import { draftSchema } from '../classification/providers/openai.js';
import { checkDraft, cleanDraftText } from './guardrails.js';
import { REPLY_PROMPT_VERSION, buildRepairMessage, buildReplySystemPrompt, buildReplyUserMessage } from './prompts/reply.v1.js';
import { templateFor } from './templates.js';

export const DEFAULT_MAX_ATTEMPTS = 3; // first suggestion + up to two repairs
const OUTPUT_TOKENS = 450; // pacing estimate: message JSON + low-effort reasoning
const TEMPLATE_GENERATOR = 'template-v1';

/** Why a template was used instead of the AI suggestion (null = AI accepted, or offline mode). */
export const FALLBACK = Object.freeze({
  PROVIDER_ERROR: 'provider_error',
  INVALID_OUTPUT: 'invalid_output',
  GUARDRAILS: 'guardrails',
});

/** Guardrail options for a suggestion about this candidate (also used when editing/approving). */
export const guardrailContext = (candidate, kind) => ({ kind, sourceText: candidate?.excerpt || '' });

/** Server-side permission check. Never relies on any model-provided flag. */
export function assertDraftingAllowed(candidate) {
  const a = candidate.assessment;
  if (!a || a.classification !== CLASSIFICATION.ALLOW_REVIEW || !a.message_generation_allowed) {
    throw forbidden('Message drafting is not permitted for this candidate (not ALLOW_REVIEW).');
  }
  if (!ELIGIBLE_EVENTS.includes(a.event_category)) throw forbidden('Message drafting is not permitted for this category.');
  if ([REVIEW_STATUS.REJECTED, REVIEW_STATUS.DISMISSED].includes(candidate.review_status)) {
    throw conflict('Candidate was rejected or dismissed; drafting is closed.');
  }
}

/**
 * @param {object} config
 * @param {{ aiClient?: object|null, fetchImpl?: Function, maxAttempts?: number }} [deps]
 */
export function createDraftGenerator(config, deps = {}) {
  const client = createAIClient(config, deps);
  const maxAttempts = Math.max(1, deps.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);

  /** @returns {Promise<{ draft?: object, fallback?: string, attempts: number }>} */
  async function aiSuggestion({ kind, category, postText, brand, variant, checks }) {
    const messages = [
      { role: 'system', content: buildReplySystemPrompt(kind, brand) },
      { role: 'user', content: buildReplyUserMessage({ kind, category, eventLabel: EVENT_LABELS[category], postText, variant }) },
    ];
    let violations = [];
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      let raw;
      try {
        raw = await client.complete(messages, draftSchema, { temperature: 0.7, expectedOutputTokens: OUTPUT_TOKENS });
      } catch (err) {
        // Don't hammer a failing provider (fetchJson already retried transient errors).
        logger.warn('draft_provider_failed', { kind, code: err?.code, status: err?.status, attempt });
        return { fallback: FALLBACK.PROVIDER_ERROR, attempts: attempt };
      }

      const v = raw == null ? { ok: false, error: 'empty_or_refused' } : validateModelJson(DraftOutputSchema, raw);
      if (!v.ok) {
        logger.warn('draft_output_invalid', { kind, error: v.error, attempt });
        continue; // same conversation, ask again
      }

      const text = cleanDraftText(v.data.message);
      const check = checkDraft(text, brand, checks);
      if (check.ok) {
        return {
          attempts: attempt,
          draft: {
            text,
            tone_notes: sanitizeReasoning(v.data.tone_notes || ''),
            generator: `${client.provider}:${client.model}`,
            prompt_version: REPLY_PROMPT_VERSION,
            guardrails: check,
          },
        };
      }

      violations = check.violations;
      logger.warn('draft_guardrail_rejected', { kind, attempt, violations: violations.map((x) => x.id) });
      messages.push(
        { role: 'assistant', content: JSON.stringify({ message: text, tone_notes: v.data.tone_notes }) },
        { role: 'user', content: buildRepairMessage(violations) },
      );
    }
    return { fallback: violations.length ? FALLBACK.GUARDRAILS : FALLBACK.INVALID_OUTPUT, attempts: maxAttempts };
  }

  function fromTemplate({ kind, category, brand, variant, checks }) {
    const t = templateFor({ kind, category, variant, brand });
    return { text: t.message, tone_notes: t.tone_notes, generator: TEMPLATE_GENERATOR, prompt_version: TEMPLATE_GENERATOR, guardrails: checkDraft(t.message, brand, checks) };
  }

  return {
    /** True when suggestions come from a model (otherwise templates only). */
    usesAI: Boolean(client),

    /**
     * @param {{ candidate: object, brand: object, variant?: number, kind?: 'public_reply'|'direct_message' }} p
     * @returns {Promise<{ kind, text, tone_notes, generator, prompt_version, guardrails, source: 'ai'|'template',
     *   attempts: number, fallback_reason: string|null }>}
     */
    async generate({ candidate, brand, variant = 0, kind = DRAFT_KIND.DIRECT_MESSAGE }) {
      if (!DRAFT_KINDS.includes(kind)) throw badRequest(`Unknown suggestion kind "${kind}"`);
      assertDraftingAllowed(candidate);
      const category = candidate.assessment.event_category;
      const checks = guardrailContext(candidate, kind);
      const args = { kind, category, brand, variant, checks };
      if (!client) return { kind, ...fromTemplate(args), source: 'template', attempts: 0, fallback_reason: null };

      const out = await aiSuggestion({ ...args, postText: candidate.excerpt });
      if (out.draft) return { kind, ...out.draft, source: 'ai', attempts: out.attempts, fallback_reason: null };
      return { kind, ...fromTemplate(args), source: 'template', attempts: out.attempts, fallback_reason: out.fallback };
    },
  };
}
