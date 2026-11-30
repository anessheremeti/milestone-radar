// Resilient HTTP helpers: timeouts, limited retries with jittered exponential backoff,
// Retry-After support, and a token-bucket rate limiter. Follows the XRPC spec guidance:
// "timeouts, limited retries, and randomized exponential backoff".

export class HttpError extends Error {
  constructor(status, code, message, { retryAfterMs } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfterMs = retryAfterMs;
  }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Parse Retry-After (seconds or HTTP date) into ms, capped. */
export function parseRetryAfter(header, nowMs = Date.now(), capMs = 60_000) {
  if (!header) return undefined;
  const secs = Number(header);
  if (Number.isFinite(secs)) return Math.min(Math.max(0, secs * 1000), capMs);
  const date = Date.parse(header);
  if (Number.isFinite(date)) return Math.min(Math.max(0, date - nowMs), capMs);
  return undefined;
}

export function isRetryable(status) {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

/**
 * Token bucket: `ratePerSec` tokens/second, burst of `burst`. `acquire()` waits for a token.
 * Requests are serialized through a promise chain so concurrent callers can't exceed the rate.
 */
export function createRateLimiter({ ratePerSec, burst = 1, now = () => Date.now(), wait = sleep }) {
  let tokens = burst;
  let last = now();
  let chain = Promise.resolve();
  const refill = () => {
    const t = now();
    tokens = Math.min(burst, tokens + ((t - last) / 1000) * ratePerSec);
    last = t;
  };
  return {
    acquire() {
      chain = chain.then(async () => {
        refill();
        if (tokens < 1) {
          await wait(Math.ceil(((1 - tokens) / ratePerSec) * 1000));
          refill();
        }
        tokens -= 1;
      });
      return chain;
    },
  };
}

/**
 * Token budget: models a provider's tokens-per-minute limit (e.g. Groq free tier: 8,000 TPM).
 * `acquire(cost)` waits until `cost` tokens are available. Calls are serialized so concurrent
 * callers can't overspend. A single request larger than the whole budget is allowed through
 * once the bucket is full (otherwise it could never run).
 */
export function createTokenBudget({ perMinute, now = () => Date.now(), wait = sleep }) {
  const ratePerMs = perMinute / 60_000;
  let available = perMinute;
  let last = now();
  let chain = Promise.resolve();
  const refill = () => {
    const t = now();
    available = Math.min(perMinute, available + (t - last) * ratePerMs);
    last = t;
  };
  return {
    acquire(cost) {
      const need = Math.min(Math.max(1, Math.ceil(cost)), perMinute);
      chain = chain.then(async () => {
        refill();
        if (available < need) {
          await wait(Math.ceil((need - available) / ratePerMs));
          refill();
        }
        available -= need;
      });
      return chain;
    },
    get available() {
      refill();
      return available;
    },
  };
}

/** Rough token estimate (~4 characters per token for English/JSON). Used only for pacing. */
export const estimateTokens = (text) => Math.ceil(String(text).length / 4);

/**
 * fetch with timeout + retries. Returns parsed JSON on 2xx; throws HttpError otherwise.
 * Robust to non-JSON error bodies (e.g. HTML 403 pages from CDNs).
 */
export async function fetchJson(url, init = {}, opts = {}) {
  const {
    fetchImpl = globalThis.fetch,
    timeoutMs = 10_000,
    maxRetries = 3,
    baseDelayMs = 500,
    wait = sleep,
    random = Math.random,
    beforeAttempt,
  } = opts;

  let attempt = 0;
  for (;;) {
    if (beforeAttempt) await beforeAttempt();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res;
    try {
      res = await fetchImpl(url, { ...init, signal: controller.signal });
    } catch (err) {
      clearTimeout(timer);
      const timedOut = err?.name === 'AbortError';
      if (attempt < maxRetries) {
        attempt += 1;
        await wait(backoff(attempt, baseDelayMs, random));
        continue;
      }
      throw new HttpError(0, timedOut ? 'Timeout' : 'NetworkError', timedOut ? 'Request timed out' : 'Network error');
    }
    clearTimeout(timer);

    if (res.ok) {
      try {
        return await res.json();
      } catch {
        throw new HttpError(res.status, 'InvalidJson', 'Response was not valid JSON');
      }
    }

    let errBody = null;
    try {
      const text = await res.text();
      errBody = JSON.parse(text);
    } catch {
      /* non-JSON error body */
    }
    const retryAfterMs = parseRetryAfter(res.headers?.get?.('retry-after'));
    // XRPC: { error: "Name", message }. OpenAI-style: { error: { code, type, message } }.
    const nested = errBody?.error && typeof errBody.error === 'object' ? errBody.error : null;
    const code = typeof errBody?.error === 'string' ? errBody.error : nested?.code || nested?.type || `HTTP${res.status}`;
    const message = typeof errBody?.message === 'string' ? errBody.message : nested?.message || `Request failed with status ${res.status}`;
    // Quota/billing exhaustion is a 429 that retrying can never fix.
    const permanent = ['insufficient_quota', 'credit_balance_exhausted', 'billing_hard_limit_reached'].includes(code) || nested?.type === 'insufficient_quota';

    if (isRetryable(res.status) && !permanent && attempt < maxRetries) {
      attempt += 1;
      await wait(retryAfterMs ?? backoff(attempt, baseDelayMs, random));
      continue;
    }
    throw new HttpError(res.status, code, message, { retryAfterMs });
  }
}

export function backoff(attempt, baseDelayMs, random = Math.random) {
  const exp = baseDelayMs * 2 ** (attempt - 1);
  return Math.round(exp / 2 + random() * (exp / 2)); // "equal jitter"
}
