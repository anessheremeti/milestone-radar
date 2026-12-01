// Authentication use cases (Supabase password login proxied by the API; dev demo accounts).

import { createClient } from '@supabase/supabase-js';
import { DEMO_USERS } from '../../repositories/defaults.js';
import { badRequest, serviceUnavailable, unauthorized } from '../../utils/errors.js';

const toSession = (s) => ({ access_token: s.access_token, refresh_token: s.refresh_token, expires_at: s.expires_at });

export function createAuthService({ config, audit, supabaseAnon }) {
  const sb =
    config.authMode === 'supabase'
      ? supabaseAnon || createClient(config.supabase.url, config.supabase.anonKey, { auth: { persistSession: false, autoRefreshToken: false } })
      : null;

  const requireSupabase = (what) => {
    if (!sb) throw badRequest(`${what} is only available with AUTH_MODE=supabase`);
  };

  return {
    publicConfig() {
      return {
        mode: config.authMode,
        demoUsers: config.authMode === 'dev' ? DEMO_USERS.map(({ id, display_name, role }) => ({ id, display_name, role })) : [],
      };
    },

    async login({ email, password }) {
      requireSupabase('Password login');
      const { data, error } = await sb.auth.signInWithPassword({ email, password });
      if (error || !data?.session) {
        await audit.record(null, 'auth.login_failed', {});
        throw unauthorized('Invalid credentials');
      }
      await audit.record(data.user.id, 'auth.login', {});
      return toSession(data.session);
    },

    async refresh(refreshToken) {
      requireSupabase('Session refresh');
      if (!refreshToken) throw badRequest('refresh_token required');
      const { data, error } = await sb.auth.refreshSession({ refresh_token: refreshToken });
      // An invalid/used refresh token is a real sign-out (400/401); anything else is temporary.
      if (error && !(error.status >= 400 && error.status < 500 && error.status !== 429)) throw serviceUnavailable('Session refresh is temporarily unavailable. Please try again.');
      if (error || !data?.session) throw unauthorized('Session expired');
      return toSession(data.session);
    },
  };
}
