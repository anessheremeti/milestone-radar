import { Router } from 'express';
import { asyncHandler as h, validate } from '../middleware/http.js';
import { LoginSchema } from '../validators/requests.js';

/** Mounted at /auth. Public except /me. */
export function authRoutes(c, { authenticate }) {
  const r = Router();
  r.get('/config', h(c.config));
  r.post('/login', validate({ body: LoginSchema }), h(c.login));
  r.post('/refresh', h(c.refresh));
  r.get('/me', authenticate, h(c.me));
  return r;
}
