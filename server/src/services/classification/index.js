// Classification service: provider calls + strict validation. Never logs post content.

import { z } from 'zod';
import { logger } from '../../utils/logger.js';
import { ClassificationOutputSchema, sanitizeReasoning, validateModelJson } from '../../validators/ai.js';
import { createAIClient } from '../aiClient.js';
import { createOfflineClassifier } from './providers/offline.js';
import { createOpenAIClassifier } from './providers/openai.js';

export function createClassifier(config, deps = {}) {
  if (deps.classifier) return deps.classifier;
  // openai, groq and ollama all use the OpenAI-compatible endpoint (one shared client, see aiClient.js).
  const client = createAIClient(config, deps);
  return client ? createOpenAIClassifier({ client }) : createOfflineClassifier();
}

const meta = (classifier, promptVersion = classifier.promptVersion) => ({ model: classifier.id, promptVersion });
const accept = (data) => ({ ...data, reasoning_summary: sanitizeReasoning(data.reasoning_summary) });

/**
 * @returns {Promise<{ output: object|null, model: string, promptVersion: string, error?: string }>}
 * output === null means "untrusted / unavailable" and the safety gate will HOLD the item.
 */
export async function classifyText(classifier, text) {
  let raw;
  try {
    raw = await classifier.classify(text);
  } catch (err) {
    logger.warn('classifier_call_failed', { model: classifier.id, code: err?.code, status: err?.status });
    return { output: null, ...meta(classifier), error: 'provider_error' };
  }
  if (raw == null) return { output: null, ...meta(classifier), error: 'empty_or_refused' };

  const v = validateModelJson(ClassificationOutputSchema, raw);
  if (!v.ok) {
    logger.warn('classifier_output_invalid', { model: classifier.id, error: v.error, issues: v.issues });
    return { output: null, ...meta(classifier), error: v.error };
  }
  return { output: accept(v.data), ...meta(classifier) };
}

const BatchEnvelope = z.object({ results: z.array(z.object({ id: z.string() }).passthrough()) }).strict();

/**
 * Classifies many posts, `batchSize` per request when the provider supports it.
 * Every result is validated individually; a post whose result is missing or invalid in a batch
 * is retried ALONE (so one bad item never poisons the others). A provider failure marks the
 * whole batch as errored (→ HOLD) instead of hammering a failing API with single retries.
 *
 * @param {{ id: string, text: string, isolate?: boolean }[]} items  isolate → never batched (e.g. suspected injection)
 * @param {{ batchSize?: number, onProgress?: (done: number) => (void|Promise<void>) }} opts
 * @returns {Promise<Map<string, {output, model, promptVersion, error?}>>}
 */
export async function classifyTexts(classifier, items, { batchSize = 1, onProgress } = {}) {
  const results = new Map();
  let done = 0;
  const finish = async (id, r) => {
    results.set(id, r);
    done += 1;
    await onProgress?.(done);
  };

  const canBatch = batchSize > 1 && typeof classifier.classifyBatch === 'function';
  const single = items.filter((i) => !canBatch || i.isolate);
  const batched = canBatch ? items.filter((i) => !i.isolate) : [];

  for (const item of single) await finish(item.id, await classifyText(classifier, item.text));

  for (let start = 0; start < batched.length; start += batchSize) {
    const chunk = batched.slice(start, start + batchSize);
    if (chunk.length === 1) {
      await finish(chunk[0].id, await classifyText(classifier, chunk[0].text));
      continue;
    }
    const batchMeta = meta(classifier, classifier.batchPromptVersion || classifier.promptVersion);
    let raw;
    try {
      raw = await classifier.classifyBatch(chunk.map(({ id, text }) => ({ id, text })));
    } catch (err) {
      logger.warn('classifier_batch_failed', { model: classifier.id, size: chunk.length, code: err?.code, status: err?.status });
      for (const item of chunk) await finish(item.id, { output: null, ...batchMeta, error: 'provider_error' });
      continue;
    }

    const envelope = raw == null ? { ok: false } : validateModelJson(BatchEnvelope, raw);
    const byId = new Map();
    if (envelope.ok) {
      for (const r of envelope.data.results) {
        const { id, ...fields } = r;
        const v = ClassificationOutputSchema.safeParse(fields);
        // First valid result per id wins; ids we did not send are ignored.
        if (v.success && chunk.some((c) => c.id === id) && !byId.has(id)) byId.set(id, v.data);
      }
    } else {
      logger.warn('classifier_batch_invalid', { model: classifier.id, size: chunk.length });
    }

    const retry = [];
    for (const item of chunk) {
      if (byId.has(item.id)) await finish(item.id, { output: accept(byId.get(item.id)), ...batchMeta });
      else retry.push(item);
    }
    for (const item of retry) await finish(item.id, await classifyText(classifier, item.text));
  }
  return results;
}
