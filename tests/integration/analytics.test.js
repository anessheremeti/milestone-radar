import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { ANALYST, REVIEWER, startServer } from '../helpers.js';

describe('API: analytics', () => {
  let srv;
  let session;
  before(async () => {
    srv = await startServer();
    session = (await srv.api('POST', '/discovery/runs', { user: REVIEWER, body: { queries: ['"first home"', 'wedding', 'Wedding ', 'zzqx-nothing'] } })).body;
  });
  after(() => srv.close());

  it('requires authentication; analysts can read', async () => {
    assert.equal((await srv.api('GET', '/analytics')).status, 401);
    assert.equal((await srv.api('GET', '/analytics', { user: ANALYST })).status, 200);
  });

  it('validates query parameters strictly', async () => {
    for (const qs of ['interval=hour', 'days=3', 'days=400', 'tz=Mars/Olympus', 'extra=1']) {
      assert.equal((await srv.api('GET', `/analytics?${qs}`, { user: ANALYST })).status, 400, qs);
    }
  });

  it('defaults to 30 daily buckets and agrees with the run totals', async () => {
    const a = (await srv.api('GET', '/analytics?tz=UTC', { user: ANALYST })).body;
    assert.equal(a.interval, 'day');
    assert.equal(a.days, 30);
    assert.equal(a.buckets.length, 30);
    assert.equal(a.totals.runs, 1);
    for (const k of ['processed', 'eligible', 'held', 'excluded_sensitive', 'excluded_not_relevant', 'filtered_language']) {
      assert.equal(a.totals[k], session.counts[k], k);
      assert.equal(a.buckets.at(-1)[k], session.counts[k], `today's bucket: ${k}`);
    }
    // Overview and analytics read the same source, so they never disagree.
    const overview = (await srv.api('GET', '/overview', { user: ANALYST })).body.stats;
    assert.equal(a.totals.processed, overview.processed);
  });

  it('weekly buckets sum to the same totals', async () => {
    const a = (await srv.api('GET', '/analytics?interval=week&days=90&tz=Europe/Tirane', { user: ANALYST })).body;
    assert.equal(a.tz, 'Europe/Tirane');
    assert.ok(a.buckets.length >= 13 && a.buckets.length <= 14);
    assert.equal(a.buckets.reduce((n, b) => n + b.processed, 0), a.totals.processed);
  });

  it('reports every phrase, merging duplicates that differ only in case or spacing', async () => {
    const a = (await srv.api('GET', '/analytics', { user: ANALYST })).body;
    assert.deepEqual(a.phrases.map((p) => p.phrase).sort(), ['"first home"', 'wedding', 'zzqx-nothing']);
    const nothing = a.phrases.find((p) => p.phrase === 'zzqx-nothing');
    assert.equal(nothing.matched, 0);
    assert.equal(a.phrases.at(-1).phrase, 'zzqx-nothing'); // ranked last
    assert.ok(a.phrases.find((p) => p.phrase === 'wedding').eligible > 0);
    assert.deepEqual(a.coverage, { runs: 1, runs_with_phrase_breakdown: 1 });
  });

  it('contains aggregate counts only, never post content or identifiers', async () => {
    const raw = JSON.stringify((await srv.api('GET', '/analytics', { user: ANALYST })).body);
    assert.doesNotMatch(raw, /synthetic:\/\/|synthetic:persona|did:plc|excerpt|author_ref/);
  });
});
