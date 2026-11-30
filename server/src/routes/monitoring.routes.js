import { Router } from 'express';
import { requireRole } from '../middleware/auth.js';
import { asyncHandler as h, validate } from '../middleware/http.js';
import { ScheduleCreateSchema, ScheduleUpdateSchema } from '../validators/requests.js';

/** Mounted at /monitoring. Visible to all staff, managed by admins only. */
export function monitoringRoutes(c) {
  const r = Router();
  r.get('/schedules', requireRole('analyst'), h(c.list));
  r.post('/schedules', requireRole('admin'), validate({ body: ScheduleCreateSchema }), h(c.create));
  r.patch('/schedules/:id', requireRole('admin'), validate({ body: ScheduleUpdateSchema }), h(c.update));
  r.delete('/schedules/:id', requireRole('admin'), h(c.remove));
  r.post('/schedules/:id/run', requireRole('admin'), h(c.runNow));
  return r;
}
