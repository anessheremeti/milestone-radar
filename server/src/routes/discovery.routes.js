import { Router } from 'express';
import { requireRole } from '../middleware/auth.js';
import { asyncHandler as h, validate } from '../middleware/http.js';
import { DiscoveryRunSchema, SearchConfigSchema } from '../validators/requests.js';

/** Mounted at /discovery: runs and search history. */
export function discoveryRoutes(c) {
  const r = Router();
  r.post('/runs', requireRole('reviewer'), validate({ body: DiscoveryRunSchema }), h(c.run));
  r.get('/runs', requireRole('analyst'), h(c.listRuns));
  r.get('/runs/:id', requireRole('analyst'), h(c.getRun));
  r.delete('/runs', requireRole('reviewer'), h(c.clearRuns));
  r.delete('/runs/:id', requireRole('reviewer'), h(c.deleteRun));
  return r;
}

/** Mounted at /search-configs. */
export function searchConfigRoutes(c) {
  const r = Router();
  r.get('/', requireRole('analyst'), h(c.listConfigs));
  r.post('/', requireRole('reviewer'), validate({ body: SearchConfigSchema }), h(c.createConfig));
  r.delete('/:id', requireRole('reviewer'), h(c.deleteConfig));
  return r;
}
