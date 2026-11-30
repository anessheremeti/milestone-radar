// Security middleware without extra dependencies: headers, CORS allow-list, per-IP rate limit,
// and a safe error handler that never leaks stack traces or content.

import { AppError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

export function securityHeaders(_req, res, next) {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  });
  next();
}

export function cors(allowedOrigins) {
  return (req, res, next) => {
    const origin = req.get('origin');
    if (origin && allowedOrigins.includes(origin)) {
      res.set({
        'Access-Control-Allow-Origin': origin,
        Vary: 'Origin',
        'Access-Control-Allow-Headers': 'authorization, content-type',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      });
    }
    if (req.method === 'OPTIONS') return res.sendStatus(origin && allowedOrigins.includes(origin) ? 204 : 403);
    return next();
  };
}

export function rateLimit({ windowMs = 5 * 60_000, max = 600 } = {}) {
  const hits = new Map();
  return (req, res, next) => {
    const key = req.ip;
    const now = Date.now();
    const entry = hits.get(key);
    if (!entry || now - entry.start > windowMs) {
      hits.set(key, { start: now, count: 1 });
      return next();
    }
    entry.count += 1;
    if (entry.count > max) {
      res.set('Retry-After', String(Math.ceil((entry.start + windowMs - now) / 1000)));
      return res.status(429).json({ error: 'rate_limited', message: 'Too many requests' });
    }
    return next();
  };
}

// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, _next) {
  if (err instanceof AppError) {
    return res.status(err.status).json({ error: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) });
  }
  if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'payload_too_large', message: 'Request body too large' });
  if (err instanceof SyntaxError && 'body' in err) return res.status(400).json({ error: 'bad_json', message: 'Malformed JSON' });
  logger.error('unhandled_error', { path: req.path, method: req.method, error: err?.message });
  return res.status(500).json({ error: 'internal_error', message: 'Something went wrong' });
}
