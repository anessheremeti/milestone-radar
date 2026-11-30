import { Router } from 'express';
import { requireRole } from '../middleware/auth.js';
import { asyncHandler as h, validate } from '../middleware/http.js';
import { AnalyticsQuerySchema } from '../validators/requests.js';

/** Mounted at the API root (authenticated). */
export function systemRoutes(c) {
  const r = Router();
  r.get('/overview', requireRole('analyst'), h(c.overview));
  r.get('/analytics', requireRole('analyst'), validate({ query: AnalyticsQuerySchema }), h(c.analytics));
  r.get('/integrations/status', requireRole('analyst'), h(c.integrations));
  return r;
}
