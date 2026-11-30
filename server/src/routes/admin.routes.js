import { Router } from 'express';
import { requireRole } from '../middleware/auth.js';
import { asyncHandler as h, validate } from '../middleware/http.js';
import { ErasureSchema, RoleUpdateSchema, SettingsSchema } from '../validators/requests.js';

/** Mounted at the API root: /settings, /users, /privacy/*, /audit. */
export function adminRoutes(c) {
  const r = Router();
  r.get('/settings', requireRole('analyst'), h(c.getSettings));
  r.put('/settings', requireRole('admin'), validate({ body: SettingsSchema }), h(c.updateSettings));
  r.get('/users', requireRole('admin'), h(c.listUsers));
  r.patch('/users/:id/role', requireRole('admin'), validate({ body: RoleUpdateSchema }), h(c.setRole));
  r.post('/privacy/erasure', requireRole('admin'), validate({ body: ErasureSchema }), h(c.erasure));
  r.post('/privacy/purge', requireRole('admin'), h(c.purge));
  r.get('/audit', requireRole('admin'), h(c.audit));
  return r;
}
