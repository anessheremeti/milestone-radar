// Both repositories must expose the same interface, otherwise a feature can work in tests
// (memory store) and break in production (Supabase). This test fails as soon as one drifts.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import '../helpers.js';
import { createMemoryStore } from '../../server/src/repositories/memoryStore.js';
import { createSupabaseStore } from '../../server/src/repositories/supabaseStore.js';

const methods = (o) =>
  Object.keys(o)
    .filter((k) => typeof o[k] === 'function')
    .sort();

describe('Repository contract', () => {
  const memory = createMemoryStore();
  // A dummy client is enough: we only inspect the method surface, no query is executed.
  const supabase = createSupabaseStore({ supabase: { url: 'https://x.supabase.co', serviceRoleKey: 'k' } }, { client: {} });

  it('memory and Supabase stores implement the same methods', () => {
    // purgeExpired is an optional Supabase-only optimisation (one transactional SQL function).
    const optional = new Set(['purgeExpired']);
    const mem = methods(memory).filter((m) => !optional.has(m));
    const sb = methods(supabase).filter((m) => !optional.has(m));
    assert.deepEqual(
      sb.filter((m) => !mem.includes(m)),
      [],
      'methods missing from memoryStore',
    );
    assert.deepEqual(
      mem.filter((m) => !sb.includes(m)),
      [],
      'methods missing from supabaseStore',
    );
  });
});
