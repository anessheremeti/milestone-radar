// Sessions must only end when they are really invalid. A Supabase Auth hiccup (network error,
// timeout, 5xx) must not sign the user out, and polling must not verify every request remotely.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { testConfig } from '../helpers.js';
import { createAuthenticator } from '../../server/src/middleware/auth.js';
import { createMemoryStore } from '../../server/src/repositories/memoryStore.js';
import { createAuthService } from '../../server/src/services/auth/index.js';
import { DEMO_USERS } from '../../server/src/repositories/defaults.js';

const USER = DEMO_USERS[0];
const config = testConfig({ STORE: 'supabase', AUTH_MODE: 'supabase', SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'k', SUPABASE_ANON_KEY: 'a' });

/** A JWT-shaped token whose payload carries `exp` (signature irrelevant: Supabase is faked). */
const token = (expSecondsFromNow = 3600, nowMs = Date.now()) =>
  `h.${Buffer.from(JSON.stringify({ exp: Math.floor(nowMs / 1000) + expSecondsFromNow })).toString('base64url')}.s`;

function setup(getUser, extra = {}) {
  const calls = { n: 0 };
  const supabaseAdmin = { auth: { getUser: async (t) => (calls.n++, getUser(t)) } };
  const auth = createAuthenticator(config, createMemoryStore(), { supabaseAdmin, ...extra });
  const run = (tok) =>
    new Promise((resolve) => {
      const req = { get: () => `Bearer ${tok}` };
      auth(req, {}, (err) => resolve({ err, user: req.user }));
    });
  return { run, calls };
}

describe('Authentication: only real rejections sign the user out', () => {
  it('a valid token authenticates', async () => {
    const { run } = setup(() => ({ data: { user: { id: USER.id } }, error: null }));
    const r = await run(token());
    assert.equal(r.err, undefined);
    assert.equal(r.user.id, USER.id);
  });

  it('an invalid or expired token is 401 (Supabase answers 403 bad_jwt)', async () => {
    for (const status of [401, 403, 400]) {
      const { run } = setup(() => ({ data: null, error: { status, code: 'bad_jwt', message: 'invalid JWT' } }));
      assert.equal((await run(token())).err.status, 401, `status ${status}`);
    }
  });

  it('an Auth outage or network error is 503, never 401 (the client keeps its session)', async () => {
    for (const status of [0, 429, 500, 502, 504, undefined]) {
      const { run } = setup(() => ({ data: null, error: { status, message: 'fetch failed' } }));
      assert.equal((await run(token())).err.status, 503, `status ${status}`);
    }
  });

  it('verified tokens are cached briefly, so polling does not call Supabase on every request', async () => {
    const { run, calls } = setup(() => ({ data: { user: { id: USER.id } }, error: null }));
    const t = token();
    for (let i = 0; i < 5; i += 1) await run(t);
    assert.equal(calls.n, 1);
  });

  it('the cache never outlives the token or the cache window', async () => {
    let now = Date.parse('2026-12-01T10:00:00Z');
    const { run, calls } = setup(() => ({ data: { user: { id: USER.id } }, error: null }), { now: () => now, authCacheMs: 60_000 });
    const shortLived = token(10, now); // expires in 10 s
    await run(shortLived);
    now += 11_000;
    await run(shortLived);
    assert.equal(calls.n, 2, 're-verified after the token expired');
    const t = token(3600, now);
    await run(t);
    now += 61_000;
    await run(t);
    assert.equal(calls.n, 4, 're-verified after the cache window');
  });

  it('failures are not cached', async () => {
    let fail = true;
    const { run, calls } = setup(() => (fail ? { data: null, error: { status: 503 } } : { data: { user: { id: USER.id } }, error: null }));
    const t = token();
    assert.equal((await run(t)).err.status, 503);
    fail = false;
    assert.equal((await run(t)).user.id, USER.id);
    assert.equal(calls.n, 2);
  });
});

describe('Session refresh: invalid refresh token vs temporary failure', () => {
  const service = (refreshSession) => createAuthService({ config, audit: { record: async () => {} }, supabaseAnon: { auth: { refreshSession } } });

  it('an invalid/used refresh token is 401 (real sign-out)', async () => {
    const svc = service(async () => ({ data: null, error: { status: 400, message: 'Invalid Refresh Token: Already Used' } }));
    await assert.rejects(svc.refresh('r'), (e) => e.status === 401);
  });

  it('an Auth outage during refresh is 503 (keep the session)', async () => {
    const svc = service(async () => ({ data: null, error: { status: 0, message: 'fetch failed' } }));
    await assert.rejects(svc.refresh('r'), (e) => e.status === 503);
  });
});
