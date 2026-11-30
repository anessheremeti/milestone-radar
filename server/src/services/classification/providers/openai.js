// OpenAI-compatible provider (OpenAI, Groq, local Ollama) using Structured Outputs
// (response_format: json_schema, strict). Only post text is sent — never author identifiers,
// URIs or handles. The API key stays server-side.

import classificationSchema from '../../../../../shared/schemas/classification.schema.json' with { type: 'json' };
import draftSchema from '../../../../../shared/schemas/message-draft.schema.json' with { type: 'json' };
import { createRateLimiter, createTokenBudget, estimateTokens, fetchJson } from '../../../utils/http.js';
import {
  BATCH_PROMPT_VERSION,
  BATCH_SYSTEM_PROMPT,
  PROMPT_VERSION,
  SYSTEM_PROMPT,
  buildBatchUserMessage,
  buildUserMessage,
} from '../prompts/classify.v1.js';

const stripComment = ({ $comment, ...rest }) => rest;

/** { results: [ { id, ...single classification } ] } derived from the single-post schema. */
export const batchClassificationSchema = (() => {
  const single = stripComment(classificationSchema);
  return {
    name: 'life_event_classification_batch',
    strict: true,
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['results'],
      properties: {
        results: {
          type: 'array',
          items: {
            ...single.schema,
            required: ['id', ...single.schema.required],
            properties: { id: { type: 'string' }, ...single.schema.properties },
          },
        },
      },
    },
  };
})();

// Output budget used for pacing estimates (classification JSON + low-effort reasoning).
const OUTPUT_TOKENS_PER_POST = 220;

/**
 * Pacing (client-side, to stay INSIDE provider limits — never to circumvent them):
 *  - `requestsPerMinute`: request-rate limit;
 *  - `tokensPerMinute`: token budget, the binding limit on free tiers (e.g. Groq 8,000 TPM).
 * `extraBody` carries provider-specific parameters (e.g. Groq gpt-oss `reasoning_effort`).
 */
export function createOpenAIClient({
  apiKey,
  model,
  baseUrl,
  provider = 'openai',
  fetchImpl = globalThis.fetch,
  timeoutMs = 20_000,
  requestsPerMinute = 0,
  tokensPerMinute = 0,
  extraBody = {},
  wait,
}) {
  const limiter = requestsPerMinute > 0 ? createRateLimiter({ ratePerSec: requestsPerMinute / 60, burst: 1, ...(wait ? { wait } : {}) }) : null;
  const budget = tokensPerMinute > 0 ? createTokenBudget({ perMinute: tokensPerMinute, ...(wait ? { wait } : {}) }) : null;

  async function complete(messages, schema, { temperature = 0, expectedOutputTokens = OUTPUT_TOKENS_PER_POST } = {}) {
    const cost = estimateTokens(JSON.stringify(messages)) + expectedOutputTokens;
    const beforeAttempt = async () => {
      if (limiter) await limiter.acquire();
      if (budget) await budget.acquire(cost);
    };
    const body = await fetchJson(
      `${baseUrl}/chat/completions`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model,
          temperature,
          messages,
          response_format: { type: 'json_schema', json_schema: stripComment(schema) },
          ...extraBody,
        }),
      },
      { fetchImpl, timeoutMs, maxRetries: 3, beforeAttempt, ...(wait ? { wait } : {}) },
    );
    const msg = body?.choices?.[0]?.message;
    if (!msg || msg.refusal) return null; // treated as invalid output → HOLD upstream
    return msg.content ?? null;
  }
  return { complete, model, provider };
}

export function createOpenAIClassifier(opts) {
  const client = opts.client || createOpenAIClient(opts);
  return {
    id: `${client.provider}:${client.model}`,
    promptVersion: PROMPT_VERSION,
    batchPromptVersion: BATCH_PROMPT_VERSION,
    async classify(text) {
      return client.complete(
        [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: buildUserMessage(text) },
        ],
        classificationSchema,
      );
    },
    /** @param {{id: string, text: string}[]} items → raw JSON string { results: [...] } */
    async classifyBatch(items) {
      return client.complete(
        [
          { role: 'system', content: BATCH_SYSTEM_PROMPT },
          { role: 'user', content: buildBatchUserMessage(items) },
        ],
        batchClassificationSchema,
        { expectedOutputTokens: OUTPUT_TOKENS_PER_POST * items.length },
      );
    },
  };
}

export { draftSchema };
