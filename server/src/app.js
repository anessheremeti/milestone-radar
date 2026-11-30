// Composition root: the only place that decides which implementations are used.
// Layers: routes (HTTP + RBAC + validation) → controllers (HTTP in/out) → services (rules + audit)
//         → repositories (memory | supabase) and integrations (bluesky | synthetic, LLM providers).
// Every dependency can be injected through `deps` (tests use this).

import express from 'express';
import { createAdminController } from './controllers/admin.controller.js';
import { createAuthController } from './controllers/auth.controller.js';
import { createDiscoveryController } from './controllers/discovery.controller.js';
import { createMonitoringController } from './controllers/monitoring.controller.js';
import { createReviewController } from './controllers/review.controller.js';
import { createSystemController } from './controllers/system.controller.js';
import { createBlueskyProvider } from './integrations/bluesky/adapter.js';
import { createSyntheticProvider } from './integrations/synthetic/provider.js';
import { createAuthenticator } from './middleware/auth.js';
import { cors, errorHandler, rateLimit, securityHeaders } from './middleware/security.js';
import { createMemoryStore } from './repositories/memoryStore.js';
import { createSupabaseStore } from './repositories/supabaseStore.js';
import { createRouter } from './routes/index.js';
import { createSettingsService, createUserService } from './services/admin/index.js';
import { createAuditService } from './services/audit/index.js';
import { createAuthService } from './services/auth/index.js';
import { createCandidateService } from './services/candidates/index.js';
import { createClassifier } from './services/classification/index.js';
import { createRunLock } from './services/discovery/runLock.js';
import { createDiscoveryService } from './services/discovery/service.js';
import { createAIClient } from './services/aiClient.js';
import { createDraftGenerator } from './services/messaging/index.js';
import { createOutboundService } from './services/outbound/index.js';
import { createBlueskyPublisher, createDryRunPublisher } from './integrations/bluesky/publisher.js';
import { createMonitoringService } from './services/monitoring/index.js';
import { createPrivacyService } from './services/privacy/index.js';
import { createReviewService } from './services/review/index.js';
import { createSearchConfigService } from './services/searchConfigs/index.js';
import { createSystemService } from './services/system/index.js';

const LIVE_TEST_DRAFTING_BLOCKED =
  'Reply suggestions for real people are disabled in live technical test mode (set LIVE_DRAFTING_ENABLED=true to allow them). Synthetic candidates can still be drafted.';

export function createContext(config, deps = {}) {
  // Infrastructure
  const store = deps.store || (config.store === 'supabase' ? createSupabaseStore(config) : createMemoryStore());
  const provider = deps.provider || (config.dataMode === 'bluesky' ? createBlueskyProvider(config, deps) : createSyntheticProvider());
  // One AI client for classification AND drafting: they share the provider's rate/token limits.
  const aiClient = createAIClient(config, deps);
  const classifier = createClassifier(config, { ...deps, aiClient });
  const drafts = deps.drafts || createDraftGenerator(config, { ...deps, aiClient });
  const runLock = deps.runLock || createRunLock();
  // Reply publisher: none (off), no-network (dry_run), or Bluesky sharing the discovery session (live).
  const publisher =
    deps.publisher !== undefined
      ? deps.publisher
      : config.outbound.mode === 'live'
        ? createBlueskyPublisher({ client: provider.client })
        : config.outbound.mode === 'dry_run'
          ? createDryRunPublisher()
          : null;
  const audit = createAuditService(store);
  const shared = { config, store, provider, classifier, audit, runLock };

  // Services (use cases)
  const services = {
    auth: createAuthService({ config, audit, supabaseAnon: deps.supabaseAnon }),
    system: createSystemService(shared),
    discovery: createDiscoveryService(shared),
    searchConfigs: createSearchConfigService(shared),
    candidates: createCandidateService(shared),
    review: createReviewService({ store, audit, drafts, draftingBlockedReason: config.live.testMode && !config.live.draftingEnabled ? LIVE_TEST_DRAFTING_BLOCKED : null }),
    outbound: createOutboundService({ config, store, audit, publisher, ...(deps.now ? { now: deps.now } : {}) }),
    monitoring: createMonitoringService({ ...shared, ...(deps.now ? { now: deps.now } : {}) }),
    settings: createSettingsService(shared),
    users: createUserService(shared),
    privacy: createPrivacyService(shared),
  };

  return { ...shared, drafts, ...services, services };
}

export function createControllers(s) {
  return {
    auth: createAuthController(s),
    system: createSystemController(s),
    discovery: createDiscoveryController(s),
    review: createReviewController(s),
    monitoring: createMonitoringController(s),
    admin: createAdminController(s),
  };
}

export function createApp(config, deps = {}) {
  const ctx = createContext(config, deps);
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.env === 'production' ? 1 : false);
  app.use(securityHeaders);
  app.use(cors(config.corsOrigins));
  app.use(express.json({ limit: '32kb' }));
  app.use('/api', rateLimit(deps.rateLimit || {}));
  app.use('/api', createRouter({ controllers: createControllers(ctx.services), authenticate: createAuthenticator(config, ctx.store, deps) }));
  app.use(errorHandler);
  return { app, ctx };
}
