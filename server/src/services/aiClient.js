// One OpenAI-compatible client per process, shared by classification and message drafting.
// Rate limits and token budgets are per API key, so both features must draw from the SAME limiter
// and budget — two independent clients would together exceed the provider's limits (429s).

import { createOpenAIClient } from './classification/providers/openai.js';

/** @returns {ReturnType<typeof createOpenAIClient> | null} null when AI_PROVIDER=offline */
export function createAIClient(config, deps = {}) {
  if (deps.aiClient !== undefined) return deps.aiClient;
  if (config.ai.provider === 'offline') return null;
  return createOpenAIClient({
    apiKey: config.ai.apiKey,
    model: config.ai.model,
    baseUrl: config.ai.baseUrl,
    timeoutMs: config.ai.timeoutMs,
    provider: config.ai.provider,
    requestsPerMinute: config.ai.requestsPerMinute,
    tokensPerMinute: config.ai.tokensPerMinute,
    extraBody: config.ai.extraBody,
    fetchImpl: deps.fetchImpl,
  });
}
