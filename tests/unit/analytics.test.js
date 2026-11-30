import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createSyntheticProvider } from '../../server/src/integrations/synthetic/provider.js';
import { createBlueskyProvider } from '../../server/src/integrations/bluesky/adapter.js';
import { DEFAULT_SETTINGS } from '../../server/src/repositories/defaults.js';
import { createMemoryStore } from '../../server/src/repositories/memoryStore.js';
import { buildAnalytics, phraseKey } from '../../server/src/services/analytics/index.js';
import { createOfflineClassifier } from '../../server/src/services/classification/providers/offline.js';
import { runDiscovery } from '../../server/src/services/discovery/pipeline.js';
import { addDays, isoWeekStart, isValidTimeZone, localDateKey } from '../../server/src/utils/time.js';
import { fakeFetch, fakeJwt, json } from '../helpers.js';

const NOW = Date.parse('2026-11-29T12:00:00Z'); // a Sunday
const run = (created_at, counts = {}, status = 'completed') => ({ id: created_at, created_at, status, counts });
const sum = (rows, k) => rows.reduce((s, r) => s + r[k], 0);

describe('time helpers', () => {
  it('resolves the local calendar date in the given zone', () => {
    assert.equal(localDateKey(Date.parse('2026-11-28T23:30:00Z'), 'UTC'), '2026-11-28');
    assert.equal(localDateKey(Date.parse('2026-11-28T23:30:00Z'), 'Europe/Tirane'), '2026-11-29');
    assert.equal(localDateKey(Date.parse('2026-11-29T03:00:00Z'), 'America/New_York'), '2026-11-28');
  });
  it('date arithmetic is DST-safe and weeks start on Monday', () => {
    assert.equal(addDays('2026-10-24', 2), '2026-10-26'); // across the EU DST change
    assert.equal(addDays('2026-03-01', -1), '2026-02-28');
    assert.equal(isoWeekStart('2026-11-29'), '2026-11-23'); // Sunday → previous Monday
    assert.equal(isoWeekStart('2026-11-23'), '2026-11-23');
  });
  it('validates IANA zones', () => {
    assert.equal(isValidTimeZone('Europe/Tirane'), true);
    assert.equal(isValidTimeZone('Mars/Olympus'), false);
    assert.equal(isValidTimeZone(''), false);
  });
});

describe('analytics aggregation', () => {
  it('daily: one zero-filled bucket per day, today marked in progress', () => {
    const a = buildAnalytics([run('2026-11-25T10:00:00Z', { processed: 4, eligible: 2 })], { interval: 'day', days: 7, tz: 'UTC', now: NOW });
    assert.deepEqual(a.range, { from: '2026-11-23', to: '2026-11-29' });
    assert.equal(a.buckets.length, 7);
    assert.deepEqual(a.buckets.map((b) => b.start), ['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29']);
    assert.equal(a.buckets[2].processed, 4);
    assert.equal(a.buckets[2].eligible, 2);
    assert.equal(a.buckets[0].processed, 0);
    assert.equal(a.buckets.at(-1).complete, false);
    assert.ok(a.buckets.slice(0, -1).every((b) => b.complete));
  });

  it('buckets by the viewer time zone, not UTC', () => {
    const sessions = [run('2026-11-28T23:30:00Z', { processed: 1 })];
    const utc = buildAnalytics(sessions, { days: 7, tz: 'UTC', now: NOW });
    const tirane = buildAnalytics(sessions, { days: 7, tz: 'Europe/Tirane', now: NOW });
    assert.equal(utc.buckets.find((b) => b.start === '2026-11-28').processed, 1);
    assert.equal(tirane.buckets.find((b) => b.start === '2026-11-29').processed, 1);
  });

  it('weekly: Monday buckets, clipped at both ends, summing to the totals', () => {
    const sessions = [
      run('2026-10-31T09:00:00Z', { processed: 3 }), // first day of the window (Saturday)
      run('2026-11-02T09:00:00Z', { processed: 5 }), // Monday
      run('2026-11-29T09:00:00Z', { processed: 7 }), // today
    ];
    const a = buildAnalytics(sessions, { interval: 'week', days: 30, tz: 'UTC', now: NOW });
    assert.equal(a.range.from, '2026-10-31');
    assert.deepEqual(a.buckets[0], { ...a.buckets[0], start: '2026-10-31', end: '2026-11-01', complete: false, processed: 3 });
    assert.equal(a.buckets[1].start, '2026-11-02');
    assert.equal(a.buckets[1].processed, 5);
    assert.ok(a.buckets.slice(1).every((b) => isoWeekStart(b.start) === b.start));
    assert.equal(a.buckets.at(-1).end, '2026-11-29');
    assert.equal(a.buckets.at(-1).complete, false);
    assert.equal(sum(a.buckets, 'processed'), a.totals.processed);
    assert.equal(a.totals.processed, 15);
  });

  it('separates the previous period and ignores older and running runs', () => {
    const a = buildAnalytics(
      [
        run('2026-11-20T09:00:00Z', { processed: 2 }), // previous 7 days
        run('2026-11-01T09:00:00Z', { processed: 99 }), // too old
        run('2026-11-27T09:00:00Z', { processed: 4 }),
        run('2026-11-28T09:00:00Z', { processed: 50 }, 'running'),
        run('2026-11-28T10:00:00Z', { processed: 1 }, 'failed'),
      ],
      { days: 7, tz: 'UTC', now: NOW },
    );
    assert.deepEqual(a.previous_range, { from: '2026-11-16', to: '2026-11-22' });
    assert.equal(a.previous.processed, 2);
    assert.equal(a.totals.processed, 5);
    assert.equal(a.totals.runs, 2);
    assert.equal(a.totals.failed_runs, 1);
  });

  it('per phrase: aggregates across runs, normalises case/spacing, ranks by eligible', () => {
    const a = buildAnalytics(
      [
        run('2026-11-24T09:00:00Z', { processed: 3, by_query: { 'just married': { matched: 3, processed: 3, eligible: 1 }, house: { matched: 0 } } }),
        run('2026-11-26T09:00:00Z', { processed: 4, by_query: { 'Just  Married': { matched: 4, processed: 4, eligible: 3, excluded_sensitive: 1 } } }),
        run('2026-11-27T09:00:00Z', { processed: 2 }), // recorded before per-phrase tracking
      ],
      { days: 7, tz: 'UTC', now: NOW },
    );
    assert.equal(a.phrase_count, 2);
    const [married, house] = a.phrases;
    assert.equal(married.phrase, 'just married');
    assert.equal(married.runs, 2);
    assert.equal(married.matched, 7);
    assert.equal(married.eligible, 4);
    assert.equal(married.excluded_sensitive, 1);
    assert.deepEqual(married.trend, [0, 1, 0, 3, 0, 0, 0]);
    assert.equal(house.phrase, 'house');
    assert.equal(house.matched, 0); // zero-yield phrases are reported, not hidden
    assert.deepEqual(a.coverage, { runs: 3, runs_with_phrase_breakdown: 2 });
  });

  it('tolerates malformed stored counts', () => {
    const a = buildAnalytics(
      [run('2026-11-28T09:00:00Z', { processed: 'x', eligible: -3, by_query: { ok: null, also: { eligible: '2' } } }), { created_at: null, status: 'completed' }, run('2026-11-28T09:00:00Z', null)],
      { days: 7, tz: 'UTC', now: NOW },
    );
    assert.equal(a.totals.processed, 0);
    assert.equal(a.totals.eligible, 0);
    assert.equal(a.phrases.find((p) => p.phrase === 'also').eligible, 2);
  });

  it('phraseKey keeps quotes (exact-phrase search is a different query)', () => {
    assert.equal(phraseKey('  "First   Home" '), '"first home"');
    assert.notEqual(phraseKey('"first home"'), phraseKey('first home'));
  });
});

describe('per-phrase attribution in the pipeline', () => {
  const discover = (store, provider, queries) =>
    runDiscovery({ store, provider, classifier: createOfflineClassifier(), settings: DEFAULT_SETTINGS, params: { queries, language: 'en', maxResults: 200 } });

  it('every requested phrase gets a row; per-phrase outcomes add up to what each phrase matched', async () => {
    const s = await discover(createMemoryStore(), createSyntheticProvider(), ['"first home"', 'wedding', 'zzqx-nothing']);
    const bq = s.counts.by_query;
    assert.deepEqual(Object.keys(bq).sort(), ['"first home"', 'wedding', 'zzqx-nothing']);
    assert.equal(bq['zzqx-nothing'].matched, 0);
    for (const c of Object.values(bq)) {
      assert.equal(c.matched, c.already_seen + c.processed);
      assert.equal(c.processed, c.filtered_language + c.excluded_sensitive + c.excluded_not_relevant + c.held + c.eligible);
    }
    // A post can match several phrases, so phrase totals are >= run totals, never less.
    assert.ok(Object.values(bq).reduce((n, c) => n + c.processed, 0) >= s.counts.processed);
  });

  it('a re-run attributes already-seen posts to the phrase', async () => {
    const store = createMemoryStore();
    await discover(store, createSyntheticProvider(), ['wedding']);
    const again = await discover(store, createSyntheticProvider(), ['wedding']);
    assert.equal(again.counts.by_query.wedding.processed, 0);
    assert.equal(again.counts.by_query.wedding.already_seen, again.counts.by_query.wedding.matched);
    assert.ok(again.counts.by_query.wedding.matched > 0);
  });

  it('Bluesky: a post returned by two phrases is kept once and credited to both', async () => {
    const pv = (rkey, text) => ({
      uri: `at://did:plc:a${rkey}/app.bsky.feed.post/${rkey}`,
      cid: `cid${rkey}`,
      author: { did: `did:plc:a${rkey}`, handle: 'x.bsky.social', labels: [] },
      labels: [],
      record: { $type: 'app.bsky.feed.post', text, createdAt: '2026-11-28T10:00:00Z', langs: ['en'] },
      indexedAt: '2026-11-28T10:00:00Z',
    });
    const f = fakeFetch((url) => {
      if (url.includes('createSession')) return json(200, { accessJwt: fakeJwt(), refreshJwt: fakeJwt(86400), did: 'did:plc:me', handle: 'me' });
      const q = new URL(url).searchParams.get('q');
      return json(200, { posts: q === 'wedding' ? [pv('1', 'our wedding'), pv('2', 'wedding day')] : [pv('2', 'wedding day')] });
    });
    const config = { bluesky: { service: 'https://pds.test', identifier: 'me', appPassword: 'x', requestsPerSecond: 1000, maxPages: 1, pageSize: 25 } };
    const p = createBlueskyProvider(config, { fetchImpl: f, wait: async () => {} });
    const { items } = await p.search({ queries: ['wedding', 'married'], language: 'en' });
    assert.equal(items.length, 2);
    assert.deepEqual(items.find((i) => i.source_cid === 'cid1').matched_queries, ['wedding']);
    assert.deepEqual(items.find((i) => i.source_cid === 'cid2').matched_queries, ['wedding', 'married']);
  });
});
