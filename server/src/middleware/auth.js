// Authentication + role-based access control.
//  AUTH_MODE=supabase: Bearer <Supabase access token> → verified with Supabase Auth, role from profiles.
//  AUTH_MODE=dev:      Bearer dev:<demo-user-id> (demo accounts; refused in production by config).

import { createClient } from '@supabase/supabase-js';
import { forbidden, unauthorized } from '../utils/errors.js';

export function createAuthenticator(config, store, deps = {}) {
  const sbAdmin =
    config.authMode === 'supabase'
      ? deps.supabaseAdmin ||
        createClient(config.supabase.url, config.supabase.serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } })
      : null;

  async function resolveUser(token) {
    if (config.authMode === 'dev') {
      if (!token.startsWith('dev:')) return null;
      return store.getProfile(token.slice(4));
    }
    const { data, error } = await sbAdmin.auth.getUser(token);
    if (error || !data?.user) return null;
    return store.getProfile(data.user.id);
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
