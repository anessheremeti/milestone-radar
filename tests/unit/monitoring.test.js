import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ADMIN, ANALYST, REVIEWER, startServer } from '../helpers.js';
import { computeNextRun, describeSchedule, searchWindowStart } from '../../server/src/services/monitoring/schedule.js';

describe('Schedule arithmetic', () => {
  const at = (y, m, d, h, min = 0) => new Date(y, m - 1, d, h, min); // local time

  it('daily: later today if the hour has not passed, otherwise tomorrow', () => {
    assert.deepEqual(computeNextRun({ frequency: 'daily', hour: 9 }, at(2026, 11, 29, 8)), at(2026, 11, 29, 9));
    assert.deepEqual(computeNextRun({ frequency: 'daily', hour: 9 }, at(2026, 11, 29, 9)), at(2026, 11, 30, 9));
    assert.deepEqual(computeNextRun({ frequency: 'daily', hour: 9 }, at(2026, 12, 31, 10)), at(2027, 1, 1, 9));
  });

  it('weekly: next matching weekday, a full week ahead when it is now', () => {
    // 2026-11-29 is a Sunday (0)
    assert.deepEqual(computeNextRun({ frequency: 'weekly', hour: 8, weekday: 1 }, at(2026, 11, 29, 12)), at(2026, 11, 30, 8));
    assert.deepEqual(computeNextRun({ frequency: 'weekly', hour: 8, weekday: 0 }, at(2026, 11, 29, 7)), at(2026, 11, 29, 8));
    assert.deepEqual(computeNextRun({ frequency: 'weekly', hour: 8, weekday: 0 }, at(2026, 11, 29, 8)), at(2026, 12, 6, 8));
  });

  it('incremental window starts at the previous run, or one period back on the first run', () => {
    const now = new Date('2026-11-29T12:00:00Z');
    assert.equal(searchWindowStart({ frequency: 'daily', last_run_at: '2026-11-28T09:00:00Z' }, now), '2026-11-28T09:00:00.000Z');
    assert.equal(searchWindowStart({ frequency: 'daily', last_run_at: null }, now), '2026-11-28T12:00:00.000Z');
    assert.equal(searchWindowStart({ frequency: 'weekly', last_run_at: null }, now), '2026-11-22T12:00:00.000Z');
  });

  it('human description', () => {
    assert.equal(describeSchedule({ frequency: 'daily', hour: 7 }), 'Daily at 07:00');
    assert.equal(describeSchedule({ frequency: 'weekly', hour: 18, weekday: 1 }), 'Weekly on Monday at 18:00');
  });
});

describe('Scheduled monitoring (API + scheduler)', () => {
  async function setup() {
    const srv = await startServer();
    const cfg = (await srv.api('POST', '/search-configs', { user: REVIEWER, body: { name: 'Homes', queries: ['"first home"', 'wedding'] } })).body;
    return { srv, cfg };
  }

  it('only admins manage schedules; staff can view; input is validated', async () => {
    const { srv, cfg } = await setup();
    try {
      const body = { name: 'Daily homes', search_config_id: cfg.id, frequency: 'daily', hour: 8 };
      assert.equal((await srv.api('POST', '/monitoring/schedules', { user: REVIEWER, body })).status, 403);
      assert.equal((await srv.api('POST', '/monitoring/schedules', { user: ADMIN, body: { ...body, frequency: 'hourly' } })).status, 400);
      assert.equal((await srv.api('POST', '/monitoring/schedules', { user: ADMIN, body: { ...body, frequency: 'weekly' } })).status, 400, 'weekly needs weekday');
      assert.equal((await srv.api('POST', '/monitoring/schedules', { user: ADMIN, body: { ...body, search_config_id: '00000000-0000-4000-8000-0000000000ff' } })).status, 400);
      const created = await srv.api('POST', '/monitoring/schedules', { user: ADMIN, body });
      assert.equal(created.status, 201);
      assert.ok(Date.parse(created.body.next_run_at) > Date.now());
      const list = await srv.api('GET', '/monitoring/schedules', { user: ANALYST });
      assert.equal(list.status, 200);
      assert.equal(list.body.items[0].description, 'Daily at 08:00');
      assert.equal(list.body.items[0].search_config.name, 'Homes');
    } finally {
      await srv.close();
    }
  });

  it('limits active schedules and blocks deleting a configuration in use', async () => {
    const { srv, cfg } = await setup();
    try {
      for (let i = 0; i < 5; i += 1) {
        assert.equal((await srv.api('POST', '/monitoring/schedules', { user: ADMIN, body: { name: `S${i}`, search_config_id: cfg.id, frequency: 'daily', hour: i } })).status, 201);
      }
      const sixth = await srv.api('POST', '/monitoring/schedules', { user: ADMIN, body: { name: 'S6', search_config_id: cfg.id, frequency: 'daily', hour: 9 } });
      assert.equal(sixth.status, 409);
      const paused = await srv.api('POST', '/monitoring/schedules', { user: ADMIN, body: { name: 'S6', search_config_id: cfg.id, frequency: 'daily', hour: 9, enabled: false } });
      assert.equal(paused.status, 201, 'paused schedules do not count');

      const del = await srv.api('DELETE', `/search-configs/${cfg.id}`, { user: REVIEWER });
      assert.equal(del.status, 409);
      assert.match(del.body.message, /used by 6 monitoring schedules/);
    } finally {
      await srv.close();
    }
  });

  it('"Run now" runs the saved configuration, records the result and marks the session as scheduled', async () => {
    const { srv, cfg } = await setup();
    try {
      const s = (await srv.api('POST', '/monitoring/schedules', { user: ADMIN, body: { name: 'Weekly', search_config_id: cfg.id, frequency: 'weekly', hour: 6, weekday: 1 } })).body;
      const run = await srv.api('POST', `/monitoring/schedules/${s.id}/run`, { user: ADMIN });
      assert.equal(run.status, 201);
      assert.equal(run.body.params.trigger, 'schedule');
      assert.equal(run.body.params.schedule_id, s.id);
      assert.deepEqual(run.body.params.queries, cfg.queries);
      assert.ok(run.body.params.since, 'incremental window applied');
      const after = (await srv.api('GET', '/monitoring/schedules', { user: ADMIN })).body.items[0];
      assert.equal(after.last_status, 'completed');
      assert.equal(after.last_session_id, run.body.id);
      assert.equal(after.next_run_at, s.next_run_at, 'Run now does not move the regular schedule');
    } finally {
      await srv.close();
    }
  });

  it('scheduler tick: runs due schedules once, claims them, skips when a run is in progress', async () => {
    const { srv, cfg } = await setup();
    try {
      const s = (await srv.api('POST', '/monitoring/schedules', { user: ADMIN, body: { name: 'Due', search_config_id: cfg.id, frequency: 'daily', hour: 3 } })).body;
      await srv.store.updateSchedule(s.id, { next_run_at: new Date(Date.now() - 60_000).toISOString() }); // make it due

      srv.ctx.runLock.tryAcquire('manual'); // a manual run is in progress
      assert.deepEqual(await srv.ctx.monitoring.tick(), { ran: 0, skipped: 'busy' });
      srv.ctx.runLock.release();

      assert.deepEqual(await srv.ctx.monitoring.tick(), { ran: 1 });
      const after = await srv.store.getSchedule(s.id);
      assert.ok(Date.parse(after.next_run_at) > Date.now(), 'rescheduled into the future');
      assert.equal(after.last_status, 'completed');
      assert.deepEqual(await srv.ctx.monitoring.tick(), { ran: 0 }, 'not due any more');
      const sessions = (await srv.api('GET', '/discovery/runs', { user: ADMIN })).body.items;
      assert.equal(sessions.filter((x) => x.params.trigger === 'schedule').length, 1);
    } finally {
      await srv.close();
    }
  });

  it('auto-pauses after 3 consecutive failures; re-enabling resets it', async () => {
    const failing = { id: 'synthetic', label: 'x', isSynthetic: true, search: async () => { throw Object.assign(new Error('down'), { code: 'SourceDown' }); }, getContext: async () => ({ exists: false }) };
    const srv = await startServer({ provider: failing });
    try {
      const cfg = (await srv.api('POST', '/search-configs', { user: REVIEWER, body: { name: 'C', queries: ['house'] } })).body;
      const s = (await srv.api('POST', '/monitoring/schedules', { user: ADMIN, body: { name: 'F', search_config_id: cfg.id, frequency: 'daily', hour: 1 } })).body;
      for (let i = 0; i < 3; i += 1) await srv.api('POST', `/monitoring/schedules/${s.id}/run`, { user: ADMIN });
      let row = await srv.store.getSchedule(s.id);
      assert.equal(row.enabled, false);
      assert.match(row.paused_reason, /3 failed runs in a row/);

      const re = await srv.api('PATCH', `/monitoring/schedules/${s.id}`, { user: ADMIN, body: { enabled: true } });
      assert.equal(re.status, 200);
      row = await srv.store.getSchedule(s.id);
      assert.equal(row.consecutive_failures, 0);
      assert.equal(row.paused_reason, null);
    } finally {
      await srv.close();
    }
  });

  it('pauses itself if its saved configuration disappears', async () => {
    const { srv, cfg } = await setup();
    try {
      const s = (await srv.api('POST', '/monitoring/schedules', { user: ADMIN, body: { name: 'X', search_config_id: cfg.id, frequency: 'daily', hour: 2 } })).body;
      await srv.store.deleteSearchConfig(cfg.id); // bypassing the API guard on purpose
      assert.equal((await srv.api('POST', `/monitoring/schedules/${s.id}/run`, { user: ADMIN })).status, 409);
      const row = await srv.store.getSchedule(s.id);
      assert.equal(row.enabled, false);
      assert.match(row.paused_reason, /no longer exists/);
    } finally {
      await srv.close();
    }
  });
});
