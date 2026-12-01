// Authentication + role-based access control.
//  AUTH_MODE=supabase: Bearer <Supabase access token> → verified with Supabase Auth, role from profiles.
//  AUTH_MODE=dev:      Bearer dev:<demo-user-id> (demo accounts; refused in production by config).

import { createClient } from '@supabase/supabase-js';
import { forbidden, serviceUnavailable, unauthorized } from '../utils/errors.js';

/** `exp` of a JWT in ms (only used to shorten the cache; verification is done by Supabase). */
function jwtExpiryMs(token) {
  try {
    const { exp } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    return typeof exp === 'number' ? exp * 1000 : 0;
  } catch {
    return 0;
  }
}

export function createAuthenticator(config, store, deps = {}) {
  const sbAdmin =
    config.authMode === 'supabase'
      ? deps.supabaseAdmin ||
        createClient(config.supabase.url, config.supabase.serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } })
      : null;

  // Verified tokens are cached briefly (token → user id), so polling doesn't call Supabase Auth on
  // every request. Roles are still read from the profile each time, so role changes apply at once.
  const verified = new Map();
  const CACHE_MS = deps.authCacheMs ?? 60_000;
  const MAX_CACHED = 1000;
  const now = deps.now || Date.now;

  async function verifySupabaseToken(token) {
    const hit = verified.get(token);
    if (hit && hit.until > now()) return hit.userId;
    verified.delete(token);

    const { data, error } = await sbAdmin.auth.getUser(token);
    if (error) {
      // Only an explicit rejection means the session is invalid. A network error, timeout or Auth
      // outage must not sign the user out: answer 503 so the client keeps its session and retries.
      // Supabase answers 403 bad_jwt for invalid/expired tokens. 429 (rate limit) is temporary.
      if (error.status >= 400 && error.status < 500 && error.status !== 429) return null;
      throw serviceUnavailable('Sign-in check is temporarily unavailable. Please try again.');
    }
    if (!data?.user) return null;
    if (verified.size >= MAX_CACHED) verified.delete(verified.keys().next().value); // drop the oldest
    verified.set(token, { userId: data.user.id, until: Math.min(now() + CACHE_MS, jwtExpiryMs(token)) }); // never past expiry
    return data.user.id;
  }

  async function resolveUser(token) {
    if (config.authMode === 'dev') {
      if (!token.startsWith('dev:')) return null;
      return store.getProfile(token.slice(4));
    }
    const userId = await verifySupabaseToken(token);
    return userId ? store.getProfile(userId) : null;
  }

  return async function authenticate(req, _res, next) {
    try {
      const header = req.get('authorization') || '';
      const m = /^Bearer\s+(.+)$/i.exec(header);
      if (!m) throw unauthorized();
      const profile = await resolveUser(m[1].trim());
      if (!profile) throw unauthorized('Invalid or expired session');
      req.user = { id: profile.id, email: profile.email, display_name: profile.display_name, role: profile.role };
      next();
    } catch (err) {
      next(err);
    }
  };
}

const RANK = { analyst: 1, reviewer: 2, admin: 3 };

/** requireRole('reviewer') allows reviewer and admin. */
export const requireRole = (minRole) => (req, _res, next) => {
  if (!req.user) return next(unauthorized());
  if ((RANK[req.user.role] || 0) < RANK[minRole]) return next(forbidden());
  return next();
};
