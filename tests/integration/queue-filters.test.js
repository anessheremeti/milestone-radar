import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { ANALYST, REVIEWER, startServer } from '../helpers.js';

describe('Review queue filters', () => {
  let srv;
  let all;
  before(async () => {
    srv = await startServer();
    await srv.api('POST', '/discovery/runs', { user: REVIEWER, body: { queries: ['"first home"', '"got married"', '"own business"', 'baby', 'house', 'wedding', '"new job"'] } });
    all = (await srv.api('GET', '/candidates', { user: ANALYST })).body.items;
    assert.ok(all.length >= 10);
  });
  after(() => srv.close());

  const get = async (qs) => srv.api('GET', `/candidates?${qs}`, { user: ANALYST });

  it('filters by topic (event category)', async () => {
    const { items } = (await get('category=marriage')).body;
    assert.ok(items.length > 0);
    assert.ok(items.every((c) => c.assessment.event_category === 'marriage'));
  });

  it('filters by source and language', async () => {
    assert.equal((await get('source=synthetic')).body.items.length, all.length);
    assert.equal((await get('source=bluesky')).body.items.length, 0);
    assert.equal((await get('language=en')).body.items.length, all.length);
    assert.equal((await get('language=de')).body.items.length, 0);
  });

  it('filters by posting date (inclusive days)', async () => {
    const dates = all.map((c) => c.post_created_at.slice(0, 10)).sort();
    const day = dates[Math.floor(dates.length / 2)];
    const { items } = (await get(`from=${day}&to=${day}`)).body;
    assert.ok(items.length > 0);
    assert.ok(items.every((c) => c.post_created_at.slice(0, 10) === day));
  });

  it('filters by minimum score and combines with classification', async () => {
    const { items } = (await get('classification=ALLOW_REVIEW&minScore=88')).body;
    assert.ok(items.length > 0);
    assert.ok(items.every((c) => c.assessment.relevance_score >= 88 && c.assessment.classification === 'ALLOW_REVIEW'));
  });

  it('sorts by score (default), newest and oldest', async () => {
    const byScore = (await get('')).body.items.map((c) => c.assessment.relevance_score ?? -1);
    assert.deepEqual(byScore, [...byScore].sort((a, b) => b - a));
    const newest = (await get('sort=newest')).body.items.map((c) => c.post_created_at);
    assert.deepEqual(newest, [...newest].sort().reverse());
    const oldest = (await get('sort=oldest')).body.items.map((c) => c.post_created_at);
    assert.deepEqual(oldest, [...oldest].sort());
  });

  it('rejects invalid filters with 400 (never silently ignores them)', async () => {
    for (const qs of ['category=bereavement', 'source=twitter', 'minScore=150', 'from=2026-12-01&to=2026-11-01', 'sort=random', 'unknown=1']) {
      assert.equal((await get(qs)).status, 400, qs);
    }
  });

  it('facets: counts per option, each ignoring its own filter', async () => {
    const f = (await srv.api('GET', '/candidates/facets?category=marriage', { user: ANALYST })).body;
    assert.equal(f.sources.synthetic, all.filter((c) => c.assessment.event_category === 'marriage').length);
    assert.ok(Object.keys(f.categories).length > 1, 'category facet ignores the category filter');
    assert.ok(f.languages.en > 0);
  });
});
