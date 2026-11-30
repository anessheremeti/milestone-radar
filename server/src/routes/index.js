// API router: mounts one router per domain. Each module declares, per endpoint:
// path → required role → input validation → controller. Business rules live in services.

import { Router } from 'express';
import { adminRoutes } from './admin.routes.js';
import { authRoutes } from './auth.routes.js';
import { discoveryRoutes, searchConfigRoutes } from './discovery.routes.js';
import { monitoringRoutes } from './monitoring.routes.js';
import { candidateRoutes, draftRoutes, outboundRoutes } from './review.routes.js';
import { systemRoutes } from './system.routes.js';

export function createRouter({ controllers: c, authenticate }) {
  const api = Router();

  // Public
  api.get('/health', c.system.health);
  api.use('/auth', authRoutes(c.auth, { authenticate }));

  // Everything below requires a valid session
  api.use(authenticate);
  api.use(systemRoutes(c.system)); // /overview, /analytics, /integrations/status
  api.use('/search-configs', searchConfigRoutes(c.discovery));
  api.use('/discovery', discoveryRoutes(c.discovery));
  api.use('/candidates', candidateRoutes(c.review));
  api.use('/drafts', draftRoutes(c.review));
  api.use('/outbound', outboundRoutes(c.review));
  api.use('/monitoring', monitoringRoutes(c.monitoring));
  api.use(adminRoutes(c.admin)); // /settings, /users, /privacy/*, /audit

  api.use((_req, res) => res.status(404).json({ error: 'not_found', message: 'Unknown endpoint' }));
  return api;
}
