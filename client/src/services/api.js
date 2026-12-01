// API client. Tokens live in sessionStorage (cleared when the tab closes). No secrets in the client.

const KEY = 'amanet.session';

export const session = {
  get() {
    try {
      return JSON.parse(sessionStorage.getItem(KEY)) || null;
    } catch {
      return null;
    }
  },
  set(v) {
    sessionStorage.setItem(KEY, JSON.stringify(v));
  },
  clear() {
    sessionStorage.removeItem(KEY);
  },
};

export class ApiError extends Error {
  constructor(status, body) {
    super(body?.message || `Request failed (${status})`);
    this.status = status;
    this.code = body?.error;
    this.details = body?.details;
  }
}

// --- Session refresh -------------------------------------------------------------------------
// Supabase rotates refresh tokens, so two refreshes in parallel can invalidate each other.
// "Single flight": concurrent callers share ONE refresh request.
let refreshing = null;

/** @returns {Promise<'ok' | 'invalid' | 'unavailable'>} 'invalid' = really signed out; 'unavailable' = try later */
function refreshSession() {
  if (!refreshing) {
    refreshing = (async () => {
      const s = session.get();
      if (!s?.refresh_token) return 'invalid';
      try {
        const res = await fetch('/api/auth/refresh', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ refresh_token: s.refresh_token }),
        });
        if (res.ok) {
          session.set({ ...s, ...(await res.json()) });
          return 'ok';
        }
        return res.status === 401 ? 'invalid' : 'unavailable';
      } catch {
        return 'unavailable'; // offline / network error: keep the session
      }
    })().finally(() => {
      refreshing = null;
    });
  }
  return refreshing;
}

const expiresSoon = (s) => Boolean(s?.refresh_token && s.expires_at && s.expires_at * 1000 - Date.now() < 60_000);

function signOut() {
  session.clear();
  window.dispatchEvent(new Event('amanet:logout'));
}

function send(method, path, body, signal) {
  const s = session.get();
  const headers = { 'content-type': 'application/json' };
  if (s?.access_token) headers.authorization = `Bearer ${s.access_token}`;
  return fetch(`/api${path}`, { method, headers, signal, body: body === undefined ? undefined : JSON.stringify(body) });
}

/**
 * Calls the API. Signs the user out ONLY when the session is really invalid: a 401 first triggers
 * one refresh + one retry, and temporary problems (network, 503) never clear the session.
 * @param {{ signal?: AbortSignal }} [opts] pass a signal to make the request cancellable
 */
export async function request(method, path, body, { signal } = {}) {
  if (expiresSoon(session.get())) await refreshSession(); // refresh proactively, before it expires

  let res = await send(method, path, body, signal);
  if (res.status === 401 && path !== '/auth/login' && session.get()?.refresh_token) {
    // The access token may have just expired: refresh once, then retry once.
    const outcome = await refreshSession();
    if (outcome === 'ok') res = await send(method, path, body, signal);
    else if (outcome === 'unavailable') throw new ApiError(503, { message: 'Connection problem. Please try again.' });
  }

  if (res.status === 204) return null;
  const data = await res.json().catch(() => null);
  if (res.status === 401 && path !== '/auth/login') signOut(); // still 401 after a refresh: really signed out
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

/** Drops empty values so the URL only carries active filters. */
export const toQuery = (q) => new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined && v !== null && v !== ''));

export const api = {
  authConfig: () => request('GET', '/auth/config'),
  login: (email, password) => request('POST', '/auth/login', { email, password }),
  me: () => request('GET', '/auth/me'),
  overview: () => request('GET', '/overview'),
  analytics: ({ days, interval, tz }) => request('GET', `/analytics?${new URLSearchParams({ days: String(days), interval, tz })}`),
  integrations: () => request('GET', '/integrations/status'),
  searchConfigs: () => request('GET', '/search-configs'),
  createSearchConfig: (b) => request('POST', '/search-configs', b),
  deleteSearchConfig: (id) => request('DELETE', `/search-configs/${id}`),
  runDiscovery: (b) => request('POST', '/discovery/runs', b),
  sessions: () => request('GET', '/discovery/runs'),
  session: (id) => request('GET', `/discovery/runs/${id}`),
  deleteSession: (id) => request('DELETE', `/discovery/runs/${id}`),
  clearSessions: () => request('DELETE', '/discovery/runs'),
  candidates: (q = {}, opts) => request('GET', `/candidates?${toQuery(q)}`, undefined, opts),
  candidateFacets: (q = {}, opts) => request('GET', `/candidates/facets?${toQuery(q)}`, undefined, opts),
  schedules: () => request('GET', '/monitoring/schedules'),
  createSchedule: (b) => request('POST', '/monitoring/schedules', b),
  updateSchedule: (id, b) => request('PATCH', `/monitoring/schedules/${id}`, b),
  deleteSchedule: (id) => request('DELETE', `/monitoring/schedules/${id}`),
  runSchedule: (id) => request('POST', `/monitoring/schedules/${id}/run`),
  candidate: (id, opts) => request('GET', `/candidates/${id}`, undefined, opts),
  context: (id) => request('GET', `/candidates/${id}/context`),
  review: (id, decision, note) => request('POST', `/candidates/${id}/review`, { decision, ...(note ? { note } : {}) }),
  generateDraft: (id, { kind, variant } = {}) => request('POST', `/candidates/${id}/drafts`, { ...(kind ? { kind } : {}), ...(variant === undefined ? {} : { variant }) }),
  editDraft: (id, text) => request('PATCH', `/drafts/${id}`, { text }),
  approveDraft: (id) => request('POST', `/drafts/${id}/approve`),
  rejectDraft: (id) => request('POST', `/drafts/${id}/reject`),
  sendDraft: (id) => request('POST', `/drafts/${id}/send`, { confirm: true }),
  retractDraft: (id) => request('POST', `/drafts/${id}/retract`, { confirm: true }),
  outboundStatus: () => request('GET', '/outbound/status'),
  settings: () => request('GET', '/settings'),
  saveSettings: (s) => request('PUT', '/settings', s),
  users: () => request('GET', '/users'),
  setRole: (id, role) => request('PATCH', `/users/${id}/role`, { role }),
  erasure: (reference) => request('POST', '/privacy/erasure', { reference }),
  purge: () => request('POST', '/privacy/purge'),
  audit: () => request('GET', '/audit'),
};
