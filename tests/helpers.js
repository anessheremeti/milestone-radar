process.env.NODE_ENV = 'test';

import { createApp } from '../server/src/app.js';
import { loadConfig } from '../server/src/config/index.js';
import { DEMO_USERS } from '../server/src/repositories/defaults.js';
import { createMemoryStore } from '../server/src/repositories/memoryStore.js';

export const ADMIN = DEMO_USERS.find((u) => u.role === 'admin');
export const REVIEWER = DEMO_USERS.find((u) => u.role === 'reviewer');
export const ANALYST = DEMO_USERS.find((u) => u.role === 'analyst');

export function testConfig(overrides = {}) {
  return loadConfig({ NODE_ENV: 'test', DATA_MODE: 'synthetic', AI_PROVIDER: 'offline', STORE: 'memory', AUTH_MODE: 'dev', ...overrides });
}

/** Starts the API on an ephemeral port. Returns { url, api(), close(), ctx }. */
export async function startServer(deps = {}, overrides = {}) {
  const store = deps.store || createMemoryStore();
  const { app, ctx } = createApp(testConfig(overrides), { store, ...deps });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const url = `http://127.0.0.1:${server.address().port}/api`;
  async function api(method, path, { user, body, token, headers: extraHeaders } = {}) {
    // Tests block until runs finish (Prefer: wait); the async 202 flow has its own tests.
    const headers = { 'content-type': 'application/json', prefer: 'wait', ...(extraHeaders || {}) };
    if (token) headers.authorization = `Bearer ${token}`;
    else if (user) headers.authorization = `Bearer dev:${user.id}`;
    const res = await fetch(url + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    return { status: res.status, body: json, headers: res.headers };
  }
  return { url, api, ctx, store, close: () => new Promise((r) => server.close(r)) };
}

/** Builds a fake fetch from a list of handlers: (url, init) => Response | undefined. */
export function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const out = await handler(String(url), init, calls.length);
    if (out instanceof Error) throw out;
    return out;
  };
  fn.calls = calls;
  return fn;
}

export const json = (status, body, headers = {}) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

export function fakeJwt(expSecondsFromNow = 3600) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b64({ alg: 'none' })}.${b64({ exp: Math.floor(Date.now() / 1000) + expSecondsFromNow })}.sig`;
}
