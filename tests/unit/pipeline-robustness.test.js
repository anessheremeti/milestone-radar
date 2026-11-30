import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ANALYST, REVIEWER, startServer } from '../helpers.js';
import { createSyntheticProvider } from '../../server/src/integrations/synthetic/provider.js';
import { DEFAULT_SETTINGS } from '../../server/src/repositories/defaults.js';
import { createMemoryStore } from '../../server/src/repositories/memoryStore.js';
import { createOfflineClassifier } from '../../server/src/services/classification/providers/offline.js';
import { runDiscovery } from '../../server/src/services/discovery/pipeline.js';

describe('Discovery pipeline robustness', () => {
  it('a post stored by an overlapping run (unique violation 23505) counts as duplicate, not a failed run', async () => {
    const store = createMemoryStore();
    const realInsert = store.insertCandidate;
    let first = true;
    store.insertCandidate = async (...args) => {
      if (first) {
        first = false;
        throw Object.assign(new Error('duplicate key value violates unique constraint'), { code: '23505' });
      }
      return realInsert(...args);
    };
    const s = await runDiscovery({
      store,
      provider: createSyntheticProvider(),
      classifier: createOfflineClassifier(),
      settings: DEFAULT_SETTINGS,
      params: { queries: ['"first home"'], language: 'en', maxResults: 50 },
    });
    assert.equal(s.status, 'completed');
    assert.equal(s.counts.duplicates, 1);
    assert.ok(s.counts.eligible >= 1);
  });

  it('search history: delete one run, clear all, analysts cannot; review candidates are kept', async () => {
    const srv = await startServer();
    try {
      const r1 = (await srv.api('POST', '/discovery/runs', { user: REVIEWER, body: { queries: ['"first home"'] } })).body;
      await srv.api('POST', '/discovery/runs', { user: REVIEWER, body: { queries: ['wedding'] } });
      await srv.api('POST', '/discovery/runs', { user: REVIEWER, body: { queries: ['baby'] } });
      const candidatesBefore = (await srv.api('GET', '/candidates', { user: REVIEWER })).body.items.length;
      assert.ok(candidatesBefore > 0);

      assert.equal((await srv.api('DELETE', `/discovery/runs/${r1.id}`, { user: ANALYST })).status, 403);
      assert.equal((await srv.api('DELETE', `/discovery/runs/${r1.id}`, { user: REVIEWER })).status, 204);
      assert.equal((await srv.api('DELETE', `/discovery/runs/${r1.id}`, { user: REVIEWER })).status, 404);
      assert.equal((await srv.api('GET', '/discovery/runs', { user: REVIEWER })).body.items.length, 2);

      const cleared = await srv.api('DELETE', '/discovery/runs', { user: REVIEWER });
      assert.equal(cleared.status, 200);
      assert.equal(cleared.body.deleted, 2);
      assert.equal((await srv.api('GET', '/discovery/runs', { user: REVIEWER })).body.items.length, 0);
      assert.equal((await srv.api('GET', '/candidates', { user: REVIEWER })).body.items.length, candidatesBefore);
    } finally {
      await srv.close();
    }
  });

  it('rejects a second discovery run while one is in progress (409)', async () => {
    const slow = createSyntheticProvider();
    const provider = { ...slow, search: async (p) => (await new Promise((r) => setTimeout(r, 300)), slow.search(p)) };
    const srv = await startServer({ provider });
    try {
      const body = { queries: ['house'] };
      const [a, b] = await Promise.all([
        srv.api('POST', '/discovery/runs', { user: REVIEWER, body }),
        new Promise((r) => setTimeout(r, 50)).then(() => srv.api('POST', '/discovery/runs', { user: REVIEWER, body })),
      ]);
      assert.equal(a.status, 201);
      assert.equal(b.status, 409);
      assert.match(b.body.message, /already in progress/);
      // After the first finishes, a new run is accepted again.
      assert.equal((await srv.api('POST', '/discovery/runs', { user: REVIEWER, body })).status, 201);
    } finally {
      await srv.close();
    }
  });
});
