// Centralised, validated configuration. Fails fast on unsafe combinations.
import { z } from 'zod';

const bool = z
  .union([z.boolean(), z.string()])
  .transform((v) => v === true || String(v).toLowerCase() === 'true');

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  CORS_ORIGINS: z.string().default('http://localhost:5173'),

  DATA_MODE: z.enum(['synthetic', 'bluesky']).default('synthetic'),
  LIVE_SOURCE_ENABLED: bool.default(false),
  LIVE_SOURCE_APPROVAL_REF: z.string().default(''),
  // Local technical integration test against the real API (not prospecting). See assertSafeConfig.
  LIVE_TEST_MODE: bool.default(false),
  // Reply/message suggestions for REAL people in the live test. Off by default; enabling it is an
  // explicit owner decision (suggestions only — the system still has no send capability).
  LIVE_DRAFTING_ENABLED: bool.default(false),
  // Posting approved public replies. off: no send button · dry_run: the full flow (checks, limits,
  // audit) without touching Bluesky · live: really posts from the configured Bluesky account.
  OUTBOUND_MODE: z.enum(['off', 'dry_run', 'live']).default('off'),
  OUTBOUND_MAX_PER_HOUR: z.coerce.number().int().min(1).max(60).default(10),
  BLUESKY_SERVICE: z.string().url().default('https://bsky.social'),
  BLUESKY_IDENTIFIER: z.string().default(''),
  BLUESKY_APP_PASSWORD: z.string().default(''),
  BLUESKY_REQUESTS_PER_SECOND: z.coerce.number().positive().max(5).default(1),
  BLUESKY_MAX_PAGES: z.coerce.number().int().min(1).max(10).default(5),
  BLUESKY_PAGE_SIZE: z.coerce.number().int().min(1).max(100).default(50),

  // offline: built-in rules · openai · groq (free tier, no training on data) · ollama (local, nothing leaves the machine)
  AI_PROVIDER: z.enum(['offline', 'openai', 'groq', 'ollama']).default('offline'),
  OPENAI_API_KEY: z.string().default(''),
  OPENAI_MODEL: z.string().default('gpt-4o-mini'),
  OPENAI_BASE_URL: z.string().url().default('https://api.openai.com/v1'),
  GROQ_API_KEY: z.string().default(''),
  GROQ_MODEL: z.string().default('openai/gpt-oss-120b'),
  // Free tier: 30 requests/min and 8,000 tokens/min. Stay a little below both.
  GROQ_REQUESTS_PER_MINUTE: z.coerce.number().min(1).max(1000).default(25),
  GROQ_TOKENS_PER_MINUTE: z.coerce.number().int().min(1000).max(10_000_000).default(7000),
  // Posts per classification request (0 = provider default). 1 disables batching.
  AI_BATCH_SIZE: z.coerce.number().int().min(0).max(20).default(0),
  OLLAMA_BASE_URL: z.string().url().default('http://localhost:11434/v1'),
  OLLAMA_MODEL: z.string().default('qwen2.5:7b'),

  STORE: z.enum(['memory', 'supabase']).default('memory'),
  SUPABASE_URL: z.string().default(''),
  SUPABASE_SERVICE_ROLE_KEY: z.string().default(''),
  SUPABASE_ANON_KEY: z.string().default(''),

  AUTH_MODE: z.enum(['dev', 'supabase']).default('dev'),

  // Scheduled monitoring (runs inside the API process; checks for due schedules every minute).
  SCHEDULER_ENABLED: bool.default(true),
});

export function loadConfig(env = process.env) {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration: ${issues}`);
  }
  const e = parsed.data;
  const testMode = e.DATA_MODE === 'bluesky' && e.LIVE_TEST_MODE;

  const config = {
    env: e.NODE_ENV,
    port: e.PORT,
    corsOrigins: e.CORS_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean),
    dataMode: e.DATA_MODE,
    live: {
      enabled: e.LIVE_SOURCE_ENABLED,
      approvalRef: e.LIVE_SOURCE_APPROVAL_REF.trim(),
      // Technical test: 24h expiry, small caps; drafting for real people only with LIVE_DRAFTING_ENABLED.
      testMode,
      draftingEnabled: e.LIVE_DRAFTING_ENABLED,
      testMaxResults: 50,
    },
    bluesky: {
      service: e.BLUESKY_SERVICE.replace(/\/$/, ''),
      identifier: e.BLUESKY_IDENTIFIER.trim().replace(/^@/, ''),
      appPassword: e.BLUESKY_APP_PASSWORD.trim(),
      requestsPerSecond: testMode ? Math.min(1, e.BLUESKY_REQUESTS_PER_SECOND) : e.BLUESKY_REQUESTS_PER_SECOND,
      maxPages: testMode ? Math.min(2, e.BLUESKY_MAX_PAGES) : e.BLUESKY_MAX_PAGES,
      pageSize: testMode ? Math.min(25, e.BLUESKY_PAGE_SIZE) : e.BLUESKY_PAGE_SIZE,
    },
    ai: aiConfig(e),
    store: e.STORE,
    supabase: {
      url: e.SUPABASE_URL,
      serviceRoleKey: e.SUPABASE_SERVICE_ROLE_KEY,
      anonKey: e.SUPABASE_ANON_KEY,
    },
    authMode: e.AUTH_MODE,
    scheduler: { enabled: e.SCHEDULER_ENABLED },
    outbound: { mode: e.OUTBOUND_MODE, maxPerHour: e.OUTBOUND_MAX_PER_HOUR },
    outboundMessagingEnabled: e.OUTBOUND_MODE === 'live',
  };

  assertSafeConfig(config);
  return Object.freeze(config);
}

/**
 * All LLM providers here speak the OpenAI-compatible Chat Completions API, so one client serves all.
 * `external` = post text leaves this machine (needs a DPA / transfer assessment for real data).
 */
function aiConfig(e) {
  const trim = (u) => u.replace(/\/$/, '');
  // batchSize: posts per classification request. Batching amortises the ~900-token system prompt,
  // which is what makes free-tier token limits bearable. Small local models stay at 1.
  const presets = {
    offline: { apiKey: '', model: 'offline-rules-v1', baseUrl: '', keyVar: null, external: false, timeoutMs: 0, batchSize: 1 },
    openai: { apiKey: e.OPENAI_API_KEY, model: e.OPENAI_MODEL, baseUrl: trim(e.OPENAI_BASE_URL), keyVar: 'OPENAI_API_KEY', external: true, timeoutMs: 30_000, batchSize: 8 },
    // Free tier: 30 req/min and 8,000 tokens/min; one 8-post batch costs ~3,000 tokens.
    groq: {
      apiKey: e.GROQ_API_KEY,
      model: e.GROQ_MODEL,
      baseUrl: 'https://api.groq.com/openai/v1',
      keyVar: 'GROQ_API_KEY',
      external: true,
      timeoutMs: 45_000,
      requestsPerMinute: e.GROQ_REQUESTS_PER_MINUTE,
      tokensPerMinute: e.GROQ_TOKENS_PER_MINUTE,
      batchSize: 8,
      extraBody: /gpt-oss/.test(e.GROQ_MODEL) ? { reasoning_effort: 'low' } : {},
    },
    // Local models are slower, especially on first load into GPU memory.
    ollama: { apiKey: 'ollama', model: e.OLLAMA_MODEL, baseUrl: trim(e.OLLAMA_BASE_URL), keyVar: null, external: false, timeoutMs: 120_000, batchSize: 1 },
  };
  const preset = presets[e.AI_PROVIDER];
  return { provider: e.AI_PROVIDER, ...preset, batchSize: e.AI_BATCH_SIZE || preset.batchSize };
}

/** Refuse unsafe combinations instead of silently running them. */
export function assertSafeConfig(config) {
  if (config.dataMode === 'bluesky') {
    if (config.live.testMode) {
      // Technical test: allowed without a compliance approval ref, but fenced: non-production,
      // small caps, 24h expiry on every stored candidate (purged hourly, in memory or Supabase),
      // and drafting for real people only with LIVE_DRAFTING_ENABLED. Storing real posts in Supabase (2026-11-28)
      // and suggesting replies to real posts (2026-11-29) were explicit owner decisions.
      if (config.env === 'production') throw new Error('LIVE_TEST_MODE is not allowed with NODE_ENV=production.');
    } else if (!config.live.enabled || !config.live.approvalRef) {
      throw new Error(
        'DATA_MODE=bluesky is locked. For a local technical test set LIVE_TEST_MODE=true. For real use set ' +
          'LIVE_SOURCE_ENABLED=true and LIVE_SOURCE_APPROVAL_REF to a documented legal + platform approval reference. ' +
          'See docs/01-feasibility-report.md §5.',
      );
    }
    if (!config.bluesky.identifier || !config.bluesky.appPassword) {
      throw new Error(
        'DATA_MODE=bluesky requires BLUESKY_IDENTIFIER (e.g. yourname.bsky.social) and BLUESKY_APP_PASSWORD ' +
          '(create one at bsky.app → Settings → Privacy and security → App passwords).',
      );
    }
    if (/^[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/i.test(config.bluesky.appPassword) === false) {
      throw new Error('BLUESKY_APP_PASSWORD does not look like an app password (xxxx-xxxx-xxxx-xxxx). Never use your main account password.');
    }
  }
  const devAuthOk = config.env !== 'production' && (config.dataMode === 'synthetic' || config.live.testMode);
  if (config.authMode === 'dev' && !devAuthOk) {
    throw new Error('AUTH_MODE=dev (demo accounts) is only allowed with NODE_ENV!=production and DATA_MODE=synthetic (or LIVE_TEST_MODE).');
  }
  if (config.ai.keyVar && !config.ai.apiKey) {
    throw new Error(`AI_PROVIDER=${config.ai.provider} requires ${config.ai.keyVar}.`);
  }
  if (config.store === 'supabase' && (!config.supabase.url || !config.supabase.serviceRoleKey)) {
    throw new Error('STORE=supabase requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.');
  }
  if (config.authMode === 'supabase' && (!config.supabase.url || !config.supabase.anonKey)) {
    throw new Error('AUTH_MODE=supabase requires SUPABASE_URL and SUPABASE_ANON_KEY.');
  }
  if (config.outbound.mode === 'live') {
    // Real posting needs a real source (replies go to real Bluesky posts) and, during the live
    // technical test, the explicit decision to work with real people at all.
    if (config.dataMode !== 'bluesky') throw new Error('OUTBOUND_MODE=live requires DATA_MODE=bluesky (use OUTBOUND_MODE=dry_run with synthetic data).');
    if (config.live.testMode && !config.live.draftingEnabled) throw new Error('OUTBOUND_MODE=live in LIVE_TEST_MODE requires LIVE_DRAFTING_ENABLED=true.');
  }
  if (config.authMode === 'supabase' && config.store !== 'supabase') {
    throw new Error('AUTH_MODE=supabase requires STORE=supabase (user roles live in the profiles table).');
  }
}

/** Public, non-secret view of configuration for the Settings > Integration status page. */
export function publicConfigView(config) {
  return {
    dataMode: config.dataMode,
    liveSource: {
      enabled: config.live.enabled,
      testMode: config.live.testMode,
      draftingEnabled: config.live.draftingEnabled,
      approvalRecorded: Boolean(config.live.approvalRef),
      service: config.dataMode === 'bluesky' ? config.bluesky.service : null,
      accountConfigured: Boolean(config.bluesky.identifier),
      requestsPerSecond: config.bluesky.requestsPerSecond,
      maxPages: config.bluesky.maxPages,
      pageSize: config.bluesky.pageSize,
    },
    ai: {
      provider: config.ai.provider,
      model: config.ai.model,
      keyConfigured: config.ai.keyVar ? Boolean(config.ai.apiKey) : null,
      dataLeavesMachine: config.ai.external,
    },
    store: config.store,
    authMode: config.authMode,
    outboundMessagingEnabled: config.outboundMessagingEnabled,
    outbound: { mode: config.outbound.mode, maxPerHour: config.outbound.maxPerHour, kinds: ['public_reply'] },
  };
}
